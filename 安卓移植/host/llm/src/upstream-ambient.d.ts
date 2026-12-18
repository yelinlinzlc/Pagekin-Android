// Type-only ambient declarations for upstream renderer files that tsc pulls in transitively through
// `src/shared/ipc-channels.ts` type imports. Runtime code never uses these; esbuild erases all types.
import type { AiNovelAPI } from '../../../src/shared/desktop-api'

declare global {
  interface Window {
    aiNovelAPI?: AiNovelAPI
  }
}

export {}
