import { useState } from 'react'
import { clsx } from 'clsx'
import CodeMirrorEditor, { type CodeMirrorEditorProps } from '../CodeMirrorEditor'
import { useIsMobileContainer } from '../../mobile/useIsMobileViewport'
import '../../../styles/mobile-editor.css'

export type MobileCodeMirrorEditorProps = CodeMirrorEditorProps & {
  /** 测试/特殊宿主可强制开关；缺省按容器宽度 ≤820px 自动判定（不只看 window.innerWidth） */
  forceMobile?: boolean
  className?: string
}

/**
 * 移动编辑器包装组件（D3-5）：
 * - 用 useIsMobileContainer 监听自身容器宽度（≤820px 开启，分屏/折叠屏也成立）；
 * - 桌面宽度下完整透传 CodeMirrorEditor，mobile=false，DOM 与行为零变化；
 * - 移动容器下开启 mobile=true：MobileSelectionBar / KeyboardAccessoryBar / MobileFindReplacePanel，
 *   以及触摸缩进、IME 组合跟踪、visualViewport 光标滚动与匹配高亮扩展。
 */
export default function MobileCodeMirrorEditor({
  forceMobile,
  className,
  ...props
}: MobileCodeMirrorEditorProps) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const isMobile = useIsMobileContainer(host)
  const mobile = forceMobile ?? isMobile === true
  return (
    <div ref={setHost} className={clsx('pk-me-root', className)} data-mobile-editor={mobile ? 'true' : 'false'}>
      <CodeMirrorEditor {...props} mobile={mobile} />
    </div>
  )
}
