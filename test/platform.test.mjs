import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'
import { apple, cpu, mount } from '../fixtures/host.mjs'
import { GGUF_MODELS, MLX_MODELS, ONNX_MODELS } from '../models.js'
import { installRuntime, targetFor, targetsFor } from '../runtime.js'

const linux = (arch, glibcVersionRuntime) => ({
  platform: 'linux', arch, report: { getReport: () => ({ header: { glibcVersionRuntime } }) },
})
const platforms = [
  [{ platform: 'darwin', arch: 'arm64' }, 'aarch64-apple-darwin', 'mlx'],
  [{ platform: 'darwin', arch: 'x64' }, 'x86_64-apple-darwin', 'onnx'],
  [linux('x64', '2.27'), 'x86_64-unknown-linux-gnu', 'onnx'],
  [linux('arm64', '2.38'), 'aarch64-unknown-linux-gnu', 'onnx'],
  [{ platform: 'win32', arch: 'x64' }, 'x86_64-pc-windows-msvc', 'onnx'],
  [{ platform: 'win32', arch: 'arm64' }, 'aarch64-pc-windows-msvc', 'onnx'],
]

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'qwen 语音-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('Cordis awaits a non-constructible entry point and target selection prefers transcribe.cpp', () => {
  assert.throws(() => Reflect.construct(Object, [], apply), TypeError)
  const mac = { platform: 'darwin', arch: 'arm64' }
  const macTargets = targetsFor(mac)
  assert.deepEqual(macTargets.map(t => t.backend), ['gguf', 'mlx'])
  assert.equal(macTargets[0].accelerator, 'metal')
  assert.equal(targetFor(mac).backend, 'gguf')
  assert.equal(targetFor(mac, { backend: 'mlx' }).backend, 'mlx')
  assert.equal(targetFor(mac, { pythonPath: '/usr/bin/python3' }).backend, 'mlx')
  assert.equal(targetFor(mac, { modelDirectory: '/tmp/model' }).backend, 'mlx')
  const override = targetFor(mac, { cpuOnly: true, backend: 'onnx' })
  assert.equal(override.backend, 'onnx')
  assert.equal(override.archive, apple.archive)
  assert.equal(override.sha256, apple.sha256)
  assert.notEqual(override.venv, apple.venv)
  assert.equal(targetFor(mac, { cpuOnly: true }).backend, 'gguf')
  assert.equal(targetFor(mac, { cpuOnly: true }).accelerator, 'cpu')
  assert.equal(targetFor(mac, { cpuOnly: true }).cpuOnly, true)
  assert.equal(targetFor(mac, { cpuOnly: 'false', backend: 'mlx' }).backend, 'mlx')

  const winArm = { platform: 'win32', arch: 'arm64', env: {} }
  assert.deepEqual(targetsFor(winArm).map(t => t.backend), ['onnx'])
  assert.equal(targetFor(winArm).backend, 'onnx')
  const winArmCustom = { platform: 'win32', arch: 'arm64', env: { TRANSCRIBE_LIBRARY: 'C:\\custom\\transcribe.dll' } }
  assert.deepEqual(targetsFor(winArmCustom).map(t => t.backend), ['gguf', 'onnx'])
  assert.equal(targetsFor(winArmCustom)[0].tuple, null)
  assert.equal(targetsFor(winArmCustom)[0].library, 'transcribe.dll')

  for (const [host, expectedTuple, expectedAccel] of [
    [{ platform: 'darwin', arch: 'arm64', env: {} }, 'darwin-arm64-metal', 'metal'],
    [{ platform: 'darwin', arch: 'x64', env: {} }, 'darwin-x64-cpu', 'cpu'],
    [{ platform: 'linux', arch: 'x64', report: linux('x64', '2.27').report, env: {} }, 'linux-x64-cpu-vulkan', 'vulkan'],
    [{ platform: 'linux', arch: 'arm64', report: linux('arm64', '2.38').report, env: {} }, 'linux-arm64-cpu-vulkan', 'vulkan'],
    [{ platform: 'win32', arch: 'x64', env: {} }, 'win32-x64-cpu-vulkan', 'vulkan'],
  ]) {
    const [first, second] = targetsFor(host)
    assert.equal(first.backend, 'gguf')
    assert.equal(first.tuple, expectedTuple)
    assert.equal(first.accelerator, expectedAccel)
    assert.equal(second.backend, host.platform === 'darwin' && host.arch === 'arm64' ? 'mlx' : 'onnx')
  }
})

test('the six hosts select a matching archive, Python executable, worker and model catalog without installing', async t => {
  const root = await scratch(t)
  const hashes = new Set()
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network access') })
  for (const [host, asset, backend] of platforms) {
    const target = targetFor(host, { backend })
    const windows = host.platform === 'win32'
    assert.equal(target.backend, backend)
    assert.equal(target.archive, `uv-${asset}.${windows ? 'zip' : 'tar.gz'}`)
    assert.equal(target.member, windows ? 'uv.exe' : `uv-${asset}/uv`)
    assert.equal(target.executable.endsWith('.exe'), windows)
    assert.match(target.tar, windows ? /\\System32\\tar\.exe$/i : /\/tar$/)
    assert.match(target.sha256, /^[0-9a-f]{64}$/)
    hashes.add(target.sha256)
    assert.equal(basename(target.requirements), `requirements-${backend}.txt`)
    assert.match(target.probe, backend === 'mlx' ? /mlx_audio/ : /sherpa_onnx/)
    const mlx = backend === 'mlx'
    const catalog = mlx ? MLX_MODELS : ONNX_MODELS
    const invalid = mlx ? ONNX_MODELS[0] : MLX_MODELS[0]
    const records = new Map([['voice', { model: invalid.id }]])
    const runtimeDirectory = join(root, asset)
    const { voice, request, dispose, tool } = await mount({ runtimeDirectory }, records, target)
    try {
      await Promise.all(voice.models.map(item => item.inspect()))
      const list = await request()
      assert.equal(list.backend, backend)
      assert.deepEqual(list.models.map(m => m.id), catalog.map(m => m.id))
      assert.deepEqual(tool.parameters.properties.id.enum, list.models.map(m => m.id))
      assert.ok(list.models.every(m => m.phase === 'unprepared' && !m.external))
      assert.equal(voice.active.model, mlx ? MLX_MODELS[2] : ONNX_MODELS[0])
      assert.equal(voice.active.worker.backend, backend)
      assert.equal(voice.info.id, 'qwen3-asr-1.7b')
      assert.equal(voice.info.location, 'host-local')
      const venv = join(runtimeDirectory, mlx ? 'venv' : 'venv-onnx')
      assert.equal(voice.runtime.python, windows ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python'))
      assert.equal((await request({ action: 'prepare', id: invalid.id }, 400)).error, 'invalid')
      assert.equal(records.get('voice').model, invalid.id)
    } finally {
      await dispose()
    }
  }
  assert.equal(hashes.size, platforms.length)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readdir(root), [])
})

test('unsupported architectures, musl and older glibc have no engine or download actions', async t => {
  for (const host of [linux('arm64', undefined), linux('x64', '2.26'), linux('arm', '2.40'),
    { platform: 'win32', arch: 'ia32' }, { platform: 'freebsd', arch: 'x64' }]) {
    assert.deepEqual(targetsFor(host), [])
    assert.equal(targetFor(host), undefined)
  }
  const root = await scratch(t)
  const { request, dispose, tool } = await mount({ runtimeDirectory: join(root, 'runtime') }, undefined, null)
  t.after(dispose)
  assert.deepEqual(await request(), { using: false, busy: false, backend: 'unsupported', models: [] })
  assert.deepEqual(tool.parameters.properties.action.enum, ['list'])
  assert.equal((await request({ action: 'prepare', id: ONNX_MODELS[0].id }, 400)).error, 'invalid')
  assert.deepEqual(await readdir(root), [])
})

test('damaged installer archives are rejected before extraction, with no staging files left', async t => {
  const root = await scratch(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('damaged'))
  for (const [host, , backend] of platforms) {
    const target = targetFor(host, { backend })
    await assert.rejects(installRuntime(target, root, join(root, ...target.python), t.signal), /archive checksum mismatch/)
    assert.equal(fetch.mock.calls.at(-1).arguments[0], `https://github.com/astral-sh/uv/releases/download/0.13.9/${target.archive}`)
    assert.deepEqual(await readdir(root), [])
  }
})

test('CPU setup, tool selection, dictation and reuse stay separate from the MLX legacy folder', async t => {
  const root = await scratch(t)
  const config = { runtimeDirectory: root, modelDirectory: join(root, 'external-mlx'), hotwords: '千问, DSH' }
  const records = new Map([['voice', { model: MLX_MODELS[0].id, cleanup: true }]])
  const { voice, request, tool, ctx, dispose } = await mount(config, records, cpu)
  t.after(dispose)
  const [small, large] = voice.models
  await Promise.all(voice.models.map(item => item.inspect()))
  assert.equal(voice.active, small)
  assert.ok((await request()).models.every(item => !item.external))
  const installed = new Set()
  const { store } = voice.runtime
  t.mock.method(voice.runtime, 'check', async () => true)
  t.mock.method(store, 'inspect', async model => ({ complete: installed.has(model), bytes: installed.has(model) ? model.bytes : 0 }))
  t.mock.method(store, 'download', async model => { installed.add(model) })
  const warm = t.mock.method(large.worker, 'ensureStarted', async () => {})
  const transcribe = t.mock.method(large.worker, 'transcribe', async () => ({ text: 'language Chinese<asr_text>千问' }))
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  const call = action => tool.execute({ action, id: large.model.id }, { signal: t.signal })
  await call('prepare')
  await large.inspect()
  assert.equal(warm.mock.callCount(), 0)
  assert.equal(voice.active, small)
  await call('select')
  assert.equal(warm.mock.callCount(), 1)
  assert.equal((await request()).using, false)
  await call('use')
  assert.equal((await request()).using, true)
  assert.deepEqual(records.get('voice'), { model: large.model.id, cleanup: true })
  const result = await voice.transcribe({ audio: new Uint8Array(44), language: 'yue' }, t.signal)
  assert.equal(result.text, '千问')
  const [input] = transcribe.mock.calls[0].arguments
  assert.deepEqual(input.hotwords, ['千问', 'DSH'])
  assert.equal(input.language, 'yue')
  const restored = await mount(config, records, cpu)
  t.after(restored.dispose)
  assert.equal(restored.voice.active.model, ONNX_MODELS[1])
  const mac = await mount(config, records, apple)
  t.after(mac.dispose)
  assert.equal(mac.voice.active.model, MLX_MODELS[0])
  assert.equal(records.get('voice').model, ONNX_MODELS[1].id)
  assert.deepEqual(await readdir(root), [])
})

test('missing native transcribe.cpp library reports an actionable error without downloading', async t => {
  const root = await scratch(t)
  const missingNative = targetFor({ platform: 'win32', arch: 'arm64', env: { TRANSCRIBE_LIBRARY: join(root, 'missing.dll') } })
  const prevLib = process.env.TRANSCRIBE_LIBRARY
  t.after(() => {
    if (prevLib === undefined) delete process.env.TRANSCRIBE_LIBRARY
    else process.env.TRANSCRIBE_LIBRARY = prevLib
  })
  delete process.env.TRANSCRIBE_LIBRARY
  await assert.rejects(installRuntime({ ...missingNative, tuple: null }, root, undefined, t.signal), /transcribe\.cpp native library is missing/)
  assert.equal(GGUF_MODELS.length, 4)
})
