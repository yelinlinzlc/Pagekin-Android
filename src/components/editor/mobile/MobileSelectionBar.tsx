import { useEffect, useRef } from 'react'
import { ArrowRight, Expand, FilePenLine, MessageSquareText, MessagesSquare, Sparkles, X, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../../stores/locale-store'
import '../../../styles/mobile-editor.css'

export type MobileSelectionAction = 'continue' | 'refine' | 'expand' | 'dialogue' | 'instruct' | 'annotate'

interface ActionSpec {
  key: MobileSelectionAction
  icon: LucideIcon
  labels: readonly [string, string, string]
  accent?: boolean
}

/** 顺序固定与 09 D-01 / D-05 一致：续写 / 润色 / 扩写 / 改成对话 / 按意见改 / 添加批注 */
const ACTIONS: readonly ActionSpec[] = [
  { key: 'continue', icon: ArrowRight, labels: ['续写', 'Continue', '続きの執筆'] },
  { key: 'refine', icon: Sparkles, labels: ['润色', 'Refine', '推敲'] },
  { key: 'expand', icon: Expand, labels: ['扩写', 'Expand', '加筆'] },
  { key: 'dialogue', icon: MessagesSquare, labels: ['改成对话', 'To dialogue', '会話文への書き換え'] },
  { key: 'instruct', icon: FilePenLine, labels: ['按意见改', 'Revise with note', '指摘に沿った改稿'] },
  { key: 'annotate', icon: MessageSquareText, labels: ['添加批注', 'Add annotation', '注釈を追加'], accent: true },
]

export interface MobileSelectionBarProps {
  /** 有非空选区且非组合输入时显示；false 时不渲染任何节点 */
  visible: boolean
  onAction: (action: MobileSelectionAction) => void
  /** 可选：收起快捷条（如折叠选区） */
  onClose?: () => void
  disabled?: boolean
  className?: string
  /** 覆盖某个动作的显示文字（默认随界面语言） */
  labels?: Partial<Record<MobileSelectionAction, string>>
  closeLabel?: string
}

/**
 * 移动端选区快捷条（D3-5 / 09 D-01、D-05 / 08 §5.5 EditorSelectionBar 的触屏贴键盘变体）：
 * - 贴底/贴键盘上方（fixed bottom: --ime-inset），单行横向滚动，无滚动条；
 * - 6 个操作：续写 / 润色 / 扩写 / 改成对话 / 按意见改 / 添加批注（主操作「添加批注」黛蓝强调）；
 * - 每个按钮 ≥48dp 高、≥56dp 宽，图标 + 文字；带 aria-label 与 role="toolbar"。
 */
export function MobileSelectionBar({
  visible,
  onAction,
  onClose,
  disabled = false,
  className,
  labels,
  closeLabel,
}: MobileSelectionBarProps) {
  const text = useLocaleStore(s => s.text)
  const rootRef = useRef<HTMLDivElement>(null)

  // 每次出现时回到最左侧，保证首项不被窄屏裁掉（09 D-01）
  useEffect(() => {
    if (visible && rootRef.current) rootRef.current.scrollLeft = 0
  }, [visible])

  if (!visible) return null

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label={text('选中文字快捷操作', 'Selection actions', '選択したテキストの操作')}
      className={clsx('pk-me-selbar', className)}
      data-disabled={disabled || undefined}
      onMouseDown={(event) => {
        // 点按钮不抢走编辑器焦点/选区（触屏主要靠 click，不拦截 touchstart）
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      <div className="pk-me-selbar-track">
        {ACTIONS.map(action => {
          const Icon = action.icon
          const label = labels?.[action.key] ?? text(...action.labels)
          return (
            <button
              key={action.key}
              type="button"
              className={clsx('pk-me-sel-btn', action.accent && 'pk-me-sel-btn--accent')}
              data-action={action.key}
              data-accent={action.accent || undefined}
              aria-label={label}
              disabled={disabled}
              onClick={() => onAction(action.key)}
            >
              <Icon size={20} aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
        })}
      </div>
      {onClose && (
        <button
          type="button"
          className="pk-me-iconbtn pk-me-sel-close"
          aria-label={closeLabel ?? text('关闭快捷操作', 'Close selection actions', '選択操作を閉じる')}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export default MobileSelectionBar
