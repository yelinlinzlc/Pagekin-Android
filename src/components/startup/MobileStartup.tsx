import { useState } from 'react'
import { BookOpen, Check, Circle, LoaderCircle, RefreshCw, RotateCcw, X } from 'lucide-react'
import { APP_BRAND } from '../../shared/brand'
import type { FileHelperPlatform } from '../../shared/file-helper'
import { useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import '../../styles/mobile-misc.css'

export type StartupStepState = 'pending' | 'active' | 'done' | 'failed'

export interface StartupStep {
  key: string
  label: string
  state: StartupStepState
}

function Brand({ subtitle }: { subtitle?: string }) {
  const text = useLocaleStore(s => s.text)
  return (
    <header className="pk-ms-brand">
      <span className="pk-ms-seal" aria-hidden="true"><BookOpen size={24} strokeWidth={1.6} /></span>
      <div className="pk-ms-brand-text">
        <p className="pk-ms-brand-name">{text(`${APP_BRAND.zhName} ${APP_BRAND.enName}`, APP_BRAND.enName, APP_BRAND.enName)}</p>
        {subtitle && <p className="pk-ms-brand-sub">{subtitle}</p>}
      </div>
    </header>
  )
}

function StepList({ steps }: { steps: readonly StartupStep[] }) {
  const text = useLocaleStore(s => s.text)
  return (
    <ol className="pk-ms-steps" aria-label={text('启动过程', 'Startup steps', '起動の手順')}>
      {steps.map(step => (
        <li key={step.key} className="pk-ms-step" data-state={step.state} aria-current={step.state === 'active' ? 'step' : undefined}>
          <span className="pk-ms-step-mark" aria-hidden="true">
            {step.state === 'done' && <Check size={14} strokeWidth={2.2} />}
            {step.state === 'failed' && <X size={14} strokeWidth={2.2} />}
            {step.state === 'active' && <LoaderCircle size={14} className="pk-ms-spin" />}
            {step.state === 'pending' && <Circle size={10} strokeWidth={1.6} />}
          </span>
          <span className="pk-ms-step-label">{step.label}</span>
          <span className="pk-ms-step-state">
            {step.state === 'done' && text('完成', 'Done', '完了')}
            {step.state === 'active' && text('进行中', 'In progress', '進行中')}
            {step.state === 'failed' && text('未完成', 'Failed', '未完了')}
            {step.state === 'pending' && text('等待', 'Waiting', '待機中')}
          </span>
        </li>
      ))}
    </ol>
  )
}

function PrivacyLine() {
  const text = useLocaleStore(s => s.text)
  return <p className="pk-ms-privacy">{text('作品与密钥只保存在这台设备上', 'Books and keys stay on this device only', '作品とキーはこの端末にのみ保存されます')}</p>
}

export function MobileStartupPending({
  theme, phaseTitle, steps, explanation, unfinishedRuns, slow, canEnterLibrary, onEnterLibrary,
}: {
  theme: string
  phaseTitle: string
  steps: readonly StartupStep[]
  explanation: string
  unfinishedRuns: number
  slow: boolean
  canEnterLibrary: boolean
  onEnterLibrary: () => void
}) {
  const text = useLocaleStore(s => s.text)
  return (
    <main className="paper-ink pk-ms" data-theme={theme} data-mobile="true" aria-busy="true">
      <div className="pk-ms-inner">
        <Brand subtitle={text('准备写作环境', 'Preparing your writing space', '執筆環境を準備中')} />
        <section className="pk-ms-card" aria-label={text('启动过程', 'Startup progress', '起動の進行')}>
          <h1 className="pk-ms-title">{phaseTitle}</h1>
          <div aria-live="polite">
            <StepList steps={steps} />
          </div>
          <p className="pk-ms-explain" role="status">{explanation}</p>
          {unfinishedRuns > 0 && (
            <p className="pk-ms-runs">
              {text(
                `有 ${unfinishedRuns} 个未完成的写作，可在运行中心查看`,
                `${unfinishedRuns} unfinished writing ${unfinishedRuns === 1 ? 'run' : 'runs'} can be checked in Run.`,
                `未完了の執筆が${unfinishedRuns}件あります。実行センターで確認できます。`,
              )}
            </p>
          )}
        </section>
        {slow && (
          <section className="pk-ms-slow" role="status">
            <p className="pk-ms-slow-text">{text('仍在准备，可以进入书房等待', 'Still preparing — you can wait in the library', 'まだ準備中です。本棚で待つこともできます')}</p>
            <Button variant="secondary" disabled={!canEnterLibrary} onClick={onEnterLibrary}>
              {text('进入书房', 'Enter library', '本棚へ')}
            </Button>
            {!canEnterLibrary && (
              <p className="pk-ms-hint">{text('宿主就绪后才可进入书房。', 'The library becomes available once the host is ready.', 'ホストの準備ができてから本棚に入れます。')}</p>
            )}
          </section>
        )}
        <PrivacyLine />
      </div>
    </main>
  )
}

export function MobileStartupBlocked({
  theme, steps, reason, note, detailCode, onRetry, onReset,
}: {
  theme: string
  steps: readonly StartupStep[]
  reason: string
  note: string
  detailCode?: string
  onRetry: () => void
  onReset: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const [detailsOpen, setDetailsOpen] = useState(false)
  return (
    <main className="paper-ink pk-ms" data-theme={theme} data-mobile="true">
      <div className="pk-ms-inner">
        <Brand subtitle={text('准备写作环境', 'Preparing your writing space', '執筆環境を準備中')} />
        <section className="pk-ms-card pk-ms-error" aria-labelledby="pk-ms-blocked-title">
          <h1 id="pk-ms-blocked-title" className="pk-ms-title">{text('启动尚未完成', 'Startup is incomplete', '起動が完了していません')}</h1>
          <p role="alert" className="pk-ms-alert">{reason}</p>
          <p className="pk-ms-note">{note}</p>
        </section>
        <StepList steps={steps} />
        <div className="pk-ms-actions">
          <Button variant="primary" onClick={onRetry}><RefreshCw size={15} aria-hidden="true" />{text('重新检查', 'Check again', '再確認')}</Button>
          <Button variant="secondary" onClick={onReset}><RotateCcw size={15} aria-hidden="true" />{text('重置外观偏好为默认（不影响其它配置）', 'Reset appearance preferences to defaults (other settings are kept)', '外観だけを初期設定に戻す')}</Button>
        </div>
        {detailCode && (
          <div className="pk-ms-details">
            <button type="button" className="pk-ms-details-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(value => !value)}>
              {detailsOpen ? text('收起详情', 'Hide details', '詳細を閉じる') : text('查看详情', 'View details', '詳細を表示')}
            </button>
            {detailsOpen && (
              <div className="pk-ms-details-body" role="region" aria-label={text('启动详情', 'Startup details', '起動の詳細')}>
                <p>{text('错误码：', 'Error code: ', 'エラーコード：')}<code>{detailCode}</code></p>
                <p>{text('这里只显示脱敏错误码，不含密钥或正文。', 'Only redacted error codes are shown here. No keys or prose.', 'ここには伏せ字済みのエラーコードだけを表示します。キーや本文は含みません。')}</p>
              </div>
            )}
          </div>
        )}
        <PrivacyLine />
      </div>
    </main>
  )
}

export function MobileStartupVersionGate({
  theme, projectName, onCheckUpdate, onEnterLibrary,
}: {
  theme: string
  projectName?: string
  onCheckUpdate: () => void
  onEnterLibrary: () => void
}) {
  const text = useLocaleStore(s => s.text)
  return (
    <main className="paper-ink pk-ms pk-ms-gate" data-theme={theme} data-mobile="true">
      <div className="pk-ms-inner">
        <Brand subtitle={text('准备写作环境', 'Preparing your writing space', '執筆環境を準備中')} />
        <section className="pk-ms-card pk-ms-gate-card" role="dialog" aria-modal="true" aria-labelledby="pk-ms-gate-title">
          <h1 id="pk-ms-gate-title" className="pk-ms-title pk-ms-gate-title">
            {text(
              '这部作品由更高版本的书童创建。请先升级应用，数据不会被改动。',
              'This book was created by a newer version of Pagekin. Update the app first; your data will not be changed.',
              'この作品は新しいバージョンの Pagekin で作成されています。先にアプリを更新してください。データは変更されません。',
            )}
          </h1>
          {projectName && <p className="pk-ms-note">{text(`作品：《${projectName}》`, `Book: “${projectName}”`, `作品：『${projectName}』`)}</p>}
          <div className="pk-ms-actions">
            <Button variant="primary" onClick={onCheckUpdate}>{text('检查更新', 'Check for updates', '更新を確認')}</Button>
            <Button variant="secondary" onClick={onEnterLibrary}>{text('进入书房', 'Enter library', '本棚へ')}</Button>
          </div>
        </section>
        <PrivacyLine />
      </div>
    </main>
  )
}

export function MobileMissingFileHelper({
  theme, platform, guideFailed, onOpenGuide, onEnter,
}: {
  theme: string
  platform: FileHelperPlatform
  guideFailed: boolean
  onOpenGuide: () => void
  onEnter: () => void
}) {
  const text = useLocaleStore(s => s.text)
  return (
    <main className="paper-ink pk-ms" data-theme={theme} data-mobile="true">
      <div className="pk-ms-inner">
        <Brand subtitle={text('准备写作环境', 'Preparing your writing space', '執筆環境を準備中')} />
        <section className="pk-ms-card">
          <h1 className="pk-ms-title">{text('书童少了一个文件', 'Pagekin is missing a file', 'Pagekin のファイルが足りません')}</h1>
          <p role="alert" className="pk-ms-alert">
            {platform === 'win32'
              ? text('文件助手可能被杀毒软件隔离了。请恢复并信任它，或重装书童。', 'Antivirus software may have quarantined the file helper. Restore and trust it, or reinstall Pagekin.', 'ファイル補助プログラムがウイルス対策ソフトに隔離された可能性があります。復元して信頼済みにするか、Pagekin を再インストールしてください。')
              : text('书童的文件助手不见了。请重新安装书童。', 'Pagekin’s file helper is missing. Reinstall Pagekin.', 'Pagekin のファイル補助プログラムが見つかりません。Pagekin を再インストールしてください。')}
          </p>
          <p className="pk-ms-note">{text('作品还在，手写的照常保存。AI 写作、导入、导出暂时用不了。', 'Your books are safe and what you write still saves. AI writing, import, and export won’t work for now.', '作品は残っていて、自分で書いた内容は保存できます。AI 執筆、取り込み、書き出しは今は使えません。')}</p>
          {guideFailed && <p role="status" className="pk-ms-status">{text('没能打开浏览器，请再试一次。', 'Could not open your browser. Try again.', 'ブラウザーを開けませんでした。もう一度お試しください。')}</p>}
          <div className="pk-ms-actions">
            <Button variant="primary" onClick={onOpenGuide}>{text('查看解决办法', 'See how to fix it', '対処方法を見る')}</Button>
            <Button variant="secondary" onClick={onEnter}>{text('先进书房', 'Go to library anyway', 'このまま本棚へ')}</Button>
          </div>
        </section>
        <PrivacyLine />
      </div>
    </main>
  )
}
