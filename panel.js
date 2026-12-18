import { registerDraft } from './draft.js'
import { labels } from './labels.js'

const ns = 'dsh-qwen3-asr'
const bundle = '@miorin/dsh-qwen3-asr'
const slot = 'plugins.bundle.config'
const styles = `
.q3-models{container-type:inline-size;min-width:0;color:var(--dsw-alias-label-primary);font-size:13.5px;line-height:20px;overflow-wrap:anywhere}
.q3-models .q3-head,.q3-row,.q3-actions{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px 12px}
.q3-models .q3-head{font-size:14px;font-weight:500;gap:4px 12px}
[data-dsh-aggregate-member] .q3-models .q3-title{display:none}
.q3-models .q3-note,.q3-models .q3-error{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-weight:400;font-variant-numeric:tabular-nums}
.q3-models .q3-error,.q3-models .q3-danger{color:var(--dsw-alias-state-error-primary)}
.q3-row{padding:12px 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}
.q3-row:last-child{border:none;padding-bottom:4px}
.q3-model-copy{min-width:0;flex:1 1 205px}
.q3-actions{justify-content:flex-start;gap:8px;max-width:100%}
.q3-models button{background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 11px;cursor:pointer;color:inherit;font:inherit;font-size:13px;line-height:18px;max-width:100%}
@media(hover:hover){.q3-models button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}}
.q3-models :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.q3-models button:disabled{opacity:.45;cursor:default}
.q3-models button.q3-flat{border-color:transparent;padding:5px 6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.q3-models button.q3-primary,.q3-models .q3-active{color:var(--dsw-alias-brand-primary)}
.q3-models .q3-active{font-size:12px;margin-inline-start:8px}
.q3-models button.q3-danger{color:var(--dsw-alias-state-error-primary)}
.q3-models progress{display:block;max-width:100%;width:240px;height:6px;margin-top:6px;accent-color:var(--dsw-alias-brand-primary)}
.q3-models .q3-switch{appearance:none;cursor:pointer;width:34px;height:20px;border-radius:12px;margin:0;background:var(--dsw-alias-state-idle-primary);padding:3px}
.q3-models .q3-switch:checked{background:var(--dsw-alias-brand-primary)}
.q3-models .q3-switch::after{content:'';display:block;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base)}
.q3-models .q3-switch:checked::after{margin-inline-start:14px}
.q3-models .q3-switch:disabled{opacity:.45;cursor:default}
.q3-models label{cursor:pointer}
@container(max-width:440px){.q3-models .q3-row:not(label){align-items:flex-start;flex-direction:column;gap:6px}.q3-row:not(label) .q3-model-copy{flex-basis:auto}.q3-row .q3-actions:empty{display:none}}
`

function size(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)} MB`
  return n ? `${Math.ceil(n / 1000)} KB` : '0 MB'
}

function panel(React) {
  const { createElement: h, useState, useEffect, useRef } = React
  function Models({ t }) {
    const [list, setList] = useState()
    const [failed, setFailed] = useState()
    const [pending, setPending] = useState()
    const [confirm, setConfirm] = useState()
    const current = useRef()
    const refresh = async body => {
      current.current?.abort()
      const controller = new AbortController()
      current.current = controller
      setFailed(undefined)
      if (body) {
        setConfirm(undefined)
        setPending(body)
      }
      try {
        const response = await fetch(new URL('api/qwen3-asr/models', document.baseURI), {
          ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]),
        })
        const data = await response.json()
        if (controller.signal.aborted) return
        if (response.ok && Array.isArray(data.models)) setList(data)
        else {
          if (data.catalog) setList(data.catalog)
          setFailed(['busy', 'protected', 'changed'].includes(data.error) ? data.error : data.error === 'prepare' ? 'unprepared' : 'failed')
        }
      } catch {
        if (!controller.signal.aborted) setFailed(body ? 'failed' : 'unavailable')
      } finally {
        if (!controller.signal.aborted) setPending(undefined)
      }
    }
    useEffect(() => {
      void refresh()
      return () => current.current?.abort()
    }, [])
    useEffect(() => {
      if (!list || pending || failed) return
      const watching = list.busy || list.models.some(m => ['checking', 'waking', 'loading', 'cancelling'].includes(m.phase))
      if (!watching) return
      const timer = setTimeout(() => void refresh(), 550)
      return () => clearTimeout(timer)
    }, [list, pending, failed])
    const busy = !!pending || !!list?.busy
    const button = (key, onClick, kind = '', disabled = busy, options) => h('button', {
      type: 'button', className: kind && `q3-${kind}`, disabled, onClick, ...options,
    }, t(key))
    function row(item) {
      const { id, phase, active, complete, installed, bytes } = item
      const action = name => () => void refresh({ action: name, id })
      const usable = complete && ['standby', 'ready', 'waking'].includes(phase)
      const checking = ['checking', 'waking', 'loading', 'cancelling', 'removing'].includes(phase) || item.preparing || pending?.id === id
      const asking = confirm?.id === id && confirm.installed === installed && item.removable
      const cancelRemoval = () => setConfirm(undefined)
      const cancelling = phase === 'cancelling' || pending?.action === 'cancel' && pending.id === id
      const hint = ({ 'qwen3-asr-0.6b-8bit': 'recommended', 'qwen3-asr-0.6b-4bit': 'light', 'qwen3-asr-formal-0.6b': 'formal' })[id]
      const title = item.name.replace(' (MLX, ', ' · ').replace(', experimental', '').replace(')', '')
      const measured = phase === 'downloading' && item.total && item.completed < item.total
      const progress = measured ? Math.min(.999, (installed + item.completed) / bytes) : undefined
      const status = phase === 'removing' || pending?.action === 'remove' && pending.id === id ? t('removing')
        : cancelling ? t('cancelling')
        : measured ? `${Math.floor(progress * 100)}% · ${size(installed + item.completed)}`
        : checking ? t(phase === 'loading' || phase === 'waking' || pending?.action === 'select' ? 'loading' : 'preparing')
        : phase === 'failed' ? t('failed') : phase === 'cancelled' ? t('cancelled')
        : usable ? t(phase === 'ready' ? 'ready' : 'standby') : complete ? t('unprepared')
        : installed ? t('partial', { size: size(installed) }) : t('missing')
      const details = [size(bytes), status, item.external && t('external'), hint && t(hint)].filter(Boolean)
      return h('div', { className: 'q3-row', key: id, role: 'group', 'aria-label': title, 'data-qwen-model': id },
        h('div', { className: 'q3-model-copy' },
          h('div', null, title, active && h('span', { className: 'q3-active' }, t(list.using && usable ? 'using' : 'active'))),
          h('div', { className: 'q3-note' }, details.join(' · ')),
          checking && h('progress', { 'aria-label': status, value: progress, max: 1 }),
          phase === 'failed' && item.message && h('div', { className: 'q3-error' }, item.message),
          asking && h('div', { role: 'alert', className: 'q3-error' }, t('question', { name: title, size: size(installed) }))),
        h('div', { className: 'q3-actions', onKeyDown: event => {
          if (asking && event.key === 'Escape') {
            event.stopPropagation()
            cancelRemoval()
          }
        } }, asking
          ? h(React.Fragment, null, button('cancel', cancelRemoval, '', false, { autoFocus: true }),
              button('confirm', () => void refresh({ action: 'remove', id, confirmBytes: confirm.installed }), 'danger'))
          : item.preparing ? button(phase === 'downloading' ? 'stop' : 'cancel', action('cancel'), '', !!pending || cancelling)
          : h(React.Fragment, null,
              item.removable && button('remove', () => setConfirm(item), 'flat'),
              !usable ? button(complete ? 'prepare' : 'download', action('prepare'), '', busy || checking)
                : !active ? button(list.using ? 'select' : 'choose', action('select'), 'primary')
                : !list.using ? button('use', action('use'), 'primary') : null)))
    }
    return h('section', { className: 'q3-models', 'aria-label': t('title') },
      h('style', null, styles),
      h('div', { className: 'q3-head' }, h('span', { className: 'q3-title' }, t('title')),
        h('div', { className: 'q3-actions q3-note' },
          list && t('stored', { size: size(list.models.reduce((sum, model) => sum + model.installed, 0)) }),
          button('refresh', () => { setConfirm(undefined); void refresh() }, 'flat', !!pending))),
      h('div', { className: 'q3-note' }, t('tip')),
      list && !list.using && h('div', { className: 'q3-note', role: 'status' }, t('other')),
      failed && h('div', { className: 'q3-error', role: 'alert' }, t(failed)),
      !list && !failed && h('progress', { 'aria-label': t('loading') }),
      list && list.models.map(row),
      list?.using && list.models.some(m => m.active && m.complete && !m.external) && h('div', { className: 'q3-note' }, t('switchFirst')),
      list && h('label', { className: 'q3-row' },
        h('div', { className: 'q3-model-copy' }, t('cleanup'), h('div', { className: 'q3-note' }, t('detail'))),
        h('input', { type: 'checkbox', role: 'switch', className: 'q3-switch', checked: list.cleanup, disabled: busy,
          onChange: e => void refresh({ action: 'cleanup', enabled: e.target.checked }) })))
  }
  return props => props.view === 'page' ? h(Models, props) : null
}

window.__ModuleLoader__.load({
  id: bundle,
  factory(require) {
    const React = require('react')
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, labels))
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: bundle, locale: ns }, panel(React)))
        registerDraft(ctx, React)
      },
    }
  },
})
