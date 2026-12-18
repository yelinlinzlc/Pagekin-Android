import { useEffect, useRef } from 'react'

import { useLayoutStore } from '../../stores/layout-store'
import { useLocaleStore } from '../../stores/locale-store'
import { leaveSettingsThen } from '../settings/unsaved-settings'
import { useMobilePresentation } from '../stage/chapter/use-mobile-presentation'
import { actionToast } from '../ui/ActionToast'
import { MobileUpdateNotifier } from './MobileUpdateNotifier'
import { useUpdateState } from './use-update-state'

const notifiedVersions = new Set<string>()

function hasMobileSurfaceNow(): boolean {
  return typeof document !== 'undefined'
    && document.querySelector('.stage-shell[data-mobile="true"], .paper-ink[data-mobile="true"]') !== null
}

function DesktopUpdateNotifier() {
  const text = useLocaleStore(s => s.text)
  const { state } = useUpdateState()
  const activeNotice = useRef<{ version: string; dismiss: () => void } | null>(null)

  useEffect(() => {
    // 首次提交时移动壳的 data-mobile 可能还没同步进 useMobilePresentation 快照：不抢弹桌面 toast，等重新渲染走移动 BottomSheet
    if (hasMobileSurfaceNow()) return
    const version = state.availableVersion
    if (!version || state.isReminderDeferred) {
      if (activeNotice.current && (!version || activeNotice.current.version === version)) {
        activeNotice.current.dismiss()
        activeNotice.current = null
      }
      if (version) notifiedVersions.delete(version)
      return
    }
    if (activeNotice.current && activeNotice.current.version !== version) {
      activeNotice.current.dismiss()
      activeNotice.current = null
    }
    if (activeNotice.current?.version === version) {
      activeNotice.current.dismiss()
      activeNotice.current = null
      notifiedVersions.delete(version)
    }
    if (notifiedVersions.has(version)) return
    notifiedVersions.add(version)
    const dismiss = actionToast.show({
      type: 'info',
      message: text(`发现新版本 v${version}`, `New version v${version} is available`, `新バージョン v${version} が見つかりました。`),
      duration: 0,
      actions: [{
        label: text('查看更新', 'View update', '更新を表示'),
        onClick: () => leaveSettingsThen(() => useLayoutStore.getState().setSidebarView('home')),
      }],
    })
    activeNotice.current = { version, dismiss }
  }, [state.availableVersion, state.isReminderDeferred, text])

  return null
}

export function UpdateNotifier() {
  const mobile = useMobilePresentation()
  return mobile ? <MobileUpdateNotifier /> : <DesktopUpdateNotifier />
}
