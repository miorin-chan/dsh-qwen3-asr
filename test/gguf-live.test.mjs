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
import { joinChunkTranscripts, readWavPcm16Mono16k, splitPcmAtSilence } from '../wav.js'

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

function buildTone(seconds, amplitude = 0.5, sampleRate = 16_000) {
  const pcm = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate)
  }
  return pcm
}

test('splitPcmAtSilence leaves clips up to 60 s untouched and rejects non-Float32Array input', () => {
  for (const length of [0, 16_000 * 16, 16_000 * 60]) {
    const pcm = new Float32Array(length)
    const chunks = splitPcmAtSilence(pcm)
    assert.equal(chunks.length, 1)
    assert.equal(chunks[0], pcm)
  }
  for (const bad of [null, undefined, [], [0, 0.1], new Int16Array(10), new Uint8Array(10), 'pcm']) {
    assert.throws(() => splitPcmAtSilence(bad), TypeError)
  }
})

test('splitPcmAtSilence splits a 105 s waveform inside the silence valley with zero-copy conservation', () => {
  const sampleRate = 16_000
  const pcm = buildTone(105, 0.5, sampleRate)
  const valleyStart = 49.5 * sampleRate
  const valleyEnd = 50.5 * sampleRate
  for (let i = valleyStart; i < valleyEnd; i++) pcm[i] *= 0.002

  const chunks = splitPcmAtSilence(pcm)
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].length + chunks[1].length, pcm.length)
  assert.ok(chunks[0].length >= valleyStart && chunks[0].length <= valleyEnd,
    `expected split inside [${valleyStart}, ${valleyEnd}], got ${chunks[0].length}`)
  assert.equal(chunks[0].buffer, pcm.buffer)
  assert.equal(chunks[1].buffer, pcm.buffer)
  assert.equal(chunks[0].byteOffset, 0)
  assert.equal(chunks[1].byteOffset, chunks[0].byteLength)
})

test('splitPcmAtSilence splits continuous loud 120 s audio, threshold+1, and tight custom bounds cleanly', () => {
  const sampleRate = 16_000
  const loud = buildTone(120, 0.5, sampleRate)
  const chunks = splitPcmAtSilence(loud)
  assert.ok(chunks.length >= 3, `expected at least 3 chunks, got ${chunks.length}`)
  assert.equal(chunks.reduce((sum, c) => sum + c.length, 0), loud.length)
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 58 * sampleRate, `chunk exceeded 58 s: ${chunk.length}`)
    assert.ok(chunk.length >= 10 * sampleRate, `chunk shorter than 10 s: ${chunk.length}`)
  }

  const justOver = buildTone(60, 0.5, sampleRate)
  const extended = new Float32Array(justOver.length + 1)
  extended.set(justOver)
  const overChunks = splitPcmAtSilence(extended)
  assert.equal(overChunks.length, 2)
  assert.equal(overChunks[0].length + overChunks[1].length, extended.length)
  assert.ok(overChunks[0].length <= 58 * sampleRate)
  assert.ok(overChunks[1].length >= 10 * sampleRate)

  const tight = buildTone(51, 0.5, sampleRate)
  const tightChunks = splitPcmAtSilence(tight, {
    thresholdSeconds: 50,
    targetSeconds: 50,
    maxChunkSeconds: 50,
    searchSeconds: 5,
    minTailSeconds: 10,
  })
  assert.equal(tightChunks.length, 2)
  assert.equal(tightChunks[0].length + tightChunks[1].length, tight.length)
  assert.ok(tightChunks[0].length <= 50 * sampleRate)
  assert.ok(tightChunks[1].length >= 10 * sampleRate)
})

test('joinChunkTranscripts strips recognized Qwen headers and spaces only ASCII word boundaries', () => {
  assert.equal(joinChunkTranscripts([]), '')
  assert.equal(joinChunkTranscripts(['', '   ', 'language Chinese<asr_text>  ']), '')
  assert.equal(
    joinChunkTranscripts([
      'language Chinese<asr_text>你好，',
      '   ',
      'language Chinese<asr_text>  世界。',
    ]),
    '你好，世界。',
  )
  assert.equal(
    joinChunkTranscripts([
      'language English<asr_text>Hello',
      'language English<asr_text>world',
      '2026',
    ]),
    'Hello world 2026',
  )
  assert.equal(
    joinChunkTranscripts([
      'language Cantonese<asr_text>香港',
      'language English<asr_text>MLX',
      '测试',
    ]),
    '香港MLX测试',
  )
  assert.equal(
    joinChunkTranscripts([
      'language Chinese\n<asr_text>前文',
      'language Unknown<asr_text>kept',
    ]),
    '前文language Unknown<asr_text>kept',
  )
  assert.equal(
    joinChunkTranscripts([
      'prefix language Chinese<asr_text>literal',
      'tail',
    ]),
    'prefix language Chinese<asr_text>literal tail',
  )
})

const ggufTarget = targetFor(process, { backend: 'gguf' })
const nativeInstalled = !!ggufTarget && await runtimeReady(ggufTarget)

test('isolated ELECTRON_RUN_AS_NODE subprocess resolves transcribe-cpp artifactDir and backends cleanly', {
  skip: !nativeInstalled && 'transcribe-cpp native library is not installed on this host',
  timeout: 30_000,
}, async () => {
  const script = [
    'import("./transcribe-cpp.js").then(async ({ artifactDir, getAvailableBackendsAsync, version }) => {',
    '  const dir = artifactDir();',
    '  const backends = await getAvailableBackendsAsync();',
    '  const nativeVersion = version();',
    '  process.stdout.write(JSON.stringify({ dir, backends, nativeVersion }) + "\\n");',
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
  assert.match(info.nativeVersion?.version ?? '', /^0\.6\.0\b/, JSON.stringify(info.nativeVersion))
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
