import {
  ChevronDown,
  IndentIncrease,
  MessageSquareText,
  Redo2,
  Search,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../../stores/locale-store'
import '../../../styles/mobile-editor.css'

export interface KeyboardAccessoryBarProps {
  /** 仅可编辑草稿且键盘可见时显示；false 时不渲染任何节点 */
  visible: boolean
  /** 插入两个全角空格（U+3000 U+3000） */
  onIndent: () => void
  onUndo: () => void
  onRedo: () => void
  onFind: () => void
  onAnnotate: () => void
  /** 收起键盘 / 完成 */
  onDismiss: () => void
  canUndo?: boolean
  canRedo?: boolean
  canAnnotate?: boolean
  findActive?: boolean
  className?: string
  labels?: Partial<Record<'indent' | 'undo' | 'redo' | 'find' | 'annotate' | 'dismiss', string>>
}

interface AccessorySpec {
  key: 'indent' | 'undo' | 'redo' | 'find' | 'annotate'
  icon: LucideIcon
  labels: readonly [string, string, string]
  hint?: readonly [string, string, string]
}

/** 顺序固定不随场景重排（08 §5.5）：缩进 / 撤销 / 重做 / 查找 / 批注 */
const ACTIONS: readonly AccessorySpec[] = [
  { key: 'indent', icon: IndentIncrease, labels: ['缩进', 'Indent', '字下げ'], hint: ['插入两个全角空格', 'Insert two full-width spaces', '全角スペースを2つ挿入'] },
  { key: 'undo', icon: Undo2, labels: ['撤销', 'Undo', '元に戻す'] },
  { key: 'redo', icon: Redo2, labels: ['重做', 'Redo', 'やり直す'] },
  { key: 'find', icon: Search, labels: ['查找', 'Find', '検索'], hint: ['查找替换', 'Find and replace', '検索と置換'] },
  { key: 'annotate', icon: MessageSquareText, labels: ['批注', 'Annotate', '注釈'] },
]

/**
 * 键盘上方常驻快捷条（D3-5 / 08 §5.5 KeyboardAccessoryBar）：
 * - 左侧横向可滚动按钮组：缩进 / 撤销 / 重做 / 查找 / 批注（图标 18dp + 文字 12sp，高 48dp）；
 * - 右侧固定「收起键盘」48×48（ChevronDown）；
 * - 不包含保存与 AI 动作（08 §5.5 规则）；禁用统一 --wash 底 + --ink-3 字。
 */
export function KeyboardAccessoryBar({
  visible,
  onIndent,
  onUndo,
  onRedo,
  onFind,
  onAnnotate,
  onDismiss,
  canUndo = true,
  canRedo = true,
  canAnnotate = true,
  findActive = false,
  className,
  labels,
}: KeyboardAccessoryBarProps) {
  const text = useLocaleStore(s => s.text)
  if (!visible) return null

  const disabledOf = (key: AccessorySpec['key']): boolean => {
    if (key === 'undo') return !canUndo
    if (key === 'redo') return !canRedo
    if (key === 'annotate') return !canAnnotate
    return false
  }
  const runOf = (key: AccessorySpec['key']): (() => void) => {
    if (key === 'indent') return onIndent
    if (key === 'undo') return onUndo
    if (key === 'redo') return onRedo
    if (key === 'find') return onFind
    return onAnnotate
  }

  return (
    <div
      role="toolbar"
      aria-label={text('键盘快捷操作', 'Editor keyboard shortcuts', 'キーボード操作')}
      className={clsx('pk-me-acc', className)}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      <div className="pk-me-acc-scroll">
        {ACTIONS.map(action => {
          const Icon = action.icon
          const label = labels?.[action.key] ?? text(...action.labels)
          const hint = action.hint ? text(...action.hint) : undefined
          return (
            <button
              key={action.key}
              type="button"
              className={clsx('pk-me-acc-btn', action.key === 'annotate' && 'pk-me-acc-btn--accent')}
              data-action={action.key}
              aria-label={action.key === 'find' && !labels?.find ? text('查找替换', 'Find and replace', '検索と置換') : label}
              aria-pressed={action.key === 'find' ? findActive : undefined}
              title={hint ?? label}
              disabled={disabledOf(action.key)}
              onClick={runOf(action.key)}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="pk-me-acc-dismiss"
        aria-label={labels?.dismiss ?? text('收起键盘', 'Hide keyboard', 'キーボードを閉じる')}
        title={labels?.dismiss ?? text('收起键盘', 'Hide keyboard', 'キーボードを閉じる')}
        onClick={onDismiss}
      >
        <ChevronDown size={20} aria-hidden="true" />
      </button>
    </div>
  )
}

export default KeyboardAccessoryBar
