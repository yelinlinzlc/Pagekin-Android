import { useMemo, useState } from 'react'
import { FileInput, FolderOpen, Plus } from 'lucide-react'
import '../../../styles/mobile-library.css'
import { ipc } from '../../../services/ipc-client'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { deleteCurrentProject, removeRecentProject } from '../../project-delete-action'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { Menu, type MenuGroupSpec } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { InkDialog } from '../InkDialog'
import ModelMissingNotice from '../ModelMissingNotice'
import { LibraryUpdateCard } from '../StageUpdate'
import { useModelMissing } from '../use-model-missing'
import { useStageView } from '../use-stage-work'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT, STAGE_NAMES } from '../stage-text'
import { chapterLabel } from '../../../shared/chapter-label'
import MobileLibrary, { type MobileContinueCard, type MobileShelfMeta } from './MobileLibrary'
import { MobileWritingStatsSheet } from '../../mobile/MobileWritingStatsSheet'
import BookOverview from './BookOverview'
import ShelfBook from './ShelfBook'
import { shelfHeading, shelfTime } from './shelf-format'
import { barsFromOverview, barsFromStages, nextStep } from './shelf-progress'
import { useLibraryMobile } from './use-library-mobile'
import { useShelfOverview, type ShelfBook as Book } from './use-shelf-overview'
import { pluralEn } from '../../../shared/plural-en'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

async function openProjectFolder(): Promise<void> {
  const folder = await ipc.invoke('dialog:select-folder', 'project-open')
  if (folder) await useProjectStore.getState().openProject(folder)
}

function StartActions() {
  const text = useLocaleStore(s => s.text)
  const legacyImportBusy = useProjectStore(s => s.legacyImportBusy)
  return (
    <div className="stage-starts">
      <button type="button" className="stage-start" aria-label={text('新建作品', 'New book', '作品を新規作成')} onClick={() => useLayoutStore.getState().openNewProject()}>
        <span className="stage-start-icon"><Plus size={16} aria-hidden="true" /></span>
        <span className="stage-start-text"><b>{text('新建作品', 'New book', '作品を新規作成')}</b><span>{text('从设定开始', 'Start from setup', '作品設定から始める')}</span></span>
      </button>
      <button type="button" className="stage-start" aria-label={text('打开作品', 'Open a book', '作品を開く')} onClick={() => void openProjectFolder()}>
        <span className="stage-start-icon"><FolderOpen size={16} aria-hidden="true" /></span>
        <span className="stage-start-text"><b>{text('打开作品', 'Open a book', '作品を開く')}</b><span>{text('选择已有的作品文件夹', 'Choose an existing book folder', '既存の作品フォルダーを選択')}</span></span>
      </button>
      <Menu
        label={text('导入', 'Import', '取り込み')}
        trigger={{
          className: 'stage-start',
          content: (
            <>
              <span className="stage-start-icon"><FileInput size={16} aria-hidden="true" /></span>
              <span className="stage-start-text"><b>{text('导入', 'Import', '取り込み')}</b><span>{text('拆解一部小说，或旧项目', 'Break down a novel, or an old project', '小説を分析するか、旧プロジェクトを取り込む')}</span></span>
            </>
          ),
        }}
        groups={[{ id: 'import', items: [
          { id: 'novel', label: text('小说拆解与仿写…', 'Novel breakdown & imitation…', '小説の分析と模倣…'), onSelect: () => useLayoutStore.getState().openImportNovel() },
          { id: 'legacy', label: text('导入旧项目副本…', 'Import an old project copy…', '旧プロジェクトのコピーを取り込む…'), disabled: legacyImportBusy, onSelect: () => void useProjectStore.getState().importLegacyProject() },
        ] }]}
      />
    </div>
  )
}

function LegacyImportNotice() {
  const text = useLocaleStore(s => s.text)
  const notice = useProjectStore(s => s.legacyImportNotice)
  return notice ? <Notice tone="info" title={text('导入旧项目副本', 'Import an old project copy', '旧プロジェクトのコピーを取り込む')}>{notice}</Notice> : null
}

function EmptyLibrary({ modelMissing, rootRef }: { modelMissing: boolean; rootRef?: (node: HTMLDivElement | null) => void }) {
  const text = useLocaleStore(s => s.text)
  const legacyImportBusy = useProjectStore(s => s.legacyImportBusy)
  return (
    <div ref={rootRef} className="stage-library-empty">
      <p className="stage-eyebrow">{text('书房', 'Library', '本棚')}</p>
      <h1 className="stage-library-title">{text('书架还是空的', 'Your shelf is empty', '本棚はまだ空です')}</h1>
      <p className="stage-library-lede">{text('新建一部作品，从设定开始写。已经有作品文件夹的话，直接打开。', 'Start a new book from its setup, or open a book folder you already have.', '作品を新規作成し、作品設定から書き始めましょう。すでに作品フォルダーがあれば、そのまま開けます。')}</p>
      <Button variant="primary" size="lg" onClick={() => useLayoutStore.getState().openNewProject()}>{text('新建作品', 'New book', '作品を新規作成')}</Button>
      <div className="stage-library-alt">
        <Button variant="text" size="sm" onClick={() => void openProjectFolder()}>{text('打开作品', 'Open a book', '作品を開く')}</Button>
        <Button variant="text" size="sm" onClick={() => useLayoutStore.getState().openImportNovel()}>{text('小说拆解与仿写', 'Novel breakdown & imitation', '小説の分析と模倣')}</Button>
        <Button variant="text" size="sm" disabled={legacyImportBusy} onClick={() => void useProjectStore.getState().importLegacyProject()}>{text('导入旧项目副本', 'Import an old project copy', '旧プロジェクトのコピーを取り込む')}</Button>
      </div>
      <div className="stage-library-empty-notes">
        <LegacyImportNotice />
        {modelMissing && <ModelMissingNotice />}
        <LibraryUpdateCard />
      </div>
    </div>
  )
}

export default function StageLibrary({ onOpenStats }: { onOpenStats?: () => void } = {}) {
  const text = useLocaleStore(s => s.text)
  const draftUnits = useDraftUnits()
  const currentProject = useProjectStore(s => s.currentProject)
  const shelf = useShelfOverview()
  const view = useStageView()
  const modelMissing = useModelMissing('drafting')
  const now = useMemo(() => new Date(), [])
  const [removing, setRemoving] = useState<Book | null>(null)
  const [deleting, setDeleting] = useState<{ name: string; path: string } | null>(null)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const mobile = useLibraryMobile(root)

  const listed = useProjectStore(s => s.recentProjectsLoaded)
  const books = shelf.recentProjects
  const waiting = books.length === 0 && !currentProject
  const selectedBook = shelf.selectedId ? books.find(book => book.id === shelf.selectedId) ?? null : null
  // 预览别的书时以 selectedBook 作为概览抽屉开关；状态收敛回当前作品后复位
  if (overviewOpen && (!currentProject || selectedBook !== null)) setOverviewOpen(false)

  const config = currentProject?.novelConfig
  const manuscript = view.stages.find(status => status.stage === 'manuscript')
  const select = (book: Book) => {
    if (book.current) shelf.clearSelection()
    else if (book.id !== shelf.selectedId) book.onPreview()
  }
  const selectMobile = (book: Book) => {
    if (book.current) {
      shelf.clearSelection()
      setOverviewOpen(true)
      return
    }
    if (book.id !== shelf.selectedId) book.onPreview()
  }

  const bookMenu = (book: Book): MenuGroupSpec[] => [
    { id: 'book', items: [
      book.current
        ? { id: 'continue', label: text('回到作品', 'Back to the book', '作品に戻る'), onSelect: () => navigate({ kind: 'stage' }) }
        : { id: 'open', label: text('打开作品', 'Open book', '作品を開く'), onSelect: book.onOpen },
      { id: 'remove', label: text('从最近项目移除…', 'Remove from recent…', '最近のプロジェクトから削除…'), onSelect: () => setRemoving(book) },
    ] },
    { id: 'danger', tone: 'danger', items: [book.current && currentProject
      ? { id: 'delete', label: text('删除作品…', 'Delete book…', '作品を削除…'), onSelect: () => setDeleting({ name: currentProject.name, path: currentProject.path }) }
      : { id: 'delete', label: text('删除作品（先打开这部作品）', 'Delete book (open it first)', '作品を削除（先にこの作品を開いてください）'), disabled: true, onSelect: () => undefined }] },
  ]

  const metaParts = config ? [
    config.genre,
    config.totalChapters > 0 ? text(`${config.totalChapters} 章`, `${config.totalChapters} ${pluralEn(config.totalChapters, 'chapter')}`, `${config.totalChapters}章`) : '',
    config.wordsPerChapter > 0 ? text(`每章约 ${draftUnits.amount(config.wordsPerChapter)}`, `~${draftUnits.amount(config.wordsPerChapter)} each`, `1章あたり約${draftUnits.amount(config.wordsPerChapter)}`) : '',
  ].filter(Boolean) : []

  const currentOverview = !shelf.selectedId && shelf.overview.state === 'ready' ? shelf.overview : null
  const currentWords = currentOverview ? currentOverview.totalWords : null
  const next = currentProject && view.stages.length > 0 ? nextStep(view.stages, view.chapters, text) : null
  const currentPrimary = currentProject
    ? next
      ? { label: text(`继续写作 · ${next.label}`, `Continue · ${next.label}`, `執筆を続ける · ${next.label}`), onClick: () => navigate(next.intent) }
      : { label: text('继续写作', 'Continue writing', '執筆を続ける'), onClick: () => navigate({ kind: 'stage' }) }
    : null

  const progressLabel = (finalized: number, total: number): string | null => total > 0
    ? text(`${finalized}/${total} 定稿`, `${finalized}/${total} final`, `${finalized}/${total} 定稿`)
    : finalized > 0
      ? text(`${finalized} 章定稿`, `${finalized} final`, `${finalized}章を定稿済み`)
      : null

  const continueCard: MobileContinueCard | null = (() => {
    if (currentProject && currentPrimary) {
      if (next) {
        const intent = next.intent
        const row = intent.kind === 'chapter' ? view.chapters.find(candidate => candidate.number === intent.chapterNumber) ?? null : null
        const stageKey = intent.kind === 'chapter' ? 'manuscript' : intent.kind === 'stage' && intent.stage ? intent.stage : 'manuscript'
        const stageName = text(...STAGE_NAMES[stageKey])
        const chapterText = row ? chapterLabel(row.number, text) : ''
        const step = row ? (row.title ? `${chapterText} · ${row.title}` : chapterText) : next.label
        const status = row ? text(...(row.running ? CHAPTER_RUNNING_TEXT : CHAPTER_PHASE_TEXT[row.phase])) : undefined
        const statusTone: MobileContinueCard['statusTone'] = row ? (row.running ? 'warn' : row.phase === 'final' ? 'ok' : 'accent') : undefined
        const progress = manuscript && manuscript.stage === 'manuscript'
          ? manuscript.total > 0
            ? { ratio: manuscript.finalized / manuscript.total, label: progressLabel(manuscript.finalized, manuscript.total) ?? '' }
            : manuscript.finalized > 0
              ? { ratio: 1, label: progressLabel(manuscript.finalized, manuscript.total) ?? '' }
              : null
          : null
        return {
          name: currentProject.name,
          kicker: text(`继续写作 · ${stageName}`, `Continue · ${stageName}`, `執筆を続ける · ${stageName}`),
          step,
          status,
          statusTone,
          meta: [currentWords !== null ? draftUnits.amount(currentWords) : '', ...metaParts].filter(Boolean).join(' · '),
          progress,
          primary: currentPrimary,
          secondary: { label: text(...STAGE_NAMES.blueprint), onClick: () => navigate({ kind: 'stage', stage: 'blueprint' }) },
        }
      }
      return {
        name: currentProject.name,
        kicker: text('继续写作', 'Continue', '執筆を続ける'),
        step: metaParts.join(' · ') || text('打开上次的进度', 'Pick up where you left off', '前回の続きから'),
        meta: currentWords !== null ? draftUnits.amount(currentWords) : '',
        progress: null,
        primary: currentPrimary,
        secondary: null,
      }
    }
    const recent = books[0]
    if (!recent) return null
    return {
      name: recent.name,
      kicker: text('继续写作 · 最近作品', 'Continue · Recent', '執筆を続ける · 最近の作品'),
      step: text(
        `上次打开 · ${shelfTime(recent.updatedAt, now, text)}`,
        `Last opened · ${shelfTime(recent.updatedAt, now, text)}`,
        `前回開いた日時 · ${shelfTime(recent.updatedAt, now, text)}`,
      ),
      meta: '',
      progress: null,
      primary: { label: text('继续写作', 'Continue writing', '執筆を続ける'), onClick: recent.onOpen },
      secondary: { label: text('概览', 'Overview', '概要'), onClick: recent.onPreview },
    }
  })()

  const shelfMeta = (book: Book): MobileShelfMeta => {
    if (!book.current) return { caption: shelfTime(book.updatedAt, now, text) }
    const kicker = [config?.genre, text('正在写', 'Writing', '執筆中')].filter(Boolean).join(' · ')
    const figure = manuscript && manuscript.stage === 'manuscript'
      ? manuscript.total > 0 ? `${manuscript.finalized} / ${manuscript.total}` : String(manuscript.finalized)
      : undefined
    const progress = manuscript && manuscript.stage === 'manuscript'
      ? manuscript.total > 0 ? Math.min(1, manuscript.finalized / manuscript.total) : manuscript.finalized > 0 ? 1 : 0
      : undefined
    const detail = manuscript && manuscript.stage === 'manuscript' ? progressLabel(manuscript.finalized, manuscript.total) : null
    const caption = [detail, currentWords !== null ? draftUnits.amount(currentWords) : null].filter(Boolean).join(' · ')
      || text(`当前作品 · ${shelfTime(book.updatedAt, now, text)}`, `Open · ${shelfTime(book.updatedAt, now, text)}`, `現在の作品 · ${shelfTime(book.updatedAt, now, text)}`)
    return { kicker, figure, caption, progress }
  }

  const overviewFor = (close?: () => void) => {
    if (selectedBook) {
      return (
        <BookOverview
          mode="preview"
          name={selectedBook.name}
          meta={text(`上次打开 · ${shelfTime(selectedBook.updatedAt, now, text)}`, `Last opened · ${shelfTime(selectedBook.updatedAt, now, text)}`, `前回開いた日時 · ${shelfTime(selectedBook.updatedAt, now, text)}`)}
          overview={shelf.overview}
          bars={shelf.overview.state === 'ready' ? barsFromOverview(shelf.overview, text) : null}
          primary={{ label: text(`打开《${selectedBook.name}》`, `Open “${selectedBook.name}”`, `『${selectedBook.name}』を開く`), onClick: () => { close?.(); selectedBook.onOpen() } }}
          secondary={currentProject && (
            <Button variant="text" size="sm" className="stage-ov-back" onClick={() => { close?.(); shelf.clearSelection() }}>
              {text(`回到《${currentProject.name}》`, `Back to “${currentProject.name}”`, `『${currentProject.name}』に戻る`)}
            </Button>
          )}
        />
      )
    }
    if (currentProject && currentPrimary) {
      return (
        <BookOverview
          mode="current"
          name={currentProject.name}
          meta={metaParts.join(' · ')}
          overview={shelf.overview}
          bars={next ? barsFromStages(view.stages, text) : null}
          primary={{ label: currentPrimary.label, onClick: () => { close?.(); currentPrimary.onClick() } }}
        />
      )
    }
    return (
      <section className="stage-ov stage-ov--hint">
        <p className="stage-eyebrow">{text('概览', 'Overview', '概要')}</p>
        <h2 className="stage-ov-title">{text('选一本书，看看写到哪里了', 'Pick a book to see how far it has come', '作品を選んで進捗を見る')}</h2>
      </section>
    )
  }

  const dialogs = (
    <>
      <InkDialog
        open={removing !== null}
        onOpenChange={open => { if (!open) setRemoving(null) }}
        title={text(`从书架移除《${removing?.name ?? ''}》？`, `Remove “${removing?.name ?? ''}” from the shelf?`, `『${removing?.name ?? ''}』を本棚から外しますか？`)}
        description={text('只移除书架上的这条记录，作品文件夹留在原处。之后用「打开作品」选它的文件夹，就会回到书架上。', 'Only the shelf entry goes away; the book folder stays where it is. Open its folder again to bring it back.', '本棚の記録だけを削除し、作品フォルダーはそのまま残します。「作品を開く」でそのフォルダーを選ぶと本棚に戻ります。')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button variant="primary" onClick={() => {
              const book = removing
              setRemoving(null)
              if (book) void removeRecentProject(book)
            }}>{text('移除记录', 'Remove entry', '記録を削除')}</Button>
          </>
        )}
      />
      <DangerConfirm
        open={deleting !== null}
        onOpenChange={open => { if (!open) setDeleting(null) }}
        title={text(`删除《${deleting?.name ?? ''}》？`, `Delete “${deleting?.name ?? ''}”?`, `『${deleting?.name ?? ''}』を削除しますか？`)}
        consequence={text('作品文件夹会连同全部章节、设定、知识库和版本历史一起删除。', 'The book folder is deleted along with every chapter, setting, knowledge entry and version.', '作品フォルダーと、その中のすべての章、作品設定、ナレッジベース、バージョン履歴を削除します。')}
        recoverability={text('删除后无法恢复。只想让它从书架上消失，请用「从最近项目移除」，文件会留在原处。', 'This cannot be undone. To only hide it from the shelf, use “Remove from recent”; the files stay.', '削除すると復元できません。本棚から外すだけなら「最近のプロジェクトから削除…」を選ぶとファイルが残ります。')}
        typeToConfirm={{ expected: deleting?.name ?? '', label: text('输入作品名确认', 'Type the book title to confirm', '作品名を入力して確認') }}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        confirmLabel={text('删除作品', 'Delete book', '作品を削除')}
        onConfirm={() => { if (deleting) void deleteCurrentProject(deleting) }}
      />
    </>
  )

  /* ---------- D3-4c 移动书房（仅 ≤820px 移动壳/容器；桌面 ≥821px 走原分支，DOM 不变） ---------- */
  if (mobile) {
    const closeOverview = () => {
      setOverviewOpen(false)
      shelf.clearSelection()
    }
    const overviewSheetOpen = selectedBook !== null || (overviewOpen && currentProject !== null)
    const openStats = onOpenStats ?? (() => setStatsOpen(true))
    const finalized = manuscript && manuscript.stage === 'manuscript'
      ? { finalized: manuscript.finalized, total: manuscript.total }
      : null
    return (
      <div ref={setRoot} className={waiting && listed ? 'stage-lib pk-ml pk-ml--empty' : 'stage-lib pk-ml'}>
        <MobileLibrary
          now={now}
          empty={waiting && listed}
          loaded={listed}
          modelMissing={modelMissing}
          continueCard={waiting ? null : continueCard}
          books={waiting ? [] : books}
          shelfMeta={shelfMeta}
          selectedId={shelf.selectedId}
          bookMenu={bookMenu}
          onSelectBook={selectMobile}
          onOpenBook={book => (book.current ? navigate({ kind: 'stage' }) : book.onOpen())}
          overviewOpen={overviewSheetOpen}
          onCloseOverview={closeOverview}
          overviewContent={overviewFor(closeOverview)}
          onOpenStats={openStats}
        />
        {!onOpenStats && statsOpen && (
          <MobileWritingStatsSheet
            open
            onClose={() => setStatsOpen(false)}
            projectName={currentProject?.name}
            finalized={finalized}
          />
        )}
        {dialogs}
      </div>
    )
  }

  if (waiting && listed) return <EmptyLibrary modelMissing={modelMissing} rootRef={setRoot} />

  return (
    <div ref={setRoot} className="stage-lib">
      <section className="stage-lib-main">
        <header>
          <p className="stage-eyebrow">{text('书房', 'Library', '本棚')}</p>
          <h1 className="stage-library-title">{shelfHeading(now, text)}</h1>
        </header>
        <StartActions />
        <LegacyImportNotice />
        {!waiting && <section className="stage-shelf" aria-labelledby="stage-shelf-title">
          <div className="stage-shelf-head">
            <h2 id="stage-shelf-title" className="stage-shelf-title">{text('书架', 'Shelf', '本棚')}</h2>
            <span className="stage-shelf-hint">{text('点封面查看概览，不会打开作品', 'Select a cover to preview; nothing is opened', '表紙を選ぶと、作品を開かずに概要を確認できます。')}</span>
          </div>
          <ul className="stage-shelf-grid" aria-label={text('最近的作品', 'Recent books', '最近の作品')}>
            {books.map(book => (
              <ShelfBook
                key={book.id}
                book={book}
                selected={selectedBook ? book.id === selectedBook.id : book.current}
                kicker={book.current ? config?.genre || text('当前作品', 'Current', '現在の作品') : undefined}
                figure={book.current && manuscript?.stage === 'manuscript'
                  ? manuscript.total > 0 ? `${manuscript.finalized} / ${manuscript.total}` : String(manuscript.finalized)
                  : undefined}
                caption={book.current
                  ? text(`当前作品 · ${shelfTime(book.updatedAt, now, text)}`, `Open · ${shelfTime(book.updatedAt, now, text)}`, `現在の作品 · ${shelfTime(book.updatedAt, now, text)}`)
                  : shelfTime(book.updatedAt, now, text)}
                menu={bookMenu(book)}
                onSelect={() => select(book)}
                onOpen={() => (book.current ? navigate({ kind: 'stage' }) : book.onOpen())}
              />
            ))}
          </ul>
        </section>}
      </section>
      {!waiting && (
        <aside className="stage-lib-aside" aria-label={text('作品概览', 'Book overview', '作品の概要')}>
          {overviewFor()}
          {modelMissing && <ModelMissingNotice />}
          <LibraryUpdateCard />
        </aside>
      )}

      {dialogs}
    </div>
  )
}
