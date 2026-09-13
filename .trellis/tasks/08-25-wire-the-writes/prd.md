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
- [x] 在某一章打一段字，停手，关掉浏览器重开——字还在。 （2026-09-13 核过勾上，浏览器那一层：`frontend/e2e/write-chain.spec.ts`::「空包上起名、建线、建章、打字，四样都进了磁盘上的库」，打完字直接读磁盘上的 `work.sqlite3`，`expect(disk.chapters.find((chapter) => chapter.title === chapterTitle)?.text).toBe(prose)`。在游离树里把正文写到别的地址去 → 这条红（红在它前面等「已保存」那一步，收到的是「未保存」）。后端 `backend/tests/test_manuscript.py::test_write_routes_persist_and_return_revision_only`，`PUT /chapters/{id}/text` 不落库 → 这条红。）
- [x] 切到另一章再切回来，字还在（离开即写）。 （2026-09-13 核过勾上：`frontend/src/manuscript.test.tsx`::「切到另一章时立刻把压着的正文发出去，不等防抖」，切章之前 `expect(calls).toHaveLength(0)`，切过去当场 `expect(calls[0].body).toEqual({ text: longer })`；同文件「离开正文框就立刻发，不等那 300ms」。把正文写到别的地址去 → 这两条在内共红 10 条。）
- [x] 新建节拍、改名、换色、拖范围、清空范围、开关末尾跟随，逐项重开后仍在。 （2026-09-13 核过勾上：发出去的那一半在 `manuscript.test.tsx`——「建节拍与交棒各发各的：新的跟随末尾，旧的不再跟随」`expect(posted.body?.tailFollowing).toBe(true)`、「改名走合并器：一串按键是一次 PATCH，最后那个名字赢」`expect(calls[0].url).toBe("/api/beats/b5")`、「换色与末尾跟随立刻发，各自只带自己那个字段」`expect(calls[0].body).toEqual({ color: "#123456" })`、「整场拖拽只发一次请求，最后那一帧赢」、「清空一个范围发的是 null，不是把它从这一组里漏掉」`…?.range).toBeNull()`；落库读回来那一半是后端 `test_manuscript.py::test_range_boundaries_and_patch_fields_are_persisted`（上一条那个变异也让它红）。）
- [x] 拖节拍边界的过程中**不发请求**，松手后只发一次。 （2026-09-13 核过勾上：`manuscript.test.tsx`::「整场拖拽只发一次请求，最后那一帧赢」，`expect(urls(calls)).toEqual(["/api/chapters/c3/beat-ranges"])`——整场只有这一条。）
- [x] 改稿后节拍范围跟随文本重新对齐，写回去的是对齐之后的结果；不产生被服务端判为越界或重叠的请求。 （2026-09-13 核过勾上：`manuscript.test.tsx`::「一次停顿只发两次：先正文，后整组范围」，`expect(urls(calls)).toEqual([…text, …beat-ranges])` 且正文那一条 `toEqual({ text: longer })`——范围跟在对齐好的正文后面发；「新建之前先把正文落库，否则新节拍会被判越界」。服务端那一侧的拒绝由后端 `test_manuscript.py::test_overlapping_beat_ranges_are_rejected_by_server` 钉着。）
- [x] 断开后端时打字：字**不消失**，顶栏变「未保存」，横条说明原因并给重试；后端起回来后重试能存进去。 （2026-09-13 核过勾上：`manuscript.test.tsx`::「断开后端打字：字留在屏幕上，顶栏说未保存」，`expect(textOf(session)).toBe(longer)` 与 `expect(session().writeError).toContain("你写的字还在，没有丢")`；重试那一半 `frontend/src/saveStatus.test.tsx`::「按下去真的又发出一笔写入，落了库就把横条收掉、顶栏也回去」，`expect(written.filter((url) => url.endsWith("/c3/text"))).toHaveLength(1)`。变异：失败了顶栏还说「已保存」→ 这条在内红 5 条。）

### 故事计划树
- [x] 建节点、下钻建子节点、同级拖拽重排、删除整棵子树，逐项重开后顺序与层级一致。 （2026-09-13 核过勾上：发出去的那一半在 `frontend/src/plan.test.tsx`——「请求体只带这个端点写的那七个键，textRefs 不在里面」`expect(created.url).toBe("/api/plan-nodes")`、「ensureChildAndDrill 建完当场下钻，一个请求都没回来也一样」、「发的是整组兄弟的完整顺序，不是被挪动的那一个」`expect(reordered.url).toBe("/api/story-lines/l1/node-order")`、「拿服务端的 deleted 与本地清掉的那一份对账，对应正文也算在里面」；落库读回来的那一半是后端 `backend/tests/test_plan.py::test_plan_node_reorder_persists_root_and_multi_child_order`（`assert actual_roots == expected_roots`、`assert actual_children == [A, "n2"]`）与 `test_uncovered_plan_node_and_text_ref_routes_round_trip`（删完 `node_id not in` 读回来的节点）。变异：重排写到别的地址去 → 前端那条红；重排落库的还是旧顺序 → 后端那条红。）
- [x] 节点编号重开后仍是 `2` / `2.1` / `2.1.1`（编号仍是前端推导，靠的是顺序被完整保存）。 （2026-09-13 核过勾上：推导那一半 `frontend/src/model.test.ts`::「derives the outline number from depth and sibling position」，`expect(nodeNumber(work, "n2")).toBe("1.1")`、`expect(nodeNumber(work, "n7")).toBe("1.1.1")`；「顺序被完整保存」是上一格那两条——前端发整组完整顺序、后端 `test_plan_node_reorder_persists_root_and_multi_child_order` 读回来一样。）
- [x] 一个节点挂多处对应正文，重开后处数、顺序、「第 N / M 处」都对。 （2026-09-13 核过勾上：`plan.test.tsx`::「新建一处排在最后，位置就是「现在有几处」」，`expect(of(calls, "POST")[0].body?.position).toBe(5)`；后端 `test_plan.py::test_five_nonadjacent_text_refs_keep_author_order`，五处互不相邻的对应正文重排后读回来 `assert [ref["id"] for ref in node["textRefs"]] == expected`（重排落库的还是旧顺序 → 这条红）；屏幕上的「第 N / M 处」是 `VariantAWrite.test.tsx`::「三处里的第二处，行上写着 第 2 / 3 处」。）
- [x] 节点与每一处对应正文各自的对应时间，重开后仍在。 （2026-09-13 核过勾上：发出去的那一半在 `frontend/src/plan.test.tsx`——「同一个节点的标题与对应时间合成一次请求」`expect(of(calls, "PATCH")[0].body).toEqual({ title: "揭穿", timePointId: null })`、「改一处的对应时间走合并器，body 只有这个端点写的键」；读回来的那一半是 be 在 `c4786f4` 补的后端 `backend/tests/test_plan.py::test_plan_node_time_point_survives_reopen_after_patch`（PATCH 成 `t3` 之后另起一个 `create_app` 读回 `assert node["timePointId"] == "t3"`）。149-FE 在 `c4786f4` 的游离树里让 `update_plan_node` 的 UPDATE 不落库 → 这一条红，`test_plan.py` 里只红它。）
- [x] **下钻手感不变**：`ensureChildAndDrill` 建完子节点当场选中，不闪、不等。 （2026-09-13 核过勾上：`plan.test.tsx`::「ensureChildAndDrill 建完当场下钻，一个请求都没回来也一样」，同一个 tick 里 `expect(session().nodeId).toBe(childId)`、`expect(nodeOf(session, childId)?.parentId).toBe("n6")`。）
- [x] 断开后端时新建节点：节点消失、选中回到原处、横条说明原因。 （2026-09-13 核过勾上。**「选中回到原处」是 149-FE 修的**：144 量到回滚之后选中停在已经撤掉的那个 id 上；现在 `insertPlanNode` 记下建之前选中的是谁，planNodes 那一槽的 `restore` 在撤掉新节点时顺着记录把选中放回去（`frontend/src/session.tsx`）。守卫 `frontend/src/plan.test.tsx`::「新建没存住：选中回到建之前那一个，不停在已经撤掉的节点上」，先选「青绫私信」、新建、POST 被拒 → `expect(session().nodeId).toBe("n3")`；另一条「什么都没选的时候新建没存住：回到什么都没选」。变异：回滚时不恢复选中 → 这两条红。节点消失、横条说明原因见同文件「后端不收这个新节点，它就从树上撤掉，横条说清哪一样、什么状态、为什么」。）

### 时间轴
- [x] 新建时间点与文件夹、改名、写描述，重开后仍在。 （2026-09-13 核过勾上：发出去的那一半在 `frontend/src/timeline.test.tsx`——「请求体只带这个端点写的那六个键」、「一串连打只发一次 PATCH，body 里只有 title 与 description」`expect(patch.url).toBe("/api/time-nodes/t3")`；落库读回来是后端 `backend/tests/test_timeline_writes.py::test_uncovered_time_node_routes_round_trip`——时刻的 PATCH 不落库 → 这条红。）
- [x] 拖动改先后、拖进 / 拖出文件夹、文件夹套文件夹，重开后树形与顺序一模一样。 （2026-09-13 核过勾上：`timeline.test.tsx`::「给的是目标父级下的整组完整顺序，不是「挪到第 N 位」」`expect(put.url).toBe("/api/time-nodes/t0/location")`，「挪到根层时 parentId 是 null，整组是根层的全部」；变异：移动写到别的地址去 → 前一条红。落库读回来是后端 `test_timeline_writes.py::test_create_patch_and_root_reorder_round_trip`。）
- [x] 建一个空文件夹，重开后它还在且仍是空的。 （2026-09-13 核过勾上：`frontend/src/variants/TimelineWorkbench.test.tsx`::「keeps a new empty folder an empty folder, in the write and after reopening」（142 补）；后端 `test_timeline_writes.py::test_new_empty_folder_survives_write_and_fresh_app_read`。变异：建文件夹发出去的是时间点 → 前端那条红。）
- [x] 解散文件夹：里面的时间点升到上一层原位，快照与引用一律不动，重开后仍如此。 （2026-09-13 核过勾上：`timeline.test.tsx`::「走 dissolve 这条路由，不是 DELETE」`expect(of(calls, "POST")[0].url).toBe("/api/time-nodes/sf3/dissolve")`，「解散只动分组：快照与引用一律不碰」`expect(planNodeOf(session, "n3")?.timePointId).toBe("t3")`、`expect(chapterOf(session, "c3")?.timePointId).toBe("t3")`；落库那一半是后端 `test_timeline_writes.py::test_dissolve_promotes_children_at_folder_position` 与 `test_dissolve_preserves_references`。）
- [x] 删除一个被引用的时间点：确认框里的影响面数字与实际清掉的一致；确认后指向它的 `timePointId` 全部变 null，卡片初始描述一字未动。 （2026-09-13 核过勾上。**「数字一致」是 149-FE 修的**：144 量到确认框只数「这一刻有快照的卡」，删的时候却连「登场 / 退场时间就是这一刻」的卡一起清。现在 `frontend/src/model.ts` 的 `timeDeleteAccount` 是唯一一把尺，确认框（`timePointUsage`）、「无引用」那一格、删除之后对账的 `clearedAccount`（`session.tsx`）都从它数；确认框多一行登场 / 退场。守卫 `frontend/src/variants/TimelineWorkbench.test.tsx`::「确认框把登场 / 退场时间也数上：删青绫抵司，快照 3 张、登场或退场 2 张」`expect(prompt).toContain("2 张设定/关系卡的登场或退场时间会被清空")`、「退场时间落在这一刻的卡也算进那一行，不是只数登场」、「「无引用」不把谁的登场 / 退场时间当成没人引用」。变异：确认框改回只数快照 → 前两条红；确认框另写一把只认登场的尺 → 后两条红；对账那一边另写一把只数快照的尺 → `timeline.test.tsx`「六样一起清掉…」等 4 条红。**timePointId 全变 null**：`frontend/src/timeline.test.tsx`::「六样一起清掉，走的是 DELETE 不是 dissolve」`expect(clearedSix(session)).toEqual({ … planNodeTime: null, textRefTime: null, chapterPin: null, … })`。**初始描述一字未动**（149 补）：同文件「删掉一个时刻：那一刻的快照清掉，卡片的初始描述一字不动」`expect(conceptOf(session, "k1")?.description).toBe(initial)`，变异（删掉的那一刻顶掉初始描述）→ 只红这一条。）
- [x] 用 `python3 -m backend.seed --stress` 建的包（约 240 个时间点）里拖动与删除仍可用，不出现每帧一次请求。 （2026-09-13 核过勾上，守卫是这一次补的：原有的 240 点那一族只问折叠 / 筛选 / 顺序，没有拖和删。补 `frontend/src/variants/timeline-scale.test.tsx`::「拖一次、删一次：240 个点里各只发一次请求，拖的过程中一条都不发」——连发三十帧 `dragover` 之后放空一拍 `expect(sent("PUT", "/location")).toBe(0)`，松手之后恰好 1 条且真挪到了目标下面；删一个没人引用的点恰好 1 条 `DELETE`、那一行没了、横条没话。变异两条都红：`dragover` 里直接落下（DRAGF）、悬停时就挪而拖不结束（DRAGF2，真正的「每帧一次」）。）
- [x] 断开后端时删除时间点：整棵子树、所有被清的引用**一起**回到删除前，横条说明「没有被删除」。 （2026-09-13 核过勾上：`timeline.test.tsx`::「删除没存住，六样一起回到删除前」，`expect(clearedSix(session)).toEqual(before)`、`expect(childIdsOf(session, "sf3")).toEqual(["t3", "t4", "t5"])`，横条 `toContain("时间轴「青绫案发」没能从包里删掉，刚才的改动已经还原。")`——今天的措辞是「没能从包里删掉」，意思就是「没有被删除」。）

### 全局
- [x] 顶栏保存指示反映真实状态，不再是写死的绿点。 （2026-09-13 核过勾上：`saveStatus.test.tsx` 的 `describe("顶栏那颗点 · 三档")`——「says 保存中 while the write is still out, and 已保存 once it lands」`await waitFor(() => expect(dot()).toContain("保存中"))` 再 `toContain("已保存")`；「says 未保存 when the write did not land, and keeps saying it」。变异：失败了顶栏还说「已保存」→ 后一条在内红 5 条。）
- [x] 四片任一写入失败，横条能说出**是哪一样**没存进去，而不是笼统一句「保存失败」。 （2026-09-13 核过勾上：句子在一处组装——`frontend/src/api/writeQueue.test.ts`::「answers 哪一样东西 · 什么状态 · 为什么, in that order」；四片各自的实例：正文 `manuscript.test.tsx`::「横条上写着是哪一章没存住：「正文「第3章 青绫纸」」」`expect(session().writeError).toContain("正文「第3章 青绫纸」")`、计划树 `plan.test.tsx` 那条「计划树「新节点」没能建进包里…」、时间轴 `timeline.test.tsx` 那条「时间轴「青绫案发」没能从包里删掉…」。`writeQueue.test.ts` 由「keep 失败的那一笔也从合并器里扔掉」那条变异证过会红。）
- [x] 资料那一片的行为与本轮之前完全一致（`materials.test.tsx` 不改一行仍全绿）。 （2026-09-13 过程性，核过勾上：本轮自己的提交一行都没碰 `materials.test.tsx`；这条分支上它唯一的一次改动是 `2890de6`（2026-08-28，把 `main` 合进 `wire-the-writes`）带进来的两处期望地址 `m2` → `m1`，跟着 `main` 那边改了初始选中的那一张资料，不是本轮改了资料的行为。今天资料那一片由这个文件 20 条守着，在 `73b009a` 的游离树里把资料的 PATCH 写到别的地址去 → 「holds the body the author typed instead of dropping it on the floor」红。）
- [x] 空包（`python3 -m backend.seed` 不带 `--sample`）下四个面都不崩。 （2026-09-13 核过勾上：`frontend/src/session.test.tsx`::「renders every pane of every page」，拿一个没有卷章的包把创作 / 故事计划 / 世界观三页、故事线 / 时序图 / 时间轴三格、设定 / 资料每一格挨个摊开，每一步 `expect(() => act(change)).not.toThrow()`；真后端上从空包开始的那一条是 `e2e/write-chain.spec.ts`（见本节第一格）。`session.test.tsx` 由「章纲写到别的地址去」那条变异证过会红。）
- [x] `cd frontend && npm run verify` 全绿；`backend/` 验证四步全绿。 （2026-09-13 在 `73b009a` 上真跑：前端导出树原样 `npm run verify` → 全过，vitest 89 个文件 / 2476 条；后端同一份导出树 `ruff check backend`（All checks passed）、`mypy backend`（67 个源文件无问题）、`python3 -m pytest backend/tests`（643 passed），HOME / 配置目录 / 作品目录都隔离在临时目录。「四步」在 `.trellis/spec/backend` 里我只找到这三条命令，照三条跑。）
