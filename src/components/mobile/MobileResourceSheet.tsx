import { useMemo } from 'react'
import { Archive, BarChart3, GitBranch, History, Info, Library, Sparkles, Trash2, Users, type LucideIcon } from 'lucide-react'
import { useCharacterStore } from '../../stores/character-store'
import { shownDailyGoal, useDailyGoalStore } from '../../stores/daily-goal-store'
import { useDraftStore } from '../../stores/draft-store'
import { useLocaleStore } from '../../stores/locale-store'
import { MobileSheet } from './MobileSheet'

export type MobileResourceKey = 'characters' | 'plot' | 'knowledge' | 'history' | 'trash' | 'export-backup' | 'skills' | 'stats'

export type MobileResourceActions = Record<MobileResourceKey, () => void>

export interface MobileResourceSheetProps {
  open: boolean
  onClose: () => void
  projectName?: string
  /** 8 项点击动作：由 StageShell 注入现有入口（打开前会先关闭抽屉） */
  actions: MobileResourceActions
  /** 回收站数量；null = 尚未读取或读取失败（不显示 0） */
  trashCount?: number | null
}

/**
 * 作品资料抽屉（H-06 / 原型 SHEETS.hub，8 项 2 列网格）：
 * 角色名单 / 剧情与伏笔 / 知识库 / 版本历史 / 回收站 / 导出与备份 / 写作 Skills / 写作统计。
 * 摘要尽量取现有 store（角色数、草稿版本数、回收站数、每日目标）；其余项暂无全局 store，先给静态说明。
 */
export function MobileResourceSheet({ open, onClose, projectName, actions, trashCount }: MobileResourceSheetProps) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const characters = useCharacterStore(s => s.characters.length)
  const draftsByChapter = useDraftStore(s => s.draftsByChapter)
  const draftCount = useMemo(() => Object.values(draftsByChapter).reduce((sum, drafts) => sum + drafts.length, 0), [draftsByChapter])
  const dailyGoal = useDailyGoalStore(shownDailyGoal)
  const number = (value: number) => value.toLocaleString(locale)

  const items: ReadonlyArray<{ key: MobileResourceKey; title: string; summary: string; Icon: LucideIcon }> = [
    {
      key: 'characters',
      title: text('角色名单', 'Cast', '登場人物一覧'),
      summary: characters > 0
        ? text(`${number(characters)} 位角色`, `${number(characters)} characters`, `${number(characters)}人`)
        : text('角色卡与当前状态', 'Cards & current state', '人物カードと現在の状態'),
      Icon: Users,
    },
    {
      key: 'plot',
      title: text('剧情与伏笔', 'Plot & threads', 'プロットと伏線'),
      summary: text('主线、支线与伏笔', 'Threads & foreshadowing', '伏線とサブプロット'),
      Icon: GitBranch,
    },
    {
      key: 'knowledge',
      title: text('知识库', 'Knowledge base', 'ナレッジベース'),
      summary: text('资料、片段与检索', 'Documents & chunks', '資料と検索'),
      Icon: Library,
    },
    {
      key: 'history',
      title: text('版本历史', 'Version history', 'バージョン履歴'),
      summary: draftCount > 0
        ? text(`共 ${number(draftCount)} 稿`, `${number(draftCount)} drafts`, `全${number(draftCount)}稿`)
        : text('查看各章版本', 'Browse versions', '章ごとの版を見る'),
      Icon: History,
    },
    {
      key: 'trash',
      title: text('回收站', 'Trash', 'ゴミ箱'),
      summary: trashCount == null
        ? text('定稿章回收站', 'Finalized chapters', '定稿章のゴミ箱')
        : trashCount === 0
          ? text('空', 'Empty', '空')
          : text(`${number(trashCount)} 项`, `${number(trashCount)} items`, `${number(trashCount)}件`),
      Icon: Trash2,
    },
    {
      key: 'export-backup',
      title: text('导出与备份', 'Export & backup', '書き出しとバックアップ'),
      summary: text('Markdown / 归档 / WebDAV', 'Markdown / archive / WebDAV', 'Markdown / アーカイブ / WebDAV'),
      Icon: Archive,
    },
    {
      key: 'skills',
      title: text('写作 Skills', 'Writing skills', '執筆 Skill'),
      summary: text('写作风格与阶段绑定', 'Skills & stage bindings', 'Skill と工程バインド'),
      Icon: Sparkles,
    },
    {
      key: 'stats',
      title: text('写作统计', 'Writing stats', '執筆統計'),
      summary: dailyGoal > 0
        ? text(`每日目标 ${number(dailyGoal)} 字`, `Daily goal ${number(dailyGoal)} words`, `毎日の目標 ${number(dailyGoal)} 字`)
        : text('今日字数与每日目标', 'Today & daily goal', '今日の文字数と目標'),
      Icon: BarChart3,
    },
  ]

  const choose = (key: MobileResourceKey) => {
    onClose()
    actions[key]()
  }

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={text('作品资料', 'Reference', '作品の資料')}
      subtitle={projectName
        ? text(`《${projectName}》· 角色、线索、知识与数据都在这里`, `“${projectName}” · Characters, threads, knowledge and data`, `『${projectName}』· 登場人物、伏線、知識、データ`)
        : text('角色、线索、知识与数据都在这里', 'Characters, threads, knowledge and data', '登場人物、伏線、知識、データ')}
      bodyClassName="pk-m-hub-body"
    >
      <div className="pk-m-hub-grid">
        {items.map(({ key, title, summary, Icon }) => (
          <button
            key={key}
            type="button"
            className="pk-m-hub-item"
            data-resource={key}
            title={`${title} · ${summary}`}
            onClick={() => choose(key)}
          >
            <span className="pk-m-hub-ic" aria-hidden="true"><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></span>
            <span className="pk-m-hub-main">
              <b className="pk-m-hub-title">{title}</b>
              <small className="pk-m-hub-sub">{summary}</small>
            </span>
          </button>
        ))}
      </div>
      <p className="pk-m-hub-note">
        <Info size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{text(
          '桌面左侧的「作品资料」区在手机上收进这个抽屉；蓝图与正文里也会在上下文里直达线索和版本。',
          'The desktop reference column now lives in this sheet; blueprints and the manuscript also link to threads and versions in context.',
          'デスクトップ左側の「作品の資料」はこのシートにまとまりました。プロットと本文からも伏線と版へ直接移動できます。',
        )}</span>
      </p>
    </MobileSheet>
  )
}
