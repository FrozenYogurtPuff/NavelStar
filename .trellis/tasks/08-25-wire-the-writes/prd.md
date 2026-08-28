# 把写入接到后端（逐片接写入）

父设计：[`08-23-backend-backfill/design.md`](../archive/2026-08/08-23-backend-backfill/design.md) 的 **3.4 阶段 1「逐片写入」**。
写入契约：[`write-api-contract.md`](../archive/2026-08/08-23-backend-backfill/research/write-api-contract.md)。

## Goal

作者现在改正文、拖节拍、建计划节点、移时间点，刷新全丢——后端的读与这四片的写接口都已经在 `main` 上，前端的变更函数还没接上去。这个任务把它们接上：**先本地乐观更新（保留现有代码路径），再发写请求，失败则按片决定回滚还是保留并明说**。变更函数签名一律不变。

四片：**正文与节拍**、**故事计划树**、**时间轴**、以及已经接完、本轮要被收编进公共机制的**资料**。

## 现状（2026-08-25 核过，不是抄交接文档）

- 读已经切完：`session.tsx:346` 启动拉一次 `GET /work`；载入壳在 `WorkGate.tsx`。
- **资料是唯一接完的一片**，范本在 `session.tsx:1179-1299`（链 / epoch / 已确认快照 / 防抖 / 回滚）与 `api/writes.ts`。
- `api/schema.ts` 已经在波 4 重新生成过，**四片的写路由都在生成物里**（`put_chapter_text_…` / `post_beat_…` / `post_plan_node_…` / `post_time_node_…` 等）。`api/writes.ts` 里「材料路由还不在生成的 schema 里所以手写类型」那段注释**已经过期**。
- `npm run verify` = `api:check && typecheck && test:run && build`；`api:check` 直接 import FastAPI app 取 OpenAPI，**不需要起服务**，但需要 `python3` 与仓库根在 path 上。
- `stressFixture.ts` 已经不存在，`?fixture=stress` 不再切任何东西（`session.test.tsx:101` 就是守这条的）。压力数据现在靠 `python3 -m backend.seed --stress` 建包。ORCHESTRATION 收尾条里「两条 fixture 怎么切」这句**对本树已经过期**。

## 硬前置：先把 `main` 合进特性分支

另一棵树 `cards-into-the-package`（`citp-*`）正在改 `session.tsx`，**两波都归它同一条线**（`citp-fe-empty` → `citp-fe-cards`）。它还会改 `VariantA.tsx` / `VariantAWrite.tsx` / `model.ts` 与 `backend/**`。

**本任务的一切实现都以「`cards-into-the-package` 已并入 `main`」为前提。** 派第一个 worker 之前必须：

1. `git merge main` 进 `wire-the-writes`，解冲突、`npm run verify` 全绿；
2. 重新跑一次 `npm run api:generate` 并核对 `api:check`——citp 的后端会加 migration 2 与真实的 `cards` 统计，schema 会动；
3. 用**合并后的**行号重核本文与 `design.md` 里引用的每一处位置。

预计撞点见 `design.md` 第 6 节。

## 已批准的两条（2026-08-26）

- **A1B · 加 `PUT /chapters/{id}/beat-ranges`。** 整组节拍范围一个事务落库，取代逐条 `PATCH`。本任务因此**多一条后端线**（Pi 实现 / Claude 评审）。
- **A2 · 正文与节拍范围写入失败不回滚。** 字留在屏幕上、顶栏「未保存」、横条说明原因、可重试；其余结构性写入照旧回滚。

两条的论证见 `design.md` 3.1 / 3.2，机制表达见 `research/write-path-contract.md` 5 与 5A。

## 不做

- **不做保存冲突保护。** 用户 2026-08-24 已回写 `08-14-first-version-scope/prd.md`：第一版不做。没有 `chapter.version` 预期、没有 `expected_version`、没有写入冲突 409、没有双标签冲突流。**创建时 id 重复返回的 409 是唯一性校验，与写入冲突是两件事，不要混。**
- 不做正式编辑器（IME / undo / 大章性能），那是 `docs/frontend-roadmap.md:44` 的另一件事。
- 不做派生值的服务端化（节点编号、子树并集、`timeOrder` / `pointRank` / `timePointUsage`）——父设计 1.3 明确留在前端。
- 不做「章钉住时间点」的写入：前端至今没有设置它的入口，`chapterTimePoints` 只被删除级联写过。
- 不给**没有前端调用点**的端点造客户端函数（见 `design.md` 5.3），沿用 `api/writes.ts` 对 `PUT /materials/order` 的既有处理方式。

## 作者能感知的部分

这是本任务最容易做砸、也最值钱的一半。三件事必须成立：

1. **顶栏那颗写死的绿点接上真实状态**（`VariantA.tsx:145`）：`保存中` / `已保存` / `未保存`。**没有 `冲突` 这一档。**
2. **失败提示要说清三件事**：哪一样东西没存进去、它现在处于什么状态（还原了 / 还在屏幕上）、为什么。错误横条已经有了（`VariantA.tsx:1251`），本轮把它从「资料专用」扩成四片共用，并按片给措辞。
3. **正文失败不吞字**：见 `design.md` 3.2——正文与节拍范围失败时**不回滚**，保留作者写的字并明确标成未保存；其余结构性写入失败一律回滚。**用户 2026-08-26 已批准。** 父设计 3.4 与 `08-23-manuscript-save-and-beats/prd.md` 里「失败则回滚本地状态并提示」那句因此成为需要回写的旧文（归档目录，由 CONTROL 在主 checkout 回写）。

## Acceptance Criteria

### 正文与节拍
- [ ] 在某一章打一段字，停手，关掉浏览器重开——字还在。
- [ ] 切到另一章再切回来，字还在（离开即写）。
- [ ] 新建节拍、改名、换色、拖范围、清空范围、开关末尾跟随，逐项重开后仍在。
- [ ] 拖节拍边界的过程中**不发请求**，松手后只发一次。
- [ ] 改稿后节拍范围跟随文本重新对齐，写回去的是对齐之后的结果；不产生被服务端判为越界或重叠的请求。
- [ ] 断开后端时打字：字**不消失**，顶栏变「未保存」，横条说明原因并给重试；后端起回来后重试能存进去。

### 故事计划树
- [ ] 建节点、下钻建子节点、同级拖拽重排、删除整棵子树，逐项重开后顺序与层级一致。
- [ ] 节点编号重开后仍是 `2` / `2.1` / `2.1.1`（编号仍是前端推导，靠的是顺序被完整保存）。
- [ ] 一个节点挂多处对应正文，重开后处数、顺序、「第 N / M 处」都对。
- [ ] 节点与每一处对应正文各自的对应时间，重开后仍在。
- [ ] **下钻手感不变**：`ensureChildAndDrill` 建完子节点当场选中，不闪、不等。
- [ ] 断开后端时新建节点：节点消失、选中回到原处、横条说明原因。

### 时间轴
- [ ] 新建时间点与文件夹、改名、写描述，重开后仍在。
- [ ] 拖动改先后、拖进 / 拖出文件夹、文件夹套文件夹，重开后树形与顺序一模一样。
- [ ] 建一个空文件夹，重开后它还在且仍是空的。
- [ ] 解散文件夹：里面的时间点升到上一层原位，快照与引用一律不动，重开后仍如此。
- [ ] 删除一个被引用的时间点：确认框里的影响面数字与实际清掉的一致；确认后指向它的 `timePointId` 全部变 null，卡片初始描述一字未动。
- [ ] 用 `python3 -m backend.seed --stress` 建的包（约 240 个时间点）里拖动与删除仍可用，不出现每帧一次请求。
- [ ] 断开后端时删除时间点：整棵子树、所有被清的引用**一起**回到删除前，横条说明「没有被删除」。

### 全局
- [ ] 顶栏保存指示反映真实状态，不再是写死的绿点。
- [ ] 四片任一写入失败，横条能说出**是哪一样**没存进去，而不是笼统一句「保存失败」。
- [ ] 资料那一片的行为与本轮之前完全一致（`materials.test.tsx` 不改一行仍全绿）。
- [ ] 空包（`python3 -m backend.seed` 不带 `--sample`）下四个面都不崩。
- [ ] `cd frontend && npm run verify` 全绿；`backend/` 验证四步全绿。
