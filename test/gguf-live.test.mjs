import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mount } from '../fixtures/host.mjs'
import { GGUF_MODELS } from '../models.js'
import { runtimeReady, targetFor } from '../runtime.js'
import { readWavPcm16Mono16k } from '../wav.js'

function buildWav({
  audioFormat = 1,
  channels = 1,
  sampleRate = 16_000,
  bitsPerSample = 16,
  samples = [],
  extraChunks = [],
  extraFmtBytes = 0,
} = {}) {
  const fmtSize = 16 + extraFmtBytes
  const fmt = Buffer.alloc(8 + fmtSize)
  fmt.write('fmt ', 0, 'ascii')
  fmt.writeUInt32LE(fmtSize, 4)
  fmt.writeUInt16LE(audioFormat, 8)
  fmt.writeUInt16LE(channels, 10)
  fmt.writeUInt32LE(sampleRate, 12)
  const blockAlign = channels * (bitsPerSample / 8)
  fmt.writeUInt32LE(sampleRate * blockAlign, 16)
  fmt.writeUInt16LE(blockAlign, 20)
  fmt.writeUInt16LE(bitsPerSample, 22)

  const data = Buffer.alloc(8 + samples.length * 2)
  data.write('data', 0, 'ascii')
  data.writeUInt32LE(samples.length * 2, 4)
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i], 8 + i * 2)

  const extras = extraChunks.map(([id, content]) => {
    const pad = content.length & 1
    const chunk = Buffer.alloc(8 + content.length + pad)
    chunk.write(id, 0, 'ascii')
    chunk.writeUInt32LE(content.length, 4)
    content.copy(chunk, 8)
    return chunk
  })
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), ...extras, fmt, data])
  const header = Buffer.alloc(8)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, body])
}

test('WAV parser accepts canonical, padded metadata, extended fmt and empty PCM16 mono 16 kHz WAVs', () => {
  const canonical = buildWav({ samples: [0, 16384, -32768, 32767] })
  const pcm = readWavPcm16Mono16k(canonical)
  assert.equal(pcm.length, 4)
  assert.equal(pcm[0], 0)
  assert.equal(pcm[1], 0.5)
  assert.equal(pcm[2], -1)
  assert.ok(Math.abs(pcm[3] - 32767 / 32768) < 1e-6)
  // Mutating the source bytes must not alter the returned Float32Array.
  canonical.fill(0)
  assert.equal(pcm[1], 0.5)

  const withMetadata = buildWav({
    samples: [8192, -8192],
    extraFmtBytes: 2,
    extraChunks: [['JUNK', Buffer.from('abc')], ['LIST', Buffer.from('info')]],
  })
  const parsedMeta = readWavPcm16Mono16k(withMetadata)
  assert.deepEqual([...parsedMeta], [0.25, -0.25])

  const empty = readWavPcm16Mono16k(buildWav({ samples: [] }))
  assert.equal(empty.length, 0)
})

test('WAV parser rejects non-RIFF, wrong formats, missing fmt and truncated data', () => {
  const cases = [
    Buffer.from('not a wav'),
    new Uint8Array(44),
    buildWav({ audioFormat: 3, samples: [0] }),
    buildWav({ channels: 2, samples: [0, 0] }),
    buildWav({ sampleRate: 44_100, samples: [0] }),
    buildWav({ bitsPerSample: 24, samples: [0, 0, 0] }),
    buildWav({ samples: [0, 1, 2, 3] }).subarray(0, 48),
  ]
  // data chunk before fmt chunk
  const reversed = Buffer.concat([
    Buffer.from('RIFF\x24\x00\x00\x00WAVEdata\x02\x00\x00\x00\x00\x00', 'binary'),
    Buffer.from('fmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00', 'binary'),
  ])
  cases.push(reversed)
  for (const bad of cases) {
    assert.throws(() => readWavPcm16Mono16k(bad), /Expected a 16 kHz mono PCM16 WAV recording/)
  }
})

const ggufTarget = targetFor(process, { backend: 'gguf' })
const nativeInstalled = !!ggufTarget && await runtimeReady(ggufTarget)

test('isolated ELECTRON_RUN_AS_NODE subprocess resolves transcribe-cpp artifactDir and backends cleanly', {
  skip: !nativeInstalled && 'transcribe-cpp native library is not installed on this host',
  timeout: 30_000,
}, async () => {
  const script = [
    'import("transcribe-cpp").then(async ({ artifactDir, getAvailableBackendsAsync }) => {',
    '  const dir = artifactDir();',
    '  const backends = await getAvailableBackendsAsync();',
    '  process.stdout.write(JSON.stringify({ dir, backends }) + "\\n");',
    '}).catch((err) => {',
    '  process.stderr.write(String(err?.stack ?? err) + "\\n");',
    '  process.exitCode = 1;',
    '});',
  ].join('\n')
  const { code, stdout, stderr } = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
  assert.equal(code, 0, stderr)
  const lines = stdout.trim().split('\n')
  assert.equal(lines.length, 1, `unexpected stdout output: ${stdout}`)
  const info = JSON.parse(lines[0])
  await access(info.dir)
  assert.ok(Array.isArray(info.backends) && info.backends.length > 0, JSON.stringify(info))
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    assert.ok(info.backends.some(b => /metal/i.test(b.kind) || /metal/i.test(b.name)), JSON.stringify(info.backends))
  }
})

test('a clean host downloads Qwen3-ASR 0.6B GGUF and transcribes Cantonese in an isolated transcribe.cpp worker', {
  skip: process.env.QWEN3_GGUF_FRESH_SETUP !== '1' && 'Set QWEN3_GGUF_FRESH_SETUP=1 to download the 0.6B GGUF and a test WAV',
  timeout: 25 * 60_000,
}, async (t) => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'qwen-gguf-'))
  let host
  t.after(async () => {
    await host?.dispose()
    await rm(runtimeDirectory, { recursive: true, force: true })
  })
  host = await mount({ runtimeDirectory }, undefined, ggufTarget)
  const { voice } = host
  await voice.active.inspect()
  assert.equal(voice.active.model, GGUF_MODELS[0])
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
  t.diagnostic(`${process.platform} ${process.arch} gguf ${result.inferenceSeconds.toFixed(2)}s`)
  const { child } = voice.active.worker.session
  await host.dispose()
  host = undefined
  assert.equal(child.exitCode, 0, `Idle GGUF worker stopped by ${child.signalCode ?? child.exitCode}`)
})
