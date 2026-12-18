import type { LocalizedText } from '../../i18n/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Archive, BarChart3, BookOpen, Download, FileInput, FolderOpen, Home, Plus, Settings, Trash2, TriangleAlert, type LucideIcon } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useLayoutStore } from '../../stores/layout-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { displayedErrorMessage } from '../../i18n/app-errors'
import { DangerConfirm } from '../ui/DangerConfirm'
import { toast } from '../ui/Toast'
import { useEditorStore } from '../../stores/editor-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { useStageStore } from '../../stores/navigation/stage-store'
import { openBuiltinEditor } from '../../stores/open-builtin-editor'
import { useWorkflowStore, type WorkflowRun } from '../../stores/workflow-store'
import { chapterLabel } from '../../shared/chapter-label'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { APP_BRAND } from '../../shared/brand'
import type { Theme } from '../../stores/theme-store'
import type { ProjectData } from '../../shared/ipc-channels'
import ClearProjectDataDialog from '../dialogs/ClearProjectDataDialog'
import { leaveSettings, leaveSettingsThen, openProjectFolder } from '../settings/unsaved-settings'
import { MobileBottomNav, MobileStageRail, MobileTopBar, type MobileRootTab, type MobileRunBadge, type MobileTopBarProps } from '../mobile/MobileStageNav'
import { MobileResourceSheet, type MobileResourceActions } from '../mobile/MobileResourceSheet'
import { MobileRootRun } from '../mobile/MobileRootRun'
import { MobileWorkMenuSheet, type MobileWorkMenuGroup, type MobileWorkMenuRow } from '../mobile/MobileWorkMenuSheet'
import { MobileWritingStatsSheet } from '../mobile/MobileWritingStatsSheet'
import { pluralEn } from '../../shared/plural-en'
import { useIsMobileContainer, useIsMobileViewport } from '../mobile/useIsMobileViewport'
import type { MenuGroupSpec } from '../ui/Menu'
import NewWorkDialog from './library/NewWorkDialog'
import { SETTINGS_PAGES } from './settings/settings-pages'
import { preloadStagePages } from './stage-pages'
import StagePalette from './StagePalette'
import { paletteItem, type PaletteItem } from './palette-filter'
import StageSpine from './StageSpine'
import StageTopBar from './StageTopBar'
import StageWorkspace from './StageWorkspace'
import { shelfTime } from './library/shelf-format'
import { proseFindLabel } from './chapter/prose-find-label'
import TrashDialog from './trash/TrashDialog'
import { useChapterTrash } from './trash/use-chapter-trash'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT, RESOURCE_NAMES, STAGE_NAMES, stageTabName } from './stage-text'
import { refreshStageWork, useLandingPage, useStageView, useStageWorkRefresh, type StageView } from './use-stage-work'
import { commandLabel } from './shortcut-keys'
import { useStageShortcuts } from './use-stage-shortcuts'

const EMPTY_RUNS: readonly WorkflowRun[] = []
const backToLibrary = () => leaveSettingsThen(() => useLayoutStore.getState().setSidebarView('home'))
const newBook = () => leaveSettingsThen(() => useLayoutStore.getState().openNewProject())
const importNovel = () => leaveSettingsThen(() => useLayoutStore.getState().openImportNovel())

function crumbsFor(view: StageView, library: boolean, activeName: string | undefined, text: LocalizedText): string[] {
  if (library) return []
  const location = view.location
  if (!location) return []
  if (location.kind === 'resource') return [text('作品资料', 'Reference', '作品の資料'), text(...RESOURCE_NAMES[location.page])]
  const stage = text(...STAGE_NAMES[location.stage])
  if (location.stage === 'manuscript' && location.chapter !== undefined) return [stage, chapterLabel(location.chapter, text)]
  if (location.stage === 'architecture' && activeName && activeName !== stage) return [stage, activeName]
  return [stage]
}

function openedWork(project: Pick<ProjectData, 'id' | 'sessionLease'> | null): string | null {
  return project ? `${project.id}:${project.sessionLease ?? ''}` : null
}

export default function StageShell({ theme }: { theme: Theme }) {
  const text = useLocaleStore(s => s.text)
  const hasProject = useProjectStore(s => Boolean(s.currentProject))
  const recentProjects = useProjectStore(s => s.recentProjects)
  const home = useLayoutStore(s => s.sidebarView === 'home')
  const library = !hasProject || home
  const focus = useStageStore(s => s.focus) && !library
  const palette = useStageStore(s => s.palette)
  const activeName = useEditorStore(s => {
    const tab = s.tabs.find(candidate => candidate.id === s.activeTabId)
    return tab ? stageTabName(tab, text) : undefined
  })
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const work = useProjectStore(s => openedWork(s.currentProject))
  const [clearFor, setClearFor] = useState<string | null>(null)
  const [deleteProjectFor, setDeleteProjectFor] = useState<{ name: string; path: string } | null>(null)
  const [trashFor, setTrashFor] = useState<string | null>(null)
  const [resourceOpen, setResourceOpen] = useState(false)
  const [workMenuOpen, setWorkMenuOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const openMobileStats = useCallback(() => {
    setWorkMenuOpen(false)
    setResourceOpen(false)
    setStatsOpen(true)
  }, [])
  if (library && trashFor !== null) setTrashFor(null)
  const view = useStageView()
  const trash = useChapterTrash()
  // 移动壳 = 视口 ≤820px 且 StageShell 容器宽 ≤820px（容器尚未测量时按视口；真实设备上二者相等）
  const viewportIsMobile = useIsMobileViewport()
  const containerIsMobile = useIsMobileContainer(root)
  const isMobile = viewportIsMobile && containerIsMobile !== false
  // 桌面宽度下选择器返回稳定常量，不因运行进度/改名多触发 StageShell 重渲染（桌面行为零变化）
  const projectPath = useProjectStore(s => isMobile ? s.currentProject?.path : undefined)
  const projectName = useProjectStore(s => isMobile ? s.currentProject?.name : undefined)
  const projectGenre = useProjectStore(s => isMobile ? s.currentProject?.novelConfig.genre : undefined)
  const projectTotalChapters = useProjectStore(s => isMobile ? s.currentProject?.novelConfig.totalChapters : undefined)
  const projectUpdatedAt = useProjectStore(s => isMobile ? s.currentProject?.updatedAt : undefined)
  const activeRuns = useWorkflowStore(s => isMobile ? s.activeRuns : EMPTY_RUNS)

  useStageWorkRefresh()
  useLandingPage(view)
  useStageShortcuts({ library, focus })

  useEffect(() => {
    if (library && useStageStore.getState().focus) useStageStore.setState({ focus: false })
  }, [library])

  useEffect(() => {
    const handle = requestIdleCallback(preloadStagePages, { timeout: 2000 })
    return () => cancelIdleCallback(handle)
  }, [])

  const settingsOpen = useLayoutStore(s => s.settingsOpen)
  const settingsSection = useLayoutStore(s => s.settingsSection)
  // 移动根壳「运行」根页：无当前作品、离开书房根页（sidebarView=project）且 sheet 为运行时，全屏复用 RunSheet。
  // 桌面/工作区（有作品）返回 null，走原有 StageWorkspace 分支。
  const rootRunSheet = useStageStore(s => (
    isMobile && !hasProject && !home && !settingsOpen && s.sheet?.kind === 'run' ? s.sheet : null
  ))
  const proseFind = useStageStore(s => s.proseFind)
  const toggleFocus = useCallback(() => useStageStore.setState(state => ({ focus: !state.focus, palette: null })), [])

  const workMenu = useMemo<MenuGroupSpec[]>(() => [
    { id: 'work', items: [
      { id: 'library', label: text('回到书房', 'Back to library', '本棚に戻る'), onSelect: backToLibrary },
      { id: 'open', label: text('打开其他作品…', 'Open another book…', '他の作品を開く…'), onSelect: openProjectFolder },
      { id: 'new', label: text('新建作品…', 'New book…', '作品を新規作成…'), onSelect: newBook },
    ] },
    { id: 'files', items: [
      { id: 'export', label: text('导出…', 'Export…', '書き出し…'), onSelect: () => useLayoutStore.getState().openExport() },
      { id: 'backup', label: text('项目备份', 'Project backup', 'プロジェクトのバックアップ'), onSelect: () => navigate({ kind: 'settings', section: 'backup' }) },
      { id: 'import', label: text('小说拆解与仿写…', 'Novel breakdown & imitation…', '小説の分析と模倣…'), onSelect: importNovel },
    ] },
    { id: 'danger', tone: 'danger', items: [
      { id: 'clear', label: text('清除生成内容…', 'Clear generated content…', '生成内容を消去…'), onSelect: () => setClearFor(openedWork(useProjectStore.getState().currentProject)) },
    ] },
  ], [text])

  // H-06 移动端作品菜单底部抽屉：按现有 workMenu 分组/动作映射，追加移动端写作统计与设置入口（桌面 workMenu 不变）
  const mobileWorkMenuGroups = useMemo<MobileWorkMenuGroup[]>(() => {
    const icons: Record<string, LucideIcon> = {
      library: Home,
      open: FolderOpen,
      new: Plus,
      export: Download,
      backup: Archive,
      import: FileInput,
      clear: TriangleAlert,
    }
    const summaries: Record<string, string> = {
      library: text('关闭工作区，回到书架', 'Close the workspace and return to the shelf', 'ワークスペースを閉じて本棚に戻る'),
      open: text('选择作品文件夹打开', 'Choose a book folder to open', '作品フォルダーを選んで開く'),
      new: text('从设定开始新建一部作品', 'Start a new book from setup', '作品設定から新規作成'),
      export: text('Markdown / TXT / 项目导出', 'Markdown / TXT / project export', 'Markdown / TXT / プロジェクト書き出し'),
      backup: text('设置 → 项目备份与 WebDAV', 'Settings → project backup & WebDAV', '設定 → プロジェクトのバックアップと WebDAV'),
      import: text('拆解小说或导入旧项目副本', 'Break down a novel or import an old project copy', '小説の分析または旧プロジェクトの取り込み'),
      clear: text('清除前需确认，不影响作者手稿', 'Confirmation required; your own manuscript is kept', '実行前に確認。作者の原稿は残ります'),
    }
    const groupLabels: Record<string, string> = {
      work: text('作品', 'Book', '作品'),
      files: text('写作与数据', 'Writing & data', '執筆とデータ'),
      danger: text('危险操作', 'Danger zone', '危険な操作'),
    }
    const statsRow: MobileWorkMenuRow = {
      id: 'stats',
      label: text('写作统计', 'Writing stats', '執筆統計'),
      Icon: BarChart3,
      onSelect: openMobileStats,
    }
    const settingsRow: MobileWorkMenuRow = {
      id: 'settings',
      label: text('设置', 'Settings', '設定'),
      summary: text('模型、外观与写作设置', 'Models, appearance and writing settings', 'モデル・外観・執筆の設定'),
      Icon: Settings,
      onSelect: () => navigate({ kind: 'settings', section: 'llm' }),
    }
    // D3-4o / LIB-04：移动作品菜单危险分组增加「删除作品…」，复用桌面 DangerConfirm 确认与 deleteProject（仅移动端；桌面 workMenu 不变）
    const deleteRow: MobileWorkMenuRow = {
      id: 'delete',
      label: text('删除作品…', 'Delete book…', '作品を削除…'),
      summary: text('删除作品目录，不可恢复', 'Deletes the book folder; cannot be undone', '作品フォルダーごと削除。元に戻せません'),
      Icon: Trash2,
      tone: 'danger',
      onSelect: () => {
        const project = useProjectStore.getState().currentProject
        if (project) setDeleteProjectFor({ name: project.name, path: project.path })
      },
    }
    return workMenu.map(group => {
      const items: MobileWorkMenuRow[] = group.items.map(item => ({
        id: item.id,
        label: item.label,
        summary: summaries[item.id],
        Icon: icons[item.id] ?? BookOpen,
        disabled: item.disabled,
        onSelect: item.onSelect,
      }))
      if (group.id === 'files') items.unshift(statsRow)
      if (group.id === 'work') items.push(settingsRow)
      if (group.id === 'danger') items.push(deleteRow)
      return { id: group.id, label: groupLabels[group.id], tone: group.tone, items }
    })
  }, [workMenu, text, openMobileStats])

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const go = view.stages.map(status => paletteItem('stage', {
      id: `stage-${status.stage}`, label: text(...STAGE_NAMES[status.stage]),
      run: () => navigate({ kind: 'stage', stage: status.stage }),
    }))
    const chapters = view.chapters.map(row => paletteItem('chapter', {
      id: `chapter-${row.number}`, chapter: row.number,
      label: row.title ? `${chapterLabel(row.number, text)} · ${row.title}` : chapterLabel(row.number, text),
      meta: text(...(row.running ? CHAPTER_RUNNING_TEXT : CHAPTER_PHASE_TEXT[row.phase])),
      run: () => navigate({ kind: 'chapter', chapterNumber: row.number }),
    }))
    const references = hasProject && !library ? [
      ...(Object.keys(RESOURCE_NAMES) as (keyof typeof RESOURCE_NAMES)[]).map(page => paletteItem('reference', {
        id: `resource-${page}`, label: text(...RESOURCE_NAMES[page]),
        run: () => navigate({ kind: 'resource', page }),
      })),
      paletteItem('reference', { id: 'characters', label: text('角色名单', 'Cast', '登場人物一覧'), keywords: 'roster characters 角色',
        run: () => leaveSettingsThen(() => openBuiltinEditor('character-editor', text('角色名单', 'Cast', '登場人物一覧'), 'character')) }),
    ] : []
    const books = recentProjects.map(project => paletteItem('action', {
      id: `book-${project.path}`, label: text(`打开《${project.name}》`, `Open “${project.name}”`, `『${project.name}』を開く`), keywords: project.name,
      run: () => leaveSettingsThen(() => void useProjectStore.getState().openProject(project.path)),
    }))
    const actions = [
      paletteItem('action', { id: 'new', label: text('新建作品', 'New book', '作品を新規作成'), run: newBook }),
      paletteItem('action', { id: 'open', label: text('打开作品', 'Open a book', '作品を開く'), run: openProjectFolder }),
      paletteItem('action', { id: 'import', label: text('小说拆解与仿写', 'Novel breakdown & imitation', '小説の分析と模倣'), run: importNovel }),
      ...(hasProject ? [
        paletteItem('action', { id: 'library', label: text('回到书房', 'Back to library', '本棚に戻る'), run: backToLibrary }),
        paletteItem('action', { id: 'run', label: text('运行侧页', 'Run sheet', '実行パネル'), keywords: 'AI 输出 任务 日志', run: () => navigate({ kind: 'run', facet: 'output' }) }),
        paletteItem('action', { id: 'export', label: text('导出', 'Export', '書き出し'), run: () => useLayoutStore.getState().openExport() }),
        paletteItem('action', { id: 'backup', label: text('项目备份', 'Project backup', 'プロジェクトのバックアップ'), run: () => navigate({ kind: 'settings', section: 'backup' }) }),
      ] : []),
      ...(proseFind && !library && !settingsOpen ? [paletteItem('action', {
        id: 'find', label: proseFindLabel(proseFind, text), meta: commandLabel('f'), keywords: '查找 替换 搜索 find replace search 検索 置換', takesFocus: true, run: proseFind.open,
      })] : []),
      ...(hasProject && !library ? [paletteItem('action', { id: 'focus', label: text('沉浸写作', 'Focus mode', '集中モード'), run: toggleFocus })] : []),
      paletteItem('action', { id: 'settings', label: text('设置', 'Settings', '設定'), run: () => navigate({ kind: 'settings', section: 'llm' }) }),
    ]
    return [...go, ...chapters, ...references, ...actions, ...(library ? books : [])]
  }, [view.stages, view.chapters, hasProject, library, text, toggleFocus, recentProjects, proseFind, settingsOpen])

  const settingsName = SETTINGS_PAGES.find(page => page.id === settingsSection)?.name
  const crumbs = settingsOpen && settingsName ? [text('设置', 'Settings', '設定'), text(...settingsName)] : crumbsFor(view, library, activeName, text)
  const focusChapter = view.location?.kind === 'stage' ? view.location.chapter : undefined
  const focusRow = view.chapters.find(row => row.number === focusChapter)
  const focusTitle = focusRow ? { chapter: focusRow.number, title: focusRow.title || chapterLabel(focusRow.number, text) } : { title: activeName ?? '' }

  /* ---------- D3-1 移动壳（仅 ≤820px 生效；桌面宽度走原有分支，输出不变） ---------- */
  const mobileActiveRuns = useMemo(() => (projectPath ? activeRuns.filter(run => sameProjectPathKey(run.projectPath, projectPath)
    && (run.status === 'running' || run.status === 'waiting' || run.status === 'cancelling')) : []), [activeRuns, projectPath])
  const mobileRunBadge = useMemo<MobileRunBadge>(() => ({
    count: activeRuns.filter(run => run.status === 'running' || run.status === 'waiting' || run.status === 'cancelling').length,
    paused: activeRuns.some(run => run.status === 'paused'),
    failed: activeRuns.some(run => run.status === 'failed'),
  }), [activeRuns])
  const brandTitle = text(APP_BRAND.zhName, APP_BRAND.enName, APP_BRAND.enName)
  const mobileTopBar: MobileTopBarProps = settingsOpen
    ? {
        title: text('设置', 'Settings', '設定'),
        subtitle: settingsName ? text(...settingsName) : undefined,
        onBack: () => leaveSettings(() => useLayoutStore.getState().closeSettings()),
        backLabel: library ? text('返回书房', 'Back to library', '本棚に戻る') : text('返回作品', 'Back to the book', '作品に戻る'),
      }
    : library
      ? { title: brandTitle, subtitle: text('书房', 'Library', '本棚') }
      : focus
        ? {
            title: focusTitle.title || brandTitle,
            subtitle: focusTitle.chapter !== undefined
              ? text(`第 ${focusTitle.chapter} 章 · 沉浸写作`, `Chapter ${focusTitle.chapter} · Focus mode`, `第${focusTitle.chapter}章 · 集中モード`)
              : text('沉浸写作', 'Focus mode', '集中モード'),
            onBack: toggleFocus,
            backLabel: text('退出沉浸写作', 'Exit focus mode', '集中モードを終了'),
          }
        : {
            title: projectName ?? brandTitle,
            subtitle: crumbs.join(' · ') || undefined,
            onBack: backToLibrary,
            backLabel: text('返回书房', 'Back to library', '本棚に戻る'),
            runLabel: mobileActiveRuns.length === 0
              ? undefined
              : mobileActiveRuns.length === 1
                ? mobileActiveRuns[0].title
                : text(`${mobileActiveRuns.length} 项运行中`, `${mobileActiveRuns.length} running`, `${mobileActiveRuns.length}件実行中`),
            onRun: () => navigate({ kind: 'run', facet: 'output' }),
            // D3-3 / H-06：顶栏「资料」打开移动作品资料抽屉（8 项复用现有入口）
            onReference: () => setResourceOpen(true),
            // D3-4i / H-06：顶栏「更多」打开移动作品菜单底部抽屉（桌面 StageTopBar 仍走原 workMenu 弹出菜单）
            onMore: () => setWorkMenuOpen(true),
          }
  const mobileLibraryHome = isMobile && library && !settingsOpen && rootRunSheet === null
  const mobileRailVisible = isMobile && !library && !settingsOpen && !focus
  const mobileManuscript = view.stages.find(status => status.stage === 'manuscript')
  const mobileStatsFinalized = mobileManuscript ? { finalized: mobileManuscript.finalized, total: mobileManuscript.total } : null
  const mobileWorkMenuTitle = projectName
    ? text(`《${projectName}》`, `“${projectName}”`, `『${projectName}』`)
    : text('作品菜单', 'Book menu', '作品メニュー')
  const mobileWorkMenuSubtitle = (() => {
    const parts: string[] = []
    if (projectGenre) parts.push(projectGenre)
    const chapters = mobileManuscript && mobileManuscript.total > 0
      ? mobileManuscript.total
      : projectTotalChapters && projectTotalChapters > 0
        ? projectTotalChapters
        : view.chapters.length
    if (chapters > 0) parts.push(text(`${chapters} 章`, `${chapters} ${pluralEn(chapters, 'chapter')}`, `${chapters}章`))
    if (mobileManuscript && (mobileManuscript.finalized > 0 || chapters > 0)) {
      parts.push(text(`正文 ${mobileManuscript.finalized}/${chapters} 定稿`, `Manuscript ${mobileManuscript.finalized}/${chapters} final`, `本文 ${mobileManuscript.finalized}/${chapters} 定稿`))
    }
    const updated = projectUpdatedAt ? shelfTime(projectUpdatedAt, new Date(), text) : ''
    if (updated) parts.push(text(`${updated} 更新`, `Updated ${updated}`, `${updated} 更新`))
    return parts.length > 0 ? parts.join(' · ') : text('作品菜单', 'Book menu', '作品メニュー')
  })()
  const mobileRootTab: MobileRootTab = settingsOpen ? 'settings' : rootRunSheet ? 'run' : 'library'
  const mobileBackToLibrary = () => leaveSettingsThen(() => {
    useStageStore.setState({ sheet: null })
    useLayoutStore.getState().setSidebarView('home')
  })
  const handleDeleteProject = async (project: { name: string; path: string }) => {
    try {
      const deleted = await useProjectStore.getState().deleteProject(project.path)
      if (!deleted) {
        toast.error(text('删除作品失败，请查看提示后重试。', 'Could not delete the book. Check the message and try again.', '作品を削除できませんでした。表示を確認して再試行してください。'))
        return
      }
      toast.success(text(`项目「${project.name}」已删除`, `Project “${project.name}” deleted`, `プロジェクト「${project.name}」を削除しました。`))
      const current = useProjectStore.getState().currentProject
      if (!current || sameProjectPathKey(current.path, project.path)) mobileBackToLibrary()
    } catch (error) {
      const reason = displayedErrorMessage(currentInterfaceLocale(), error)
      toast.error(text(`删除作品失败：${reason}`, `Could not delete the book: ${reason}`, `作品を削除できませんでした（${reason}）。`))
    }
  }
  const mobileOpenRun = () => {
    if (!hasProject && settingsOpen) leaveSettingsThen(() => navigate({ kind: 'run', facet: 'output' }))
    else navigate({ kind: 'run', facet: 'output' })
  }
  const resourceSheetVisible = resourceOpen && isMobile && !library && !settingsOpen && !focus
  if (resourceOpen && !resourceSheetVisible) setResourceOpen(false)
  const workMenuVisible = workMenuOpen && isMobile && !library && !settingsOpen && !focus
  if (workMenuOpen && !workMenuVisible) setWorkMenuOpen(false)
  const statsSheetVisible = statsOpen && isMobile && !settingsOpen && rootRunSheet === null && !focus
  if (statsOpen && !statsSheetVisible) setStatsOpen(false)
  const deleteTarget = deleteProjectFor && projectPath && sameProjectPathKey(deleteProjectFor.path, projectPath)
    ? deleteProjectFor
    : null
  const mobileResourceActions = useMemo<MobileResourceActions>(() => ({
    // 复用 StageShell 命令面板/流程脊已有的打开方式，不新造业务弹窗
    characters: () => leaveSettingsThen(() => openBuiltinEditor('character-editor', text('角色名单', 'Cast', '登場人物一覧'), 'character')),
    plot: () => navigate({ kind: 'resource', page: 'plot' }),
    knowledge: () => navigate({ kind: 'resource', page: 'knowledge' }),
    history: () => navigate({ kind: 'resource', page: 'history' }),
    trash: () => setTrashFor(work),
    'export-backup': () => useLayoutStore.getState().openExport(),
    skills: () => navigate({ kind: 'settings', section: 'skills' }),
    // D3-4i / G-07：移动端资料抽屉「写作统计」打开移动写作统计页（不再回书房）
    stats: openMobileStats,
  }), [text, work, openMobileStats])

  return (
    <div
      ref={setRoot}
      className="paper-ink stage-shell"
      data-theme={theme}
      data-shell-presentation="stage"
      data-focus={focus || undefined}
      data-library={library || undefined}
      data-library-home={mobileLibraryHome ? 'true' : undefined}
      data-mobile={isMobile || undefined}
    >
      {isMobile
        ? (rootRunSheet === null && <MobileTopBar {...mobileTopBar} railBelow={mobileRailVisible} />)
        : (
          <StageTopBar
            crumbs={crumbs}
            library={library}
            focus={focus}
            focusTitle={focusTitle}
            workMenu={workMenu}
            onToggleFocus={toggleFocus}
          />
        )}
      {mobileRailVisible && (
        <MobileStageRail
          stages={view.stages}
          location={view.location}
          onStage={stage => navigate({ kind: 'stage', stage })}
          generating={mobileActiveRuns.length > 0}
          generatingLabel={mobileActiveRuns.length > 0 ? text('生成中', 'Writing', '生成中') : undefined}
        />
      )}
      <div className="stage-frame">
        {!isMobile && !library && !focus && (
          <StageSpine
            stages={view.stages}
            chapters={view.chapters}
            location={view.location}
            settingsOpen={settingsOpen}
            onStage={stage => navigate({ kind: 'stage', stage })}
            onChapter={chapterNumber => navigate({ kind: 'chapter', chapterNumber })}
            onResource={page => navigate({ kind: 'resource', page })}
            onSettings={() => navigate({ kind: 'settings', section: 'llm' })}
            trashCount={trash ? trash.entries.length + trash.damaged.length : 0}
            onTrash={() => setTrashFor(work)}
          />
        )}
        {rootRunSheet
          ? <MobileRootRun sheet={rootRunSheet} />
          : <StageWorkspace library={library} focus={focus} onOpenStats={openMobileStats} />}
      </div>
      {isMobile && (library || settingsOpen) && (
        <MobileBottomNav
          active={mobileRootTab}
          runBadge={mobileRunBadge}
          onLibrary={mobileBackToLibrary}
          onRun={mobileOpenRun}
          onSettings={() => navigate({ kind: 'settings', section: 'llm' })}
        />
      )}
      {resourceSheetVisible && (
        <MobileResourceSheet
          open
          onClose={() => setResourceOpen(false)}
          projectName={projectName}
          actions={mobileResourceActions}
          trashCount={trash ? trash.entries.length + trash.damaged.length : null}
        />
      )}
      {workMenuVisible && (
        <MobileWorkMenuSheet
          open
          onClose={() => setWorkMenuOpen(false)}
          title={mobileWorkMenuTitle}
          subtitle={mobileWorkMenuSubtitle}
          groups={mobileWorkMenuGroups}
        />
      )}
      {statsSheetVisible && (
        <MobileWritingStatsSheet
          open
          onClose={() => setStatsOpen(false)}
          projectName={projectName}
          finalized={mobileStatsFinalized}
        />
      )}
      <StagePalette mode={palette} items={paletteItems} container={root} mobileShell={isMobile} onClose={() => useStageStore.setState({ palette: null })} />
      <ClearProjectDataDialog open={clearFor !== null && clearFor === work} onClose={() => setClearFor(null)} onCleared={() => refreshStageWork(text)} />
      <DangerConfirm
        open={deleteTarget !== null}
        onOpenChange={open => { if (!open) setDeleteProjectFor(null) }}
        title={text(`删除《${deleteTarget?.name ?? ''}》？`, `Delete “${deleteTarget?.name ?? ''}”?`, `『${deleteTarget?.name ?? ''}』を削除しますか？`)}
        consequence={text('作品文件夹会连同全部章节、设定、知识库和版本历史一起删除。', 'The book folder is deleted along with every chapter, setting, knowledge entry and version.', '作品フォルダーと、その中のすべての章、作品設定、ナレッジベース、バージョン履歴を削除します。')}
        recoverability={text('删除后无法恢复。只想让它从书架上消失，请用「从最近项目移除」，文件会留在原处。', 'This cannot be undone. To only hide it from the shelf, use “Remove from recent”; the files stay.', '削除すると復元できません。本棚から外すだけなら「最近のプロジェクトから削除…」を選ぶとファイルが残ります。')}
        typeToConfirm={{ expected: deleteTarget?.name ?? '', label: text('输入作品名确认', 'Type the book title to confirm', '作品名を入力して確認') }}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        confirmLabel={text('删除作品', 'Delete book', '作品を削除')}
        onConfirm={() => { if (deleteTarget) void handleDeleteProject(deleteTarget) }}
      />
      <NewWorkDialog />
      {!library && trash && <TrashDialog key={work} open={trashFor !== null && trashFor === work} onOpenChange={open => setTrashFor(open ? work : null)} trash={trash} />}
    </div>
  )
}
