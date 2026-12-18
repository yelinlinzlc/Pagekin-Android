import { localize, type Locale } from '../../i18n/core'
import { finalizationGap, finalizationGapTitle } from '../../shared/finalization-gap'
import type { StageNotice } from '../../shared/ipc-channels'
import type { WorkflowRun } from '../../stores/workflow-store'

export type BackgroundNotice =
  | { stage: 'draft' | 'review' | 'revise' | 'finalize'; chapterNumber: number }
  | { stage: 'batch'; startChapter: number; endChapter: number }

export const FINALIZE_POST_PROCESS_KEY = 'finalizePostProcess'

const STAGE_NAME = {
  draft: ['写作', 'draft'],
  review: ['审稿', 'review'],
  revise: ['修稿', 'revision'],
  finalize: ['定稿', 'finalization'],
} as const

const STAGE_VIEW = {
  draft: 'draft',
  review: 'review',
  revise: 'merge',
  finalize: 'finalize',
} as const

export function stageNotice(
  locale: Locale,
  notice: BackgroundNotice,
  run: Pick<WorkflowRun, 'id' | 'status' | 'steps' | 'finalizeOutcome'>,
): StageNotice | null {
  if (run.status !== 'completed' && run.status !== 'failed') return null
  const text = (zh: string, en: string) => localize(locale, zh, en)
  const done = text('回到书童查看结果。', 'Return to Pagekin to see the result.')
  const why = text('回到书童查看原因。', 'Return to Pagekin to see why.')
  const shared = {
    id: run.id,
    runId: run.id,
    actions: [{ id: 'open' as const }],
    ongoing: false,
  }

  if (notice.stage === 'batch') {
    const { startChapter, endChapter } = notice
    const route = { kind: 'run' as const, facet: 'tasks' as const, runId: run.id }
    if (run.status === 'completed') {
      return {
        ...shared,
        title: startChapter === endChapter
          ? text(`第 ${startChapter} 章批量创作完成`, `Batch writing finished for chapter ${startChapter}`)
          : text(`第 ${startChapter} 至 ${endChapter} 章批量创作完成`, `Batch writing finished for chapters ${startChapter}–${endChapter}`),
        body: done,
        kind: 'batch-completed',
        status: 'completed',
        stage: 'batch',
        ...(startChapter === endChapter ? { chapterNumber: startChapter } : {}),
        startChapter,
        endChapter,
        route,
        severity: 'done',
        channel: 'generation_done',
      }
    }
    const finished = run.steps.filter(step => step.status === 'completed').length
    const stoppedAt = Math.min(startChapter + finished, endChapter)
    return {
      ...shared,
      title: text(`批量创作停在第 ${stoppedAt} 章`, `Batch writing stopped at chapter ${stoppedAt}`),
      body: finished === 0 ? why : text(
        `已完成 ${finished} 章，回到书童查看原因。`,
        `${finished} ${finished === 1 ? 'chapter is' : 'chapters are'} done. Return to Pagekin to see why.`,
      ),
      kind: 'batch-stopped',
      status: 'failed',
      stage: 'batch',
      chapterNumber: stoppedAt,
      startChapter,
      endChapter,
      route,
      severity: 'failed',
      channel: 'generation_failed',
    }
  }

  const { chapterNumber } = notice
  const [zh, en] = STAGE_NAME[notice.stage]
  if (run.status === 'failed') {
    return {
      ...shared,
      title: text(`第 ${chapterNumber} 章${zh}没完成`, `Chapter ${chapterNumber} ${en} didn't finish`),
      body: why,
      kind: 'stage-failed',
      status: 'failed',
      stage: notice.stage,
      chapterNumber,
      route: { kind: 'run', facet: 'output', runId: run.id },
      severity: 'failed',
      channel: 'generation_failed',
    }
  }
  const gap = finalizationGap(run)
  if (gap) {
    return {
      ...shared,
      title: finalizationGapTitle(gap, text),
      body: gap.retryable ? text('回到书童查看并重试。', 'Return to Pagekin to check and retry.') : why,
      kind: 'finalize-gap',
      status: 'failed',
      stage: notice.stage,
      chapterNumber,
      route: { kind: 'chapter', chapterNumber, postProcess: true, view: 'finalize-gap' },
      severity: 'failed',
      channel: 'generation_failed',
    }
  }
  return {
    ...shared,
    title: text(`第 ${chapterNumber} 章${zh}完成`, `Chapter ${chapterNumber} ${en} finished`),
    body: done,
    kind: 'stage-completed',
    status: 'completed',
    stage: notice.stage,
    chapterNumber,
    route: { kind: 'chapter', chapterNumber, view: STAGE_VIEW[notice.stage] },
    severity: 'done',
    channel: 'generation_done',
  }
}
