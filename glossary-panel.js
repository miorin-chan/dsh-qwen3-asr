import * as React from 'react'
import { KnobRow, KnobsPanel, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { TERM_LENGTH, TERM_LIMIT, TERM_WORDS, cycleKeys, termKey, validateTerms } from './glossary.js'
import { glossaryRequest } from './glossary-client.js'

const styles = `
.q3-gloss[role=dialog]{width:min(620px,100%);max-height:100%}
.q3-gloss-edit[role=dialog]{width:min(440px,100%);max-height:100%}
.q3-gloss-body{min-height:0;overflow:auto;overflow-wrap:anywhere}
.q3-gloss .knobs-control,.q3-gloss-bar,.q3-gloss-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.q3-gloss-actions{justify-content:flex-end}
.q3-gloss .knobs-control button:not([role=switch]),.q3-gloss-bar button{max-width:100%;min-height:28px;height:auto}
.q3-gloss-edit .q3-gloss-actions button{max-width:100%;min-height:36px;height:auto}
.q3-gloss-bar{padding:10px 0;justify-content:space-between}
.q3-gloss-bar .q3-gloss-search{flex:1 1 150px;min-width:0}
.q3-gloss .q3-gloss-scope{max-width:100%;min-width:0}
.q3-gloss-scope span{max-width:240px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.q3-gloss-option,.q3-gloss-option small{display:block;white-space:normal;overflow-wrap:anywhere}
.q3-gloss-option small{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.q3-gloss-rows{max-height:min(40dvh,360px);overflow:auto;overflow-wrap:anywhere;padding:2px 4px;margin:0 -4px}
.q3-gloss-rows .knobs-title,.q3-gloss-rows .knobs-desc{white-space:pre-wrap}
.q3-gloss-edit form,.q3-gloss-edit label{display:grid;min-width:0;gap:6px;font-size:13.5px;line-height:20px}
.q3-gloss-edit form{gap:14px}
.q3-gloss-edit label>span:has(input[aria-invalid=true]){border-color:var(--dsw-alias-state-error-primary)}
.q3-gloss-edit input:read-only{color:var(--dsw-alias-label-secondary)}
.q3-gloss-edit small,.q3-gloss-feedback{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.q3-gloss-feedback{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0}
.q3-gloss-feedback[role=alert]{color:var(--dsw-alias-state-error-primary)}
.q3-gloss-feedback progress{width:120px;max-width:100%;accent-color:var(--dsw-alias-brand-primary)}
.q3-gloss-edit .q3-gloss-remove{--dsw-alias-button-primary-fill:var(--dsw-alias-state-error-primary);--dsw-alias-button-primary-hover:color-mix(in srgb,var(--dsw-alias-state-error-primary) 90%,var(--dsw-alias-label-primary))}
`

// Show each input once, with its inherited value beside any local change.
export function glossaryRows({ rules, inherited }) {
  const rows = new Map(rules.map(own => [termKey(own.from), { own }]))
  for (const source of ['global', 'base']) {
    for (const parent of inherited) {
      if (parent.source !== source) continue
      const key = termKey(parent.from)
      rows.set(key, { ...rows.get(key), parent })
    }
  }
  const cycles = cycleKeys(Array.from(rows.values(), row => row.own ?? row.parent))
  for (const key of cycles) rows.get(key).inactive = true
  return rows
}

export function glossaryPage(rows, query, page) {
  const size = 25, needle = termKey(query)
  const match = rule => rule?.to && termKey(rule.to).includes(needle)
  const matches = [...rows].filter(([key, { own, parent }]) => key.includes(needle) || match(own) || match(parent))
  const count = matches.length, last = Math.max(0, Math.ceil(count / size) - 1)
  const index = Math.min(page, last), start = index * size
  return { items: matches.slice(start, start + size), index, start, last, count }
}

// Only replace the explicit edit target. Adding a second local key must fail validation.
export function changeGlossaryRule(rules, key, entry) {
  const rest = rules.filter(rule => termKey(rule.from) !== key)
  if (!entry) return validateTerms(rest)
  const { from, to } = entry
  return validateTerms([{ from: from.trim() || to, to }, ...rest])
}

const errors = {
  invalid: 'glossInvalid', duplicate: 'glossDuplicate', limit: 'glossLimit', cycle: 'glossCycle',
  changed: 'glossChanged', denied: 'glossDenied', update: 'glossUpdateFailed',
}

export function createGlossaryPanel(ui) {
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useId } = React
  const { Button, Modal, Menu, IconChevronDownOutlineRegular, Input, Switch, Tag } = ui

  function Manager({ t, close }) {
    const [catalog, setCatalog] = useState()
    const [scope, setScope] = useState(null)
    const [menu, setMenu] = useState(false)
    const [query, setQuery] = useState('')
    const [page, setPage] = useState(0)
    const [edit, setEdit] = useState()
    const [pending, setPending] = useState('list')
    const [error, setError] = useState()
    const [notice, setNotice] = useState()
    const current = useRef()
    const formId = useId()
    const data = catalog?.workspaceId === scope ? catalog : undefined
    const rows = useMemo(() => data && glossaryRows(data), [data])
    const result = useMemo(() => rows && glossaryPage(rows, query, page), [rows, query, page])
    const writing = !!pending && pending !== 'list'
    const reload = error && (!data || ['changed', 'denied', 'unavailable'].includes(error))
    const locked = !!pending || !!reload

    async function request(body) {
      // A new scope can supersede a read, never a write. Ignore even late successful reads.
      if (current.current?.writing) return
      current.current?.controller.abort()
      const controller = new AbortController()
      current.current = { controller, writing: body.action !== 'list' }
      setPending(body.action)
      setScope(body.workspaceId)
      setError(undefined)
      setNotice(undefined)
      try {
        const next = await glossaryRequest(body, controller.signal)
        if (controller.signal.aborted) return
        if (next.workspaceId !== body.workspaceId) throw new Error()
        setCatalog(next)
        setPage(0)
        if (body.action === 'update') {
          const same = next.base.name === data.base.name && next.base.updatedAt === data.base.updatedAt
          setNotice(same ? 'glossCurrent' : 'glossUpdated')
        } else if (body.action !== 'list') setNotice('glossSaved')
        // A conflict reload keeps typed text, but requires a fresh confirmation against the new row.
        if (body.action !== 'list' || edit?.remove) setEdit(undefined)
        if (body.action === 'save' && edit && !edit.remove) setQuery('')
      } catch (failure) {
        if (!controller.signal.aborted) setError(Object.hasOwn(errors, failure?.code) ? failure.code : 'unavailable')
      } finally {
        if (!controller.signal.aborted) {
          current.current = undefined
          setPending(undefined)
        }
      }
    }
    const load = workspaceId => void request({ action: 'list', workspaceId })
    useEffect(() => {
      load(null)
      return () => current.current?.controller.abort()
    }, [])

    function save(key, entry) {
      if (locked) return
      try {
        const rules = changeGlossaryRule(data.rules, key, entry)
        void request({ action: 'save', workspaceId: scope, version: data.version, rules })
      } catch (failure) {
        setError(failure.code ?? 'invalid')
      }
    }
    const button = (key, onClick, options) => h(Button, {
      variant: 'outline', size: 'sm', disabled: locked, onClick, ...options,
    }, t(key))
    const begin = value => {
      setEdit(value)
      setNotice(undefined)
      if (!reload) setError(undefined)
    }
    const source = rule => t(rule.source === 'base' ? 'glossBase' : 'glossGlobal')
    const display = ({ from, to }) => to === from ? from : `${from} → ${to ?? t('glossDisabled')}`
    const workspace = catalog?.workspaces.find(item => item.id === scope)
    const scopeName = scope === null ? t('glossGlobal') : workspace?.title || workspace?.path || scope
    const scopeLabel = workspace ? `${scopeName} · ${workspace.path}` : scopeName
    const feedback = error ? h('div', { id: `${formId}-error`, role: 'alert', className: 'q3-gloss-feedback' },
      t(errors[error] ?? 'glossUnavailable', { length: TERM_LENGTH, words: TERM_WORDS, limit: TERM_LIMIT }),
      reload && button('glossReload', () => load(scope), { disabled: false }))
      : pending || notice ? h('div', { role: 'status', className: 'q3-gloss-feedback' },
          pending && h('progress', { 'aria-hidden': true }),
          t(pending === 'update' ? 'glossUpdating' : writing ? 'glossSaving' : pending ? 'loading' : notice)) : null

    function scopeRow() {
      const items = [{ id: '', label: t('glossGlobal') }, ...catalog.workspaces.map(({ id, title, path }) => ({
        id, label: h('span', { className: 'q3-gloss-option' }, title, h('small', null, path)),
      }))]
      return h(KnobRow, {
        title: t('glossScope'), description: workspace?.path ?? t('glossPriority'),
        control: h(Menu, {
          items, open: menu, portal: true, autoFocus: true, align: 'end', selectedId: scope ?? '',
          onClose: () => setMenu(false), onSelect: id => {
            setMenu(false)
            if (id !== (scope ?? '')) load(id || null)
          },
          anchor: h(Button, { size: 'sm', variant: 'outline', disabled: writing, className: 'q3-gloss-scope',
            'aria-label': `${t('glossScope')} · ${scopeLabel}`, 'aria-haspopup': 'menu', 'aria-expanded': menu,
            onClick: () => setMenu(!menu) }, h('span', null, scopeName), h(IconChevronDownOutlineRegular, { size: 12, 'aria-hidden': true })),
        }),
      })
    }

    function baseRow({ base, version }) {
      const change = enabled => void request({ action: 'base', workspaceId: null, version, enabled })
      const details = [base.name, t('glossCount', { count: base.count }),
        base.updatedAt && t('glossDate', { date: base.updatedAt.slice(0, 10) })]
      return h(KnobRow, {
        title: t('glossBase'), description: details.filter(Boolean).join(' · '),
        onTitleClick: locked ? undefined : () => change(!base.enabled),
        control: h(Fragment, null,
          button('glossUpdate', () => void request({ action: 'update', workspaceId: null, version })),
          h(Switch, { label: t('glossBase'), checked: base.enabled, onChange: change, disabled: locked })),
      })
    }

    function row([key, { own, parent, inactive }]) {
      const rule = own ?? parent, { from, to } = rule
      const modify = () => begin({ key, from: !parent && from === to ? '' : from, to: to ?? parent?.to ?? from })
      const label = own ? t(scope === null ? 'glossGlobal' : 'glossWorkspace') : source(parent)
      return h(KnobRow, {
        key, title: display(rule), role: 'group', 'aria-label': `${display(rule)} · ${label}`,
        indicator: h(Tag, { tone: own ? 'info' : 'neutral' }, label),
        description: own && parent ? `${source(parent)} · ${display(parent)}` : undefined,
        feedback: inactive ? { tone: 'alert', text: t('glossInactive') } : undefined,
        control: h(Fragment, null,
          button(own && to !== null ? 'glossEdit' : 'glossOverride', modify),
          own ? button(parent ? 'glossRestore' : 'remove', () => begin({ key, remove: true }),
            { className: parent ? undefined : KNOBS_DANGER_CLASS })
            : to !== null && button('glossDisable', () => save(key, { from, to: null }))),
      })
    }

    function entries({ items, count, start, index, last }) {
      return h(Fragment, null,
        h('div', { className: 'q3-gloss-bar' },
          h(Input, { className: 'q3-gloss-search', value: query, 'aria-label': t('glossSearch'), placeholder: t('glossSearch'),
            onChange: event => { setQuery(event.target.value); setPage(0) } }),
          button('glossAdd', () => begin({ from: '', to: '' }), { variant: 'primary' })),
        count > 0 && h('div', { key: `${index}-${query}`, className: 'q3-gloss-rows', role: 'region',
          tabIndex: 0, 'aria-label': t('glossTitle') }, items.map(row)),
        h('div', { className: `q3-gloss-bar ${KNOBS_PREVIEW_CLASS}` },
          h('span', { role: 'status' }, count ? `${start + 1}–${start + items.length} / ${count}`
            : t(query.trim() ? 'glossNoMatch' : 'glossEmpty')),
          last > 0 && h('div', { className: 'q3-gloss-actions' },
            button('glossPrev', () => setPage(index - 1), { disabled: !index }),
            button('glossNext', () => setPage(index + 1), { disabled: index === last }))))
    }

    function editor() {
      const { own, parent } = rows.get(edit.key) ?? {}
      const before = own ?? parent
      const overriding = !!parent && !own
      const cancel = () => { if (!writing) begin(undefined) }
      const action = edit.remove ? parent ? 'glossRestore' : 'remove' : 'glossSave'
      const title = edit.remove ? action : !before ? 'glossAdd' : own && own.to !== null ? 'glossEdit' : 'glossOverride'
      const field = (key, label, options) => h('label', null, t(label), h(Input, {
        value: edit[key], disabled: !!pending, spellCheck: false, autoComplete: 'off', ...options,
        'aria-invalid': error === 'invalid' || error === 'duplicate' && key === (edit.from.trim() ? 'from' : 'to'),
        'aria-describedby': error ? `${formId}-error` : undefined,
        onChange: event => { setEdit({ ...edit, [key]: event.target.value }); if (!reload) setError(undefined) },
      }))
      return h(Modal, {
        open: true, title: t(title), onClose: cancel, closeLabel: t('cancel'), description: scopeLabel,
        className: 'q3-gloss-edit', contentClassName: 'q3-gloss-body', tone: edit.remove ? 'warning' : undefined,
        footer: h('div', { className: 'q3-gloss-actions' },
          h(Button, { variant: 'outline', 'data-modal-autofocus': edit.remove, disabled: writing, onClick: cancel }, t('cancel')),
          h(Button, { variant: 'primary', className: edit.remove ? 'q3-gloss-remove' : undefined,
            type: 'submit', form: formId, disabled: locked || !edit.remove && !edit.to.trim() }, t(action))),
      },
      h('form', { id: formId, onSubmit: event => {
        event.preventDefault()
        event.stopPropagation()
        save(edit.key, edit.remove ? null : edit)
      } },
        before && h('div', null, overriding ? `${source(parent)} · ${display(parent)}` : display(before)),
        edit.remove && parent && h('small', null, `${source(parent)} · ${display(parent)}`),
        !edit.remove && h(Fragment, null,
          field('to', 'glossSpelling', { required: true, 'data-modal-autofocus': ui.isMobileDevice?.() ? undefined : true }),
          field('from', 'glossAlias', { readOnly: !!parent }),
          !parent && h('small', null, t('glossAliasHint')))), feedback)
    }

    return h(Fragment, null,
      h(Modal, { open: true, title: t('glossTitle'), closeLabel: t('glossClose'),
        onClose: () => { if (!writing || pending === 'update') close() },
        className: 'q3-gloss', contentClassName: 'q3-gloss-body' },
      h(KnobsPanel, { scope: 'q3-gloss', styles },
        catalog && scopeRow(), data && scope === null && baseRow(data), !edit && feedback, result && entries(result))),
      edit && editor())
  }

  return function Glossary({ t }) {
    const [open, setOpen] = useState(false)
    return h(Fragment, null,
      h(KnobRow, { title: t('glossTitle'), description: t('glossTip'),
        control: h(Button, { variant: 'outline', size: 'sm', 'aria-haspopup': 'dialog', onClick: () => setOpen(true) }, t('glossManage')) }),
      open && h(Manager, { t, close: () => setOpen(false) }))
  }
}
