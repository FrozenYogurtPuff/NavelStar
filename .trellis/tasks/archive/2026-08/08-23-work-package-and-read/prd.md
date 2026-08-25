# 作品壳与读取：项目包、存储基座、GET /work

父任务：[`08-23-backend-backfill`](../08-23-backend-backfill/prd.md)　对应 `docs/frontend-roadmap.md:53` 的**切片 1**。

## 顺序

**第一个 child，必须单独走完再开其余四个。** 后面三条（正文与节拍、故事计划、时间轴）都长在这一条建立的包格式、存储、迁移机制与 `Work` 契约之上；它错了，后面全要返工。

同时它是本树与 `08-15-relation-cards-injection` 的交界：地基只能有一个所有者。见父任务 design 第 4 节。

## Goal

让应用打开的是**磁盘上那个 `.navelstar` 包里的作品**，而不是 `frontend/src/fixture.ts`。这一条落地之后，「刷新即丢」变成「刷新回到磁盘上的那一版」——尽管此时还没有任何写入接口。

## Requirements

### 后端

- 仓库根新建 `backend/`（用户已定），FastAPI（用户已定）。
- `.navelstar` 包的布局，以及包内 `work.sqlite3` 单文件存储。格式「SQLite 单文件」与布局（`work.sqlite3` + `derived/` 分家、FTS5 不许建在权威库、WAL + `foreign_keys=ON`）**均已于 2026-08-23 获用户批准**。背景解释见 `../08-23-backend-backfill/research/why-split-authoritative-and-derived.md`。
- 父任务 design 1.2 列出的全部权威表；`schema_version`；`work.revision` 计数器。
- 迁移机制：怎么加一条迁移、怎么排序、打开旧包怎么升级、打开更新版本的包怎么明确拒绝。
- `GET /work`：返回整个 `Work` 聚合，形状与 `frontend/src/types.ts:196-212` 一致。`wordCount` 与 `packageName` 由服务端算出后放进响应，**不入库**。
- 聚合装配点：一个模块，本树的实体各自往里注册自己那一段；`08-15` 落地时往同一处加卡片。
- OpenAPI schema 可导出。
- 填 `.trellis/spec/backend/` 的 directory-structure / database-guidelines / error-handling / logging-guidelines / index 五份。

### 前端

- `SessionProvider`（`frontend/src/session.tsx:172`）从 `import { work } from "./fixture"` 改成启动时拉一次 `GET /work`。
- loading / error 壳：后端没起来时给出可读的失败，而不是白屏或崩溃。
- `frontend/src/api/schema.ts` 由 OpenAPI 生成，生成命令进 `package.json` 并进 CI 校验（**已批准**，见父任务 design 3.5）。
- `types.ts` 按父任务 design 1.4 长出缺的字段（`Beat` 的 color / tailFollowing / 可空 range，各表的 `position`，`Chapter.version`）。**改动不得删掉 `types.ts` 里解释设计判断的注释**（`:11-27`、`:100-103`）。

### 明确不做

- 任何写接口。
- 把 `session.tsx` 的变更函数改成异步——那是第 2 波的事。
- 包的新建 / 切换 / 打开界面。**用户 2026-08-23 已明确这不在本树范围**，由 CONTROL 单独记档、时机成熟另立 feature。本 child 用「服务启动参数指定一个包路径」这个**临时形态**，但**不许做成运行期无法换包的死结构**——三条约束见父任务 design 2.1。
- 概念 / 关系 / 快照相关的任何表与接口。

## 已知取舍：设定页刷新就没【用户已定 · 2026-08-24】

本 child 落地后，卷章正文时间轴计划树资料都存进包了，**但设定卡与关系卡仍来自种子，刷新就没**。`concepts` / `relations` 的后端归 `08-15` 且已推迟；前端用孤立函数 `withDeferredCards` 接上种子卡片，免得那个页面空着。

用户原话：「不用，目前按现状走，种子数据保留，这个情况写在相关文档里」。**这是有意为之，不是本 child 漏做。** 背景见父任务 design 2.0 与 CONTROL 侧 `docs/backlog/deferred-card-backend-and-seed.md`。

## Acceptance Criteria

- [ ] `backend/` 存在，FastAPI 服务能以「指定一个 `.navelstar` 包路径」的方式启动。
- [ ] `GET /work` 的 JSON 能填满 `frontend/src/types.ts` 的 `Work`，无缺字段、无多余字段（由契约测试断言，不靠肉眼）。
- [ ] 浏览器打开应用，看到的作品来自包，不是 fixture；改包里的数据、重启服务，界面跟着变。
- [ ] 把整个包目录复制一份，用副本启动，作品一致，原包不受影响。
- [ ] 删掉包内 `derived/` 整个目录后重启，作品完好。
- [ ] 打开一个 `schema_version` 更高的包，服务明确拒绝并说清原因。
- [ ] 后端有可执行的 lint / typecheck / test 命令且全绿；前端 `npm run typecheck` / `test:run` / `build` 全绿。
- [ ] `.trellis/spec/backend/` 那五份不再含 `(To be filled by the team)`，且每条都指向本仓库真实存在的文件或命令。
- [ ] 向 `08-15` 交出三样交接物（包布局、迁移怎么加、级联钩子怎么注册），写进它的任务目录。
