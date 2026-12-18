import type { CSSProperties } from 'react'
import { useState } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import type { LocalizedText } from '../../i18n/core'
import { countUnsavedEditorItems } from '../../stores/editor-unsaved'
import { discardAllEditorChanges } from '../../stores/editor-discard'
import { useEditorStore } from '../../stores/editor-store'
import { useLocaleStore, currentInterfaceLocale } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { useThemeStore } from '../../stores/theme-store'
import { flushUnsavedEdits } from '../../stores/unsaved-edits-mirror'
import { useWorkflowStore } from '../../stores/workflow-store'
import { stateProblem } from '../../services/update-presentation'
import { MobileSheet } from '../mobile/MobileSheet'
import { Button } from '../ui/Button'
import { toast } from '../ui/Toast'
import { getUpdateCardCopy } from './update-card-copy'
import { getUpdateRetryAction, type UpdateRetryAction } from './update-retry-action'
import { useUpdateState } from './use-update-state'
import '../../styles/mobile-misc.css'

type PendingAction = 'download' | 'install'
type MobileBlock = { kind: 'workflow'; runs: number } | { kind: 'unsaved'; unsaved: number; action: PendingAction }
interface NoticeState { version: string; open: boolean; deferred: boolean; nonce: number }
let openSequence = 0
const nextOpenNonce = () => ++openSequence

function releaseDateLine(value: string | undefined, locale: string, text: LocalizedText): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const formatted = date.toLocaleDateString(locale, { month: 'long', day: 'numeric' })
  return text(`${formatted} 发布`, `Released ${formatted}`, `${formatted} 公開`)
}

const RETRY_LABELS: Record<UpdateRetryAction, readonly [string, string, string]> = {
  install: ['重试安装', 'Retry install', 'インストールを再試行'],
  download: ['重试下载', 'Retry download', 'ダウンロードを再試行'],
  'open-release': ['重试打开下载页', 'Retry opening download page', 'ダウンロードページを開く操作を再試行'],
  defer: ['重试保存提醒时间', 'Retry saving the reminder', '通知日時の保存を再試行'],
  check: ['重试检查', 'Retry check', '更新の確認を再試行'],
}

export function MobileUpdateNotifier() {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const theme = useThemeStore(s => s.resolvedTheme)
  const model = useUpdateState()
  const { state, presentation, manualActionError, isDeferring, lastReminderDays } = model
  const activeRunCount = useWorkflowStore(s => s.activeRuns.length)
  const [notice, setNotice] = useState<NoticeState | null>(null)
  const [expandedFor, setExpandedFor] = useState<string | null>(null)
  const [deferMenuFor, setDeferMenuFor] = useState<string | null>(null)
  const [block, setBlock] = useState<MobileBlock | null>(null)

  // 派生提醒状态：同一版本只主动弹一次；延后提醒或运行中不弹；延后解除后可再次提示；关闭后本会话不再弹
  const version = state.availableVersion
  let nextNotice = notice
  if (!version) {
    nextNotice = null
  } else if (state.isReminderDeferred) {
    if (notice && notice.version === version && !notice.deferred) nextNotice = { ...notice, open: false, deferred: true }
    else if (notice && notice.version !== version) nextNotice = { ...notice, open: false }
  } else if (!notice || notice.version !== version) {
    if (activeRunCount === 0) nextNotice = { version, open: true, deferred: false, nonce: nextOpenNonce() }
  } else if (notice.deferred && activeRunCount === 0) {
    nextNotice = { ...notice, open: true, deferred: false, nonce: nextOpenNonce() }
  }
  if (nextNotice !== notice) setNotice(nextNotice)

  const sheetVersion = notice?.open ? notice.version : null
  const openKey = sheetVersion && notice ? `${sheetVersion}:${notice.nonce}` : null
  const expandedNotes = openKey !== null && expandedFor === openKey
  const deferMenuOpen = openKey !== null && deferMenuFor === openKey

  const closeSheet = () => {
    setNotice(current => (current ? { ...current, open: false } : current))
    setExpandedFor(null)
    setDeferMenuFor(null)
    setBlock(null)
  }

  if (!sheetVersion) return null

  const problem = manualActionError ?? (state.error ? stateProblem(state.error) : undefined)
  const copy = problem
    ? getUpdateCardCopy({ ...presentation, kind: 'manual-error' }, state, text, currentInterfaceLocale(), manualActionError ?? problem)
    : getUpdateCardCopy(presentation, state, text, currentInterfaceLocale(), manualActionError)
  const errorVisible = presentation.kind === 'manual-error' || manualActionError !== undefined || state.status === 'error'
  const retryKind = problem ? getUpdateRetryAction(problem.failure.code) : null
  const notes = state.releaseNotes?.trim() ?? ''
  const notesLong = notes.length > 80 || notes.split('\n').length > 3
  const pct = Math.min(100, Math.max(0, Math.round(state.downloadProgress?.percent ?? 0)))
  const canInstall = state.status === 'downloaded'
  const canDownload = state.status === 'available' && state.updateAction === 'download'
  const canOpenRelease = state.status === 'available' && state.updateAction === 'open-release'
  const dateLine = releaseDateLine(state.releaseDate, locale, text)
  const metaParts = [state.releaseName && state.releaseName !== `v${sheetVersion}` ? state.releaseName : null, dateLine].filter(Boolean)
  const subtitle = metaParts.length > 0 ? metaParts.join(' · ') : undefined

  const runAction = (action: PendingAction) => action === 'install' ? model.requestInstall() : model.downloadUpdate()

  const attemptAction = (action: PendingAction) => {
    if (useWorkflowStore.getState().activeRuns.length > 0) {
      setBlock({ kind: 'workflow', runs: useWorkflowStore.getState().activeRuns.length })
      return
    }
    const store = useEditorStore.getState()
    const unsaved = countUnsavedEditorItems(store.tabs, store.draftLedgers)
    if (unsaved > 0) {
      setBlock({ kind: 'unsaved', unsaved, action })
      return
    }
    setBlock(null)
    void runAction(action)
  }

  const discardAndContinue = async () => {
    const action: PendingAction = block?.kind === 'unsaved' ? block.action : 'download'
    setBlock(null)
    discardAllEditorChanges()
    await flushUnsavedEdits()
    if (useWorkflowStore.getState().activeRuns.length > 0) {
      setBlock({ kind: 'workflow', runs: useWorkflowStore.getState().activeRuns.length })
      return
    }
    void runAction(action)
  }

  const defer = async (days: 7 | 30) => {
    const ok = await model.deferReminder(days)
    if (!ok) return
    const currentText = useLocaleStore.getState().text
    toast.info(currentText(`将在 ${days} 天后提醒你`, `We will remind you in ${days} days`, `${days}日後に通知します`))
  }

  const runRetry = (kind: UpdateRetryAction) => {
    if (kind === 'install') attemptAction('install')
    else if (kind === 'download') attemptAction('download')
    else if (kind === 'open-release') void model.openRelease()
    else if (kind === 'defer') void defer(lastReminderDays)
    else void model.checkForUpdates()
  }

  const openAbout = () => {
    closeSheet()
    navigate({ kind: 'settings', section: 'about' })
  }

  const footer = block
    ? (
      <div className="pk-mupd-foot pk-mupd-foot--block">
        {block.kind === 'workflow'
          ? <Button variant="primary" onClick={closeSheet}>{text('知道了，返回处理任务', 'Got it, return to tasks', 'タスクに戻る')}</Button>
          : (
            <>
              <Button variant="secondary" onClick={closeSheet}>{text('返回保存', 'Go back and save', '戻って保存')}</Button>
              <Button variant="danger-solid" onClick={() => void discardAndContinue()}>
                {block.action === 'install'
                  ? text('放弃修改并重启更新', 'Discard changes and restart', '変更を破棄して再起動・更新')
                  : text('放弃修改并继续下载', 'Discard changes and continue', '変更を破棄して続行')}
              </Button>
            </>
          )}
      </div>
    )
    : (
      <div className="pk-mupd-foot">
        {deferMenuOpen && (
          <div className="pk-mupd-defer-menu" role="group" aria-label={text('稍后提醒', 'Remind me later', '後で通知')}>
            <Button variant="secondary" disabled={isDeferring} onClick={() => void defer(7)}>{text('7 天后提醒', 'In 7 days', '7日後に通知')}</Button>
            <Button variant="secondary" disabled={isDeferring} onClick={() => void defer(30)}>{text('30 天后提醒', 'In 30 days', '30日後に通知')}</Button>
          </div>
        )}
        <div className="pk-mupd-foot-row">
          {canDownload && (
            <Button variant="primary" onClick={() => attemptAction('download')}>
              <Download size={15} aria-hidden="true" />{text('下载并安装', 'Download and install', 'ダウンロードしてインストール')}
            </Button>
          )}
          {canInstall && (
            <Button variant="primary" onClick={() => attemptAction('install')}>
              <Download size={15} aria-hidden="true" />{text('立即安装', 'Install now', '今すぐインストール')}
            </Button>
          )}
          {canOpenRelease && (
            <Button variant="secondary" onClick={() => void model.openRelease()}>
              <ExternalLink size={15} aria-hidden="true" />{text('打开下载页', 'Open download page', 'ダウンロードページを開く')}
            </Button>
          )}
          {presentation.canDefer && (
            <Button variant="secondary" aria-expanded={deferMenuOpen} disabled={isDeferring} onClick={() => setDeferMenuFor(deferMenuOpen ? null : openKey)}>
              {text('稍后提醒', 'Remind me later', '後で通知')}
            </Button>
          )}
        </div>
        <Button variant="text" className="pk-mupd-link" onClick={openAbout}>{text('查看更新内容', 'View update details', '更新内容を見る')}</Button>
      </div>
    )

  return (
    <div className="paper-ink pk-mupd-host" data-theme={theme} data-mobile="true">
      <MobileSheet
        open
        onClose={closeSheet}
        title={text(`发现新版本 v${sheetVersion}`, `New version v${sheetVersion} is available`, `新バージョン v${sheetVersion} が見つかりました。`)}
        subtitle={subtitle}
        size="auto"
        className="pk-mupd-sheet"
        bodyClassName="pk-mupd-body"
        footer={footer}
      >
        {block === null && (
          <>
            {errorVisible && (
              <div className="pk-mupd-error" role="alert">
                <p>{copy.description}</p>
                {problem?.retryable && retryKind && (
                  <Button variant="secondary" size="sm" onClick={() => runRetry(retryKind)}>{text(...RETRY_LABELS[retryKind])}</Button>
                )}
              </div>
            )}
            {state.status === 'downloading' && (
              <div className="pk-mupd-progress-wrap">
                <div className="pk-mupd-progress" role="progressbar" aria-label={text('下载进度', 'Download progress', 'ダウンロードの進捗')} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ '--w': `${pct}%` } as CSSProperties} />
                  <b className="pi-num">{pct}%</b>
                </div>
                <p className="pk-mupd-progress-text">{copy.description}</p>
              </div>
            )}
            {state.status === 'downloaded' && <p className="pk-mupd-status-text">{copy.description}</p>}
            <section className="pk-mupd-notes" aria-label={text('更新内容', 'What’s new', '更新内容')}>
              <h3 className="pk-mupd-notes-title">{text('更新内容', 'What’s new', '更新内容')}</h3>
              {notes
                ? (
                  <>
                    <p className="pk-mupd-notes-text" data-expanded={expandedNotes || undefined}>{notes}</p>
                    {notesLong && (
                      <button type="button" className="pk-mupd-notes-toggle" aria-expanded={expandedNotes} onClick={() => setExpandedFor(expandedNotes ? null : openKey)}>
                        {expandedNotes ? text('收起', 'Show less', '折りたたむ') : text('展开全部', 'Show all', 'すべて表示')}
                      </button>
                    )}
                  </>
                )
                : <p className="pk-mupd-notes-empty">{text('查看发布页了解更新内容', 'See the release page for details', 'リリースページで更新内容を確認できます')}</p>}
            </section>
          </>
        )}
        {block?.kind === 'workflow' && (
          <div className="pk-mupd-block">
            <p className="pk-mupd-block-title" role="alert">{text('创作任务尚未结束，暂不能更新', 'Creative tasks are not finished yet', '執筆タスクが未完了のため更新できません')}</p>
            <p>{text(
              `还有 ${block.runs} 个创作任务没结束，结果可能还没写完整。请先完成或取消它们，再更新。`,
              `${block.runs} creative task${block.runs === 1 ? ' is' : 's are'} still running or waiting. Finish or cancel ${block.runs === 1 ? 'it' : 'them'} before updating.`,
              `${block.runs}件の執筆タスクが未完了で、結果がすべて書き込まれていない可能性があります。完了またはキャンセルしてから更新してください。`,
            )}</p>
          </div>
        )}
        {block?.kind === 'unsaved' && (
          <div className="pk-mupd-block">
            <p className="pk-mupd-block-title" role="alert">{text('请先处理未保存的修改', 'Handle unsaved changes first', '先に未保存の変更を確認してください')}</p>
            <p>{text(
              `当前有 ${block.unsaved} 项未保存的修改。`,
              `You have ${block.unsaved} unsaved edit${block.unsaved === 1 ? '' : 's'}.`,
              `未保存の変更が${block.unsaved}件あります。`,
            )}</p>
            <p className="pk-mupd-block-note">{text('放弃的修改无法恢复。想保留就选「返回保存」。', 'Discarded edits cannot be recovered. Choose “Go back and save” to keep them.', '破棄した変更は復元できません。残すには「戻って保存」を選んでください。')}</p>
          </div>
        )}
      </MobileSheet>
    </div>
  )
}
