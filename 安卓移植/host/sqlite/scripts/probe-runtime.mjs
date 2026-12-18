// Runtime probe for node:sqlite (run with system Node; records exact API/behavior facts).
// Usage: node scripts/probe-runtime.mjs [--json]
import { DatabaseSync, StatementSync, backup, constants } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const out = {}
const req = createRequire(import.meta.url)
out.node = process.version
out.sqlite = process.versions.sqlite
out.exports = Object.keys(req('node:sqlite'))
out.dbProto = Object.getOwnPropertyNames(DatabaseSync.prototype)
out.stmtProto = Object.getOwnPropertyNames(StatementSync.prototype)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-sqlite-probe-'))
const errInfo = (e) => ({
  ctor: e?.constructor?.name, name: e?.name, code: e?.code, errcode: e?.errcode, errstr: e?.errstr,
  message: String(e?.message).slice(0, 200), hasErrors: Array.isArray(e?.errors) ? e.errors.length : undefined,
})

// --- errors ---
out.errors = {}
{
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE child (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES parent(id), n INTEGER CHECK (n > 0), s TEXT NOT NULL);
  `)
  db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(1, 'a')
  const capture = (fn) => { try { const r = fn(); return { ok: true, result: r } } catch (e) { return { ok: false, err: errInfo(e) } } }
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

  // binding forms
  out.binding = {}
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

  // value round trips
  out.roundTrip = {}
  out.roundTrip.types = capture(() => db.prepare("SELECT typeof(?) AS t_bool, ? AS bool_v").get(true, true))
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
    return { defaultRead: capture(() => db.prepare('SELECT v FROM bigs').get()), bigRead: capture(() => db.prepare('SELECT v FROM bigs').get()) }
  })

  // run() return shapes
  out.run = {}
  {
    const r = db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)').run(10, 'ten')
    out.run.default = { keys: Object.keys(r), changes: r.changes, changesType: typeof r.changes, rid: String(r.lastInsertRowid), ridType: typeof r.lastInsertRowid }
    out.run.update0 = db.prepare('UPDATE parent SET name = ? WHERE id = ?').run('zzz', 999)
    out.run.update0Types = { changes: out.run.update0.changes, cType: typeof out.run.update0.changes }
    const s = db.prepare('INSERT INTO parent (id, name) VALUES (?, ?)')
    s.setReadBigInts(true)
    const r2 = s.run(11, 'eleven')
    out.run.bigInts = { keys: Object.keys(r2), changes: r2.changes, changesType: typeof r2.changes, rid: String(r2.lastInsertRowid), ridType: typeof r2.lastInsertRowid }
    s.setReadBigInts(false)
    out.run.stmtCols = db.prepare('SELECT id, name AS nm FROM parent WHERE id = ?').columns()
    out.run.stmtProps = { sourceSQL: db.prepare('SELECT 1 AS x').sourceSQL, expandedSQL: db.prepare('SELECT :x AS x').expandedSQL }
  }

  // pragma through prepare
  const pr = (sql) => capture(() => db.prepare(sql).all())
  out.pragma = {
    journalMode: pr('PRAGMA journal_mode'),
    journalModeWal: pr('PRAGMA journal_mode = WAL'),
    journalModeWal2: pr('PRAGMA journal_mode=WAL'),
    userVersion: pr('PRAGMA user_version'),
    userVersionSet: pr('PRAGMA user_version = 7'),
    userVersionAfter: pr('PRAGMA user_version'),
    foreignKeys: pr('PRAGMA foreign_keys'),
    foreignKeysSet: pr('PRAGMA foreign_keys = OFF'),
    foreignKeysAfter: pr('PRAGMA foreign_keys'),
    fkCheck: pr('PRAGMA foreign_key_check'),
    integrity: pr('PRAGMA integrity_check'),
    tableInfo: pr('PRAGMA table_info(parent)'),
    busyTimeout: pr('PRAGMA busy_timeout'),
    busyTimeoutSet: pr('PRAGMA busy_timeout = 123'),
    busyTimeoutAfter: pr('PRAGMA busy_timeout'),
    deferFk: pr('PRAGMA defer_foreign_keys = ON'),
    secureDelete: pr('PRAGMA secure_delete = ON'),
    dataVersion: pr('PRAGMA data_version'),
    walCheckpoint: pr('PRAGMA wal_checkpoint(TRUNCATE)'),
  }
  // trx state
  out.trx = {}
  out.trx.before = db.isTransaction
  db.exec('BEGIN')
  out.trx.inside = db.isTransaction
  db.exec('ROLLBACK')
  out.trx.after = db.isTransaction
  db.exec('BEGIN IMMEDIATE')
  out.trx.immediate = db.isTransaction
  db.exec('ROLLBACK')
  db.exec('SAVEPOINT sp1')
  out.trx.savepoint = db.isTransaction
  db.exec('RELEASE sp1')
  out.trx.afterRelease = db.isTransaction
  // columns type info
  out.columns = capture(() => db.prepare('SELECT id, name AS nm, 1+1 AS two FROM parent').columns())
  // features
  out.features = {}
  const feat = (sql) => capture(() => db.prepare(sql).all())
  out.features.jsonExtract = feat(`SELECT json_extract('{"a":1,"b":[10,20]}','$.b[1]') AS v`)
  out.features.jsonEach = feat(`SELECT value FROM json_each('[1,2,3]')`)
  out.features.jsonType = feat(`SELECT json_type('{"a":1}','$.a') AS v`)
  out.features.jsonb = feat(`SELECT hex(jsonb('{"a":1}')) AS v`)
  out.features.window = feat(`SELECT row_number() OVER (ORDER BY id) AS rn FROM parent ORDER BY id`)
  out.features.strict = capture(() => { db.exec('CREATE TABLE s (id INTEGER PRIMARY KEY, v INT NOT NULL) STRICT'); return db.prepare('SELECT count(*) c FROM sqlite_master WHERE name=?').get('s') })
  out.features.returning = capture(() => db.prepare('INSERT INTO s (v) VALUES (?) RETURNING id, v').get(5))
  out.features.fts5 = capture(() => { db.exec("CREATE VIRTUAL TABLE ft USING fts5(body)"); db.prepare('INSERT INTO ft VALUES (?)').run('hello world'); return db.prepare("SELECT rowid FROM ft WHERE ft MATCH 'hello'").all() })
  out.features.rightJoin = feat(`SELECT 1 AS a FROM (SELECT 1) t1 RIGHT JOIN (SELECT 1) t2 ON 1=1`)
  out.features.octetLength = feat(`SELECT octet_length('abc') AS v`)
  out.features.unistr = feat(`SELECT unistr('\\u4e66') AS v`)
  db.close()
}

// --- open / readonly / fileMustExist ---
out.open = {}
{
  const missing = path.join(tmp, 'missing.db')
  out.open.readonlyMissing = (() => { try { new DatabaseSync(missing, { readOnly: true }); return { ok: true } } catch (e) { return { ok: false, err: errInfo(e) } } })()
  out.open.createDefault = (() => { const d = new DatabaseSync(missing); d.close(); return { exists: fs.existsSync(missing) } })()
  out.open.missingWithOpenFalse = (() => { try { const d = new DatabaseSync(path.join(tmp, 'nope.db'), { open: false }); const r = { isOpen: d.isOpen }; try { d.open(); r.afterOpen = d.isOpen } catch (e) { r.openErr = errInfo(e) } return r } catch (e) { return { ctorErr: errInfo(e) } } })()
  // readonly write error
  const rpath = path.join(tmp, 'ro.db')
  const w = new DatabaseSync(rpath); w.exec('CREATE TABLE t (x)'); w.close()
  const r = new DatabaseSync(rpath, { readOnly: true })
  try { r.exec('INSERT INTO t VALUES (1)'); out.open.roWrite = { ok: true } } catch (e) { out.open.roWrite = { ok: false, err: errInfo(e) } }
  try { r.exec('PRAGMA journal_mode = WAL'); out.open.roPragma = { ok: true } } catch (e) { out.open.roPragma = { ok: false, err: errInfo(e) } }
  out.open.roProps = { isOpen: r.isOpen, isTransaction: r.isTransaction }
  r.close()
  out.open.afterClose = { isOpen: r.isOpen }
  try { r.prepare('SELECT 1') } catch (e) { out.open.afterClosePrepare = errInfo(e) }
  try { r.exec('SELECT 1') } catch (e) { out.open.afterCloseExec = errInfo(e) }
  try { r.close() } catch (e) { out.open.doubleClose = errInfo(e) }
  // busy / locked
  const lpath = path.join(tmp, 'lock.db')
  const a = new DatabaseSync(lpath); a.exec('CREATE TABLE t (x)'); a.exec('BEGIN IMMEDIATE'); a.exec('INSERT INTO t VALUES (1)')
  const b = new DatabaseSync(lpath)
  const t0 = Date.now()
  try { b.exec('BEGIN IMMEDIATE') } catch (e) { out.open.busy = { ...errInfo(e), ms: Date.now() - t0 } }
  a.exec('ROLLBACK'); a.close(); b.close()
  // timeout via pragma busy_timeout
  const a2 = new DatabaseSync(lpath); a2.exec('PRAGMA busy_timeout = 300'); a2.exec('BEGIN IMMEDIATE'); a2.exec('INSERT INTO t VALUES (2)')
  const b2 = new DatabaseSync(lpath); b2.exec('PRAGMA busy_timeout = 150')
  const t1 = Date.now()
  try { b2.exec('BEGIN IMMEDIATE') } catch (e) { out.open.busyWithPragmaTimeout = { ...errInfo(e), ms: Date.now() - t1 } }
  a2.exec('ROLLBACK'); a2.close(); b2.close()
  // timeout constructor option
  try {
    const a3 = new DatabaseSync(lpath, { timeout: 300 }); a3.exec('BEGIN IMMEDIATE'); a3.exec('INSERT INTO t VALUES (3)')
    const b3 = new DatabaseSync(lpath, { timeout: 100 })
    const t2 = Date.now()
    try { b3.exec('BEGIN IMMEDIATE') } catch (e) { out.open.busyWithCtorTimeout = { ...errInfo(e), ms: Date.now() - t2 } }
    out.open.ctorTimeoutAccepted = true
    a3.exec('ROLLBACK'); a3.close(); b3.close()
  } catch (e) { out.open.busyWithCtorTimeout = { ctorErr: errInfo(e) } }
}

// --- backup ---
out.backup = {}
{
  try {
    const src = path.join(tmp, 'src.db')
    const a = new DatabaseSync(src)
    a.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (id INTEGER PRIMARY KEY, s TEXT);')
    a.prepare('INSERT INTO t (s) VALUES (?)').run('one')
    a.prepare('INSERT INTO t (s) VALUES (?)').run('two')
    out.backup.walSizeBefore = fs.existsSync(src + '-wal') ? fs.statSync(src + '-wal').size : 0
    // backup to new path
    const dst = path.join(tmp, 'dst.db')
    const progressCalls = []
    const r = await backup(a, dst, { rate: 1, progress: (p) => progressCalls.push(p) })
    out.backup.result = r
    out.backup.resultType = typeof r
    out.backup.progressCalls = progressCalls.slice(0, 3)
    const chk = new DatabaseSync(dst)
    out.backup.rows = chk.prepare('SELECT COUNT(*) c FROM t').get()
    out.backup.dstJournal = chk.prepare('PRAGMA journal_mode').get()
    chk.close()
    // backup to existing empty file (upstream creates with 'wx' then backups)
    const dstEmpty = path.join(tmp, 'empty-target.db')
    fs.writeFileSync(dstEmpty, '')
    const r2 = await backup(a, dstEmpty)
    const chk2 = new DatabaseSync(dstEmpty)
    out.backup.toExistingEmpty = { pages: r2, rows: chk2.prepare('SELECT COUNT(*) c FROM t').get() }
    chk2.close()
    // backup to existing db file with extra table
    const dstExisting = path.join(tmp, 'existing.db')
    const ex = new DatabaseSync(dstExisting); ex.exec('CREATE TABLE old (z); INSERT INTO old VALUES (1)'); ex.close()
    try {
      await backup(a, dstExisting)
      const chk3 = new DatabaseSync(dstExisting)
      out.backup.toExistingDb = { rows: chk3.prepare('SELECT COUNT(*) c FROM t').get(), hasOld: chk3.prepare("SELECT count(*) c FROM sqlite_master WHERE name='old'").get() }
      chk3.close()
    } catch (e) { out.backup.toExistingDb = { err: errInfo(e) } }
    // backup to existing non-db text file
    const dstText = path.join(tmp, 'text-target.db')
    fs.writeFileSync(dstText, 'not a database at all')
    try { await backup(a, dstText); out.backup.toExistingText = { ok: true } } catch (e) { out.backup.toExistingText = { ok: false, err: errInfo(e) } }
    // backup to missing dir
    try { await backup(a, path.join(tmp, 'nodir', 'x.db')); out.backup.missingDir = { ok: true } } catch (e) { out.backup.missingDir = { ok: false, err: errInfo(e) } }
    // backup from a second connection with WAL data visible? (uncheckpointed from a itself, use b)
    const b = new DatabaseSync(src)
    const dst2 = path.join(tmp, 'dst2.db')
    await backup(b, dst2)
    const chk4 = new DatabaseSync(dst2)
    out.backup.otherConnRows = chk4.prepare('SELECT COUNT(*) c FROM t').get()
    chk4.close(); b.close()
    // readonly source backup
    await a.close()
    const ro = new DatabaseSync(src, { readOnly: true })
    const dst3 = path.join(tmp, 'dst3.db')
    try { const p = await backup(ro, dst3); const c = new DatabaseSync(dst3); out.backup.readonlySource = { pages: p, rows: c.prepare('SELECT COUNT(*) c FROM t').get() }; c.close() } catch (e) { out.backup.readonlySource = { err: errInfo(e) } }
    ro.close()
  } catch (e) { out.backup.fatal = errInfo(e) }
}

// --- cleanup ---
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
const jsonReplacer = (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v)
if (process.argv.includes('--json')) {
  const text = JSON.stringify(out, jsonReplacer, 2)
  const outIdx = process.argv.indexOf('--out')
  if (outIdx >= 0) fs.writeFileSync(process.argv[outIdx + 1], text)
  else console.log(text)
} else console.dir(out, { depth: 8 })
