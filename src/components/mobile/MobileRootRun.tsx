import { useLocaleStore } from '../../stores/locale-store'
import type { StageSheet } from '../../stores/navigation/stage-store'
import { ErrorBoundary } from '../ErrorBoundary'
import RunSheet from '../stage/run/RunSheet'

type RunSheetState = Extract<StageSheet, { kind: 'run' }>

/**
 * 移动根壳「运行」根页（无当前作品时）：全屏复用 RunSheet 的进行中/历史/诊断与数据订阅，
 * 关闭按钮/底栏「书房」回书房；不重写运行逻辑。桌面壳不渲染本组件。
 */
export function MobileRootRun({ sheet }: { sheet: RunSheetState }) {
  const text = useLocaleStore(s => s.text)
  return (
    <section className="pk-m-root-run" aria-label={text('运行', 'Run', '実行')}>
      <ErrorBoundary fallbackLabel={text('运行页面渲染失败', 'Run page failed to render', '実行ページを表示できませんでした')}>
        <RunSheet sheet={sheet} root />
      </ErrorBoundary>
    </section>
  )
}
