// Native/heavy-dependency stub (mirrors host/archive/src/shims/apache-arrow-stub.ts, P2-8 §4/§11).
// `electron/vector-store.ts` imports Arrow schema/type symbols at module load; they are only evaluated when
// non-empty LanceDB knowledge paths run, which fail closed with this code on Android.

const UNAVAILABLE = 'ANDROID_HOST_APACHE_ARROW_UNAVAILABLE'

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
export const Table = stub
export const Schema = stub
export const Field = stub
export const FixedSizeList = stub
export const Float32 = stub
export const Float64 = stub
export const Int32 = stub
export const Utf8 = stub
export const Bool = stub
export const vectorFromArray = unavailable
export const tableFromArrays = unavailable
export const tableFromIPC = unavailable
export const RecordBatchStreamWriter = stub
export const RecordBatchFileWriter = stub
