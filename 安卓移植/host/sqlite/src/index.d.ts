// Public type declarations for @pagekin/host-sqlite (better-sqlite3-compatible surface, production subset).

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

export class SqliteError extends Error {
  code: string
  readonly errcode?: number
  readonly errstr?: string
  constructor(message: string, code: string, errcode?: number, errstr?: string)
}

export class Statement {
  readonly source: string
  readonly database: Database
  readonly reader: boolean
  readonly readonly: boolean
  readonly busy: boolean
  run(...params: unknown[]): RunResult
  get(...params: unknown[]): any
  all(...params: unknown[]): any[]
  iterate(...params: unknown[]): IterableIterator<any>
  pluck(toggle?: boolean): this
  raw(toggle?: boolean): this
  safeIntegers(toggle?: boolean): this
  bind(...params: unknown[]): this
  columns(): ColumnDefinition[]
}

export declare class Database {
  constructor(filename?: string | Uint8Array | null, options?: DatabaseOptions | null)
  readonly name: string
  readonly memory: boolean
  readonly readonly: boolean
  readonly open: boolean
  readonly inTransaction: boolean
  exec(sql: string): this
  pragma(source: string, options?: PragmaOptions | null): any
  prepare(sql: string): Statement
  transaction<F extends (...args: any[]) => any>(fn: F): TransactionFunction<F>
  backup(filename: string, options?: BackupOptions | null): Promise<BackupProgress>
  defaultSafeIntegers(enabled?: boolean): this
  close(): this
}

export declare function mapSqliteError(error: unknown): unknown

export default Database
