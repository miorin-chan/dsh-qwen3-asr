import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import * as qwen from '../index.js'
import { MLX_MODELS, ONNX_MODELS } from '../models.js'

for (const [backend, key] of [['mlx', 'QWEN3_DSH_FIXTURES'], ['onnx', 'QWEN3_DSH_ONNX_FIXTURES']]) {
  test(`DSH routes ${backend} audio, persists choices and releases the route on disable`, {
    skip: !process.env[key] && `Run in the DSH Node runtime with ${key}`, timeout: 90_000,
  }, t => exerciseController(t, process.env[key], backend === 'onnx'))
}

async function exerciseController(t, fixtures, cpuOnly) {
  const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { Context } = load('@deepseek-ai/cordis')
  const directory = await mkdtemp(join(tmpdir(), 'qwen-dsh-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const providerId = MLX_MODELS[0].id
  ctx.provide('systemPrompt', { tools: () => () => {} })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write' }) })
  for (const [name, config] of [
    ['storage'], ['storage-json', { root: directory }], ['storage-domain', { backend: 'json' }],
    ['experimental-speech-to-text', { defaultProvider: providerId }], ['client-connection', {}],
    ['typert-registry'], ['experimental-api-speech-to-text', {}], ['tools', {}],
  ]) {
    const plugin = load('@deepseek-ai/dsh-' + name)
    await ctx.plugin(plugin.default ?? plugin, config)
  }
  const controller = ctx.get('speechController')
  const connection = ctx.get('connection')
  const handler = connection.createSharedFetchHandler('/api')
  const fetch = (body, peer = connection.browserPeer) => handler.fetch(new Request('http://localhost/api/qwen3-asr/models', body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), peer)
  const runtimeDirectory = join(fixtures, 'runtime')
  const config = cpuOnly ? { runtimeDirectory, cpuOnly, backend: 'onnx' } : {
    runtimeDirectory, pythonPath: resolve('.mlx-runtime/venv/bin/python'),
    ...(process.env.QWEN3_DSH_MODEL_ROOT ? { dataRoot: process.env.QWEN3_DSH_MODEL_ROOT }
      : { modelDirectory: process.env.QWEN3_MLX_LEGACY ?? resolve('.mlx-runtime/model') }),
  }
  assert.equal((await fetch()).status, 404)
  const mounted = ctx.plugin(qwen, config)
  await mounted
  assert.equal(controller.catalog().providers.length, 1)
  const tool = ctx.get('tools').registered('qwen3_asr_models')
  assert.equal(tool.name, 'qwen3_asr_models')
  assert.equal((await fetch(undefined, { principal: { kind: 'guest' } })).status, 403)
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])
  for await (const update of controller.follow(signal)) {
    const { phase } = update.providers[0].preparation
    if (phase === 'checking') continue
    assert.equal(phase, 'standby')
    break
  }
  const audioBase64 = (await readFile(join(fixtures, 'canonical/brief.wav'))).toString('base64')
  assert.equal((await (await fetch()).json()).runtime, 'ready')
  await assert.rejects(controller.transcribe({ audioBase64: 'Zm9v' }, signal))
  const transcript = await controller.transcribe({ audioBase64 }, signal)
  assert.deepEqual(Object.keys(transcript).sort(), ['audioSeconds', 'inferenceSeconds', 'text'])
  assert.match(transcript.text, /今天下午[三3]点开会/)
  const target = cpuOnly ? ONNX_MODELS[1] : MLX_MODELS[2]
  const choice = await fetch({ action: 'select', id: target.id })
  assert.equal(choice.status, 200)
  assert.equal((await choice.json()).models.find(m => m.active).id, target.id)
  assert.equal((await fetch({ action: 'cleanup', enabled: true })).status, 400)
  assert.match((await controller.transcribe({ audioBase64 }, signal)).text, /今天下午[三3]点开会/)
  await mounted.dispose()
  assert.equal(controller.catalog().providers.length, 0)
  assert.equal((await fetch()).status, 404)
  const reloaded = ctx.plugin(qwen, config)
  await reloaded
  const snapshot = controller.catalog()
  assert.deepEqual(snapshot.providers.map(p => [p.id, p.name]), [[providerId, target.name]])
  const restored = await (await fetch()).json()
  assert.ok(restored.using && !('cleanup' in restored))
  assert.equal(restored.models.find(m => m.active).removable, false)
  await reloaded.dispose()
}
