import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyTerms, initialChoices, replaceDraft, reviewPlan, reviewResult } from '../draft.js'
import { compileTerms, mergeTerms, validateTerms } from '../glossary.js'
import { bundledGlossary, prepareSource } from '../glossary-source.js'
import { sessionWorkspace, verifyGlossary } from '../glossary-client.js'

const { rules } = prepareSource(bundledGlossary())
const index = (global = [], local = []) => compileTerms(mergeTerms(rules, validateTerms(global), validateTerms(local)))
const term = (from, to) => ({ from, to })
const base = index()
const suggested = (text, source = base, topic = '') => reviewPlan(text, topic, source)

test('every bundled input can be individually muted, including punctuated aliases', () => {
  const muted = rules.map(({ from }) => term(from, null))
  assert.equal(validateTerms(muted).length, rules.length)
  assert.equal(index(muted).match('github vscode deepseek mlx chatgpt').length, 0)
})

test('glossary alone opens review, assigns sources and supports a subset of exact occurrences', () => {
  const view = suggested('github')
  assert.deepEqual(view.choices, [])
  assert.equal(view.terms[0].to, 'GitHub')
  const draft = '🎙把 github 和 github 交给深度求索。再试 vscode、session 和 mlx。'
  const plan = suggested(draft, index([term('深度求索', 'DeepSeek')], [term('session', 'Session'), term('mlx', null)]))
  const { revised, terms } = reviewResult(plan, [])
  assert.deepEqual(terms.map(x => [x.from, x.source, x.preselect]), [
    ['github', 'base', true], ['github', 'base', true], ['深度求索', 'global', false],
    ['vscode', 'base', false], ['session', 'workspace', true],
  ])
  assert.equal(applyTerms(revised, terms, [terms[1].id, terms[2].id, terms[4].id]),
    '🎙把 github 和 GitHub 交给DeepSeek。再试 vscode、Session 和 mlx。')
  assert.equal(applyTerms(revised, terms, []), draft)
  assert.equal(suggested('session').terms.length, 0)
})

test('safe draft guards, exact product spellings and ordinary review without a dictionary', () => {
  const source = index([term('c#', 'C#')])
  for (const value of ['“github”', '代码 github', '/github', '`github`', 'git add github', 'node github', 'node.js --version github',
    'github\nmlx', '引用 github', 'https://github.com', 'x'.repeat(4091) + ' github', 'github\ufffc']) {
    assert.deepEqual(suggested(value, source).terms, [], value)
  }
  assert.deepEqual(suggested('比较 node.js 与 c#。', source).terms.map(x => x.to), ['Node.js', 'C#'])
  const plain = reviewPlan('呃，先看 github。', '', undefined)
  assert.equal(reviewResult(plain, initialChoices(plain.choices)).revised, '先看 github。')
  assert.deepEqual(plain.terms, [])
})

test('drawing aliases require chat context, never duplicate the built-in suggestion and can be protected', () => {
  const custom = index([term('绘画', '会话')])
  const text = '把当前绘画移到侧边栏。'
  assert.deepEqual(suggested(text).choices, ['session'])
  assert.deepEqual(suggested(text, custom).choices, [])
  assert.deepEqual(suggested(text, custom).terms.map(t => [t.to, t.preselect]), [['会话', false]])
  assert.equal(suggested('把绘画和绘画都移到侧边栏。', custom).terms.length, 2)
  assert.equal(suggested(text, custom, 'art').terms.length, 0)
  assert.deepEqual(suggested(text, index([term('当前绘画', '当前绘画')])).choices, [])
  for (const phrase of ['绘画作品在侧边栏。', '帮我准备绘画。', '聊天里修改绘画用的画笔。']) {
    assert.deepEqual(suggested(phrase, custom).terms, [])
  }
  for (const local of [term('绘画', null), term('绘画', '绘画')]) {
    const view = suggested(text, index([term('绘画', '会话')], [local]))
    assert.deepEqual([view.terms, view.choices], [[], []])
  }
})

test('cleanup does not move consent onto a new match after a correction or joined initials', () => {
  const source = index([term('香蕉', 'Banana'), term('DSH', 'DeepSeek Harness')])
  const draft = '请使用苹果。香蕉是另一种。刚才说的苹果改成香蕉。'
  const plan = suggested(draft, source)
  const { revised, terms } = reviewResult(plan, plan.choices)
  assert.equal(revised, '请使用香蕉。香蕉是另一种。')
  assert.deepEqual(terms.map(t => [t.start, t.id]), [[6, 6]])
  assert.equal(applyTerms(revised, terms, [draft.indexOf('香蕉')]), '请使用香蕉。Banana是另一种。')
  assert.equal(applyTerms(revised, terms, [draft.lastIndexOf('香蕉')]), revised)
  const spaced = suggested('呃，看看 D S H 和 DSH、github。', source)
  const next = reviewResult(spaced, initialChoices(spaced.choices))
  assert.deepEqual(next.terms.map(t => [t.from, t.id]), [['DSH', spaced.draft.indexOf('DSH')], ['github', spaced.draft.indexOf('github')]])
  assert.equal(applyTerms(next.revised, next.terms, next.terms.map(t => t.id)), '看看 DSH 和 DeepSeek Harness、GitHub。')
  const tabs = suggested('github\t呃\t香蕉', source)
  assert.deepEqual(reviewResult(tabs, tabs.choices).terms.map(t => t.from), ['github', '香蕉'])
})

test('only session, scope and version go to the final check, stale drafts are left untouched, undo is one insertion', async () => {
  const state = { phase: 'plain', occurrences: [], draftRev: 12, draft: '请看 github 和 qwen。' }
  const details = { sessionId: 'sa', version: 'v1', workspaceId: 'a' }
  const scope = { ...details, index: base, draft: state.draft }
  assert.equal(sessionWorkspace({ items: [{ workspaceId: 'a', sessionIds: ['sa'] }] }, 'sa'), 'a')
  assert.equal(sessionWorkspace({ items: [] }, 'sa'), null)
  const old = async body => { assert.deepEqual(body, { action: 'check', ...details }); return { ...details, version: 'v2' } }
  await assert.rejects(verifyGlossary(scope, old), /changed/)
  await assert.rejects(verifyGlossary(scope, async () => ({ ...details, workspaceId: 'b' })), /changed/)
  await verifyGlossary(scope, async () => details)
  const plan = suggested(state.draft), { revised, terms } = reviewResult(plan, [])
  const result = applyTerms(revised, terms, terms.map(t => t.id))
  const writes = []
  let draftRev = 13
  const actions = { captureInsertion: () => ({ draftRev }), insertText: (...args) => { writes.push(args); draftRev++; return true } }
  assert.equal(replaceDraft(actions, state, result), false)
  draftRev = 12
  assert.equal(replaceDraft(actions, { ...state, attachmentIds: ['photo'] }, result), false)
  assert.equal(replaceDraft(actions, state, result), true)
  const edited = { ...state, draftRev, draft: result }
  assert.equal(replaceDraft(actions, edited, state.draft, true), true)
  assert.equal(replaceDraft(actions, edited, state.draft, true), false)
  assert.deepEqual(writes, [[result, { start: 0, end: state.draft.length, draftRev: 12 }], [state.draft, { start: 0, end: result.length, draftRev: 13 }]])
})
