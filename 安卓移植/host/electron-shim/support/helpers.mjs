// Shared helpers for node --test suites.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function makeTempDir(prefix = 'electron-shim-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

/** Header-only PNG (signature + IHDR) — enough for nativeImage size sniffing and avatar magic checks. */
export function fakePng(width, height, extraBytes = 0) {
  const buf = Buffer.alloc(33 + extraBytes)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8 // bit depth
  buf[25] = 6 // color type RGBA
  // bytes 26..28 compression/filter/interlace = 0; rest zero padding
  return buf
}

/** Minimal JPEG SOF0 header with the given dimensions (enough for the shim's marker scanner). */
export function fakeJpeg(width, height) {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, // APP0, length 16
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // 14 bytes payload
    0xff, 0xc0, 0x00, 0x11, 0x08, // SOF0, length 17, precision 8
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ])
}

/** Temporarily replaces a console method and records calls. */
export function captureConsole(method) {
  const original = console[method]
  const calls = []
  console[method] = (...args) => { calls.push(args) }
  return {
    calls,
    restore() { console[method] = original },
  }
}

/** Temporarily sets process.env keys; returns a restore function. */
export function withEnv(patch) {
  const previous = new Map()
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
