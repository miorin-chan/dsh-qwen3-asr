import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const WORKER_PATH = fileURLToPath(new URL('./worker.py', import.meta.url))

export class Worker {
  constructor({ backend, pythonPath, modelDirectory, maxNewTokens, onExit }) {
    this.backend = backend
    this.onExit = onExit
    this.pythonPath = pythonPath
    this.modelDirectory = modelDirectory
    this.maxNewTokens = maxNewTokens
    this.tail = Promise.resolve()
  }

  async ensureStarted() {
    if (this.session?.stopping) await this.session.closed
    if (this.disposed) throw new Error('Qwen3-ASR worker was disposed')
    return await (this.session ?? this.start()).ready
  }

  start() {
    const child = spawn(this.pythonPath, ['-I', '-X', 'utf8', '-u', WORKER_PATH], {
      windowsHide: true,
      env: {
        ...process.env,
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        QWEN3_BACKEND: this.backend,
        // The store resolves shared versus legacy files during the asynchronous probe.
        QWEN3_MODEL_DIR: this.modelDirectory(),
        QWEN3_MAX_NEW_TOKENS: String(this.maxNewTokens),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const session = { child, stderr: '', warmed: false, stopping: false }
    this.session = session
    const { promise, resolve, reject } = Promise.withResolvers()
    session.ready = promise
    const timer = setTimeout(() => {
      reject(new Error(`Qwen3-ASR ${this.backend} warmup timed out: ${session.stderr}`))
      void this.stop(session)
    }, 120_000)
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      session.stderr = (session.stderr + chunk).slice(-4096)
    })
    const fail = (error) => {
      clearTimeout(timer)
      reject(error)
      session.complete?.(error)
    }
    child.once('error', fail)
    child.stdin.on('error', fail)
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (message?.type === 'ready') {
        clearTimeout(timer)
        session.warmed = true
        resolve(session)
      } else if (message?.id === session.requestId) {
        session.complete?.(message.error ? new Error(message.error) : undefined, message)
      }
    })
    session.closed = new Promise((closed) => {
      child.once('close', (code, signal) => {
        lines.close()
        if (this.session === session) this.session = undefined
        const error = new Error(`Qwen3-ASR ${this.backend} worker exited (${code ?? signal}): ${session.stderr.trim()}`)
        fail(error)
        closed()
        if (!this.disposed) this.onExit?.(session.stopping ? undefined : error)
      })
    })
    return session
  }

  transcribe(request, signal) {
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      const session = await this.ensureStarted()
      signal.throwIfAborted()
      if (this.session !== session || session.stopping) throw new Error('Qwen3-ASR worker stopped')
      return await new Promise((resolve, reject) => {
        const id = randomUUID()
        const cancel = (error) => {
          void this.stop(session)
          session.complete?.(error)
        }
        const abort = () => cancel(signal.reason ?? new Error('Qwen3-ASR transcription cancelled'))
        const timer = setTimeout(() => cancel(new Error('Qwen3-ASR transcription timed out')), 180_000)
        session.requestId = id
        session.complete = (error, message) => {
          session.requestId = undefined
          session.complete = undefined
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          if (error) reject(error)
          else resolve(message)
        }
        signal.addEventListener('abort', abort, { once: true })
        session.child.stdin.write(`${JSON.stringify({ id, ...request })}\n`)
      })
    })
    this.tail = result.catch(() => {})
    return result
  }

  async dispose() {
    this.disposed = true
    await this.stop()
    await this.tail
  }

  async stop(session = this.session) {
    if (!session) return
    if (session.stopping) return await session.closed
    session.stopping = true
    // A Windows venv launcher can exit before the interpreter releases its files.
    // EOF lets an idle interpreter exit first. Keep cancellation immediate for busy workers.
    if (session.warmed && !session.requestId) session.child.stdin.end()
    else session.child.kill('SIGTERM')
    const timer = setTimeout(() => session.child.kill('SIGKILL'), 3000)
    try {
      await session.closed
    } finally {
      clearTimeout(timer)
    }
  }
}
