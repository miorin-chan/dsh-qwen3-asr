import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const UV_VERSION = '0.13.9'
const UV_TARGET = 'uv-aarch64-apple-darwin'
const UV_ARCHIVE_SHA256 = '5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca'
const UV_ARCHIVE = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${UV_TARGET}.tar.gz`
const REQUIREMENTS = fileURLToPath(new URL('./requirements-mlx.txt', import.meta.url))

export async function executable(path) {
  try {
    await access(path, constants.X_OK)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EACCES') return false
    throw error
  }
}

function run(command, args, { env = process.env, signal }) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], signal })
    let output = ''
    let failure
    const collect = (chunk) => { output = (output + chunk).slice(-6000) }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    child.on('error', (error) => { failure = error })
    const abort = () => { killTimer = setTimeout(() => child.kill('SIGKILL'), 3000) }
    let killTimer
    signal.addEventListener('abort', abort, { once: true })
    child.once('close', (code) => {
      clearTimeout(killTimer)
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else if (failure) reject(failure)
      else if (code !== 0) reject(new Error(`${command} exited (${code}): ${output.trim()}`))
      else resolve()
    })
  })
}

export async function runtimeReady(pythonPath, signal) {
  if (!await executable(pythonPath)) return false
  try {
    await run(pythonPath, ['-I', '-c', 'import mlx.core as mx; from mlx_audio.stt.utils import load_model; assert mx.metal.is_available()'], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}

async function ensureUv(runtimeDirectory, signal) {
  const executablePath = join(runtimeDirectory, `uv-${UV_VERSION}`)
  if (await executable(executablePath)) return executablePath
  await mkdir(runtimeDirectory, { recursive: true })
  const stage = await mkdtemp(join(runtimeDirectory, 'uv-install-'))
  try {
    const response = await fetch(UV_ARCHIVE, { signal }).catch((error) => {
      signal.throwIfAborted()
      throw new Error(`Could not download uv ${UV_VERSION} from GitHub: ${error.cause?.message ?? error.message}`, { cause: error })
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Failed to download uv ${UV_VERSION}: HTTP ${response.status}`)
    }
    const data = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== UV_ARCHIVE_SHA256) {
      throw new Error(`uv ${UV_VERSION} archive checksum mismatch`)
    }
    const archive = join(stage, 'uv.tar.gz')
    await writeFile(archive, data, { signal })
    await run('/usr/bin/tar', ['-xf', archive, '-C', stage, `${UV_TARGET}/uv`], { signal })
    signal.throwIfAborted()
    await rename(join(stage, UV_TARGET, 'uv'), executablePath)
    return executablePath
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function installRuntime(runtimeDirectory, pythonPath, caller) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(15 * 60_000)])
  const uv = await ensureUv(runtimeDirectory, signal)
  const env = {
    ...process.env,
    UV_NO_CONFIG: '1',
    UV_NO_CACHE: '1',
    UV_NO_PROGRESS: '1',
    UV_PYTHON_PREFERENCE: 'only-managed',
    UV_PYTHON_INSTALL_DIR: join(runtimeDirectory, 'python'),
  }
  if (!await executable(pythonPath)) {
    await run(uv, ['venv', '--allow-existing', '--python', '3.12', join(runtimeDirectory, 'venv')], { env, signal })
  }
  await run(uv, ['pip', 'sync', '--python', pythonPath, REQUIREMENTS], { env, signal })
  if (!await runtimeReady(pythonPath, signal)) throw new Error('MLX runtime installation did not produce a working Apple GPU environment')
}
