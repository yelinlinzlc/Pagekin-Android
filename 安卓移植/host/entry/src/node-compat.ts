// Minimal Node runtime compatibility helpers for the Android host baseline (Node 24.5.0).
import http from 'node:http'

export type HttpProxyCompatResult = 'native' | 'polyfilled'

type HttpProxyEnv = Record<string, string>
type HttpLike = { setGlobalProxyFromEnv?: (proxyEnv?: HttpProxyEnv) => () => void }

/**
 * Upstream `electron/network-proxy.ts` (used by `config-controller`'s `config:set` when `proxy.enabled`)
 * calls `http.setGlobalProxyFromEnv(...)`, which Node added in v24.14.0 / v25.4.0 — the Android host
 * baseline Node 24.5.0 does not have it (`typeof http.setGlobalProxyFromEnv === 'undefined'`).
 *
 * Minimal substitute: mirror the proxy env keys into `process.env` (upper + lower case) and return a
 * restore function, so `config:set` can still persist proxy settings on Node 24.5 instead of failing
 * with `NETWORK_PROXY_INVALID`. Note: actual request routing still depends on Node's env-proxy support
 * (`NODE_USE_ENV_PROXY=1` at process start / undici dispatcher) — verify on device (see P2-2 report).
 */
export function ensureHttpProxyFromEnvSupport(
  target: HttpLike = http as unknown as HttpLike,
  env: Record<string, string | undefined> = process.env,
): HttpProxyCompatResult {
  if (typeof target.setGlobalProxyFromEnv === 'function') return 'native'
  target.setGlobalProxyFromEnv = (proxyEnv: HttpProxyEnv = {}) => {
    const previous = new Map<string, string | undefined>()
    for (const key of Object.keys(proxyEnv)) {
      const lower = key.toLowerCase()
      previous.set(key, env[key])
      if (lower !== key) previous.set(lower, env[lower])
      env[key] = String(proxyEnv[key])
      if (lower !== key) env[lower] = String(proxyEnv[key])
    }
    return () => {
      for (const [key, value] of previous) {
        if (value === undefined) delete env[key]
        else env[key] = value
      }
    }
  }
  return 'polyfilled'
}
