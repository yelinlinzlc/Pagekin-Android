// better-sqlite3-compatible adapter over Node 24.5+ built-in `node:sqlite` (DatabaseSync).
// Target runtime: Node 24.5.0 (Android libnode / nodejs-mobile) and Node 26.x (dev host).
// Only stable node:sqlite APIs available in Node 24.5 are used:
//   DatabaseSync(path, { readOnly, enableForeignKeyConstraints })
//   db.open/isOpen, db.close(), db.prepare(), db.exec(), db.isOpen, db.isTransaction (v24.0.0+)
//   StatementSync: run/get/all/iterate/columns, setReadBigInts, setReturnArrays,
//                  setAllowBareNamedParameters, setAllowUnknownNamedParameters
//   sqlite.backup(sourceDb, path, { source?, rate?, progress? })
// Deliberately NOT used (added in Node versions after 24.5 or never existed): db.serialize/deserialize,
// db.createTagStore, db.aggregate/function differences, statement.close.

import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Buffer } from 'node:buffer'
import { sqliteCodeName } from './error-codes'
import { getSqlInfo, isPlainObject, guessReadonlySql, type SqlInfo } from './sql'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class SqliteError extends Error {
  code: string

  constructor(message: string, code: string, errcode?: number, errstr?: string) {
    super(message)
    this.code = code
    if (errcode !== undefined) {
      Object.defineProperty(this, 'errcode', { value: errcode, enumerable: false, writable: false, configurable: true })
    }
    if (errstr !== undefined) {
      Object.defineProperty(this, 'errstr', { value: errstr, enumerable: false, writable: false, configurable: true })
    }
    if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(this, SqliteError)
  }
}
Object.defineProperty(SqliteError.prototype, 'name', { value: 'SqliteError', writable: true, enumerable: false, configurable: true })

interface NodeSqliteErrorShape {
  code?: unknown
  errcode?: unknown
  errstr?: unknown
  message?: unknown
  stack?: unknown
}

/** Maps node:sqlite errors (`ERR_SQLITE_ERROR` + `errcode`/`errstr`) to better-sqlite3-style `SqliteError`. */
export function mapSqliteError(error: unknown): unknown {
  if (error instanceof SqliteError) return error
  if (error && typeof error === 'object') {
    const e = error as NodeSqliteErrorShape
    if (e.code === 'ERR_SQLITE_ERROR' || typeof e.errcode === 'number') {
      const errcode = typeof e.errcode === 'number' ? e.errcode : undefined
      const mapped = new SqliteError(
        String(e.message ?? 'SQLite error'),
        sqliteCodeName(errcode),
        errcode,
        typeof e.errstr === 'string' ? e.errstr : undefined,
      )
      if (typeof e.stack === 'string') {
        try {
          Object.defineProperty(mapped, 'stack', {
            value: e.stack.replace(/^Error:/, 'SqliteError:'),
            writable: true,
            configurable: true,
          })
        } catch { /* ignore */ }
      }
      return mapped
    }
  }
  return error
}

function rethrowSqlite(error: unknown): never {
  throw mapSqliteError(error)
}

// ---------------------------------------------------------------------------
// Binding helpers
// ---------------------------------------------------------------------------

const BIND_TYPE_ERROR = 'SQLite3 can only bind numbers, strings, bigints, buffers, and null'
const BIGINT_TOO_BIG = 'The bound string, buffer, or bigint is too big'
const MIN_INT64 = -(2n ** 63n)
const MAX_INT64 = 2n ** 63n - 1n

function normalizeBindValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  switch (typeof value) {
    case 'number':
      // better-sqlite3 stores NaN / ±Infinity as SQL NULL
      return Number.isFinite(value) ? value : null
    case 'bigint':
      if (value < MIN_INT64 || value > MAX_INT64) throw new RangeError(BIGINT_TOO_BIG)
      return value
    case 'string':
      return value
    case 'boolean':
      // Adapter policy (per P2-3 requirement): booleans bind as SQLite INTEGER 1/0.
      // node:sqlite binds booleans natively as INTEGER 1/0; better-sqlite3 v13 rejects them.
      // Return BigInt so node:sqlite binds INTEGER (plain JS numbers bind as SQLITE_REAL).
      return value ? 1n : 0n
    case 'object': {
      if (Buffer.isBuffer(value) || value instanceof ArrayBuffer) return value
      if (ArrayBuffer.isView(value)) return value
      if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return value
      throw new TypeError(BIND_TYPE_ERROR)
    }
    default:
      // function, symbol
      throw new TypeError(BIND_TYPE_ERROR)
  }
}

function convertResultValue(value: unknown, safeIntegers: boolean): unknown {
  if (typeof value === 'bigint') return safeIntegers ? value : Number(value)
  if (value instanceof Uint8Array) {
    // node:sqlite returns a fresh Uint8Array per BLOB value; expose a zero-copy Buffer view (better-sqlite3 parity).
    return Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  return value
}

function getBooleanOption(options: Record<string, unknown>, key: string): boolean {
  if (!(key in options)) return false
  const value = options[key]
  if (typeof value !== 'boolean') throw new TypeError(`Expected the "${key}" option to be a boolean`)
  return value
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export interface DatabaseOptions {
  readonly?: boolean
  fileMustExist?: boolean
  timeout?: number
  verbose?: ((message?: unknown, ...additionalArgs: unknown[]) => void) | null
  nativeBinding?: string | object | null
  [key: string]: unknown
}

export interface RunResult {
  changes: number
  lastInsertRowid: number | bigint
}

export interface ColumnDefinition {
  name: string
  column: string | null
  table: string | null
  database: string | null
  type: string | null
  [key: string]: unknown
}

export interface BackupProgress {
  totalPages: number
  remainingPages: number
}

export interface BackupOptions {
  attached?: string
  progress?: ((progress: BackupProgress) => number | undefined | void) | null
}

export interface PragmaOptions {
  simple?: boolean
}

export interface TransactionFunction<F extends (...args: any[]) => any = (...args: any[]) => any> {
  (...args: Parameters<F>): ReturnType<F>
  default: TransactionFunction<F>
  deferred: TransactionFunction<F>
  immediate: TransactionFunction<F>
  exclusive: TransactionFunction<F>
  database: Database
}

type RawDb = {
  isOpen?: boolean
  isTransaction?: boolean
  close(): void
  exec(sql: string): void
  prepare(sql: string): RawStmt
}
type RawStmt = {
  setReadBigInts(enabled: boolean): void
  setReturnArrays(enabled: boolean): void
  setAllowBareNamedParameters(enabled: boolean): void
  setAllowUnknownNamedParameters(enabled: boolean): void
  columns(): ColumnDefinition[]
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  iterate(...params: unknown[]): Iterator<unknown> & { return?: (value?: unknown) => unknown }
}

const SAVEPOINT_SQL = 'SAVEPOINT `\t_bs3.\t`'
const RELEASE_SQL = 'RELEASE `\t_bs3.\t`'
const ROLLBACK_TO_SQL = 'ROLLBACK TO `\t_bs3.\t`'

export class Database {
  declare rawDb: RawDb
  declare dbName: string
  declare dbMemory: boolean
  declare dbReadonly: boolean
  declare defaultSafe: boolean
  declare verboseFn: ((message?: unknown, ...additionalArgs: unknown[]) => void) | null
  declare closedFlag: boolean

  constructor(filenameGiven?: string | Uint8Array | null, options?: DatabaseOptions | null) {
    if (Buffer.isBuffer(filenameGiven)) {
      throw new TypeError('Buffer database images (serialize/deserialize) are not supported by @pagekin/host-sqlite')
    }
    let filenameArg = filenameGiven
    if (filenameArg == null) filenameArg = ''
    if (typeof filenameArg !== 'string') throw new TypeError('Expected first argument to be a string')
    if (options == null) options = {}
    if (typeof options !== 'object') throw new TypeError('Expected second argument to be an options object')
    if ('readOnly' in options) throw new TypeError('Misspelled option "readOnly" should be "readonly"')
    if ('memory' in options) throw new TypeError('Option "memory" was removed in v7.0.0 (use ":memory:" filename instead)')

    const filename = filenameArg.trim()
    const anonymous = filename === '' || filename === ':memory:'
    const readonly = getBooleanOption(options, 'readonly')
    const fileMustExist = getBooleanOption(options, 'fileMustExist')
    const timeout = 'timeout' in options ? options.timeout : 5000
    const verbose = 'verbose' in options ? options.verbose : null

    if (readonly && anonymous) throw new TypeError('In-memory/temporary databases cannot be readonly')
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 0) {
      throw new TypeError('Expected the "timeout" option to be a positive integer')
    }
    if (timeout > 0x7fffffff) throw new RangeError('Option "timeout" cannot be greater than 2147483647')
    if (verbose != null && typeof verbose !== 'function') throw new TypeError('Expected the "verbose" option to be a function')

    if (!anonymous && !filename.startsWith('file:')) {
      if (!fs.existsSync(path.dirname(filename))) {
        throw new TypeError('Cannot open database because the directory does not exist')
      }
      if (fileMustExist && !fs.existsSync(filename)) {
        throw new SqliteError('unable to open database file', 'SQLITE_CANTOPEN', 14, 'unable to open database file')
      }
    }

    let raw: RawDb
    try {
      // node:sqlite enables foreign keys by default, matching better-sqlite3's compiled default
      // (PRAGMA foreign_keys -> 1 on a fresh better-sqlite3 connection).
      raw = new DatabaseSync(filename, { readOnly: readonly, enableForeignKeyConstraints: true }) as unknown as RawDb
    } catch (error) {
      rethrowSqlite(error)
    }
    try {
      // better-sqlite3 default timeout is 5000 ms; node:sqlite default is 0. PRAGMA busy_timeout works on
      // every Node version that ships node:sqlite (constructor `timeout` option is newer/less certain).
      raw!.exec(`PRAGMA busy_timeout = ${timeout}`)
    } catch (error) {
      try { raw!.close() } catch { /* ignore */ }
      rethrowSqlite(error)
    }

    this.rawDb = raw!
    this.dbName = filename
    this.dbMemory = anonymous
    this.dbReadonly = readonly
    this.verboseFn = verbose as ((message?: unknown, ...additionalArgs: unknown[]) => void) | null
    this.defaultSafe = false
    this.closedFlag = false
  }

  get name(): string { return this.dbName }
  get memory(): boolean { return this.dbMemory }
  get readonly(): boolean { return this.dbReadonly }
  get open(): boolean {
    if (this.closedFlag) return false
    const raw = this.rawDb as { isOpen?: boolean } | undefined
    if (raw && typeof raw.isOpen === 'boolean') return raw.isOpen
    return !this.closedFlag
  }
  get inTransaction(): boolean {
    if (!this.open) return false
    const raw = this.rawDb as { isTransaction?: boolean } | undefined
    if (raw && typeof raw.isTransaction === 'boolean') return raw.isTransaction
    return false
  }

  _ensureOpen(): void {
    if (!this.open) throw new TypeError('The database connection is not open')
  }

  _execControl(sql: string): void {
    try {
      this.rawDb.exec(sql)
    } catch (error) {
      rethrowSqlite(error)
    }
  }

  exec(sql: string): this {
    if (typeof sql !== 'string') throw new TypeError('Expected first argument to be a string')
    this._ensureOpen()
    if (this.verboseFn) this.verboseFn(sql)
    try {
      this.rawDb.exec(sql)
    } catch (error) {
      rethrowSqlite(error)
    }
    return this
  }

  pragma(source: string, options?: PragmaOptions | null): unknown {
    if (typeof source !== 'string') throw new TypeError('Expected first argument to be a string')
    if (options == null) options = {}
    if (typeof options !== 'object') throw new TypeError('Expected second argument to be an options object')
    const simple = getBooleanOption(options as Record<string, unknown>, 'simple')
    this._ensureOpen()
    if (this.verboseFn) this.verboseFn(`PRAGMA ${source}`)
    let stmt: RawStmt
    try {
      stmt = this.rawDb.prepare(`PRAGMA ${source}`)
    } catch (error) {
      rethrowSqlite(error)
    }
    try {
      if (simple) {
        const row = stmt!.get() as Record<string, unknown> | undefined
        if (row === undefined || row === null) return undefined
        for (const key in row) return convertResultValue(row[key], false)
        return undefined
      }
      const rows = stmt!.all() as Array<Record<string, unknown>>
      return rows.map((row) => {
        const out: Record<string, unknown> = {}
        for (const key in row) out[key] = convertResultValue(row[key], false)
        return out
      })
    } catch (error) {
      rethrowSqlite(error)
    }
  }

  prepare(sql: string): Statement {
    if (typeof sql !== 'string') throw new TypeError('Expected first argument to be a string')
    this._ensureOpen()
    const info = getSqlInfo(sql)
    if (info.statementCount === 0) throw new RangeError('The supplied SQL string contains no statements')
    if (info.statementCount > 1) throw new RangeError('The supplied SQL string contains more than one statement')
    if (this.verboseFn) this.verboseFn(sql)
    let rawStmt: RawStmt
    try {
      rawStmt = this.rawDb.prepare(sql)
      rawStmt.setReadBigInts(true)
      rawStmt.setAllowBareNamedParameters(true)
      rawStmt.setAllowUnknownNamedParameters(true)
      rawStmt.setReturnArrays(false)
    } catch (error) {
      rethrowSqlite(error)
    }
    return new Statement(this, rawStmt!, sql, info)
  }

  transaction<F extends (...args: any[]) => any>(fn: F): TransactionFunction<F> {
    if (typeof fn !== 'function') throw new TypeError('Expected first argument to be a function')
    const database = this
    const make = (begin: string): TransactionFunction<F> => {
      const wrapper = function (this: unknown, ...args: unknown[]): unknown {
        database._ensureOpen()
        const nested = database.inTransaction
        const before = nested ? SAVEPOINT_SQL : begin
        const after = nested ? RELEASE_SQL : 'COMMIT'
        const undo = nested ? ROLLBACK_TO_SQL : 'ROLLBACK'
        database._execControl(before)
        try {
          const result = fn.apply(this, args)
          if (result && typeof (result as { then?: unknown }).then === 'function') {
            throw new TypeError('Transaction function cannot return a promise')
          }
          database._execControl(after)
          return result
        } catch (error) {
          if (database.inTransaction) {
            database._execControl(undo)
            if (undo !== 'ROLLBACK') database._execControl(after)
          }
          throw error
        }
      } as unknown as TransactionFunction<F>
      return wrapper
    }
    const wrappers = { default: make('BEGIN'), deferred: make('BEGIN DEFERRED'), immediate: make('BEGIN IMMEDIATE'), exclusive: make('BEGIN EXCLUSIVE') }
    for (const key of ['default', 'deferred', 'immediate', 'exclusive'] as const) {
      const fnWrapper = wrappers[key]
      Object.defineProperties(fnWrapper, {
        default: { value: wrappers.default },
        deferred: { value: wrappers.deferred },
        immediate: { value: wrappers.immediate },
        exclusive: { value: wrappers.exclusive },
        database: { value: database, enumerable: true },
      })
    }
    return wrappers.default
  }

  async backup(filename: string, options?: BackupOptions | null): Promise<BackupProgress> {
    if (typeof filename !== 'string') throw new TypeError('Expected first argument to be a string')
    if (options == null) options = {}
    if (typeof options !== 'object') throw new TypeError('Expected second argument to be an options object')
    filename = filename.trim()
    const attached = 'attached' in options ? options.attached : 'main'
    const handler = 'progress' in options ? options.progress : null
    if (!filename) throw new TypeError('Backup filename cannot be an empty string')
    if (filename === ':memory:') throw new TypeError('Invalid backup filename ":memory:"')
    if (typeof attached !== 'string') throw new TypeError('Expected the "attached" option to be a string')
    if (!attached) throw new TypeError('The "attached" option cannot be an empty string')
    if (handler != null && typeof handler !== 'function') throw new TypeError('Expected the "progress" option to be a function')
    this._ensureOpen()

    const dir = path.dirname(filename)
    try {
      await fs.promises.access(dir)
    } catch {
      throw new TypeError('Cannot save backup because the directory does not exist')
    }

    const progressState: { last: BackupProgress | null } = { last: null }
    const nodeOptions: { source?: string; rate?: number; progress?: (progress: BackupProgress) => void } = { rate: 100 }
    if (attached !== 'main') nodeOptions.source = attached
    if (handler) {
      nodeOptions.progress = (progress: BackupProgress) => {
        const snapshot: BackupProgress = { totalPages: progress.totalPages, remainingPages: progress.remainingPages }
        progressState.last = snapshot
        const ret = handler(snapshot)
        if (ret !== undefined) {
          if (typeof ret !== 'number' || ret !== ret) throw new TypeError('Expected progress callback to return a number or undefined')
        }
      }
    }
    let pages: unknown
    try {
      pages = await sqliteBackup(this.rawDb as never, filename, nodeOptions as never)
    } catch (error) {
      rethrowSqlite(error)
    }
    const last = progressState.last as BackupProgress | null
    const totalPages = last ? last.totalPages : (typeof pages === 'number' ? pages : Number(pages) || 0)
    return { totalPages, remainingPages: 0 }
  }

  defaultSafeIntegers(enabled?: boolean): this {
    if (enabled === undefined) enabled = true
    if (typeof enabled !== 'boolean') throw new TypeError('Expected first argument to be a boolean')
    this.defaultSafe = enabled
    return this
  }

  close(): this {
    // better-sqlite3 v13 close() is idempotent: calling it again returns the database without throwing.
    if (!this.open) return this
    try {
      this.rawDb.close()
    } catch (error) {
      rethrowSqlite(error)
    }
    this.closedFlag = true
    return this
  }

  // --- APIs present in better-sqlite3 but unused by upstream production code (explicit failures, not silent no-ops) ---
  function(..._args: unknown[]): never { throw new Error('Database.function() is not implemented by @pagekin/host-sqlite') }
  aggregate(..._args: unknown[]): never { throw new Error('Database.aggregate() is not implemented by @pagekin/host-sqlite') }
  table(..._args: unknown[]): never { throw new Error('Database.table() is not implemented by @pagekin/host-sqlite') }
  loadExtension(..._args: unknown[]): never { throw new Error('Database.loadExtension() is not implemented by @pagekin/host-sqlite') }
  serialize(..._args: unknown[]): never { throw new Error('Database.serialize() is not implemented by @pagekin/host-sqlite on Node 24.5') }
  unsafeMode(..._args: unknown[]): never { throw new Error('Database.unsafeMode() is not implemented by @pagekin/host-sqlite') }
}

// ---------------------------------------------------------------------------
// Statement
// ---------------------------------------------------------------------------

class Statement {
  declare databaseRef: Database
  declare rawStmt: RawStmt
  declare sql: string
  declare info: SqlInfo
  declare safe: boolean
  declare pluckMode: boolean
  declare rawMode: boolean
  declare appliedRawMode: boolean
  declare boundArgs: unknown[] | null
  declare readerCache: boolean | undefined
  declare readonlyCache: boolean | undefined

  constructor(db: Database, rawStmt: RawStmt, sql: string, info: SqlInfo) {
    this.databaseRef = db
    this.rawStmt = rawStmt
    this.sql = sql
    this.info = info
    this.safe = db.defaultSafe
    this.pluckMode = false
    this.rawMode = false
    this.appliedRawMode = false
    this.boundArgs = null
    this.readerCache = undefined
    this.readonlyCache = undefined
  }

  get source(): string { return this.sql }
  get database(): Database { return this.databaseRef }
  get reader(): boolean { return this._isReader() }
  get readonly(): boolean {
    if (this.readonlyCache === undefined) this.readonlyCache = guessReadonlySql(this.sql)
    return this.readonlyCache
  }
  get busy(): boolean { return false }

  _isReader(): boolean {
    if (this.readerCache !== undefined) return this.readerCache
    let columns: unknown[] | null = null
    try {
      columns = this.rawStmt.columns()
    } catch (error) {
      rethrowSqlite(error)
    }
    this.readerCache = Array.isArray(columns) && columns.length > 0
    return this.readerCache
  }

  _requireReader(methodMessage: string): void {
    if (!this._isReader()) throw new TypeError(methodMessage)
  }

  _applyReturnArrays(): void {
    if (this.appliedRawMode !== this.rawMode) {
      try {
        this.rawStmt.setReturnArrays(this.rawMode)
      } catch (error) {
        rethrowSqlite(error)
      }
      this.appliedRawMode = this.rawMode
    }
  }

  _normalizeArgs(params: unknown[]): unknown[] {
    if (this.boundArgs !== null) {
      if (params.length > 0) throw new TypeError('This statement already has bound parameters')
      return this.boundArgs
    }
    let named: Record<string, unknown> | null = null
    const positional: unknown[] = []
    const pushPositional = (value: unknown): void => { positional.push(normalizeBindValue(value)) }
    for (const arg of params) {
      if (Array.isArray(arg)) {
        for (let i = 0; i < arg.length; i++) pushPositional(arg[i])
      } else if (isPlainObject(arg)) {
        if (named === null) named = {}
        for (const key of Object.keys(arg)) named[key] = normalizeBindValue(arg[key])
      } else {
        pushPositional(arg)
      }
    }
    const info = this.info
    if (info.named.length > 0) {
      for (let i = 0; i < info.named.length; i++) {
        const name = info.named[i]
        if (named === null || !Object.prototype.hasOwnProperty.call(named, name)) {
          throw new RangeError(`Missing named parameter "${name}"`)
        }
      }
    }
    if (positional.length > info.positionalSlots) throw new RangeError('Too many parameter values were provided')
    if (positional.length < info.positionalSlots) throw new RangeError('Too few parameter values were provided')
    if (info.named.length > 0 && named !== null) return [named, ...positional]
    return positional
  }

  _convertRow(row: unknown): unknown {
    if (row === undefined || row === null) return undefined
    const safe = this.safe
    if (Array.isArray(row)) {
      for (let i = 0; i < row.length; i++) row[i] = convertResultValue(row[i], safe)
      return row
    }
    if (this.pluckMode) {
      for (const key in row as Record<string, unknown>) return convertResultValue((row as Record<string, unknown>)[key], safe)
      return undefined
    }
    // node:sqlite rows have a null prototype; better-sqlite3 rows are ordinary objects with Object.prototype.
    const out: Record<string, unknown> = {}
    const source = row as Record<string, unknown>
    for (const key in source) {
      const value = convertResultValue(source[key], safe)
      if (key === '__proto__') {
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
      } else {
        out[key] = value
      }
    }
    return out
  }

  run(...params: unknown[]): RunResult {
    this.databaseRef._ensureOpen()
    const args = this._normalizeArgs(params)
    let result: { changes: number | bigint; lastInsertRowid: number | bigint }
    try {
      result = this.rawStmt.run(...args)
    } catch (error) {
      rethrowSqlite(error)
    }
    const rawChanges = result!.changes
    const rawRid = result!.lastInsertRowid
    const changes = typeof rawChanges === 'bigint' ? Number(rawChanges) : rawChanges
    let lastInsertRowid: number | bigint
    if (this.safe) {
      lastInsertRowid = typeof rawRid === 'bigint' ? rawRid : BigInt(rawRid)
    } else {
      lastInsertRowid = typeof rawRid === 'bigint' ? Number(rawRid) : rawRid
    }
    // better-sqlite3 13 keeps `changes` a number even in safeIntegers mode; lastInsertRowid becomes bigint.
    return { changes, lastInsertRowid }
  }

  get(...params: unknown[]): unknown {
    this.databaseRef._ensureOpen()
    this._requireReader('This statement does not return data. Use run() instead')
    const args = this._normalizeArgs(params)
    this._applyReturnArrays()
    let row: unknown
    try {
      row = this.rawStmt.get(...args)
    } catch (error) {
      rethrowSqlite(error)
    }
    return this._convertRow(row)
  }

  all(...params: unknown[]): unknown[] {
    this.databaseRef._ensureOpen()
    this._requireReader('This statement does not return data. Use run() instead')
    const args = this._normalizeArgs(params)
    this._applyReturnArrays()
    let rows: unknown[]
    try {
      rows = this.rawStmt.all(...args)
    } catch (error) {
      rethrowSqlite(error)
    }
    const out = new Array(rows.length)
    for (let i = 0; i < rows.length; i++) out[i] = this._convertRow(rows[i])
    return out
  }

  iterate(...params: unknown[]): IterableIterator<unknown> {
    this.databaseRef._ensureOpen()
    this._requireReader('This statement does not return data. Use run() instead')
    const args = this._normalizeArgs(params)
    this._applyReturnArrays()
    let iterator: Iterator<unknown> & { return?: (value?: unknown) => unknown }
    try {
      iterator = this.rawStmt.iterate(...args)
    } catch (error) {
      rethrowSqlite(error)
    }
    const self = this
    const rawIt = iterator!
    const wrapper: IterableIterator<unknown> = {
      next(): IteratorResult<unknown> {
        let step: IteratorResult<unknown>
        try {
          step = rawIt.next()
        } catch (error) {
          rethrowSqlite(error)
        }
        if (step.done) return { value: undefined, done: true }
        return { value: self._convertRow(step.value), done: false }
      },
      return(value?: unknown): IteratorResult<unknown> {
        try {
          if (typeof rawIt.return === 'function') rawIt.return(value)
        } catch (error) {
          rethrowSqlite(error)
        }
        return { value, done: true }
      },
      throw(error?: unknown): IteratorResult<unknown> {
        throw error
      },
      [Symbol.iterator](): IterableIterator<unknown> { return this },
    }
    return wrapper
  }

  pluck(toggle?: boolean): this {
    if (toggle !== undefined && typeof toggle !== 'boolean') throw new TypeError('Expected first argument to be a boolean')
    const on = toggle === undefined ? true : toggle
    if (on) this._requireReader('The pluck() method is only for statements that return data')
    this.pluckMode = on
    if (on) this.rawMode = false
    return this
  }

  raw(toggle?: boolean): this {
    if (toggle !== undefined && typeof toggle !== 'boolean') throw new TypeError('Expected first argument to be a boolean')
    const on = toggle === undefined ? true : toggle
    if (on) this._requireReader('The raw() method is only for statements that return data')
    this.rawMode = on
    if (on) this.pluckMode = false
    return this
  }

  safeIntegers(toggle?: boolean): this {
    if (toggle !== undefined && typeof toggle !== 'boolean') throw new TypeError('Expected first argument to be a boolean')
    this.safe = toggle === undefined ? true : toggle
    return this
  }

  bind(...params: unknown[]): this {
    if (this.boundArgs !== null) throw new TypeError('The bind() method can only be invoked once per statement object')
    this.boundArgs = this._normalizeArgs(params)
    return this
  }

  columns(): ColumnDefinition[] {
    this.databaseRef._ensureOpen()
    this._requireReader('The columns() method is only for statements that return data')
    let cols: ColumnDefinition[]
    try {
      cols = this.rawStmt.columns()
    } catch (error) {
      rethrowSqlite(error)
    }
    return cols!.map((c) => ({
      name: c.name,
      column: c.column ?? null,
      table: c.table ?? null,
      database: c.database ?? null,
      type: c.type ?? null,
    }))
  }
}

export { Statement }

export default Database
