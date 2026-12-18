// Safe file / directory naming helpers (mirrors upstream `project-archive-controller.ts` rules).

import fs from 'node:fs'
import path from 'node:path'
import { ArchiveUsageError } from './errors'

export const ARCHIVE_EXTENSION = 'ainovel'

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

/** Replaces characters that are unsafe in cross-platform file names and trims trailing dots/spaces. */
export function sanitizeFileStem(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const mapped = Array.from(value.trim(), character => {
    const code = character.charCodeAt(0)
    return code < 32 || '<>:"/\\|?*'.includes(character) ? '-' : character
  }).join('')
  const trimmed = mapped.replace(/[. ]+$/gu, '').slice(0, 80).trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return fallback
  return WINDOWS_RESERVED.test(trimmed) ? `${trimmed}-project` : trimmed
}

/** UTC compact timestamp used in suggested archive file names, e.g. `20261218T101530Z`. */
export function formatArchiveTimestamp(now: Date): string {
  const iso = now.toISOString() // 2026-12-18T10:15:30.000Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`
}

export function suggestArchiveFileName(projectName: unknown, now: Date = new Date()): string {
  const stem = sanitizeFileStem(projectName, 'project-backup')
  return `${stem}-${formatArchiveTimestamp(now)}.${ARCHIVE_EXTENSION}`
}

/** Mirrors upstream controller `availableRestoreTarget()`: never reuses an existing path. */
export function findAvailableRestoreTarget(parentDir: string, suggestedName: unknown): string {
  const parent = path.resolve(parentDir)
  const base = path.join(parent, sanitizeFileStem(suggestedName, 'restored-project'))
  if (!fs.existsSync(base)) return base
  for (let suffix = 2; suffix <= 999; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!fs.existsSync(candidate)) return candidate
  }
  throw Object.assign(new Error('PORTABLE_RESTORE_TARGET_EXISTS'), { code: 'PORTABLE_RESTORE_TARGET_EXISTS' })
}

export function resolveNowInput(input: Date | string | (() => Date) | undefined): Date {
  const value = typeof input === 'function' ? input() : input
  if (value === undefined) return new Date()
  if (value instanceof Date && Number.isFinite(value.getTime())) return new Date(value.getTime())
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed)
  }
  throw new ArchiveUsageError('ARCHIVE_NOW_INVALID', 'now must be a valid Date, ISO timestamp or () => Date')
}

/** Ensures a boolean-ish option that must not be combined. */
export function assertExclusiveTargets(first: string | undefined, second: string | undefined, names: string): void {
  if (first !== undefined && second !== undefined) {
    throw new ArchiveUsageError('ARCHIVE_TARGET_AMBIGUOUS', `pass only one of ${names}`)
  }
}
