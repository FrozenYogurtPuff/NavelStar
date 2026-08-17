# Journal - froyo (Part 1)

> AI development session journal
> Started: 2026-08-13

---



## Session 1: 统一大纲 · 时间轴 · 世界观的故事结构方案

**Date**: 2026-08-15
**Task**: 统一大纲 · 时间轴 · 世界观的故事结构方案
**Branch**: `main`

### Summary

废弃 folder/leaf 分层，改用「线即节点的有序子序列 + 连续区间分段 + 多处对应正文」；建 08-15 任务树，接入 vitest，同步范围合同，归档 08-14 层级重构任务。

### Main Changes

## 背景

作者取消了 `08-14-nested-time-nodes` 与 `08-14-plan-folder-tree-sidebar`，要求重新设计大纲、时间轴与世界观三者的统一方案，兼顾实用性与简洁性。

## 设计结论

被取消方案的复杂度根源是 **folder / leaf 二分**：它给时间轴引入了与故事顺序正交的第二套排序，又把「能被分解的计划节点」降级成不可编辑的空壳，与作者的大纲心智相反。新方案用三条规则替代：

1. **线即节点的有序子序列**。顶层线由作者命名，子线就是某节点的下一层，可无限嵌套。任何节点都能既有内容又能被分解，不存在只能组织不能编辑的类型。编号（`2` / `2.1` / `2.1.1`）由层级与顺序推导。
2. **父节点属性默认取子树并集**（对应正文合并相邻后取并集，对应时间取区间），可手工覆盖，冲突只提示不阻止。这条让 folder 的别扭彻底消失。
3. **一个锚类型覆盖全部形态**：`TextRef` 是一段 `from → to` 叙述区间，端点为「章」或「章内节拍」，`from === to` 即单点。

关键修正（经作者三轮反馈）：

- **多处对应是一等公民**，不是次级菜单。推理小说的核心诡计需要挂五处互不相邻的章或节拍，这五处同属一个节点，界面默认可见。由此**每处对应正文需要各自的可选时间**，因为五次使用发生在五个不同的故事时间。
- **节点级对应时间不可取消**。大纲阶段多数节点尚无正文，若时间只能存在对应正文上，未落笔的节点就无法排先后。复杂度改用渐进披露隐藏：只有对应正文 ≥ 2 处的节点才展开逐处时间控件。
- **不得以「作者应该少建时间点」为设计前提**。这是拿文案掩盖设计缺陷。改为把分段定义成 **连续区间** 而非自由文件夹——分组与顺序不再正交，因此全局只有一套顺序；再配引用计数、筛选、无引用清理、⌘K 跳转与下沉的创建入口，支撑数百个时间点。
- **时序图横轴 = 故事节点顺序，纵轴向下 = 故事时间**（作者提出，取代原「时间尺」构想，后者默认了节点序与时间序一致，倒叙即崩）。顺叙呈左上到右下阶梯，插叙节点向上跳出。两种横轴模式：节点序（单线、可切线、可下钻，无对应正文也能画）与全书章序（多线叠加，顶部卷带同卷同色、卷间断开）。

## 措辞

落点 → **对应正文**；时刻 → **对应时间**；基线 → **初始**；有效时点 → **当前故事时间**。

## 当前故事时间推导（四层）

本轮覆盖 → 显式标注（对应正文上的 > 章钉住的）→ 继承计划节点及祖先 → 沿**叙述顺序**向前继承 → 初始。第四层是实用性来源：作者只标少数节点，全书自动解析。冲突时不猜，交回作者当场选定。

## 本次交付

- 建 `08-15-story-structure-unification` 父任务 + 五个子任务（P0 模型 / P1 大纲下钻 / P2 时间轴与推导 / P3 时序图 / P4 关系卡与注入）。父任务 prd + design（跨子任务共享合同），P0 子任务 prd + design + implement + jsonl。
- 前端接入 vitest（与 Vite 共用配置、测试文件同目录、`test:run` 进入验证命令集），20 个用例覆盖 `model.ts` 纯函数边界与组件输出；约定写入 `.trellis/spec/frontend/quality-guidelines.md`。
- 修订 `08-14-first-version-scope/prd.md`（152 行）与 `docs/predecessor.md`（45 行），使范围合同与新方案一致：多处对应正文、节拍参与时间推导、关系卡与存在区间纳入、时间轴分段、术语表与验收清单。
- 补做需求 10（全书搜索入口移到「作品结构」上方），`08-14-workspace-hierarchy-refinement` 以**部分完成**结项归档，PRD 内如实记录哪些作废、为何作废、由谁承接；作废的三条验收用删除线保留而非假装通过。

## 遗留

- `.trellis/spec/` 其余文档仍是空模板（`00-bootstrap-guidelines` 未完成）。
- 三个 `task.json` 曾因上一轮写入缺逗号成为非法 JSON，已修复；改 task.json 后应跑一次 `json.load` 验证。
- 下一步：`task.py start 08-15-story-model-unification`。


### Git Commits

| Hash | Message |
|------|---------|
| `b755373` | (see git log) |
| `13bc591` | (see git log) |
| `4fe7a25` | (see git log) |
| `21ffdb2` | (see git log) |
| `036f69f` | (see git log) |
| `9689a07` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 2: 统一故事结构模型（P0）

**Date**: 2026-08-15
**Task**: 统一故事结构模型（P0）
**Branch**: `main`

### Summary

去掉 folder/leaf 分层，落地多处对应正文、两级对应时间、单一时间顺序与共用时态机制；测试抓到并修复 spanRange 反向区间丢槽位的 bug。

### Main Changes

## 交付

P0 只动模型与纯函数，不交付界面。`PlanNode` 去掉全部 folder / leaf 判别；`chapterIds: string[]` 换成 `textRefs: TextRef[]`（`from → to` 叙述区间，端点为章或章内节拍，可多处不相邻，每处带可空对应时间）；`TimePoint.sequence` 成为唯一顺序；新增 `TimeSegment`（连续区间）；`Concept` 与新增的 `Relation` 通过 `Tensed` 交叉类型共用时态字段，`project()` 因此只存在一份。

交给 P1–P4 的九个 helper 已稳定：`narrativeIndex` · `spanRange` · `spanCovers` · `nodeNumber` · `derivedTextRefs` · `derivedTimeRange` · `timeAt` · `project` · `planNodesForChapter`。

## 测试抓到的真 bug

`spanRange` 最初按「`from` 取区间起点、`to` 取区间终点」解析。端点写反时（`c4 → c2`）得到 `[4, 9]`，丢掉了 c2 自己的整章槽位——于是一个整章区间会覆盖不到该章本身，只覆盖它的节拍。改成**两端各自展开成完整槽位区间再取并集**，结果与端点书写顺序无关。

这条已写进 `.trellis/spec/frontend/quality-guidelines.md` 的禁用模式：不允许任何地方手工比较叙述位置，一律走 `narrativeIndex` / `spanRange` / `spanCovers`。手写比较不会被任何测试覆盖到，这次是因为有专门的反向区间用例才暴露。

## 相对 design.md 的三处偏离（已回写设计文档）

1. `Concept.baseline` 立即改名为 `Tensed.description`，而非原定「暂留」。`Tensed` 要被概念与关系共用，留一个只对概念成立的旧名会让共享类型说不通；当前无持久化，改名零成本。
2. `derivedTextRefs` 返回 `{ derived, spans }`，而非带逐项 `derived` 标记的 `TextRef[]`。「值是自己填的还是推出来的」本来就是节点级判断。
3. `timeAt(work, node, ref)` 而非 `timeAt(work, textRef)`。后者需要扫全表反查属主节点，显式传参更诚实。

另有 `PlanLine` → `StoryLine`，按设计文档统一命名。

## 一处刻意没做

「有效时点」没有改名为「当前故事时间」。新名字承诺的是四层推导规则，而那属于 P2；规则没到位就改标签会误导读者。`effectiveTime` 保留旧的三步行为并留了 `// P2` 标记。「基线 → 初始」是纯改名、无语义变化，活代码里已改完。

## 浏览器回归

三层嵌套 `1 → 1.1 → 1.1.1` 渲染正确，中间层 `1.1` 有自己的正文和对应正文——证明它不是空壳。五处对应渲染为「第一章·名册、第二章·旧档、第三章–第四章、第六章、第八章」，详情面板逐处编号并显示各自时间，第 5 处显示「结案前夜 ⟨继承⟩」。单处对应的节点只显示「对应时间」、无逐处控件，渐进披露按设计生效。未落笔节点显示「结案前夜 / 尚未对应正文」。全程无 console 报错。

## 遗留

- `VariantA.tsx` 里 `ChapterRail` / `TimeBadge` / `ManuscriptCanvas` / `CollaborationRail` / `HistorySheet` 五个组件已被 `WriteSurface` 取代、无人渲染，仍带旧文案。`noUnusedLocals: false` 所以编译器不报。下一步清理。
- 世界观页 `textarea` 用 `defaultValue`，切换时间点不刷新正文。原型既有限制，P4 重做该页时处理。
- dev server 只绑在 `[::1]:5173`，`127.0.0.1:5173` 连不上。Vite 默认 `host: localhost` 在本机的解析结果，需要时在 `vite.config.ts` 显式设 `host`。
- 下一步：清死代码，然后 P1 `08-15-outline-drilldown-view`（需先补 design.md 与 implement.md）。


### Git Commits

| Hash | Message |
|------|---------|
| `772c70e` | (see git log) |
| `c0c6cca` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 3: Complete outline drilldown workbench

**Date**: 2026-08-15
**Task**: Complete outline drilldown workbench
**Branch**: `main`

### Summary

Implemented centered drilldown node chains, precise insertion and drag reorder, confirmed subtree deletion, editable multi-place text references with manuscript navigation, derived time and range guidance, viewport-contained panels, polished hover and drag feedback, and full regression coverage.

### Main Changes

- Detailed change bullets were not supplied; see the summary above.

### Git Commits

| Hash | Message |
|------|---------|
| `f807b9c` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 4: 当前故事时间五层推导，并拆分时间轴任务

**Date**: 2026-08-17
**Task**: 当前故事时间五层推导，并拆分时间轴任务
**Branch**: `main`

### Summary

把章级 effectiveTime 换成位置级五层 currentStoryTime：节拍级标注赢过整章级使回忆段落解析正确，carried 层预计算避免 O(n²)，同精度冲突不猜。段改为按端点存储。范围合同与路线文档补回三处漂移。

### Main Changes

## 背景

上一轮建的 `08-15-timeline-segments-resolution` 把四件不相干的事塞在一起：新页面、新交互、模型重写、全局改名。与作者讨论后拆分，先做不含新页面的推导部分。

## 讨论中定下的六条

1. **段记端点，不记 sequence 数字。**按值存储时，每插入一个时间点就要同步所有段（含嵌套子段）的两个数字，漏改即错位，且要「嵌套段 + 中间插入」才能复现，测试极易漏。按端点存之后，插入落在两端之间的点自动属于该段，零维护。
2. **冲突当场选定只作本轮覆盖，不写回计划。**矛盾的根源是多个计划节点自身打架；在创作页静默改写计划数据，作者事后无从追溯是谁改了哪个节点。正确的修法在计划页，所以徽章另给跳转入口。
3. **「⌘K 搜到时间点」移出范围。**`App.tsx` 的搜索层当时是三条写死的假数据，query 不参与过滤。满足那条验收等于先做全书检索——那是范围 PRD 里单列的能力。改为时间轴页内的筛选框。
4. **不引虚拟滚动库。**200 个 DOM 节点原生滚动毫无压力，先用段折叠 + 原生滚动，实测 1000 条掉帧再说。
5. **段由「选中一段连续的时间点 → 归为一段」产生**，不提供「先建空段再往里拖」——前者天然满足连续性，也不会留下空段。
6. **拆成 P2a / P2b**，先做 P2a。P3 时序图的纵轴与 P4 的注入合同都只依赖 P2a 的时间语义，不依赖时间轴页，先做 P2a 可以解开后两个任务的阻塞。

## 交付：当前故事时间五层推导

`effectiveTime(work, chapter)` → `currentStoryTime(work, at: NarrativePoint, override?)`。

从章级三步变成位置级五层：本轮覆盖 → 显式标注 → 继承计划 → 顺序继承 → 初始。

三个关键判断：

- **节拍级标注赢过整章级**。第三章整体是「青绫抵司」，但「未拆的信」这一节拍被标为「三年前」，于是那段回忆解析成三年前——AI 写它时注入的是三年前的沈砚。
- **冲突只在同一精度内判定**。beat 与 chapter 不一致不是冲突，那正是回忆段落的正常形态。同精度内不一致才跳层并交回作者。
- **carried 层预计算**。朴素实现按位置向前回扫在全书尺度是 O(n²)。改为遍历全部 slot 求 resolved 再前缀填充，按 `Work` 缓存在 WeakMap 上——会话每次改动都产生新 `Work`，缓存天然随旧对象失效，无需手工清理。

`override` 用 `undefined` 表示「无覆盖」，`null` 表示「本轮用初始」，因为初始本身是合法取值。会话层的 sentinel（`null` = 未覆盖、`""` = 初始）在边界处转换，不泄漏进模型。

## 测试策略上的一个判断

fixture 是一份能读的叙事样本，也是运行中的应用所展示的内容，必须保持是一本**成立**的书。冲突是作者数据出错才有的状态，往里塞会让 demo 看起来坏掉，也让其他测试对着一本讲不通的书断言。

改为给 `SessionProvider` 加 `initialNodes` 种子（与已有的 `initialSurface` 同一模式），冲突 UI 因此获得长期组件覆盖。这条连同「用可及名 + `within` 收窄，而不是抓 `[0]`」一起写进了 spec。

## 同期修正的文档漂移

作者 review 时要求核对，发现范围 PRD 落下了三处本轮决定：仍承诺全书搜索跳时间点、冲突选定语义悬空、段怎么产生没写。`docs/frontend-roadmap.md` 整体停在原型阶段描述，把已完成的故事计划排在第 6 位。均已修正。

## 00-bootstrap-guidelines 结项

以「部分完成 · 被增量方式取代」结项，未标记为完成。理由：后端 5 份 spec 写不了（Python 服务尚不存在，而该任务自己禁止 document ideals）；前端组件类 4 份不该在模型刚被整体重构后写死。改为在 Phase 3.3 增量沉淀，已填的两份都标注了来源任务。

## 遗留

- 时间轴按钮点击仍无反应，页面待 `08-17-timeline-segments-page` 实现。
- `App.tsx` 的 `SearchLayer` 仍是假数据。
- `.trellis/spec/` 尚有 10 份占位，按约定不作为待办。


### Git Commits

| Hash | Message |
|------|---------|
| `cce02a5` | (see git log) |
| `b6eed24` | (see git log) |
| `4803f47` | (see git log) |
| `6a16c4d` | (see git log) |
| `758b5e8` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete
