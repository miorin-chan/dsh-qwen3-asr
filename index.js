import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { MlxWorker } from './mlx-worker.js'
import { installRuntime, runtimeReady } from './mlx-runtime.js'

const PROVIDER_ID = 'qwen3-asr-1.7b'
const PROVIDER_NAME = 'Qwen3-ASR 1.7B (MLX, 8-bit)'
const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']
const MODEL_BASE = 'https://huggingface.co/mlx-community/Qwen3-ASR-1.7B-8bit/resolve/a8379a2e2f9e313c9292cdf1af4055ab56d50d55/'
const MODEL_FILES = [
  ['chat_template.json', 1_161],
  ['config.json', 7_188],
  ['generation_config.json', 142],
  ['merges.txt', 1_671_853],
  ['model.safetensors.index.json', 78_968],
  ['preprocessor_config.json', 330],
  ['tokenizer_config.json', 12_487],
  ['vocab.json', 2_776_833],
  ['model.safetensors', 2_463_307_541],
]
const RUNTIME = fileURLToPath(new URL('./.mlx-runtime/', import.meta.url))

// MLX normally removes metadata. Defend the final text boundary as well, e.g. if
// a language-forced request returns a header rather than plain transcription.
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

async function matchesFile(path, bytes) {
  try {
    const info = await stat(path)
    return info.isFile() && info.size === bytes
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

class Preparation {
  constructor({ pythonPath, runtimeDirectory, managedPython, modelDirectory, worker }) {
    this.pythonPath = pythonPath
    this.runtimeDirectory = runtimeDirectory
    this.managedPython = managedPython
    this.modelDirectory = modelDirectory
    this.worker = worker
    this.state = { phase: 'unprepared' }
    this.listeners = new Set()
  }

  snapshot() { return this.state }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  set(state) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  inspect() { return this.start(false) }

  prepare() {
    // A click while the initial probe is still checking must not be lost.
    if (this.task && !this.queuedDownload) {
      this.queuedDownload = true
      void this.task.then(() => {
        this.queuedDownload = false
        if (!this.disposed && this.state.phase === 'unprepared') void this.start(true)
      })
    } else {
      void this.start(true)
    }
  }

  start(download) {
    if (this.disposed) return Promise.resolve()
    if (this.task) return this.task
    if (this.state.phase === 'ready') return Promise.resolve()
    const controller = new AbortController()
    this.controller = controller
    this.task = this.run(download, controller.signal).finally(() => {
      this.task = undefined
      this.controller = undefined
    })
    return this.task
  }

  async run(download, signal) {
    try {
      this.set({ phase: 'checking', step: 'check', startedAt: Date.now() })
      if (process.platform !== 'darwin' || process.arch !== 'arm64') {
        throw new Error('Qwen3-ASR MLX requires an Apple Silicon Mac')
      }
      if (!await this.runtimeReady(signal)) {
        if (!this.managedPython) throw new Error('The configured pythonPath cannot run MLX on the Apple GPU')
        if (!download) {
          this.set({ phase: 'unprepared' })
          return
        }
        await this.installRuntime(signal)
      }
      signal.throwIfAborted()
      for (const [name, bytes] of MODEL_FILES) {
        const destination = join(this.modelDirectory, name)
        if (await matchesFile(destination, bytes)) continue
        if (!download) {
          this.set({ phase: 'unprepared' })
          return
        }
        await mkdir(this.modelDirectory, { recursive: true })
        await this.download(name, bytes, destination, signal)
      }
      signal.throwIfAborted()
      this.set({ phase: 'loading', step: 'load', startedAt: Date.now() })
      await this.worker.ensureStarted()
      signal.throwIfAborted()
      this.set({ phase: 'ready' })
    } catch (error) {
      this.set(signal.aborted
        ? { phase: 'cancelled' }
        : { phase: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }

  runtimeReady(signal) { return runtimeReady(this.pythonPath, signal) }

  installRuntime(signal) { return installRuntime(this.runtimeDirectory, this.pythonPath, signal) }

  async download(name, totalBytes, destination, signal) {
    const partial = `${destination}.${randomUUID()}.part`
    let completedBytes = 0
    let reportedAt = 0
    const report = () => {
      const now = Date.now()
      if (reportedAt && now - reportedAt < 200 && completedBytes !== totalBytes) return
      reportedAt = now
      this.set({ phase: 'downloading', step: 'model', resource: name, completedBytes, totalBytes })
    }
    report()
    try {
      const response = await fetch(MODEL_BASE + name, { signal, redirect: 'follow' })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error(`MLX model download failed for ${name}: HTTP ${response.status}`)
      }
      await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
        for await (const chunk of chunks) {
          completedBytes += chunk.byteLength
          report()
          yield chunk
        }
      }, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal })
      if (completedBytes !== totalBytes) throw new Error(`MLX model file ${name} has an unexpected size`)
      await rename(partial, destination)
    } finally {
      await rm(partial, { force: true })
    }
  }

  async cancel() {
    if (!this.task) return
    this.controller.abort()
    if (this.state.phase === 'loading') await this.worker.stop()
    await this.task
  }
}

class Qwen3Provider {
  constructor(config) {
    const runtimeDirectory = config.runtimeDirectory ?? RUNTIME
    const modelDirectory = config.modelDirectory ?? join(runtimeDirectory, 'model')
    const pythonPath = config.pythonPath ?? join(runtimeDirectory, 'venv', 'bin', 'python')
    if (![runtimeDirectory, modelDirectory, pythonPath].every(isAbsolute)) {
      throw new Error('Qwen3-ASR runtimeDirectory, modelDirectory and pythonPath must be absolute paths')
    }
    this.hotwords = (config.hotwords ?? '').split(',').map((word) => word.trim()).filter(Boolean)
    this.worker = new MlxWorker({
      pythonPath, modelDirectory, maxNewTokens: config.maxNewTokens ?? 2048,
      onExit: (error) => {
        if (this.preparation.snapshot().phase !== 'ready') return
        this.preparation.set(error ? { phase: 'failed', message: error.message } : { phase: 'standby' })
      },
    })
    this.preparation = new Preparation({
      pythonPath, runtimeDirectory, managedPython: config.pythonPath == null, modelDirectory, worker: this.worker,
    })
    this.info = {
      id: PROVIDER_ID,
      name: PROVIDER_NAME,
      location: 'host-local',
      languages: LANGUAGES,
      downloadSources: ['https://huggingface.co'],
      setupEstimate: {
        recommendedDiskBytes: 3_500_000_000,
        expectedMemoryBytes: 4_600_000_000,
        minimumMinutes: 1,
        maximumMinutes: 30,
      },
    }
  }

  inspect() { return this.preparation.inspect() }

  async transcribe(input, signal) {
    signal.throwIfAborted()
    await this.inspect()
    const state = this.preparation.snapshot()
    if (state.phase !== 'ready') {
      throw new Error(state.message ?? 'Qwen3-ASR MLX is not ready. Prepare it in Voice input settings.')
    }
    signal.throwIfAborted()
    const wavPath = join(tmpdir(), `dsh-qwen3-asr-${randomUUID()}.wav`)
    try {
      await writeFile(wavPath, input.audio, { flag: 'wx', mode: 0o600, signal })
      const { text, audioSeconds, inferenceSeconds } = await this.worker.transcribe({
        wavPath,
        language: input.language === 'auto' ? null : input.language,
        hotwords: this.hotwords,
      }, signal)
      return { text: transcriptText(text), audioSeconds, inferenceSeconds }
    } finally {
      await rm(wavPath, { force: true })
    }
  }

  async dispose() {
    this.preparation.disposed = true
    await this.preparation.cancel()
    await this.worker.dispose()
  }
}

export const name = 'qwen3-asr-provider'
export const inject = ['speechToText']

export function apply(ctx, config = {}) {
  const provider = new Qwen3Provider(config)
  ctx.effect(() => {
    const dispose = ctx.speechToText.register(provider)
    void provider.inspect()
    return async () => {
      await Promise.all([dispose(), provider.dispose()])
    }
  })
}
