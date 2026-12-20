import { rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from './worker.js'
import { installRuntime, runtimeReady, targetFor } from './runtime.js'
import { MLX_MODELS, ONNX_MODELS, ModelStore } from './models.js'
import { openPreferences, registerManager } from './manager.js'

const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']
const PROVIDER_ID = 'qwen3-asr-1.7b'
const SOURCE = 'https://huggingface.co'

// Strip only a recognized Qwen language header, never a literal tag within dictation.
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

// Downloads may overlap a recording on another model. Only the inference queue owns
// worker transitions, so a switch cannot interrupt a running transcription.
class Runtime {
  constructor(config, target) {
    this.target = target
    this.directory = config.runtimeDirectory ?? fileURLToPath(new URL(`./.${target.backend}-runtime/`, import.meta.url))
    this.python = config.pythonPath ?? join(this.directory, target.venv, ...target.python)
    if (!isAbsolute(this.python)) throw new Error('Qwen3-ASR pythonPath must be an absolute path')
    this.managed = config.pythonPath == null
    this.store = new ModelStore({
      runtimeDirectory: this.directory, modelDirectory: config.modelDirectory,
      dataRoot: config.dataRoot ?? (config.runtimeDirectory == null ? undefined : null),
    })
    this.lifetime = new AbortController()
    this.tail = Promise.resolve()
  }

  async check() {
    this.probe ??= runtimeReady(this.target, this.python, this.lifetime.signal)
    const available = await this.probe
    if (!available) this.probe = undefined
    return available
  }

  async install(signal) {
    if (!this.managed) throw new Error(`The configured pythonPath cannot run Qwen3-ASR with ${this.target.backend}`)
    await installRuntime(this.target, this.directory, this.python, signal)
    this.probe = Promise.resolve(true)
  }

  run(provider, signal, operation) {
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      if (provider.removing) throw new Error('Model removal in progress')
      if (this.current !== provider) {
        await this.current?.worker.stop()
        signal.throwIfAborted()
        this.current = provider
      }
      const setup = provider.preparation
      if (setup.snapshot().phase !== 'ready') {
        setup.set({ phase: operation ? 'waking' : 'loading', step: 'load', startedAt: Date.now() })
        const abort = () => { void provider.worker.stop() }
        signal.addEventListener('abort', abort, { once: true })
        try {
          await provider.worker.ensureStarted()
          signal.throwIfAborted()
          setup.set({ phase: 'ready' })
        } catch (error) {
          await provider.worker.stop()
          setup.set(signal.aborted ? { phase: 'standby' } : { phase: 'failed', message: error.message })
          throw error
        } finally {
          signal.removeEventListener('abort', abort)
        }
      }
      signal.throwIfAborted()
      return operation?.()
    })
    this.tail = result.catch(() => {})
    return result
  }
}

class Preparation {
  constructor(provider) {
    this.provider = provider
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

  inspect() {
    if (this.task) return this.task
    return this.start(false)
  }

  prepare({ downloadSource } = {}) {
    if (downloadSource !== undefined && downloadSource !== SOURCE) throw new Error('Unknown model download source')
    const { runtime, removing } = this.provider
    if (removing || runtime.lifetime.signal.aborted) throw new Error('Model unavailable')
    if (this.downloading || ['ready', 'waking'].includes(this.state.phase)) return
    if (runtime.installing && runtime.installing !== this) throw new Error('Another model is being prepared')
    runtime.installing = this
    this.downloading = true
    // A click during the startup probe joins it and continues with explicit preparation.
    this.start(true)
  }

  start(download) {
    const { runtime } = this.provider
    const previous = this.task
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, runtime.lifetime.signal])
    this.controller = controller
    const task = (async () => {
      try {
        if (previous) await previous
        signal.throwIfAborted()
        this.set({ phase: 'checking', step: 'check', startedAt: Date.now() })
        const { model } = this.provider
        const { complete } = await runtime.store.inspect(model)
        if (!download && !complete) return this.set({ phase: 'unprepared' })
        signal.throwIfAborted()
        if (!await runtime.check()) {
          if (!download) return this.set({ phase: 'unprepared' })
          signal.throwIfAborted()
          await runtime.install(signal)
        }
        signal.throwIfAborted()
        if (!complete) {
          await runtime.store.download(model, signal, progress => {
            this.set({ phase: 'downloading', step: 'model', ...progress })
          })
        }
        // Downloading another model never evicts the one in use.
        if (!download || runtime.selected !== this.provider) return this.set({ phase: 'standby' })
        await runtime.run(this.provider, signal)
      } catch (error) {
        this.set(signal.aborted ? { phase: 'cancelled' } : { phase: 'failed', message: error.message })
      }
    })().finally(() => {
      if (this.task !== task) return
      if (runtime.installing === this) runtime.installing = undefined
      this.downloading = false
      this.task = this.controller = undefined
    })
    this.task = task
    return task
  }

  async cancel() {
    if (!this.task) return
    this.set({ phase: 'cancelling', startedAt: Date.now() })
    this.controller.abort()
    await this.task
  }
}

class Recognizer {
  constructor(model, runtime, config) {
    this.model = model
    this.runtime = runtime
    this.inFlight = 0
    this.formal = model.id === 'qwen3-asr-formal-0.6b'
    this.hotwords = (config.hotwords ?? '').split(',').map(word => word.trim()).filter(Boolean)
    this.preparation = new Preparation(this)
    this.worker = new Worker({
      backend: runtime.target.backend,
      pythonPath: runtime.python, modelDirectory: () => runtime.store.directory(model), maxNewTokens: config.maxNewTokens ?? 2048,
      onExit: (error) => {
        if (this.preparation.snapshot().phase !== 'ready') return
        this.preparation.set(error ? { phase: 'failed', message: error.message } : { phase: 'standby' })
      },
    })
    this.info = {
      id: PROVIDER_ID, name: model.name, location: 'host-local',
      languages: this.formal ? ['auto', 'zh'] : LANGUAGES,
      downloadSources: [SOURCE],
      setupEstimate: {
        recommendedDiskBytes: model.bytes + 1_000_000_000,
        expectedMemoryBytes: model.bytes + 2_200_000_000,
        minimumMinutes: 1, maximumMinutes: 30,
      },
    }
  }

  inspect() { return this.preparation.task ?? Promise.resolve() }

  async transcribe(input, caller) {
    const signal = AbortSignal.any([caller, this.runtime.lifetime.signal])
    signal.throwIfAborted()
    if (this.removing) throw new Error('Model removal in progress')
    this.inFlight++
    try {
      await this.inspect()
      signal.throwIfAborted()
      const state = this.preparation.snapshot()
      if (!['ready', 'standby', 'waking'].includes(state.phase)) {
        throw new Error(state.message ?? 'Prepare the model in Voice input settings.')
      }
      return await this.runtime.run(this, signal, async () => {
        const wavPath = join(tmpdir(), `dsh-qwen3-asr-${randomUUID()}.wav`)
        try {
          await writeFile(wavPath, input.audio, { flag: 'wx', mode: 0o600, signal })
          const { text, audioSeconds, inferenceSeconds } = await this.worker.transcribe({
            wavPath, language: this.formal ? 'zh' : input.language === 'auto' ? null : input.language,
            hotwords: this.hotwords,
          }, signal)
          return { text: transcriptText(text), audioSeconds, inferenceSeconds }
        } finally {
          await rm(wavPath, { force: true })
        }
      })
    } finally {
      this.inFlight--
    }
  }
}

// Snapshot only the display fragments. A faulty extension must not lose a transcript.
function collectAdvisories(target, items) {
  try {
    if (target.length >= 3 || !Array.isArray(items)) return
    const count = Math.min(items.length, 3)
    for (let i = 0; i < count; i++) {
      const { before, after } = items[i] ?? {}
      if (target.length >= 3) return
      if (typeof before !== 'string' || typeof after !== 'string' || before.length > 80 || after.length > 80) continue
      if (before !== after && (before.trim() || after.trim())) target.push({ before, after })
    }
  } catch { /* Ignore malformed advisory data. */ }
}

// Pin the transform before recognition. Each recording owns its callbacks and metadata.
function optionalTransform(run, signal) {
  let pending
  try {
    const transform = run(signal, items => {
      if (pending && !signal.aborted) collectAdvisories(pending.advisories, items)
    }, ticket => {
      if (pending && !signal.aborted && typeof ticket === 'string' && /^[0-9a-f]{64}$/.test(ticket)) {
        pending.retry = ticket
      }
    }, () => {
      if (pending && !signal.aborted) pending.refined = true
    })
    if (typeof transform !== 'function') {
      if (transform?.then) Promise.resolve(transform).catch(() => {})
      return
    }
    return async result => {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(16000)])
      const aborted = Promise.withResolvers()
      const cancel = () => aborted.resolve()
      stop.addEventListener('abort', cancel, { once: true })
      pending = { advisories: [] }
      try {
        const output = transform(result.text)
        const text = typeof output === 'string' ? output : await Promise.race([output, aborted.promise])
        if (stop.aborted || typeof text !== 'string' || !text.trim()) return result
        const { advisories, retry, refined } = pending
        // An unchanged, completed pass can still have workspace-specific suggestions.
        // Raw speech and a pending manual request must never start that pass.
        if (text === result.text) {
          if (retry) return { ...result, dictationRetry: retry }
          return refined ? { ...result, dictationProcessed: true } : result
        }
        return { ...result, text, ...(refined && { dictationOriginal: result.text }),
          ...(advisories.length && { dictationAdvisories: advisories }) }
      } catch {
        return result
      } finally {
        pending = undefined
        stop.removeEventListener('abort', cancel)
      }
    }
  } catch { /* Ignore unavailable extensions. */ }
}

// The original identity is a saved DSH preference. Changing a snapshot must
// neither add another voice entry nor force the caller to select a new one.
class VoiceInput {
  constructor(runtime, models, preferences, captureTransform) {
    this.runtime = runtime
    this.models = models
    this.preferences = preferences
    this.captureTransform = captureTransform
    const listeners = new Set()
    this.notify = () => { for (const listener of listeners) listener() }
    for (const model of models) model.preparation.subscribe(() => {
      if (model === runtime.selected) this.notify()
    })
    this.preparation = {
      snapshot: () => this.active.preparation.snapshot(),
      prepare: options => this.active.preparation.prepare(options),
      cancel: () => this.active.preparation.cancel(),
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  get active() { return this.runtime.selected }
  get info() { return this.active.info }

  async save(model) {
    // Leave unowned fields of version 1 intact across model switches.
    await this.preferences.put('voice', { ...this.preferences.get('voice'), model: model.model.id })
    this.runtime.selected = model
    this.notify()
  }

  async transcribe(input, signal) {
    signal.throwIfAborted()
    const lifetime = AbortSignal.any([signal, this.runtime.lifetime.signal])
    const transform = optionalTransform(this.captureTransform, lifetime)
    const result = await this.active.transcribe(input, signal)
    lifetime.throwIfAborted()
    if (!transform || !result.text) return result
    const transcript = await transform(result)
    lifetime.throwIfAborted()
    return transcript
  }
}

export const name = 'qwen3-asr-provider'
export const inject = ['speechToText', 'storageDomain']

// Cordis treats constructible callbacks as classes and would not await registration.
export async function apply(ctx, config = {}) {
  return registerVoice(ctx, config, targetFor(process, config))
}

export async function registerVoice(ctx, config, target) {
  if (!target) return registerManager(ctx)
  const runtime = new Runtime(config, target)
  const mlx = target.backend === 'mlx'
  const catalog = mlx ? MLX_MODELS : ONNX_MODELS
  const models = catalog.map(model => new Recognizer(model, runtime, config))
  const preferences = await openPreferences(ctx)
  const saved = preferences.get('voice')
  const legacy = mlx && (config.modelDirectory || (await runtime.store.inspect(MLX_MODELS[0]).catch(() => undefined))?.complete)
  const fallback = mlx && !legacy ? 'qwen3-asr-0.6b-8bit' : catalog[0].id
  runtime.selected = models.find(item => item.model.id === saved?.model) ?? models.find(item => item.model.id === fallback)
  ctx.on?.('miorin/speech/async', () => true)
  const provider = new VoiceInput(runtime, models, preferences,
    (signal, advise, retry, refined) => ctx.bail('miorin/speech/transform', signal, advise, retry, refined))
  ctx.effect(() => {
    const unregister = ctx.speechToText.register(provider)
    for (const model of models) void model.preparation.inspect()
    return async () => {
      runtime.lifetime.abort()
      await Promise.all([unregister(), ...models.map(model => model.inspect())])
      await runtime.tail
      await Promise.all(models.map(model => model.worker.dispose()))
    }
  })
  registerManager(ctx, provider)
}
