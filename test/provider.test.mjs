import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'

test('registers the existing voice provider ID and unregisters on disposal', async () => {
  const modelDirectory = await mkdtemp(join(tmpdir(), 'dsh-qwen-test-'))
  const providers = new Map()
  let dispose
  try {
    apply({
      effect(register) { dispose = register() },
      speechToText: {
        register(provider) {
          providers.set(provider.info.id, provider)
          return async () => { providers.delete(provider.info.id) }
        },
      },
    }, { modelDirectory, runtimeDirectory: modelDirectory })
    const provider = providers.get('qwen3-asr-1.7b')
    assert.equal(provider.info.location, 'host-local')
    await provider.inspect()
    const supported = process.platform === 'darwin' && process.arch === 'arm64'
    assert.equal(provider.preparation.snapshot().phase, supported ? 'unprepared' : 'failed')
    await dispose()
    assert.equal(providers.size, 0)
  } finally {
    await rm(modelDirectory, { recursive: true, force: true })
  }
})

test('transcribe removes only a leading Qwen3-ASR language header', async (t) => {
  const modelDirectory = await mkdtemp(join(tmpdir(), 'dsh-qwen-test-'))
  t.after(() => rm(modelDirectory, { recursive: true, force: true }))
  let provider
  apply({
    effect(register) { t.after(register()) },
    speechToText: {
      register(value) {
        provider = value
        return async () => {}
      },
    },
  }, { modelDirectory, runtimeDirectory: modelDirectory })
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
    const result = await provider.transcribe({ audio: new Uint8Array(44), language }, t.signal)
    assert.equal(result.text, expected, JSON.stringify(input))
  }
})
