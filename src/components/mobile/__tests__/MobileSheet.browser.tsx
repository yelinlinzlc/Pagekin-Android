/* eslint-disable react-refresh/only-export-components -- 测试文件内的本地渲染辅助组件无需 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../../styles/mobile.css'
import { useCharacterStore, type CharacterCard } from '../../../stores/character-store'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useDraftStore } from '../../../stores/draft-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { MobileResourceSheet, type MobileResourceActions, type MobileResourceKey } from '../MobileResourceSheet'
import { MobileSheet } from '../MobileSheet'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, { width = 390 }: { width?: number } = {}) {
  host = document.createElement('div')
  host.className = 'paper-ink'
  host.dataset.mobile = 'true'
  host.dataset.theme = 'light'
  host.style.cssText = `width: ${width}px; height: 700px; display: flex; flex-direction: column;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
  return host
}

beforeEach(async () => {
  await page.viewport(390, 844)
  useLocaleStore.setState({ locale: 'zh-CN' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  useCharacterStore.setState(useCharacterStore.getInitialState(), true)
  useDraftStore.setState({ draftsByChapter: {} })
  useDailyGoalStore.setState({ saved: 0, pending: null, failed: false, loaded: null })
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

function SheetHarness({ dismissOnScrim = true, withFooter = true }: { dismissOnScrim?: boolean; withFooter?: boolean }) {
  const [open, setOpen] = useState(false)
  const [closed, setClosed] = useState(0)
  return (
    <>
      <button type="button" data-open onClick={() => setOpen(true)}>打开抽屉</button>
      <output data-closed>{closed}</output>
      <MobileSheet
        open={open}
        onClose={() => { setClosed(count => count + 1); setOpen(false) }}
        title="测试抽屉"
        subtitle="副标题说明"
        dismissOnScrim={dismissOnScrim}
        footer={withFooter ? <button type="button" data-footer>主操作</button> : undefined}
      >
        <button type="button" data-first>第一个</button>
        <button type="button" data-second>第二个</button>
      </MobileSheet>
    </>
  )
}

async function openHarnessSheet() {
  const trigger = host!.querySelector<HTMLButtonElement>('[data-open]')!
  trigger.focus()
  await act(async () => trigger.click())
  await vi.waitFor(() => expect(host!.querySelector('[role="dialog"]')).not.toBeNull())
  return trigger
}

describe('MobileSheet（真实浏览器）', () => {
  it('打开：Portal 到 .paper-ink、role=dialog aria-modal、标题/副标题/关闭按钮/body/footer 齐全，锁定滚动并把焦点移入', async () => {
    await mount(<SheetHarness />)
    expect(host!.querySelector('[role="dialog"]')).toBeNull()

    const trigger = await openHarnessSheet()
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.querySelector('.pk-m-sheet-title')!.id)
    expect(dialog.getAttribute('aria-describedby')).toBe(dialog.querySelector('.pk-m-sheet-sub')!.id)
    expect(dialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('测试抽屉')
    expect(dialog.querySelector('.pk-m-sheet-sub')?.textContent).toBe('副标题说明')
    expect(dialog.querySelector('.pk-m-sheet-handle')).not.toBeNull()
    expect(dialog.querySelector('.pk-m-sheet-close')?.getAttribute('aria-label')).toBe('关闭')
    expect(dialog.querySelector('[data-first]')).not.toBeNull()
    expect(dialog.querySelector('.pk-m-sheet-foot [data-footer]')).not.toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body.style.overflow).toBe('hidden')

    // 视口底部：fixed 遮罩覆盖视口，抽屉贴底且不超出宽度
    const scrim = host!.querySelector<HTMLElement>('.pk-m-sheet-scrim')!
    expect(getComputedStyle(scrim).position).toBe('fixed')
    // 等入场动画（220ms 上滑）结束后测量底边
    await vi.waitFor(() => expect(Math.round(dialog.getBoundingClientRect().bottom)).toBe(window.innerHeight))
    const rect = dialog.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 0.5)
    expect(getComputedStyle(dialog).borderTopLeftRadius).toBe('20px')
    expect(getComputedStyle(dialog).borderTopRightRadius).toBe('20px')

    // 关闭按钮 → 关闭、还原焦点与滚动
    await act(async () => dialog.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click())
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.querySelector('[data-closed]')?.textContent).toBe('1')
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(trigger)
  })

  it('点遮罩关闭；点抽屉内部不关闭；dismissOnScrim=false 时遮罩不关闭', async () => {
    await mount(<SheetHarness />)
    await openHarnessSheet()
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    const body = dialog.querySelector<HTMLElement>('.pk-m-sheet-body')!
    await act(async () => body.click())
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull()

    const scrim = host!.querySelector<HTMLElement>('.pk-m-sheet-scrim')!
    await act(async () => scrim.click())
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.querySelector('[data-closed]')?.textContent).toBe('1')

    await act(async () => root!.render(<SheetHarness dismissOnScrim={false} />))
    await openHarnessSheet()
    await act(async () => host!.querySelector<HTMLElement>('.pk-m-sheet-scrim')!.click())
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('Esc 关闭并拦截后续处理；Tab / Shift+Tab 焦点困在抽屉内', async () => {
    await mount(<SheetHarness />)
    await openHarnessSheet()
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    const close = dialog.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!
    const second = dialog.querySelector<HTMLButtonElement>('[data-second]')!
    const last = dialog.querySelector<HTMLButtonElement>('[data-footer]')!

    await act(async () => second.focus())
    expect(document.activeElement).toBe(second)
    await act(async () => last.focus())
    const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(forward) })
    expect(forward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)

    const backward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(backward) })
    expect(backward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { document.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.querySelector('[data-closed]')?.textContent).toBe('1')
  })

  it('下拉拖拽柄：小幅下拉回弹不关闭，超过阈值下拉关闭', async () => {
    await mount(<SheetHarness />)
    await openHarnessSheet()
    const pointer = (type: string, y: number) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', button: 0, clientY: y })
    const grab = () => host!.querySelector<HTMLElement>('.pk-m-sheet-grab')!

    await act(async () => grab().dispatchEvent(pointer('pointerdown', 100)))
    await act(async () => grab().dispatchEvent(pointer('pointermove', 112)))
    expect(host!.querySelector<HTMLElement>('.pk-m-sheet')?.style.transform).toContain('translateY(12px)')
    await act(async () => grab().dispatchEvent(pointer('pointerup', 112)))
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull()
    expect(host!.querySelector<HTMLElement>('.pk-m-sheet')?.style.transform ?? '').toBe('')

    await act(async () => grab().dispatchEvent(pointer('pointerdown', 100)))
    await act(async () => grab().dispatchEvent(pointer('pointermove', 230)))
    await act(async () => grab().dispatchEvent(pointer('pointerup', 230)))
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.querySelector('[data-closed]')?.textContent).toBe('1')
  })
})

const KEYS: readonly MobileResourceKey[] = ['characters', 'plot', 'knowledge', 'history', 'trash', 'export-backup', 'skills', 'stats']

function makeActions(): { actions: MobileResourceActions; spies: Record<MobileResourceKey, ReturnType<typeof vi.fn>> } {
  const spies = Object.fromEntries(KEYS.map(key => [key, vi.fn()])) as Record<MobileResourceKey, ReturnType<typeof vi.fn>>
  return { actions: spies as unknown as MobileResourceActions, spies }
}

describe('MobileResourceSheet（作品资料抽屉 H-06）', () => {
  it('渲染标题/当前作品名/关闭按钮、2 列 8 项固定顺序与动态摘要、底部说明，无横向溢出', async () => {
    useCharacterStore.setState({ characters: [{ name: '林岚' }, { name: '周砚' }] as unknown as CharacterCard[] })
    useDraftStore.setState({ draftsByChapter: { 1: [{ id: 1 } as never, { id: 2 } as never], 2: [{ id: 3 } as never] } })
    useDailyGoalStore.setState({ saved: 2000, pending: null, failed: false, loaded: null })
    const { actions } = makeActions()
    await mount(<MobileResourceSheet open onClose={() => {}} projectName="灯塔" actions={actions} trashCount={2} />)

    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('作品资料')
    expect(dialog.querySelector('.pk-m-sheet-sub')?.textContent).toContain('《灯塔》')
    expect(dialog.querySelector('.pk-m-sheet-close')?.getAttribute('aria-label')).toBe('关闭')

    const items = [...dialog.querySelectorAll<HTMLButtonElement>('.pk-m-hub-item')]
    expect(items).toHaveLength(8)
    expect(items.map(item => item.dataset.resource)).toEqual(KEYS)
    expect(items.map(item => item.querySelector('.pk-m-hub-title')?.textContent)).toEqual([
      '角色名单', '剧情与伏笔', '知识库', '版本历史', '回收站', '导出与备份', '写作 Skills', '写作统计',
    ])
    expect(items[0].querySelector('.pk-m-hub-sub')?.textContent).toBe('2 位角色')
    expect(items[1].querySelector('.pk-m-hub-sub')?.textContent).toBe('主线、支线与伏笔')
    expect(items[2].querySelector('.pk-m-hub-sub')?.textContent).toBe('资料、片段与检索')
    expect(items[3].querySelector('.pk-m-hub-sub')?.textContent).toBe('共 3 稿')
    expect(items[4].querySelector('.pk-m-hub-sub')?.textContent).toBe('2 项')
    expect(items[5].querySelector('.pk-m-hub-sub')?.textContent).toBe('Markdown / 归档 / WebDAV')
    expect(items[6].querySelector('.pk-m-hub-sub')?.textContent).toBe('写作风格与阶段绑定')
    expect(items[7].querySelector('.pk-m-hub-sub')?.textContent).toBe('每日目标 2,000 字')
    expect(dialog.querySelector('.pk-m-hub-note')?.textContent).toContain('桌面左侧的「作品资料」区在手机上收进这个抽屉')
    // 每项都有图标
    expect(items.every(item => item.querySelector('.pk-m-hub-ic svg'))).toBe(true)

    // 2 列网格：每两项一行共 4 行，同行等宽；每项触控高度 ≥48；不横向溢出
    const rects = items.map(item => item.getBoundingClientRect())
    for (const row of [0, 2, 4, 6]) {
      expect(Math.abs(rects[row].top - rects[row + 1].top)).toBeLessThan(1)
      expect(Math.abs(rects[row].width - rects[row + 1].width)).toBeLessThan(1)
      expect(rects[row].left).toBeLessThan(rects[row + 1].left)
      if (row > 0) expect(rects[row].top).toBeGreaterThan(rects[row - 2].top)
    }
    for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(48)
    const body = dialog.querySelector<HTMLElement>('.pk-m-sheet-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
    expect(getComputedStyle(dialog.querySelector<HTMLElement>('.pk-m-hub-grid')!).gridTemplateColumns.split(' ')).toHaveLength(2)
  })

  it('动态摘要缺省：未读取时不显示 0/空，改为静态合理占位', async () => {
    const { actions } = makeActions()
    await mount(<MobileResourceSheet open onClose={() => {}} projectName="灯塔" actions={actions} trashCount={null} />)
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    const subs = [...dialog.querySelectorAll('.pk-m-hub-sub')].map(node => node.textContent)
    expect(subs[0]).toBe('角色卡与当前状态')
    expect(subs[3]).toBe('查看各章版本')
    expect(subs[4]).toBe('定稿章回收站')
    expect(subs[7]).toBe('今日字数与每日目标')
  })

  it('回收站为 0 时显示「空」，有数量时显示「N 项」', async () => {
    const { actions } = makeActions()
    await mount(<MobileResourceSheet open onClose={() => {}} projectName="灯塔" actions={actions} trashCount={0} />)
    expect(host!.querySelector('[data-resource="trash"] .pk-m-hub-sub')?.textContent).toBe('空')
    await act(async () => root!.render(<MobileResourceSheet open onClose={() => {}} projectName="灯塔" actions={actions} trashCount={5} />))
    expect(host!.querySelector('[data-resource="trash"] .pk-m-hub-sub')?.textContent).toBe('5 项')
  })

  it('点击 8 项分别先关闭抽屉再触发对应动作（复用现有入口）', async () => {
    const order: string[] = []
    const onClose = vi.fn(() => { order.push('close') })
    const tracked = Object.fromEntries(KEYS.map(key => [key, vi.fn(() => { order.push(key) })])) as unknown as MobileResourceActions
    await mount(<MobileResourceSheet open onClose={onClose} projectName="灯塔" actions={tracked} trashCount={0} />)

    for (const key of KEYS) {
      const button = host!.querySelector<HTMLButtonElement>(`[data-resource="${key}"]`)!
      await act(async () => button.click())
    }
    expect(onClose).toHaveBeenCalledTimes(8)
    for (const key of KEYS) expect(tracked[key]).toHaveBeenCalledTimes(1)
    expect(order).toEqual(KEYS.flatMap(key => ['close', key]))
  })
})
