// Shared by the Host and the optional draft review. No recording, model or session state.
const protectedDraft = /[\r\n\uFFFC`“”‘’「」『』《》"'<>@#$\\/{}\[\]|=&]|\b(?:git|npm|pnpm|sudo|rm|curl|python3?|bash|node|ssh|sh|zsh|chmod|docker|kubectl)\b|--\w|命令|代码|逐字|原样|照抄|引用|口令|变量名|拼写/iu

export function canReviewTranscript(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 4096 && !protectedDraft.test(text)
}

// A date or a denial makes collapsing repeated words risky. It does not make a
// separate hesitation in that sentence (or another sentence) part of the command.
const preserveOpening = /[不没别勿未无禁否等若才除只需须]|如果|确认|说错|改成|改到|应该是|(?:周|星期)[一二三四五六日天]|[零〇一二三四五六七八九十]{2}|\p{N}|\b(?:no|not|never|unless|until|if|wait)\b/iu
const pause = /(^|[，,、\t ]+)((?:呃+|嗯)(?:[，,、\t ]+(?:呃+|嗯))*)[，,、\t ]+(?=[\p{Script=Han}A-Za-z0-9])/gu
const mention = /^(?:这个字|这个词|这两个字|这样的词|这种词|怎么写|怎么读|是什么意思|是(?:个|一种)?语气词)/u
const reply = /^(?:好的?|对的?|是的?|没错|没问题|可以|行|我同意|同意|明白了?|知道了|收到)(?:[，,、 ]|$)/u

function removePause(match, separator, sounds, offset, sentence) {
  const before = sentence.slice(0, offset)
  const after = sentence.slice(offset + match.length)
  // Don't turn a standalone response into silence or erase the word being discussed.
  if (/^[呃嗯，,、\t ]+$/u.test(after) || mention.test(after)) return match
  if (sounds.includes('嗯') && reply.test(after)) return match
  // A pause can split a phrase. Otherwise retain one clause boundary, including
  // the space in mixed-language dictation.
  if (/(?:[把将给在和的要想请]|帮我|我们)$/u.test(before) && /^\p{Script=Han}/u.test(after)) return ''
  if (before.endsWith('了') && /^(所有|全部|这些|那些)/u.test(after)) return ''
  return separator
}

export function cleanTranscript(text) {
  if (!canReviewTranscript(text)) return text
  return text.replace(/[^。！？!?；;]+/gu, sentence => {
    const body = sentence.replace(pause, removePause)
    if (preserveOpening.test(body)) return body
    return body.replace(/^(\s*)(我想|我先|我觉得|我打算|帮我|请帮我|我们先|我希望)(?:[，,、 ]*\2)+(?=[\p{Script=Han}A-Za-z])/u, '$1$2')
  })
}
