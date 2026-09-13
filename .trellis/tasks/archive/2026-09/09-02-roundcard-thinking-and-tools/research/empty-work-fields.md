# `/work` 中五个永远为空的字段：拍板备忘

## 结论先行

`GET /work` 返回的 `revisions`、`context`、`candidates`、`analysis`、`thread` 是
`backend/storage.py:683-698` 的未拥有字段：后端没有为它们建表，也没有从作品包读取真实内容，
每次聚合只返回五个空数组（`backend/storage.py:693-697`）。这不是五个后端功能的空结果，
而是五个尚未落地的界面/数据接口。

前端的当前运行路径又包了一层临时展示：`frontend/src/session.tsx:686-694` 的
`withMockedPanels` 把 `sampleWork` 中的五组种子数据覆盖回加载结果。因此，打开现有样本包时，
部分面板看得到的是 fixture，不是 `/work` 的真实数据；打开没有这些种子的普通包时，它们才显示为空。
`frontend/src/session.tsx:654-671` 明确记载了这一点。

有一个容易混淆的例外：`Work.thread` 不是后端真正的协作 thread。真正的协作记录在独立的
`collab.sqlite3` 中，由 `backend/collab.py:35-52` 的 `thread`、`round`、
`context_snapshot`、`tool_call` 表承载，并由 `backend/app.py:652-674` 的
`GET /agent/threads` 与 `GET /agent/threads/{thread_id}` 提供。两个名字相同，但不是同一份数据。

## 1. `revisions`

### 1.1 它本来是什么

能核到的设计出处是章级修订历史，而不是当前 `/work` 聚合的一个已实现区段：

- `.trellis/tasks/archive/2026-09/08-25-history-versions/prd.md:7-10` 把目标定义为按编辑时间保存整部作品的历史版本，
  并明确「手动存、按事件自动存、可切换、可还原」；
- 同一文件 `:13-23` 具体规定历史版本包含正文、计划节点、时间节点、设定、资料，以及还原和保留策略；
- 同一文件 `:46` 明确排除章级 `revisions` 的真实实现：它是“正文自身的历史”，与本 child 的全局历史版本
  是两个粒度。

因此，`revisions` 本来是写作页的**章级修订列表**，其字段形状目前仍只是前端原型类型
`Revision`（`frontend/src/types.ts:281-287`），不是 `08-25-history-versions` 正在实现的全局历史版本列表。
全局历史的接口与 `revisions` 不能直接合并，否则会把“整部作品快照”和“某一章正文自身的修订”混成一个概念。

### 1.2 今天谁在读它

真实运行路径中只有写作页的假修订面板读取它：

- `frontend/src/variants/VariantAWrite.tsx:2436-2465`：遍历 `session.planWork.revisions`，渲染每条修订的
  `summary`、`at`、`source`、`bookmark`，并显示“查看差异”“恢复这一版”两个没有接行为的按钮。

上游临时供给在：

- `frontend/src/session.tsx:686-694`：将 `sampleWork.revisions` 放入 session 的 `planWork`；这是数据覆盖，
  不是一个独立面板的渲染读取点。

`frontend/src/types.ts:281-287` 是类型定义，不单独算读取点；`frontend/src/fixture.ts:372-383` 是种子定义，
  也不是从真实包读取。

### 1.3 它今天挡住了谁

没有证据表明 `Work.revisions` 这个名字挡住了另一个实现。需要避免的混淆是：全局历史任务已经把
`revisions` 解释为章级正文历史并列为 out of scope（`.trellis/tasks/archive/2026-09/08-25-history-versions/prd.md:41-46`），
而真实全局历史由单独的 history 路由/模型承载。当前更像是**原型字段占位**，不是两个运行时功能争用同一个存储字段。

### 1.4 删掉的代价

- 后端合同会立刻红：`backend/tests/test_contract.py:323-327` 对 `Work` schema 的属性集合做精确相等断言，
  删除 `revisions` 会使该集合不相等；同一个 `Work` response 的字段也由
  `backend/response_models.py:355-371` 声明。
- 前端生成 schema 目前明确包含 `revisions`：`frontend/src/api/schema.ts:2033-2045` 中的
  `Work` 属性包含 `revisions: Revision[]`。若从后端 DTO 删除它，必须重新生成 schema；否则
  `frontend/src/api/contract.ts:37-62` 的 transport/domain 形状检查会漂移。若连前端类型、组件和 fixture 一起删，
  则还会牵动 `frontend/src/types.ts:376`、`frontend/src/session.tsx:689` 与
  `VariantAWrite.tsx:2436`。
- `contracts/` 没有提到 `revisions`。`contracts/context-list-golden.json:631-635` 的五个空数组只是
  context-list golden 的输入/输出尾部，不是 `revisions` 的专门合同。

### 1.5 填上的代价

最少是一个**章级正文修订闭环**：为章正文修订建立持久化记录（至少覆盖修订身份、时间、来源、摘要、书签等
当前原型字段），增加章级修订列表/详情或差异/恢复所需的后端读写路由，并把写作页的静态按钮接到真实写入和读取。
还要把每次成功的章正文写入接到修订记录。量级是一个独立 feature，不是给 `/work` 多填一个数组。

### 1.6 建议

**留着不动。** 它给章级修订未来留下了稳定的形状，删除只会让原型面板变成空白，不能使章级修订更接近完成。

## 2. `context`

### 2.1 它本来是什么

最早能核到的 `/work` 设计出处是：

- `.trellis/tasks/archive/2026-08/08-23-backend-backfill/design.md:88`：把
  `revisions / context / candidates / analysis / thread` 作为五个对应假界面的 `Work` 字段，明确本树不动；
- 同一文件 `:90-100` 进一步拍板五者在 DTO 中保留字段、后端返回空数组、不建表，前端暂时从种子供给；
- 对 `context` 的本来语义，当前类型仍写成旧原型的扁平“正在参考”清单：
  `frontend/src/types.ts:289-301`；但该语义已经被新的 `contextList.ts` 取代，类型文件自己在
  `frontend/src/types.ts:290-293` 注明它是 prototype 类型。

因此这里的 `context` 不是今天实际送给 agent 的上下文清单。今天实际的上下文由
`contextList.ts` 及 session 中的 `ContextEntry/ContextList` 机制负责；旧 `Work.context` 只是兼容遗留字段。

### 2.2 今天谁在读它

**没有界面渲染层读取 `work.context` 的值。** 全仓代码中可核到的相关点是：

- `frontend/src/session.tsx:680-684`：注释明确说旧 `work.context` 已被 `contextList.ts` 取代，只有
  `model.ts` 的 `contextTone` 仍让类型编译通过；这不是运行时把列表读出来渲染。
- `frontend/src/session.tsx:686-694`：`withMockedPanels` 把 `sampleWork.context` 复制进 session，
  这是临时数据覆盖，不是下游消费。
- `frontend/src/types.ts:295-301`：类型定义，不算读取；`frontend/src/fixture.ts:384-426` 是种子定义，
  不算真实包读取。
- `frontend/src/fixture.ts:583-585`：`kindLabel` 通过 `Work["context"]` 取类型中的 kind 联合，
  不是读取 `work.context` 数组中的运行时值。

容易误报的地方是 `frontend/src/contextList.ts` 和 `frontend/src/agent/rounds.ts` 中的 context：它们处理的是
新的上下文清单或协作轮次的 `contextText`，不是旧的 `Work.context` 数组。

### 2.3 它今天挡住了谁

旧名字本身没有挡住真实上下文功能。真实“正在参考”已经有自己的 `ContextEntry`、构建和渲染路径；
`Work.context` 只是旧扁平原型的残留。把真实上下文继续叫 `context` 并不会要求它复用这个空数组，
因为真实路径已经不从 `Work.context` 取数据。

### 2.4 删掉的代价

- 后端合同：`backend/tests/test_contract.py:323-327` 的 `Work` 属性集合会因缺少 `context` 而红；
  DTO 声明在 `backend/response_models.py:355-371`。
- 前端生成 schema：`frontend/src/api/schema.ts:2036-2044` 仍把 `context` 声明为
  `ContextItem[]`。删除后必须同步重新生成，否则 `WorkDto` 与 `Work` 的精确类型关系会漂移；
  `frontend/src/api/contract.ts:37-62` 是对应的类型钉。
- 源码层还要处理 `frontend/src/types.ts:291-293` 的遗留注释、`frontend/src/fixture.ts:583-585` 的
  类型索引，以及 `frontend/src/session.tsx:680-684` 的兼容注释/路径。
- `contracts/` 没有专门合同声明 `Work.context`。`contracts/context-list-golden.json:631-635` 的
  `context` 是 golden 数据中的空数组，不是 `/work` schema 合同。

### 2.5 填上的代价

如果要把**旧字段**填实，至少要先决定它是否替代已经存在的 `contextList.ts` 新模型；否则会出现两个上下文真相。
若选择填旧字段，量级至少包括上下文条目/覆盖/手动添加的持久化表（当前新模型已有
`frontend/src/types.ts:303-334` 的 `ContextOverride` / `ContextAddition` 形状）、读取/写入接口，以及重建
右侧上下文面板和 agent 开场清单的接线。若选择正确的现行模型，则不是填 `Work.context`，而是继续完善
`contextList` 所属的另一条功能线。

### 2.6 建议

**留着不动，不填这个旧字段。** 它已经被新上下文清单取代；填它会制造两份上下文真相，删除又会牵动兼容类型和合同。

## 3. `candidates`

### 3.1 它本来是什么

最早能核到的设计出处仍是五个假面板的统一决定：

- `.trellis/tasks/archive/2026-08/08-23-backend-backfill/design.md:88`：`candidates` 属于对应假界面的
  五个 `Work` 字段，本树不为它建表；
- 同一文件 `:90-100`：五字段在 DTO 中保留、后端恒返回空数组，前端用 seed 暂时填充；
- 具体产品语义在 `.trellis/tasks/archive/2026-08/08-23-backend-backfill/prd.md:43`：它被列为
  “浮动协作卡、候选生成 / 再要一版 / 采纳”，当前写作页从 `work.candidates` 取写死的两版，
  但生成、再要一版和采纳都没有真实行为。

所以 `Work.candidates` 本来是写作页针对选中文本的**候选改写版本**，不是后端 agent 工具返回中的
消歧候选列表。后者只是同名的局部返回键，例如 `backend/agent_tools.py:228-233`，不能拿来证明
`GET /work` 的字段已经有真实实现。

### 3.2 今天谁在读它

真实运行路径有两类读取：

- `frontend/src/variants/VariantAWrite.tsx:769-771`：SelectionPrompt 根据 `session.candidateId` 从
  `session.planWork.candidates` 找当前候选，供选区提示卡使用。
- `frontend/src/variants/VariantAWrite.tsx:2617-2624`：`replaceSelection` 再次从同一数组找候选，
  将候选 `text` 写回正文选区。这是实际动作读取点，但候选内容仍来自 fixture。

临时供给是 `frontend/src/session.tsx:686-694`（`sampleWork.candidates`），类型定义是
`frontend/src/types.ts:336-340`，种子定义是 `frontend/src/fixture.ts:428-438`；后两者不算真实数据读取。

### 3.3 它今天挡住了谁

没有证据显示字段名 `candidates` 让另一个功能被迫改名。需要区分两个同名概念：

1. `Work.candidates`：原型 UI 的候选改写版本；
2. 各种 agent/tool 返回体中的 `candidates`：查找歧义时可继续选择的候选对象，例如
   `backend/agent_tools.py:228-233`。

它们不共享存储，也不共享 DTO。名字重合会增加阅读成本，但目前没有运行时命名冲突。

### 3.4 删掉的代价

- `backend/tests/test_contract.py:323-327` 的 `Work` 属性等值断言会因删除 `candidates` 而红；
  `backend/response_models.py:355-371` 仍声明 `list[CandidateVersion]`。
- `frontend/src/api/schema.ts:2038-2044` 声明 `candidates: CandidateVersion[]`，删除后需要重新生成
  schema，并同步处理 `frontend/src/api/contract.ts:37-62` 的 transport/domain 类型约束。
- 真实 UI 会坏：`VariantAWrite.tsx:769-771` 和 `:2617-2624` 都会失去候选来源；同时要删除/重做
  `session.tsx:691` 的 seed 覆盖和 `fixture.ts:428-438` 的原型数据。
- `contracts/` 没有 `Work.candidates` 的专门合同。`contracts/agent-tools.json:27` 的
  `read_context_list` 工具合同不是这个字段；`contracts/context-list-golden.json:633` 的空数组也不是候选改写合同。

### 3.5 填上的代价

至少要有候选生成与存储的闭环：保存候选版本及其与章节/选区/请求的关联，增加生成、重新生成、读取和采纳所需的
后端接口，再把 SelectionPrompt、采纳动作、错误/加载状态接到这些接口。量级是一个协作候选 feature，
不是一张表加一个字段；还需定义候选是否属于某轮协作以及过期规则。

### 3.6 建议

**留着不动。** 现有写作页确实在读它，删除只会拆掉原型；等候选闭环单独立项后再把 fixture 供给替换成真实数据。

## 4. `analysis`

### 4.1 它本来是什么

最早能核到的设计出处是五个假面板的统一决定：

- `.trellis/tasks/archive/2026-08/08-23-backend-backfill/design.md:88`：`analysis` 与其他四项一起被定义为
  对应假界面的 `Work` 字段，本树不动；
- 同一文件 `:90-100`：保留 DTO 字段、后端返回空数组、不建表、前端暂时从 seed 供给；
- 目前能核到的产品清单在 `.trellis/tasks/archive/2026-08/08-23-backend-backfill/prd.md:92-96`，
  将“分析”归入焦点协作、候选、分析、讨论脉络这一组未实现的切片 4–5，但没有找到比这个统一假面板定义更早、
  更具体的 `analysis` 数据设计。未找到独立的表结构或路由设计。

当前前端元素形状只是 `AnalysisPoint`：`frontend/src/types.ts:342-347`，包含标题、正文和证据。

### 4.2 今天谁在读它

**没有发现任何界面渲染层读取 `work.analysis` 的值。** 可核到的相关点是：

- `frontend/src/session.tsx:686-694`：将 `sampleWork.analysis` 复制进 session，是临时供给；
- `frontend/src/fixture.ts:440-452`：定义两条样本分析，是种子定义；
- `frontend/src/types.ts:342-347`：定义元素类型，不是读取；
- `frontend/src/fixture.ts:468-471`：样本 `thread` 中有一条 `kind: "analysis"` 的消息，
  这是 `ThreadEntry.kind` 的消息分类，不是读取 `work.analysis`。

全仓没有找到 `work.analysis`、`planWork.analysis` 或对该数组 `.map`/索引的消费点。

### 4.3 它今天挡住了谁

没有证据表明 `analysis` 这个名字挡住了其他功能。它只是未实现的分析面板占位；agent 回合中的 thinking、
工具调用或协作消息不使用 `Work.analysis` 作为存储来源。

### 4.4 删掉的代价

- `backend/tests/test_contract.py:323-327` 的 `Work` schema 精确键集会红；
  DTO 声明在 `backend/response_models.py:355-371`。
- `frontend/src/api/schema.ts:2042-2044` 声明 `analysis: AnalysisPoint[]`；删除后要重新生成 schema，
  并同步 `frontend/src/api/contract.ts:37-62` 的形状检查。
- `frontend/src/session.tsx:692`、`frontend/src/types.ts:379`、`frontend/src/fixture.ts:440-452` 会需要
  一并处理；目前没有真实渲染组件因此不会像 `candidates` 那样直接拆掉一个正在工作的动作，但会拆 DTO 和 seed 形状。
- `contracts/` 没有专门的 `analysis` 合同。

### 4.5 填上的代价

至少需要定义“分析点”的来源、归属对象与生命周期，建立分析结果存储（至少一张分析点表，若要保存证据与关联对象
还需关联表或引用字段），增加生成/读取/刷新路由，并新增前端分析面板及其加载、空态和失效处理。量级是一个
独立的协作分析 feature；目前没有足够设计依据把它拆成更小的确定数字。

### 4.6 建议

**留着不动。** 目前没有渲染消费者和设计闭环，先不填比凭空确定数据模型安全；等分析面板的产品语义拍板后再做。

## 5. `thread`

### 5.1 它本来是什么

`Work.thread` 的最早可核设计出处仍是五个假面板的统一决定：

- `.trellis/tasks/archive/2026-08/08-23-backend-backfill/design.md:88`：把它定义为假界面的 `Work` 字段，
  本树不动；
- 同一文件 `:90-100`：它与其他四项一样，后端 DTO 保留、恒为空、不建表、前端暂时从 seed 供给；
- `.trellis/tasks/archive/2026-08/08-23-backend-backfill/prd.md:45` 将它描述为写作页“协作脉络”的原型入口，
  当前曾直读 `work.thread`，但不做真实实现。

这里要把名字冲突说清楚：当前 `Work.thread` 是一个扁平的 `ThreadEntry[]` 原型面板，元素形状在
`frontend/src/types.ts:349-354`；真正的 agent 协作 thread 是另一套模型，使用独立数据库表
`backend/collab.py:35-52`，并由 `backend/app.py:652-674` 的 `/agent/threads` 路由读取。
后者的响应形状也完全不同，`AgentThread`/`AgentThreadSummary` 在 `backend/response_models.py:177-180`
及其后续定义中声明。它们不是同一个概念，也不是一个字段被两处复用。

### 5.2 今天谁在读它

原型 UI 的运行路径仍有一处读取：

- `frontend/src/variants/VariantAWrite.tsx:981-990`：协作侧栏的 `write-thread` section 使用
  `session.planWork.thread.length` 作为 badge，并把该 section 标为“协作”。这里读的是数组长度，
  不是独立协作数据库的 thread 内容。

临时供给是 `frontend/src/session.tsx:686-694` 的 `sampleWork.thread`；种子定义在
`frontend/src/fixture.ts:454-473`。真实协作历史则由 `frontend/src/agent/CollabHistory.tsx:136-240`
读取后端 `/agent/threads`，这不读取 `Work.thread`。

### 5.3 它今天挡住了谁

它没有挡住真实协作 thread 的实现：真实协作已经选择了 `threadId`/`AgentThread` 及
`collab.sqlite3.thread`，并且前端通过 agent 专用路由读取。真正的风险是**概念和命名容易混淆**：
`Work.thread` 的“协作脉络”原型数组与 agent thread 同名，但数据源、粒度、字段和路由都不同。
因此不能因为名字相同就把 `/work` 的空数组误认为协作功能已经有一个空后端。

### 5.4 删掉的代价

- `backend/tests/test_contract.py:323-327` 的 `Work` 属性等值断言会红；DTO 在
  `backend/response_models.py:355-371` 仍声明 `thread: list[ThreadEntry]`。
- `frontend/src/api/schema.ts:2042-2045` 声明 `thread: ThreadEntry[]`；删除后需要重新生成 schema，
  并同步 `frontend/src/api/contract.ts:37-62` 的 transport/domain 类型检查。
- 原型 badge 读取 `frontend/src/variants/VariantAWrite.tsx:985` 会失去来源，且要删除
  `frontend/src/session.tsx:693` 与 `frontend/src/fixture.ts:454-473` 的临时供给。
- 真实 `/agent/threads` 路由、`collab.sqlite3` 表和 agent 专用前端历史不会因为删掉 `Work.thread` 而直接消失，
  因为它们是另一套路径。
- `contracts/` 没有 `Work.thread` 合同；agent tool 合同和 context-list golden 也没有把它作为这个字段的专门合同。

### 5.5 填上的代价

如果要填的是旧 `Work.thread`，至少要重新定义它与已经存在的 agent thread 的边界，决定是否复制协作轮次、消息、
上下文和工具调用，随后建持久化关联/投影、增加 `/work` 侧读取路由，并重做写作页协作面板。若目标其实是
真实协作历史，则这项工作已经由 `collab.py` 和 `/agent/threads` 这条独立链承载，剩下的是继续完善那条链，
不应把数据倒灌进 `Work.thread`。量级至少是一次跨层协作面板/历史整合，不是“给数组填值”。

### 5.6 建议

**留着不动，并明确不要把它填成真实协作 thread。** 它是原型 badge 的兼容字段；真实协作已有独立名字空间和数据源，
贸然合并会制造第二份 thread 真相。

## 一眼拍板表

| 字段 | 有没有设计出处 | 有没有人读 | 删的代价 | 填的代价 | 建议 |
|---|---|---|---|---|---|
| `revisions` | 有：章级正文修订与全局历史的边界见 `.trellis/tasks/archive/2026-09/08-25-history-versions/prd.md:7-23,41-46` | 有，原型修订面板 `frontend/src/variants/VariantAWrite.tsx:2436-2465` | `backend/tests/test_contract.py:323-327` 红；需改 DTO/schema 和修订面板 | 独立章级修订闭环：持久化、列表/差异/恢复路由、正文写入接线、面板接线 | 留着不动 |
| `context` | 有：旧扁平“正在参考”原型见 `design.md:88-100`；新清单已取代它 | 没有 `work.context` 的渲染读取；仅临时覆盖/类型兼容见 `frontend/src/session.tsx:680-694` | 精确 Work 合同红；需改 DTO/schema、遗留类型和兼容路径 | 若填旧字段会与新 `contextList` 形成双真相；需表、接口、面板/agent 接线 | 留着不动，不填旧字段 |
| `candidates` | 有：假面板统一设计 `design.md:88-100`，候选改写语义见 `prd.md:43` | 有，两个写作页读取点 `VariantAWrite.tsx:769-771,2617-2624` | Work 合同/schema 红；会拆候选提示与采纳动作 | 候选生成/再生成/存储/读取/采纳闭环及前端状态处理 | 留着不动 |
| `analysis` | 只有统一假面板出处 `design.md:88-100`；未查到独立数据设计 | 没有 `work.analysis` 渲染读取；只有 seed/覆盖 | Work 合同/schema 红，拆 seed/类型，暂无真实动作消费者 | 需先拍板语义，再建分析存储/关联、生成读取刷新路由和分析面板 | 留着不动 |
| `thread` | 有：假面板统一设计 `design.md:88-100`；原型协作脉络见 `prd.md:45` | 有，原型只读长度作 badge `VariantAWrite.tsx:981-990`；真实协作读另一条 `/agent/threads` | Work 合同/schema 红，原型 badge 消失；真实 collab 路径不受直接影响 | 若填旧字段会与 `collab.sqlite3.thread` 形成第二份 thread 真相；需跨层整合 | 留着不动，勿填成真实 thread |

## 最终建议

五个字段都不应在本轮删除或填充：删除会破坏现有精确合同和部分原型界面，填充则需要五个尚未拍板的独立产品闭环。
短期保持 `/work` 的空数组和前端 `withMockedPanels` 是已备案的过渡形态；下一步应按字段分别立 feature，
尤其不要把旧 `Work.context` 或 `Work.thread` 复活成新的后端真相。
