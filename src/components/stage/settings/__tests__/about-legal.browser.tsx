import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { StoreApi } from 'zustand'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import { useLocaleStore } from '../../../../stores/locale-store'
import { resetPromptLedger } from '../../../star-prompt/__tests__/ledger-fixture'
import AboutSection from '../AboutSection'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useLocaleStore)]

const LICENSE_TEXT = `GNU GENERAL PUBLIC LICENSE
Version 3, 29 June 2007

${Array.from({ length: 90 }, (_, index) => `${String(index + 1).padStart(2, '0')}. ${'A'.repeat(120)}`).join('\n')}

END OF TERMS AND CONDITIONS`
const NOTICES_TEXT = '# Third-party notices\n\n- Node.js\n- Capacitor\n- Noto Serif SC'
const PRIVACY_TEXT = '# 隐私政策\n\n数据保存在本机应用私有目录。\n'
const SOURCE_TEXT = '# 源码提供\n\nhttps://example.com/pagekin/source\n'

const originalFetch = window.fetch
const win = window as unknown as { aiNovelAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void } }

let root: Root | undefined
let host: HTMLDivElement | undefined
let fetchMock: ReturnType<typeof vi.fn>
let responses: Record<string, (() => Promise<Response>) | Response | Error>

const ok = (text: string) => () => Promise.resolve(new Response(text, { status: 200 }))
const notFound = () => Promise.resolve(new Response('not found', { status: 404 }))
const empty = () => Promise.resolve(new Response('   ', { status: 200 }))

beforeEach(() => {
  resetPromptLedger()
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  responses = {
    './LICENSE': ok(LICENSE_TEXT),
    './NOTICES.md': ok(NOTICES_TEXT),
    './PRIVACY.md': ok(PRIVACY_TEXT),
    './SOURCE_OFFER.md': ok(SOURCE_TEXT),
  }
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const handler = responses[url]
    if (!handler) return new Response('missing', { status: 404 })
    if (handler instanceof Error) throw handler
    if (typeof handler === 'function') return handler()
    return handler
  })
  window.fetch = fetchMock as unknown as typeof fetch
  win.aiNovelAPI = {
    invoke: vi.fn(async (channel: string) => {
      if (channel === 'update:get-state') return { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
      if (channel === 'config:get') return {}
      return undefined
    }),
    on: () => () => undefined,
  }
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  window.fetch = originalFetch
  delete win.aiNovelAPI
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountAbout(mobile: boolean) {
  const width = mobile ? 390 : 1280
  const height = mobile ? 844 : 800
  await page.viewport(width, height)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  if (mobile) host.setAttribute('data-mobile', 'true')
  host.dataset.theme = 'light'
  host.style.cssText = `width:${width}px;height:${height}px;overflow:auto;display:flex;flex-direction:column`
  const inner = document.createElement('div')
  inner.className = 'stage-set-inner'
  host.append(inner)
  document.body.append(host)
  root = createRoot(inner)
  await act(async () => root!.render(<AboutSection />))
  await vi.waitFor(() => expect(inner.querySelectorAll('.pk-mlegal-entry')).toHaveLength(3))
  return inner
}

const entries = () => [...document.querySelectorAll<HTMLButtonElement>('.pk-mlegal-entry')]
const clickEntry = async (id: 'licenses' | 'privacy' | 'source') => {
  const entry = document.querySelector<HTMLButtonElement>(`[data-legal-entry="${id}"]`)
  expect(entry).toBeTruthy()
  await act(async () => { entry!.click() })
}
const sheet = () => document.querySelector<HTMLElement>('.pk-m-sheet.pk-mlegal-sheet')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const buttonByText = (scope: ParentNode, name: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => button.textContent?.trim() === name)
const requestedUrls = () => fetchMock.mock.calls.map(call => String(call[0]))

describe('G-05 关于页许可/隐私/源码子页（390px 移动壳）', () => {
  it('三个入口并列在更新区之后（≥44px、不溢出）；许可读取 ./LICENSE 与 ./NOTICES.md，底部抽屉长文换行滚动，关闭/隐私/源码逐项可用', async () => {
    const inner = await mountAbout(true)
    const list = entries()
    expect(list.map(entry => entry.querySelector('.pk-mlegal-entry-title')?.textContent))
      .toEqual(['许可与第三方声明', '隐私政策', '源码提供'])
    expect(list.map(entry => entry.dataset.legalEntry)).toEqual(['licenses', 'privacy', 'source'])
    for (const entry of list) {
      const rect = entry.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(43.5)
      expect(rect.left).toBeGreaterThanOrEqual(-0.5)
      expect(rect.right).toBeLessThanOrEqual(390.5)
      expect(entry.scrollWidth).toBeLessThanOrEqual(entry.clientWidth + 1)
    }
    expect(inner.scrollWidth).toBeLessThanOrEqual(inner.clientWidth + 1)
    // 既有桌面断言依赖的 .stage-set-row-title 不含新入口
    const rowTitles = [...inner.querySelectorAll('.stage-set-row-title')].map(node => node.textContent)
    expect(rowTitles).toContain('检查更新')
    for (const title of ['许可与第三方声明', '隐私政策', '源码提供']) expect(rowTitles).not.toContain(title)

    // 许可与第三方声明：并发读取 LICENSE + NOTICES.md
    await clickEntry('licenses')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    const mobileSheet = sheet()!
    expect(mobileSheet.getAttribute('role')).toBe('dialog')
    expect(mobileSheet.getAttribute('aria-modal')).toBe('true')
    expect(mobileSheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('许可与第三方声明')
    expect(requestedUrls()).toEqual(expect.arrayContaining(['./LICENSE', './NOTICES.md']))
    await vi.waitFor(() => expect(mobileSheet.querySelectorAll('.pk-mlegal-text')).toHaveLength(2))
    const licenseDoc = mobileSheet.querySelector<HTMLElement>('.pk-mlegal-doc[data-file="LICENSE"]')!
    const noticesDoc = mobileSheet.querySelector<HTMLElement>('.pk-mlegal-doc[data-file="NOTICES.md"]')!
    expect(licenseDoc.querySelector('.pk-mlegal-text')?.textContent).toContain('GNU GENERAL PUBLIC LICENSE')
    expect(noticesDoc.querySelector('.pk-mlegal-text')?.textContent).toBe(NOTICES_TEXT)

    // 底部抽屉几何 & 长文换行 / 纵向滚动 / 无横向溢出
    await vi.waitFor(() => expect(mobileSheet.getBoundingClientRect().bottom).toBeLessThanOrEqual(844.5))
    const sheetRect = mobileSheet.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    expect(sheetRect.top).toBeGreaterThanOrEqual(-0.5)
    expect(mobileSheet.scrollWidth).toBeLessThanOrEqual(mobileSheet.clientWidth + 1)
    const body = mobileSheet.querySelector<HTMLElement>('.pk-m-sheet-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight)
    const pre = licenseDoc.querySelector<HTMLElement>('.pk-mlegal-text')!
    expect(pre.scrollWidth).toBeLessThanOrEqual(pre.clientWidth + 1)
    expect(getComputedStyle(pre).whiteSpace).toBe('pre-wrap')
    expect(getComputedStyle(pre).overflowWrap).toBe('anywhere')
    const closeButton = mobileSheet.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!
    const footerClose = buttonByText(mobileSheet, '关闭')!
    expect(closeButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expect(closeButton.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5)
    expect(footerClose.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    const retryOrClose = [...mobileSheet.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')]
    expect(retryOrClose.map(button => button.textContent?.trim())).toEqual(['关闭'])

    // 底部关闭 → 抽屉消失；隐私政策
    await act(async () => { footerClose.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())
    expect(requestedUrls().filter(url => url === './PRIVACY.md')).toHaveLength(0)
    await clickEntry('privacy')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.querySelector('.pk-m-sheet-title')?.textContent).toBe('隐私政策')
    expect(requestedUrls()).toContain('./PRIVACY.md')
    await vi.waitFor(() => expect(sheet()!.querySelector('.pk-mlegal-text')?.textContent).toBe(PRIVACY_TEXT))
    expect(sheet()!.querySelector('.pk-mlegal-doc[data-file="LICENSE"]')).toBeNull()
    // 右上角关闭按钮关闭
    await act(async () => { sheet()!.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())

    // 源码提供
    await clickEntry('source')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.querySelector('.pk-m-sheet-title')?.textContent).toBe('源码提供')
    expect(requestedUrls()).toContain('./SOURCE_OFFER.md')
    await vi.waitFor(() => expect(sheet()!.querySelector('.pk-mlegal-text')?.textContent).toBe(SOURCE_TEXT))
    await act(async () => { sheet()!.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())
    expect(entries()).toHaveLength(3)
  })

  it('失败/404/空文件/断网：显示可读错误与重试，不造假内容；重试只重读失败文档并恢复正文', async () => {
    let noticesAttempts = 0
    responses = {
      './LICENSE': ok(LICENSE_TEXT),
      './NOTICES.md': () => {
        noticesAttempts += 1
        return noticesAttempts === 1 ? notFound() : Promise.resolve(new Response(NOTICES_TEXT, { status: 200 }))
      },
      './PRIVACY.md': new TypeError('Failed to fetch'),
      './SOURCE_OFFER.md': empty,
    }
    await mountAbout(true)

    // LICENSE 成功 + NOTICES 404：只显示 LICENSE 正文，NOTICES 显示可读错误 + 重试
    await clickEntry('licenses')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    const docs = () => sheet()!.querySelectorAll<HTMLElement>('.pk-mlegal-doc')
    await vi.waitFor(() => expect(sheet()!.querySelector('.pk-mlegal-doc[data-file="LICENSE"] .pk-mlegal-text')).not.toBeNull())
    await vi.waitFor(() => expect(sheet()!.querySelector('.pk-mlegal-doc[data-file="NOTICES.md"] [role="alert"]')).not.toBeNull())
    expect(docs()).toHaveLength(2)
    const noticesDoc = sheet()!.querySelector<HTMLElement>('.pk-mlegal-doc[data-file="NOTICES.md"]')!
    expect(noticesDoc.querySelector('.pk-mlegal-text')).toBeNull()
    const alert = noticesDoc.querySelector<HTMLElement>('[role="alert"]')!
    expect(alert.textContent).toContain('未能读取 NOTICES.md')
    expect(alert.textContent).toContain('404')
    expect(alert.textContent).toContain('可能没有随应用一起打包')
    expect(sheet()!.querySelector('.pk-mlegal-doc[data-file="LICENSE"] .pk-mlegal-text')?.textContent).toContain('GNU GENERAL PUBLIC LICENSE')
    const retry = buttonByText(noticesDoc, '重试')!
    expect(retry).toBeTruthy()
    expect(retry.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await act(async () => { retry.click() })
    await vi.waitFor(() => expect(noticesDoc.querySelector('.pk-mlegal-text')?.textContent).toBe(NOTICES_TEXT))
    expect(noticesDoc.querySelector('[role="alert"]')).toBeNull()
    expect(noticesAttempts).toBe(2)
    expect(requestedUrls().filter(url => url === './LICENSE')).toHaveLength(1)
    await act(async () => { sheet()!.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())

    // 隐私政策：fetch 拒绝 → 可读错误（不含上一份正文）+ 重试仍可点
    await clickEntry('privacy')
    await vi.waitFor(() => expect(sheet()!.querySelector('[role="alert"]')).not.toBeNull())
    const privacyAlert = sheet()!.querySelector<HTMLElement>('[role="alert"]')!
    expect(privacyAlert.textContent).toContain('未能读取 PRIVACY.md')
    expect(privacyAlert.textContent).toContain('读取失败')
    expect(sheet()!.querySelector('.pk-mlegal-text')).toBeNull()
    expect(sheet()!.textContent).not.toContain('GNU GENERAL PUBLIC LICENSE')
    const privacyRetry = buttonByText(sheet()!, '重试')!
    const before = requestedUrls().filter(url => url === './PRIVACY.md').length
    await act(async () => { privacyRetry.click() })
    await vi.waitFor(() => expect(requestedUrls().filter(url => url === './PRIVACY.md').length).toBe(before + 1))
    await vi.waitFor(() => expect(sheet()!.querySelector('[role="alert"]')?.textContent).toContain('未能读取 PRIVACY.md'))
    await act(async () => { sheet()!.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())

    // 源码提供：空文件 → 可读错误，不显示空正文
    await clickEntry('source')
    await vi.waitFor(() => expect(sheet()!.querySelector('[role="alert"]')).not.toBeNull())
    expect(sheet()!.querySelector('[role="alert"]')!.textContent).toContain('未能读取 SOURCE_OFFER.md')
    expect(sheet()!.querySelector('[role="alert"]')!.textContent).toContain('文件内容为空')
    expect(sheet()!.querySelector('.pk-mlegal-text')).toBeNull()
    await act(async () => { sheet()!.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.click() })
    await vi.waitFor(() => expect(sheet()).toBeNull())
  })
})

describe('G-05 关于页许可/隐私/源码子页（1280px 桌面）', () => {
  it('桌面入口同处呈现；点击走 InkDialog（非移动 BottomSheet），成功显示正文，失败显示错误 + 重试可恢复，关闭返回', async () => {
    await mountAbout(false)
    expect(entries().map(entry => entry.querySelector('.pk-mlegal-entry-title')?.textContent))
      .toEqual(['许可与第三方声明', '隐私政策', '源码提供'])
    for (const entry of entries()) expect(entry.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)

    // 桌面成功：隐私政策 → .pi-dialog，不是 .pk-m-sheet
    await clickEntry('privacy')
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    const desk = dialog()!
    expect(desk.classList.contains('pi-dialog')).toBe(true)
    expect(sheet()).toBeNull()
    expect(desk.querySelector('.pi-dialog-title')?.textContent).toBe('隐私政策')
    await vi.waitFor(() => expect(desk.querySelector('.pk-mlegal-text')?.textContent).toBe(PRIVACY_TEXT))
    const body = desk.querySelector<HTMLElement>('.pi-dialog-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
    await act(async () => { buttonByText(desk, '关闭')!.click() })
    await vi.waitFor(() => expect(dialog()).toBeNull())

    // 桌面失败 + 重试成功：源码提供先 404，再 200
    let sourceAttempts = 0
    responses['./SOURCE_OFFER.md'] = () => {
      sourceAttempts += 1
      return sourceAttempts === 1 ? notFound() : Promise.resolve(new Response(SOURCE_TEXT, { status: 200 }))
    }
    await clickEntry('source')
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    const deskError = dialog()!
    await vi.waitFor(() => expect(deskError.querySelector('[role="alert"]')).not.toBeNull())
    expect(deskError.querySelector('[role="alert"]')!.textContent).toContain('未能读取 SOURCE_OFFER.md')
    expect(deskError.querySelector('[role="alert"]')!.textContent).toContain('404')
    expect(deskError.querySelector('.pk-mlegal-text')).toBeNull()
    await act(async () => { buttonByText(deskError, '重试')!.click() })
    await vi.waitFor(() => expect(deskError.querySelector('.pk-mlegal-text')?.textContent).toBe(SOURCE_TEXT))
    expect(sourceAttempts).toBe(2)
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { buttonByText(deskError, '关闭')!.click() })
    await vi.waitFor(() => expect(dialog()).toBeNull())

    // 桌面许可：两个文档都读取
    await clickEntry('licenses')
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    await vi.waitFor(() => expect(dialog()!.querySelectorAll('.pk-mlegal-text')).toHaveLength(2))
    expect(dialog()!.textContent).toContain('GNU GENERAL PUBLIC LICENSE')
    expect(dialog()!.textContent).toContain('Third-party notices')
    await act(async () => { buttonByText(dialog()!, '关闭')!.click() })
    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(sheet()).toBeNull()
  })
})
