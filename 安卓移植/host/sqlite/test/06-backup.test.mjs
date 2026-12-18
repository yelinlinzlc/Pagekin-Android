import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import Database, { SqliteError } from '../dist/index.mjs'
import { makeTmp, errInfo } from '../support/helpers.mjs'

test('Database.prototype.backup exists as a method (spy-able like better-sqlite3)', () => {
  assert.equal(typeof Database.prototype.backup, 'function')
  const d = new Database(':memory:')
  d.close()
})

test('backup() of a WAL database with uncheckpointed frames produces an openable, complete database', async () => {
  const tmp = makeTmp()
  try {
    const src = tmp.file('source.db')
    const db = new Database(src)
    db.pragma('journal_mode = WAL')
    db.pragma('wal_autocheckpoint = 0')
    db.exec('CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, meta TEXT)')
    const ins = db.prepare('INSERT INTO books (title, meta) VALUES (?, ?)')
    ins.run('书童·第一章', JSON.stringify({ 作者: '佚名' }))
    ins.run('书童·第二章', JSON.stringify({ 作者: '蒲松龄' }))
    ins.run('书童·第三章', JSON.stringify({ 作者: '兰陵笑笑生' }))
    // WAL must actually hold uncheckpointed frames here
    assert.ok(fs.existsSync(src + '-wal'), 'WAL file should exist')
    assert.ok(fs.statSync(src + '-wal').size > 0, 'WAL file should be non-empty')
    assert.ok(fs.statSync(src).size > 0)

    const dest = tmp.file('backup.db')
    const result = await db.backup(dest)
    assert.equal(typeof result, 'object')
    assert.equal(result.remainingPages, 0)
    assert.ok(result.totalPages > 0)

    const restored = new Database(dest, { readonly: true })
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok')
    assert.equal(restored.prepare('SELECT count(*) FROM books').pluck().get(), 3)
    assert.deepEqual(restored.prepare('SELECT title FROM books ORDER BY id').pluck().all(), ['书童·第一章', '书童·第二章', '书童·第三章'])
    assert.equal(JSON.parse(restored.prepare('SELECT meta FROM books WHERE id = 2').pluck().get()).作者, '蒲松龄')
    restored.close()

    // source still intact after backup
    assert.equal(db.prepare('SELECT count(*) FROM books').pluck().get(), 3)
    db.close()
  } finally { tmp.cleanup() }
})

test('backup() works to an existing 0-byte file (upstream creates target with wx then backupping)', async () => {
  const tmp = makeTmp()
  try {
    const src = tmp.file('src.db')
    const db = new Database(src)
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('a')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('b')

    const target = tmp.file('target.db')
    const fd = fs.openSync(target, 'wx', 0o600)
    fs.closeSync(fd)
    assert.equal(fs.statSync(target).size, 0)
    const result = await db.backup(target)
    assert.equal(result.remainingPages, 0)
    const check = new Database(target, { readonly: true })
    assert.deepEqual(check.prepare('SELECT v FROM t ORDER BY id').pluck().all(), ['a', 'b'])
    check.close()
    db.close()
  } finally { tmp.cleanup() }
})

test('backup() overwrites an existing database file; readonly source and memory source work', async () => {
  const tmp = makeTmp()
  try {
    const src = tmp.file('src.db')
    const db = new Database(src)
    db.exec('CREATE TABLE t (v TEXT)')
    db.prepare('INSERT INTO t VALUES (?)').run('fresh')

    const existing = tmp.file('existing.db')
    const old = new Database(existing)
    old.exec('CREATE TABLE old_table (z)')
    old.prepare('INSERT INTO old_table VALUES (1)').run()
    old.close()
    await db.backup(existing)
    const check = new Database(existing)
    assert.equal(check.prepare('SELECT v FROM t').pluck().get(), 'fresh')
    assert.equal(check.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'old_table'").pluck().get(), 0)
    check.close()
    db.close()

    // readonly source
    const ro = new Database(src, { readonly: true })
    const roDest = tmp.file('ro-backup.db')
    const roResult = await ro.backup(roDest)
    assert.equal(roResult.remainingPages, 0)
    const roCheck = new Database(roDest, { readonly: true })
    assert.equal(roCheck.prepare('SELECT v FROM t').pluck().get(), 'fresh')
    roCheck.close(); ro.close()

    // in-memory source
    const mem = new Database(':memory:')
    mem.exec('CREATE TABLE m (x)')
    mem.prepare('INSERT INTO m VALUES (?)').run(7)
    const memDest = tmp.file('mem-backup.db')
    await mem.backup(memDest)
    const memCheck = new Database(memDest, { readonly: true })
    assert.equal(memCheck.prepare('SELECT x FROM m').pluck().get(), 7)
    memCheck.close(); mem.close()
  } finally { tmp.cleanup() }
})

test('backup() progress callback: receives {totalPages, remainingPages} for multi-batch DBs; prior numeric return like 0x7fffffff is accepted', async () => {
  const tmp = makeTmp()
  try {
    const src = tmp.file('big.db')
    const db = new Database(src)
    db.exec('CREATE TABLE blobs (id INTEGER PRIMARY KEY, b BLOB)')
    const ins = db.prepare('INSERT INTO blobs (b) VALUES (?)')
    const chunk = new Uint8Array(400_000) // ~100 pages each -> >100 pages total -> multiple 100-page batches
    for (let i = 0; i < 8; i++) ins.run(chunk)
    assert.ok(db.pragma('page_count', { simple: true }) > 200)

    const calls = []
    const result = await db.backup(tmp.file('big-progress.db'), { progress: (p) => { calls.push({ ...p }); return 0x7fffffff } })
    assert.ok(calls.length >= 2, `expected multiple progress calls, got ${calls.length}`)
    assert.ok(calls.every(p => typeof p.totalPages === 'number' && typeof p.remainingPages === 'number' && p.totalPages > 0))
    assert.equal(result.totalPages, calls[0].totalPages)
    assert.equal(result.remainingPages, 0)
    // remainingPages decreases monotonically in node:sqlite batches
    for (let i = 1; i < calls.length; i++) assert.ok(calls[i].remainingPages < calls[i - 1].remainingPages)

    // throwing from the progress callback (invalid return type) rejects the backup promise
    await assert.rejects(
      db.backup(tmp.file('big-bad-progress.db'), { progress: () => 'not-a-number' }),
      /Expected progress callback to return a number or undefined/,
    )
    db.close()
  } finally { tmp.cleanup() }
})

test('backup() validation and error mapping', async () => {
  const tmp = makeTmp()
  try {
    const src = tmp.file('src.db')
    const db = new Database(src)
    db.exec('CREATE TABLE t (x)')
    db.prepare('INSERT INTO t VALUES (?)').run(1)

    await assert.rejects(db.backup(123), /Expected first argument to be a string/)
    await assert.rejects(db.backup(''), /Backup filename cannot be an empty string/)
    await assert.rejects(db.backup('   '), /Backup filename cannot be an empty string/)
    await assert.rejects(db.backup(':memory:'), /Invalid backup filename ":memory:"/)
    await assert.rejects(db.backup(tmp.file('x.db'), 'nope'), /Expected second argument to be an options object/)
    await assert.rejects(db.backup(tmp.file('x.db'), { attached: '' }), /The "attached" option cannot be an empty string/)
    await assert.rejects(db.backup(tmp.file('x.db'), { attached: 5 }), /Expected the "attached" option to be a string/)
    await assert.rejects(db.backup(tmp.file('x.db'), { progress: 5 }), /Expected the "progress" option to be a function/)
    await assert.rejects(db.backup(pathJoin(tmp.dir, 'no-such-dir', 'x.db')), /Cannot save backup because the directory does not exist/)

    // non-database target file -> SqliteError SQLITE_NOTADB
    const textTarget = tmp.file('text-target.db')
    fs.writeFileSync(textTarget, 'not a database at all, just plain text')
    let err = null
    try { await db.backup(textTarget) } catch (e) { err = e }
    assert.ok(err instanceof SqliteError, `expected SqliteError, got ${err && err.constructor.name}: ${err && err.message}`)
    assert.equal(err.code, 'SQLITE_NOTADB')

    // backup after close
    db.close()
    await assert.rejects(db.backup(tmp.file('closed.db')), /The database connection is not open/)
  } finally { tmp.cleanup() }
})

function pathJoin(...parts) {
  // tiny local join to avoid importing node:path twice under different names
  return parts.join('\\').replace(/[\\/]+/g, '\\')
}
