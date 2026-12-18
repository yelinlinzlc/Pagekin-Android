// Android host shim for `@lancedb/lancedb` (aliased in scripts/build.mjs).
//
// The upstream vector store (`electron/lance-database.ts` → `electron/vector-store.ts`) is statically reachable
// from `project-controller` (`closeConnection`) and `db-controller` (through the generation/kb import graph), but
// `@lancedb/lancedb` ships a platform-native `.node` binary that cannot be bundled into the single-file host
// bundle and is not available on Android. Module evaluation only imports `connect` / `Index` (never calls them
// on the project-lifecycle / db channels), so these stubs throw a clear, registered code if a kb/vector channel
// actually tries to open the vector store. Knowledge-base / vector features remain out of scope (TODO P2-5x).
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
