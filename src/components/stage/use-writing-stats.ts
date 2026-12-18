import { useCallback, useEffect, useRef, useState } from 'react'
import type { InterfaceLocale } from '../../i18n/types'
import type { LocalizedText } from '../../i18n/core'
import { ipc } from '../../services/ipc-client'
import { draftUnitName } from '../../shared/draft-units'
import { resolveWritingLanguage, type WritingLanguage } from '../../shared/writing-language'
import { localDay, parseWritingStatsSnapshot, type WritingDayRow, type WritingStatsSnapshot } from '../../shared/writing-stats'

export type WritingStatsState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; snapshot: WritingStatsSnapshot }

/**
 * 写作统计快照读取（与桌面 DailyGoal 同口径：writing-stats:read + writing-stats:changed + 每分钟跨日检查）。
 * 独立成共享 hook 供桌面 DailyGoal、移动书房快捷卡、移动作品菜单与移动写作统计页复用。
 */
export function useWritingStats(projectPath: string | undefined) {
  const [stats, setStats] = useState<WritingStatsState>({ status: 'loading' })
  const known = useRef(stats)
  const retryRef = useRef(() => {})

  useEffect(() => {
    let alive = true
    let latest = 0
    const set = (next: WritingStatsState) => {
      known.current = next
      setStats(next)
    }
    const show = (raw: unknown) => {
      const snapshot = parseWritingStatsSnapshot(raw)
      set(snapshot ? { status: 'ready', snapshot } : { status: 'failed' })
    }
    const read = () => {
      const mine = ++latest
      if (known.current.status === 'failed') set({ status: 'loading' })
      void ipc.invoke('writing-stats:read').then(
        next => { if (alive && mine === latest) show(next) },
        () => { if (alive && mine === latest) set({ status: 'failed' }) },
      )
    }
    retryRef.current = () => { if (known.current.status === 'failed') read() }
    read()
    const stop = ipc.on('writing-stats:changed', next => {
      latest += 1
      show(next)
    })
    const timer = setInterval(() => {
      const state = known.current
      if (state.status !== 'ready' || state.snapshot.today !== localDay(new Date())) read()
    }, 60_000)
    return () => {
      alive = false
      stop()
      clearInterval(timer)
    }
  }, [projectPath])

  const retryIfFailed = useCallback(() => retryRef.current(), [])
  return { stats, retryIfFailed }
}

export const totalOf = (row: WritingDayRow | undefined) => (row ? row.author + row.ai : 0)

/** 今日行：优先 snapshot.today，缺省退回 recent 末行（与 DailyGoal 的 recent.at(-1) 口径兼容）。 */
export function todayRow(snapshot: WritingStatsSnapshot): WritingDayRow | undefined {
  return snapshot.recent.find(row => row.day === snapshot.today) ?? snapshot.recent.at(-1)
}

/** 快捷卡 / 作品菜单行摘要：只读真实快照；加载/失败给可读占位，不显示 0。 */
export function writingStatsHeadline(
  stats: WritingStatsState,
  goal: number,
  writingLanguage: WritingLanguage | undefined,
  locale: InterfaceLocale,
  text: LocalizedText,
): string {
  if (stats.status === 'loading') return text('正在读取写作统计…', 'Loading writing stats…', '執筆統計を読み込んでいます…')
  if (stats.status === 'failed') return text('暂时读不到写作统计', 'Writing stats unavailable', '執筆統計を読み込めません')
  const total = totalOf(todayRow(stats.snapshot))
  const language = resolveWritingLanguage(writingLanguage)
  const unit = draftUnitName(language, locale, goal > 0 ? goal : total)
  const number = new Intl.NumberFormat(locale)
  return goal > 0
    ? text(
        `今日 ${number.format(total)} / ${number.format(goal)} ${unit}`,
        `Today ${number.format(total)} / ${number.format(goal)} ${unit}`,
        `今日 ${number.format(total)} / ${number.format(goal)} ${unit}`,
      )
    : text(
        `今日 ${number.format(total)} ${unit}`,
        `Today ${number.format(total)} ${unit}`,
        `今日 ${number.format(total)} ${unit}`,
      )
}
