import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { apple, mount } from '../fixtures/host.mjs'

test('the bundle supplies a shared model root while workers and preferences stay independent', async t => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /dataRoot: !!js dshHomePath\('speech-to-text', 'qwen3-asr'\)/u)
  const home = await realpath(await mkdtemp(join(tmpdir(), 'qwen-home-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const dataRoot = join(home, 'speech-to-text', 'qwen3-asr')
  for (const [profile, id] of [['first', 'qwen3-asr-1.7b-4bit'], ['second', 'qwen3-asr-0.6b-8bit']]) {
    const runtimeDirectory = join(home, profile)
    const records = new Map([['voice', { model: id }]])
    const { voice, provider, dispose, request } = await mount({ runtimeDirectory, dataRoot }, records, apple)
    try {
      await Promise.all(voice.models.map(item => item.inspect()))
      assert.equal(provider.model.id, id)
      assert.equal(provider.worker.pythonPath, join(runtimeDirectory, 'venv', 'bin', 'python'))
      assert.ok(provider.worker.modelDirectory().startsWith(join(dataRoot, 'models', id) + sep))
      assert.ok(provider.worker.modelDirectory().endsWith(sep + 'files'))
      const list = await request()
      assert.equal(list.models.find(item => item.active).location, `$DSH_HOME/speech-to-text/qwen3-asr/models/${id}`)
      assert.ok(!JSON.stringify(list).includes(home))
    } finally { await dispose() }
  }
  assert.deepEqual(await readdir(home), [])
})

test('registers the existing voice provider ID and unregisters on disposal', async () => {
  const modelDirectory = await mkdtemp(join(tmpdir(), 'dsh-qwen-test-'))
  const { voice, provider, dispose } = await mount({ modelDirectory, runtimeDirectory: modelDirectory }, undefined, apple)
  try {
    assert.equal(voice.info.id, 'qwen3-asr-1.7b')
    assert.equal(voice.info.name, 'Qwen3-ASR 1.7B (MLX, 8-bit)')
    assert.equal(provider.info.location, 'host-local')
    await provider.inspect()
    assert.equal(provider.preparation.snapshot().phase, 'unprepared')
  } finally {
    await dispose()
    await rm(modelDirectory, { recursive: true, force: true })
  }
})

test('transcribe removes only a leading Qwen3-ASR language header', async (t) => {
  const modelDirectory = await mkdtemp(join(tmpdir(), 'dsh-qwen-test-'))
  t.after(() => rm(modelDirectory, { recursive: true, force: true }))
  const { provider, voice, dispose } = await mount({ modelDirectory, runtimeDirectory: modelDirectory })
  t.after(dispose)
  await provider.inspect()
  t.mock.method(provider.preparation, 'snapshot', () => ({ phase: 'ready' }))
  let raw
  t.mock.method(provider.worker, 'transcribe', async () => ({ text: raw }))

  const cases = [
    ['language Chinese<asr_text>今天天气不错。', '今天天气不错。', 'auto'],
    [' \tlanguage Chinese\r\n<asr_text>  你好\n世界  ', '你好\n世界', 'zh'],
    ['language Arabic<asr_text>مرحبا', 'مرحبا', 'auto'],
    ['language None<asr_text>', '', 'auto'],
    ['language Chinese<asr_text>正文里的 <asr_text> 要保留。', '正文里的 <asr_text> 要保留。', 'auto'],
    ['  正常转写。  ', '正常转写。', 'auto'],
    ['language Chinese is spoken here.', 'language Chinese is spoken here.', 'auto'],
    ['language Chinese is spoken here. <asr_text> 示例', 'language Chinese is spoken here. <asr_text> 示例', 'auto'],
    ['language Unknown<asr_text> 示例', 'language Unknown<asr_text> 示例', 'auto'],
    ['<asr_text> 是示例标签。', '<asr_text> 是示例标签。', 'auto'],
    ['第一行是正文。\nlanguage Chinese<asr_text> 示例', '第一行是正文。\nlanguage Chinese<asr_text> 示例', 'auto'],
  ]
  for (const [input, expected, language] of cases) {
    raw = input
    const result = await voice.transcribe({ audio: new Uint8Array(44), language }, t.signal)
    assert.equal(result.text, expected, JSON.stringify(input))
  }
})
