/**
 * DSH voice-input provider for Qwen3-ASR 1.7B (sherpa-onnx ONNX, CPU).
 *
 * Prototype bundle: it registers one `speechToText` provider and keeps the
 * recognizer in a separate Node process so decoding never blocks the Host.
 * The model is prepared by the provider itself; the DSH Settings dialog shows
 * download progress through the `SpeechPreparation` contract.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const PROVIDER_ID = 'qwen3-asr-1.7b'
const PROVIDER_NAME = 'Qwen3-ASR 1.7B (INT8)'
const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']
const LANGUAGE_NAMES = {
  zh: 'Chinese',
  en: 'English',
  yue: 'Cantonese',
  ja: 'Japanese',
  ko: 'Korean',
}

const MODEL_BASE = 'https://huggingface.co/ilmina/qwen3-asr-1.7b-sherpa-onnx/resolve/main/'
const MODEL_FILES = [
  { name: 'tokenizer/merges.txt', bytes: 1_671_853 },
  { name: 'tokenizer/tokenizer_config.json', bytes: 12_487 },
  { name: 'tokenizer/vocab.json', bytes: 2_776_833 },
  { name: 'conv_frontend.onnx', bytes: 48_080_441 },
  { name: 'encoder.int8.onnx', bytes: 314_222_162 },
  { name: 'decoder.int8.onnx', bytes: 2_037_458_645 },
]

const WORKER_PATH = fileURLToPath(new URL('./worker.cjs', import.meta.url))

/** @typedef {{ phase: string, step?: string, startedAt?: number, resource?: string, completedBytes?: number, totalBytes?: number, message?: string }} PreparationState */

function defaultDataRoot() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'speech-to-text', 'qwen3-asr')
}

function wavSeconds(audio) {
  return audio.byteLength > 44 ? (audio.byteLength - 44) / 32_000 : 0
}

// Auto detection can emit any Qwen3-ASR language, not just the selectable ones.
const MODEL_LANGUAGE_LABELS = new Set([
  'Chinese', 'English', 'Cantonese', 'Arabic', 'German', 'French', 'Spanish',
  'Portuguese', 'Indonesian', 'Italian', 'Korean', 'Russian', 'Thai', 'Vietnamese',
  'Japanese', 'Turkish', 'Hindi', 'Malay', 'Dutch', 'Swedish', 'Danish', 'Finnish',
  'Polish', 'Czech', 'Filipino', 'Persian', 'Greek', 'Romanian', 'Hungarian',
  'Macedonian', 'None',
])

function transcriptText(raw) {
  const text = String(raw ?? '').trim()
  const header = /^language[ \t]+([A-Za-z]+)[ \t\r\n]*<asr_text>/.exec(text)
  return header && MODEL_LANGUAGE_LABELS.has(header[1])
    ? text.slice(header[0].length).trimStart()
    : text
}

class Preparation {
  /** @param {string} modelDirectory */
  constructor(modelDirectory) {
    this.modelDirectory = modelDirectory
    this.state = /** @type {PreparationState} */ ({ phase: 'unprepared' })
    this.listeners = new Set()
    this.controller = undefined
    this.task = undefined
    this.lastProgress = 0
  }

  snapshot() {
    return this.state
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  set(state) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  files() {
    return MODEL_FILES.map((file) => ({
      ...file,
      path: join(this.modelDirectory, file.name),
      url: MODEL_BASE + file.name,
    }))
  }

  async complete() {
    for (const file of this.files()) {
      try {
        const info = await stat(file.path)
        if (!info.isFile() || info.size !== file.bytes) return false
      } catch {
        return false
      }
    }
    return true
  }

  async inspect() {
    try {
      this.set((await this.complete()) ? { phase: 'ready' } : { phase: 'unprepared' })
    } catch {
      this.set({ phase: 'unprepared' })
    }
  }

  prepare() {
    if (this.task !== undefined) return
    this.controller = new AbortController()
    this.task = this.run(this.controller.signal).finally(() => {
      this.task = undefined
      this.controller = undefined
    })
  }

  async run(signal) {
    try {
      this.set({ phase: 'checking', step: 'model', startedAt: Date.now() })
      await mkdir(this.modelDirectory, { recursive: true })
      for (const file of this.files()) {
        let matches = false
        try {
          const info = await stat(file.path)
          matches = info.isFile() && info.size === file.bytes
        } catch {
          matches = false
        }
        if (matches) continue
        await this.download(file, signal)
      }
      if (!(await this.complete())) throw new Error('model verification failed: size mismatch')
      this.set({ phase: 'ready' })
    } catch (error) {
      if (signal.aborted) {
        this.set({ phase: 'cancelled' })
        return
      }
      this.set({
        phase: 'failed',
        message: error instanceof Error ? error.message : String(error),
        download: {
          resource: 'qwen3-asr-1.7b',
          source: 'https://huggingface.co',
          reason: 'network',
        },
      })
    }
  }

  async download(file, signal) {
    const destination = file.path
    const partial = `${destination}.${randomUUID()}.part`
    await mkdir(dirname(destination), { recursive: true })
    let completedBytes = 0
    let last = 0
    const report = (force = false) => {
      const now = Date.now()
      if (!force && now - last < 200) return
      last = now
      this.set({
        phase: 'downloading',
        step: 'model',
        resource: file.name,
        completedBytes,
        totalBytes: file.bytes,
      })
    }
    report(true)
    try {
      const response = await fetch(file.url, { signal, redirect: 'follow' })
      if (!response.ok || response.body === null) {
        await response.body?.cancel()
        throw new Error(`download failed: HTTP ${response.status}`)
      }
      const output = createWriteStream(partial, { flags: 'wx', mode: 0o600 })
      try {
        for await (const chunk of Readable.fromWeb(response.body)) {
          completedBytes += chunk.byteLength
          if (!output.write(chunk)) await once(output, 'drain')
          report()
        }
        output.end()
        await once(output, 'finish')
      } finally {
        output.destroy()
      }
      if (completedBytes !== file.bytes) {
        throw new Error(`download failed: expected ${file.bytes} bytes, got ${completedBytes}`)
      }
      await rename(partial, destination)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }

  async cancel() {
    this.controller?.abort()
    await this.task
  }
}

class Worker {
  constructor({ modelDirectory, threads, maxNewTokens }) {
    this.modelDirectory = modelDirectory
    this.threads = threads
    this.maxNewTokens = maxNewTokens
    this.child = undefined
    this.starting = undefined
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.tail = Promise.resolve()
  }

  async ensureStarted() {
    if (this.child?.exitCode === null) return
    this.starting ??= this.start()
    await this.starting
  }

  async start() {
    const child = spawn(process.execPath, [WORKER_PATH], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        QWEN3_MODEL_DIR: this.modelDirectory,
        QWEN3_THREADS: String(this.threads),
        QWEN3_MAX_NEW_TOKENS: String(this.maxNewTokens),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-8192)
    })
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Qwen3-ASR worker did not start: ${this.stderr}`)), 120_000)
      const onLine = (line) => {
        if (line.type === 'ready') {
          clearTimeout(timer)
          resolve()
        }
      }
      this.readyWaiter = onLine
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    child.stdout.on('data', (chunk) => this.onData(chunk))
    child.on('exit', (code, signal) => {
      this.failAll(new Error(`Qwen3-ASR worker exited (${code ?? signal}): ${this.stderr}`))
    })
    await ready
  }

  onData(chunk) {
    this.buffer += chunk
    for (;;) {
      const index = this.buffer.indexOf('\n')
      if (index < 0) return
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (line.length === 0) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.type === 'ready') {
        this.readyWaiter?.(message)
        continue
      }
      const pending = this.pending.get(message.id)
      if (pending === undefined) continue
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      pending.signal.removeEventListener('abort', pending.abort)
      if (message.error) {
        pending.reject(new Error(message.error))
        // A decode error leaves the worker in an unknown state; drop it so the
        // next request starts a fresh process instead of reusing it.
        void this.stop()
      } else {
        pending.resolve(message)
      }
    }
  }

  failAll(error) {
    this.child = undefined
    this.starting = undefined
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.signal.removeEventListener('abort', pending.abort)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  transcribe(request, signal) {
    const run = async () => {
      await this.ensureStarted()
      return await new Promise((resolve, reject) => {
        const id = randomUUID()
        const abort = () => {
          this.pending.delete(id)
          clearTimeout(timer)
          this.stop()
          reject(new Error('Qwen3-ASR transcription cancelled'))
        }
        const timer = setTimeout(() => {
          this.pending.delete(id)
          signal.removeEventListener('abort', abort)
          this.stop()
          reject(new Error('Qwen3-ASR transcription timed out'))
        }, 180_000)
        this.pending.set(id, {
          resolve,
          reject,
          timer,
          signal,
          abort,
        })
        signal.addEventListener('abort', abort, { once: true })
        this.child.stdin.write(`${JSON.stringify({ id, ...request })}\n`)
      })
    }
    const result = this.tail.then(run, run)
    this.tail = result.catch(() => {})
    return result
  }

  async stop() {
    const child = this.child
    this.child = undefined
    this.starting = undefined
    if (child === undefined) return
    child.stdin.end()
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    try {
      await once(child, 'exit')
    } catch {
      // already gone
    } finally {
      clearTimeout(timer)
    }
  }
}

class Qwen3Provider {
  constructor(_ctx, config) {
    const dataRoot = config.dataRoot ?? defaultDataRoot()
    const modelDirectory = config.modelDirectory ?? join(dataRoot, 'models', 'qwen3-asr-1.7b')
    if (!isAbsolute(modelDirectory)) throw new Error(`Qwen3-ASR modelDirectory must be absolute: ${modelDirectory}`)
    this.modelDirectory = modelDirectory
    this.threads = config.threads ?? 4
    this.maxNewTokens = config.maxNewTokens ?? 2048
    this.hotwords = config.hotwords ?? ''
    this.preparation = new Preparation(modelDirectory)
    this.worker = new Worker({
      modelDirectory,
      threads: this.threads,
      maxNewTokens: this.maxNewTokens,
    })
    this.info = {
      id: PROVIDER_ID,
      name: PROVIDER_NAME,
      location: 'host-local',
      languages: LANGUAGES,
      downloadSources: ['https://huggingface.co'],
      setupEstimate: {
        recommendedDiskBytes: 2_600_000_000,
        expectedMemoryBytes: 3_500_000_000,
        minimumMinutes: 5,
        maximumMinutes: 30,
      },
    }
  }

  async inspect() {
    await this.preparation.inspect()
  }

  async transcribe(input, signal) {
    if (this.preparation.snapshot().phase !== 'ready') {
      await this.preparation.inspect()
    }
    if (this.preparation.snapshot().phase !== 'ready') {
      throw new Error('Qwen3-ASR 模型尚未准备，请先在语音输入设置中开始下载')
    }
    const wavPath = join(tmpdir(), `dsh-qwen3-asr-${randomUUID()}.wav`)
    await writeFile(wavPath, input.audio)
    try {
      const started = performance.now()
      const result = await this.worker.transcribe({
        wavPath,
        language: LANGUAGE_NAMES[input.language] ?? '',
        hotwords: this.hotwords,
      }, signal)
      return {
        text: transcriptText(result.text),
        audioSeconds: wavSeconds(input.audio),
        inferenceSeconds: (performance.now() - started) / 1000,
      }
    } finally {
      await rm(wavPath, { force: true })
    }
  }

  async dispose() {
    await this.preparation.cancel()
    await this.worker.stop()
  }
}

export const name = 'qwen3-asr-provider'
export const inject = ['speechToText']

export function apply(ctx, config = {}) {
  const provider = new Qwen3Provider(ctx, config)
  ctx.effect(() => {
    const dispose = ctx.speechToText.register(provider)
    void provider.inspect()
    return async () => {
      await dispose()
      await provider.dispose()
    }
  })
}
