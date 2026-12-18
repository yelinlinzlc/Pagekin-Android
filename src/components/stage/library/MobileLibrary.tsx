import type { CSSProperties, ReactNode } from 'react'
import { ArrowRight, BarChart3, FileInput, Plus, Search, Settings, ShieldCheck } from 'lucide-react'
import { containsHan } from '../../../i18n/app-errors'
import { APP_BRAND } from '../../../shared/brand'
import { pluralEn } from '../../../shared/plural-en'
import { shownDailyGoal, useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { openProjectFolder } from '../../settings/unsaved-settings'
import { MobileSheet } from '../../mobile/MobileSheet'
import { Notice } from '../../ui/Notice'
import type { MenuGroupSpec } from '../../ui/Menu'
import ModelMissingNotice from '../ModelMissingNotice'
import { LibraryUpdateCard } from '../StageUpdate'
import { writingStatsHeadline, useWritingStats } from '../use-writing-stats'
import ShelfBook from './ShelfBook'
import { coverTone, shelfDateLine, shelfHeading } from './shelf-format'
import type { ShelfBook as Book } from './use-shelf-overview'

export interface MobileContinueCard {
  name: string
  kicker: string
  step: string
  status?: string
  statusTone?: 'accent' | 'ok' | 'warn'
  meta?: string
  progress: { ratio: number; label: string } | null
  primary: { label: string; onClick: () => void }
  secondary: { label: string; onClick: () => void } | null
}

export interface MobileShelfMeta {
  kicker?: string
  figure?: string
  caption: string
  progress?: number | null
}

interface MobileLibraryProps {
  now: Date
  empty: boolean
  loaded: boolean
  modelMissing: boolean
  continueCard: MobileContinueCard | null
  books: readonly Book[]
  shelfMeta: (book: Book) => MobileShelfMeta
  selectedId: string | null
  bookMenu: (book: Book) => MenuGroupSpec[]
  onSelectBook: (book: Book) => void
  onOpenBook: (book: Book) => void
  overviewOpen: boolean
  onCloseOverview: () => void
  overviewContent: ReactNode
  onOpenStats: () => void
}

function ContinueCard({ card }: { card: MobileContinueCard }) {
  const text = useLocaleStore(s => s.text)
  return (
    <section
      className="pk-ml-continue"
      aria-label={text(`继续写作《${card.name}》`, `Continue writing “${card.name}”`, `『${card.name}』の執筆を続ける`)}
    >
      <div className="pk-ml-continue-head">
        <span className="stage-book pk-ml-mini-cover" data-tone={coverTone(card.name)} aria-hidden="true">
          <span className="stage-book-cover">
            <span className="stage-book-title" data-script={containsHan(card.name) ? 'cjk' : 'latin'}>{card.name}</span>
          </span>
        </span>
        <div className="pk-ml-continue-main">
          <p className="pk-ml-continue-kicker">{card.kicker}</p>
          <h2 className="pk-ml-continue-title" title={card.name}>{card.name}</h2>
          <p className="pk-ml-continue-step">
            <span className="pk-ml-continue-step-text">{card.step}</span>
            {card.status && <span className="pk-ml-status" data-tone={card.statusTone ?? 'accent'}>{card.status}</span>}
          </p>
          {card.meta && <p className="pk-ml-continue-meta">{card.meta}</p>}
        </div>
      </div>
      {card.progress && (
        <div className="pk-ml-progress">
          <span className="pk-ml-progress-track" aria-hidden="true">
            <span className="pk-ml-progress-fill" style={{ '--ratio': Math.max(0, Math.min(1, card.progress.ratio)) } as CSSProperties} />
          </span>
          <span className="pk-ml-progress-label">{card.progress.label}</span>
        </div>
      )}
      <div className="pk-ml-continue-actions">
        <button
          type="button"
          className="pk-m-btn pk-m-btn--primary pk-ml-continue-primary"
          data-action="continue-writing"
          onClick={card.primary.onClick}
        >
          <span className="pk-ml-btn-label">{card.primary.label}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
        {card.secondary && (
          <button
            type="button"
            className="pk-m-btn pk-m-btn--ghost pk-ml-continue-secondary"
            data-action="continue-secondary"
            onClick={card.secondary.onClick}
          >
            {card.secondary.label}
          </button>
        )}
      </div>
    </section>
  )
}

function QuickActions({ onOpenStats }: { onOpenStats: () => void }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const dailyGoal = useDailyGoalStore(shownDailyGoal)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const writingLanguage = useProjectStore(s => s.currentProject?.novelConfig.writingLanguage)
  const { stats } = useWritingStats(projectPath)
  const statsSummary = writingStatsHeadline(stats, dailyGoal, writingLanguage, locale, text)
  return (
    <div className="pk-ml-quick" role="group" aria-label={text('快捷入口', 'Quick actions', 'クイック操作')}>
      <button
        type="button"
        className="pk-ml-quick-card"
        data-action="new-project"
        onClick={() => useLayoutStore.getState().openNewProject()}
      >
        <span className="pk-ml-quick-icon pk-ml-quick-icon--accent" aria-hidden="true"><Plus size={18} strokeWidth={2} /></span>
        <span className="pk-ml-quick-text">
          <b>{text('新建作品', 'New book', '作品を新規作成')}</b>
          <small>{text('从设定开始', 'From setup', '作品設定から')}</small>
        </span>
      </button>
      <button
        type="button"
        className="pk-ml-quick-card"
        data-action="import-novel"
        onClick={() => useLayoutStore.getState().openImportNovel()}
      >
        <span className="pk-ml-quick-icon pk-ml-quick-icon--accent" aria-hidden="true"><FileInput size={18} strokeWidth={1.9} /></span>
        <span className="pk-ml-quick-text">
          <b>{text('导入拆书', 'Import novel', '小説を取り込む')}</b>
          <small>{text('小说 / 原稿', 'Novel / draft', '小説 / 原稿')}</small>
        </span>
      </button>
      <button
        type="button"
        className="pk-ml-quick-card pk-ml-quick-card--stat"
        data-action="writing-stats"
        onClick={onOpenStats}
      >
        <span className="pk-ml-quick-icon" aria-hidden="true"><BarChart3 size={18} strokeWidth={1.8} /></span>
        <span className="pk-ml-quick-text">
          <b>{text('写作统计', 'Writing stats', '執筆統計')}</b>
          {/* 只读摘要来自真实 writing-stats:read；点击整卡打开移动写作统计页（G-07） */}
          <small className="pk-ml-quick-stat">{statsSummary}</small>
        </span>
      </button>
    </div>
  )
}

function LibraryNotes({ modelMissing, legacyNotice }: { modelMissing: boolean; legacyNotice: string }) {
  const text = useLocaleStore(s => s.text)
  return (
    <div className="pk-ml-notes">
      {legacyNotice && (
        <Notice tone="info" title={text('导入旧项目副本', 'Import an old project copy', '旧プロジェクトのコピーを取り込む')}>{legacyNotice}</Notice>
      )}
      {modelMissing && <ModelMissingNotice />}
      <LibraryUpdateCard />
      <p className="pk-ml-note">
        <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{text(
          '作品只保存在这台设备上；卸载或换机前，记得在「导出与备份」里打包带走。',
          'Books stay on this device. Before uninstalling or switching devices, pack a backup in Export & backup.',
          '作品はこの端末にのみ保存されます。アンインストールや機種変更の前に「書き出しとバックアップ」でまとめて持ち出してください。',
        )}</span>
      </p>
    </div>
  )
}

export default function MobileLibrary({
  now, empty, loaded, modelMissing, continueCard, books, shelfMeta, selectedId,
  bookMenu, onSelectBook, onOpenBook, overviewOpen, onCloseOverview, overviewContent, onOpenStats,
}: MobileLibraryProps) {
  const text = useLocaleStore(s => s.text)
  const legacyNotice = useProjectStore(s => s.legacyImportNotice)
  const legacyImportBusy = useProjectStore(s => s.legacyImportBusy)
  const brandTitle = text(APP_BRAND.zhName, APP_BRAND.enName, APP_BRAND.enName)
  const brandSub = text('Pagekin · 掌中书卷', 'Books in your palm', '掌中の書巻')
  const dateLine = shelfDateLine(now, text)
  const heading = shelfHeading(now, text)
  const emptyShelf = empty && loaded
  const showShelf = !emptyShelf && (books.length > 0 || loaded)

  return (
    <>
      <header className="pk-ml-top">
        <div className="pk-ml-brand">
          <span className="pk-ml-brand-mark" aria-hidden="true" />
          <span className="pk-ml-brand-text">
            <span className="pk-ml-brand-word">{brandTitle}</span>
            <span className="pk-ml-brand-sub">{brandSub}</span>
          </span>
        </div>
        <div className="pk-ml-top-actions">
          <button
            type="button"
            className="pk-m-iconbtn pk-ml-iconbtn"
            aria-label={text('搜索作品、章节、角色', 'Search books, chapters and characters', '作品・章・登場人物を検索')}
            onClick={() => useStageStore.setState({ palette: 'commands' })}
          >
            <Search size={21} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pk-m-iconbtn pk-ml-iconbtn"
            aria-label={text('设置', 'Settings', '設定')}
            onClick={() => navigate({ kind: 'settings', section: 'llm' })}
          >
            <Settings size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="pk-ml-body">
        <div className="pk-ml-greeting">
          <p className="pk-ml-date">{dateLine}</p>
          {!emptyShelf && <h1 className="pk-ml-greeting-title">{heading}</h1>}
        </div>

        {emptyShelf ? (
          <section className="pk-ml-empty-card" aria-labelledby="pk-ml-empty-title">
            <p className="pk-ml-eyebrow">{text('书房', 'Library', '本棚')}</p>
            <h1 id="pk-ml-empty-title" className="pk-ml-empty-title">{text('书架还是空的', 'Your shelf is empty', '本棚はまだ空です')}</h1>
            <p className="pk-ml-empty-lede">{text(
              '新建一部作品，从设定开始写。已经有作品文件夹的话，直接打开。',
              'Start a new book from its setup, or open a book folder you already have.',
              '作品を新規作成し、作品設定から書き始めましょう。すでに作品フォルダーがあれば、そのまま開けます。',
            )}</p>
            <button
              type="button"
              className="pk-m-btn pk-m-btn--primary pk-m-btn--lg pk-m-btn--block"
              onClick={() => useLayoutStore.getState().openNewProject()}
            >
              <Plus size={18} aria-hidden="true" />
              {text('新建作品', 'New book', '作品を新規作成')}
            </button>
            <div className="pk-ml-empty-alt">
              <button type="button" className="pk-m-btn pk-m-btn--ghost" onClick={() => useLayoutStore.getState().openImportNovel()}>
                {text('导入拆书', 'Import novel', '小説を取り込む')}
              </button>
              <button type="button" className="pk-m-btn pk-m-btn--ghost" onClick={() => navigate({ kind: 'settings', section: 'backup' })}>
                {text('从备份恢复', 'Restore from backup', 'バックアップから復元')}
              </button>
              <button type="button" className="pk-m-btn pk-m-btn--ghost" onClick={openProjectFolder}>
                {text('打开作品', 'Open a book', '作品を開く')}
              </button>
              <button
                type="button"
                className="pk-m-btn pk-m-btn--ghost"
                disabled={legacyImportBusy}
                onClick={() => void useProjectStore.getState().importLegacyProject()}
              >
                {text('导入旧项目副本', 'Import an old project copy', '旧プロジェクトのコピーを取り込む')}
              </button>
            </div>
            <div className="pk-ml-empty-notes">
              <LibraryNotes modelMissing={modelMissing} legacyNotice={legacyNotice} />
            </div>
          </section>
        ) : (
          <>
            {continueCard && <ContinueCard card={continueCard} />}
            <QuickActions onOpenStats={onOpenStats} />
            {legacyNotice && (
              <div className="pk-ml-inline-notice">
                <Notice tone="info" title={text('导入旧项目副本', 'Import an old project copy', '旧プロジェクトのコピーを取り込む')}>{legacyNotice}</Notice>
              </div>
            )}
            {showShelf ? (
              <section className="pk-ml-shelf" aria-labelledby="stage-shelf-title">
                <div className="pk-ml-shelf-head">
                  <h2 id="stage-shelf-title" className="pk-ml-shelf-title">{text('书架', 'Shelf', '本棚')}</h2>
                  <span className="pk-ml-shelf-hint">{text(
                    `共 ${books.length} 部作品 · 点封面看概览`,
                    `${books.length} ${pluralEn(books.length, 'book')} · Tap a cover to preview`,
                    `全${books.length}作品 · 表紙で概要`,
                  )}</span>
                </div>
                <ul className="stage-shelf-grid pk-ml-shelf-grid" aria-label={text('最近的作品', 'Recent books', '最近の作品')}>
                  {books.map(book => {
                    const meta = shelfMeta(book)
                    return (
                      <ShelfBook
                        key={book.id}
                        book={book}
                        selected={selectedId ? book.id === selectedId : book.current}
                        kicker={meta.kicker}
                        figure={meta.figure}
                        caption={meta.caption}
                        progress={meta.progress}
                        menu={bookMenu(book)}
                        onSelect={() => onSelectBook(book)}
                        onOpen={() => onOpenBook(book)}
                      />
                    )
                  })}
                  <li className="pk-ml-add-card">
                    <button
                      type="button"
                      className="pk-ml-add"
                      onClick={() => useLayoutStore.getState().openNewProject()}
                      aria-label={text('新建作品', 'New book', '作品を新規作成')}
                    >
                      <Plus size={26} strokeWidth={1.6} aria-hidden="true" />
                      <b>{text('新建作品', 'New book', '作品を新規作成')}</b>
                    </button>
                  </li>
                </ul>
              </section>
            ) : (
              <p className="pk-ml-loading" role="status">{text('正在读取书架…', 'Reading your shelf…', '本棚を読み込んでいます…')}</p>
            )}
            <LibraryNotes modelMissing={modelMissing} legacyNotice={legacyNotice} />
          </>
        )}
      </div>

      <MobileSheet
        open={overviewOpen && !emptyShelf}
        onClose={onCloseOverview}
        title={text('作品概览', 'Book overview', '作品の概要')}
        className="pk-ml-sheet"
        bodyClassName="pk-ml-sheet-body"
      >
        {overviewContent}
      </MobileSheet>
    </>
  )
}
