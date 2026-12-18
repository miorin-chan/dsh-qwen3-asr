import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { labels } from '../labels.js'

test('the packaged Web module registers one lazy factory under the existing package name', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  const clientPath = manifest.exports['./client']
  const registrations = []
  const loader = { load: entry => registrations.push(entry) }
  const code = await readFile(new URL('../' + clientPath, import.meta.url), 'utf8')
  runInNewContext(code, { window: { __ModuleLoader__: loader } })
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, manifest.name)
  assert.equal(typeof registrations[0].factory, 'function')
  for (const path of ['client.js', 'models.js', 'manager.js', 'cleanup.js', 'worker.py']) {
    assert.ok(manifest.files.includes(path))
  }
  assert.doesNotMatch(code, /node:fs|node:child_process|@deepseek-ai\//)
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
  }
})
