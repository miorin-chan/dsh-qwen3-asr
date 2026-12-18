// Shared by the Host and draft review. Only personal layers have a row limit.
export const TERM_LIMIT = 1000
export const TERM_LENGTH = 80
export const TERM_WORDS = 12

const spaces = /[\p{Zs}\t]+/gu
const foldCase = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function termKey(from) {
  return foldCase(from.trim().replace(spaces, ' '))
}

function reject(code) {
  throw Object.assign(new Error(code), { code })
}

// Accept literal names, including .NET, Node.js, Qwen3-ASR, C# and Notepad++.
// A separately spoken suffix (notepad ++) needs its own explicit alias.
const word = /^(?:\.net|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[.-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*(?:\+\+|#)?)$/u
const command = /^(?:sudo|rm|rmdir|chmod|chown|mkfs|reboot|shutdown|eval)(?: |$)|^(?:sh|bash|zsh|powershell|cmd|curl|wget|ssh|kubectl|npx) /u
const subcommand = /^(?:git|npm|pnpm|yarn|docker) (?:add|branch|checkout|clean|clone|commit|config|fetch|init|install|merge|pull|push|publish|remove|reset|restore|run|start|status|switch|test|uninstall|update)(?: |$)/u
const script = /^(?:node|python3?) [^ ]+\.(?:[cm]?js|py)(?: |$)/u

function termText(value) {
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) reject('invalid')
  const text = value.trim()
  if (text.length > TERM_LENGTH || !/\p{L}/u.test(text)) reject('invalid')
  const key = termKey(text)
  const words = key.split(' ')
  if (words.length > TERM_WORDS || command.test(key) || subcommand.test(key) || script.test(key)) reject('invalid')
  if (words.at(-1) === '++') words.pop()
  if (!words.every(part => word.test(part))) reject('invalid')
  return text
}

// Only aliases between distinct keys form edges. A case preference is a terminal,
// and a long but acyclic chain still means one substitution per original span.
export function cycleKeys(rules) {
  const edges = new Map()
  for (const { from, to } of rules) {
    if (to === null || from === to) continue
    const key = termKey(from), target = termKey(to)
    if (key !== target) edges.set(key, target)
  }
  const cycles = new Set()
  for (let key of edges.keys()) {
    const path = new Set()
    while (edges.has(key) && !path.has(key)) {
      path.add(key)
      key = edges.get(key)
    }
    let cyclic = false
    for (const step of path) {
      if (step === key) cyclic = true
      if (cyclic) cycles.add(step)
      edges.delete(step)
    }
  }
  return cycles
}

export function validateTerms(rules) {
  if (!Array.isArray(rules)) reject('invalid')
  if (rules.length > TERM_LIMIT) reject('limit')
  const seen = new Set(), terms = []
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) reject('invalid')
    const from = termText(rule.from), to = rule.to === null ? null : termText(rule.to)
    const key = termKey(from)
    if (seen.has(key)) reject('duplicate')
    seen.add(key)
    terms.push({ from, to })
  }
  if (cycleKeys(terms).size) reject('cycle')
  return terms
}

export function mergeTerms(base, global, workspace) {
  const effective = new Map()
  for (const [source, terms] of Object.entries({ base, global, workspace })) {
    for (const { from, to } of terms) {
      const key = termKey(from)
      const old = effective.get(key)
      // Keep ambiguous entries in pre-existing data from overriding the text.
      const conflict = old?.source === source && old.to !== to
      effective.set(key, { from, to: conflict ? null : to, source })
    }
  }
  return [...effective.values()]
}

// Non-Han identifiers are indivisible. Han names can occur inside continuous
// speech. Offsets come from matchAll on a length-preserving ASCII case fold.
const token = /`[^`]*`|[/\\@][^\s，。！？；、]*|[\p{Zs}\t]+|\+\+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+|./gsu
const separate = /^[\p{Script=Han}\p{Extended_Pictographic}\s，。！？；：、（）…,;]$/u

function boundary(tokens, index, direction) {
  const adjacent = tokens[index + direction]?.key
  const beyond = tokens[index + 2 * direction]?.key
  // Spaces around an assignment or operator don't make its operands prose.
  if (adjacent === ' ' && /^[=+<>|&{}]$/u.test(beyond)) return false
  if (!adjacent || separate.test(adjacent)) return true
  if (/\p{Script=Han}/u.test(tokens[index].key) && /^[\p{L}\p{N}]+$/u.test(adjacent)) return true
  // A sentence stop is fine, a file extension, URL query or method call isn't.
  if (direction > 0 ? !/^[.!?:)]$/u.test(adjacent) : adjacent !== '(') return false
  return !beyond || separate.test(beyond)
}

function keepSpacing(from, to) {
  const gaps = from.match(spaces)
  let i = 0
  return to.replace(spaces, () => gaps[i++])
}

export function compileTerms(effective) {
  const keys = new Set(), root = new Map()
  function terminal(key) {
    let node = root
    for (const part of key.match(token)) {
      if (!node.has(part)) node.set(part, new Map())
      node = node.get(part)
    }
    return node
  }

  // Independently valid layers can introduce a cycle when merged. Keep its
  // members as protected spans, just like explicit masks and canonical names.
  const cycles = cycleKeys(effective)
  for (const { from, to, source } of effective) {
    const key = termKey(from), target = to === null ? null : termKey(to)
    keys.add(key)
    terminal(key).set(null, { to: cycles.has(key) ? null : to, source, caseOnly: key === target })
    // A target phrase protects its component words but never invents an input
    // definition. Explicit rules for that phrase always take precedence.
    if (target && !keys.has(target)) terminal(target).set(null, { to: null })
  }

  function match(text, onSpan) {
    const tokens = Array.from(foldCase(text).matchAll(token), part => ({
      key: /^[\p{Zs}\t]/u.test(part[0]) ? ' ' : part[0], start: part.index,
    }))
    const changes = []
    for (let i = 0; i < tokens.length; i++) {
      if (!root.has(tokens[i].key) || !boundary(tokens, i, -1)) continue
      let node = root, rule, last
      // Remember the longest complete phrase, even when it needs no change.
      for (let j = i; j < tokens.length; j++) {
        node = node.get(tokens[j].key)
        if (!node) break
        if (node.has(null) && boundary(tokens, j, 1)) {
          rule = node.get(null)
          last = j
        }
      }
      if (!rule) continue
      const start = tokens[i].start, end = tokens[last + 1]?.start ?? text.length
      i = last
      onSpan?.(start, end)
      if (rule.to === null) continue
      const from = text.slice(start, end)
      const to = rule.caseOnly ? keepSpacing(from, rule.to) : rule.to
      if (from !== to) changes.push({ start, end, from, to, source: rule.source, preselect: rule.caseOnly })
    }
    return changes
  }

  return { match, has: from => keys.has(termKey(from)) }
}
