import type { LocalizedText } from '../../../i18n/core'
import { useState, type ReactNode } from 'react'
import { ArrowRight, Check, ChevronDown, ChevronUp, RotateCcw, TriangleAlert } from 'lucide-react'
import { chapterLabel } from '../../../shared/chapter-label'
import { pluralEn } from '../../../shared/plural-en'
import type { ReplacementImpact } from '../../../shared/chapter-reopen'
import { useLocaleStore } from '../../../stores/locale-store'
import type { ChapterRow } from '../../../stores/navigation/stage-progress'
import { MobileSheet } from '../../mobile/MobileSheet'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT } from '../stage-text'
import { useStageView } from '../use-stage-work'

function stateLabel(row: ChapterRow | undefined, text: LocalizedText): string | null {
  if (!row) return null
  return row.running ? text(...CHAPTER_RUNNING_TEXT) : text(...CHAPTER_PHASE_TEXT[row.phase])
}

function ImpactCard({ kind, title, count, open, onToggle, children }: {
  kind: 'chapters' | 'characters' | 'threads'
  title: string
  count: number
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section className="pk-mcf-impact-card" data-kind={kind}>
      <button type="button" className="pk-mcf-impact-head" aria-expanded={open} onClick={onToggle}>
        <span className="pk-mcf-impact-title">{title}<span className="pk-mcf-impact-count">{count}</span></span>
        {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
      </button>
      {open && <div className="pk-mcf-impact-card-body">{children}</div>}
    </section>
  )
}

export interface MobileReplacementImpactSheetProps {
  open: boolean
  chapterNumber: number
  chapterTitle: string
  draftVersion: number
  finalVersion: number | undefined
  impact: ReplacementImpact | null
  pending: boolean
  failed: boolean
  settled: boolean
  onRetry: () => void
  dirty: boolean
  titleChanged: boolean
  canConfirm: boolean
  submitting: boolean
  onClose: () => void
  onConfirm: () => void
}

/**
 * D3-4k（D-07 步骤 2）：移动端替换定稿前的全屏影响清单页（近全屏底部抽屉）。
 * 数据完全来自上游 useReplacementImpactPreview（ReplacementImpact）+ useStageView 章节行；
 * 桌面仍在 ChapterActions 的定稿确认 InkDialog 内用 ReplacementImpactPreview，不经过这里。
 */
export function MobileReplacementImpactSheet({
  open, chapterNumber, chapterTitle, draftVersion, finalVersion, impact,
  pending, failed, settled, onRetry, dirty, titleChanged, canConfirm, submitting, onClose, onConfirm,
}: MobileReplacementImpactSheetProps) {
  const text = useLocaleStore(s => s.text)
  const { chapters } = useStageView()
  const [chaptersOpen, setChaptersOpen] = useState(true)
  const [charactersOpen, setCharactersOpen] = useState(true)
  const [threadsOpen, setThreadsOpen] = useState(true)
  const [showAllChapters, setShowAllChapters] = useState(false)

  const later = impact?.laterChapters ?? []
  const planned = impact?.blueprintOnlyChapters ?? []
  const characters = impact?.characters ?? []
  const unmoved = impact?.unmovedConfirmations ?? []
  const chapterEntries = [
    ...later.map(number => ({ number, kind: 'later' as const })),
    ...planned.map(number => ({ number, kind: 'planned' as const })),
  ]
  const hasImpact = chapterEntries.length > 0 || characters.length > 0 || unmoved.length > 0
  const loading = pending
  const broken = !pending && (failed || !settled)
  const visibleChapters = showAllChapters ? chapterEntries : chapterEntries.slice(0, 5)

  const name = chapterTitle ? text(`第 ${chapterNumber} 章《${chapterTitle}》`, `Chapter ${chapterNumber} “${chapterTitle}”`, `第${chapterNumber}章「${chapterTitle}」`) : text(`第 ${chapterNumber} 章`, `Chapter ${chapterNumber}`, `第${chapterNumber}章`)
  const subtitle = text(
    `${name} · 新稿 v${draftVersion} → 替换现定稿${finalVersion !== undefined ? `（定稿 v${finalVersion}）` : ''}`,
    `${name} · New draft v${draftVersion} → replaces the current final${finalVersion !== undefined ? ` (final v${finalVersion})` : ''}`,
    `${name}・新稿 v${draftVersion} → 現在の定稿を差し替え${finalVersion !== undefined ? `（定稿 v${finalVersion}）` : ''}`,
  )
  const confirmLabel = loading
    ? text('正在核对影响…', 'Checking impacts…', '影響を確認中…')
    : submitting
      ? text('正在定稿…', 'Finalizing…', '定稿中…')
      : text('确认替换定稿', 'Replace the final', '定稿を差し替える')
  const blocked = loading || broken || submitting || !canConfirm

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={text('替换定稿前，请确认影响', 'Confirm impacts before replacing the final', '定稿差し替え前に影響を確認')}
      subtitle={subtitle}
      size="tall"
      className="pk-mcf-sheet pk-mcf-impact-sheet"
      bodyClassName="pk-mcf-impact-body"
      dismissOnScrim={false}
      closeLabel={text('关闭影响清单', 'Close impact list', '影響リストを閉じる')}
      footer={(
        <div className="pk-mcf-foot">
          {dirty && <p className="pk-mcf-foot-note">{text('未保存的修改会一并定稿 · 定稿以你现在看到的正文为准', 'Unsaved edits are included · finalization uses the text you see now', '未保存の変更も含めて定稿します・今表示されている本文が定稿になります')}</p>}
          <div className="pk-mcf-foot-actions">
            <Button variant="secondary" disabled={submitting} onClick={onClose}>{text('再看看', 'Not yet', 'もう一度確認')}</Button>
            <Button variant="primary" disabled={blocked} aria-busy={submitting || undefined} onClick={onConfirm}>
              {confirmLabel}
              {!loading && !submitting && <ArrowRight size={16} aria-hidden="true" />}
            </Button>
          </div>
        </div>
      )}
    >
      {titleChanged && <Notice tone="warn" title={text('章名刚才改过了，请再确认一次。', 'The title was just changed. Please check it again.', '章タイトルが変更されました。もう一度確認してください。')} />}
      <p className="pk-mcf-lead">{text('原定稿会留在版本历史，标为「已被替换的定稿」，只读；后续章节以新定稿为准。', 'The current final stays in version history, marked as a replaced final and read-only. Later chapters build on the new final.', '元の定稿は「差し替え済みの定稿」としてバージョン履歴に残り、読み取り専用になります。以降の章は新しい定稿に従います。')}</p>
      {loading ? (
        <div className="pk-mcf-impact-loading" role="status">
          <p className="pk-mcf-impact-loading-title">{text('正在核对影响…', 'Checking impacts…', '影響を確認中…')}</p>
          {[0, 1, 2].map(index => <div key={index} className="pk-mcf-skel-row" aria-hidden="true" />)}
        </div>
      ) : broken ? (
        <div className="pk-mcf-impact-error" role="alert">
          <p className="pk-mcf-impact-error-title"><TriangleAlert size={17} aria-hidden="true" />{text('影响清单没读出来', 'Could not read the impact list', '影響リストを読み込めませんでした')}</p>
          <p className="pk-mcf-impact-error-text">{text('没法确认替换会影响什么，先重试或回编辑页。', 'Could not check what replacing affects. Retry, or go back to editing.', '差し替えの影響を確認できません。再試行するか、編集に戻ってください。')}</p>
          <div className="pk-mcf-impact-error-actions">
            <Button variant="secondary" onClick={onRetry}><RotateCcw size={14} aria-hidden="true" />{text('重试', 'Retry', '再試行')}</Button>
            <Button variant="text" onClick={onClose}>{text('返回', 'Back', '戻る')}</Button>
          </div>
        </div>
      ) : (
        <>
          {!hasImpact && <p className="pk-mcf-impact-none" role="status">{text('替换定稿不会影响当前后续内容。', 'Replacing the final will not affect the current later content.', '定稿を差し替えても、現在の後続内容には影響しません。')}</p>}
          <ImpactCard
            kind="chapters"
            title={text('后续章节', 'Later chapters', '後続の章')}
            count={chapterEntries.length}
            open={chaptersOpen}
            onToggle={() => setChaptersOpen(value => !value)}
          >
            {chapterEntries.length === 0
              ? <p className="pk-mcf-impact-empty">{text('后续章节暂不受影响', 'Later chapters are not affected', '後続の章には今のところ影響ありません')}</p>
              : (
                <>
                  <ul className="pk-mcf-impact-list">
                    {visibleChapters.map(entry => {
                      const row = chapters.find(candidate => candidate.number === entry.number)
                      const label = stateLabel(row, text)
                      return (
                        <li key={`${entry.kind}-${entry.number}`} className="pk-mcf-impact-row" data-kind={entry.kind}>
                          <div className="pk-mcf-impact-row-head">
                            <b>{text(`第 ${entry.number} 章`, `Chapter ${entry.number}`, `第${entry.number}章`)}</b>
                            {row?.title && <span className="pk-mcf-impact-row-title">{row.title}</span>}
                            {label && <span className="pk-mcf-impact-chip">{label}</span>}
                          </div>
                          <p className="pk-mcf-impact-row-note">{entry.kind === 'later'
                            ? text('可能和新内容不符，不会自动修改', 'May not match the new text; not changed automatically', '新しい本文と合わない可能性・自動では変更されません')
                            : text('只有蓝图，蓝图可能需调整', 'Blueprint only; the blueprint may need changes', 'ブループリントのみ・調整が必要かも')}</p>
                        </li>
                      )
                    })}
                  </ul>
                  {chapterEntries.length > 5 && (
                    <Button variant="text" size="sm" className="pk-mcf-impact-more" onClick={() => setShowAllChapters(value => !value)}>
                      {showAllChapters
                        ? text('收起，只看前 5 条', 'Show fewer', '折りたたむ')
                        : text(`展开全部（共 ${chapterEntries.length} 章）`, `Show all (${chapterEntries.length} ${pluralEn(chapterEntries.length, 'chapter')})`, `すべて表示（全${chapterEntries.length}章）`)}
                    </Button>
                  )}
                </>
              )}
          </ImpactCard>
          <ImpactCard
            kind="characters"
            title={text('角色状态', 'Character states', '人物の状態')}
            count={characters.length}
            open={charactersOpen}
            onToggle={() => setCharactersOpen(value => !value)}
          >
            {characters.length === 0
              ? <p className="pk-mcf-impact-empty">{text('没有需要更新的角色状态', 'No character states need updating', '更新が必要な人物状態はありません')}</p>
              : (
                <>
                  <ul className="pk-mcf-impact-chips">
                    {characters.map(character => <li key={character} className="pk-mcf-impact-chip pk-mcf-impact-chip--name">{character}</li>)}
                  </ul>
                  <p className="pk-mcf-impact-text">{text(`${characters.join('、')}的当前状态来自后续章节，没有按新内容重算。`, `The current state of ${characters.join(', ')} comes from later chapters and was not recalculated from the new text.`, `${characters.join('、')}の現在の状態は後続の章に基づいており、新しい本文に合わせて再計算されていません。`)}</p>
                </>
              )}
          </ImpactCard>
          <ImpactCard
            kind="threads"
            title={text('线索确认', 'Thread confirmations', '伏線の確認')}
            count={unmoved.length}
            open={threadsOpen}
            onToggle={() => setThreadsOpen(value => !value)}
          >
            {unmoved.length === 0
              ? <p className="pk-mcf-impact-empty">{text('本章没有已确认的线索事件', 'No confirmed thread events in this chapter', 'この章に確認済みの伏線イベントはありません')}</p>
              : (
                <>
                  <p className="pk-mcf-impact-text">{text('这些线索确认的证据已不在新正文里，不再计入线索进度；替换后可重新确认回收。', 'The evidence for these thread confirmations is no longer in the new text, so they no longer count toward thread progress. You can confirm recovery again after replacing.', '次の伏線は確認の根拠が新しい本文にないため、進捗に含めません。差し替え後に回収を再確認できます。')}</p>
                  <ul className="pk-mcf-impact-list">
                    {unmoved.map((confirmation, index) => (
                      <li key={index} className="pk-mcf-impact-row">
                        <div className="pk-mcf-impact-row-head"><b>{confirmation.threadTitle}</b></div>
                        <p className="pk-mcf-impact-row-note">{text(`「${confirmation.threadTitle}」：${confirmation.evidence}`, `“${confirmation.threadTitle}”: ${confirmation.evidence}`, `「${confirmation.threadTitle}」：${confirmation.evidence}`)}</p>
                      </li>
                    ))}
                  </ul>
                </>
              )}
          </ImpactCard>
        </>
      )}
    </MobileSheet>
  )
}

/**
 * D3-4k：移动端章节目录底部抽屉（替代桌面左侧流程脊的章节列表；移动壳不显示桌面标签条）。
 * 数据来自 useStageView().chapters（与 StageSpine 同一份 ChapterRow），点章节走原 navigate({ kind: 'chapter' })。
 */
export function MobileChapterToc({ open, onClose, currentChapter, chapters, onSelect }: {
  open: boolean
  onClose: () => void
  currentChapter?: number
  chapters: readonly ChapterRow[]
  onSelect: (chapterNumber: number) => void
}) {
  const text = useLocaleStore(s => s.text)
  const finalized = chapters.filter(row => row.phase === 'final' && !row.running).length
  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={text('章节目录', 'Chapters', '章目次')}
      subtitle={chapters.length > 0
        ? text(`共 ${chapters.length} 章 · 已定稿 ${finalized} 章`, `${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'} · ${finalized} finalized`, `全${chapters.length}章・定稿${finalized}章`)
        : undefined}
      size="tall"
      className="pk-mcf-sheet pk-mcf-toc-sheet"
      bodyClassName="pk-mcf-toc-body"
      footer={<Button variant="secondary" className="pk-mcf-close-btn" onClick={onClose}>{text('关闭', 'Close', '閉じる')}</Button>}
    >
      {chapters.length === 0
        ? <p className="pk-mcf-toc-empty">{text('还没有章节。', 'No chapters yet.', 'まだ章がありません。')}</p>
        : (
          <ol className="pk-mcf-toc-list" aria-label={text('章节目录', 'Chapters', '章目次')}>
            {chapters.map(row => {
              const current = row.number === currentChapter
              const status = row.running ? text(...CHAPTER_RUNNING_TEXT) : text(...CHAPTER_PHASE_TEXT[row.phase])
              return (
                <li key={row.number}>
                  <button
                    type="button"
                    className="pk-mcf-toc-item"
                    data-current={current || undefined}
                    data-phase={row.phase}
                    data-running={row.running || undefined}
                    aria-current={current ? 'page' : undefined}
                    onClick={() => { onClose(); onSelect(row.number) }}
                  >
                    <span className="pk-mcf-toc-no" aria-hidden="true">{row.number}</span>
                    <span className="pk-mcf-toc-main">
                      <span className="pk-mcf-toc-title">{row.title || chapterLabel(row.number, text)}</span>
                      <span className="pk-mcf-toc-meta">
                        {text(`第 ${row.number} 章`, `Chapter ${row.number}`, `第${row.number}章`)}
                        {current ? text(' · 当前', ' · open', ' · 表示中') : ''}
                      </span>
                    </span>
                    <span className="pk-mcf-toc-status" data-tone={row.running ? 'accent' : row.phase === 'final' ? 'ok' : undefined}>{status}</span>
                    {current && <Check size={16} aria-hidden="true" className="pk-mcf-toc-check" />}
                  </button>
                </li>
              )
            })}
          </ol>
        )}
    </MobileSheet>
  )
}
