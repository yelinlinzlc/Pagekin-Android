import { useCallback, useEffect, useRef, useState } from 'react'
import { Database, HardDrive, RefreshCw, ShieldCheck } from 'lucide-react'
import type { StorageUsageCategories } from '../../../shared/ipc-channels'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { leaveSettingsThen, showSettingsPage } from '../../settings/unsaved-settings'
import { MobileDialogFrame } from '../../mobile/MobileDialogFrame'
import { Button } from '../../ui/Button'
import '../../../styles/mobile-storage.css'

type Pair = readonly [string, string, string]

const CATEGORY_DEFS: readonly { key: keyof StorageUsageCategories; label: Pair }[] = [
  { key: 'projectData', label: ['作品数据', 'Project data', '作品データ'] },
  { key: 'attachments', label: ['头像与附件', 'Avatars & attachments', 'アバターと添付ファイル'] },
  { key: 'searchIndex', label: ['检索索引', 'Search index', '検索インデックス'] },
  { key: 'fontsRuntime', label: ['字体与运行资源', 'Fonts & runtime', 'フォントと実行リソース'] },
  { key: 'cacheTemp', label: ['缓存与临时文件', 'Cache & temp files', 'キャッシュと一時ファイル'] },
]

interface UsageData {
  totalBytes: number
  categories: StorageUsageCategories
  computedAt: string
  cacheInUseByTask: boolean
}

interface VersionData {
  schemaVersion: number
  supportedSchema: number
}

interface AppInfoData {
  versionName: string
  versionCode: string
  channel: string
  protocol: string
  node: string
}

interface Loadable<T> {
  data: T | null
  loading: boolean
  error: boolean
}

type ClearOutcome =
  | { kind: 'freed'; freedBytes: number; cleared: number; skipped: number }
  | { kind: 'temp-busy' }
  | { kind: 'failed' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  if (unit === 0) return `${Math.round(value)} B`
  return `${value.toFixed(1)} ${units[unit]}`
}

function parseUsage(raw: unknown): UsageData | null {
  if (!isRecord(raw) || raw.success !== true) return null
  if (!isNonNegativeNumber(raw.totalBytes)) return null
  const categories = raw.categories
  if (!isRecord(categories)) return null
  const parsed: Partial<StorageUsageCategories> = {}
  for (const def of CATEGORY_DEFS) {
    const value = categories[def.key]
    if (!isNonNegativeNumber(value)) return null
    parsed[def.key] = value
  }
  return {
    totalBytes: raw.totalBytes,
    categories: parsed as StorageUsageCategories,
    computedAt: typeof raw.computedAt === 'string' ? raw.computedAt : '',
    cacheInUseByTask: raw.cacheInUseByTask === true,
  }
}

function parseVersion(raw: unknown): VersionData | null {
  if (!isRecord(raw) || raw.success !== true) return null
  if (!isNonNegativeNumber(raw.schemaVersion) || !isNonNegativeNumber(raw.supportedSchema)) return null
  return { schemaVersion: raw.schemaVersion, supportedSchema: raw.supportedSchema }
}

function parseAppInfo(raw: unknown): AppInfoData | null {
  if (!isRecord(raw) || raw.success !== true) return null
  if (typeof raw.versionName !== 'string' || raw.versionName.trim() === '') return null
  if (typeof raw.versionCode !== 'number' && typeof raw.versionCode !== 'string') return null
  return {
    versionName: raw.versionName,
    versionCode: String(raw.versionCode),
    channel: typeof raw.channel === 'string' ? raw.channel : '',
    protocol: typeof raw.protocol === 'string'
      ? raw.protocol
      : typeof raw.protocol === 'number' && Number.isFinite(raw.protocol)
        ? String(raw.protocol)
        : '',
    node: typeof raw.node === 'string' ? raw.node : '',
  }
}

function failureCodeOf(value: unknown): string {
  if (isRecord(value)) {
    if (isRecord(value.failure) && typeof value.failure.code === 'string') return value.failure.code
    if (typeof value.code === 'string') return value.code
    if (typeof value.errorCode === 'string') return value.errorCode
    if (typeof value.message === 'string') return value.message
  }
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message
  return ''
}

function isTempUsingCode(code: string): boolean {
  return code.toUpperCase().includes('TASK_USING')
}

async function invokeChannel(channel: string): Promise<unknown> {
  const api = window.aiNovelAPI
  if (!api) throw new Error('BRIDGE_UNAVAILABLE')
  return api.invoke(channel)
}

export default function DataStorageSection() {
  const text = useLocaleStore(s => s.text)
  const hasProject = useProjectStore(s => Boolean(s.currentProject))
  const [usage, setUsage] = useState<Loadable<UsageData>>({ data: null, loading: true, error: false })
  const [version, setVersion] = useState<Loadable<VersionData>>({ data: null, loading: true, error: false })
  const [appInfo, setAppInfo] = useState<Loadable<AppInfoData>>({ data: null, loading: true, error: false })
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [tempBlocked, setTempBlocked] = useState(false)
  const [clearOutcome, setClearOutcome] = useState<ClearOutcome | null>(null)
  const usageRequest = useRef(0)
  const versionRequest = useRef(0)
  const appInfoRequest = useRef(0)

  const loadUsage = useCallback(async () => {
    const request = ++usageRequest.current
    await Promise.resolve()
    setUsage(current => ({ ...current, loading: true, error: false }))
    try {
      const parsed = parseUsage(await invokeChannel('storage:get-usage'))
      if (!parsed) throw new Error('STORAGE_USAGE_INVALID')
      if (usageRequest.current !== request) return
      setUsage({ data: parsed, loading: false, error: false })
      setTempBlocked(parsed.cacheInUseByTask)
    } catch {
      if (usageRequest.current !== request) return
      setUsage(current => ({ ...current, loading: false, error: true }))
    }
  }, [])

  const loadVersion = useCallback(async () => {
    const request = ++versionRequest.current
    await Promise.resolve()
    setVersion(current => ({ ...current, loading: true, error: false }))
    try {
      const parsed = parseVersion(await invokeChannel('storage:get-data-version'))
      if (!parsed) throw new Error('STORAGE_VERSION_INVALID')
      if (versionRequest.current !== request) return
      setVersion({ data: parsed, loading: false, error: false })
    } catch {
      if (versionRequest.current !== request) return
      setVersion(current => ({ ...current, loading: false, error: true }))
    }
  }, [])

  const loadAppInfo = useCallback(async () => {
    const request = ++appInfoRequest.current
    await Promise.resolve()
    setAppInfo(current => ({ ...current, loading: true, error: false }))
    try {
      const parsed = parseAppInfo(await invokeChannel('app:get-info'))
      if (!parsed) throw new Error('APP_INFO_INVALID')
      if (appInfoRequest.current !== request) return
      setAppInfo({ data: parsed, loading: false, error: false })
    } catch {
      if (appInfoRequest.current !== request) return
      setAppInfo(current => ({ ...current, loading: false, error: true }))
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadUsage()
      void loadVersion()
      void loadAppInfo()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      usageRequest.current += 1
      versionRequest.current += 1
      appInfoRequest.current += 1
    }
  }, [loadUsage, loadVersion, loadAppInfo])

  const clearCache = async () => {
    if (clearing) return
    setClearing(true)
    setClearOutcome(null)
    try {
      const raw = await invokeChannel('storage:clear-cache')
      const record = isRecord(raw) ? raw : null
      if (record?.success === true && isNonNegativeNumber(record.freedBytes)) {
        setClearOutcome({
          kind: 'freed',
          freedBytes: record.freedBytes,
          cleared: Array.isArray(record.cleared) ? record.cleared.length : 0,
          skipped: Array.isArray(record.skipped) ? record.skipped.length : 0,
        })
        setTempBlocked(false)
        void loadUsage()
      } else if (isTempUsingCode(failureCodeOf(raw))) {
        setTempBlocked(true)
        setClearOutcome({ kind: 'temp-busy' })
      } else {
        setClearOutcome({ kind: 'failed' })
      }
    } catch (error) {
      if (isTempUsingCode(failureCodeOf(error))) {
        setTempBlocked(true)
        setClearOutcome({ kind: 'temp-busy' })
      } else {
        setClearOutcome({ kind: 'failed' })
      }
    } finally {
      setClearing(false)
      setConfirmOpen(false)
    }
  }

  const stamp = (() => {
    const raw = usage.data?.computedAt
    if (!raw) return null
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) return null
    const pad = (value: number) => String(value).padStart(2, '0')
    const month = date.getMonth() + 1
    const day = date.getDate()
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
    return text(`${month}月${day}日 ${time}`, `${month}/${day} ${time}`, `${month}月${day}日 ${time}`)
  })()

  const channelLabel = (channel: string) => {
    const key = channel.trim().toLowerCase()
    if (key === 'github') return text('GitHub 直装版', 'GitHub direct download', 'GitHub 直接版')
    if (key === 'play' || key === 'google-play' || key === 'googleplay') return text('应用商店（Google Play）', 'App store (Google Play)', 'アプリストア（Google Play）')
    if (key === '' || key === 'unknown') return text('未知', 'Unknown', '不明')
    return channel.trim()
  }

  const cacheBytes = usage.data?.categories.cacheTemp
  const cacheEmpty = usage.data !== null && cacheBytes !== undefined && cacheBytes <= 0
  const clearDisabled = usage.loading || clearing || tempBlocked || cacheEmpty
  const confirmMessage = usage.data
    ? text(
      `将释放约 ${formatBytes(usage.data.categories.cacheTemp)}，只清理可再生成的缓存与临时文件，不会删除作品、草稿、定稿、版本历史、知识库或密钥。`,
      `About ${formatBytes(usage.data.categories.cacheTemp)} will be freed. Only regenerable cache and temporary files are cleared; books, drafts, finalized text, version history, the knowledge base and keys are untouched.`,
      `約 ${formatBytes(usage.data.categories.cacheTemp)} を解放します。再生成できるキャッシュと一時ファイルだけを整理し、作品・草稿・定稿・バージョン履歴・ナレッジベース・キーは削除しません。`,
    )
    : text(
      '只清理可再生成的缓存与临时文件，不会删除作品、草稿、定稿、版本历史、知识库或密钥。',
      'Only regenerable cache and temporary files are cleared; books, drafts, finalized text, version history, the knowledge base and keys are untouched.',
      '再生成できるキャッシュと一時ファイルだけを整理し、作品・草稿・定稿・バージョン履歴・ナレッジベース・キーは削除しません。',
    )

  return (
    <div className="pk-storage">
      <section className="pk-storage-card" aria-label={text('存储', 'Storage', 'ストレージ')}>
        <div className="pk-storage-head">
          <span className="pk-storage-mark" aria-hidden="true"><HardDrive size={18} /></span>
          <div className="pk-storage-head-text">
            <h2 className="pk-storage-h2">{text('存储', 'Storage', 'ストレージ')}</h2>
            <p className="pk-storage-sub">{text('作品和密钥只存在这台设备上。', 'Your books and keys stay on this device.', '作品とキーはこの端末にのみ保存されます。')}</p>
          </div>
        </div>

        {usage.data === null && usage.loading && (
          <p className="pk-storage-loading" role="status">
            <RefreshCw size={15} className="pk-storage-spin" aria-hidden="true" />
            {text('正在计算存储占用…', 'Calculating storage use…', 'ストレージ使用量を計算中…')}
          </p>
        )}

        {usage.data !== null && (
          <>
            <div className="pk-storage-total">
              <span>{text('已用', 'Used', '使用量')}</span>
              <b className="pi-num">{formatBytes(usage.data.totalBytes)}</b>
            </div>
            {stamp && (
              <p className="pk-storage-updated">{text(`更新于 ${stamp}`, `Updated ${stamp}`, `${stamp} 更新`)}</p>
            )}
            <ul className="pk-storage-cats">
              {CATEGORY_DEFS.map(def => (
                <li key={def.key} className="pk-storage-cat">
                  <span className="pk-storage-cat-name">{text(...def.label)}</span>
                  <span className="pk-storage-cat-value pi-num">{formatBytes(usage.data!.categories[def.key])}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {usage.error && (
          <div className="pk-storage-error-row">
            <p className="stage-set-error" role="alert">{text('存储占用读取失败', 'Could not read storage use', 'ストレージ使用量を読み込めませんでした')}</p>
            <Button variant="secondary" size="sm" disabled={usage.loading} onClick={() => void loadUsage()}>
              {text('重试', 'Retry', '再試行')}
            </Button>
          </div>
        )}

        <div className="pk-storage-actions">
          <Button variant="secondary" size="sm" disabled={usage.loading || clearing} onClick={() => void loadUsage()}>
            <RefreshCw size={14} className={usage.loading ? 'pk-storage-spin' : undefined} aria-hidden="true" />
            {usage.loading
              ? text('正在计算…', 'Calculating…', '計算中…')
              : text('重新计算', 'Recalculate', '再計算')}
          </Button>
          <Button variant="secondary" size="sm" disabled={clearDisabled} onClick={() => { setConfirmOpen(true) }}>
            {clearing ? text('清理中…', 'Clearing…', '整理中…') : text('清理缓存', 'Clear cache', 'キャッシュを整理')}
          </Button>
        </div>

        {cacheEmpty && !tempBlocked && (
          <p className="pk-storage-note">{text('没有可清理的缓存', 'There is no cache to clear', '整理できるキャッシュはありません')}</p>
        )}
        {tempBlocked && (
          <p className="pk-storage-note pk-storage-warn">
            {text('有任务正在使用临时文件，完成后再清理', 'A task is using temporary files. Try again after it finishes.', '一時ファイルを使用中のタスクがあります。完了後に整理してください。')}
          </p>
        )}
        {clearOutcome?.kind === 'freed' && (
          <p className="pk-storage-status" role="status">
            {clearOutcome.skipped > 0
              ? text(
                `已释放 ${formatBytes(clearOutcome.freedBytes)} · 已清理 ${clearOutcome.cleared} 项 · 跳过 ${clearOutcome.skipped} 项`,
                `Freed ${formatBytes(clearOutcome.freedBytes)} · Cleared: ${clearOutcome.cleared} · Skipped: ${clearOutcome.skipped}`,
                `${formatBytes(clearOutcome.freedBytes)} を解放 · 整理 ${clearOutcome.cleared} 件 · スキップ ${clearOutcome.skipped} 件`,
              )
              : text(
                `已释放 ${formatBytes(clearOutcome.freedBytes)} · 已清理 ${clearOutcome.cleared} 项`,
                `Freed ${formatBytes(clearOutcome.freedBytes)} · Cleared: ${clearOutcome.cleared}`,
                `${formatBytes(clearOutcome.freedBytes)} を解放 · 整理 ${clearOutcome.cleared} 件`,
              )}
          </p>
        )}
        {clearOutcome?.kind === 'temp-busy' && (
          <p className="stage-set-error" role="alert">{text('有任务正在使用临时文件，稍后再试', 'A task is using temporary files. Try again later.', '一時ファイルを使用中のタスクがあります。後で再試行してください。')}</p>
        )}
        {clearOutcome?.kind === 'failed' && (
          <p className="stage-set-error" role="alert">{text('清理缓存失败，请稍后重试', 'Could not clear the cache. Try again later.', 'キャッシュを整理できませんでした。後でもう一度お試しください。')}</p>
        )}
      </section>

      <section className="pk-storage-card" aria-label={text('旧版数据与数据库版本', 'Data version', 'データバージョン')}>
        <div className="pk-storage-head">
          <span className="pk-storage-mark" aria-hidden="true"><Database size={18} /></span>
          <div className="pk-storage-head-text">
            <h2 className="pk-storage-h2">{text('旧版数据与数据库版本', 'Legacy data & database version', '旧データとデータベースバージョン')}</h2>
          </div>
        </div>
        {version.data === null && version.loading && (
          <p className="pk-storage-loading" role="status">
            <RefreshCw size={15} className="pk-storage-spin" aria-hidden="true" />
            {text('正在读取数据版本…', 'Reading data version…', 'データバージョンを読み込み中…')}
          </p>
        )}
        {version.data !== null && (
          <p className="pk-storage-version pi-num">
            {text(
              `当前数据版本 v${version.data.schemaVersion}（支持到 v${version.data.supportedSchema}）`,
              `Current data version v${version.data.schemaVersion} (supports up to v${version.data.supportedSchema})`,
              `現在のデータバージョン v${version.data.schemaVersion}（対応上限 v${version.data.supportedSchema}）`,
            )}
          </p>
        )}
        {version.error && (
          <div className="pk-storage-error-row">
            <p className="stage-set-error" role="alert">{text('数据版本读取失败', 'Could not read the data version', 'データバージョンを読み込めませんでした')}</p>
            <Button variant="secondary" size="sm" disabled={version.loading} onClick={() => void loadVersion()}>
              {text('重试', 'Retry', '再試行')}
            </Button>
          </div>
        )}
        <p className="pk-storage-note">
          {text(
            '应用只会自动把数据升级到它能支持的版本；遇到比应用更新的数据会在启动时拒绝打开并提示升级应用，不会降级或改写数据。',
            'Pagekin only upgrades data automatically to a version it supports. Data from a newer version is refused at startup with an upgrade prompt; it is never downgraded or rewritten.',
            'アプリは対応できるバージョンまでのみ自動でデータを更新します。アプリより新しいデータは起動時に開かず、アップグレードを案内します。ダウングレードや書き換えは行いません。',
          )}
        </p>
      </section>

      <section className="pk-storage-card" aria-label={text('应用信息', 'App info', 'アプリ情報')}>
        <div className="pk-storage-head">
          <span className="pk-storage-mark" aria-hidden="true"><ShieldCheck size={18} /></span>
          <div className="pk-storage-head-text">
            <h2 className="pk-storage-h2">{text('应用信息', 'App info', 'アプリ情報')}</h2>
          </div>
        </div>
        {appInfo.data === null && appInfo.loading && (
          <p className="pk-storage-loading" role="status">
            <RefreshCw size={15} className="pk-storage-spin" aria-hidden="true" />
            {text('正在读取应用信息…', 'Reading app info…', 'アプリ情報を読み込み中…')}
          </p>
        )}
        {appInfo.data !== null && (
          <div className="pk-storage-kv-list">
            <div className="pk-storage-kv">
              <span className="pk-storage-kv-label">{text('版本', 'Version', 'バージョン')}</span>
              <span className="pk-storage-kv-value pi-num">{appInfo.data.versionName} ({appInfo.data.versionCode})</span>
            </div>
            <div className="pk-storage-kv">
              <span className="pk-storage-kv-label">{text('安装渠道', 'Channel', 'インストール経路')}</span>
              <span className="pk-storage-kv-value">{channelLabel(appInfo.data.channel)}</span>
            </div>
            {appInfo.data.node && (
              <div className="pk-storage-kv">
                <span className="pk-storage-kv-label">{text('Node 版本', 'Node version', 'Node バージョン')}</span>
                <span className="pk-storage-kv-value pi-num">{appInfo.data.node}</span>
              </div>
            )}
            {appInfo.data.protocol && (
              <div className="pk-storage-kv">
                <span className="pk-storage-kv-label">{text('通信协议', 'Protocol', '通信プロトコル')}</span>
                <span className="pk-storage-kv-value pi-num">{appInfo.data.protocol}</span>
              </div>
            )}
          </div>
        )}
        {appInfo.error && (
          <div className="pk-storage-error-row">
            <p className="stage-set-error" role="alert">{text('应用信息读取失败', 'Could not read app info', 'アプリ情報を読み込めませんでした')}</p>
            <Button variant="secondary" size="sm" disabled={appInfo.loading} onClick={() => void loadAppInfo()}>
              {text('重试', 'Retry', '再試行')}
            </Button>
          </div>
        )}
      </section>

      <section className="pk-storage-card" aria-label={text('数据位置与安全', 'Data location & safety', 'データの保存場所と安全性')}>
        <h2 className="pk-storage-h2">{text('数据位置与安全', 'Data location & safety', 'データの保存場所と安全性')}</h2>
        <p className="pk-storage-note">
          {text(
            '作品、设定、版本、知识库和日志保存在应用私有目录；卸载应用会一并清除，请先导出备份。',
            'Books, settings, versions, the knowledge base and logs are kept in the app’s private directory. Uninstalling the app removes them all, so export a backup first.',
            '作品・設定・バージョン・ナレッジベース・ログはアプリのプライベートディレクトリに保存されます。アンインストールするとすべて削除されるため、先にバックアップを書き出してください。',
          )}
        </p>
        <p className="pk-storage-note">
          {text(
            '系统自动备份已关闭，API Key 等凭据加密保存在系统密钥库中；备份与迁移只通过应用内便携归档或 WebDAV 进行。',
            'System auto backup is off, and credentials such as API keys are encrypted in the system keystore. Backups and migration go only through in-app portable archives or WebDAV.',
            'OS の自動バックアップは無効で、API キーなどの認証情報はシステムのキーストアに暗号化して保存されます。バックアップと移行はアプリ内のポータブルアーカイブまたは WebDAV のみで行います。',
          )}
        </p>
      </section>

      <section className="pk-storage-card" aria-label={text('备份、导出与高级设置', 'Backup, export & advanced settings', 'バックアップ・書き出し・詳細設定')}>
        <h2 className="pk-storage-h2">{text('备份、导出与高级设置', 'Backup, export & advanced settings', 'バックアップ・書き出し・詳細設定')}</h2>
        <div className="pk-storage-entry">
          <div className="pk-storage-entry-text">
            <p className="pk-storage-entry-title">{text('网络代理', 'Network proxy', 'ネットワークプロキシ')}</p>
            <p className="pk-storage-note">{text('连接模型服务需要经过代理时在这里设置，所有 AI 请求都会走它。', 'Set this when model services must be reached through a proxy. Every AI request goes through it.', 'モデルサービスへの接続にプロキシが必要な場合は、ここで設定します。すべての AI リクエストがこのプロキシを経由します。')}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => showSettingsPage('proxy')}>
            {text('打开网络代理', 'Open network proxy', 'プロキシ設定を開く')}
          </Button>
        </div>
        <div className="pk-storage-entry">
          <div className="pk-storage-entry-text">
            <p className="pk-storage-entry-title">{text('备份与恢复', 'Backup & restore', 'バックアップと復元')}</p>
            <p className="pk-storage-note">{text('本机便携存档与 WebDAV 备份在「项目备份」；恢复时总是另存为一份新的作品副本。', 'Local portable archives and WebDAV backup live under Project backup; restoring always creates a new copy of the book.', 'ローカルのポータブルアーカイブと WebDAV バックアップは「プロジェクトのバックアップ」にあります。復元は常に新しい作品コピーを作成します。')}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => showSettingsPage('backup')}>
            {text('打开项目备份', 'Open project backup', 'プロジェクトのバックアップを開く')}
          </Button>
        </div>
        <div className="pk-storage-entry">
          <div className="pk-storage-entry-text">
            <p className="pk-storage-entry-title">{text('导出作品', 'Export book', '作品を書き出す')}</p>
            <p className="pk-storage-note">
              {hasProject
                ? text('导出合并 Markdown、分章 Markdown 或纯文本 TXT，不会修改作品数据。', 'Export merged Markdown, per-chapter Markdown or plain TXT without changing your data.', '結合 Markdown・章別 Markdown・プレーンテキスト TXT を書き出します。作品データは変更しません。')
                : text('打开一部作品后可以导出正文；导出不会修改作品数据。', 'Open a book to export its text; exporting never changes your data.', '作品を開くと本文を書き出せます。書き出しで作品データは変更されません。')}
            </p>
          </div>
          {hasProject
            ? (
              <Button variant="secondary" size="sm" onClick={() => leaveSettingsThen(() => useLayoutStore.getState().openExport())}>
                {text('打开导出', 'Open export', '書き出しを開く')}
              </Button>
            )
            : <p className="pk-storage-note pk-storage-entry-hint">{text('先在书房打开一部作品，再回来导出。', 'Open a book in the library first, then come back to export.', '先に本棚で作品を開いてから、書き出しを開いてください。')}</p>}
        </div>
        <p className="pk-storage-note">
          {text('本页不会一键清空全部数据；删除作品请到书房，清除生成内容请到作品菜单。', 'This page never wipes all data at once. Delete books in the library and clear generated content from the book menu.', 'このページから全データを一括消去することはできません。作品の削除は本棚、生成内容の消去は作品メニューから行います。')}
        </p>
      </section>

      <MobileDialogFrame
        open={confirmOpen}
        onOpenChange={open => { if (!open && !clearing) setConfirmOpen(false) }}
        onClose={() => { if (!clearing) setConfirmOpen(false) }}
        title={text('清理缓存与临时文件？', 'Clear cache and temporary files?', 'キャッシュと一時ファイルを整理しますか？')}
        sheetClassName="pk-storage-confirm-sheet"
        dismissOnScrim={!clearing}
        keepOnOutsideClick={clearing}
        footer={(
          <>
            <Button variant="secondary" disabled={clearing} onClick={() => setConfirmOpen(false)}>
              {text('取消', 'Cancel', 'キャンセル')}
            </Button>
            <Button variant="primary" disabled={clearing} onClick={() => void clearCache()}>
              {clearing ? text('清理中…', 'Clearing…', '整理中…') : text('确认清理', 'Clear cache', '整理する')}
            </Button>
          </>
        )}
      >
        <p className="pk-storage-confirm-text">{confirmMessage}</p>
      </MobileDialogFrame>
    </div>
  )
}
