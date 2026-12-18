// Type-only ambient declarations for upstream modules pulled in by tsc (types are erased by esbuild; the host
// provides equivalents at runtime via electron-shim + bridge-shim). Mirrors host/entry/src/upstream-ambient.d.ts.
import type { AiNovelAPI } from '../../../src/shared/desktop-api'

declare global {
  interface Window {
    aiNovelAPI?: AiNovelAPI
  }

  namespace NodeJS {
    interface Process {
      resourcesPath: string
    }
  }

  namespace Electron {
    type IpcMainInvokeEvent = import('electron').IpcMainInvokeEvent
  }
}

export {}
