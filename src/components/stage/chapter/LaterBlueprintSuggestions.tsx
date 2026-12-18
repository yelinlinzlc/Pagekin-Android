import type { LocalizedText } from '../../../i18n/core'
import { Fragment, useMemo, useState } from 'react'
import { BLUEPRINT_PATCH_FIELDS, type BlueprintPatchField, type ContinuitySuggestionView } from '../../../shared/blueprint-continuity-suggest'
import { useEditorStore } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { CHAPTER_CARD_TAB_ID, getChapterCardProjectDraft, parseChapterCardDraftLedger } from '../../editor/chapter-card-draft-ledger'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { basisLine } from '../blueprint/basis-line'
import { diffProse } from '../history/version-diff'
import { useStageView } from '../use-stage-work'
import { useMobilePresentation } from './use-mobile-presentation'
import type { LaterBlueprintCheck } from './use-later-blueprint-check'
import '../../../styles/mobile-misc.css'

const FIELD_LABELS: Record<BlueprintPatchField, readonly [string, string, string]> = {
  title: ['标题', 'Title', 'タイトル'],
  role: ['定位', 'Role', '章の役割'],
  purpose: ['本章目的', 'Purpose', 'この章の目的'],
  keyEvents: ['关键事件', 'Key events', '主な出来事'],
  suspenseHook: ['悬念钩子', 'Hook', '次への引き'],
}

function FieldDiff({ before, after }: { before: string; after: string }) {
  const diff = useMemo(() => diffProse(before, after), [before, after])
  return (
    <>
      {diff.paragraphs.map((paragraph, index) => (
        <p key={index}>
          {paragraph.map((segment, part) => segment.kind === 'added'
            ? <ins key={part}>{segment.text}</ins>
            : segment.kind === 'removed' ? <del key={part}>{segment.text}</del> : <span key={part}>{segment.text}</span>)}
        </p>
      ))}
    </>
  )
}

function statusLine(card: ContinuitySuggestionView, text: LocalizedText): string | null {
  if (card.status === 'accepted') return text('已接受，蓝图已改。', 'Accepted. The blueprint is updated.', '提案を採用し、ブループリントを更新しました。')
  if (card.status === 'rejected') return text('没有采用，蓝图没动。', 'Not used. The blueprint is unchanged.', '提案を見送り、ブループリントは変更しませんでした。')
  if (card.status === 'stale') return text('这章蓝图在建议之后改过，这条不再适用。重新检查一次。', 'This blueprint changed after the suggestion, so it no longer applies. Check again.', '提案後にこの章のブループリントが変わったため、この提案は使えません。もう一度チェックしてください。')
  return null
}

function mobileStatusLabel(card: ContinuitySuggestionView, finalized: boolean, text: LocalizedText): string {
  if (finalized && card.status === 'pending') return text('已定稿', 'Finalized', '定稿済み')
  if (card.status === 'accepted') return text('已接受', 'Accepted', '採用済み')
  if (card.status === 'rejected') return text('已不用', 'Not used', '見送り')
  if (card.status === 'stale') return text('已过期', 'Stale', '期限切れ')
  return text('待处理', 'Pending', '未処理')
}

function SuggestionCard({ card, check, drafted, unsaved, mobile, finalized }: {
  card: ContinuitySuggestionView
  check: LaterBlueprintCheck
  drafted: boolean
  unsaved: boolean
  mobile: boolean
  finalized: boolean
}) {
  const text = useLocaleStore(s => s.text)
  const done = statusLine(card, text)
  const lockedByFinalized = mobile && finalized && card.status === 'pending'
  return (
    <li className="stage-ch-suggest-card" data-status={lockedByFinalized ? 'finalized' : card.status}>
      <div className="pk-misc-suggest-card-head">
        <h3 className="stage-ch-suggest-head">{text(`第 ${card.chapterNumber} 章`, `Chapter ${card.chapterNumber}`, `第${card.chapterNumber}章`)}</h3>
        {mobile && <span className="pk-misc-suggest-chip" data-status={lockedByFinalized ? 'finalized' : card.status}>{mobileStatusLabel(card, finalized, text)}</span>}
      </div>
      {card.issues.map((issue, index) => <p key={index} className="stage-ch-suggest-issue">{issue}</p>)}
      <p className="stage-ch-suggest-basis">{text('依据：', 'Basis: ', '根拠：')}{card.basis.map((node, index) => (
        <Fragment key={node.eventId}>{index > 0 && text('；', '; ', '；')}{basisLine(node, text)}</Fragment>
      ))}</p>
      <dl className="stage-ch-suggest-fields" aria-label={text('改动对比', 'Changes', '変更の比較')}>
        {BLUEPRINT_PATCH_FIELDS.filter(field => card.after[field] !== undefined).map(field => (
          <Fragment key={field}>
            <dt>{text(...FIELD_LABELS[field])}</dt>
            <dd><FieldDiff before={card.before[field] ?? ''} after={card.after[field]!} /></dd>
          </Fragment>
        ))}
      </dl>
      {drafted && card.status === 'pending' && !lockedByFinalized && (
        <p className="stage-ch-suggest-note">{text(`第 ${card.chapterNumber} 章已有草稿，蓝图改了正文不会跟着变。`, `Chapter ${card.chapterNumber} already has a draft. Changing the blueprint does not change it.`, `第${card.chapterNumber}章にはすでに草稿があり、ブループリントを変更しても本文は変わりません。`)}</p>
      )}
      {done
        ? <p className="stage-ch-suggest-note" role="status">{done}</p>
        : lockedByFinalized
        ? <p className="stage-ch-suggest-note" role="status">{text('该章已定稿，蓝图不再修改。', 'This chapter is finalized, so its blueprint is no longer changed.', 'この章は定稿済みのため、ブループリントは変更しません。')}</p>
        : (
          <div className="stage-ch-suggest-actions">
            <Button variant="secondary" size="sm" disabled={check.busy || unsaved} onClick={() => void check.decide(card.suggestionId, 'accept')}>{text('接受', 'Accept', '採用')}</Button>
            <Button variant="text" size="sm" disabled={check.busy} onClick={() => void check.decide(card.suggestionId, 'reject')}>{text('不用', 'Don’t use', '見送る')}</Button>
            {unsaved && <span className="stage-ch-suggest-hint">{text('蓝图里有没保存的修改，先保存或放弃当前修改。', 'The blueprint has unsaved changes. Save or discard them first.', 'ブループリントに未保存の変更があります。先に保存するか、変更を破棄してください。')}</span>}
          </div>
        )}
    </li>
  )
}

function chapterList(chapters: readonly number[], text: LocalizedText) {
  const first = chapters[0]
  const last = chapters.at(-1)
  return first === last ? text(`第 ${first} 章`, `chapter ${first}`, `第${first}章`) : text(`第 ${first}–${last} 章`, `chapters ${first}–${last}`, `第${first}–${last}章`)
}

export default function LaterBlueprintSuggestions({ check, projectKey, pendingOnly }: {
  check: LaterBlueprintCheck
  projectKey: string
  pendingOnly: boolean
}) {
  const text = useLocaleStore(s => s.text)
  const mobile = useMobilePresentation()
  const [laterCollapsed, setLaterCollapsed] = useState(false)
  const ledger = useEditorStore(s => s.draftLedgers[CHAPTER_CARD_TAB_ID])
  const unsaved = (getChapterCardProjectDraft(parseChapterCardDraftLedger(ledger), projectKey)?.dirtyChapterNumbers.length ?? 0) > 0
  const { chapters } = useStageView()
  const { status, list } = check
  if (status.kind === 'unreadable') return <Notice tone="warn" title={text('蓝图没有改动。这次结果没读出来，再点“检查后续蓝图”。', 'Your blueprints are unchanged. This result could not be read. Choose Check later blueprints again.', '結果を読み込めず、ブループリントは変更されていません。もう一度「後続のブループリントをチェック」を選んでください。')} />
  if (status.kind === 'failed') return <Notice tone="warn" title={status.message} />
  if (!list) return null
  if (list.suggestions.length === 0) {
    if (list.droppedSuggestions > 0) return <Notice tone="warn" title={text('蓝图没有改动。这次的建议都不合格，再点“检查后续蓝图”。', 'Your blueprints are unchanged. None of the suggestions were usable. Choose Check later blueprints again.', '使える提案がなく、ブループリントは変更されていません。もう一度「後続のブループリントをチェック」を選んでください。')} />
    return status.kind === 'done'
      ? <Notice tone="ok" title={text(`检查了${chapterList(list.checkedChapters, text)}，蓝图和新的时间线没有矛盾。`, `Checked ${chapterList(list.checkedChapters, text)}. No blueprint conflicts with the new timeline.`, `${chapterList(list.checkedChapters, text)}をチェックしました。ブループリントと新しいタイムラインに矛盾はありません。`)} />
      : null
  }
  const cards = pendingOnly ? list.suggestions.filter(card => card.status === 'pending' || check.decided.has(card.suggestionId)) : list.suggestions
  if (cards.length === 0) return null
  const drafted = new Set(chapters.filter(row => row.draft && row.draft.status !== 'finalized').map(row => row.number))
  const finalized = new Set(chapters.filter(row => row.draft?.status === 'finalized').map(row => row.number))
  const pendingCount = list.suggestions.filter(card => card.status === 'pending').length
  const acceptedCount = list.suggestions.filter(card => card.status === 'accepted').length
  const rejectedCount = list.suggestions.filter(card => card.status === 'rejected').length
  const showCards = !(mobile && laterCollapsed)
  return (
    <section className="stage-ch-suggest" aria-label={text('后续蓝图的修改建议', 'Suggested blueprint changes', '後続のブループリントの変更案')}>
      <h2 className="stage-ch-plan-title">
        {text('后续蓝图的修改建议', 'Suggested blueprint changes', '後続のブループリントの変更案')}
        <small>{text(`检查了${chapterList(list.checkedChapters, text)}`, `Checked ${chapterList(list.checkedChapters, text)}`, `${chapterList(list.checkedChapters, text)}をチェック済み`)}</small>
      </h2>
      {mobile && (
        <p className="pk-misc-suggest-stats">
          {text(`待处理 ${pendingCount} · 已接受 ${acceptedCount} · 不用 ${rejectedCount}`, `Pending ${pendingCount} · Accepted ${acceptedCount} · Not used ${rejectedCount}`, `未処理 ${pendingCount}・採用 ${acceptedCount}・見送り ${rejectedCount}`)}
        </p>
      )}
      {showCards
        ? (
          <ul className="stage-ch-suggest-list">
            {cards.map(card => (
              <SuggestionCard
                key={card.suggestionId}
                card={card}
                check={check}
                drafted={drafted.has(card.chapterNumber)}
                unsaved={unsaved}
                mobile={mobile}
                finalized={finalized.has(card.chapterNumber)}
              />
            ))}
          </ul>
        )
        : null}
      {mobile && (laterCollapsed
        ? (
          <button type="button" className="pk-misc-suggest-later pk-misc-suggest-collapsed" onClick={() => setLaterCollapsed(false)}>
            {pendingCount > 0
              ? text(`后续蓝图有 ${pendingCount} 条建议 · 查看`, `${pendingCount} later-blueprint ${pendingCount === 1 ? 'suggestion' : 'suggestions'} · View`, `後続ブループリントの提案${pendingCount}件 · 表示`)
              : text('后续蓝图建议已处理完 · 查看', 'Later-blueprint suggestions handled · View', '後続ブループリントの提案は処理済み · 表示')}
          </button>
        )
        : (
          <button type="button" className="pk-misc-suggest-later" onClick={() => setLaterCollapsed(true)}>
            {pendingCount > 0
              ? text('稍后处理（保留未处理建议）', 'Later (keep pending suggestions)', '後で処理（未処理の提案を保持）')
              : text('完成', 'Done', '完了')}
          </button>
        ))}
    </section>
  )
}
