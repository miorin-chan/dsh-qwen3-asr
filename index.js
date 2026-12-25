import { rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from './worker.js'
import { CATALOGS, MLX_MODELS, ModelStore } from './models.js'
import { installRuntime, runtimeReady, targetsFor } from './runtime.js'
import { openPreferences, parseHotwords, parseIdleTimeoutMs, registerManager } from './manager.js'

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

// Downloads may overlap a recording on another model. Only the shared inference queue
// owns worker transitions, so a switch cannot interrupt a running transcription or keep
// more than one worker process warm across engines.
class Runtime {
  constructor(config, target, coordinator) {
    this.target = target
    this.coordinator = coordinator
    this.lifetime = coordinator.lifetime
    this.native = target.backend === 'gguf'
    this.directory = config.runtimeDirectory ?? fileURLToPath(new URL(`./.${target.backend}-runtime/`, import.meta.url))
    if (this.native) {
      this.python = undefined
      this.managed = true
    } else {
      this.python = config.pythonPath ?? join(this.directory, target.venv, ...target.python)
      if (!isAbsolute(this.python)) throw new Error('Qwen3-ASR pythonPath must be an absolute path')
      this.managed = config.pythonPath == null
    }
    this.status = 'unchecked'
    this.store = new ModelStore({
      runtimeDirectory: this.directory,
      modelDirectory: this.native ? undefined : config.modelDirectory,
      dataRoot: config.dataRoot ?? (config.runtimeDirectory == null ? undefined : null),
    })
    this.models = []
  }

  get tail() { return this.coordinator.tail }
  set tail(value) { this.coordinator.tail = value }

  get current() { return this.coordinator.current }
  set current(value) { this.coordinator.current = value }

  get installing() { return this.coordinator.installing }
  set installing(value) { this.coordinator.installing = value }

  get selected() { return this.coordinator.selected }
  set selected(value) { this.coordinator.selected = value }

  check() {
    if (this.status === 'ready') return true
    return this.probe ?? this.track('checking', runtimeReady(this.target, this.python, this.lifetime.signal))
  }

  async install(signal) {
    if (!this.managed) throw new Error(`The configured pythonPath cannot run Qwen3-ASR with ${this.target.backend}`)
    await this.track('installing', installRuntime(this.target, this.directory, this.python, signal).then(() => true))
  }

  async track(status, probe) {
    this.status = status
    this.probe = probe
    try {
      const available = await probe
      if (available) this.status = 'ready'
      return available
    } finally {
      this.probe = undefined
      if (this.status !== 'ready') {
        this.status = this.native ? 'missingNative' : this.managed ? 'required' : 'invalidPython'
      }
    }
  }

  run(provider, signal, operation, waking = Boolean(operation)) {
    this.coordinator.clearIdleTimer()
    this.coordinator.pendingRuns++
    const result = this.coordinator.tail.then(async () => {
      signal.throwIfAborted()
      if (provider.removing) throw new Error('Model removal in progress')
      if (this.coordinator.current !== provider) {
        await this.coordinator.current?.worker.stop()
        signal.throwIfAborted()
        this.coordinator.current = provider
      }
      const setup = provider.preparation
      if (setup.snapshot().phase !== 'ready') {
        setup.set({ phase: waking ? 'waking' : 'loading', step: 'load', startedAt: Date.now() })
        const abort = () => { void provider.worker.stop() }
        signal.addEventListener('abort', abort, { once: true })
        try {
          await provider.worker.ensureStarted()
          signal.throwIfAborted()
          // Re-bind in case a GGUF GPU warmup exit cleared current before CPU retry succeeded.
          this.coordinator.current = provider
          setup.set({ phase: 'ready' })
        } catch (error) {
          await provider.worker.stop()
          if (!signal.aborted) this.status = 'unchecked'
          setup.set(signal.aborted ? { phase: 'standby' } : { phase: 'failed', message: error.message })
          throw error
        } finally {
          signal.removeEventListener('abort', abort)
        }
      }
      signal.throwIfAborted()
      return operation?.()
    })
    this.coordinator.tail = result.catch(() => {})
    return result.finally(() => {
      this.coordinator.pendingRuns--
      this.coordinator.scheduleIdleUnload()
    })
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
    // A warm worker can outlive shared files removed by another installation.
    if (this.downloading || this.waking || this.state.phase === 'waking') return
    // Stay in standby while verifying files so DSH keeps the active provider recordable.
    if (this.state.phase === 'standby' && runtime.selected === this.provider && !this.task) {
      this.wake()
      return
    }
    if (runtime.installing && runtime.installing !== this) throw new Error('Another model is being prepared')
    runtime.installing = this
    this.downloading = true
    // A click during the startup probe joins it and continues with explicit preparation.
    this.start(true)
  }

  wake() {
    const { runtime, model } = this.provider
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, runtime.lifetime.signal])
    this.controller = controller
    this.waking = true
    const task = (async () => {
      try {
        const { complete } = await runtime.store.inspect(model)
        signal.throwIfAborted()
        const ready = complete && await runtime.check()
        signal.throwIfAborted()
        if (!ready) {
          if (runtime.installing && runtime.installing !== this) {
            throw new Error('Another model is being prepared')
          }
          runtime.installing = this
          this.downloading = true
          // Clear this wake task before chaining so start(true) does not await itself.
          this.waking = false
          this.task = undefined
          await this.start(true)
          return
        }
        await runtime.run(this.provider, signal, undefined, true)
      } catch (error) {
        if (signal.aborted) {
          if (this.state.phase !== 'ready' && this.state.phase !== 'standby') {
            this.set({ phase: 'standby' })
          }
        } else if (this.state.phase !== 'failed') {
          this.set({ phase: 'failed', message: error.message })
        }
      }
    })().finally(() => {
      if (this.task !== task) return
      this.waking = false
      this.task = this.controller = undefined
    })
    this.task = task
    return task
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
    this.preparation = new Preparation(this)
    const gguf = runtime.target.backend === 'gguf'
    this.worker = new Worker({
      backend: runtime.target.backend,
      pythonPath: runtime.python,
      modelDirectory: () => runtime.store.directory(model),
      ...(gguf && { modelFile: model.files[0][0], cpuOnly: runtime.target.cpuOnly }),
      maxNewTokens: config.maxNewTokens ?? 2048,
      onExit: (error) => {
        if (this.runtime.coordinator.current === this) {
          this.runtime.coordinator.current = undefined
          this.runtime.coordinator.clearIdleTimer()
        }
        if (this.preparation.snapshot().phase !== 'ready') return
        if (error) runtime.status = 'unchecked'
        this.preparation.set(error ? { phase: 'failed', message: error.message } : { phase: 'standby' })
      },
    })
    this.info = {
      id: PROVIDER_ID, name: model.name, location: 'host-local',
      languages: this.formal ? ['auto', 'zh'] : LANGUAGES,
      downloadSources: [SOURCE],
      setupEstimate: {
        recommendedDiskBytes: model.bytes + (gguf ? 200_000_000 : 1_000_000_000),
        expectedMemoryBytes: model.bytes + 2_200_000_000,
        minimumMinutes: 1, maximumMinutes: 30,
      },
    }
  }

  get hotwords() { return this.runtime.coordinator.hotwords }

  inspect() { return this.preparation.task ?? Promise.resolve() }

  async transcribe(input, caller) {
    const signal = AbortSignal.any([caller, this.runtime.lifetime.signal])
    signal.throwIfAborted()
    if (this.removing) throw new Error('Model removal in progress')
    this.inFlight++
    if (this.runtime.coordinator.current === this) this.runtime.coordinator.clearIdleTimer()
    try {
      await this.inspect()
      signal.throwIfAborted()
      const state = this.preparation.snapshot()
      if (!['ready', 'standby', 'waking'].includes(state.phase)) {
        throw new Error(state.message ?? 'Prepare the model in Voice input settings.')
      }
      const transcript = await this.runtime.run(this, signal, async () => {
        const wavPath = join(tmpdir(), `dsh-qwen3-asr-${randomUUID()}.wav`)
        try {
          await writeFile(wavPath, input.audio, { flag: 'wx', mode: 0o600, signal })
          const { text, audioSeconds, inferenceSeconds } = await this.worker.transcribe({
            wavPath, language: this.formal ? 'zh' : input.language === 'auto' ? null : input.language,
            hotwords: [...this.runtime.coordinator.hotwords],
          }, signal)
          return { text: transcriptText(text), audioSeconds, inferenceSeconds }
        } finally {
          await rm(wavPath, { force: true })
        }
      })
      signal.throwIfAborted()
      return transcript
    } finally {
      this.inFlight--
      if (this.inFlight === 0) this.runtime.coordinator.scheduleIdleUnload()
    }
  }
}

// The original identity is a saved DSH preference. Changing a snapshot must
// neither add another voice entry nor force the caller to select a new one.
class VoiceInput {
  constructor(coordinator, runtimes, allModels, selectedBackend, defaultModelFor, preferences) {
    this.coordinator = coordinator
    this.runtimes = runtimes
    this.allModels = allModels
    this.selectedBackend = selectedBackend
    this.defaultModelFor = defaultModelFor
    this.preferences = preferences
    const listeners = new Set()
    this.notify = () => { for (const listener of listeners) listener() }
    for (const model of allModels) model.preparation.subscribe(() => {
      if (model === this.coordinator.selected) this.notify()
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

  get viewRuntime() { return this.runtimes.get(this.selectedBackend) }
  get runtime() { return this.viewRuntime }
  get models() { return this.viewRuntime.models }
  get active() { return this.coordinator.selected }
  get busy() { return !!this.coordinator.installing }
  get info() { return this.active.info }
  get hotwords() { return this.coordinator.hotwords }
  get hotwordsText() { return this.coordinator.hotwords.join(', ') }
  get idleTimeoutMs() { return this.coordinator.idleTimeoutMs }

  async saveIdleTimeout(ms) {
    const next = parseIdleTimeoutMs(ms)
    const prev = this.preferences.get('voice')
    await this.preferences.put('voice', {
      ...prev,
      model: prev?.model ?? this.active.model.id,
      idleTimeoutMs: next,
    })
    this.coordinator.idleTimeoutMs = next
    this.coordinator.scheduleIdleUnload()
    this.notify()
  }

  async saveHotwords(raw) {
    const list = parseHotwords(raw)
    const prev = this.preferences.get('voice')
    await this.preferences.put('voice', {
      ...prev,
      model: prev?.model ?? this.active.model.id,
      hotwords: list.join(', '),
    })
    this.coordinator.hotwords = list
    this.notify()
  }

  async save(model) {
    // Leave unowned fields of version 1 intact across model switches.
    const prev = this.preferences.get('voice')
    const backend = model.runtime.target.backend
    await this.preferences.put('voice', {
      ...prev,
      model: model.model.id,
      ...(prev?.backend !== undefined ? { backend } : {}),
    })
    this.coordinator.selected = model
    this.selectedBackend = backend
    this.notify()
  }

  async saveBackend(backend, nextSelected = this.active) {
    const prev = this.preferences.get('voice')
    await this.preferences.put('voice', { ...prev, model: nextSelected.model.id, backend })
    this.coordinator.selected = nextSelected
    this.selectedBackend = backend
    this.notify()
  }

  transcribe(input, signal) {
    return this.active.transcribe(input, signal)
  }
}

export const name = 'qwen3-asr-provider'
export const inject = ['speechToText', 'storageDomain']

// Cordis treats constructible callbacks as classes and would not await registration.
export async function apply(ctx, config = {}) {
  return registerVoice(ctx, config, targetsFor(process, config))
}

export async function registerVoice(ctx, config, targetOrTargets) {
  const targets = Array.isArray(targetOrTargets)
    ? targetOrTargets.filter(Boolean)
    : targetOrTargets ? [targetOrTargets] : []
  if (targets.length === 0) return registerManager(ctx)
  const configuredIdleTimeoutMs = parseIdleTimeoutMs(config.idleTimeoutMs ?? 300_000)
  const configuredHotwords = config.hotwords === undefined ? Object.freeze([]) : parseHotwords(config.hotwords)
  const coordinator = {
    lifetime: new AbortController(),
    tail: Promise.resolve(),
    current: undefined,
    installing: undefined,
    selected: undefined,
    hotwords: configuredHotwords,
    idleTimeoutMs: configuredIdleTimeoutMs,
    idleTimer: undefined,
    pendingRuns: 0,
    clearIdleTimer() {
      if (this.idleTimer !== undefined) {
        clearTimeout(this.idleTimer)
        this.idleTimer = undefined
      }
    },
    scheduleIdleUnload() {
      this.clearIdleTimer()
      if (this.idleTimeoutMs <= 0 || this.pendingRuns > 0 || this.lifetime.signal.aborted) return
      const active = this.current
      if (!active || active.inFlight > 0 || active.removing || active.preparation.snapshot().phase !== 'ready') return
      const timer = setTimeout(() => {
        if (this.idleTimer === timer) this.idleTimer = undefined
        if (this.pendingRuns > 0 || this.lifetime.signal.aborted) return
        const task = this.tail.then(async () => {
          if (this.pendingRuns > 0 || this.lifetime.signal.aborted) return
          const current = this.current
          if (!current || current !== active || current.inFlight > 0 || current.removing) return
          this.current = undefined
          await current.worker.stop()
          if (current.preparation.snapshot().phase === 'ready') {
            current.preparation.set({ phase: 'standby' })
          }
        })
        this.tail = task.catch(() => {})
      }, this.idleTimeoutMs)
      timer.unref?.()
      this.idleTimer = timer
    },
  }
  const runtimes = new Map()
  const allModels = []
  for (const target of targets) {
    const runtime = new Runtime(config, target, coordinator)
    const models = CATALOGS[target.backend].map(model => new Recognizer(model, runtime, config))
    runtime.models = models
    runtimes.set(target.backend, runtime)
    allModels.push(...models)
  }
  const defaultModelFor = async (runtime) => {
    if (runtime.target.backend === 'mlx') {
      const legacy = config.modelDirectory || (await runtime.store.inspect(MLX_MODELS[0]).catch(() => undefined))?.complete
      return legacy ? runtime.models[0] : runtime.models.find(item => item.model.id === 'qwen3-asr-0.6b-8bit')
    }
    return runtime.models[0]
  }
  const preferences = await openPreferences(ctx)
  const saved = preferences.get('voice')
  if (saved?.hotwords !== undefined) {
    coordinator.hotwords = parseHotwords(saved.hotwords)
  }
  if (saved?.idleTimeoutMs !== undefined) {
    coordinator.idleTimeoutMs = parseIdleTimeoutMs(saved.idleTimeoutMs)
  }
  const savedModel = saved?.model && allModels.find(item => item.model.id === saved.model)
  let selectedBackend
  if (saved?.backend && runtimes.has(saved.backend)) {
    selectedBackend = saved.backend
    coordinator.selected = savedModel ?? await defaultModelFor(runtimes.get(selectedBackend))
  } else if (savedModel) {
    coordinator.selected = savedModel
    selectedBackend = savedModel.runtime.target.backend
  } else if (config.backend && runtimes.has(config.backend)) {
    selectedBackend = config.backend
    coordinator.selected = await defaultModelFor(runtimes.get(selectedBackend))
  } else if ((config.pythonPath != null || config.modelDirectory != null) && targets.some(t => t.backend !== 'gguf')) {
    selectedBackend = targets.find(t => t.backend !== 'gguf').backend
    coordinator.selected = await defaultModelFor(runtimes.get(selectedBackend))
  } else {
    selectedBackend = targets[0].backend
    coordinator.selected = await defaultModelFor(runtimes.get(selectedBackend))
  }
  const provider = new VoiceInput(coordinator, runtimes, allModels, selectedBackend, defaultModelFor, preferences)
  ctx.effect(() => {
    const unregister = ctx.speechToText.register(provider)
    for (const model of allModels) void model.preparation.inspect()
    for (const runtime of runtimes.values()) {
      if (runtime.native && runtime.target.platform === process.platform && runtime.target.arch === process.arch) {
        void runtime.check()
      }
    }
    return async () => {
      coordinator.clearIdleTimer()
      coordinator.lifetime.abort()
      await Promise.all([unregister(), ...allModels.map(model => model.inspect())])
      await coordinator.tail
      await Promise.all(allModels.map(model => model.worker.dispose()))
    }
  })
  registerManager(ctx, provider)
}
