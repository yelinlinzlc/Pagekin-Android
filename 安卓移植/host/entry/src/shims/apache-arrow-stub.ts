// Android host shim for `apache-arrow` (aliased in scripts/build.mjs).
//
// `electron/vector-store.ts` statically imports a handful of Arrow schema constructors at module load, which drags
// the whole apache-arrow package (plus its native lancedb sibling) into the bundle. None of these constructors
// are used by the project-lifecycle / db channels registered in P2-5a; schema construction only runs inside
// knowledge-base / vector operations. Keep the constructor surface so the module can evaluate, and fail with a
// clear code if vector/kb code ever reaches it.
function unavailable(): never {
  const error = new Error('ANDROID_HOST_APACHE_ARROW_UNAVAILABLE') as Error & { code?: string }
  error.code = 'ANDROID_HOST_APACHE_ARROW_UNAVAILABLE'
  throw error
}

export class Field {
  constructor(..._args: unknown[]) {
    unavailable()
  }
}

export class FixedSizeList {
  constructor(..._args: unknown[]) {
    unavailable()
  }
}

export class Schema {
  constructor(..._args: unknown[]) {
    unavailable()
  }
}

export class Float32 {}
export class Int32 {}
export class Utf8 {}

export default { Field, FixedSizeList, Schema, Float32, Int32, Utf8 }
