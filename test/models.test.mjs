import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MLX_MODELS, ONNX_MODELS, ModelStore } from '../models.js'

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
  const dir = await mkdtemp(join(tmpdir(), 'qwen-store-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtimeDirectory = join(dir, 'runtime')
  const store = new ModelStore({ runtimeDirectory, dataRoot: null })
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No network expected') })
  return { dir, runtimeDirectory, store, fetch }
}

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
    const [name, size] = model.files[0]
    fetch.mock.mockImplementation(async url => {
      assert.equal(url, `https://huggingface.co/${model.repo}/resolve/${model.revision}/tokenizer/${name}`)
      return new Response(Buffer.alloc(size))
    })
    await assert.rejects(store.download(model, t.signal), /merges.txt checksum mismatch/)
    assert.deepEqual(await readdir(store.directory(model)), [])
  }
  assert.notEqual(ONNX_MODELS[0].sha256['decoder.q8a4g4.onnx.data'], ONNX_MODELS[1].sha256['decoder.q8a4g4.onnx.data'])
})

test('inspection is read-only and the legacy path is reused without touching a complete snapshot', async (t) => {
  const { store, runtimeDirectory, dir, fetch } = await fixture(t)
  const folder = store.directory(legacy)
  assert.equal(folder, join(runtimeDirectory, 'model'))
  for (const model of [...MLX_MODELS.slice(1), ...ONNX_MODELS]) assert.equal(store.directory(model), join(runtimeDirectory, 'models', model.id))
  assert.deepEqual(await store.inspect(legacy), empty)
  await store.remove(small)
  assert.deepEqual(await readdir(dir), [])
  await mkdir(folder, { recursive: true })
  // Sparse fixtures exercise the cheap legacy size probe, without real weights or network access.
  for (const [name, size] of legacy.files) {
    const file = await open(join(folder, name), 'wx')
    try { await file.truncate(size) } finally { await file.close() }
  }
  assert.deepEqual(await store.inspect(legacy), { complete: true, bytes: legacy.bytes, removable: true })
  await store.download(legacy, t.signal)
  assert.equal(fetch.mock.callCount(), 0)
})

test('partial downloads retain verified files across attempts, with per-file progress and exact removal', async (t) => {
  const { store, fetch } = await fixture(t)
  const folder = store.directory(small)
  const prefix = `https://huggingface.co/${small.repo}/resolve/${small.revision}/`
  const events = []
  fetch.mock.mockImplementation(async (url) => {
    if (url === prefix + resource) return new Response(content)
    return new Response('Unavailable', { status: 503 })
  })
  await assert.rejects(store.download(small, t.signal, event => events.push(event)), /HTTP 503/)
  assert.deepEqual(events.slice(0, 2), [
    { resource, completedBytes: 0, totalBytes: content.length },
    { resource, completedBytes: content.length, totalBytes: content.length },
  ])
  assert.deepEqual(await readdir(folder), [resource])
  assert.deepEqual(await store.inspect(small), { complete: false, bytes: content.length, removable: true })
  await assert.rejects(store.download(small, t.signal), /HTTP 503/)
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [resource, 'chat_template.json', 'chat_template.json'].map(name => prefix + name))
  const neighbor = store.directory(legacy)
  await mkdir(neighbor)
  await writeFile(join(neighbor, resource), content)
  await writeFile(join(folder, 'my-notes'), 'mine')
  await writeFile(join(folder, 'other.part'), 'unmanaged')
  const guard = t.mock.fn()
  await store.remove(small, guard)
  assert.equal(guard.mock.callCount(), 1)
  assert.deepEqual((await readdir(folder)).sort(), ['my-notes', 'other.part'])
  assert.deepEqual(await readFile(join(neighbor, resource)), content)
  assert.deepEqual(await store.inspect(small), empty)
})

test('guard rejection or any later conflicting file prevents the entire removal', async (t) => {
  const { store } = await fixture(t)
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, resource), content)
  const guard = t.mock.fn(() => { throw new Error('Model in use') })
  await assert.rejects(store.remove(small, guard), /Model in use/)
  assert.deepEqual(await readFile(join(folder, resource)), content)
  await writeFile(join(folder, 'config.json'), 'unmanaged')
  assert.deepEqual(await store.inspect(small), { complete: false, bytes: content.length + 9, removable: true })
  await assert.rejects(store.remove(small, guard), /unexpected Qwen3-ASR model file/)
  await writeFile(join(folder, 'config.json'), Buffer.alloc(7_187))
  await assert.rejects(store.remove(small, guard), /config.json checksum mismatch/)
  assert.equal(guard.mock.callCount(), 1)
  assert.deepEqual(await readFile(join(folder, resource)), content)
  assert.deepEqual(await readFile(join(folder, 'config.json')), Buffer.alloc(7_187))
})

test('rejects unexpected lengths and hashes and never publishes partial data', async (t) => {
  const { store, fetch } = await fixture(t)
  for (const [body, reason] of [[content.subarray(1), /unexpected size/], [Buffer.alloc(143), /exceeds/],
    [Buffer.alloc(142), /checksum mismatch/]]) {
    fetch.mock.mockImplementation(async () => new Response(body))
    await assert.rejects(store.download(small, t.signal), reason)
    assert.deepEqual(await readdir(store.directory(small)), [])
  }
})

test('cancelled streaming removes its own staging file and preserves unrelated partial files', async (t) => {
  const { store, fetch } = await fixture(t)
  const controller = new AbortController()
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'someone.part'), 'other')
  fetch.mock.mockImplementation(async () => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(content.subarray(0, 6))
      setTimeout(() => controller.abort(), 20)
    },
  })))
  await assert.rejects(store.download(small, controller.signal), { name: 'AbortError' })
  assert.deepEqual(await readdir(folder), ['someone.part'])
  assert.deepEqual(await store.inspect(small), empty)
})

test('a conflicting file late in the manifest prevents writing anything into an external folder', async (t) => {
  const { runtimeDirectory, dir, fetch } = await fixture(t)
  const modelDirectory = join(dir, 'external')
  const store = new ModelStore({ runtimeDirectory, modelDirectory, dataRoot: null })
  await mkdir(modelDirectory)
  await writeFile(join(modelDirectory, 'model.safetensors'), 'personal')
  await assert.rejects(store.download(legacy, t.signal), /Refusing to replace/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readdir(modelDirectory), ['model.safetensors'])
  assert.equal(await readFile(join(modelDirectory, 'model.safetensors'), 'utf8'), 'personal')
})

test('external overrides and coincident model directories cannot be removed', async (t) => {
  const { runtimeDirectory, dir, store } = await fixture(t)
  const modelDirectory = join(dir, 'external')
  const custom = new ModelStore({ runtimeDirectory, modelDirectory, dataRoot: null })
  assert.equal(custom.directory(legacy), modelDirectory)
  assert.equal(custom.directory(small), store.directory(small))
  await mkdir(modelDirectory)
  await writeFile(join(modelDirectory, resource), content)
  assert.deepEqual(await custom.inspect(legacy), { ...empty, bytes: content.length })
  await assert.rejects(custom.remove(legacy), /configured modelDirectory/)
  assert.deepEqual(await readFile(join(modelDirectory, resource)), content)
  const overlap = new ModelStore({ runtimeDirectory, modelDirectory: store.directory(small), dataRoot: null })
  await mkdir(overlap.directory(small), { recursive: true })
  await writeFile(join(overlap.directory(small), resource), content)
  await assert.rejects(overlap.remove(small), /conflicts/)
  assert.deepEqual(await readFile(join(overlap.directory(small), resource)), content)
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
    const store = new ModelStore({ runtimeDirectory, dataRoot: null })
    const path = join(runtimeDirectory, component)
    await mkdir(join(path, '..'), { recursive: true })
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(store.inspect(small), /Unsafe/)
    await assert.rejects(store.download(small, t.signal), /Unsafe/)
    await assert.rejects(store.remove(small), /Unsafe/)
  }
  const store = new ModelStore({ runtimeDirectory: join(dir, 'real'), dataRoot: null })
  const folder = store.directory(small)
  await mkdir(folder, { recursive: true })
  const path = join(folder, resource)
  // A junction exercises the same no-follow guard without Developer Mode on Windows.
  if (process.platform === 'win32') await symlink(outside, path, 'junction')
  else await symlink(join(outside, resource), path)
  await assert.rejects(store.download(small, t.signal), /Refusing/)
  await assert.rejects(store.remove(small), /Refusing/)
  assert.deepEqual(await store.inspect(small), empty)
  assert.ok((await lstat(path)).isSymbolicLink())
  assert.deepEqual(await readFile(join(outside, resource)), content)
})

test('never overwrites or deletes a foreign file, even at the expected size or during download', async (t) => {
  const { store, fetch } = await fixture(t)
  const path = join(store.directory(legacy), resource)
  const foreign = Buffer.alloc(content.length)
  fetch.mock.mockImplementation(async () => {
    await writeFile(path, foreign)
    return new Response(content)
  })
  await assert.rejects(store.download(legacy, t.signal), { code: 'EEXIST' })
  await assert.rejects(store.remove(legacy), /checksum mismatch/)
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
  assert.equal(standalone.directory(legacy), join(runtimeDirectory, 'model'))
  assert.equal(custom.directory(legacy), join(dir, 'external'))
  await assert.rejects(custom.remove(legacy), /configured modelDirectory/)
  assert.throws(() => new ModelStore({ runtimeDirectory, dataRoot: 'relative' }), /absolute/)
  for (const model of [...MLX_MODELS, ...ONNX_MODELS]) {
    const expected = join(dataRoot, 'models', model.id)
    assert.equal(viaEnv.directory(model), expected)
    assert.equal(configured.directory(model), expected)
    assert.equal(desktop.directory(model), expected)
    assert.notEqual(other.directory(model), expected)
    if (model !== legacy) assert.equal(custom.directory(model), expected)
    assert.deepEqual(await desktop.inspect(model), empty)
  }
  assert.deepEqual(await readdir(dir), [])
  assert.equal(fetch.mock.callCount(), 0)
})

test('preparation copies only verified old files, keeping the old runtime independent and read-only', async t => {
  const { dir, runtimeDirectory, store: old, fetch } = await fixture(t)
  const dataRoot = join(dir, 'shared')
  const store = new ModelStore({ runtimeDirectory, dataRoot })
  const peer = new ModelStore({ runtimeDirectory: join(dir, 'other'), dataRoot })
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  for (const model of [legacy, small]) {
    const runtime = old.directory(model)
    await mkdir(runtime, { recursive: true })
    await writeFile(join(runtime, resource), content)
    await writeFile(join(runtime, 'chat_template.json'), Buffer.alloc(1161))
    await writeFile(join(runtime, 'personal'), 'not a model')
    assert.deepEqual(await store.inspect(model), empty)
    await assert.rejects(store.download(model, t.signal), /chat_template.json: HTTP 503/)
    const folder = store.directory(model)
    assert.deepEqual(await readdir(folder), [resource])
    assert.deepEqual(await peer.inspect(model), { complete: false, bytes: content.length, removable: true })
    const file = join(folder, resource)
    assert.notEqual((await lstat(file)).ino, (await lstat(join(runtime, resource))).ino)
    await assert.rejects(peer.remove(model, undefined, 0), /changed since confirmation/)
    assert.deepEqual(await readFile(file), content)
    await peer.remove(model, undefined, content.length)
    assert.deepEqual(await readdir(folder), [])
    assert.deepEqual(await readFile(join(runtime, resource)), content)
    assert.deepEqual(await readFile(join(runtime, 'chat_template.json')), Buffer.alloc(1161))
    assert.equal(await readFile(join(runtime, 'personal'), 'utf8'), 'not a model')
  }
  assert.equal(fetch.mock.callCount(), 2)
})

test('a changed shared file is neither reused, overwritten nor removed, even at the pinned size', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const store = new ModelStore({ runtimeDirectory, dataRoot: join(dir, 'root') })
  const folder = store.directory(small)
  const path = join(folder, resource)
  await mkdir(folder, { recursive: true })
  await writeFile(path, content)
  assert.equal((await store.inspect(small)).removable, true)
  const damaged = Buffer.alloc(content.length)
  await writeFile(path, damaged)
  assert.deepEqual(await store.inspect(small), { ...empty, bytes: damaged.length })
  await assert.rejects(store.download(small, t.signal), /checksum mismatch/)
  await assert.rejects(store.remove(small), /checksum mismatch/)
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
    const store = new ModelStore({ runtimeDirectory, dataRoot: join(home, 'speech-to-text', 'qwen3-asr') })
    const path = join(home, component)
    await mkdir(join(path, '..'), { recursive: true })
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(store.inspect(small), /Unsafe/)
    await assert.rejects(store.download(small, t.signal), /Unsafe/)
    await assert.rejects(store.remove(small), /Unsafe/)
  }
  const dataRoot = join(dir, 'shared')
  const modelDirectory = join(dataRoot, 'models', small.id)
  const store = new ModelStore({ runtimeDirectory, dataRoot, modelDirectory })
  await mkdir(modelDirectory, { recursive: true })
  await writeFile(join(modelDirectory, resource), content)
  await assert.rejects(store.remove(small), /conflicts/)
  assert.deepEqual(await readFile(join(modelDirectory, resource)), content)
  assert.deepEqual(await readFile(join(outside, resource)), content)
  assert.equal(fetch.mock.callCount(), 0)
})

test('concurrent installations accept a verified winner without replacing it', async t => {
  const { dir, runtimeDirectory, fetch } = await fixture(t)
  const dataRoot = join(dir, 'shared')
  const first = new ModelStore({ runtimeDirectory, dataRoot })
  const second = new ModelStore({ runtimeDirectory: join(dir, 'other'), dataRoot })
  const ready = Promise.withResolvers()
  let count = 0
  fetch.mock.mockImplementation(async url => {
    if (!url.endsWith(resource)) return new Response(null, { status: 503 })
    if (++count === 2) ready.resolve()
    await ready.promise
    return new Response(content)
  })
  await Promise.all([first, second].map(store => assert.rejects(store.download(small, t.signal), /HTTP 503/)))
  assert.deepEqual(await readdir(first.directory(small)), [resource])
  assert.deepEqual(await readFile(join(second.directory(small), resource)), content)
})
