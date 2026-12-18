import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { ClipboardPaste, FileUp } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useLLMStore } from '../../stores/llm-store'
import { routeModelId } from '../../services/model-routing'
import { navigate } from '../../stores/navigation/navigation-intents'
import { useWorkflowStore, workflowResourceConflictMessage } from '../../stores/workflow-store'
import { selectPlanningMaterials, type PlanningMaterial } from '../../services/knowledge-service'
import { createPlanningMaterialCharacterExtractionWorkflow } from '../../services/workflows/planning-material-workflow'
import type { ModelProfile, ProjectSessionContext } from '../../shared/ipc-channels'
import { resolveWritingLanguage, writingLanguageText } from '../../shared/writing-language'
import { appErrorMessage } from '../../i18n/app-errors'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../project-session-gate'
import { Button } from '../ui/Button'
import { toast } from '../ui/Toast'
import { InkDialog } from '../stage/InkDialog'
import { MobileSheet } from '../mobile/MobileSheet'
import { useMobilePresentation } from '../stage/chapter/use-mobile-presentation'
import '../../styles/mobile-dialogs.css'

interface Props { projectKey: string; disabled?: boolean }

interface ImportDraft {
  source: string
  files: PlanningMaterial[]
}

const importDraftListeners = new Set<() => void>()
const EMPTY_IMPORT_DRAFT: ImportDraft = { source: '', files: [] }
let activeImportSessionKey: string | null = null
let activeImportDraft: ImportDraft = EMPTY_IMPORT_DRAFT

function importSessionKey(session: ProjectSessionContext): string {
  return `${session.projectId}:${session.leaseId}:${session.projectPath}`
}

function notifyImportDraftListeners(): void {
  for (const listener of importDraftListeners) listener()
}

function readImportDraft(key: string): ImportDraft {
  return activeImportSessionKey === key ? activeImportDraft : EMPTY_IMPORT_DRAFT
}

function activateImportSession(key: string): void {
  if (activeImportSessionKey === key) return
  activeImportSessionKey = key
  activeImportDraft = EMPTY_IMPORT_DRAFT
  notifyImportDraftListeners()
}

function writeImportDraft(key: string, draft: ImportDraft): void {
  if (activeImportSessionKey !== key) return
  activeImportDraft = draft
  notifyImportDraftListeners()
}

function clearImportDraftIfCurrent(key: string, expectedDraft: ImportDraft): void {
  if (activeImportSessionKey !== key || activeImportDraft !== expectedDraft) return
  activeImportDraft = EMPTY_IMPORT_DRAFT
  notifyImportDraftListeners()
}

function subscribeImportDraft(listener: () => void): () => void {
  importDraftListeners.add(listener)
  return () => importDraftListeners.delete(listener)
}

export function CharacterCardImportButton(props: Props) {
  const project = useProjectStore(state => state.currentProject)
  const session = captureProjectSession(project)
  if (!session || !isProjectSessionPath(session, props.projectKey)) return null
  return <SessionImportButton key={JSON.stringify(session)} {...props} session={session} />
}

function SessionImportButton({ session, disabled }: Props & { session: ProjectSessionContext }) {
  const { locale, t, text } = useLocaleStore()
  const mobile = useMobilePresentation()
  const sessionKey = importSessionKey(session)
  const draft = useSyncExternalStore(
    subscribeImportDraft,
    useCallback(() => readImportDraft(sessionKey), [sessionKey]),
  )
  useEffect(() => {
    activateImportSession(sessionKey)
  }, [sessionKey])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sheetError, setSheetError] = useState('')
  const label = text('粘贴 / 导入角色卡', 'Paste or import cards', '貼り付け／インポート')

  function openDialog() {
    setSheetError('')
    setOpen(true)
  }

  function closeDialog() {
    if (busy) return
    setOpen(false)
    setConsent(null)
    setSheetError('')
  }

  async function chooseFiles() {
    const draftWhenSelected = draft
    setBusy(true)
    setSheetError('')
    try {
      const selected = await selectPlanningMaterials()
      if (isProjectSessionCurrent(session) && selected.length && readImportDraft(sessionKey) === draftWhenSelected) {
        writeImportDraft(sessionKey, { source: draftWhenSelected.source, files: selected })
      }
    } catch (error) {
      if (isProjectSessionCurrent(session)) {
        const message = appErrorMessage(currentInterfaceLocale(), error)
        setSheetError(message)
        toast.error(message)
      }
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  type Job = { submittedDraft: ImportDraft; materials: PlanningMaterial[]; model: ModelProfile }

  function prepare(): Job | null {
    if (busy || !isProjectSessionCurrent(session)) return null
    const submittedDraft = draft
    const materials = [...submittedDraft.files]
    const writingLanguage = resolveWritingLanguage(useProjectStore.getState().currentProject?.novelConfig.writingLanguage)
    if (submittedDraft.source.trim()) materials.push({ fileName: writingLanguageText(writingLanguage, '粘贴的角色卡.txt', 'Pasted character cards.txt'), text: submittedDraft.source })
    if (!materials.length) {
      setSheetError(text('请先粘贴角色卡全文，或选择至少一个资料文件。', 'Paste character-card text or choose at least one file first.', 'キャラクターカードの全文を貼り付けるか、資料ファイルを1つ以上選択してください。'))
      return null
    }
    const modelId = routeModelId('planning-material-character-extraction')
    const model = useLLMStore.getState().models.find(candidate => candidate.id === modelId)
    if (!model) {
      const message = t('error.generationModelMissing')
      setSheetError(message)
      toast.warning(message)
      return null
    }
    setSheetError('')
    return { submittedDraft, materials, model }
  }

  const consentText = (model: ModelProfile) => text(
    `粘贴和选中文件的全部文本会发到下面的模型端点，用来提取角色卡。提取后要你预览确认，才写入角色名单。\n\n模型：${model.name} (${model.modelName})\n端点：${model.baseUrl}\n\n是否发送并提取？`,
    `All pasted text and selected files will be sent to this model endpoint to extract character cards. Nothing is saved to the cast until you preview and confirm.\n\nModel: ${model.name} (${model.modelName})\nEndpoint: ${model.baseUrl}\n\nSend and extract?`,
    `貼り付けたテキストと選択したファイルの全文を、カードの抽出に使う以下のモデルに送信します。結果はプレビューで確認し、確定すると登場人物一覧に保存されます。\n\nモデル：${model.name}（${model.modelName}）\n送信先：${model.baseUrl}\n\n送信して抽出しますか？`,
  )

  async function send({ submittedDraft, materials, model }: Job) {
    const currentModel = useLLMStore.getState().models.find(candidate => candidate.id === model.id)
    if (!currentModel || currentModel.baseUrl !== model.baseUrl || currentModel.modelName !== model.modelName) {
      const message = text('模型配置已改变，请重新确认后发送。', 'The model configuration changed. Confirm again before sending.', 'モデル設定が変わりました。送信前にもう一度確認してください。')
      setSheetError(message)
      toast.warning(message)
      return
    }
    const workflow = createPlanningMaterialCharacterExtractionWorkflow({ projectSession: session, materials, generationModelId: model.id }, locale)
    const conflict = useWorkflowStore.getState().getResourceConflict(workflow)
    if (conflict) {
      const message = workflowResourceConflictMessage(locale, conflict.title)
      setSheetError(message)
      toast.warning(message)
      return
    }
    setOpen(false)
    setSheetError('')
    navigate({ kind: 'run', facet: 'tasks' })
    const runId = await useWorkflowStore.getState().startWorkflow(workflow, true)
    if (!isProjectSessionCurrent(session)) return
    const run = useWorkflowStore.getState().history.find(candidate => candidate.id === runId)
    const rejected = run?.status === 'completed' && run.characterProposalChoices
      && !run.characterProposalChoices.selections.some(choice => choice.action !== 'keep-unresolved')
    if (rejected) {
      const message = text('未采用任何角色，输入内容已保留。', 'No characters were adopted; your input was kept.', '採用された人物はいません。入力内容は残っています。')
      setSheetError(message)
      setOpen(true)
      toast.warning(message)
    } else if (run?.status === 'completed') {
      setSheetError('')
      clearImportDraftIfCurrent(sessionKey, submittedDraft)
      toast.success(text('角色卡已导入角色名单', 'Character cards imported into the cast', 'キャラクターカードを登場人物一覧に取り込みました'))
    } else {
      const message = text('导入未完成，输入内容已保留；请查看任务详情。', 'Import did not complete. Your input has been kept; check the task details.', 'インポートを完了できませんでした。入力内容は残っています。タスクの詳細を確認してください。')
      setSheetError(message)
      setOpen(true)
      toast.warning(message)
    }
  }

  async function guarded(task: () => Promise<void>) {
    setBusy(true)
    try {
      await task()
    } catch (error) {
      if (isProjectSessionCurrent(session)) {
        const message = appErrorMessage(currentInterfaceLocale(), error)
        setOpen(true)
        setSheetError(message)
        toast.error(message)
      }
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  const [consent, setConsent] = useState<Job | null>(null)
  const sendConsented = (job: Job) => guarded(async () => {
    setConsent(null)
    await send(job)
  })

  const title = consent ? text('AI 提取角色卡', 'AI character-card extraction', 'AIでカードを抽出') : label
  const description = consent
    ? <span className="cast-import-consent">{consentText(consent.model)}</span>
    : text('粘贴完整角色卡，或选择资料文件。AI 提取后由你预览确认，不会自动保存。', 'Paste full character cards or choose files. Preview and confirm the AI extraction before saving.', 'キャラクターカードの全文を貼り付けるか、資料ファイルを選択してください。AIの抽出結果は、プレビューで確認して確定すると保存されます。')
  const footer = consent
    ? <>
      <Button key="consent-back" variant="secondary" autoFocus disabled={busy} onClick={() => { setSheetError(''); setConsent(null) }}>{text('返回', 'Back', '戻る')}</Button>
      <Button key="consent-send" variant="primary" disabled={busy} onClick={event => { if (event.detail <= 1) void sendConsented(consent) }}>{text('发送并提取', 'Send and extract', '送信して抽出')}</Button>
    </>
    : <>
      <Button key="source-close" variant="secondary" disabled={busy} onClick={closeDialog}>{text('暂不导入', 'Not now', 'キャンセル')}</Button>
      <Button key="source-extract" variant="primary" disabled={busy || (!draft.source.trim() && !draft.files.length)} onClick={() => setConsent(prepare())}>{busy ? text('处理中…', 'Working…', '処理中…') : text('AI 提取并预览', 'Extract and preview with AI', 'AIで抽出・プレビュー')}</Button>
    </>
  const sourceBody = !consent && <>
    <textarea className="pi-input cast-import-source" aria-label={text('角色卡全文', 'Full character-card text', 'キャラクターカードの全文')} value={draft.source} onChange={event => {
      setSheetError('')
      writeImportDraft(sessionKey, { source: event.target.value, files: draft.files })
    }} disabled={busy} rows={9} />
    <div className="cast-import-files">
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void chooseFiles()}><FileUp size={14} aria-hidden />{text('选择文件', 'Choose files', 'ファイルを選択')}</Button>
      {draft.files.length > 0 && <>
        <span className="cast-import-names">{draft.files.map(file => file.fileName).join(text('、', ', ', '、'))}</span>
        <Button variant="text" size="sm" disabled={busy} onClick={() => { setSheetError(''); writeImportDraft(sessionKey, { source: draft.source, files: [] }) }}>{text('清除文件', 'Clear files', '選択を解除')}</Button>
      </>}
    </div>
  </>

  return <>
    <Button variant="secondary" size="sm" className="pk-m-cast-import-trigger" disabled={disabled || busy} onClick={openDialog}><ClipboardPaste size={14} aria-hidden />{label}</Button>
    {mobile ? (
      <MobileSheet
        open={open}
        onClose={closeDialog}
        title={title}
        subtitle={consent
          ? text('第 2 步，共 2 步 · 发送前确认', 'Step 2 of 2 · Confirm before sending', 'ステップ 2/2 · 送信前の確認')
          : text('第 1 步，共 2 步 · 粘贴或选择资料', 'Step 1 of 2 · Paste or choose files', 'ステップ 1/2 · 貼り付けまたはファイル選択')}
        size="tall"
        className="pk-m-dialog-sheet pk-m-cast-import-sheet"
        bodyClassName="pk-m-dialog-sheet-body pk-m-cast-import-body"
        dismissOnScrim={false}
        footer={footer}
      >
        <p className="cast-import-description">{description}</p>
        {sheetError && <p className="pk-m-cast-import-error" role="alert">{sheetError}</p>}
        {sourceBody}
      </MobileSheet>
    ) : (
      <InkDialog
        open={open}
        onOpenChange={value => { if (!busy) { setOpen(value); setConsent(null); setSheetError('') } }}
        keepOnOutsideClick
        title={title}
        description={description}
        footer={footer}
      >
        {sourceBody}
      </InkDialog>
    )}
  </>
}
