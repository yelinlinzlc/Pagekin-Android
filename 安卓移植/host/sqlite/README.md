# @pagekin/host-sqlite — `better-sqlite3` → `node:sqlite` 兼容适配层

书童 Pagekin 安卓移植 P2-3 前置工程：用 Node 24.5+ 内置 `node:sqlite`（`DatabaseSync`）实现上游 `electron/` 生产代码用到的 `better-sqlite3` API 面，作为 `better-sqlite3` 的替换别名包。

- 目标运行时：Node **24.5.0**（Android `nodejs-mobile`，SQLite 3.50.3；P0 实测通过）
- 开发验证：Node 26.13.0 / SQLite 3.54.0（本机）+ 与桌面 `better-sqlite3@13.0.3` 差分对照
- 零运行时依赖：只用 `node:sqlite` / `node:fs` / `node:path` / `node:buffer`

## 目录

```text
host/sqlite/
├─ src/
│  ├─ adapter.ts        # Database / Statement / SqliteError 实现
│  ├─ error-codes.ts    # SQLite result code → SQLITE_* 符号名（由 sqlite3.h 自动生成）
│  ├─ sql.ts            # SQL 词法分析：语句数、命名参数、位置参数槽位
│  ├─ index.ts          # 默认导出 Database + 具名导出
│  ├─ index.d.ts        # 公共类型声明
│  └─ node-shims.d.ts   # 无 @types/node 时的最小 tsc 垫片
├─ dist/                # 构建产物（已生成，可直接部署到 Android Node 工程）
│  ├─ index.mjs         # ESM 入口（bundler / import 用）
│  ├─ index.cjs         # CJS 入口：module.exports = Database（better-sqlite3 形态）
│  ├─ core.cjs          # CJS 实现体（被 index.cjs 包装）
│  └─ index.d.ts
├─ scripts/
│  ├─ build.mjs                 # esbuild 构建脚本（esbuild 取自 Pagekin/node_modules）
│  ├─ scan-upstream.mjs         # 只读扫描 electron/ 非测试 .ts 的 better-sqlite3 用法
│  ├─ probe-runtime.mjs         # node:sqlite 运行时行为探针
│  ├─ probe-better-sqlite3.mjs / probe-better-sqlite3-edge.mjs  # 桌面 better-sqlite3 对照探针
│  ├─ gen-error-codes.mjs       # 从 sqlite3.h 生成 src/error-codes.ts
│  └─ build-migration-harness.mjs  # 用 esbuild 打包上游真实迁移链 + node_modules/better-sqlite3 shim
├─ test/                # node --test 测试（10 个文件，65 个用例）
├─ support/helpers.mjs
└─ artifacts/           # 探针 JSON、扫描结果、测试原始输出、迁移链 harness、shim 包
```

## 构建与测试

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\sqlite'
node scripts/build.mjs                 # 重新生成 dist/
node --test                            # 全部测试（65 通过 / 0 失败）
node scripts/build-migration-harness.mjs   # 重新打包上游迁移链（test/09 会自动按需重建）
node scripts/scan-upstream.mjs         # 重新扫描上游 API 用法 → artifacts/upstream-scan.{json,md}
node ../../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
```

> `dist/` 已随工程生成；构建脚本仅在改 `src/` 后需要运行。`esbuild` 优先取 `Pagekin/node_modules/esbuild`（0.28.2），其次 `poc/node-host/node_modules/esbuild`（0.25.12），也可用环境变量 `ESBUILD_PATH` 指定。

## 用法

```js
// ESM
import Database, { SqliteError } from '@pagekin/host-sqlite'   // 或 dist/index.mjs

// CJS（与 better-sqlite3 一致：require 结果就是 Database 类）
const Database = require('@pagekin/host-sqlite')               // 或 dist/index.cjs
const db = new Database('/path/project.db', { fileMustExist: true, timeout: 5000 })
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')
const insert = db.prepare('INSERT INTO t (name) VALUES (?)')
insert.run('书童')
const tx = db.transaction(() => { /* ... */ })
tx.immediate()
await db.backup('/path/project.backup.db')
```

## 接入上游 `electron/` 的三种形态（实测结论）

上游非测试代码 **运行时全部** 通过以下形态加载（9 个文件）：

```ts
const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
```

**关键发现：esbuild 的 `--alias:better-sqlite3=...` 不会重写这种 `createRequire` 局部 `require` 调用**
（测试 `test/08-module-interop.test.mjs`、`scripts/build-migration-harness.mjs` 已实测：bundle 里保留
`requireN("better-sqlite3")`，运行时按 Node 解析规则查找 `node_modules/better-sqlite3`）。
直接 `import Database from 'better-sqlite3'` 会被 esbuild alias 重写。

因此推荐接入方式（按稳妥排序）：

1. **shim 包法（推荐，已用于本工程迁移链验证）**：在 Android Node 工程里把适配层作为 `node_modules/better-sqlite3` 发布：

   ```text
   nodejs-project/
   ├─ index.js                     # 上游 esbuild 打包后的单文件 bundle
   ├─ host-sqlite/                 # 本包 dist（index.cjs / core.cjs / index.mjs）
   └─ node_modules/better-sqlite3/
      ├─ package.json              # { "name":"better-sqlite3", "main":"./index.cjs" }
      ├─ index.cjs                 # module.exports = require('../../host-sqlite/dist/index.cjs')
      └─ index.mjs                 # export * from '../../host-sqlite/dist/index.mjs'
   ```

   参考 `artifacts/node_modules/better-sqlite3/`（`scripts/build-migration-harness.mjs` 生成）。
   这样上游任何 `require('better-sqlite3')`（bundle 内或未打包）都会命中适配层。**务必移除桌面的
   `better-sqlite3` 包及其桌面 prebuilds**（PoC 中占 28.2 MB，且 Android 上必然打开失败）。

2. **Node 模块钩子**（可选，未纳入本次测试）：Node 24 支持 `module.registerHooks()`（v22.15+），
   可在启动脚本里同步把说明符 `better-sqlite3` 重定向到适配层；适用于不想放 `node_modules` 的场景。

3. **改上游 9 处加载行**：把 `require('better-sqlite3')` 直接改成适配层路径/包名，彻底去掉别名依赖。

若打包器/bundle 只含直接 `import Database from 'better-sqlite3'`，可用 esbuild：

```js
alias: { 'better-sqlite3': '<abs>/host/sqlite/dist/index.mjs' }   // 不要指向 dist/index.cjs：ESM bundle 里打包 CJS 入口会产生 __require("node:sqlite") 动态 require 报错
```

（若别名指向 package 目录，esbuild 可能解析到 `main` → `dist/index.cjs`，在 ESM 输出里存在同样问题；显式指向 `dist/index.mjs` 即可，见 test/08。）

## API 覆盖与已知差异（摘要，完整见 验收/P2-3_宿主SQLite适配层_记录.md）

已实现（上游生产代码实际使用的全部 API）：`new Database(path, { readonly, fileMustExist, timeout, verbose })`、
`exec`（返回 this）、`pragma`（`simple` 与多行结果，行对象为普通原型）、`prepare`（单语句校验）、
`transaction` 及 `.default/.deferred/.immediate/.exclusive`（嵌套 SAVEPOINT 语义、thenable 拒绝、this/参数透传）、
`backup`（异步，基于 `sqlite.backup`，含未 checkpoint 的 WAL 数据；`await db.backup(dest)` / `{ progress }`）、
`close`（幂等）、`defaultSafeIntegers`；Statement：`run/get/all/iterate/pluck/raw/safeIntegers/bind/columns`、
`source/database/reader/readonly/busy`；属性：`name/open/inTransaction/readonly/memory`；`SqliteError` 错误映射。

未实现（上游非测试代码未使用，调用会显式抛错）：`db.function/aggregate/table/loadExtension/serialize/unsafeMode`、
`stmt.expand`、`new Database(Buffer)`（`serialize()` 为上游测试专用）。

主要差异：

- **backup progress**：`node:sqlite` 的 `progress` 每 100 页批量回调一次，≤100 页的库不触发；回调数值返回值只校验类型，不能中途调速率；适配层 resolve `{ totalPages, remainingPages: 0 }`（better-sqlite3 返回最终 progress 对象）。
- **布尔绑定**：适配层把 `true/false` 绑为 SQLite INTEGER `1/0`（P2-3 要求，与 `node:sqlite` 原生一致）；桌面 better-sqlite3 13.0.3 对布尔抛 `TypeError`（差分测试已锁定）。
- **大整数读取**：适配层对 raw statement 恒开 `setReadBigInts(true)`，默认把 bigint 转回 number（与 better-sqlite3 一样静默丢精度，不触发 `node:sqlite` 的 `ERR_OUT_OF_RANGE`）；`safeIntegers()` 时返回 bigint；`run().changes` 恒 number、`lastInsertRowid` 在 safeIntegers 下为 bigint（对齐 better-sqlite3 13 实测）。
- **行对象**：`node:sqlite` 返回 null-prototype 行对象；适配层转换为普通 `Object.prototype` 对象；BLOB 返回零拷贝 `Buffer` 视图（`Uint8Array` 子类）。
- **错误**：`ERR_SQLITE_ERROR` + `errcode` → `SqliteError { name:'SqliteError', code:'SQLITE_*', message }`，另附不可枚举的 `errcode/errstr` 诊断字段；扩展码表 27 主码 + 80 扩展码由 sqlite3.h 生成。
- **绑定**：位置参数（数组展开一层）、命名对象（仅裸键、未知键忽略、缺失键 RangeError、可与非位置参数混用以适配 `node:sqlite` 对象必须在首参的限制）、`undefined/NaN/±Inf → NULL`、越界 bigint/Date/函数/普通对象按 better-sqlite3 抛错。
- **局部差异**：`stmt.readonly` 为 SQL 首关键字启发式；`stmt.busy` 恒 false；部分迭代 iterator 期间连接锁行为比 better-sqlite3 宽松（上游总是耗尽/return iterator）；`?NNN` 与命名混用的奇异组合未完全复刻 better-sqlite3 报错次序。

## 测试覆盖（`node --test`，65 通过 / 0 失败）

| 文件 | 内容 |
| --- | --- |
| `01-basic-pragma.test.mjs` | 内存/文件库、WAL/foreign_keys/user_version/integrity_check/foreign_key_check/table_info/checkpoint、关闭重开持久化、构造参数与 `fileMustExist/readonly/timeout`、空文件 `wx`+`fileMustExist` 上游建库流 |
| `02-statements-binding.test.mjs` | run/get/all/iterate、中文/emoji/生僻字、BLOB/Buffer、BigInt 边界与 safeIntegers/defaultSafeIntegers、pluck/raw/bind、命名/位置/数组/对象绑定、多语句/空语句 prepare 拒绝、非 reader 语句拒绝、上游 `safeIntegers().raw().iterate()` 等链 |
| `03-transactions.test.mjs` | 提交/回滚/抛错、嵌套 savepoint 回滚、三层嵌套、thenable 拒绝、属性形态、deferred/immediate/exclusive 锁行为、手动 BEGIN 内事务、关闭后调用 |
| `04-errors.test.mjs` | UNIQUE/PK/NOT NULL/CHECK/FOREIGN KEY/TRIGGER/STRICT DATATYPE/语法/缺表/只读/忙/非数据库文件/CANTOPEN 的 SqliteError 映射；合成错误码表覆盖 FULL、IOERR_TRUNCATE、CORRUPT 等 |
| `05-sql-features.test.mjs` | JSON1（json_extract/json_each/json_type/json_group_array/JSON path 参数）、STRICT 表、RETURNING、窗口函数、CTE/UPSERT/触发器/生成列/部分索引、unicode/octet_length/unistr |
| `06-backup.test.mjs` | WAL 未 checkpoint 数据备份、空文件目标、覆盖已有库、只读源/内存源、大库多批 progress、参数校验与错误映射、关闭后 backup |
| `07-legacy-fixtures.test.mjs` | 上游 5 份 `legacy-v*.sql` 夹具 `exec` 建表 + 表/索引数量 + `QUALIFIED_*_SCHEMA` 指纹逐一吻合 |
| `08-module-interop.test.mjs` | ESM/CJS/`require(package)` 入口；esbuild alias（直接 import）；esbuild + createRequire 实测（alias 不重写、shim 包生效） |
| `09-migration-chain.test.mjs` | 用 esbuild 打包上游真实迁移模块（baseline-schema/baseline-blueprint-schema/desktop-registry/M00–M12/runner/sqlite-schema-adapter），在适配层上跑通 0→13 全链，WAL 文件库关闭重开 verifySchema 通过 |
| `10-differential.test.mjs` | 与桌面 `better-sqlite3@13.0.3` 逐节差分：CRUD/行形态/pluck/raw/iterate/pragma/safeIntegers/事务/错误/构造校验全部一致；布尔绑定为记录在案的唯一有意差异 |

## artifacts

- `upstream-scan.{json,md}`：上游调用面扫描结果
- `probe-node-runtime.json`：Node 26.13 `node:sqlite` 行为/错误/绑定/备份探针
- `probe-bs.json` / `probe-bs-edge.json`：桌面 `better-sqlite3@13.0.3` 对照探针
- `test-run.txt`：最近一次 `node --test` 原始输出；`build-log.txt`、`migration-harness-build.txt`
- `migration-harness.mjs` + `electron-shim.mjs` + `esbuild-alias-test/`：上游真实迁移链打包产物
- `node_modules/better-sqlite3/`：供 harness 的 `createRequire` 命中的 shim 包
