import * as React from 'react'
import {
  KnobsPanel,
  KnobRow,
  KNOBS_DANGER_CLASS,
  KNOBS_INPUT_GROUP_CLASS,
  KNOBS_PREVIEW_CLASS,
  KNOBS_RESET_BUTTON_CLASS,
} from '@miorin/dsh-plugin-knobs-ui'
import { labels } from './labels.js'

const ns = 'dsh-qwen3-asr'
const bundle = '@miorin/dsh-qwen3-asr'
const slot = 'plugins.bundle.config'
const hints = {
  'qwen3-asr-0.6b-gguf': 'recommended', 'qwen3-asr-0.6b-8bit': 'recommended', 'qwen3-asr-0.6b-onnx': 'recommended',
  'qwen3-asr-0.6b-q4-gguf': 'fastLight', 'qwen3-asr-0.6b-4bit': 'light',
  'qwen3-asr-1.7b-gguf': 'large', 'qwen3-asr-1.7b': 'large', 'qwen3-asr-1.7b-onnx': 'large',
  'qwen3-asr-1.7b-q4-gguf': 'largeLight', 'qwen3-asr-1.7b-4bit': 'largeLight',
  'qwen3-asr-formal-0.6b': 'formal',
}
const IDLE_PRESETS = [60000, 300000, 900000, 0]
const MAX_HOTWORDS = 32
const SOFT_HOTWORDS_WARN = 16
const MAX_HOTWORD_LENGTH = 64
const HOTWORD_SEP = /[,\uff0c\u3001;\uff1b\r\n]+/
const HOTWORD_SEP_TEST = /[,\uff0c\u3001;\uff1b\r\n]/

function extractHotwordTerms(raw) {
  if (typeof raw !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw)) {
    return { ok: false, reason: 'invalid' }
  }
  const seen = new Set()
  const terms = []
  for (const part of raw.split(HOTWORD_SEP)) {
    const term = part.trim().replace(/[ \t]+/g, ' ')
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    if (term.length > MAX_HOTWORD_LENGTH) return { ok: false, reason: 'invalid' }
    seen.add(key)
    terms.push(term)
  }
  return { ok: true, terms }
}

function parseHotwordTerms(raw) {
  const parsed = extractHotwordTerms(raw)
  if (!parsed.ok) return parsed
  return parsed.terms.length > MAX_HOTWORDS ? { ok: false, reason: 'limit' } : parsed
}

function mergeHotwordTerms(existingTerms, rawAddition) {
  const parsed = extractHotwordTerms(rawAddition)
  if (!parsed.ok) return parsed
  const merged = [...existingTerms]
  const seen = new Set(existingTerms.map(term => term.toLowerCase()))
  for (const term of parsed.terms) {
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(term)
  }
  if (merged.length > MAX_HOTWORDS) return { ok: false, reason: 'limit' }
  return { ok: true, terms: merged, added: merged.length - existingTerms.length }
}

function pasteHotwords(event) {
  // Single-line inputs strip line breaks before onChange can see them.
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !/[\r\n]/.test(text)) return
  event.preventDefault()
  const input = event.currentTarget
  input.setRangeText(text.replace(/[\r\n]+/g, ', '), input.selectionStart, input.selectionEnd, 'end')
  // setRangeText doesn't fire input. Let React track the edit like ordinary typing.
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

function formatTitle(name) {
  return name
    .replace(' (transcribe.cpp, ', ' · ')
    .replace(' (MLX, ', ' · ')
    .replace(' (ONNX, CPU, ', ' · CPU · ')
    .replace(', experimental', '')
    .replace(')', '')
}
const styles = `
.q3-models .knobs-head,.q3-models .knobs-control{flex-wrap:wrap}
[data-dsh-aggregate-member] .q3-models .knobs-heading{display:none}
.q3-models .q3-summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.q3-models .q3-status{margin:4px 0;overflow-wrap:anywhere}
.q3-models .q3-tool{width:28px;padding:0}
.q3-models .q3-path{overflow-wrap:anywhere;user-select:text}
.q3-models .q3-hotwords-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.q3-models .q3-hotwords-input{width:11.5rem;max-width:100%;min-width:0;box-sizing:border-box}
.q3-models .q3-hotwords-preview{margin-top:4px;overflow-wrap:anywhere}
.q3-models progress{display:block;max-width:100%;width:240px;height:6px;margin-top:4px;accent-color:var(--dsw-alias-brand-primary)}
.q3-remove-modal[role=dialog]{max-height:100%}
.q3-remove-modal .q3-remove-content{min-height:0;overflow:auto;overflow-wrap:anywhere}
.q3-remove-modal .q3-confirm{--dsw-alias-button-primary-fill:var(--dsw-alias-state-error-primary);--dsw-alias-button-primary-hover:color-mix(in srgb,var(--dsw-alias-state-error-primary) 90%,var(--dsw-alias-label-primary))}
.q3-hotwords-modal[role=dialog]{width:min(480px,100%);max-height:100%}
.q3-hotwords-modal .q3-hotwords-content{display:grid;gap:10px;min-height:0;overflow:auto;overflow-wrap:anywhere}
.q3-hotwords-modal .q3-hotwords-bar{display:flex;align-items:center;gap:8px}
.q3-hotwords-modal .q3-hotwords-modal-input{flex:1 1 auto;min-width:0}
.q3-hotwords-modal .q3-hotwords-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.q3-hotwords-modal .q3-hotwords-warn{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-label-secondary))}
.q3-remove-modal .q3-hotwords-alert,.q3-hotwords-modal .q3-hotwords-alert{margin:0;color:var(--dsw-alias-state-error-primary)}
.q3-hotwords-modal .q3-hotwords-empty{margin:4px 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.q3-hotwords-modal .q3-hotwords-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px;max-height:min(38dvh,280px);overflow:auto;padding:2px 0}
.q3-hotwords-modal .q3-chip{box-sizing:border-box;display:inline-flex;align-items:center;gap:2px;min-height:28px;max-width:100%;padding:2px 4px 2px 10px;border-radius:var(--dsw-radius-sm,8px);box-shadow:inset 0 0 0 var(--dsh-hairline-width,0.5px) var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:18px}
.q3-hotwords-modal .q3-chip[data-match]{box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent)}
.q3-hotwords-modal .q3-chip-text{min-width:0;overflow-wrap:anywhere}
.q3-hotwords-modal .q3-chip-remove{width:20px;min-width:20px;height:20px;min-height:20px;padding:0;border-radius:4px;color:var(--dsw-alias-label-secondary)}
.q3-hotwords-modal .q3-clear-all{margin-inline-end:auto;color:var(--dsw-alias-state-error-primary);--dsh-button-outline-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,transparent)}
@media (hover:hover){.q3-hotwords-modal .q3-clear-all:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}}
@media (pointer:coarse){.q3-models .q3-hotwords-input input,.q3-hotwords-modal .q3-hotwords-modal-input input{font-size:16px}}
`

function size(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)} MB`
  return n ? `${Math.ceil(n / 1000)} KB` : '0 MB'
}

function panel(ui) {
  const { createElement: h, useState, useEffect, useRef } = React
  const { Button, Input, Modal, SegmentedControl, StateDot, Tag, Tooltip, IconRefreshOutlineRegular, IconDownloadOutlineRegular, IconTrashOutlineRegular, IconPlusOutlineRegular, IconCloseOutlineRegular } = ui
  function Models({ t }) {
    const [list, setList] = useState()
    const [failed, setFailed] = useState()
    const [readFailures, setReadFailures] = useState(0)
    const [pending, setPending] = useState()
    const [confirm, setConfirm] = useState()
    const [quickAdd, setQuickAdd] = useState('')
    const [hotwordsDialog, setHotwordsDialog] = useState()
    const [modalInput, setModalInput] = useState('')
    const [savingHotwords, setSavingHotwords] = useState(false)
    const [savingIdle, setSavingIdle] = useState(false)
    const current = useRef()
    const hasList = useRef(false)
    const hotwordsController = useRef()
    const idleController = useRef()
    const checkingSelection = useRef()
    const refresh = async body => {
      // A scheduled progress read may race a click. Never interrupt a mutation.
      if (current.current?.writing) return
      current.current?.controller.abort()
      const controller = new AbortController()
      current.current = { controller, writing: !!body }
      if (body) {
        setFailed(undefined)
        setReadFailures(0)
        setConfirm(undefined)
        setPending(body)
      }
      try {
        const transport = globalThis.__DSH_TRANSPORT__
        const requestModels = (url, init) => (
          transport && typeof transport.fetch === 'function'
            ? transport.fetch('/api/qwen3-asr/models', init)
            : globalThis.fetch(url, init)
        )
        const url = new URL('api/qwen3-asr/models', document.baseURI)
        // A switch can queue behind a 180 s transcription and a 120 s warmup.
        // The host continues after a transport timeout. Recheck without resubmitting.
        const switching = body?.action === 'select'
        const timeout = AbortSignal.timeout(switching ? 330000 : body ? 150000 : 15000)
        const response = await requestModels(url, {
          ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
          cache: 'no-store', signal: AbortSignal.any([controller.signal, timeout]),
        }).catch(error => {
          if (!switching || controller.signal.aborted) throw error
          checkingSelection.current = body.id
          return requestModels(url, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
        })
        const data = await response.json()
        if (controller.signal.aborted) return
        if (response.ok && Array.isArray(data.models)) {
          hasList.current = true
          setFailed(undefined)
          setReadFailures(0)
          setList(prev => prev && !body ? { ...data, ...(hotwordsController.current ? { hotwords: prev.hotwords } : {}), ...(idleController.current ? { idleTimeoutMs: prev.idleTimeoutMs } : {}) } : data)
          if (checkingSelection.current && !data.busy) {
            if (!data.models.some(item => item.active && item.id === checkingSelection.current)) setFailed('changed')
            checkingSelection.current = undefined
          }
        } else {
          if (!body) throw new Error('Model catalog unavailable')
          if (data.catalog) {
            hasList.current = true
            setList(data.catalog)
          }
          const reason = ['busy', 'protected', 'changed'].includes(data.error) ? data.error : data.error === 'prepare' ? 'unprepared' : 'failed'
          setFailed(reason)
        }
      } catch {
        if (controller.signal.aborted) return
        if (!body && hasList.current) setReadFailures(count => count + 1)
        else setFailed(body ? 'failed' : 'unavailable')
      } finally {
        if (!controller.signal.aborted) {
          current.current = undefined
          setPending(undefined)
        }
      }
    }
    const saveProfile = async (body, ref, setSaving, applyValue, onSuccess, onFailure = reason => setFailed(reason)) => {
      // Cancel an older read-only snapshot so it cannot overwrite the saved field.
      if (current.current && !current.current.writing) {
        current.current.controller.abort()
        current.current = undefined
      }
      ref.current?.abort()
      const controller = new AbortController()
      ref.current = controller
      setSaving(true)
      setFailed(undefined)
      try {
        const transport = globalThis.__DSH_TRANSPORT__
        const url = new URL('api/qwen3-asr/models', document.baseURI)
        const init = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        }
        const response = await (transport && typeof transport.fetch === 'function'
          ? transport.fetch('/api/qwen3-asr/models', init)
          : globalThis.fetch(url, init))
        const data = await response.json()
        if (controller.signal.aborted) return
        if (response.ok && Array.isArray(data.models)) {
          hasList.current = true
          setFailed(undefined)
          setReadFailures(0)
          setList(prev => prev ? applyValue(prev, data) : data)
          onSuccess?.()
        } else {
          onFailure(data.error === 'busy' ? 'busy' : 'failed', data)
        }
      } catch {
        if (controller.signal.aborted) return
        onFailure('failed')
      } finally {
        if (!controller.signal.aborted) {
          ref.current = undefined
          setSaving(false)
        }
      }
    }
    const saveHotwords = (value, { onSuccess, onFailure, confirmHotwords } = {}) => saveProfile(
      { action: 'hotwords', hotwords: value, confirmHotwords },
      hotwordsController,
      setSavingHotwords,
      (prev, data) => ({ ...prev, hotwords: data.hotwords }),
      onSuccess,
      onFailure,
    )
    const saveIdleTimeout = ms => {
      if (!Number.isInteger(ms) || ms < 0) return
      return saveProfile(
        { action: 'idle', idleTimeoutMs: ms },
        idleController,
        setSavingIdle,
        (prev, data) => ({ ...prev, idleTimeoutMs: data.idleTimeoutMs }),
      )
    }
    useEffect(() => {
      void refresh()
      return () => {
        current.current?.controller.abort()
        hotwordsController.current?.abort()
        idleController.current?.abort()
      }
    }, [])
    useEffect(() => {
      const onVisibility = () => {
        if (document.visibilityState === 'visible' && !current.current?.writing) void refresh()
      }
      document.addEventListener('visibilitychange', onVisibility)
      return () => document.removeEventListener('visibilitychange', onVisibility)
    }, [])
    useEffect(() => {
      if (!list || pending || !(list.idleTimeoutMs > 0) || !list.models.some(m => m.phase === 'ready')) return
      const delay = list.idleTimeoutMs + 500
      if (delay > 2_147_483_647) return
      const timer = setTimeout(() => void refresh(), delay)
      return () => clearTimeout(timer)
    }, [list, pending])
    useEffect(() => {
      if (!list || pending || readFailures > 3) return
      const watching = list.busy || list.models.some(m => ['checking', 'waking', 'loading', 'cancelling'].includes(m.phase))
      if (!watching) return
      // Retry only catalog reads. Never repeat a write after a transport failure.
      const timer = setTimeout(() => void refresh(), 550 * 2 ** readFailures)
      return () => clearTimeout(timer)
    }, [list, pending, readFailures])
    const busy = !!pending || !!list?.busy
    const button = (key, onClick, options) => h(Button, {
      variant: 'outline', size: 'sm', disabled: busy, onClick, ...options,
    }, t(key))
    const tool = (key, Icon, onClick, options) => !Icon
      ? button(key, onClick, { ...options, className: key === 'remove' ? KNOBS_DANGER_CLASS : undefined })
      : h(Tooltip, { label: t(key), side: 'top', portal: true },
      h(Button, { variant: 'ghost', size: 'sm', className: 'q3-tool', 'aria-label': t(key),
        disabled: busy, onClick, icon: h(Icon, { size: 16, 'aria-hidden': true }), ...options }))
    const protectedCache = item => item.complete && !item.removable && !item.external && !(item.active && list.using)
    function row(item) {
      const { id, phase, active, complete, installed, bytes } = item
      const action = name => () => void refresh({ action: name, id })
      const usable = complete && ['standby', 'ready', 'waking'].includes(phase)
      const checking = ['checking', 'waking', 'loading', 'cancelling', 'removing'].includes(phase) || item.preparing || pending?.id === id
      const cancelling = phase === 'cancelling' || pending?.action === 'cancel' && pending.id === id
      const hint = hints[id]
      const title = formatTitle(item.name)
      const measured = phase === 'downloading' && item.total && item.completed < item.total
      const progress = measured ? Math.min(.999, item.completed / item.total) : undefined
      const status = phase === 'removing' || pending?.action === 'remove' && pending.id === id ? t('removing')
        : cancelling ? t('cancelling')
        : measured ? `${Math.floor(progress * 100)}% · ${size(item.completed)}`
        : checking ? t(phase === 'loading' || phase === 'waking' || pending?.action === 'select' ? 'loading' : 'preparing')
        : phase === 'failed' ? t('failed') : phase === 'cancelled' ? t('cancelled')
        : usable ? t(phase === 'ready' ? 'ready' : 'standby') : complete ? t('unprepared')
        : installed ? t('partial', { size: size(installed) }) : t('missing')
      const retained = installed && !complete && (phase === 'cancelled' || phase === 'failed')
      const details = [size(bytes), status, retained && t('partial', { size: size(installed) }),
        item.external && t('external'), protectedCache(item) && t('runtimeProtected'),
        hint && t(hint)].filter(Boolean)
      const state = checking ? 'ongoing' : phase === 'failed' ? 'error' : usable ? 'done' : installed ? 'warning' : 'idle'
      const indicator = h(React.Fragment, null, h(StateDot, { state }), active && h(Tag, {
        tone: list.using && usable ? 'success' : 'info',
      }, t(list.using && usable ? 'using' : 'active')))
      const main = item.preparing
        ? button(phase === 'downloading' ? 'stop' : 'cancel', action('cancel'), { disabled: !!pending || cancelling })
        : !usable ? button(complete ? 'prepare' : 'download', action('prepare'), {
            disabled: busy || checking, icon: !complete && IconDownloadOutlineRegular ? h(IconDownloadOutlineRegular, { size: 16, 'aria-hidden': true }) : undefined,
          })
        : !active ? button(list.using ? 'select' : 'choose', action('select'))
        : !list.using ? button('use', action('use'), { variant: 'primary' }) : null
      const remove = !checking && item.removable && tool('remove', IconTrashOutlineRegular,
        () => setConfirm({ id, installed, title, location: item.location }), { variant: 'outline', className: `q3-tool ${KNOBS_DANGER_CLASS}`, 'aria-label': `${t('remove')} ${title}` })
      return h(KnobRow, {
        key: id, role: 'group', 'aria-label': title, 'data-qwen-model': id,
        title, indicator, description: details.join(' · '),
        extraCopy: checking ? h('progress', { 'aria-label': status, value: progress, max: 1 })
          : installed > 0 && item.location && h('div', { className: `q3-path ${KNOBS_PREVIEW_CLASS}` }, item.location),
        feedback: phase === 'failed' && item.message ? { tone: 'alert', text: item.message } : undefined,
        control: main || remove ? h(React.Fragment, null, remove, main) : undefined,
      })
    }
    const close = () => setConfirm(undefined)
    const removable = confirm && list.models.some(m => m.id === confirm.id && m.installed === confirm.installed && m.location === confirm.location && m.removable)
    const unsupported = list?.backend === 'unsupported'
    const hasEngines = Array.isArray(list?.backends) && list.backends.length > 1
    const tipKey = list?.backend === 'gguf'
      ? list.accelerator === 'metal' ? 'ggufMetalTip' : list.accelerator === 'vulkan' ? 'ggufVulkanTip' : 'ggufCpuTip'
      : list?.backend === 'onnx' ? 'cpuTip' : 'tip'
    const runtimeLine = list && !unsupported ? `${t(tipKey)} · ${t(`runtime_${list.runtime}`)}` : undefined
    const summaryLine = (text, role) => h('p', { className: `q3-status ${KNOBS_PREVIEW_CLASS}`, role }, text)
    // Keep the recommended small model first without moving rows as selections change.
    const rank = item => hints[item.id] === 'recommended' ? 2 : hints[item.id] === 'fastLight' ? 1 : 0
    const rows = list?.models.slice().sort((a, b) => rank(b) - rank(a))
    const storedSize = list?.storedBytes ?? list?.models.reduce((sum, model) => sum + model.installed, 0)
    const savedTerms = parseHotwordTerms(list?.hotwords ?? '').terms ?? []
    const hotwordFeedback = (raw, check) => {
      if (!check.ok) return { tone: 'alert', text: t(check.reason === 'limit' ? 'hotwordsLimit' : 'hotwordsInvalid') }
      if (HOTWORD_SEP_TEST.test(raw)) return { tone: 'status', text: t('hotwordsPending', { count: check.added }) }
    }
    const quickCheck = mergeHotwordTerms(savedTerms, quickAdd)
    const quickFeedback = hotwordFeedback(quickAdd, quickCheck)
    const commitQuickAdd = () => {
      if (savingHotwords || !quickAdd.trim() || !quickCheck.ok) return
      if (quickCheck.added === 0) setQuickAdd('')
      else void saveHotwords(quickCheck.terms.join(', '), { onSuccess: () => setQuickAdd('') })
    }
    const editHotwords = () => setHotwordsDialog({ step: 'edit' })
    const closeHotwords = () => setHotwordsDialog(undefined)
    const openHotwordsModal = () => {
      if (quickAdd.trim() && !modalInput) {
        setModalInput(quickAdd)
        setQuickAdd('')
      }
      editHotwords()
    }
    const hotwordsRow = list && !unsupported && h(KnobRow, {
      key: 'hotwords',
      wrap: 'wide',
      align: 'start',
      title: t('hotwords'),
      titleFor: 'q3-hotwords-add',
      indicator: savedTerms.length > 0
        ? h(Tag, { tone: savedTerms.length > SOFT_HOTWORDS_WARN ? 'warning' : 'info' }, `${savedTerms.length} / ${MAX_HOTWORDS}`)
        : undefined,
      description: t('hotwordsHint'),
      descriptionId: 'q3-hotwords-hint',
      extraCopy: savedTerms.length > 0
        ? h('div', { className: `q3-hotwords-preview ${KNOBS_PREVIEW_CLASS}` },
            savedTerms.length <= 6
              ? savedTerms.join(' · ')
              : t('hotwordsMore', { items: savedTerms.slice(0, 5).join(' · '), count: savedTerms.length }))
        : undefined,
      feedback: quickFeedback && { id: 'q3-hotwords-feedback', ...quickFeedback },
      control: h('div', { className: 'q3-hotwords-controls' },
        h('div', { className: KNOBS_INPUT_GROUP_CLASS },
          h(Input, {
            type: 'text',
            id: 'q3-hotwords-add',
            className: 'q3-hotwords-input',
            value: quickAdd,
            placeholder: t('hotwordsAddPlaceholder'),
            spellCheck: false,
            autoComplete: 'off',
            autoCapitalize: 'off',
            disabled: savingHotwords,
            'aria-describedby': quickFeedback ? 'q3-hotwords-hint q3-hotwords-feedback' : 'q3-hotwords-hint',
            'aria-invalid': !quickCheck.ok || undefined,
            onChange: e => setQuickAdd(e.currentTarget.value),
            onPaste: pasteHotwords,
            onKeyDown: e => {
              if (e.key === 'Enter' && !e.nativeEvent?.isComposing) {
                e.preventDefault()
                commitQuickAdd()
              }
            },
          }),
          h(Button, {
            variant: 'outline',
            size: 'sm',
            className: KNOBS_RESET_BUTTON_CLASS,
            icon: IconPlusOutlineRegular ? h(IconPlusOutlineRegular, { size: 14, 'aria-hidden': true }) : undefined,
            title: t('hotwordsAdd'),
            'aria-label': t('hotwordsAdd'),
            disabled: savingHotwords || !quickAdd.trim() || !quickCheck.ok,
            onClick: commitQuickAdd,
          }, IconPlusOutlineRegular ? undefined : '+'),
        ),
        h(Button, { variant: 'outline', size: 'sm', disabled: savingHotwords, onClick: openHotwordsModal }, t('hotwordsAll')),
      ),
    })
    const modalCheck = mergeHotwordTerms(savedTerms, modalInput)
    const modalFeedback = hotwordFeedback(modalInput, modalCheck)
    const commitModalAdd = () => {
      if (savingHotwords || !modalInput.trim() || !modalCheck.ok) return
      if (modalCheck.added === 0) setModalInput('')
      else void saveHotwords(modalCheck.terms.join(', '), { onSuccess: () => setModalInput('') })
    }
    const removeTerm = target => {
      const next = savedTerms.filter(item => item !== target)
      void saveHotwords(next.join(', '))
    }
    const needle = modalInput.trim() && !HOTWORD_SEP_TEST.test(modalInput) ? modalInput.trim().toLowerCase() : ''
    const hotwordsModal = hotwordsDialog?.step === 'edit' && list && !unsupported && h(Modal, {
      open: true,
      title: t('hotwordsModalTitle'),
      closeLabel: t('done'),
      onClose: closeHotwords,
      className: 'q3-hotwords-modal',
      contentClassName: 'q3-hotwords-content',
      footer: h(React.Fragment, null,
        h(Button, {
          variant: 'outline',
          className: 'q3-clear-all',
          disabled: savingHotwords || savedTerms.length === 0,
          onClick: () => setHotwordsDialog({ step: 'clear', hotwords: list.hotwords }),
        }, t('hotwordsClearAll')),
        h(Button, { variant: 'outline', onClick: closeHotwords }, t('done'))),
    },
      h('div', { className: 'q3-hotwords-bar' },
        h(Input, {
          type: 'text',
          id: 'q3-hotwords-modal-input',
          'data-modal-autofocus': true,
          className: 'q3-hotwords-modal-input',
          value: modalInput,
          placeholder: t('hotwordsModalPlaceholder'),
          spellCheck: false,
          autoComplete: 'off',
          autoCapitalize: 'off',
          disabled: savingHotwords,
          'aria-describedby': 'q3-hotwords-modal-note',
          'aria-invalid': !modalCheck.ok || undefined,
          onChange: e => setModalInput(e.currentTarget.value),
          onPaste: pasteHotwords,
          onKeyDown: e => {
            if (e.key === 'Enter' && !e.nativeEvent?.isComposing) {
              e.preventDefault()
              commitModalAdd()
            }
          },
        }),
        h(Button, {
          variant: 'primary',
          size: 'sm',
          disabled: savingHotwords || !modalInput.trim() || !modalCheck.ok,
          onClick: commitModalAdd,
        }, t('hotwordsAdd')),
      ),
      h('div', { id: 'q3-hotwords-modal-note' },
        modalFeedback && h('p', {
          role: modalFeedback.tone,
          className: modalCheck.ok ? 'q3-hotwords-note' : 'q3-hotwords-note q3-hotwords-alert',
        }, modalFeedback.text),
        modalCheck.ok && (savedTerms.length > SOFT_HOTWORDS_WARN
          ? h('p', { role: 'status', className: 'q3-hotwords-note q3-hotwords-warn' },
              t('hotwordsDilution', { count: savedTerms.length }))
          : h('p', { role: 'status', className: 'q3-hotwords-note' },
              t('hotwordsCapacity', { count: savedTerms.length })))),
      savedTerms.length === 0
        ? h('p', { className: 'q3-hotwords-empty' }, t('hotwordsEmpty'))
        : h('div', { className: 'q3-hotwords-chips', role: 'list' },
            savedTerms.map(term => h('span', {
              key: term.toLowerCase(),
              role: 'listitem',
              className: 'q3-chip',
              ...(needle && term.toLowerCase().includes(needle) ? { 'data-match': '' } : {}),
            },
              h('span', { className: 'q3-chip-text' }, term),
              h(Button, {
                variant: 'ghost',
                size: 'sm',
                className: 'q3-chip-remove',
                title: `${t('remove')} ${term}`,
                'aria-label': `${t('remove')} ${term}`,
                disabled: savingHotwords,
                icon: IconCloseOutlineRegular ? h(IconCloseOutlineRegular, { size: 12, 'aria-hidden': true }) : undefined,
                onClick: () => removeTerm(term),
              }, IconCloseOutlineRegular ? undefined : '×'),
            ))),
    )
    const confirming = hotwordsDialog?.step === 'clear'
    const changed = hotwordsDialog?.step === 'changed'
    // A background refresh can replace the entire list without changing its count.
    if (confirming && list.hotwords !== hotwordsDialog.hotwords) setHotwordsDialog({ step: 'changed' })
    const cancelClear = () => {
      if (!hotwordsController.current) editHotwords()
    }
    const clearHotwords = () => {
      if (!confirming || hotwordsController.current) return
      setHotwordsDialog({ ...hotwordsDialog, error: undefined })
      void saveHotwords('', {
        confirmHotwords: hotwordsDialog.hotwords,
        onSuccess: editHotwords,
        onFailure: (error, data) => {
          if (data?.error === 'changed') {
            if (data.catalog) setList(prev => ({ ...prev, hotwords: data.catalog.hotwords }))
            else void refresh()
            setHotwordsDialog({ step: 'changed' })
          } else setHotwordsDialog({ ...hotwordsDialog, error })
        },
      })
    }
    const clearModal = (confirming || changed) && h(Modal, {
      open: true, tone: 'warning', title: t('hotwordsClearAll'), closeLabel: t('cancel'), onClose: cancelClear,
      className: 'q3-remove-modal', contentClassName: 'q3-remove-content',
      description: changed ? t('hotwordsChanged') : t('hotwordsClearQuestion', { count: savedTerms.length }),
      footer: h(React.Fragment, null,
        h(Button, { variant: 'outline', 'data-modal-autofocus': true, disabled: savingHotwords, onClick: cancelClear }, t('cancel')),
        h(Button, { variant: 'primary', className: 'q3-confirm', disabled: savingHotwords || changed,
          onClick: clearHotwords }, t('hotwordsClearAll'))),
    }, savingHotwords ? h('progress', { 'aria-label': t('hotwordsClearAll') })
      : hotwordsDialog.error && h('p', { role: 'alert', className: 'q3-hotwords-alert' }, t(hotwordsDialog.error)))
    const idleTimeoutMs = typeof list?.idleTimeoutMs === 'number' ? list.idleTimeoutMs : 300000
    const idleOptions = [
      ...(!IDLE_PRESETS.includes(idleTimeoutMs)
        ? [{ value: String(idleTimeoutMs), label: `${Math.max(1, Math.round(idleTimeoutMs / 1000))}s` }]
        : []),
      { value: '60000', label: t('idle1m') },
      { value: '300000', label: t('idle5m') },
      { value: '900000', label: t('idle15m') },
      { value: '0', label: t('idleOff') },
    ]
    const idleRow = list && !unsupported && h(KnobRow, {
      key: 'idle',
      wrap: 'wide',
      title: t('idleUnload'),
      description: t('idleUnloadHint'),
      control: h(SegmentedControl, {
        id: 'q3-idle',
        label: t('idleUnload'),
        value: String(idleTimeoutMs),
        disabled: savingIdle,
        options: idleOptions,
        onChange: val => void saveIdleTimeout(Number(val)),
      }),
    })
    const engineRow = hasEngines && h(KnobRow, {
      key: 'engine',
      title: t('engine'),
      description: runtimeLine,
      control: h(SegmentedControl, {
        id: 'q3-engine',
        label: t('engine'),
        value: list.backend,
        disabled: busy,
        options: list.backends.map(b => ({ value: b, label: b === 'gguf' ? 'transcribe.cpp' : b.toUpperCase() })),
        onChange: backend => void refresh({ action: 'backend', backend }),
      }),
    })
    const summary = h('div', { className: `q3-summary ${KNOBS_PREVIEW_CLASS}` },
      list && !unsupported && t('stored', { size: size(storedSize) }),
      tool('refresh', IconRefreshOutlineRegular, () => void refresh(), { disabled: !!pending }))
    return h(KnobsPanel, { scope: ns, className: 'q3-models', role: 'region', 'aria-label': t('title'),
      heading: t('title'), headingAction: summary, keepHeadingInAggregate: true, styles },
      unsupported && summaryLine(t('unsupported')),
      list && !unsupported && !hasEngines && summaryLine(runtimeLine, 'status'),
      list && !unsupported && !list.using && summaryLine(t('other')),
      readFailures > 0 ? summaryLine(t('stale'), 'alert') : failed && summaryLine(t(failed), 'alert'),
      !list && !failed && h('progress', { 'aria-label': t('loading') }),
      engineRow,
      list?.activeModel && summaryLine(t('activeOther', { name: formatTitle(list.activeModel.name) }), 'status'),
      rows?.map(row),
      list?.using && list.models.some(m => m.active && m.complete && !m.external && !m.location?.startsWith('runtimeDirectory/')) &&
        summaryLine(t('switchFirst')),
      hotwordsRow,
      idleRow,
      hotwordsModal,
      clearModal,
      confirm && h(Modal, {
        open: true, tone: 'warning', title: t('confirm'), closeLabel: t('cancel'), onClose: close,
        className: 'q3-remove-modal', contentClassName: 'q3-remove-content',
        description: removable ? [t('question', { name: confirm.title, size: size(confirm.installed) }),
          t('sharedWarning'), confirm.location].filter(Boolean).join(' ') : t('changed'),
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', 'data-modal-autofocus': true, onClick: close }, t('cancel')),
          h(Button, { variant: 'primary', className: 'q3-confirm', disabled: busy || !removable,
            onClick: () => void refresh({ action: 'remove', id: confirm.id, confirmBytes: confirm.installed }) }, t('remove'))),
      }))
  }
  return props => props.view === 'page' ? h(Models, props) : null
}

export function apply(ctx) {
  // Resolve from the Web shell at activation. If a future host removes the
  // module, keep voice input available and report the problem on the page.
  let ui
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch { /* unavailable on this host */ }
  const available = names => names.every(name => ui?.[name])
  ctx.inject(['slots', 'locale'], function registerModelSettings(ctx) {
    ctx.effect(() => ctx.locale.register(ns, labels))
    const components = ['Button', 'Input', 'Modal', 'SegmentedControl', 'Tag', 'StateDot', 'Tooltip']
    const view = available(components) ? panel(ui) : undefined
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: bundle, locale: ns },
      view ?? (props => props.view === 'page' ? React.createElement('p', { role: 'alert' }, props.t('incompatible')) : null)))
  })
}
