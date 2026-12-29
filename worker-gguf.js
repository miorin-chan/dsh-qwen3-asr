// Isolated transcribe.cpp worker. Stdout is reserved for the UTF-8 JSON-lines protocol.
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { createInterface } from 'node:readline'
import { joinChunkTranscripts, readWavPcm16Mono16k, splitPcmAtSilence } from './wav.js'

console.log = (...args) => console.error(...args)

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function defaultThreads() {
  return Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2) || 2))
}

async function main() {
  const modelPath = process.env.QWEN3_MODEL_PATH
  if (!modelPath) throw new Error('QWEN3_MODEL_PATH is required')
  const cpuOnly = process.env.QWEN3_CPU_ONLY === '1'
  const rawMaxTokens = Number.parseInt(process.env.QWEN3_MAX_NEW_TOKENS ?? '2048', 10)
  const maxNewTokens = Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? rawMaxTokens : 2048
  // Keep nCtx bounded above default output budget + ~58 s audio/prompt without hitting the 64k KV cap.
  const nCtx = Math.min(16_384, Math.max(4096, maxNewTokens + 2048))
  const nThreads = defaultThreads()

  const { TranscribeModel, setLogHandler } = await import('./transcribe-cpp.js')
  setLogHandler((_level, message) => {
    process.stderr.write(`${message}\n`)
  })

  async function loadAndWarm(backend) {
    let model
    let session
    try {
      model = await TranscribeModel.load(modelPath, { backend })
      session = model.createSession({ nThreads, nCtx })
      await session.run(new Float32Array(16_000), { timestamps: 'none' })
      return { model, session }
    } catch (error) {
      try { session?.dispose() } catch { /* ignore */ }
      try { model?.dispose() } catch { /* ignore */ }
      throw error
    }
  }

  let active
  if (cpuOnly) {
    active = await loadAndWarm('cpu')
  } else {
    try {
      active = await loadAndWarm('auto')
    } catch (error) {
      process.stderr.write(`transcribe.cpp auto backend failed, retrying CPU: ${error?.message ?? error}\n`)
      active = await loadAndWarm('cpu')
    }
  }

  send({ type: 'ready' })

  const lines = createInterface({ input: process.stdin })
  let queue = Promise.resolve()

  lines.on('line', (line) => {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      return
    }
    const requestId = request?.id
    if (requestId === undefined) return
    queue = queue.then(async () => {
      try {
        const started = performance.now()
        const wav = await readFile(request.wavPath)
        const pcm = readWavPcm16Mono16k(wav)
        if (pcm.length === 0) {
          send({ id: requestId, text: '', audioSeconds: 0, inferenceSeconds: 0 })
          return
        }
        const options = {
          timestamps: 'none',
          ...(request.language ? { language: request.language } : {}),
          ...(Array.isArray(request.hotwords) && request.hotwords.length > 0 ? { vocabulary: request.hotwords } : {}),
        }
        const chunks = splitPcmAtSilence(pcm)
        let text
        if (chunks.length === 1) {
          const result = await active.session.run(pcm, options)
          text = result.text ?? ''
        } else {
          const texts = []
          for (const chunk of chunks) {
            const result = await active.session.run(chunk, options)
            texts.push(result.text ?? '')
          }
          text = joinChunkTranscripts(texts)
        }
        send({
          id: requestId,
          text,
          audioSeconds: pcm.length / 16_000,
          inferenceSeconds: (performance.now() - started) / 1000,
        })
      } catch (error) {
        process.stderr.write(`${error?.stack ?? error}\n`)
        send({ id: requestId, error: error?.message ?? String(error) })
      }
    })
  })

  await new Promise((resolve) => lines.once('close', resolve))
  await queue
  try { active.session.dispose() } catch { /* ignore */ }
  try { active.model.dispose() } catch { /* ignore */ }
  // Exit naturally without process.exit() so transcribe-cpp's deferred native frees
  // run before ggml-metal static destructors on macOS.
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`)
  process.exitCode = 1
})
