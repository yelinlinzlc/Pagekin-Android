import { ChevronRight, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { shownDailyGoal, useDailyGoalStore } from '../../stores/daily-goal-store'
import { useProjectStore } from '../../stores/project-store'
import { writingStatsHeadline, useWritingStats } from '../stage/use-writing-stats'
import { MobileSheet } from './MobileSheet'

export interface MobileWorkMenuRow {
  id: string
  label: string
  summary?: string
  Icon: LucideIcon
  tone?: 'danger'
  disabled?: boolean
  onSelect: () => void
}

export interface MobileWorkMenuGroup {
  id: string
  label?: string
  tone?: 'danger'
  items: readonly MobileWorkMenuRow[]
}

export interface MobileWorkMenuSheetProps {
  open: boolean
  onClose: () => void
  /** 抽屉标题（通常是《书名》或书名） */
  title: string
  /** 类型 · 章数 · 定稿进度 · 更新时间等上游可得信息 */
  subtitle?: string
  groups: readonly MobileWorkMenuGroup[]
}

/**
 * 移动端作品菜单底部抽屉（H-06 / 原型 SHEETS['work-menu']）：
 * - 行项由 StageShell 从现有 workMenu 分组映射 + 移动端写作统计/设置入口组成，保持原动作与确认流程
 * - 危险项独立分组、危险色文字与独立图标底色（不使用强调色）
 * - 点行先关闭抽屉再执行原动作；清除生成内容等危险动作的确认框随后再弹出，不叠两层模态
 */
export function MobileWorkMenuSheet({ open, onClose, title, subtitle, groups }: MobileWorkMenuSheetProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const writingLanguage = useProjectStore(s => s.currentProject?.novelConfig.writingLanguage)
  const goal = useDailyGoalStore(shownDailyGoal)
  const { stats } = useWritingStats(projectPath)
  const statsSummary = writingStatsHeadline(stats, goal, writingLanguage, locale, text)

  const choose = (item: MobileWorkMenuRow) => {
    if (item.disabled) return
    onClose()
    item.onSelect()
  }

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      className="pk-m-work-sheet"
      bodyClassName="pk-m-work-body"
    >
      <div className="pk-m-work-groups">
        {groups.map(group => (
          <section
            key={group.id}
            className={clsx('pk-m-work-group', group.tone === 'danger' && 'pk-m-work-group--danger')}
            data-group={group.id}
            data-tone={group.tone}
            aria-label={group.label}
          >
            {group.label ? <h3 className="pk-m-work-group-title">{group.label}</h3> : null}
            <div className="pk-m-work-list">
              {group.items.map(item => {
                const tone = item.tone ?? group.tone
                const summary = item.summary ?? (item.id === 'stats' ? statsSummary : undefined)
                const Icon = item.Icon
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="pk-m-work-item"
                    data-action={item.id}
                    data-tone={tone}
                    disabled={item.disabled}
                    onClick={() => choose(item)}
                  >
                    <span className="pk-m-work-ic" aria-hidden="true">
                      <Icon size={18} strokeWidth={1.75} />
                    </span>
                    <span className="pk-m-work-main">
                      <span className="pk-m-work-label">{item.label}</span>
                      {summary ? <span className="pk-m-work-summary">{summary}</span> : null}
                    </span>
                    <span className="pk-m-work-chev" aria-hidden="true">
                      <ChevronRight size={18} strokeWidth={1.75} />
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </div>
      <p className="pk-m-work-note">
        {text('作品操作与危险项都在这里；资料、导出与备份也可从顶栏「资料」进入。', 'Book actions and danger zone live here; reference, export and backup are also under Reference.', '作品の操作と危険な項目はここにまとまっています。資料・書き出し・バックアップは「作品の資料」からも開けます。')}
      </p>
    </MobileSheet>
  )
}
