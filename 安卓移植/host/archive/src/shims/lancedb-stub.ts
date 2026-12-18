// Host shim for `@lancedb/lancedb` (legacy alias retained in scripts/build.mjs).
//
// P2-8b: portable knowledge snapshot helpers are now redirected to `src/knowledge-adapter.ts` (SQLite
// `knowledge.db` via `@pagekin/host-knowledge`), so upstream `electron/vector-store.ts` / `lance-database.ts` are no
// longer bundled and this stub is not reached by export/restore/inspect (no `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE`
// markers in dist/pagekin-archive.mjs). Kept only so an accidental future import fails closed with a clear code.
function unavailable(): never {
  const error = new Error('ANDROID_HOST_VECTOR_STORE_UNAVAILABLE') as Error & { code?: string }
  error.code = 'ANDROID_HOST_VECTOR_STORE_UNAVAILABLE'
  throw error
}

export function connect(..._args: unknown[]): never {
  return unavailable()
}

export class Index {
  constructor(..._args: unknown[]) {
    unavailable()
  }
}

export default { connect, Index }
