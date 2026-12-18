// P2-14 (P4-11 M-05 / P4-14 SYS-03): model endpoint transport policy.
//
// Design `05_安卓技术适配设计.md §7` / P4-11 T4: model requests (connection test, discovery, embedding/rerank,
// generation — every LLM outbound request goes through global `fetch` / `modelFetch`) must use `https:`;
// plaintext `http:` is allowed ONLY for loopback, private networks (10/8, 172.16/12, 192.168/16, fc00::/7,
// fe80::/10, 169.254/16, IPv4-mapped equivalents), `localhost`/`*.localhost` and mDNS `*.local` hosts
// (e.g. LAN Ollama `http://192.168.x.x:11434`). Any other public `http:` endpoint is rejected with
// `MODEL_ENDPOINT_INSECURE`. Debug and release behave identically.
//
// The wrapper is installed on `globalThis.fetch` while a host runtime is started and restored on close.
// Non-HTTP(S) schemes are left untouched (upstream model code only uses http/https); HTTPS is always allowed.
import net from 'node:net'

export const MODEL_ENDPOINT_INSECURE = 'MODEL_ENDPOINT_INSECURE'
export const MODEL_ENDPOINT_INVALID = 'MODEL_ENDPOINT_INVALID'

export interface ModelEndpointVerdict {
  allowed: boolean
  protocol: string | null
  host: string | null
  code?: typeof MODEL_ENDPOINT_INSECURE | typeof MODEL_ENDPOINT_INVALID
  reason?: string
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

function ipv4Octets(host: string): [number, number, number, number] | null {
  if (net.isIP(host) !== 4) return null
  const parts = host.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return parts as [number, number, number, number]
}

function isPrivateIPv4(a: number, b: number, _c: number, _d: number): boolean {
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 10) return true // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local
  return false
}

function parseIPv6Part(part: string, allowIPv4Tail: boolean): number[] | null {
  if (!part) return []
  const tokens = part.split(':')
  const words: number[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (!token) return null
    if (token.includes('.')) {
      if (!allowIPv4Tail || index !== tokens.length - 1) return null
      const octets = ipv4Octets(token)
      if (!octets) return null
      words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
    } else {
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
      words.push(parseInt(token, 16))
    }
  }
  return words
}

function ipv6Words(host: string): number[] | null {
  let text = host.toLowerCase()
  const zoneIndex = text.indexOf('%')
  if (zoneIndex >= 0) text = text.slice(0, zoneIndex)
  if (net.isIP(text) !== 6) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = parseIPv6Part(halves[0]!, false)
  if (!head) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const tail = parseIPv6Part(halves[1]!, true)
  if (!tail) return null
  if (head.length + tail.length > 7) return null
  const fill = new Array<number>(8 - head.length - tail.length).fill(0)
  return [...head, ...fill, ...tail]
}

function isPrivateIPv6(words: number[]): boolean {
  const isZeroPrefix = words.slice(0, 5).every((word) => word === 0)
  // ::1 loopback
  if (isZeroPrefix && words[5] === 0 && words[6] === 0 && words[7] === 1) return true
  // ::ffff:a.b.c.d IPv4-mapped — apply IPv4 rules (WHATWG URL normalizes these to hex groups)
  if (isZeroPrefix && words[5] === 0xffff) {
    const a = (words[6]! >> 8) & 0xff
    const b = words[6]! & 0xff
    const c = (words[7]! >> 8) & 0xff
    const d = words[7]! & 0xff
    return isPrivateIPv4(a, b, c, d)
  }
  // fc00::/7 unique local
  if ((words[0]! & 0xfe00) === 0xfc00) return true
  // fe80::/10 link-local
  if ((words[0]! & 0xffc0) === 0xfe80) return true
  return false
}

/** True when `hostname` is loopback / private / `.local` (plaintext HTTP is allowed for these only). */
export function isLocalOrPrivateModelHost(rawHostname: string): boolean {
  let host = typeof rawHostname === 'string' ? rawHostname.trim().toLowerCase() : ''
  if (!host) return false
  host = stripBrackets(host)
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (!host) return false
  const octets = ipv4Octets(host)
  if (octets) return isPrivateIPv4(octets[0], octets[1], octets[2], octets[3])
  const words = ipv6Words(host)
  if (words) return isPrivateIPv6(words)
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.endsWith('.local')) return true
  return false
}

/** Pure endpoint policy used by `llm:test-connection` / `llm:discover-models` pre-checks and unit tests. */
export function evaluateModelEndpoint(address: unknown): ModelEndpointVerdict {
  if (typeof address !== 'string' || address.trim().length === 0) {
    return { allowed: false, protocol: null, host: null, code: MODEL_ENDPOINT_INVALID, reason: 'empty or non-string url' }
  }
  let parsed: URL
  try {
    parsed = new URL(address.trim())
  } catch {
    return { allowed: false, protocol: null, host: null, code: MODEL_ENDPOINT_INVALID, reason: 'invalid url' }
  }
  const protocol = parsed.protocol.toLowerCase()
  const host = parsed.hostname
  if (protocol === 'https:') return { allowed: true, protocol, host }
  if (protocol === 'http:') {
    if (isLocalOrPrivateModelHost(host)) return { allowed: true, protocol, host }
    return { allowed: false, protocol, host, code: MODEL_ENDPOINT_INSECURE, reason: 'public plaintext http endpoint is not allowed' }
  }
  // Non-HTTP(S) schemes are not model HTTP endpoints; leave them to upstream/fetch.
  return { allowed: true, protocol, host }
}

export function isAllowedModelEndpoint(address: unknown): boolean {
  return evaluateModelEndpoint(address).allowed
}

export function assertAllowedModelEndpoint(address: unknown): void {
  const verdict = evaluateModelEndpoint(address)
  if (verdict.allowed) return
  const error = new Error(verdict.code ?? MODEL_ENDPOINT_INVALID) as Error & { code: string }
  error.code = verdict.code ?? MODEL_ENDPOINT_INVALID
  throw error
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input && typeof input === 'object' && typeof (input as { url?: unknown }).url === 'string') {
    return (input as { url: string }).url
  }
  return ''
}

export function createPolicedFetch(originalFetch: typeof fetch): typeof fetch {
  return function policedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const raw = requestUrl(input)
    if (raw) {
      const verdict = evaluateModelEndpoint(raw)
      if (!verdict.allowed && verdict.code === MODEL_ENDPOINT_INSECURE) {
        const error = new Error(`${MODEL_ENDPOINT_INSECURE}: plaintext http is only allowed for loopback, private networks and .local hosts (${verdict.host ?? 'unknown'})`) as Error & { code: string }
        error.code = MODEL_ENDPOINT_INSECURE
        return Promise.reject(error)
      }
    }
    return originalFetch(input, init)
  } as typeof fetch
}

const installedPolicies = new WeakMap<object, () => void>()

/**
 * Wraps `target.fetch` (default `globalThis.fetch`) with the model endpoint policy. Idempotent per target;
 * returns a restore function that puts the original fetch back when the host runtime closes.
 */
export function installModelEndpointFetchPolicy(target: { fetch: typeof fetch } = globalThis as unknown as { fetch: typeof fetch }): () => void {
  const holder = target as object
  if (installedPolicies.has(holder)) return () => {}
  const original = target.fetch
  if (typeof original !== 'function') return () => {}
  const boundOriginal = original.bind(target)
  const policed = createPolicedFetch(boundOriginal as typeof fetch)
  target.fetch = policed
  let restored = false
  const restore = (): void => {
    if (restored) return
    restored = true
    if (target.fetch === policed) target.fetch = original
    installedPolicies.delete(holder)
  }
  installedPolicies.set(holder, restore)
  return restore
}
