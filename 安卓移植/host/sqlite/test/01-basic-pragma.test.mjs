import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Database, { Database as NamedDatabase, SqliteError } from '../dist/index.mjs'
import { makeTmp, errInfo } from '../support/helpers.mjs'

test('exports: default and named Database are identical, SqliteError exported', () => {
  assert.equal(Database, NamedDatabase)
  assert.equal(typeof Database, 'function')
  assert.equal(typeof SqliteError, 'function')
})

test('memory database basics and properties', () => {
  const db = new Database(':memory:')
  assert.equal(db.name, ':memory:')
  assert.equal(db.memory, true)
  assert.equal(db.readonly, false)
  assert.equal(db.open, true)
  assert.equal(db.inTransaction, false)
  // better-sqlite3 default: foreign keys ON, busy_timeout 5000
  assert.deepEqual(db.pragma('foreign_keys'), [{ foreign_keys: 1 }])
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000)
  const ret = db.close()
  assert.equal(ret, db)
  assert.equal(db.open, false)
  assert.equal(db.inTransaction, false)
  assert.equal(db.name, ':memory:')
  // close() is idempotent in better-sqlite3 v13
  assert.equal(db.close(), db)
  assert.throws(() => db.prepare('SELECT 1'), /The database connection is not open/)
  assert.throws(() => db.exec('SELECT 1'), /The database connection is not open/)
})

test('temporary/anonymous databases (empty filename and null)', () => {
  for (const filename of ['', null, undefined]) {
    const db = new Database(filename)
    assert.equal(db.memory, true)
    assert.equal(db.open, true)
    db.exec('CREATE TABLE t (x)')
    db.prepare('INSERT INTO t VALUES (?)').run(1)
    assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 1)
    db.close()
  }
})

test('file database: WAL, foreign_keys, user_version, secure_delete, integrity_check, foreign_key_check', () => {
  const tmp = makeTmp()
  try {
    const file = tmp.file('project.db')
    const db = new Database(file)
    assert.equal(db.name, file)
    assert.equal(db.memory, false)
    assert.equal(db.readonly, false)
    assert.equal(db.open, true)

    assert.deepEqual(db.pragma('journal_mode = WAL'), [{ journal_mode: 'wal' }])
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal')
    assert.deepEqual(db.pragma('foreign_keys = ON'), [])
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
    assert.deepEqual(db.pragma('user_version = 7'), [])
    assert.equal(db.pragma('user_version', { simple: true }), 7)
    assert.deepEqual(db.pragma('user_version'), [{ user_version: 7 }])
    assert.deepEqual(db.pragma('secure_delete = ON'), [{ secure_delete: 1 }])
    assert.equal(db.pragma('secure_delete', { simple: true }), 1)
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('integrity_check'), [{ integrity_check: 'ok' }])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    assert.ok(db.pragma('data_version', { simple: true }) >= 1)
    assert.ok(db.pragma('page_count', { simple: true }) > 0)
    assert.ok(db.pragma('freelist_count', { simple: true }) >= 0)
    assert.equal(db.pragma('wal_autocheckpoint', { simple: true }), 1000)
    assert.deepEqual(db.pragma('no_such_pragma_xyz'), [])
    assert.equal(db.pragma('no_such_pragma_xyz', { simple: true }), undefined)

    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('x')
    assert.deepEqual(db.pragma('defer_foreign_keys = ON'), [])
    assert.equal(db.pragma('defer_foreign_keys', { simple: true }), 1)
    const ckpt = db.pragma('wal_checkpoint(TRUNCATE)')
    assert.equal(Array.isArray(ckpt), true)
    assert.equal(ckpt.length, 1)
    assert.deepEqual(Object.keys(ckpt[0]).sort(), ['busy', 'checkpointed', 'log'])
    const rows = db.pragma('table_info(t)')
    assert.deepEqual(rows.map(r => r.name), ['id', 'v'])
    assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype)
    db.close()
  } finally { tmp.cleanup() }
})

test('close + reopen persistence (WAL data survives)', () => {
  const tmp = makeTmp()
  try {
    const file = tmp.file('persist.db')
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.pragma('user_version = 3')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('书童·第一章')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('第二章 😀')
    assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), ['书童·第一章', '第二章 😀'])
    db.close()

    const db2 = new Database(file)
    assert.equal(db2.pragma('journal_mode', { simple: true }), 'wal')
    assert.equal(db2.pragma('user_version', { simple: true }), 3)
    assert.deepEqual(db2.prepare('SELECT v FROM t ORDER BY id').pluck().all(), ['书童·第一章', '第二章 😀'])
    db2.close()
  } finally { tmp.cleanup() }
})

test('constructor option validation matches better-sqlite3 messages', () => {
  assert.throws(() => new Database(123), /Expected first argument to be a string/)
  assert.throws(() => new Database(':memory:', 5), /Expected second argument to be an options object/)
  assert.throws(() => new Database(':memory:', { readOnly: true }), /Misspelled option "readOnly" should be "readonly"/)
  assert.throws(() => new Database(':memory:', { memory: true }), /Option "memory" was removed/)
  assert.throws(() => new Database(':memory:', { readonly: 'yes' }), /Expected the "readonly" option to be a boolean/)
  assert.throws(() => new Database(':memory:', { readonly: true }), /In-memory\/temporary databases cannot be readonly/)
  assert.throws(() => new Database(':memory:', { timeout: -1 }), /Expected the "timeout" option to be a positive integer/)
  assert.throws(() => new Database(':memory:', { timeout: 1.5 }), /Expected the "timeout" option to be a positive integer/)
  assert.throws(() => new Database(':memory:', { timeout: 2147483648 }), /cannot be greater than 2147483647/)
  assert.throws(() => new Database(':memory:', { verbose: 1 }), /Expected the "verbose" option to be a function/)
  // unknown options are ignored like better-sqlite3
  const db = new Database(':memory:', { somethingUnknown: 42 })
  db.close()
})

test('fileMustExist with an existing 0-byte file (upstream createProjectDatabase flow: wx empty file then new Database(file, { fileMustExist: true }))', () => {
  const tmp = makeTmp()
  try {
    const file = tmp.file('empty.db')
    const fd = fs.openSync(file, 'wx', 0o600)
    fs.closeSync(fd)
    const db = new Database(file, { fileMustExist: true })
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE t (x INTEGER PRIMARY KEY)')
    db.prepare('INSERT INTO t DEFAULT VALUES').run()
    db.close()
    const ro = new Database(file, { readonly: true, fileMustExist: true })
    assert.equal(ro.prepare('SELECT count(*) FROM t').pluck().get(), 1)
    ro.close()
  } finally { tmp.cleanup() }
})

test('fileMustExist / readonly / missing directory', () => {
  const tmp = makeTmp()
  try {
    const missing = tmp.file('missing.db')
    let info = errInfo(() => new Database(missing, { fileMustExist: true }))
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_CANTOPEN')
    assert.equal(fs.existsSync(missing), false)

    info = errInfo(() => new Database(missing, { readonly: true }))
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_CANTOPEN')

    info = errInfo(() => new Database(path.join(tmp.dir, 'no-such-dir', 'x.db')))
    assert.equal(info.name, 'TypeError')
    assert.match(info.message, /directory does not exist/)

    const file = tmp.file('ro.db')
    const w = new Database(file)
    w.exec('CREATE TABLE t (x)')
    w.prepare('INSERT INTO t VALUES (?)').run(1)
    w.close()

    const r = new Database(file, { readonly: true })
    assert.equal(r.readonly, true)
    assert.equal(r.open, true)
    assert.equal(r.prepare('SELECT count(*) FROM t').pluck().get(), 1)
    info = errInfo(() => r.exec('INSERT INTO t VALUES (2)'))
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_READONLY')
    info = errInfo(() => r.pragma('journal_mode = WAL'))
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_READONLY')
    r.close()
    assert.equal(r.open, false)
    assert.equal(r.readonly, true)
  } finally { tmp.cleanup() }
})

test('timeout option drives busy_timeout PRAGMA and blocks instead of failing immediately', () => {
  const tmp = makeTmp()
  try {
    const file = tmp.file('lock.db')
    const a = new Database(file)
    a.exec('CREATE TABLE t (x)')
    a.exec('BEGIN IMMEDIATE')
    a.exec('INSERT INTO t VALUES (1)')

    const b0 = new Database(file, { timeout: 0 })
    assert.equal(b0.pragma('busy_timeout', { simple: true }), 0)
    let t0 = Date.now()
    let info = errInfo(() => b0.exec('BEGIN IMMEDIATE'))
    let elapsed = Date.now() - t0
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_BUSY')
    assert.ok(elapsed < 1000, `timeout 0 returned after ${elapsed}ms`)
    b0.close()

    const b1 = new Database(file, { timeout: 120 })
    assert.equal(b1.pragma('busy_timeout', { simple: true }), 120)
    t0 = Date.now()
    info = errInfo(() => b1.exec('BEGIN IMMEDIATE'))
    elapsed = Date.now() - t0
    assert.equal(info.name, 'SqliteError')
    assert.equal(info.code, 'SQLITE_BUSY')
    assert.ok(elapsed >= 90, `timeout 120 waited only ${elapsed}ms`)

    a.exec('ROLLBACK')
    a.close()
    b1.close()
  } finally { tmp.cleanup() }
})

test('exec returns this; exec input validation; multi-statement exec', () => {
  const db = new Database(':memory:')
  assert.equal(db.exec(''), db)
  assert.equal(db.exec('CREATE TABLE a (x); CREATE TABLE b (y);'), db)
  assert.ok(db.prepare("SELECT count(*) FROM sqlite_master WHERE name IN ('a','b')").pluck().get() === 2)
  assert.throws(() => db.exec(123), /Expected first argument to be a string/)
  const info = errInfo(() => db.exec('INSERT INTO nope VALUES (1)'))
  assert.equal(info.name, 'SqliteError')
  assert.equal(info.code, 'SQLITE_ERROR')
  db.close()
})
