const valueSchema = {
  parse(value) {
    if (typeof value?.model !== 'string') throw new Error('Invalid voice preference')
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
  const { runtime, models } = voice
  const { store, lifetime } = runtime
  const selected = () => speech.snapshot().selection.providerId === voice.info.id
  let mutation

  async function catalog() {
    const files = await Promise.all(models.map(item => store.inspect(item.model).catch(() => null)))
    const using = selected()
    return {
      backend: runtime.target.backend, runtime: runtime.status, using, busy: !!runtime.installing || !!mutation,
      models: models.map((item, index) => {
        const { id, name, bytes } = item.model
        const file = files[index]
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
    await runtime.run(item, lifetime.signal)
    lifetime.signal.throwIfAborted()
    await voice.save(item)
  }

  async function run(input, allowRemoval = false) {
    lifetime.signal.throwIfAborted()
    const action = input?.action
    if (action === 'list') return catalog()
    if (!ACTIONS.includes(action) && !(allowRemoval && action === 'remove')) throw error('invalid', 'Unknown operation.')
    const item = models.find(entry => entry.model.id === input.id)
    if (!item) throw error('invalid', 'Unknown model.')
    if (action === 'cancel') {
      if (item.preparation.downloading) await item.preparation.cancel()
    } else if (mutation || (runtime.installing && runtime.installing !== item?.preparation)) {
      throw busy()
    } else if (action === 'prepare') {
      item.preparation.prepare()
    } else {
      if (runtime.installing) throw busy()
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
  ctx.inject(['tools', 'sandboxPolicy'], child => {
    child.effect(() => child.tools.register({
      name: 'qwen3_asr_models',
      description: 'List local speech models, runtime status and download progress. Full access is required to prepare, cancel, select or use Qwen for voice input. Deletion requires confirmation in the plugin page.',
      parameters: {
        type: 'object', required: ['action'], additionalProperties: false,
        properties: {
          action: { type: 'string', enum: voice ? ACTIONS : ['list'] },
          ...(voice && { id: { type: 'string', enum: voice.models.map(item => item.model.id), description: 'Model for prepare, cancel, select or use.' } }),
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
