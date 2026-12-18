import { useId, useMemo, useState, type ReactNode } from 'react'
import { Bookmark, Check, GitBranch, MoreHorizontal, Plus, Route as RouteIcon, Sparkles, TriangleAlert } from 'lucide-react'
import type { LocalizedText } from '../../../i18n/core'
import {
  isTerminalNarrativeThreadStatus,
  narrativeThreadSchedule,
  type NarrativeThreadEventType,
  type NarrativeThreadView,
} from '../../../shared/narrative-thread'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Menu } from '../../ui/Menu'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { MobileSheet } from '../../mobile/MobileSheet'
import { useChapterThreadTasks } from '../write/use-chapter-thread-tasks'
import {
  mobileThreadFilterCounts,
  mobileThreadGroups,
  threadKindOf,
  threadMatchesMobileFilter,
  threadRoute,
  type RouteStop,
  type ThreadMobileFilter,
} from './plot-shape'
import type { PlotThreads as PlotThreadsData } from './StagePlot'
import { STATUS_LABELS, type BoundEventCandidate } from './use-plot-threads'
import { pluralEn } from '../../../shared/plural-en'

const EVENT_TYPES: readonly { value: NarrativeThreadEventType; label: [string, string, string] }[] = [
  { value: 'planted', label: ['埋设', 'Plant', '仕込み'] },
  { value: 'progressing', label: ['推进', 'Advance', '進展'] },
  { value: 'resolved', label: ['解决', 'Resolve', '回収'] },
  { value: 'abandoned', label: ['放弃', 'Abandon', '断念'] },
]

const STOP_NAMES: Record<RouteStop['kind'], [string, string, string]> = {
  planted: ['埋', 'Plant', '仕込み'],
  progressing: ['推', 'Adv.', '進展'],
  resolved: ['解', 'Res.', '回収'],
}

const QUICK_TYPE_CHIPS: readonly [string, string, string][] = [
  ['主线', 'Main plot', '本筋'],
  ['支线', 'Subplot', 'サブプロット'],
  ['伏笔', 'Foreshadow', '伏線'],
  ['人物', 'Character', '人物'],
]

interface MobilePlotThreadsProps {
  plot: PlotThreadsData
  onDelete: (thread: NarrativeThreadView) => void
  referenceChapter: number
}

function Route({ thread, text }: { thread: NarrativeThreadView; text: LocalizedText }) {
  return (
    <ol className="pk-mplot-route" aria-label={text('线索路线', 'Thread route', '伏線の流れ')}>
      {threadRoute(thread).map(stop => (
        <li key={stop.kind} data-state={stop.state}>
          {text(...STOP_NAMES[stop.kind])}{stop.chapter !== null && text(` · 第 ${stop.chapter} 章`, ` · Ch. ${stop.chapter}`, ` · 第${stop.chapter}章`)}
        </li>
      ))}
    </ol>
  )
}

function ThreadGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pk-mplot-group">
      <h2 className="pk-mplot-group-title">{title}</h2>
      <ul className="pk-mplot-group-list">{children}</ul>
    </section>
  )
}

export default function MobilePlotThreads({ plot, onDelete, referenceChapter }: MobilePlotThreadsProps) {
  const text = useLocaleStore(s => s.text)
  const plannedChapters = useProjectStore(s => s.currentProject?.novelConfig.totalChapters)
  const ids = useId()
  const [filter, setFilter] = useState<ThreadMobileFilter>('all')
  const [formOpen, setFormOpen] = useState(false)
  const tasks = useChapterThreadTasks(referenceChapter, true, () => { void plot.reloadPlans() })
  const counts = useMemo(() => mobileThreadFilterCounts(plot.threads, referenceChapter), [plot.threads, referenceChapter])
  const visible = useMemo(
    () => plot.threads.filter(thread => threadMatchesMobileFilter(thread, filter, referenceChapter)),
    [plot.threads, filter, referenceChapter],
  )
  const groups = useMemo(() => mobileThreadGroups(visible, referenceChapter), [visible, referenceChapter])
  const eventThread = plot.threads.find(thread => thread.id === plot.eventPlanId) ?? null
  const planValid = Boolean(plot.plan.title.trim() && plot.plan.type.trim() && plot.plan.authorIntent.trim())
    && plot.plan.targetEndChapter >= plot.plan.targetStartChapter
  const generating = plot.plotBusy || plot.aiBusy
  const savingQuick = tasks.savingPlanId !== null

  const openForm = (thread?: NarrativeThreadView) => {
    if (thread) plot.startEditingPlan(thread)
    else plot.resetPlan()
    setFormOpen(true)
  }

  const savePlan = async () => {
    if (await plot.savePlan()) setFormOpen(false)
  }

  const findEvents = () => {
    plot.openAI('event')
    void plot.generateEventCandidates()
  }

  const suggestPlans = () => {
    void plot.generatePlanCandidates()
  }

  const filters: readonly { id: ThreadMobileFilter; label: string; count: number }[] = [
    { id: 'all', label: text('全部', 'All', 'すべて'), count: counts.all },
    { id: 'due', label: text('到期', 'Due', '期限'), count: counts.due },
    { id: 'overdue', label: text('逾期', 'Overdue', '期限切れ'), count: counts.overdue },
    { id: 'foreshadow', label: text('伏笔', 'Foreshadow', '伏線'), count: counts.foreshadow },
  ]

  const badgesOf = (thread: NarrativeThreadView) => {
    if (isTerminalNarrativeThreadStatus(thread.status)) return []
    const schedule = narrativeThreadSchedule(thread, referenceChapter)
    const badges: { label: string; tone: 'accent' | 'warn' }[] = []
    if (schedule?.kind === 'overdue' || thread.overdue) badges.push({ label: text('逾期', 'Overdue', '期限切れ'), tone: 'warn' })
    else if (schedule?.kind === 'due') badges.push({ label: text('到期', 'Due', '期限'), tone: 'accent' })
    if (schedule?.kind === 'assigned') badges.push({ label: text('指派本章', 'Assigned here', 'この章に割り当て'), tone: 'accent' })
    if (thread.dormantChapters >= plot.dormantThreshold && schedule?.kind !== 'overdue' && !thread.overdue) {
      badges.push({ label: text(`已沉寂 ${thread.dormantChapters} 章`, `Quiet for ${thread.dormantChapters} ${pluralEn(thread.dormantChapters, 'chapter')}`, `${thread.dormantChapters}章動きなし`), tone: 'warn' })
    }
    return badges
  }

  const noteOf = (thread: NarrativeThreadView): { tone: 'warn' | 'normal'; content: ReactNode } => {
    const open = thread.status !== 'resolved' && thread.status !== 'abandoned'
    if (open && thread.overdue) {
      return {
        tone: 'warn',
        content: <><TriangleAlert size={13} aria-hidden="true" />{text('已过计划章节，还没有推进到位', 'Past its planned chapter and not advanced yet', '予定の章を過ぎましたが、予定どおりに進展していません。')}</>,
      }
    }
    if (open && thread.dormantChapters >= plot.dormantThreshold) {
      return {
        tone: 'warn',
        content: <><TriangleAlert size={13} aria-hidden="true" />{text(`已沉寂 ${thread.dormantChapters} 章`, `Quiet for ${thread.dormantChapters} ${pluralEn(thread.dormantChapters, 'chapter')}`, `${thread.dormantChapters}章にわたり動きがありません。`)}</>,
      }
    }
    return { tone: 'normal', content: <>{thread.type} · {text(...STATUS_LABELS[thread.status])}</> }
  }

  const quickActions = (thread: NarrativeThreadView) => {
    const schedule = narrativeThreadSchedule(thread, referenceChapter)
    if (!schedule || schedule.kind === 'terminal' || schedule.kind === 'later') return null
    const action = (zh: string, en: string, ja: string, onClick: () => void, primary = false) => (
      <Button
        key={zh}
        variant={primary ? 'primary' : 'secondary'}
        size="sm"
        className="pk-mplot-quick"
        disabled={savingQuick}
        aria-label={text(`${zh}：${thread.title}`, `${en}: ${thread.title}`, `${ja}：${thread.title}`)}
        onClick={onClick}
      >
        {text(zh, en, ja)}
      </Button>
    )
    if (schedule.kind === 'assigned') return [action('撤销', 'Undo', '取り消す', () => tasks.undo(thread.id, referenceChapter))]
    if (schedule.kind === 'due' || schedule.kind === 'overdue') {
      return [
        action('延后一章', 'Move 1 on', '1章先に延期', () => tasks.defer(thread.id, 1)),
        action('延后三章', 'Move 3 on', '3章先に延期', () => tasks.defer(thread.id, 3)),
      ]
    }
    return [action('本章推进', 'Advance here', 'この章で進展', () => tasks.assign(thread.id), true)]
  }

  const threadCard = (thread: NarrativeThreadView) => {
    const kind = threadKindOf(thread)
    const KindIcon = kind === 'main' ? GitBranch : kind === 'foreshadow' ? Bookmark : RouteIcon
    const kindLabel = kind === 'main'
      ? text('主线', 'Main plot', '本筋')
      : kind === 'sub' ? text('支线', 'Subplot', 'サブプロット') : kind === 'foreshadow' ? text('伏笔', 'Foreshadow', '伏線') : thread.type
    const note = noteOf(thread)
    const open = thread.status !== 'resolved' && thread.status !== 'abandoned'
    const beyond = open && plannedChapters && thread.targetEndChapter > plannedChapters
      ? text(`回收章超出当前规划（共 ${plannedChapters} 章）`, `Paid off after the ${plannedChapters} planned ${pluralEn(plannedChapters, 'chapter')}`, `回収する章が現在の計画（全${plannedChapters}章）を超えています。`)
      : null
    const deferrals = thread.assignments?.filter(item => item.kind === 'resolve').map(({ chapterNumber, note: reason }) => (
      <span key={chapterNumber} className="pk-mplot-subnote">
        {chapterNumber === thread.targetEndChapter
          ? text(`延到第 ${chapterNumber} 章`, `Moved to Ch. ${chapterNumber}`, `第${chapterNumber}章に延期`)
          : text(`曾延到第 ${chapterNumber} 章`, `Once moved to Ch. ${chapterNumber}`, `以前は第${chapterNumber}章に延期`)}
        {reason && ` · ${reason}`}
      </span>
    )) ?? []
    const badges = badgesOf(thread)
    const actions = quickActions(thread)
    return (
      <li
        key={thread.id}
        id={`narrative-plan-${thread.id}`}
        className="pk-mplot-thread"
        data-source={plot.sourcePlanId === thread.id || undefined}
        data-event={plot.eventPlanId === thread.id || undefined}
        data-status={thread.status}
      >
        <div className="pk-mplot-thread-head">
          <span className="pk-mplot-kind" data-kind={kind}><KindIcon size={13} aria-hidden="true" />{kindLabel}</span>
          <span className="pk-mplot-badges">
            {badges.map((badge, at) => (
              <span key={at} className="pk-mplot-chip" data-tone={badge.tone}>
                {badge.tone === 'warn' && <TriangleAlert size={12} aria-hidden="true" />}
                {badge.label}
              </span>
            ))}
          </span>
          <Menu
            label={text(`「${thread.title}」的更多操作`, `More actions for “${thread.title}”`, `「${thread.title}」のその他の操作`)}
            icon={<MoreHorizontal size={16} aria-hidden="true" />}
            align="end"
            groups={[
              { id: 'edit', items: [
                { id: 'edit', label: text('编辑线索', 'Edit thread', '伏線を編集'), onSelect: () => openForm(thread) },
                { id: 'event', label: text('记录定稿里的变化', 'Record a change from a final', '定稿での変化を記録'), onSelect: () => plot.startEvent(thread.id), disabled: plot.finalizedDrafts.length === 0 },
              ] },
              { id: 'danger', tone: 'danger', items: [{ id: 'delete', label: text('删除线索…', 'Delete thread…', '伏線を削除…'), onSelect: () => onDelete(thread), disabled: plot.busy }] },
            ]}
          />
        </div>
        <h3 className="pk-mplot-thread-title">{thread.title}</h3>
        {thread.authorIntent && <p className="pk-mplot-thread-desc">{thread.authorIntent}</p>}
        <p className="pk-mplot-note" data-tone={note.tone}>{note.content}</p>
        {(deferrals.length > 0 || beyond) && (
          <div className="pk-mplot-subnotes">
            {deferrals}
            {beyond && <span className="pk-mplot-subnote">{beyond}</span>}
          </div>
        )}
        <Route thread={thread} text={text} />
        {thread.events.length > 0 && (
          <ul className="pk-mplot-events" aria-label={text('已确认的定稿事件', 'Confirmed events', '定稿で確認済みの出来事')}>
            {thread.events.map(event => (
              <li key={event.id}>{text(`第 ${event.chapterNumber} 章`, `Ch. ${event.chapterNumber}`, `第${event.chapterNumber}章`)} · {text(...STATUS_LABELS[event.type])} · {event.evidence}</li>
            ))}
          </ul>
        )}
        {actions && <div className="pk-mplot-quick-row">{actions}</div>}
      </li>
    )
  }

  const eventCandidateCard = (candidate: BoundEventCandidate, index: number) => (
    <article key={`${candidate.type}:${index}`} className="pk-mplot-candidate" aria-label={text('事件候选', 'Event candidate', '出来事の候補')}>
      <div className="pk-mplot-candidate-head">
        <b>{text(...STATUS_LABELS[candidate.type])}</b>
        <span>{text(`第 ${candidate.chapterNumber} 章定稿`, `Chapter ${candidate.chapterNumber} final`, `第${candidate.chapterNumber}章の定稿`)}</span>
      </div>
      <blockquote>{candidate.evidence}</blockquote>
      <p>{text(`理由：${candidate.reason}`, `Why: ${candidate.reason}`, `理由：${candidate.reason}`)}</p>
      <div className="pk-mplot-candidate-foot">
        <Button variant="text" size="sm" disabled={plot.busy} onClick={() => plot.rejectEventCandidate(candidate)}>{text('不采纳', 'Dismiss', '採用しない')}</Button>
        <Button variant="secondary" size="sm" disabled={plot.busy || candidate.generationIndex !== undefined && plot.graphRecovery?.sourceStatus !== 'current'} onClick={() => void plot.confirmEventCandidate(candidate)}>
          <Check size={13} aria-hidden="true" />{text('确认', 'Confirm', '確認')}
        </Button>
      </div>
    </article>
  )

  return (
    <>
      <div className="pk-mplot-body">
        <div className="pk-mplot-filters" role="group" aria-label={text('筛选线索', 'Filter threads', '伏線を絞り込む')}>
          {filters.map(item => (
            <button
              key={item.id}
              type="button"
              className="pk-mplot-pill"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label} {item.count}
            </button>
          ))}
        </div>

        {plot.threads.length > 0 && (
          <p className="pk-mplot-summary">
            {text(`按下一待写章 第 ${referenceChapter} 章 排列 · 共 ${plot.threads.length} 条`, `Arranged around chapter ${referenceChapter} · ${plot.threads.length} ${pluralEn(plot.threads.length, 'thread')}`, `次に書く第${referenceChapter}章を基準に並べ替え · 全${plot.threads.length}件`)}
          </p>
        )}

        {plot.reviewCandidates.length > 0 && (
          <section className="pk-mplot-section pk-mplot-review" aria-label={text('审稿发现的回收', 'Resolutions found in review', 'レビューで見つかった回収')}>
            <header className="pk-mplot-section-head">
              <h2 className="pk-mplot-h2">{text('待确认回收', 'Resolutions to confirm', '回収の確認待ち')} <span className="pk-mplot-count">{plot.reviewCandidates.length}</span></h2>
              <span className="pk-mplot-chip" data-tone="accent">{text(`待确认 ${plot.reviewCandidates.length}`, `${plot.reviewCandidates.length} to confirm`, `確認待ち ${plot.reviewCandidates.length}`)}</span>
            </header>
            <p className="pk-mplot-help">{text('审稿认为这些线索已在定稿里回收。确认后才记入线索，不确认不会有变化。', 'Review found these threads resolved in a final. Nothing is recorded until you confirm.', 'レビューで、定稿中に回収されたと判断された伏線です。確認したものだけを伏線に記録します。')}</p>
            {plot.reviewCandidates.map(candidate => (
              <article key={`${candidate.planId}:${candidate.draftId}`} className="pk-mplot-candidate" aria-label={text('审稿发现的回收', 'Resolution found in review', 'レビューで見つかった伏線の回収')}>
                <div className="pk-mplot-candidate-head">
                  <b>{candidate.threadTitle}</b>
                  <span>{text(`第 ${candidate.chapterNumber} 章审稿`, `Chapter ${candidate.chapterNumber} review`, `第${candidate.chapterNumber}章のレビュー`)}</span>
                </div>
                <blockquote>{candidate.evidence}</blockquote>
                <p>{text(`理由：${candidate.reason}`, `Why: ${candidate.reason}`, `理由：${candidate.reason}`)}</p>
                <div className="pk-mplot-candidate-foot">
                  <Button variant="secondary" size="sm" disabled={plot.busy} onClick={() => void plot.confirmEventCandidate(candidate)}>
                    <Check size={13} aria-hidden="true" />{text('确认已回收', 'Confirm resolved', '回収済みと確認')}
                  </Button>
                </div>
              </article>
            ))}
          </section>
        )}

        {tasks.failure && <p role="alert" className="pk-mplot-error pk-mplot-error-card">{tasks.failure}</p>}

        {plot.threads.length === 0 ? (
          <div className="pk-mplot-empty">
            <EmptyState
              heading={text('还没有伏笔线索', 'No threads yet', '伏線はまだありません')}
              description={text('为一条伏笔定下埋设与回收的章节，写作时会提醒它；也可以让 AI 按蓝图先给出建议。', 'Set where a foreshadowing thread is planted and paid off and writing will keep it in mind. AI can also suggest some from the blueprint.', '伏線を仕込む章と回収する章を決めると、執筆時に通知されます。先にAIにブループリントから伏線を提案させることもできます。')}
              action={<Button variant="secondary" onClick={() => openForm()}><Plus size={14} aria-hidden="true" />{text('新建线索', 'New thread', '伏線を新規作成')}</Button>}
            />
          </div>
        ) : (
          <>
            {visible.length === 0 && (
              <p className="pk-mplot-empty-filter" role="status">{text('没有符合条件的线索。', 'No threads match this filter.', '条件に合う伏線はありません。')}</p>
            )}
            {groups.current.length > 0 && (
              <ThreadGroup title={text(`第 ${referenceChapter} 章 · 本章线索（${groups.current.length}）`, `Chapter ${referenceChapter} · this chapter (${groups.current.length})`, `第${referenceChapter}章 · この章の伏線（${groups.current.length}）`)}>
                {groups.current.map(threadCard)}
              </ThreadGroup>
            )}
            {groups.overdue.length > 0 && (
              <ThreadGroup title={text(`逾期（${groups.overdue.length}）`, `Overdue (${groups.overdue.length})`, `期限切れ（${groups.overdue.length}）`)}>
                {groups.overdue.map(threadCard)}
              </ThreadGroup>
            )}
            {groups.later.length > 0 && (
              <ThreadGroup title={text(`后续（${groups.later.length}）`, `Later (${groups.later.length})`, `以降（${groups.later.length}）`)}>
                {groups.later.map(threadCard)}
              </ThreadGroup>
            )}
            {groups.current.length + groups.overdue.length + groups.later.length === 0 && groups.done.length > 0 && filter === 'all' && (
              <p className="pk-mplot-empty-filter">{text('没有进行中的线索。', 'No open threads.', '進行中の伏線はありません。')}</p>
            )}
            {groups.done.length > 0 && (
              <details className="pk-mplot-done">
                <summary>{text(`已回收 / 已放弃（${groups.done.length}）`, `Resolved / abandoned (${groups.done.length})`, `回収済み / 断念（${groups.done.length}）`)}</summary>
                <ul className="pk-mplot-group-list">{groups.done.map(threadCard)}</ul>
              </details>
            )}
          </>
        )}

        {plot.eventCandidates.length > 0 && (
          <section className="pk-mplot-section" aria-label={text('定稿事件候选', 'Final event candidates', '定稿イベントの候補')}>
            <h2 className="pk-mplot-h2">{text('定稿里的线索变化', 'Thread changes in finals', '定稿での伏線の変化')} <span className="pk-mplot-count">{plot.eventCandidates.length}</span></h2>
            {plot.eventCandidates.map(eventCandidateCard)}
          </section>
        )}

        <section className="pk-mplot-section pk-mplot-ai" aria-label={text('AI 建议的伏笔', 'Suggested threads', 'AIが提案した伏線')}>
          <h2 className="pk-mplot-h2">{text('AI 建议的伏笔', 'Suggested threads', 'AIが提案した伏線')}</h2>
          <p className="pk-mplot-help">{text('AI 读一章蓝图，建议可以提前埋下的伏笔。建议只列在这里，由你决定是否加入计划。', 'AI reads a chapter of the blueprint and suggests threads to plant early. Suggestions stay here until you add them.', 'AIが1章分のブループリントを読み、先に仕込める伏線を提案します。提案が表示されたら、計画に加えるかどうかを選べます。')}</p>
          <div className="pk-mplot-ai-controls">
            <label className="pi-field" htmlFor={`${ids}-ai-chapter`}>
              <span>{text('蓝图章节', 'Blueprint chapter', 'ブループリントの章')}</span>
              <select
                id={`${ids}-ai-chapter`}
                className="pi-input"
                value={plot.aiBlueprintChapter}
                disabled={plot.aiBusy}
                onChange={event => plot.setAiBlueprintChapter(Number(event.target.value))}
              >
                {plot.blueprints.map(blueprint => (
                  <option key={blueprint.chapterNumber} value={blueprint.chapterNumber}>
                    {text(`第 ${blueprint.chapterNumber} 章 · ${blueprint.title}`, `Chapter ${blueprint.chapterNumber} · ${blueprint.title}`, `第${blueprint.chapterNumber}章 · ${blueprint.title}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="pi-field" htmlFor={`${ids}-ai-model`}>
              <span>{text('本次识别用的模型', 'Model for this analysis', '今回の識別に使うモデル')}</span>
              <select
                id={`${ids}-ai-model`}
                className="pi-input"
                value={plot.selectedModelId ?? ''}
                disabled={plot.aiBusy || plot.generationModels.length === 0}
                onChange={event => plot.setAiModelId(event.target.value || null)}
              >
                <option value="" disabled>{text('选择模型', 'Choose a model', 'モデルを選択')}</option>
                {plot.generationModels.map(model => <option key={model.id} value={model.id}>{model.name || model.modelName}</option>)}
              </select>
            </label>
            <Button
              variant="secondary"
              className="pk-mplot-ai-run"
              disabled={generating || plot.blueprints.length === 0 || !plot.aiBlueprintChapter || Boolean(plot.modelSelectionError)}
              onClick={suggestPlans}
            >
              <Sparkles size={14} aria-hidden="true" />
              {plot.aiBusy && plot.aiMode === 'plan' ? text('建议中…', 'Suggesting…', '提案中…') : text('根据蓝图建议伏笔', 'Suggest from the blueprint', 'ブループリントから伏線を提案')}
            </Button>
          </div>
          {plot.modelSelectionError && <p role="alert" className="pk-mplot-error">{plot.modelSelectionError}</p>}
          {plot.aiError && plot.aiMode === 'plan' && <p role="alert" className="pk-mplot-error">{plot.aiError}</p>}
          {plot.planCandidates.map((candidate, index) => (
            <article key={`${candidate.title}:${index}`} className="pk-mplot-candidate" aria-label={text('伏笔建议', 'Thread suggestion', '伏線の提案')}>
              <div className="pk-mplot-candidate-head">
                <b>{candidate.title}</b>
                <span>{candidate.type} · {text(`第 ${candidate.targetStartChapter}–${candidate.targetEndChapter} 章`, `Ch. ${candidate.targetStartChapter}–${candidate.targetEndChapter}`, `第${candidate.targetStartChapter}–${candidate.targetEndChapter}章`)}</span>
              </div>
              <p>{candidate.authorIntent}</p>
              <div className="pk-mplot-candidate-foot">
                <Button variant="text" size="sm" disabled={plot.busy} onClick={() => plot.rejectPlanCandidate(candidate)}>{text('不采纳', 'Dismiss', '採用しない')}</Button>
                <Button variant="secondary" size="sm" disabled={plot.busy || candidate.generationIndex !== undefined && plot.graphRecovery?.sourceStatus !== 'current'} onClick={() => void plot.confirmPlanCandidate(candidate)}>
                  <Plus size={13} aria-hidden="true" />{text('加入计划', 'Add to plan', '計画に追加')}
                </Button>
              </div>
            </article>
          ))}
        </section>
      </div>

      <div className="pk-mplot-sticky">
        <Button variant="primary" className="pk-mplot-new" onClick={() => openForm()}>
          <Plus size={17} aria-hidden="true" />{text('新建线索', 'New thread', '伏線を新規作成')}
        </Button>
      </div>

      <MobileSheet
        open={formOpen}
        onClose={() => { if (!plot.busy) setFormOpen(false) }}
        title={plot.editingId === null ? text('新建线索', 'New thread', '伏線を新規作成') : text('编辑线索', 'Edit thread', '伏線を編集')}
        subtitle={text('记下埋设与回收的章节，写作时会提醒它', 'Note where it is planted and paid off; writing will keep it in mind', '仕込みと回収の章を記録すると、執筆時に通知されます')}
        size="tall"
        className="pk-mplot-sheet"
        bodyClassName="pk-mplot-sheet-body"
        footer={(
          <>
            <Button variant="secondary" disabled={plot.busy} onClick={() => setFormOpen(false)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button variant="primary" disabled={plot.busy || !planValid} onClick={() => void savePlan()}>{text('保存线索', 'Save thread', '伏線を保存')}</Button>
          </>
        )}
      >
        <div className="pk-mplot-form">
          <label className="pi-field" htmlFor={`${ids}-title`}>
            <span>{text('名称', 'Name', '名前')} <em>*</em></span>
            <input id={`${ids}-title`} className="pi-input" value={plot.plan.title} onChange={event => plot.setPlan({ ...plot.plan, title: event.target.value })} />
          </label>
          <div className="pi-field">
            <label htmlFor={`${ids}-type`}>{text('类型', 'Kind', '種類')} <em>*</em></label>
            <input id={`${ids}-type`} className="pi-input" placeholder={text('主线、支线、人物……', 'Main plot, subplot, character…', '本筋、サブプロット、人物など')} value={plot.plan.type} onChange={event => plot.setPlan({ ...plot.plan, type: event.target.value })} />
            <div className="pk-mplot-chips" role="group" aria-label={text('快捷类型', 'Quick kinds', '種類の候補')}>
              {QUICK_TYPE_CHIPS.map(([zh, en, ja]) => {
                const value = text(zh, en, ja)
                return (
                  <button
                    key={zh}
                    type="button"
                    className="pk-mplot-type-chip"
                    aria-pressed={plot.plan.type.trim() === value}
                    onClick={() => plot.setPlan({ ...plot.plan, type: value })}
                  >
                    {value}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="pk-mplot-form-pair">
            <label className="pi-field" htmlFor={`${ids}-start`}>
              <span>{text('埋设章', 'Planted in chapter', '伏線を仕込む章')} <em>*</em></span>
              <input id={`${ids}-start`} className="pi-input" type="number" inputMode="numeric" min={1} value={plot.plan.targetStartChapter} onChange={event => plot.setPlan({ ...plot.plan, targetStartChapter: Number(event.target.value) })} />
            </label>
            <label className="pi-field" htmlFor={`${ids}-end`}>
              <span>{text('回收章', 'Paid off in chapter', '回収する章')} <em>*</em></span>
              <input id={`${ids}-end`} className="pi-input" type="number" inputMode="numeric" min={1} value={plot.plan.targetEndChapter} onChange={event => plot.setPlan({ ...plot.plan, targetEndChapter: Number(event.target.value) })} />
            </label>
          </div>
          <label className="pi-field" htmlFor={`${ids}-intent`}>
            <span>{text('你的打算', 'Your intent', '作者の意図')} <em>*</em></span>
            <textarea id={`${ids}-intent`} className="pi-input pk-mplot-intent" rows={4} value={plot.plan.authorIntent} onChange={event => plot.setPlan({ ...plot.plan, authorIntent: event.target.value })} />
          </label>
          {!planValid && (
            <p className="pk-mplot-hint" role="status">{text('名称、类型和你的打算都要填；回收章不能早于埋设章。', 'Fill in name, kind and intent; the payoff chapter cannot be earlier than the planting chapter.', '名前・種類・意図は必須です。回収章は仕込み章より前にできません。')}</p>
          )}
        </div>
      </MobileSheet>

      <MobileSheet
        open={plot.eventPlanId !== null && eventThread !== null}
        onClose={() => { if (!plot.busy) plot.startEvent(null) }}
        title={text('记录定稿里的变化', 'Record a change from a final', '定稿での変化を記録')}
        subtitle={eventThread?.title}
        size="tall"
        className="pk-mplot-sheet"
        bodyClassName="pk-mplot-sheet-body"
        footer={(
          <>
            <Button variant="secondary" disabled={plot.busy} onClick={() => plot.startEvent(null)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button
              variant="primary"
              disabled={plot.busy || !plot.eventEvidence.trim() || !plot.eventReason.trim()}
              onClick={() => void plot.saveEvent()}
            >
              <Check size={14} aria-hidden="true" />{text('记入线索', 'Record', '伏線に記録')}
            </Button>
          </>
        )}
      >
        {eventThread && (
          <div className="pk-mplot-form">
            <p className="pk-mplot-help">{text('从定稿正文里摘一句证据，记下这条线索在这一章埋设、推进还是解决。确认后才会记入线索计划。', 'Quote a line from a final as evidence and record whether the thread is planted, advanced or resolved there. Nothing is recorded until you confirm.', '定稿の本文から根拠となる一文を抜き出し、この章で伏線を仕込んだか、進展させたか、回収したかを記録します。確認すると伏線の計画に反映されます。')}</p>
            <label className="pi-field" htmlFor={`${ids}-event-draft`}>
              <span>{text('定稿章节', 'Final chapter', '定稿済みの章')}</span>
              <select id={`${ids}-event-draft`} className="pi-input" value={plot.eventDraftId} onChange={event => plot.setEventDraftId(Number(event.target.value))}>
                {plot.finalizedDrafts.map(draft => (
                  <option key={draft.id} value={draft.id}>
                    {text(`第 ${draft.chapterNumber} 章 · 定稿 v${draft.version}`, `Chapter ${draft.chapterNumber} · final v${draft.version}`, `第${draft.chapterNumber}章 · 定稿 v${draft.version}`)}
                  </option>
                ))}
              </select>
            </label>
            <div className="pi-field">
              <span>{text('这一章里线索的变化', 'What happens to the thread here', 'この章での伏線の変化')}</span>
              <SegmentedControl<NarrativeThreadEventType>
                label={text('这一章里线索的变化', 'What happens to the thread here', 'この章での伏線の変化')}
                value={plot.eventType}
                onChange={plot.setEventType}
                options={EVENT_TYPES.map(type => ({ value: type.value, label: text(...type.label) }))}
              />
            </div>
            <label className="pi-field" htmlFor={`${ids}-event-evidence`}>
              <span>{text('定稿里的原文', 'Quote from the final', '定稿の原文')} <em>*</em></span>
              <input
                id={`${ids}-event-evidence`}
                className="pi-input"
                placeholder={text('粘贴这一章里实际出现的一句话', 'Paste a line that appears in this chapter', 'この章に実際にある一文を貼り付け')}
                value={plot.eventEvidence}
                onChange={event => plot.setEventEvidence(event.target.value)}
              />
            </label>
            <label className="pi-field" htmlFor={`${ids}-event-reason`}>
              <span>{text('理由', 'Why', '理由')} <em>*</em></span>
              <input id={`${ids}-event-reason`} className="pi-input" value={plot.eventReason} onChange={event => plot.setEventReason(event.target.value)} />
            </label>
            {plot.eventError && <p role="alert" className="pk-mplot-error">{plot.eventError}</p>}
            {plot.modelSelectionError && <p role="alert" className="pk-mplot-error">{plot.modelSelectionError}</p>}
            {plot.aiError && plot.aiMode === 'event' && <p role="alert" className="pk-mplot-error">{plot.aiError}</p>}
            <div className="pk-mplot-form-actions">
              <Button variant="secondary" disabled={plot.busy || generating || Boolean(plot.modelSelectionError)} onClick={findEvents}>
                <Sparkles size={14} aria-hidden="true" />
                {plot.aiBusy && plot.aiMode === 'event' ? text('识别中…', 'Finding…', '識別中…') : text('让 AI 识别', 'Find with AI', 'AIで識別')}
              </Button>
            </div>
            {plot.eventCandidates.length > 0 && (
              <div className="pk-mplot-sheet-candidates">{plot.eventCandidates.map(eventCandidateCard)}</div>
            )}
          </div>
        )}
      </MobileSheet>
    </>
  )
}
