import { useEffect, useState } from 'react'
import { ChevronRight, Code2, FileText, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useLocaleStore } from '../../../stores/locale-store'
import { MobileDialogFrame } from '../../mobile/MobileDialogFrame'
import { Button } from '../../ui/Button'
import '../../../styles/mobile-polish.css'

type Copy = readonly [string, string, string]

export type LegalEntryId = 'licenses' | 'privacy' | 'source'

interface LegalDocumentSpec {
  /** 部署脚本放在 app.www 根目录的合规文档文件名（与相对 URL 一致） */
  file: 'LICENSE' | 'NOTICES.md' | 'PRIVACY.md' | 'SOURCE_OFFER.md'
  heading: Copy
}

interface LegalEntrySpec {
  id: LegalEntryId
  icon: LucideIcon
  title: Copy
  desc: Copy
  docs: readonly LegalDocumentSpec[]
}

const LEGAL_ENTRIES: readonly LegalEntrySpec[] = [
  {
    id: 'licenses',
    icon: ShieldCheck,
    title: ['许可与第三方声明', 'Licenses & third-party notices', 'ライセンスと第三者への通知'],
    desc: [
      'GPL-3.0 许可全文、第三方组件与字体声明',
      'GPL-3.0 license text, third-party components and fonts',
      'GPL-3.0 ライセンス全文、第三者のコンポーネントとフォント',
    ],
    docs: [
      { file: 'LICENSE', heading: ['GPL-3.0 许可全文', 'GPL-3.0 license text', 'GPL-3.0 ライセンス全文'] },
      { file: 'NOTICES.md', heading: ['第三方声明', 'Third-party notices', '第三者への通知'] },
    ],
  },
  {
    id: 'privacy',
    icon: FileText,
    title: ['隐私政策', 'Privacy policy', 'プライバシーポリシー'],
    desc: [
      '本地存储、云端模型与数据流向说明',
      'Local storage, cloud models and data flows',
      'ローカル保存、クラウドモデル、データの流れ',
    ],
    docs: [
      { file: 'PRIVACY.md', heading: ['隐私政策', 'Privacy policy', 'プライバシーポリシー'] },
    ],
  },
  {
    id: 'source',
    icon: Code2,
    title: ['源码提供', 'Source code offer', 'ソースコードの提供'],
    desc: [
      'GPL-3.0 对应源码的获取方式与修改声明',
      'How to obtain the corresponding source under GPL-3.0, and our modification notice',
      'GPL-3.0 対応ソースの入手方法と変更の告知',
    ],
    docs: [
      { file: 'SOURCE_OFFER.md', heading: ['源码提供说明', 'Source code offer', 'ソースコード提供の説明'] },
    ],
  },
]

type DocumentState =
  | { status: 'loading' }
  | { status: 'ready'; content: string }
  | { status: 'error'; detail: string }

function describeLoadFailure(file: string, detail: string, text: (zh: string, en: string, ja: string) => string): string {
  if (detail.startsWith('HTTP ')) {
    const status = detail.slice('HTTP '.length)
    return text(
      `未能读取 ${file}：服务器返回 ${status}。文件可能没有随应用一起打包。`,
      `Could not read ${file}: the server returned ${status}. The file may not be bundled with the app.`,
      `${file} を読み込めませんでした：サーバーが ${status} を返しました。アプリに同梱されていない可能性があります。`,
    )
  }
  if (detail === 'EMPTY') {
    return text(
      `未能读取 ${file}：文件内容为空。`,
      `Could not read ${file}: the file is empty.`,
      `${file} を読み込めませんでした：ファイルの内容が空です。`,
    )
  }
  return text(
    `未能读取 ${file}：读取失败，请确认文件已随应用一起打包后重试。`,
    `Could not read ${file}: the request failed. Check that the file is bundled with the app and try again.`,
    `${file} を読み込めませんでした：読み込みに失敗しました。ファイルがアプリに同梱されているか確認して再試行してください。`,
  )
}

function LegalDocument({ doc }: { doc: LegalDocumentSpec }) {
  const text = useLocaleStore(s => s.text)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<DocumentState>({ status: 'loading' })

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const response = await fetch(`./${doc.file}`)
        if (!response.ok) {
          if (active) setState({ status: 'error', detail: `HTTP ${response.status}` })
          return
        }
        const content = await response.text()
        if (!active) return
        if (!content.trim()) setState({ status: 'error', detail: 'EMPTY' })
        else setState({ status: 'ready', content })
      } catch {
        if (active) setState({ status: 'error', detail: 'FETCH_FAILED' })
      }
    })()
    return () => { active = false }
  }, [doc.file, attempt])

  const retry = () => {
    setState({ status: 'loading' })
    setAttempt(value => value + 1)
  }

  const heading = text(...doc.heading)
  return (
    <section className="pk-mlegal-doc" data-file={doc.file} aria-label={`${heading}（${doc.file}）`}>
      <h3 className="pk-mlegal-doc-title">
        <span>{heading}</span>
        <span className="pk-mlegal-doc-file">{doc.file}</span>
      </h3>
      {state.status === 'loading' && (
        <p className="pk-mlegal-status" role="status">{text('正在读取…', 'Loading…', '読み込み中…')}</p>
      )}
      {state.status === 'error' && (
        <div className="pk-mlegal-error">
          <p className="pk-mlegal-error-text" role="alert">{describeLoadFailure(doc.file, state.detail, text)}</p>
          <Button variant="secondary" size="sm" onClick={retry}>
            {text('重试', 'Retry', '再試行')}
          </Button>
        </div>
      )}
      {state.status === 'ready' && (
        <pre
          className="pk-mlegal-text"
          tabIndex={0}
          aria-label={text(`${doc.file} 内容`, `${doc.file} contents`, `${doc.file} の内容`)}
        >{state.content}</pre>
      )}
    </section>
  )
}

/**
 * G-05 / D3-4n：「关于与更新」的许可、隐私与源码子页入口。
 * - 入口固定在 AboutSection 的 UpdateSettings 之后（不复用 .stage-set-row-title，保持既有桌面断言不变）；
 * - 内容通过 fetch('./LICENSE' / './NOTICES.md' / './PRIVACY.md' / './SOURCE_OFFER.md') 读取，
 *   失败（404 / 非 2xx / 空文件 / 抛错）显示可读错误 + 重试，不编造正文；
 * - 呈现走 MobileDialogFrame：移动壳 = MobileSheet 底部抽屉（长文换行 + 滚动），桌面 = InkDialog。
 */
export function AboutLegalDocuments() {
  const text = useLocaleStore(s => s.text)
  const [openId, setOpenId] = useState<LegalEntryId | null>(null)
  const entry = LEGAL_ENTRIES.find(item => item.id === openId) ?? null

  return (
    <section className="pk-mlegal-entries" aria-label={text('许可、隐私与源码', 'Licenses, privacy and source', 'ライセンス、プライバシー、ソース')}>
      {LEGAL_ENTRIES.map((item) => {
        const Icon = item.icon
        return (
          <button
            key={item.id}
            type="button"
            className="pk-mlegal-entry"
            data-legal-entry={item.id}
            onClick={() => setOpenId(item.id)}
          >
            <span className="pk-mlegal-entry-icon" aria-hidden="true"><Icon /></span>
            <span className="pk-mlegal-entry-text">
              <span className="pk-mlegal-entry-title">{text(...item.title)}</span>
              <span className="pk-mlegal-entry-desc">{text(...item.desc)}</span>
            </span>
            <ChevronRight className="pk-mlegal-entry-chevron" aria-hidden="true" />
          </button>
        )
      })}
      {entry && (
        <MobileDialogFrame
          open
          onOpenChange={open => { if (!open) setOpenId(null) }}
          onClose={() => setOpenId(null)}
          title={text(...entry.title)}
          description={text(...entry.desc)}
          sheetSubtitle={entry.docs.map(doc => doc.file).join(' · ')}
          sheetClassName="pk-mlegal-sheet"
          bodyClassName="pk-mlegal-body"
          footer={(
            <Button variant="secondary" className="pk-mlegal-close" onClick={() => setOpenId(null)}>
              {text('关闭', 'Close', '閉じる')}
            </Button>
          )}
        >
          <div className="pk-mlegal-docs">
            {entry.docs.map(doc => <LegalDocument key={`${entry.id}:${doc.file}`} doc={doc} />)}
          </div>
        </MobileDialogFrame>
      )}
    </section>
  )
}

export default AboutLegalDocuments
