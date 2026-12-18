import type { LocalizedText } from '../../i18n/core'
import type { StageStatus } from '../../stores/navigation/stage-progress'

/**
 * 阶段摘要（紧凑口径，对应 08 规范 §2.2 与原型 StageRail）：
 * 设定 = 完成 / 还差 N 项；架构 = 已确认节数/4；蓝图 = 已规划/总章数；正文 = 定稿/总章数。
 * 口径与 StageSpine.stageMeta 一致，但在窄轨里改用短文案（未开始 / 4/4 / 12/12 章 / 2/12 定稿）。
 */
export function mobileStageSummary(status: StageStatus, text: LocalizedText): string {
  if (status.stage === 'setup') {
    return status.missing.length === 0
      ? text('完成', 'Done', '完了')
      : text(`还差 ${status.missing.length} 项`, `${status.missing.length} left`, `残り${status.missing.length}項目`)
  }
  if (status.progress.state === 'todo') return text('未开始', 'Not started', '未開始')
  switch (status.stage) {
    case 'architecture':
      return `${status.filled}/${status.total}`
    case 'blueprint':
      return status.total > 0 && status.planned < status.total
        ? text(`${status.planned}/${status.total} 章`, `${status.planned}/${status.total} ch`, `${status.planned}/${status.total}章`)
        : text(`${status.planned} 章`, `${status.planned} ch`, `${status.planned}章`)
    case 'manuscript':
      return status.total > 0
        ? text(`${status.finalized}/${status.total} 定稿`, `${status.finalized}/${status.total} final`, `${status.finalized}/${status.total} 定稿`)
        : text(`${status.finalized} 章定稿`, `${status.finalized} final`, `${status.finalized}章定稿`)
  }
}
