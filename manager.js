import { parseIdleTimeoutMs as validateIdleTimeoutMs } from '@miorin/local-model-cache'

export const MAX_HOTWORDS = 32
export const MAX_HOTWORD_LENGTH = 64
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const HOTWORD_SEPARATORS = /[,\uff0c\u3001;\uff1b\r\n]+/

export function parseHotwords(raw) {
  if (typeof raw !== 'string') throw new Error('Hotwords must be a string.')
  if (CONTROL_CHARS.test(raw)) throw new Error('Hotwords cannot contain control characters.')
  const seen = new Set()
  const list = []
  for (const part of raw.split(HOTWORD_SEPARATORS)) {
    const term = part.trim().replace(/[ \t]+/g, ' ')
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    if (term.length > MAX_HOTWORD_LENGTH) {
      throw new Error(`Each hotword must be at most ${MAX_HOTWORD_LENGTH} characters.`)
    }
    seen.add(key)
    list.push(term)
  }
  if (list.length > MAX_HOTWORDS) {
    throw new Error(`Enter at most ${MAX_HOTWORDS} hotwords.`)
  }
  return Object.freeze(list)
}

export function parseIdleTimeoutMs(value) {
  return validateIdleTimeoutMs(value, 'Qwen3-ASR idleTimeoutMs')
}

const BACKENDS = ['gguf', 'mlx', 'onnx']
const valueSchema = {
  parse(value) {
    if (typeof value?.model !== 'string') throw new Error('Invalid voice preference')
    if (value.backend !== undefined && !BACKENDS.includes(value.backend)) {
      throw new Error('Invalid voice backend preference')
    }
    if (value.hotwords !== undefined) parseHotwords(value.hotwords)
    if (value.idleTimeoutMs !== undefined) parseIdleTimeoutMs(value.idleTimeoutMs)
    return value
  },
  safeParse(value) {
    try { return { success: true, data: this.parse(value) } } catch (error) { return { success: false, error } }
  },
}

// Persist the model choice in this profile. The model inventory always
// comes from disk, even for a snapshot downloaded by the old single-model build.
export async function openPreferences(ctx) {
  const domain = await ctx.storageDomain.open({
    name: 'qwen3_asr', version: 1, tables: { choices: { valueSchema } },
  })
  ctx.effect(() => () => domain.close())
  return domain.table('choices')
}

const ACTIONS = ['list', 'prepare', 'cancel', 'select', 'use']
const error = (code, message) => Object.assign(new Error(message), { code })
const busy = () => error('busy', 'Wait for the current model operation to finish.')

export function createManager(speech, voice) {
  if (!voice) {
    return {
      async run(input) {
        if (input?.action !== 'list') throw error('invalid', 'Unsupported Qwen3-ASR platform.')
        return { backend: 'unsupported', using: false, busy: false, models: [] }
      },
      settled() {},
    }
  }
  const { lifetime } = voice.coordinator
  const selected = () => speech.snapshot().selection.providerId === voice.info.id
  let mutation

  async function catalog() {
    const currentRuntime = voice.runtime
    const allFiles = await Promise.all(voice.allModels.map(item => item.runtime.store.inspect(item.model).catch(() => null)))
    const fileByItem = new Map(voice.allModels.map((item, index) => [item, allFiles[index]]))
    const storedBytes = allFiles.reduce((sum, file) => sum + (file?.bytes ?? 0), 0)
    const using = selected()
    const multi = voice.runtimes.size > 1
    return {
      backend: currentRuntime.target.backend,
      runtime: currentRuntime.status,
      using,
      busy: !!voice.busy || !!mutation,
      hotwords: voice.hotwordsText,
      idleTimeoutMs: voice.idleTimeoutMs,
      ...(multi && { backends: [...voice.runtimes.keys()], storedBytes }),
      ...(currentRuntime.target.accelerator && { accelerator: currentRuntime.target.accelerator }),
      ...(voice.active.runtime !== currentRuntime && {
        activeModel: {
          id: voice.active.model.id,
          name: voice.active.model.name,
          backend: voice.active.runtime.target.backend,
        },
      }),
      models: currentRuntime.models.map((item) => {
        const { id, name, bytes } = item.model
        const { store } = item.runtime
        const file = fileByItem.get(item)
        const state = item.preparation.snapshot()
        const active = voice.active === item
        const protectedModel = active && using && file?.complete
        return {
          id, name, bytes, active, installed: file?.bytes ?? 0, complete: file?.complete ?? false,
          removable: !!file?.removable && !protectedModel && !item.inFlight,
          external: store.external(item.model), location: store.location(item.model), preparing: !!item.preparation.downloading,
          phase: !file ? 'failed' : item.removing ? 'removing' : state.phase,
          ...(state.phase === 'downloading' && { completed: state.completedBytes, total: state.totalBytes }),
          ...(state.phase === 'failed' && { message: state.message.slice(0, 360) }),
        }
      }),
    }
  }

  async function change(input, item) {
    const { action } = input
    const { store } = item.runtime
    const info = await store.inspect(item.model)
    lifetime.signal.throwIfAborted()
    if (action === 'remove') {
      if (!info.removable || input.confirmBytes !== info.bytes) throw error('protected', 'Check the installed files before removing this model.')
      const guard = () => {
        lifetime.signal.throwIfAborted()
        if (item.inFlight || item.preparation.task || (item === voice.active && selected() && info.complete)) throw busy()
      }
      guard()
      item.removing = true
      try {
        await item.worker.stop()
        await store.remove(item.model, guard, input.confirmBytes)
        item.preparation.set({ phase: 'unprepared' })
      } finally {
        item.removing = false
      }
      return
    }
    if (!info.complete || !['ready', 'standby'].includes(item.preparation.snapshot().phase)) {
      throw error('prepare', 'Download and prepare this model first.')
    }
    if (action === 'use') {
      if (item !== voice.active) throw error('changed', 'The selected model changed. Refresh the list.')
      return speech.configure({ providerId: voice.info.id })
    }
    // Warm the replacement first. An invalid snapshot or a failed profile write
    // leaves the old model selected and able to wake on its next recording.
    await item.runtime.run(item, lifetime.signal)
    lifetime.signal.throwIfAborted()
    await voice.save(item)
  }

  async function switchBackend(backend) {
    const activeInfo = await voice.active.runtime.store.inspect(voice.active.model)
    lifetime.signal.throwIfAborted()
    let nextActive = voice.active
    if (!activeInfo.complete) {
      const targetRuntime = voice.runtimes.get(backend)
      const targetFiles = await Promise.all(targetRuntime.models.map(item => targetRuntime.store.inspect(item.model).catch(() => null)))
      lifetime.signal.throwIfAborted()
      const completeIndex = targetFiles.findIndex(file => file?.complete)
      nextActive = completeIndex >= 0 ? targetRuntime.models[completeIndex] : await voice.defaultModelFor(targetRuntime)
      if (nextActive !== voice.active) await voice.active.worker.stop()
    }
    await voice.saveBackend(backend, nextActive)
  }

  async function run(input, allowRemoval = false) {
    lifetime.signal.throwIfAborted()
    const action = input?.action
    if (action === 'list') return catalog()
    if (action === 'backend') {
      if (typeof input?.backend !== 'string' || !voice.runtimes.has(input.backend)) {
        throw error('invalid', 'Unknown backend.')
      }
      if (mutation || voice.busy) throw busy()
      mutation = switchBackend(input.backend)
      try { await mutation } finally { mutation = undefined }
      return catalog()
    }
    if (action === 'hotwords') {
      if (typeof input?.hotwords !== 'string') throw error('invalid', 'Invalid hotwords.')
      try { parseHotwords(input.hotwords) } catch (failure) { throw error('invalid', failure.message) }
      if (mutation) throw busy()
      if (input.confirmHotwords !== undefined && input.confirmHotwords !== voice.hotwordsText) {
        throw error('changed', 'The hotword list changed. Review it before clearing.')
      }
      mutation = voice.saveHotwords(input.hotwords)
      try { await mutation } finally { mutation = undefined }
      return catalog()
    }
    if (action === 'idle') {
      let next
      try { next = parseIdleTimeoutMs(input?.idleTimeoutMs) } catch (failure) { throw error('invalid', failure.message) }
      if (mutation) throw busy()
      mutation = voice.saveIdleTimeout(next)
      try { await mutation } finally { mutation = undefined }
      return catalog()
    }
    if (!ACTIONS.includes(action) && !(allowRemoval && action === 'remove')) throw error('invalid', 'Unknown operation.')
    const item = voice.allModels.find(entry => entry.model.id === input.id)
    if (!item) throw error('invalid', 'Unknown model.')
    if (action === 'cancel') {
      if (item.preparation.downloading) await item.preparation.cancel()
    } else if (mutation || (voice.busy && voice.coordinator.installing !== item?.preparation)) {
      throw busy()
    } else if (action === 'prepare') {
      item.preparation.prepare({ download: true })
    } else {
      if (voice.busy) throw busy()
      mutation = change(input, item)
      try { await mutation } finally { mutation = undefined }
    }
    return catalog()
  }
  return { run, settled: () => mutation?.catch(() => {}) }
}

export function managerRoute(manager) {
  const headers = { 'Cache-Control': 'no-store' }
  return {
    path: '/api/qwen3-asr/models', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return Response.json({ error: 'invalid' }, { status: 415, headers })
      }
      const input = request.method === 'GET' ? { action: 'list' } : await request.json().catch(() => null)
      try {
        return Response.json(await manager.run(input, true), { headers })
      } catch (failure) {
        const code = ['invalid', 'protected', 'busy', 'prepare', 'changed'].includes(failure.code) ? failure.code : 'failed'
        const catalog = code === 'invalid' ? undefined : await manager.run({ action: 'list' }).catch(() => undefined)
        return Response.json({ error: code, catalog }, { status: code === 'invalid' ? 400 : 409, headers })
      }
    },
  }
}

export function registerManager(ctx, voice) {
  const manager = createManager(ctx.speechToText, voice)
  ctx.effect(() => () => manager.settled())
  ctx.inject(['connection'], child => {
    child.effect(() => child.connection.fetch.register(managerRoute(manager)))
  })
  const multi = !!voice && voice.runtimes.size > 1
  const baseActions = voice ? [...ACTIONS, 'hotwords', 'idle'] : ['list']
  const toolActions = multi ? [...baseActions, 'backend'] : baseActions
  ctx.inject(['tools', 'sandboxPolicy'], child => {
    child.effect(() => child.tools.register({
      name: 'qwen3_asr_models',
      description: 'List local speech models, runtime status, recognition hotwords, idle unload timeout and download progress. Full access is required to prepare, cancel, select, switch engines, update hotwords, set idle unload or use Qwen for voice input. Deletion requires confirmation in the plugin page.',
      parameters: {
        type: 'object', required: ['action'], additionalProperties: false,
        properties: {
          action: { type: 'string', enum: toolActions },
          ...(multi && { backend: { type: 'string', enum: [...voice.runtimes.keys()], description: 'Inference engine for the backend action.' } }),
          ...(voice && {
            id: { type: 'string', enum: voice.allModels.map(item => item.model.id), description: 'Model for prepare, cancel, select or use.' },
            hotwords: { type: 'string', description: 'Comma-separated recognition terms (prefer English proper nouns) for the hotwords action.' },
            idleTimeoutMs: { type: 'integer', minimum: 0, maximum: 2_147_483_647, description: 'Milliseconds before unloading an idle worker (0 keeps it loaded) for the idle action.' },
          }),
        },
      },
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        if (args?.action !== 'list' && child.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {}).mode !== 'danger-full-access') {
          throw new Error('Manage local voice models in the Qwen3-ASR plugin page.')
        }
        return JSON.stringify(await manager.run(args))
      },
    }))
  })
}
