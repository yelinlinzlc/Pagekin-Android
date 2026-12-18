import type { ReactNode } from 'react'
import CodeMirrorEditor, { type CodeMirrorEditorProps } from '../../editor/CodeMirrorEditor'
import '../../../styles/mobile-chapter.css'
import { useChapterMobileEditor } from './use-chapter-mobile-editor'

export type ChapterProseEditorProps = Omit<CodeMirrorEditorProps, 'mobile'> & {
  /** 章节编辑面根节点（.stage-ch / .stage-doc）：用于移动壳归属与容器宽度判定 */
  surface: HTMLElement | null
  /** 只读态透传给 .stage-ch-prose[data-readonly]（与原页面写法一致） */
  readOnly?: boolean
  children?: ReactNode
}

/**
 * 章节正文编辑面接入（D3-4b）：
 * - 桌面分支：原样渲染 CodeMirrorEditor（mobile=false，DOM/属性/行为与接入前一致）；
 * - 移动分支（≤820px 章节编辑面）：同一 CodeMirrorEditor 实例传 mobile=true，开启 MobileSelectionBar /
 *   KeyboardAccessoryBar / MobileFindReplacePanel 与触摸/IME 扩展，不更换组件类型以免重建编辑器或丢失撤销栈；
 * - `.stage-ch-prose` 仍由本组件渲染，桌面 DOM 结构与接入前一致，移动时仅多 data-mobile-editor="true"。
 */
export default function ChapterProseEditor({ surface, readOnly = false, children, ...props }: ChapterProseEditorProps) {
  const mobile = useChapterMobileEditor(surface)
  return (
    <div
      className="stage-ch-prose"
      data-readonly={readOnly || undefined}
      data-mobile-editor={mobile ? 'true' : undefined}
    >
      <CodeMirrorEditor {...props} mobile={mobile} />
      {children}
    </div>
  )
}
