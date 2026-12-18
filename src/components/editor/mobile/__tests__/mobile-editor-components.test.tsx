import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileSelectionBar } from '../MobileSelectionBar'
import { KeyboardAccessoryBar } from '../KeyboardAccessoryBar'
import { MobileFindReplacePanel } from '../MobileFindReplacePanel'
import { MobileDiffCard } from '../MobileDiffCard'
import { MobileFindingCard } from '../MobileFindingCard'

const noop = () => {}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('MobileSelectionBar（SSR 结构）', () => {
  it('visible=false 不渲染；visible=true 渲染 6 个动作、图标与「添加批注」黛蓝强调', () => {
    expect(renderToStaticMarkup(<MobileSelectionBar visible={false} onAction={noop} />)).toBe('')
    const markup = renderToStaticMarkup(<MobileSelectionBar visible onAction={noop} />)
    expect(markup).toContain('role="toolbar"')
    expect(markup).toContain('pk-me-selbar')
    expect(markup.match(/data-action="[a-z]+"/g)).toEqual([
      'data-action="continue"',
      'data-action="refine"',
      'data-action="expand"',
      'data-action="dialogue"',
      'data-action="instruct"',
      'data-action="annotate"',
    ])
    for (const label of ['续写', '润色', '扩写', '改成对话', '按意见改', '添加批注']) {
      expect(markup).toContain(label)
    }
    expect(markup).toMatch(/class="pk-me-sel-btn pk-me-sel-btn--accent" data-action="annotate" data-accent="true"/)
    expect(markup.match(/<svg/g) ?? []).toHaveLength(6)
    expect(markup).not.toContain('pk-me-sel-close')
  })

  it('onClose 渲染关闭按钮；disabled 禁用全部动作；labels 可覆盖文案', () => {
    const markup = renderToStaticMarkup(
      <MobileSelectionBar visible disabled onAction={noop} onClose={noop} labels={{ refine: '打磨' }} closeLabel="收起" />,
    )
    expect(markup).toContain('aria-label="收起"')
    expect(markup).toContain('pk-me-sel-close')
    expect(markup).toContain('打磨')
    expect(markup.match(/disabled=""/g) ?? []).toHaveLength(6)
  })
})

describe('KeyboardAccessoryBar（SSR 结构）', () => {
  it('visible=false 不渲染；按钮固定顺序为 缩进/撤销/重做/查找/批注 + 右侧收起键盘', () => {
    expect(renderToStaticMarkup(
      <KeyboardAccessoryBar visible={false} onIndent={noop} onUndo={noop} onRedo={noop} onFind={noop} onAnnotate={noop} onDismiss={noop} />,
    )).toBe('')
    const markup = renderToStaticMarkup(
      <KeyboardAccessoryBar visible onIndent={noop} onUndo={noop} onRedo={noop} onFind={noop} onAnnotate={noop} onDismiss={noop} findActive />,
    )
    expect(markup.match(/data-action="[a-z]+"/g)).toEqual([
      'data-action="indent"', 'data-action="undo"', 'data-action="redo"', 'data-action="find"', 'data-action="annotate"',
    ])
    for (const label of ['缩进', '撤销', '重做', '查找', '批注', '收起键盘']) expect(markup).toContain(label)
    expect(markup).toContain('pk-me-acc-dismiss')
    expect(markup).toMatch(/data-action="find"[^>]*aria-pressed="true"/)
    // 不把保存/AI 动作塞进键盘快捷条
    expect(markup).not.toContain('保存')
    expect(markup).not.toContain('续写')
  })

  it('无历史/不可批注时对应按钮禁用', () => {
    const markup = renderToStaticMarkup(
      <KeyboardAccessoryBar visible canUndo={false} canRedo={false} canAnnotate={false}
        onIndent={noop} onUndo={noop} onRedo={noop} onFind={noop} onAnnotate={noop} onDismiss={noop} />,
    )
    expect(markup).toMatch(/data-action="undo"[^>]*disabled=""/)
    expect(markup).toMatch(/data-action="redo"[^>]*disabled=""/)
    expect(markup).toMatch(/data-action="annotate"[^>]*disabled=""/)
    expect(markup).not.toMatch(/data-action="indent"[^>]*disabled=""/)
    expect(markup).not.toMatch(/data-action="find"[^>]*disabled=""/)
  })
})

describe('MobileFindReplacePanel（SSR 状态）', () => {
  const base = {
    visible: true, query: '', replaceText: '', index: 0, total: 0,
    onChange: noop, onReplaceTextChange: noop, onPrev: noop, onNext: noop, onReplace: noop, onReplaceAll: noop, onClose: noop,
  }

  it('visible=false 不渲染；空查询显示引导文案，所有匹配/替换按钮禁用', () => {
    expect(renderToStaticMarkup(<MobileFindReplacePanel {...base} visible={false} />)).toBe('')
    const markup = renderToStaticMarkup(<MobileFindReplacePanel {...base} />)
    expect(markup).toContain('role="search"')
    expect(markup).toContain('data-state="idle"')
    expect(markup).toContain('输入要找的文字')
    expect(markup).toContain('查找…')
    expect(markup).toContain('替换为…')
    expect(markup).toContain('aria-live="polite"')
    expect(markup.match(/disabled=""/g) ?? []).toHaveLength(4)
  })

  it('有结果时显示「第 X / N 处」，替换与上下按钮可用', () => {
    const markup = renderToStaticMarkup(<MobileFindReplacePanel {...base} query="林岚" replaceText="她" index={2} total={5} />)
    expect(markup).toContain('data-state="matches"')
    expect(markup).toContain('第 2 / 5 处')
    expect(markup).not.toContain('disabled=""')
    expect(markup).toContain('value="林岚"')
    expect(markup).toContain('value="她"')
    expect(markup).toContain('替换')
    expect(markup).toContain('全部替换')
  })

  it('无结果、非法正则、已替换计数状态', () => {
    const none = renderToStaticMarkup(<MobileFindReplacePanel {...base} query="雾钟" total={0} />)
    expect(none).toContain('data-state="none"')
    expect(none).toContain('没有找到「雾钟」')
    expect(none.match(/disabled=""/g) ?? []).toHaveLength(4)

    const invalid = renderToStaticMarkup(<MobileFindReplacePanel {...base} query="(" invalid />)
    expect(invalid).toContain('data-state="invalid"')
    expect(invalid).toContain('正则写法有误')

    const replaced = renderToStaticMarkup(<MobileFindReplacePanel {...base} query="旧" index={1} total={2} replacedCount={3} />)
    expect(replaced).toContain('已替换 3 处')
  })

  it('只读定稿态隐藏替换行并显示提示文案', () => {
    const markup = renderToStaticMarkup(<MobileFindReplacePanel {...base} query="林岚" index={1} total={2} readOnly />)
    expect(markup).toContain('data-readonly="true"')
    expect(markup).not.toContain('name="replace"')
    expect(markup).not.toContain('name="replaceAll"')
    expect(markup).toContain('定稿章只能查找；要修改先重新打开修改。')
    expect(markup).toContain('第 1 / 2 处')
  })
})

describe('MobileDiffCard / MobileFindingCard（SSR 结构）', () => {
  it('差异卡默认上下两块原稿/修稿，红删绿增带语义标签与删除线/下划线标记', () => {
    const markup = renderToStaticMarkup(
      <MobileDiffCard
        title="第 2 段"
        quote="批注：语气更冷"
        oldSegments={[{ text: '他' }, { text: '慢慢走了', kind: 'del' }, { text: '出去。' }]}
        newSegments={[{ text: '他' }, { text: '摔门而出', kind: 'add' }, { text: '。' }]}
        showLegend
        onKeep={noop}
        onAccept={noop}
        onEdit={noop}
        onRegenerate={noop}
      />,
    )
    expect(markup).toContain('pk-me-diff')
    expect(markup).toContain('data-status="pending"')
    expect(markup).toContain('第 2 段')
    expect(markup).toContain('批注：语气更冷')
    expect(markup).toContain('data-block="old"')
    expect(markup).toContain('data-block="new"')
    expect(markup).toContain('<del class="pk-me-diff-del">慢慢走了</del>')
    expect(markup).toContain('<ins class="pk-me-diff-add">摔门而出</ins>')
    expect(markup).toContain('待决定')
    expect(markup).toContain('保留原稿')
    expect(markup).toContain('采用修稿')
    expect(markup).toContain('编辑修稿')
    expect(markup).toContain('重新生成')
    expect(markup).toContain('删除')
    expect(markup).toContain('新增')
  })

  it('差异卡切换视图、已采用、忙碌与失败态', () => {
    const oldOnly = renderToStaticMarkup(
      <MobileDiffCard title="批注 1" oldText="旧文" newText="新文" view="old" onChangeView={noop} />,
    )
    expect(oldOnly).toContain('data-block="old"')
    expect(oldOnly).not.toContain('data-block="new"')
    expect(oldOnly).toMatch(/aria-pressed="true"[^>]*>原文/)
    expect(oldOnly).toMatch(/aria-pressed="false"[^>]*>修稿/)

    const accepted = renderToStaticMarkup(
      <MobileDiffCard title="第 1 段" newSegments={[{ text: '新稿', kind: 'add' }]} status="accepted" onChangeDecision={noop} onAccept={noop} />,
    )
    expect(accepted).toContain('data-status="accepted"')
    expect(accepted).toContain('已采用')
    expect(accepted).toContain('更改')
    expect(accepted).not.toContain('保留原稿')

    const busy = renderToStaticMarkup(<MobileDiffCard title="第 3 段" oldText="a" newText="b" status="regenerating" busyText="正在重写…" onCancelBusy={noop} />)
    expect(busy).toContain('role="status"')
    expect(busy).toContain('正在重写…')
    expect(busy).toContain('取消')

    const failed = renderToStaticMarkup(<MobileDiffCard title="第 4 段" oldText="a" newText="b" status="failed" error="重新生成失败，请重试" onRetry={noop} />)
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('重新生成失败，请重试')
    expect(failed).toContain('重试')
  })

  it('审稿意见卡：序号补零、类别 chip、可点勾选、引文定位、忽略/恢复', () => {
    const markup = renderToStaticMarkup(
      <MobileFindingCard index={1} tag="节奏" level="warn" text="第 6 章进入主线太快" quote="周砚直接带来了旧档案" advice="把档案来源写成匿名寄到报社"
        selected={false} onToggle={noop} onLocate={noop} onIgnore={noop} onEdit={noop} />,
    )
    expect(markup).toContain('pk-me-finding')
    expect(markup).toContain('01')
    expect(markup).toContain('pk-me-chip--warn')
    expect(markup).toContain('节奏')
    expect(markup).toContain('第 6 章进入主线太快')
    expect(markup).toContain('周砚直接带来了旧档案')
    expect(markup).toContain('把档案来源写成匿名寄到报社')
    expect(markup).toMatch(/role="checkbox" aria-checked="false"/)
    expect(markup).toContain('定位')
    expect(markup).toContain('编辑意见')
    expect(markup).toContain('忽略')
    expect(markup).toContain('aria-label="审稿意见 01，节奏，未选"')

    const selected = renderToStaticMarkup(<MobileFindingCard index={2} tag="人物" text="意见" selected onToggle={noop} />)
    expect(selected).toMatch(/role="checkbox" aria-checked="true"/)
    expect(selected).toContain('data-selected="true"')
    expect(selected).toContain('aria-label="审稿意见 02，人物，已选"')

    const unlocatable = renderToStaticMarkup(<MobileFindingCard index={3} tag="设定" text="意见" quote="原句" locatable={false} onLocate={noop} />)
    expect(unlocatable).toContain('原文已改动，无法定位')
    expect(unlocatable).toMatch(/disabled=""[^>]*>[\s\S]*?定位/)

    const ignored = renderToStaticMarkup(<MobileFindingCard index={4} tag="设定" text="意见" ignored onRestore={noop} onToggle={noop} />)
    expect(ignored).toContain('data-ignored="true"')
    expect(ignored).toContain('已忽略')
    expect(ignored).not.toContain('role="checkbox"')
    expect(ignored).toContain('恢复')
  })
})
