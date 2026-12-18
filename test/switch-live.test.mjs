import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { mount } from '../fixtures/host.mjs'

const directory = process.env.QWEN3_SWITCH_FIXTURES
test('one DSH provider switches between all five cached models and transcribes a real WAV', {
  skip: !directory && 'Set QWEN3_SWITCH_FIXTURES to the prepared integration fixture directory', timeout: 180_000,
}, async t => {
  const { voice, request, dispose } = await mount({
    runtimeDirectory: join(directory, 'runtime'), modelDirectory: process.env.QWEN3_MLX_LEGACY ?? resolve('.mlx-runtime/model'),
    pythonPath: resolve('.mlx-runtime/venv/bin/python'),
  })
  t.after(dispose)
  const audio = await readFile(join(directory, 'brief.wav'))
  await Promise.all(voice.models.map(item => item.inspect()))
  const { models } = await request()
  assert.equal(models.length, 5)
  assert.ok(models.every(item => item.complete && item.phase === 'standby'), JSON.stringify(models))
  assert.ok(!models[0].removable && models[0].external)
  const phases = []
  t.after(voice.preparation.subscribe(() => phases.push(voice.preparation.snapshot().phase)))
  for (const model of models) {
    await request({ action: 'select', id: model.id })
    assert.equal(voice.info.id, 'qwen3-asr-1.7b')
    assert.equal(voice.info.name, model.name)
    const transcript = await voice.transcribe({ audio, language: 'auto' }, t.signal)
    t.diagnostic(`${model.name} ${JSON.stringify(transcript)}`)
    assert.match(transcript.text, /今天下午[三3]点开会/)
    assert.equal(voice.models.filter(item => item.worker.session).length, 1)
  }
  assert.ok(phases.includes('ready'))
})
