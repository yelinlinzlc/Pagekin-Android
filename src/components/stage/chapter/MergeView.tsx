import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { pluralEn } from '../../../shared/plural-en'
import { useLocaleStore } from '../../../stores/locale-store'
import { useMergeSegments, type HunkPick } from '../../editor/merge-segments'
import type { MergeData } from '../../editor/use-draft-actions'
import { MobileDiffCard, type MobileDiffSegment } from '../../editor/mobile/MobileDiffCard'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { diffProse } from '../history/version-diff'
import { useMobilePresentation } from './use-mobile-presentation'
import '../../../styles/mobile-review.css'

function sameLabel(lines: readonly string[] | undefined): boolean {
  return Boolean(lines?.some(line => line.trim()))
}

export default function MergeView({ data, versionLabel, recheck, onComplete, onLater, mobile: mobileProp }: {
  data: MergeData
  versionLabel: string
  recheck: boolean
  onComplete: (mergedText: string) => Promise<boolean>
  onLater: () => void
  /** 移动呈现（D3-4d）：不传时按 StageShell/.paper-ink 的 data-mobile 判定 */
  mobile?: boolean
}) {
  const text = useLocaleStore(s => s.text)
  const mobile = useMobilePresentation(mobileProp)
  const merge = useMergeSegments(data.originalContent, data.modifiedContent, data.choicesKey)
  const [busy, setBusy] = useState(false)
  const [views, setViews] = useState<Record<number, 'old' | 'new'>>({})
  const pickOf = (index: number): HunkPick => merge.picks[index] ?? 'original'
  const revisedCount = merge.hunks.filter(hunk => pickOf(hunk.index) === 'revised').length
  const editedCount = merge.hunks.filter(hunk => pickOf(hunk.index) === 'edit').length
  const paragraphs = useMemo(() => {
    let count = 0
    return merge.segments.map(segment => segment.type === 'hunk' || sameLabel(segment.lines) ? ++count : 0)
  }, [merge.segments])
  const hunkDiffs = useMemo(() => {
    const map: Record<number, { oldSegments: MobileDiffSegment[]; newSegments: MobileDiffSegment[] }> = {}
    for (const hunk of merge.hunks) {
      const diff = diffProse(hunk.originalLines.join('\n'), hunk.modifiedLines.join('\n'))
      const flat = diff.paragraphs.flat()
      map[hunk.index] = {
        oldSegments: flat
          .filter(segment => segment.kind !== 'added')
          .map(segment => ({ text: segment.text, kind: segment.kind === 'removed' ? 'del' as const : 'plain' as const })),
        newSegments: flat
          .filter(segment => segment.kind !== 'removed')
          .map(segment => ({ text: segment.text, kind: segment.kind === 'added' ? 'add' as const : 'plain' as const })),
      }
    }
    return map
  }, [merge.hunks])

  const complete = async () => {
    setBusy(true)
    try {
      await onComplete(merge.mergedText())
    } finally {
      setBusy(false)
    }
  }

  if (mobile) {
    const total = merge.hunks.length
    const locked = busy || Boolean(data.staleReason)
    return (
      <section className="stage-ch-merge pk-mr-merge" aria-label={text('修稿合并', 'Revision merge', '改稿のマージ')}>
        {data.staleReason && <Notice tone="warn" title={text('这份修稿不能合并', 'This revision cannot be merged', 'この改稿はマージできません。')}>{data.staleReason}</Notice>}
        <div className="pk-mr-merge-summary">
          <div className="stage-ch-merge-legend pk-mr-merge-legend">
            <span><i className="stage-ch-swatch" data-kind="original" />{text(`原稿 · ${versionLabel}`, `Original · ${versionLabel}`, `元の原稿 · ${versionLabel}`)}</span>
            <span><i className="stage-ch-swatch" data-kind="revised" />{text('修稿', 'Revision', '改稿')}</span>
            <span className="pk-mr-legend-item"><i className="pk-me-diff-dot pk-me-diff-dot--del" aria-hidden="true" />{text('删除', 'Removed', '削除')}</span>
            <span className="pk-mr-legend-item"><i className="pk-me-diff-dot pk-me-diff-dot--add" aria-hidden="true" />{text('新增', 'Added', '追加')}</span>
          </div>
          <p className="pk-mr-merge-count" role="status">
            {text(
              `${merge.hunks.length} 处改动：已选 ${revisedCount} 处用修稿，${editedCount} 处手动编辑`,
              `${merge.hunks.length} ${pluralEn(merge.hunks.length, 'change')}: ${revisedCount} from the revision, ${editedCount} edited by hand`,
              `変更${merge.hunks.length}か所のうち、${revisedCount}か所は改稿を選択、${editedCount}か所は手動で編集`,
            )}
          </p>
          <div className="pk-mr-merge-batch">
            <Button variant="secondary" disabled={locked} onClick={() => merge.chooseAll('original')}>{text('全部用原稿', 'Use all original', 'すべて元の原稿を使う')}</Button>
            <Button variant="secondary" disabled={locked} onClick={() => merge.chooseAll('revised')}>{text('全部用修稿', 'Use all revision', 'すべて改稿を使う')}</Button>
          </div>
        </div>
        <div className="stage-ch-hunks pk-mr-merge-list">
          {merge.segments.map((segment, index) => {
            if (segment.type === 'same') {
              if (!paragraphs[index]) return null
              return <div key={index} className="stage-ch-same pk-mr-merge-same">{text(`第 ${paragraphs[index]} 段未改动`, `Paragraph ${paragraphs[index]} unchanged`, `第${paragraphs[index]}段落は変更なし`)}</div>
            }
            const hunk = segment.hunk!
            const paragraph = paragraphs[index]
            const pick = pickOf(hunk.index)
            const name = text(`第 ${paragraph} 段`, `Paragraph ${paragraph}`, `第${paragraph}段落`)
            const diff = hunkDiffs[hunk.index] ?? { oldSegments: [], newSegments: [] }
            const oldText = hunk.originalLines.join('\n')
            const newText = hunk.modifiedLines.join('\n')
            const caption = !oldText
              ? text('修稿新增的段落', 'Added in the revision', '改稿で追加した段落')
              : !newText
                ? text('修稿删去了这一段', 'Removed in the revision', '改稿で削除した段落')
                : text(
                    `说明：原稿 ${Array.from(oldText).length} 字 → 修稿 ${Array.from(newText).length} 字`,
                    `Note: original ${Array.from(oldText).length} chars → revised ${Array.from(newText).length} chars`,
                    `説明：原稿 ${Array.from(oldText).length}字 → 改稿 ${Array.from(newText).length}字`,
                  )
            const status = pick === 'revised' ? 'accepted' as const : pick === 'edit' ? 'edit' as const : 'kept' as const
            const view = views[hunk.index] ?? 'new'
            return (
              <div key={index} className="pk-mr-merge-item" data-pick={pick}>
                <MobileDiffCard
                  className="pk-mr-merge-card"
                  title={name}
                  quote={caption}
                  oldSegments={diff.oldSegments}
                  newSegments={diff.newSegments}
                  oldPlaceholder={text('（修稿新增的段落）', '(added in the revision)', '（改稿で追加した段落）')}
                  newPlaceholder={text('（修稿删去了这一段）', '(removed in the revision)', '（改稿で削除した段落）')}
                  view={view}
                  onChangeView={next => setViews(previous => ({ ...previous, [hunk.index]: next }))}
                  status={status}
                  showChoices
                  keepLabel={text('保留原文', 'Keep original', '原文を保持')}
                  acceptLabel={text('接受修稿', 'Accept revision', '修正稿を採用')}
                  onKeep={() => merge.choose(hunk.index, 'original')}
                  onAccept={() => merge.choose(hunk.index, 'revised')}
                  disabled={locked}
                />
                <div className="pk-mr-merge-item-foot">
                  <Button
                    variant="text"
                    size="sm"
                    aria-pressed={pick === 'edit'}
                    disabled={locked}
                    onClick={() => merge.choose(hunk.index, pick === 'edit' ? 'original' : 'edit')}
                  >
                    {pick === 'edit' ? text('取消手动编辑', 'Cancel manual edit', '手動編集を取消') : text('手动编辑', 'Edit manually', '手動で編集')}
                  </Button>
                </div>
                {pick === 'edit' && (
                  <textarea
                    className="pi-input stage-ch-textarea pk-mr-merge-edit"
                    aria-label={text(`${name}的合并文字`, `Merged text for ${name}`, `${name}のマージ後の本文`)}
                    rows={4}
                    readOnly={Boolean(data.staleReason)}
                    value={merge.segTexts[index] ?? ''}
                    onChange={event => merge.editSegment(index, event.target.value)}
                  />
                )}
              </div>
            )
          })}
        </div>
        {recheck && <p className="stage-ch-merge-note">
          {text(
            '合并后会自动复验这些意见是否已解决，结果写回审稿报告；没复验完时，报告里会出现「重试合并后复验」。',
            'After the merge, a recheck checks whether these notes were resolved and writes the result to the review report. If it does not finish, the report offers “Retry post-merge recheck”.',
            'マージ後は指摘が解決したかを自動で再検証し、レビューレポートに記録します。再検証が完了していない場合は、レポートに「マージ後の再検証を再試行」が表示されます。',
          )}
        </p>}
        <div className="pk-mr-merge-bar">
          <Button variant="text" size="sm" className="pk-mr-merge-later" disabled={busy} onClick={onLater}>
            {text('稍后再合并', 'Merge later', '後でマージ')}
          </Button>
          <Button variant="primary" disabled={busy || Boolean(data.staleReason)} onClick={() => void complete()}>
            <Check size={15} aria-hidden />{text(
              `完成修稿（采用 ${revisedCount} / ${total} 段）`,
              `Finish revision (${revisedCount} / ${total} accepted)`,
              `改稿を完了（${total}段落中${revisedCount}段落を採用）`,
            )}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section className="stage-ch-merge" aria-label={text('修稿合并', 'Revision merge', '改稿のマージ')}>
      <div className="stage-ch-actions stage-ch-actions-sticky">
        <Button variant="primary" disabled={busy || Boolean(data.staleReason)} onClick={() => void complete()}>
          <Check size={15} aria-hidden />{text('完成合并', 'Finish merge', 'マージを完了')}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => merge.chooseAll('original')}>{text('全部用原稿', 'Use all original', 'すべて元の原稿を使う')}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => merge.chooseAll('revised')}>{text('全部用修稿', 'Use all revision', 'すべて改稿を使う')}</Button>
        <Button variant="text" disabled={busy} onClick={onLater}>{text('稍后再合并', 'Merge later', '後でマージ')}</Button>
        <span className="stage-ch-hint" role="status">
          {text(
            `${merge.hunks.length} 处改动：已选 ${revisedCount} 处用修稿，${editedCount} 处手动编辑`,
            `${merge.hunks.length} ${pluralEn(merge.hunks.length, 'change')}: ${revisedCount} from the revision, ${editedCount} edited by hand`,
            `変更${merge.hunks.length}か所のうち、${revisedCount}か所は改稿を選択、${editedCount}か所は手動で編集`,
          )}
        </span>
      </div>
      {data.staleReason && <Notice tone="warn" title={text('这份修稿不能合并', 'This revision cannot be merged', 'この改稿はマージできません。')}>{data.staleReason}</Notice>}
      <div className="stage-ch-merge-legend">
        <span><i className="stage-ch-swatch" data-kind="original" />{text(`原稿 · ${versionLabel}`, `Original · ${versionLabel}`, `元の原稿 · ${versionLabel}`)}</span>
        <span><i className="stage-ch-swatch" data-kind="revised" />{text('修稿', 'Revision', '改稿')}</span>
      </div>
      <div className="stage-ch-hunks">
        {merge.segments.map((segment, index) => {
          if (segment.type === 'same') {
            if (!paragraphs[index]) return null
            return <div key={index} className="stage-ch-same">{text(`第 ${paragraphs[index]} 段未改动`, `Paragraph ${paragraphs[index]} unchanged`, `第${paragraphs[index]}段落は変更なし`)}</div>
          }
          const hunk = segment.hunk!
          const paragraph = paragraphs[index]
          const pick = pickOf(hunk.index)
          const name = text(`第 ${paragraph} 段`, `Paragraph ${paragraph}`, `第${paragraph}段落`)
          return (
            <section key={index} className="stage-ch-hunk" data-pick={pick} aria-label={name}>
              <div className="stage-ch-hunk-head">
                <b>{name}</b>
                <SegmentedControl
                  label={text(`${name}用哪一版`, `Which version for ${name}`, `${name}で使うバージョン`)}
                  value={pick}
                  onChange={next => merge.choose(hunk.index, next)}
                  options={[
                    { value: 'original', label: text('用原稿', 'Original', '元の原稿を使う') },
                    { value: 'revised', label: text('用修稿', 'Revision', '改稿を使う') },
                    { value: 'edit', label: text('手动编辑', 'Edit', '手動で編集') },
                  ]}
                />
              </div>
              <div className="stage-ch-hunk-cols">
                <div className="stage-ch-hunk-col" data-kind="original" data-chosen={pick === 'original'}>
                  {hunk.originalLines.join('\n') || text('（修稿新增的段落）', '(added in the revision)', '（改稿で追加した段落）')}
                </div>
                <div className="stage-ch-hunk-col" data-kind="revised" data-chosen={pick === 'revised'}>
                  {hunk.modifiedLines.join('\n') || text('（修稿删去了这一段）', '(removed in the revision)', '（改稿で削除した段落）')}
                </div>
              </div>
              {pick === 'edit' && (
                <textarea
                  className="pi-input stage-ch-textarea stage-ch-hunk-edit"
                  aria-label={text(`${name}的合并文字`, `Merged text for ${name}`, `${name}のマージ後の本文`)}
                  rows={4}
                  value={merge.segTexts[index] ?? ''}
                  onChange={event => merge.editSegment(index, event.target.value)}
                />
              )}
            </section>
          )
        })}
      </div>
      {recheck && <p className="stage-ch-merge-note">
        {text(
          '合并后会自动复验这些意见是否已解决，结果写回审稿报告；没复验完时，报告里会出现「重试合并后复验」。',
          'After the merge, a recheck checks whether these notes were resolved and writes the result to the review report. If it does not finish, the report offers “Retry post-merge recheck”.',
          'マージ後は指摘が解決したかを自動で再検証し、レビューレポートに記録します。再検証が完了していない場合は、レポートに「マージ後の再検証を再試行」が表示されます。',
        )}
      </p>}
    </section>
  )
}
