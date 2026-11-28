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
    }, { modelDirectory })
    const provider = providers.get('qwen3-asr-1.7b')
    assert.equal(provider.info.location, 'host-local')
    await provider.inspect()
    assert.equal(provider.preparation.snapshot().phase, 'unprepared')
    await dispose()
    assert.equal(providers.size, 0)
  } finally {
    await rm(modelDirectory, { recursive: true, force: true })
  }
})
