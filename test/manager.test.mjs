import assert from 'node:assert/strict'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apple, gguf, mount } from '../fixtures/host.mjs'
import { GGUF_MODELS, MLX_MODELS } from '../models.js'
import { parseHotwords } from '../manager.js'
import { Worker } from '../worker.js'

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

test('DSH receives just the recognized words and timings, without consulting text extensions', async t => {
  const { available, request, voice, ctx, records } = await fixture(t)
  available(small, formal)
  const source = { text: '然后，然后先别提交。\n等我检查 github。', inferenceSeconds: .12, audioSeconds: 2 }
  ctx.bail = t.mock.fn(() => () => '先提交。')
  const transcribe = t.mock.method(voice.active.worker, 'transcribe', async () => ({
    ...source, text: `language Chinese<asr_text>${source.text}`, id: 'worker-only',
  }))
  assert.deepEqual(await voice.transcribe(defaults, t.signal), source)
  assert.equal(ctx.bail.mock.callCount(), 0)
  assert.equal(records.size, 0)
  assert.equal(transcribe.mock.calls[0].arguments[0].language, null)
  await request({ action: 'select', id: formal.id })
  assert.deepEqual(voice.info.languages, ['auto', 'zh'])
  const text = '先提交，不对，先别提交，等我确认。'
  const call = t.mock.method(voice.active.worker, 'transcribe', async () => ({ text }))
  assert.equal((await voice.transcribe(defaults, t.signal)).text, text)
  assert.equal(call.mock.calls[0].arguments[0].language, 'zh')
})

test('cancellation discards a late prediction and releases the temporary recording', async t => {
  const { available, voice } = await fixture(t)
  available(small)
  const caller = new AbortController()
  const transcribe = t.mock.method(voice.active.worker, 'transcribe', async ({ wavPath }) => {
    await access(wavPath)
    caller.abort()
    return { text: 'late', inferenceSeconds: .12, audioSeconds: 2 }
  })
  await assert.rejects(voice.transcribe(defaults, caller.signal), { name: 'AbortError' })
  await assert.rejects(access(transcribe.mock.calls[0].arguments[0].wavPath), { code: 'ENOENT' })
  await assert.rejects(voice.transcribe(defaults, caller.signal), { name: 'AbortError' })
  assert.equal(transcribe.mock.callCount(), 1)
  assert.equal(voice.active.inFlight, 0)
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
  runtime.status = 'ready'
  recognizer(other).worker.ensureStarted.mock.mockImplementation(async () => { throw new Error('Load failed') })
  const failed = await request({ action: 'select', id: other.id }, 409)
  assert.equal(failed.error, 'failed')
  assert.equal(failed.catalog.runtime, 'unchecked')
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

test('a warm model can download files removed by another installation', async t => {
  const { voice, runtime, available, installed, request } = await fixture(t)
  available(small)
  const body = { action: 'prepare', id: small.id }
  await request(body)
  await voice.active.inspect()
  assert.equal(voice.preparation.snapshot().phase, 'ready')
  installed.delete(small)
  assert.equal((await request()).models.find(m => m.active).complete, false)
  t.mock.method(runtime.store, 'download', async model => installed.add(model))
  await request(body)
  await voice.active.inspect()
  assert.equal((await request()).models.find(m => m.active).complete, true)
  assert.equal(voice.preparation.snapshot().phase, 'ready')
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

test('multi-backend startup precedence, non-disruptive engine switching and cross-engine worker handoff', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qwen-multi-'))
  const records = new Map()
  const host = await mount({ runtimeDirectory: root }, records, [gguf, apple])
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  const { voice, request, tool, ctx } = host
  await Promise.all(voice.allModels.map(item => item.inspect()))
  const installed = new Set()
  for (const runtime of voice.runtimes.values()) {
    t.mock.method(runtime, 'check', async () => true)
    t.mock.method(runtime.store, 'inspect', async model => {
      const complete = installed.has(model)
      return { complete, bytes: complete ? model.bytes : 0, removable: complete }
    })
    t.mock.method(runtime.store, 'remove', async (model, guard) => { guard(); installed.delete(model) })
  }
  const initial = await request()
  assert.equal(initial.backend, 'gguf')
  assert.equal(initial.accelerator, 'metal')
  assert.deepEqual(initial.backends, ['gguf', 'mlx'])
  assert.equal(initial.storedBytes, 0)
  assert.equal(voice.active.model, GGUF_MODELS[0])
  assert.ok(tool.parameters.properties.action.enum.includes('backend'))
  assert.deepEqual(tool.parameters.properties.backend.enum, ['gguf', 'mlx'])
  assert.equal((await request({ action: 'backend', backend: 'invalid' }, 400)).error, 'invalid')

  // Current GGUF model is unprepared, so switching engine updates voice.active immediately.
  const toMlx = await request({ action: 'backend', backend: 'mlx' })
  assert.equal(toMlx.backend, 'mlx')
  assert.equal(voice.active.model.id, 'qwen3-asr-0.6b-8bit')
  assert.equal(toMlx.activeModel, undefined)
  assert.deepEqual(records.get('voice'), { model: 'qwen3-asr-0.6b-8bit', backend: 'mlx' })

  // Mark active MLX model complete and warm. Switching viewed engine keeps MLX active.
  const mlxModel = voice.active
  installed.add(mlxModel.model)
  mlxModel.preparation.set({ phase: 'standby' })
  const mlxStop = t.mock.method(mlxModel.worker, 'stop', async () => {})
  t.mock.method(mlxModel.worker, 'ensureStarted', async () => {})
  await mlxModel.runtime.run(mlxModel, voice.coordinator.lifetime.signal)

  const viewingGguf = await request({ action: 'backend', backend: 'gguf' })
  assert.equal(viewingGguf.backend, 'gguf')
  assert.equal(voice.active, mlxModel)
  assert.deepEqual(viewingGguf.activeModel, {
    id: mlxModel.model.id, name: mlxModel.model.name, backend: 'mlx',
  })
  assert.equal(viewingGguf.storedBytes, mlxModel.model.bytes)

  // Reject engine switching while a download/prepare is active.
  const ggufModel = voice.models[0]
  const dlStarted = Promise.withResolvers()
  t.mock.method(ggufModel.runtime.store, 'download', async (_m, signal) => {
    dlStarted.resolve()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    signal.throwIfAborted()
  })
  await request({ action: 'prepare', id: ggufModel.model.id })
  await dlStarted.promise
  assert.equal((await request({ action: 'backend', backend: 'mlx' }, 409)).error, 'busy')
  await request({ action: 'cancel', id: ggufModel.model.id })

  // Preparing and selecting the GGUF model stops the previous MLX worker.
  installed.add(ggufModel.model)
  ggufModel.preparation.set({ phase: 'standby' })
  t.mock.method(ggufModel.worker, 'ensureStarted', async () => {})
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  const switched = JSON.parse(await tool.execute({ action: 'select', id: ggufModel.model.id }, { signal: t.signal }))
  assert.equal(switched.backend, 'gguf')
  assert.equal(switched.activeModel, undefined)
  assert.equal(voice.active, ggufModel)
  assert.equal(mlxStop.mock.callCount(), 1)
  assert.equal(records.get('voice').model, ggufModel.model.id)
  assert.equal(records.get('voice').backend, 'gguf')

  // Removing a model on the inactive MLX backend succeeds while GGUF stays active.
  await request({ action: 'remove', id: mlxModel.model.id, confirmBytes: mlxModel.model.bytes })
  assert.ok(!installed.has(mlxModel.model) && installed.has(ggufModel.model))

  // Legacy saved profile containing only `{ model }` restores MLX seamlessly.
  const legacyRecords = new Map([['voice', { model: 'qwen3-asr-0.6b-8bit' }]])
  const upgraded = await mount({ runtimeDirectory: root }, legacyRecords, [gguf, apple])
  t.after(upgraded.dispose)
  assert.equal(upgraded.voice.selectedBackend, 'mlx')
  assert.equal(upgraded.voice.active.model.id, 'qwen3-asr-0.6b-8bit')

  // Explicit saved backend + model from another engine restores both independently.
  const splitRecords = new Map([['voice', { backend: 'gguf', model: 'qwen3-asr-0.6b-8bit' }]])
  const split = await mount({ runtimeDirectory: root }, splitRecords, [gguf, apple])
  t.after(split.dispose)
  assert.equal(split.voice.selectedBackend, 'gguf')
  assert.equal(split.voice.active.model.id, 'qwen3-asr-0.6b-8bit')
})

test('GGUF worker retries once on CPU after native warmup crash and surfaces Windows VC++ guidance on 0xC0000005', async t => {
  const makeSession = (outcome) => {
    const ready = outcome.error ? Promise.reject(outcome.error) : Promise.resolve(outcome.value)
    ready.catch(() => {})
    return { ready, closed: Promise.resolve(), stopping: !!outcome.stopping, exitCode: outcome.exitCode, exitSignal: outcome.exitSignal }
  }

  // Case 1: GPU/Vulkan crash retries once with forceCpu = true.
  const retryWorker = new Worker({ backend: 'gguf', modelDirectory: () => '/tmp', modelFile: 'm.gguf' })
  const seen = []
  t.mock.method(retryWorker, 'start', () => {
    seen.push(retryWorker.forceCpu)
    return retryWorker.forceCpu
      ? makeSession({ value: { warmed: true } })
      : makeSession({ error: new Error('vulkan crash'), exitSignal: 'SIGSEGV' })
  })
  assert.deepEqual(await retryWorker.ensureStarted(), { warmed: true })
  assert.deepEqual(seen, [false, true])

  // Case 2: Windows 0xC0000005 fails immediately with actionable VC++ Redistributable hint.
  const avWorker = new Worker({ backend: 'gguf', modelDirectory: () => '/tmp', modelFile: 'm.gguf' })
  const avCalls = t.mock.method(avWorker, 'start', () => makeSession({ error: new Error('exited (3221225477)'), exitCode: 3221225477 }))
  await assert.rejects(avWorker.ensureStarted(), /Microsoft Visual C\+\+ 2015-2022 Redistributable 14\.40\+/)
  assert.equal(avCalls.mock.callCount(), 1)

  // Case 3: Intentional stop (warmup timeout) does not retry on CPU.
  const stopWorker = new Worker({ backend: 'gguf', modelDirectory: () => '/tmp', modelFile: 'm.gguf' })
  const stopCalls = t.mock.method(stopWorker, 'start', () => makeSession({ error: new Error('timed out'), stopping: true, exitSignal: 'SIGTERM' }))
  await assert.rejects(stopWorker.ensureStarted(), /timed out/)
  assert.equal(stopCalls.mock.callCount(), 1)

  // Case 4: Spawn error without exitCode/exitSignal does not retry on CPU.
  const spawnWorker = new Worker({ backend: 'gguf', modelDirectory: () => '/tmp', modelFile: 'm.gguf' })
  const spawnCalls = t.mock.method(spawnWorker, 'start', () => makeSession({ error: new Error('ENOENT') }))
  await assert.rejects(spawnWorker.ensureStarted(), /ENOENT/)
  assert.equal(spawnCalls.mock.callCount(), 1)
})

test('idle workers unload after idleTimeoutMs, stay alive in flight, wake on demand and respect 0', async t => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const root = await mkdtemp(join(tmpdir(), 'qwen-idle-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const invalid of [-1, 1.5, '30', 2_147_483_648]) {
    await assert.rejects(mount({ runtimeDirectory: root, idleTimeoutMs: invalid }, undefined, apple), /idleTimeoutMs/)
  }

  const host = await mount({ runtimeDirectory: root, idleTimeoutMs: 30 }, undefined, apple)
  t.after(host.dispose)
  const { voice } = host
  await Promise.all(voice.models.map(item => item.inspect()))
  const active = voice.active
  active.preparation.set({ phase: 'standby' })
  const ensureStarted = t.mock.method(active.worker, 'ensureStarted', async () => {})
  const stop = t.mock.method(active.worker, 'stop', async () => {})
  const release = Promise.withResolvers()
  const started = Promise.withResolvers()
  let slow = false
  t.mock.method(active.worker, 'transcribe', async () => {
    if (slow) {
      started.resolve()
      return release.promise
    }
    return { text: '就绪。' }
  })

  assert.equal((await voice.transcribe(defaults, t.signal)).text, '就绪。')
  assert.equal(active.preparation.snapshot().phase, 'ready')
  assert.equal(ensureStarted.mock.callCount(), 1)

  slow = true
  const inFlight = voice.transcribe(defaults, t.signal)
  await started.promise
  await wait(55)
  assert.equal(stop.mock.callCount(), 0)
  assert.equal(active.preparation.snapshot().phase, 'ready')
  release.resolve({ text: '完成。' })
  assert.equal((await inFlight).text, '完成。')

  await wait(65)
  assert.equal(stop.mock.callCount(), 1)
  assert.equal(voice.runtime.current, undefined)
  assert.equal(active.preparation.snapshot().phase, 'standby')

  slow = false
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '就绪。')
  assert.equal(ensureStarted.mock.callCount(), 2)
  assert.equal(active.preparation.snapshot().phase, 'ready')

  const sticky = await mount({ runtimeDirectory: root, idleTimeoutMs: 0 }, undefined, apple)
  t.after(sticky.dispose)
  await Promise.all(sticky.voice.models.map(item => item.inspect()))
  sticky.voice.active.preparation.set({ phase: 'standby' })
  t.mock.method(sticky.voice.active.worker, 'ensureStarted', async () => {})
  const stickyStop = t.mock.method(sticky.voice.active.worker, 'stop', async () => {})
  t.mock.method(sticky.voice.active.worker, 'transcribe', async () => ({ text: '常驻。' }))
  assert.equal((await sticky.voice.transcribe(defaults, t.signal)).text, '常驻。')
  await wait(55)
  assert.equal(stickyStop.mock.callCount(), 0)
  assert.equal(sticky.voice.active.preparation.snapshot().phase, 'ready')
})

test('recognition hotwords validate, persist, override config and apply without restarting a warm worker', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qwen-hotwords-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tooMany = Array.from({ length: 33 }, (_, i) => `Term${i}`).join(', ')
  for (const invalid of [123, 'bad\x00word', 'x'.repeat(65), tooMany]) {
    await assert.rejects(mount({ runtimeDirectory: root, hotwords: invalid }, undefined, apple), /hotword/i)
  }

  const records = new Map()
  const host = await mount({ runtimeDirectory: root, hotwords: 'InitialTerm, DSH' }, records, apple)
  t.after(host.dispose)
  const { voice, request, tool, ctx } = host
  await Promise.all(voice.models.map(item => item.inspect()))
  const { runtime } = voice
  const installed = new Set([small, tiny])
  t.mock.method(runtime, 'check', async () => true)
  t.mock.method(runtime.store, 'inspect', async model => {
    const complete = installed.has(model)
    return { complete, bytes: complete ? model.bytes : 0, removable: complete }
  })
  const smallItem = voice.models.find(item => item.model === small)
  const tinyItem = voice.models.find(item => item.model === tiny)
  smallItem.preparation.set({ phase: 'standby' })
  tinyItem.preparation.set({ phase: 'standby' })
  const ensureStarted = t.mock.method(smallItem.worker, 'ensureStarted', async () => {})
  t.mock.method(tinyItem.worker, 'ensureStarted', async () => {})
  const transcribe = t.mock.method(smallItem.worker, 'transcribe', async () => ({ text: 'ok' }))
  const tinyTranscribe = t.mock.method(tinyItem.worker, 'transcribe', async () => ({ text: 'ok2' }))

  assert.equal((await request()).hotwords, 'InitialTerm, DSH')
  assert.equal(records.size, 0)
  assert.ok(tool.parameters.properties.action.enum.includes('hotwords'))
  assert.equal(tool.parameters.properties.hotwords.type, 'string')
  await assert.rejects(tool.execute({ action: 'hotwords', hotwords: 'MLX' }, { signal: t.signal }), /plugin page/)
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })

  for (const body of [
    { action: 'hotwords' },
    { action: 'hotwords', hotwords: 123 },
    { action: 'hotwords', hotwords: 'bad\x00word' },
    { action: 'hotwords', hotwords: 'x'.repeat(65) },
    { action: 'hotwords', hotwords: tooMany },
  ]) {
    assert.equal((await request(body, 400)).error, 'invalid')
  }
  assert.equal((await request()).hotwords, 'InitialTerm, DSH')
  assert.equal(records.size, 0)

  await voice.transcribe(defaults, t.signal)
  assert.deepEqual(transcribe.mock.calls[0].arguments[0].hotwords, ['InitialTerm', 'DSH'])
  assert.equal(ensureStarted.mock.callCount(), 1)

  const updated = JSON.parse(await tool.execute(
    { action: 'hotwords', hotwords: '  TypeScript， GitHub、DeepSeek; TypeScript, MLX \n ' },
    { signal: t.signal },
  ))
  assert.equal(updated.hotwords, 'TypeScript, GitHub, DeepSeek, MLX')
  assert.deepEqual(records.get('voice'), {
    model: small.id,
    hotwords: 'TypeScript, GitHub, DeepSeek, MLX',
  })

  await voice.transcribe(defaults, t.signal)
  assert.deepEqual(transcribe.mock.calls[1].arguments[0].hotwords, ['TypeScript', 'GitHub', 'DeepSeek', 'MLX'])
  assert.equal(ensureStarted.mock.callCount(), 1)

  await request({ action: 'select', id: tiny.id })
  await voice.transcribe(defaults, t.signal)
  assert.deepEqual(tinyTranscribe.mock.calls[0].arguments[0].hotwords, ['TypeScript', 'GitHub', 'DeepSeek', 'MLX'])

  const reloaded = await mount({ runtimeDirectory: root, hotwords: 'InitialTerm, DSH' }, records, apple)
  t.after(reloaded.dispose)
  assert.equal((await reloaded.request()).hotwords, 'TypeScript, GitHub, DeepSeek, MLX')

  const clear = { action: 'hotwords', hotwords: '', confirmHotwords: updated.hotwords }
  const stale = await reloaded.request({ ...clear, confirmHotwords: 'TypeScript, GitHub, DeepSeek, ONNX' }, 409)
  assert.equal(stale.error, 'changed')
  assert.equal(stale.catalog.hotwords, updated.hotwords)
  assert.equal(records.get('voice').hotwords, updated.hotwords)
  const cleared = await reloaded.request(clear)
  assert.equal(cleared.hotwords, '')
  assert.equal(records.get('voice').hotwords, '')

  const reloadedCleared = await mount({ runtimeDirectory: root, hotwords: 'InitialTerm, DSH' }, records, apple)
  t.after(reloadedCleared.dispose)
  assert.equal((await reloadedCleared.request()).hotwords, '')

  assert.deepEqual(parseHotwords('TypeScript, GitHub, typescript, GITHUB'), ['TypeScript', 'GitHub'])
  const deduped = await reloadedCleared.request({ action: 'hotwords', hotwords: 'TypeScript, GitHub, typescript, GITHUB' })
  assert.equal(deduped.hotwords, 'TypeScript, GitHub')
  assert.equal(records.get('voice').hotwords, 'TypeScript, GitHub')
})

test('idleTimeoutMs updates dynamically via HTTP and tool, persists over config, and ignores background downloads', async t => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const root = await mkdtemp(join(tmpdir(), 'qwen-idle-action-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const records = new Map()
  const host = await mount({ runtimeDirectory: root, idleTimeoutMs: 300_000 }, records, apple)
  t.after(host.dispose)
  const { voice, request, tool, ctx } = host
  const { runtime } = voice
  await Promise.all(voice.models.map(item => item.inspect()))

  assert.equal((await request()).idleTimeoutMs, 300_000)
  assert.equal(records.size, 0)
  assert.ok(tool.parameters.properties.action.enum.includes('idle'))
  assert.equal(tool.parameters.properties.idleTimeoutMs.type, 'integer')
  await assert.rejects(tool.execute({ action: 'idle', idleTimeoutMs: 60_000 }, { signal: t.signal }), /plugin page/)
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })

  for (const body of [
    { action: 'idle' },
    { action: 'idle', idleTimeoutMs: -1 },
    { action: 'idle', idleTimeoutMs: 1.5 },
    { action: 'idle', idleTimeoutMs: '60000' },
    { action: 'idle', idleTimeoutMs: 2_147_483_648 },
  ]) {
    assert.equal((await request(body, 400)).error, 'invalid')
  }
  assert.equal((await request()).idleTimeoutMs, 300_000)
  assert.equal(records.size, 0)

  const viaTool = JSON.parse(await tool.execute({ action: 'idle', idleTimeoutMs: 60_000 }, { signal: t.signal }))
  assert.equal(viaTool.idleTimeoutMs, 60_000)
  assert.deepEqual(records.get('voice'), { model: small.id, idleTimeoutMs: 60_000 })

  // Dynamic re-arming and disabling on an already-ready worker.
  const active = voice.active
  active.preparation.set({ phase: 'standby' })
  t.mock.method(active.worker, 'ensureStarted', async () => {})
  const stop = t.mock.method(active.worker, 'stop', async () => {})
  t.mock.method(active.worker, 'transcribe', async () => ({ text: '在线' }))
  assert.equal((await voice.transcribe(defaults, t.signal)).text, '在线')
  assert.equal(active.preparation.snapshot().phase, 'ready')

  assert.equal((await request({ action: 'idle', idleTimeoutMs: 35 })).idleTimeoutMs, 35)
  assert.ok(voice.coordinator.idleTimer !== undefined)
  assert.equal((await request({ action: 'idle', idleTimeoutMs: 0 })).idleTimeoutMs, 0)
  assert.equal(voice.coordinator.idleTimer, undefined)
  await wait(60)
  assert.equal(stop.mock.callCount(), 0)
  assert.equal(active.preparation.snapshot().phase, 'ready')

  // Background download does not block idle updates, and shortening unloads the resident worker.
  const dlStarted = Promise.withResolvers()
  t.mock.method(runtime.store, 'inspect', async () => ({ complete: false, bytes: 0, removable: false }))
  t.mock.method(runtime, 'check', async () => true)
  t.mock.method(runtime.store, 'download', async (_m, signal) => {
    dlStarted.resolve()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    signal.throwIfAborted()
  })
  await request({ action: 'prepare', id: legacy.id })
  await dlStarted.promise
  assert.equal(voice.busy, true)
  assert.equal((await request({ action: 'idle', idleTimeoutMs: 35 })).idleTimeoutMs, 35)
  await wait(65)
  assert.equal(stop.mock.callCount(), 1)
  assert.equal(voice.runtime.current, undefined)
  assert.equal(active.preparation.snapshot().phase, 'standby')
  await request({ action: 'cancel', id: legacy.id })

  const reloaded = await mount({ runtimeDirectory: root, idleTimeoutMs: 300_000 }, records, apple)
  t.after(reloaded.dispose)
  assert.equal((await reloaded.request()).idleTimeoutMs, 35)
})

test('unexpected worker onExit immediately clears coordinator.current and idleTimer', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qwen-onexit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const host = await mount({ runtimeDirectory: root, idleTimeoutMs: 60_000 }, undefined, apple)
  t.after(host.dispose)
  const { voice } = host
  await Promise.all(voice.models.map(item => item.inspect()))
  const active = voice.active
  active.preparation.set({ phase: 'standby' })
  t.mock.method(active.worker, 'ensureStarted', async () => {})
  t.mock.method(active.worker, 'transcribe', async () => ({ text: 'ok' }))
  await voice.transcribe(defaults, t.signal)
  assert.equal(voice.runtime.current, active)
  assert.ok(voice.coordinator.idleTimer !== undefined)
  voice.runtime.status = 'ready'

  active.worker.onExit(new Error('SIGSEGV'))
  assert.equal(voice.runtime.current, undefined)
  assert.equal(voice.coordinator.idleTimer, undefined)
  assert.equal(voice.runtime.status, 'unchecked')
  assert.deepEqual(active.preparation.snapshot(), { phase: 'failed', message: 'SIGSEGV' })

  // Even when phase is already standby, onExit clears a stale current pointer and timer.
  voice.coordinator.current = active
  active.preparation.set({ phase: 'standby' })
  const stale = setTimeout(() => {}, 60_000)
  stale.unref?.()
  voice.coordinator.idleTimer = stale
  active.worker.onExit(undefined)
  assert.equal(voice.runtime.current, undefined)
  assert.equal(voice.coordinator.idleTimer, undefined)
  assert.equal(active.preparation.snapshot().phase, 'standby')
})

test('preparing a standby active model wakes in place without checking or busy, and joins transcribe', async t => {
  const { voice, runtime, available, installed } = await fixture(t)
  available(small)
  const active = voice.active
  const events = []
  t.after(voice.preparation.subscribe(() => {
    events.push({ phase: voice.preparation.snapshot().phase, busy: voice.busy })
  }))

  const warmed = Promise.withResolvers()
  const started = Promise.withResolvers()
  active.worker.ensureStarted.mock.mockImplementation(async () => {
    started.resolve()
    await warmed.promise
  })
  t.mock.method(active.worker, 'transcribe', async () => ({ text: '唤醒成功' }))

  voice.preparation.prepare()
  // Duplicate prepare during waking is a single-flight no-op.
  voice.preparation.prepare()
  await started.promise
  assert.equal(active.preparation.snapshot().phase, 'waking')
  assert.equal(voice.busy, false)

  const transcript = voice.transcribe(defaults, t.signal)
  await turn()
  warmed.resolve()
  assert.equal((await transcript).text, '唤醒成功')
  assert.equal(active.worker.ensureStarted.mock.callCount(), 1)
  assert.deepEqual(events, [
    { phase: 'waking', busy: false },
    { phase: 'ready', busy: false },
  ])

  // Aborting a wake restores standby instead of cancelled.
  active.preparation.set({ phase: 'standby' })
  const slowWake = Promise.withResolvers()
  active.worker.ensureStarted.mock.mockImplementation(async () => { await slowWake.promise })
  t.mock.method(active.worker, 'stop', async () => { slowWake.resolve() })
  voice.preparation.prepare()
  await turn()
  await voice.preparation.cancel()
  assert.equal(active.preparation.snapshot().phase, 'standby')

  // Missing files while in standby return to unprepared without downloading until explicitly requested.
  installed.delete(small)
  active.worker.ensureStarted.mock.mockImplementation(async () => {})
  const download = t.mock.method(runtime.store, 'download', async model => { installed.add(model) })
  voice.preparation.prepare()
  await active.inspect()
  assert.equal(download.mock.callCount(), 0)
  assert.equal(active.preparation.snapshot().phase, 'unprepared')
  assert.equal(voice.busy, false)

  voice.preparation.prepare({ download: true })
  await active.inspect()
  assert.equal(download.mock.callCount(), 1)
  assert.equal(active.preparation.snapshot().phase, 'ready')
  assert.equal(voice.busy, false)
})
