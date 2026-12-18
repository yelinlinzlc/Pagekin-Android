import { useCallback, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { clsx } from 'clsx'
import { useLocaleStore } from '../../stores/locale-store'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const DISMISS_DISTANCE = 96
const FAST_DISMISS_DISTANCE = 24
const FAST_DISMISS_VELOCITY = 0.8 // px / ms

function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter(element => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length > 0)
}

export interface MobileSheetProps {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string
  /** auto：内容自适应（最高 90dvh）；half：60dvh；tall：90dvh（08 §5.3 BottomSheet） */
  size?: 'auto' | 'half' | 'tall'
  /** 附加到面板的类名 */
  className?: string
  /** 附加到内容区的类名 */
  bodyClassName?: string
  /** 可选吸底动作区（如 取消 / 主按钮） */
  footer?: ReactNode
  closeLabel?: string
  /** 点遮罩是否关闭；有未保存表单的场景可关掉（默认 true） */
  dismissOnScrim?: boolean
  children?: ReactNode
}

/**
 * 移动通用底部抽屉（D3-3 / 08 §5.3 BottomSheet）：
 * - Portal 到最近的 .paper-ink 根（继承纸墨令牌与深色主题），position: fixed 贴视口底部
 * - 点遮罩 / 关闭按钮 / Esc / 下拉拖拽柄超过阈值（或快速下滑）关闭
 * - role="dialog" aria-modal，打开时锁定页面滚动、焦点移入并困在抽屉内，关闭后还原焦点
 */
export function MobileSheet(props: MobileSheetProps) {
  const { open, ...layerProps } = props
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null)
  // ref 回调里找 .paper-ink 根：Portal 进 .paper-ink 才能继承 --layer/--paper 等令牌（与 ui/Menu 同做法）
  const setAnchor = useCallback((node: HTMLSpanElement | null) => {
    anchorRef.current = node
    if (!node) return
    const root = node.closest<HTMLElement>('.paper-ink') ?? document.body
    setPortalRoot(current => (current === root ? current : root))
  }, [])
  return (
    <>
      <span ref={setAnchor} hidden />
      {open && portalRoot ? createPortal(<MobileSheetLayer {...layerProps} />, portalRoot) : null}
    </>
  )
}

function MobileSheetLayer({
  onClose, title, subtitle, size = 'auto', className, bodyClassName, footer, closeLabel, dismissOnScrim = true, children,
}: Omit<MobileSheetProps, 'open'>) {
  const text = useLocaleStore(s => s.text)
  const titleId = useId()
  const subtitleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const dragRef = useRef<{ pointerId: number; startY: number; startTime: number } | null>(null)
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const html = document.documentElement
    const body = document.body
    const previousHtmlOverflow = html.style.overflow
    const previousBodyOverflow = body.style.overflow
    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    dialogRef.current?.focus({ preventScroll: true })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (event.defaultPrevented || event.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const root = dialogRef.current
      if (!root) return
      const items = focusableIn(root)
      const active = document.activeElement
      if (items.length === 0) {
        event.preventDefault()
        root.focus({ preventScroll: true })
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const inside = active instanceof Node && root.contains(active)
      if (event.shiftKey) {
        if (!inside || active === first || active === root) {
          event.preventDefault()
          last.focus({ preventScroll: true })
        }
      } else if (!inside || active === last) {
        event.preventDefault()
        first.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      html.style.overflow = previousHtmlOverflow
      body.style.overflow = previousBodyOverflow
      const restore = restoreFocusRef.current
      restoreFocusRef.current = null
      if (restore?.isConnected) restore.focus({ preventScroll: true })
    }
  }, [])

  const onScrimClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!dismissOnScrim || event.target !== event.currentTarget) return
    onClose()
  }

  const onGrabPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button, a, input, select, textarea')) return
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startTime: performance.now() }
    setDragging(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件 / 浏览器不支持指针捕获时退化为普通拖动
    }
  }

  const onGrabPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dy = Math.max(0, event.clientY - drag.startY)
    setDragY(dy)
    if (dy > 0) event.preventDefault()
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // 忽略：指针捕获未建立
    }
    const dy = cancelled ? 0 : Math.max(0, event.clientY - drag.startY)
    const elapsed = Math.max(1, performance.now() - drag.startTime)
    const shouldClose = !cancelled && (dy > DISMISS_DISTANCE || (dy > FAST_DISMISS_DISTANCE && dy / elapsed > FAST_DISMISS_VELOCITY))
    setDragging(false)
    setDragY(0)
    if (shouldClose) onCloseRef.current()
  }

  return (
    <div className="pk-m-sheet-scrim" data-pk-sheet-scrim onClick={onScrimClick}>
      <div
        ref={dialogRef}
        className={clsx('pk-m-sheet', size !== 'auto' && `pk-m-sheet--${size}`, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
        data-dragging={dragging || undefined}
        style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
      >
        <div
          className="pk-m-sheet-grab"
          onPointerDown={onGrabPointerDown}
          onPointerMove={onGrabPointerMove}
          onPointerUp={event => endDrag(event, false)}
          onPointerCancel={event => endDrag(event, true)}
        >
          <div className="pk-m-sheet-handle" aria-hidden="true" />
          <div className="pk-m-sheet-head">
            <div className="pk-m-sheet-head-main">
              <h2 id={titleId} className="pk-m-sheet-title">{title}</h2>
              {subtitle ? <p id={subtitleId} className="pk-m-sheet-sub">{subtitle}</p> : null}
            </div>
            <button
              type="button"
              className="pk-m-iconbtn pk-m-sheet-close"
              aria-label={closeLabel ?? text('关闭', 'Close', '閉じる')}
              onClick={onClose}
            >
              <X size={22} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className={clsx('pk-m-sheet-body', bodyClassName)}>{children}</div>
        {footer ? <div className="pk-m-sheet-foot">{footer}</div> : null}
      </div>
    </div>
  )
}
