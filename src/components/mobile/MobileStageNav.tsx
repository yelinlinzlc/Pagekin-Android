import {
  Activity, ArrowLeft, BookMarked, BookOpen, Check, CircleDashed, LoaderCircle, MoreHorizontal, Pause, Settings,
  type LucideIcon,
} from 'lucide-react'
import type { LocalizedText } from '../../i18n/core'
import { useLocaleStore } from '../../stores/locale-store'
import type { WorkStage } from '../../stores/navigation/navigation-intents'
import type { StageLocation, StageProgress, StageStatus } from '../../stores/navigation/stage-progress'
import { ProgressRing } from '../stage/ProgressRing'
import { STAGE_NAMES } from '../stage/stage-text'
import { Menu, type MenuGroupSpec } from '../ui/Menu'
import { mobileStageSummary } from './mobile-stage-text'

/** 四阶段固定顺序，与桌面 StageSpine / 原型 StageRail 一致；不因数据未就绪少渲染节点。 */
const STAGE_ORDER: readonly WorkStage[] = ['setup', 'architecture', 'blueprint', 'manuscript']
const TODO: StageProgress = { state: 'todo' }

function stageStateLabel(state: StageProgress['state'], text: LocalizedText): string {
  if (state === 'done') return text('已完成', 'Done', '完了')
  if (state === 'todo') return text('未开始', 'Not started', '未開始')
  return text('进行中', 'In progress', '進行中')
}

/* ============================================================
   MobileTopBar：返回 · 书名/标题 · 副标题 · 运行胶囊占位 · 资料 · 更多
   ============================================================ */

export interface MobileTopBarProps {
  title: string
  subtitle?: string
  /** 缺省为根页变体：不渲染返回按钮，标题放大并靠左 */
  onBack?: () => void
  backLabel?: string
  /** 运行胶囊占位：仅在运行中传入短文案（单章标题 /「N 项运行中」）；点击打开运行页 */
  runLabel?: string
  onRun?: () => void
  /** 资料入口（BookMarked）：D3-3 由 StageShell 接到 MobileResourceSheet 作品资料抽屉 */
  onReference?: () => void
  referenceLabel?: string
  /** 更多：StageShell 移动壳传 onMore 打开 MobileWorkMenuSheet 底部抽屉；独立使用/旧调用仍可传 workMenu 复用 Menu */
  workMenu?: readonly MenuGroupSpec[]
  workMenuLabel?: string
  onMore?: () => void
  moreLabel?: string
  /** 顶栏下方紧跟阶段轨：由壳层 JS 传入，不依赖 :has(+ .pk-m-rail)（兼容 WebView 104） */
  railBelow?: boolean
}

export function MobileTopBar({
  title, subtitle, onBack, backLabel, runLabel, onRun, onReference, referenceLabel, workMenu, workMenuLabel, onMore, moreLabel, railBelow,
}: MobileTopBarProps) {
  const text = useLocaleStore(s => s.text)
  const moreAria = workMenuLabel ?? moreLabel ?? text('作品菜单', 'Book menu', '作品メニュー')
  return (
    <header className="pk-m-topbar" data-root={onBack ? undefined : true} data-rail-below={railBelow || undefined}>
      {onBack && (
        <button type="button" className="pk-m-iconbtn" aria-label={backLabel ?? text('返回', 'Back', '戻る')} onClick={onBack}>
          <ArrowLeft size={22} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
      <div className="pk-m-topbar-main">
        <div className="pk-m-topbar-title" title={title}>{title}</div>
        {subtitle ? <div className="pk-m-topbar-sub" title={subtitle}>{subtitle}</div> : null}
      </div>
      <div className="pk-m-topbar-actions">
        {runLabel && onRun && (
          <button type="button" className="pk-m-run-capsule" aria-label={runLabel} title={runLabel} onClick={onRun}>
            <LoaderCircle size={13} className="pk-m-spin" aria-hidden="true" />
            <span className="pk-m-run-capsule-label">{runLabel}</span>
          </button>
        )}
        {onReference && (
          <button
            type="button"
            className="pk-m-iconbtn"
            aria-label={referenceLabel ?? text('作品资料', 'Reference', '作品の資料')}
            aria-haspopup="dialog"
            onClick={onReference}
          >
            <BookMarked size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        {workMenu ? (
          <Menu
            label={moreAria}
            align="end"
            trigger={{ className: 'pk-m-iconbtn pk-m-more-trigger', content: <MoreHorizontal size={22} strokeWidth={1.75} aria-hidden="true" /> }}
            groups={workMenu}
          />
        ) : onMore ? (
          <button type="button" className="pk-m-iconbtn" aria-label={moreAria} aria-haspopup="dialog" onClick={onMore}>
            <MoreHorizontal size={22} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </header>
  )
}

/* ============================================================
   MobileStageRail：设定 / 架构 / 蓝图 / 正文 四阶段横向轨
   ============================================================ */

export interface MobileStageRailProps {
  stages: readonly StageStatus[]
  location: StageLocation | null
  onStage: (stage: WorkStage) => void
  /** 阶段内任务运行中：当前阶段进度环慢转 */
  generating?: boolean
  /** 生成中进度文案（如「生成中 37%」），仅覆盖当前阶段摘要 */
  generatingLabel?: string
}

function RailMark({ progress, current, spinning }: { progress: StageProgress; current: boolean; spinning: boolean }) {
  if (!current && progress.state === 'done') {
    return (
      <span className="pk-m-rail-mark pk-m-rail-mark--done">
        <Check size={12} strokeWidth={2.6} aria-hidden="true" />
      </span>
    )
  }
  if (!current && progress.state === 'todo') {
    return (
      <span className="pk-m-rail-mark pk-m-rail-mark--todo">
        <CircleDashed size={20} strokeWidth={1.5} aria-hidden="true" />
      </span>
    )
  }
  // 当前阶段始终画进度环（done=满环、active=按比例、todo=空环）；非当前但进行中同样按比例
  const ratio = progress.state === 'done' ? 1 : progress.state === 'active' ? Math.min(1, Math.max(0, progress.ratio)) : 0
  return (
    <span className="pk-m-rail-mark pk-m-rail-mark--ring" data-spin={spinning || undefined}>
      <ProgressRing size={20} stroke={2.5} ratio={ratio} />
    </span>
  )
}

export function MobileStageRail({ stages, location, onStage, generating = false, generatingLabel }: MobileStageRailProps) {
  const text = useLocaleStore(s => s.text)
  const activeStage = location?.kind === 'stage' ? location.stage : null
  const flowLabel = text('创作流程', 'Writing flow', '執筆工程')
  return (
    <div className="pk-m-rail" role="tablist" aria-label={flowLabel}>
      {STAGE_ORDER.map(stage => {
        const status = stages.find(candidate => candidate.stage === stage)
        const progress = status?.progress ?? TODO
        const current = activeStage === stage
        const summary = !status
          ? text('未开始', 'Not started', '未開始')
          : current && generating && generatingLabel ? generatingLabel : mobileStageSummary(status, text)
        const name = text(...STAGE_NAMES[stage])
        const stateLabel = stageStateLabel(progress.state, text)
        return (
          <button
            key={stage}
            type="button"
            role="tab"
            className="pk-m-rail-step"
            data-stage={stage}
            data-state={progress.state}
            data-active={current || undefined}
            aria-selected={current}
            aria-label={`${name}，${stateLabel}，${summary}`}
            onClick={() => onStage(stage)}
          >
            <span className="pk-m-rail-line">
              <RailMark progress={progress} current={current} spinning={current && generating} />
              <span className="pk-m-rail-name">{name}</span>
            </span>
            <span className="pk-m-rail-meta">{summary}</span>
          </button>
        )
      })}
    </div>
  )
}

/* ============================================================
   MobileBottomNav：书房 / 运行 / 设置（根页壳）
   ============================================================ */

export type MobileRootTab = 'library' | 'run' | 'settings'

/** 运行角标占位：进行中数量（脉冲数字）、暂停（灰胶囊）、失败待处理（朱点） */
export interface MobileRunBadge {
  count?: number
  paused?: boolean
  failed?: boolean
}

export interface MobileBottomNavProps {
  active: MobileRootTab | null
  runBadge?: MobileRunBadge
  onLibrary: () => void
  onRun: () => void
  onSettings: () => void
}

export function MobileBottomNav({ active, runBadge, onLibrary, onRun, onSettings }: MobileBottomNavProps) {
  const text = useLocaleStore(s => s.text)
  const count = runBadge?.count ?? 0
  const runLabel = [
    count > 0
      ? text(`运行，${count} 个任务进行中`, `Run, ${count} in progress`, `実行、${count}件進行中`)
      : text('运行', 'Run', '実行'),
    runBadge?.paused ? text('有暂停的任务', 'Paused tasks', '一時停止中のタスクあり') : '',
    runBadge?.failed ? text('有失败的任务', 'Failed tasks', '失敗したタスクあり') : '',
  ].filter(Boolean).join('，')
  const items: ReadonlyArray<{ id: MobileRootTab; label: string; ariaLabel: string; Icon: LucideIcon; onClick: () => void }> = [
    { id: 'library', label: text('书房', 'Library', '本棚'), ariaLabel: text('书房', 'Library', '本棚'), Icon: BookOpen, onClick: onLibrary },
    { id: 'run', label: text('运行', 'Run', '実行'), ariaLabel: runLabel, Icon: Activity, onClick: onRun },
    { id: 'settings', label: text('设置', 'Settings', '設定'), ariaLabel: text('设置', 'Settings', '設定'), Icon: Settings, onClick: onSettings },
  ]
  return (
    <nav className="pk-m-bottomnav" aria-label={text('主导航', 'Main navigation', 'メインナビゲーション')}>
      {items.map(({ id, label, ariaLabel, Icon, onClick }) => {
        const selected = active === id
        return (
          <button
            key={id}
            type="button"
            className="pk-m-nav-item"
            data-tab={id}
            data-active={selected || undefined}
            aria-current={selected ? 'page' : undefined}
            aria-label={ariaLabel}
            onClick={onClick}
          >
            <span className="pk-m-nav-ic">
              <Icon size={24} strokeWidth={selected ? 2 : 1.75} aria-hidden="true" />
              {id === 'run' && count > 0 && (
                <span className="pk-m-nav-badge pk-m-nav-badge--count pk-m-nav-badge--pulse" aria-hidden="true">
                  {count > 99 ? '99+' : count}
                </span>
              )}
              {id === 'run' && count === 0 && runBadge?.paused && (
                <span className="pk-m-nav-badge pk-m-nav-badge--paused" aria-hidden="true">
                  <Pause size={10} fill="currentColor" aria-hidden="true" />
                </span>
              )}
              {id === 'run' && runBadge?.failed && <span className="pk-m-nav-badge pk-m-nav-badge--failed" aria-hidden="true" />}
            </span>
            <span className="pk-m-nav-label">{label}</span>
          </button>
        )
      })}
    </nav>
  )
}
