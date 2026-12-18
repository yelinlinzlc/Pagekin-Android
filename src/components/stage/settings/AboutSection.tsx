import { Star } from 'lucide-react'
import { APP_BRAND } from '../../../shared/brand'
import { useLocaleStore } from '../../../stores/locale-store'
import { usePromptLedger } from '../../star-prompt/prompt-ledger'
import StarPromptStrip from '../../star-prompt/StarPromptStrip'
import { useOpenLink } from '../../star-prompt/use-open-link'
import { Button } from '../../ui/Button'
import UsageStatsRow from '../../usage-stats/UsageStatsRow'
import { UpdateSettings } from '../StageUpdate'
import { AboutLegalDocuments } from './AboutLegal'

function GitHubSupportRow() {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const { failed, open } = useOpenLink('official-homepage:open', () => undefined)

  return (
    <div className="stage-set-row">
      <div>
        <p className="stage-set-row-title">{text('在 GitHub 上支持本项目', 'Support this project on GitHub', 'GitHubでこのプロジェクトを応援する')}</p>
        <p className="stage-set-row-desc">{text(
          '本项目免费开源，Android 端独立重写。觉得好用，欢迎到项目仓库点个 Star；有问题或想法，也欢迎到仓库提 Issue。',
          'This project is free and open source, with an independent Android rewrite. If it helps you, give our repository a star; questions and ideas are welcome in the repository Issues.',
          'このプロジェクトは無料のオープンソースで、Android版は独立して書き直したものです。役に立ったら、リポジトリにStarを付けてください。質問やアイデアはIssuesへどうぞ。',
        )}</p>
        {failed && <p className="stage-set-error" role="alert">{t('error.officialHomepageOpenFailed')}</p>}
      </div>
      <div className="stage-set-row-ctl">
        <Button variant="secondary" size="sm" onClick={open}>
          <Star size={13} aria-hidden="true" />{text('去 GitHub 点 Star', 'Star on GitHub', 'GitHubでStarする')}
        </Button>
      </div>
    </div>
  )
}

function FollowSupportCard() {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const { failed, open } = useOpenLink('official-homepage:open', () => undefined)
  return (
    <section className="stage-set-row pk-about-follow" aria-label={text('关注与支持', 'Follow & support', 'フォローと支援')}>
      <div>
        <p className="stage-set-row-title">{text('关注与支持', 'Follow & support', 'フォローと支援')}</p>
        <p className="stage-set-row-desc">{text(
          '维护者：霖 · 抖音号 YelinMoon · 邮箱 3497683510@qq.com · 仓库 github.com/yelinlinzlc/Pagekin-Android。感谢支持，赞赏完全自愿。',
          'Maintainer: Lin · Douyin ID YelinMoon · Email 3497683510@qq.com · Repo github.com/yelinlinzlc/Pagekin-Android. Support is completely optional.',
          'メンテナー：霖 · Douyin ID YelinMoon · メール 3497683510@qq.com · リポジトリ github.com/yelinlinzlc/Pagekin-Android。応援は任意です。',
        )}</p>
        <div className="stage-set-row-ctl" style={{ marginTop: 10 }}>
          <Button variant="secondary" size="sm" onClick={open}>
            {text('打开项目仓库', 'Open repository', 'リポジトリを開く')}
          </Button>
        </div>
        {failed && <p className="stage-set-error" role="alert">{t('error.officialHomepageOpenFailed')}</p>}
        <img
          className="pk-about-sponsor-qr"
          src="./sponsor-qr.png"
          alt={text('微信赞赏码', 'WeChat reward QR code', 'WeChat 投げ銭 QR コード')}
          loading="lazy"
          style={{ width: 168, maxWidth: '100%', height: 'auto', display: 'block', margin: '10px 0 6px', borderRadius: 12 }}
        />
        <p className="stage-set-row-desc">{text('微信扫码赞赏（谢谢大佬们的支持）', 'Scan with WeChat to tip (thank you for your support)', 'WeChat でスキャンして支援（ありがとうございます）')}</p>
      </div>
    </section>
  )
}

export default function AboutSection() {
  const text = useLocaleStore(s => s.text)
  const starDismissed = usePromptLedger(s => s.starDismissed)
  return (
    <div className="stage-set-rows">
      <div className="stage-set-about">
        <span className="stage-set-about-mark" aria-hidden="true" />
        <div>
          <p className="stage-set-about-name">{text(`${APP_BRAND.zhName} ${APP_BRAND.enName}`, APP_BRAND.enName, APP_BRAND.enName)}</p>
          <p className="stage-set-about-former">{text('Android 独立重写版', 'Independent Android rewrite', 'Android 独立リライト版')}</p>
          <p className="stage-set-about-version">{text('版本', 'Version', 'バージョン')} <span className="pi-num">{__APP_VERSION__}</span></p>
        </div>
      </div>
      <p className="stage-set-about-text">{text(
        '面向长篇小说的本地写作工具。作品都存在这台设备上，每一步都可以交给你选的模型协助。',
        'A local writing tool for long-form fiction. Your books stay on this device, and every step can be assisted by the models you choose.',
        '長編小説をこの端末で書くためのツールです。作品は端末に保存され、どの工程でも選んだモデルに手伝ってもらえます。',
      )}</p>
      {starDismissed ? <GitHubSupportRow /> : <StarPromptStrip />}
      <UsageStatsRow />
      <UpdateSettings />
      <AboutLegalDocuments />
      <FollowSupportCard />
    </div>
  )
}
