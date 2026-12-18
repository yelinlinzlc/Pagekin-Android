import type { MainReady } from './project-storage'
import type { FileHelperPlatform } from './file-helper'
import type { InterfaceLocale } from '../i18n/types'
import type { APPEARANCE_STORAGE_KEY } from './appearance-profile'

export interface AppearanceReadbackAck {
  storageKey: typeof APPEARANCE_STORAGE_KEY
  profileRevision: number
  globalGeneration: string
}

export interface StartupMigrationNotice { legacySourceIgnored: boolean; preservedUnknownCount: number }
export type StartupBlockedCode = 'GLOBAL_DATA_BLOCKED' | 'GLOBAL_DISK_FULL' | 'GLOBAL_DATA_UNWRITABLE' | 'GLOBAL_MODEL_CREDENTIALS_DIFFER'
/** A-01 版本门（移动）：作品由更高版本的应用创建时由宿主注入；缺省时不上报。 */
export interface StartupVersionGate { projectName?: string }
export type StartupState = MainReady & {
  code?: StartupBlockedCode
  migrationNotice?: StartupMigrationNotice
  appearanceRevisionFloor?: number
  launchId?: string
  missingFileHelper?: FileHelperPlatform
  versionGate?: StartupVersionGate
}
export interface StartupChannels {
  'startup:get-state': { args: []; return: StartupState }
  'startup:appearance-ack': { args: [ack: AppearanceReadbackAck]; return: boolean }
  'startup:open-file-helper-guide': { args: [locale: InterfaceLocale]; return: boolean }
}
