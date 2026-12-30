import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestContext, installDomEnvironment, loadClientBundle } from '@miorin/dsh-plugin-test-kit'
import { labels } from '../labels.js'

const words = 'DSH, Qwen'
const draft = 'Qwen Code, Codex'

async function panel(t) {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const bundle = loadClientBundle(new URL('../client.js', import.meta.url))
  const ctx = createTestContext()
  const roots = bundle.createRootManager()
  const posts = []
  const catalog = { backend: 'gguf', models: [], hotwords: words }
  const pending = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (!init.body) return Response.json(catalog)
    posts.push(JSON.parse(init.body))
    if (posts.length === 1) return pending.promise
    return Response.json({ ...catalog, hotwords: '' })
  })
  t.after(async () => {
    await roots.unmountAllAsync()
    await ctx.dispose()
    dom.restore()
  })
  bundle.plugin.apply(ctx)
  const { container } = await roots.mountSlotAsync(ctx.slots.require('plugins.bundle.config'), {
    locale: ctx.locale, ownerProps: { view: 'page' },
  })
  const dialog = () => container.querySelector('[role=dialog]')
  const input = () => dialog()?.querySelector('input') ?? container.querySelector('#q3-hotwords-add')
  const button = key => {
    const buttons = [...(dialog() ?? container).querySelectorAll('button')]
    const match = buttons.find(b => b.textContent === labels.zh[key])
      ?? buttons.find(b => b.getAttribute('aria-label') === labels.zh[key])
    assert.ok(match, `Missing ${key} among ${buttons.map(b => b.textContent)}`)
    return match
  }
  const click = key => roots.act(async () => button(key).click())
  const type = value => roots.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input(), value)
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const paste = text => roots.act(async () => {
    const event = new window.Event('paste', { bubbles: true, cancelable: true })
    event.clipboardData = { getData: format => format === 'text/plain' ? text : '' }
    input().dispatchEvent(event)
    assert.ok(event.defaultPrevented, 'handle line breaks before the single-line input strips them')
  })
  const enter = () => roots.act(async () => {
    input().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  return { posts, dialog, button, click, input, catalog, pending, act: roots.act, type, paste, enter, container }
}

test('quick paste replaces the selection, preserves the caret and adds only new terms on Enter', async t => {
  const { posts, input, type, paste, enter, container, act, pending } = await panel(t)
  await type('DeepXCode, DSH')
  input().setSelectionRange(4, 5)
  await paste('Seek\r\nMLX\r\nmlx\r\nQwen ')
  const prefix = 'DeepSeek, MLX, mlx, Qwen '
  assert.equal(input().value, prefix + 'Code, DSH')
  assert.equal(input().selectionStart, prefix.length)
  assert.equal(input().selectionEnd, prefix.length)
  assert.match(container.querySelector('#q3-hotwords-feedback').textContent, /3/)
  assert.deepEqual(posts, [])
  await enter()
  assert.deepEqual(posts, [{ action: 'hotwords', hotwords: 'DSH, Qwen, DeepSeek, MLX, Qwen Code' }])
  await act(async () => pending.resolve(Response.json({ error: 'failed' }, { status: 500 })))
  assert.equal(input().value, prefix + 'Code, DSH')
})

test('modal paste accepts mixed delimiters and saves independent chips in first-seen order', async t => {
  const { posts, dialog, click, paste, input, act, pending } = await panel(t)
  await click('hotwordsAll')
  await paste(' DSH\nOne\r\ntwo;Three；Four，Five,Six、seven\nONE')
  assert.match(dialog().querySelector('[role=status]').textContent, /7/)
  assert.deepEqual(posts, [])
  await click('hotwordsAdd')
  const hotwords = 'DSH, Qwen, One, two, Three, Four, Five, Six, seven'
  assert.deepEqual(posts, [{ action: 'hotwords', hotwords }])
  await act(async () => pending.resolve(Response.json({ models: [], hotwords })))
  assert.equal(input().value, '')
  assert.deepEqual([...dialog().querySelectorAll('[role=listitem]')].map(el => el.textContent), hotwords.split(', '))
})

test('over-limit pastes stay editable and never submit by button or Enter', async t => {
  const { posts, input, paste, type, enter, click, button, container, dialog } = await panel(t)
  const terms = Array.from({ length: 31 }, (_, i) => `term${i}`)
  await paste(terms.join('\n'))
  assert.equal(container.querySelector('[role=alert]').textContent, labels.zh.hotwordsLimit)
  assert.ok(button('hotwordsAdd').disabled)
  await enter()
  await type('')
  assert.ok(!container.querySelector('[role=alert]'))
  await paste(terms.join('\n'))
  await click('hotwordsAll')
  assert.equal(input().value, terms.join(', '))
  input().select()
  const tooLong = 'x'.repeat(65)
  await paste(`OK\r\n${tooLong}`)
  assert.equal(dialog().querySelector('[role=alert]').textContent, labels.zh.hotwordsInvalid)
  assert.ok(button('hotwordsAdd').disabled)
  await enter()
  assert.equal(input().value, `OK, ${tooLong}`)
  assert.deepEqual(posts, [])

  input().select()
  const allowed = [...terms.slice(0, 29), 'x'.repeat(64)]
  await paste([...allowed, 'dsh', 'TERM0', ''].join('\n'))
  await click('hotwordsAdd')
  assert.deepEqual(posts, [{ action: 'hotwords', hotwords: [words, ...allowed].join(', ') }])
})

async function editor(t) {
  const view = await panel(t)
  const { click, input, type } = view
  await click('hotwordsAll')
  await type(draft)
  assert.equal(input().value, draft)
  await click('hotwordsClearAll')
  return view
}

test('clear asks about all saved terms and cancellation preserves the list and draft', async t => {
  const { posts, dialog, button, click, input } = await editor(t)
  assert.deepEqual(posts, [])
  assert.match(dialog().textContent, /\b2\b/)
  assert.ok(button('cancel').hasAttribute('data-modal-autofocus'))
  await click('cancel')
  assert.deepEqual(posts, [])
  assert.equal(input().value, draft)
  assert.equal(dialog().querySelectorAll('[role=listitem]').length, 2)
})

test('clear submits once, reports failure in the dialog and preserves the draft on retry', async t => {
  const { posts, dialog, button, click, input, act, pending } = await editor(t)
  await act(async () => {
    button('hotwordsClearAll').click()
    button('hotwordsClearAll').click()
  })
  const clear = { action: 'hotwords', hotwords: '', confirmHotwords: words }
  assert.deepEqual(posts, [clear])
  assert.ok(button('hotwordsClearAll').disabled)
  await act(async () => pending.resolve(Response.json({ error: 'failed' }, { status: 409 })))
  assert.equal(dialog().querySelector('[role=alert]').textContent, labels.zh.failed)
  await click('hotwordsClearAll')
  assert.deepEqual(posts, [clear, clear])
  assert.equal(input().value, draft)
  assert.ok(button('hotwordsClearAll').disabled)
  assert.ok(!dialog().querySelector('[role=alert]'))
  assert.ok(!dialog().querySelector('[role=listitem]'))
})

test('a refresh replacing the same number of terms invalidates the previous confirmation', async t => {
  const { posts, button, click, input, act, catalog } = await editor(t)
  catalog.hotwords = 'MLX, ONNX'
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.ok(button('hotwordsClearAll').disabled)
  await click('cancel')
  assert.equal(input().value, draft)
  assert.deepEqual(posts, [])
  assert.ok(!button('hotwordsClearAll').disabled)
})

test('a conflict at save time returns the updated list for review without discarding input', async t => {
  const { posts, dialog, button, click, input, act, pending } = await editor(t)
  await click('hotwordsClearAll')
  const conflict = { error: 'changed', catalog: { hotwords: 'Updated' } }
  await act(async () => pending.resolve(Response.json(conflict, { status: 409 })))
  assert.ok(dialog().textContent.includes(labels.zh.hotwordsChanged))
  assert.ok(button('hotwordsClearAll').disabled)
  await click('cancel')
  assert.equal(input().value, draft)
  assert.equal(dialog().querySelector('[role=listitem]').textContent, 'Updated')
  assert.equal(posts.length, 1)
})
