import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronDown } from 'lucide-react'
import '../../../styles/mobile-settings.css'
import { MobileSheet } from '../../mobile/MobileSheet'
import { useLayoutStore, type SettingsSection } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import ProjectBackupPanel from '../../backups/ProjectBackupPanel'
import ProjectSettingsLock from '../../settings/ProjectSettingsLock'
import PromptSettings from '../../settings/PromptSettings'
import SkillSettings from '../../settings/SkillSettings'
import { leaveSettings, showSettingsPage, settleSettingsLeave, useSettingsLeave, useSettingsLeaveHost, type SettingsLeaveKind } from '../../settings/unsaved-settings'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { ErrorBoundary } from '../../ErrorBoundary'
import KnowledgeIndexSection from '../knowledge/KnowledgeIndexSection'
import { isComposing, isModalOpen } from '../shortcut-keys'
import AboutSection from './AboutSection'
import AppearanceSection from './AppearanceSection'
import DataStorageSection from './DataStorageSection'
import ModelsSection from './ModelsSection'
import RerankSection from './RerankSection'
import ProxySection from './ProxySection'
import StageModelsSection from './StageModelsSection'
import { REQUIRED, requiredMark, SETTINGS_GROUPS, SETTINGS_PAGES, STORAGE_PAGE, type SettingsPageSpec } from './settings-pages'

interface RequiredState {
  missing: boolean
  label: string
}

function useRequiredState(spec: SettingsPageSpec): RequiredState | null {
  const text = useLocaleStore(s => s.text)
  const mark = useLLMStore(s => requiredMark(spec, s))
  return mark && { missing: mark !== REQUIRED, label: text(...mark) }
}

function RequiredMark({ state, decorative }: { state: RequiredState; decorative?: boolean }) {
  return <span className="stage-set-required" data-missing={state.missing || undefined} aria-hidden={decorative || undefined}>{state.label}</span>
}

function SettingsLink({ spec, current }: { spec: SettingsPageSpec; current: SettingsSection }) {
  const text = useLocaleStore(s => s.text)
  const required = useRequiredState(spec)
  return (
    <button
      type="button"
      className="stage-set-link"
      aria-current={spec.id === current ? 'page' : undefined}
      aria-description={required?.label}
      onClick={() => { if (spec.id !== current) showSettingsPage(spec.id) }}
    >
      <span className="stage-set-link-name">{text(...spec.name)}</span>
      {required && <RequiredMark state={required} decorative />}
    </button>
  )
}

function SettingsOption({ spec }: { spec: SettingsPageSpec }) {
  const text = useLocaleStore(s => s.text)
  const required = useRequiredState(spec)
  return <option value={spec.id}>{required ? `${text(...spec.name)} · ${required.label}` : text(...spec.name)}</option>
}

function specForPage(page: SettingsSection): SettingsPageSpec {
  return page === STORAGE_PAGE.id ? STORAGE_PAGE : SETTINGS_PAGES.find(candidate => candidate.id === page)!
}

/** 移动端选择器触发器上的当前页文案（与原生 select 选项一致，含「未配置」等状态） */
function CurrentPageLabel({ page }: { page: SettingsSection }) {
  const text = useLocaleStore(s => s.text)
  const spec = specForPage(page)
  const required = useRequiredState(spec)
  return <>{required ? `${text(...spec.name)} · ${required.label}` : text(...spec.name)}</>
}

function SettingsPagePickerRow({ spec, current, onSelect }: { spec: SettingsPageSpec; current: SettingsSection; onSelect: (id: SettingsSection) => void }) {
  const text = useLocaleStore(s => s.text)
  const required = useRequiredState(spec)
  const selected = spec.id === current
  return (
    <button
      type="button"
      className="pk-set-pages-item"
      data-current={selected || undefined}
      aria-current={selected ? 'page' : undefined}
      onClick={() => onSelect(spec.id)}
    >
      <span className="pk-set-pages-item-name">{text(...spec.name)}</span>
      {required && <span className="pk-set-pages-item-mark" data-missing={required.missing || undefined}>{required.label}</span>}
      {selected && <Check size={18} strokeWidth={2.2} className="pk-set-pages-item-check" aria-hidden="true" />}
    </button>
  )
}

/** 移动端设置页选择底部抽屉（替代 Android 原生 select 弹窗，纸墨风格分组列表） */
function SettingsPagePicker({ open, page, onClose }: { open: boolean; page: SettingsSection; onClose: () => void }) {
  const text = useLocaleStore(s => s.text)
  const choose = (id: SettingsSection) => {
    onClose()
    if (id !== page) showSettingsPage(id)
  }
  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={text('切换设置页', 'Switch settings page', '設定ページを切り替える')}
      className="pk-set-pages-sheet"
      bodyClassName="pk-set-pages-sheet-body"
    >
      <div className="pk-set-pages-groups">
        {SETTINGS_GROUPS.map(group => (
          <section key={group.id} className="pk-set-pages-group" aria-label={text(...group.name)}>
            <h3 className="pk-set-pages-group-title">{text(...group.name)}</h3>
            <div className="pk-set-pages-list">
              {group.pages.map(spec => (
                <SettingsPagePickerRow key={spec.id} spec={spec} current={page} onSelect={choose} />
              ))}
            </div>
          </section>
        ))}
        <section className="pk-set-pages-group" aria-label={text('数据', 'Data', 'データ')}>
          <h3 className="pk-set-pages-group-title">{text('数据', 'Data', 'データ')}</h3>
          <div className="pk-set-pages-list">
            <SettingsPagePickerRow spec={STORAGE_PAGE} current={page} onSelect={choose} />
          </div>
        </section>
      </div>
    </MobileSheet>
  )
}

function PageHeader({ page, action }: { page: SettingsSection; action?: ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const spec = SETTINGS_PAGES.find(candidate => candidate.id === page)!
  const required = useRequiredState(spec)
  return (
    <header className="stage-set-head">
      <div className="stage-set-head-text">
        <div className="stage-set-titleline">
          <h1 className="stage-set-title">{text(...spec.name)}</h1>
          {required && <RequiredMark state={required} />}
        </div>
        <p className="stage-set-lede">{text(...spec.lede)}</p>
      </div>
      {action}
    </header>
  )
}

function PageBody({ page }: { page: SettingsSection }) {
  switch (page) {
    case 'llm':
      return <ModelsSection purposes={['generation', 'refinement', 'summary']} header={action => <PageHeader page="llm" action={action} />} />
    case 'embedding':
      return (
        <>
          <ModelsSection purposes={['embedding']} header={action => <PageHeader page="embedding" action={action} />} />
          <RerankSection />
          <ProjectSettingsLock><KnowledgeIndexSection /></ProjectSettingsLock>
        </>
      )
    case 'appearance':
      return <><PageHeader page={page} /><AppearanceSection /></>
    case 'stage-models':
      return <><PageHeader page={page} /><StageModelsSection /></>
    case 'proxy':
      return <><PageHeader page={page} /><ProxySection /></>
    case 'prompts':
      return <><PageHeader page={page} /><ProjectSettingsLock><PromptSettings /></ProjectSettingsLock></>
    case 'skills':
      return <><PageHeader page={page} /><SkillSettings /></>
    case 'backup':
      return <><PageHeader page={page} /><ProjectSettingsLock><ProjectBackupPanel /></ProjectSettingsLock></>
    case 'about':
      return <><PageHeader page={page} /><AboutSection /></>
    case 'storage':
      return <><PageHeader page={page} /><DataStorageSection /></>
  }
}

const close = () => leaveSettings(() => useLayoutStore.getState().closeSettings())

const DISCARD_COPY: Record<SettingsLeaveKind, { consequence: readonly [string, string, string]; recoverability: readonly [string, string, string] }> = {
  leave: {
    consequence: ['这一页有还没保存的修改，离开后会丢失。', 'This page has changes that are not saved yet. Leaving discards them.', 'このページには未保存の変更があります。移動すると失われます。'],
    recoverability: ['丢弃后无法恢复。想保留就选「继续编辑」，先保存再离开。', 'This cannot be undone. Choose “Keep editing” and save first to keep them.', '破棄すると元に戻せません。残すには「編集を続ける」を選び、先に保存してください。'],
  },
  'switch-language': {
    consequence: ['这一页有还没保存的修改，切换后会丢失。', 'This page has changes that are not saved yet. Switching discards them.', 'このページには未保存の変更があります。切り替えると失われます。'],
    recoverability: ['丢弃后无法恢复。想保留就选「继续编辑」，先保存再切换。', 'This cannot be undone. Choose “Keep editing” and save first to keep them.', '破棄すると元に戻せません。残すには「編集を続ける」を選び、先に保存してください。'],
  },
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'password', 'number', 'tel'])

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)))

export default function StageSettings({ library }: { library: boolean }) {
  const text = useLocaleStore(s => s.text)
  const page = useLayoutStore(s => s.settingsSection)
  const pendingLeave = useSettingsLeave(s => s.pending)
  const discardCopy = DISCARD_COPY[useSettingsLeave(s => s.kind)]
  useSettingsLeaveHost()
  const bodyRef = useRef<HTMLDivElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposing(event) || isModalOpen() || isTyping(event.target)) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [page])

  return (
    <div className="stage-settings">
      <nav className="stage-set-nav" aria-label={text('设置分组', 'Settings sections', '設定グループ')}>
        <Button variant="text" size="sm" className="stage-set-back" onClick={close}>
          <ArrowLeft size={14} aria-hidden="true" />
          {library ? text('返回书房', 'Back to library', '本棚に戻る') : text('返回作品', 'Back to the book', '作品に戻る')}
        </Button>
        <div className="stage-set-pages-wrap">
          <select
            className="stage-select stage-set-pages"
            aria-label={text('切换设置页', 'Switch settings page', '設定ページを切り替える')}
            value={page}
            onChange={event => showSettingsPage(event.target.value as SettingsSection)}
          >
            {SETTINGS_GROUPS.map(group => (
              <optgroup key={group.id} label={text(...group.name)}>
                {group.pages.map(spec => <SettingsOption key={spec.id} spec={spec} />)}
              </optgroup>
            ))}
            <option value={STORAGE_PAGE.id}>{text(...STORAGE_PAGE.name)}</option>
          </select>
          <button
            type="button"
            className="stage-set-pages-trigger"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            aria-label={text('切换设置页', 'Switch settings page', '設定ページを切り替える')}
            onClick={() => setPickerOpen(true)}
          >
            <span className="stage-set-pages-trigger-label"><CurrentPageLabel page={page} /></span>
            <ChevronDown size={16} aria-hidden="true" className="stage-set-pages-trigger-chev" />
          </button>
        </div>
        <p className="stage-set-nav-title">{text('设置', 'Settings', '設定')}</p>
        {SETTINGS_GROUPS.map(group => (
          <div key={group.id} className="stage-set-group" role="group" aria-label={text(...group.name)}>
            <p className="stage-set-group-label" aria-hidden="true">{text(...group.name)}</p>
            {group.pages.map(spec => <SettingsLink key={spec.id} spec={spec} current={page} />)}
          </div>
        ))}
        <div className="stage-set-extra">
          <p className="stage-set-group-label" aria-hidden="true">{text('数据', 'Data', 'データ')}</p>
          <SettingsLink spec={STORAGE_PAGE} current={page} />
        </div>
      </nav>
      <div className="stage-set-body" ref={bodyRef}>
        <div className="stage-set-inner">
          <ErrorBoundary key={page} fallbackLabel={text('设置页渲染失败', 'Settings failed to render', '設定ページを表示できませんでした。')}>
            <PageBody page={page} />
          </ErrorBoundary>
        </div>
      </div>
      <DangerConfirm
        open={pendingLeave !== null}
        onOpenChange={open => { if (!open) settleSettingsLeave(false) }}
        title={text('放弃未保存的修改？', 'Discard unsaved changes?', '未保存の変更を破棄しますか？')}
        consequence={text(...discardCopy.consequence)}
        recoverability={text(...discardCopy.recoverability)}
        confirmLabel={text('放弃修改', 'Discard changes', '変更を破棄')}
        cancelLabel={text('继续编辑', 'Keep editing', '編集を続ける')}
        onConfirm={() => settleSettingsLeave(true)}
      />
      <SettingsPagePicker open={pickerOpen} page={page} onClose={() => setPickerOpen(false)} />
    </div>
  )
}
