import { Check } from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../../stores/locale-store'
import '../../../styles/mobile-editor.css'

export type MobileDiffSegment = { text: string; kind?: 'plain' | 'del' | 'add' }
export type MobileDiffView = 'both' | 'old' | 'new'
export type MobileDiffStatus = 'pending' | 'accepted' | 'kept' | 'edit' | 'regenerating' | 'failed'

export interface MobileDiffCardProps {
  /** 头部标题，如「第 2 段」「批注 1 · 林岚的疲惫感」 */
  title: string
  /** 批注原文 / 意见引文（可选，显示在标题下） */
  quote?: string
  /** 原稿分段（'del' 显示红删；未传时退回 oldText） */
  oldSegments?: readonly MobileDiffSegment[]
  oldText?: string
  /** 修稿分段（'add' 显示绿增；未传时退回 newText） */
  newSegments?: readonly MobileDiffSegment[]
  newText?: string
  /** 空侧占位文案（可选，对应段落为空时显示） */
  oldPlaceholder?: string
  newPlaceholder?: string
  /** both=上下两块原稿/修稿（08 默认）；old/new=原型原文/修稿切换 */
  view?: MobileDiffView
  onChangeView?: (view: 'old' | 'new') => void
  status?: MobileDiffStatus
  /** 覆盖「正在重新生成…」文案 */
  busyText?: string
  error?: string | null
  onKeep?: () => void
  onAccept?: () => void
  /** 已决定后点「更改」 */
  onChangeDecision?: () => void
  onEdit?: () => void
  onRegenerate?: () => void
  onRetry?: () => void
  onCancelBusy?: () => void
  /** 全局禁用所有动作（如提交中） */
  disabled?: boolean
  /** 覆盖默认按钮文案（可选，不传保持 D3-5 默认文案） */
  keepLabel?: string
  acceptLabel?: string
  editLabel?: string
  regenerateLabel?: string
  changeLabel?: string
  /** 已决定后仍并排显示保留/接受两个按钮，用 aria-pressed 标出当前选择（默认 false：显示「更改」） */
  showChoices?: boolean
  /** 显示图例（红删/绿增） */
  showLegend?: boolean
  className?: string
}

function plainSegments(value: string | undefined, kind: 'del' | 'add'): readonly MobileDiffSegment[] {
  return value ? [{ text: value, kind }] : []
}

/**
 * 移动端修稿/批注差异卡（D3-5 加分项 / 08 §5.4 DiffCard）。
 * 纯展示组件：不计算 diff、不提交，只按 props 渲染原稿/修稿分段、状态与决策回调。
 * 红删绿增同时带删除线/下划线与块标签（原稿/修稿），不只靠颜色区分。
 */
export function MobileDiffCard({
  title,
  quote,
  oldSegments,
  oldText,
  newSegments,
  newText,
  oldPlaceholder,
  newPlaceholder,
  view = 'both',
  onChangeView,
  status = 'pending',
  busyText,
  error = null,
  onKeep,
  onAccept,
  onChangeDecision,
  onEdit,
  onRegenerate,
  onRetry,
  onCancelBusy,
  disabled = false,
  keepLabel,
  acceptLabel,
  editLabel,
  regenerateLabel,
  changeLabel,
  showChoices = false,
  showLegend = false,
  className,
}: MobileDiffCardProps) {
  const text = useLocaleStore(s => s.text)
  const oldParts = oldSegments ?? plainSegments(oldText, 'del')
  const newParts = newSegments ?? plainSegments(newText, 'add')
  const busy = status === 'regenerating'
  const decided = status === 'accepted' || status === 'kept'
  const locked = disabled || busy
  const chipLabel = status === 'pending'
    ? text('待决定', 'Pending', '未決定')
    : status === 'accepted'
      ? text('已采用', 'Accepted', '採用済み')
      : status === 'kept'
        ? text('已保留', 'Kept original', '原文を保持')
        : status === 'edit'
          ? text('手动编辑', 'Manual edit', '手動編集')
          : status === 'regenerating'
            ? text('待重新生成', 'Regenerating', '再生成中')
            : text('生成失败', 'Failed', '生成失敗')
  const chipModifier = status === 'accepted' ? 'ok' : status === 'regenerating' ? 'accent' : status === 'failed' ? 'danger' : status === 'edit' ? 'accent' : 'neutral'

  const renderSegments = (segments: readonly MobileDiffSegment[], tone: 'old' | 'new') => segments.map((segment, index) => {
    const kind = segment.kind ?? 'plain'
    if (tone === 'old' && kind === 'del') {
      return <del key={index} className="pk-me-diff-del">{segment.text}</del>
    }
    if (tone === 'new' && kind === 'add') {
      return <ins key={index} className="pk-me-diff-add">{segment.text}</ins>
    }
    if (kind === 'del') return <del key={index} className="pk-me-diff-del">{segment.text}</del>
    if (kind === 'add') return <ins key={index} className="pk-me-diff-add">{segment.text}</ins>
    return <span key={index}>{segment.text}</span>
  })

  return (
    <article
      className={clsx('pk-me-diff', className)}
      data-status={status}
      aria-label={`${title} · ${chipLabel}`}
    >
      <header className="pk-me-diff-head">
        <span className="pk-me-diff-title" title={title}>{title}</span>
        <span className={clsx('pk-me-chip', `pk-me-chip--${chipModifier}`)}>
          {status === 'accepted' && <Check size={12} strokeWidth={2.4} aria-hidden="true" />}
          {chipLabel}
        </span>
      </header>

      {quote && <blockquote className="pk-me-diff-quote">{quote}</blockquote>}

      {onChangeView && (
        <div className="pk-me-diff-toggle" role="group" aria-label={text('对比视图', 'Comparison view', '比較表示')}>
          <button type="button" aria-pressed={view === 'old'} onClick={() => onChangeView('old')}>
            {text('原文', 'Original', '原文')}
          </button>
          <button type="button" aria-pressed={view === 'new'} onClick={() => onChangeView('new')}>
            {text('修稿', 'Revised', '修正稿')}
          </button>
        </div>
      )}

      {showLegend && (
        <div className="pk-me-diff-legend">
          <span className="pk-me-diff-legend-item"><i className="pk-me-diff-dot pk-me-diff-dot--del" aria-hidden="true" />{text('删除', 'Removed', '削除')}</span>
          <span className="pk-me-diff-legend-item"><i className="pk-me-diff-dot pk-me-diff-dot--add" aria-hidden="true" />{text('新增', 'Added', '追加')}</span>
        </div>
      )}

      {view !== 'new' && (
        <div className="pk-me-diff-block" data-block="old">
          <span className="pk-me-diff-label">{text('原稿', 'Original', '原文')}</span>
          <p className="pk-me-diff-text">
            {oldParts.length > 0
              ? renderSegments(oldParts, 'old')
              : <span className="pk-me-diff-placeholder">{oldPlaceholder ?? ''}</span>}
          </p>
        </div>
      )}

      {view !== 'old' && (
        <div className="pk-me-diff-block" data-block="new">
          <span className="pk-me-diff-label">{text('修稿', 'Revised', '修正稿')}</span>
          <p className="pk-me-diff-text">
            {newParts.length > 0
              ? renderSegments(newParts, 'new')
              : <span className="pk-me-diff-placeholder">{newPlaceholder ?? ''}</span>}
          </p>
        </div>
      )}

      {busy && (
        <p className="pk-me-diff-busy" role="status">{busyText ?? text('正在重新生成…', 'Regenerating…', '再生成中…')}</p>
      )}
      {error && <p className="pk-me-diff-error" role="alert">{error}</p>}
      {status === 'failed' && onRetry && (
        <div className="pk-me-diff-actions">
          <button type="button" className="pk-me-diff-btn pk-me-diff-btn--text" onClick={onRetry} disabled={disabled}>{text('重试', 'Retry', '再試行')}</button>
        </div>
      )}

      <div className="pk-me-diff-actions">
        {showChoices && (onKeep || onAccept) ? (
          <>
            <button type="button" className="pk-me-diff-btn" aria-pressed={status === 'kept'} onClick={onKeep} disabled={locked || !onKeep}>
              {keepLabel ?? text('保留原稿', 'Keep original', '原文を保持')}
            </button>
            <button type="button" className="pk-me-diff-btn" aria-pressed={status === 'accepted'} onClick={onAccept} disabled={locked || !onAccept}>
              {acceptLabel ?? text('采用修稿', 'Accept revision', '修正稿を採用')}
            </button>
          </>
        ) : status === 'pending' && (
          <>
            {onKeep && (
              <button type="button" className="pk-me-diff-btn" aria-pressed={false} onClick={onKeep} disabled={locked}>
                {keepLabel ?? text('保留原稿', 'Keep original', '原文を保持')}
              </button>
            )}
            {onAccept && (
              <button type="button" className="pk-me-diff-btn" aria-pressed={false} onClick={onAccept} disabled={locked}>
                {acceptLabel ?? text('采用修稿', 'Accept revision', '修正稿を採用')}
              </button>
            )}
          </>
        )}
        {!showChoices && decided && onChangeDecision && (
          <button type="button" className="pk-me-diff-btn pk-me-diff-btn--text" onClick={onChangeDecision} disabled={disabled}>
            {changeLabel ?? text('更改', 'Change', '変更')}
          </button>
        )}
        {onEdit && (
          <button type="button" className="pk-me-diff-btn pk-me-diff-btn--text" onClick={onEdit} disabled={locked}>
            {editLabel ?? text('编辑修稿', 'Edit revision', '修正稿を編集')}
          </button>
        )}
        {onRegenerate && !decided && (
          <button type="button" className="pk-me-diff-btn pk-me-diff-btn--text" onClick={onRegenerate} disabled={locked}>
            {busy ? text('生成中…', 'Generating…', '生成中…') : regenerateLabel ?? text('重新生成', 'Regenerate', '再生成')}
          </button>
        )}
        {busy && onCancelBusy && (
          <button type="button" className="pk-me-diff-btn pk-me-diff-btn--text" onClick={onCancelBusy} disabled={disabled}>
            {text('取消', 'Cancel', 'キャンセル')}
          </button>
        )}
      </div>
    </article>
  )
}

export default MobileDiffCard
