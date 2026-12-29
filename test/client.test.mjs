import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  assertEightLocaleParity,
  createTestContext,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'
import { labels } from '../labels.js'

const primitives = '@deepseek-ai/dsh-client-ui-primitives'

async function browserModule(bundleOptions = {}) {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  const clientPath = manifest.exports['./client']
  const clientUrl = new URL('../' + clientPath, import.meta.url)
  const code = await readFile(clientUrl, 'utf8')
  const loaded = loadClientBundle(clientUrl, {
    expectedId: manifest.name,
    ...bundleOptions,
  })
  assert.equal(typeof loaded.plugin.apply, 'function')
  for (const path of ['client.js', 'models.js', 'manager.js', 'worker.py', 'worker.js', 'worker-gguf.js', 'transcribe-cpp.js', 'wav.js', 'runtime.js',
    'requirements-mlx.txt', 'requirements-onnx.txt', 'licenses']) {
    assert.ok(manifest.files.includes(path))
  }
  assert.deepEqual(manifest.optionalDependencies, {
    '@koromix/koffi-darwin-arm64': '3.5.1',
    '@koromix/koffi-darwin-x64': '3.5.1',
    '@koromix/koffi-linux-arm64': '3.5.1',
    '@koromix/koffi-linux-x64': '3.5.1',
    '@koromix/koffi-win32-arm64': '3.5.1',
    '@koromix/koffi-win32-x64': '3.5.1',
    '@transcribe-cpp/darwin-arm64-metal': '0.6.0',
    '@transcribe-cpp/darwin-x64-cpu': '0.6.0',
    '@transcribe-cpp/linux-arm64-cpu-vulkan': '0.6.0',
    '@transcribe-cpp/linux-x64-cpu-vulkan': '0.6.0',
    '@transcribe-cpp/win32-x64-cpu-vulkan': '0.6.0',
  })
  assert.equal(manifest.dependencies?.['transcribe-cpp'], undefined)
  assert.equal(manifest.dependencies?.['koffi'], undefined)
  assert.doesNotMatch(manifest.files.join(' '), /glossary|cleanup|case-police|lobe-names|wanxiang|asr-polish/)
  assert.doesNotMatch(code, /conversation\.composer|glossary|dictation-refine|cleanup|transcribe-cpp|koffi/)
  return { manifest, loaded, code }
}

test('the packaged Web module uses the shell controls and never ships a second framework', async () => {
  const { manifest, code } = await browserModule()
  assert.ok(manifest.dsh.client.inject.includes(primitives))
  assert.ok(manifest.devDependencies[primitives])
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}), ['@miorin/local-model-cache'])
  const externals = new Set(Array.from(code.matchAll(/\brequire\("([^"]+)"\)/g), hit => hit[1]))
  assert.deepEqual(externals, new Set(['react', 'react/jsx-runtime', primitives]))
  assert.doesNotMatch(code, /node:fs|node:child_process|@deepseek-ai\/[^"\s]+\/src\/|node_modules\/(react|@deepseek-ai)\//)
  assert.doesNotMatch(code, /\bh\("(button|dialog|input|select)"/)
})

test('the only slot is the model panel, including when shell controls are missing', async () => {
  const { manifest } = await browserModule()
  // Check the pinned public declaration names without needing a DOM to load the
  // UI package. No views are rendered as part of this registration check.
  const types = new URL('lib/types/client/', import.meta.resolve(primitives + '/package.json'))
  const files = await Promise.all(['index.d.ts', 'icons/index.d.ts'].map(file => readFile(new URL(file, types), 'utf8')))
  const declared = new Set(files.flatMap(text => Array.from(text.matchAll(/export (?:declare const |\{ )(\w+)/g), hit => hit[1])))
  const controls = Object.fromEntries([...declared].map(name => [name, name]))
  for (const name of ['Button', 'Input', 'Modal', 'SegmentedControl', 'StateDot', 'Tag', 'IconDownloadOutlineRegular', 'IconRefreshOutlineRegular', 'IconCloseOutlineRegular', 'IconPlusOutlineRegular']) {
    assert.ok(controls[name], name)
  }
  const missingPackage = {
    get [primitives]() { throw new Error('No UI package') },
  }
  for (const available of [controls, { ...controls, Modal: undefined }, { ...controls, Input: undefined }, undefined]) {
    const modules = available ? { [primitives]: available } : missingPackage
    const { loaded } = await browserModule({ modules })
    const ctx = createTestContext()
    const baseInject = ctx.inject.bind(ctx)
    ctx.inject = (names, register) => {
      assert.deepEqual([...names], ['slots', 'locale'])
      return baseInject(names, register)
    }
    loaded.plugin.apply(ctx)
    const seen = ctx.slots.entries('plugins.bundle.config')
    assert.equal(seen[0].options.name, 'plugins.bundle.config')
    assert.equal(seen[0].options.key, manifest.name)
    assert.equal(seen.length, 1)
    assert.equal(typeof seen[0].component, 'function')
    if (available !== controls) {
      const rendered = seen[0].component({ view: 'page', t: key => labels.en[key] })
      assert.equal(rendered.props.role, 'alert')
    }
    ctx.disposeSync()
    assert.equal(ctx.slots.size, 0)
    ctx.assertClean()
  }
})

test('all manager locales translate the same actions, status messages and named placeholders', async () => {
  assertEightLocaleParity(labels)
  for (const [locale, entries] of Object.entries(labels)) {
    const { meta } = JSON.parse(await readFile(new URL(`../locale/${locale}.json`, import.meta.url)))
    assert.ok(meta.title && meta.description)
    assert.doesNotMatch(meta.description, /1\.7B/)
    assert.match(entries.cpuTip, /ONNX/)
    assert.doesNotMatch(entries.cpuTip, /MLX/)
    for (const status of ['unchecked', 'checking', 'required', 'invalidPython', 'missingNative', 'installing', 'ready']) {
      assert.ok(entries[`runtime_${status}`], `${locale}: ${status}`)
    }
    for (const key of ['engine', 'ggufMetalTip', 'ggufVulkanTip', 'ggufCpuTip', 'activeOther', 'fastLight', 'large', 'largeLight', 'hotwords', 'hotwordsHint', 'hotwordsInvalid', 'hotwordsLimit', 'hotwordsAddPlaceholder', 'hotwordsAdd', 'hotwordsAll', 'hotwordsMore', 'hotwordsModalTitle', 'hotwordsModalPlaceholder', 'hotwordsCapacity', 'hotwordsDilution', 'hotwordsEmpty', 'hotwordsClearAll', 'done', 'idleUnload', 'idleUnloadHint', 'idle1m', 'idle5m', 'idle15m', 'idleOff']) {
      assert.ok(entries[key], `${locale}: ${key}`)
    }
    assert.doesNotMatch(entries.hotwordsHint, /5/)
    assert.match(entries.ggufMetalTip, /Metal/)
    assert.match(entries.ggufVulkanTip, /Vulkan/)
    assert.match(entries.ggufCpuTip, /GGUF/)
    assert.match(entries.unsupported, /Windows/)
    assert.match(entries.unsupported, /2\.27/)
    const detail = locale === 'en' ? 'docs/DETAIL.md' : locale === 'zh' ? 'docs/DETAIL.zh.md' : undefined
    assert.equal(meta.detail, detail, locale)
    if (detail !== undefined) assert.ok((await readFile(new URL('../' + detail, import.meta.url), 'utf8')).trim(), locale)
  }
})

test('model panel prefers globalThis.__DSH_TRANSPORT__.fetch over globalThis.fetch', async () => {
  const source = await readFile(new URL('../panel.js', import.meta.url), 'utf8')
  assert.match(source, /globalThis\.__DSH_TRANSPORT__/)
  assert.match(source, /transport\.fetch\('\/api\/qwen3-asr\/models',\s*init\)/)
  assert.equal((source.match(/\bglobalThis\.fetch\(/g) ?? []).length, 2, 'only the two fallback branches call globalThis.fetch')
  assert.equal((source.match(/(?<![.\w])fetch\(/g) ?? []).length, 0, 'no bare fetch calls remain in panel.js')
})
