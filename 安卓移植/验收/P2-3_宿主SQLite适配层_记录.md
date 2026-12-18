# 书童 Pagekin · P2-3 宿主 SQLite 适配层验收记录（`better-sqlite3` → `node:sqlite` DatabaseSync）

> **结论：完成（本地宿主环境全绿）。** 在 `01_项目\Pagekin\安卓移植\host\sqlite\` 交付自包含适配层，覆盖上游 `electron/` 非测试代码使用的全部 `better-sqlite3` 能力；`node --test` **65 通过 / 0 失败**（10 个测试文件）；上游 5 份 legacy SQL 夹具 `exec` 建表且 schema 指纹与上游 `QUALIFIED_*_SCHEMA` 常量逐一吻合；用 esbuild 打包上游真实迁移模块（`baseline-schema` / `baseline-blueprint-schema` / `desktop-registry` / `m00..m12` / `runner` / `sqlite-schema-adapter`）在适配层上跑通 **schema 0 → 13 全链**；与桌面 `better-sqlite3@13.0.3` 的差分测试逐节一致（唯一有意差异：布尔绑定）。唯一未完成项为 **Node 24.5 真机/模拟器复测**（本机 Node v26.13.0，未连接设备）。
>
> - 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\sqlite\`
> - 本记录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\验收\P2-3_宿主SQLite适配层_记录.md`
> - 记录日期：2026-12-18
> - 运行时基线：目标 Node **24.5.0**（SQLite 3.50.3，见 `验收\P0-Node宿主实测报告.md` T3）；本机实测 Node **v26.13.0**（`process.versions.sqlite = 3.54.0`）
> - 只读参考：上游 `electron/`、`poc/node-host/`；未改动 `host\sqlite\` 与 `验收\` 之外的任何文件

---

## 1. 交付物

| 路径（相对 `host\sqlite\`） | 说明 |
| --- | --- |
| `src/adapter.ts` | `Database` / `Statement` / `SqliteError` 主体（约 600 行 TS） |
| `src/sql.ts` | SQL 词法分析：语句数、命名参数（`: @ $`）、位置参数槽位；缓存 |
| `src/error-codes.ts` | SQLite 错误码 → `SQLITE_*` 符号名（27 主码 + 80 扩展码，由 `scripts/gen-error-codes.mjs` 从本机 `better-sqlite3` 自带 `sqlite3.h` 自动生成） |
| `src/index.ts` / `src/index.d.ts` | 默认导出与具名导出、公共类型 |
| `dist/index.mjs` | ESM 入口（31,341 B；esbuild 0.28.2，`keepNames`，target node22） |
| `dist/core.cjs` + `dist/index.cjs` | CJS 实现体（33,139 B）+ 入口包装（509 B）：`module.exports = Database`，`Database.SqliteError` / `.Database` / `.default` |
| `dist/index.d.ts` | 类型声明副本 |
| `package.json` / `tsconfig.json` / `README.md` | 包元数据（`main=dist/index.cjs`，`exports.import=dist/index.mjs`，`exports.require=dist/index.cjs`）、构建/测试/接入说明 |
| `test/*.test.mjs`（10 个文件）+ `support/helpers.mjs` | `node --test` 测试（65 用例） |
| `scripts/scan-upstream.mjs` → `artifacts/upstream-scan.{json,md}` | 上游 API 使用面扫描（只读） |
| `scripts/probe-runtime.mjs` → `artifacts/probe-node-runtime.json` | 本机 `node:sqlite` 行为探针（错误、绑定、Pragma、事务、backup、SQL 特性） |
| `scripts/probe-better-sqlite3.mjs` / `scripts/probe-better-sqlite3-edge.mjs` → `artifacts/probe-bs.json` / `artifacts/probe-bs-edge.json` | 桌面 `better-sqlite3@13.0.3` 行为对照探针 |
| `scripts/build-migration-harness.mjs` → `artifacts/migration-harness.mjs`、`artifacts/node_modules/better-sqlite3/`、`artifacts/electron-shim.mjs` | 上游真实迁移链打包结果 + `better-sqlite3` shim 包 |
| `artifacts/test-run.txt` / `build-log.txt` / `migration-harness-build.txt` | 原始命令输出 |
| `artifacts/esbuild-alias-test/` | esbuild 别名两种形态的打包验证产物 |

依赖：运行时零依赖（仅 `node:sqlite` / `node:fs` / `node:path` / `node:buffer`）；构建依赖本机已有的 `Pagekin/node_modules/esbuild@0.28.2`（或 `poc/node-host/node_modules/esbuild@0.25.12`，可用 `ESBUILD_PATH` 覆盖）；`dist/` 已生成，Android 侧无需 esbuild。

---

## 2. 上游 API 使用清单（只读扫描 `electron/**/*.ts`，排除 `__tests__` / `*.test.ts` / `*.spec.ts` / `*.d.ts`）

脚本：`node scripts/scan-upstream.mjs`（原始数据 `artifacts/upstream-scan.json`，可读版 `artifacts/upstream-scan.md`）。
范围：**225 个非测试 .ts 文件，71 个引用 `better-sqlite3`**。

### 2.1 引用/加载形态

| 形态 | 数量 | 说明 |
| --- | --- | --- |
| `const require = createRequire(import.meta.url); const Database = require('better-sqlite3')` | **9 个文件** | 唯一的**运行时**加载形态：`database.ts`、`controllers/cloud-backup-controller.ts`、`controllers/project-archive-controller.ts`、`migrations/desktop-registry.ts`、`migrations/m05-character-assets.ts`、`services/project-archive-service.ts`、`services/project-peek.ts`、`services/project-restore-service.ts`、`services/sqlite-project-migration.ts` |
| `import type Database from 'better-sqlite3'` | 45× | 仅类型，esbuild 剥离 |
| `import type BetterSqlite3 from 'better-sqlite3'` | 17× | 仅类型 |
| `typeof import('better-sqlite3')` 等类型位置 | 19 处 | 仅类型（无运行时动态 `import()`） |
| 另有 `createRequire` 但不 require `better-sqlite3` 的文件 | 4 | `project-sqlite-worker.ts`、`portable-export-job.ts`、`review-proof-tidy.ts`、`legacy-project-copy-import.ts`（require 其他模块/worker 入口） |

> 类型面（`BetterSqlite3.Database` / `.Statement` 等）依赖 `@types/better-sqlite3`；esbuild 打包时类型全部擦除，不影响运行时替换。若后续跑 `tsc` / vitest，需要做 types 路径别名或保留 `@types/better-sqlite3`。

### 2.2 构造调用与选项（非测试 26 处 `new Database/Sqlite(...)`）

- 路径形态：文件路径、`:memory:`（`desktop-registry.ts` 模块级参考库）；未见 Buffer / 匿名临时库 / URI。
- 选项命中（扫描片段）：`{ fileMustExist: true }` **23** 处、`{ readonly: true, fileMustExist: true }` 等 `readonly` **14** 处；**未使用** `timeout`、`verbose`、`readOnly`（错拼）、`nativeBinding`、Buffer 构造（`db.serialize()` 仅测试用）。
- 典型：`new Database(file, { fileMustExist: true })`（`database.ts:25,39`）、`new Sqlite(databasePath, { readonly: true, fileMustExist: true })`（`m05-character-assets.ts:296` 等）。

### 2.3 Database 方法 / 属性（非测试源码文本命中）

| API | 命中 | 真实用法要点 |
| --- | --- | --- |
| `.prepare(` | 954 次 / 79 文件 | 所有 repository / migration；每次调用新建 statement（无全局缓存约定） |
| `.exec(sql)` | ~83 次（`.exec(` 85 含 2 处 RegExp.exec）/ 34 文件 | 多语句 DDL（`baseline-schema.ts`/`baseline-blueprint-schema.ts` 的 47KB SQL、迁移 DDL）、`UPDATE ...`、`PRAGMA` 批量；不依赖返回值 |
| `.pragma(source, { simple })` | 46 次 / 16 文件 | 见 2.6 PRAGMA 清单；`simple:true` 取标量，否则取行数组 |
| `.transaction(fn)` | 145 次 / 52 文件 | 全部同步回调；返回函数直接调用或 `.immediate()`；无异步/Generator 事务 |
| `.transaction(fn).immediate()` | **44 次 / 26 文件** | 写事务（controllers/db-controller、services、repositories） |
| `.deferred()` / `.exclusive()` | **0** | 非测试代码未用（`chapter-deletion-service.ts` 的 `this.exclusive(...)` 是服务自身方法，与事务无关） |
| `.backup(dest[, opts])` | 3 次 / 2 文件 | 全部 `await`：`legacy-project-copy-import.ts:199 await old.backup(rosterCheckPath)`；`sqlite-project-migration.ts:263 await source.backup(targetPath)`；`:302 await source.backup(targetPath, { progress: () => 0x7fffffff })`。测试中还会 `vi.spyOn(Database.prototype, 'backup')` → 方法须在原型上 |
| `.close()` | 15 文件 | `try/finally` 或 finally 关闭；`close()` 返回值未用 |
| `.inTransaction`（属性） | 42 次 / 18 文件 | migrations（`m02/m03/m04/m05/m07/m08/m09/m10/m12`）与 repositories/services 强校验“必须在事务内” |
| `.open`（属性） | `generation-run-repository.ts:137`、`generation-source-binding.ts:307`、`main-generation-owner.ts:162`（+1 处测试） | 关闭后视为不可用 |
| `.name` / `.readonly` / `.memory` | 生产非测试 **0**（仅测试用） | 已实现以防将来使用 |
| `.defaultSafeIntegers` / `.function` / `.aggregate` / `.table` / `.loadExtension` / `.serialize` / `.unsafeMode` | 非测试 **0** | 未实现（`serialize` 等仅上游测试用），调用显式抛错 |

### 2.4 Statement 方法 / 属性

| API | 命中 | 真实用法要点 |
| --- | --- | --- |
| `.run(...)` | 301 次 / 54 文件 | 位置参数 `?`；`...values`/`...row`/`...chunk` 展开数组 5 处；`result.changes` 与 `lastInsertRowid` 见 2.7 |
| `.get(...)` | 674 次 / 77 文件 | 无行必须返回 `undefined`；4 处命名参数对象 |
| `.all(...)` | 256 次 / 63 文件 | 无行返回 `[]`；`SELECT * FROM ...` 行对象按列名访问 |
| `.iterate(...)` | 5 次 / 2 文件 | 全部 `for...of` 完整消费：`sqlite-project-migration.ts:133,202,205,214`、`generation-run-repository.ts:855` |
| `.pluck()` | 132 次 / 39 文件 | 链式：`.pluck().get()` 95 次 / 31 文件、`.pluck().all()` 21 次 / 14 文件、`.pluck().iterate()` 1 次（`sqlite-project-migration.ts:205`）；无 `pluck(false)` 调用 |
| `.raw()` | 2 次 / 1 文件 | `sqlite-project-migration.ts:133` `.safeIntegers().raw().iterate()`；`:200` `.safeIntegers().raw()` + `.iterate()` 逐列搬运；无 `.raw().get/all` 以外的形式 |
| `.safeIntegers()` | 17 次 / 5 文件 | 无参（=true）链式：`m02-character-identity.ts:43,79`、`generation-ledger-admission.ts:84,89,112`、`generation-run-index.ts:59,61,66,73`、`legacy-project-copy-import.ts:204,215`、`sqlite-project-migration.ts:133,200,205,214`；读取 rowid / 整数字段为 bigint（与 `0n` 比较、`typeof value === 'bigint'` 序列化） |
| `.bind(...)` / `.columns()` / `.expand()` / `stmt.reader/readonly/source/database/busy` | 非测试 **0** | 生产未用（测试使用 `columns()`/`reader` 等）；已实现 `bind/columns/source/database/reader/readonly/busy`，`expand` 未实现 |

### 2.5 参数绑定形态（非测试）

- 位置 `?` 为主；`...spread` 数组绑定 5 处：`character-asset-repository.ts:75 .all(...characterIds)`、`draft-repository.ts:136 .all(...chunk)`、`narrative-thread-repository.ts:196 .all(...replacedDraftIds)`、`project-core-repository.ts:207 .run(...values)`、`sqlite-project-migration.ts:202 write.run(...row)`。
- 命名参数（`@name`，裸键对象）4 处：
  - `blueprint-repository.ts:510` `covering.all({ chapter })`（SQL `@chapter`）
  - `character-continuity-repository.ts:167` `.all({ ids: characterIds && JSON.stringify(characterIds) })`（SQL `@ids`，注意值可为 `null`/`false`）
  - `generation-run-repository.ts:230` `.pluck().get({ path, equals: equals ?? null, root: rootId })`（SQL `@path @equals @root`，含 `json_type(...,@path)` / `json_extract(...,@path)=@equals`）
  - `summary-repository.ts:546` `.pluck().all({ source: candidate.sourceId, target: candidate.targetId })`（SQL `IN (@source,@target)`）
- 未出现 `:name` / `$name` 命名参数、前缀键对象、`undefined`/布尔/Date 绑定（但适配层按更宽兼容面实现并测试）。

### 2.6 PRAGMA 使用（46 次 / 16 文件）

| PRAGMA | 次数 | simple | 文件示例 |
| --- | --- | --- | --- |
| `foreign_keys = ON` | 18 | - | `database.ts`、`baseline-schema.ts`、`portable-project-format.ts`、`project-peek.ts` 等 |
| `foreign_keys = OFF` | 1 | - | `baseline-schema.ts:654` |
| `foreign_keys, { simple: true }` | 5 | 5 | `m02/m03/m04/m05`；期望返回数字 `1`（`!== 1` 判假） |
| `foreign_key_check` | 7 | - | `baseline-schema.ts:720`、`m02/m03/m04/m05`、`sqlite-schema-adapter.ts:15`、`sqlite-project-migration.ts:217`；返回数组，`.length === 0` |
| `user_version, { simple: true }` | 3 | 3 | `sqlite-schema-adapter.ts:12`、`m03-review-cycle.ts:312`、`project-archive-service.ts:951`；返回数字 |
| `user_version = ${version}` | 2 | - | `sqlite-schema-adapter.ts:19` |
| `integrity_check, { simple: true }` | 1 | 1 | `sqlite-schema-adapter.ts:14`；返回字符串 `'ok'` |
| `journal_mode = WAL` | 1 | - | `database.ts:44` |
| `wal_checkpoint(TRUNCATE)` | 3 | - | `project-archive-service.ts:1061`、`review-proof-tidy.ts:61`、`sqlite-project-migration.ts:280` |
| `secure_delete = ON` | 1 | - | `project-archive-service.ts:950` |
| `defer_foreign_keys = ON` | 1 | - | `sqlite-project-migration.ts:196` |
| `data_version, { simple: true }` | 2 | 2 | `generation-source-binding.ts:334,599` |
| `freelist_count` / `page_count`（simple） | 各 1 | 1 | `review-proof-tidy.ts:41` |
| 测试用（非生产） | - | - | `wal_autocheckpoint=0`、`cache_size` 等 |

### 2.7 返回类型期望与错误处理

- `lastInsertRowid`：10 行 / 8 文件，全部 `Number(result.lastInsertRowid)`（`content-repository.ts:11`、`draft-repository.ts:362,375`、`finalized-draft-import-repository.ts:387,397`、`narrative-thread-repository.ts:87,173`、`review-repository.ts:78`、`revision-repository.ts:142`）→ 默认必须 number（可被 `Number()` 转换，bigint 亦可但默认按 better-sqlite3 返回 number）。
- `.changes`：repository 里 `result.changes !== 1` / `> 0` / `!== superseded.length + 1` 等（如 `blueprint-repository.ts:766,796,806`、`chapter-deletion-repository.ts:192,421,605,623`、`finalization-repository.ts:452,490,541,554,568`、`generation-run-repository.ts:270,318,329,928`、`import-run-repository.ts:1032,1477,1487,1716,1767` 等）→ 默认 number。
- `safeIntegers()`：migration / ledger / index 代码把 rowid 与整数列当 bigint 用（`current.retired !== 0n`、`rowid AS row` 映射、`{ row: bigint; seq: bigint }`）。
- `.get()` 无行 `undefined`；`.pluck().get()` 无行 `undefined`（如 `review-cycle-repository.ts:639,688`、`review-revision-generation.ts:307,321`）。
- 错误：`SqliteError` 的 `name` 与 `code`（`SQLITE_*`）被 UI / 控制器用于判定与脱敏（如 `controllers/project-controller.ts:113-120` 映射 `SQLITE_IOERR_TRUNCATE / SQLITE_IOERR / SQLITE_READONLY / SQLITE_CORRUPT / SQLITE_NOTADB`；`services/knowledge-base-failure.ts` 映射 `SQLITE_FULL / SQLITE_READONLY`；各 controller 测试用 `new RegExp` 匹配 `/SqliteError|SQLITE_/`，若抛出原生 node:sqlite 纯 `Error`+`ERR_SQLITE_ERROR` 将无法识别）。测试还引用 `SQLITE_READONLY_DIRECTORY`、`SQLITE_IOERR_READ/WRITE`、`SQLITE_BUSY`、约束类错误码等。
- 错误来自 node:sqlite 时原始字段：`{ code:'ERR_SQLITE_ERROR', errcode:<extended>, errstr:'constraint failed', message }`（本机探针 `artifacts/probe-node-runtime.json`；PoC T3 同样记录 `errcode=3091, errstr='constraint failed'`）。

### 2.8 SQL 特性（非测试源码文本计数，需适配层与 SQLite 3.50.3 支持）

`json_*` 96 处（`json_extract/json_each/json_type/json_quote/json_object/json_group_array/json_valid` 等）、`->`/`->>` 5 处、`RETURNING` 1 处、窗口 `OVER (` 1 处、`ON CONFLICT` 6 处；`STRICT`/`jsonb`/`WITH RECURSIVE`/`GENERATED` 非测试源码 0 处。PoC T3 已证 Node 24.5 内置 SQLite 3.50.3 支持 WAL、JSON1、STRICT、RETURNING、事务、backup；本适配层测试额外覆盖 window、CTE、UPSERT、触发器、生成列、部分索引。

---

## 3. 适配层 API 覆盖表

| better-sqlite3 API | 状态 | 适配层行为 / 说明 |
| --- | --- | --- |
| `new Database(filename, opts?)` | ✅ | 支持 string / `''` / `null` / `undefined` / `:memory:`；`{ readonly, fileMustExist, timeout, verbose }`；`readOnly`/`memory` 错拼按 better-sqlite3 原文抛 TypeError；目录不存在 → `TypeError('Cannot open database because the directory does not exist')`；`fileMustExist` 缺失 → `SqliteError SQLITE_CANTOPEN`；`timeout` 默认 **5000**（`PRAGMA busy_timeout = N` 下发，实测阻塞等待生效）；`verbose` 在 `prepare/exec/pragma` 时回调 SQL 字符串；未知选项忽略；**Buffer 构造显式抛错**（未实现） |
| 默认 foreign_keys | ✅ | node:sqlite 构造显式 `enableForeignKeyConstraints: true`，与 better-sqlite3 实测默认 `PRAGMA foreign_keys = 1` 一致；`foreign_keys = OFF/ON` 可切换 |
| `db.name / memory / readonly / open / inTransaction` | ✅ | `open` 取 `raw.isOpen`（Node 22.15+；24.5 有），`inTransaction` 取 `raw.isTransaction`（v24.0.0+；24.5 有）；close 后 `open=false/inTransaction=false`，`name/readonly/memory` 保留；`db.inTransaction` 覆盖手动 `BEGIN/COMMIT/ROLLBACK` |
| `db.exec(sql)` | ✅ | 多语句；返回 `this`；参数校验/关闭校验；错误映射 `SqliteError` |
| `db.pragma(source, opts?)` | ✅ | 等价 `prepare('PRAGMA ' + source)`；`{ simple:true }` 返回首列标量（`journal_mode` → `'wal'`、`user_version` → number、`foreign_keys` → 1、`integrity_check` → `'ok'`、`busy_timeout` → 5000）；否则返回普通原型行对象数组（`foreign_key_check` → `[]`、`table_info` → 行、`wal_checkpoint(TRUNCATE)` → `[{busy,log,checkpointed}]`）；setter（`user_version = 7` 等）返回 `[]`；未知 PRAGMA 返回 `[]`（与 better-sqlite3 一致） |
| `db.prepare(sql)` | ✅ | 空/纯注释 → `RangeError('The supplied SQL string contains no statements')`；多语句 → `RangeError('...more than one statement')`（node:sqlite 原生只取首句，已拦截）；尾部 `;`/注释/字符串内 `;` 正常；SQL 参数元信息缓存（2048 条） |
| `db.transaction(fn)` | ✅ | 返回可调用包装；`.default === fn`，非枚举 `.deferred/.immediate/.exclusive`，可枚举 `.database`；顶层 `BEGIN [DEFERRED|IMMEDIATE|EXCLUSIVE]` + `COMMIT/ROLLBACK`；嵌套（`inTransaction` 为真，含手动 `BEGIN` 内）用 `SAVEPOINT/RELEASE/ROLLBACK TO \`\t_bs3.\t\``（与 better-sqlite3 同 savepoint 名）；抛错回滚并原样重抛；返回 thenable → `TypeError('Transaction function cannot return a promise')` 并回滚；透传 `this`/参数/返回值；关闭后调用 → `TypeError('The database connection is not open')` |
| `db.backup(filename, opts?)` | ✅（progress 有差异） | `async` 方法，基于 `sqlite.backup(raw, path, { rate:100, source?, progress? })`；**包含 WAL 未 checkpoint 数据**（实测 `wal_autocheckpoint=0` 下 `-wal` 非空仍完整备份）；支持目标为空文件（上游先 `openSync(target,'wx')` 再 backup）、覆盖已有库、只读源、内存源；错误映射（非数据库目标 → `SQLITE_NOTADB`、目录不存在 → TypeError 原文）；校验空文件名/`:memory:`/`attached`/`progress` 类型；resolve `{ totalPages, remainingPages: 0 }`；可在原型上被 spy |
| `db.close()` | ✅ | 幂等：再次调用返回 `this` 不抛错（与 better-sqlite3 13 实测一致）；之后 `prepare/exec/pragma/transaction/stmt.*` → `TypeError('The database connection is not open')` |
| `db.defaultSafeIntegers(enabled?)` | ✅ | 无参=true；只影响之后创建的 Statement（对齐实测）；返回 `this`；非布尔 → `TypeError('Expected first argument to be a boolean')` |
| `db.function / aggregate / table / loadExtension / serialize / unsafeMode` | ❌ 显式抛错 | 上游生产代码未用；`serialize()` 为上游测试使用（Node 24.5 无 `db.serialize`），后续跑上游 vitest 需补 |
| `stmt.run(...params)` | ✅ | 返回 `{ changes, lastInsertRowid }`；`changes` 恒 number；`lastInsertRowid` 默认 number、`safeIntegers()` 下 bigint（对齐 better-sqlite3 13 实测）；`run()` 可用于 SELECT/`RETURNING` 语句 |
| `stmt.get / all / iterate` | ✅ | `get` 无行 `undefined`；`all` 无行 `[]`；`iterate` 返回可迭代迭代器（`next/return/throw/[Symbol.iterator]`，`return` 委托 raw 迭代器释放语句，`done` 值为 `undefined`）；非 reader 语句（INSERT/UPDATE/DELETE 无 RETURNING）在**执行前**抛 `TypeError('This statement does not return data. Use run() instead')`（node:sqlite 原生会静默执行，已拦截）；有 `RETURNING` 的 INSERT/UPDATE 判定为 reader |
| `stmt.pluck(toggle?)` / `stmt.raw(toggle?)` | ✅ | 链式返回 this；互斥“后调用生效”（实测对齐：`.raw().pluck()` → 标量、`.pluck().raw()` → 数组）；非 reader 调用（开启时）抛 better-sqlite3 原文 TypeError；支持 `false` 关闭 |
| `stmt.safeIntegers(toggle?)` | ✅ | 链式；无参=true；raw statement 恒 `setReadBigInts(true)`，非 safe 模式在 JS 层 bigint→Number（避免 node:sqlite `ERR_OUT_OF_RANGE`；对 `9007199254740993n` 静默舍入为 `9007199254740992`，与 better-sqlite3 默认一致）；safe 模式原样 bigint（含 `SELECT rowid`、`.raw()` 数组、`.pluck()` 标量、`.iterate()`） |
| `stmt.bind(...params)` | ✅ | 返回同一 statement（v13 实测）；立即校验参数；绑定后无参执行；再传参 → `TypeError('This statement already has bound parameters')`；二次 bind → `TypeError('The bind() method can only be invoked once per statement object')` |
| `stmt.columns()` | ✅ | 非 reader 抛 `TypeError('The columns() method is only for statements that return data')`；返回 `{ name, column, table, database, type }`（键序对齐） |
| `stmt.source / database / reader / readonly / busy` | ✅（readonly 为启发式） | `source`=SQL；`database`=Database 实例；`reader` 由 `raw.columns().length > 0` 惰性判定并缓存；`readonly` 按 SQL 首关键字启发式（SELECT/VALUES/EXPLAIN/只读 PRAGMA/无写关键字 WITH）；`busy` 恒 false |
| `stmt.expand()` | ❌ 未实现 | 上游未用 |

### 3.1 参数绑定与行/值转换语义（均有测试）

- **绑定**：
  - 位置 `?` / `?NNN`；一层数组展开（`.get([1,2])`、`.get(1,[2])` 可用；嵌套数组按非法值抛 TypeError，对齐 better-sqlite3）。
  - 命名参数：SQL 支持 `@name` / `:name` / `$name`；对象**只接受裸键**（`{a:1}`；`{'@a':1}` / `{':a':1}` 视为缺失 → `RangeError('Missing named parameter "a"')`，对齐 better-sqlite3）；重复参数共享；未知多余键忽略（raw 设 `setAllowUnknownNamedParameters(true)`，否则 node:sqlite 抛 `ERR_INVALID_STATE Unknown named parameter`）；缺失键 → RangeError；`undefined` 值 → NULL；命名对象与非位置参数可按 better-sqlite3 习惯混用/任意顺序传入（适配层把命名对象重排到首参，满足 node:sqlite “命名对象必须是第一个参数”限制，如 `.get(2, {b:1})` 可用）。
  - 位置数量校验：`Too many parameter values were provided` / `Too few parameter values were provided`（node:sqlite 对少参会静默绑 NULL，已拦截）。
  - 类型：`number`→REAL（与 better-sqlite3 13 实测一致：`typeof(?)` 对 `42` 为 `real`；INTEGER 亲和列无损转 INTEGER）、`bigint`（int64 范围内→INTEGER；越界 → `RangeError('The bound string, buffer, or bigint is too big')`）、`string`、`null`/`undefined`→NULL、`NaN`/`±Infinity`→NULL（对齐实测）、`Buffer`/`Uint8Array`/其它 TypedArray/`DataView`/`ArrayBuffer`→BLOB、**`boolean`→INTEGER 1/0**（P2-3 要求；见差异）、其余（`Date`/函数/symbol/普通对象作为标量/数组）→ `TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null')`。
- **值/行转换**：
  - `node:sqlite` 行对象是 null-prototype；适配层转为普通 `Object.prototype` 对象（支持 `hasOwnProperty`、展开、`toEqual`；`__proto__` 列名用 `defineProperty` 安全写入）。`pluck` 直接返回标量，`raw` 返回真数组。
  - BLOB：node:sqlite 返回 `Uint8Array`（逐值独立缓冲，探针验证 iterate 各值不共享 buffer）→ `Buffer.from(buffer, offset, length)` 零拷贝视图（`Buffer.isBuffer === true`，同时是 `Uint8Array`）。
  - 默认模式下 bigint→Number；safeIntegers 模式保留 bigint。
- **错误映射**：所有 `ERR_SQLITE_ERROR`（含 `errcode`）转换为 `SqliteError extends Error`：`name='SqliteError'`、`constructor.name='SqliteError'`（构建开 `keepNames`）、`code` 为符号名（如 `SQLITE_CONSTRAINT_UNIQUE` / `_PRIMARYKEY` / `_NOTNULL` / `_CHECK` / `_FOREIGNKEY` / `_TRIGGER` / `_DATATYPE` / `_ROWID`、`SQLITE_BUSY`、`SQLITE_BUSY_SNAPSHOT`、`SQLITE_READONLY`、`SQLITE_READONLY_DIRECTORY`、`SQLITE_IOERR_TRUNCATE`、`SQLITE_CORRUPT`、`SQLITE_NOTADB`、`SQLITE_FULL`、`SQLITE_CANTOPEN`、`SQLITE_ERROR` 等）；`message` 原样保留；`errcode`/`errstr` 作为不可枚举诊断属性保留；`JSON.stringify(err)` 仅 `{"code":"SQLITE_..."}`（对齐 better-sqlite3 自有可枚举键）；未知扩展码回退主码名，再回退 `SQLITE_ERROR`；非 SQLite 错误原样透传。

---

## 4. 已知差异与未实现项

| # | 项 | 差异 | 影响 / 处理 |
| --- | --- | --- | --- |
| 1 | `backup()` 的 `progress` 回调 | node:sqlite 每 100 页（`rate:100`）批量回调一次，**≤100 页的库不会触发回调**；回调返回值只校验（必须 number/undefined，否则 reject TypeError），**不能中途调整 rate**；resolve 为 `{ totalPages, remainingPages: 0 }`（node 原生 resolve 为总页数 number） | 上游唯一带 progress 的调用是 `{ progress: () => 0x7fffffff }`（不读参数），行为兼容；本适配层实测大库（>200 页）多次回调且回调抛错会 reject |
| 2 | 布尔绑定 | 适配层 `true/false` → SQLite INTEGER `1/0`（P2-3 要求；node:sqlite 原生同样写 INTEGER）；桌面 better-sqlite3 **13.0.3 实测对布尔抛 TypeError** | 有意的超集行为；上游若原本能跑说明未传布尔，不受影响；差分测试单列断言 |
| 3 | 未实现 API | `db.function / aggregate / table / loadExtension / serialize / unsafeMode`、`stmt.expand`、`new Database(Buffer)` 显式抛错（不静默 no-op） | 上游非测试源码未使用；**上游 vitest 套件** 大量用 `db.serialize()` / `new Database(db.serialize())`，后续若要直接跑上游单测需补（Node 24.5 无 `db.serialize()`，可用 `VACUUM INTO` 临时文件同步读回模拟，或在 Node≥24.16 走原生）；types 仍需 `@types/better-sqlite3` 或类型别名 |
| 4 | `stmt.readonly` | 以 SQL 首关键字启发式判定，不是 SQLite C API `sqlite3_stmt_readonly` | 上游生产未读取 `stmt.readonly`（仅 `db.readonly` 仅测试用）；`reader` 为真实 `columns().length > 0` |
| 5 | `stmt.busy` | 恒 `false` | 上游未用 |
| 6 | `iterate()` 未耗尽时的连接行为 | better-sqlite3 在迭代器未耗尽时执行其它语句会抛 “This database connection is busy executing a query”；node:sqlite 更宽松（不保证同样抛错） | 上游所有 `iterate()` 均在 `for...of` 中完整消费或 `break`（触发 `return()` 释放）；风险低 |
| 7 | `?NNN` 与命名参数奇异混用 | 如 `?1, ?2, :c` 传 `(1, 2, {c:3})`：better-sqlite3 13 实测抛 “Too many parameter values”，适配层按索引模型可正确绑定 | 上游无此写法（仅纯 `?` 或纯 `@name` 或 `?`+命名分离），已记录 |
| 8 | `stmt.readonly/columns/reader` 的 Node 24.5 实测 | 本机 Node 26.13 全部通过；`columns()` / `setReturnArrays` / `setAllowUnknownNamedParameters` 文档标注 v23.11+/v24.0+ 可用（24.5 满足），但 `columns()` 作用在非 reader 语句返回 `[]` 这一行为未在 24.5 实机跑过 | 列入真机复测项；若 24.5 上 `columns()` 对 INSERT 抛错，`_isReader()` 的 catch 需改为判 INSERT 返回 false（当前 catch 会上抛，等真机确认） |
| 9 | 运行环境 | 本机验证 Node **26.13.0 / SQLite 3.54.0**；目标 Node **24.5.0 / SQLite 3.50.3** 未连设备复测 | 适配层只调用 24.5 文档已存在 API（见 §7 复测清单）；`node:sqlite` 仍打印 `ExperimentalWarning`（PoC 已知） |
| 10 | `DB.function` 等 UDF 语义 | 未实现 | 迁移链未使用；`desktop-registry` 的 `getDesktopMigrationRegistry()` 也已在适配层上跑通 |
| 11 | `file:` URI 文件名、`verbose` 细节 | `file:` 前缀跳过目录/存在性预检，依赖 node:sqlite 行为（未测）；`verbose` 仅回调 SQL 字符串（非 better-sqlite3 的 `(sql, params)` 细节） | 上游均未使用 |
| 12 | 精度/性能 | 默认模式每行把 bigint→number、null-proto→普通对象、Uint8Array→Buffer 视图；牺牲少量 CPU 换 drop-in 兼容 | 未做真机基准；后续用真实项目库压测 |

> 与桌面 `better-sqlite3@13.0.3` 的**逐节差分测试**（`test/10-differential.test.mjs`，`artifacts/test-run.txt` 末尾通过）已锁定的共同行为包括：CRUD/执行结果、行原型、pluck/raw/iterate 模式、`columns()`、`named`/位置/数组绑定、各非法值报错文本、`safeIntegers` 类型、`bind` 语义、约束/语法/缺表/非 reader 报错 `{name, code, message}`、PRAGMA 结果、事务（含嵌套 savepoint、thenable、模式、手动 BEGIN）、关闭/关闭后调用、构造参数校验与报错文本、`close()` 幂等、`change`/`lastInsertRowid` 类型。唯一有意差异为布尔绑定（§4 #2）。

---

## 5. 测试命令与结果原文

### 5.1 命令（工作目录 `D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\sqlite`）

```powershell
node scripts/build.mjs
node ../../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node scripts/build-migration-harness.mjs
node --test
```

### 5.2 原始输出

`node scripts/build.mjs`（`artifacts/build-log.txt`）：

```text
built dist: index.mjs 31341B, core.cjs 33139B, index.cjs 509B, index.d.ts
esbuild 0.28.2 node v26.13.0
```

`node ../../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`：**exit 0**（无输出）。

`node scripts/build-migration-harness.mjs`（`artifacts/migration-harness-build.txt` 第 1 行）：

```text
built artifacts\migration-harness.mjs: 250587B, inputs=51, upstream electron/ modules=19, runtime require("better-sqlite3") calls=2 (resolved by artifacts/node_modules shim), usesAdapter=true
```

（日志里的 250587 为 bundle 文本长度，磁盘 UTF-8 字节为 253,213；`artifacts/migration-harness.mjs` 为 ESM，另含 `artifacts/electron-shim.mjs` 与 `artifacts/node_modules/better-sqlite3/`。）

`node --test`（完整原始输出已落盘 `artifacts/test-run.txt`，65 个用例全部通过；末尾原文）：

```text
✔ backup() of a WAL database with uncheckpointed frames produces an openable, complete database (20.2558ms)
✔ upstream real migration chain (baseline -> M00..M12, schema v13) runs on the adapter (in-memory) (229.1055ms)
✔ upstream migration chain on a WAL file database: persists and re-verifies after close/reopen (191.4983ms)
✔ differential: CRUD, row shape, pluck/raw/iterate, pragma, safeIntegers, transactions, errors (9.4783ms)
ℹ tests 65
ℹ suites 0
ℹ pass 65
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 547.715
```

**通过 / 失败数：65 通过 / 0 失败**（`test/` 下 10 个 `.test.mjs` 文件；`node --test` 默认会运行其中 10 个文件并计入 65 个用例）。

### 5.3 关键测试项结果摘录

| 要求 | 测试文件 | 结果 |
| --- | --- | --- |
| 内存/文件建库、WAL/foreign_keys/`user_version` PRAGMA 读写、`fileMustExist`/只读/空文件建库/超时 busy_timeout、关闭重开持久化 | `01-basic-pragma.test.mjs`（10 用例） | 全过 |
| prepare run/get/all/iterate、中文/emoji/生僻字（`书童·第一章`、`😀🎉`、`𠀀𪚥𠮷`）、BLOB/Buffer、BigInt 边界与 safeIntegers、`lastInsertRowid`/`changes`、pluck/raw/bind、命名/位置/数组绑定、多语句/空语句 prepare、非 reader 拒绝、上游 `safeIntegers().raw().iterate()` 等链 | `02-statements-binding.test.mjs`（13 用例） | 全过 |
| 事务提交/回滚/抛错、嵌套 savepoint（内层回滚/外层回滚/三层/吞掉内层错误）、immediate/deferred/exclusive 锁、thenable 拒绝、属性、手动 BEGIN 内事务、关闭后 | `03-transactions.test.mjs`（10 用例） | 全过 |
| 约束错误码映射（UNIQUE / PRIMARY KEY / NOT NULL / CHECK / FOREIGN KEY / TRIGGER / STRICT DATATYPE）、语法/缺表、只读/忙/非数据库文件/CANTOPEN、合成码 FULL/IOERR_TRUNCATE/CORRUPT/READONLY_DIRECTORY 等 20 组 | `04-errors.test.mjs`（6 用例） | 全过 |
| JSON1 `json_extract`/`json_each`/`json_type`/`json_group_array`、STRICT、RETURNING（get/all/iterate/run）、窗口函数、CTE/UPSERT/触发器/生成列/部分索引、unicode 函数 | `05-sql-features.test.mjs`（6 用例） | 全过 |
| `backup()`：WAL 未 checkpoint 数据、空文件目标、覆盖已有库、只读源/内存源、大库多批 progress、参数校验/错误映射、关闭后拒绝 | `06-backup.test.mjs`（7 用例） | 全过 |
| 上游 5 份 legacy SQL 夹具 `exec` 建表 + 表/索引数量 + 上游 `QUALIFIED_*_SCHEMA` 指纹匹配 | `07-legacy-fixtures.test.mjs`（6 用例） | 5/5 夹具指纹逐一命中 |
| ESM/CJS/`require(package)` 入口、esbuild alias 直接 import、esbuild + createRequire 实测 | `08-module-interop.test.mjs`（5 用例） | 全过 |
| 上游真实迁移链 0→13（内存 & WAL 文件库、重开 verifySchema、确定性指纹、`SqliteError`/foreign_key_check/integrity_check） | `09-migration-chain.test.mjs`（2 用例） | 全过 |
| 与真实桌面 `better-sqlite3@13.0.3` 差分（CRUD/行形态/pluck/raw/iterate/pragma/safeIntegers/事务/错误/构造校验） | `10-differential.test.mjs`（1 用例） | 全过；布尔差异单列断言 |

### 5.4 Legacy 夹具 & 真实迁移链明细

- 5 份夹具（只读自 `electron/services/__tests__/legacy-v*.sql`，共 ~2,230 行）通过 `db.exec(sql)` 全部成功建库；`integrity_check='ok'`、`foreign_key_check=[]`；表/索引数量：`v092-lazy` 33/19、`v100-official` 32/19、`v100` 32/19、`v110` 33/19、`v110-early` 11/6；计算指纹
  `sha256(JSON.stringify(SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name))`
  与上游 `sqlite-project-migration.ts` 的 `QUALIFIED_*_SCHEMA` 常量**全部匹配**（即 SQLite 3.54.0 建出的 schema 文本与上游桌面 SQLite 完全一致）。
- 上游迁移链：esbuild 打包了 19 个上游 `electron/` 模块（`migrations/` 的 baseline-schema、baseline-blueprint-schema、desktop-registry、m00–m12、registry、runner、sqlite-schema-adapter + `services/avatar-image.ts`；`avatar-image` 的 `electron.nativeImage` 与 `import-source-identity-secret` 的 `electron.app` 用 `artifacts/electron-shim.mjs` 垫片），在适配层上 `initializeLegacyBaselineSchema` → `ensureBaselineBlueprintTables` → `probeSchema`(v0) → `migrateSchema`(target 13)：`completedSteps = [M00..M12]`、`status='schema-verified'`、`version=13`、`integrity_check='ok'`、`foreign_key_check=[]`、`user_version=13`；文件库（WAL + `foreign_keys=ON`）迁移后写入 `text_metric_versions`，关闭后以 `readonly` 重开 `probeSchema`/`verifySchema` 版本与指纹一致，两次独立建库的 v13 指纹相同；`require.cache` 确认加载的是 `artifacts/node_modules/better-sqlite3` shim + 本适配层，未加载桌面原生 `better-sqlite3`。

---

## 6. 重要工程发现：esbuild alias 与上游 `createRequire` 加载形态

1. 上游生产代码**没有** `import Database from 'better-sqlite3'` 值导入，运行时全部是：

   ```ts
   const require = createRequire(import.meta.url)
   const Database = require('better-sqlite3') as typeof import('better-sqlite3')
   ```

2. **esbuild 的 `--alias:better-sqlite3=...` 不会重写这种调用**：局部变量 `require` 遮蔽了全局 `require`，esbuild 不把它当 import 处理，bundle 输出保留 `requireN("better-sqlite3")`（`test/08` 与 `artifacts/migration-harness.mjs` 实测：遗留 2 处运行时 require）。第一次迁移链验证时正是因此从 `Pagekin/node_modules` 加载了桌面 `better-sqlite3`，发现 SQLite 版本是 3.53.4 而非 node:sqlite 的 3.54.0 后定位；改为提供 `artifacts/node_modules/better-sqlite3` shim 包后，`require.cache` 只剩 shim + `dist/index.cjs`/`core.cjs`，并重新通过整条迁移链。
3. 直接 `import Database from 'better-sqlite3'` 会被 esbuild alias 重写；alias 必须指向 **`dist/index.mjs`**（ESM 构建），不能指向包目录（esbuild 会解析到 `main → dist/index.cjs`，ESM bundle 打包 CJS 入口会留下 `__require("node:sqlite")` 运行时错误 “Dynamic require of node:sqlite is not supported”）。
4. **推荐接入形态**：在 Android Node 工程里放 `node_modules/better-sqlite3` shim 包（`package.json` `main:./index.cjs` + `index.cjs: module.exports = require('../../host-sqlite/dist/index.cjs')` + `index.mjs` 转发 `dist/index.mjs`），同时把本适配层 `dist/` 放入 `nodejs-project/`；移除桌面 `better-sqlite3` 包及 prebuilds（PoC 中 28.2 MB 无用资产）。备选：Node 24 `module.registerHooks()`（未测）或直接改上游 9 处加载行。

---

## 7. 局限与后续接入步骤

1. **真机/模拟器 Node 24.5 复测（必做，本次未连设备）**：
   - 把 `host/sqlite/`（`dist/` + `test/` + `support/`）拷入 POC `nodejs-project`（shim 放到 `node_modules/better-sqlite3`），在 MEmu Android 9 与 arm64 Android 14/15 真机各跑一遍核心测试子集（`01`–`06`、`08` 中不依赖 Pagekin 源码路径的用例；`07`/`09` 若设备上不放上游 `electron/` 源码/打包 harness，则改跑适配层内置的迁移链 harness 或按需拷贝 `migration-harness.mjs`）。重点确认 24.5 运行时行为：`raw.isOpen/isTransaction`、`Statement.columns()`（含非 reader 返回）、`setReturnArrays`、`setAllowUnknownNamedParameters`、`setReadBigInts`、`sqlite.backup(…, { rate, progress })` 选项、`PRAGMA busy_timeout` 生效、`sqlite_version()`=3.50.3。
   - 记录设备上 `node:sqlite` 产生的 `ExperimentalWarning`、启动时延与测试耗时（本机 65 用例约 0.53 s）。
2. **esbuild 接入**：按 §6 把 Node bundle 入口与上游 `electron/` 一起打包（输出到 Android `nodejs-project/`），bundle 内保留的 `require('better-sqlite3')` 由 `node_modules/better-sqlite3` shim 命中；或评估 `module.registerHooks()` 去掉 shim。接入后先跑 P2-3 的测试子集，再跑上游 repository/migration 相关 vitest 用例（需处理测试专用 API，见 #3）。
3. **上游测试套件补齐（若需要跑通 upstream vitest）**：实现 `db.serialize()`（Node≥24.16 可用原生；24.5 可用同步 `VACUUM INTO` 临时文件读回模拟）与 `new Database(Buffer)`（写临时文件打开并管理生命周期），以及 `stmt.columns/reader` 的测试期望；类型层保留 `@types/better-sqlite3` 或做 types 别名；`db.function/aggregate/table/loadExtension/unsafeMode`、`stmt.expand` 仍可按需补/保持显式抛错。
4. **性能与内存**：当前默认模式每行有 bigint→number 与 null-proto→普通对象转换；用真实项目库（数千章节、大 `binding_json`/`usage_receipt_json`）在设备上对比 repository 层耗时；若成为瓶颈，可对内部只读查询提供快速路径（例如标记跳过普通对象转换），但不得牺牲 `typeof`/`instanceof` 兼容性。
5. **backup 进度策略**：若后续需要 better-sqlite3 式“小库也回调 progress / 回调返回值调速”，需在适配层用分块备份（例如 `VACUUM INTO` 或自行分步？node:sqlite 单次 backup 不可分步）或接受当前差异；现有上游调用（`progress: () => 0x7fffffff` 提速）已兼容。
6. **错误码表维护**：`src/error-codes.ts` 由 `better-sqlite3@13.0.3` 自带 `sqlite3.h`（SQLite 3.53.4）生成 27 主码 + 80 扩展码；Node 24.5（SQLite 3.50.3）如出现表外新扩展码会回退主码名（如 `SQLITE_BUSY`），不影响上游按主码/`SqliteError` 判断；需要时可重新运行 `node scripts/gen-error-codes.mjs`。
7. **交付清理**：`artifacts/node_modules/better-sqlite3` 与 `artifacts/esbuild-alias-test/` 为验证产物（约 250KB harness + 小 shim），保留作证据；Android 打包只带 `dist/`（约 65KB）+ 必要 shim，不带 `test/`、`artifacts/`、桌面 `better-sqlite3`。

---

## 8. 复现步骤摘要

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\sqlite'
node scripts/build.mjs
node ../../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node --test                                  # 65 pass / 0 fail；输出见 artifacts/test-run.txt
node scripts/build-migration-harness.mjs     # 重建上游真实迁移链 bundle + shim
node scripts/scan-upstream.mjs               # 上游 API 扫描
node scripts/probe-runtime.mjs --json --out artifacts/probe-node-runtime.json
```
