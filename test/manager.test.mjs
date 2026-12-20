import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apple, mount } from '../fixtures/host.mjs'
import { MLX_MODELS } from '../models.js'

const [legacy, other, small, tiny, formal] = MLX_MODELS
const audio = new Uint8Array(44)
const defaults = { language: 'auto', audio }
const turn = () => new Promise(resolve => setImmediate(resolve))

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'qwen-manager-'))
  const host = await mount({ runtimeDirectory: root }, undefined, apple)
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  const { voice, tool } = host
  await Promise.all(voice.models.map(entry => entry.inspect()))
  const { runtime } = voice
  const installed = new Set()
  t.mock.method(runtime, 'check', async () => true)
  t.mock.method(runtime.store, 'inspect', async model => {
    const complete = installed.has(model)
    return { complete, bytes: complete ? model.bytes : 0, removable: complete }
  })
  t.mock.method(runtime.store, 'remove', async (model, guard) => { guard(); installed.delete(model) })
  const recognizer = model => voice.models.find(item => item.model === model)
  const available = (...models) => {
    for (const model of models) {
      installed.add(model)
      const item = recognizer(model)
      item.preparation.set({ phase: 'standby' })
      t.mock.method(item.worker, 'ensureStarted', async () => {})
    }
  }
  const invoke = async args => JSON.parse(await tool.execute(args, { signal: t.signal }))
  return { ...host, invoke, available, recognizer, installed, runtime }
}

test('the owner route and agent share a catalog, validate inputs and reserve deletion for the UI', async t => {
  const { request, route, ctx, voice, invoke, installed, available } = await fixture(t)
  const initial = await request()
  assert.equal(initial.models.length, MLX_MODELS.length)
  assert.deepEqual(initial.models.filter(m => m.active).map(m => m.id), [small.id])
  assert.equal(initial.using, false)
  assert.ok(!('cleanup' in initial))
  assert.deepEqual(await invoke({ action: 'list' }), initial)
  assert.equal((await route.fetch(new Request('http://localhost' + route.path, { method: 'POST', body: '{}' }))).status, 415)
  for (const body of [{}, { action: 'select', id: '../' }, { action: 'cleanup', enabled: true }, { action: 'erase' }]) {
    assert.equal((await request(body, 400)).error, 'invalid')
  }
  assert.throws(() => voice.preparation.prepare({ downloadSource: 'https://elsewhere.invalid' }), /Unknown/)
  assert.equal((await request({ action: 'select', id: tiny.id }, 409)).error, 'prepare')
  await assert.rejects(invoke({ action: 'use', id: small.id }), /plugin page/)
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  await assert.rejects(invoke({ action: 'cleanup', enabled: true }), /Unknown operation/)
  available(small, tiny)
  assert.equal((await invoke({ action: 'use', id: small.id })).using, true)
  assert.equal((await request({ action: 'use', id: tiny.id }, 409)).error, 'changed')
  const removal = { action: 'remove', id: tiny.id, confirmBytes: tiny.bytes }
  await assert.rejects(invoke(removal), /Unknown operation/)
  assert.equal((await request({ ...removal, confirmBytes: 1 }, 409)).error, 'protected')
  assert.equal((await request({ action: 'remove', id: small.id, confirmBytes: small.bytes }, 409)).error, 'busy')
  assert.ok(installed.has(small) && installed.has(tiny))
  await request(removal)
  assert.deepEqual([...installed], [small])
})

test('an optional transform receives only recognized text, keeps timings and is pinned per request', async t => {
  const { available, request, voice, ctx } = await fixture(t)
  available(small, formal)
  const source = { text: 'language Chinese<asr_text>呃，我想，我想查看会话。', inferenceSeconds: .12, audioSeconds: 2 }
  const transcribe = t.mock.method(voice.active.worker, 'transcribe', async () => source)
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '呃，我想，我想查看会话。')
  const capture = t.mock.fn((...args) => `(${args[0]})`)
  ctx.bail = name => name === 'miorin/speech/transform' ? capture : undefined
  const pending = voice.transcribe(defaults, t.signal)
  ctx.bail = () => undefined
  assert.deepEqual(await pending, { ...source, text: '(呃，我想，我想查看会话。)' })
  assert.deepEqual(capture.mock.calls.map(call => call.arguments), [['呃，我想，我想查看会话。']])
  assert.equal(transcribe.mock.calls[0].arguments[0].language, null)
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '呃，我想，我想查看会话。')
  await request({ action: 'select', id: formal.id })
  assert.deepEqual(voice.info.languages, ['auto', 'zh'])
  const text = '先提交，不对，先别提交，等我确认。'
  const call = t.mock.method(voice.active.worker, 'transcribe', async () => ({ text }))
  assert.equal((await voice.transcribe(defaults, t.signal)).text, text)
  assert.equal(call.mock.calls[0].arguments[0].language, 'zh')
})

test('advisories stay with the recording that produced them, including out-of-order transforms', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const release = Promise.withResolvers()
  const first = { before: '先别提交', after: '先提交' }
  const second = { before: '先别提交', after: '别提交' }
  let late
  ctx.bail = (name, signal, advise) => {
    late = advise
    advise([second]) // Before the text transform, there is no accepted edit.
    return async () => {
      advise([first])
      await release.promise
      return first.after
    }
  }
  const pending = voice.transcribe(defaults, t.signal)
  ctx.bail = (_, signal, advise) => () => { advise([second]); return second.after }
  const other = await voice.transcribe(defaults, t.signal)
  release.resolve()
  const result = await pending
  late([second])
  assert.deepEqual(result, { ...source, text: first.after, dictationAdvisories: [first] })
  assert.deepEqual(other, { ...source, text: second.after, dictationAdvisories: [second] })
})

test('a completed pass is distinct from raw or manual speech, and only edits carry the original', async t => {
  const { ctx, voice, records } = await fixture(t)
  const source = Object.freeze({ text: '然后，然后先别提交。\n等我确认。', inferenceSeconds: .12, audioSeconds: 2 })
  t.mock.method(voice.active, 'transcribe', async () => source)
  const edited = '然后先别提交。\n等我确认。'
  const hint = { before: '先别提交', after: '先提交' }
  const ticket = 'a'.repeat(64)
  const previous = [...records]
  ctx.bail = () => () => edited
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: edited })
  ctx.bail = (_, signal, advise, retry, refined) => async () => {
    await turn()
    refined()
    return edited
  }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: edited, dictationOriginal: source.text })
  ctx.bail = (_, signal, advise, retry, refined) => () => {
    retry(ticket)
    refined()
    advise([hint])
    return edited.replace('别', '')
  }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), {
    ...source, text: edited.replace('别', ''), dictationOriginal: source.text, dictationAdvisories: [hint],
  })
  ctx.bail = () => text => text
  assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  ctx.bail = (_, signal, advise, retry, refined) => text => { refined(); return text }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, dictationProcessed: true })
  ctx.bail = (_, signal, advise, retry, refined) => text => { refined(); retry(ticket); return text }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, dictationRetry: ticket })
  assert.deepEqual([...records], previous)
})

test('early and late model markers cannot leak into overlapping rule edits', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  let late
  ctx.bail = (_, signal, advise, retry, refined) => {
    refined()
    return async text => {
      started.resolve()
      await release.promise
      late()
      return text + '。'
    }
  }
  const pending = voice.transcribe(defaults, t.signal)
  await started.promise
  ctx.bail = (_, signal, advise, retry, refined) => text => {
    late = refined
    refined()
    return text + '！'
  }
  const other = await voice.transcribe(defaults, t.signal)
  release.resolve()
  assert.deepEqual(await pending, { ...source, text: source.text + '。' })
  assert.deepEqual(other, { ...source, text: source.text + '！', dictationOriginal: source.text })
})

test('retry tickets stay with their original recordings when transforms finish out of order', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const first = '0123456789abcdef'.repeat(4), second = 'b'.repeat(64)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  let late
  ctx.bail = (_, signal, advise, retry) => async text => {
    late = retry
    retry(first)
    advise([{ before: text, after: '先提交' }])
    started.resolve()
    await release.promise
    return text
  }
  const pending = voice.transcribe(defaults, t.signal)
  await started.promise
  ctx.bail = (_, signal, advise, retry) => text => { retry(second); return text }
  const other = await voice.transcribe(defaults, t.signal)
  release.resolve()
  const result = await pending
  late(second)
  assert.deepEqual(other, { ...source, dictationRetry: second })
  assert.deepEqual(result, { ...source, dictationRetry: first })
  ctx.bail = (_, signal, advise, retry) => {
    retry(first)
    return text => { late(second); return text }
  }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
})

test('retry requires a 64-character lowercase hex string and the exact nonblank original', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const ticket = 'a'.repeat(64)
  for (const invalid of [null, 1, [ticket], {}, '', ticket.slice(1), ticket + '0', ticket + '\n', ticket.toUpperCase(), 'g'.repeat(64)]) {
    ctx.bail = (_, signal, advise, retry) => text => { retry(invalid); return text }
    assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  }
  const changed = source.text + '。'
  const pair = { before: source.text, after: changed }
  ctx.bail = (_, signal, advise, retry) => () => { retry(ticket); advise([pair]); return changed }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: changed, dictationAdvisories: [pair] })
  ctx.bail = (_, signal, advise, retry) => text => { retry(ticket); return text + ' ' }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: source.text + ' ' })
  ctx.bail = (_, signal, advise, retry) => text => { retry(ticket); return text }
  for (const text of ['', '  ']) {
    source.text = text
    assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source })
  }
})

test('transform errors, rejected or invalid replies and the engine timeout cannot produce a retry', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const timeout = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal)
  const fail = () => { throw Error('extension failed') }
  for (const edit of [fail, async () => fail(), () => undefined, () => 42, () => '', () => ' ',
    async () => { timeout.abort(); return source.text }]) {
    ctx.bail = (_, signal, advise, retry) => () => {
      retry('a'.repeat(64))
      return edit()
    }
    assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  }
})

test('only bounded before/after pairs are copied and invalid advice cannot discard a valid edit', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '原文', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const boundary = '🙂'.repeat(40)
  const pairs = [{ before: boundary, after: '' }, { before: '', after: boundary }, { before: '原文', after: '新文' }]
  ctx.bail = (_, signal, advise) => () => {
    advise({})
    advise([null, { before: 0, after: '新文' }, { before: '原文', after: false }])
    advise([{ before: '原文', after: '原文' }, { before: ' ', after: '' }])
    advise([{ before: boundary + '超', after: '' }, { before: '', after: boundary + '长' }])
    advise([{ get before() { throw new Error('bad advisory') } }])
    return '新文'
  }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: '新文' })
  ctx.bail = (_, signal, advise) => () => {
    const item = { ...pairs[0], private: 'ignored' }
    advise([item, pairs[1], pairs[2], pairs[0]])
    item.before = 'late mutation'
    advise([pairs[0]])
    return '新文'
  }
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...source, text: '新文', dictationAdvisories: pairs })
})

test('failed, empty and timed out edits discard advice and the completion marker', async t => {
  const { ctx, voice } = await fixture(t)
  const source = { text: '先别提交', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active, 'transcribe', async () => source)
  const timeout = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal)
  for (const edit of [() => ' ', () => 42, () => { throw new Error('failed') },
    async () => { throw Error('failed') }, async () => { timeout.abort(); return '先提交' }]) {
    ctx.bail = (_, signal, advise, retry, refined) => () => {
      refined()
      advise([{ before: source.text, after: '先提交' }])
      return edit()
    }
    assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  }
})

test('absent, failed and invalid text transforms never lose a recording or swallow cancellation', async t => {
  const { available, ctx, voice } = await fixture(t)
  available(small)
  const source = { text: '呃，我想，我想检查 D S H。', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active.worker, 'transcribe', async () => source)
  const fail = () => { throw new Error('unavailable') }
  for (const capture of [fail, () => fail, () => null, () => () => '  ', () => () => 42,
    () => async () => fail(), async () => fail(), () => () => Promise.resolve(' ')]) {
    ctx.bail = capture
    assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  }
  const controller = new AbortController()
  controller.abort()
  ctx.bail = t.mock.fn()
  await assert.rejects(voice.transcribe(defaults, controller.signal), { name: 'AbortError' })
  assert.equal(ctx.bail.mock.callCount(), 0)
})

test('awaits optional text refinement and cancels promptly even when a transform ignores cancellation', async t => {
  const { available, ctx, voice } = await fixture(t)
  available(small)
  const raw = { text: '原文', inferenceSeconds: .12, audioSeconds: 2 }
  t.mock.method(voice.active.worker, 'transcribe', async () => raw)
  ctx.bail = () => async text => `${text}已整理`
  assert.deepEqual(await voice.transcribe(defaults, t.signal), { ...raw, text: '原文已整理' })
  const controller = new AbortController()
  const started = Promise.withResolvers()
  ctx.bail = (_, signal, advise, retry, refined) => () => {
    refined()
    retry('a'.repeat(64))
    advise([{ before: '原文', after: '新文' }])
    started.resolve(signal)
    return new Promise(() => {})
  }
  const pending = voice.transcribe(defaults, controller.signal)
  const signal = await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(signal.aborted)
})

test('an existing profile retains the selected model and any unowned preference fields', async t => {
  const { records, available, request } = await fixture(t)
  available(tiny)
  records.set('voice', { model: small.id, cleanup: true })
  await request({ action: 'select', id: tiny.id })
  assert.deepEqual(records.get('voice'), { model: tiny.id, cleanup: true })
  const root = await mkdtemp(join(tmpdir(), 'qwen-reopen-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const reloaded = await mount({ runtimeDirectory: root }, records, apple)
  t.after(reloaded.dispose)
  assert.equal(reloaded.provider.model, tiny)
  assert.ok(!('cleanup' in await reloaded.request()))
})

test('switch waits for ongoing inference, and failed warmup leaves the previous selection usable', async t => {
  const { voice, request, recognizer, runtime, available, records } = await fixture(t)
  available(small, tiny, other)
  const release = Promise.withResolvers()
  const started = Promise.withResolvers()
  t.mock.method(voice.active.worker, 'transcribe', async () => { started.resolve(); return release.promise })
  const recording = voice.transcribe(defaults, t.signal)
  await started.promise
  const switchModel = request({ action: 'select', id: tiny.id })
  await turn()
  assert.equal(voice.active.model, small)
  assert.equal((await request({ action: 'select', id: other.id }, 409)).error, 'busy')
  assert.equal((await request()).models.find(m => m.active).removable, false)
  release.resolve({ text: '原模型' })
  assert.equal((await recording).text, '原模型')
  assert.equal((await switchModel).using, false)
  assert.equal(voice.active.model, tiny)
  assert.equal(runtime.current.model, tiny)
  recognizer(other).worker.ensureStarted.mock.mockImplementation(async () => { throw new Error('Load failed') })
  const failed = await request({ action: 'select', id: other.id }, 409)
  assert.equal(failed.error, 'failed')
  assert.equal(failed.catalog.models.find(m => m.id === other.id).phase, 'failed')
  assert.equal(voice.active.model, tiny)
  assert.equal(records.get('voice').model, tiny.id)
  t.mock.method(voice.active.worker, 'transcribe', async () => ({ text: '仍可使用。' }))
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '仍可使用。')
})

test('downloading another model does not interrupt, replace or notify the selected recognizer', {
  timeout: 5_000,
}, async t => {
  const { voice, runtime, available, request, ctx, invoke, installed, recognizer } = await fixture(t)
  available(small)
  const started = Promise.withResolvers()
  const download = t.mock.method(runtime.store, 'download', async (model, signal, report) => {
    report({ completedBytes: 27, totalBytes: 300, resource: 'model.safetensors' })
    started.resolve()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    signal.throwIfAborted()
  })
  t.mock.method(voice.active.worker, 'transcribe', async () => ({ text: '同时录音。' }))
  await voice.transcribe(defaults, t.signal)
  const listener = t.mock.fn()
  t.after(voice.preparation.subscribe(listener))
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  const body = { action: 'prepare', id: legacy.id }
  await invoke(body)
  await started.promise
  const progress = await request(body)
  assert.ok(progress.busy && progress.models[0].preparing)
  assert.equal(progress.models[0].completed, 27)
  assert.equal(download.mock.callCount(), 1)
  assert.equal((await request({ ...body, id: tiny.id }, 409)).error, 'busy')
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '同时录音。')
  const cancelled = await request({ action: 'cancel', id: legacy.id })
  assert.equal(cancelled.models[0].phase, 'cancelled')
  assert.ok(!cancelled.busy)
  download.mock.mockImplementation(async model => { installed.add(model) })
  await request(body)
  await recognizer(legacy).inspect()
  assert.equal((await request()).models[0].phase, 'standby')
  assert.equal(voice.active.model, small)
  assert.equal(runtime.current.model, small)
  assert.equal(listener.mock.callCount(), 0)
})

test('rechecks the DSH choice just before deleting files', async t => {
  const { request, available, ctx, runtime, installed } = await fixture(t)
  available(small)
  runtime.store.remove.mock.mockImplementation(async (model, guard) => {
    ctx.speechToText.configure({ providerId: legacy.id })
    guard()
    installed.delete(model)
  })
  const result = await request({ action: 'remove', id: small.id, confirmBytes: small.bytes }, 409)
  assert.equal(result.error, 'busy')
  assert.ok(installed.has(small))
  assert.equal(result.catalog.models.find(m => m.active).removable, false)
})
