import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { bundledGlossary, currentSource, prepareSource, updateSource } from '../glossary-source.js'

const initial = bundledGlossary()
const license = await readFile(new URL('../licenses/case-police-MIT.txt', import.meta.url), 'utf8')
const aiLicense = await readFile(new URL('../licenses/lobe-icons-MIT.txt', import.meta.url), 'utf8')
const controller = new AbortController()

test('offline dictionaries combine released names and normalize aliases without guessing common words', () => {
  const { rules, info } = prepareSource(initial)
  assert.equal(info.count, 672)
  const terms = new Map(rules.map(({ from, to }) => [from, to]))
  assert.equal(terms.size, rules.length)
  for (const name of ['GitHub', 'TypeScript', 'MLX', 'Claude Code', 'Qwen', 'DeepSeek', 'VS Code', 'ChatGPT']) {
    assert.equal(terms.get(name.toLowerCase()), name)
  }
  assert.equal(terms.get('vscode'), 'VS Code')
  for (const key of ['make', 'sync', 'pi']) assert.ok(!terms.has(key))
})

function upstream(options = {}) {
  const trace = []
  const fetcher = async (url, init) => {
    trace.push(url)
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.ok(!init.body)
    const { hostname, pathname } = new URL(url)
    if (hostname === 'registry.npmjs.org') {
      const source = pathname.includes('icons') ? initial.ai : initial.software
      return Response.json({ version: options.version ?? '9.2.1', license: 'MIT', ...options.same && { version: source.version } })
    }
    assert.equal(hostname, 'raw.githubusercontent.com')
    assert.ok(pathname.includes('/v9.2.1/'))
    if (pathname.endsWith('/LICENSE')) return new Response(options.license ?? (pathname.includes('lobe-icons') ? aiLicense : license))
    if (pathname.endsWith('/toc.json')) return Response.json([...initial.ai.titles, 'AddedAI'].map(title => ({ title })))
    if (options.error) throw new Error('offline')
    if (options.oversize) return new Response(' '.repeat(800000))
    const categories = ['abbreviates', 'brands', 'general', 'products', 'softwares']
    const index = categories.indexOf(pathname.split('/').at(-1).split('.')[0])
    assert.ok(index >= 0)
    const words = { ...initial.software.words, mytool: options.term ?? 'MyTool' }
    return Response.json(Object.fromEntries(Object.entries(words).filter((_, i) => i % categories.length === index)))
  }
  return { fetcher, trace }
}

test('explicit refresh pins files, preserves newer snapshots and skips unchanged downloads', async () => {
  const { fetcher, trace } = upstream({ same: true })
  assert.equal(await updateSource(initial, controller.signal, fetcher), initial)
  assert.equal(trace.length, 2)
  const next = await updateSource(initial, controller.signal, upstream().fetcher)
  assert.equal(prepareSource(next).info.count, 674)
  assert.deepEqual(currentSource(initial, next), next)
  assert.deepEqual(currentSource(next, initial), next)
  assert.equal((await updateSource(next, controller.signal, fetcher)), next)
})

test('bad metadata, unsupported license, semantic rewrite or partial network failure retains the old release', async () => {
  for (const options of [{ version: '../../other' }, { license: 'changed' }, { term: 'Other' }, { term: 'My..Tool' }, { error: true }, { oversize: true }]) {
    await assert.rejects(updateSource(initial, controller.signal, upstream(options).fetcher), { code: 'update' })
    assert.deepEqual(initial, bundledGlossary())
  }
})
