import { cleanTranscript, canReviewTranscript } from './cleanup.js'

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
  zh: ['原稿', '应用后'], en: ['Original', 'After editing'], ja: ['元の文', '変更後'], de: ['Original', 'Nach der Änderung'],
  fr: ['Original', 'Après modification'], es: ['Original', 'Resultado'], pt: ['Original', 'Resultado'], ru: ['Исходный текст', 'Результат'],
}
for (const [lang, [before, after]] of Object.entries(previewLabels)) Object.assign(draftLabels[lang], { before, after })

const artTerms = /幅|画布|画笔|绘图|绘制|美术|作者|作品|构图|图层|画家|画作|插画|水彩|素描|临摹|涂鸦|艺术|绘画(?:课|工具|软件|风格|板|技|教程|创作|功能|模式)|\b(?:drawing|painting|canvas)\b/iu
const sessionTerms = /聊天|对话|会话|侧边栏|消息|输入框|上下文|历史记录|草稿|\bsessions?(?:id)?\b/iu

/** Select just a topic from the loaded navigation previews of this session. Never read tool output. */
export function recentTopic(chat) {
  const prompts = chat.navigation?.items().slice(-3).map(item => item.prompt.slice(0, 240)).join('\n') ?? ''
  if (artTerms.test(prompts) || prompts.includes('绘画')) return 'art'
  return sessionTerms.test(prompts) ? 'chat' : ''
}

function repairOpening(text) {
  // Only two established patterns. Preserve the full final clause, especially its conditions.
  if ((text.match(/不对|说错了|应该是/gu) ?? []).length !== 1) return text
  return text
    .replace(/^(改到|改成|定在|安排在|把)?(?:周|星期)[一二三四五六日天][，, ]+(?:不对|说错了)[，, ]+(改到|改成|定在|安排在)?(?=(?:周|星期)[一二三四五六日天])/u,
      (_, first, last) => last ?? first ?? '')
    .replace(/^先(提交|删除|发送|发布|推送|执行)[，, ]+(?:不对|说错了)[，, ]+(?=(?:先)?(?:别|不要)\1(?:[，, 。！？!?]|$))/u, '')
}

/** Return independent, user-selectable suggestions. Context alone never selects a homophone. */
export function draftSuggestions(text, topic = '') {
  if (!canReviewTranscript(text)) return []
  const choices = []
  if (cleanTranscript(text) !== text) choices.push('cleanup')
  if (repairOpening(text) !== text) choices.push('repair')
  if (text.includes('绘画') && text.indexOf('绘画') === text.lastIndexOf('绘画') && !artTerms.test(text) && topic !== 'art') {
    if (sessionTerms.test(text)) choices.push('session')
    else if (topic === 'chat' && /标题|列表|置顶|归档|重命名|恢复|关闭|删除|新建|上一段|上一次/u.test(text)) choices.push('recent')
  }
  return choices
}

export function reviseDraft(text, choices) {
  if (!canReviewTranscript(text)) return text
  if (choices.includes('cleanup')) text = cleanTranscript(text)
  if (choices.includes('repair')) text = repairOpening(text)
  if (choices.includes('session') || choices.includes('recent')) text = text.replace('绘画', '会话')
  return text
}

/** insertText is one native undo step. The editor also checks this revision at write time. */
export function replaceDraft(actions, state, result) {
  if (state.phase !== 'plain' || state.occurrences.length || !result.trim() || result === state.draft) return false
  if (!canReviewTranscript(state.draft) || actions.captureInsertion().draftRev !== state.draftRev) return false
  return actions.insertText(result, { start: 0, end: state.draft.length, draftRev: state.draftRev })
}

const draftCss = `
.q3-review-link,.q3-review button{font:inherit;cursor:pointer;color:var(--dsw-alias-label-secondary);background:none;border:0;padding:0}
.q3-review-link{font-size:12px;line-height:20px;white-space:nowrap}
@media(hover:hover){.q3-review-link:hover,.q3-review button:hover{color:var(--dsw-alias-brand-primary)}}
.q3-review-link:focus-visible,.q3-review :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.q3-review{box-sizing:border-box;width:min(440px,94vw);max-height:76dvh;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:20px;font-size:14px;line-height:1.5;overflow:auto;overflow-wrap:anywhere;margin:auto;white-space:normal;text-align:start}
.q3-review::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent)}
.q3-review p{margin:4px 0 12px;white-space:pre-wrap;max-height:19dvh;overflow:auto}
.q3-review small{display:block;margin-top:12px;color:var(--dsw-alias-label-secondary)}
.q3-review label{display:flex;align-items:baseline;gap:8px;cursor:pointer;padding:4px 0;font-size:13px;color:var(--dsw-alias-label-secondary)}
.q3-review input{accent-color:var(--dsw-alias-brand-primary)}
.q3-review footer{margin-top:14px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.q3-review button{padding:6px 12px;border-radius:8px}
.q3-review button:last-child{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
.q3-review button:disabled{opacity:.45;cursor:default}
`

export function registerDraft(ctx, React) {
  const { createElement: h, useEffect, useState, useRef } = React
  const name = 'conversation.composer.dock'
  function Preview({ review, apply, cancel, trigger, t }) {
    const dialog = useRef(null)
    const [included, setIncluded] = useState(() => review.choices.filter(choice => choice !== 'repair'))
    const [failed, setFailed] = useState(false)
    const result = reviseDraft(review.draft, included)
    useEffect(() => {
      const node = dialog.current
      node.showModal()
      return () => {
        node.close()
        trigger.current?.focus({ preventScroll: true })
      }
    }, [trigger])
    return h('dialog', { className: 'q3-review', 'aria-label': t('review'), ref: dialog, onCancel: cancel },
      h('strong', null, t('review')),
      h('small', null, t('before')),
      h('p', null, review.draft),
      review.choices.map(choice => h('label', { key: choice },
        h('input', { type: 'checkbox', checked: included.includes(choice), onChange: () => {
          setIncluded(list => list.includes(choice) ? list.filter(item => item !== choice) : [...list, choice])
        } }), t(choice), choice === 'session' || choice === 'recent' ? '绘画 → 会话' : null)),
      h('small', null, t('after')),
      h('p', { 'aria-live': 'polite' }, result),
      failed && h('div', { role: 'alert' }, t('stale')),
      h('footer', null,
        h('button', { type: 'button', onClick: cancel }, t('cancel')),
        h('button', { type: 'button', disabled: failed || result === review.draft,
          onClick: () => { if (!apply(result)) setFailed(true) } }, t('apply'))))
  }

  function Draft({ useInput, useChat, inputActions, t }) {
    const state = useInput(value => value)
    const { draft, draftRev } = state
    const topic = useChat(chat => draft.includes('绘画') ? recentTopic(chat) : '')
    const [review, setReview] = useState()
    const [undo, setUndo] = useState()
    const trigger = useRef(null)
    const eligible = state.phase === 'plain' && !state.occurrences.length && !!draft
    const restore = eligible && undo && undo.rev === draftRev && undo.after === draft
    const open = eligible && review && review.rev === draftRev && review.draft === draft && review.topic === topic
    useEffect(() => {
      if (review && !open) setReview(undefined)
      if (undo && !restore) setUndo(undefined)
    }, [review, undo, open, restore])
    if (!eligible) return null
    const choices = draftSuggestions(draft, topic)
    if (!restore && !choices.length) return null
    const onClick = () => {
      if (!restore) return setReview({ draft, rev: draftRev, choices, topic })
      if (replaceDraft(inputActions, state, undo.before)) setUndo(undefined)
    }
    const apply = result => {
      if (!replaceDraft(inputActions, state, result)) return false
      setUndo({ before: draft, after: result, rev: inputActions.captureInsertion().draftRev })
      setReview(undefined)
      return true
    }
    return h(React.Fragment, null,
      h('style', null, draftCss),
      h('button', { className: 'q3-review-link', ref: trigger, type: 'button', onClick }, t(restore ? 'undo' : 'review')),
      open && h(Preview, { review, apply, cancel: () => setReview(undefined), trigger, t }))
  }
  ctx.effect(() => ctx.locale.register(draftNamespace, draftLabels))
  ctx.slots.inject(name, () => ctx.slots.register({ name, id: draftNamespace, order: 25, locale: draftNamespace },
    props => h(Draft, { ...props, key: props.sessionId })))
}
