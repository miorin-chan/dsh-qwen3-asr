import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { labels } from '../labels.js'

const primitives = '@deepseek-ai/dsh-client-ui-primitives'
const require = createRequire(import.meta.url)

async function browserModule() {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  const clientPath = manifest.exports['./client']
  const registrations = []
  const loader = { load: entry => registrations.push(entry) }
  const code = await readFile(new URL('../' + clientPath, import.meta.url), 'utf8')
  runInNewContext(code, { window: { __ModuleLoader__: loader } })
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, manifest.name)
  assert.equal(typeof registrations[0].factory, 'function')
  for (const path of ['client.js', 'models.js', 'manager.js', 'worker.py', 'worker.js', 'worker-gguf.js', 'wav.js', 'runtime.js',
    'requirements-mlx.txt', 'requirements-onnx.txt', 'licenses']) {
    assert.ok(manifest.files.includes(path))
  }
  assert.equal(manifest.optionalDependencies?.['transcribe-cpp'], '0.6.0')
  assert.doesNotMatch(manifest.files.join(' '), /glossary|cleanup|case-police|lobe-names|wanxiang|asr-polish/)
  assert.doesNotMatch(code, /conversation\.composer|glossary|dictation-refine|cleanup|transcribe-cpp|koffi/)
  return { manifest, client: registrations[0], code }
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
  const { manifest, client } = await browserModule()
  // Check the pinned public declaration names without needing a DOM to load the
  // UI package. No views are rendered as part of this registration check.
  const types = new URL('lib/types/client/', import.meta.resolve(primitives + '/package.json'))
  const files = await Promise.all(['index.d.ts', 'icons/index.d.ts'].map(file => readFile(new URL(file, types), 'utf8')))
  const declared = new Set(files.flatMap(text => Array.from(text.matchAll(/export (?:declare const |\{ )(\w+)/g), hit => hit[1])))
  const controls = Object.fromEntries([...declared].map(name => [name, name]))
  for (const name of ['Button', 'Input', 'Modal', 'SegmentedControl', 'StateDot', 'Tag', 'IconDownloadOutlineRegular', 'IconRefreshOutlineRegular', 'IconCloseOutlineRegular', 'IconPlusOutlineRegular']) {
    assert.ok(controls[name], name)
  }
  for (const available of [controls, { ...controls, Modal: undefined }, { ...controls, Input: undefined }, undefined]) {
    const seen = []
    const views = []
    const plugin = client.factory(id => {
      if (id !== primitives) return require(id)
      if (!available) throw new Error('No UI package')
      return available
    })
    const dispose = []
    const ctx = {
      inject: (names, register) => {
        assert.deepEqual([...names], ['slots', 'locale'])
        return register(ctx)
      },
      effect: start => dispose.push(start()),
      locale: { register: () => () => {} },
      slots: {
        inject: (_slot, register) => dispose.push(register()),
        register(options, view) {
          assert.equal(typeof view, 'function')
          seen.push(options)
          views.push(view)
          return () => seen.splice(seen.indexOf(options), 1)
        },
      },
    }
    plugin.apply(ctx)
    assert.equal(seen[0].name, 'plugins.bundle.config')
    assert.equal(seen[0].key, manifest.name)
    assert.equal(seen.length, 1)
    if (available !== controls) {
      const rendered = views[0]({ view: 'page', t: key => labels.en[key] })
      assert.equal(rendered.props.role, 'alert')
    }
    while (dispose.length) dispose.pop()()
    assert.equal(seen.length, 0)
  }
})

test('all manager locales translate the same actions, status messages and named placeholders', async () => {
  const keys = Object.keys(labels.en).sort()
  const params = entry => (entry.match(/\{\w+\}/g) ?? []).sort()
  assert.equal(Object.keys(labels).length, 8)
  for (const [locale, entries] of Object.entries(labels)) {
    assert.deepEqual(Object.keys(entries).sort(), keys)
    for (const key of keys) {
      assert.ok(entries[key]?.trim())
      assert.deepEqual(params(entries[key]), params(labels.en[key]), `${locale}.${key}`)
    }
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
