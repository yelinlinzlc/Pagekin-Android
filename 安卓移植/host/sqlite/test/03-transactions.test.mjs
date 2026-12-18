import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from '../dist/index.mjs'
import { makeTmp, errInfo } from '../support/helpers.mjs'

function setup(file) {
  const db = new Database(file ?? ':memory:')
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER NOT NULL)')
  return db
}

test('transaction: commit, return value, args, this passthrough, inTransaction', () => {
  const db = setup()
  const ins = db.prepare('INSERT INTO t (v) VALUES (?)')
  let inside = null
  const add = db.transaction((a, b) => {
    inside = db.inTransaction
    ins.run(a)
    ins.run(b)
    return a + b
  })
  assert.equal(db.inTransaction, false)
  assert.equal(add(2, 3), 5)
  assert.equal(inside, true)
  assert.equal(db.inTransaction, false)
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [2, 3])

  const obj = { factor: 10, calc: db.transaction(function (x) { return x * this.factor }) }
  assert.equal(obj.calc(4), 40)
  db.close()
})

test('transaction: rollback on throw, preserves original error, changes undone', () => {
  const db = setup()
  const ins = db.prepare('INSERT INTO t (v) VALUES (?)')
  ins.run(1)
  const tx = db.transaction(() => {
    ins.run(2)
    assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 2)
    throw new Error('boom')
  })
  const info = errInfo(() => tx())
  assert.equal(info.message, 'boom')
  assert.equal(db.inTransaction, false)
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1])
  // database usable after rollback
  ins.run(9)
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1, 9])
  db.close()
})

test('transaction: nested savepoints — inner failure rolls back only inner changes when caught', () => {
  const db = setup()
  const ins = db.prepare('INSERT INTO t (v) VALUES (?)')
  const inner = db.transaction(() => {
    ins.run(2)
    throw new Error('inner-fail')
  })
  const outer = db.transaction(() => {
    ins.run(1)
    let caught = null
    try { inner() } catch (e) { caught = e.message }
    assert.equal(caught, 'inner-fail')
    assert.equal(db.inTransaction, true, 'still inside outer transaction after inner savepoint rollback')
    ins.run(3)
    return 'outer-ok'
  })
  assert.equal(outer(), 'outer-ok')
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1, 3])
  assert.equal(db.inTransaction, false)
  db.close()
})

test('transaction: nested success then outer failure rolls back everything', () => {
  const db = setup()
  const ins = db.prepare('INSERT INTO t (v) VALUES (?)')
  const inner = db.transaction(() => { ins.run(2); return 'inner' })
  const outer = db.transaction(() => {
    ins.run(1)
    assert.equal(inner(), 'inner')
    ins.run(3)
    throw new Error('outer-fail')
  })
  const info = errInfo(() => outer())
  assert.equal(info.message, 'outer-fail')
  assert.equal(db.inTransaction, false)
  assert.deepEqual(db.prepare('SELECT v FROM t').pluck().all(), [])
  db.close()
})

test('transaction: nested return values and 3-level nesting', () => {
  const db = setup()
  const level3 = db.transaction((v) => { db.prepare('INSERT INTO t (v) VALUES (?)').run(3); return v + 3 })
  const level2 = db.transaction((v) => { db.prepare('INSERT INTO t (v) VALUES (?)').run(2); return level3(v * 2) })
  const level1 = db.transaction((v) => { db.prepare('INSERT INTO t (v) VALUES (?)').run(1); return level2(v) + 1 })
  assert.equal(level1(10), 24)
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1, 2, 3])
  // inner failure propagating through 2 levels rolls back all 3
  const fail3 = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(30); throw new Error('deep') })
  const fail2 = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(20); fail3() })
  const fail1 = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(10); fail2() })
  assert.throws(() => fail1(), /deep/)
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1, 2, 3], 'all nested work rolled back when innermost fails')
  // when the outer wrapper catches the inner failure, only inner work is rolled back and outer work commits
  const fail2b = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(20); throw new Error('mid') })
  const outerB = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(10); try { fail2b() } catch { /* swallow */ } })
  outerB()
  assert.deepEqual(db.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [1, 2, 3, 10])
  db.close()
})

test('transaction: thenable return rejects with TypeError and rolls back', () => {
  const db = setup()
  const ins = db.prepare('INSERT INTO t (v) VALUES (?)')
  const tx = db.transaction(async () => { ins.run(1); return 1 })
  const info = errInfo(() => tx())
  assert.equal(info.name, 'TypeError')
  assert.match(info.message, /Transaction function cannot return a promise/)
  assert.equal(db.inTransaction, false)
  assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 0)
  db.close()
})

test('transaction function properties: default/deferred/immediate/exclusive/database', () => {
  const db = setup()
  const fn = db.transaction(() => 1)
  assert.equal(fn.default, fn)
  assert.equal(typeof fn.deferred, 'function')
  assert.equal(typeof fn.immediate, 'function')
  assert.equal(typeof fn.exclusive, 'function')
  assert.notEqual(fn.deferred, fn)
  assert.equal(fn.database, db)
  assert.deepEqual(Object.keys(fn), ['database'])
  assert.equal(fn.default.database, db)
  assert.equal(fn.immediate.default, fn)
  assert.equal(fn.deferred.immediate, fn.immediate)
  assert.equal(fn.exclusive.database, db)
  for (const mode of ['deferred', 'immediate', 'exclusive']) {
    const t = db.transaction((v) => {
      assert.equal(db.inTransaction, true)
      db.prepare('INSERT INTO t (v) VALUES (?)').run(v)
      return v * 2
    })[mode]
    const r = t(mode.length)
    assert.equal(r, mode.length * 2)
    assert.equal(db.inTransaction, false)
  }
  const before = db.prepare('SELECT count(*) FROM t').pluck().get()
  assert.equal(before, 3)
  // failing immediate transaction rolls back
  const bad = db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(99); throw new Error('bad') }).immediate
  assert.throws(() => bad(), /bad/)
  assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), before)
  assert.throws(() => db.transaction(123), /Expected first argument to be a function/)
  db.close()
})

test('transaction modes acquire locks appropriately on a file database', () => {
  const tmp = makeTmp()
  try {
    const file = tmp.file('lock.db')
    const a = new Database(file)
    a.pragma('journal_mode = WAL')
    a.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v)')
    const b = new Database(file, { timeout: 0 })

    // BEGIN IMMEDIATE takes the write lock immediately (second writer gets SQLITE_BUSY)
    const immediate = a.transaction(() => {
      const info = errInfo(() => b.prepare('INSERT INTO t (v) VALUES (1)').run())
      assert.equal(info?.code, 'SQLITE_BUSY')
      a.prepare('INSERT INTO t (v) VALUES (2)').run()
      return 'committed'
    }).immediate
    assert.equal(immediate(), 'committed')
    assert.deepEqual(a.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [2])

    // deferred transaction only takes the lock on first write
    const deferred = a.transaction(() => {
      assert.equal(b.prepare('SELECT count(*) FROM t').pluck().get(), 1, 'reader not blocked before writer touches db')
      a.prepare('INSERT INTO t (v) VALUES (3)').run()
      return 'ok'
    }).deferred
    assert.equal(deferred(), 'ok')
    assert.deepEqual(b.prepare('SELECT v FROM t ORDER BY id').pluck().all(), [2, 3])
    b.close(); a.close()
  } finally { tmp.cleanup() }
})

test('inTransaction reflects manual BEGIN/COMMIT/ROLLBACK and transactions inside manual transactions', () => {
  const db = setup()
  assert.equal(db.inTransaction, false)
  db.exec('BEGIN IMMEDIATE')
  assert.equal(db.inTransaction, true)
  db.prepare('INSERT INTO t (v) VALUES (?)').run(1)
  // db.transaction inside an open manual transaction uses a SAVEPOINT, not a nested BEGIN
  const nested = db.transaction(() => {
    db.prepare('INSERT INTO t (v) VALUES (?)').run(2)
    throw new Error('nested-fail')
  })
  assert.throws(() => nested(), /nested-fail/)
  assert.equal(db.inTransaction, true, 'manual outer transaction still open after savepoint rollback')
  db.prepare('INSERT INTO t (v) VALUES (?)').run(3)
  db.exec('ROLLBACK')
  assert.equal(db.inTransaction, false)
  assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 0)

  // manual transaction + successful nested transaction stays part of outer; outer rollback undoes both
  db.exec('BEGIN')
  db.transaction(() => { db.prepare('INSERT INTO t (v) VALUES (?)').run(5) })()
  assert.equal(db.inTransaction, true)
  db.exec('ROLLBACK')
  assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 0)
  db.close()
})

test('transaction after close / statements after close fail like better-sqlite3', () => {
  const db = setup()
  const tx = db.transaction(() => 1)
  const stmt = db.prepare('SELECT 1 AS a')
  db.close()
  let info = errInfo(() => tx())
  assert.equal(info.name, 'TypeError')
  assert.match(info.message, /The database connection is not open/)
  info = errInfo(() => stmt.get())
  assert.equal(info.name, 'TypeError')
  assert.match(info.message, /The database connection is not open/)
})
