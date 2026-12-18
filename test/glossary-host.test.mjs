import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { glossaryRoute, glossaryTool, openGlossary } from '../glossary-host.js'
import { compileTerms } from '../glossary.js'

function fixture() {
  const spaces = [
    { id: 'a', title: 'Same', path: '/a', sessionIds: ['sa'] },
    { id: 'b', title: 'Same', path: '/b', sessionIds: ['sb'] },
  ]
  const records = new Map()
  let global, rejectWrite = false
  const ctx = {
    workspaceRegistry: { list: () => spaces, get: id => spaces.find(s => s.id === id) },
    sessionPersistence: { stat: async id => id === 'single' ? { header: { id } } : undefined },
    sandboxPolicy: { resolve: ({ session }) => ({ mode: session.mode }) },
    storageDomain: { async open(spec) {
      assert.equal(spec.name, 'qwen3_glossary')
      return {
        global: {
          get: () => global ?? spec.global.initial,
          async set(value) { if (rejectWrite) throw Error('disk full'); global = spec.global.schema.parse(value) },
        },
        table: name => ({ get: key => records.get(key), async put(key, v) { records.set(key, spec.tables[name].valueSchema.parse(v)) } }),
        async close() {},
      }
    } },
  }
  return { ctx, spaces, failWrites: () => { rejectWrite = true } }
}

const list = (store, workspaceId = null) => store.run({ action: 'list', workspaceId })
async function save(store, workspaceId, rules) {
  return store.run({ action: 'save', workspaceId, rules, version: (await list(store, workspaceId)).version })
}
const resolve = (store, sessionId) => store.run({ action: 'resolve', sessionId })
const check = (store, sessionId, { workspaceId, version }) => store.run({ action: 'check', sessionId, workspaceId, version })
const term = (from, to) => ({ from, to })

test('workspaces inherit global spellings, isolate overrides, mask and restore across reopens', async () => {
  const { ctx, spaces } = fixture()
  let store = await openGlossary(ctx)
  const initial = await resolve(store, 'sa')
  const global = await save(store, null, [term('ios', 'Ios'), term('Deep Seek Harness', 'DeepSeek Harness')])
  await assert.rejects(check(store, 'sa', initial), { code: 'changed' })
  await save(store, 'a', [term('ios', 'IOS'), term('github', null)])
  await save(store, 'b', [term('apple', 'Apple')])
  spaces[0].title = 'New Title'
  await store.close()
  store = await openGlossary(ctx)
  const a = await resolve(store, 'sa'), b = await resolve(store, 'sb')
  const draft = 'ios 和 github 上的 Deep Seek Harness、apple。'
  const corrected = view => compileTerms(view.rules).match(draft).map(rule => rule.to)
  assert.deepEqual(corrected(a), ['IOS', 'DeepSeek Harness'])
  assert.deepEqual(corrected(b), ['Ios', 'GitHub', 'DeepSeek Harness', 'Apple'])
  assert.deepEqual(corrected(await resolve(store, 'single')), ['Ios', 'GitHub', 'DeepSeek Harness'])
  assert.ok(!a.rules.some(rule => rule.from === 'apple'))
  await check(store, 'sa', a)
  await assert.rejects(check(store, 'sb', a), { code: 'changed' })
  await save(store, 'a', [])
  await assert.rejects(check(store, 'sa', a), { code: 'changed' })
  assert.deepEqual(corrected(await resolve(store, 'sa')), ['Ios', 'GitHub', 'DeepSeek Harness'])
  await store.run({ action: 'base', workspaceId: null, enabled: false, version: global.version })
  assert.deepEqual(corrected(await resolve(store, 'sb')), ['Ios', 'DeepSeek Harness', 'Apple'])
  await assert.rejects(check(store, 'sb', b), { code: 'changed' })
  await assert.rejects(resolve(store, 'absent'), { code: 'unavailable' })
  spaces[1].sessionIds.push('sa')
  await assert.rejects(resolve(store, 'sa'), { code: 'unavailable' })
  spaces.shift()
  await assert.rejects(list(store, 'a'), { code: 'changed' })
  await store.close()
})

test('parallel writes, pending updates, failed storage and malformed requests preserve user choices', async () => {
  const { ctx, failWrites } = fixture()
  let finish
  const store = await openGlossary(ctx, previous => new Promise(resolve => { finish = () => resolve(previous) }))
  const route = glossaryRoute(store)
  const post = (body, type = 'application/json') => route.fetch(new Request('http://localhost' + route.path, {
    method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body),
  }))
  const version = (await list(store)).version
  const command = { action: 'save', version, workspaceId: null, rules: [term('ios', 'Ios')] }
  assert.equal((await post(command, 'text/plain')).status, 415)
  assert.equal((await post({ ...command, rules: [term('foo', 'Bar'), term('Foo', null)] })).status, 400)
  const waiting = post({ action: 'update', version, workspaceId: null })
  const results = await Promise.all([post(command), post({ ...command, rules: [] })])
  assert.deepEqual(results.map(r => r.status), [200, 409])
  assert.equal(results[0].headers.get('cache-control'), 'no-store')
  finish()
  assert.equal((await waiting).status, 409)
  const saved = await list(store)
  failWrites()
  assert.equal((await post({ ...command, version: saved.version, rules: [] })).status, 503)
  assert.deepEqual(await list(store), saved)
  await store.close()
})

test('installing a release keeps personal spellings, masks and the disabled setting across restarts', async () => {
  const { ctx } = fixture()
  const store = await openGlossary(ctx, async previous => {
    const next = structuredClone(previous)
    next.software.version = '9.3.0'
    next.software.words.futuretool = 'FutureTool'
    return next
  })
  const global = await save(store, null, [term('github', 'Github')])
  await save(store, 'a', [term('qwen', null)])
  const off = await store.run({ action: 'base', enabled: false, workspaceId: null, version: global.version })
  const before = await resolve(store, 'sa')
  const tool = glossaryTool(ctx, store)
  const result = JSON.parse(await tool.execute({ action: 'update', scope: 'global', version: off.version },
    { agent: { session: { id: 'sa', mode: 'danger-full-access' } } }))
  assert.equal(result.base.enabled, false)
  assert.match(result.base.name, /9\.3\.0/)
  await assert.rejects(check(store, 'sa', before), { code: 'changed' })
  await store.close()
  const reopened = await openGlossary(ctx)
  assert.deepEqual((await list(reopened)).base, result.base)
  assert.deepEqual((await list(reopened)).rules, global.rules)
  await reopened.run({ action: 'base', enabled: true, workspaceId: null, version: result.version })
  const effective = compileTerms((await resolve(reopened, 'sa')).rules)
  assert.deepEqual(effective.match('github qwen futuretool').map(x => x.to), ['Github', 'FutureTool'])
  await reopened.close()
})

test('tool requires full access and uses the same current-workspace store and version checks', async () => {
  const { ctx } = fixture()
  const store = await openGlossary(ctx)
  const tool = glossaryTool(ctx, store)
  const call = async (args, mode = 'danger-full-access') => JSON.parse(await tool.execute({ scope: 'workspace', ...args },
    { agent: { session: { id: 'sa', mode } }, signal: new AbortController().signal }))
  await assert.rejects(call({ action: 'list' }, 'workspace-write'), { code: 'denied' })
  const mixed = await call({ action: 'list', query: 'IP 地址' })
  assert.deepEqual(mixed.inherited.map(item => item.to), ['IP地址'])
  const { version } = await call({ action: 'list' })
  const added = await call({ action: 'put', version, from: 'Git Hub', to: 'GitHub' })
  assert.deepEqual(added.rules, (await list(store, 'a')).rules)
  assert.deepEqual((await list(store, 'b')).rules, [])
  await assert.rejects(call({ action: 'remove', version, from: 'Git Hub' }), { code: 'changed' })
  const muted = await call({ action: 'disable', version: added.version, from: 'GitHub' })
  assert.equal(muted.rules[1].to, null)
  assert.deepEqual((await call({ action: 'remove', version: muted.version, from: 'GitHub' })).rules, added.rules)
  await store.close()
})

test('desktop owner route, independent same-name workspaces, durable reload and cleanup', {
  skip: !process.env.QWEN3_GLOSSARY_DESKTOP && 'Run under the DSH desktop Node runtime', timeout: 20000,
}, async t => {
  const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { Context } = load('@deepseek-ai/cordis')
  const { WorkspaceRegistry } = load('@deepseek-ai/dsh-workspace')
  const qwen = await import('../index.js')
  const dir = await mkdtemp(join(tmpdir(), 'qwen-glossary-test-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    assert.ok(dir.startsWith(join(tmpdir(), 'qwen-glossary-test-')) && dir !== tmpdir())
    await rm(dir, { recursive: true, force: true })
  })
  const sessions = ['A', 'B'].map(name => ({ header: {
    id: randomUUID(), version: 1, createdAt: Date.now(), isSeeded: false, cwd: join(dir, name),
  } }))
  for (const { header } of sessions) await mkdir(header.cwd)
  ctx.provide('sessionPersistence', { list: async () => sessions, stat: async id => sessions.find(s => s.header.id === id) })
  ctx.provide('systemPrompt', { tools: () => () => {} })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  for (const [name, config] of [['storage'], ['storage-json', { root: join(dir, 'store') }], ['storage-domain', { backend: 'json' }],
    ['experimental-speech-to-text', { defaultProvider: 'qwen3-asr-1.7b' }], ['client-connection', {}], ['tools', {}]]) {
    const p = load('@deepseek-ai/dsh-' + name)
    await ctx.plugin(p.default ?? p, config)
  }
  await ctx.plugin(WorkspaceRegistry, {})
  const connection = ctx.get('connection')
  const handler = connection.createSharedFetchHandler('/api')
  const post = (body, peer = connection.browserPeer) => handler.fetch(new Request('http://localhost/api/qwen3-asr/glossary', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), peer)
  const run = async body => {
    const res = await post(body)
    const text = await res.text()
    assert.equal(res.status, 200, text.slice(0, 120))
    return JSON.parse(text)
  }
  const config = { runtimeDirectory: join(dir, 'audio') }
  const registered = ctx.get('workspaceRegistry').list()
  await Promise.all(registered.map(ws => ws.setTitle('Same')))
  const [a, b] = sessions.map(s => registered.find(ws => ws.sessionIds.includes(s.header.id)))
  const mounted = await ctx.plugin(qwen, config)
  const request = { action: 'list', workspaceId: null }
  assert.equal((await post(request, { principal: { kind: 'guest' } })).status, 403)
  const store = { run }
  const { count, speechCount, mixedCount } = (await list(store)).base
  assert.deepEqual([count, speechCount, mixedCount], [845, 72, 101])
  await save(store, null, [term('global', 'Global')])
  await save(store, a.id, [term('apple', 'Apple'), term('mac版本', null), term('单元侧试', '测试项')])
  const tool = ctx.get('tools').registered('qwen3_asr_glossary')
  const exec = { agent: { session: { id: b.sessionIds[0] } }, signal: t.signal }
  await tool.execute({ action: 'put', scope: 'workspace', from: 'canvas', to: 'Canvas', version: (await list(store, b.id)).version }, exec)
  await mounted.dispose()
  assert.equal((await post(request)).status, 404)
  const restarted = await ctx.plugin(qwen, config)
  for (const [ws, expected] of [[a, 'Apple'], [b, 'Canvas']]) {
    const view = await resolve(store, ws.sessionIds[0])
    assert.equal(view.workspaceId, ws.id)
    const index = compileTerms(view.rules)
    assert.deepEqual(index.match('global apple canvas').map(rule => rule.to), ['Global', expected])
    assert.deepEqual(index.match('mac 版本和单元侧试').map(rule => [rule.to, rule.preselect]),
      ws === a ? [['测试项', false]] : [['Mac 版本', true], ['单元测试', false]])
  }
  await restarted.dispose()
  assert.equal((await post(request)).status, 404)
})
