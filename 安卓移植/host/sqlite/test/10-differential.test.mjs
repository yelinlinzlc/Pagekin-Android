// Differential compatibility test against the real desktop better-sqlite3 (13.0.3) when it can be loaded
// on this dev machine. Skipped automatically when native better-sqlite3 is unavailable (e.g. Android/Node 24.5).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import AdapterDatabase from '../dist/index.mjs'
import { projectRoot, makeTmp } from '../support/helpers.mjs'

const require = createRequire(import.meta.url)
let RealDatabase = null
try {
  RealDatabase = require(path.resolve(projectRoot, '../../../node_modules/better-sqlite3'))
  // probe that the native prebuild actually loads
  const probe = new RealDatabase(':memory:')
  probe.prepare('SELECT 1').get()
  probe.close()
} catch { RealDatabase = null }

const norm = (value) => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === 'bigint' ? { $bigint: v.toString() } : v))
const capture = (fn) => {
  try { return { ok: true, value: norm(fn()) } } catch (e) {
    return { ok: false, name: e.name, code: e.code, message: e.message }
  }
}
const both = (fn) => ({ adapter: fn(AdapterDatabase), real: fn(RealDatabase) })

test('differential: CRUD, row shape, pluck/raw/iterate, pragma, safeIntegers, transactions, errors', (t) => {
  if (!RealDatabase) { t.skip('desktop better-sqlite3 native binding not loadable here'); return }

  const tmp = makeTmp()
  const scenario = (Database) => {
    const out = {}
    const db = new Database(':memory:')
    out.pragmaInitial = {
      foreignKeys: capture(() => db.pragma('foreign_keys')),
      fkSimple: capture(() => db.pragma('foreign_keys', { simple: true })),
      busyTimeout: capture(() => db.pragma('busy_timeout', { simple: true })),
      journal: capture(() => db.pragma('journal_mode', { simple: true })),
    }
    out.props = { name: db.name, memory: db.memory, readonly: db.readonly, open: db.open, inTransaction: db.inTransaction }
    db.pragma('foreign_keys = ON')
    db.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY, u TEXT UNIQUE, n TEXT NOT NULL, c INTEGER CHECK(c > 0));
      CREATE TABLE child (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES parent(id));
      CREATE TRIGGER tr BEFORE INSERT ON parent WHEN NEW.c = 999 BEGIN SELECT RAISE(ABORT, 'nope'); END;
      CREATE TABLE strict_t (id INTEGER PRIMARY KEY, v INTEGER NOT NULL) STRICT;
    `)
    const ins = db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)')
    out.run1 = norm(ins.run(1, 'a', 'x', 1))
    out.run2 = norm(ins.run(2, 'b', 'y', 2))
    out.runUpdate = norm(db.prepare('UPDATE parent SET c = c + 1 WHERE id <= ?').run(2))
    out.runNoop = norm(db.prepare('DELETE FROM parent WHERE id = ?').run(99))
    out.get = norm(db.prepare('SELECT * FROM parent WHERE id = ?').get(1))
    out.getNone = capture(() => db.prepare('SELECT * FROM parent WHERE id = ?').get(99))
    out.allPluck = norm(db.prepare('SELECT u FROM parent ORDER BY id').pluck().all())
    out.allRaw = norm(db.prepare('SELECT id, u FROM parent ORDER BY id').raw().all())
    out.pluckRaw = norm(db.prepare('SELECT id, u FROM parent ORDER BY id').pluck().raw().all())
    out.rawPluck = norm(db.prepare('SELECT id, u FROM parent ORDER BY id').raw().pluck().all())
    out.iter = norm([...db.prepare('SELECT id FROM parent ORDER BY id').iterate()])
    out.iterEmpty = capture(() => { const it = db.prepare('SELECT id FROM parent WHERE 0').iterate(); return [it.next(), it.next()] })
    out.columns = norm(db.prepare('SELECT id, u AS name FROM parent').columns())
    out.stmtProps = (() => { const s = db.prepare('SELECT id FROM parent WHERE id = ?'); return { source: s.source, reader: s.reader, readonly: s.readonly, hasDatabase: !!s.database } })()
    out.rowProto = (() => { const row = db.prepare('SELECT id FROM parent LIMIT 1').get(); return { ownKeys: Object.keys(row), protoIsObject: Object.getPrototypeOf(row) === Object.prototype } })()

    const named = db.prepare('SELECT @a AS a, @b AS b, ? AS c')
    out.named1 = capture(() => named.get({ a: 1, b: 'two' }, 3))
    out.named2 = capture(() => db.prepare('SELECT ? AS c, :a AS a').get(3, { a: 4 }))
    out.namedExtra = capture(() => db.prepare('SELECT :a AS a').get({ a: 1, zz: 2 }))
    out.namedMissing = capture(() => db.prepare('SELECT :a AS a, :b AS b').get({ a: 1 }))
    out.namedPrefixedKey = capture(() => db.prepare('SELECT :a AS a').get({ ':a': 1 }))
    out.namedUndefined = capture(() => db.prepare('SELECT :a AS a').get({ a: undefined }))
    out.bindTypes = {
      null: capture(() => db.prepare('SELECT ? AS v').get(null)),
      undefined: capture(() => db.prepare('SELECT ? AS v').get(undefined)),
      nan: capture(() => db.prepare('SELECT ? AS v').get(NaN)),
      inf: capture(() => db.prepare('SELECT ? AS v').get(Infinity)),
      date: capture(() => db.prepare('SELECT ? AS v').get(new Date())),
      fn: capture(() => db.prepare('SELECT ? AS v').get(() => 1)),
      bigintTooBig: capture(() => db.prepare('SELECT ? AS v').get(2n ** 63n)),
      arrayPos: capture(() => db.prepare('SELECT ? AS a, ? AS b').get([1, 2])),
      nestedArray: capture(() => db.prepare('SELECT ? AS a, ? AS b').get([[1, 2]])),
      tooMany: capture(() => db.prepare('SELECT ?').get(1, 2)),
      tooFew: capture(() => db.prepare('SELECT ?, ?').get(1)),
      objPos: capture(() => db.prepare('SELECT ? AS v').get({ a: 1 })),
      buffer: capture(() => db.prepare('SELECT typeof(?) AS t, hex(?) AS h').get(Buffer.from([1, 2, 255]), Buffer.from([1, 2, 255]))),
    }
    out.bigints = (() => {
      db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(10, 'big', 'big', 9007199254740993n)
      const plain = db.prepare('SELECT c FROM parent WHERE id = 10').pluck().get()
      const safeStmt = db.prepare('SELECT c FROM parent WHERE id = 10').safeIntegers()
      const safeVal = safeStmt.pluck().get()
      const runSafe = db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').safeIntegers().run(11, 'big2', 'big2', 5n)
      return { plain, plainType: typeof plain, safeVal: norm(safeVal), safeType: typeof safeVal, runSafe: norm(runSafe), changesType: typeof runSafe.changes, ridType: typeof runSafe.lastInsertRowid }
    })()
    out.bind = (() => {
      const s = db.prepare('SELECT ? AS a, ? AS b')
      const r1 = s.bind(1, 2)
      const first = r1.get()
      let extra = null
      try { r1.get(3) } catch (e) { extra = { name: e.name, message: e.message } }
      let twice = null
      try { r1.bind(1) } catch (e) { twice = { name: e.name, message: e.message } }
      return { sameObject: r1 === s, first: norm(first), extra, twice }
    })()
    // errors
    const err = (fn) => { try { fn(); return null } catch (e) { return { name: e.name, ctor: e.constructor.name, code: e.code, message: e.message } } }
    out.errors = {
      unique: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(3, 'a', 'x', 1)),
      pk: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(1, 'z', 'x', 1)),
      notnull: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(4, 'q', null, 1)),
      check: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(5, 'r', 'x', 0)),
      fk: err(() => db.prepare('INSERT INTO child (id, pid) VALUES (?, ?)').run(1, 999)),
      trigger: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(6, 's', 'x', 999)),
      strict: err(() => db.prepare('INSERT INTO strict_t (id, v) VALUES (?, ?)').run(1, 'abc')),
      syntax: err(() => db.prepare('SELEC 1')),
      noTable: err(() => db.prepare('SELECT * FROM nope')),
      insertGet: err(() => db.prepare("INSERT INTO parent (id, u, n, c) VALUES (7, 't', 'x', 1)").get()),
      insertAll: err(() => db.prepare("INSERT INTO parent (id, u, n, c) VALUES (7, 't', 'x', 1)").all()),
      insertColumns: err(() => db.prepare("INSERT INTO parent (id, u, n, c) VALUES (7, 't', 'x', 1)").columns()),
      insertRaw: err(() => db.prepare("INSERT INTO parent (id, u, n, c) VALUES (7, 't', 'x', 1)").raw()),
      insertPluck: err(() => db.prepare("INSERT INTO parent (id, u, n, c) VALUES (7, 't', 'x', 1)").pluck()),
      selectRun: (() => { try { const r = db.prepare('SELECT * FROM parent WHERE id = 1').run(); return { changes: r.changes, sameRidType: typeof r.lastInsertRowid } } catch (e) { return { name: e.name, message: e.message } } })(),
      multiPrepare: err(() => db.prepare('SELECT 1; SELECT 2')),
      emptyPrepare: err(() => db.prepare('')),
      executeBindValidation: err(() => db.prepare('INSERT INTO parent (id, u, n, c) VALUES (?, ?, ?, ?)').run(50, 'v', 'x', 1)),
    }
    // pragma via prepare/document ordering
    out.pragmaMore = {
      userVersionSet: capture(() => db.pragma('user_version = 7')),
      userVersion: capture(() => db.pragma('user_version')),
      tableInfoNames: capture(() => db.pragma('table_info(parent)').map(r => r.name)),
      integritySimple: capture(() => db.pragma('integrity_check', { simple: true })),
      fkCheck: capture(() => db.pragma('foreign_key_check')),
      unknown: capture(() => db.pragma('no_such_pragma')),
    }
    // transactions
    db.exec('CREATE TABLE tx (v INTEGER)')
    const insTx = db.prepare('INSERT INTO tx (v) VALUES (?)')
    const inner = db.transaction((v) => { insTx.run(v); throw new Error('inner-fail') })
    const outer = db.transaction((v) => { insTx.run(v); try { inner(v + 1) } catch { /* swallow */ } insTx.run(v + 2); return 'ok' })
    out.tx = {
      ret: capture(() => outer(10)),
      vals: norm(db.prepare('SELECT v FROM tx ORDER BY rowid').pluck().all()),
      rollback: (() => { const t = db.transaction(() => { insTx.run(99); throw new Error('boom') }); const e = err(() => t()); return { e, vals: norm(db.prepare('SELECT v FROM tx ORDER BY v').pluck().all()) } })(),
      promise: err(() => db.transaction(async () => 1)()),
      keys: (() => { const t = db.transaction(() => 1); return Object.keys(t) })(),
      props: (() => { const t = db.transaction(() => 1); return { defaultSame: t.default === t, databaseSame: t.database === db } })(),
      modes: ['deferred', 'immediate', 'exclusive'].map((m) => { const t = db.transaction(() => db.inTransaction)[m]; return t() }),
      manual: (() => { db.exec('BEGIN'); const inside = db.inTransaction; const sp = db.transaction(() => db.inTransaction)(); db.exec('ROLLBACK'); return { inside, sp, after: db.inTransaction } })(),
    }
    // close
    out.close = (() => { const d = new Database(':memory:'); const ret = d.close() === d; return { open: d.open, ret, name: d.name } })()
    out.closeDouble = err(() => db.close())
    out.opsAfterClose = { prepare: err(() => db.prepare('SELECT 1')), exec: err(() => db.exec('SELECT 1')), close: err(() => db.close()) }
    out.ctorValidation = {
      readOnly: err(() => new Database(':memory:', { readOnly: true })),
      memoryOpt: err(() => new Database(':memory:', { memory: true })),
      readonlyType: err(() => new Database(':memory:', { readonly: 'x' })),
      readonlyMemory: err(() => new Database(':memory:', { readonly: true })),
      timeoutNeg: err(() => new Database(':memory:', { timeout: -1 })),
      timeoutBig: err(() => new Database(':memory:', { timeout: 2147483648 })),
      verboseType: err(() => new Database(':memory:', { verbose: 1 })),
      filenameType: err(() => new Database(123)),
      firstMissingDir: err(() => new Database(path.join(tmp.dir, 'no-dir', 'x.db'))),
    }
    out.ctorMissing = err(() => new Database(path.join(tmp.dir, 'missing.db'), { fileMustExist: true }))
    out.ctorReadonlyMissing = err(() => new Database(path.join(tmp.dir, 'missing.db'), { readonly: true }))
    return out
  }

  const adapter = scenario(AdapterDatabase)
  const real = scenario(RealDatabase)
  for (const key of Object.keys(real)) {
    assert.deepEqual(adapter[key], real[key], `differential mismatch in section "${key}"`)
  }

  // Intentional, documented difference: booleans bind as INTEGER 1/0 in the adapter (per P2-3 requirement;
  // node:sqlite native behavior), while desktop better-sqlite3 v13 throws TypeError for booleans.
  const aDb = new AdapterDatabase(':memory:')
  const rDb = new RealDatabase(':memory:')
  assert.deepEqual({ ...aDb.prepare('SELECT ? AS v, typeof(?) AS t').get(true, true) }, { v: 1, t: 'integer' })
  assert.deepEqual({ ...aDb.prepare('SELECT ? AS v, typeof(?) AS t').get(false, false) }, { v: 0, t: 'integer' })
  assert.throws(() => rDb.prepare('SELECT ? AS v').get(true), /can only bind/)
  aDb.close(); rDb.close()
  tmp.cleanup()
})
