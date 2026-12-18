import { cleanHesitations, joinInitials, canReviewTranscript } from './cleanup.js'
import { applyCorrections, corrections, tidyPunctuation } from './corrections.js'

const draftNamespace = 'dsh-qwen3-asr-draft'
const draftLabels = {
  zh: { review: '整理口述', undo: '撤销整理', apply: '应用到草稿', cancel: '取消', cleanup: '去掉停顿和重复起头', repair: '只保留改口后的说法', session: '根据草稿', recent: '参考最近提问', stale: '草稿已变化，请重新检查。' },
  en: { review: 'Review dictation', undo: 'Undo cleanup', apply: 'Apply to draft', cancel: 'Cancel', cleanup: 'Remove hesitations and false starts', repair: 'Check correction', session: 'Draft context', recent: 'Recent prompts', stale: 'The draft changed. Review it again.' },
  ja: { review: '音声入力を整理', undo: '整理を取り消す', apply: '下書きに適用', cancel: 'キャンセル', cleanup: 'つなぎ言葉や重複を削除', repair: '言い直しを確認', session: '下書きの文脈', recent: '最近の質問', stale: '下書きが変更されました。もう一度確認してください。' },
  de: { review: 'Diktat prüfen', undo: 'Änderung zurücknehmen', apply: 'Übernehmen', cancel: 'Abbrechen', cleanup: 'Füllwörter und Wiederholungen entfernen', repair: 'Korrektur prüfen', session: 'Entwurf', recent: 'Letzte Fragen', stale: 'Der Entwurf hat sich geändert. Bitte erneut prüfen.' },
  es: { review: 'Revisar dictado', undo: 'Deshacer cambios', apply: 'Aplicar al borrador', cancel: 'Cancelar', cleanup: 'Quitar muletillas y repeticiones', repair: 'Verificar corrección', session: 'Borrador', recent: 'Preguntas recientes', stale: 'El borrador ha cambiado. Vuelve a revisarlo.' },
  fr: { review: 'Relire la dictée', undo: 'Annuler les corrections', apply: 'Appliquer au brouillon', cancel: 'Annuler', cleanup: 'Retirer les hésitations et répétitions', repair: 'Correction à vérifier', session: 'Brouillon', recent: 'Questions récentes', stale: 'Le brouillon a changé. Relisez-le.' },
  pt: { review: 'Revisar ditado', undo: 'Desfazer ajustes', apply: 'Aplicar ao rascunho', cancel: 'Cancelar', cleanup: 'Remover hesitações e repetições', repair: 'Verificar correção', session: 'Rascunho', recent: 'Perguntas recentes', stale: 'O rascunho mudou. Revise novamente.' },
  ru: { review: 'Проверить диктовку', undo: 'Отменить правку', apply: 'Применить', cancel: 'Отмена', cleanup: 'Убрать паузы и повторы', repair: 'Проверьте исправление', session: 'Черновик', recent: 'Недавние вопросы', stale: 'Черновик изменился. Проверьте его ещё раз.' },
}

const previewLabels = {
  zh: ['原稿', '应用后', '整理多余标点', '去掉缩写字母间的空格'],
  en: ['Original', 'After editing', 'Tidy extra punctuation', 'Join spaced initials'],
  ja: ['元の文', '変更後', '余分な句読点を整理', '略語の空白を削除'],
  de: ['Original', 'Nach der Änderung', 'Überflüssige Satzzeichen entfernen', 'Abkürzungen zusammenziehen'],
  fr: ['Original', 'Après modification', 'Retirer la ponctuation superflue', 'Regrouper les lettres des sigles'],
  es: ['Original', 'Resultado', 'Quitar puntuación sobrante', 'Unir las letras de las siglas'],
  pt: ['Original', 'Resultado', 'Remover pontuação em excesso', 'Juntar as letras das siglas'],
  ru: ['Исходный текст', 'Результат', 'Убрать лишние знаки препинания', 'Убрать пробелы в сокращениях'],
}
for (const [lang, [before, after, punctuation, initials]] of Object.entries(previewLabels)) {
  Object.assign(draftLabels[lang], { before, after, punctuation, initials })
}

const artTerms = /幅|画布|画笔|绘图|绘制|美术|作者|作品|构图|图层|画家|画作|插画|水彩|素描|临摹|涂鸦|艺术|绘画(?:课|工具|软件|风格|板|技|教程|创作|功能|模式)|\b(?:drawing|painting|canvas)\b/iu
const sessionTerms = /聊天|对话|会话|侧边栏|消息|输入框|上下文|历史记录|草稿|\bsessions?(?:id)?\b/iu

/** Select just a topic from the loaded navigation previews of this session. Never read tool output. */
export function recentTopic(chat) {
  const prompts = chat.navigation?.items().slice(-3).map(item => item.prompt.slice(0, 240)).join('\n') ?? ''
  if (artTerms.test(prompts) || prompts.includes('绘画')) return 'art'
  return sessionTerms.test(prompts) ? 'chat' : ''
}

const isRepair = choice => choice === 'repair' || choice.startsWith('repair:')

/** Return independent, user-selectable suggestions. Context alone never selects a homophone. */
export function draftSuggestions(text, topic = '') {
  if (!canReviewTranscript(text)) return []
  const choices = []
  const clean = cleanHesitations(text)
  if (clean !== text) choices.push('cleanup')
  if (joinInitials(clean) !== clean) choices.push('initials')
  if (tidyPunctuation(clean) !== clean) choices.push('punctuation')
  for (const fix of corrections(clean)) choices.push(fix.id)
  if (text.includes('绘画') && text.indexOf('绘画') === text.lastIndexOf('绘画') && !artTerms.test(text) && topic !== 'art') {
    if (sessionTerms.test(text)) choices.push('session')
    else if (topic === 'chat' && /标题|列表|置顶|归档|重命名|恢复|关闭|删除|新建|上一段|上一次/u.test(text)) choices.push('recent')
  }
  return choices
}

export function initialChoices(choices) {
  return choices.filter(choice => choice === 'cleanup' || choice === 'initials')
}

// Never transfer consent to a different replacement when toggling cleanup.
export function toggleSuggestion(draft, included, choice, checked) {
  const next = checked ? [...included, choice] : included.filter(item => item !== choice)
  if (choice !== 'cleanup') return next
  const plain = corrections(draft), clean = corrections(cleanHesitations(draft))
  return next.filter(id => !isRepair(id) || clean.some(a => a.id === id &&
    plain.some(b => b.id === id && a.from === b.from && a.to === b.to)))
}

export function reviseDraft(text, choices) {
  if (!canReviewTranscript(text)) return text
  if (choices.includes('cleanup')) text = cleanHesitations(text)
  if (choices.some(isRepair)) text = applyCorrections(text, choices)
  if (choices.includes('punctuation')) text = tidyPunctuation(text)
  if (choices.includes('session') || choices.includes('recent')) text = text.replace('绘画', '会话')
  // Joining letters can reveal a different correction. Leave it for the next review.
  if (choices.includes('initials')) text = joinInitials(text)
  return text
}

/** insertText is one native undo step. The editor also checks this revision at write time. */
export function replaceDraft(actions, state, result) {
  if (state.phase !== 'plain' || state.occurrences.length || state.attachmentIds?.length || !result.trim() || result === state.draft) return false
  if (!canReviewTranscript(state.draft) || actions.captureInsertion().draftRev !== state.draftRev) return false
  return actions.insertText(result, { start: 0, end: state.draft.length, draftRev: state.draftRev })
}

const draftCss = `
.q3-review[role=dialog]{width:min(480px,100%);max-height:100%}
.q3-review .q3-review-content{min-height:0;overflow:auto;overflow-wrap:anywhere}
.q3-review small{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.q3-review p{margin:4px 0 0;white-space:pre-wrap;max-height:19dvh;overflow:auto;font-size:14px;line-height:22px}
.q3-review .q3-choices{display:grid;gap:10px;margin:16px 0}
.q3-review [role=alert]{color:var(--dsw-alias-state-error-primary)}
`

export function registerDraft(ctx, React, ui) {
  const { createElement: h, useEffect, useId, useState } = React
  const { Button, Checkbox, Modal, IconEditOutlineRegular } = ui
  const name = 'conversation.composer.dock'
  function Preview({ review, apply, cancel, t }) {
    const [included, setIncluded] = useState(() => initialChoices(review.choices))
    const [failed, setFailed] = useState(false)
    const beforeId = useId()
    const afterId = useId()
    const base = included.includes('cleanup') ? cleanHesitations(review.draft) : review.draft
    const fixes = corrections(base)
    const result = reviseDraft(review.draft, included)
    function option(choice, index) {
      const fix = fixes.find(item => item.id === choice)
      if (isRepair(choice) && !fix) return null
      const label = fix ? `${t('repair')} · ${fix.from} → ${fix.to}`
        : choice === 'session' || choice === 'recent' ? `${t(choice)} · 绘画 → 会话` : t(choice)
      return h(Checkbox, {
        key: choice, modalAutofocus: index === 0, checked: included.includes(choice), label,
        onChange: next => setIncluded(list => toggleSuggestion(review.draft, list, choice, next)),
      })
    }
    return h(Modal, {
      open: true, title: t('review'), closeLabel: t('cancel'), onClose: cancel,
      className: 'q3-review', contentClassName: 'q3-review-content',
      footer: h(React.Fragment, null,
        h(Button, { variant: 'outline', onClick: cancel }, t('cancel')),
        h(Button, { variant: 'primary', disabled: failed || result === review.draft,
          onClick: () => { if (!apply(result)) setFailed(true) } }, t('apply'))),
    },
      h('style', null, draftCss),
      h('small', { id: beforeId }, t('before')),
      h('p', { tabIndex: 0, role: 'region', 'aria-labelledby': beforeId }, review.draft),
      h('div', { className: 'q3-choices' }, review.choices.map(option)),
      h('small', { id: afterId }, t('after')),
      h('p', { tabIndex: 0, role: 'region', 'aria-labelledby': afterId, 'aria-live': 'polite' }, result),
      failed && h('div', { role: 'alert' }, t('stale')))
  }

  function Draft({ useInput, useChat, inputActions, t }) {
    const state = useInput(value => value)
    const { draft, draftRev } = state
    const topic = useChat(chat => draft.includes('绘画') ? recentTopic(chat) : '')
    const [review, setReview] = useState()
    const [undo, setUndo] = useState()
    const eligible = state.phase === 'plain' && !state.occurrences.length && !state.attachmentIds?.length && !!draft
    const restore = eligible && undo && undo.rev === draftRev && undo.after === draft
    const open = eligible && review && review.rev === draftRev && review.draft === draft && review.topic === topic
    useEffect(() => {
      if (review && !open) setReview(undefined)
      if (undo && !restore) setUndo(undefined)
    }, [review, undo, open, restore])
    if (!eligible) return null
    const choices = draftSuggestions(draft, topic)
    if (!restore && !choices.length) return null
    const revert = () => {
      if (replaceDraft(inputActions, state, undo.before)) setUndo(undefined)
      else setUndo({ ...undo, failed: true })
    }
    const apply = result => {
      if (!replaceDraft(inputActions, state, result)) return false
      setUndo({ before: draft, after: result, rev: inputActions.captureInsertion().draftRev })
      setReview(undefined)
      return true
    }
    return h(React.Fragment, null,
      choices.length > 0 && h(Button, { size: 'sm', variant: 'ghost', 'aria-haspopup': 'dialog',
        onClick: () => setReview({ draft, rev: draftRev, choices, topic }),
        icon: h(IconEditOutlineRegular, { size: 14, 'aria-hidden': true }) }, t('review')),
      restore && h(Button, { size: 'sm', variant: 'ghost', onClick: revert }, t('undo')),
      restore && undo.failed && h('span', { role: 'alert' }, t('stale')),
      open && h(Preview, { review, apply, cancel: () => setReview(undefined), t }))
  }
  ctx.effect(() => ctx.locale.register(draftNamespace, draftLabels))
  ctx.slots.inject(name, () => ctx.slots.register({ name, id: draftNamespace, order: 25, locale: draftNamespace },
    props => h(Draft, { ...props, key: props.sessionId })))
}
