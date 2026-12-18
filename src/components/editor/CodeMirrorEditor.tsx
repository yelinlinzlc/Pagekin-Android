import { ignoreFailure } from '../../shared/ignore-failure'
import { useState, useRef, useEffect, useEffectEvent, useCallback, useImperativeHandle, useMemo, useLayoutEffect, type Ref } from 'react'
import { createPortal, flushSync } from 'react-dom'
import CodeMirror, { ReactCodeMirrorRef, EditorView, ViewUpdate } from '@uiw/react-codemirror'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, type DecorationSet } from '@codemirror/view'
import { openSearchPanel, closeSearchPanel, search, searchPanelOpen } from '@codemirror/search'
import { Sparkles, Bold, Check, MessageSquareText, Trash2, X } from 'lucide-react'
import { clsx } from 'clsx'
import { Button } from '../ui/Button'
import { paragraphIndent } from './paragraph-indent'
import { proseTab } from './prose-tab'
import type { QuoteLine } from './quote-lines'
import { useThemeStore } from '../../stores/theme-store'
import type { MainGenerationRunHandle } from '../../services/generation/generation-runtime'
import { createEditorInlineGeneration } from '../../services/editor-inline-generation'
import { EDITOR_INLINE_ANNOTATION_MAX_COUNT, EDITOR_INLINE_INSTRUCTION_MAX_LENGTH, editorInlineInsertsAfterSelection, type EditorContextKind, type EditorInlineAnnotation, type EditorInlineContext, type EditorInlineFixedAction, type EditorInlineRequest } from '../../shared/editor-inline-generation'
import { prepareEditorChapterContext } from '../../services/editor-chapter-context'
import { continuationInsert } from './continuation-insert'
import { pluralEn } from '../../shared/plural-en'
import { useProjectStore } from '../../stores/project-store'
import { resolveWritingLanguage } from '../../shared/writing-language'
import type { NovelConfig } from '../../shared/ipc-channels'
import { editorCanContinue } from '../../shared/recovery-actions'
import { routeModelId } from '../../services/model-routing'
import { countDraftUnits } from '../../shared/draft-units'
import { activeInterfaceLocale, currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useLayoutStore } from '../../stores/layout-store'
import { displayedErrorMessage } from '../../i18n/app-errors'
import { isTerminalProviderFailure } from '../../services/generation/generation-harness'
import { networkFailureText } from '../../services/generation/prompt-budget-failure'
import { getActiveProjectSessionContext, sameProjectSessionContext } from '../../shared/project-session-context'
import { livePreview, paperHeadFacet, type PaperHead } from './live-preview'
import InlineAnnotationReview from './InlineAnnotationReview'
import { commandKeyLabel, isComposing, isTextEntry } from '../stage/shortcut-keys'
import { FindPanelHandle } from './find-panel'
import FindPanel from './FindPanel'
import { actionToast } from '../ui/ActionToast'
import { MobileSelectionBar, type MobileSelectionAction } from './mobile/MobileSelectionBar'
import { KeyboardAccessoryBar } from './mobile/KeyboardAccessoryBar'
import { MobileFindReplacePanel } from './mobile/MobileFindReplacePanel'
import {
  cycleMatchIndex,
  findMatches,
  matchAtIndex,
  matchIndexAt,
  nearestMatchIndex,
  replaceAllMatches,
  replaceMatchAt,
  type FindMatch,
  type FindOptions,
} from './mobile/find-replace-model'
import '../../styles/mobile-polish.css'
import {
  insertIndent,
  mobileEditorExtensions,
  mobileFindHighlightField,
  mobileRedo,
  mobileUndo,
  setMobileFindHighlightsInView,
} from './mobile/mobile-editor-extensions'

export type ProseLocator = { locate: (passage: string, line: QuoteLine) => boolean; openFind: () => void }

export type CodeMirrorEditorProps = {
  ref?: Ref<ProseLocator>
  content: string
  filePath?: string
  chapterNumber?: number
  recoveryHandle?: MainGenerationRunHandle
  recoveryNonce?: number
  onGenerationHandle?: (handle: MainGenerationRunHandle) => void
  onCommitAnnotations?: (before: string, after: string, annotations: EditorInlineAnnotation[]) => Promise<void>
  editable?: boolean
  draftReadonly?: boolean
  onChange?: (content: string) => void
  onSave?: (content: string) => Promise<void> | void
  onCharCountChange?: (count: number) => void
  placeholder?: string
  hideStatusBar?: boolean
  mode?: 'document' | 'prose'
  paperHead?: PaperHead | null
  fitContent?: boolean
  stickyTopInset?: (editor: HTMLElement) => number
  paragraphIndent?: boolean
  annotationSlot?: HTMLElement | null
  onAnnotationAdded?: (first: boolean) => void
  onAnnotationsCleared?: () => void
  onAnnotationRevisionChange?: (revision: AnnotationRevision | null) => void
  chapterAnnotations?: boolean
  /**
   * D3-5 移动编辑器模式（默认 false，桌面输出与行为零变化）：
   * 选区快捷条 / 键盘快捷条 / 底部查找替换面板 / 查找高亮 / 触摸缩进与 IME 扩展。
   * 一般由 MobileCodeMirrorEditor 按容器宽度 ≤820px 自动开启。
   */
  mobile?: boolean
}

export type AnnotationRevisionPhase = 'preview' | 'review'
export type AnnotationRevision = { phase: AnnotationRevisionPhase; reveal?: () => void }

type Label = readonly [string, string, string]

function selectInCenter(view: EditorView, from: number, to: number) {
  const range = EditorSelection.range(from, to)
  view.dispatch({ selection: range, effects: EditorView.scrollIntoView(range, { y: 'center' }) })
  view.focus()
}

function clampBubbleLeft(centerLeft: number, halfWidth: number): number {
  if (!halfWidth) return centerLeft
  return Math.min(Math.max(centerLeft, halfWidth + 8), window.innerWidth - halfWidth - 8)
}

function clampBubbleTop(bottom: number, height: number): number {
  return Math.max(bottom, height + 8)
}

const FIND_GAP = 8
interface BubbleObstacle { top: number; bottom: number; panelBottom: number }
interface BubblePosition { top: number; left: number; inView: boolean; beside?: BubbleObstacle }

function bubbleTopBesideFind({ top, bottom, panelBottom }: BubbleObstacle, height: number): number {
  const above = top - 5
  if (above - height >= panelBottom) return above
  const highest = panelBottom + FIND_GAP + height
  const below = Math.max(bottom + 5 + height, highest)
  return below <= window.innerHeight - FIND_GAP ? below : Math.min(highest, window.innerHeight - FIND_GAP)
}

function visibleBubbleTop({ top, inView, beside }: BubblePosition, height: number): number {
  if (!inView) return top
  return beside ? bubbleTopBesideFind(beside, height) : clampBubbleTop(top, height)
}

function selectionBubbleTop(top: number, bottom: number, viewRect: DOMRect): number {
  const anchor = top - 5
  return anchor < viewRect.top + 45 ? Math.min(viewRect.top + 45, bottom - 10) : anchor
}

const NO_PHRASES: Record<string, string> = {}
const FIND_PHRASES: Partial<Record<string, Record<string, string>>> = {
  'zh-CN': { 'current match': '当前匹配', 'on line': '所在行', 'replaced match on line $': '已替换，所在行 $', 'replaced $ matches': '已替换 $ 处' },
  'ja-JP': { 'current match': '現在の一致', 'on line': '行', 'replaced match on line $': '置換しました。行 $', 'replaced $ matches': '$件を置換しました' },
}

const AI_ACTIONS: readonly { key: EditorInlineFixedAction; label: Label }[] = [
  { key: 'refine', label: ['润色', 'Refine', '推敲'] },
  { key: 'expand', label: ['扩写', 'Expand', '加筆'] },
  { key: 'continue', label: ['续写', 'Continue', '続きの執筆'] },
  { key: 'dialogue', label: ['改成对话', 'To dialogue', '会話文への書き換え'] },
]
const NOTE_LABEL: Label = ['按意见改', 'Revise with note', '指摘に沿った改稿']
const ANNOTATE_LABEL: Label = ['添加批注', 'Add annotation', '注釈を追加']
const BATCH_NOTE_LABEL: Label = ['批量批注修改', 'Batch annotation revision', '注釈の一括修正']
const TRIMMED_LABELS: Partial<Record<EditorContextKind, readonly [string, string, string]>> = {
  characters: ['人物', 'characters', '人物'],
  threads: ['线索', 'threads', '伏線'],
  'previous-ending': ['上一章结尾', 'the previous chapter ending', '前章の結末'],
}
const materialsView = (context: EditorInlineContext, threadsLeftOut = 0) => ({ insertsAfter: editorInlineInsertsAfterSelection(context),
  trimmed: (context.materials?.omitted ?? []).flatMap(item => item.reason === 'budget' ? [item.kind] : []), threadsLeftOut })
const NO_MATERIALS: ReturnType<typeof materialsView> = { insertsAfter: false, trimmed: [], threadsLeftOut: 0 }
const actionLabel = (action: EditorInlineRequest['action']): Label => action === 'instruct' ? NOTE_LABEL : action === 'batch-instruct' ? BATCH_NOTE_LABEL : AI_ACTIONS.find(item => item.key === action)!.label
const setAnnotationDecorations = StateEffect.define<DecorationSet>()
const annotationDecorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    const mapped = transaction.docChanged ? decorations.map(transaction.changes) : decorations
    for (const effect of transaction.effects) {
      if (effect.is(setAnnotationDecorations)) return effect.value
    }
    return mapped
  },
  provide: field => EditorView.decorations.from(field),
})

export default function CodeMirrorEditor({
  ref,
  content,
  filePath,
  chapterNumber,
  recoveryHandle,
  recoveryNonce,
  onGenerationHandle,
  onCommitAnnotations,
  editable = true,
  draftReadonly = false,
  onChange,
  onSave,
  onCharCountChange,
  placeholder,
  mode = 'document',
  paperHead = null,
  fitContent = false,
  stickyTopInset,
  paragraphIndent: indentParagraphs = false,
  annotationSlot,
  onAnnotationAdded,
  onAnnotationsCleared,
  onAnnotationRevisionChange,
  chapterAnnotations = false,
  mobile = false,
}: CodeMirrorEditorProps) {
  const inkThemeName = useThemeStore(s => s.resolvedTheme)
  const uiText = useLocaleStore(s => s.text)
  const findLocale = useLocaleStore(activeInterfaceLocale)
  const [findPanel, setFindPanel] = useState<FindPanelHandle | null>(null)
  const editorRef = useRef<ReactCodeMirrorRef>(null)

  const lastEmittedContentRef = useRef(content)
  const [editorContent, setEditorContent] = useState(content)
  const [noteDraft, setNoteDraft] = useState<string | null>(null)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [noteIntent, setNoteIntent] = useState<'annotate' | 'instruct'>('annotate')
  const [composing, setComposing] = useState(false)
  const [annotations, setAnnotations] = useState<EditorInlineAnnotation[]>([])
  // D3-5 移动模式（mobile=false 时这些状态不产生任何 DOM 变化）
  const [mobileFindOpen, setMobileFindOpen] = useState(false)
  const [mobileFindQuery, setMobileFindQuery] = useState('')
  const [mobileReplaceText, setMobileReplaceText] = useState('')
  const [mobileFindView, setMobileFindView] = useState<{ total: number; index: number; invalid: boolean; replaced: number | null }>({ total: 0, index: 0, invalid: false, replaced: null })
  const [mobileFindOptions, setMobileFindOptions] = useState<FindOptions>({})
  const [mobileFindPending, setMobileFindPending] = useState(false)
  const mobileFindRef = useRef({ open: false, query: '' })
  const mobileFindOptionsRef = useRef<FindOptions>({})
  const mobileFindSyncRef = useRef({ queued: false, changed: false })
  const mobileFindReplacePendingRef = useRef(false)
  const mobileFindDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mobileFindToastDismissRef = useRef<(() => void) | null>(null)
  // D3-4n / D-05：移动批注列表展开态（关闭后由「批注 N」chip 重新打开）、新增批注时自动展开、输入引用文案
  const [annotationListOpen, setAnnotationListOpen] = useState(true)
  const annotationCountRef = useRef(0)
  const [noteQuote, setNoteQuote] = useState('')
  const [inlineReview, setInlineReview] = useState<{ before: string; after: string; annotations: EditorInlineAnnotation[]; sessionKey: string; filePath?: string
    client: ReturnType<typeof createEditorInlineGeneration>; candidate: { artifactId: string; textHash: string } } | null>(null)
  const hasEmittedInitialCount = useRef(false)
  const composingRef = useRef(false)
  const pendingExternalContentRef = useRef<string | null>(null)
  const latestContentPropRef = useRef(content)
  const charCountHandlerRef = useRef(onCharCountChange)
  useLayoutEffect(() => {
    latestContentPropRef.current = content
    charCountHandlerRef.current = onCharCountChange
  }, [content, onCharCountChange])

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true
    setComposing(true)
  }, [])
  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false
    setComposing(false)
    queueMicrotask(() => {
      const pending = pendingExternalContentRef.current
      if (pending === null) return
      pendingExternalContentRef.current = null
      if (pending !== latestContentPropRef.current) return
      lastEmittedContentRef.current = pending
      setAnnotations([])
      setNoteDraft(null)
      setEditorContent(pending)
      charCountHandlerRef.current?.(countDraftUnits(pending))
    })
  }, [])

  useEffect(() => {
    if (!hasEmittedInitialCount.current) {
      onCharCountChange?.(countDraftUnits(content))
      hasEmittedInitialCount.current = true
    }

    if (content !== lastEmittedContentRef.current) {
      if (composingRef.current) {
        pendingExternalContentRef.current = content
        return
      }
      pendingExternalContentRef.current = null
      lastEmittedContentRef.current = content
      setAnnotations([])
      setNoteDraft(null)
      setEditorContent(content)
      onCharCountChange?.(countDraftUnits(content))
    }
  }, [content, onCharCountChange])

  const [bubbleOpen, setBubbleOpen] = useState(false)
  const [bubblePos, setBubblePos] = useState<BubblePosition>({ top: 0, left: 0, inView: false })
  const [aiResult, setAiResult] = useState<string | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const [copyFailedFor, setCopyFailedFor] = useState<string | null>(null)
  const [activeAIAction, setActiveAIAction] = useState<EditorInlineRequest['action'] | null>(null)
  const [activeNote, setActiveNote] = useState<string | null>(null)
  const [bubbleSize, setBubbleSize] = useState({ width: 0, height: 0 })
  const bubbleRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const measure = () => setBubbleSize(size => size.width === node.offsetWidth && size.height === node.offsetHeight ? size : { width: node.offsetWidth, height: node.offsetHeight })
    measure()
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const bubbleLeft = clampBubbleLeft(bubblePos.left, bubbleSize.width / 2)
  const bubbleTop = visibleBubbleTop(bubblePos, bubbleSize.height)
  const [loadingDots, setLoadingDots] = useState('.')
  const [selectionRange, setSelectionRange] = useState<{ from: number, to: number } | null>(null)
  const aiRequestSequenceRef = useRef(0)
  const aiTargetRef = useRef<{
    requestSequence: number
    action: EditorInlineRequest['action']
    from: number
    to: number
    selectedText: string
    documentText: string
    filePath?: string
    sessionKey: string
    annotations?: EditorInlineAnnotation[]
    insertsAfter: boolean
  } | null>(null)
  const [materials, setMaterials] = useState(NO_MATERIALS)

  const editableRef = useRef(editable)
  const draftReadonlyRef = useRef(draftReadonly)
  const filePathRef = useRef(filePath)
  useLayoutEffect(() => { editableRef.current = editable; draftReadonlyRef.current = draftReadonly; filePathRef.current = filePath }, [editable, draftReadonly, filePath])
  const aiCandidateRef = useRef<{ artifactId: string; textHash: string } | null>(null)
  const inlineRef = useRef<ReturnType<typeof createEditorInlineGeneration> | null>(null)
  const handleResumeAI = async () => {
    const sequence = aiRequestSequenceRef.current
    try {
      const receipt = await inlineRef.current?.execute()
      if (sequence !== aiRequestSequenceRef.current) return
      const failureCode = receipt?.outcome.receipt.failureCode
      if (isTerminalProviderFailure(failureCode)) { setAiError(displayedErrorMessage(currentInterfaceLocale(), failureCode)); return }
      if (!receipt || receipt.outcome.status !== 'completed' || receipt.outcome.finishReason !== 'stop') throw new Error('EDITOR_INLINE_INCOMPLETE')
      const proof = (receipt.run.candidates ?? receipt.run.artifacts).find(candidate => candidate.text === receipt.outcome.content && candidate.status === 'completed' && candidate.compositionEligible === true)
      aiCandidateRef.current = proof ? { artifactId: proof.artifactId, textHash: proof.textHash } : null
      setAiResult(receipt.outcome.content); setAiError(receipt.sourceStatus === 'current' ? null : uiText('来源已变化，结果仅可复制', 'Sources changed; the result can only be copied.', '参照元が変わったため、結果はコピーのみ可能です。'))
    } catch { if (sequence === aiRequestSequenceRef.current) setAiError(uiText('原运行未完整完成，结果不可应用', 'The original run did not complete; its result cannot be applied.', '元の実行が未完了のため、結果を適用できません。')) }
  }

  const recoveryKey = recoveryHandle ? JSON.stringify([recoveryNonce, recoveryHandle]) : ''
  const restoreRecovery = useEffectEvent((handle: MainGenerationRunHandle) => {
    const session = getActiveProjectSessionContext()
    if (!session) return
    const sequence = ++aiRequestSequenceRef.current
    inlineRef.current?.detach()
    const client = createEditorInlineGeneration(session)
    inlineRef.current = client
    void client.open({ handle }).then(recovery => {
      if (sequence !== aiRequestSequenceRef.current) return
      const target = recovery.context
      aiTargetRef.current = { ...target, requestSequence: sequence, filePath, sessionKey: JSON.stringify(session), insertsAfter: editorInlineInsertsAfterSelection(target) }
      setMaterials(materialsView(target))
      const candidates = recovery.view.candidates ?? recovery.view.artifacts
      const latest = candidates.at(-1)
      aiCandidateRef.current = latest ? { artifactId: latest.artifactId, textHash: latest.textHash } : null
      setAiResult(latest?.text ?? '')
      const applicable = latest?.status === 'completed' && latest.compositionEligible === true && recovery.view.status !== 'cancelled' && recovery.sourceStatus === 'current'
      const resumable = editorCanContinue(recovery)
      setAiError(applicable || resumable ? null : uiText('恢复的候选不可应用，只能复制', 'The recovered candidate cannot be applied; it can only be copied.', '復元した候補はコピーできますが、適用できません。'))
      setActiveAIAction(target.action)
      setActiveNote(target.action === 'instruct' ? target.instruction : target.action === 'batch-instruct' ? uiText(`共 ${target.annotations.length} 条批注`, `${target.annotations.length} annotations`, `注釈は全${target.annotations.length}件`) : null)
      const view = editorRef.current?.view
      const from = Math.min(target.from, view?.state.doc.length ?? 0)
      const to = Math.min(target.to, view?.state.doc.length ?? 0)
      setSelectionRange({ from, to })
      view?.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
      view?.focus()
      const coords = view?.coordsAtPos(from)
      setBubblePos({ top: coords?.top ?? 150, left: coords?.left ?? 200, inView: false })
      setBubbleOpen(true)
      if (resumable) void handleResumeAI()
    }).catch(() => {
      if (sequence !== aiRequestSequenceRef.current) return
      const view = editorRef.current?.view
      const coords = view?.coordsAtPos(view.state.selection.main.from)
      setBubblePos({ top: coords?.top ?? 150, left: coords?.left ?? 200, inView: true })
      setActiveAIAction(null); setAiResult(''); setAiError(uiText('无法恢复原运行', 'The original run could not be restored.', '元の実行を復元できませんでした。')); setBubbleOpen(true)
    })
  })
  useEffect(() => {
    if (!recoveryKey) return
    const [, handle] = JSON.parse(recoveryKey) as [number | undefined, MainGenerationRunHandle]
    restoreRecovery(handle)
  }, [recoveryKey])

  const settingsOpen = useLayoutStore(s => s.settingsOpen)
  // D3-4n / D-05：移动壳下批注输入 / AI 预览改为 .pk-me-dock 内的底部面板（不再依赖选区浮泡坐标与是否在视口内）
  const mobileBubbleVisible = mobile && !inlineReview && bubbleOpen && (aiResult !== null || noteDraft !== null) && (editable || aiResult !== null)
  const bubbleInSight = mobile ? mobileBubbleVisible : bubbleOpen && bubblePos.inView
  const previewShown = bubbleOpen && bubbleInSight && !!aiResult && !settingsOpen
  useEffect(() => { if (previewShown) inlineRef.current?.delivered() }, [previewShown, aiResult])
  useEffect(() => { if (!settingsOpen) inlineReview?.client.delivered() }, [settingsOpen, inlineReview])
  const batchPending = activeAIAction === 'batch-instruct' && aiResult !== null && !(aiResult === '' && aiError !== null)
  const annotationRevision: AnnotationRevisionPhase | null = inlineReview ? 'review' : batchPending ? 'preview' : null
  const revealPreview = useCallback(() => {
    const view = editorRef.current?.view
    const target = aiTargetRef.current
    if (!view || !target) return
    const range = { from: Math.min(target.from, view.state.doc.length), to: Math.min(target.to, view.state.doc.length) }
    setSelectionRange(range)
    view.dispatch({ selection: { anchor: range.from }, effects: EditorView.scrollIntoView(range.from, { y: 'start' }) })
    setBubbleOpen(true)
  }, [])
  const previewHidden = annotationRevision === 'preview' && !bubbleInSight
  useEffect(() => {
    if (!annotationRevision) return
    onAnnotationRevisionChange?.({ phase: annotationRevision, ...(previewHidden ? { reveal: revealPreview } : {}) })
    return () => onAnnotationRevisionChange?.(null)
  }, [onAnnotationRevisionChange, annotationRevision, previewHidden, revealPreview])
  const annotated = annotations.length > 0
  const wasAnnotated = useRef(false)
  useEffect(() => {
    if (wasAnnotated.current && !annotated) onAnnotationsCleared?.()
    wasAnnotated.current = annotated
  }, [annotated, onAnnotationsCleared])

  useEffect(() => () => {
    inlineRef.current?.detach()
    aiRequestSequenceRef.current += 1
    aiTargetRef.current = null
  }, [])

  useEffect(() => () => {
    if (mobileFindDebounceRef.current !== null) {
      clearTimeout(mobileFindDebounceRef.current)
      mobileFindDebounceRef.current = null
    }
    mobileFindToastDismissRef.current?.()
    mobileFindToastDismissRef.current = null
  }, [])

  useEffect(() => {
    if (annotations.length > annotationCountRef.current) setAnnotationListOpen(true)
    annotationCountRef.current = annotations.length
  }, [annotations.length])

  useEffect(() => {
    if (aiResult === '') {
      const timer = setInterval(() => setLoadingDots(d => d.length >= 3 ? '.' : d + '.'), 400)
      return () => clearInterval(timer)
    }
  }, [aiResult])

  const handleUpdate = useCallback((v: ViewUpdate) => {
    if (v.docChanged) {
      const newText = v.state.doc.toString()
      const changedByAuthor = newText !== lastEmittedContentRef.current
      lastEmittedContentRef.current = newText
      if (changedByAuthor) setAnnotations(current => current.flatMap(annotation => {
        const from = v.changes.mapPos(annotation.from, 1)
        const to = v.changes.mapPos(annotation.to, -1)
        return to > from ? [{ ...annotation, from, to, selectedText: newText.slice(from, to) }] : []
      }))
      if (changedByAuthor) onChange?.(newText)

      const cnt = countDraftUnits(newText)
      onCharCountChange?.(cnt)
    }

    if (v.selectionSet || v.docChanged || v.geometryChanged) {
      const sel = v.state.selection.main
      if (sel.empty || sel.to - sel.from < 1) {
        if (aiResult === null) { setBubbleOpen(false); setSelectionRange(null); setNoteDraft(null) }
      } else {
        setSelectionRange({ from: sel.from, to: sel.to })
        if (!aiResult && (v.selectionSet || v.docChanged)) {
          setBubbleOpen(true)
        }
      }
    }

    // D3-5 移动查找面板：编辑/选区变化后同步匹配计数、当前索引与高亮（微任务里等视图状态稳定再读）
    if (mobile && mobileFindRef.current.open && (v.docChanged || v.selectionSet)) {
      const sync = mobileFindSyncRef.current
      sync.changed = sync.changed || v.docChanged
      if (!sync.queued) {
        sync.queued = true
        queueMicrotask(() => {
          const changed = sync.changed
          sync.queued = false
          sync.changed = false
          const view = editorRef.current?.view
          const query = mobileFindRef.current.query
          if (!view || !mobileFindRef.current.open) return
          const { matches, invalid } = findMatches(view.state.doc.toString(), query, mobileFindOptionsRef.current)
          const sel = view.state.selection.main
          const index = matches.length === 0 ? 0 : (matchIndexAt(matches, sel.from, sel.to) || nearestMatchIndex(matches, sel.from))
          const preserveReplaced = mobileFindReplacePendingRef.current
          mobileFindReplacePendingRef.current = false
          setMobileFindView(prev => {
            const replaced = changed && !preserveReplaced ? null : prev.replaced
            if (prev.total === matches.length && prev.index === index && prev.invalid === invalid && prev.replaced === replaced) return prev
            return { total: matches.length, index, invalid, replaced }
          })
          setMobileFindHighlightsInView(view, matches, index)
        })
      }
    }
  }, [onChange, onCharCountChange, aiResult, mobile])

  useEffect(() => {
    if (!bubbleOpen || !selectionRange || !editorRef.current?.view) return;

    const view = editorRef.current.view;
    const scrollDOM = fitContent ? scrollParentOf(view.dom) ?? view.scrollDOM : view.scrollDOM;

    let rafId: number;

    const besideFind = (top: number, bottom: number) => findPanel ? { top, bottom, panelBottom: findPanel.dom.getBoundingClientRect().bottom } : undefined

    const updatePosition = () => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        const start = view.coordsAtPos(selectionRange.from)
        if (!start) {
          setBubbleOpen(false)
          return
        }
        const viewRect = scrollDOM.getBoundingClientRect()
        const bottom = view.coordsAtPos(selectionRange.to, -1)?.bottom ?? Infinity
        const inView = bottom >= viewRect.top && start.top <= viewRect.bottom
        setBubblePos({ top: inView ? selectionBubbleTop(start.top, bottom, viewRect) : start.top, left: start.left, inView, beside: besideFind(start.top, bottom) })
        return
      }

      const range = sel.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      const viewRect = scrollDOM.getBoundingClientRect()

      if (rect.bottom < viewRect.top || rect.top > viewRect.bottom || rect.width === 0) {
        setBubbleOpen(false)
        return
      }

      setBubblePos({ top: selectionBubbleTop(rect.top, rect.bottom, viewRect), left: rect.left + rect.width / 2, inView: true, beside: besideFind(rect.top, rect.bottom) })
    }

    const onScrollOrResize = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(updatePosition)
    }

    scrollDOM.addEventListener('scroll', onScrollOrResize, { passive: true })
    window.addEventListener('resize', onScrollOrResize, { passive: true })

    rafId = requestAnimationFrame(updatePosition)

    return () => {
      scrollDOM.removeEventListener('scroll', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [bubbleOpen, selectionRange, fitContent, findPanel])

  const cmTheme = useMemo(() => EditorView.theme({
    "&": {
      height: "100%",
      fontSize: mode === 'prose' ? "16px" : "14px",
      backgroundColor: "transparent",
      fontFamily: (mode === 'prose' || mode === 'document') ? "var(--font-writing)" : "inherit"
    },
    ".cm-scroller": {
      overflow: "auto",
      paddingBottom: "100px",
      cursor: "text",
      fontFamily: (mode === 'prose' || mode === 'document') ? "var(--font-writing)" : "inherit"
    },
    ".cm-content": {
      width: "100%",
      maxWidth: "800px",
      margin: "0 auto",
      padding: "40px",
      lineHeight: "1.8",
      color: "var(--ink)",
      cursor: "text",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
    ".cm-activeLine": { backgroundColor: "transparent" },
    ".cm-selectionBackground, .cm-focused .cm-selectionBackground": { backgroundColor: "var(--sunken) !important" },
    ".cm-editor-annotation": { backgroundColor: "var(--sunken)", borderBottom: "2px solid var(--accent)" },
    ".cm-line": { padding: "0" },
    ".cm-placeholder": { color: "var(--ink-3)" },
    ".cm-lp-paperhead": {
      padding: "8px 0 28px",
      textAlign: "center",
      color: "var(--ink)",
      fontFamily: "var(--font-writing)",
    },
    ".cm-lp-paperhead h2": { margin: "0", fontSize: "1.65em", fontWeight: "600" },
    ".cm-lp-paperhead-sub": { marginTop: "6px", fontSize: "0.8em", color: "var(--ink-3)" },
    ".cm-lp-h": { fontWeight: "600", lineHeight: "1.5" },
    ".cm-lp-h1": { fontSize: "1.5em" },
    ".cm-lp-h2": { fontSize: "1.3em" },
    ".cm-lp-h3": { fontSize: "1.15em" },
    ".cm-lp-strong": { fontWeight: "700" },
    ".cm-lp-em": { fontStyle: "italic" },
    ".cm-lp-dropcap-char": {
      color: "var(--accent)",
      fontSize: "2.4em",
      fontWeight: "600",
      lineHeight: "0.8",
    },
  }), [mode])

  const paperHeadTitle = paperHead?.title ?? null
  const paperHeadSubtitle = paperHead?.subtitle ?? ''
  const stablePaperHead = useMemo<PaperHead | null>(
    () => paperHeadTitle === null ? null : { title: paperHeadTitle, subtitle: paperHeadSubtitle },
    [paperHeadTitle, paperHeadSubtitle],
  )
  useEffect(() => {
    const view = editorRef.current?.view
    if (!view) return
    const builder = new RangeSetBuilder<Decoration>()
    for (const annotation of annotations) {
      builder.add(annotation.from, annotation.to, Decoration.mark({ class: 'cm-editor-annotation', attributes: { title: annotation.instruction } }))
    }
    view.dispatch({ effects: setAnnotationDecorations.of(builder.finish()) })
  }, [annotations])

  const extensions = useMemo(() => {
    const exts: Extension[] = [
      search({ top: true, createPanel: view => {
        const panel = new FindPanelHandle(view, closed => setFindPanel(current => current === closed ? null : current))
        setFindPanel(panel)
        return panel
      } }),
      EditorView.lineWrapping,
      ...(mode === 'prose' ? [proseTab] : []),
      EditorState.phrases.of(FIND_PHRASES[findLocale] ?? NO_PHRASES),
    ]
    if (mode === 'document' || mode === 'prose') {
      exts.push(markdown({
        base: markdownLanguage,
        codeLanguages: languages,
        extensions: mode === 'prose' ? { parseInline: [{
          name: 'HanRun',
          before: 'Escape',
          parse(cx, next, pos) {
            if (next < 0x4e00 || next > 0x9fff) return -1
            do { pos += 1 } while (pos < cx.end && cx.char(pos) >= 0x4e00 && cx.char(pos) <= 0x9fff)
            return pos
          },
        }] } : undefined,
      }))
    }
    if (mode === 'prose') exts.push(...livePreview())
    if (indentParagraphs) exts.push(paragraphIndent)
    exts.push(annotationDecorationField)
    if (mobile) exts.push(mobileFindHighlightField, ...mobileEditorExtensions())
    if (stickyTopInset) exts.push(EditorView.scrollMargins.of(view => ({ top: stickyTopInset(view.dom) })))
    exts.push(paperHeadFacet.of(stablePaperHead))
    return exts
  }, [mode, stablePaperHead, findLocale, indentParagraphs, stickyTopInset, mobile])

  const handleAIAction = async (request: EditorInlineRequest, targetRange = selectionRange) => {
    let requestSequence: number | null = null
    try {
      if (!targetRange || !editorRef.current?.view || !editable) return
      const session = getActiveProjectSessionContext()
      if (!session) throw new Error('EDITOR_INLINE_PROJECT_REQUIRED')
      const view = editorRef.current.view
      requestSequence = ++aiRequestSequenceRef.current
      const documentText = view.state.doc.toString()
      const base = { ...request, from: targetRange.from, to: targetRange.to,
        selectedText: view.state.sliceDoc(targetRange.from, targetRange.to), documentText, ...(filePath ? { filePath } : {}) }
      inlineRef.current?.detach()
      inlineRef.current = null
      aiTargetRef.current = null
      aiCandidateRef.current = null
      setActiveAIAction(request.action)
      setActiveNote(request.action === 'instruct' ? request.instruction : request.action === 'batch-instruct' ? uiText(`共 ${request.annotations.length} 条批注`, `${request.annotations.length} annotations`, `注釈は全${request.annotations.length}件`) : null)
      setNoteDraft(null); setAiResult(''); setAiError(null); setMaterials(NO_MATERIALS)
      const novelConfig: Partial<NovelConfig> = useProjectStore.getState().currentProject?.novelConfig ?? {}
      const prepared = chapterNumber === undefined ? undefined : await prepareEditorChapterContext({ session, novelConfig,
        language: resolveWritingLanguage(novelConfig.writingLanguage), chapterNumber, action: request.action, precedingChars: targetRange.from })
      if (requestSequence !== aiRequestSequenceRef.current) return
      if (filePathRef.current !== filePath || !sameProjectSessionContext(session, getActiveProjectSessionContext())) {
        setAiResult(null); setActiveAIAction(null); setBubbleOpen(false)
        return
      }
      const input = prepared ? { ...base, chapterContext: prepared.context } : base
      aiTargetRef.current = { ...input, requestSequence, filePath, sessionKey: JSON.stringify(session), insertsAfter: false }
      const client = createEditorInlineGeneration(session)
      inlineRef.current = client
      const recovery = await client.open({ input, modelId: routeModelId('editor-inline') ?? '', uiActionNonce: crypto.randomUUID() })
      if (requestSequence !== aiRequestSequenceRef.current) return
      aiTargetRef.current.insertsAfter = editorInlineInsertsAfterSelection(recovery.context)
      setMaterials(materialsView(recovery.context, prepared?.threadsLeftOut))
      onGenerationHandle?.(recovery.view.handle)
      const receipt = await client.execute()
      if (requestSequence !== aiRequestSequenceRef.current) return
      if (receipt.outcome.status !== 'completed' || receipt.outcome.finishReason !== 'stop') {
        setAiResult('')
        const failureCode = receipt.outcome.receipt.failureCode
        setAiError(networkFailureText(receipt.outcome.receipt, currentInterfaceLocale())
          ?? (failureCode ? displayedErrorMessage(currentInterfaceLocale(), failureCode)
            : uiText('生成未完整完成，结果不可应用', 'Generation did not complete; the result cannot be applied.', '生成が未完了のため、結果を適用できません。')))
        return
      }
      const proof = (receipt.run.candidates ?? receipt.run.artifacts).find(candidate => candidate.text === receipt.outcome.content && candidate.status === 'completed' && candidate.compositionEligible === true)
      aiCandidateRef.current = proof ? { artifactId: proof.artifactId, textHash: proof.textHash } : null
      const documentChanged = view.state.doc.toString() !== input.documentText
      if (request.action === 'batch-instruct' && proof && receipt.sourceStatus === 'current' && !documentChanged && onCommitAnnotations) {
        setInlineReview({ before: input.documentText, after: receipt.outcome.content, annotations: request.annotations, sessionKey: JSON.stringify(session), filePath, client, candidate: { artifactId: proof.artifactId, textHash: proof.textHash } })
        setAiResult(null); setBubbleOpen(false)
        return
      }
      setAiResult(receipt.outcome.content)
      if (receipt.sourceStatus !== 'current') setAiError(uiText('来源已变化，结果仅可复制', 'Sources changed; the result can only be copied.', '参照元が変わったため、結果はコピーのみ可能です。'))
      else if (request.action === 'batch-instruct' && documentChanged) setAiError(uiText('正文或原目标已变化，结果未应用；你仍可复制预览内容', 'The document or original target changed. The result was not applied; you can still copy the preview.', '本文または対象箇所が変わったため、結果は適用されていません。プレビューの内容はコピーできます。'))
    } catch {
      if (requestSequence !== aiRequestSequenceRef.current) return
      setAiResult(''); setAiError(uiText('生成失败，结果不可应用', 'Generation failed; the result cannot be applied.', '生成に失敗したため、結果を適用できません。'))
    }
  }

  const handleAcceptAI = async () => {
    const target = aiTargetRef.current
    if (target && aiResult && editorRef.current?.view) {
      const view = editorRef.current.view
      if (!editable) {
        setAiError(uiText(
          '正文已变为只读，结果未应用；你仍可复制预览内容',
          'The document is now read-only. The result was not applied; you can still copy the preview.',
          '本文が読み取り専用になったため、結果は適用されていません。プレビューの内容はコピーできます。',
        ))
        return
      }
      try {
        const recovery = await inlineRef.current?.read()
        if (target.requestSequence !== aiRequestSequenceRef.current) return
        const proof = (recovery?.view.candidates ?? recovery?.view.artifacts ?? []).find(candidate => candidate.artifactId === aiCandidateRef.current?.artifactId && candidate.textHash === aiCandidateRef.current?.textHash && candidate.text === aiResult && candidate.status === 'completed' && candidate.compositionEligible === true)
        if (!proof || !recovery || recovery.sourceStatus !== 'current' || recovery.view.status === 'cancelled') throw new Error('EDITOR_INLINE_SOURCE_CHANGED')
      } catch {
        if (target.requestSequence !== aiRequestSequenceRef.current) return
        setAiError(uiText('来源已变化，结果仅可复制', 'Sources changed; the result can only be copied.', '参照元が変わったため、結果はコピーのみ可能です。'))
        return
      }
      const targetStillCurrent = (
        editableRef.current
        && target.filePath === filePathRef.current
        && target.requestSequence === aiRequestSequenceRef.current
        && target.filePath === filePath
        && target.sessionKey === JSON.stringify(getActiveProjectSessionContext())
        && view.state.doc.toString() === target.documentText
        && view.state.sliceDoc(target.from, target.to) === target.selectedText
      )
      if (!targetStillCurrent) {
        setAiError(uiText(
          '正文或原目标已变化，结果未应用；你仍可复制预览内容',
          'The document or original target changed. The result was not applied; you can still copy the preview.',
          '本文または対象箇所が変わったため、結果は適用されていません。プレビューの内容はコピーできます。',
        ))
        return
      }
      const client = inlineRef.current
      const candidate = aiCandidateRef.current
      if (target.action === 'batch-instruct' && target.annotations && onCommitAnnotations && client && candidate) {
        setInlineReview({ before: target.documentText, after: aiResult, annotations: target.annotations, sessionKey: target.sessionKey, filePath: target.filePath, client, candidate })
        aiTargetRef.current = null
        setAiResult(null)
        setBubbleOpen(false)
        return
      }
      view.dispatch({
        changes: target.insertsAfter ? continuationInsert(target.documentText, target.to, aiResult, mode === 'prose') : { from: target.from, to: target.to, insert: aiResult }
      })
      if (target.action === 'batch-instruct') setAnnotations([])
    }
    aiTargetRef.current = null
    setAiResult(null)
    setBubbleOpen(false)
  }

  const submitNote = () => {
    const instruction = noteDraft ?? ''
    const view = editorRef.current?.view
    if (!instruction.trim() || !selectionRange || !view) return
    if (noteIntent === 'instruct') {
      // D3-5 移动选区快捷条「按意见改」：对当前选区发起 instruct（先预览，不直接覆盖）
      setNoteDraft(null)
      setNoteQuote('')
      setNoteError(null)
      void handleAIAction({ action: 'instruct', instruction })
      return
    }
    if (annotations.length >= EDITOR_INLINE_ANNOTATION_MAX_COUNT) {
      setNoteError(uiText(`最多保留 ${EDITOR_INLINE_ANNOTATION_MAX_COUNT} 条批注`, `You can keep up to ${EDITOR_INLINE_ANNOTATION_MAX_COUNT} annotations.`, `注釈は${EDITOR_INLINE_ANNOTATION_MAX_COUNT}件まで保持できます。`))
      return
    }
    if (annotations.some(annotation => selectionRange.from < annotation.to && selectionRange.to > annotation.from)) {
      setNoteError(uiText('这段正文与已有批注重叠，请先删除重叠批注', 'This passage overlaps an existing annotation. Remove the overlapping annotation first.', 'この箇所にはすでに注釈があります。重なる注釈を先に削除してください。'))
      return
    }
    const annotation: EditorInlineAnnotation = {
      id: crypto.randomUUID(),
      ...selectionRange,
      selectedText: view.state.sliceDoc(selectionRange.from, selectionRange.to),
      instruction,
    }
    setAnnotations([...annotations, annotation].sort((a, b) => a.from - b.from || a.to - b.to))
    setNoteDraft(null)
    setNoteQuote('')
    setNoteError(null)
    setBubbleOpen(false)
    onAnnotationAdded?.(annotations.length === 0)
    // D3-4b 移动端：批注添加后收起选区与快捷条（09 D-05），桌面保持原行为
    if (mobile) view.dispatch({ selection: { anchor: selectionRange.to } })
    view.contentDOM.focus({ preventScroll: true })
  }

  const cancelNote = () => {
    setNoteDraft(null)
    setNoteQuote('')
    setNoteError(null)
    editorRef.current?.view?.focus()
  }

  const removeAnnotation = (id: string) => {
    setAnnotations(annotations.filter(annotation => annotation.id !== id))
  }

  const clearAnnotations = () => {
    setAnnotations([])
  }

  const locateAnnotation = (annotation: EditorInlineAnnotation) => {
    const view = editorRef.current?.view
    if (view) selectInCenter(view, annotation.from, annotation.to)
    // D3-4n / D-05：移动端点批注引用定位后收起批注列表（09 D-05）；桌面保持原样
    if (mobile) setAnnotationListOpen(false)
  }

  /* ---------- D3-5 移动编辑器：查找替换 / 选区快捷条 / 键盘快捷条 ---------- */

  const syncMobileFindSelection = (view: EditorView, matches: readonly FindMatch[], index: number) => {
    const match = matchAtIndex(matches, index)
    if (!match) return
    view.dispatch({
      selection: EditorSelection.range(match.from, match.to),
      effects: EditorView.scrollIntoView(match.from, { y: 'nearest', yMargin: 64 }),
    })
  }

  const clearMobileFindDebounce = () => {
    if (mobileFindDebounceRef.current !== null) {
      clearTimeout(mobileFindDebounceRef.current)
      mobileFindDebounceRef.current = null
    }
  }

  const dismissMobileFindToast = () => {
    mobileFindToastDismissRef.current?.()
    mobileFindToastDismissRef.current = null
  }

  // D3-4n / D-06：替换成功后的 Snackbar，带「撤销」走 CodeMirror history（与键盘快捷条撤销同一能力）
  const showMobileReplaceToast = (count: number, all: boolean) => {
    if (count <= 0) return
    dismissMobileFindToast()
    const message = all
      ? uiText(`已全部替换 ${count} 处`, `Replaced all ${count}`, `すべて置換しました（${count}件）`)
      : uiText(`已替换 ${count} 处`, `Replaced ${count}`, `${count}件を置換しました`)
    mobileFindToastDismissRef.current = actionToast.show({
      type: 'success',
      message,
      duration: 6000,
      actions: [{
        label: uiText('撤销', 'Undo', '元に戻す'),
        onClick: () => {
          const view = editorRef.current?.view
          if (view) mobileUndo(view)
        },
      }],
    })
  }

  const applyMobileFindQuery = () => {
    const view = editorRef.current?.view
    const query = mobileFindRef.current.query
    setMobileFindPending(false)
    if (!view) return
    if (!query) {
      setMobileFindView({ total: 0, index: 0, invalid: false, replaced: null })
      setMobileFindHighlightsInView(view, [], 0)
      return
    }
    const result = findMatches(view.state.doc.toString(), query, mobileFindOptionsRef.current)
    const total = result.matches.length
    const sel = view.state.selection.main
    // 当前选区仍是匹配项时保持在该处；否则跳到选区起点之后的最近匹配（与编辑后同步口径一致）
    const index = total > 0 ? (matchIndexAt(result.matches, sel.from, sel.to) || nearestMatchIndex(result.matches, sel.from) || 1) : 0
    if (index > 0) syncMobileFindSelection(view, result.matches, index)
    setMobileFindView({ total, index, invalid: result.invalid, replaced: null })
    setMobileFindHighlightsInView(view, result.matches, index)
  }

  const openMobileFind = () => {
    clearMobileFindDebounce()
    mobileFindRef.current = { open: true, query: mobileFindRef.current.query }
    setMobileFindOpen(true)
    applyMobileFindQuery()
  }

  const closeMobileFind = () => {
    clearMobileFindDebounce()
    setMobileFindPending(false)
    mobileFindRef.current = { open: false, query: mobileFindRef.current.query }
    setMobileFindOpen(false)
    setMobileFindView({ total: 0, index: 0, invalid: false, replaced: null })
    const view = editorRef.current?.view
    if (!view) return
    setMobileFindHighlightsInView(view, [], 0)
    view.focus()
  }

  // D3-4n / D-06：输入防抖 120ms 重算；清空查询立即复位高亮
  const changeMobileFindQuery = (next: string) => {
    mobileFindRef.current = { open: true, query: next }
    setMobileFindQuery(next)
    clearMobileFindDebounce()
    if (!next) {
      applyMobileFindQuery()
      return
    }
    setMobileFindPending(true)
    mobileFindDebounceRef.current = setTimeout(() => {
      mobileFindDebounceRef.current = null
      if (!mobileFindRef.current.open) return
      applyMobileFindQuery()
    }, 120)
  }

  const changeMobileFindOptions = (next: FindOptions) => {
    mobileFindOptionsRef.current = next
    setMobileFindOptions(next)
    clearMobileFindDebounce()
    setMobileFindPending(false)
    if (mobileFindRef.current.open) applyMobileFindQuery()
  }

  const stepMobileFind = (direction: 1 | -1) => {
    const view = editorRef.current?.view
    if (!view) return
    clearMobileFindDebounce()
    setMobileFindPending(false)
    const result = findMatches(view.state.doc.toString(), mobileFindRef.current.query, mobileFindOptionsRef.current)
    const total = result.matches.length
    if (total === 0) {
      setMobileFindView(prev => ({ ...prev, total: 0, index: 0, invalid: result.invalid, replaced: null }))
      return
    }
    const sel = view.state.selection.main
    const current = matchIndexAt(result.matches, sel.from, sel.to)
    let index: number
    if (direction === 1) {
      index = current > 0 ? cycleMatchIndex(current, total, 1) : nearestMatchIndex(result.matches, sel.head)
    } else if (current > 0) {
      index = cycleMatchIndex(current, total, -1)
    } else {
      let before = 0
      for (let i = 0; i < result.matches.length; i += 1) {
        if (result.matches[i]!.to <= sel.from) before = i + 1
      }
      index = before > 0 ? before : total
    }
    syncMobileFindSelection(view, result.matches, index)
    setMobileFindView(prev => ({ ...prev, total, index, invalid: result.invalid, replaced: null }))
    setMobileFindHighlightsInView(view, result.matches, index)
  }

  const replaceMobileFindCurrent = () => {
    const view = editorRef.current?.view
    if (!view || !editable || view.state.readOnly) return
    clearMobileFindDebounce()
    setMobileFindPending(false)
    const query = mobileFindRef.current.query
    if (!query) return
    const options = mobileFindOptionsRef.current
    const current = view.state.doc.toString()
    const result = findMatches(current, query, options)
    const total = result.matches.length
    if (total === 0) {
      setMobileFindView(prev => ({ ...prev, total: 0, index: 0, invalid: result.invalid, replaced: null }))
      return
    }
    const sel = view.state.selection.main
    const index = matchIndexAt(result.matches, sel.from, sel.to) || nearestMatchIndex(result.matches, sel.from) || 1
    const match = matchAtIndex(result.matches, index)
    const outcome = replaceMatchAt(current, result.matches, index, mobileReplaceText)
    if (!match || !outcome) return
    mobileFindReplacePendingRef.current = true
    view.dispatch({
      changes: { from: match.from, to: match.to, insert: mobileReplaceText },
      selection: { anchor: match.from + mobileReplaceText.length },
      userEvent: 'input.replace',
      scrollIntoView: true,
    })
    const caret = match.from + mobileReplaceText.length
    const nextFind = findMatches(view.state.doc.toString(), query, options)
    const nextTotal = nextFind.matches.length
    const nextIndex = nextTotal > 0 ? nearestMatchIndex(nextFind.matches, caret) : 0
    syncMobileFindSelection(view, nextFind.matches, nextIndex)
    setMobileFindView({ total: nextTotal, index: nextIndex, invalid: nextFind.invalid, replaced: outcome.count })
    setMobileFindHighlightsInView(view, nextFind.matches, nextIndex)
    showMobileReplaceToast(outcome.count, false)
    // 已在 dispatch 时排队的 handleUpdate 微任务之后复位，避免把本次「已替换」状态清掉
    queueMicrotask(() => { mobileFindReplacePendingRef.current = false })
  }

  const replaceMobileFindAll = () => {
    const view = editorRef.current?.view
    if (!view || !editable || view.state.readOnly) return
    clearMobileFindDebounce()
    setMobileFindPending(false)
    const query = mobileFindRef.current.query
    if (!query) return
    const options = mobileFindOptionsRef.current
    const current = view.state.doc.toString()
    const result = findMatches(current, query, options)
    if (result.matches.length === 0) {
      setMobileFindView(prev => ({ ...prev, total: 0, index: 0, invalid: result.invalid, replaced: null }))
      return
    }
    const outcome = replaceAllMatches(current, query, mobileReplaceText, options)
    const first = result.matches[0]!
    mobileFindReplacePendingRef.current = true
    view.dispatch({
      changes: result.matches.map(match => ({ from: match.from, to: match.to, insert: mobileReplaceText })),
      selection: { anchor: first.from + mobileReplaceText.length },
      userEvent: 'input.replace.all',
      scrollIntoView: true,
    })
    const caret = first.from + mobileReplaceText.length
    const nextFind = findMatches(view.state.doc.toString(), query, options)
    const nextTotal = nextFind.matches.length
    const nextIndex = nextTotal > 0 ? nearestMatchIndex(nextFind.matches, caret) : 0
    syncMobileFindSelection(view, nextFind.matches, nextIndex)
    setMobileFindView({ total: nextTotal, index: nextIndex, invalid: nextFind.invalid, replaced: outcome.count })
    setMobileFindHighlightsInView(view, nextFind.matches, nextIndex)
    showMobileReplaceToast(outcome.count, true)
    queueMicrotask(() => { mobileFindReplacePendingRef.current = false })
  }

  const startMobileNote = (intent: 'annotate' | 'instruct') => {
    if (!editable || !selectionRange) return
    setNoteError(null)
    setNoteIntent(intent)
    setNoteDraft('')
    const view = editorRef.current?.view
    setNoteQuote(view ? view.state.sliceDoc(selectionRange.from, selectionRange.to) : '')
    setBubbleOpen(true)
  }

  const handleMobileSelectionAction = (action: MobileSelectionAction) => {
    if (!editable || !selectionRange) return
    if (action === 'annotate') { startMobileNote('annotate'); return }
    if (action === 'instruct') { startMobileNote('instruct'); return }
    // 取消上一次预览后选区仍在：再次点动作时重新打开底部预览面板
    setBubbleOpen(true)
    void handleAIAction({ action })
  }

  const collapseMobileSelection = () => {
    const view = editorRef.current?.view
    if (!view) return
    view.dispatch({ selection: { anchor: view.state.selection.main.head } })
  }

  const handleMobileIndent = () => {
    const view = editorRef.current?.view
    if (view) insertIndent(view)
  }

  const handleMobileUndo = () => {
    const view = editorRef.current?.view
    if (view) mobileUndo(view)
  }

  const handleMobileRedo = () => {
    const view = editorRef.current?.view
    if (view) mobileRedo(view)
  }

  const handleMobileAnnotateFromAccessory = () => {
    if (selectionRange) { startMobileNote('annotate'); return }
    if (annotations.length > 0) {
      setAnnotationListOpen(true)
      if (typeof document !== 'undefined') document.querySelector<HTMLElement>('.cm-annotations')?.scrollIntoView({ block: 'nearest' })
    }
  }

  const handleMobileDismiss = () => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
    editorRef.current?.view?.contentDOM.blur()
  }

  useImperativeHandle(ref, () => ({
    locate: (passage, line) => {
      const view = editorRef.current?.view
      if (!view) return false
      const body = view.state.doc.toString()
      const find = (wanted: string) => {
        const verbatim = body.indexOf(wanted)
        return verbatim < 0 ? body.indexOf(wanted.trim()) : verbatim + wanted.search(/\S/)
      }
      const sentence = line.text.trim()
      const found = find(passage)
      const from = found < 0 ? find(line.text) : found + line.start + line.text.search(/\S/) - passage.search(/\S/)
      if (from < 0) return false
      setNoteDraft(null)
      selectInCenter(view, from, from + sentence.length)
      return true
    },
    openFind: () => {
      const view = editorRef.current?.view
      if (!view) return
      if (!mobile) { openSearchPanel(view); return }
      // D3-5 移动/只读稿：走底部查找替换面板（只读时由面板隐藏替换行）
      clearMobileFindDebounce()
      setMobileFindPending(false)
      mobileFindRef.current = { open: true, query: mobileFindRef.current.query }
      setMobileFindOpen(true)
      const query = mobileFindRef.current.query
      if (!query) return
      const result = findMatches(view.state.doc.toString(), query, mobileFindOptionsRef.current)
      const sel = view.state.selection.main
      const index = result.matches.length === 0 ? 0 : (matchIndexAt(result.matches, sel.from, sel.to) || nearestMatchIndex(result.matches, sel.head))
      const match = matchAtIndex(result.matches, index)
      if (match) {
        view.dispatch({
          selection: EditorSelection.range(match.from, match.to),
          effects: EditorView.scrollIntoView(match.from, { y: 'nearest', yMargin: 64 }),
        })
      }
      setMobileFindView({ total: result.matches.length, index, invalid: result.invalid, replaced: null })
      setMobileFindHighlightsInView(view, result.matches, index)
    },
  }), [mobile])

  const handleBatchRevision = () => {
    const view = editorRef.current?.view
    const current = annotations.map(annotation => ({ ...annotation }))
    if (!view || current.length === 0) return
    const range = { from: 0, to: view.state.doc.length }
    setSelectionRange(range)
    setBubbleOpen(true)
    void handleAIAction({ action: 'batch-instruct', annotations: current }, range)
  }

  const handleRejectAI = () => {
    const client = inlineRef.current
    if (client) void ignoreFailure('inline generation cancellation failed', () => client.cancel())
    aiRequestSequenceRef.current += 1
    aiTargetRef.current = null
    setAiResult(null)
    setAiError(null)
    setBubbleOpen(false)
  }

  const cmBasicSetup = useMemo(() => ({
    lineNumbers: false,
    foldGutter: false,
    dropCursor: false,
    allowMultipleSelections: false,
    indentOnInput: false,
    highlightActiveLine: false,
    highlightActiveLineGutter: false,
    searchKeymap: true,
    autocompletion: mode !== 'prose',
    completionKeymap: mode !== 'prose',
  }), [mode])

  const panelTitle = chapterAnnotations ? uiText('本章批注', 'Chapter annotations', 'この章の注釈') : uiText('批注', 'Annotations', '注釈')
  // D3-4n / D-05：移动端批注列表关闭后不再占槽（由底部「批注 N」chip 重新打开）；桌面恒按原条件显示
  const annotationPanel = editable && !annotationRevision && !(aiResult !== null && bubbleInSight) && annotations.length > 0 && (!mobile || annotationListOpen) ? (
    <aside
      role="region"
      className="paper-ink cm-annotations"
      data-theme={inkThemeName}
      aria-label={panelTitle}
      onKeyDown={mobile ? (event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        setAnnotationListOpen(false)
      } : undefined}
    >
      <div className="cm-annotations-head">
        <div className="cm-selbar-title">
          <MessageSquareText size={13} aria-hidden="true" />
          {panelTitle} · {annotations.length}
        </div>
        <Button variant="text" size="sm" onClick={clearAnnotations}><Trash2 size={13} aria-hidden="true" />{uiText('清空', 'Clear', 'すべて消去')}</Button>
        {mobile && (
          <button
            type="button"
            className="pk-me-iconbtn pk-me-anno-close"
            aria-label={uiText('关闭批注列表', 'Close annotation list', '注釈リストを閉じる')}
            onClick={() => setAnnotationListOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="cm-annotations-list">
        {annotations.map((annotation, index) => (
          <article className="cm-annotation" key={annotation.id}>
            <button type="button" className="cm-annotation-quote" onClick={() => locateAnnotation(annotation)} aria-label={uiText(`定位批注 ${index + 1}`, `Locate annotation ${index + 1}`, `注釈${index + 1}の位置に移動`)}>
              {annotation.selectedText}
            </button>
            <p>{annotation.instruction}</p>
            <Button variant="icon" size="sm" aria-label={uiText(`删除批注 ${index + 1}`, `Delete annotation ${index + 1}`, `注釈${index + 1}を削除`)} onClick={() => removeAnnotation(annotation.id)}><X size={14} aria-hidden="true" /></Button>
          </article>
        ))}
      </div>
      <div className="cm-annotations-foot">
        <span>{uiText('批注只在本次编辑中保留，离开或关闭后清除', 'Annotations last for this editing session and clear when you leave or close.', '注釈は今回の編集でのみ保持されます。画面を離れるか閉じると消去されます。')}</span>
        <Button variant="primary" size="sm" onClick={handleBatchRevision}><Sparkles size={13} aria-hidden="true" />{uiText(`统一修改（${annotations.length}）`, `Revise all (${annotations.length})`, `一括修正（${annotations.length}件）`)}</Button>
      </div>
    </aside>
  ) : null
  const annotationLayer = mobile && annotationPanel ? (
    <>
      <div className="pk-m-anno-scrim" aria-hidden="true" onClick={() => setAnnotationListOpen(false)} />
      {annotationPanel}
    </>
  ) : annotationPanel
  const panelBeside = Boolean(annotationPanel && annotationSlot === undefined && !fitContent)
  // D3-5 移动模式：空闲选区由 MobileSelectionBar 接管；桌面浮动工具条只在 AI 预览/批注输入时保留
  const showBubble = !mobile && bubbleOpen && (editable || aiResult !== null) && bubblePos.top !== 0
  const showMobileBubble = mobileBubbleVisible
  const showMobileSelectionBar = mobile && editable && !inlineReview && !mobileFindOpen && !composing && selectionRange !== null && selectionRange.to > selectionRange.from && aiResult === null && noteDraft === null
  const showMobileAnnoChip = mobile && editable && !inlineReview && !annotationRevision && annotations.length > 0 && !annotationListOpen && aiResult === null && noteDraft === null && !mobileFindOpen
  const showMobileAccessoryBar = mobile && editable && !inlineReview
  const previewTitle = activeAIAction
    ? uiText(`${actionLabel(activeAIAction)[0]}预览`, `${actionLabel(activeAIAction)[1]} preview`, `${actionLabel(activeAIAction)[2]}：プレビュー`)
    : uiText('AI 预览', 'AI preview', 'AIプレビュー')
  const noteQuoteText = noteQuote.length > 160 ? `${noteQuote.slice(0, 160)}…` : noteQuote
  const noteLength = Array.from(noteDraft ?? '').length
  const mobileSheetTitle = aiResult !== null ? previewTitle : uiText(...(noteIntent === 'instruct' ? NOTE_LABEL : ANNOTATE_LABEL))

  // D3-4n / D-05：桌面 .cm-selbar 与移动底部面板（.pk-me-sheet）共用同一份批注表单 / AI 预览内容与逻辑
  const bubbleContent = aiResult !== null ? (
    <div className="cm-selbar-preview">
      <div className="cm-selbar-title">
        <Sparkles size={13} aria-hidden="true" />
        {previewTitle}
      </div>
      {activeNote && <p className="cm-selbar-note-quote">{activeNote}</p>}
      {materials.trimmed.length > 0 && <p className="cm-selbar-hint" role="note">{uiText(
        `${materials.trimmed.map(kind => TRIMMED_LABELS[kind]![0]).join('、')}没带上：模型窗口不够`,
        `Left out ${materials.trimmed.map(kind => TRIMMED_LABELS[kind]![1]).join(', ')}: the model window is too small`,
        `${materials.trimmed.map(kind => TRIMMED_LABELS[kind]![2]).join('、')}は含めていません：モデルのウィンドウが足りません`)}</p>}
      {materials.threadsLeftOut > 0 && !materials.trimmed.includes('threads') && <p className="cm-selbar-hint" role="note">{uiText(
        `另有 ${materials.threadsLeftOut} 条线索没带上：超出条数或长度上限`,
        `Left out ${materials.threadsLeftOut} more ${pluralEn(materials.threadsLeftOut, 'thread')}: over the count or length limit`,
        `ほかに${materials.threadsLeftOut}件の伏線は含めていません：件数か長さの上限を超えています`)}</p>}
      {aiError ? (
        <>
          <p className="cm-selbar-error" role="alert">{aiError}</p>
          {aiResult && <p className="cm-selbar-text">{aiResult}</p>}
        </>
      ) : aiResult === '' ? (
        <p className="cm-selbar-status" role="status">{uiText('正在生成', 'Generating', '生成中')} {loadingDots}</p>
      ) : (
        <p className="cm-selbar-text">{aiResult}</p>
      )}
      {aiResult && copyFailedFor === aiResult && <p className="cm-selbar-error" role="alert">{uiText('复制失败', 'Copy failed', 'コピーに失敗しました。')}</p>}
      <div className="cm-selbar-actions">
        {aiResult && <Button variant="text" size="sm" onClick={() => navigator.clipboard.writeText(aiResult).then(() => setCopyFailedFor(null), () => setCopyFailedFor(aiResult))}>{uiText('复制', 'Copy', 'コピー')}</Button>}
        <Button variant="secondary" size="sm" onClick={handleRejectAI}>{uiText('取消', 'Cancel', 'キャンセル')}</Button>
        <Button
          variant="primary"
          size="sm"
          disabled={aiResult === '' || aiError !== null}
          onClick={handleAcceptAI}
        ><Check size={13} aria-hidden="true" />{materials.insertsAfter ? uiText('插入', 'Insert', '挿入') : uiText('替换', 'Replace', '置換')}</Button>
      </div>
    </div>
  ) : noteDraft !== null ? (
    <form className="cm-selbar-note" onSubmit={(e) => { e.preventDefault(); submitNote() }}>
      <div className="cm-selbar-title">
        <MessageSquareText size={13} aria-hidden="true" />
        {uiText(...(noteIntent === 'instruct' ? NOTE_LABEL : ANNOTATE_LABEL))}
        {mobile && <span className="pk-me-note-count">{noteLength}/{EDITOR_INLINE_INSTRUCTION_MAX_LENGTH}</span>}
      </div>
      <textarea
        className="pi-input cm-selbar-note-input"
        aria-label={noteIntent === 'instruct' ? uiText('修改意见', 'Revision note', '修正内容') : uiText('批注意见', 'Annotation note', '注釈の内容')}
        aria-keyshortcuts="Control+Enter Meta+Enter Escape"
        placeholder={noteIntent === 'instruct'
          ? uiText('想怎么改？例如：更克制，少用形容词', 'How should it change? For example: more restrained, fewer adjectives', 'どう直しますか？例：より抑えた表現に、形容詞を減らす')
          : uiText('记下这段要怎么改，例如：改成第一人称，语气更冷', 'Note how this passage should change, for example: first person, colder tone', 'この箇所の修正指示を入力してください。例：一人称に変え、冷たい口調にする。')}
        rows={3}
        autoFocus
        value={noteDraft}
        onChange={(e) => { setNoteDraft(Array.from(e.target.value).slice(0, EDITOR_INLINE_INSTRUCTION_MAX_LENGTH).join('')); setNoteError(null) }}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelNote() }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); submitNote() }
        }}
      />
      {noteError && <p className="cm-selbar-error" role="alert">{noteError}</p>}
      <div className="cm-selbar-actions">
        <span className="cm-selbar-hint">{noteIntent === 'instruct'
          ? uiText(`${commandKeyLabel('Enter')} 开始`, `${commandKeyLabel('Enter')} to start`, `${commandKeyLabel('Enter')}で開始`)
          : uiText(`${commandKeyLabel('Enter')} 添加`, `${commandKeyLabel('Enter')} to add`, `${commandKeyLabel('Enter')}で追加`)}</span>
        <Button variant="secondary" size="sm" type="button" onClick={cancelNote}>{uiText('取消', 'Cancel', 'キャンセル')}</Button>
        <Button variant="primary" size="sm" type="submit" disabled={!noteDraft.trim()}>{noteIntent === 'instruct'
          ? uiText('开始', 'Start', '開始')
          : uiText('添加批注', 'Add annotation', '注釈を追加')}</Button>
      </div>
    </form>
  ) : (
    <>
      {mode === 'document' && (
        <>
          <Button
            variant="icon"
            size="sm"
            aria-label={uiText('加粗', 'Bold', '太字')}
            onClick={() => {
              if (selectionRange && editorRef.current?.view) {
                const view = editorRef.current.view
                const text = view.state.sliceDoc(selectionRange.from, selectionRange.to)
                view.dispatch({
                  changes: { from: selectionRange.from, to: selectionRange.to, insert: `**${text}**` }
                })
              }
            }}
          ><Bold size={14} aria-hidden="true" /></Button>
          <span className="cm-selbar-sep" aria-hidden="true" />
        </>
      )}
      {AI_ACTIONS.map((action, index) => (
        <Button key={action.key} variant="text" size="sm" className="cm-selbar-tool" onClick={() => handleAIAction({ action: action.key })}>
          {index === 0 && <Sparkles size={13} aria-hidden="true" />}
          {uiText(...action.label)}
        </Button>
      ))}
      <span className="cm-selbar-sep" aria-hidden="true" />
      <Button variant="text" size="sm" className="cm-selbar-tool" onClick={() => { setNoteError(null); setNoteIntent('annotate'); setNoteDraft('') }}>
        <MessageSquareText size={13} aria-hidden="true" />
        {uiText(...ANNOTATE_LABEL)}
      </Button>
    </>
  )

  return (
    <div className={fitContent ? 'relative' : clsx('relative h-full flex min-h-0', panelBeside ? 'cm-annotating' : 'flex-col')}
      onCompositionStartCapture={handleCompositionStart}
      onCompositionEndCapture={handleCompositionEnd}
      onKeyDownCapture={(e) => {
        const view = editorRef.current?.view
        if (!view || inlineReview || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f') return
        if (mobile) {
          // D3-4b 移动模式外接键盘 Ctrl/⌘+F：开/关底部查找替换面板（不再打开桌面 .cm-search 面板）
          const inMobileFind = e.target instanceof Element && e.target.closest('.pk-me-find') !== null
          if (isTextEntry(e.target) && !view.dom.contains(e.target as Node) && !inMobileFind) return
          e.preventDefault()
          e.stopPropagation()
          if (mobileFindOpen) closeMobileFind()
          else openMobileFind()
          return
        }
        if (isTextEntry(e.target) && !view.dom.contains(e.target as Node)) return
        e.preventDefault()
        e.stopPropagation()
        if (searchPanelOpen(view.state)) {
          closeSearchPanel(view)
          view.focus()
        } else {
          openSearchPanel(view)
        }
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 's') {
          e.preventDefault()
          const save = Promise.resolve(onSave?.(lastEmittedContentRef.current))
          void ignoreFailure('editor shortcut save failed', () => save)
        }
      }}>
      <div hidden={Boolean(inlineReview)} className={fitContent ? 'relative' : 'flex-1 relative min-h-0 min-w-0 overflow-hidden'}>
        <div className={fitContent ? undefined : 'absolute inset-0'}>
          <CodeMirror
            ref={editorRef}
            value={editorContent}
            placeholder={placeholder}
            height={fitContent ? undefined : '100%'}
            className={fitContent ? undefined : 'h-full'}
            theme={cmTheme}
            extensions={extensions}
            readOnly={!editable}
            editable={editable}
            basicSetup={cmBasicSetup}
            onUpdate={handleUpdate}
          />
        </div>
      </div>

      {findPanel && createPortal(<FindPanel panel={findPanel} />, findPanel.dom)}

      {inlineReview && onCommitAnnotations && <InlineAnnotationReview before={inlineReview.before} after={inlineReview.after} annotations={inlineReview.annotations} mobile={mobile}
        onCancel={() => setInlineReview(null)} onCommit={async after => {
          if (filePath !== inlineReview.filePath || inlineReview.sessionKey !== JSON.stringify(getActiveProjectSessionContext()) || editorRef.current?.view?.state.doc.toString() !== inlineReview.before) throw new Error('SOURCE_DRAFT_CHANGED')
          const run = await ignoreFailure('inline review run unavailable', () => inlineReview.client.read())
          if (draftReadonlyRef.current) throw new Error('DRAFT_NOT_WRITABLE')
          if (!editableRef.current) throw new Error('DRAFT_NOT_EDITABLE')
          if (!run || run.sourceStatus !== 'current' || run.view.status === 'cancelled'
            || !(run.view.candidates ?? run.view.artifacts).some(candidate => candidate.artifactId === inlineReview.candidate.artifactId && candidate.textHash === inlineReview.candidate.textHash && candidate.text === inlineReview.after && candidate.status === 'completed' && candidate.compositionEligible === true)) throw new Error('SOURCE_DRAFT_CHANGED')
          await onCommitAnnotations(inlineReview.before, after, inlineReview.annotations)
          setAnnotations([]); setInlineReview(null)
        }} />}
      {showBubble && (
        <div
          ref={bubbleRef}
          role="toolbar"
          aria-label={uiText('选中文字的操作', 'Actions for the selected text', '選択したテキストの操作')}
          className="paper-ink cm-selbar"
          data-theme={inkThemeName}
          data-preview={aiResult !== null || undefined}
          style={{ top: bubbleTop, left: bubbleLeft }}
          onMouseDown={(e) => { if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault() }}
        >
          {bubbleContent}
        </div>
      )}

      {annotationLayer && annotationSlot !== null && (annotationSlot ? createPortal(annotationLayer, annotationSlot) : annotationLayer)}

      {mobile && (
        <div className="pk-me-dock">
          {showMobileAnnoChip && (
            <button
              type="button"
              className="pk-me-anno-chip"
              aria-label={uiText(`批注 ${annotations.length}，打开批注列表`, `Annotations ${annotations.length}, open the annotation list`, `注釈 ${annotations.length}、注釈リストを開く`)}
              onClick={() => setAnnotationListOpen(true)}
            >
              <MessageSquareText size={16} aria-hidden="true" />
              <span>{uiText(`批注 ${annotations.length}`, `Annotations ${annotations.length}`, `注釈 ${annotations.length}`)}</span>
            </button>
          )}
          {mobileFindOpen && (
            <MobileFindReplacePanel
              visible
              query={mobileFindQuery}
              replaceText={mobileReplaceText}
              index={mobileFindView.index}
              total={mobileFindView.total}
              invalid={mobileFindView.invalid}
              replacedCount={mobileFindView.replaced}
              readOnly={!editable}
              options={mobileFindOptions}
              onOptionsChange={changeMobileFindOptions}
              pending={mobileFindPending}
              onChange={changeMobileFindQuery}
              onReplaceTextChange={setMobileReplaceText}
              onPrev={() => stepMobileFind(-1)}
              onNext={() => stepMobileFind(1)}
              onReplace={replaceMobileFindCurrent}
              onReplaceAll={replaceMobileFindAll}
              onClose={closeMobileFind}
            />
          )}
          {showMobileSelectionBar && !mobileFindOpen && (
            <MobileSelectionBar visible onAction={handleMobileSelectionAction} onClose={collapseMobileSelection} />
          )}
          {showMobileBubble && (
            <div
              className="paper-ink pk-me-sheet"
              role="region"
              aria-label={mobileSheetTitle}
              data-kind={aiResult !== null ? 'preview' : 'note'}
              data-theme={inkThemeName}
            >
              <div className="pk-me-sheet-grab" aria-hidden="true"><span className="pk-me-sheet-handle" /></div>
              <button
                type="button"
                className="pk-me-sheet-close"
                aria-label={uiText('关闭', 'Close', '閉じる')}
                onClick={() => { if (aiResult !== null) handleRejectAI(); else cancelNote() }}
              >
                <X size={20} aria-hidden="true" />
              </button>
              <div className="pk-me-sheet-scroll">
                {noteDraft !== null && noteQuote && (
                  <div className="pk-me-note-quote">
                    <p className="pk-me-note-quote-text">{`“${noteQuoteText}”`}</p>
                    <button
                      type="button"
                      className="pk-me-iconbtn pk-me-note-quote-close"
                      aria-label={uiText('取消选区', 'Clear selection', '選択を解除')}
                      onClick={() => { collapseMobileSelection(); cancelNote() }}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                )}
                {bubbleContent}
              </div>
            </div>
          )}
          {showMobileAccessoryBar && (
            <KeyboardAccessoryBar
              visible
              onIndent={handleMobileIndent}
              onUndo={handleMobileUndo}
              onRedo={handleMobileRedo}
              onFind={() => { if (mobileFindOpen) closeMobileFind(); else openMobileFind() }}
              onAnnotate={handleMobileAnnotateFromAccessory}
              onDismiss={handleMobileDismiss}
              canAnnotate={Boolean(selectionRange) || annotations.length > 0}
              findActive={mobileFindOpen}
            />
          )}
        </div>
      )}
    </div>
  )
}

function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return node
  }
  return null
}
