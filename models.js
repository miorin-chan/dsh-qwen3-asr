import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, unlinkSync } from 'node:fs'
import { link, lstat, mkdir, open, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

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
  return Object.freeze({
    id, name, repo, revision,
    bytes: resources.reduce((sum, [, bytes]) => sum + bytes, 0),
    files: Object.freeze(resources.map(([file, bytes]) => Object.freeze([file, bytes]))),
    sources: Object.freeze(Object.fromEntries(resources.map(([file, , , source = file]) => [file, source]))),
    sha256: Object.freeze(Object.fromEntries(resources.map(([file, , hash]) => [file, hash]))),
  })
}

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

const LEGACY = MLX_MODELS[0]

async function metadata(path, probe = lstat) {
  try {
    return await probe(path, { bigint: true })
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function sameEntry(a, b) {
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino
}

async function verified(path, expected, info) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!sameEntry(info, await file.stat({ bigint: true }))) return false
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
    return hash.digest('hex') === expected
  } finally {
    await file.close()
  }
}

export class ModelStore {
  constructor({ runtimeDirectory, modelDirectory }) {
    if (!isAbsolute(runtimeDirectory) || (modelDirectory != null && !isAbsolute(modelDirectory))) {
      throw new Error('Qwen3-ASR runtimeDirectory and modelDirectory must be absolute paths')
    }
    this.root = resolve(runtimeDirectory)
    this.override = modelDirectory == null ? undefined : resolve(modelDirectory)
  }

  directory(model) {
    if (!MLX_MODELS.includes(model) && !ONNX_MODELS.includes(model)) throw new Error('Unknown Qwen3-ASR model')
    return model === LEGACY ? this.override ?? join(this.root, 'model') : join(this.root, 'models', model.id)
  }

  external(model) {
    return model === LEGACY && !!this.override
  }

  // Check the root and each managed component before following a child path.
  // Never create directories during a probe, including on first plugin load.
  async #directoryInfo(model, create = false) {
    const directory = this.directory(model)
    const managed = !this.external(model)
    const paths = managed ? [this.root] : []
    if (model !== LEGACY) paths.push(join(this.root, 'models'))
    paths.push(directory)
    let info
    for (const [i, path] of paths.entries()) {
      info = await metadata(path)
      if (!info && create) {
        await mkdir(path, { recursive: i === 0, mode: 0o700 })
        info = await metadata(path)
      }
      if (!info) return
      if (!info.isDirectory()) throw new Error(`Unsafe Qwen3-ASR model directory: ${path}`)
    }
    if (managed && this.override && sameEntry(info, await metadata(this.override, stat))) {
      throw new Error('Qwen3-ASR model directory conflicts with the configured modelDirectory')
    }
    return info
  }

  async inspect(model) {
    const available = await this.#directoryInfo(model)
    const directory = this.directory(model)
    let complete = !!available
    let bytes = 0
    let removable = false
    if (available) {
      for (const [name, size] of model.files) {
        const info = await metadata(join(directory, name))
        if (info?.isFile()) bytes += Number(info.size)
        if (info?.isFile() && info.size === BigInt(size)) removable = true
        else complete = false
      }
    }
    return { complete, bytes, removable: removable && !this.external(model) }
  }

  async download(model, signal, onProgress) {
    signal.throwIfAborted()
    const directory = this.directory(model)
    const parent = await this.#directoryInfo(model, true)
    // Check for conflicts before adding anything to a partially populated directory.
    const missing = []
    for (const [name, size] of model.files) {
      signal.throwIfAborted()
      const existing = await metadata(join(directory, name))
      if (!existing) missing.push([name, size])
      else if (!existing.isFile() || existing.size !== BigInt(size)) {
        throw new Error(`Refusing to replace unexpected Qwen3-ASR model file: ${name}`)
      }
    }
    for (const [name, size] of missing) {
      signal.throwIfAborted()
      const destination = join(directory, name)
      let completedBytes = 0
      let reportedAt = 0
      const report = () => {
        const now = Date.now()
        if (reportedAt && now - reportedAt < 200 && completedBytes !== size) return
        reportedAt = now
        onProgress?.({ resource: name, completedBytes, totalBytes: size })
      }
      report()
      signal.throwIfAborted()
      const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.sources[name]}`
      const response = await fetch(url, { signal, redirect: 'follow' })
      const partial = `${destination}.${randomUUID()}.part`
      let file, owner
      try {
        if (!response.ok || !response.body) throw new Error(`Qwen3-ASR model download failed for ${name}: HTTP ${response.status}`)
        if (!sameEntry(parent, await this.#directoryInfo(model))) throw new Error('Qwen3-ASR model directory changed')
        file = await open(partial, 'wx', 0o600)
        owner = await file.stat({ bigint: true })
        const hash = createHash('sha256')
        await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
          for await (const chunk of chunks) {
            completedBytes += chunk.byteLength
            if (completedBytes > size) throw new Error(`Qwen3-ASR model file ${name} exceeds the expected size`)
            hash.update(chunk)
            report()
            yield chunk
          }
        }, file.createWriteStream(), { signal })
        if (completedBytes !== size) throw new Error(`Qwen3-ASR model file ${name} has an unexpected size`)
        if (hash.digest('hex') !== model.sha256[name]) throw new Error(`Qwen3-ASR model file ${name} checksum mismatch`)
        if (!sameEntry(parent, await this.#directoryInfo(model)) || !sameEntry(owner, await metadata(partial))) {
          throw new Error('Qwen3-ASR model download path changed')
        }
        signal.throwIfAborted()
        // Publish without overwriting a file that appeared while the fetch was in flight.
        await link(partial, destination)
      } finally {
        if (!response.body?.locked) await response.body?.cancel().catch(() => {})
        await file?.close()
        if (owner && sameEntry(parent, await this.#directoryInfo(model)) && sameEntry(owner, await metadata(partial))) {
          await unlink(partial)
        }
      }
    }
    signal.throwIfAborted()
  }

  async remove(model, guard = () => {}) {
    const directory = this.directory(model)
    if (this.external(model)) throw new Error('Cannot remove a configured modelDirectory')
    const parent = await this.#directoryInfo(model)
    if (!parent) return
    // Legacy snapshots have no ownership marker. Check every present file before
    // removing any, even if the directory has only a subset of the pinned files.
    const pending = []
    for (const [name, size] of model.files) {
      const path = join(directory, name)
      const info = await metadata(path)
      if (!info) continue
      if (!info.isFile() || info.size !== BigInt(size)) throw new Error(`Refusing to remove unexpected Qwen3-ASR model file: ${name}`)
      if (!await verified(path, model.sha256[name], info)) throw new Error(`Qwen3-ASR model file ${name} checksum mismatch`)
      pending.push({ path, info })
    }
    if (!sameEntry(parent, await this.#directoryInfo(model))) throw new Error('Qwen3-ASR model directory changed')
    // Selection can change during hashing. Keep the final guard, identity checks
    // and short list of unlinks in one turn of the Host event loop.
    guard()
    for (const { path, info } of pending) {
      const current = lstatSync(path, { bigint: true })
      if (!sameEntry(info, current) || info.ctimeNs !== current.ctimeNs) throw new Error('Qwen3-ASR model file changed')
    }
    for (const { path } of pending) unlinkSync(path)
  }
}
