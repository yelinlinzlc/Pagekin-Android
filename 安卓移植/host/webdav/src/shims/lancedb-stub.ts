// Native-dependency stub (mirrors host/archive/src/shims/lancedb-stub.ts, P2-8 §4/§11).
// The bundled archive graph statically imports `@lancedb/lancedb` through `electron/vector-store.ts`; only non-empty
// LanceDB knowledge paths reach these functions. Empty knowledge snapshots work without touching this stub.

const UNAVAILABLE = 'ANDROID_HOST_VECTOR_STORE_UNAVAILABLE'

function unavailable(): never {
  throw new Error(UNAVAILABLE)
}

const handler: ProxyHandler<Record<string, unknown>> = {
  get(_target, property) {
    if (property === '__esModule') return false
    if (property === 'default') return stub
    return unavailable
  },
}

const stub: Record<string, unknown> = new Proxy({}, handler)

export default stub
export const connect = unavailable
export const createTable = unavailable
export const openTable = unavailable
export const dropTable = unavailable
export const listTables = unavailable
export const tableNames = unavailable
export const Index = Object.assign(unavailable, { ivfPq: unavailable, hnswPq: unavailable, hnswSq: unavailable })
