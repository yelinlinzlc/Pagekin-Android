import type { LocalizedText } from '../../../i18n/core'
import { pluralEn } from '../../../shared/plural-en'
const DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

const pad = (value: number) => String(value).padStart(2, '0')

export function shelfTime(iso: string, now: Date, text: LocalizedText): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS)
  if (days <= 0) return text(`今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`, `Today ${pad(date.getHours())}:${pad(date.getMinutes())}`, `今日 ${pad(date.getHours())}:${pad(date.getMinutes())}`)
  if (days === 1) return text('昨天', 'Yesterday', '昨日')
  if (days < 7) return text(`${days} 天前`, `${days} ${pluralEn(days, 'day')} ago`, `${days}日前`)
  const month = date.getMonth() + 1
  const day = date.getDate()
  const monthEn = date.toLocaleString('en-US', { month: 'short' })
  if (date.getFullYear() === now.getFullYear()) return text(`${month} 月 ${day} 日`, `${monthEn} ${day}`, `${month}月${day}日`)
  return text(`${date.getFullYear()} 年 ${month} 月 ${day} 日`, `${monthEn} ${day}, ${date.getFullYear()}`, `${date.getFullYear()}年${month}月${day}日`)
}

/** 书房首页问候语：白天「今天写哪一部？」，晚间 18:00–05:00「今晚写哪一部？」（09 B-01）。 */
export function shelfHeading(now: Date, text: LocalizedText): string {
  const hour = now.getHours()
  return hour >= 18 || hour < 5 ? text('今晚写哪一部？', 'What are we writing tonight?', '今夜はどの作品を書きますか？') : text('今天写哪一部？', 'What are we writing today?', '今日はどの作品を書きますか？')
}

const ZH_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const JA_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const

/** 移动书房眉标日期：「12 月 18 日 · 星期五」/「Friday · 12/18」/「12月18日（金）」。 */
export function shelfDateLine(now: Date, text: LocalizedText): string {
  const month = now.getMonth() + 1
  const day = now.getDate()
  const weekday = now.getDay()
  return text(
    `${month} 月 ${day} 日 · 星期${ZH_WEEKDAYS[weekday]}`,
    `${EN_WEEKDAYS[weekday]} · ${month}/${day}`,
    `${month}月${day}日（${JA_WEEKDAYS[weekday]}）`,
  )
}

export const COVER_TONES = ['navy', 'sand', 'sage', 'umber', 'paper'] as const
export type CoverTone = typeof COVER_TONES[number]

export function coverTone(name: string): CoverTone {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return COVER_TONES[hash % COVER_TONES.length]
}
