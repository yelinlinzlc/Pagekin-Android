import { useEffect, useRef, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ChevronUp, X } from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../../stores/locale-store'
import type { FindOptions } from './find-replace-model'
import '../../../styles/mobile-editor.css'
import '../../../styles/mobile-polish.css'

export interface MobileFindReplacePanelProps {
  visible: boolean
  query: string
  replaceText: string
  /** 当前匹配 1 基索引；无结果时为 0 */
  index: number
  /** 匹配总数 */
  total: number
  onChange: (query: string) => void
  onReplaceTextChange?: (replaceText: string) => void
  onPrev: () => void
  onNext: () => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
  /** 定稿/只读：隐藏替换区并显示提示文案 */
  readOnly?: boolean
  /** 正则写法有误 */
  invalid?: boolean
  /** 最近一次替换处数（显示「已替换 N 处」） */
  replacedCount?: number | null
  /** D-06 选项行（区分大小写 / 正则 / 全词），受控；缺省全部关闭 */
  options?: FindOptions
  onOptionsChange?: (options: FindOptions) => void
  /** 输入防抖重算中（120ms 窗口内旧计数不可信：禁用替换/上下处并显示「正在查找…」） */
  pending?: boolean
  className?: string
  labels?: Partial<Record<'search' | 'replace' | 'prev' | 'next' | 'replaceOne' | 'replaceAll' | 'close', string>>
}

type PanelState = 'idle' | 'invalid' | 'none' | 'matches'

const FIND_OPTIONS: readonly { key: keyof FindOptions; glyph: string; labels: readonly [string, string, string] }[] = [
  { key: 'caseSensitive', glyph: 'Aa', labels: ['区分大小写', 'Match case', '大文字と小文字を区別'] },
  { key: 'regexp', glyph: '.*', labels: ['正则表达式', 'Regex', '正規表現'] },
  { key: 'wholeWord', glyph: '全词', labels: ['全词匹配', 'Whole word', '単語全体'] },
]

/**
 * 底部查找替换面板（D3-5 / 09 D-06 / 08 §6.5）：
 * - 受控组件：query/replaceText/index/total 由宿主/模型驱动；
 * - 第一行：搜索框 + 上一处 / 下一处（循环）+ 关闭（48dp 图标按钮）；
 * - 状态行：空查询「输入要找的文字」、非法正则「正则写法有误」、无结果「没有找到「query」」、有结果「第 X / N 处」（aria-live=polite）；
 * - 选项行（D-06）：「Aa 区分大小写」「.* 正则表达式」「全词 全词匹配」复选按钮，受控 options/onOptionsChange；
 * - 替换行（只读时隐藏并显示定稿提示）：「替换」「全部替换」仅有匹配时可用；
 * - 贴底/贴键盘上方（fixed bottom: --ime-inset），样式复用 .pk-me-find-*。
 */
export function MobileFindReplacePanel({
  visible,
  query,
  replaceText,
  index,
  total,
  onChange,
  onReplaceTextChange,
  onPrev,
  onNext,
  onReplace,
  onReplaceAll,
  onClose,
  readOnly = false,
  invalid = false,
  replacedCount = null,
  options,
  onOptionsChange,
  pending = false,
  className,
  labels,
}: MobileFindReplacePanelProps) {
  const text = useLocaleStore(s => s.text)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!visible) return
    const input = searchRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.select()
  }, [visible])

  if (!visible) return null

  const empty = query.length === 0
  const invalidQuery = !empty && !pending && invalid
  const hasMatch = !empty && !pending && !invalidQuery && total > 0
  const state: PanelState = empty ? 'idle' : pending ? 'idle' : invalidQuery ? 'invalid' : total <= 0 ? 'none' : 'matches'
  const safeIndex = hasMatch ? Math.min(Math.max(index || 1, 1), total) : 0

  const searchLabel = labels?.search ?? text('查找', 'Find', '検索')
  const replaceLabel = labels?.replace ?? text('替换为', 'Replace with', '置換後')
  const prevLabel = labels?.prev ?? text('上一处', 'Previous match', '前の一致')
  const nextLabel = labels?.next ?? text('下一处', 'Next match', '次の一致')
  const closeLabel = labels?.close ?? text('关闭查找', 'Close find', '検索を閉じる')

  const statusText = !empty && pending
    ? text('正在查找…', 'Searching…', '検索中…')
    : state === 'idle'
      ? text('输入要找的文字', 'Type to find', '探す文字を入力')
      : state === 'invalid'
        ? text('正则写法有误', 'Invalid regex', '正規表現に誤りがあります')
        : state === 'none'
          ? text(`没有找到「${query}」`, `No matches for “${query}”`, `「${query}」は見つかりません`)
          : text(`第 ${safeIndex} / ${total} 处`, `${safeIndex} / ${total}`, `第 ${safeIndex} / ${total} 件`)

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>, mode: 'search' | 'replace') => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (mode === 'replace') {
      if (hasMatch && !readOnly) onReplace()
      return
    }
    if (!hasMatch) return
    if (event.shiftKey) onPrev()
    else onNext()
  }

  return (
    <div
      role="search"
      aria-label={text('查找替换', 'Find and replace', '検索と置換')}
      className={clsx('pk-me-find', className)}
      data-state={state}
      data-pending={pending || undefined}
      data-readonly={readOnly || undefined}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      <div className="pk-me-find-row pk-me-find-row--search">
        <input
          ref={searchRef}
          type="text"
          className="pk-me-find-input"
          name="search"
          aria-label={searchLabel}
          placeholder={labels?.search ? labels.search : text('查找…', 'Find…', '検索…')}
          value={query}
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => onInputKeyDown(event, 'search')}
        />
        <button
          type="button"
          className="pk-me-iconbtn pk-me-find-iconbtn"
          name="prev"
          aria-label={prevLabel}
          disabled={!hasMatch}
          onClick={onPrev}
        >
          <ChevronUp size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pk-me-iconbtn pk-me-find-iconbtn"
          name="next"
          aria-label={nextLabel}
          disabled={!hasMatch}
          onClick={onNext}
        >
          <ChevronDown size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pk-me-iconbtn pk-me-find-iconbtn"
          name="close"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="pk-me-find-meta">
        <span className="pk-me-find-status" role="status" aria-live="polite">{statusText}</span>
        {replacedCount !== null && replacedCount > 0 && (
          <span className="pk-me-find-replaced" role="status">
            {text(`已替换 ${replacedCount} 处`, `Replaced ${replacedCount}`, `${replacedCount} 件を置換`)}
          </span>
        )}
      </div>

      <div className="pk-me-find-options" role="group" aria-label={text('查找选项', 'Find options', '検索オプション')}>
        {FIND_OPTIONS.map((spec) => {
          const active = Boolean(options?.[spec.key])
          const label = text(...spec.labels)
          return (
            <button
              key={spec.key}
              type="button"
              className="pk-me-find-opt"
              data-option={spec.key}
              role="checkbox"
              aria-checked={active}
              aria-label={label}
              title={label}
              onClick={() => onOptionsChange?.({ ...options, [spec.key]: !active })}
            >
              <span className="pk-me-find-opt-check" aria-hidden="true">{active && <Check size={12} strokeWidth={2.75} />}</span>
              <span className="pk-me-find-opt-glyph" aria-hidden="true">{spec.glyph}</span>
              <span className="pk-me-find-opt-text" aria-hidden="true">{label}</span>
            </button>
          )
        })}
      </div>

      {readOnly ? (
        <p className="pk-me-find-hint">
          {text('定稿章只能查找；要修改先重新打开修改。', 'Finalized chapters are read-only; reopen to edit before replacing.', '確定済みの章は検索のみ可能です。修正するには先に「開き直して編集」を選んでください。')}
        </p>
      ) : (
        <div className="pk-me-find-row pk-me-find-row--replace">
          <input
            type="text"
            className="pk-me-find-input"
            name="replace"
            aria-label={replaceLabel}
            placeholder={labels?.replace ? labels.replace : text('替换为…', 'Replace with…', '置換後…')}
            value={replaceText}
            enterKeyHint="done"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={event => onReplaceTextChange?.(event.target.value)}
            onKeyDown={event => onInputKeyDown(event, 'replace')}
          />
          <button
            type="button"
            className="pk-me-find-action"
            name="replace"
            disabled={!hasMatch}
            onClick={onReplace}
          >
            {labels?.replaceOne ?? text('替换', 'Replace', '置換')}
          </button>
          <button
            type="button"
            className="pk-me-find-action"
            name="replaceAll"
            disabled={!hasMatch}
            onClick={onReplaceAll}
          >
            {labels?.replaceAll ?? text('全部替换', 'Replace all', 'すべて置換')}
          </button>
        </div>
      )}
    </div>
  )
}

export default MobileFindReplacePanel
