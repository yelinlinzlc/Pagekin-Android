import type { ReactNode } from 'react'
import { InkDialog } from '../stage/InkDialog'
import { useMobilePresentation } from '../stage/chapter/use-mobile-presentation'
import { MobileSheet } from './MobileSheet'
import '../../styles/mobile-dialogs.css'

export interface MobileDialogFrameProps {
  open: boolean
  /** Desktop Radix onOpenChange（Portal 到最近 .paper-ink） */
  onOpenChange: (open: boolean) => void
  /** MobileSheet onClose（调用方自行遵守 busy/closable 守卫） */
  onClose: () => void
  title: string
  description?: ReactNode
  footer: ReactNode
  children?: ReactNode
  /** 仅桌面 InkDialog 生效：点遮罩不关闭 */
  keepOnOutsideClick?: boolean
  /** 仅移动 MobileSheet 生效：点遮罩是否关闭（默认 true） */
  dismissOnScrim?: boolean
  /** 移动端副标题；未传时若 description 为字符串则沿用 */
  sheetSubtitle?: string
  sheetClassName?: string
  bodyClassName?: string
  /** 显式覆盖移动呈现（缺省按 StageShell 的 data-mobile 自动判定） */
  mobile?: boolean
}

/**
 * 对话框呈现壳（D3-4j）：移动壳（data-mobile）下用 MobileSheet 底部抽屉（单列、吸底按钮区），
 * 桌面仍渲染原 InkDialog（DOM/行为不变）。表单状态与提交逻辑由调用方 hook 原样复用。
 */
export function MobileDialogFrame({
  open, onOpenChange, onClose, title, description, footer, children,
  keepOnOutsideClick = false, dismissOnScrim = true, sheetSubtitle, sheetClassName, bodyClassName, mobile: mobileOverride,
}: MobileDialogFrameProps) {
  const mobile = useMobilePresentation(mobileOverride)
  if (!mobile) {
    return (
      <InkDialog
        open={open}
        onOpenChange={onOpenChange}
        keepOnOutsideClick={keepOnOutsideClick}
        title={title}
        description={description}
        footer={footer}
      >
        {children}
      </InkDialog>
    )
  }
  const subtitle = sheetSubtitle ?? (typeof description === 'string' ? description : undefined)
  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      size="tall"
      className={['pk-m-dialog-sheet', sheetClassName].filter(Boolean).join(' ')}
      bodyClassName={['pk-m-dialog-sheet-body', bodyClassName].filter(Boolean).join(' ')}
      dismissOnScrim={dismissOnScrim}
      footer={footer}
    >
      {children}
    </MobileSheet>
  )
}
