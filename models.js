import { createHash } from 'node:crypto'
import { constants, lstatSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { lstat, open, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createModelCache, defineModel, huggingFace } from '@miorin/local-model-cache'

// Pinned Hugging Face snapshots. Use the upstream LFS SHA-256 for weights and
// tokenizer.json, and the SHA-256 of the pinned file contents for Git blobs.
const TOKENIZER = [
  ['merges.txt', 1_671_853, '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'],
  ['tokenizer_config.json', 12_487, '4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c'],
  ['vocab.json', 2_776_833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'],
]
const MLX_FILES = [
  ['generation_config.json', 142, '1da527824d81e07118facff437e03f2e24a23311e3bdeb2368973fe77e5f275c'],
  ['chat_template.json', 1_161, '75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff'],
  ['preprocessor_config.json', 330, '45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d'],
  ...TOKENIZER,
]
// Keep the on-disk manifest flat for the same path and deletion checks on all hosts.
const ONNX_FILES = TOKENIZER.map(entry => [...entry, `tokenizer/${entry[0]}`])

function snapshot(id, name, repo, revision, entries, common = MLX_FILES) {
  const resources = [...common, ...entries]
  const spec = defineModel({
    id,
    source: { type: 'huggingface', repo, revision },
    files: resources.map(([path, bytes, sha256, remotePath]) => ({
      path, bytes, sha256, ...(remotePath && { remotePath }),
    })),
  })
  return Object.freeze({
    id, name, repo, revision, spec,
    bytes: resources.reduce((sum, [, bytes]) => sum + bytes, 0),
    files: Object.freeze(resources.map(([file, bytes]) => Object.freeze([file, bytes]))),
    sources: Object.freeze(Object.fromEntries(resources.map(([file, , , source = file]) => [file, source]))),
    sha256: Object.freeze(Object.fromEntries(resources.map(([file, , hash]) => [file, hash]))),
  })
}

export const GGUF_MODELS = Object.freeze([
  snapshot('qwen3-asr-0.6b-gguf', 'Qwen3-ASR 0.6B (transcribe.cpp, Q8_0)',
    'handy-computer/Qwen3-ASR-0.6B-gguf', '7e7c69a577fa2725dfedbe34b5e999336e30a19b', [
      ['Qwen3-ASR-0.6B-Q8_0.gguf', 850_423_456, 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8'],
    ], []),
  snapshot('qwen3-asr-0.6b-q4-gguf', 'Qwen3-ASR 0.6B (transcribe.cpp, Q4_K_M)',
    'handy-computer/Qwen3-ASR-0.6B-gguf', '7e7c69a577fa2725dfedbe34b5e999336e30a19b', [
      ['Qwen3-ASR-0.6B-Q4_K_M.gguf', 589_560_480, '5b58f32a58ffa2c8783e0b0963485623e286e6272d953dfc9e28bc3447dee0c0'],
    ], []),
  snapshot('qwen3-asr-1.7b-gguf', 'Qwen3-ASR 1.7B (transcribe.cpp, Q8_0)',
    'handy-computer/Qwen3-ASR-1.7B-gguf', '0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f', [
      ['Qwen3-ASR-1.7B-Q8_0.gguf', 2_185_030_624, '9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7'],
    ], []),
  snapshot('qwen3-asr-1.7b-q4-gguf', 'Qwen3-ASR 1.7B (transcribe.cpp, Q4_K_M)',
    'handy-computer/Qwen3-ASR-1.7B-gguf', '0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f', [
      ['Qwen3-ASR-1.7B-Q4_K_M.gguf', 1_319_830_496, 'b7afe3674f653fa84f712ed2440353c6e7cf7f93697fef76b05a26538b24844e'],
    ], []),
])

export const MLX_MODELS = Object.freeze([
  snapshot('qwen3-asr-1.7b', 'Qwen3-ASR 1.7B (MLX, 8-bit)',
    'mlx-community/Qwen3-ASR-1.7B-8bit', 'a8379a2e2f9e313c9292cdf1af4055ab56d50d55', [
      ['config.json', 7_188, '1b76b3b6c655fc54595da025f7a96474ad9fa86363303fbdd61a7d8483ccfaf7'],
      ['model.safetensors.index.json', 78_968, '0a5d0ec11188602242ff81a9969883d0fdeb98cd5d85cd1413089d897c201af5'],
      ['model.safetensors', 2_463_307_541, 'bf304b009cc7eca79283056f787b44c952d24ac22cec787b39732bba3c23c13c'],
    ]),
  snapshot('qwen3-asr-1.7b-4bit', 'Qwen3-ASR 1.7B (MLX, 4-bit)',
    'mlx-community/Qwen3-ASR-1.7B-4bit', '78a389c776a5483b2d0d4ea5494e11012e0d6159', [
      ['config.json', 7_188, '539c6c9d482349066e2e740241e39896f3bf4de0866c245f6539c85dbb19d93c'],
      ['model.safetensors.index.json', 78_968, '2612ab715223843b3dec0742737bc85f50914ca1484ade45955f99b4e012f2bb'],
      ['model.safetensors', 1_603_081_617, '9848eaf7a5c1589c671b35035ac27b72e248dd0c604eacae547e7e403d29db45'],
    ]),
  snapshot('qwen3-asr-0.6b-8bit', 'Qwen3-ASR 0.6B (MLX, 8-bit)',
    'mlx-community/Qwen3-ASR-0.6B-8bit', '89e96d92ba34aca20b3e29fb10cc284097d1219f', [
      ['config.json', 7_187, '5d104a945fed08728ab010f12bf3ce5ab4d0794bba276d81bff5bd83ae9d2be0'],
      ['model.safetensors.index.json', 71_815, 'caa32ece76c395ba241533eb4aceb0efbc72488ef3d8d2fd3c677ce068dad57d'],
      ['model.safetensors', 1_006_229_426, 'b5bfe4abc1b4c6e58b633096682ec2b6297298add1527119936107d211adf0e8'],
    ]),
  snapshot('qwen3-asr-0.6b-4bit', 'Qwen3-ASR 0.6B (MLX, 4-bit)',
    'mlx-community/Qwen3-ASR-0.6B-4bit', '313d850181767edf09f00a9c289becca70e58cd0', [
      ['config.json', 7_187, '923618cf5ca452fda0253a6be5c1a17f94a2e4851d3b98beb45848565587bd72'],
      ['model.safetensors.index.json', 71_814, 'e3bb80ef0fd42a5be07b04e90c97d60460bbde8af3531e0bfe9100a61404d81a'],
      ['model.safetensors', 708_236_945, '70c7e67e588062adce4f10796e47ad42ead51c6671eda61a0987eae38ca95ddf'],
    ]),
  snapshot('qwen3-asr-formal-0.6b', 'FormalASR 0.6B (MLX, BF16, experimental)',
    'TaurenMountain/FormalASR-0.6B', '702f3feb23d0ee8a327ba2d5882d2ecf1517d7f3', [
      ['added_tokens.json', 1_566, 'de40784677cbd1843cabe5fbee078c7e042cd0b62155f0810af5a13842e5722a'],
      ['config.json', 6_193, '76d3ae4601ce939830b2517f4a6cadb86cc51316c3900af6b020b051c21a478c'],
      ['special_tokens_map.json', 1_008, '7b376c510ccf9d88bb9bbee41dfc5052122e16e0dec1124a8d8983c59259a9f3'],
      ['tokenizer.json', 11_429_499, '0499602714160467f2d68b910651d6216020689f1e016be87a2d0019ee3baeab'],
      ['model.safetensors', 1_564_926_456, '4d767265a1809c2f3df8744084b2fe9452dd8f825a7a8dab5ff5cafba593c7f3'],
    ]),
])

export const ONNX_MODELS = Object.freeze([
  snapshot('qwen3-asr-0.6b-onnx', 'Qwen3-ASR 0.6B (ONNX, CPU, Q8)',
    'mccma/sherpa-onnx-qwen3-asr-0.6B-q8-2026-12-11', 'b1f0cd6f992d8ab43abac98980b0dcee7992e9a1', [
      ['conv_frontend.onnx', 44_148_281, 'd22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e'],
      ['encoder.int8.onnx', 182_491_662, '60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9'],
      ['decoder.int8.onnx', 893_803, '05b74e04457ca5147745a277c3fa5c94fe49c73e8b023fb8c877584cfebf738a'],
      ['decoder.q8a4g4.onnx.data', 697_495_552, 'd6f221d906b2eb47d775777c5c2007d1c47062e0dd032618b257fcb15fdca847'],
    ], ONNX_FILES),
  snapshot('qwen3-asr-1.7b-onnx', 'Qwen3-ASR 1.7B (ONNX, CPU, Q8)',
    'mccma/sherpa-onnx-qwen3-asr-1.7B-q8-2026-12-10', 'f3a7b44c355ddfa4c2ecdd571e16a2bd7c127b24', [
      ['conv_frontend.onnx', 48_080_441, 'fa894a4ba53da6a4238f2a6ca0b09362e505d39cecbd646051b033e2e8d7e2fb'],
      ['encoder.int8.onnx', 314_222_162, '436fbd910a0c8914851e5ac1354e807be9f283d08a5da728adaa609731c41469'],
      ['decoder.int8.onnx', 894_226, '3fe2fa1e02234e073802f1518dcdee52f7de71da5760aec1bedba0871b5ab385'],
      ['decoder.q8a4g4.onnx.data', 1_939_988_480, '67cc4a922100d65b77e87f0a41bf28b579cd2aa1a633625eeaa7b15c8c66ef6f'],
    ], ONNX_FILES),
])

export const CATALOGS = Object.freeze({ gguf: GGUF_MODELS, mlx: MLX_MODELS, onnx: ONNX_MODELS })

const KNOWN = new Set([...GGUF_MODELS, ...MLX_MODELS, ...ONNX_MODELS])
const LEGACY = MLX_MODELS[0]
const TMP = resolve(tmpdir())
const REAL_TMP = realpathSync(TMP)

// Canonicalize only the OS temp-dir alias (e.g. macOS /var -> /private/var) so
// local-model-cache keeps rejecting any symlink inside user or test roots.
function normalizePrefix(path) {
  const resolved = resolve(path)
  return REAL_TMP !== TMP && (resolved === TMP || resolved.startsWith(TMP + sep))
    ? REAL_TMP + resolved.slice(TMP.length) : resolved
}

async function entryInfo(path, probe = lstat) {
  try { return await probe(path, { bigint: true }) } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function sameEntry(a, b) {
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino
}

function sameStat(a, b) {
  return sameEntry(a, b) && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink
}

function cacheError(code, message) {
  return Object.assign(new Error(message), { code })
}

function assertRealDirectory(path) {
  const parent = dirname(path)
  if (parent !== path && !assertRealDirectory(parent)) return
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (info && !info.isDirectory()) throw cacheError('unsafe', 'Expected a real cache directory')
  return info
}

function hasFlatEntries(model, flatDir) {
  if (!assertRealDirectory(flatDir)) return false
  return model.files.some(([name]) => Boolean(lstatSync(join(flatDir, name), { bigint: true, throwIfNoEntry: false })))
}

export class ModelStore {
  #cache
  #models
  #directories = new Map()
  #readOnly = new Set()
  #fromRuntime = new Set()

  constructor({ runtimeDirectory, modelDirectory, dataRoot, retries = 1, models }) {
    // DSH passes dshHomePath(...) through the bundle. Direct callers can also
    // supply DSH_HOME, or retain a dedicated standalone runtime with null.
    if (dataRoot === undefined && process.env.DSH_HOME) {
      dataRoot = join(process.env.DSH_HOME, 'speech-to-text', 'qwen3-asr')
    }
    if (!isAbsolute(runtimeDirectory) || (modelDirectory != null && !isAbsolute(modelDirectory)) ||
        (dataRoot != null && !isAbsolute(dataRoot))) {
      throw new Error('Qwen3-ASR runtimeDirectory, modelDirectory and dataRoot must be absolute paths')
    }
    this.runtime = normalizePrefix(runtimeDirectory)
    this.root = dataRoot == null ? undefined : normalizePrefix(dataRoot)
    this.override = modelDirectory == null ? undefined : normalizePrefix(modelDirectory)
    this.#models = models == null ? KNOWN : new Set(models)
    this.#cache = createModelCache({
      root: this.root ?? this.runtime,
      namespace: 'models',
      retries,
      fetch: (input, init) => globalThis.fetch(input, init),
      sources: { huggingface: huggingFace('https://huggingface.co') },
    })
  }

  #checkModel(model) {
    if (!this.#models.has(model)) throw new Error('Unknown Qwen3-ASR model')
  }

  #runtimeFallbackDirectory(model) {
    return model === LEGACY ? join(this.runtime, 'model') : join(this.runtime, 'models', model.id)
  }

  #flatSharedDirectory(model) {
    if (!this.root) return undefined
    const dir = join(this.root, 'models', model.id)
    return dir !== this.#runtimeFallbackDirectory(model) ? dir : undefined
  }

  #readOnlyDirectories(model) {
    const runtimeDir = this.#runtimeFallbackDirectory(model)
    const flatDir = this.#flatSharedDirectory(model)
    return flatDir ? [flatDir, runtimeDir] : [runtimeDir]
  }

  async #checkOverrideConflict(model, directory) {
    if (!this.override || this.external(model)) return
    const target = await entryInfo(this.override, stat)
    if (!target) return
    for (const candidate of [directory, join(this.#cache.root, model.id)]) {
      if (sameEntry(target, await entryInfo(candidate))) {
        throw new Error('Qwen3-ASR model directory conflicts with the configured modelDirectory')
      }
    }
  }

  async #inspectExternal(model) {
    const info = await entryInfo(this.override)
    if (!info) return { complete: false, bytes: 0, removable: false }
    if (!info.isDirectory()) throw new Error(`Unsafe Qwen3-ASR model directory: ${this.override}`)
    let complete = true
    let bytes = 0
    for (const [name, size] of model.files) {
      const file = await entryInfo(join(this.override, name))
      if (file?.isFile()) bytes += Number(file.size)
      if (!file?.isFile() || file.size !== BigInt(size)) complete = false
    }
    return { complete, bytes, removable: false }
  }

  external(model) {
    return model === LEGACY && !!this.override
  }

  directory(model) {
    this.#checkModel(model)
    if (this.external(model)) return this.override
    return this.#directories.get(model) ?? join(this.#cache.root, model.id)
  }

  // Catalog entries expose symbolic roots only, including for custom paths.
  location(model) {
    this.#checkModel(model)
    if (this.external(model)) return 'modelDirectory'
    if (!this.root || this.#fromRuntime.has(model)) {
      return model === LEGACY ? 'runtimeDirectory/model' : `runtimeDirectory/models/${model.id}`
    }
    const standard = basename(this.root) === 'qwen3-asr' && basename(dirname(this.root)) === 'speech-to-text'
    return `${standard ? '$DSH_HOME/speech-to-text/qwen3-asr' : 'dataRoot'}/models/${model.id}`
  }

  #record(model, directory, readOnly) {
    const isReadOnly = readOnly && directory !== this.#flatSharedDirectory(model)
    this.#directories.set(model, directory)
    if (isReadOnly) this.#readOnly.add(model)
    else this.#readOnly.delete(model)
    if (isReadOnly && directory.startsWith(this.runtime + sep)) this.#fromRuntime.add(model)
    else this.#fromRuntime.delete(model)
    return isReadOnly
  }

  async inspect(model) {
    this.#checkModel(model)
    if (this.external(model)) return this.#inspectExternal(model)
    const state = await this.#cache.inspect(model.spec, { readOnlyDirectories: this.#readOnlyDirectories(model) })
    await this.#checkOverrideConflict(model, state.directory)
    const readOnly = this.#record(model, state.directory, state.readOnly)
    return {
      complete: state.state === 'ready',
      bytes: state.storedBytes,
      removable: !readOnly && (state.state === 'ready' || state.state === 'partial') && state.storedBytes > 0,
    }
  }

  async download(model, signal, onProgress) {
    this.#checkModel(model)
    signal?.throwIfAborted()
    if (this.external(model)) {
      const current = await this.#inspectExternal(model)
      if (current.complete) return
      throw new Error('Refusing to download into a configured modelDirectory')
    }
    const readOnlyDirectories = this.#readOnlyDirectories(model)
    const probe = await this.#cache.inspect(model.spec, { signal, readOnlyDirectories })
    await this.#checkOverrideConflict(model, probe.directory)
    this.#directories.set(model, probe.directory)
    let reportedAt = 0
    let lastBytes = -1
    const directory = await this.#cache.download(model.spec, {
      signal,
      readOnlyDirectories,
      onProgress: ({ path, completedBytes, totalBytes }) => {
        const now = Date.now()
        if (lastBytes > 0 && now - reportedAt < 200 && completedBytes !== totalBytes) return
        reportedAt = now
        lastBytes = completedBytes
        onProgress?.({ resource: path, completedBytes, totalBytes })
      },
    })
    this.#record(model, directory, readOnlyDirectories.includes(directory))
  }

  async #removeFlatShared(model, flatDir, guard, confirmedBytes) {
    const rootInfo = assertRealDirectory(flatDir)
    if (!rootInfo) return
    const verified = []
    let totalBytes = 0
    for (const [name, size] of model.files) {
      const filePath = join(flatDir, name)
      const before = lstatSync(filePath, { bigint: true, throwIfNoEntry: false })
      if (!before || !before.isFile() || before.nlink !== 1n || before.size !== BigInt(size)) {
        throw cacheError('conflict', 'Refusing to remove unexpected files')
      }
      const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        if (!sameStat(before, await handle.stat({ bigint: true }))) {
          throw cacheError('changed', 'Cache entry changed during the operation')
        }
        const digest = createHash('sha256')
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          digest.update(chunk)
        }
        if (digest.digest('hex') !== model.sha256[name]) {
          throw cacheError('conflict', 'Refusing to remove unexpected files')
        }
        const after = assertRealDirectory(flatDir) && lstatSync(filePath, { bigint: true, throwIfNoEntry: false })
        if (!sameStat(before, after)) {
          throw cacheError('changed', 'Cache entry changed during the operation')
        }
      } finally {
        await handle.close()
      }
      verified.push({ filePath, before })
      totalBytes += size
    }
    if (confirmedBytes !== undefined && totalBytes !== confirmedBytes) {
      throw cacheError('changed', 'Cache entry changed during the operation')
    }
    guard?.()
    if (!sameEntry(rootInfo, assertRealDirectory(flatDir))) {
      throw cacheError('changed', 'Cache entry changed during the operation')
    }
    for (const { filePath, before } of verified) {
      if (!sameStat(before, lstatSync(filePath, { bigint: true, throwIfNoEntry: false }))) {
        throw cacheError('changed', 'Cache entry changed during the operation')
      }
    }
    for (const { filePath } of verified) unlinkSync(filePath)
    try { rmdirSync(flatDir) } catch (error) {
      if (!['ENOTEMPTY', 'ENOENT'].includes(error?.code)) throw error
    }
  }

  async remove(model, guard = () => {}, confirmedBytes) {
    this.#checkModel(model)
    if (this.external(model)) throw new Error('Cannot remove a configured modelDirectory')
    if (this.#readOnly.has(model)) throw new Error('Cannot remove a legacy runtime snapshot through the shared store')
    const flatDir = this.#flatSharedDirectory(model)
    const runtimeDir = this.#runtimeFallbackDirectory(model)
    const located = await this.#cache.inspect(model.spec, { readOnlyDirectories: this.#readOnlyDirectories(model) })
    await this.#checkOverrideConflict(model, located.directory)
    if (located.directory === runtimeDir) {
      throw new Error('Cannot remove a legacy runtime snapshot through the shared store')
    }
    if (located.directory === flatDir || (located.state === 'missing' && flatDir && hasFlatEntries(model, flatDir))) {
      await this.#removeFlatShared(model, flatDir, guard, confirmedBytes)
      return
    }
    const state = await this.#cache.inspect(model.spec)
    await this.#checkOverrideConflict(model, state.directory)
    if (state.state === 'missing') return
    await this.#cache.remove(model.spec, {
      expectedBytes: confirmedBytes,
      canRemove: () => { guard?.(); return true },
    })
  }
}
