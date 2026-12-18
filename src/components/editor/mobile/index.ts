export { MobileSelectionBar, type MobileSelectionAction, type MobileSelectionBarProps } from './MobileSelectionBar'
export { KeyboardAccessoryBar, type KeyboardAccessoryBarProps } from './KeyboardAccessoryBar'
export { MobileFindReplacePanel, type MobileFindReplacePanelProps } from './MobileFindReplacePanel'
export { MobileDiffCard, type MobileDiffCardProps, type MobileDiffSegment, type MobileDiffStatus, type MobileDiffView } from './MobileDiffCard'
export { MobileFindingCard, type MobileFindingCardProps } from './MobileFindingCard'
export { default as MobileCodeMirrorEditor, type MobileCodeMirrorEditorProps } from './MobileCodeMirrorEditor'
export {
  compileFindPattern,
  cycleMatchIndex,
  findMatches,
  matchAtIndex,
  matchCount,
  matchIndexAt,
  nearestMatchIndex,
  replaceAllMatches,
  replaceMatchAt,
  type FindMatch,
  type FindOptions,
  type FindResult,
  type ReplaceOutcome,
} from './find-replace-model'
export {
  CompositionTracker,
  INITIAL_COMPOSITION_STATE,
  attachCompositionListeners,
  createCompositionTracker,
  reduceComposition,
  shouldDeferSave,
  type CompositionEventKind,
  type CompositionState,
} from './composition-state'
export { useEditorComposing } from './use-editor-composing'
export {
  MOBILE_INDENT,
  imeInsetFromViewport,
  insertIndent,
  isRectVisible,
  mobileCompositionExtension,
  mobileEditorExtensions,
  mobileFindHighlightField,
  mobileRedo,
  mobileUndo,
  planIndent,
  runHistoryShortcut,
  scrollCursorIntoView,
  scrollCursorIntoViewOnResize,
  setMobileFindHighlightsInView,
  type IndentPlan,
  type MobileEditorExtensionOptions,
  type ScrollOnResizeOptions,
  type VisualViewportLike,
} from './mobile-editor-extensions'
