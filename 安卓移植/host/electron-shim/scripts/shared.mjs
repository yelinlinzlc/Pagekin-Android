// Shared helpers for build/test scripts: locate esbuild/tsc from the Pagekin workspace.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(here, '..')
export const pagekinRoot = path.resolve(projectRoot, '../../..')
const require = createRequire(import.meta.url)

export function loadEsbuild() {
  const candidates = [
    process.env.ESBUILD_PATH,
    path.join(pagekinRoot, 'node_modules', 'esbuild'),
    path.join(pagekinRoot, '安卓移植', 'poc', 'node-host', 'node_modules', 'esbuild'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { return require(candidate) } catch { /* try next */ }
  }
  throw new Error('esbuild not found (looked in Pagekin/node_modules and poc/node-host/node_modules); set ESBUILD_PATH')
}

export function findTsc() {
  const candidates = [
    process.env.TSC_PATH,
    path.join(pagekinRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('typescript tsc not found (looked in Pagekin/node_modules/typescript); set TSC_PATH')
}

export function fileSize(file) {
  return fs.statSync(file).size
}

export function rel(file) {
  return path.relative(projectRoot, file).replace(/\\/g, '/')
}
