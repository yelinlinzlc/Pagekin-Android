// Host shim for `apache-arrow` (legacy alias retained in scripts/build.mjs).
//
// P2-8b: portable knowledge snapshot helpers now use `@pagekin/host-knowledge` (`src/knowledge-adapter.ts`), so
// upstream `electron/vector-store.ts` is no longer bundled and this stub is not reached or bundled. Kept only so an
// accidental future import fails closed with a clear code.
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
export class Float64 {}
export class Int64 {}
export class Bool {}
export class Utf8Vector {}

export default { Field, FixedSizeList, Schema, Float32, Int32, Utf8, Float64, Int64, Bool, Utf8Vector }
