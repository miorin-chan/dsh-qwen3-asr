import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { apple, mount } from '../fixtures/host.mjs'

const fixtures = process.env.QWEN3_MLX_FIXTURES

test('warms one resident MLX process, then transcribes first, repeated and long audio', {
  skip: !fixtures && 'set QWEN3_MLX_FIXTURES to an absolute path containing brief.wav and long.wav',
  timeout: 90_000,
}, async (t) => {
  const { provider, dispose } = await mount({}, undefined, apple)
  t.after(dispose)
  const phases = [provider.preparation.snapshot().phase]
  t.after(provider.preparation.subscribe(() => phases.push(provider.preparation.snapshot().phase)))
  const boot = performance.now()
  await provider.inspect()
  provider.preparation.prepare()
  await provider.inspect()
  const bootSeconds = (performance.now() - boot) / 1000
  const readiness = provider.preparation.snapshot()
  assert.equal(readiness.phase, 'ready', JSON.stringify(readiness))
  assert.deepEqual(phases, ['checking', 'standby', 'checking', 'loading', 'ready'])
  const pid = provider.worker.session.child.pid
  const brief = await readFile(join(fixtures, 'brief.wav'))
  const long = await readFile(join(fixtures, 'long.wav'))
  const results = []
  for (const [label, audio, language, expected, duration] of [
    ['first', brief, 'auto', '今天下午三点开会', 2.187875],
    ['repeat', brief, 'auto', '今天下午三点开会', 2.187875],
    ['forced-zh', brief, 'zh', '今天下午三点开会', 2.187875],
    ['long', long, 'auto', '星河档案已经完整读完', 104.8360625],
    ['after-long', brief, 'auto', '今天下午三点开会', 2.187875],
  ]) {
    const result = await provider.transcribe({ audio, language }, t.signal)
    assert.equal(result.audioSeconds, duration)
    assert.ok(result.text.includes(expected), `${label}: ${result.text}`)
    assert.doesNotMatch(result.text, /^language\s+\w+\s*<asr_text>/)
    assert.equal(provider.worker.session.child.pid, pid)
    if (label === 'long') {
      assert.match(result.text, /Please keep the original audio/)
      assert.match(result.text, /The backup folder is called Blue Lantern/i)
    }
    results.push([label, result.inferenceSeconds])
  }
  t.diagnostic(JSON.stringify({ bootAndWarmupSeconds: bootSeconds, pid, inferenceSeconds: Object.fromEntries(results) }))
  await provider.worker.stop()
  assert.equal(provider.preparation.snapshot().phase, 'standby')
  const recovered = await provider.transcribe({ audio: brief, language: 'auto' }, t.signal)
  assert.match(recovered.text, /今天下午三点开会/)
  assert.equal(provider.preparation.snapshot().phase, 'ready')
  assert.notEqual(provider.worker.session.child.pid, pid)
})
