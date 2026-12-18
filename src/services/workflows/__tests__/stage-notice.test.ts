import { describe, expect, it } from 'vitest'

import type { WorkflowRun, WorkflowStep } from '../../../stores/workflow-store'
import { stageNotice } from '../stage-notice'

type NoticeRun = Pick<WorkflowRun, 'id' | 'status' | 'steps' | 'finalizeOutcome'>

function step(status: WorkflowStep['status']): WorkflowStep {
  return { id: `step-${status}`, name: { key: 'chapter.draft' }, status, logs: [] }
}

function run(overrides: Partial<NoticeRun> = {}): NoticeRun {
  return { id: 'run-1', status: 'completed', steps: [step('completed')], ...overrides }
}

describe('stageNotice 结构化字段（F-02 上游通知契约）', () => {
  it('阶段完成：带 runId/id、章节视图路由、done 渠道与 open 动作，文案不变', () => {
    expect(stageNotice('zh-CN', { stage: 'draft', chapterNumber: 2 }, run({ id: 'run-draft-complete' }))).toEqual({
      id: 'run-draft-complete',
      runId: 'run-draft-complete',
      title: '第 2 章写作完成',
      body: '回到书童查看结果。',
      kind: 'stage-completed',
      status: 'completed',
      stage: 'draft',
      chapterNumber: 2,
      route: { kind: 'chapter', chapterNumber: 2, view: 'draft' },
      severity: 'done',
      channel: 'generation_done',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
  })

  it.each([
    ['draft', 'draft'],
    ['review', 'review'],
    ['revise', 'merge'],
    ['finalize', 'finalize'],
  ] as const)('%s 完成映射到章节路由 view=%s', (stage, view) => {
    expect(stageNotice('zh-CN', { stage, chapterNumber: 3 }, run({ id: `run-${stage}` }))).toMatchObject({
      id: `run-${stage}`,
      runId: `run-${stage}`,
      stage,
      chapterNumber: 3,
      route: { kind: 'chapter', chapterNumber: 3, view },
      severity: 'done',
      channel: 'generation_done',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
  })

  it('阶段失败：路由到运行侧页输出并指向该 runId，failed 渠道', () => {
    expect(stageNotice('zh-CN', { stage: 'review', chapterNumber: 3 }, run({
      id: 'run-fail',
      status: 'failed',
      steps: [step('failed')],
    }))).toEqual({
      id: 'run-fail',
      runId: 'run-fail',
      title: '第 3 章审稿没完成',
      body: '回到书童查看原因。',
      kind: 'stage-failed',
      status: 'failed',
      stage: 'review',
      chapterNumber: 3,
      route: { kind: 'run', facet: 'output', runId: 'run-fail' },
      severity: 'failed',
      channel: 'generation_failed',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
  })

  it('定稿缺口：完成但带缺口 → finalize-gap 失败渠道 + 章节后处理路由', () => {
    const gapRun = run({
      id: 'run-gap',
      finalizeOutcome: {
        chapterNumber: 4,
        steps: { character_cards: { storedLabel: '角色', ok: false, error: 'FINALIZED_CHARACTER_UPDATES_INVALID' } },
      },
    })
    expect(stageNotice('zh-CN', { stage: 'finalize', chapterNumber: 4 }, gapRun)).toEqual({
      id: 'run-gap',
      runId: 'run-gap',
      title: '第 4 章已定稿，角色没更新',
      body: '回到书童查看并重试。',
      kind: 'finalize-gap',
      status: 'failed',
      stage: 'finalize',
      chapterNumber: 4,
      route: { kind: 'chapter', chapterNumber: 4, postProcess: true, view: 'finalize-gap' },
      severity: 'failed',
      channel: 'generation_failed',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
  })

  it('批量完成：开始/结束章节与运行任务页路由；单章批次带 chapterNumber', () => {
    expect(stageNotice('zh-CN', { stage: 'batch', startChapter: 5, endChapter: 7 }, run({
      id: 'run-batch-done',
      steps: [step('completed'), step('completed'), step('completed')],
    }))).toEqual({
      id: 'run-batch-done',
      runId: 'run-batch-done',
      title: '第 5 至 7 章批量创作完成',
      body: '回到书童查看结果。',
      kind: 'batch-completed',
      status: 'completed',
      stage: 'batch',
      startChapter: 5,
      endChapter: 7,
      route: { kind: 'run', facet: 'tasks', runId: 'run-batch-done' },
      severity: 'done',
      channel: 'generation_done',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
    expect(stageNotice('zh-CN', { stage: 'batch', startChapter: 5, endChapter: 5 }, run({ id: 'run-batch-one' }))).toMatchObject({
      id: 'run-batch-one',
      title: '第 5 章批量创作完成',
      chapterNumber: 5,
      startChapter: 5,
      endChapter: 5,
      route: { kind: 'run', facet: 'tasks', runId: 'run-batch-one' },
    })
  })

  it('批量停止：记停在第几章，路由到运行任务页，failed 渠道', () => {
    expect(stageNotice('zh-CN', { stage: 'batch', startChapter: 5, endChapter: 7 }, run({
      id: 'run-batch-stop',
      status: 'failed',
      steps: [step('completed'), step('failed'), step('pending')],
    }))).toEqual({
      id: 'run-batch-stop',
      runId: 'run-batch-stop',
      title: '批量创作停在第 6 章',
      body: '已完成 1 章，回到书童查看原因。',
      kind: 'batch-stopped',
      status: 'failed',
      stage: 'batch',
      chapterNumber: 6,
      startChapter: 5,
      endChapter: 7,
      route: { kind: 'run', facet: 'tasks', runId: 'run-batch-stop' },
      severity: 'failed',
      channel: 'generation_failed',
      actions: [{ id: 'open' }],
      ongoing: false,
    })
  })

  it('英文文案与既有契约保持不变，取消/运行中不发通知', () => {
    expect(stageNotice('en-US', { stage: 'draft', chapterNumber: 2 }, run({ id: 'run-en' }))).toMatchObject({
      title: 'Chapter 2 draft finished',
      body: 'Return to Pagekin to see the result.',
      route: { kind: 'chapter', chapterNumber: 2, view: 'draft' },
      channel: 'generation_done',
      severity: 'done',
    })
    expect(stageNotice('zh-CN', { stage: 'draft', chapterNumber: 1 }, run({ status: 'running' }))).toBeNull()
    expect(stageNotice('zh-CN', { stage: 'draft', chapterNumber: 1 }, run({ status: 'cancelled' }))).toBeNull()
  })
})
