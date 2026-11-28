import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'

const supported = process.platform === 'darwin' && process.arch === 'arm64'
const fixture = process.env.QWEN3_MLX_FRESH_SETUP

function mount(config) {
  let provider, dispose
  apply({
    effect(register) { dispose = register() },
    speechToText: { register(value) { provider = value; return async () => {} } },
  }, config)
  return { provider, dispose }
}

test('an empty runtime waits for Prepare and joins repeated clicks', { skip: !supported, timeout: 5_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qwen-prepare-test-'))
  const { provider, dispose } = mount({ runtimeDirectory: join(dir, 'runtime') })
  t.after(async () => { await dispose(); await rm(dir, { recursive: true, force: true }) })
  await provider.inspect()
  assert.equal(provider.preparation.snapshot().phase, 'unprepared')
  await assert.rejects(access(join(dir, 'runtime')), { code: 'ENOENT' })
  const setup = t.mock.method(provider.preparation, 'installRuntime', async (signal) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    signal.throwIfAborted()
  })
  provider.preparation.prepare()
  provider.preparation.prepare()
  // Let the real missing-path probe reach the mocked installer before cancellation.
  while (setup.mock.callCount() === 0) await new Promise((resolve) => setImmediate(resolve))
  await provider.preparation.cancel()
  assert.equal(setup.mock.callCount(), 1)
  assert.equal(provider.preparation.snapshot().phase, 'cancelled')
  setup.mock.mockImplementation(async () => { throw new Error('Fixture install failure') })
  provider.preparation.prepare()
  await provider.inspect()
  assert.equal(setup.mock.callCount(), 2)
  assert.deepEqual(provider.preparation.snapshot(), { phase: 'failed', message: 'Fixture install failure' })
  provider.preparation.prepare()
  await provider.inspect()
  assert.equal(setup.mock.callCount(), 3)
})

test('Prepare never modifies an externally managed Python override', { skip: !supported }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qwen-prepare-test-'))
  const runtimeDirectory = join(dir, 'runtime')
  const { provider, dispose } = mount({ runtimeDirectory, pythonPath: join(dir, 'missing-python') })
  t.after(async () => { await dispose(); await rm(dir, { recursive: true, force: true }) })
  await provider.inspect()
  provider.preparation.prepare()
  await provider.inspect()
  assert.equal(provider.preparation.snapshot().phase, 'failed')
  assert.match(provider.preparation.snapshot().message, /configured pythonPath/)
  await assert.rejects(access(runtimeDirectory), { code: 'ENOENT' })
})

test('Prepare installs MLX from scratch, warms it, and transcribes offline', {
  skip: !supported || (!fixture && 'set QWEN3_MLX_FRESH_SETUP to a short WAV to run the full first-run download'),
  timeout: 25 * 60_000,
}, async (t) => {
  const dir = await mkdtemp(join(process.env.QWEN3_SETUP_SCRATCH ?? tmpdir(), 'qwen-mlx-fresh-'))
  const { provider, dispose } = mount({ runtimeDirectory: dir })
  t.after(async () => { await dispose(); await rm(dir, { recursive: true, force: true }) })
  await provider.inspect()
  assert.equal(provider.preparation.snapshot().phase, 'unprepared')
  const phases = new Set()
  const resources = new Set()
  t.after(provider.preparation.subscribe(() => {
    const state = provider.preparation.snapshot()
    phases.add(state.phase)
    if (state.resource && !resources.has(state.resource)) {
      resources.add(state.resource)
      t.diagnostic(`Preparing ${state.resource}`)
    }
  }))
  provider.preparation.prepare()
  await provider.inspect()
  const state = provider.preparation.snapshot()
  assert.equal(state.phase, 'ready', JSON.stringify(state))
  assert.deepEqual([...phases], ['checking', 'downloading', 'loading', 'ready'])
  const result = await provider.transcribe({ audio: await readFile(fixture), language: 'auto' }, t.signal)
  assert.match(result.text, /今天下午三点开会/)
  t.diagnostic(JSON.stringify(result))
})
