import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import Database, { SqliteError, mapSqliteError } from '../dist/index.mjs'
import { makeTmp, errInfo } from '../support/helpers.mjs'

function setupErrors() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(`
    CREATE TABLE p (id INTEGER PRIMARY KEY, u TEXT UNIQUE, n TEXT NOT NULL, c INTEGER CHECK(c > 0));
    CREATE TABLE ch (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id));
    CREATE TRIGGER tr BEFORE INSERT ON p WHEN NEW.c = 999 BEGIN SELECT RAISE(ABORT, 'nope-trigger'); END;
    CREATE TABLE st (id INTEGER PRIMARY KEY, v INTEGER NOT NULL) STRICT;
  `)
  db.prepare("INSERT INTO p (id, u, n, c) VALUES (1, 'a', 'x', 1)").run()
  return db
}

function captureError(fn) {
  try { fn(); return null } catch (e) { return e }
}

test('constraint errors map to SqliteError with extended symbolic codes', () => {
  const db = setupErrors()
  const cases = [
    ['UNIQUE', () => db.prepare("INSERT INTO p (id, u, n, c) VALUES (2, 'a', 'y', 1)").run(), 'SQLITE_CONSTRAINT_UNIQUE', /UNIQUE constraint failed: p\.u/],
    ['PRIMARY KEY', () => db.prepare("INSERT INTO p (id, u, n, c) VALUES (1, 'b', 'y', 1)").run(), 'SQLITE_CONSTRAINT_PRIMARYKEY', /UNIQUE constraint failed: p\.id/],
    ['NOT NULL', () => db.prepare("INSERT INTO p (id, u, n, c) VALUES (3, 'c', NULL, 1)").run(), 'SQLITE_CONSTRAINT_NOTNULL', /NOT NULL constraint failed: p\.n/],
    ['CHECK', () => db.prepare("INSERT INTO p (id, u, n, c) VALUES (4, 'd', 'z', 0)").run(), 'SQLITE_CONSTRAINT_CHECK', /CHECK constraint failed/],
    ['FOREIGN KEY', () => db.prepare('INSERT INTO ch (id, pid) VALUES (1, 99)').run(), 'SQLITE_CONSTRAINT_FOREIGNKEY', /FOREIGN KEY constraint failed/],
    ['TRIGGER', () => db.prepare("INSERT INTO p (id, u, n, c) VALUES (5, 'e', 'z', 999)").run(), 'SQLITE_CONSTRAINT_TRIGGER', /nope-trigger/],
    ['STRICT datatype', () => db.prepare("INSERT INTO st (id, v) VALUES (1, 'abc')").run(), 'SQLITE_CONSTRAINT_DATATYPE', /cannot store TEXT value in INTEGER column st\.v/],
  ]
  for (const [label, fn, code, msgRe] of cases) {
    const err = captureError(fn)
    assert.ok(err instanceof SqliteError, `${label}: should be instanceof SqliteError, got ${err?.constructor?.name}`)
    assert.ok(err instanceof Error, `${label}: should be instanceof Error`)
    assert.equal(err.name, 'SqliteError', label)
    assert.equal(err.constructor.name, 'SqliteError', label)
    assert.equal(err.code, code, `${label}: code (got ${err.code}; ${err.message})`)
    assert.match(err.message, msgRe, label)
    assert.equal(typeof err.errcode, 'number', `${label}: errcode kept for diagnostics`)
    assert.equal(typeof err.errstr, 'string', label)
    // errcode / errstr are non-enumerable diagnostics; JSON keeps better-sqlite3 shape ({code})
    assert.deepEqual(Object.keys(err).filter(k => k !== 'stack'), ['code'])
    assert.equal(JSON.parse(JSON.stringify(err)).code, code)
  }
  db.close()
})

test('syntax / missing table / no such column map to SQLITE_ERROR', () => {
  const db = setupErrors()
  for (const fn of [
    () => db.prepare('SELEC 1'),
    () => db.prepare('SELECT * FROM missing_table'),
    () => db.prepare('SELECT missing_column FROM p'),
  ]) {
    const err = captureError(fn)
    assert.ok(err instanceof SqliteError)
    assert.equal(err.code, 'SQLITE_ERROR')
    assert.equal(err.name, 'SqliteError')
  }
  db.close()
})

test('readonly, busy, notadb, cantopen and trigger/transaction rollback errors', () => {
  const tmp = makeTmp()
  try {
    // SQLITE_NOTADB when opening/reading a non-database file
    const textFile = tmp.file('not-a-db.txt')
    fs.writeFileSync(textFile, 'this is definitely not a sqlite database file, just some plain text padding......')
    const dbBad = new Database(textFile)
    let err = captureError(() => dbBad.prepare('SELECT count(*) FROM sqlite_master').get())
    assert.ok(err instanceof SqliteError, `expected SqliteError, got ${err && err.code + ' ' + err.message}`)
    assert.ok(['SQLITE_NOTADB', 'SQLITE_CORRUPT'].includes(err.code), `code was ${err.code}`)
    dbBad.close()

    // SQLITE_READONLY
    const file = tmp.file('ro.db')
    const w = new Database(file)
    w.exec('CREATE TABLE t (x)')
    w.close()
    const ro = new Database(file, { readonly: true })
    err = captureError(() => ro.prepare('INSERT INTO t VALUES (1)').run())
    assert.ok(err instanceof SqliteError)
    assert.equal(err.code, 'SQLITE_READONLY')
    ro.close()

    // SQLITE_BUSY
    const lockFile = tmp.file('busy.db')
    const a = new Database(lockFile)
    a.exec('CREATE TABLE t (x)')
    a.exec('BEGIN IMMEDIATE')
    a.exec('INSERT INTO t VALUES (1)')
    const b = new Database(lockFile, { timeout: 0 })
    err = captureError(() => b.exec('BEGIN IMMEDIATE'))
    assert.ok(err instanceof SqliteError)
    assert.equal(err.code, 'SQLITE_BUSY')
    assert.equal(err.errcode, 5)
    a.exec('ROLLBACK'); a.close(); b.close()

    // SQLITE_CANTOPEN on missing directory/fileMustExist handled at constructor
    err = captureError(() => new Database(tmp.file('missing.db'), { fileMustExist: true }))
    assert.ok(err instanceof SqliteError)
    assert.equal(err.code, 'SQLITE_CANTOPEN')
  } finally { tmp.cleanup() }
})

test('mapSqliteError: synthetic node:sqlite errors for codes not easy to trigger on disk', () => {
  const samples = [
    [13, 'database or disk is full', 'SQLITE_FULL'],
    [8, 'attempt to write a readonly database', 'SQLITE_READONLY'],
    [1544, 'attempt to write a readonly database', 'SQLITE_READONLY_DIRECTORY'],
    [1546, 'disk I/O error', 'SQLITE_IOERR_TRUNCATE'],
    [266, 'disk I/O error', 'SQLITE_IOERR_READ'],
    [11, 'database disk image is malformed', 'SQLITE_CORRUPT'],
    [26, 'file is not a database', 'SQLITE_NOTADB'],
    [5, 'database is locked', 'SQLITE_BUSY'],
    [517, 'database is locked', 'SQLITE_BUSY_SNAPSHOT'],
    [19, 'constraint failed', 'SQLITE_CONSTRAINT'],
    [275, 'constraint failed', 'SQLITE_CONSTRAINT_CHECK'],
    [787, 'constraint failed', 'SQLITE_CONSTRAINT_FOREIGNKEY'],
    [1555, 'constraint failed', 'SQLITE_CONSTRAINT_PRIMARYKEY'],
    [1811, 'constraint failed', 'SQLITE_CONSTRAINT_TRIGGER'],
    [2067, 'constraint failed', 'SQLITE_CONSTRAINT_UNIQUE'],
    [3091, 'constraint failed', 'SQLITE_CONSTRAINT_DATATYPE'],
    [2579, 'constraint failed', 'SQLITE_CONSTRAINT_ROWID'],
    [1, 'SQL logic error', 'SQLITE_ERROR'],
    [14, 'unable to open database file', 'SQLITE_CANTOPEN'],
    [undefined, 'unknown', 'SQLITE_ERROR'],
  ]
  for (const [errcode, message, expected] of samples) {
    const nodeError = Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode, errstr: message })
    const mapped = mapSqliteError(nodeError)
    assert.ok(mapped instanceof SqliteError, `errcode ${errcode}`)
    assert.equal(mapped.name, 'SqliteError')
    assert.equal(mapped.code, expected, `errcode ${errcode} -> ${mapped.code}`)
    assert.equal(mapped.message, message)
    if (errcode !== undefined) assert.equal(mapped.errcode, errcode)
    // non-SQLite errors pass through untouched
    const typeErr = new TypeError('x')
    assert.equal(mapSqliteError(typeErr), typeErr)
    assert.equal(mapSqliteError('str'), 'str')
  }
  // unknown extended error falls back to primary code name
  const unknown = Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 10 | (999 << 8) })
  assert.equal(mapSqliteError(unknown).code, 'SQLITE_IOERR')
})

test('transaction error inside callback is mapped and rolled back', () => {
  const db = setupErrors()
  const tx = db.transaction(() => {
    db.prepare("INSERT INTO p (id, u, n, c) VALUES (2, 'a', 'y', 1)").run()
  })
  const err = captureError(() => tx())
  assert.ok(err instanceof SqliteError)
  assert.equal(err.code, 'SQLITE_CONSTRAINT_UNIQUE')
  assert.equal(db.prepare('SELECT count(*) FROM p').pluck().get(), 1)
  db.close()
})

test('errors from pragma and exec are mapped too', () => {
  const db = setupErrors()
  const err = captureError(() => db.exec('INSERT INTO p (id, u, n, c) VALUES (2, \'a\', \'y\', 1)'))
  assert.ok(err instanceof SqliteError)
  assert.equal(err.code, 'SQLITE_CONSTRAINT_UNIQUE')
  const err2 = captureError(() => db.pragma('foreign_keys = NOT_A_VALID_BOOL'))
  // SQLite may accept or reject; either way any thrown error must be SqliteError
  if (err2) assert.ok(err2 instanceof SqliteError)
  db.close()
})
