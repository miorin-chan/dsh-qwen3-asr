import { randomUUID } from 'node:crypto'
import { mergeTerms, termKey, validateTerms } from './glossary.js'
import { bundledGlossary, currentSource, prepareSource, updateSource } from './glossary-source.js'

function fail(code) {
  throw Object.assign(new Error(code), { code })
}

function schema(parse) {
  return { parse, safeParse(value) {
    try { return { success: true, data: parse(value) } } catch (error) { return { success: false, error } }
  } }
}

function layer(value) {
  if (!value || typeof value.rev !== 'string' || !value.rev) fail('invalid')
  return { rev: value.rev, rules: validateTerms(value.rules) }
}

const empty = { rev: '0', rules: [] }
const spec = {
  name: 'qwen3_glossary', version: 1,
  global: {
    initial: { ...empty, enabled: true },
    schema: schema(value => {
      if (typeof value?.enabled !== 'boolean') fail('invalid')
      if (value.snapshot) prepareSource(value.snapshot)
      return { ...layer(value), enabled: value.enabled, ...(value.snapshot && { snapshot: value.snapshot }) }
    }),
  },
  tables: { workspaces: { valueSchema: schema(layer) } },
}

function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
}

// The host, never the active window or a client-supplied directory, owns membership.
async function workspaceFor(ctx, sessionId) {
  if (!validId(sessionId)) fail('invalid')
  const lookup = () => ctx.workspaceRegistry.list().filter(ws => ws.sessionIds.includes(sessionId))
  let entries = lookup()
  if (!entries.length) {
    if (!(await ctx.sessionPersistence.stat(sessionId))) fail('unavailable')
    entries = lookup()
  }
  if (entries.length > 1) fail('unavailable')
  return entries[0]?.id ?? null
}

export async function openGlossary(ctx, refresh = updateSource) {
  const bundled = bundledGlossary()
  const domain = await ctx.storageDomain.open(spec)
  const local = domain.table('workspaces')
  let global = domain.global.get()
  let snapshot = currentSource(bundled, global.snapshot)
  let base = prepareSource(snapshot)
  const lifetime = new AbortController()
  let tail = Promise.resolve()

  function read(id) {
    if (id !== null && (!validId(id) || !ctx.workspaceRegistry.get(id))) fail('changed')
    const workspace = id === null ? empty : local.get(id) ?? empty
    const version = JSON.stringify([id, base.info.name, global.rev, workspace.rev])
    return { version, workspace, defaults: global.enabled ? base.rules : [] }
  }

  function list(workspaceId) {
    const { version, workspace, defaults } = read(workspaceId)
    return {
      workspaceId, version,
      workspaces: ctx.workspaceRegistry.list().map(({ id, title, path }) => ({ id, title, path })),
      rules: (workspaceId === null ? global : workspace).rules,
      inherited: mergeTerms(defaults, workspaceId === null ? [] : global.rules, []),
      base: { ...base.info, enabled: global.enabled },
    }
  }

  async function run(input, signal = lifetime.signal) {
    const { action, workspaceId: id, sessionId, version } = input ?? {}
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    if (action === 'resolve' || action === 'check') {
      const workspaceId = await workspaceFor(ctx, sessionId)
      const state = read(workspaceId)
      if (action === 'check') {
        if (workspaceId !== id || version !== state.version) fail('changed')
        return { workspaceId, version }
      }
      return { workspaceId, version: state.version, rules: mergeTerms(state.defaults, global.rules, state.workspace.rules) }
    }
    if (id !== null && !validId(id)) fail('invalid')
    if (action === 'list') return list(id)
    if (action !== 'save' && !(['base', 'update'].includes(action) && id === null)) fail('invalid')
    if (action === 'base' && typeof input.enabled !== 'boolean') fail('invalid')
    if (version !== read(id).version) fail('changed')
    const rules = action === 'save' ? validateTerms(input.rules) : undefined
    // Downloads never hold up an edit. Compare both revisions again inside the
    // write queue before publishing either a new release or a personal edit.
    const updated = action === 'update' ? await refresh(snapshot, AbortSignal.any([signal, lifetime.signal])) : undefined
    const write = tail.then(async () => {
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      if (version !== read(id).version) fail('changed')
      const rev = randomUUID()
      if (id !== null) {
        await local.put(id, { rev, rules })
      } else if (action !== 'update' || updated !== snapshot) {
        const next = { ...global, rev }
        if (action === 'save') next.rules = rules
        if (action === 'base') next.enabled = input.enabled
        if (action === 'update') next.snapshot = updated
        const prepared = updated ? prepareSource(updated) : base
        await domain.global.set(next)
        global = next
        base = prepared
        if (updated) snapshot = updated
      }
      return list(id)
    })
    tail = write.catch(() => {})
    return write
  }
  return { run, async close() {
    lifetime.abort()
    await tail
    await domain.close()
  } }
}

// DSH's exact Fetch routes accept authenticated owner peers only.
export function glossaryRoute(store) {
  const headers = { 'Cache-Control': 'no-store' }
  return {
    path: '/api/qwen3-asr/glossary', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return Response.json({ error: 'invalid' }, { status: 415, headers })
      }
      try {
        const body = await request.text()
        if (body.length > 512 * 1024) fail('limit')
        const value = await store.run(JSON.parse(body), request.signal)
        return Response.json(value, { headers })
      } catch (error) {
        const status = { invalid: 400, duplicate: 400, cycle: 400, limit: 400, changed: 409, update: 502 }
        const code = error instanceof SyntaxError ? 'invalid' : Object.hasOwn(status, error?.code) ? error.code : 'unavailable'
        return Response.json({ error: code }, { status: status[code] ?? 503, headers })
      }
    },
  }
}

export function glossaryTool(ctx, store) {
  return {
    name: 'qwen3_asr_glossary',
    description: 'Manage dictation spelling in this profile or current workspace. Requires full access. List first and pass the returned version. Put sets a spelling, disable masks an inherited spelling, remove restores inheritance. Base and update are global only.',
    parameters: {
      type: 'object', required: ['action', 'scope'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'put', 'disable', 'remove', 'base', 'update'] },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        version: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
        enabled: { type: 'boolean' }, query: { type: 'string' },
      },
    },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute(input, exec) {
      const session = exec.agent?.session
      if (!session || ctx.sandboxPolicy.resolve({ session }).mode !== 'danger-full-access') fail('denied')
      if (!['global', 'workspace'].includes(input.scope)) fail('invalid')
      const workspaceId = input.scope === 'global' ? null : await workspaceFor(ctx, session.id)
      if (input.scope === 'workspace' && !workspaceId) fail('unavailable')
      const run = options => store.run({ ...options, workspaceId }, exec.signal)
      let view = await run({ action: 'list' })
      const { action, version, from, to } = input
      if (action === 'update' || action === 'base') view = await run({ action, version, enabled: input.enabled })
      else if (action !== 'list') {
        if (!['put', 'remove', 'disable'].includes(action) || typeof from !== 'string' || !from.trim()) fail('invalid')
        const rules = view.rules.filter(item => termKey(item.from) !== termKey(from))
        if (action === 'remove' && rules.length === view.rules.length) fail('invalid')
        if (action === 'put') rules.push({ from, to: to ?? from })
        if (action === 'disable') rules.push({ from, to: null })
        view = await run({ action: 'save', rules, version })
      }
      const query = termKey(input.query ?? '')
      const match = rule => [rule.from, rule.to].some(value => value && termKey(value).includes(query))
      return JSON.stringify({ version: view.version, base: view.base, rules: view.rules.filter(match),
        ...(query && { inherited: view.inherited.filter(match).slice(0, 50) }) })
    },
  }
}

export function registerGlossary(ctx) {
  ctx.inject(['storageDomain', 'workspaceRegistry', 'sessionPersistence'], function glossary(scope) {
    // Install the route synchronously so a draft mounted during startup waits
    // for storage instead of permanently missing its initial lookup.
    const ready = openGlossary(scope).catch(() => {
      scope.logger.warn('Could not open the dictation glossary')
      return undefined
    })
    const store = { async run(input, signal) {
      const service = await ready
      if (!service) fail('unavailable')
      return service.run(input, signal)
    } }
    scope.effect(() => async () => (await ready)?.close())
    scope.inject(['connection'], child => {
      child.effect(() => child.connection.fetch.register(glossaryRoute(store)))
    })
    scope.inject(['tools', 'sandboxPolicy', 'workspaceRegistry', 'sessionPersistence'], child => {
      child.effect(() => child.tools.register(glossaryTool(child, store)))
    })
  })
}
