// Minimal loopback WebDAV mock server for @pagekin/host-webdav tests (Node http, no external deps).
// Supports Basic Auth, OPTIONS / PROPFIND (Depth 0,1,infinity) / MKCOL / PUT / GET / HEAD / DELETE,
// directory-listing multistatus XML, 401/403/404/409/412/507 responses, redirects, delays, stalls, dropped
// connections, corrupted stored bytes and custom PROPFIND bodies. All traffic stays on 127.0.0.1.

import { createServer } from 'node:http'
import { createHash } from 'node:crypto'

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
}

function encodeDavHref(value) {
  return value.split('/').map(segment => {
    try { return encodeURIComponent(decodeURIComponent(segment)) }
    catch { return encodeURIComponent(segment) }
  }).join('/')
}

async function drain(request) {
  try {
    for await (const _chunk of request) { /* discard */ }
  } catch { /* client aborted */ }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export class MockWebDavServer {
  constructor(options = {}) {
    this.username = options.username ?? 'writer'
    this.password = options.password ?? 'loopback-secret'
    this.root = options.root ?? '/dav/'
    if (!this.root.startsWith('/') || !this.root.endsWith('/')) throw new Error('root must start and end with /')
    this.files = new Map()          // decoded path (no trailing slash) -> Buffer
    this.collections = new Set([this.root])
    this.requests = []              // { method, url, path, headers, bodyBytes }
    this.puts = []                  // { path, bytes, sha256, headers }
    this.gets = []                  // { method, path }
    this.optionsCalls = 0
    this.deleteCalls = 0

    // fault injection
    this.authEnabled = options.auth !== false
    this.forbidden = false
    this.statusOverride = {}        // method -> numeric status (e.g. { PUT: 507 })
    this.overrideSuffixStatus = {}  // "[method] [suffix]" -> numeric status
    this.delayByMethod = {}         // method -> ms (before any response)
    this.delayBySuffix = []         // [{ suffix, ms }]
    this.propfindBody = null
    this.redirectSuffix = null
    this.redirectLocation = ''
    this.stallUpload = false
    this.onUpload = null            // (request, record) => void
    this.dropAfterPutSuffix = null
    this.corruptDroppedPut = false
    this.mkcolExistingStatus = 405
    this.stallDownload = false
    this.onDownload = null          // (request, record) => void
    this.dropDownloadAfterBytes = null
    this.downloadCorruptSuffix = null
    this.dropped = false
    this.sockets = new Set()
    this.stalled = new Set()
    this.server = null
    this.port = 0
    this.baseUrl = ''
  }

  async start() {
    this.server = createServer((request, response) => {
      this._handle(request, response).catch(() => {
        try { response.destroy() } catch { /* ignore */ }
      })
    })
    this.server.on('connection', socket => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    this.port = this.server.address().port
    this.baseUrl = `http://127.0.0.1:${this.port}${this.root}`
    return this.baseUrl
  }

  async stop() {
    for (const response of this.stalled) {
      try { response.destroy() } catch { /* ignore */ }
    }
    this.stalled.clear()
    for (const socket of this.sockets) {
      try { socket.destroy() } catch { /* ignore */ }
    }
    this.sockets.clear()
    if (!this.server) return
    await new Promise(resolve => {
      try { this.server.close(() => resolve()) } catch { resolve() }
    })
    this.server = null
  }

  /** Decoded path of a generation file, e.g. `/dav/books/<book>/generations/<gen>/archive.ainovel`. */
  pathOf(...segments) {
    return this.root + segments.join('/')
  }

  generationPrefix(bookId, generationId) {
    return `${this.root}books/${bookId}/generations/${generationId}/`
  }

  requestsOf(method) {
    return this.requests.filter(item => item.method === method)
  }

  _hold(response) {
    this.stalled.add(response)
    response.on('close', () => this.stalled.delete(response))
    return response
  }

  async _handle(request, response) {
    const method = request.method ?? ''
    const rawUrl = request.url ?? '/'
    let parsed
    try { parsed = new URL(rawUrl, 'http://mock.local') } catch { response.writeHead(400).end(); return }
    let decoded
    try { decoded = decodeURIComponent(parsed.pathname) } catch { response.writeHead(400).end(); return }
    if (decoded.length > 1 && decoded.endsWith('/')) decoded = decoded.slice(0, -1)
    const record = { method, url: rawUrl, path: decoded, headers: { ...request.headers }, bodyBytes: 0 }
    this.requests.push(record)

    const methodDelay = this.delayByMethod[method]
    if (typeof methodDelay === 'number' && methodDelay > 0) await delay(methodDelay)
    for (const entry of this.delayBySuffix) {
      if (rawUrl.endsWith(entry.suffix) && entry.ms > 0) await delay(entry.ms)
    }

    // Basic auth check (except when explicitly disabled); `forbidden` makes every request 403.
    if (this.forbidden) {
      if (method === 'PUT') await drain(request)
      response.writeHead(403).end()
      return
    }
    if (this.authEnabled) {
      const expected = `Basic ${Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')}`
      if (request.headers.authorization !== expected) {
        if (method === 'PUT') await drain(request)
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mock-dav"' })
        response.end()
        return
      }
    }

    if (this.redirectSuffix && rawUrl.endsWith(this.redirectSuffix)) {
      if (method === 'PUT') await drain(request)
      response.writeHead(302, { location: this.redirectLocation || 'http://127.0.0.1:1/redirect-target' })
      response.end()
      return
    }

    const suffixKey = Object.keys(this.overrideSuffixStatus).find(key => {
      const [m, suffix] = key.split(' ')
      return m === method && rawUrl.endsWith(suffix)
    })
    if (suffixKey !== undefined) {
      if (method === 'PUT') await drain(request)
      response.writeHead(this.overrideSuffixStatus[suffixKey]).end()
      return
    }
    if (typeof this.statusOverride[method] === 'number') {
      if (method === 'PUT') await drain(request)
      response.writeHead(this.statusOverride[method]).end()
      return
    }

    if (method === 'OPTIONS') {
      this.optionsCalls += 1
      response.writeHead(200, {
        DAV: '1, 2',
        Allow: 'OPTIONS, PROPFIND, MKCOL, PUT, GET, HEAD, DELETE',
        'content-length': '0',
      })
      response.end()
      return
    }

    if (method === 'MKCOL') {
      const collection = decoded.endsWith('/') ? decoded : `${decoded}/`
      const raw = parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`
      const parent = collection.replace(/[^/]+\/$/, '')
      if (!this.collections.has(parent)) {
        response.writeHead(409).end()
        return
      }
      if (this.collections.has(collection)) {
        response.writeHead(this.mkcolExistingStatus).end()
        return
      }
      this.collections.add(collection)
      void raw
      response.writeHead(201).end()
      return
    }

    if (method === 'PUT') {
      const isArchive = decoded.endsWith('archive.ainovel')
      const parent = decoded.replace(/[^/]+$/, '')
      if (!this.collections.has(parent)) {
        await drain(request)
        response.writeHead(409).end()
        return
      }
      if (request.headers['if-none-match'] === '*' && this.files.has(decoded)) {
        await drain(request)
        response.writeHead(412).end()
        return
      }
      if (isArchive && this.stallUpload) {
        this.onUpload?.(request, record)
        this._hold(response)
        request.resume()
        return
      }
      const chunks = []
      let bodyBytes = 0
      try {
        for await (const chunk of request) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          bodyBytes += buffer.length
          chunks.push(buffer)
        }
      } catch {
        return
      }
      record.bodyBytes = bodyBytes
      let body = Buffer.concat(chunks)
      if (this.dropAfterPutSuffix && decoded.endsWith(this.dropAfterPutSuffix) && !this.dropped) {
        this.dropped = true
        if (this.corruptDroppedPut && body.length > 0) {
          body = Buffer.concat([body.subarray(0, body.length - 1), Buffer.from('!')])
        }
        this.files.set(decoded, body)
        this.puts.push({ path: decoded, bytes: body, sha256: sha256Hex(body), headers: record.headers })
        request.socket.destroy()
        return
      }
      this.files.set(decoded, body)
      this.puts.push({ path: decoded, bytes: body, sha256: sha256Hex(body), headers: record.headers })
      response.writeHead(201, { ETag: `"${sha256Hex(body)}"` }).end()
      return
    }

    if (method === 'GET' || method === 'HEAD') {
      let body = this.files.get(decoded)
      this.gets.push({ method, path: decoded, found: Boolean(body) })
      if (!body) {
        response.writeHead(404).end()
        return
      }
      if (method === 'GET' && decoded.endsWith('archive.ainovel')) {
        this.onDownload?.(request, record)
        if (this.downloadCorruptSuffix && decoded.endsWith(this.downloadCorruptSuffix) && body.length > 0) {
          body = Buffer.concat([body.subarray(0, body.length - 1), Buffer.from(body[body.length - 1] ^ 0xff)])
        }
        if (this.stallDownload) {
          response.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' })
          response.write(body.subarray(0, Math.max(1, Math.floor(body.length / 2))))
          this._hold(response)
          return
        }
        if (typeof this.dropDownloadAfterBytes === 'number' && this.dropDownloadAfterBytes > 0) {
          response.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' })
          response.write(body.subarray(0, Math.min(body.length, this.dropDownloadAfterBytes)))
          setTimeout(() => { try { response.socket.destroy() } catch { /* ignore */ } }, 5)
          return
        }
      }
      response.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' })
      if (method === 'HEAD') response.end()
      else response.end(body)
      return
    }

    if (method === 'PROPFIND') {
      await drain(request)
      if (this.propfindBody !== null) {
        const body = this.propfindBody
        response.writeHead(207, { 'content-type': 'application/xml; charset=utf-8', 'content-length': Buffer.byteLength(body) })
        response.end(body)
        return
      }
      const depth = String(request.headers.depth ?? 'infinity').trim().toLowerCase()
      const targetCollection = decoded.endsWith('/') ? decoded : `${decoded}/`
      let entries
      if (this.collections.has(targetCollection)) {
        const selfHref = targetCollection
        if (depth === '0') {
          entries = [{ href: selfHref, collection: true }]
        } else {
          const children = []
          for (const collection of [...this.collections].sort()) {
            if (collection === targetCollection || !collection.startsWith(targetCollection)) continue
            const rest = collection.slice(targetCollection.length).replace(/\/$/u, '')
            if (!rest || rest.includes('/')) continue
            children.push({ href: collection, collection: true })
          }
          for (const file of [...this.files.keys()].sort()) {
            if (!file.startsWith(targetCollection)) continue
            const rest = file.slice(targetCollection.length)
            if (!rest || rest.includes('/')) continue
            children.push({ href: file, collection: false })
          }
          entries = [{ href: selfHref, collection: true }, ...children]
        }
      } else if (this.files.has(decoded)) {
        entries = [{ href: decoded, collection: false }]
      } else {
        response.writeHead(404).end()
        return
      }
      const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries.map(entry => (
        `<d:response><d:href>${escapeXml(encodeDavHref(entry.href))}</d:href>`
        + `<d:propstat><d:prop><d:resourcetype>${entry.collection ? '<d:collection/>' : ''}</d:resourcetype></d:prop>`
        + '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
      )).join('')}</d:multistatus>`
      response.writeHead(207, { 'content-type': 'application/xml; charset=utf-8', 'content-length': Buffer.byteLength(xml) })
      response.end(xml)
      return
    }

    if (method === 'DELETE') {
      this.deleteCalls += 1
      if (this.files.delete(decoded)) {
        response.writeHead(204).end()
        return
      }
      const collection = decoded.endsWith('/') ? decoded : `${decoded}/`
      if (this.collections.has(collection) && collection !== this.root) {
        for (const file of [...this.files.keys()]) if (file.startsWith(collection)) this.files.delete(file)
        for (const item of [...this.collections]) if (item.startsWith(collection)) this.collections.delete(item)
        response.writeHead(204).end()
        return
      }
      response.writeHead(404).end()
      return
    }

    response.writeHead(405).end()
  }
}

export async function startMockWebDav(options = {}) {
  const server = new MockWebDavServer(options)
  await server.start()
  return server
}
