// Type-only ambient declarations for upstream `electron/` + `src/` modules pulled in by tsc.
// These globals exist in Electron's type package / preload script; the host runs them through
// esbuild (types erased) and provides equivalents at runtime via electron-shim + bridge-shim.
import type { AiNovelAPI } from '../../../src/shared/desktop-api'

declare global {
  interface Window {
    aiNovelAPI?: AiNovelAPI
  }
  namespace NodeJS {
    interface Process {
      /** Electron adds this; present as a typed string in upstream code. */
      resourcesPath: string
    }
  }
  /** Upstream `project-controller.ts` references `Electron.IpcMainInvokeEvent`; map it to the shim type. */
  namespace Electron {
    type IpcMainInvokeEvent = import('electron').IpcMainInvokeEvent
  }
}

export {}
