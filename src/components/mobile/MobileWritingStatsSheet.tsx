import { useEffect, useId, useRef, useState } from 'react'
import { draftUnitName } from '../../shared/draft-units'
import { pluralEn } from '../../shared/plural-en'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { WRITING_STATS_RECENT_DAYS, dayDate } from '../../shared/writing-stats'
import { shownDailyGoal, useDailyGoalStore } from '../../stores/daily-goal-store'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { ProgressRing } from '../stage/ProgressRing'
import { todayRow, totalOf, useWritingStats } from '../stage/use-writing-stats'
import { MobileSheet } from './MobileSheet'

const GOAL_LIMIT = 1_000_000

const parseGoal = (draft: string | null) => {
  const parsed = Number(draft)
  return draft !== null && draft.trim() !== '' && Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= GOAL_LIMIT ? parsed : null
}

function MobileGoalForm({
  goal, saved, failed, saving, unit, onCommit,
}: {
  goal: number
  saved: number
  failed: boolean
  saving: boolean
  unit: string
  onCommit: (goal: number) => void
}) {
  const text = useLocaleStore(s => s.text)
  const inputId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState<number | null>(null)
  const unsaved = useRef<string | null>(null)

  const edit = (value: string | null) => {
    unsaved.current = value
    setDraft(value)
    setSavedNotice(null)
  }

  const finish = () => {
    const parsed = parseGoal(unsaved.current)
    edit(null)
    if (parsed === null) return
    setSavedNotice(parsed)
    onCommit(parsed)
  }

  const showSaved = savedNotice !== null && saved === savedNotice && !saving && !failed

  useEffect(() => {
    if (!showSaved) return
    const timer = window.setTimeout(() => setSavedNotice(null), 2400)
    return () => window.clearTimeout(timer)
  }, [showSaved])

  useEffect(() => () => {
    const parsed = parseGoal(unsaved.current)
    if (parsed !== null) onCommit(parsed)
  }, [onCommit])

  return (
    <section className="pk-m-stats-card pk-m-stats-goal" aria-label={text('每日目标', 'Daily goal', '毎日の目標')}>
      <div className="pk-m-stats-sec-head">
        <h3>{text('每日目标', 'Daily goal', '毎日の目標')}</h3>
        {saving && <span className="pk-m-stats-save-state" role="status">{text('保存中…', 'Saving…', '保存中…')}</span>}
        {!saving && showSaved && <span className="pk-m-stats-save-state pk-m-stats-save-state--ok" role="status">{text('已保存', 'Saved', '保存しました')}</span>}
      </div>
      <div className="pk-m-stats-goal-row">
        <input
          id={inputId}
          className="pi-input pk-m-stats-goal-input"
          type="number"
          inputMode="numeric"
          aria-label={text('每日目标', 'Daily goal', '毎日の目標')}
          min={0}
          max={GOAL_LIMIT}
          step={100}
          value={draft ?? String(goal)}
          onChange={event => edit(event.target.value)}
          onKeyDownCapture={event => { if (event.key === 'Escape') edit(null) }}
          onKeyDown={event => { if (event.key === 'Enter') finish() }}
          onBlur={finish}
        />
        <span className="pk-m-stats-goal-unit">{unit}</span>
        <button
          type="button"
          className="pk-m-btn pk-m-btn--primary pk-m-stats-goal-save"
          disabled={saving}
          aria-busy={saving || undefined}
          onClick={finish}
        >
          {saving ? text('保存中…', 'Saving…', '保存中…') : text('保存目标', 'Save goal', '目標を保存')}
        </button>
      </div>
      {failed
        ? <p className="pk-m-stats-alert" role="alert">{text('目标没能保存，已恢复原来的目标。请稍后再改一次。', 'Couldn’t save the goal, so the previous one is back. Try again in a moment.', '目標を保存できなかったため、元の目標に戻しました。少し待ってからもう一度変更してください。')}</p>
        : <p className="pk-m-stats-hint">{text('按回车或点「保存目标」提交；设为 0 表示不设目标', 'Press Enter or tap Save goal; set 0 for no goal', 'Enter または「目標を保存」で保存。0 にすると目標なし')}</p>}
    </section>
  )
}

export interface MobileWritingStatsSheetProps {
  open: boolean
  onClose: () => void
  projectName?: string
  /** 本书定稿章节（来自 useStageView 的 manuscript 阶段）；null = 尚未载入，不显示假 0 */
  finalized?: { finalized: number; total: number } | null
}

/**
 * 移动写作统计与每日目标（G-07 简版独立页，全屏 MobileSheet）：
 * - 数据全部来自上游真实来源：writing-stats:read/changed（今日、近 14 天手写/AI）、useDailyGoalStore（目标与保存/回滚）、
 *   useStageView 定稿统计（仅已载入时显示，否则说明尚未载入）
 * - 上游没有的数据（连续写作天数、本周字数等跨窗口指标）不编造；空态/加载/失败均给可读状态
 * - 离开页面时自动提交未保存的合法目标；保存失败沿用桌面回滚与错误句
 */
export function MobileWritingStatsSheet({ open, onClose, projectName, finalized = null }: MobileWritingStatsSheetProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const writingLanguage = useProjectStore(s => s.currentProject?.novelConfig.writingLanguage)
  const { stats, retryIfFailed } = useWritingStats(projectPath)
  const goal = useDailyGoalStore(shownDailyGoal)
  const saved = useDailyGoalStore(s => s.saved)
  const failed = useDailyGoalStore(s => s.failed)
  const saving = useDailyGoalStore(s => s.pending !== null)
  const commit = useDailyGoalStore(s => s.commit)
  const dismissFailure = useDailyGoalStore(s => s.dismissFailure)

  const language = resolveWritingLanguage(writingLanguage)
  const unit = draftUnitName(language, locale)
  const number = new Intl.NumberFormat(locale)
  const ready = stats.status === 'ready'
  const snapshot = ready ? stats.snapshot : null
  const rows = snapshot?.recent ?? []
  const today = snapshot ? todayRow(snapshot) : undefined
  const todayTotal = ready ? totalOf(today) : null
  const todayAuthor = today?.author ?? 0
  const todayAi = today?.ai ?? 0
  const countedUnit = draftUnitName(language, locale, goal > 0 ? goal : todayTotal ?? 0)
  const hasData = ready && rows.some(row => totalOf(row) > 0)
  const widest = Math.max(1, ...rows.map(totalOf))
  const rowsTotal = rows.reduce((sum, row) => sum + totalOf(row), 0)
  const summaryUnit = draftUnitName(language, locale, rowsTotal)
  const dailyAverage = Math.round(rowsTotal / WRITING_STATS_RECENT_DAYS)
  const metDays = rows.filter(row => totalOf(row) >= goal).length
  const ratio = goal > 0 && todayTotal !== null ? Math.min(1, todayTotal / goal) : 0
  const percent = goal > 0 && todayTotal !== null ? Math.min(100, Math.round((todayTotal / goal) * 100)) : 0
  const reached = goal > 0 && todayTotal !== null && todayTotal >= goal
  const dayLabel = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' })
  const todayLabel = text('今天', 'Today', '今日')

  const subtitle = [
    projectName ? `《${projectName}》` : '',
    text('按本机日期计。导入的稿子不计入。', 'Counted by this computer’s date. Imported chapters are not counted.', 'このパソコンの日付で数えます。取り込んだ原稿は数えません。'),
  ].filter(Boolean).join(' · ')

  const closeSheet = () => {
    dismissFailure()
    onClose()
  }

  const isToday = (day: string, index: number) => {
    if (!snapshot) return false
    if (rows.some(row => row.day === snapshot.today)) return day === snapshot.today
    return index === rows.length - 1
  }

  return (
    <MobileSheet
      open={open}
      onClose={closeSheet}
      title={text('写作统计与每日目标', 'Writing stats & daily goal', '執筆統計と毎日の目標')}
      subtitle={subtitle}
      className="pk-m-stats-sheet"
      bodyClassName="pk-m-stats-body"
    >
      <section className="pk-m-stats-card pk-m-stats-today" aria-label={text('今日写作', 'Today’s writing', '今日の執筆')}>
        <div className="pk-m-stats-today-top">
          <div className="pk-m-stats-today-main">
            <p className="pk-m-stats-eyebrow">{text('今日', 'Today', '今日')}</p>
            <p className="pk-m-stats-today-num">
              <strong>{todayTotal === null ? '—' : goal > 0 ? `${number.format(todayTotal)} / ${number.format(goal)}` : number.format(todayTotal)}</strong>
              {todayTotal !== null && <span>{countedUnit}</span>}
            </p>
          </div>
          {ready && goal > 0 && todayTotal !== null && (
            <span className="pk-m-stats-chip" data-reached={reached || undefined}>
              {reached ? text('已达标', 'Goal met', '目標達成') : text(`目标 ${percent}%`, `${percent}% of goal`, `目標 ${percent}%`)}
            </span>
          )}
          {ready && goal === 0 && (
            <span className="pk-m-stats-chip pk-m-stats-chip--muted">{text('未设目标', 'No goal set', '目標未設定')}</span>
          )}
        </div>
        {ready && goal > 0 && todayTotal !== null && (
          <div className="pk-m-stats-progress">
            <ProgressRing size={46} stroke={5} ratio={todayTotal / goal} />
            <div className="pk-m-stats-progress-main">
              <span className="pk-m-stats-progress-track" aria-hidden="true">
                <span style={{ width: `${ratio * 100}%` }} />
              </span>
              <div className="pk-m-stats-progress-meta">
                <span>{text(`每日目标 ${number.format(goal)} ${countedUnit}`, `Daily goal ${number.format(goal)} ${countedUnit}`, `毎日の目標 ${number.format(goal)} ${countedUnit}`)}</span>
                <span>{reached
                  ? text('已达标', 'Goal met', '目標達成')
                  : text(`还差 ${number.format(goal - todayTotal)} ${countedUnit}`, `${number.format(goal - todayTotal)} ${countedUnit} to go`, `あと ${number.format(goal - todayTotal)} ${countedUnit}`)}</span>
              </div>
            </div>
          </div>
        )}
        {ready && (
          <div className="pk-m-stats-split">
            <p data-side="author">
              {text(`手写 ${number.format(todayAuthor)} ${countedUnit}（含编辑器里采用的改写）`, `By you ${number.format(todayAuthor)} ${countedUnit} (incl. accepted editor rewrites)`, `手書き ${number.format(todayAuthor)} ${countedUnit}（エディターで採用した書き換えを含む）`)}
            </p>
            <p data-side="ai">
              {text(`AI ${number.format(todayAi)} ${countedUnit}（AI 整章生成与修稿合并）`, `AI ${number.format(todayAi)} ${countedUnit} (AI chapter drafts and merged revisions)`, `AI ${number.format(todayAi)} ${countedUnit}（AI の章生成と推敲の反映）`)}
            </p>
          </div>
        )}
      </section>

      <MobileGoalForm
        goal={goal}
        saved={saved}
        failed={failed}
        saving={saving}
        unit={unit}
        onCommit={commit}
      />

      <section className="pk-m-stats-card pk-m-stats-history" aria-label={text('近 14 天写作记录', 'Recent 14 days', '直近 14 日の記録')}>
        <div className="pk-m-stats-sec-head">
          <h3>{text('近 14 天', 'Last 14 days', '直近 14 日')}</h3>
        </div>
        {stats.status === 'loading' && (
          <p className="pk-m-stats-state" role="status">{text('正在读取写作统计…', 'Loading your writing stats…', '執筆の記録を読み込んでいます…')}</p>
        )}
        {stats.status === 'failed' && (
          <div className="pk-m-stats-state pk-m-stats-state--failed">
            <p role="status">{text('暂时读不到写作统计，稍后再打开看看。', 'Couldn’t load your writing stats. Open this again in a moment.', '執筆の記録を読み込めませんでした。少し待ってからもう一度開いてください。')}</p>
            <button type="button" className="pk-m-btn pk-m-btn--secondary pk-m-stats-retry" onClick={retryIfFailed}>
              {text('重试', 'Try again', '再試行')}
            </button>
          </div>
        )}
        {ready && !hasData && (
          <p className="pk-m-stats-empty">{text('今天还没开始写。保存正文后，这里会按天记下字数。', 'Nothing written yet today. Save a chapter and your daily count shows up here.', '今日はまだ書いていません。本文を保存すると、ここに日ごとの字数が記録されます。')}</p>
        )}
        {ready && hasData && snapshot && (
          <>
            <div className="pk-m-stats-legend">
              <span data-side="author">{text('手写（含编辑器里采用的改写）', 'By you (incl. accepted editor rewrites)', '手書き（エディターで採用した書き換えを含む）')}</span>
              <span data-side="ai">{text('AI 整章生成与修稿合并', 'AI chapter drafts and merged revisions', 'AI の章生成と推敲の反映')}</span>
            </div>
            <ol className="pk-m-stats-days" aria-label={text('近 14 天每日字数', 'Daily words for the last 14 days', '直近 14 日の文字数')}>
              {rows.map((row, index) => {
                const total = totalOf(row)
                const current = isToday(row.day, index)
                return (
                  <li key={row.day} className="pk-m-stats-day" data-day={row.day} aria-current={current ? 'date' : undefined}>
                    <span className="pk-m-stats-day-label">
                      {dayLabel.format(dayDate(row.day))}
                      {current && <em>{todayLabel}</em>}
                    </span>
                    <span className="pk-m-stats-day-bar" aria-hidden="true">
                      <span data-side="author" style={{ width: `${(row.author / widest) * 100}%` }} />
                      <span data-side="ai" style={{ width: `${(row.ai / widest) * 100}%` }} />
                    </span>
                    <span className="pk-m-stats-visually-hidden">
                      {text(
                        `手写 ${number.format(row.author)}，AI ${number.format(row.ai)}，合计 ${number.format(total)}`,
                        `By you ${number.format(row.author)}, AI ${number.format(row.ai)}, total ${number.format(total)}`,
                        `手書き ${number.format(row.author)}、AI ${number.format(row.ai)}、合計 ${number.format(total)}`,
                      )}
                    </span>
                    <span className="pk-m-stats-day-count">{number.format(total)}</span>
                  </li>
                )
              })}
            </ol>
            <div className="pk-m-stats-totals">
              <p>{text(
                `近 14 天合计 ${number.format(rowsTotal)} ${summaryUnit} · 日均（近 14 天） ${number.format(dailyAverage)} ${summaryUnit}`,
                `14-day total ${number.format(rowsTotal)} ${summaryUnit} · Daily average ${number.format(dailyAverage)} ${summaryUnit}`,
                `直近 14 日合計 ${number.format(rowsTotal)} ${summaryUnit} · 1日平均（直近 14 日） ${number.format(dailyAverage)} ${summaryUnit}`,
              )}</p>
              {goal > 0 && (
                <p className="pk-m-stats-totals-note">{text(
                  `参考达标 ${metDays} 天（按当前目标估算）`,
                  `${metDays} ${pluralEn(metDays, 'day')} met (estimated against current goal)`,
                  `参考達成 ${metDays} 日（現在の目標で概算）`,
                )}</p>
              )}
            </div>
            <details className="pk-m-stats-details">
              <summary>{text('按天明细（手写 / AI / 合计）', 'Daily details (you / AI / total)', '日別明細（手書き / AI / 合計）')}</summary>
              <ul className="pk-m-stats-detail-list">
                {rows.map((row, index) => {
                  const current = isToday(row.day, index)
                  return (
                    <li key={row.day} className="pk-m-stats-detail-row">
                      <span className="pk-m-stats-detail-day">
                        {dayLabel.format(dayDate(row.day))}
                        {current && `（${todayLabel}）`}
                      </span>
                      <span className="pk-m-stats-detail-nums">
                        <span>{text(`手写 ${number.format(row.author)}`, `You ${number.format(row.author)}`, `手書き ${number.format(row.author)}`)}</span>
                        <span>{text(`AI ${number.format(row.ai)}`, `AI ${number.format(row.ai)}`, `AI ${number.format(row.ai)}`)}</span>
                        <strong>{text(`合计 ${number.format(totalOf(row))}`, `Total ${number.format(totalOf(row))}`, `合計 ${number.format(totalOf(row))}`)}</strong>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </details>
          </>
        )}
      </section>

      <section className="pk-m-stats-card pk-m-stats-book" aria-label={text('本书定稿', 'Finalization', 'この作品の定稿')}>
        <div className="pk-m-stats-sec-head">
          <h3>{text('本书定稿', 'Finalization', 'この作品の定稿')}</h3>
        </div>
        {finalized ? (
          <>
            <p className="pk-m-stats-book-figure">
              <strong>{finalized.total > 0 ? `${finalized.finalized} / ${finalized.total}` : finalized.finalized}</strong>
              <span>{text(' 章定稿', ' chapters final', ' 章定稿')}</span>
            </p>
            {finalized.total > 0 && (
              <span className="pk-m-stats-progress-track" aria-hidden="true">
                <span style={{ width: `${Math.min(1, finalized.finalized / finalized.total) * 100}%` }} />
              </span>
            )}
            <p className="pk-m-stats-hint">{finalized.total > 0
              ? text(`共 ${finalized.total} 章，已定稿 ${finalized.finalized} 章`, `${finalized.finalized} of ${finalized.total} ${pluralEn(finalized.total, 'chapter')} final`, `全 ${finalized.total} 章中 ${finalized.finalized} 章が定稿`)
              : finalized.finalized > 0
                ? text(`已定稿 ${finalized.finalized} 章（总章数未设置）`, `${finalized.finalized} ${pluralEn(finalized.finalized, 'chapter')} final (total not set)`, `${finalized.finalized} 章が定稿（総章数は未設定）`)
                : text('尚未规划章节', 'No chapters planned yet', '章はまだ計画されていません')}</p>
          </>
        ) : (
          <p className="pk-m-stats-empty">{text('章节进度尚未载入；打开作品后会显示定稿章节统计。', 'Chapter progress is not loaded yet. Open the book to see finalization stats.', '章の進捗はまだ読み込まれていません。作品を開くと定稿統計が表示されます。')}</p>
        )}
      </section>
    </MobileSheet>
  )
}
