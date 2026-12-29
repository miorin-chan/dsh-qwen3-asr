import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installUvRuntime, probePythonRuntime, resolveUvTarget, UV_VERSION } from '@miorin/local-model-cache'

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
  const { platform, arch } = host
  const baseUv = resolveUvTarget(host)
  if (!baseUv) return []
  const key = `${platform}-${arch}`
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
  const mlx = platform === 'darwin' && arch === 'arm64' && cpuOnly !== true
  const backend = mlx ? 'mlx' : 'onnx'
  const uv = mlx ? resolveUvTarget(host, { executableName: `uv-${UV_VERSION}` }) : baseUv
  targets.push({
    ...uv,
    backend,
    venv: mlx ? 'venv' : 'venv-onnx',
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

async function nativeRuntimeReady(target, signal) {
  signal?.throwIfAborted()
  try {
    await access(fileURLToPath(new URL('./transcribe-cpp.js', import.meta.url)), constants.R_OK)
    const localRequire = createRequire(import.meta.url)
    localRequire.resolve(`@koromix/koffi-${target.platform}-${target.arch}`)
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
        dir = dirname(localRequire.resolve(`@transcribe-cpp/${tuple}/package.json`))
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
  return probePythonRuntime(pythonPath, target.probe, signal)
}

export async function installRuntime(target, runtimeDirectory, pythonPath, caller) {
  if (target.backend === 'gguf') {
    if (await runtimeReady(target, undefined, caller)) return
    throw new Error('The bundled transcribe.cpp native library is missing. Reinstall with optional dependencies enabled, or switch the inference engine.')
  }
  await installUvRuntime({
    target,
    runtimeDirectory,
    venvName: target.venv,
    pythonPath,
    requirementsPath: target.requirements,
    probeCode: target.probe,
    signal: caller,
    label: `Qwen3-ASR ${target.backend}`,
  })
}
