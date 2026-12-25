import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { defineModel } from '@miorin/local-model-cache'
import { CATALOGS, GGUF_MODELS, MLX_MODELS, ONNX_MODELS, ModelStore } from '../models.js'

const [legacy, , small] = MLX_MODELS
const resource = 'generation_config.json'
const content = Buffer.from(`{
  "_from_model_config": true,
  "eos_token_id": [151643,151645],
  "pad_token_id": 151643,
  "do_sample": false,
  "temperature": 0.000001
}`)
const empty = { complete: false, bytes: 0, removable: false }

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qwen-store-test-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtimeDirectory = join(dir, 'runtime')
  const store = new ModelStore({ runtimeDirectory, dataRoot: null, retries: 0 })
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No network expected') })
  return { dir, runtimeDirectory, store, fetch }
}

test('GGUF snapshots pin single-file weights, revisions, hashes and stay isolated from modelDirectory', async t => {
  assert.deepEqual(GGUF_MODELS.map(({ id, bytes }) => [id, bytes]), [
    ['qwen3-asr-0.6b-gguf', 850_423_456],
    ['qwen3-asr-0.6b-q4-gguf', 589_560_480],
    ['qwen3-asr-1.7b-gguf', 2_185_030_624],
    ['qwen3-asr-1.7b-q4-gguf', 1_319_830_496],
  ])
  assert.deepEqual(CATALOGS, { gguf: GGUF_MODELS, mlx: MLX_MODELS, onnx: ONNX_MODELS })
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const dataRoot = join(dir, 'shared')
  const store = new ModelStore({ runtimeDirectory, dataRoot, modelDirectory: join(dir, 'external-mlx'), retries: 0 })
  for (const model of GGUF_MODELS) {
    assert.match(model.revision, /^[0-9a-f]{40}$/)
    assert.equal(model.files.length, 1)
    assert.match(model.files[0][0], /\.gguf$/)
    assert.match(model.sha256[model.files[0][0]], /^[0-9a-f]{64}$/)
    assert.equal(store.external(model), false)
    assert.deepEqual(await store.inspect(model), empty)
    assert.ok(store.directory(model).startsWith(join(dataRoot, 'models', model.id) + sep))
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('fixed snapshots match the five pinned package sizes and preserve the original provider', () => {
  assert.equal(legacy.name, 'Qwen3-ASR 1.7B (MLX, 8-bit)')
  assert.deepEqual(MLX_MODELS.map(({ id, bytes }) => [id, bytes]), [
    ['qwen3-asr-1.7b', 2_467_856_503], ['qwen3-asr-1.7b-4bit', 1_607_630_579],
    ['qwen3-asr-0.6b-8bit', 1_010_771_234], ['qwen3-asr-0.6b-4bit', 712_778_752],
    ['qwen3-asr-formal-0.6b', 1_580_827_528],
  ])
  for (const model of MLX_MODELS) {
    assert.match(model.revision, /^[0-9a-f]{40}$/)
    assert.equal(model.files.length, Object.keys(model.sha256).length)
    assert.equal(model.files.at(-1)[0], 'model.safetensors')
    assert.equal(model.sha256[resource], createHash('sha256').update(content).digest('hex'))
    for (const [name] of model.files) assert.match(model.sha256[name], /^[0-9a-f]{64}$/)
    assert.throws(() => { model.files[0][0] = '../outside' }, TypeError)
  }
})

test('CPU snapshots use flat local names, pinned nested tokenizer sources and distinct Q8 data', async t => {
  const { store, fetch } = await fixture(t)
  assert.deepEqual(ONNX_MODELS.map(({ id, bytes }) => [id, bytes]), [
    ['qwen3-asr-0.6b-onnx', 929_490_471], ['qwen3-asr-1.7b-onnx', 2_307_646_482],
  ])
  for (const model of ONNX_MODELS) {
    assert.match(model.revision, /^[0-9a-f]{40}$/)
    assert.equal(model.files.length, 7)
    for (const [name] of model.files) {
      assert.doesNotMatch(name, /[\\/]/)
      assert.match(model.sha256[name], /^[0-9a-f]{64}$/)
      const tokenizer = ['merges.txt', 'tokenizer_config.json', 'vocab.json'].includes(name)
      assert.equal(model.sources[name], tokenizer ? `tokenizer/${name}` : name)
      if (tokenizer) assert.equal(model.sha256[name], legacy.sha256[name])
    }
    await store.inspect(model)
    const [name, size] = model.files[0]
    fetch.mock.mockImplementation(async url => {
      assert.equal(url, `https://huggingface.co/${model.repo}/resolve/${model.revision}/tokenizer/${name}`)
      return new Response(Buffer.alloc(size))
    })
    await assert.rejects(store.download(model, t.signal), { code: 'integrity' })
    assert.deepEqual(await readdir(store.directory(model)), [])
  }
  assert.notEqual(ONNX_MODELS[0].sha256['decoder.q8a4g4.onnx.data'], ONNX_MODELS[1].sha256['decoder.q8a4g4.onnx.data'])
})

test('inspection is read-only and never creates directories for missing models', async (t) => {
  const { store, runtimeDirectory, dir, fetch } = await fixture(t)
  assert.deepEqual(await store.inspect(legacy), empty)
  assert.ok(store.directory(legacy).startsWith(join(runtimeDirectory, 'models', legacy.id) + sep))
  await store.remove(small)
  assert.deepEqual(await readdir(dir), [])
  assert.equal(fetch.mock.callCount(), 0)
})

test('partial downloads retain verified files across attempts, report overall progress and remove cleanly', async (t) => {
  const { store, fetch } = await fixture(t)
  await store.inspect(small)
  const folder = store.directory(small)
  const prefix = `https://huggingface.co/${small.repo}/resolve/${small.revision}/`
  const events = []
  fetch.mock.mockImplementation(async (url) => {
    if (url === prefix + resource) return new Response(content)
    return new Response('Unavailable', { status: 503 })
  })
  await assert.rejects(store.download(small, t.signal, event => events.push(event)), { code: 'http', status: 503 })
  assert.ok(events.length >= 1)
  assert.equal(events[0].resource, resource)
  assert.equal(events[0].totalBytes, small.bytes)
  assert.deepEqual(await readdir(folder), [resource])
  assert.deepEqual(await store.inspect(small), { complete: false, bytes: content.length, removable: true })
  await assert.rejects(store.download(small, t.signal), { code: 'http', status: 503 })
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [resource, 'chat_template.json', 'chat_template.json'].map(name => prefix + name))
  await store.inspect(legacy)
  const neighbor = store.directory(legacy)
  await mkdir(neighbor, { recursive: true })
  await writeFile(join(neighbor, resource), content)
  await writeFile(join(folder, 'my-notes'), 'mine')
  await writeFile(join(folder, 'other.part'), 'unmanaged')
  const guard = t.mock.fn()
  await store.remove(small, guard, content.length)
  assert.equal(guard.mock.callCount(), 1)
  assert.deepEqual((await readdir(folder)).sort(), ['my-notes', 'other.part'])
  assert.deepEqual(await readFile(join(neighbor, resource)), content)
  assert.deepEqual(await store.inspect(small), empty)
})

test('guard rejection or any later conflicting file prevents the entire removal', async (t) => {
  const { store } = await fixture(t)
  await store.inspect(small)
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, resource), content)
  const guard = t.mock.fn(() => { throw new Error('Model in use') })
  await assert.rejects(store.remove(small, guard), /Model in use/)
  assert.deepEqual(await readFile(join(folder, resource)), content)
  await writeFile(join(folder, 'config.json'), 'unmanaged')
  assert.deepEqual(await store.inspect(small), { complete: false, bytes: content.length + 9, removable: false })
  await assert.rejects(store.remove(small, guard), { code: 'conflict' })
  await writeFile(join(folder, 'config.json'), Buffer.alloc(7_187))
  await assert.rejects(store.remove(small, guard), { code: 'conflict' })
  assert.equal(guard.mock.callCount(), 1)
  assert.deepEqual(await readFile(join(folder, resource)), content)
  assert.deepEqual(await readFile(join(folder, 'config.json')), Buffer.alloc(7_187))
})

test('rejects unexpected lengths and hashes and never publishes partial data', async (t) => {
  const { store, fetch } = await fixture(t)
  await store.inspect(small)
  for (const [body, code] of [[content.subarray(1), 'network'], [Buffer.alloc(143), 'integrity'],
    [Buffer.alloc(142), 'integrity']]) {
    fetch.mock.mockImplementation(async () => new Response(body))
    await assert.rejects(store.download(small, t.signal), { code })
    assert.deepEqual(await readdir(store.directory(small)), [])
    await store.remove(small)
  }
})

test('cancelled mid-file streaming retains partial bytes for HTTP range resume and protects unrelated files', { timeout: 5000 }, async (t) => {
  const { store, fetch } = await fixture(t)
  await store.inspect(small)
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'someone.part'), 'other')
  const controller = new AbortController()
  fetch.mock.mockImplementation(async (_url, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(content.subarray(0, 10))
      init?.signal?.addEventListener('abort', () => stream.error(init.signal.reason), { once: true })
    },
  }), { headers: { 'content-length': String(content.length) } }))
  const task = store.download(small, controller.signal, event => {
    if (event.completedBytes >= 10) controller.abort()
  })
  await assert.rejects(task, { name: 'AbortError' })
  assert.deepEqual(await readdir(folder), ['someone.part'])
  assert.deepEqual(await store.inspect(small), { complete: false, bytes: 10, removable: true })
  const ranges = []
  fetch.mock.mockImplementation(async (url, init) => {
    ranges.push(new Headers(init?.headers).get('range'))
    if (url.endsWith(resource)) {
      return new Response(content.subarray(10), {
        status: 206,
        headers: { 'content-range': `bytes 10-${content.length - 1}/${content.length}` },
      })
    }
    return new Response(null, { status: 503 })
  })
  await assert.rejects(store.download(small, t.signal), { code: 'http', status: 503 })
  assert.equal(ranges[0], 'bytes=10-')
  assert.deepEqual(await readFile(join(folder, resource)), content)
  assert.equal(await readFile(join(folder, 'someone.part'), 'utf8'), 'other')
})

test('external overrides are read-only and coincident model directories cannot be removed', async (t) => {
  const { runtimeDirectory, dir, store, fetch } = await fixture(t)
  const modelDirectory = join(dir, 'external')
  const custom = new ModelStore({ runtimeDirectory, modelDirectory, dataRoot: null, retries: 0 })
  assert.equal(custom.directory(legacy), modelDirectory)
  await custom.inspect(small)
  await store.inspect(small)
  assert.equal(custom.directory(small), store.directory(small))
  await mkdir(modelDirectory)
  await writeFile(join(modelDirectory, resource), content)
  assert.deepEqual(await custom.inspect(legacy), { ...empty, bytes: content.length })
  await assert.rejects(custom.download(legacy, t.signal), /configured modelDirectory/)
  await assert.rejects(custom.remove(legacy), /configured modelDirectory/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readFile(join(modelDirectory, resource)), content)
  const overlap = new ModelStore({ runtimeDirectory, modelDirectory: store.directory(small), dataRoot: null })
  await mkdir(store.directory(small), { recursive: true })
  await writeFile(join(store.directory(small), resource), content)
  await assert.rejects(overlap.remove(small), /conflicts/)
  assert.deepEqual(await readFile(join(store.directory(small), resource)), content)
})

test('rejects forged manifests and unsafe paths before any writes', async (t) => {
  const { store, dir, runtimeDirectory } = await fixture(t)
  assert.throws(() => new ModelStore({ runtimeDirectory: 'relative' }), /absolute/)
  assert.throws(() => new ModelStore({ runtimeDirectory, modelDirectory: './model' }), /absolute/)
  for (const bad of [{ ...small, id: '../model' }, { ...small, files: [['../mine', 0]] }]) {
    assert.throws(() => store.directory(bad), /Unknown/)
    await assert.rejects(store.remove(bad), /Unknown/)
    await assert.rejects(store.download(bad, t.signal), /Unknown/)
  }
  assert.deepEqual(await readdir(dir), [])
})

test('does not follow a symlink at the runtime, model root, model directory or file', async (t) => {
  const { dir } = await fixture(t)
  const outside = join(dir, 'external')
  await mkdir(outside)
  await writeFile(join(outside, resource), content)
  for (const component of ['', 'models', `models/${small.id}`]) {
    const runtimeDirectory = join(dir, `runtime-${component.length}`)
    const store = new ModelStore({ runtimeDirectory, dataRoot: null, retries: 0 })
    const path = join(runtimeDirectory, component)
    await mkdir(join(path, '..'), { recursive: true })
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(store.inspect(small), { code: 'unsafe' })
    await assert.rejects(store.download(small, t.signal), { code: 'unsafe' })
    await assert.rejects(store.remove(small), { code: 'unsafe' })
  }
  const store = new ModelStore({ runtimeDirectory: join(dir, 'real'), dataRoot: null, retries: 0 })
  await store.inspect(small)
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  const path = join(folder, resource)
  if (process.platform === 'win32') await symlink(outside, path, 'junction')
  else await symlink(join(outside, resource), path)
  await assert.rejects(store.download(small, t.signal), { code: 'conflict' })
  await assert.rejects(store.remove(small), { code: 'conflict' })
  assert.deepEqual(await store.inspect(small), empty)
  assert.ok((await lstat(path)).isSymbolicLink())
  assert.deepEqual(await readFile(join(outside, resource)), content)
})

test('never overwrites or deletes a foreign file, even at the expected size or during download', async (t) => {
  const { store, fetch } = await fixture(t)
  await store.inspect(legacy)
  const path = join(store.directory(legacy), resource)
  const foreign = Buffer.alloc(content.length)
  fetch.mock.mockImplementation(async () => {
    await writeFile(path, foreign)
    return new Response(content)
  })
  await assert.rejects(store.download(legacy, t.signal), { code: 'EEXIST' })
  await assert.rejects(store.remove(legacy), { code: 'conflict' })
  assert.deepEqual(await readFile(path), foreign)
  assert.deepEqual(await readdir(store.directory(legacy)), [resource])
})

test('DSH_HOME shares only model files and an explicit dataRoot takes precedence', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const before = process.env.DSH_HOME
  t.after(() => {
    if (before === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = before
  })
  const home = join(dir, 'home')
  const dataRoot = join(home, 'speech-to-text', 'qwen3-asr')
  process.env.DSH_HOME = home
  const viaEnv = new ModelStore({ runtimeDirectory })
  process.env.DSH_HOME = join(dir, 'another-home')
  const other = new ModelStore({ runtimeDirectory })
  const configured = new ModelStore({ runtimeDirectory: join(dir, 'other-runtime'), dataRoot })
  delete process.env.DSH_HOME
  const desktop = new ModelStore({ runtimeDirectory, dataRoot })
  const custom = new ModelStore({ runtimeDirectory, dataRoot, modelDirectory: join(dir, 'external') })
  const standalone = new ModelStore({ runtimeDirectory })
  assert.equal(custom.directory(legacy), join(dir, 'external'))
  await assert.rejects(custom.remove(legacy), /configured modelDirectory/)
  assert.throws(() => new ModelStore({ runtimeDirectory, dataRoot: 'relative' }), /absolute/)
  for (const model of [...GGUF_MODELS, ...MLX_MODELS, ...ONNX_MODELS]) {
    assert.deepEqual(await viaEnv.inspect(model), empty)
    assert.deepEqual(await configured.inspect(model), empty)
    assert.deepEqual(await desktop.inspect(model), empty)
    assert.deepEqual(await other.inspect(model), empty)
    assert.deepEqual(await standalone.inspect(model), empty)
    assert.equal(viaEnv.directory(model), desktop.directory(model))
    assert.equal(configured.directory(model), desktop.directory(model))
    assert.notEqual(other.directory(model), desktop.directory(model))
    assert.ok(desktop.directory(model).startsWith(join(dataRoot, 'models', model.id) + sep))
    assert.ok(standalone.directory(model).startsWith(join(runtimeDirectory, 'models', model.id) + sep))
  }
  assert.deepEqual(await readdir(dir), [])
  assert.equal(fetch.mock.callCount(), 0)
})

test('a changed shared file is neither reused, overwritten nor removed, even at the pinned size', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const store = new ModelStore({ runtimeDirectory, dataRoot: join(dir, 'root'), retries: 0 })
  await store.inspect(small)
  const folder = store.directory(small)
  const path = join(folder, resource)
  await mkdir(folder, { recursive: true })
  await writeFile(path, content)
  assert.equal((await store.inspect(small)).removable, true)
  const damaged = Buffer.alloc(content.length)
  await writeFile(path, damaged)
  assert.deepEqual(await store.inspect(small), { ...empty, bytes: damaged.length })
  await assert.rejects(store.download(small, t.signal), { code: 'conflict' })
  await assert.rejects(store.remove(small), { code: 'conflict' })
  assert.deepEqual(await readFile(path), damaged)
  assert.equal(fetch.mock.callCount(), 0)
})

test('shared paths reject symlinks and a configured directory belonging to another model', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const outside = join(dir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, resource), content)
  for (const [index, component] of ['speech-to-text', 'speech-to-text/qwen3-asr',
    'speech-to-text/qwen3-asr/models', `speech-to-text/qwen3-asr/models/${small.id}`].entries()) {
    const home = join(dir, String(index))
    const store = new ModelStore({ runtimeDirectory, dataRoot: join(home, 'speech-to-text', 'qwen3-asr'), retries: 0 })
    const path = join(home, component)
    await mkdir(join(path, '..'), { recursive: true })
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(store.inspect(small), { code: 'unsafe' })
    await assert.rejects(store.download(small, t.signal), { code: 'unsafe' })
    await assert.rejects(store.remove(small), { code: 'unsafe' })
  }
  const dataRoot = join(dir, 'shared')
  const modelDirectory = join(dataRoot, 'models', small.id)
  const store = new ModelStore({ runtimeDirectory, dataRoot, modelDirectory, retries: 0 })
  await mkdir(modelDirectory, { recursive: true })
  await writeFile(join(modelDirectory, resource), content)
  await assert.rejects(store.remove(small), /conflicts/)
  assert.deepEqual(await readFile(join(modelDirectory, resource)), content)
  assert.deepEqual(await readFile(join(outside, resource)), content)
  assert.equal(fetch.mock.callCount(), 0)
})

test('concurrent installations serialize through the cache lock and reuse verified files', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const dataRoot = join(dir, 'shared')
  const first = new ModelStore({ runtimeDirectory, dataRoot, retries: 0 })
  const second = new ModelStore({ runtimeDirectory: join(dir, 'other'), dataRoot, retries: 0 })
  const calls = []
  fetch.mock.mockImplementation(async url => {
    calls.push(url)
    if (!url.endsWith(resource)) return new Response(null, { status: 503 })
    return new Response(content)
  })
  await Promise.all([first, second].map(store => assert.rejects(store.download(small, t.signal), { code: 'http', status: 503 })))
  assert.equal(calls.filter(url => url.endsWith(resource)).length, 1)
  assert.deepEqual(await readdir(first.directory(small)), [resource])
  assert.deepEqual(await readFile(join(second.directory(small), resource)), content)
  assert.deepEqual(await second.inspect(small), { complete: false, bytes: content.length, removable: true })
  await assert.rejects(second.remove(small, undefined, 0), { code: 'changed' })
  await second.remove(small, undefined, content.length)
  assert.deepEqual(await first.inspect(small), empty)
})

function makeTinyModel(id = 'qwen3-asr-tiny-test') {
  const first = Buffer.from('{"tiny":true}\n')
  const second = Buffer.from('weights-fixture-bytes')
  const entries = [
    ['config.json', first.length, createHash('sha256').update(first).digest('hex')],
    ['model.bin', second.length, createHash('sha256').update(second).digest('hex')],
  ]
  const spec = defineModel({
    id,
    source: { type: 'huggingface', repo: 'example/tiny', revision: '0'.repeat(40) },
    files: entries.map(([path, bytes, sha256]) => ({ path, bytes, sha256 })),
  })
  const model = Object.freeze({
    id,
    name: 'Tiny test fixture',
    repo: 'example/tiny',
    revision: '0'.repeat(40),
    spec,
    bytes: entries.reduce((sum, [, bytes]) => sum + bytes, 0),
    files: Object.freeze(entries.map(([file, bytes]) => Object.freeze([file, bytes]))),
    sources: Object.freeze(Object.fromEntries(entries.map(([file]) => [file, file]))),
    sha256: Object.freeze(Object.fromEntries(entries.map(([file, , hash]) => [file, hash]))),
  })
  return { model, payloads: new Map([['config.json', first], ['model.bin', second]]) }
}

async function writeFlat(folder, payloads) {
  await mkdir(folder, { recursive: true })
  for (const [name, data] of payloads) await writeFile(join(folder, name), data)
}

test('flat shared-root snapshots are reusable, removable, preserve unrelated files and enforce deletion guards', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const { model, payloads } = makeTinyModel()
  const dataRoot = join(dir, 'shared')
  const flatDir = join(dataRoot, 'models', model.id)
  const store = new ModelStore({ runtimeDirectory, dataRoot, retries: 0, models: [model] })

  assert.throws(() => store.directory(small), /Unknown/)
  await writeFlat(flatDir, payloads)
  await writeFile(join(flatDir, 'notes.txt'), 'keep me')
  assert.deepEqual(await store.inspect(model), { complete: true, bytes: model.bytes, removable: true })
  assert.equal(store.directory(model), flatDir)
  assert.equal(store.location(model), `dataRoot/models/${model.id}`)

  const skippedGuard = t.mock.fn()
  await assert.rejects(store.remove(model, skippedGuard, model.bytes - 1), { code: 'changed' })
  assert.equal(skippedGuard.mock.callCount(), 0)
  for (const [name, data] of payloads) assert.deepEqual(await readFile(join(flatDir, name)), data)

  const failingGuard = t.mock.fn(() => { throw new Error('Model in use') })
  await assert.rejects(store.remove(model, failingGuard, model.bytes), /Model in use/)
  assert.equal(failingGuard.mock.callCount(), 1)
  for (const [name, data] of payloads) assert.deepEqual(await readFile(join(flatDir, name)), data)

  // Synchronous mutation simulates a race between SHA-256 verification and unlink.
  const syncDataRoot = join(dir, 'sync-shared')
  const syncFlat = join(syncDataRoot, 'models', model.id)
  const syncStore = new ModelStore({ runtimeDirectory, dataRoot: syncDataRoot, retries: 0, models: [model] })
  await writeFlat(syncFlat, payloads)
  const racingGuard = t.mock.fn(() => {
    writeFileSync(join(syncFlat, 'config.json'), Buffer.concat([payloads.get('config.json'), Buffer.from('!')]))
  })
  await assert.rejects(syncStore.remove(model, racingGuard, model.bytes), { code: 'changed' })
  assert.equal(racingGuard.mock.callCount(), 1)
  assert.deepEqual(await readFile(join(syncFlat, 'model.bin')), payloads.get('model.bin'))

  const okGuard = t.mock.fn()
  await store.remove(model, okGuard, model.bytes)
  assert.equal(okGuard.mock.callCount(), 1)
  assert.deepEqual(await readdir(flatDir), ['notes.txt'])
  assert.equal(await readFile(join(flatDir, 'notes.txt'), 'utf8'), 'keep me')
  assert.deepEqual(await store.inspect(model), empty)

  // Standard DSH_HOME layout reports symbolic $DSH_HOME path and removes an empty folder cleanly.
  const stdRoot = join(dir, 'home', 'speech-to-text', 'qwen3-asr')
  const stdFlat = join(stdRoot, 'models', model.id)
  const stdStore = new ModelStore({ runtimeDirectory, dataRoot: stdRoot, retries: 0, models: [model] })
  await writeFlat(stdFlat, payloads)
  assert.deepEqual(await stdStore.inspect(model), { complete: true, bytes: model.bytes, removable: true })
  assert.equal(stdStore.location(model), `$DSH_HOME/speech-to-text/qwen3-asr/models/${model.id}`)
  await stdStore.remove(model, undefined, model.bytes)
  await assert.rejects(lstat(stdFlat), { code: 'ENOENT' })
  assert.deepEqual(await stdStore.inspect(model), empty)
  assert.equal(fetch.mock.callCount(), 0)
})

test('flat shared-root removal rejects tampered files, hardlinks and symlinks without deleting targets', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const { model, payloads } = makeTinyModel()
  const outside = join(dir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'config.json'), payloads.get('config.json'))

  // Same-size tampered file (both before inspect and after inspect saw a valid snapshot).
  const tamperedRoot = join(dir, 'tampered')
  const tamperedFlat = join(tamperedRoot, 'models', model.id)
  const tamperedStore = new ModelStore({ runtimeDirectory, dataRoot: tamperedRoot, retries: 0, models: [model] })
  await writeFlat(tamperedFlat, payloads)
  assert.equal((await tamperedStore.inspect(model)).removable, true)
  const damaged = Buffer.alloc(payloads.get('config.json').length)
  await writeFile(join(tamperedFlat, 'config.json'), damaged)
  assert.deepEqual(await tamperedStore.inspect(model), empty)
  await assert.rejects(tamperedStore.remove(model), { code: 'conflict' })
  assert.deepEqual(await readFile(join(tamperedFlat, 'config.json')), damaged)
  assert.deepEqual(await readFile(join(tamperedFlat, 'model.bin')), payloads.get('model.bin'))

  // Hardlinked file in flatDir.
  const linkedRoot = join(dir, 'hardlink')
  const linkedFlat = join(linkedRoot, 'models', model.id)
  const linkedStore = new ModelStore({ runtimeDirectory, dataRoot: linkedRoot, retries: 0, models: [model] })
  await mkdir(linkedFlat, { recursive: true })
  await link(join(outside, 'config.json'), join(linkedFlat, 'config.json'))
  await writeFile(join(linkedFlat, 'model.bin'), payloads.get('model.bin'))
  await assert.rejects(linkedStore.remove(model), { code: 'conflict' })
  assert.deepEqual(await readFile(join(outside, 'config.json')), payloads.get('config.json'))
  assert.deepEqual(await readFile(join(linkedFlat, 'model.bin')), payloads.get('model.bin'))

  // Symlink file inside flatDir.
  const symFileRoot = join(dir, 'sym-file')
  const symFileFlat = join(symFileRoot, 'models', model.id)
  const symFileStore = new ModelStore({ runtimeDirectory, dataRoot: symFileRoot, retries: 0, models: [model] })
  await mkdir(symFileFlat, { recursive: true })
  await writeFile(join(symFileFlat, 'model.bin'), payloads.get('model.bin'))
  const symPath = join(symFileFlat, 'config.json')
  if (process.platform === 'win32') await symlink(outside, symPath, 'junction')
  else await symlink(join(outside, 'config.json'), symPath)
  await assert.rejects(symFileStore.remove(model), { code: 'conflict' })
  assert.ok((await lstat(symPath)).isSymbolicLink())
  assert.deepEqual(await readFile(join(outside, 'config.json')), payloads.get('config.json'))

  // Symlink ancestor (`models`) and symlink flatDir itself.
  for (const [index, component] of ['models', `models/${model.id}`].entries()) {
    const symRoot = join(dir, `sym-dir-${index}`)
    const symStore = new ModelStore({ runtimeDirectory, dataRoot: symRoot, retries: 0, models: [model] })
    const path = join(symRoot, component)
    await mkdir(join(path, '..'), { recursive: true })
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(symStore.inspect(model), { code: 'unsafe' })
    await assert.rejects(symStore.remove(model), { code: 'unsafe' })
  }
  assert.deepEqual(await readFile(join(outside, 'config.json')), payloads.get('config.json'))
  assert.equal(fetch.mock.callCount(), 0)
})

test('runtime fallback snapshots remain read-only when dataRoot is separate or equal to runtimeDirectory', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const { model, payloads } = makeTinyModel()
  const runtimeFlat = join(runtimeDirectory, 'models', model.id)
  await writeFlat(runtimeFlat, payloads)

  for (const dataRoot of [join(dir, 'separate-shared'), runtimeDirectory]) {
    const store = new ModelStore({ runtimeDirectory, dataRoot, retries: 0, models: [model] })
    assert.deepEqual(await store.inspect(model), { complete: true, bytes: model.bytes, removable: false })
    assert.equal(store.location(model), `runtimeDirectory/models/${model.id}`)
    await assert.rejects(store.remove(model), /Cannot remove a legacy runtime snapshot through the shared store/)
    for (const [name, data] of payloads) assert.deepEqual(await readFile(join(runtimeFlat, name)), data)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
