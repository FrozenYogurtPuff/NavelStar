# 后端补齐：已实现前端功能的持久化

父任务（feature 树）。children 见「任务地图」。

## 这份文档是什么

`frontend/` 里已经实现了一批真实可用的交互，但它们的状态全部活在 `session.tsx` 的 React state 里，数据来自 `fixture.ts` / `stressFixture.ts`，刷新即丢。本树的任务是**只给这些已经实现的功能补后端**，不顺手把第一版范围里尚未做出界面的能力一起做掉。

范围合同仍以 [`08-14-first-version-scope/prd.md`](../08-14-first-version-scope/prd.md) 为准，落地顺序以 [`docs/frontend-roadmap.md`](../../../docs/frontend-roadmap.md) 的「纵向切片顺序（接后端）」为骨架。本树覆盖其中的**切片 1、切片 2 的持久化半边、切片 6 去掉设定快照与搜索之后的部分**。

## 既定前提（不再讨论，也不列为选项）

| 前提 | 出处 |
| --- | --- |
| 第一版是**本机单用户网页应用**：浏览器写作、后端跑在本机、无账号体系、无多设备同步 | `08-14-first-version-scope/prd.md:17` |
| 后端语言是 **Python**，前端是 React + Tailwind | `docs/predecessor.md:14`、`:58` |
| 一部作品是可整体复制的 **`.navelstar` 项目包**；正文与作品知识的**权威状态在包内**，索引等派生数据**必须能从权威状态重建** | `08-14-first-version-scope/prd.md:41`、`docs/predecessor.md:41` |
| `fixture.ts` 的归宿是**后端返回的作品、章节、计划、设定与资料 DTO** | `docs/frontend-roadmap.md:41` |
| 正文保存必须带上**作者所见的版本预期**，章在保存期间已被更新时不得覆盖较新正文 | `08-14-first-version-scope/prd.md:80` |
| 日志与错误信息**不得写出作品正文或密钥** | `08-14-first-version-scope/prd.md:250` |

## 能力清单

逐条列出 `frontend/src` 里**实际实现了的**功能，判断要不要后端。判定分四档：

- **A 有真实写入** — 前端已有变更函数并改动内存模型。这类必须落库，是本树的正题。
- **B 只读渲染** — 前端把 fixture 显示出来但没有写入路径。这类需要后端**读**，写入是否补由逐条说明。
- **C 假界面** — 按钮存在但没有行为，或结果写死。这类**不需要后端**，也不在本树补，因为界面本身还没实现。
- **D 纯 UI 状态** — 选中项、折叠集合、面板开合。这类**永远不需要后端**。

### 创作页

| # | 能力 | 档 | 代码证据 | 要不要后端 |
| --- | --- | --- | --- | --- |
| 1 | 章正文编辑（纯文本、任意选区与光标） | A | `session.tsx:821` `setDraftText`；`variants/VariantAWrite.tsx:1064`；`PlainTextManuscript.tsx:226` | **要**。`drafts` 是 `Record<chapterId, string>`，是当前唯一的正文改动去处，重开即丢。要自动保存 + 版本预期冲突。 |
| 2 | 节拍新建 / 改名 | A | `session.tsx:888` `addBeat`、`:940` `renameBeat` | **要**。节拍是章内小节，属权威状态。 |
| 3 | 节拍正文范围标定（段落粒度、共享边界整段转移、可空、末尾自动跟随） | A | `session.tsx:875` `setBeatRanges`、`:955` `setBeatTailFollowing`；`manuscript.ts:62,102` | **要**。范围是作者标定的结果，不是派生值；改稿后的重对齐（`remapBeatRangesAfterTextChange`）是客户端行为，落库的是对齐后的结果。 |
| 4 | 节拍颜色 | A | `session.tsx:953` `setBeatColor`；初值 `:260` | **要**。作者可改，属作品状态；初值 `DEFAULT_BEAT_COLORS` 轮转只是种子。 |
| 5 | 当前故事时间徽章：五层推导、来源说明、本轮覆盖与重置、冲突提示 | D + 派生 | `model.ts:881` `currentStoryTime`；`session.tsx:339` `nowTimeId`；`timeOverride` `session.tsx:204` | **不要**。整段是纯函数推导，输入全是权威状态；`timeOverride` 明确「本轮覆盖，不写回作品」（`model.ts:891`）。**继续留在前端**。 |
| 6 | 计划节点反向提示、「第 N / M 处」 | 派生 | `model.ts:564` `planNodesAt`、`:595` `refOrdinalAt`；`VariantAWrite.tsx:741` | **不要**。 |
| 7 | 卷章结构树（选章、显示字数） | B | `VariantAWrite.tsx:92,141`；`wordCount` `types.ts:60` | **读要**。字数是派生值，见 design。 |
| 8 | 「＋」建卷 / 建章 | C | `VariantAWrite.tsx:87` 按钮无 `onClick` | **不要**（本树）。界面没实现，补后端等于凭空造 API。列为已知缺口。 |
| 9 | 浮动协作卡、候选生成 / 再要一版 / 采纳 | C | `VariantAWrite.tsx:565` 从 `work.candidates` 里取写死的两版；`:656`、`:663` 无真实行为 | **不要**。属 roadmap 切片 4–5，界面未实现。 |
| 10 | 页边「正在参考」上下文清单 | C（且归属他树） | `session.tsx:784` `toggleContext` 只翻内存里的 `included`；`VariantAWrite.tsx:776` 预览按钮无行为 | **不要**。`buildContextList` 明确归 `08-15-relation-cards-injection`。 |
| 11 | 「协作脉络」 | C | `VariantAWrite.tsx:781` 直读 `work.thread` | **不要**。 |
| 12 | 版本与恢复抽屉（修订列表、差异、书签、恢复） | C | `VariantAWrite.tsx:870` 直读 `work.revisions`；`:892`、`:895`、`:902` 三个按钮均无行为 | **不要**（本树）。这是 roadmap 切片 3，是完整一条闭环，应另立任务树。**但 design 第 1 节要求正文的落库形状为它留出位置。** |
| 13 | 全书搜索 | C | `App.tsx:35` 页面自陈「全书搜索尚未接入」 | **不要**。 |
| 14 | 导入 TXT / 导出整书 / 项目设置 | C | `VariantA.tsx:82,83,85` 三个按钮均无 `onClick` | **不要**。 |
| 15 | 顶栏「已保存」指示 | C | `VariantA.tsx:75` 写死的绿点 | **要，但很小**。切片 2 落地后它必须反映真实保存状态，否则是骗人的。归 child 2。 |

### 故事计划页

| # | 能力 | 档 | 代码证据 | 要不要后端 |
| --- | --- | --- | --- | --- |
| 16 | 节点在精确位置插入、下钻建子节点 | A | `session.tsx:354` `insertPlanNode`、`:375` `ensureChildAndDrill` | **要**。 |
| 17 | 同级拖拽排序 | A | `session.tsx:797` `reorderPlanNode`；`model.ts:317` `moveSiblingNode` | **要**。`position` 必须落库。 |
| 18 | 级联删除整棵子树 | A | `session.tsx:391` `deletePlanNode`；`model.ts:340` `removeNodeSubtree` | **要**。级联规则要在服务端复刻一份。 |
| 19 | 节点标题 / 正文 / 对应时间编辑 | A | `session.tsx:417` `updateNode` | **要**。 |
| 20 | 对应正文：新增 / 改端点 / 改自己的对应时间 / 删除 | A | `session.tsx:428,441,460` | **要**。多处对应是常规形态，`textRefs` 顺序影响「第 N / M 处」，需要显式 position。 |
| 21 | 父节点留空时显示子树并集与时间区间 | 派生 | `model.ts:419` `derivedTextRefs`、`:477` `subtreeTimeRange`、`:523` `subtreeTimeDiffersFromOwn` | **不要**。 |
| 22 | 节点编号 `2.1.1` | 派生 | `model.ts:388` `nodeNumber`、`:1261` `planNodeNumberLabel` | **不要**。由层级与顺序推导，范围 PRD 明写「不由作者维护」。 |
| 23 | 时序图（节点序 / 章序两种模式、折叠） | D + 派生 | `variants/ChronologyWorkbench.tsx:404`；`chronology.ts` | **不要**。折叠集合是 UI 状态，图形数据全是推导。 |
| 24 | 节点树 / 面包屑 / 当前层节点链 | D | `variants/VariantA.tsx:124,157,307` | **不要**。 |

### 时间轴页

| # | 能力 | 档 | 代码证据 | 要不要后端 |
| --- | --- | --- | --- | --- |
| 25 | 新建时间点 / 文件夹 | A | `session.tsx:475` `insertTimeNode`、`:525` `insertTimeNodeAfter` | **要**。 |
| 26 | 改名与描述 | A | `session.tsx:499` `updateTimeNode` | **要**。 |
| 27 | 拖动改先后 / 移进移出文件夹 | A | `session.tsx:510` `relocateTimeNode`；`model.ts:1058` `moveTimeNode` | **要**。`parentId + position` 就是全部顺序，无第二套排序字段。 |
| 28 | 解散文件夹（子项升到上一层原位） | A | `session.tsx:536` `dissolveFolder`；`model.ts:1096` | **要**。 |
| 29 | 删除时间点 / 子树，并级联清理引用 | A | `session.tsx:678` `deleteTimeNode`：清计划节点与对应正文的 `timePointId`、清章的钉住、删卡片快照与存在区间（`:706-723`）、清 `timeOverride` / `worldTimeId` | **要，且是本树最需要小心的一处**。级联跨越了 08-15 拥有的卡片表，见 design 第 4 节。 |
| 30 | 引用计数、按「有计划节点 / 有快照 / 无引用」筛选 | 派生 | `model.ts:1143` `timePointUsage`；`TimelineWorkbench.tsx:83,90` | **不要**（读模型可由后端提供，但不入库）。 |
| 31 | 折叠集合、筛选框文本 | D | `TimelineWorkbench.tsx:733` | **不要**。 |

### 世界观页

| # | 能力 | 档 | 代码证据 | 要不要后端 |
| --- | --- | --- | --- | --- |
| 32 | 设定卡（概念）增删改、按时间点写版本、清版本、存在区间 | A | `session.tsx:563,573,584,653,665,672` | **不要（他树）**。归 `08-15-relation-cards-injection`。 |
| 33 | 关系卡增删改 | A | `session.tsx:606,616,627` | **不要（他树）**。 |
| 34 | 版本轴、投影、`此刻` 三分组 | 派生（他树） | `versionRail.ts:44`；`model.ts:620` `project` | **不要（他树）**。 |
| 35 | 资料卡列表、搜索、详情 | B | `VariantA.tsx:967,971` | **读要**。 |
| 36 | 资料卡正文编辑 | C | `VariantA.tsx:972` 的 `<textarea defaultValue={material.body}>` 是非受控且无 `onChange`，`session.tsx` 里没有任何 material 变更函数 | **写：本树补一个最小 CRUD**。理由见下。 |
| 37 | 作品标题与包名 | B | `VariantA.tsx:54`；`types.ts:198` | **读要**。`packageName` 是派生值。 |

关于 #36：资料卡是本树里唯一一个「读已实现、写差一点点」的对象。它的字段只有三个，没有时态、没有树、没有跨对象引用，补齐它的成本远小于让世界观页长期保持「能打字但存不下」的状态——那个 `defaultValue` 会让作者以为改动生效了。**本树把它补全，并在前端把 textarea 接上真实写入**；这是本树唯一一处向「补已实现功能」之外多走的一步，写在这里备查。

## 不做什么

- **修订 / 差异 / 书签 / 恢复**（roadmap 切片 3）——界面是静态面板，另立任务树。
- **焦点协作、候选、分析、讨论脉络**（切片 4–5）——界面是假的。
- **全书检索与向量索引、模型配置**（切片 7）。
- **导入 TXT / 导出整书 / 建卷建章 / 项目包管理界面**——界面未实现。
- **概念、关系、快照、存在区间、投影 `projectCard`、上下文清单 `buildContextList` 的后端**——归 `08-15-relation-cards-injection`。
- 多用户、账号、同步、部署形态。

## 跨 child 验收标准

这些标准跨越多个 child，任何单个 child 都无法独立证明，由父任务在集成时验收。

- [ ] 服务启动指向一个 `.navelstar` 包，浏览器打开应用，看到的是**包里的**作品，不是 `fixture.ts`。
- [ ] 走完一遍：改正文 → 加节拍并拉范围 → 建计划节点并挂对应正文 → 建时间点并拖动顺序 → 改资料卡。**关掉浏览器、重启后端、重新打开，以上全部还在，且顺序、层级、范围一字不差。**
- [ ] 把整个 `.navelstar` 目录复制一份，用副本启动服务，作品完全一致；原包不受影响。
- [ ] 删掉包内任何派生 / 缓存文件后重启，作品仍然完整（派生数据可重建）。
- [ ] 顶栏保存指示反映真实状态（`saving` / `saved` / `error`），不再是写死的绿点。**（原先此处是「两标签同写不覆盖」，已随 2026-08-23「不做冲突保护」的决定删除——两标签同写会静默覆盖，是已知并接受的代价。）**
- [ ] 删除一个被引用的时间点，服务端先给出影响面（多少计划节点、多少处对应正文、多少章、多少卡片快照），确认后引用被清干净，作品里不留悬空引用。
- [ ] `frontend/` 的运行路径里不再 import `fixture.ts` / `stressFixture.ts`；两者只服务于测试与新建包的种子数据。
- [ ] 后端有自己的 lint / typecheck / test 命令，且全绿；前端 `npm run typecheck`、`npm run test:run`、`npm run build` 全绿。
- [ ] 日志与错误响应里不出现正文片段。抽查一次「章保存失败」的日志确认。
- [ ] `.trellis/spec/backend/` 六份不再是空模板，且写的是本仓库真实存在的做法。

## 任务地图

| 顺序 | child | 边界 | 对应 roadmap 切片 |
| --- | --- | --- | --- |
| 1 | `08-23-work-package-and-read` | 包格式、包内存储、服务骨架、只读 `Work` 聚合、前端换掉 fixture 载入、后端 spec 六份初版 | 切片 1 |
| 2 | `08-23-manuscript-save-and-beats` | 章正文自动保存 + 版本预期冲突、节拍结构与范围 / 颜色 / 末尾跟随、顶栏保存指示 | 切片 2（持久化半边） |
| 3 | `08-23-plan-tree-backend` | 线、计划节点树、对应正文 | 切片 6 之一 |
| 4 | `08-23-timeline-backend` | 时间点与文件夹树、移动、解散、删除级联与影响面 | 切片 6 之二 |
| 5 | `08-23-materials-and-fixture-retirement` | 资料 CRUD、作品元信息、fixture 退出运行路径 | 切片 6 之三 |

child 2 / 3 / 4 都只依赖 child 1，彼此不依赖，可并行。child 5 收尾，需要 1–4 都落地。父任务不承担实现，只做集成与验收。

## 已定与待定

### 用户已定（原话）

| 问题 | 用户答案 |
| --- | --- |
| 分支怎么走？ | 「汇到特性分支再合 main」 |
| Python Web 框架选哪个？ | 「FastAPI」 |
| `.navelstar` 包内的存储格式？ | 「SQLite 单文件」 |
| 后端代码落在哪个目录？ | 「仓库根新建 backend/」 |

加上仓库既有文档里已经写死的前提（见上「既定前提」表），技术栈骨架完整。

### 用户 2026-08-23 逐条答复后：11 条已批准、1 条排除、1 条仍待

| # | 内容 | 结论 |
| --- | --- | --- |
| 1 | id 由谁生成 | **已批准**：前端生成 ULID，后端校验唯一性 |
| 2 | 迁移一次切还是分阶段 | **已批准**：分三阶段（只读切换 → 逐片写入 → 收口） |
| 3 | 本树与 `08-15` 谁先落地 | **已批准，且更进一步**：`08-15` 的 BE 线整个推迟到本树并入 `main` 之后。近期只有本树在动后端，**不必为卡片预留任何表或字段** |
| 4 | 修订闭环是否预留表结构 | **已批准**：不预留，只保证正文写入经过单点用例函数 |
| 5 | 项目包怎么打开 | **已批准**：包的新建 / 切换 / 打开界面**不在本树范围**，CONTROL 单独记档另立 feature。本树用「启动参数指定包路径」这个**临时形态**，但不许做成运行期无法换包的死结构（design 2.1 三条约束） |
| 6 | 资料卡写入 | **已批准**（「B5要补」） |
| 7 | 正文冲突保护 | **已批准：不做**（「正文可以简化冲突保护，可以不做我觉得」）。`08-14` PRD 那条已由 CONTROL 同步回写，两份文档一致 |
| 8 | 包布局与权威 / 派生怎么分 | **已批准**（原话「接受」）。目录包分法 + FTS5 禁令 + WAL/外键三条全通过。解释见 `research/why-split-authoritative-and-derived.md` |
| 9 | OpenAPI 生成 DTO 怎么落 | **已批准**：生成物落 `api/schema.ts` 进 CI，`types.ts` 保留手写领域模型 |
| 10 | `.trellis/spec/backend/` 六份谁填 | **已批准**（用户授权 CONTROL 决定）：**六份全归本树**，child 1 填五份、child 2 填 quality-guidelines |
| 11 | planning baseline commit | **已批准**（「B7需要呀」） |
| 12 | `types.ts` 三处欠缺 | **已批准**（「B8按你说的做」），三条都算本树范围 |

**已排除**：「`08-15` 先落地」这一分支（见 design 4.4）。
**已关闭**：「要不要回写 `08-14` PRD:80」——CONTROL 已回写完毕。

### 无待定项，已放行开工

2026-08-23 用户答复「接受。然后放行吧。」——12 条全部有结论，规划门禁解除。执行顺序见 `implement.md`。
