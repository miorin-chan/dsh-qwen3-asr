// Shared by the Host and the optional draft review. No recording, model or session state.
const protectedDraft = /[\r\n\uFFFC`“”‘’「」『』《》"'<>@#$\\/{}\[\]|=&]|\b(?:git|npm|pnpm|sudo|rm|curl|python3?|bash|node|ssh|sh|zsh|chmod|docker|kubectl)\b|--\w|命令|代码|逐字|原样|照抄|引用|口令|变量名|拼写/iu

export function canReviewTranscript(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 4096 && !protectedDraft.test(text)
}

/** Only delete a hesitation or a short, repeated opening with words still to come. */
export function cleanTranscript(text) {
  if (!canReviewTranscript(text)) return text
  // Leave corrections, denials, conditions and numeric instructions intact, even in mixed speech.
  if (/[不没别勿未无禁否等若才除只需须]|如果|确认|说错|改成|改到|应该是|(?:周|星期)[一二三四五六日天]|[零〇一二三四五六七八九十]{2}|\p{N}|\b(?:no|not|never|unless|until|if|wait)\b/iu.test(text)) return text
  return text.replace(/(^|[。！？!?；;] *)([^。！？!?；;]+)/gu, (_, boundary, sentence) => {
    const body = sentence.replace(/^(?:呃+[，,、 ]+)+(?=[\p{Script=Han}A-Za-z])/u, '')
    return boundary + body.replace(/^(我想|我先|我觉得|我打算|帮我|请帮我|我们先|我希望)(?:[，,、 ]*\1)+(?=[\p{Script=Han}A-Za-z])/u, '$1')
  })
}
