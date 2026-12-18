import { useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronLeft, Ellipsis, Save, UserRound } from 'lucide-react'
import { CHARACTER_ROLES, getCharacterRoleLabels } from '../../../shared/character-role'
import { relationshipStorageFromEditor } from '../../../shared/relationship-presentation'
import { useCharacterStore, type CharacterCard } from '../../../stores/character-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { authorStateEdit, CHARACTER_STATE_FIELDS, stateFieldView } from '../../editor/character-state-fields'
import RelationshipGraph from '../../editor/RelationshipGraph'
import { useCharacterAvatar } from '../../editor/use-character-avatar'
import { useCharacterProfile } from '../../editor/use-character-profile'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { EmptyState } from '../../ui/EmptyState'
import { Menu } from '../../ui/Menu'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { pluralEn } from '../../../shared/plural-en'
import { useMobileShell } from '../use-mobile-shell'
import FinalizedRelations from './FinalizedRelations'
import CharacterTimeline, { StateChapterNote } from './CharacterTimeline'
import { useCharacterTimeline } from './use-character-timeline'
import '../../../styles/mobile-architecture.css'

type ProfileView = 'edit' | 'state' | 'graph'
type MobileView = 'edit' | 'state' | 'relations' | 'timeline'
type TextField = Exclude<keyof CharacterCard, 'name' | 'characterId' | 'role' | 'currentState'>

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="cast-field">
      <div className="cast-field-label">
        <label htmlFor={id}>{label}</label>
        {hint && <span className="cast-field-hint">{hint}</span>}
      </div>
      {children(id)}
    </div>
  )
}

export default function CharacterProfile({ projectKey, onBack }: { projectKey: string; onBack?: () => void }) {
  const text = useLocaleStore(s => s.text)
  const mobile = useMobileShell()
  const profile = useCharacterProfile(projectKey)
  const currentDerivedFields = useCharacterStore(s => s.currentDerivedFields)
  const { characters, selectedId, selectedCard: card, dataReady, identityBusy } = profile
  const [view, setView] = useState<ProfileView>('edit')
  const [mobileView, setMobileView] = useState<MobileView>('edit')
  const [confirming, setConfirming] = useState<'selected' | 'all' | null>(null)
  const [timelineOpen, setTimelineOpen] = useState(false)
  const editActive = mobile ? mobileView === 'edit' : view === 'edit'
  const avatar = useCharacterAvatar(card?.characterId ?? null, dataReady && editActive)
  const timelineEnabled = mobile ? mobileView !== 'edit' : view !== 'graph'
  const { timeline, reload: reloadTimeline } = useCharacterTimeline(card?.characterId, dataReady && timelineEnabled)
  const roleText = (role: unknown) => {
    const { zhCN, enUS, jaJP } = getCharacterRoleLabels(role)
    return text(zhCN, enUS, jaJP)
  }
  const name = card?.name || text('未命名', 'Untitled', '無題')
  const chapterNoteShown = (mobile ? mobileView === 'state' : view === 'state') && profile.stateDirty && timeline.status === 'ready'
  const { setStateEffectiveChapter } = profile
  useEffect(() => {
    if (!chapterNoteShown) setStateEffectiveChapter(undefined)
  }, [chapterNoteShown, setStateEffectiveChapter])

  const confirmDelete = async () => {
    const scope = confirming
    if (!scope) return
    const session = profile.beginDelete(scope)
    if (!session) return
    if (scope === 'selected') await profile.deleteSelected(session)
    else await profile.deleteAll(session)
  }

  const textArea = (field: TextField, label: string, rows: number, hint?: string) => (
    <Field label={label} hint={hint}>
      {id => (
        <textarea id={id} className="pi-input cast-input cast-textarea" rows={rows}
          value={card?.[field] ?? ''} onChange={event => profile.updateCurrentField(selectedId!, field, event.target.value)} />
      )}
    </Field>
  )

  const viewOptions = [
    { value: 'edit' as const, label: text('基础设定', 'Profile', '基本設定') },
    { value: 'state' as const, label: text('当前状态', 'Current state', '現在の状態') },
    { value: 'graph' as const, label: text('关系图谱', 'Relationship graph', '人物相関図') },
  ]

  const mobileViewOptions = [
    { value: 'edit' as const, label: text('基础设定', 'Profile', '基本設定') },
    { value: 'state' as const, label: text('当前状态', 'Current state', '現在の状態') },
    { value: 'relations' as const, label: text('关系', 'Relations', '関係') },
    { value: 'timeline' as const, label: text('时间线', 'Timeline', 'タイムライン') },
  ]

  const menu = (
    <Menu
      label={text('角色的更多操作', 'More for this character', '人物のその他の操作')}
      icon={<Ellipsis size={16} aria-hidden />}
      align="end"
      groups={[{ id: 'danger', label: text('危险', 'Danger', '危険な操作'), tone: 'danger', items: [
        ...(card ? [{ id: 'delete', label: text(`删除角色「${name}」…`, `Delete “${name}”…`, `人物「${name}」を削除…`), disabled: identityBusy || !dataReady, onSelect: () => setConfirming('selected') }] : []),
        { id: 'delete-all', label: text('删除全部角色与关系…', 'Delete all characters and relationships…', 'すべての人物と関係を削除…'), disabled: identityBusy || !dataReady || characters.length === 0, onSelect: () => setConfirming('all') },
      ] }]}
    />
  )

  const stateNote = chapterNoteShown
    ? <StateChapterNote range={timeline.chapterRange} disabled={profile.saving} onChange={setStateEffectiveChapter} />
    : <span className="cast-view-note">{text('定稿后由 AI 按章节更新，也可以手动修正', 'Updated by AI after each finalized chapter; you can correct it by hand', '各章の定稿後にAIが更新します。手動でも修正できます。')}</span>

  const relationshipField = card ? (
    <Field label={text('关系网', 'Relationships', '人間関係')} hint={text('每行一位', 'One per line', '1行に1人')}>
      {id => (
        <>
        <textarea id={id} className="pi-input cast-input cast-textarea" rows={mobile ? 5 : 3} value={profile.relationshipEditorText} readOnly={identityBusy && !profile.saving}
          placeholder={text('例如：陆云飞：竞争对手（权力斗争）', 'For example: Lu Yunfei: rival (power struggle)', '例：陸雲飛：ライバル（権力争い）')}
          onChange={event => profile.updateCurrentField(selectedId!, 'relationships', relationshipStorageFromEditor(event.target.value, {
            identities: characters, selfCharacterId: card.characterId, selfName: card.name, previousStorage: card.relationships,
          }))} />
        {card.characterId && !card.characterId.startsWith('draft:') && <FinalizedRelations key={card.characterId} timeline={timeline} characterId={card.characterId} projectKey={projectKey} disabled={identityBusy || profile.saving} onStale={reloadTimeline} />}
        </>
      )}
    </Field>
  ) : null

  const emptyState = (
    <EmptyState
      icon={<UserRound size={22} aria-hidden />}
      heading={profile.lastError ? text('角色读取失败', 'Could not load characters', '人物を読み込めませんでした。') : text('选一位角色', 'Pick a character', '人物を選ぶ')}
      description={profile.lastError ?? text('在左侧名单里选一位角色查看和编辑档案，或新建一位。', 'Choose someone from the cast on the left, or add a new character.', '左の一覧から人物を選ぶと、プロフィールを表示・編集できます。人物を追加することもできます。')}
      action={<Button variant="secondary" disabled={identityBusy || !dataReady} onClick={() => useCharacterStore.getState().addCharacter()}>{text('新建角色', 'New character', '人物を追加')}</Button>}
    />
  )

  const baseGrid = card ? (
    <div className="cast-grid">
      <div className="cast-row-fields">
        <Field label={text('姓名', 'Name', '名前')}>
          {id => <input id={id} className="pi-input cast-input" value={card.name} disabled={identityBusy}
            onChange={event => profile.renameCurrentCharacter(selectedId!, event.target.value)} />}
        </Field>
        <Field label={text('性别', 'Gender', '性別')}>
          {id => <input id={id} className="pi-input cast-input" value={card.gender} onChange={event => profile.updateCurrentField(selectedId!, 'gender', event.target.value)} />}
        </Field>
        <Field label={text('年龄', 'Age', '年齢')}>
          {id => <input id={id} className="pi-input cast-input" value={card.age} onChange={event => profile.updateCurrentField(selectedId!, 'age', event.target.value)} />}
        </Field>
        <Field label={text('定位', 'Role', '役割')}>
          {id => (
            <select id={id} className="pi-input cast-input cast-select" value={card.role}
              onChange={event => profile.updateCurrentField(selectedId!, 'role', event.target.value as CharacterCard['role'])}>
              {CHARACTER_ROLES.map(role => <option key={role} value={role}>{roleText(role)}</option>)}
            </select>
          )}
        </Field>
      </div>
      {textArea('appearance', text('外貌', 'Appearance', '外見'), 3)}
      {textArea('personality', text('性格', 'Personality', '性格'), 3)}
      {textArea('background', text('背景', 'Background', '背景'), 4)}
      {textArea('motivation', text('动机', 'Motivation', '動機'), 3)}
      {textArea('abilities', text('能力', 'Abilities', '能力'), 3)}
      {mobile ? null : relationshipField}
      {textArea('arc', text('成长轨迹', 'Character arc', '成長の軌跡'), 3)}
      {textArea('notes', text('备注', 'Notes', 'メモ'), 3, text('须在某章正文里明示的，另起一行写【第N章必现】具体要求', 'For a must-show requirement, use its own line: 【第N章必现】specific requirement', '特定の章の本文に必ず書く内容は、別の行に「【第N章必现】具体的な要件」と入力してください。'))}
    </div>
  ) : null

  const stateBody = card ? (
    <>
    <CharacterTimeline timeline={timeline} open={timelineOpen} onOpenChange={setTimelineOpen} />
    <div className="cast-grid">
      {CHARACTER_STATE_FIELDS.map(([field, zh, en, ja]) => {
        const state = stateFieldView(card, field, currentDerivedFields)
        const source = {
          historical: text('历史派生（非当前）', 'Historical derived value (not current)', '過去の定稿に基づく値（現在は無効）'),
          author: text('作者输入', 'Author input', '作者が入力'),
          derived: text('定稿派生', 'Derived from finalized prose', '定稿に基づく値'),
          unknown: text('来源未知', 'Unknown source', '出所不明'),
        }[state.source]
        return (
          <Field key={field} label={text(zh, en, ja)} hint={source}>
            {id => (
              <>
                <textarea id={id} className="pi-input cast-input cast-textarea" rows={2} value={state.value}
                  onChange={event => profile.updateCurrentField(selectedId!, 'currentState', authorStateEdit(card, field, event.target.value))} />
                {state.history && <p className="cast-field-history">{text('历史记录（来源已失效或未核验）：', 'History (source invalid or unverified): ', '履歴（参照元が無効または未確認）：')}{state.history}</p>}
              </>
            )}
          </Field>
        )
      })}
    </div>
    </>
  ) : null

  const desktopBody = view === 'graph' ? (
    <div className="cast-graph">
      <RelationshipGraph
        characters={characters}
        selectedCharacterId={selectedId}
        onOpenCharacter={characterId => {
          useCharacterStore.getState().setSelectedId(characterId)
          setView('edit')
        }}
      />
    </div>
  ) : !card ? emptyState : view === 'state' ? stateBody : baseGrid

  const mobileBody = !card ? emptyState : mobileView === 'edit' ? baseGrid : mobileView === 'state' ? (
    <>
      <div className="pk-ma-state-note">{stateNote}</div>
      {stateBody}
    </>
  ) : mobileView === 'relations' ? (
    <div className="pk-ma-rel-tab">{relationshipField}</div>
  ) : (
    <div className="pk-ma-timeline-tab">
      <CharacterTimeline timeline={timeline} open onOpenChange={() => {}} variant="full" />
    </div>
  )

  return (
    <section className={mobile ? 'cast-profile pk-ma-profile' : 'cast-profile'} aria-label={text('角色档案', 'Character profile', '人物のプロフィール')}>
      {mobile && onBack && (
        <div className="pk-ma-detail-bar">
          <button type="button" className="pk-ma-back-btn" onClick={onBack}>
            <ChevronLeft size={18} aria-hidden />
            {text('角色名单', 'Cast list', '登場人物一覧')}
          </button>
        </div>
      )}
      {card ? (
        <header className="cast-profile-head">
          {avatar.avatarUrl
            ? <img className="cast-profile-avatar" src={avatar.avatarUrl} alt={text(`${name}头像`, `${name} avatar`, `${name}のアバター`)} />
            : <span className="cast-profile-avatar" aria-hidden>{Array.from(card.name || '?')[0]}</span>}
          <div className="cast-profile-heading">
            <div className="cast-profile-titleline">
              <h1 className="cast-profile-name">{name}</h1>
              <span className="cast-role-badge">{roleText(card.role)}</span>
            </div>
            {card.currentState && card.currentState.updatedAtChapter > 0 && (
              <p className="cast-profile-sub">{text(`第 ${card.currentState.updatedAtChapter} 章更新了当前状态`, `Current state updated in chapter ${card.currentState.updatedAtChapter}`, `第${card.currentState.updatedAtChapter}章で現在の状態を更新しました。`)}</p>
            )}
            {editActive && <div className="cast-avatar-actions">
              <Button variant="text" size="sm" disabled={avatar.busy || !card.characterId || card.characterId.startsWith('draft:')} onClick={() => { void avatar.chooseAvatar() }}>
                {avatar.avatarUrl ? text('更换头像', 'Replace avatar', 'アバターを変更') : text('选择头像', 'Choose avatar', 'アバターを選択')}
              </Button>
              {avatar.avatarUrl && <Button variant="text" size="sm" disabled={avatar.busy} onClick={avatar.stageRemoval}>{text('移除头像', 'Remove avatar', 'アバターを削除')}</Button>}
              {avatar.staged && <Button variant="text" size="sm" disabled={avatar.busy} onClick={avatar.discardStaged}>{text('取消头像更改', 'Discard avatar change', 'アバターの変更を取り消す')}</Button>}
            </div>}
            {editActive && (!card.characterId || card.characterId.startsWith('draft:')) && <p className="cast-profile-note">{text('先保存角色，再选择头像。', 'Save the character before choosing an avatar.', '人物を保存してからアバターを選択してください。')}</p>}
            {avatar.staged && <p className="cast-profile-note">{text('头像更改在保存角色时提交。', 'The avatar change is committed when you save the character.', 'アバターの変更は人物の保存時に反映されます。')}</p>}
            {avatar.notice && <p className="cast-profile-error" role="alert">{avatar.notice}</p>}
            {profile.saveError && <p className="cast-profile-error" role="alert">{profile.saveError}</p>}
          </div>
          <div className="cast-profile-actions">
            <span className="cast-save-state" aria-live="polite">
              {profile.saving ? text('保存中…', 'Saving…', '保存中…') : profile.saveOutcome === 'failed' ? text('保存失败', 'Save failed', '保存に失敗しました。') : profile.dirty ? text('未保存', 'Unsaved', '未保存') : profile.saveOutcome === 'saved' ? text('已保存', 'Saved', '保存済み') : ''}
            </span>
            {menu}
            <Button variant="primary" disabled={identityBusy || !dataReady || profile.saving} onClick={() => { void profile.handleSave() }}>
              <Save size={14} aria-hidden />{text('保存角色', 'Save character', '人物を保存')}
            </Button>
          </div>
        </header>
      ) : (
        <header className="cast-profile-head">
          <div className="cast-profile-heading"><h1 className="cast-profile-name">{text('角色档案', 'Character profile', '人物のプロフィール')}</h1></div>
          <div className="cast-profile-actions">{menu}</div>
        </header>
      )}

      {mobile ? (
        <>
          <div className="cast-view-switch pk-ma-char-tabs">
            <SegmentedControl label={text('档案视图', 'Profile view', 'プロフィールの表示切り替え')} options={mobileViewOptions} value={mobileView} onChange={setMobileView} />
          </div>
          <div className="cast-profile-body pk-ma-profile-body">{mobileBody}</div>
        </>
      ) : (
        <>
          <div className="cast-view-switch">
            <SegmentedControl label={text('档案视图', 'Profile view', 'プロフィールの表示切り替え')} options={viewOptions} value={view} onChange={setView} />
            {view === 'state' && card && stateNote}
          </div>
          <div className="cast-profile-body">{desktopBody}</div>
        </>
      )}

      <DangerConfirm
        open={confirming !== null}
        onOpenChange={open => { if (!open) setConfirming(null) }}
        title={confirming === 'all' ? text('删除全部角色与关系？', 'Delete all characters and relationships?', 'すべての人物と関係を削除しますか？') : text(`删除角色「${name}」？`, `Delete “${name}”?`, `人物「${name}」を削除しますか？`)}
        consequence={confirming === 'all'
          ? text(`将删除全部 ${characters.length} 位角色及其关系，角色名单全文与关系图谱随之清空。`, `${characters.length === 1 ? 'The only character and its relationships' : `All ${characters.length} ${pluralEn(characters.length, 'character')} and their relationships`} will be deleted. The cast text and the relationship graph are cleared with them.`, `${characters.length}人全員とその関係を削除します。登場人物一覧の全文と人物相関図も空になります。`)
          : text(`将从角色名单删除「${name}」和它的档案。`, `“${name}” and their profile will be removed from the cast.`, `登場人物一覧から「${name}」とそのプロフィールを削除します。`)}
        recoverability={text('删除后无法撤销；做过项目备份的，可以从备份恢复。', 'This cannot be undone. If you made a project backup, you can restore from it.', '削除は取り消せません。プロジェクトのバックアップがあれば復元できます。')}
        confirmLabel={confirming === 'all' ? text('删除全部', 'Delete all', 'すべて削除') : text('删除角色', 'Delete character', '人物を削除')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        onConfirm={() => { void confirmDelete() }}
      />
    </section>
  )
}
