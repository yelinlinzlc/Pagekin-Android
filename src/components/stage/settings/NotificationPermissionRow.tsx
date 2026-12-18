import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { useLocaleStore } from '../../../stores/locale-store'
import { MobileDialogFrame } from '../../mobile/MobileDialogFrame'
import { Button } from '../../ui/Button'
import { useMobilePresentation } from '../chapter/use-mobile-presentation'
import '../../../styles/mobile-storage.css'

interface PkNotificationStatus {
  sdkInt: number
  needsRuntimePermission: boolean
  permissionGranted: boolean
  notificationsEnabled: boolean
}

interface PkPlatformBridge {
  getNotificationStatus?: (options?: unknown) => Promise<unknown> | unknown
  ensureNotificationPermission?: (options?: unknown) => Promise<unknown> | unknown
  openNotificationSettings?: (options?: unknown) => Promise<unknown> | unknown
  openAppSettings?: (options?: unknown) => Promise<unknown> | unknown
  openSystemSettings?: (options?: unknown) => Promise<unknown> | unknown
}

interface CapacitorWindow extends Window {
  __pkPlatform?: PkPlatformBridge
  Capacitor?: { Plugins?: { PagekinPlatform?: PkPlatformBridge } }
}

type RowState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; value: PkNotificationStatus }
type Phase = 'loading' | 'error' | 'granted' | 'needs-permission' | 'denied'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function platformWindow(): CapacitorWindow {
  return window as unknown as CapacitorWindow
}

function hasNotificationApi(): boolean {
  const win = platformWindow()
  return typeof win.__pkPlatform?.getNotificationStatus === 'function'
    || typeof win.Capacitor?.Plugins?.PagekinPlatform?.getNotificationStatus === 'function'
}

function callGetStatus(): Promise<unknown> {
  const win = platformWindow()
  if (typeof win.__pkPlatform?.getNotificationStatus === 'function') {
    return Promise.resolve(win.__pkPlatform.getNotificationStatus())
  }
  const plugin = win.Capacitor?.Plugins?.PagekinPlatform
  if (typeof plugin?.getNotificationStatus === 'function') {
    return Promise.resolve(plugin.getNotificationStatus({}))
  }
  return Promise.reject(new Error('NOTIFICATION_API_UNAVAILABLE'))
}

function callEnsurePermission(): Promise<unknown> {
  const win = platformWindow()
  if (typeof win.__pkPlatform?.ensureNotificationPermission === 'function') {
    return Promise.resolve(win.__pkPlatform.ensureNotificationPermission())
  }
  const plugin = win.Capacitor?.Plugins?.PagekinPlatform
  if (typeof plugin?.ensureNotificationPermission === 'function') {
    return Promise.resolve(plugin.ensureNotificationPermission({}))
  }
  return Promise.reject(new Error('NOTIFICATION_API_UNAVAILABLE'))
}

function openSettingsAction(): (() => Promise<unknown> | unknown) | undefined {
  const win = platformWindow()
  const names = ['openNotificationSettings', 'openAppSettings', 'openSystemSettings'] as const
  for (const name of names) {
    const method = win.__pkPlatform?.[name]
    if (typeof method === 'function') return () => win.__pkPlatform![name]!()
  }
  const plugin = win.Capacitor?.Plugins?.PagekinPlatform
  for (const name of names) {
    const method = plugin?.[name]
    if (typeof method === 'function') return () => plugin![name]!({})
  }
  return undefined
}

function parseStatus(raw: unknown): PkNotificationStatus | null {
  if (!isRecord(raw)) return null
  if (typeof raw.permissionGranted !== 'boolean'
    || typeof raw.notificationsEnabled !== 'boolean'
    || typeof raw.needsRuntimePermission !== 'boolean') return null
  return {
    sdkInt: typeof raw.sdkInt === 'number' ? raw.sdkInt : 0,
    needsRuntimePermission: raw.needsRuntimePermission,
    permissionGranted: raw.permissionGranted,
    notificationsEnabled: raw.notificationsEnabled,
  }
}

function statusFromEnsure(raw: unknown, previous: PkNotificationStatus | null): PkNotificationStatus | null {
  if (!isRecord(raw) || typeof raw.granted !== 'boolean') return null
  return {
    sdkInt: typeof raw.sdkInt === 'number' ? raw.sdkInt : previous?.sdkInt ?? 0,
    needsRuntimePermission: typeof raw.needsRuntimePermission === 'boolean'
      ? raw.needsRuntimePermission
      : previous?.needsRuntimePermission ?? true,
    permissionGranted: raw.granted,
    notificationsEnabled: typeof raw.notificationsEnabled === 'boolean' ? raw.notificationsEnabled : raw.granted,
  }
}

function NotificationPermissionRowInner() {
  const text = useLocaleStore(s => s.text)
  const [state, setState] = useState<RowState>({ kind: 'loading' })
  const [deniedByUser, setDeniedByUser] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [settingsError, setSettingsError] = useState(false)
  const requestRef = useRef(0)

  const refresh = useCallback(async (silent = false) => {
    const request = ++requestRef.current
    if (!silent) {
      await Promise.resolve()
      setState({ kind: 'loading' })
    }
    try {
      const parsed = parseStatus(await callGetStatus())
      if (!parsed) throw new Error('NOTIFICATION_STATUS_INVALID')
      if (request !== requestRef.current) return
      setState({ kind: 'ready', value: parsed })
      if (parsed.permissionGranted && parsed.notificationsEnabled) setDeniedByUser(false)
    } catch {
      if (request !== requestRef.current) return
      if (!silent) setState({ kind: 'error' })
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => {
      window.clearTimeout(timer)
      requestRef.current += 1
    }
  }, [refresh])

  useEffect(() => {
    if (state.kind !== 'ready') return
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return
      void refresh(true)
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [state.kind, refresh])

  const status = state.kind === 'ready' ? state.value : null
  const phase: Phase = state.kind !== 'ready'
    ? state.kind
    : status!.permissionGranted && status!.notificationsEnabled
      ? 'granted'
      : deniedByUser || !(status!.needsRuntimePermission && !status!.permissionGranted)
        ? 'denied'
        : 'needs-permission'

  const openSheet = () => {
    setActionError(false)
    setSettingsError(false)
    setSheetOpen(true)
  }

  const allow = async () => {
    if (requesting) return
    setRequesting(true)
    setActionError(false)
    try {
      const raw = await callEnsurePermission()
      let next = statusFromEnsure(raw, status)
      if (!next) {
        const parsed = parseStatus(await callGetStatus())
        if (!parsed) throw new Error('NOTIFICATION_STATUS_INVALID')
        next = parsed
      }
      setState({ kind: 'ready', value: next })
      setDeniedByUser(!(next.permissionGranted && next.notificationsEnabled))
      setSheetOpen(false)
    } catch {
      setSheetOpen(false)
      setActionError(true)
    } finally {
      setRequesting(false)
    }
  }

  const openSettings = async () => {
    const opener = openSettingsAction()
    if (!opener) return
    setSettingsError(false)
    try {
      const result = await opener()
      if (isRecord(result) && (result.opened === false || result.launched === false || result.settingsLaunched === false || result.ok === false)) {
        setSettingsError(true)
      }
    } catch {
      setSettingsError(true)
    }
  }

  const stateLabel = phase === 'loading'
    ? text('检查中…', 'Checking…', '確認中…')
    : phase === 'error'
      ? text('未知', 'Unknown', '不明')
      : phase === 'granted'
        ? text('已开启', 'On', 'オン')
        : phase === 'needs-permission'
          ? text('未授权', 'Not granted', '未許可')
          : text('已拒绝', 'Denied', '拒否')

  const description = phase === 'loading'
    ? text('正在检查通知权限…', 'Checking notification permission…', '通知権限を確認中…')
    : phase === 'granted'
      ? text('系统通知已开启：后台生成完成或失败时可以收到提醒。', 'System notifications are on: you will be notified when background tasks finish or fail.', 'システム通知はオンです。バックグラウンドの生成完了や失敗時に通知します。')
      : phase === 'needs-permission'
        ? text('后台生成完成或失败时，书童可以发系统通知提醒你。', 'Pagekin can notify you when background tasks finish or fail.', 'バックグラウンドの生成完了や失敗時に、書童がシステム通知でお知らせします。')
        : phase === 'denied'
          ? text('系统通知未开启，后台任务完成或失败时不会弹出系统通知，但不影响写作。', 'System notifications are off, so background tasks will not notify you when they finish or fail. Writing is not affected.', 'システム通知がオフのため、バックグラウンドのタスク完了や失敗は通知されません。執筆には影響しません。')
          : ''

  return (
    <>
      <div className="stage-set-row pk-notify-row" data-notify-phase={phase}>
        <div>
          <p className="stage-set-row-title">{text('系统通知', 'System notifications', 'システム通知')}</p>
          {phase === 'error'
            ? <p className="stage-set-error" role="alert">{text('通知权限状态读取失败', 'Could not read notification permission', '通知権限の状態を読み込めませんでした')}</p>
            : <p className="stage-set-row-desc">{description}</p>}
        </div>
        <div className="stage-set-row-ctl">
          <span className="pk-notify-state" data-state={phase}>{stateLabel}</span>
          {phase === 'needs-permission' && (
            <Button variant="secondary" size="sm" disabled={requesting} onClick={openSheet}>
              {text('开启通知', 'Turn on notifications', '通知をオンにする')}
            </Button>
          )}
          {phase === 'denied' && (
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              {text('重新检查', 'Check again', '再確認')}
            </Button>
          )}
          {phase === 'error' && (
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              {text('重试', 'Retry', '再試行')}
            </Button>
          )}
        </div>
        {(phase === 'denied' || actionError || settingsError) && (
          <div className="stage-set-row-extra pk-notify-extra">
            {phase === 'denied' && (
              <div className="pk-notify-notice">
                <BellOff size={16} aria-hidden="true" />
                <div>
                  <p className="pk-notify-notice-title">{text('系统通知权限未开启', 'System notification permission is off', 'システム通知の権限がオフです')}</p>
                  <p className="pk-notify-notice-text">
                    {text(
                      '后台生成完成或失败时无法提醒你，写作任务仍会照常继续。可在系统设置 → 应用 → 书童 → 通知中重新开启。',
                      'You will not be notified when background tasks finish or fail, but writing continues as usual. Turn it back on in System settings → Apps → Pagekin → Notifications.',
                      'バックグラウンドの生成完了や失敗を通知できませんが、執筆はそのまま続けられます。システム設定 → アプリ → 書童 → 通知 から再度オンにできます。',
                    )}
                  </p>
                  {openSettingsAction() && (
                    <Button variant="secondary" size="sm" onClick={() => void openSettings()}>
                      {text('去开启', 'Open settings', '設定を開く')}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {actionError && (
              <>
                <p className="stage-set-error" role="alert">{text('请求通知权限失败，请稍后重试', 'Could not request notification permission. Try again.', '通知権限をリクエストできませんでした。再試行してください。')}</p>
                <Button variant="secondary" size="sm" onClick={openSheet}>
                  {text('重试', 'Retry', '再試行')}
                </Button>
              </>
            )}
            {settingsError && (
              <p className="stage-set-error" role="alert">{text('无法打开系统设置，请手动开启', 'Could not open system settings. Turn it on manually.', 'システム設定を開けませんでした。手動でオンにしてください。')}</p>
            )}
          </div>
        )}
      </div>
      <MobileDialogFrame
        open={sheetOpen}
        onOpenChange={open => { if (!open && !requesting) setSheetOpen(false) }}
        onClose={() => { if (!requesting) setSheetOpen(false) }}
        title={text('在后台时通知你', 'Notify you in the background', 'バックグラウンドで通知')}
        sheetClassName="pk-notify-sheet"
        dismissOnScrim={!requesting}
        keepOnOutsideClick={requesting}
        footer={(
          <>
            <Button variant="secondary" disabled={requesting} onClick={() => setSheetOpen(false)}>
              {text('暂不开启', 'Not now', '今はオンにしない')}
            </Button>
            <Button variant="primary" disabled={requesting} onClick={() => void allow()}>
              {requesting ? text('正在请求…', 'Requesting…', 'リクエスト中…') : text('允许通知', 'Allow notifications', '通知を許可')}
            </Button>
          </>
        )}
      >
        <div className="pk-notify-sheet-body">
          <span className="pk-notify-sheet-icon" aria-hidden="true"><Bell size={22} /></span>
          <p>{text('长任务转到后台或锁屏后，完成、失败或需要你确认时，书童会发系统通知。', 'When a long task moves to the background or the screen locks, Pagekin sends a system notification when it finishes, fails or needs your confirmation.', '長時間のタスクをバックグラウンドに送ったり画面をロックしたりしたとき、完了・失敗・確認待ちをシステム通知でお知らせします。')}</p>
          <p>{text('不开启也能照常写作和查看任务，只是不会收到系统提醒。', 'You can still write and check tasks without it; you just will not get system reminders.', 'オンにしなくても執筆やタスクの確認はそのまま行えます。システムのリマインダーが届かなくなるだけです。')}</p>
        </div>
      </MobileDialogFrame>
    </>
  )
}

/**
 * G-08 / H-02：系统通知权限状态行（仅移动壳 + 存在原生平台接口时渲染，桌面/非原生零回归）。
 */
export default function NotificationPermissionRow() {
  const mobile = useMobilePresentation()
  const [available] = useState(hasNotificationApi)
  if (!mobile || !available) return null
  return <NotificationPermissionRowInner />
}
