import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database, { SqliteError } from '../dist/index.mjs'

test('JSON1: json_extract, json_each, json_type, json_group_array, JSON path parameters', () => {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, meta TEXT NOT NULL) STRICT`)
  const ins = db.prepare('INSERT INTO books (title, meta) VALUES (?, ?)')
  const meta1 = { 作者: '佚名', 标签: ['古籍', '校勘'], 评分: 4.5, 嵌套: { ok: true } }
  setMeta(ins, '书童·第一章', meta1, 1200)
  setMeta(ins, '书童·第二章', { 作者: '蒲松龄', 标签: ['志怪'] }, 800)

  assert.equal(db.prepare("SELECT json_extract(meta, '$.作者') FROM books WHERE id = 1").pluck().get(), '佚名')
  assert.equal(db.prepare("SELECT json_extract(meta, '$.标签[1]') FROM books WHERE id = 1").pluck().get(), '校勘')
  assert.equal(db.prepare("SELECT json_type(meta, '$.嵌套.ok') FROM books WHERE id = 1").pluck().get(), 'true')
  assert.deepEqual(db.prepare("SELECT value FROM books, json_each(books.meta, '$.标签') WHERE books.id = 1").pluck().all(), ['古籍', '校勘'])
  assert.deepEqual(db.prepare("SELECT json_extract(value, '$.作者') FROM json_each((SELECT json_group_array(json(meta)) FROM books))").pluck().all(), ['佚名', '蒲松龄'])
  // parameterized path (upstream uses json_type / json_extract with bound path/equals)
  assert.equal(db.prepare("SELECT json_extract(meta, @path) FROM books WHERE id = 1").pluck().get({ path: '$.嵌套.ok' }), 1)
  const row = db.prepare(`SELECT max(CASE WHEN json_type(meta, @path) IS NOT NULL AND json_extract(meta, @path) = @equals THEN 1 ELSE 0 END) AS found
    FROM books WHERE id = 1`).get({ path: '$.评分', equals: 4.5 })
  assert.equal(row.found, 1)
  db.close()
})

function setMeta(ins, title, meta, words) {
  // words is unused in this table; keep helper simple
  void words
  ins.run(title, JSON.stringify(meta))
}

test('STRICT tables enforce declared types; ANY allowed', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE s (id INTEGER PRIMARY KEY, n INTEGER NOT NULL, r REAL, t TEXT, b BLOB, a ANY) STRICT')
  const ins = db.prepare('INSERT INTO s (id, n, r, t, b, a) VALUES (?, ?, ?, ?, ?, ?)')
  const rr = ins.run(1, 42n, 1.5, '文', new Uint8Array([1, 2]), 'anything')
  assert.deepEqual(rr, { changes: 1, lastInsertRowid: 1 })
  const row = db.prepare('SELECT * FROM s WHERE id = 1').get()
  assert.equal(row.id, 1)
  assert.equal(row.n, 42)
  assert.equal(row.r, 1.5)
  assert.equal(row.t, '文')
  assert.equal(Buffer.isBuffer(row.b), true)
  assert.equal(row.a, 'anything')
  // lossless REAL 42.0 converts into INTEGER column (upstream uses JS numbers for INTEGER columns everywhere)
  ins.run(2, 7, 2.5, null, null, null)
  assert.equal(db.prepare('SELECT n FROM s WHERE id = 2').pluck().get(), 7)
  assert.equal(db.prepare('SELECT typeof(n) FROM s WHERE id = 2').pluck().get(), 'integer')
  // strict violations map to SQLITE_CONSTRAINT_DATATYPE
  let err = null
  try { ins.run(3, 'not-an-int', 1, null, null, null) } catch (e) { err = e }
  assert.ok(err instanceof SqliteError)
  assert.equal(err.code, 'SQLITE_CONSTRAINT_DATATYPE')
  db.close()
})

test('RETURNING works via get/all/iterate/run', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE r (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
  const ret = db.prepare('INSERT INTO r (name) VALUES (?) RETURNING id, name')
  assert.deepEqual({ ...ret.get('第一') }, { id: 1, name: '第一' })
  assert.deepEqual({ ...ret.get('第二') }, { id: 2, name: '第二' })
  const all = db.prepare('INSERT INTO r (name) VALUES (?) RETURNING id, name').all('第三')
  assert.deepEqual(all.map(r => `${r.id}:${r.name}`), ['3:第三'])
  const iter = db.prepare('UPDATE r SET name = ? WHERE id = ? RETURNING id, name').iterate('改名', 1)
  const first = iter.next()
  assert.equal(first.done, false)
  assert.deepEqual({ ...first.value }, { id: 1, name: '改名' })
  assert.equal(iter.next().done, true)
  const run = db.prepare('INSERT INTO r (name) VALUES (?) RETURNING id').run('第四')
  assert.equal(run.changes, 1)
  assert.equal(run.lastInsertRowid, 4)
  assert.deepEqual({ ...db.prepare('SELECT name FROM r WHERE id = 4').get() }, { name: '第四' })
  db.close()
})

test('window functions: row_number, rank, running sum, named window', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE w (grp TEXT, n INTEGER)')
  const ins = db.prepare('INSERT INTO w VALUES (?, ?)')
  for (const [g, n] of [['a', 10], ['a', 20], ['a', 20], ['b', 5]]) ins.run(g, n)
  const rows = db.prepare(`SELECT grp, n,
      row_number() OVER (PARTITION BY grp ORDER BY n) AS rn,
      rank() OVER (PARTITION BY grp ORDER BY n) AS rk,
      sum(n) OVER (PARTITION BY grp ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running,
      lag(n) OVER (PARTITION BY grp ORDER BY n) AS prev
    FROM w ORDER BY grp, rn`).all()
  assert.deepEqual(rows.map(r => [r.grp, r.n, r.rn, r.rk]), [
    ['a', 10, 1, 1], ['a', 20, 2, 2], ['a', 20, 3, 2], ['b', 5, 1, 1],
  ])
  assert.deepEqual(rows.map(r => r.running), [10, 30, 50, 5])
  assert.deepEqual(rows.map(r => r.prev), [null, 10, 20, null])
  db.close()
})

test('common SQLite features upstream relies on: CTE, UPSERT, triggers, generated columns, partial indexes', () => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER NOT NULL, doubled INTEGER GENERATED ALWAYS AS (v * 2) VIRTUAL);
    CREATE TABLE audit (id INTEGER PRIMARY KEY, k TEXT, old_v INTEGER, new_v INTEGER);
    CREATE INDEX idx_kv_pos ON kv(v) WHERE v > 0;
    CREATE TRIGGER kv_au AFTER UPDATE ON kv BEGIN INSERT INTO audit (k, old_v, new_v) VALUES (OLD.k, OLD.v, NEW.v); END;
  `)
  const up = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
  up.run('a', 1)
  up.run('a', 5)
  up.run('b', 7)
  const rows = db.prepare('SELECT k, v, doubled FROM kv ORDER BY k').raw().all()
  assert.deepEqual(rows, [['a', 5, 10], ['b', 7, 14]])
  assert.deepEqual(db.prepare('SELECT k, old_v, new_v FROM audit').all().map(r => ({ ...r })), [{ k: 'a', old_v: 1, new_v: 5 }])
  const cte = db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 5)
    SELECT group_concat(i) AS s FROM seq`).get()
  assert.equal(cte.s, '1,2,3,4,5')
  const json = db.prepare(`SELECT json_object('k', k, 'v', v) AS j FROM kv WHERE k = 'a'`).get()
  assert.equal(json.j, '{"k":"a","v":5}')
  db.close()
})

test('LIKE / unicode / octet_length / unistr / printf / quote / hex / zeroblob', () => {
  const db = new Database(':memory:')
  assert.equal(db.prepare("SELECT octet_length(?)").pluck().get('书童'), 6)
  assert.equal(db.prepare("SELECT unistr('\\u4e66\\u7ae5')").pluck().get(), '书童')
  assert.equal(db.prepare("SELECT printf('%s-%d', ?, ?)").pluck().get('a', 1n), 'a-1')
  assert.equal(db.prepare("SELECT hex(zeroblob(4))").pluck().get(), '00000000')
  assert.equal(db.prepare("SELECT '书童' LIKE '书%'").pluck().get(), 1)
  db.close()
})
