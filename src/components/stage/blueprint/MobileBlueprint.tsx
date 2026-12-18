import { Fragment, useEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { BookOpen, Check, ChevronLeft, ChevronRight, ListChecks, ScanSearch, Sparkles, TriangleAlert } from 'lucide-react'
import { blueprintWritePrefill } from '../../../services/chapter-write-launch'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import type { ChapterRow } from '../../../stores/navigation/stage-progress'
import type { useChapterBlueprints } from '../../editor/use-chapter-blueprints'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Notice } from '../../ui/Notice'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT } from '../stage-text'
import { PreflightExemptButtons } from '../write/PreflightFindingParts'
import WriteChapterPopover from '../write/WriteChapterPopover'
import { basisLine } from './basis-line'
import { BlueprintAiSummary } from './BlueprintAiCheckParts'
import BlueprintCard from './BlueprintCard'
import BlueprintContinuityNotices from './BlueprintContinuityNotices'
import type { BlueprintAiCheck } from './use-blueprint-ai-check'
import type { BlueprintContinuityNotice } from './use-blueprint-continuity-notice'

type BlueprintPlan = ReturnType<typeof useChapterBlueprints>
type ExemptedNotice = NonNullable<ReturnType<BlueprintAiCheck['exempted']>>

export interface MobileBlueprintProps {
  plan: BlueprintPlan
  ai: BlueprintAiCheck
  continuity: BlueprintContinuityNotice
  rows: ReadonlyMap<number, ChapterRow>
  moreMenu: ReactNode
  notices: ReactNode
  mode: 'list' | 'detail'
  onOpenDetail: (index: number) => void
  onBack: () => void
  onDeleteRequest: (chapterNumber: number) => void
  onOpenGenerate: () => void
  onOpenBatch: () => void
  listScrollRef: RefObject<HTMLDivElement | null>
}

function useText() {
  return useLocaleStore(s => s.text)
}

function summaryOf(blueprint: ChapterBlueprint): string {
  const parts = [blueprint.purpose, blueprint.keyEvents].map(value => value.trim()).filter(Boolean)
  if (parts.length > 0) return parts.join(' · ')
  return (blueprint.suspenseHook ?? '').trim()
}

function statusOf(row: ChapterRow | undefined) {
  const phase = row?.running ? 'running' : row?.phase ?? 'todo'
  const tone = phase === 'final' ? 'ok' : phase === 'todo' ? 'neutral' : phase === 'draft' ? 'accent' : 'warn'
  const label = row?.running ? CHAPTER_RUNNING_TEXT : CHAPTER_PHASE_TEXT[row?.phase ?? 'todo']
  return { phase, tone, label } as const
}

export default function MobileBlueprint(props: MobileBlueprintProps) {
  if (props.mode === 'detail' && props.plan.selected) return <MobileBlueprintDetail {...props} />
  return <MobileBlueprintList {...props} />
}

function MobileBlueprintList({ plan, ai, rows, moreMenu, notices, onOpenDetail, onOpenGenerate, onOpenBatch, listScrollRef }: MobileBlueprintProps) {
  const text = useText()
  const totalChapters = useProjectStore(s => s.currentProject?.novelConfig.totalChapters)
  const count = plan.blueprints.length
  const next = plan.nextWritableBlueprint
  const finalCount = useMemo(() => [...rows.values()].filter(row => row.phase === 'final').length, [rows])
  const total = typeof totalChapters === 'number' && Number.isFinite(totalChapters) && totalChapters > 0 ? totalChapters : 0
  const pendingCount = total > 0 ? Math.max(0, total - finalCount) : Math.max(0, count - finalCount)
  const pct = total > 0 ? Math.min(100, Math.round((count / total) * 100)) : count > 0 ? 100 : 0
  const generateDisabled = !plan.projectDataReady || Boolean(plan.authorityError)
  const aiDisabled = !plan.projectDataReady || !ai.hasTimeline || plan.dirty || ai.status.kind === 'running'
  const showAiNote = count > 0 && (ai.hasTimeline ? plan.dirty : true)
  const progressStyle = { '--pk-mbp-pct': `${pct}%` } as CSSProperties

  const selectChapter = (chapterNumber: number) => {
    const index = plan.blueprints.findIndex(blueprint => blueprint.chapterNumber === chapterNumber)
    if (index >= 0) onOpenDetail(index)
  }

  return (
    <>
      <div className="pk-mbp-scroll" ref={listScrollRef}>
        <header className="pk-mbp-hero">
          <div className="pk-mbp-hero-top">
            <div className="pk-mbp-hero-heading">
              <div className="pk-mbp-kicker">
                <span className="pk-mbp-numeral" aria-hidden="true">iii</span>
                <span className="pk-mbp-eyebrow">{text('第三步 · 蓝图', 'Step three · Blueprint', 'ステップ3 · ブループリント')}</span>
              </div>
              <h1 className="pk-mbp-h1">{text('逐章规划', 'Chapter by chapter', '章ごとの計画')}</h1>
            </div>
            {moreMenu}
          </div>

          <div className="pk-mbp-progress-head">
            <span className="pk-mbp-progress-label">
              {total > 0
                ? text(`已规划 ${count} / ${total} 章`, `${count} / ${total} chapters planned`, `${count} / ${total} 章を計画済み`)
                : text(`已规划 ${count} 章`, `${count} ${count === 1 ? 'chapter' : 'chapters'} planned`, `${count} 章を計画済み`)}
            </span>
            <span className="pk-mbp-progress-pct">{pct}%</span>
          </div>
          <div
            className="pk-mbp-progress"
            role="progressbar"
            aria-label={text('蓝图规划进度', 'Blueprint planning progress', 'ブループリント計画の進捗')}
            aria-valuemin={0}
            aria-valuemax={total > 0 ? total : Math.max(count, 1)}
            aria-valuenow={count}
          >
            <span style={progressStyle} />
          </div>

          <div className="pk-mbp-stats">
            <div className="pk-mbp-stat">
              <b>{count}</b>
              <span>{text('章已规划', 'planned', '章計画済み')}</span>
            </div>
            <div className="pk-mbp-stat">
              <b>{finalCount}</b>
              <span>{text('章已定稿', 'finalized', '章定稿済み')}</span>
            </div>
            <div className="pk-mbp-stat">
              <b>{pendingCount}</b>
              <span>{text('章待写', 'to write', '章執筆待ち')}</span>
            </div>
          </div>

          <div className="pk-mbp-actions">
            <Button
              variant={next ? 'secondary' : 'primary'}
              className="pk-mbp-action"
              disabled={generateDisabled}
              onClick={onOpenGenerate}
            >
              <Sparkles size={15} aria-hidden />{text('AI 生成蓝图', 'Generate blueprints', 'AIでブループリントを生成')}
            </Button>
            {count > 0 && (
              <Button variant="secondary" className="pk-mbp-action" disabled={aiDisabled} onClick={() => void ai.run()}>
                <ScanSearch size={15} aria-hidden />{ai.status.kind === 'running' ? text('检查中…', 'Checking…', 'チェック中…') : text('AI 检查', 'AI check', 'AIチェック')}
              </Button>
            )}
            {next && (
              <Button variant="secondary" className="pk-mbp-action" onClick={onOpenBatch}>
                <ListChecks size={15} aria-hidden />{text('批量创作', 'Batch write', '一括執筆')}
              </Button>
            )}
          </div>
          {showAiNote && (
            <p className="pk-mbp-ai-note">{ai.hasTimeline
              ? text('先保存蓝图，再做 AI 检查', 'Save your blueprints before an AI check', 'ブループリントを保存してから「AIチェック」を選んでください。')
              : text('先定稿一章，才有可对照的人物时间线', 'Finalize a chapter first to build the character timeline', 'まず1章を定稿すると、比較に使える人物のタイムラインができます。')}</p>
          )}
          {next && (
            <div className="pk-mbp-hero-write">
              <WriteChapterPopover
                key={`hero:${next.chapterNumber}`}
                chapterNumber={next.chapterNumber}
                blueprint={blueprintWritePrefill(next)}
                label={text(`写第 ${next.chapterNumber} 章`, `Write chapter ${next.chapterNumber}`, `第${next.chapterNumber}章を執筆`)}
              />
            </div>
          )}
        </header>

        {notices}

        <MobileBlueprintAiResults ai={ai} blueprints={plan.blueprints} onSelectChapter={selectChapter} />

        {count === 0 ? (
          <div className="pk-mbp-empty">
            <EmptyState
              icon={<BookOpen aria-hidden />}
              heading={text('还没有章节蓝图', 'No chapter blueprints yet', '章のブループリントはまだありません')}
              description={text('按情节大纲让 AI 逐章规划；也可以在「更多蓝图操作」里自己新建第一章。',
                'Let AI plan each chapter from the plot outline, or add the first chapter yourself from “More blueprint actions”.',
                'プロットのアウトラインに沿ってAIに章ごとの計画を任せるか、「ブループリントのその他の操作」から第1章を自分で作成できます。')}
              action={(
                <Button variant="primary" disabled={generateDisabled} onClick={onOpenGenerate}>
                  <Sparkles size={15} aria-hidden />{text('AI 生成蓝图', 'Generate blueprints', 'AIでブループリントを生成')}
                </Button>
              )}
            />
          </div>
        ) : (
          <ol className="pk-mbp-list" aria-label={text('章节蓝图列表', 'Chapter blueprint list', '章のブループリント一覧')}>
            {plan.blueprints.map((blueprint, index) => {
              const row = rows.get(blueprint.chapterNumber)
              const state = statusOf(row)
              const title = blueprint.title.trim() || text('未命名', 'Untitled', '無題')
              const summary = summaryOf(blueprint)
              const dirty = plan.unsavedChapterNumbers.has(blueprint.chapterNumber)
              const findings = ai.chapterFindings(blueprint.chapterNumber).length
              const isNext = next?.chapterNumber === blueprint.chapterNumber
              const current = Boolean(row && state.phase !== 'todo' && state.phase !== 'final')
              return (
                <li key={blueprint.chapterNumber}>
                  <button
                    type="button"
                    className="pk-mbp-chapter-card"
                    data-final={state.phase === 'final' || undefined}
                    data-next={isNext || undefined}
                    data-current={current || undefined}
                    aria-label={text(`第 ${blueprint.chapterNumber} 章 ${title}`, `Chapter ${blueprint.chapterNumber} ${title}`, `第${blueprint.chapterNumber}章 ${title}`)}
                    onClick={() => onOpenDetail(index)}
                  >
                    <span className="pk-mbp-ch-no" aria-hidden="true">{blueprint.chapterNumber}</span>
                    <span className="pk-mbp-ch-main">
                      <span className="pk-mbp-ch-title-row">
                        <span className="pk-mbp-ch-title">{title}</span>
                        {dirty && <span className="pk-mbp-ch-dirty">{text('未保存', 'Unsaved', '未保存')}</span>}
                      </span>
                      <span className="pk-mbp-ch-summary" data-empty={summary ? undefined : true}>
                        {summary || text('还没有填写小目标与冲突', 'No goal or conflict yet', '小目標と対立はまだ未入力です')}
                      </span>
                      {(blueprint.characters.length > 0 || findings > 0) && (
                        <span className="pk-mbp-ch-meta">
                          {blueprint.characters.slice(0, 3).map((name, at) => (
                            <span key={`${at}:${name}`} className="pk-mbp-ch-cast">{name}</span>
                          ))}
                          {blueprint.characters.length > 3 && <span className="pk-mbp-ch-cast" data-more="true">{`+${blueprint.characters.length - 3}`}</span>}
                          {findings > 0 && (
                            <span className="pk-mbp-ch-flag">
                              <TriangleAlert size={13} aria-hidden="true" />
                              {text(`AI 检查 ${findings} 条`, `${findings} AI ${findings === 1 ? 'finding' : 'findings'}`, `AIチェック ${findings} 件`)}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                    <span className="pk-mbp-ch-end">
                      <span className="pk-mbp-chip" data-tone={state.tone}>
                        {state.phase === 'final' && <Check size={13} aria-hidden="true" />}
                        {text(...state.label)}
                      </span>
                      <ChevronRight size={16} aria-hidden="true" className="pk-mbp-ch-arrow" />
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        )}
      </div>

      {next && (
        <div className="pk-mbp-sticky">
          <WriteChapterPopover
            key={`sticky:${next.chapterNumber}`}
            chapterNumber={next.chapterNumber}
            blueprint={blueprintWritePrefill(next)}
            label={text(
              `写第 ${next.chapterNumber} 章 · ${next.title.trim() || text('未命名', 'Untitled', '無題')}`,
              `Write chapter ${next.chapterNumber} · ${next.title.trim() || 'Untitled'}`,
              `第${next.chapterNumber}章を執筆 · ${next.title.trim() || '無題'}`,
            )}
          />
        </div>
      )}
    </>
  )
}

function MobileBlueprintDetail({ plan, ai, continuity, rows, onBack, onDeleteRequest, onOpenDetail }: MobileBlueprintProps) {
  const text = useText()
  const blueprint = plan.selected
  const scrollRef = useRef<HTMLDivElement>(null)
  const number = blueprint?.chapterNumber ?? 0
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }) }, [number])
  if (!blueprint) return null
  const index = plan.selectedIdx
  const previous = index > 0 ? plan.blueprints[index - 1] : undefined
  const following = index < plan.blueprints.length - 1 ? plan.blueprints[index + 1] : undefined
  const previousForBridge = plan.blueprints.find(item => item.chapterNumber === number - 1)
  const row = rows.get(number)
  const state = statusOf(row)
  const title = blueprint.title.trim() || text('未命名', 'Untitled', '無題')
  const dirty = plan.unsavedChapterNumbers.has(number)
  const saveState = plan.saving ? 'saving' : plan.saveOutcome === 'failed' ? 'failed' : dirty ? 'dirty' : 'saved'

  return (
    <div className="pk-mbp-detail">
      <div className="pk-mbp-detail-scroll" ref={scrollRef}>
        <header className="pk-mbp-detail-head">
          <div className="pk-mbp-detail-bar">
            <Button variant="icon" className="pk-mbp-back" aria-label={text('返回蓝图列表', 'Back to blueprint list', 'ブループリント一覧に戻る')} onClick={onBack}>
              <ChevronLeft size={20} aria-hidden />
            </Button>
            <span className="pk-mbp-detail-kicker">{text(`第 ${number} 章 · 章节蓝图`, `Chapter ${number} · Blueprint`, `第${number}章 · ブループリント`)}</span>
            {saveState === 'failed' ? (
              <button type="button" className="pk-mbp-save" data-state="failed" onClick={() => void plan.saveOne()}>
                {text('保存失败 · 重试', 'Save failed · Retry', '保存失敗 · 再試行')}
              </button>
            ) : (
              <span className="pk-mbp-save" data-state={saveState} role="status">
                {saveState === 'saving' && text('保存中…', 'Saving…', '保存中…')}
                {saveState === 'dirty' && text('未保存', 'Unsaved', '未保存')}
                {saveState === 'saved' && text('已保存', 'Saved', '保存済み')}
              </span>
            )}
          </div>
          <div className="pk-mbp-detail-title-row">
            <span className="pk-mbp-detail-no" aria-hidden="true">{number}</span>
            <div className="pk-mbp-detail-title-main">
              <div className="pk-mbp-eyebrow">{text(`第 ${number} 章 · 章节蓝图`, `Chapter ${number} · Blueprint`, `第${number}章 · ブループリント`)}</div>
              <h1 className="pk-mbp-detail-title">{title}</h1>
              <p className="pk-mbp-detail-sub">
                {text('正文', 'Manuscript', '本文')} · {text(...state.label)} · {text(`${blueprint.characters.length} 位出场人物`, `${blueprint.characters.length} characters`, `登場人物${blueprint.characters.length}人`)}
              </p>
            </div>
          </div>
        </header>

        <div className="pk-mbp-detail-body">
          <BlueprintCard
            blueprint={blueprint}
            previous={previousForBridge}
            row={row}
            saving={plan.saving}
            onField={plan.updateField}
            onSave={() => void plan.saveOne()}
            onDelete={() => onDeleteRequest(number)}
          />
          <div className="pk-mbp-detail-notices">
            <BlueprintContinuityNotices chapterNumber={number} notice={continuity} ai={ai} />
          </div>
        </div>
      </div>

      <div className="pk-mbp-detail-foot">
        <Button variant="secondary" className="pk-mbp-step" disabled={!previous} onClick={() => previous && onOpenDetail(index - 1)}>
          <ChevronLeft size={16} aria-hidden />{text('上一章', 'Previous', '前の章')}
        </Button>
        <div className="pk-mbp-detail-write">
          <WriteChapterPopover
            key={`detail:${number}`}
            chapterNumber={number}
            blueprint={blueprintWritePrefill(blueprint)}
            label={text(`写第 ${number} 章`, `Write chapter ${number}`, `第${number}章を執筆`)}
          />
        </div>
        <Button variant="secondary" className="pk-mbp-step" disabled={!following} onClick={() => following && onOpenDetail(index + 1)}>
          {text('下一章', 'Next', '次の章')}<ChevronRight size={16} aria-hidden />
        </Button>
      </div>
    </div>
  )
}

function ExemptedFindingNotice({ ai, exempted }: { ai: BlueprintAiCheck; exempted: ExemptedNotice }) {
  const text = useText()
  return (
    <Notice
      tone="info"
      title={exempted.scope === 'book'
        ? text('已记下，全书不再提示。', 'Noted. No more reminders in this book.', '記録しました。この作品では以後表示しません。')
        : text('已记下，这一章不再提示。', 'Noted. No more reminders for this chapter.', '記録しました。この章では以後表示しません。')}
      actions={<Button variant="text" size="sm" disabled={ai.busy} onClick={() => void ai.undo()}>{text('撤销', 'Undo', '取り消す')}</Button>}
    />
  )
}

function MobileBlueprintAiResults({ ai, blueprints, onSelectChapter }: {
  ai: BlueprintAiCheck
  blueprints: readonly ChapterBlueprint[]
  onSelectChapter: (chapterNumber: number) => void
}) {
  const text = useText()
  if (ai.status.kind === 'idle' || ai.status.kind === 'no-timeline') return null
  const label = text('AI 检查结果', 'AI check results', 'AIチェックの結果')
  const exempted = blueprints.map(blueprint => ai.exempted(blueprint.chapterNumber)).find(Boolean) ?? null

  if (ai.status.kind === 'running') {
    return (
      <section className="pk-mbp-ai" aria-label={label}>
        <div className="pk-mbp-ai-summary-card" role="status">
          <span className="pk-mbp-eyebrow">{label}</span>
          <p className="pk-mbp-ai-running">{text('正在检查蓝图…', 'Checking blueprints…', 'ブループリントをチェック中…')}</p>
        </div>
      </section>
    )
  }

  const through = ai.checkedThroughChapter
  if (ai.status.kind !== 'done' || through === null || ai.quiet) {
    return (
      <section className="pk-mbp-ai" aria-label={label}>
        <BlueprintAiSummary ai={ai} onSelectChapter={onSelectChapter} />
        {exempted && <ExemptedFindingNotice ai={ai} exempted={exempted} />}
      </section>
    )
  }

  const chapters = [...new Set(ai.findings.map(finding => finding.chapterNumber))].sort((left, right) => left - right)
  if (chapters.length === 0) {
    return exempted ? (
      <section className="pk-mbp-ai" aria-label={label}>
        <ExemptedFindingNotice ai={ai} exempted={exempted} />
      </section>
    ) : null
  }

  const dropped = ai.droppedFindings
  return (
    <section className="pk-mbp-ai" aria-label={label}>
      <div className="pk-mbp-ai-summary-card">
        <span className="pk-mbp-eyebrow">{label}</span>
        <h2 className="pk-mbp-ai-summary-title">
          {text(`AI 检查到第 ${through} 章，这些章和时间线矛盾。`, `AI check reached chapter ${through}. These chapters conflict with the timeline.`, `第${through}章までAIチェックを行い、以下の章でタイムラインとの矛盾が見つかりました。`)}
        </h2>
        <div className="pk-mbp-ai-summary-meta">
          <span className="pk-mbp-chip" data-tone="warn">
            <TriangleAlert size={13} aria-hidden="true" />
            {text(`检查到第 ${through} 章`, `Checked through chapter ${through}`, `第${through}章までチェック済み`)}
          </span>
          <span>{text(`共 ${chapters.length} 章 · ${ai.findings.length} 条提醒`, `${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'} · ${ai.findings.length} ${ai.findings.length === 1 ? 'finding' : 'findings'}`, `全${chapters.length}章 · ${ai.findings.length}件の指摘`)}</span>
        </div>
        {dropped > 0 && (
          <p className="pk-mbp-ai-dropped">{text(`另有 ${dropped} 条结论的依据不成立，没有显示。`, `${dropped} more ${dropped === 1 ? 'finding' : 'findings'} cited an invalid basis and stayed hidden.`, `ほかに根拠が無効な指摘${dropped}件は表示していません。`)}</p>
        )}
      </div>

      {chapters.map(chapter => {
        const findings = ai.findings.filter(finding => finding.chapterNumber === chapter)
        const title = blueprints.find(blueprint => blueprint.chapterNumber === chapter)?.title?.trim() || text('未命名', 'Untitled', '無題')
        return (
          <article
            key={chapter}
            className="pk-mbp-ai-card"
            aria-label={text(`第 ${chapter} 章 ${title} 的检查结果`, `AI check result for chapter ${chapter} ${title}`, `第${chapter}章 ${title} のチェック結果`)}
          >
            <header className="pk-mbp-ai-card-head">
              <div className="pk-mbp-ai-card-title">
                <b>{text(`第 ${chapter} 章 · ${title}`, `Chapter ${chapter} · ${title}`, `第${chapter}章 · ${title}`)}</b>
              </div>
              <span className="pk-mbp-chip" data-tone="warn">
                <TriangleAlert size={13} aria-hidden="true" />
                {text('需留意', 'Needs attention', '要確認')}
              </span>
            </header>
            {findings.map(finding => (
              <div key={finding.stableFactKey} className="pk-mbp-ai-finding">
                {finding.points.map((point, pointIndex) => (
                  <div key={pointIndex} className="pk-mbp-ai-point">
                    <p className="pk-mbp-ai-line">
                      <span className="pk-mbp-ai-label">{text('结论', 'Finding', '結論')}</span>
                      <span>{point.issue}</span>
                    </p>
                    {pointIndex === 0 && (
                      <p className="pk-mbp-ai-line">
                        <span className="pk-mbp-ai-label">{text('依据', 'Basis', '根拠')}</span>
                        <span>
                          {finding.basis.map((node, at) => (
                            <Fragment key={node.eventId}>
                              {at > 0 && text('；', '; ', '、')}
                              {basisLine(node, text)}
                            </Fragment>
                          ))}
                        </span>
                      </p>
                    )}
                    <p className="pk-mbp-ai-line pk-mbp-ai-advice">
                      <span className="pk-mbp-ai-label">{text('建议', 'Suggestion', '提案')}</span>
                      <span>{point.suggestion}</span>
                    </p>
                  </div>
                ))}
                <div className="pk-mbp-ai-actions">
                  <PreflightExemptButtons busy={ai.busy} onExempt={scope => void ai.exempt(finding, scope)} />
                  <Button variant="secondary" size="sm" onClick={() => onSelectChapter(chapter)}>
                    {text('查看此章蓝图', 'View chapter blueprint', 'この章のブループリントを見る')}
                  </Button>
                </div>
              </div>
            ))}
          </article>
        )
      })}
      {exempted && <ExemptedFindingNotice ai={ai} exempted={exempted} />}
    </section>
  )
}
