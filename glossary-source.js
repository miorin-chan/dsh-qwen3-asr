import { readFileSync } from 'node:fs'
import { validateTerms } from './glossary.js'
import { mixedName, mixedNames, reviewedAliases, speechAliases } from './glossary-zh.js'

// Only public dictionary data crosses the network, on an explicit update.
// Pin every file in a refresh to the same release. Never import upstream code.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const categories = ['abbreviates', 'brands', 'general', 'products', 'softwares']
const police = 'made-in-common/case-police'
const lobe = 'lobehub/lobe-icons'
const polish = 'angus-hu-gzy/asr-polish'
const wanxiang = 'amzxyz/rime-wanxiang'
const speechPath = 'asr_polish/data/corrections.json'
const mixedPath = 'dicts/mixed.dict.yaml'
const speechBundle = JSON.parse(read('./asr-polish.json'))
const mixedBundle = JSON.parse(read('./wanxiang.json'))
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const newer = (candidate, current) => candidate.localeCompare(current, 'en', { numeric: true }) > 0
const spelling = value => value.toLowerCase().replace(/[ .+-]/g, '')
const term = /^[A-Za-z0-9][A-Za-z0-9 .+-]{1,59}$/
const selectedNames = new Set([
  'Anthropic', 'Antigravity', 'Baichuan', 'ChatGLM', 'Claude', 'Cline', 'Codex', 'ComfyUI', 'Copilot',
  'Cursor', 'Dify', 'Doubao', 'Gemini', 'Gradio', 'Grok', 'Hunyuan', 'Kimi', 'Langfuse', 'Midjourney',
  'Mistral', 'Ollama', 'Perplexity', 'Qwen', 'Replit', 'Sora', 'Windsurf', 'Zhipu',
])

function check(ok) {
  if (!ok) throw Object.assign(new Error('Invalid dictionary release'), { code: 'update' })
}

export function bundledGlossary() {
  return {
    software: JSON.parse(read('./case-police.json')), ai: JSON.parse(read('./lobe-names.json')),
    speech: structuredClone(speechBundle), mixed: structuredClone(mixedBundle),
  }
}

// Older installations may have saved just the two English sources.
export function currentSource(bundled, saved) {
  return Object.fromEntries(Object.keys(bundled).map(key => [key,
    saved?.[key] && newer(saved[key].version, bundled[key].version) ? saved[key] : bundled[key],
  ]))
}

export function prepareSource({ software, ai, speech = speechBundle, mixed = mixedBundle }) {
  const releases = [software, ai, speech, mixed]
  for (const release of releases) {
    check(typeof release.version === 'string' && versionPattern.test(release.version)
      && typeof release.updatedAt === 'string' && Number.isFinite(Date.parse(release.updatedAt)))
  }
  const dictionary = new Map()
  const pairs = Object.entries(software.words)
  check(pairs.length >= 400 && pairs.length <= 5000 && software.words.github === 'GitHub' && software.words.typescript === 'TypeScript')
  for (const [from, to] of pairs) {
    // The source is trusted for casing and separators only, never rewrites.
    check(typeof to === 'string' && [from, to].every(s => term.test(s) && s.trim() === s && !s.includes('  '))
      && from === from.toLowerCase() && spelling(from) === spelling(to))
    dictionary.set(from, to)
  }
  check(Array.isArray(ai.titles) && ai.titles.length >= 250 && ai.titles.length <= 3000
    && ai.titles.includes('DeepSeek') && ai.titles.includes('Qwen'))
  for (const name of ai.titles) {
    check(typeof name === 'string' && name.length < 128)
    // A catalogue also contains common words such as Make, Sync and Pi. Only
    // take distinctive casing, multi-word brands or selected single names.
    if (!term.test(name) || name.trim() !== name || name.includes('  ')) continue
    if (!selectedNames.has(name) && !/[a-z0-9][A-Z]| [A-Z]|^[A-Z]{3,}$/.test(name)) continue
    if (!dictionary.has(name.toLowerCase())) dictionary.set(name.toLowerCase(), name)
  }
  // Also accept the spaced spelling when the source only lists its alias.
  for (const name of [...dictionary.values(), 'MLX']) {
    if (!dictionary.has(name.toLowerCase())) dictionary.set(name.toLowerCase(), name)
  }
  const aliases = reviewedAliases(speech.aliases, speechBundle.aliases)
  for (const [from, to] of Object.entries(aliases)) dictionary.set(from, to)
  check(Array.isArray(mixed.names) && mixed.names.length >= 120 && mixed.names.length <= 2000
    && new Set(mixed.names).size === mixed.names.length && mixed.names.includes('IP地址')
    && mixed.names.includes('AI模型') && mixed.names.includes('Go语言'))
  const beforeMixed = dictionary.size
  for (const name of mixed.names) {
    check(mixedName(name))
    const key = name.toLowerCase()
    // A standalone spelling (e.g. iOS) already matches before Han text and
    // should keep responding to personal exceptions for that shorter form.
    if (dictionary.has(key.match(/^[a-z0-9]+/u)[0])) continue
    check(!dictionary.has(key))
    dictionary.set(key, name)
  }
  const rules = Array.from(dictionary, ([from, to]) => ({ from, to }))
  // Every published spelling must also be a valid personal override or mask.
  for (const rule of rules) validateTerms([rule])
  return {
    rules,
    info: {
      name: `CasePolice ${software.version} · LobeHub ${ai.version} · asr-polish ${speech.version} · Rime Wanxiang ${mixed.version}`,
      url: `https://github.com/${police}/tree/v${software.version}/packages/case-police/dict`,
      aiUrl: `https://github.com/${lobe}/blob/v${ai.version}/src/toc.json`,
      speechUrl: `https://github.com/${polish}/blob/v${speech.version}/${speechPath}`,
      mixedUrl: `https://github.com/${wanxiang}/blob/v${mixed.version}/${mixedPath}`,
      speechCount: Object.keys(aliases).length, mixedCount: dictionary.size - beforeMixed,
      count: rules.length, updatedAt: new Date(Math.max(...releases.map(item => Date.parse(item.updatedAt)))).toISOString(),
    },
  }
}

async function download(url, signal, fetcher) {
  const response = await fetcher(url, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' })
  check(response.ok && response.body)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    check(size <= 768 * 1024)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function updateSource(previous, signal, fetcher = fetch) {
  const task = new AbortController()
  const timeout = AbortSignal.any([task.signal, signal, AbortSignal.timeout(20000)])
  const get = url => download(url, timeout, fetcher)
  const json = async url => JSON.parse(await get(url))
  const npm = async name => {
    const metadata = await json(`https://registry.npmjs.org/${name}/latest`)
    check(metadata.license === 'MIT')
    return metadata.version
  }
  const speechVersion = async () => {
    const { info } = await json('https://pypi.org/pypi/asr-polish/json')
    check(info.name === 'asr-polish' && info.license_expression === 'MIT')
    return info.version
  }
  const mixedVersion = async () => {
    const meta = await json(`https://api.github.com/repos/${wanxiang}/releases/latest`)
    check(meta.prerelease === false && meta.draft === false && meta.tag_name.startsWith('v'))
    return meta.tag_name.slice(1)
  }
  const release = async (current, latest, repo, license, load) => {
    const version = await latest
    check(typeof version === 'string' && versionPattern.test(version))
    if (!newer(version, current.version)) return current
    const url = `https://raw.githubusercontent.com/${repo}/v${version}/`
    check((await get(url + 'LICENSE')).trim() === read(`./licenses/${license}.txt`).trim())
    const data = await load(url)
    return { version, updatedAt: new Date().toISOString(), ...data }
  }
  try {
    const [software, ai, speech, mixed] = await Promise.all([
      release(previous.software, npm('case-police'), police, 'case-police-MIT', async root => {
        const files = await Promise.all(categories.map(key => json(`${root}packages/case-police/dict/${key}.json`)))
        const words = Object.create(null)
        for (const file of files) {
          check(file && !Array.isArray(file) && typeof file === 'object' && Object.keys(file).length)
          for (const [key, value] of Object.entries(file)) {
            check(!Object.hasOwn(words, key))
            words[key] = value
          }
        }
        return { words }
      }),
      release(previous.ai, npm('@lobehub%2Ficons'), lobe, 'lobe-icons-MIT', async root => {
        const entries = await json(root + 'src/toc.json')
        return { titles: entries.map(entry => entry.title) }
      }),
      release(previous.speech, speechVersion(), polish, 'asr-polish-MIT', async root => {
        const candidates = speechAliases(await json(root + speechPath))
        return { aliases: reviewedAliases(candidates, speechBundle.aliases) }
      }),
      release(previous.mixed, mixedVersion(), wanxiang, 'wanxiang-CC-BY-4.0', async root => ({
        names: mixedNames(await get(root + mixedPath)),
      })),
    ])
    const next = { software, ai, speech, mixed }
    if (Object.keys(next).every(key => next[key] === previous[key])) return previous
    const { info } = prepareSource(next), old = prepareSource(previous).info
    check(info.count >= old.count * 0.9 && info.speechCount >= old.speechCount * 0.9
      && mixed.names.length >= previous.mixed.names.length * 0.9)
    return next
  } catch {
    throw Object.assign(new Error('Dictionary update failed'), { code: 'update' })
  } finally {
    task.abort()
  }
}
