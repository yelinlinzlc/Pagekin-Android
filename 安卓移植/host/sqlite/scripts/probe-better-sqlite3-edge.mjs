import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const Database = require('../../../../node_modules/better-sqlite3')
const out = {}
const cap = (fn) => { try { return { ok: true, r: fn() } } catch (e) { return { ok: false, name: e.name, code: e.code, message: String(e.message).slice(0, 160) } } }
const db = new Database(':memory:')
db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, c TEXT); INSERT INTO t VALUES (1, 10, 20, \'x\'), (2, 30, 40, \'y\')')
out.selectRun = cap(() => db.prepare('SELECT * FROM t').run())
out.selectRunWithParam = cap(() => db.prepare('SELECT * FROM t WHERE id=?').run(1))
out.insertGet = cap(() => db.prepare('INSERT INTO t (a,b,c) VALUES (1,2,\'z\')').get())
out.insertAll = cap(() => db.prepare('INSERT INTO t (a,b,c) VALUES (1,2,\'z\')').all())
out.insertIterate = cap(() => { const it = db.prepare('INSERT INTO t (a,b,c) VALUES (1,2,\'z\')').iterate(); return it.next ? 'iterator' : 'x' })
out.insertColumns = cap(() => db.prepare('INSERT INTO t (a,b,c) VALUES (1,2,\'z\')').columns())
out.returningRun = cap(() => db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'r') RETURNING id").run())
out.returningAll = cap(() => db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'r2') RETURNING id").all())
out.pragmaInsertReader = { selReader: db.prepare('SELECT 1').reader, selReadonly: db.prepare('SELECT 1').readonly, insReader: db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'q')").reader, insReadonly: db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'q')").readonly, retReader: db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'q') RETURNING id").reader, retReadonly: db.prepare("INSERT INTO t (a,b,c) VALUES (1,2,'q') RETURNING id").readonly }

// binding matrix
const m = (label, sql, fn) => { out['bind_' + label] = cap(() => fn(db.prepare(sql))) }
m('arrayPos', 'SELECT ? AS a, ? AS b', (s) => s.get([1, 2]))
m('arrayPosWithExtra', 'SELECT ? AS a, ? AS b', (s) => s.get([1, 2], 3))
m('nestedArrayPos', 'SELECT ? AS a, ? AS b', (s) => s.get([[1, 2]]))
m('arrayPlusPos', 'SELECT ? AS a, ? AS b', (s) => s.get(1, [2]))
m('posNull', 'SELECT ? AS a', (s) => s.get(null))
m('posUndefined', 'SELECT ? AS a', (s) => s.get(undefined))
m('posBool', 'SELECT ? AS a', (s) => s.get(true))
m('namedExtra', 'SELECT :a AS a', (s) => s.get({ a: 1, zz: 9 }))
m('namedExtraPrefixed', 'SELECT :a AS a', (s) => s.get({ ':a': 1, 'zz': 9 }))
m('namedMissing', 'SELECT :a AS a, :b AS b', (s) => s.get({ a: 1 }))
m('namedUndef', 'SELECT :a AS a, :b AS b', (s) => s.get({ a: 1, b: undefined }))
m('namedNull', 'SELECT :a AS a', (s) => s.get({ a: null }))
m('namedThenPos', 'SELECT :a AS a, ? AS b', (s) => s.get({ a: 1 }, 2))
m('posThenNamed', 'SELECT ? AS a, :b AS b', (s) => s.get(2, { b: 1 }))
m('posThenNamed2', 'SELECT ? AS a, :b AS b', (s) => s.get(2, { b: 1, c: 3 }))
m('namedWithArray', 'SELECT :a AS a, ? AS b', (s) => s.get({ a: 1 }, [2]))
m('mixedBind', 'SELECT ?1 AS a, ?2 AS b, :c AS c', (s) => s.get(1, 2, { c: 3 }))
m('mixedBind2', 'SELECT ?1 AS a, :b AS b, ?2 AS c', (s) => s.get({ b: 2 }, 1, 3))
m('namedDollarBare', 'SELECT $a AS a', (s) => s.get({ a: 1 }))
m('namedAtBare', 'SELECT @a AS a', (s) => s.get({ a: 1 }))
m('namedAtPrefixed', 'SELECT @a AS a', (s) => s.get({ '@a': 1 }))
m('namedDollarPrefixed', 'SELECT $a AS a', (s) => s.get({ '$a': 1 }))
m('namedDouble', 'SELECT :a AS a, :a AS a2', (s) => s.get({ a: 5 }))
m('datePos', 'SELECT ? AS a', (s) => s.get(new Date()))
m('bufferPos', 'SELECT typeof(?) AS t, length(?) AS l', (s) => s.get(Buffer.from([1, 2, 3]), Buffer.from([9])))
m('bigintPos', 'SELECT ? AS a', (s) => s.get(9007199254740993n))
m('bigintSafeRead', 'SELECT ? AS a', (s) => s.safeIntegers().get(9007199254740993n))

// safeIntegers / defaultSafeIntegers details
out.safe = {}
{
  const big = db.prepare('SELECT 9007199254740993 AS v')
  out.safe.defaultDb = { hasMethod: typeof db.defaultSafeIntegers, ret: db.defaultSafeIntegers() === db }
  out.safe.existingStmtAfterDefault = cap(() => big.get())
  const fresh = db.prepare('SELECT 9007199254740993 AS v')
  out.safe.freshStmtAfterDefault = cap(() => fresh.get())
  out.safe.disableRet = db.defaultSafeIntegers(false) === db
  out.safe.freshStmtAfterDisable = cap(() => db.prepare('SELECT 9007199254740993 AS v').get())
  const s = db.prepare('UPDATE t SET a=a WHERE id<=?')
  out.safe.updateChangesSafe = cap(() => s.safeIntegers().run(1))
  out.safe.updateChangesDefault = cap(() => db.prepare('UPDATE t SET a=a WHERE id<=?').run(1))
  out.safe.updateChangesSafe1 = cap(() => db.prepare('UPDATE t SET a=a WHERE id<=?').safeIntegers(true).run(1))
  const s2 = db.prepare('INSERT INTO t (a,b,c) VALUES (1,2,\'k\')')
  out.safe.insertSafe = cap(() => s2.safeIntegers().run())
  out.safe.safeIntegersRet = db.prepare('SELECT 1').safeIntegers() === undefined ? 'undefined' : 'statement'
  const s3 = db.prepare('SELECT 1'); out.safe.safeIntegersTrueRet = s3.safeIntegers(true) === s3; out.safe.safeIntegersFalseRet = s3.safeIntegers(false) === s3
  const s4 = db.prepare('SELECT 1'); out.safe.pluckRet = s4.pluck() === s4; out.safe.rawRet = s4.raw() === s4
  out.safe.pluckRawGet = cap(() => db.prepare('SELECT 1 AS a, 2 AS b').raw().get())
  out.safe.pluckRawPluckGet = cap(() => db.prepare('SELECT 1 AS a, 2 AS b').raw().pluck().get())
  out.safe.pluckRawAll = cap(() => db.prepare('SELECT 1 AS a, 2 AS b UNION ALL SELECT 3,4').pluck().raw().all())
  out.safe.rawInsertAll = cap(() => db.prepare("INSERT INTO t (a,b,c) VALUES(1,2,'w')").raw().all())
  out.safe.bound = cap(() => { const b = db.prepare('SELECT ? AS a, ? AS b').bind(1, 2); return { get: b.get(), getExtra: (() => { try { return b.get(3) } catch (e) { return e.message } })() } })
  out.safe.bindEmpty = cap(() => db.prepare('SELECT 1 AS a').bind().get())
  out.safe.bindRetNew = (() => { const x = db.prepare('SELECT ? AS a'); return x.bind(1) !== x })()
  out.safe.bindThenSafe = cap(() => db.prepare('SELECT ? AS a').bind(1).pluck().get())
  out.safe.pluckIterate = cap(() => [...db.prepare('SELECT 1 UNION ALL SELECT 2').pluck().iterate()])
  out.safe.iterateReturnType = (() => { const it = db.prepare('SELECT 1').iterate(); const r = { keys: Object.keys(it), hasNext: typeof it.next, hasReturn: typeof it.return, hasThrow: typeof it.throw, iterSelf: it[Symbol.iterator]() === it }; it.return?.(); return r })()
  out.safe.iterNoParam = cap(() => { const it = db.prepare('SELECT ? AS a').iterate(7); const r = it.next(); it.return?.(); return r })
  out.safe.iterDone = cap(() => { const it = db.prepare('SELECT 1 AS a').iterate(); it.next(); return it.next() })
  out.safe.columns = cap(() => db.prepare('SELECT id, a AS aa, c FROM t').columns())
  out.safe.columnsOrderKeys = Object.keys(db.prepare('SELECT 1 AS x').columns()[0])
  out.safe.stmtKeys = Object.keys(db.prepare('SELECT 1 AS x'))
  const st = db.prepare('SELECT 1 AS x'); out.safe.stmtOwnProps = Object.getOwnPropertyNames(st); out.safe.stmtProto = Object.getOwnPropertyNames(Object.getPrototypeOf(st))
}
// transactions
out.tx = {}
{
  const t = db.transaction((a, b) => a + b)
  out.tx.ret = t(2, 3)
  out.tx.thisPass = (() => { const o = { x: 5, f: db.transaction(function () { return this.x }) }; return o.f() })()
  out.tx.nestedReturn = (() => { const inner = db.transaction((v) => v * 2); const outer = db.transaction((v) => inner(v) + 1); return outer(10) })()
  out.tx.rollbackNested = (() => {
    db.exec('CREATE TABLE tx1 (v INTEGER)')
    const inner = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (2)').run(); throw new Error('inner-fail') })
    const outer = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (1)').run(); try { inner() } catch {} db.prepare('INSERT INTO tx1 VALUES (3)').run(); return 'ok' })
    const r = outer(); return { r, vals: db.prepare('SELECT v FROM tx1 ORDER BY v').pluck().all() }
  })()
  out.tx.outerRollbackAfterInner = (() => {
    db.exec('DELETE FROM tx1')
    const inner = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (2)').run() })
    const outer = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (1)').run(); inner(); throw new Error('outer-fail') })
    let err = null; try { outer() } catch (e) { err = e.message }
    return { err, vals: db.prepare('SELECT v FROM tx1 ORDER BY v').pluck().all() }
  })()
  out.tx.nestedProps = (() => { const t2 = db.transaction(() => 1); return { d: t2.default === t2, deferredDiff: t2.deferred !== t2, keys: Object.keys(t2), desc: Object.getOwnPropertyDescriptor(t2, 'default')?.enumerable } })()
  out.tx.dbProp = db.transaction(() => 1).database === db
  out.tx.promise = (() => { try { db.transaction(async () => 1)(); return 'no-throw' } catch (e) { return e.name + ': ' + e.message } })()
  out.tx.immediate = (() => { db.exec('DELETE FROM tx1'); const t2 = db.transaction(() => { db.exec('BEGIN IMMEDIATE') }, ).immediate; return 'n/a' })()
  out.tx.modes = {}
  for (const mode of ['deferred', 'immediate', 'exclusive']) {
    out.tx.modes[mode] = cap(() => { db.exec('DELETE FROM tx1'); const t3 = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (9)').run(); return db.inTransaction }).deferred; const fn = db.transaction(() => { db.prepare('INSERT INTO tx1 VALUES (9)').run(); return db.inTransaction })[mode]; return { r: fn(), count: db.prepare('SELECT count(*) FROM tx1').pluck().get() } })
  }
  out.tx.immediateInsideTrx = cap(() => { const fn = db.transaction(() => db.inTransaction); db.exec('BEGIN'); const r = db.inTransaction; const nested = db.transaction(() => db.inTransaction)(); const sp = db.prepare('SELECT 1').get(); db.exec('ROLLBACK'); return { r, nested, after: db.inTransaction } })
}
out.misc = {}
out.misc.pragmaSimpleNonReturn = cap(() => db.pragma('user_version = 9', { simple: true }))
out.misc.pragmaAll = cap(() => db.pragma('user_version'))
out.misc.pragmaInvalid = cap(() => db.pragma('no_such_pragma_xyz'))
out.misc.execType = cap(() => db.exec(123))
out.misc.prepareType = cap(() => db.prepare(123))
out.misc.execTwoStatements = cap(() => db.exec('CREATE TABLE ex1 (a); CREATE TABLE ex2 (b);'))
out.misc.prepareTwoStatements = cap(() => db.prepare('SELECT 1; SELECT 2'))
out.misc.getNoRows = db.prepare('SELECT 1 WHERE 0').get()
out.misc.getNoRowsRaw = db.prepare('SELECT 1 WHERE 0').raw().get()
out.misc.getNoRowsPluck = db.prepare('SELECT 1 WHERE 0').pluck().get()
out.misc.allNoRows = db.prepare('SELECT 1 WHERE 0').all()
out.misc.allNoRowsRaw = db.prepare('SELECT 1 WHERE 0').raw().all()
out.misc.pluckAllNoRows = db.prepare('SELECT 1 WHERE 0').pluck().all()
out.misc.pragmaReturn = { journal: db.pragma('journal_mode'), userVersion: db.pragma('user_version'), simpleUV: db.pragma('user_version', { simple: true }), fk: db.pragma('foreign_keys') }
out.misc.closeStatementsAfterDbClose = (() => { const d = new Database(':memory:'); const s = d.prepare('SELECT 1 AS x'); d.close(); return cap(() => s.get()) })()
out.misc.transactionAfterClose = (() => { const d = new Database(':memory:'); const t = d.transaction(() => 1); d.close(); return cap(() => t()) })()
db.close()
console.dir(out, { depth: 9 })
const replacer = (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v)
fs.writeFileSync(path.join(process.argv[2] || '.', 'probe-bs-edge.json'), JSON.stringify(out, replacer, 2))
