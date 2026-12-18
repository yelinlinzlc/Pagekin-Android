import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileBottomNav, MobileStageRail, MobileTopBar } from '../MobileStageNav'
import { mobileStageSummary } from '../mobile-stage-text'
import { MOBILE_VIEWPORT_QUERY, matchesMobileViewport, useIsMobileViewport } from '../useIsMobileViewport'
import type { StageStatus } from '../../../stores/navigation/stage-progress'

const noop = () => {}

const STAGES: StageStatus[] = [
  { stage: 'setup', progress: { state: 'done' }, missing: [] },
  { stage: 'architecture', progress: { state: 'active', ratio: 0.5 }, filled: 2, total: 4 },
  { stage: 'blueprint', progress: { state: 'done' }, planned: 12, total: 12 },
  { stage: 'manuscript', progress: { state: 'active', ratio: 2 / 12 }, finalized: 2, total: 12 },
]

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MobileStageRail（SSR 静态结构）', () => {
  it('固定渲染设定/架构/蓝图/正文 4 个阶段，标出当前阶段、状态与摘要', () => {
    const markup = renderToStaticMarkup(
      <MobileStageRail stages={STAGES} location={{ kind: 'stage', stage: 'manuscript', chapter: 3 }} onStage={noop} />,
    )
    expect(markup.match(/role="tab"/g) ?? []).toHaveLength(4)
    expect(markup.match(/data-stage="[a-z]+"/g)).toEqual([
      'data-stage="setup"', 'data-stage="architecture"', 'data-stage="blueprint"', 'data-stage="manuscript"',
    ])
    expect(markup).toContain('role="tablist"')
    expect(markup).toContain('设定')
    expect(markup).toContain('架构')
    expect(markup).toContain('蓝图')
    expect(markup).toContain('正文')
    // 已完成 / 进行中 / 已规划 / 进行中 → 完成 · 2/4 · 12 章 · 2/12 定稿
    expect(markup).toContain('完成')
    expect(markup).toContain('2/4')
    expect(markup).toContain('12 章')
    expect(markup).toContain('2/12 定稿')
    expect(markup).toContain('aria-label="正文，进行中，2/12 定稿"')
    expect(markup.match(/aria-selected="true"/g) ?? []).toHaveLength(1)
    expect(markup).toMatch(/data-active="true"[^>]*aria-selected="true"[^>]*aria-label="正文/)
    // 已完成阶段用对勾，未开始阶段用虚线圆，当前/进行中阶段用进度环
    expect(markup.match(/pk-m-rail-mark--done/g) ?? []).toHaveLength(2)
    expect(markup).toContain('stage-ring')
  })

  it('阶段数据尚未就绪时仍渲染 4 个节点（全部未开始），不会锁住也不横向滚动', () => {
    const markup = renderToStaticMarkup(
      <MobileStageRail stages={[]} location={null} onStage={noop} />,
    )
    expect(markup.match(/role="tab"/g) ?? []).toHaveLength(4)
    expect(markup.match(/data-state="todo"/g) ?? []).toHaveLength(4)
    expect(markup.match(/pk-m-rail-mark--todo/g) ?? []).toHaveLength(4)
    expect(markup.match(/aria-selected="true"/g) ?? []).toHaveLength(0)
    expect(markup.match(/未开始/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it('生成中只覆盖当前阶段的摘要', () => {
    const markup = renderToStaticMarkup(
      <MobileStageRail
        stages={STAGES}
        location={{ kind: 'stage', stage: 'manuscript', chapter: 3 }}
        onStage={noop}
        generating
        generatingLabel="生成中 37%"
      />,
    )
    expect(markup).toContain('生成中 37%')
    expect(markup).toContain('aria-label="正文，进行中，生成中 37%"')
    expect(markup).toContain('2/4')
  })

  it('阶段摘要口径：设定缺项、架构未开始、蓝图部分规划、正文已定稿', () => {
    const text = (zh: string) => zh
    expect(mobileStageSummary({ stage: 'setup', progress: { state: 'active', ratio: 0.5 }, missing: ['genre', 'length'] }, text)).toBe('还差 2 项')
    expect(mobileStageSummary({ stage: 'architecture', progress: { state: 'todo' }, filled: 0, total: 4 }, text)).toBe('未开始')
    expect(mobileStageSummary({ stage: 'blueprint', progress: { state: 'done' }, planned: 20, total: 100 }, text)).toBe('20/100 章')
    expect(mobileStageSummary({ stage: 'manuscript', progress: { state: 'active', ratio: 0.25 }, finalized: 3, total: 12 }, text)).toBe('3/12 定稿')
  })
})

describe('MobileBottomNav（SSR 静态结构）', () => {
  it('书房 / 运行 / 设置 3 项，选中项带 aria-current，运行角标占位可见', () => {
    const markup = renderToStaticMarkup(
      <MobileBottomNav active="library" runBadge={{ count: 2, failed: true }} onLibrary={noop} onRun={noop} onSettings={noop} />,
    )
    expect(markup.match(/data-tab="[a-z]+"/g)).toEqual(['data-tab="library"', 'data-tab="run"', 'data-tab="settings"'])
    expect(markup).toContain('书房')
    expect(markup).toContain('运行')
    expect(markup).toContain('设置')
    expect(markup.match(/aria-current="page"/g) ?? []).toHaveLength(1)
    expect(markup).toMatch(/data-tab="library"[^>]*aria-current="page"/)
    expect(markup).toContain('pk-m-nav-badge--count')
    expect(markup).toContain('pk-m-nav-badge--pulse')
    expect(markup).toContain('pk-m-nav-badge--failed')
    expect(markup).toContain('aria-label="运行，2 个任务进行中，有失败的任务"')
  })

  it('没有运行任务时不渲染数字角标；暂停显示暂停占位', () => {
    const idle = renderToStaticMarkup(
      <MobileBottomNav active="settings" runBadge={{ paused: true }} onLibrary={noop} onRun={noop} onSettings={noop} />,
    )
    expect(idle).not.toContain('pk-m-nav-badge--count')
    expect(idle).toContain('pk-m-nav-badge--paused')
    expect(idle).toMatch(/data-tab="settings"[^>]*aria-current="page"/)
  })
})

describe('MobileTopBar（SSR 静态结构）', () => {
  it('工作区变体：返回 + 标题/副标题 + 运行胶囊占位 + 资料 + 更多', () => {
    const markup = renderToStaticMarkup(
      <MobileTopBar
        title="灯塔"
        subtitle="正文 · 第 3 章 雾钟"
        onBack={noop}
        runLabel="写第 3 章"
        onRun={noop}
        onReference={noop}
        onMore={noop}
      />,
    )
    expect(markup).toContain('pk-m-topbar')
    expect(markup).toContain('aria-label="返回"')
    expect(markup).toContain('灯塔')
    expect(markup).toContain('正文 · 第 3 章 雾钟')
    expect(markup).toContain('写第 3 章')
    expect(markup).toContain('aria-label="作品资料"')
    expect(markup).toContain('aria-label="作品菜单"')
  })

  it('根页变体：没有返回按钮，标题放大；空闲时不显示运行胶囊', () => {
    const markup = renderToStaticMarkup(<MobileTopBar title="书房" subtitle="Library" />)
    expect(markup).toContain('data-root="true"')
    expect(markup).not.toContain('aria-label="返回"')
    expect(markup).not.toContain('pk-m-run-capsule')
    expect(markup).not.toContain('aria-label="作品资料"')
  })
})

describe('useIsMobileViewport（断点读取与安全回退）', () => {
  it('没有 matchMedia 的环境按桌面处理（false），SSR 首帧也返回 false', () => {
    expect(MOBILE_VIEWPORT_QUERY).toBe('(max-width: 820px)')
    expect(matchesMobileViewport()).toBe(false)
    function Probe() {
      const mobile = useIsMobileViewport()
      return <span data-mobile={mobile ? 'true' : 'false'} />
    }
    expect(renderToStaticMarkup(<Probe />)).toContain('data-mobile="false"')
  })

  it('matchMedia 命中与不命中分别返回 true / false，并按精确断点查询', () => {
    const queries: string[] = []
    let matched = true
    vi.stubGlobal('window', {
      matchMedia: (query: string) => {
        queries.push(query)
        return { matches: matched, media: query, addEventListener: noop, removeEventListener: noop }
      },
    })
    expect(matchesMobileViewport()).toBe(true)
    expect(queries).toEqual(['(max-width: 820px)'])
    matched = false
    expect(matchesMobileViewport()).toBe(false)
  })

  it('window.matchMedia 抛错时回退为 false，不拖垮渲染', () => {
    vi.stubGlobal('window', { matchMedia: () => { throw new Error('unsupported') } })
    expect(matchesMobileViewport()).toBe(false)
  })
})
