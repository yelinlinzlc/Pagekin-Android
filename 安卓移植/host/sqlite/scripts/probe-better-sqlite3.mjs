// Differential reference probe for real better-sqlite3 (dev machine only; used to pin adapter semantics).
// Usage: node scripts/probe-better-sqlite3.mjs --json --out artifacts/probe-bs.json
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('../../../../node_modules/better-sqlite3')

const out = { betterSqlite3: require('../../../../node_modules/better-sqlite3/package.json').version }
const errInfo = (e) => ({
  ctor: e?.constructor?.name, name: e?.name, code: e?.code, errcode: e?.errcode, errstr: e?.errstr,
  message: String(e?.message).slice(0, 200),
})
const short = (r) => r
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-bs-probe-'))

out.errors = {}
out.binding = {}
out.roundTrip = {}
out.run = {}
out.pragma = {}
out.trx = {}
out.features = {}
out.open = {}
out.backup = {}
{
  const db = new Database(':memory:')
  const capture = (fn) => { try { const r = fn(); return { ok: true, result: r } } catch (e) { return { ok: false, err: errInfo(e) } } }
  db.pragma('foreign_keys = ON')
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE child (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES parent(id), n INTEGER CHECK (n > 0), s TEXT NOT NULL);
  `)
  db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(1, 'a')
  out.errors.unique = capture(() => db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(2, 'a'))
  out.errors.pk = capture(() => db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(1, 'b'))
  out.errors.notnull = capture(() => db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(3, null))
  out.errors.check = capture(() => db.prepare('INSERT INTO child (id, pid, n, s) VALUES (?, ?, ?, ?)').run(1, 1, 0, 'x'))
  out.errors.fk = capture(() => db.prepare('INSERT INTO child (id, pid, n, s) VALUES (?, ?, ?, ?)').run(2, 999, 1, 'x'))
  out.errors.syntax = capture(() => db.prepare('SELEC 1'))
  out.errors.noTable = capture(() => db.prepare('SELECT * FROM missing_tbl'))
  out.errors.tooManyParams = capture(() => db.prepare('SELECT ?').get(1, 2))
  out.errors.tooFewParams = capture(() => db.prepare('SELECT ?, ?').get(1))
  out.errors.unknownNamed = capture(() => db.prepare('SELECT :a').get({ a: 1, b: 2 }))
  out.errors.undefinedBind = capture(() => db.prepare('SELECT ?').get(undefined))
  out.errors.nullBind = capture(() => db.prepare('SELECT ? AS v').get(null))
  out.errors.boolBind = capture(() => db.prepare('SELECT ? AS v').get(true))
  out.errors.bigintBind = capture(() => db.prepare('SELECT ? AS v').get(9007199254740993n))
  out.errors.bigintTooBig = capture(() => db.prepare('SELECT ? AS v').get(2n ** 63n))
  out.errors.dateBind = capture(() => db.prepare('SELECT ? AS v').get(new Date()))
  out.errors.fnBind = capture(() => db.prepare('SELECT ? AS v').get(() => 1))
  out.errors.nanBind = capture(() => db.prepare('SELECT ? AS v').get(NaN))
  out.errors.infBind = capture(() => db.prepare('SELECT ? AS v').get(Infinity))
  out.errors.objBindPos = capture(() => db.prepare('SELECT ? AS v').get({ a: 1 }))
  out.errors.arrBindPos = capture(() => db.prepare('SELECT ?, ? AS v').get([1, 2]))
  out.binding.namedPrefixed = capture(() => db.prepare('SELECT :a AS a, @b AS b, $c AS c').get({ ':a': 1, '@b': 2, '$c': 3 }))
  out.binding.namedBare = capture(() => db.prepare('SELECT :a AS a, @b AS b, $c AS c').get({ a: 1, b: 2, c: 3 }))
  out.binding.namedRepeat = capture(() => db.prepare('SELECT $k AS a, $k AS b').get({ k: 7 }))
  out.binding.namedObjSecond = capture(() => db.prepare('SELECT ? AS a, :b AS b').get(1, { b: 2 }))
  out.binding.namedMixedFirst = capture(() => db.prepare('SELECT :b AS b, ? AS a').get({ b: 2 }, 1))
  out.binding.namedWithNull = capture(() => db.prepare('SELECT :a AS a').get({ a: null }))
  out.binding.namedWithUndefined = capture(() => db.prepare('SELECT :a AS a').get({ a: undefined }))
  out.binding.namedWithUndefinedKey = capture(() => db.prepare('SELECT :a AS a, :b AS b').get({ a: 1, b: undefined }))
  out.binding.namedMissing = capture(() => db.prepare('SELECT :a AS a').get({}))
  out.binding.namedKeyWithQuestion = capture(() => db.prepare('SELECT :a AS a').get({ ':a': 1 }))
  out.roundTrip.types = capture(() => db.prepare('SELECT typeof(?) AS t_bool, ? AS bool_v').get(true, true))
  out.roundTrip.blob = capture(() => {
    const buf = Buffer.from([0, 1, 2, 255])
    db.exec('CREATE TABLE blobs (b BLOB)')
    db.prepare('INSERT INTO blobs VALUES (?)').run(buf)
    const row = db.prepare('SELECT b, typeof(b) AS t, length(b) AS len FROM blobs').get()
    return { ctor: row.b?.constructor?.name, isBuffer: Buffer.isBuffer(row.b), isUint8: row.b instanceof Uint8Array, bytes: Array.from(row.b), t: row.t, len: row.len }
  })
  out.roundTrip.blobU8 = capture(() => db.prepare('SELECT ? AS v').get(new Uint8Array([9, 8, 7])))
  out.roundTrip.text = capture(() => db.prepare('SELECT ? AS v').get('书童😀𠀀abc'))
  out.roundTrip.int = capture(() => db.prepare('SELECT ? AS v').get(42))
  out.roundTrip.real = capture(() => db.prepare('SELECT ? AS v').get(3.5))
  out.roundTrip.big = capture(() => {
    const v = 9007199254740993n
    db.exec('CREATE TABLE bigs (v INTEGER)')
    db.prepare('INSERT INTO bigs VALUES (?)').run(v)
    return { defaultRead: capture(() => db.prepare('SELECT v FROM bigs').get()), bigRead: capture(() => db.prepare('SELECT v FROM bigs').safeIntegers().get()), dbSafe: capture(() => { db.defaultSafeIntegers(true); const r = db.prepare('SELECT v FROM bigs').get(); db.defaultSafeIntegers(false); return r }) }
  })
  const r = db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(10, 'ten')
  out.run.default = { keys: Object.keys(r), changes: r.changes, changesType: typeof r.changes, rid: String(r.lastInsertRowid), ridType: typeof r.lastInsertRowid }
  const s = db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)')
  s.safeIntegers(true)
  const r2 = s.run(11, 'eleven')
  out.run.safeIntegers = { changes: { v: String(r2.changes), t: typeof r2.changes }, rid: { v: String(r2.lastInsertRowid), t: typeof r2.lastInsertRowid } }
  out.run.stmtCols = db.prepare('SELECT id, name AS nm FROM parent WHERE id = ?').columns()
  out.run.stmtProps = { source: db.prepare('SELECT 1 AS x').source, readonly: db.prepare('SELECT 1 AS x').readonly, reader: db.prepare('SELECT 1 AS x').reader, database: typeof db.prepare('SELECT 1 AS x').database, hasBind: typeof db.prepare('SELECT 1').bind, hasRaw: typeof db.prepare('SELECT 1').raw, hasPluck: typeof db.prepare('SELECT 1').pluck, hasExpand: typeof db.prepare('SELECT 1').expand, columnsOnInsert: capture(() => db.prepare('INSERT INTO parent (id,name) VALUES (?,?)').columns()) }
  const pr = (sql) => capture(() => db.prepare(sql).all())
  out.pragma = {
    journalMode: pr('PRAGMA journal_mode'), journalModeWal: pr('PRAGMA journal_mode = WAL'), journalModeWal2: pr('PRAGMA journal_mode=WAL'),
    userVersion: pr('PRAGMA user_version'), userVersionSet: pr('PRAGMA user_version = 7'), userVersionAfter: pr('PRAGMA user_version'),
    foreignKeys: pr('PRAGMA foreign_keys'), foreignKeysSet: pr('PRAGMA foreign_keys = OFF'), foreignKeysAfter: pr('PRAGMA foreign_keys'),
    fkCheck: pr('PRAGMA foreign_key_check'), integrity: pr('PRAGMA integrity_check'), tableInfo: pr('PRAGMA table_info(parent)'),
    busyTimeout: pr('PRAGMA busy_timeout'), busyTimeoutSet: pr('PRAGMA busy_timeout = 123'), busyTimeoutAfter: pr('PRAGMA busy_timeout'),
    deferFk: pr('PRAGMA defer_foreign_keys = ON'), secureDelete: pr('PRAGMA secure_delete = ON'), dataVersion: pr('PRAGMA data_version'),
    walCheckpoint: pr('PRAGMA wal_checkpoint(TRUNCATE)'),
  }
  out.trx.before = db.inTransaction
  db.exec('BEGIN'); out.trx.inside = db.inTransaction; db.exec('ROLLBACK'); out.trx.after = db.inTransaction
  db.exec('BEGIN IMMEDIATE'); out.trx.immediate = db.inTransaction; db.exec('ROLLBACK')
  db.exec('SAVEPOINT sp1'); out.trx.savepoint = db.inTransaction; db.exec('RELEASE sp1'); out.trx.afterRelease = db.inTransaction
  const feat = (sql) => capture(() => db.prepare(sql).all())
  out.features.jsonExtract = feat(`SELECT json_extract('{"a":1,"b":[10,20]}','$.b[1]') AS v`)
  out.features.jsonEach = feat(`SELECT value FROM json_each('[1,2,3]')`)
  out.features.window = feat(`SELECT row_number() OVER (ORDER BY id) AS rn FROM parent ORDER BY id`)
  out.features.strict = capture(() => { db.exec('CREATE TABLE s (id INTEGER PRIMARY KEY, v INT NOT NULL) STRICT'); return db.prepare('SELECT count(*) c FROM sqlite_master WHERE name=?').get('s') })
  out.features.returning = capture(() => db.prepare('INSERT INTO s (v) VALUES (?) RETURNING id, v').get(5))
  out.features.fts5 = capture(() => { db.exec("CREATE VIRTUAL TABLE ft USING fts5(body)"); db.prepare('INSERT INTO ft VALUES (?)').run('hello world'); return db.prepare("SELECT rowid FROM ft WHERE ft MATCH 'hello'").all() })
  // pragma() method behavior
  out.pragmaMethod = {
    journalModeWal: capture(() => db.pragma('journal_mode = WAL')),
    userVersionSimple: capture(() => db.pragma('user_version', { simple: true })),
    foreignKeysSimple: capture(() => db.pragma('foreign_keys', { simple: true })),
    fkCheck: capture(() => db.pragma('foreign_key_check')),
    cacheSizeSimple: capture(() => db.pragma('cache_size', { simple: true })),
    tableInfo: capture(() => db.pragma('table_info(parent)')),
    userVersionSet: capture(() => db.pragma('user_version = 7')),
  }
  out.methods = {
    execReturn: (() => { try { const x = db.exec('SELECT 1'); return { same: x === db, type: typeof x } } catch (e) { return errInfo(e) } })(),
    defaultSafeIntegersReturn: (() => { const x = db.defaultSafeIntegers(true); db.defaultSafeIntegers(false); return { same: x === db } })(),
    openProp: db.open, nameProp: db.name, memoryProp: db.memory, readonlyProp: db.readonly,
    loadExtensionType: typeof db.loadExtension, functionType: typeof db.function, aggregateType: typeof db.aggregate, tableType: typeof db.table,
    transactionProps: (() => { const t = db.transaction(() => 1); return { keys: Object.keys(t), types: { default: typeof t.default, deferred: typeof t.deferred, immediate: typeof t.immediate, exclusive: typeof t.exclusive, database: t.database === db } } })(),
    transactionReturnPromise: (() => { try { const t = db.transaction(async () => 1); return t() } catch (e) { return errInfo(e) } })(),
  }
  db.close()
  out.methods.afterClose = { open: db.open, name: db.name }
  out.methods.closeReturn = (() => { const d = new Database(':memory:'); const r = d.close(); return { same: r === d } })()
}

// open / readonly
{
  const missing = path.join(tmp, 'missing.db')
  out.open.readonlyMissing = (() => { try { new Database(missing, { readonly: true }); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  out.open.fileMustExist = (() => { try { new Database(missing, { fileMustExist: true }); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  out.open.missingDir = (() => { try { new Database(path.join(tmp, 'nodir', 'x.db')); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  out.open.readOnlyOptionName = (() => { try { new Database(':memory:', { readOnly: true }); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  out.open.memoryReadonly = (() => { try { new Database(':memory:', { readonly: true }); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  const rpath = path.join(tmp, 'ro.db')
  const w = new Database(rpath); w.exec('CREATE TABLE t (x)'); w.close()
  const r = new Database(rpath, { readonly: true })
  try { r.exec('INSERT INTO t VALUES (1)'); out.open.roWrite = { ok: true } } catch (e) { out.open.roWrite = { ok: false, err: errInfo(e) } }
  try { r.pragma('journal_mode = WAL'); out.open.roPragma = { ok: true } } catch (e) { out.open.roPragma = { ok: false, err: errInfo(e) } }
  out.open.roProps = { open: r.open, inTransaction: r.inTransaction, readonly: r.readonly, name: r.name }
  r.close()
  out.open.afterClose = { open: r.open, readonly: r.readonly, name: r.name }
  try { r.prepare('SELECT 1') } catch (e) { out.open.afterClosePrepare = errInfo(e) }
  try { r.exec('SELECT 1') } catch (e) { out.open.afterCloseExec = errInfo(e) }
  try { r.close() } catch (e) { out.open.doubleClose = errInfo(e) }
  const lpath = path.join(tmp, 'lock.db')
  const a = new Database(lpath); a.exec('CREATE TABLE t (x)'); a.exec('BEGIN IMMEDIATE'); a.exec('INSERT INTO t VALUES (1)')
  const b = new Database(lpath, { timeout: 0 })
  const t0 = Date.now()
  try { b.exec('BEGIN IMMEDIATE') } catch (e) { out.open.busy = { ...errInfo(e), ms: Date.now() - t0 } }
  a.exec('ROLLBACK'); a.close(); b.close()
  const a2 = new Database(lpath, { timeout: 150 }); a2.exec('BEGIN IMMEDIATE'); a2.exec('INSERT INTO t VALUES (2)')
  const b2 = new Database(lpath, { timeout: 150 })
  const t1 = Date.now()
  try { b2.exec('BEGIN IMMEDIATE') } catch (e) { out.open.busyWithTimeout = { ...errInfo(e), ms: Date.now() - t1 } }
  a2.exec('ROLLBACK'); a2.close(); b2.close()
}

// backup
{
  const src = path.join(tmp, 'src.db')
  const a = new Database(src)
  a.pragma('journal_mode = WAL'); a.pragma('wal_autocheckpoint = 0')
  a.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, s TEXT)')
  a.prepare('INSERT INTO t (s) VALUES (?)').run('one')
  a.prepare('INSERT INTO t (s) VALUES (?)').run('two')
  const dst = path.join(tmp, 'dst.db')
  const progressCalls = []
  try {
    const r = await a.backup(dst, { progress: (p) => { progressCalls.push({ ...p }); return 0x7fffffff } })
    out.backup.result = r; out.backup.resultKeys = Object.keys(r || {}); out.backup.progressCalls = progressCalls
    const chk = new Database(dst); out.backup.rows = chk.prepare('SELECT COUNT(*) c FROM t').get(); out.backup.dstJournal = chk.pragma('journal_mode'); chk.close()
  } catch (e) { out.backup.fatal = errInfo(e) }
  const dstEmpty = path.join(tmp, 'empty-target.db'); fs.writeFileSync(dstEmpty, '')
  try { const r = await a.backup(dstEmpty); const c = new Database(dstEmpty); out.backup.toExistingEmpty = { result: r, rows: c.prepare('SELECT COUNT(*) c FROM t').get() }; c.close() } catch (e) { out.backup.toExistingEmpty = { err: errInfo(e) } }
  const dstExisting = path.join(tmp, 'existing.db'); const ex = new Database(dstExisting); ex.exec('CREATE TABLE old (z); INSERT INTO old VALUES (1)'); ex.close()
  try { const r = await a.backup(dstExisting); const c = new Database(dstExisting); out.backup.toExistingDb = { result: r, rows: c.prepare('SELECT COUNT(*) c FROM t').get(), hasOld: c.prepare("SELECT count(*) c FROM sqlite_master WHERE name='old'").get() }; c.close() } catch (e) { out.backup.toExistingDb = { err: errInfo(e) } }
  const dstText = path.join(tmp, 'text-target.db'); fs.writeFileSync(dstText, 'not a database at all')
  try { await a.backup(dstText); out.backup.toExistingText = { ok: true } } catch (e) { out.backup.toExistingText = { ok: false, err: errInfo(e) } }
  try { await a.backup(path.join(tmp, 'nodir', 'x.db')); out.backup.missingDir = { ok: true } } catch (e) { out.backup.missingDir = { ok: false, err: errInfo(e) } }
  try { await a.backup(':memory:'); out.backup.memoryTarget = { ok: true } } catch (e) { out.backup.memoryTarget = { ok: false, err: errInfo(e) } }
  try { await a.backup(''); out.backup.emptyTarget = { ok: true } } catch (e) { out.backup.emptyTarget = { ok: false, err: errInfo(e) } }
  try { await a.backup(dst, { progress: () => 'x' }); out.backup.badProgress = { ok: true } } catch (e) { out.backup.badProgress = { ok: false, err: errInfo(e) } }
  const b = new Database(src)
  const dst2 = path.join(tmp, 'dst2.db'); await b.backup(dst2)
  const chk4 = new Database(dst2); out.backup.otherConnRows = chk4.prepare('SELECT COUNT(*) c FROM t').get(); chk4.close(); b.close()
  a.close()
  const ro = new Database(src, { readonly: true }); const dst3 = path.join(tmp, 'dst3.db')
  try { const p = await ro.backup(dst3); const c = new Database(dst3); out.backup.readonlySource = { pages: p, rows: c.prepare('SELECT COUNT(*) c FROM t').get() }; c.close() } catch (e) { out.backup.readonlySource = { err: errInfo(e) } }
  ro.close()
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
const jsonReplacer = (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v)
const text = JSON.stringify(out, jsonReplacer, 2)
const outIdx = process.argv.indexOf('--out')
if (outIdx >= 0) fs.writeFileSync(process.argv[outIdx + 1], text)
else console.log(text)
