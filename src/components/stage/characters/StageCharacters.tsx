import { useEffect, useRef, useState } from 'react'
import { useCharacterStore } from '../../../stores/character-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { refreshStageWork } from '../use-stage-work'
import { useMobileShell } from '../use-mobile-shell'
import CharacterProfile from './CharacterProfile'
import CharacterRoster from './CharacterRoster'
import CharacterSuggestions from './CharacterSuggestions'
import '../../../styles/mobile-architecture.css'

function useRefreshSpineOnRosterChange(): void {
  const revision = useCharacterStore(s => s.rosterRevision)
  const seen = useRef(revision)
  useEffect(() => {
    if (revision === null || revision === seen.current) return
    seen.current = revision
    void refreshStageWork(useLocaleStore.getState().text)
  }, [revision])
}

export default function StageCharacters({ projectKey }: { projectKey: string }) {
  const text = useLocaleStore(s => s.text)
  const mobile = useMobileShell()
  const [detailOpen, setDetailOpen] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  useRefreshSpineOnRosterChange()
  useEffect(() => {
    if (mobile) pageRef.current?.scrollTo?.({ top: 0 })
  }, [mobile, detailOpen])
  const label = text('角色名单', 'Cast', '登場人物一覧')
  if (!mobile) {
    return (
      <div className="cast-page" role="region" aria-label={label}>
        <CharacterSuggestions />
        <div className="cast-body">
          <CharacterRoster projectKey={projectKey} />
          <CharacterProfile projectKey={projectKey} />
        </div>
      </div>
    )
  }
  return (
    <div ref={pageRef} className="cast-page pk-ma-cast" role="region" aria-label={label}>
      <CharacterSuggestions />
      {detailOpen ? (
        <div className="pk-ma-detail">
          <CharacterProfile projectKey={projectKey} onBack={() => setDetailOpen(false)} />
        </div>
      ) : (
        <CharacterRoster projectKey={projectKey} mobile onOpenDetail={() => setDetailOpen(true)} />
      )}
    </div>
  )
}
