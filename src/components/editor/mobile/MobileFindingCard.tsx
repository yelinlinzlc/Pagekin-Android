import { Check, CircleCheck, CornerDownRight } from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../../stores/locale-store'
import '../../../styles/mobile-editor.css'

export interface MobileFindingCardProps {
  /** 序号：数字自动补零（1 → 01），字符串原样显示 */
  index: number | string
  /** 类别（如「节奏」「人物」「设定」） */
  tag: string
  /** 级别：suggest 默认黛蓝标签；warn 橙；danger 朱色 */
  level?: 'suggest' | 'warn' | 'danger' | string
  text: string
  quote?: string
  advice?: string
  selected?: boolean
  ignored?: boolean
  /** 原文是否还能定位（false 时显示「原文已改动，无法定位」） */
  locatable?: boolean
  onToggle?: (next: boolean) => void
  onLocate?: () => void
  onIgnore?: () => void
  onRestore?: () => void
  onEdit?: () => void
  className?: string
}

function formatIndex(index: number | string): string {
  if (typeof index === 'number') return String(index).padStart(2, '0')
  return index
}

/**
 * 移动端审稿意见卡（D3-5 加分项 / 08 §5.4 FindingCard）。
 * 纯展示组件：整卡选择通过 48×48 勾选控件（role=checkbox）触发 onToggle；引文「定位」触发 onLocate。
 */
export function MobileFindingCard({
  index,
  tag,
  level = 'suggest',
  text,
  quote,
  advice,
  selected = false,
  ignored = false,
  locatable = true,
  onToggle,
  onLocate,
  onIgnore,
  onRestore,
  onEdit,
  className,
}: MobileFindingCardProps) {
  const textOf = useLocaleStore(s => s.text)
  const displayIndex = formatIndex(index)
  const tagModifier = level === 'warn' ? 'warn' : level === 'danger' ? 'danger' : 'accent'
  const selectionLabel = ignored
    ? textOf('已忽略', 'Ignored', '無視済み')
    : selected
      ? textOf('已选', 'Selected', '選択済み')
      : textOf('未选', 'Not selected', '未選択')
  const ariaLabel = `${textOf('审稿意见', 'Review finding', 'レビュー指摘')} ${displayIndex}，${tag}，${selectionLabel}`

  return (
    <article
      className={clsx('pk-me-finding', className)}
      data-selected={selected && !ignored ? true : undefined}
      data-ignored={ignored || undefined}
      aria-label={ariaLabel}
    >
      <div className="pk-me-finding-main">
        <header className="pk-me-finding-head">
          <span className="pk-me-finding-index" aria-hidden="true">{displayIndex}</span>
          <span className={clsx('pk-me-chip', `pk-me-chip--${tagModifier}`)}>{tag}</span>
          {ignored && <span className="pk-me-chip pk-me-chip--neutral">{textOf('已忽略', 'Ignored', '無視済み')}</span>}
        </header>

        <p className="pk-me-finding-text">{text}</p>

        {quote && (
          <blockquote className="pk-me-finding-quote">
            <span className="pk-me-finding-quote-label">{textOf('原文引用', 'Quoted passage', '原文の引用')}</span>
            <span>{quote}</span>
            {!locatable && (
              <span className="pk-me-finding-unlocatable">
                {textOf('原文已改动，无法定位', 'The passage has changed and cannot be located.', '原文が変更されたため特定できません。')}
              </span>
            )}
            {!ignored && onLocate && (
              <button
                type="button"
                className="pk-me-finding-action"
                disabled={!locatable}
                onClick={onLocate}
              >
                <CornerDownRight size={15} aria-hidden="true" />
                {textOf('定位', 'Locate', '位置へ移動')}
              </button>
            )}
          </blockquote>
        )}

        {advice && (
          <p className="pk-me-finding-advice">
            <CircleCheck size={14} aria-hidden="true" />
            <span>{advice}</span>
          </p>
        )}

        {(onEdit || onIgnore || (ignored && (onRestore || onToggle))) && (
          <footer className="pk-me-finding-foot">
            {onEdit && !ignored && (
              <button type="button" className="pk-me-finding-action" onClick={onEdit}>
                {textOf('编辑意见', 'Edit finding', '指摘を編集')}
              </button>
            )}
            {!ignored && onIgnore && (
              <button type="button" className="pk-me-finding-action pk-me-finding-action--muted" onClick={onIgnore}>
                {textOf('忽略', 'Ignore', '無視')}
              </button>
            )}
            {ignored && (
              <button
                type="button"
                className="pk-me-finding-action pk-me-finding-action--muted"
                onClick={onRestore ?? (() => onToggle?.(false))}
              >
                {textOf('恢复', 'Restore', '元に戻す')}
              </button>
            )}
          </footer>
        )}
      </div>

      {!ignored && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`${textOf('选择意见', 'Select finding', '指摘を選択')} ${displayIndex}：${tag}`}
          className="pk-me-finding-toggle"
          onClick={() => onToggle?.(!selected)}
        >
          <span className="pk-me-finding-check" aria-hidden="true">
            {selected && <Check size={15} strokeWidth={2.8} />}
          </span>
        </button>
      )}
    </article>
  )
}

export default MobileFindingCard
