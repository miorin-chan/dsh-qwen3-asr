import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestContext, installDomEnvironment, loadClientBundle } from '@miorin/dsh-plugin-test-kit'
import { labels } from '../labels.js'

const words = 'DSH, Qwen'
const draft = 'Qwen Code, Codex'

async function editor(t) {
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
  const input = () => dialog().querySelector('input')
  const button = key => {
    const buttons = [...(dialog() ?? container).querySelectorAll('button')]
    const match = buttons.find(b => b.textContent === labels.zh[key])
    assert.ok(match, `Missing ${key} among ${buttons.map(b => b.textContent)}`)
    return match
  }
  const click = key => roots.act(async () => button(key).click())
  await click('hotwordsAll')
  await roots.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input(), draft)
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(input().value, draft)
  await click('hotwordsClearAll')
  return { posts, dialog, button, click, input, catalog, pending, act: roots.act }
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
