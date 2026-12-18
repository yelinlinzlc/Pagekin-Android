// Float32 vector encoding + in-process cosine similarity scan (exact brute force, no ANN index).
// Vectors are stored as little-endian Float32 BLOBs (dim * 4 bytes), matching Float32Array on
// x86-64/arm64 hosts (Windows desktop + Android).

export type BlobLike = Uint8Array | ArrayBuffer | ArrayBufferView

export function encodeVector(vector: ArrayLike<number>): Uint8Array {
  const f32 = vector instanceof Float32Array ? vector : Float32Array.from(vector)
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength)
}

export function decodeVector(blob: BlobLike, dim?: number): Float32Array {
  let bytes: Uint8Array
  if (blob instanceof Uint8Array) bytes = blob
  else if (ArrayBuffer.isView(blob)) bytes = new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
  else bytes = new Uint8Array(blob)
  const length = dim ?? Math.floor(bytes.byteLength / 4)
  if (bytes.byteLength !== length * 4) throw new Error('VECTOR_BLOB_LENGTH_MISMATCH')
  if ((bytes.byteOffset & 3) === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, length)
  }
  const copy = new Uint8Array(length * 4)
  copy.set(bytes)
  return new Float32Array(copy.buffer, 0, length)
}

/** Copies a BLOB into `target` at `targetOffset` without keeping the intermediate view alive. */
export function readVectorInto(blob: BlobLike, dim: number, target: Float32Array, targetOffset: number): boolean {
  let bytes: Uint8Array
  if (blob instanceof Uint8Array) bytes = blob
  else if (ArrayBuffer.isView(blob)) bytes = new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
  else bytes = new Uint8Array(blob)
  if (bytes.byteLength !== dim * 4) return false
  if ((bytes.byteOffset & 3) === 0) {
    target.set(new Float32Array(bytes.buffer, bytes.byteOffset, dim), targetOffset)
    return true
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < dim; index += 1) target[targetOffset + index] = view.getFloat32(index * 4, true)
  return true
}

export function vectorNorm(vector: ArrayLike<number>): number {
  let sum = 0
  for (let index = 0; index < vector.length; index += 1) {
    const value = vector[index]!
    sum += value * value
  }
  return Math.sqrt(sum)
}

export function cosineSimilarity(left: ArrayLike<number>, right: ArrayLike<number>): number {
  const dim = Math.min(left.length, right.length)
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < dim; index += 1) {
    const a = left[index]!
    const b = right[index]!
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  const cosine = dot / Math.sqrt(leftNorm * rightNorm)
  if (!Number.isFinite(cosine)) return 0
  return cosine > 1 ? 1 : cosine < -1 ? -1 : cosine
}

/**
 * Upstream LanceDB scores semantic hits with `1 / (1 + distance)` (distance >= 0 → score in (0, 1]).
 * The replacement ranks by cosine similarity and maps it monotonically onto the same (0.5, 1] band:
 * identical vectors → 1, orthogonal → 0.5, opposite → 1/3. Similar hits score > 0.5, FTS-only hits 0.5.
 */
export function scoreFromCosine(cosine: number): number {
  return 1 / (2 - cosine)
}

export interface ScoredIndex {
  index: number
  cosine: number
}

/**
 * Bounded top-K heap. Root is the *worst* kept candidate; ties are broken by ascending chunk id
 * (or index when ids are omitted) so results are deterministic regardless of insertion order.
 */
export class TopK {
  private readonly cosines: Float64Array
  private readonly indices: Int32Array
  private size = 0

  constructor(private readonly k: number, private readonly ids?: readonly string[]) {
    this.cosines = new Float64Array(Math.max(0, k))
    this.indices = new Int32Array(Math.max(0, k))
  }

  private better(aCos: number, aIndex: number, bCos: number, bIndex: number): boolean {
    if (aCos !== bCos) return aCos > bCos
    if (this.ids) return this.ids[aIndex]! < this.ids[bIndex]!
    return aIndex < bIndex
  }

  private worse(aCos: number, aIndex: number, bCos: number, bIndex: number): boolean {
    return this.better(bCos, bIndex, aCos, aIndex)
  }

  private swap(left: number, right: number): void {
    const cos = this.cosines[left]!
    this.cosines[left] = this.cosines[right]!
    this.cosines[right] = cos
    const idx = this.indices[left]!
    this.indices[left] = this.indices[right]!
    this.indices[right] = idx
  }

  private siftUp(position: number): void {
    let child = position
    while (child > 0) {
      const parent = (child - 1) >> 1
      if (!this.worse(this.cosines[child]!, this.indices[child]!, this.cosines[parent]!, this.indices[parent]!)) break
      this.swap(child, parent)
      child = parent
    }
  }

  private siftDown(position: number): void {
    let parent = position
    for (;;) {
      const left = parent * 2 + 1
      const right = left + 1
      let worst = parent
      if (left < this.size && this.worse(this.cosines[left]!, this.indices[left]!, this.cosines[worst]!, this.indices[worst]!)) worst = left
      if (right < this.size && this.worse(this.cosines[right]!, this.indices[right]!, this.cosines[worst]!, this.indices[worst]!)) worst = right
      if (worst === parent) break
      this.swap(parent, worst)
      parent = worst
    }
  }

  offer(index: number, cosine: number): void {
    if (this.k <= 0) return
    if (this.size < this.k) {
      this.cosines[this.size] = cosine
      this.indices[this.size] = index
      this.siftUp(this.size)
      this.size += 1
      return
    }
    if (this.size === 0) return
    if (this.better(cosine, index, this.cosines[0]!, this.indices[0]!)) {
      this.cosines[0] = cosine
      this.indices[0] = index
      this.siftDown(0)
    }
  }

  get length(): number {
    return this.size
  }

  /** Returns the kept candidates ordered best-first. */
  result(): ScoredIndex[] {
    const out: ScoredIndex[] = []
    for (let index = 0; index < this.size; index += 1) out.push({ index: this.indices[index]!, cosine: this.cosines[index]! })
    out.sort((left, right) => {
      if (left.cosine !== right.cosine) return right.cosine - left.cosine
      if (this.ids) return this.ids[left.index]! < this.ids[right.index]! ? -1 : this.ids[left.index]! > this.ids[right.index]! ? 1 : 0
      return left.index - right.index
    })
    return out
  }
}

export interface VectorMatrix {
  matrix: Float32Array
  invNorms: Float32Array
  dim: number
  count: number
}

export function normalizeQuery(query: ArrayLike<number>, dim: number): { query: Float32Array; invNorm: number } {
  if (query.length !== dim) throw new Error('QUERY_VECTOR_DIMENSION_MISMATCH')
  const q = query instanceof Float32Array ? query : Float32Array.from(query)
  const norm = vectorNorm(q)
  return { query: q, invNorm: norm > 0 ? 1 / norm : 0 }
}

/**
 * Exact cosine scan over `count` rows of a row-major Float32 matrix. `candidates` optionally restricts
 * scanning to a subset of row indices (precomputed normals are reused via invNorms).
 */
export function scanTopK(
  data: VectorMatrix,
  query: Float32Array,
  queryInvNorm: number,
  k: number,
  candidates?: ArrayLike<number> | null,
  ids?: readonly string[],
): ScoredIndex[] {
  const { matrix, invNorms, dim, count } = data
  const top = new TopK(k, ids)
  if (k <= 0 || count === 0 || queryInvNorm === 0) return []
  if (dim === 384 || dim === 768 || dim === 1536 || (dim & 3) === 0) {
    const dim4 = dim & ~3
    for (let position = 0; position < (candidates ? candidates.length : count); position += 1) {
      const row = candidates ? candidates[position]! : position
      if (row < 0 || row >= count) continue
      const offset = row * dim
      let dot0 = 0, dot1 = 0, dot2 = 0, dot3 = 0
      let d = 0
      for (; d < dim4; d += 4) {
        dot0 += matrix[offset + d]! * query[d]!
        dot1 += matrix[offset + d + 1]! * query[d + 1]!
        dot2 += matrix[offset + d + 2]! * query[d + 2]!
        dot3 += matrix[offset + d + 3]! * query[d + 3]!
      }
      let dot = dot0 + dot1 + dot2 + dot3
      for (; d < dim; d += 1) dot += matrix[offset + d]! * query[d]!
      let cosine = dot * invNorms[row]! * queryInvNorm
      if (!Number.isFinite(cosine)) cosine = 0
      else if (cosine > 1) cosine = 1
      else if (cosine < -1) cosine = -1
      top.offer(row, cosine)
    }
  } else {
    for (let position = 0; position < (candidates ? candidates.length : count); position += 1) {
      const row = candidates ? candidates[position]! : position
      if (row < 0 || row >= count) continue
      const offset = row * dim
      let dot = 0
      for (let d = 0; d < dim; d += 1) dot += matrix[offset + d]! * query[d]!
      let cosine = dot * invNorms[row]! * queryInvNorm
      if (!Number.isFinite(cosine)) cosine = 0
      else if (cosine > 1) cosine = 1
      else if (cosine < -1) cosine = -1
      top.offer(row, cosine)
    }
  }
  return top.result()
}
