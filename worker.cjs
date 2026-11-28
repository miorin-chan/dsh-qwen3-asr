/**
 * Persistent Qwen3-ASR worker. Loads the ONNX graph once, then serves
 * line-delimited JSON requests on stdin. Kept out of the Host process so a
 * 1.7B decode never blocks the Agent or the Web server.
 */
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const sherpa = require('sherpa-onnx-node')

const modelDirectory = process.env.QWEN3_MODEL_DIR
const threads = Number(process.env.QWEN3_THREADS || 4)
const maxNewTokens = Number(process.env.QWEN3_MAX_NEW_TOKENS || 2048)

/**
 * Parse PCM16 WAV without the addon. Under Electron's Node, sherpa-onnx-node's
 * readWave creates an external buffer and V8 rejects it ("External buffers are
 * not allowed"); a plain Float32Array from JS works with acceptWaveform.
 */
function readWav(file) {
  const buffer = fs.readFileSync(file)
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV file')
  }
  let offset = 12
  let format
  let data
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'fmt ') {
      format = {
        audioFormat: buffer.readUInt16LE(offset + 8),
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        bitsPerSample: buffer.readUInt16LE(offset + 22),
      }
    } else if (id === 'data') {
      data = { start: offset + 8, size: Math.min(size, buffer.length - offset - 8) }
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (!format || !data) throw new Error('WAV is missing fmt/data chunks')
  if (format.audioFormat !== 1 || format.bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV format: ${format.audioFormat}/${format.bitsPerSample}`)
  }
  const samples = new Float32Array(Math.floor(data.size / 2))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = buffer.readInt16LE(data.start + index * 2) / 32768
  }
  return { samples, sampleRate: format.sampleRate }
}

if (!modelDirectory) {
  process.stderr.write('QWEN3_MODEL_DIR is required\n')
  process.exit(2)
}

let recognizer
try {
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      qwen3Asr: {
        convFrontend: path.join(modelDirectory, 'conv_frontend.onnx'),
        encoder: path.join(modelDirectory, 'encoder.int8.onnx'),
        decoder: path.join(modelDirectory, 'decoder.int8.onnx'),
        tokenizer: path.join(modelDirectory, 'tokenizer'),
        maxNewTokens,
        temperature: 0,
        topP: 0,
        seed: 0,
        hotwords: '',
      },
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  })
} catch (error) {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`)
  process.exit(1)
}

process.stdout.write(`${JSON.stringify({ type: 'ready' })}\n`)

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  if (line.length === 0) return
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return
  }
  try {
    const wave = readWav(request.wavPath)
    const stream = recognizer.createStream()
    if (request.language) stream.setOption('language', request.language)
    if (request.hotwords) stream.setOption('hotwords', request.hotwords)
    stream.acceptWaveform(wave)
    const started = Date.now()
    recognizer.decode(stream)
    const result = recognizer.getResult(stream)
    process.stdout.write(`${JSON.stringify({
      id: request.id,
      text: result.text || '',
      inferenceMs: Date.now() - started,
    })}\n`)
  } catch (error) {
    process.stdout.write(`${JSON.stringify({
      id: request.id,
      error: error && error.stack ? error.stack : String(error),
    })}\n`)
  }
})
