import { ignoreFailure, ignoreFailureSync } from '../../../shared/ignore-failure'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReplacementImpact } from '../../../shared/chapter-reopen'
import { globalEventBus } from '../../../shared/event-bus'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { ipc } from '../../../services/ipc-client'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

const seenKey = (projectId: string) => `pagekin:replacement-impact-seen:${projectId}`
const listeners = new Set<() => void>()
let seenVersion = 0

function readSeen(projectId: string): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(seenKey(projectId)) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function markSeen(projectId: string, finalizationId: string): void {
  ignoreFailureSync('replacement impact acknowledgement not saved', () => {
    localStorage.setItem(seenKey(projectId), JSON.stringify([...new Set(readSeen(projectId)).add(finalizationId)]))
  })
  seenVersion++
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useReplacementImpacts(projectKey: string): {
  impacts: readonly ReplacementImpact[]
  seen: ReadonlySet<string>
  acknowledge: (finalizationId: string) => void
} {
  const currentProject = useProjectStore(s => s.currentProject)
  const session = captureProjectSession(currentProject)
  const current = session && isProjectSessionPath(session, projectKey) ? session : null
  const sessionKey = current ? `${current.projectId}:${current.leaseId}` : ''
  const [loaded, setLoaded] = useState<{ sessionKey: string; impacts: ReplacementImpact[] }>({ sessionKey: '', impacts: [] })
  const impactReads = useRef(new LatestRequestGate())
  useSyncExternalStore(subscribe, () => seenVersion)

  const load = useCallback(async (projectSession: ProjectSessionContext) => {
    const request = impactReads.current.begin()
    const result = await ignoreFailure('chapter replacement impacts unavailable', () =>
      ipc.invokeWithProjectSession(projectSession, 'chapter:replacement-impacts', projectSession.projectPath))
    if (!impactReads.current.isLatest(request) || !isProjectSessionCurrent(projectSession)) return
    setLoaded({ sessionKey: `${projectSession.projectId}:${projectSession.leaseId}`, impacts: result?.success ? result.impacts : [] })
  }, [])

  useEffect(() => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (projectSession && isProjectSessionPath(projectSession, projectKey)) void load(projectSession)
  }, [load, projectKey, sessionKey])

  useEffect(() => {
    const reload = ({ projectSession }: { projectSession: ProjectSessionContext }) => {
      if (!isProjectSessionPath(projectSession, projectKey) || !isProjectSessionCurrent(projectSession)) return
      void load(projectSession)
    }
    const offRefresh = globalEventBus.on('REFRESH_RESOURCE', reload)
    const offFinalize = globalEventBus.on('FINALIZE_COMPLETE', reload)
    return () => { offRefresh(); offFinalize() }
  }, [load, projectKey])

  const seen = current ? readSeen(current.projectId) : new Set<string>()
  const impacts = loaded.sessionKey === sessionKey && current
    ? loaded.impacts.filter(impact => impact.finalizationId !== null)
    : []
  const projectId = current?.projectId
  const acknowledge = useCallback((finalizationId: string) => {
    if (projectId) markSeen(projectId, finalizationId)
  }, [projectId])
  return { impacts, seen, acknowledge }
}

export function useReplacementImpactPreview(draftId: number, content: string, enabled: boolean): {
  impact: ReplacementImpact | null
  pending: boolean
  /** D3-4k：预览读取失败（IPC 拒绝或 success=false）；桌面只看 pending，移动影响清单页据此禁止替换并提供重试 */
  failed: boolean
  /** D3-4k：本次 draftId+content+attempt 的预览已回来（成功或失败） */
  settled: boolean
  retry: () => void
} {
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState<{ draftId: number; content: string; attempt: number; impact: ReplacementImpact | null; failed: boolean } | null>(null)
  const hasSession = captureProjectSession(useProjectStore(s => s.currentProject)) !== null
  useEffect(() => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!enabled || !projectSession) return
    let cancelled = false
    void ignoreFailure('replacement impact preview unavailable', () =>
      ipc.invokeWithProjectSession(projectSession, 'chapter:replacement-impact-preview', draftId, content, projectSession.projectPath))
      .then(result => {
        if (cancelled || !isProjectSessionCurrent(projectSession)) return
        setPreview({
          draftId,
          content,
          attempt,
          impact: result?.success ? result.impact : null,
          failed: result?.success !== true,
        })
      })
    return () => {
      cancelled = true
      setPreview(null)
    }
  }, [draftId, content, enabled, attempt])
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  const settled = preview?.draftId === draftId && preview.content === content && preview.attempt === attempt
  return {
    impact: enabled && settled ? preview.impact : null,
    pending: enabled && hasSession && !settled,
    failed: enabled && settled && preview.failed,
    settled: enabled && settled,
    retry,
  }
}
