import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const UV_VERSION = '0.13.9'
// GitHub release asset names and SHA-256 digests for astral-sh/uv 0.13.9.
const BUILDS = {
  'darwin-arm64': ['uv-aarch64-apple-darwin', '5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca'],
  'darwin-x64': ['uv-x86_64-apple-darwin', '617a3211261b0fc739562f0071aa34e9739797c510208ede8e2977c30903d041'],
  'linux-x64': ['uv-x86_64-unknown-linux-gnu', 'a7fbaff2b9a271d85c1bdb540941090fd1ce011797b4abeb48e4dcd39c2471d5'],
  'linux-arm64': ['uv-aarch64-unknown-linux-gnu', '0797542018e541a9288855df555c8077eed06f7a47d206362030480e8ecc9f3d'],
  'win32-x64': ['uv-x86_64-pc-windows-msvc', 'edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb'],
  'win32-arm64': ['uv-aarch64-pc-windows-msvc', '72eed595983a4d7d22d79f21065b0f4479cc7e5c7a89104bb410c8f47559a878'],
}

// Official prebuilt @transcribe-cpp/<tuple> packages shipped by transcribe-cpp@0.6.0.
const GGUF_BUILDS = {
  'darwin-arm64': ['darwin-arm64-metal', 'libtranscribe.dylib', 'metal'],
  'darwin-x64': ['darwin-x64-cpu', 'libtranscribe.dylib', 'cpu'],
  'linux-x64': ['linux-x64-cpu-vulkan', 'libtranscribe.so', 'vulkan'],
  'linux-arm64': ['linux-arm64-cpu-vulkan', 'libtranscribe.so', 'vulkan'],
  'win32-x64': ['win32-x64-cpu-vulkan', 'transcribe.dll', 'vulkan'],
}

function libraryName(platform) {
  return platform === 'darwin' ? 'libtranscribe.dylib' : platform === 'win32' ? 'transcribe.dll' : 'libtranscribe.so'
}

export function targetsFor(host = process, { cpuOnly } = {}) {
  const { platform, arch, report } = host
  const key = `${platform}-${arch}`
  const build = BUILDS[key]
  if (!build) return []
  if (platform === 'linux') {
    // The pinned NumPy wheels require manylinux_2_27 or newer, including on ARM.
    const version = report?.getReport().header.glibcVersionRuntime
    if (!version) return []
    const [major, minor] = version.split('.').map(Number)
    if (!(major > 2 || major === 2 && minor >= 27)) return []
  }
  const targets = []
  const env = host.env ?? process.env
  const gguf = GGUF_BUILDS[key]
  if (gguf || env?.TRANSCRIBE_LIBRARY) {
    const [tuple, library, accelerator] = gguf ?? [null, libraryName(platform), 'cpu']
    targets.push({
      backend: 'gguf',
      kind: 'native',
      platform,
      arch,
      tuple,
      library,
      accelerator: cpuOnly === true ? 'cpu' : accelerator,
      cpuOnly: cpuOnly === true || accelerator === 'cpu',
    })
  }
  const [asset, sha256] = build
  const windows = platform === 'win32'
  const mlx = platform === 'darwin' && arch === 'arm64' && cpuOnly !== true
  const backend = mlx ? 'mlx' : 'onnx'
  const archive = `${asset}.${windows ? 'zip' : 'tar.gz'}`
  targets.push({
    backend, sha256, archive,
    member: windows ? 'uv.exe' : `${asset}/uv`,
    executable: mlx ? `uv-${UV_VERSION}` : `${asset}-${UV_VERSION}${windows ? '.exe' : ''}`,
    tar: windows ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar',
    venv: mlx ? 'venv' : 'venv-onnx',
    python: windows ? ['Scripts', 'python.exe'] : ['bin', 'python'],
    requirements: fileURLToPath(new URL(`./requirements-${backend}.txt`, import.meta.url)),
    probe: mlx
      ? 'import mlx.core as mx; from mlx_audio.stt.utils import load_model; assert mx.metal.is_available()'
      : 'import numpy, sherpa_onnx as s; assert s.__version__ == "2.0.4"; s.OfflineRecognizer.from_qwen3_asr',
  })
  return targets
}

export function targetFor(host = process, options = {}) {
  const targets = targetsFor(host, options)
  if (options?.backend) return targets.find(target => target.backend === options.backend)
  if (options?.pythonPath != null || options?.modelDirectory != null) {
    return targets.find(target => target.backend !== 'gguf')
  }
  return targets[0]
}

async function executable(path) {
  try {
    await access(path, constants.X_OK)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EACCES') return false
    throw error
  }
}

function run(command, args, { env = process.env, signal, cwd }) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal })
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

async function nativeRuntimeReady(target, signal) {
  signal?.throwIfAborted()
  try {
    // Neither transcribe-cpp nor koffi exports ./package.json, and under strict
    // pnpm isolation koffi and @transcribe-cpp/* resolve from transcribe-cpp itself.
    const entry = fileURLToPath(import.meta.resolve('transcribe-cpp'))
    const tcRequire = createRequire(join(resolve(dirname(entry), '..'), 'package.json'))
    tcRequire.resolve('koffi')
    if (process.env.TRANSCRIBE_LIBRARY && target.platform === process.platform && target.arch === process.arch) {
      await access(process.env.TRANSCRIBE_LIBRARY, constants.R_OK)
      return true
    }
    if (!target.tuple) return false
    const candidates = target.arch === 'x64' && (target.platform === 'linux' || target.platform === 'win32')
      ? [`${target.platform}-x64-cuda`, target.tuple]
      : [target.tuple]
    for (const tuple of candidates) {
      let dir
      try {
        dir = dirname(tcRequire.resolve(`@transcribe-cpp/${tuple}/package.json`))
      } catch {
        continue
      }
      const contract = JSON.parse(await readFile(join(dir, 'contract.json'), 'utf8'))
      if (!contract || typeof contract !== 'object') continue
      await access(join(dir, target.library), constants.R_OK)
      return true
    }
    return false
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

export async function runtimeReady(target, pythonPath, signal) {
  if (target.backend === 'gguf') return nativeRuntimeReady(target, signal)
  if (!await executable(pythonPath)) return false
  try {
    await run(pythonPath, ['-I', '-X', 'utf8', '-c', target.probe], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}

async function ensureUv(target, runtimeDirectory, signal) {
  const executablePath = join(runtimeDirectory, target.executable)
  if (await executable(executablePath)) return executablePath
  await mkdir(runtimeDirectory, { recursive: true })
  const stage = await mkdtemp(join(runtimeDirectory, 'uv-install-'))
  try {
    const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${target.archive}`
    const response = await fetch(url, { signal }).catch((error) => {
      signal.throwIfAborted()
      throw new Error(`Could not download uv ${UV_VERSION} from GitHub: ${error.cause?.message ?? error.message}`, { cause: error })
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Failed to download uv ${UV_VERSION}: HTTP ${response.status}`)
    }
    const data = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== target.sha256) {
      throw new Error(`uv ${UV_VERSION} archive checksum mismatch`)
    }
    await writeFile(join(stage, target.archive), data, { signal })
    // Windows ships bsdtar. Relative names avoid interpreting drive letters as remote archives.
    await run(target.tar, ['-xf', target.archive, target.member], { cwd: stage, signal })
    signal.throwIfAborted()
    await rename(join(stage, target.member), executablePath)
    return executablePath
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function installRuntime(target, runtimeDirectory, pythonPath, caller) {
  if (target.backend === 'gguf') {
    if (await runtimeReady(target, undefined, caller)) return
    throw new Error('The bundled transcribe.cpp native library is missing. Reinstall with optional dependencies enabled, or switch the inference engine.')
  }
  const signal = AbortSignal.any([caller, AbortSignal.timeout(15 * 60_000)])
  const uv = await ensureUv(target, runtimeDirectory, signal)
  const env = {
    ...process.env,
    UV_NO_CONFIG: '1',
    UV_NO_CACHE: '1',
    UV_NO_PROGRESS: '1',
    UV_PYTHON_PREFERENCE: 'only-managed',
    UV_PYTHON_INSTALL_DIR: join(runtimeDirectory, 'python'),
  }
  if (!await executable(pythonPath)) {
    await run(uv, ['venv', '--allow-existing', '--python', '3.12', join(runtimeDirectory, target.venv)], { env, signal })
  }
  await run(uv, ['pip', 'sync', '--python', pythonPath, target.requirements], { env, signal })
  if (!await runtimeReady(target, pythonPath, signal)) throw new Error(`Qwen3-ASR ${target.backend} runtime check failed after setup`)
}
