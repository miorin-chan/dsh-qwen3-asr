import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mount } from '../fixtures/host.mjs'
import { ONNX_MODELS } from '../models.js'
import { targetFor } from '../runtime.js'

const fixtures = process.env.QWEN3_ONNX_FIXTURES

test('both local CPU models keep mixed-language speech through the last sentence of a 105 s recording', {
  skip: !fixtures && 'Set QWEN3_ONNX_FIXTURES to a directory with runtime, brief.wav and long.wav',
  timeout: 10 * 60_000,
}, async t => {
  const { voice, request, dispose } = await mount(
    { runtimeDirectory: join(fixtures, 'runtime'), cpuOnly: true },
    undefined,
    targetFor(process, { cpuOnly: true, backend: 'onnx' }),
  )
  t.after(dispose)
  const brief = await readFile(join(fixtures, 'brief.wav'))
  const long = await readFile(join(fixtures, 'long.wav'))
  await Promise.all(voice.models.map(item => item.inspect()))
  const list = await request()
  assert.equal(list.backend, 'onnx')
  assert.ok(list.models.every(m => m.complete && m.phase === 'standby'), JSON.stringify(list))
  for (const model of ONNX_MODELS) {
    await request({ action: 'select', id: model.id })
    assert.equal(voice.active.model, model)
    const { worker } = voice.active
    const pid = worker.session.child.pid
    assert.equal(voice.models.filter(item => item.worker.session).length, 1)
    const first = await voice.transcribe({ audio: brief, language: 'zh' }, t.signal)
    assert.equal(first.audioSeconds, 2.187875)
    assert.match(first.text, /今天下午[三3]点开会/)
    const result = await voice.transcribe({ audio: long, language: 'auto' }, t.signal)
    assert.equal(result.audioSeconds, 104.8360625)
    assert.match(result.text, /Please keep the original audio/i)
    assert.match(result.text, /The backup folder is called Blue Lantern/i)
    assert.match(result.text, /星河档案已经完整读完/)
    assert.equal(worker.session.child.pid, pid)
    t.diagnostic(JSON.stringify({ id: model.id, brief: first.inferenceSeconds, long: result.inferenceSeconds }))
    await worker.stop()
    assert.equal(voice.preparation.snapshot().phase, 'standby')
    assert.match((await voice.transcribe({ audio: brief, language: 'auto' }, t.signal)).text, /今天下午[三3]点开会/)
    assert.notEqual(worker.session.child.pid, pid)
  }
})

test('a clean host installs the native CPU runtime and recognizes Cantonese through the UTF-8 worker', {
  skip: process.env.QWEN3_ONNX_FRESH_SETUP !== '1' && 'Set QWEN3_ONNX_FRESH_SETUP=1 to download the runtime, 0.6B and a test WAV',
  timeout: 25 * 60_000,
}, async t => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'qwen 语音-'))
  let host
  t.after(async () => {
    // The resident worker holds the model directory open on Windows.
    await host?.dispose()
    await rm(runtimeDirectory, { recursive: true, force: true })
  })
  const cpuOnly = process.platform === 'darwin' && process.arch === 'arm64'
  host = await mount({ runtimeDirectory, cpuOnly }, undefined, targetFor(process, { cpuOnly, backend: 'onnx' }))
  const { voice } = host
  await voice.active.inspect()
  assert.equal(voice.active.model, ONNX_MODELS[0])
  assert.equal(voice.preparation.snapshot().phase, 'unprepared')
  voice.preparation.prepare()
  await voice.active.inspect()
  const state = voice.preparation.snapshot()
  assert.equal(state.phase, 'ready', JSON.stringify(state))
  const url = 'https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/test_wavs/cantonese.wav'
  const response = await fetch(url, { signal: t.signal })
  assert.ok(response.ok, `HTTP ${response.status}`)
  const audio = Buffer.from(await response.arrayBuffer())
  assert.equal(createHash('sha256').update(audio).digest('hex'), 'ec832e035c13c670e0cf68dee0ca5dfae38bf2c583aab31e587441cb3eba3f3f')
  const result = await voice.transcribe({ audio, language: 'yue' }, t.signal)
  assert.equal(result.audioSeconds, 16.45)
  assert.match(result.text, /香港/)
  assert.match(result.text, /多謝|多谢/)
  t.diagnostic(`${process.platform} ${process.arch} ${result.inferenceSeconds.toFixed(2)}s`)
  const { child } = voice.active.worker.session
  await host.dispose()
  host = undefined
  assert.equal(child.exitCode, 0, `Idle Python worker stopped by ${child.signalCode ?? child.exitCode}`)
})
