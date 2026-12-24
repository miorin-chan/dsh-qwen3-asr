import assert from 'node:assert/strict'
import { apply, registerVoice } from '../index.js'
import { targetFor } from '../runtime.js'

export const gguf = targetFor({ platform: 'darwin', arch: 'arm64' })
export const apple = targetFor({ platform: 'darwin', arch: 'arm64' }, { backend: 'mlx' })
export const cpu = targetFor({ platform: 'darwin', arch: 'x64' }, { backend: 'onnx' })

export async function mount(config = {}, records = new Map(), target) {
  const effects = []
  const providers = new Map()
  let selection = 'other'
  let route, tool
  const speechToText = {
    register(provider) {
      const id = provider.info.id
      assert.ok(!providers.has(id))
      providers.set(id, provider)
      return async () => { providers.delete(id) }
    },
    configure({ providerId }) { selection = providerId },
    snapshot: () => ({ selection: { providerId: selection } }),
  }
  const ctx = {
    speechToText,
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    effect(init) { effects.push(init()) },
    inject(names, init) { if (names.every(name => name in ctx)) init(ctx) },
    storageDomain: {
      async open({ name, version, tables }) {
        assert.equal(name, 'qwen3_asr')
        assert.equal(version, 1)
        assert.deepEqual(Object.keys(tables), ['choices'])
        return {
          table: () => ({
            get: key => records.get(key),
            put: async (key, value) => records.set(key, tables.choices.valueSchema.parse(value)),
          }),
          async close() {},
        }
      },
    },
    connection: { fetch: { register(value) { route = value; return () => { route = undefined } } } },
    tools: { register(value) { tool = value; return () => { tool = undefined } } },
  }
  if (target === undefined) await apply(ctx, config)
  else await registerVoice(ctx, config, target)
  const expected = target === null || (Array.isArray(target) && target.length === 0) ? 0 : 1
  assert.equal(providers.size, expected)
  const voice = providers.get('qwen3-asr-1.7b')
  if (expected === 1) assert.ok(voice)
  assert.equal(route.path, '/api/qwen3-asr/models')
  async function request(body, status = 200) {
    const result = await route.fetch(new Request('http://localhost' + route.path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }))
    const data = await result.json()
    assert.equal(result.status, status, JSON.stringify(data))
    return data
  }
  async function dispose() {
    while (effects.length) await effects.pop()()
    assert.equal(providers.size, 0)
    assert.equal(route, undefined)
    assert.equal(tool, undefined)
  }
  return { voice, provider: voice?.active, request, route, tool, ctx, dispose, records }
}
