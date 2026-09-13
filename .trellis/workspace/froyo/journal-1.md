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


## Session 5: 时间轴改为文件夹树，并建成时间轴页

**Date**: 2026-08-18
**Task**: 时间轴改为文件夹树，并建成时间轴页
**Branch**: `main`

### Summary

把时间轴从「扁平列表 + 区间」改成文件夹树，先后即树的先序遍历——「分组必须连续」由结构保证而非校验保证，空文件夹随之成立。五个阶段建成时间轴页：模型、会话化、页面、拖拽、规模管理。

### Main Changes

## 方案转向：时间轴改成文件夹树

作者提出把「段」当文件夹处理——可建空文件夹、可拖入拖出，**最终显示出来永远是线性的，用户排成什么顺序就是什么顺序**。

这比我原来的「扁平列表 + 端点区间」好，而且好在一个具体的地方：**「一个分组里的时刻必须挨着」从一条要写代码校验的规则，变成了结构上无法违反的事实**。文件夹装的就是它的子项，摊平后必然相邻；作者根本没有语法可以表达出「装着 t1、t9、t17 但跳过中间」的分组。顺带解决了空文件夹——区间存储表达不了「没有内容的段」，而作者确实需要先占位再往里填。

代价是推翻了几小时前刚提交的 `b6eed24`（段改按端点存）。那次推理在「扁平列表 + 区间」的前提下成立，只是前提被换掉了。fixture 阶段无持久化，改动无历史包袱。

## folder / leaf 在这里对、在计划树上错

看起来自相矛盾，实则取决于对象语义：计划节点「第二幕」**本身就是**一条安排、同时还能拆，强行变空壳是模型迁就实现；时间文件夹「卷一」**不是一个时刻**，快照只能挂在时刻上，所以它不可被选作对应时间——一点不别扭。这条写进了共享合同，免得以后被当成前后矛盾。

## 模型

`TimePoint` + `TimeSegment` + `sequence` 合并为单一 `TimeNode`（`kind: point | folder`）。**没有排序字段**：先后由树的先序遍历给出。`timeOrder` / `pointRank` 与叙述侧的 `narrativeOrder` 完全同构，两边共用「摊平 + WeakMap 缓存 + 比较」的写法。

孤儿与成环节点追加末尾而非丢弃，保证序是全序——与 `buildNarrativeOrder` 处理无卷章节同一原则。

## 五个阶段

1. 模型迁移
2. 会话化 + 数据源统一。顺带修掉创作页徽章与世界观页两处直接读 fixture 的 selector——不修的话新建时间点在那两处看不见，是会真咬人的 bug
3. 时间轴页（此前「时间轴」按钮点了毫无反应）。列表按摊平数组 + 缩进渲染，不用递归组件：筛选就是过滤、折叠就是切片，递归组件两者都要重写
4. 拖拽
5. 规模管理与收尾

## 实现中撞到的真问题

- **空文件夹被筛掉**。最初「文件夹有存活子项才保留」，导致空文件夹消失，正好违反「可建空文件夹」这条验收。改为无筛选时一律保留。
- **`hits()` 空查询恒为真**，导致「无引用」筛选下所有文件夹都留着。
- **`timeNodeId` 漏进 `useMemo` 依赖数组**，选中文件夹后右侧详情不更新。测试逮到的，浏览器里先点的是时间点没发现。

## 拖拽的落点语义

扁平列表里「两行之间」在树上是歧义的（可能是这行之后、这行的第一个子项、或这行父级之后）。不猜，只给两个明确落点：**落在某行之前**（成为其同级）与**落在文件夹上**（进入其中）。二者合起来可达树上任意位置。把文件夹拖进自己子树会被拒绝——那会让整棵子树脱离根节点、从顺序里消失。

## 工具坑（已写进 spec）

1. 浏览器工具的 `drag` 发的是合成鼠标事件，Chromium 要 `Input.dispatchDragEvent` 才触发 HTML5 拖放，所以拖了没反应是工具限制不是实现问题。改用真实 `DragEvent` + `DataTransfer` 即通。
2. 三个拖拽事件同一 tick 派发会失败：`dragstart` 的 state 还没重渲染，`dragover` 闭包里 `dragging` 仍是 `null`。加 flush 即可。真实拖拽跨多帧，不是产品缺陷。

## 界面反馈与一次撤回

作者指出详情面板问题，三条都改了：节点编号带线名（`主线 · 2` / `北衙旧案 · 2`，两条线各自从 1 编号，只写数字会撞车）、节点正文一并显示、设定变化加 diff。diff 的「前一版」是投影到**前一个时刻**算出来的，不是取初始描述——所以存在区间从此刻开始的卡显示「新增」而非谎称有过去。原文案写的是「此前尚未出现」，作者指出太绕，改掉。

布局也返工：时间轴左栏原本 `1fr` 吃掉全部富余（照抄大纲页，但大纲中栏是横向节点链**需要**宽度，时间点列表是短标签撑开就散），改成 320px 定宽 + 整体居中限宽。

**横向滚动条做了又删。**发现计划页三栏最小 1040px 而容器是 `overflow-hidden`，窗口 1037px 时右侧详情 3px 既看不见也够不着。改可滚后作者要求滚动条常驻，但该 WebView 强制叠加式滚动条——`::-webkit-scrollbar` 规则生效却不占布局，运行时注入带前缀的原始规则同样无效。于是自己画了一条，作者看过后觉得丑，删除。**保留了底下 `overflow-hidden` → `overflow-x-auto` 的修复**，那才是真问题。

## 遗留

- `.trellis/spec/` 仍有 10 份占位，按约定不作为待办。
- `Concept.snapshots` / `Relation.snapshots` 中指向已删时间点的键不做物理清理：键永远查不到，`project()` 按合同忽略，设定卡可编辑时（P4）随之清理。
- 下一步：P3 时序图 或 P4 关系卡。


### Git Commits

| Hash | Message |
|------|---------|
| `2a11983` | (see git log) |
| `d87129f` | (see git log) |
| `f906b6d` | (see git log) |
| `c7f6c47` | (see git log) |
| `dff02de` | (see git log) |
| `89b8f8a` | (see git log) |
| `c58efe5` | (see git log) |
| `d6a6a84` | (see git log) |
| `e65b376` | (see git log) |
| `6d918ec` | (see git log) |
| `8c71d7b` | (see git log) |
| `5fe27f9` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 6: 时序图：叙述顺序对照故事时间

**Date**: 2026-08-18
**Task**: 时序图：叙述顺序对照故事时间
**Branch**: `main`

### Summary

两种横轴模式收敛成同一个结构——一棵树加一条展开边界，一列画出它自身与内部解析出的全部时刻。三档取代实心/空心二分，让「补间」这一没人标过的区段可见。

### Main Changes

## 时序图要回答的问题

大纲页答「我安排了什么」，时间轴页答「故事里有哪些时刻」。时序图答第三个：**我写的顺序和故事发生的顺序对得上吗**。横轴叙述、纵轴故事时间，顺叙是下楼梯，插叙让某列向上跳。

## 讨论中收敛的关键一步

初版 PRD 把「甲：一列一个点」和「乙：一个节点在章序上连成横向轨迹」当成模式 B 的两种画法在选。作者指出这是想拧了——**两者不是选择，是两个模式各自的天然形态**：模式 A 一列是一个计划节点（多锚→竖向多点），模式 B 一列是一个叙述位置（一一对应）。于是「乙」整个不需要存在，那个信息在节点详情、创作页反向提示和模式 A 的竖线里已经有了。

作者随后补了两处我漏掉的：

1. **一章内三个节拍时间不一致时，该列要显示多个点**。这推翻了我刚说的「模式 B 严格一一对应」。而且这正是该暴露的东西——第三章收起时的两个点就是「本章内有回忆」的信号，看到它才知道该展开。
2. **卷应该能折叠成一列**（哪怕没有标注）。这让模式 A / B 彻底对称：两者都是「一棵树 + 一条展开边界」，卷只是默认展开而已。

## 统一成一条规则

> 一列画出：它自身的标注，加上它内部一切内容解析出的故事时间，去重。

这一条同时管住了叶节点、多锚节点、折叠父节点、折叠的卷、节拍不一致的章。没有任何特例。

## 三档而非二分

初版是「显式实心 / 继承空心」。但 `currentStoryTime` 是五层，其中 `carried` 是最常见的一层（作者只标少数几处，全书靠它填满）。把 `carried` 和 `inherited` 混成一类，会把「这一段其实没人标过」这个最该看见的信息藏起来。改为三档：声明 / 继承 / 补间。

「补间」是作者定的词，比我写的那句「沿叙述顺序顺下来，这一段没人标过」准确且同量级。

## 展开取代下钻

初版说模式 A 支持下钻并共用面包屑。改为只展开：下钻会藏起兄弟节点，而看不见前后就判断不了有没有折返，恰好毁掉这个视图的用途。编辑用的下钻在节点树 pane 里已经有。

## 实现中发现的两处缺口

- **带子没有收起入口**。展开项让出了列，而 `▸` 挂在列标签上，于是展开得了收不回来——正好违反「卷可以折叠成一个点」。改成带子本身可点。
- **同一个卷折叠时在图底、展开后跳到图顶**。因为列标签在下、带子在上。两者都移到图上方后，展开只差一行。这条写进了 spec：**元素改变表现形式时，两种形式要留在屏幕同一区域**。

## 交付

`chronology.ts`（纯函数轴模型，25 个单测）+ `ChronologyWorkbench.tsx`（手写 SVG，18 个组件测试）。195 个测试通过。

浏览器逐点核对过模式 B 展开第三章后的十列：第一章入司夜 → 第二章名册被点 →（雨停 青绫抵司 / 未拆的信 三年前 / 南市火光 青绫抵司）→ 第四章青绫抵司 → 第五章补间 → 第六章南市火后 → 第七章补间 → 第八章结案前夜。

## 界面返工三轮

作者三次指出问题，都改了：卷跳位 / 图例文案 / 模式切换不醒目 / 字号太小；然后是 节点序→计划节点序、线选择改下拉、折叠符号 11px→15px 加深。

## 沉淀进 spec

手写 SVG 图表的两条约定：交互元素放 `foreignObject` 做成真按钮（`<text onClick>` 没有 role、拿不到可及名、辅助技术看不见）；带子与列标签都是 `foreignObject`，测试要靠 `data-testid` 区分而不是猜位置。

## 遗留

- `.trellis/spec/` 仍有 9 份占位。
- 下一步：P4 关系卡；另有新需求——独立的章节 picker 与时间轴 picker 模态框（带搜索、显示层级）。


### Git Commits

| Hash | Message |
|------|---------|
| `dfbc54e` | (see git log) |
| `fc49363` | (see git log) |
| `b3df30d` | (see git log) |
| `7ce34dc` | (see git log) |
| `7f0a1be` | (see git log) |
| `b87ea74` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 7: 时序图纵轴折叠，以及五轮界面收敛

**Date**: 2026-08-19
**Task**: 时序图纵轴折叠，以及五轮界面收敛
**Branch**: `main`

### Summary

纵轴按时间轴文件夹树折叠：一行是展开边界上的一项，折叠的文件夹吃掉内部所有时刻的标记，同一行多个标记合成一个点取最强档。默认边界按时间点数量自动决定，压力样本 240 个时刻收成个位数行。修了两个同类 bug：展开的文件夹保留表头（否则收不回去，与横轴同一个错犯第二次），以及两种模式各存一份纵轴折叠状态。随后作者连续五轮界面反馈都在这张图上：折叠三角换成全尺寸字符并收进 ui.tsx 的 Caret、全局小字 +2px；三角回调到 12px 并把 columnWidth 改为按中日韩字宽而非字符数；纵轴由右对齐改为左对齐缩进（右对齐让 paddingLeft 在屏幕上毫无效果）；去掉横轴持久选中态，两轴统一为跟随指针的行列十字准星（一份 state，不是两条 :hover——只有最上层元素拿得到 :hover）；每一列每一行成为通往对应页面的入口（计划节点→节点树、节拍/章→创作页并滚到位、时刻→时间轴页）。改成 JS 驱动同时补上了上一轮无法验证的缺口：hover 现在可测。251 个测试通过。

### Main Changes

- Detailed change bullets were not supplied; see the summary above.

### Git Commits

| Hash | Message |
|------|---------|
| `a487cbc` | (see git log) |
| `fc8ae61` | (see git log) |
| `7994a90` | (see git log) |
| `7029e61` | (see git log) |
| `6117f49` | (see git log) |
| `cff488e` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 8: 节点树保留全部层级，以及时间轴拖放的四轮排查

**Date**: 2026-08-20
**Task**: 节点树保留全部层级，以及时间轴拖放的四轮排查
**Branch**: `main`

### Summary

无 Trellis 任务，作者选择直接改。先修上一轮自己开的例外：时序图横轴我让计划节点无论有无子节点都跳转，理由是「父节点也是能打开的节点」——跑题了，图上带三角的就是折叠项，点标题必须和点三角同义。改成统一规则：能展开的就展开，不能展开的才是地点。节点树改为下钻后保留全部祖先层（原本只留紧邻的一层，从 1.1.1 看不出是从 1 进来的），同时把参考卡片精简到编号+标题+返回键，288px 降到 170px——加更多上下文只有在每份上下文同时变便宜时才是改进。然后是时间轴拖放的连环排查：(1) 空文件夹在屏幕上没有内部，下方 8px 属于下一行，新建文件夹又恰在根层末尾，落偏四像素就掉到根层——给空文件夹加了虚线坑作为真实落点，命中带 31px→63px；(2) 更大的一半：时刻行根本没有 onDragOver，行与行之间只露出约 6px，其余全是死区，松手就弹回——整行变成落点、按中线分上下；(3) 虚影带进五行邻居——改为交出该行的游离副本给 setDragImage；(4) 落点后高亮错行：我第一次把 :hover 换成 onMouseEnter 并称高亮会跟着行走，这不可能有用，两者都在浏览器重同步的下游，我换的是读取错误答案的 API 而非拒绝答案；真正修法是只采纳坐标与已记录值不同的 mousemove，重同步因同坐标被丢弃。排查方法也记了：打印列表每个子元素的边界与「是否接受落点」，读代码找不到的东西一次就看出来；jsdom 没有 DragEvent，clientY 传不进来，所以 rowHalf 抽成纯函数单测。266 个测试通过。

### Main Changes

- Detailed change bullets were not supplied; see the summary above.

### Git Commits

| Hash | Message |
|------|---------|
| `586584d` | (see git log) |
| `d94e479` | (see git log) |
| `3bf58c7` | (see git log) |
| `8df0383` | (see git log) |
| `75d0171` | (see git log) |
| `13d5e51` | (see git log) |
| `19b4543` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 9: 关系卡与时态注入合同：四波实现，四道证伪门

**Date**: 2026-08-24
**Task**: 关系卡与时态注入合同：四波实现，四道证伪门
**Branch**: `relation-cards-injection`

### Summary

以协调者身份跑完 08-15-relation-cards-injection。开局先对着代码而不是 checkbox 重估进度：planning 基线之后已有四个提交落地，但 31 个框一个没勾，且第 4 段那个「此刻」底座推导好了却全仓库无人消费（两处硬编码 nowId={null}），连带一条测试因为错误的原因通过——它只断言按钮变灰，在 nowId 恒为 null 时同样成立，接对之后还会继续通过。四波子 worktree（claude 实现 / pi 评审）：W1 接通此刻 + 多选时点 picker，W2 补投影结果行、游标可拖、两个时点查询、时间轴与节点树的 ⟳此刻、计划节点 picker（TreePicker 第四处复用），W3 纯函数层 buildContextList / projectCard（08-21 的对外接口，形状不能走样），W4 五区 UI + 稀疏覆盖。四道门都要求动手证伪而非读代码：把 nowId 改回 null / 把 cardsAppearingAt 改成负向变体 / 往 buildContextList 插一个 Date.now / 把稀疏覆盖换成整份快照——四次目标测试都如期变红。测试 303 → 432。后端按作者决定整体推迟给 backend-backfill，相关章节保留但降级标注，不删。收尾把三件事沉淀进 spec：两处折叠前沿必须同步改、派生值不复制（此刻只读 + 各页三态查看时间）、以及两条禁令（投影语义只有一份、送出措辞只有一处）。浏览器回归两条 fixture 都跑了，压力档 240 个时刻折成 7 个刻度不溢出，且补上了两条 jsdom 覆盖不到的路径。

### Main Changes

- Detailed change bullets were not supplied; see the summary above.

### Git Commits

| Hash | Message |
|------|---------|
| `534baa7` | (see git log) |
| `5bf5adc` | (see git log) |
| `fdb8d72` | (see git log) |
| `09f2e40` | (see git log) |
| `3ac2e0b` | (see git log) |
| `0f97d49` | (see git log) |
| `2346fc2` | (see git log) |
| `f31b74d` | (see git log) |
| `e20fa89` | (see git log) |
| `23e0912` | (see git log) |
| `0389a0c` | (see git log) |
| `f34da7a` | (see git log) |
| `7d0d7bf` | (see git log) |
| `e94b377` | (see git log) |
| `6bc47ed` | (see git log) |
| `937f347` | (see git log) |
| `09c8ee3` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 10: 给已实现的前端功能补 Python 后端（四波）

**Date**: 2026-08-25
**Task**: 给已实现的前端功能补 Python 后端（四波）
**Branch**: `backend-backfill`

### Summary

backend/ 骨架与 .navelstar 包、四波写入接口、两次追平 main；后端 120 测试 / 前端 502 测试 / verify 四步全绿

### Main Changes

## 做了什么

给 `frontend/` 里已经实现的功能补上 Python 后端。四波，137 个提交，后端 120 测试 / 前端 502 测试 / `npm run verify` 四步全绿。

| 波 | 内容 | 评审轮次 |
| --- | --- | --- |
| 1 | `backend/` 骨架、`.navelstar` 包与 SQLite 存储、迁移、`GET /work`、前端从 fixture 切到 API | 退回返修 1 次 + 一次补评审 |
| 2 | 正文与节拍 / 故事计划 / 时间轴 三条并行写入 | 4 / 5 / 3 轮 |
| 3 | 追平 `main`（`relation-cards-injection` 先合） | 1 轮 + 一次因派错树的返工 |
| 4 | 资料 CRUD、三个种子入口、fixture 退出运行路径 | 4 轮 |

## 判断与取舍

**能力清单分四档，"假界面"明确不补。** 盘完 `frontend/src` 全部 37 文件 13761 行：有真实写入的 15 条、只读 4 条、**假界面 9 条**（按钮无 `onClick` 或直读写死数组）、纯 UI 与派生 9 条。假界面不补后端——界面本身没实现，补后端等于凭空造 API。`currentStoryTime`、节点编号、`wordCount`、`packageName` 全部判为派生、不入库。

**派生字段不入库这条差点被绕过两次。** `wordCount` 一旦存下来就有两个真相；`packageName` 存进包里，改名后立刻自相矛盾。

**契约写在文档里，编译器看不见。** 这是我犯了两次的同一个规划漏洞：波 1 漏了 `GET /work` 的响应模型（拿到 `additionalProperties: true` 的空壳），波 2 把响应形状写死进 `write-api-contract.md` 却又没要求把它**声明**出来。两次都专门开了补丁线。

**用户推翻了一条写死的范围要求。** 正文保存冲突保护（`08-14` PRD:80）被判为过度设计，取消。两标签同写会静默覆盖，是已知并接受的代价；`08-14` 的 PRD 已由 CONTROL 同步回写，两份文档不留矛盾。

## 评审循环真正抓到的东西

三条线的评审都做**变异测试**，而最狠的几条都不是"缺覆盖"，是**测试在撒谎**：

- 时间轴一条守卫测试通过，不是因为契约成立，而是因为 `extra=forbid` 先把 payload 拒了——评审把 PATCH 改成真能搬动节点来证明：65 条全绿而节点真搬走了。
- 正文线的并发测试 `assert not second.done()` 紧跟 `submit` 执行，第二个线程还没启动，所以**有锁没锁都恒真**。
- 波 1 的 6 个测试全绿，是因为种子是**一部空书**——契约测试里那句 `all(...)` 对空列表恒真。
- 波 4 中途出现**倒退**：层级断言被换成别的断言，于是"把 240 个点全拍平成根节点"照样全绿。**计数挡不住拍平。**

这类"绿得毫无意义"的测试，只有靠**回退实现看它红不红**才能发现。所以每份任务书都写死了"每条测试都要能证伪"。

## 一个共享 spec 的洞

`database-guidelines.md:42` 定的重排做法漏了两件事：事务必须在**读兄弟列表之前**开始（Python 的 `with conn:` 不在进入时 BEGIN，BEGIN 推迟到第一条 DML），以及翻负的 WHERE 必须**精确等于**要重编号的那组 id。照 spec 写就会有：2+2 线程跑完 13 个根节点里 6 个 position 是负的，外加 86 个未捕获的 `IntegrityError`。

三条线都中招。发现方（计划树）拿出实测证据后，spec 由**时间轴线**改写成"逐 id 停放"为唯一写法——因为它证明了整组翻负表达不了 relocate/dissolve 同时动两个父分组的情形。

同款教训还有一条：`BEGIN IMMEDIATE` 容易**只改一处**。正文线 `reorder` 改了、`create`/`update` 忘了，**两个并发请求就击穿了服务端校验**（PRD 自己写的两标签页场景，40 轮 19 轮落库出现重叠）。

## 跨树协作

`relation-cards-injection` 先合 `main`，本树独自吃冲突：48 个提交、它侧 +1716/−240，`git` 只在 5 个文件报了 7 个 hunk。它写的**不变式清单**是关键——其中三条的测试只在光标移动时才红、报错只指症状不指原因，**`verify` 全绿不代表合对了**。11 条经独立核验全部保住。

第四处碰撞是语义的、清单没列到：fixture 里那批 `wordCount`（c1=2840 而 `text` 只有一句话）**一直是假的**，rci 的字数预算演示建在这批虚构数字上，而后端契约要求它派生。保住派生、让预算测试传显式小预算，覆盖一条没丢。

## 我踩的坑（都已写进 implement.md）

- 拿 `reply --body "probe"` 去试哪些问题没答——`reply` 是一次性的，四条真问题被记成了 "probe" 的答复
- 派完 worker 就结束回合，让阻塞在 `ask` 上的 worker 空转
- `--wait` 的 `--types` 漏了 `question`
- worker 的 dispatch 一旦 settle 就既发不出 `worker_done` 也用不了 `ask`——发生四次，最久白等近一小时，改成定期读屏
- 对 CONTROL 的 Run 执行 `run-use`，把它的协调者绑定顶掉了
- 合并评审的 worktree 基于主干、不含合并提交，评审的两条结论全错——**识破信号是测试数对不上**（实现方 482、评审 328）
- 在 shell 字符串里用反引号，分支名被当成命令替换执行掉

## 留下的欠账（都带触发条件）

- `text_ref` 的章与节拍 id 无外键——**谁加"删除章/删除节拍"接口，必须在同一个 PR 里先补**
- `PATCH /beats/{id}` 传 `null` 写穿 NOT NULL 变 500——正文线既有洞，**下次碰 `manuscript.py` 的人顺手修**
- **空包白屏**——七个 fixture 年代写死的初始选中 id，本波第一次让它可达。已写成可直接派工的 `empty-package-blocks-ui.md`，用户已并进 rci 下一轮
- design 3.4 的**阶段 1（正文/节拍/计划/时间轴逐片接写入）尚未排期**——本树只做了读的切换加资料这一片的写


### Git Commits

| Hash | Message |
|------|---------|
| `dbb0604` | (see git log) |

### Testing

- Validation was not recorded for this session.

### Status

[OK] **Completed**

### Next Steps

- None - task complete

## 2026-08-27 · 08-25 cards-into-the-package 收口

- 收 citp-fe-cards（5085b3a），整棵树三块全部落地：卡片进包 / 空包白屏 / 作者第三轮 12 条。
- 前端 559 → 615，后端 125，verify 四步绿。
- 浏览器抽验：样例包新建设定 → 后端 revision 0→1、概念 5→6，UI→队列→sqlite 通；空包不再白屏。
- 教训（待写进 spec）：后端线三轮返工，根因是把「测试红了」当成「测试守住了」。两次实证——两处级联红的是同一句断言；一次纯重构全绿却永久抹掉两张卡的存在区间。

## 2026-08-28 · 第四轮 review · 判断错的地方

八件事收完（631 tests）。记的是判断错的，不是做了什么。

- **我的成败校验没有能力报失败。** `grep -o '"ok":[a-z]*'` 对 `"ok": false` 匹配空串，
  五次失败的 orca 调用全被我读成成功，implementer 空等近一小时。
  同一形状还咬到两处：`grep` 之外，我验「0 条不渲染」时在一次同步执行里连点三个节点，
  React 没重渲染，三个节点都报「· 4」——**探针不管点哪个都给同一答案**。
  以及等待条件写成「HEAD 变了」，结果它 merge 一下就返回了。
  三次都是「检查对被检查的条件不敏感」→ `can-this-check-fail.md`。
- **我把「报完」当成了「交付」。** 反复停在总结上；CONTROL 指出总结是回合的自然终点，
  改成「先做下一个动作，再写总结」之后才稳。
- **上层指令不准，不等于授权照做。** `conflict` 全局改名会误伤创作页一个有功能的推导；
  `▸` 被归成「没坏」，而 `ui.tsx` 两轮前就判过它坏。两次都是查过之后才发现指令下宽了。
- **外观的判据是眼睛，不是测试。** Caret 改 SVG 第一版墨掉 44%，641 条测试全绿。
  比对接住了，`ui.tsx` 那段老注释两轮前就预言了它。
- **两次需求撤回都不是白做**：⑤ 是查出「章号不是字段」导致作者改主意；
  ⑩ 是做出来在真实结构上一直响才知道前提错。规格判断不了噪音。

**收口**：合入 `main` = `393fe00`（79 提交，72 文件 +9393/-351）。
`08-25-cards-into-the-package` 归档于 `archive/2026-08/`。
本轮 spec 沉淀五条，见 `.trellis/spec/guides/index.md`。

最后一条也是判断错的：**我撞了 `Connection lost mid-response` 之后停在输入框等人，没有重试。**
这和前面那些是同一形状——「没有信号」被我当成了「等待中」，而它其实是「断了」。
沉默同时意味着还在做和没听见，对我自己也成立。

---

## 08-28 · `wire-the-writes` · 把写入接到后端

只记判断错的地方。做了什么 git log 里都有。

**一整天的主题只有一个：我反复用了对任何输入都给同一个答案的检查。** 不是一次，是六次，
每次形状都不同，所以每次都得重新认出来：

- `check --wait` 带了 `--from`，`ok:false` 却以 exit 0 结束。我核了退出码，没核 `ok`。
  三个 worker 有一段时间没人看着。
- 核前导时拿 `wtw-fe-w1-write-routes` 当关键词，报「不含」。那个串只在 `--display-name` 里，
  从来没进过 spec 正文——**失败的是检查本身，不是被检查的东西**。
- 扫复审报告时数「目录里含 review 的文件个数」，数到 1 就以为交了。那 1 个是 base 里原有的。
- 判 worker 越界时看 `git diff 特性分支..HEAD`，显示删了 1500 行。方向反了：它们的分支落后，
  我后来提交的文档在它们那儿不存在，于是显示成删除。**看它们自己那一个提交才是真相。**
- 核 `planNodes` 是否翻成 live，用 `grep -A 12`，窗口越界读到了下一个槽的 `live: false`。
- 数 `failureMode: "keep"` 得 2，以为波 3 偷加了一处。特性分支上本来就是 2。
  **先查基线，再下结论。**

**最贵的一次是我把工具判成没用的。** `orca terminal read` 我调了三次都返回「0 字」，
于是断言这个探针失效、写进 `implement.md`、并据此向 CONTROL 报了「Pi 全线故障、波及所有树」。
真相是内容在 `result.terminal.tail` 里，我一直在 `result` 顶层找 `text`/`content`/`output`。
屏幕上原样印着 `Codex error: The usage limit has been reached` 和 `Codex S ████████ 100%`——
**是配额打满，不是故障，别的树的 Pi 正在干活。**

一条建立在自己解析 bug 上的规矩，比没有规矩更坏：它会让后来的人也不去读那块屏幕。

后来这条改对之后立刻三次救场：波 3 撞同一个 usage limit（屏幕同时给出原因**和**「已自动继续」）；
波 3 评审看着像卡住（计时器 32 分钟只走 2 秒），多读几行就看见它在跑 M3a 变异。
**取 2 行看到的是动画，取 12 行看到的是工作**——探针的参数也是探针的一部分。

**报告不等于停下，我失守两次。** 第二次是在我刚把这条写进自己的 `implement.md` 之后。
所以补的不是又一条提醒，是一个自查动作：`terminal read` 自己的 handle，看状态栏有没有 `N shell`。
规矩靠记性守不住，靠动作才守得住。

**`orchestration send` 不唤醒对方**，我用它发 blocker，CONTROL 一直没看见。坑表里写着，
我照样踩了——**读过和用上之间还隔着一次**。

**技术上最值钱的发现不是我做的，是 worker 做的**：链的回滚会 restore 每一个已注册的槽，
而为后续波次预留、还没接线的槽，已确认值永远停在载入那一刻——于是任意一次无关写入失败，
会把作者在计划树/时间轴上的改动整片打回载入态。**637 条测试全绿，没有一条抓得到。**
它是写探针发现的，不是看测试。修法也比「加个布尔字段」好：`live:false` 返回的 `ReservedSlot`
根本没有 `write`/`patch`/`commit`，下一波想用就必须先翻成 live——**编译期强制，不是文档里的提醒。**

**评审没有一轮是白走的。** `write-routes` 第一轮抓出实现方自认「15 种变异全红」之后仍漏的
两类漂移；`write-queue` 第二轮抓出修 F2 引入的 F3；第三轮确认 F3 的修法把「按钮存在」
和「锚点存在」对齐成读同一个值。**能想到的变异全试过，和变异集合本身有盲区，是两回事。**

我合过一次未经评审的前端代码（波 1 的两条 FE 线我只派了 BE 的评审）。后来补派，
两条都判返修，各 2 个缺口。**漏掉的那道门，正好是会拦住东西的那道。**

**收尾那天又踩了三次同一个形状，其中一次差点改错东西。**

合入波 4 后完整套件 39 红，全是 `Test timed out in 5000ms`、没有一条断言错，而每个文件
单跑都全绿。我归因给「新增的三个测试文件太重」，开始设计三条修法，准备提议抬高
`testTimeout`。**真因是机器负载 46**——十几个 agent 同时在跑。我一整天没量过一次负载。

差一点就把一次环境问题固化成永久的约束放松，而那正是 `can-this-check-fail` 说的
**把检查调松到永远不会红**。

更糟的是我用来「佐证」的那两次跑：`--no-file-parallelism` 和 `--testTimeout=20000`
**都没执行过**——macOS 上没有 `timeout` 命令，命令 127 退出，我把空输出读成了「跑不完」。
**前几次是我用了不敏感的检查，这次是我把从未执行的命令当成了执行结果。**
判据一直在手边：打印 exit code。我加上 `echo "exit=$?"` 才抓到。

第三次更细：真跑完 verify 那条后台任务被标成 failed，只因为我最后一句
`grep -c "FAIL"` 匹配到 0 行、退出码 1。**看着像失败其实是全绿。**

负载降到 22 后重跑：**23 文件 / 751 条全绿，exit=0**。同一份代码。

**端到端实证**（这棵树的目标句值得用真包验一次，不只看测试绿）：三片各写一笔 →
杀掉后端进程 → 重启 → 重新读取，三笔全在，revision=3。「刷新不再全丢」成立。

---

## 09-02 · `two-roots-integration` · wtw 收尾 · 判断错的地方

只记判断错的地方。做了什么合并报告里有。

**这一轮被点名「最可能翻出真问题」的那一条，什么问题都没有；翻出问题的是没人点名的那一条。**

断电测试是派工单里加粗写的重点——写入链是这棵树的主题，写到一半后端没了屏幕说什么话，
从来没人验过。三片各做一次，措辞和它承诺的状态**全部对得上**：keep 说「你写的字还在」
时字确实还在，rollback 说「刚才的改动已经还原」时乐观插入确实撤掉了。一个缺口都没有。

真问题在「浏览器回归三个包各走一遍」里——那条清单读起来像例行公事。
**而我差一点就把它当例行公事交了。**

我起了三个包，逐个面板点过去，拿到「三个包全走通、0 条控制台错误、无崩溃」。
这份结果是真的，但它只走了**读**。这棵树的主题是**写**。加上写之后，空包立刻炸：
故事计划在一个零故事线的包里照样渲染根层和「在第 1 个位置插入节点」，
`lineId` 兜底成 `""`，POST 回来 `404 no such story line`。

**回归的形状我选错了。** 一棵刚把本地改动接成真请求的树，回归必须是「每一片写一笔」，
不是「每一页看一眼」。看一眼在样例包上永远绿——因为样例包里 UI 指着的东西**碰巧都存在**。
空包才是判别性夹具，而它在清单里排第三，长得最像凑数的那个。

**同一个坑的第二半：症状分不出人头。** 空包上点「+新建章」也是什么都没发生，
我先记成了第二个失败。它根本没有 `onClick`，`1427d33` 起就是个没接线的桩，`main` 上一样。
**「静默的空操作」和「悄悄失败的写入」在屏幕上是同一个样子**，只有去读源码才分得开。
在一棵装着两条特性根的集成树上，「这是谁的账」从症状读不出来——这次三笔全不是合并引入的,
但我是核过 `d035e74` 才敢这么说的,不是看出来的。

**再往前，三次「检查本身失败了」，形状和上一节记的是同一族，但我又没认出来：**

- 核 `wire-the-writes` 有没有被 worktree 占用，我用 `git worktree list --porcelain | grep -B2`。
  空结果。我据此判定没有任何 worktree 检出它，并开始设计 `update-ref` 的写法——
  那会让那棵树的 HEAD 和它的文件当场脱钩。裸 `git worktree list` 一眼就看得见它。
  porcelain 里 `branch` 不在 `worktree` 后两行,`-B2` 这个窗口是我猜的。
  **我猜了检查的参数，然后把空结果当成了关于仓库的事实。**
- 报 vitest 数字时，`PASS (1043) FAIL (0)` 是 rtk 压过的，文件数在压缩里没了，我没察觉。
  **经过一层我没写的过滤器之后，我报的是过滤器的摘要，不是那次运行的输出。**
- 派工单让我去 `/api/openapi.json` 核路由，404。我先怀疑后端。`/api` 是 vite 代理的前缀，
  代理会把它剥掉，后端上就是 `/openapi.json`。**派工单写的是前端视角的路径，
  我拿它当了关于服务端的断言**，而读一眼代理配置只要三十秒。

**一次真正该早点做的检查：验密钥打码时我 PUT 了设置接口，它写的是
`~/.config/navelstar/settings.json`——作者的全局配置，不在包里。**
这个应用的其他一切都写在包里，我照这个惯例推了设置也是，没核。
事后靠文件的 birth time 证明是我自己新建的、没覆盖任何东西，然后删掉复原。
结果是安全的，但**让它安全的那次检查是在冒完风险之后跑的**。
要写的测试，先弄清它往哪里写。

**欠账（带触发条件）**：空包上计划树那个 404 我没修——派工单是收尾不是改代码，
且根因在 `main` 上就有（`work.lines[0]?.id ?? null` → `""`）。
`POST /story-lines` 端点是现成的，UI 没有入口。
触发条件：任何人第一次拿空包当起点写故事计划，第一下就撞上。
