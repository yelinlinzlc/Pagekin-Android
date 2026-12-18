import sqlite3, sys, os

p = sys.argv[1]
print('file', p, 'size', os.path.getsize(p))
con = sqlite3.connect(p)
cur = con.cursor()
print('user_version', cur.execute('pragma user_version').fetchone())
print('journal_mode', cur.execute('pragma journal_mode').fetchone())
tables = [r[0] for r in cur.execute("select name from sqlite_master where type='table'").fetchall()]
views = [r[0] for r in cur.execute("select name from sqlite_master where type='view'").fetchall()]
print('tables', len(tables), 'views', len(views), views)
print('last tables', tables[-10:])
try:
    print('integrity', cur.execute('pragma integrity_check').fetchone())
    print('fk_check', len(cur.execute('pragma foreign_key_check').fetchall()))
except Exception as e:
    print('check err', e)
for t in ['project_core', 'schema_migrations', 'migrations', 'drafts', 'contents']:
    if t in tables:
        try:
            print(t, 'rows', cur.execute(f'select count(*) from {t}').fetchone()[0])
        except Exception as e:
            print(t, 'err', e)
