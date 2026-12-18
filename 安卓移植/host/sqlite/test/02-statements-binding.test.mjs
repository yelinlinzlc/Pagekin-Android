import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database, { SqliteError } from '../dist/index.mjs'
import { errInfo } from '../support/helpers.mjs'

function fresh() {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, s TEXT, i INTEGER, r REAL, b BLOB)')
  return db
}

test('run returns {changes, lastInsertRowid} with number types by default', () => {
  const db = fresh()
  const ins = db.prepare('INSERT INTO t (s, i) VALUES (?, ?)')
  const r1 = ins.run('a', 1)
  assert.deepEqual(Object.keys(r1), ['changes', 'lastInsertRowid'])
  assert.deepEqual(r1, { changes: 1, lastInsertRowid: 1 })
  assert.equal(typeof r1.changes, 'number')
  assert.equal(typeof r1.lastInsertRowid, 'number')
  const r2 = ins.run('b', 2)
  assert.deepEqual(r2, { changes: 1, lastInsertRowid: 2 })
  const upd = db.prepare('UPDATE t SET i = i + 1 WHERE id <= ?').run(10)
  assert.deepEqual(upd, { changes: 2, lastInsertRowid: 2 })
  const del = db.prepare('DELETE FROM t WHERE id = ?').run(999)
  assert.deepEqual(del, { changes: 0, lastInsertRowid: 2 })
  db.close()
})

test('get returns undefined when no row; all returns []; iterate empty', () => {
  const db = fresh()
  const stmt = db.prepare('SELECT * FROM t WHERE id = ?')
  assert.equal(stmt.get(1), undefined)
  assert.equal(stmt.raw().get(1), undefined)
  assert.equal(stmt.pluck().get(1), undefined)
  const sel = db.prepare('SELECT * FROM t')
  assert.deepEqual(sel.all(), [])
  assert.deepEqual([...sel.iterate()], [])
  assert.deepEqual(sel.raw().all(), [])
  assert.deepEqual(sel.pluck().all(), [])
  db.close()
})

test('row objects have Object.prototype (not null prototype) and support spread/hasOwnProperty', () => {
  const db = fresh()
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('x', 1)
  const row = db.prepare('SELECT id, s FROM t').get()
  assert.equal(Object.getPrototypeOf(row), Object.prototype)
  assert.equal(row.hasOwnProperty('id'), true)
  assert.deepEqual({ ...row }, { id: 1, s: 'x' })
  const [row2] = db.prepare('SELECT id, s FROM t').all()
  assert.equal(Object.getPrototypeOf(row2), Object.prototype)
  const iter = db.prepare('SELECT id, s FROM t').iterate()
  const first = iter.next()
  assert.equal(first.done, false)
  assert.equal(Object.getPrototypeOf(first.value), Object.prototype)
  const done = iter.next()
  assert.deepEqual(done, { value: undefined, done: true })
  db.close()
})

test('chinese / emoji / rare CJK characters round-trip as UTF-8', () => {
  const db = fresh()
  const samples = ['书童·第一章', '造字😀🎉', '𠀀𪚥𠮷', 'ZERO\u0000WIDTH', 'line1\nline2\ttab', "quote'\"`"]
  const ins = db.prepare('INSERT INTO t (s) VALUES (?)')
  for (const s of samples) ins.run(s)
  const out = db.prepare('SELECT s FROM t ORDER BY id').pluck().all()
  assert.deepEqual(out, samples)
  // SQLite's length() counts Unicode code points: 书(1) 童(2) 😀(3) 𠀀(4) = 4
  assert.equal(db.prepare('SELECT length(?)').pluck().get('书童😀𠀀'), 4)
  assert.equal(db.prepare('SELECT hex(?)').pluck().get('书童'), Buffer.from('书童', 'utf8').toString('hex').toUpperCase())
  db.close()
})

test('BLOB: accepts Buffer / Uint8Array / DataView / ArrayBuffer and reads back Buffer', () => {
  const db = fresh()
  const raw = [0, 1, 2, 127, 128, 254, 255]
  db.prepare('INSERT INTO t (b) VALUES (?)').run(Buffer.from(raw))
  const row = db.prepare('SELECT b, typeof(b) AS ty, length(b) AS len FROM t WHERE id = 1').get()
  assert.equal(row.ty, 'blob')
  assert.equal(row.len, raw.length)
  assert.equal(Buffer.isBuffer(row.b), true)
  assert.equal(row.b instanceof Uint8Array, true)
  assert.deepEqual(Array.from(row.b), raw)
  // Uint8Array input
  const r2 = db.prepare('INSERT INTO t (b) VALUES (?)').run(new Uint8Array([9, 8, 7]))
  const row2 = db.prepare('SELECT b FROM t WHERE id = ?').get(r2.lastInsertRowid)
  assert.equal(Buffer.isBuffer(row2.b), true)
  assert.deepEqual(Array.from(row2.b), [9, 8, 7])
  // all() and raw() values are also Buffers
  const all = db.prepare('SELECT b FROM t ORDER BY id').all()
  assert.ok(all.every(x => Buffer.isBuffer(x.b)))
  const rawRows = db.prepare('SELECT id, b FROM t ORDER BY id').raw().all()
  assert.ok(Array.isArray(rawRows[0]) && Buffer.isBuffer(rawRows[0][1]))
  // iterate() BLOB views stay valid across iterations (not reused buffers)
  const iterated = []
  for (const r of db.prepare('SELECT b FROM t ORDER BY id').iterate()) iterated.push(r.b)
  assert.deepEqual(iterated.map(b => Array.from(b)), [raw, [9, 8, 7]])
  // empty blob
  db.prepare('INSERT INTO t (b) VALUES (?)').run(Buffer.alloc(0))
  const empty = db.prepare('SELECT b, length(b) AS len FROM t ORDER BY id DESC LIMIT 1').get()
  assert.equal(Buffer.isBuffer(empty.b), true)
  assert.equal(empty.b.length, 0)
  db.close()
})

test('bind types: null / undefined / boolean / NaN / Infinity / numbers / strings / bigint', () => {
  const db = fresh()
  const one = { get: (v) => db.prepare('SELECT ? AS v, typeof(?) AS t').get(v, v) }
  assert.deepEqual({ ...one.get(null) }, { v: null, t: 'null' })
  assert.deepEqual({ ...one.get(undefined) }, { v: null, t: 'null' })
  // Adapter policy: booleans -> INTEGER 1/0 (node:sqlite native behavior; requirement in P2-3)
  assert.deepEqual({ ...one.get(true) }, { v: 1, t: 'integer' })
  assert.deepEqual({ ...one.get(false) }, { v: 0, t: 'integer' })
  assert.deepEqual({ ...one.get(NaN) }, { v: null, t: 'null' })
  assert.deepEqual({ ...one.get(Infinity) }, { v: null, t: 'null' })
  assert.deepEqual({ ...one.get(-Infinity) }, { v: null, t: 'null' })
  // JS numbers bind as SQLITE_REAL (same in node:sqlite and better-sqlite3 13; INTEGER affinity columns convert losslessly)
  assert.deepEqual({ ...one.get(42) }, { v: 42, t: 'real' })
  assert.deepEqual({ ...one.get(3.25) }, { v: 3.25, t: 'real' })
  assert.deepEqual({ ...one.get('文本') }, { v: '文本', t: 'text' })
  assert.deepEqual({ ...one.get(9007199254740993n) }, { v: 9007199254740992, t: 'integer' }) // precision like better-sqlite3 default
  // unsupported bind values throw TypeError like better-sqlite3
  for (const bad of [new Date(), () => 1, Symbol('s'), /x/, new Map(), { a: 1 }, [1, 2]]) {
    const info = errInfo(() => db.prepare('SELECT ? AS v').get(bad))
    assert.ok(info && info.name === 'TypeError' || info?.name === 'RangeError', `bad value ${String(bad)} -> ${JSON.stringify(info)}`)
  }
  const infoBig = errInfo(() => db.prepare('SELECT ?').get(2n ** 63n))
  assert.equal(infoBig.name, 'RangeError')
  assert.match(infoBig.message, /too big/)
  db.close()
})

test('large 64-bit integers: safeIntegers() and defaultSafeIntegers()', () => {
  const db = fresh()
  db.prepare('INSERT INTO t (i) VALUES (?)').run(9007199254740993n)
  db.prepare('INSERT INTO t (i) VALUES (?)').run(-9007199254740993n)
  db.prepare('INSERT INTO t (i) VALUES (?)').run(9223372036854775807n)
  // default: numbers (precision loss is silent, matching better-sqlite3, NOT an ERR_OUT_OF_RANGE throw)
  const nums = db.prepare('SELECT i FROM t ORDER BY id').pluck().all()
  assert.equal(typeof nums[0], 'number')
  assert.equal(nums[0], 9007199254740992)
  assert.equal(typeof nums[2], 'number')
  // statement-level safeIntegers()
  const bigs = db.prepare('SELECT i FROM t ORDER BY id').safeIntegers().pluck().all()
  assert.deepEqual(bigs, [9007199254740993n, -9007199254740993n, 9223372036854775807n])
  // safeIntegers is chainable and returns the same statement
  const s = db.prepare('SELECT i FROM t ORDER BY id')
  assert.equal(s.safeIntegers(), s)
  assert.equal(s.safeIntegers(false), s)
  assert.equal(typeof s.pluck().get(), 'number')
  assert.equal(s.safeIntegers(true).get(), 9007199254740993n)
  // safeIntegers(true) on run(): changes stays number, lastInsertRowid becomes bigint (bs 13 behavior)
  const ins = db.prepare('INSERT INTO t (i) VALUES (?)').safeIntegers()
  const rr = ins.run(5n)
  assert.equal(typeof rr.changes, 'number')
  assert.equal(typeof rr.lastInsertRowid, 'bigint')
  assert.equal(rr.lastInsertRowid, 4n)
  // defaultSafeIntegers affects statements created afterwards only
  const before = db.prepare('SELECT i FROM t WHERE id = 1')
  db.defaultSafeIntegers(true)
  assert.equal(typeof db.prepare('SELECT i FROM t WHERE id = 1').pluck().get(), 'bigint')
  assert.equal(typeof before.pluck().get(), 'number')
  db.defaultSafeIntegers(false)
  assert.equal(typeof db.prepare('SELECT i FROM t WHERE id = 1').pluck().get(), 'number')
  assert.throws(() => db.defaultSafeIntegers('x'), /Expected first argument to be a boolean/)
  assert.throws(() => db.prepare('SELECT 1').safeIntegers('x'), /Expected first argument to be a boolean/)
  // raw() + safeIntegers()
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('big', 123n)
  const rawRow = db.prepare('SELECT id, i FROM t WHERE s = ?').safeIntegers().raw().get('big')
  assert.equal(rawRow[0], 5n)
  assert.equal(rawRow[1], 123n)
  db.close()
})

test('pluck(), raw(), bind() and mode toggles', () => {
  const db = fresh()
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('a', 1)
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('b', 2)
  const ps = db.prepare('SELECT s, i FROM t ORDER BY id')
  assert.equal(ps.pluck(), ps)
  assert.deepEqual(ps.pluck().all(), ['a', 'b'])
  assert.equal(ps.pluck().get(), 'a')
  assert.deepEqual([...ps.pluck().iterate()], ['a', 'b'])
  assert.deepEqual({ ...ps.pluck(false).get() }, { s: 'a', i: 1 })
  const rs = db.prepare('SELECT s, i FROM t ORDER BY id')
  assert.equal(rs.raw(), rs)
  assert.deepEqual(rs.raw().all(), [['a', 1], ['b', 2]])
  assert.deepEqual(rs.raw().get(), ['a', 1])
  // last mode call wins (better-sqlite3 behavior)
  assert.deepEqual(rs.raw().pluck().all(), ['a', 'b'])
  assert.deepEqual(rs.pluck().raw().all(), [['a', 1], ['b', 2]])
  // chaining pluck().raw() / raw().pluck() on a fresh statement
  assert.deepEqual(db.prepare('SELECT s, i FROM t ORDER BY id').pluck().raw().all(), [['a', 1], ['b', 2]])
  assert.deepEqual(db.prepare('SELECT s, i FROM t ORDER BY id').raw().pluck().all(), ['a', 'b'])
  // bind() returns same statement, binds permanently, validates eagerly
  const bs = db.prepare('SELECT s FROM t WHERE i = ?')
  assert.equal(bs.bind(2), bs)
  assert.deepEqual(bs.pluck().get(), 'b')
  assert.throws(() => bs.get(1), /This statement already has bound parameters/)
  assert.throws(() => bs.bind(1), /The bind\(\) method can only be invoked once per statement object/)
  assert.throws(() => db.prepare('SELECT ?').bind(new Date()), /can only bind/)
  const bs2 = db.prepare('SELECT ? AS a, ? AS b').bind(7, 8)
  assert.deepEqual({ ...bs2.get() }, { a: 7, b: 8 })
  // bind() with no params on parameterless statement
  assert.deepEqual({ ...db.prepare('SELECT 1 AS a').bind().get() }, { a: 1 })
  // columns()
  const cols = db.prepare('SELECT id, s AS name, i, r, b FROM t').columns()
  assert.deepEqual(cols.map(c => [c.name, c.column, c.table, c.database, c.type]), [
    ['id', 'id', 't', 'main', 'INTEGER'],
    ['name', 's', 't', 'main', 'TEXT'],
    ['i', 'i', 't', 'main', 'INTEGER'],
    ['r', 'r', 't', 'main', 'REAL'],
    ['b', 'b', 't', 'main', 'BLOB'],
  ])
  db.close()
})

test('named parameters: @name :name $name, bare keys, missing/unknown/extra', () => {
  const db = fresh()
  db.prepare('INSERT INTO t (s, i) VALUES (@s, @i)').run({ s: 'n1', i: 10 })
  db.prepare('INSERT INTO t (s, i) VALUES (:s, :i)').run({ s: 'n2', i: 20 })
  db.prepare('INSERT INTO t (s, i) VALUES ($s, $i)').run({ s: 'n3', i: 30 })
  assert.deepEqual(db.prepare('SELECT s FROM t ORDER BY id').pluck().all(), ['n1', 'n2', 'n3'])
  // repeated named parameter
  assert.deepEqual({ ...db.prepare('SELECT @x AS a, @x AS b').get({ x: 5 }) }, { a: 5, b: 5 })
  // extra unknown keys are ignored (better-sqlite3 behavior; node:sqlite needs setAllowUnknownNamedParameters)
  assert.deepEqual({ ...db.prepare('SELECT @s AS s').get({ s: 'v', unused: 123 }) }, { s: 'v' })
  // missing named parameter -> RangeError
  let info = errInfo(() => db.prepare('SELECT @a AS a, @b AS b').get({ a: 1 }))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /Missing named parameter "b"/)
  // prefixed keys are NOT accepted (better-sqlite3 requires bare keys)
  info = errInfo(() => db.prepare('SELECT :a AS a').get({ ':a': 1 }))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /Missing named parameter "a"/)
  // undefined value in named object -> NULL
  assert.deepEqual({ ...db.prepare('SELECT :a AS a, :b AS b').get({ a: 1, b: undefined }) }, { a: 1, b: null })
  // named object mixed with positional args (object may be at any position, node requires object first -> adapter reorders)
  assert.deepEqual({ ...db.prepare('SELECT :b AS b, ? AS a').get({ b: 2 }, 1) }, { b: 2, a: 1 })
  assert.deepEqual({ ...db.prepare('SELECT ? AS a, :b AS b').get(2, { b: 1 }) }, { a: 2, b: 1 })
  assert.deepEqual({ ...db.prepare('SELECT :a AS a, ? AS b').get({ a: 1 }, 2) }, { a: 1, b: 2 })
  // named param via JSON path style @path (upstream generation-run-repository)
  db.exec('CREATE TABLE j (v TEXT)')
  db.prepare('INSERT INTO j VALUES (?)').run(JSON.stringify({ a: { b: 3 } }))
  assert.equal(db.prepare("SELECT json_extract(v, @path) AS x FROM j").pluck().get({ path: '$.a.b' }), 3)
  db.close()
})

test('positional binding: arrays expanded, too many/too few, unsupported types', () => {
  const db = fresh()
  assert.deepEqual({ ...db.prepare('SELECT ? AS a, ? AS b').get([1, 2]) }, { a: 1, b: 2 })
  assert.deepEqual({ ...db.prepare('SELECT ? AS a, ? AS b').get(1, [2]) }, { a: 1, b: 2 })
  assert.deepEqual({ ...db.prepare('SELECT ? AS a, ? AS b').get([1], 2) }, { a: 1, b: 2 })
  // nested arrays are bound as a value -> TypeError (not flattened recursively)
  let info = errInfo(() => db.prepare('SELECT ? AS a, ? AS b').get([[1, 2]]))
  assert.equal(info.name, 'TypeError')
  assert.match(info.message, /can only bind/)
  // too many / too few
  info = errInfo(() => db.prepare('SELECT ?').get(1, 2))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /Too many parameter values/)
  info = errInfo(() => db.prepare('SELECT ?, ?').get(1))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /Too few parameter values/)
  info = errInfo(() => db.prepare('SELECT ?').get({ a: 1 }))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /Too few parameter values/)
  // ?NNN numbered placeholders
  assert.deepEqual({ ...db.prepare('SELECT ?2 AS a, ?1 AS b').get('first', 'second') }, { a: 'second', b: 'first' })
  // placeholders inside strings / comments / quoted identifiers are ignored
  const tricky = db.prepare("SELECT '?' AS q, ':x' AS c, ? AS real /* :comment @x ? */ -- ?\n")
  assert.deepEqual({ ...tricky.get(9) }, { q: '?', c: ':x', real: 9 })
  const ident = db.prepare('SELECT 1 AS "?x", ? AS v')
  assert.deepEqual({ ...ident.get(5) }, { '?x': 1, v: 5 })
  db.close()
})

test('statement reader semantics and prepare validation', () => {
  const db = fresh()
  const ins = db.prepare('INSERT INTO t (s, i) VALUES (?, ?)')
  // non-reader statements refuse get/all/iterate/columns/pluck/raw BEFORE executing
  for (const call of [() => ins.get('x', 1), () => ins.all('x', 1), () => ins.iterate('x', 1)]) {
    const info = errInfo(call)
    assert.equal(info.name, 'TypeError')
    assert.match(info.message, /does not return data\. Use run\(\) instead/)
  }
  let info = errInfo(() => ins.columns())
  assert.equal(info.name, 'TypeError')
  assert.match(info.message, /columns\(\) method is only for statements that return data/)
  info = errInfo(() => ins.raw())
  assert.match(info.message, /raw\(\) method is only for statements that return data/)
  info = errInfo(() => ins.pluck())
  assert.match(info.message, /pluck\(\) method is only for statements that return data/)
  assert.equal(db.prepare('SELECT count(*) FROM t').pluck().get(), 0, 'rejected get() must not have executed the INSERT')
  assert.equal(ins.reader, false)
  const sel = db.prepare('SELECT * FROM t WHERE id = ?')
  assert.equal(sel.reader, true)
  assert.equal(sel.readonly, true)
  assert.equal(ins.readonly, false)
  assert.equal(sel.source, 'SELECT * FROM t WHERE id = ?')
  assert.equal(sel.database, db)
  // run() on a reader is allowed (better-sqlite3 returns changes 0 + last rowid)
  const rr = db.prepare('SELECT * FROM t').run()
  assert.equal(rr.changes, 0)
  // RETURNING statements are readers AND allow run/get/all
  const ret = db.prepare("INSERT INTO t (s, i) VALUES (?, ?) RETURNING id, s")
  assert.equal(ret.reader, true)
  assert.equal(ret.readonly, false)
  assert.deepEqual({ ...ret.get('ret', 5) }, { id: 1, s: 'ret' })
  assert.deepEqual(ret.all('ret2', 6).map(r => r.s), ['ret2'])
  assert.equal(ret.columns()[0].name, 'id')
  // multi-statement / empty prepare validation
  info = errInfo(() => db.prepare('SELECT 1; SELECT 2'))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /more than one statement/)
  info = errInfo(() => db.prepare(''))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /contains no statements/)
  info = errInfo(() => db.prepare('-- only a comment'))
  assert.equal(info.name, 'RangeError')
  assert.match(info.message, /contains no statements/)
  info = errInfo(() => db.prepare(42))
  assert.equal(info.name, 'TypeError')
  // trailing semicolons / comments are fine; semicolons in strings are not statement separators
  assert.equal(db.prepare('SELECT 1 AS a;').get().a, 1)
  assert.equal(db.prepare("SELECT 1 AS a; -- trailing").get().a, 1)
  assert.equal(db.prepare("SELECT ';' AS a").get().a, ';')
  db.close()
})

// Upstream chains: .safeIntegers().raw().iterate() / .safeIntegers().pluck().iterate() / .safeIntegers().iterate() (sqlite-project-migration.ts)
test('upstream iterator chains: safeIntegers().raw().iterate(), safeIntegers().pluck().iterate(), safeIntegers().iterate()', () => {
  const db = fresh()
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('a', 9007199254740993n)
  db.prepare('INSERT INTO t (s, i) VALUES (?, ?)').run('b', 42n)
  const rawRows = []
  for (const row of db.prepare('SELECT id, s, i FROM t ORDER BY id').safeIntegers().raw().iterate()) rawRows.push(row)
  assert.deepEqual(rawRows, [[1n, 'a', 9007199254740993n], [2n, 'b', 42n]])
  assert.equal(typeof rawRows[0][2], 'bigint')
  const plucked = []
  for (const id of db.prepare('SELECT id FROM t ORDER BY id').safeIntegers().pluck().iterate()) plucked.push(id)
  assert.deepEqual(plucked, [1n, 2n])
  const objects = []
  for (const row of db.prepare('SELECT id, i FROM t ORDER BY id').safeIntegers().iterate()) objects.push({ ...row })
  assert.deepEqual(objects, [{ id: 1n, i: 9007199254740993n }, { id: 2n, i: 42n }])
  db.close()
})

test('iterate() early return frees the statement and supports break in for...of', () => {
  const db = fresh()
  for (let i = 0; i < 20; i++) db.prepare('INSERT INTO t (i) VALUES (?)').run(i)
  const seen = []
  for (const row of db.prepare('SELECT i FROM t ORDER BY id').iterate()) {
    seen.push(row.i)
    if (seen.length === 3) break
  }
  assert.deepEqual(seen, [0, 1, 2])
  // iterator protocol
  const it = db.prepare('SELECT i FROM t ORDER BY id').iterate()
  assert.equal(it[Symbol.iterator](), it)
  const first = it.next()
  assert.deepEqual(first, { value: { i: 0 }, done: false })
  const ret = it.return()
  assert.equal(ret.done, true)
  assert.deepEqual(it.next(), { value: undefined, done: true })
  db.close()
})
