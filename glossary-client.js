import { compileTerms } from './glossary.js'

const channelName = 'dsh-qwen3-asr-glossary'
const listeners = new Set()

function notifyGlossary() {
  refreshGlossary()
  // Only invalidate caches. No dictionary or draft content leaves this tab.
  try {
    const channel = new BroadcastChannel(channelName)
    channel.postMessage('reload')
    channel.close()
  } catch { /* focus and apply both revalidate without BroadcastChannel */ }
}

export function refreshGlossary() {
  for (const listener of listeners) listener()
}

export async function glossaryRequest(body, signal) {
  const timeout = AbortSignal.timeout(body.action === 'update' ? 25000 : 8000)
  const response = await fetch(new URL('api/qwen3-asr/glossary', document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    const code = response.status === 403 ? 'denied' : error.error ?? 'unavailable'
    throw Object.assign(new Error(code), { code })
  }
  const result = await response.json()
  if (['save', 'base', 'update'].includes(body.action)) notifyGlossary()
  return result
}

export function sessionWorkspace(catalog, sessionId) {
  return catalog?.items?.find(item => item.sessionIds?.includes(sessionId))?.workspaceId ?? null
}

// The workspace projection only signals when to refresh. The Host derives the
// effective terms from membership and must agree with any known client scope.
export function useGlossary(React, sessionId, useWorkspaces) {
  const workspaceId = useWorkspaces(state => sessionWorkspace(state, sessionId))
  const [current, set] = React.useState()
  React.useEffect(() => {
    if (!sessionId) return
    let request, channel
    const refresh = async () => {
      request?.abort()
      const controller = request = new AbortController()
      try {
        const result = await glossaryRequest({ action: 'resolve', sessionId }, controller.signal)
        if (controller.signal.aborted) return
        if (workspaceId && result.workspaceId !== workspaceId) { set(undefined); return }
        const { version, rules } = result
        set(prev => prev?.version === version && prev.sessionId === sessionId && prev.projection === workspaceId ? prev
          : { sessionId, workspaceId: result.workspaceId, projection: workspaceId, version, index: compileTerms(rules) })
      } catch {
        if (!controller.signal.aborted) set(undefined)
      }
    }
    listeners.add(refresh)
    window.addEventListener('focus', refresh)
    try {
      channel = new BroadcastChannel(channelName)
      channel.onmessage = refresh
    } catch { /* optional */ }
    void refresh()
    return () => {
      listeners.delete(refresh)
      window.removeEventListener('focus', refresh)
      channel?.close()
      request?.abort()
    }
  }, [sessionId, workspaceId])
  return current?.sessionId === sessionId && current?.projection === workspaceId ? current : undefined
}

export async function verifyGlossary(scope, request = glossaryRequest) {
  const { sessionId, workspaceId, version } = scope
  const result = await request({ action: 'check', sessionId, workspaceId, version })
  if (result.version !== version || result.workspaceId !== workspaceId) throw new Error('changed')
}
