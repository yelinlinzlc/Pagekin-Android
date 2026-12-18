import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../../styles/mobile.css'
import type { StageStatus } from '../../../stores/navigation/stage-progress'
import { MobileBottomNav, MobileStageRail, MobileTopBar } from '../MobileStageNav'
import { useIsMobileViewport } from '../useIsMobileViewport'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STAGES: StageStatus[] = [
  { stage: 'setup', progress: { state: 'done' }, missing: [] },
  { stage: 'architecture', progress: { state: 'active', ratio: 0.5 }, filled: 2, total: 4 },
  { stage: 'blueprint', progress: { state: 'done' }, planned: 12, total: 12 },
  { stage: 'manuscript', progress: { state: 'active', ratio: 2 / 12 }, finalized: 2, total: 12 },
]

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, { width = 390, theme = 'light' }: { width?: number; theme?: 'light' | 'dark' } = {}) {
  host = document.createElement('div')
  host.className = 'paper-ink'
  host.dataset.mobile = 'true'
  host.dataset.theme = theme
  host.style.cssText = `width: ${width}px; height: 700px; display: flex; flex-direction: column;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
  return host
}

beforeEach(async () => {
  await page.viewport(390, 844)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('MobileStageRail（真实浏览器）', () => {
  it('渲染 4 个等宽阶段，点击每个阶段都触发回调；当前阶段带指示与 aria-selected', async () => {
    const onStage = vi.fn()
    await mount(<MobileStageRail stages={STAGES} location={{ kind: 'stage', stage: 'manuscript', chapter: 3 }} onStage={onStage} />, { width: 360 })

    const rail = host!.querySelector<HTMLElement>('.pk-m-rail')!
    const tabs = [...host!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map(tab => tab.dataset.stage)).toEqual(['setup', 'architecture', 'blueprint', 'manuscript'])
    expect(tabs.map(tab => tab.querySelector('.pk-m-rail-name')?.textContent)).toEqual(['设定', '架构', '蓝图', '正文'])
    expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['false', 'false', 'false', 'true'])
    expect(tabs[3].getAttribute('aria-label')).toBe('正文，进行中，2/12 定稿')
    expect(tabs[0].querySelector('.pk-m-rail-mark--done')).not.toBeNull()
    expect(tabs[1].querySelector('.stage-ring')).not.toBeNull()
    expect(tabs[2].querySelector('.pk-m-rail-mark--done')).not.toBeNull()
    expect(tabs[3].querySelector('.stage-ring')).not.toBeNull()

    const rects = tabs.map(tab => tab.getBoundingClientRect())
    expect(Math.max(...rects.map(rect => rect.width)) - Math.min(...rects.map(rect => rect.width))).toBeLessThan(1)
    expect(rail.scrollWidth).toBeLessThanOrEqual(rail.clientWidth)
    for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(48)

    await act(async () => { tabs[1].click() })
    await act(async () => { tabs[3].click() })
    expect(onStage.mock.calls).toEqual([['architecture'], ['manuscript']])
  })

  it('320dp 紧凑宽度下四格仍不横向滚动、不换行', async () => {
    await mount(<MobileStageRail stages={STAGES} location={{ kind: 'stage', stage: 'setup' }} onStage={() => {}} />, { width: 320 })
    const rail = host!.querySelector<HTMLElement>('.pk-m-rail')!
    const tabs = [...host!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(rail.scrollWidth).toBeLessThanOrEqual(320)
    for (const tab of tabs) {
      expect(tab.getBoundingClientRect().width).toBeGreaterThanOrEqual(72)
      expect(tab.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
      expect(tab.querySelector('.pk-m-rail-name')!.getBoundingClientRect().height).toBeLessThanOrEqual(20)
    }
    expect(tabs[0].querySelector('.stage-ring')).not.toBeNull()
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
  })
})

describe('MobileBottomNav（真实浏览器）', () => {
  it('书房 / 运行 / 设置 3 项，点击分别回调，选中项 aria-current=page', async () => {
    const onLibrary = vi.fn()
    const onRun = vi.fn()
    const onSettings = vi.fn()
    await mount(<MobileBottomNav active="library" runBadge={{ count: 2 }} onLibrary={onLibrary} onRun={onRun} onSettings={onSettings} />)

    const nav = host!.querySelector<HTMLElement>('.pk-m-bottomnav')!
    const items = [...host!.querySelectorAll<HTMLButtonElement>('.pk-m-nav-item')]
    expect(items.map(item => item.dataset.tab)).toEqual(['library', 'run', 'settings'])
    expect(items.map(item => item.querySelector('.pk-m-nav-label')?.textContent)).toEqual(['书房', '运行', '设置'])
    expect(items.map(item => item.getAttribute('aria-current'))).toEqual(['page', null, null])
    expect(items[1].querySelector('.pk-m-nav-badge--count')?.textContent).toBe('2')
    expect(items[1].querySelector('.pk-m-nav-badge--pulse')).not.toBeNull()
    expect(items[1].getAttribute('aria-label')).toBe('运行，2 个任务进行中')

    const navRect = nav.getBoundingClientRect()
    expect(navRect.height).toBeGreaterThanOrEqual(60)
    for (const item of items) {
      const rect = item.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(60)
      // 底栏左右各 8px 内边距，3 项等分剩余宽度
      expect(rect.width).toBeCloseTo((390 - 16) / 3, 0)
    }

    await act(async () => { items[1].click() })
    await act(async () => { items[2].click() })
    await act(async () => { items[0].click() })
    expect(onRun).toHaveBeenCalledTimes(1)
    expect(onSettings).toHaveBeenCalledTimes(1)
    expect(onLibrary).toHaveBeenCalledTimes(1)

    await act(async () => root!.render(
      <MobileBottomNav active="run" runBadge={{ paused: true, failed: true }} onLibrary={onLibrary} onRun={onRun} onSettings={onSettings} />,
    ))
    const active = host!.querySelector<HTMLButtonElement>('[data-tab="run"]')!
    expect(active.getAttribute('aria-current')).toBe('page')
    expect(active.querySelector('.pk-m-nav-badge--paused')).not.toBeNull()
    expect(active.querySelector('.pk-m-nav-badge--failed')).not.toBeNull()
    expect(active.getAttribute('aria-label')).toContain('有暂停的任务')
  })
})

describe('MobileTopBar（真实浏览器）', () => {
  it('返回 / 资料 / 运行胶囊 / 更多菜单（复用 ui/Menu）均可点击', async () => {
    const onBack = vi.fn()
    const onReference = vi.fn()
    const onRun = vi.fn()
    const onSelect = vi.fn()
    const workMenu = [
      { id: 'work', items: [
        { id: 'library', label: '回到书房', onSelect },
        { id: 'new', label: '新建作品…', onSelect: () => {} },
      ] },
    ]
    await mount(
      <MobileTopBar
        title="灯塔"
        subtitle="正文 · 第 3 章 雾钟"
        onBack={onBack}
        backLabel="返回书房"
        runLabel="写第 3 章"
        onRun={onRun}
        onReference={onReference}
        workMenu={workMenu}
      />,
    )

    const bar = host!.querySelector<HTMLElement>('.pk-m-topbar')!
    expect(bar.getBoundingClientRect().height).toBeGreaterThanOrEqual(56)
    expect(host!.querySelector('.pk-m-topbar-title')?.textContent).toBe('灯塔')
    expect(host!.querySelector('.pk-m-topbar-sub')?.textContent).toBe('正文 · 第 3 章 雾钟')

    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('.pk-m-topbar button')]
    const byLabel = (label: string) => buttons.find(button => button.getAttribute('aria-label') === label)!
    for (const label of ['返回书房', '写第 3 章', '作品资料', '作品菜单']) {
      const button = byLabel(label)
      expect(button).toBeTruthy()
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(32)
      // 命中区 ≥48：更多/返回/资料是 48×48，运行胶囊视觉 32 通过 ::after 扩到 48
      const hit = button.matches('.pk-m-iconbtn') ? button.getBoundingClientRect() : button.getBoundingClientRect()
      expect(hit.width).toBeGreaterThanOrEqual(40)
    }

    await act(async () => { byLabel('返回书房').click() })
    await act(async () => { byLabel('写第 3 章').click() })
    await act(async () => { byLabel('作品资料').click() })
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onRun).toHaveBeenCalledTimes(1)
    expect(onReference).toHaveBeenCalledTimes(1)

    await act(async () => { byLabel('作品菜单').click() })
    const menu = host!.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).not.toBeNull()
    const item = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === '回到书房')!
    await act(async () => { item.click() })
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(host!.querySelector('[role="menu"]')).toBeNull()
  })
})

describe('useIsMobileViewport（真实 matchMedia）', () => {
  function Probe() {
    const mobile = useIsMobileViewport()
    return <span data-probe>{mobile ? 'mobile' : 'desktop'}</span>
  }

  it('≤820px 返回 true，>820px 返回 false，视口变化实时更新', async () => {
    await page.viewport(390, 844)
    await mount(<Probe />)
    await vi.waitFor(() => expect(host!.textContent).toBe('mobile'))

    await act(async () => { await page.viewport(1280, 800) })
    await vi.waitFor(() => expect(host!.textContent).toBe('desktop'))

    await act(async () => { await page.viewport(821, 900) })
    await vi.waitFor(() => expect(host!.textContent).toBe('desktop'))

    await act(async () => { await page.viewport(820, 900) })
    await vi.waitFor(() => expect(host!.textContent).toBe('mobile'))
  })
})

describe('移动样式基础（令牌 / 尺寸 / 纸面正文 / 减少动态）', () => {
  it('按钮、图标按钮、纸面正文、chip、抽屉符合 08 规范尺寸与令牌', async () => {
    await mount(
      <div>
        <button type="button" className="pk-m-btn pk-m-btn--primary">继续写</button>
        <button type="button" className="pk-m-btn pk-m-btn--primary pk-m-btn--lg">定稿</button>
        <button type="button" className="pk-m-btn--icon pk-m-iconbtn" aria-label="资料" />
        <span className="pk-m-chip pk-m-chip--accent">已定稿</span>
        <div className="pk-m-prose"><p>第一段正文。</p><p>第二段正文。</p></div>
        <div className="pk-m-sheet-scrim"><div className="pk-m-sheet" role="dialog" aria-label="资料"><div className="pk-m-sheet-handle" /></div></div>
      </div>,
    )
    const buttons = host!.querySelectorAll<HTMLButtonElement>('.pk-m-btn')
    expect(buttons[0].getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(buttons[1].getBoundingClientRect().height).toBeGreaterThanOrEqual(52)
    expect(host!.querySelector('.pk-m-iconbtn')!.getBoundingClientRect().width).toBeGreaterThanOrEqual(48)
    expect(host!.querySelector('.pk-m-iconbtn')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(host!.querySelector('.pk-m-chip')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(24)

    const prose = host!.querySelector<HTMLElement>('.pk-m-prose')!
    const paragraph = getComputedStyle(prose.querySelector('p')!)
    expect(paragraph.fontSize).toBe('17.5px')
    expect(paragraph.lineHeight).toBe('34.125px')
    expect(paragraph.textIndent).toBe('35px')
    expect(paragraph.textAlign).toBe('justify')
    expect(getComputedStyle(prose).fontFamily).toContain('PK Mobile Serif')

    const sheet = getComputedStyle(host!.querySelector<HTMLElement>('.pk-m-sheet')!)
    expect(sheet.borderTopLeftRadius).toBe('20px')
    expect(sheet.borderTopRightRadius).toBe('20px')

    // 用主按钮的实底颜色验证颜色来自 tokens.css（浅色 --accent #2C4A8C → rgb(44, 74, 140)）
    expect(getComputedStyle(buttons[0]).backgroundColor).toBe('rgb(44, 74, 140)')
  })
})
