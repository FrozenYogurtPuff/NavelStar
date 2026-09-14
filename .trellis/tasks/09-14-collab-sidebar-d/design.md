# 协作栏换成原型 D · 技术设计

需求见 `prd.md`；现状与差距见 `research/gap-analysis.md`（后端 agent）和 `research/gap-analysis-fe-review.md`（前端复核，更正与补漏）；撤回的后端调研见 `research/undo-backend.md`（后端 agent）。这里写**怎么做**：边界、合同、数据流、取舍、回退。

> **修订记录**
> - 2026-09-14 初稿（决策 D1–D35）。
> - 2026-09-14 第一次修订：作者看过计划后定了四件事（撤回这次一起做、整轮收起照旧去掉、就在 5174 做、改完即开工），CONTROL 审阅三条（自查用书的副本、卡片裁切用 `overflow: clip`、500 多字的重写在副本上造）。D2 推翻；D3 / D10 / D21 / D24 / D25 / D33 / D34 修改；新增 D36–D39；新增 §4.2、§4.3、§12。
> - 2026-09-14 第二次修订：撤回定稿。依据 `research/undo-backend.md`，以及 CONTROL 就调研末尾十条里定的三条（§4.2.1 的 C1–C3）和两条要求（旧条目怎么说、失败的撤回不留空历史版本）。新增 D40–D53；D2 / D3 / D24 / D38 / D39 修改。标【问作者】的几条由 CONTROL 拿去问作者，BU-F 开工前没有回话就按表里的推荐做。

## 1. 总体边界

一句话：**D 只换「画什么」，不换「谁在跑」**；唯一新增的写路径是撤回，而撤回走的是采纳那条路的反方向。

| 不动的（正式里的承重件） | 位置 | D 之后 |
| --- | --- | --- |
| 活对话容器：AG-UI runtime、`probeModel`、`pendingAsk`、`send`（先等写入落定）、失败状态、`mergeRounds`、`onCollabActivity`、Composer portal | `agent/CollabThread.tsx` 的 `PinnedThread`（`:296-817`）与 `Composer`（`:1478-1696`） | 原样留着；只把它渲染轮次那一片（`:696-735`）换成新的一轮组件 + 导航条 |
| 只读历史「结构上没有发送」 | `agent/CollabHistory.tsx:35-48` | 照旧：新的历史文件不 import Composer、不建 runtime、不 probe、不认 pendingAsk；也不 import 撤回 |
| 提议卡的一切逻辑：判定、按钮、写入口径、预览、历史点、热刷新 | `agent/ChangeListPanel.tsx`（`Item` `:628-933`） | 照旧；换 `Item` 里「前→后」那一块的画法和抬头的摆法；「已采纳」那一档加撤回（§4.2） |
| 宿主接线：焦点、钉子、换章、新对话、历史开合、发了收历史 / 摊开协作 | `variants/VariantAWrite.tsx` 的 `CollabTab`（`:1457-1868`） | 照旧；多传几样历史要的东西（章的先后、当前章）；`ChangeListTab` 的 `applyToWork` 多认一两种逆操作（§4.2.4） |
| 侧栏壳：折叠段落、「协作」折起来也在 | `variants/UnifiedSidebar.tsx` | 不改；导航条和历史对着它那一个滚动容器量（`:140`） |
| 新增：撤回 | 后端：状态 `reverted`、采纳记录、记撤回的接口；前端：判定、反向写回、界面 | 拆成后端块 BU-B 与前端块 BU-F（§4.2、`implement.md`） |

## 2. 文件与所有权

新前端文件都放在 `frontend/src/agent/`（已有目录，Tailwind 扫描得到）。「块」一栏见 `implement.md`；同一时间一个文件只归一块。

| 文件 | 新 / 改 | 放什么 | 块 |
| --- | --- | --- | --- |
| `diff.ts` + `diff.test.ts`（新测试文件） | 改 | 搬进 `diffShape` / `diffLayout` 与三条判据常量；`foldUnchanged`、`isLongChange`、`longChangeSummary` 与五个常量（D9） | B1 |
| `agent/rounds.ts` + 测试 | 改 | `Round.createdAt`；`parseStoredThread` 收后端的 `createdAt`；`buildRounds` 按发送顺序配回时刻（D16） | B1 |
| `agent/toolSummary.ts` + 测试 | 改 | `basisSources`（结构化），`basisLines` 由它投影（D12） | B1 |
| `agent/collabOutcome.ts` + 测试 | 新 | 一轮结果、导航条结果行、筛选归属、`timeBucket`、按章分组、相对时间；BU-F 再加「已撤回」的计法（D46） | B1、BU-F |
| `agent/CollabRound.tsx` + 测试 | 新 | 一轮（纯展示） | B2 |
| `agent/CollabThread.tsx` | 改 | 轮次那一片换成 `CollabRound`；失败对到最后一轮；导航条挂在这里 | B2、B4 |
| `agent/ChangeListPanel.tsx` + 测试 | 改 | B3：文本族「前→后」、抬头、「在正文里看」、删摘要；B4：做完决定报一声；BU-F：采纳时带采纳记录、已采纳那一档的撤回 | B3 → B4 → BU-F（依次） |
| `agent/JumpRail.tsx`、`agent/roundTracking.ts`（+ 测试）、`agent/useThreadProposals.ts` | 新 | 导航条 | B4 |
| `session.tsx` | 改 | B4：`changeDecisionCount` / `noteChangeDecision()`；BU-F 若删快照要新方法再加（今天 `:3525` 已有调 `deleteCardSnapshot` 的那条路） | B4 → BU-F |
| `agent/CollabHistory.tsx`、`agent/ReadOnlyProposal.tsx`（新）+ 测试 | 改 / 新 | 卷宗 + 只读那一条 | B5 |
| `variants/VariantAWrite.tsx` | 改（小） | B5：`CollabTab` 给历史多传两样；BU-F：`ChangeListTab` 的 `applyToWork` 认逆操作 | B5、BU-F（不同时） |
| `changeList.ts` + 测试 | 改 | `applicationOf`（采纳记录）、`assessUndo`（撤得回吗、逆操作是什么），纯函数，放在 `assess` 旁边 | BU-F |
| `api/writes.ts` + 测试 | 改 | `setChangeItemStatus` 带采纳记录；`revertChangeItem` | BU-F |
| `backend/change_set.py`、`backend/app.py`、后端 DTO 所在文件、`backend/tests/**` | 改 | 状态 `reverted`、采纳记录两列与撤回时刻、PATCH 收采纳记录、`POST /change-items/{id}/revert` | BU-B |
| `frontend/src/api/schema.ts` | 生成 | 后端合同变了就重新生成，只由生成命令写（D39） | BU-B |
| `App.tsx`、`prototypes/collab-history/**` | 删 | `/proto` 路由与整个原型目录 | B7 |

## 3. 一轮（`CollabRound`）

### 3.1 合同

```ts
type CollabRoundProps = {
  round: Round;                 // 带 createdAt
  ordinal: number;              // 从 1 数，库里的 + 本次的合并后
  nowTimeId: string | null;     // 同今天 RoundCard
  lookups: RoundLookups;        // 今天那五个 lookup 收成一个对象
  renderProposedItem?: (itemId: string) => ReactNode;  // 活对话传 ChangeListTab；历史传只读小卡
  failure?: ChatFailure | null; // 只有最后一轮可能有
  onRetry?: () => void;         // 不传 = 不画「重试」（历史里）
  flashing?: boolean;           // 导航条跳过来时闪一下
  processRequest?: number | null; // 导航条「过程 · N 步」要求切到过程页签的一次性令牌
};
```

每一轮外层带 `data-round-index`（导航条的锚点）；过程清单里每个工具行带 `data-step={tool.id}`（「参考了」跳步的锚点，同原型 `a/round.tsx:286-314`）。

### 3.2 片段怎么进页签

- 回复页签：`segments` 里的 `text` 段按原序画成 markdown；每个工具段若 `proposedItemId !== null`，在它出现的位置画 `renderProposedItem(id)`——等价于今天「块这一层、在 `ToolBlock` 外面」（`CollabThread.tsx:1245-1266`），因为回复页签是默认页签，不点就看得见。
- 过程页签：思考段与工具段按原序；**相邻的思考段并成一步**（D14）；工具一次一步，`toolDisplayName` + `toolSummary`（查表用英文原名）。步数 = 并之后的步数。
- 过程页签最底下「本轮明细」：今天 `RoundCard` 抽屉里那两节（`CollabThread.tsx:1316-1386`）原样搬过来，默认收着（D13）。
- 没有过程的一轮不出页签，只有回复。
- 「参考了」：`basisSources(...)`；点了切过程页签 + 滚到 `data-step` 那一行 + 高亮（D11、D12）。
- 一轮卡片没有「收起这一轮」（D10，作者确认）。

### 3.3 失败与重试（D15）

- `failure.disablesChat === false` 时交给**最后一轮**的 `CollabRound`：回复里「无响应」+ `message` + `remedy` + 「重试」；`disablesChat === true` 的仍走对话区顶上的停用告示（`CollabThread.tsx:792-808`）。
- 「重试」= `send(round.question)`：同一个 `send`，先等写入落定（`:480-512`）；新起一轮，失败那一轮留在屏幕上。
- 导航条上横线偏红、小卡结果行「无响应」。

### 3.4 时间（D16）

- 库里读回来的轮取 DTO 的 `createdAt`（`api/schema.ts:1262`，后端 `collab.py:204` 已给）；缺了就只写「第 N 轮」。
- 本次会话的轮：`send` 里和 `sentContexts` 同一处记发送时刻，`buildRounds` 按位置配回。
- 相对时间先试 `history/versions.ts` 的 `clockLabel`，不合用再在 `collabOutcome.ts` 写一个。

## 4. 提议卡（`ChangeListPanel` 的 `Item`）

### 4.1 「前→后」怎么画（B3）

- **判定、按钮、提示一概不动**（D1、D3）。只动 `Item` 里 `:773-839` 那一块的文本族分支和抬头：
  - 文本族 → 新的 `TextChange`：`diffChars(current, proposed)` → `diffLayout` 自动选逐字 / 对照；卡角切换，手动选择记在模块级 `Map<itemId, DiffLayout>`（D7）；长改动时限高、摘要、折叠、「展开全文」，能预览时再加「在正文里看」。
  - 结构族 → `FieldRows` 照旧（D6）。
  - `ambiguous` 照旧；合并展开里 `place.step` 若是文本族也走 `TextChange`。
- 删掉 `Summary` 与 `changeSummary`（`:252-310`）以及 `:786-799` 那段「能预览就退成摘要」（D4）；原注释划掉一行留痕。
- 「在正文里看」：`onScreen !== null` 时画，点它调 `actions.preview.toggle(item.id, onScreen)`（D5）；`stopRow` 规矩照旧。
- 抬头：待定时右上角「待你处理」；收了口的仍是一行结论。
- 长改动行数照原型量看不见的全摊开副本（D8）；`LineMeter` / `Clamped` 搬进 `ChangeListPanel.tsx` 或 `agent/changeText.tsx`，由 B3 定。
- 做了决定之后报一声（B4）：应用、放弃、一起采纳每一步、撤回成功（BU-F）之后调 `onDecision?.()`，`ChangeListTab` 接到 `session.noteChangeDecision`。

### 4.2 撤回（BU-B + BU-F，定稿）

来源：作者 2026-09-14「这次一起做。如果已经无法撤回的，直接说明已经修改，无法撤回即可。」；`research/undo-backend.md`；CONTROL 就调研末尾十条定的三条（C1–C3）与两条要求；其余由前端裁决（D40–D53）。

#### 4.2.1 定下的规矩

- **C1（CONTROL 定，调研第 3 条）**：文本撤回按「那一段」判，不按整章判——在当前章里找采纳时写进去的那段新文，找到且一字没变就换回旧文；找不到、不唯一、被改过 → 「已经修改，无法撤回」；同章别处改过不影响。怎么「找」见 D42。
- **C2（CONTROL 定，调研第 2 条）**：一起采纳的几条按「后采纳的先撤」自然逆序：前一条因后一条改过同一处而判「已经修改，无法撤回」；后一条撤掉，前一条又能撤。不另做「整组撤回」，不建依赖表。前端核过：在 D42 的找法下，逆序撤回不会写坏作品——后一条的撤回把那一处精确换回它采纳前的样子，也就是前一条采纳后的样子，前一条的「前文 + 新文 + 后文」于是原样回来；而没有撤后一条时，前一条那一串已经被改过，找不到，不会误写。
- **C3（CONTROL 定，调研第 8 条）**：不区分「作者手改」和「别的提议改」，一律「已经修改，无法撤回」。
- **范围（D2、D43）**：只有「已采纳」给撤回；类别只做「改值」的五类，新增 / 删除 / 挪动六类写「这一类改动不能撤回」。
- **旧条目（D51，CONTROL 要求）**：这一版之前采纳的没有采纳记录，写「采纳得早，无法撤回」。
- **失败的撤回不留空历史版本（D48，CONTROL 要求）**：见 §4.2.3 的顺序。

#### 4.2.2 谁来做（D40）

撤回照采纳那条路**反着走**，由前端编排，后端只记账：

- 判定（撤得回吗、逆操作是什么）在前端，对着作者当前的作品算，和 `assess` 同一个口径（「判定永远对着作者当前的作品算」，`ChangeListPanel.tsx:654-655`）。
- 反向写回走 `ChangeListTab` 的 `applyToWork` → `session.*`，和采纳是同一条写路径，因而过的是同一套写入守卫、同一套版本号与 package generation 校验（调研 §4 要求的「和普通写入同样的写入守卫」由此天然满足）。组件不直接调 `writes.ts`（规格 §6.7）。
- 写回落盘之后，前端调后端 `POST /change-items/{id}/revert` 记「已撤回」。后端这个接口**只写协作库**：校验 `adopted` 且有采纳记录，改成 `reverted`、记撤回时刻。
- 不采用调研 §6 倾向的「后端在一个事务里反向写作品」：前端手上有作品的活拷贝和防抖写入队列，后端直接改作品会让两者对不上（屏幕上还是旧的，下一笔写入带着旧版本号撞 409）；采纳今天就是前端编排（`ChangeListPanel.tsx:98-119`），撤回对称。代价同采纳：作品写回与状态记账跨两个库、不是一个事务；没记上就说出来（D52）。

#### 4.2.3 一次撤回的顺序（D48、D52）

1. **重读并判定**（纯函数，不写任何东西）：这一条仍是 `adopted`、有采纳记录、`assessUndo` 说撤得回。任一不成立 → 卡上换成对应那句话（「已经修改，无法撤回」「采纳得早，无法撤回」「这一类改动不能撤回」），到此为止。**不打点、不写**。
2. **打「撤回变更前」的历史点**：走采纳前那条 `ensurePoint` 的路（`ChangeListPanel.tsx:1290-1380`），记忆键按**条目**（撤回是一条一条的），指纹沿用 `pointMemory.ts`。打不成 → 停，一个字不写（同采纳的裁决 2，`:524-536`）（D47）。
3. **反向写回**：`applyToWork(逆操作)`；等 `saveStatus` 先见 `saving` 再见 `saved`（采纳的口径，`:114-117`）。登场区间那道门（`ExistenceHost`）若被作者取消，`applyToWork` 回 `false`，到此为止，仍是「已采纳」。
4. **记账**：`POST /change-items/{id}/revert`。成功 → 卡变「已撤回」，`onDecision()`。
- 第 3 步没落盘：点已经打了——它是一份真实的快照（内容就是撤回前的作品），不是空版本；卡上说「撤回没写进去，可以再点一次」，仍是「已采纳」；再点时正文没变，指纹对得上，**沿用同一个点**，不会失败一次多一版。
- 第 4 步回 409（例如另一个标签页刚撤过）：作品已经写回，照采纳那句「作品写进去了、清单状态没记上」（`:510`）的对称版说出来——「正文已经改回去了，但清单上没记成已撤回」。
- 调研第 6 条的顺序问题（后端守卫在业务校验之前建快照，失败的撤回留下空版本）在这条路上碰不到：业务判定在第 1 步、在任何写之前；后端记账接口不写作品、不过历史守卫。

#### 4.2.4 采纳记录与判定（D41–D44、D50）

- **采纳记录**在采纳成功记状态的那一次 PATCH 里一起带上（`PATCH /change-items/{id}/status`，今天 body 只有 `status`，`api/writes.ts:1640-1667`）：`{ status: "adopted", application }`。后端存进条目，`ChangeItemView` 带回来（D41）。`application` 由 `changeList.ts` 的 `applicationOf(item, apply, work)` 在采纳那一刻算，形状按类别：

| 类别（`ChangeApply.to`，`changeList.ts:138-216`） | 采纳时记下 | 撤回时判（`assessUndo`） | 逆操作（交给 `applyToWork`） |
| --- | --- | --- | --- |
| `chapter`（改正文、追加到章末） | 章 id；由采纳前后两份整章文本的公共前缀 / 后缀算出：旧文 `before`、新文 `after`、新文前后各最多 8 字的上下文（D42） | 当前章里「前文 + 新文 + 后文」恰好一处；纯删除（新文为空）找「前文 + 后文」；追加到章末（后文为空）找「前文 + 新文」 | 把那一处的新文换回旧文，整章文本交 `{ to: "chapter" }` |
| `node`（计划节点正文） | 节点 id、原正文、新正文 | 节点在、当前正文 = 新正文 | `{ to: "node", body: 原正文 }` |
| `card`（卡片描述） | 卡类别、卡 id、`at`；那一格采纳前有没有自己的版本、原值；新值（D44） | 卡在、那一格当前值 = 新值 | 原来有版本 → `{ to: "card", description: 原值 }`；原来没有（采纳时新立的）→ 删掉那一份快照（`ChangeApply` 加一支 `cardSnapshotRemove`，接 session 现成的删快照写路径 `session.tsx:3525` → `api/writes.ts:567` → `backend/cards.py:221`） |
| `timePointEdit`（时刻标题 / 描述） | 时刻 id；patch 里每个键的原值、新值 | 时刻在、这些键当前值 = 新值 | `{ to: "timePointEdit", patch: 原值 }` |
| `cardExistence`（登场区间） | 卡类别、卡 id；patch 键的原值、新值 | 卡在、这些键当前值 = 新值 | `{ to: "cardExistence", patch: 原值 }`（过登场区间那道门，同采纳） |
| `timePointAdd` / `timePointMove` / `timePointRemove` / `planNodeAdd` / `planNodeRemove` / `planNodeMove` / `relationAdd` / `relationRemove` | 不记 | 一律「这一类改动不能撤回」（D43） | —— |

- 采纳那一刻的「原值」从 `applyToWork` 之前的 `work`（`WorkText`）取；卡片「那一格有没有自己的版本」若 `WorkText` 里没有这一项，BU-F 从 session 上的卡片快照取（开工时核）。
- **整本还原之后不批量失效**（D50）：照常动态判——那一处现在还是采纳时写进去的那样就能撤，不是就「已经修改，无法撤回」。协作库不随还原回滚（调研 §4）。
- 同组先前被它顶掉的那几条（`superseded`）撤回后照旧顶掉，不复活（D45）。

#### 4.2.5 后端（BU-B，D45、D49）

- `ChangeStatus` 加 `reverted`；两张表 CHECK 照现有「重建表」的迁移方式更新（`backend/change_set.py:18-123`）。
- `change_item` 加两列：`application_json`（可空，旧条目为空）、`reverted_at`（可空）；采纳时刻若没有现成的列，一并加 `adopted_at`。
- `PATCH /change-items/{id}/status`：`status = adopted` 时收可选的 `application`，按类别校验形状（闭集，不认识的类别拒）；别的状态不收它。今天那条「采纳一条，把同组没收口的顶掉」的逻辑不动（`:301-309`）。
- 新增 `POST /change-items/{id}/revert`：只做「`adopted` → `reverted`」这一次转换并记 `reverted_at`；前提不满足回 409 + 稳定错误码 `not_adopted` / `no_application` / `already_reverted`；成功回更新后的 `ChangeItemView`。不把 `reverted` 塞进 PATCH（那条只收作者的决定；撤回有前提要校验）（D49）。
- 后端**不写作品、不做反向写回、不建依赖表、不区分改动来源**。
- DTO：`ChangeItemView` 加 `application`、`revertedAt`；`ChangeStatusBody` 加 `application`。登记进 `backend/tests/test_contract.py` 的闭集与 `test_response_shapes.py`；agent 读条目状态的工具若会把状态念给模型，确认 `reverted` 不被当成 `pending` / `adopted`（`test_agent_tools.py`）。
- 合同变了之后重新生成 `frontend/src/api/schema.ts`（D39）。

#### 4.2.6 界面（BU-F）

- 「已采纳」那一行结论旁边，按 `assessUndo`：
  - 撤得回：一颗「撤回」（`BUTTON` 样式，`stopRow` 包着）。
  - 那一处改过 / 找不到 / 不止一处 / 目标没了：「已经修改，无法撤回」，没有按钮。
  - 没有采纳记录：「采纳得早，无法撤回」（D51）【问作者】。
  - 新增 / 删除 / 挪动：「这一类改动不能撤回」（D43）【问作者】。
- 撤回成功：结论行变「已撤回」，没有任何按钮（D45）【问作者】。
- 点「撤回」不另弹确认（D53）【问作者】；前面有「撤回变更前」的历史点（D47）【问作者：标签】。
- 只读历史里的小卡没有撤回（D21）。

#### 4.2.7 计数、筛选、导航条（D46）

- `reverted` 算收了口：不进红点（`awaitsDecision` 为假）、不算「已采纳」（历史筛选「已采纳」不收它）、不算「待你处理」；有过提议所以也不是「只讨论」。
- 一轮的结果：采纳 + 撤回混着算「部分采纳」；全部撤回算「已撤回」（导航条小卡结果行多这一种）；琥珀色小点只看 `pending`，撤回不影响。
- 撤回成功算「做了决定」，导航条与历史跟着重读（D25）。

### 4.3 卡片裁切一律用 `overflow: clip`（CONTROL 审阅 b）

- 提议卡外框、长改动每段的限高框（`Clamped`）、「…未改 N 字…」所在那一段——凡是要裁掉溢出的地方，一律 `overflow: clip`，**不用 `overflow: hidden`**（D37）。
- 理由：`hidden` 的盒子仍是滚动容器，`scrollIntoView`、聚焦都能把它的内容滚走；CONTROL 验原型时一张卡的内部被滚走 316px。`clip` 不是滚动容器。原型里用的是 `hidden`，搬的时候一并改。
- 守卫：B3 评审门槛 grep 不许出现 `overflow-hidden` / `overflow: "hidden"`；真浏览器里 Tab 进限高卡里的按钮，卡内容不许动。

## 5. 导航条（`JumpRail` + `roundTracking`）

### 5.1 滚动容器（D17）

- 量和滚的都是侧栏那一个滚动容器（往上找第一个 `overflow-y: auto|scroll` 的祖先，今天是 `UnifiedSidebar.tsx:140`）；不在协作段里再套滚动。
- 导航条在协作段对话那一片右侧一栏（18px），`position: sticky; top: 0`，高度 = 滚动容器可视高度。
- 「当前」= 第一张底边还在可视区顶端（+1px）以下的那一轮，纯函数 `currentRoundAt(rects, viewportTop)`。
- 跳过去：`target = 卡片顶 − 容器顶 + scrollTop − 10`，平滑滚动。

### 5.2 落点补救不用定时器（D19）

1. **「当前」按意图**：点横线就钉成跳去的那一轮，直到作者自己动手滚（`wheel`、`touchmove`、滚动相关按键、滚动条上 `pointerdown`）才解钉；程序发起的滚动不解钉。
2. **位置在 `scrollend` 与 `visibilitychange`（变回可见）时校正**；不支持 `scrollend` 的用 `requestAnimationFrame` 看连续两帧不变代替。不用 `setTimeout`。
3. 闪底色用 CSS 动画。

守卫：`roundTracking.test.ts` 用纯函数 + 假事件序列；jsdom 里把 `scrollTo` 改成「只走一半就停」模拟隐藏窗口，断言「当前」仍是目标那一轮。

### 5.3 挂载时机（D18）

- 活对话：`transcriptMounted && !transcriptHidden && rounds.length >= 2`。
- 历史只读那一条：同一个 `JumpRail`。

### 5.4 状态（D25、D26、D46）

- `useThreadProposals(threadId)` → `Map<itemId, ChangeStatus>`；每轮结果由 `collabOutcome.ts` 查表算。
- 重读：挂载；`session.collabActivity` 涨；`session.changeDecisionCount` 涨。不轮询、不定时。
- 琥珀色小点 = 至少一条 `pending`；偏红 = 失败；结果行：「无响应」「只讨论」「提议 N 处 · M 待处理」「提议 N 处 · 已采纳 / 已放弃 / 已撤回 / 部分采纳」。

## 6. 历史（`CollabHistory`）

### 6.1 目录

- 数据：`loadThreadList()` + `listAllChangeSets()` / `listAllChangeItems()`（今天已在读，`CollabHistory.tsx:166-175`）。算红点、三筛选（D24、D46）、每行每轮的状态小方块。每轮归属靠变更集的 `roundId`（后端有 `round_id`，`backend/change_set.py:104`）；前端类型若没暴露，B1 核，没有就降级为「按这条对话算的一个小标签」。
- 按章（D23）：章的先后由宿主传入；「已删除的章」「认不出钉在哪」两组排最后。组头 sticky。
- 打开且按章时，把当前章组头滚到侧栏可视区顶端；列表底下垫空白保证最后几章能贴顶。
- 按时间：`timeBucket` 分三组，行上写章名。
- 排法与筛选的 state 在 `CollabTab`：历史收起再开还在，刷新清空。
- 每行：首句（无则「当前无协作记录」，D29）；「N 轮」+ 每轮小方块 + 相对时间；红点 + 数字（D22）；「当前」那一条点了回活的。

### 6.2 只读那一条（D20、D21）

- 点一行进入：顶上「‹ 返回历史 · 章名 · 只读」；中间 `CollabRound`（只读小卡、不传 `onRetry`）；右边 `JumpRail`；底下「返回当前」「接着这条说」。
- 读取照旧 `loadStoredThread → parseStoredThread`，四种结果各说各的。
- 结构上无写：这个文件与 `ReadOnlyProposal.tsx` 不 import `Composer`、`ChangeListPanel`、`useAgUiRuntime`、`probeModel`、`PendingAsk`、`revertChangeItem`、`assessUndo`。守卫：`collab-history.test.tsx:245` + import 边界测试。

## 7. 纯函数搬家（D9、D32）

- `diff.ts` 收判据与长改动那一族（名单见 §2），注释一并搬。
- 原型 `diffLayout.test.ts`、`longChange.test.ts` 的用例搬进 `diff.test.ts`；原型 `a/round.test.tsx` 的思路搬进 `ChangeListPanel.test.tsx`。原件在 B7 随原型删。

## 8. 测试怎么跟着换

| 测试 | 处置 |
| --- | --- |
| `CollabThread.test.tsx:321-443`、`:545-679`、`:1381-1470`、`:1481-1564`、`:1761-1939` | 不动（活容器不变） |
| `CollabThread.test.tsx:482-510` | 改：先切「过程」、再点「本轮明细」 |
| `CollabThread.test.tsx:732-1178` | 改：顺序与摘要句挪到过程页签；折叠 / 段数标题 / 工具块标题（判据 3、C-2、C-2-bis、C-3）删，换成「过程 · N 步」、相邻思考并一步、思考 5 行 |
| `CollabThread.test.tsx:1179-1227`（整卡收起） | 删（D10，作者确认） |
| `CollabThread.test.tsx:1228-1380`（「根据：」） | 改成「参考了」 |
| `CollabThread.test.tsx:1564-1760`（提议之后那张卡） | 改：卡在「回复」页签、提出的位置 |
| `margin-panel.test.tsx:226`、`:282-509` | 改：先切过程页签；清单原文走「本轮明细」 |
| `collab-history.test.tsx:199-340` | 改：行换成 D 的行；删章 / 未命名 / 当前 / 只读无输入 / 接着这条说保留意图 |
| `collab-history.test.tsx:432-560` | 不动意图 |
| `multi-thread.test.tsx` | 大体不动；红点三条改到新行结构 |
| `ChangeListPanel.test.tsx:381-470` | 改：`:445`、`:467` 摘要断言换成整段「前→后」与「在正文里看」 |
| `ChangeListPanel.test.tsx` 采纳口径那一组（`:724` 起） | **一条不动**；BU-F 让采纳多带采纳记录之后，它们照旧绿，另加一条断言 PATCH body 带了 `application` |
| `VariantAWrite.test.tsx:2864`、`:3067-3607`、`:3834-4702` | 跑一遍看；预期只有摆位相关选择器要改 |
| `modelHotRefresh.test.tsx:198`、`chapter-delete.test.tsx:304-316` | 不动 |
| 新增（D 各块） | `diff.test.ts`、`collabOutcome.test.ts`、`roundTracking.test.ts`、`CollabRound.test.tsx`、`JumpRail.test.tsx`、`basisSources`、`createdAt`、历史按章 / 按时间 / 三筛选 / 滚到当前章 / 只读导航条 / import 边界 |
| 新增（撤回，BU-B） | `test_change_set.py`：迁移、`adopted → reverted` 合法、其余非法、重复撤回 409、旧条目 `no_application`、同组不复活、PATCH 收 / 拒 `application`；`test_contract.py`、`test_response_shapes.py` 闭集；`test_agent_tools.py`（如适用） |
| 新增（撤回，BU-F） | `changeList` 的 `applicationOf` / `assessUndo`：五类各一组撤得回 / 撤不回；D42 的「别处恰好有同样的字」「紧挨着的字被改」「纯删除」「追加到章末」；C2 的逆序（后一条没撤时前一条撤不回、撤了之后能撤）；旧条目；不支持的六类。`ChangeListPanel.test.tsx`：四种长相、D48 的顺序（判定不过不打点、打点失败不写、写没落盘不记账且再点沿用同一个点、记账 409 那句话）、撤回后 `onDecision`；`api/writes.test.ts`：两个调用；`collabOutcome.test.ts`：「已撤回」的计法 |

每条新守卫都要过一次变异（`.trellis/spec/guides/mutation-verification-guide.md`）。jsdom 量不了的只在真浏览器上验。

## 9. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 活对话被历史切换卸掉 | 不动「活的常驻、历史开着只藏对话那一片」；`multi-thread.test.tsx:487`、`collab-history.test.tsx:496` 守着 |
| 只读历史被开关式只读绕过 | 只读小卡独立组件 + import 边界测试 |
| 状态两个家（导航条小点 vs 卡片） | 都读服务端条目状态；靠「做了决定」计数重读 |
| 撤回写错地方 | D42 找的是「前文 + 新文 + 后文」整串且要求唯一；判不准一律「已经修改，无法撤回」；所有撤回自查只在书的副本上做 |
| 撤回写了一半 / 状态没记上 | 顺序见 §4.2.3；写回没落盘不记账；记账失败把话说出来（D52） |
| 失败的撤回留下没用的历史版本 | 判定在任何写之前；写没落盘时的那个点是真快照、再点沿用（D48） |
| BU-B 合同一变，前端编译先红（`SETTLED` 按状态穷举） | BU-B 合回时与 BU-F 第一步（补编译点）同一次合并，合并提交 `verify` 绿（`implement.md`） |
| 撤回的后端改动未评审就走到 8000 | BU-B 在独立工作树里做，评审过才合回（D38） |
| 侧栏 sticky 在三页上表现不同 | 三页同一个 `UnifiedSidebar`；B4 三页各点一次 |
| 卡片内部被滚走 | `overflow: clip`（§4.3） |
| `ChangeListPanel.tsx` 三块都动 | B3 → B4 → BU-F 依次 |
| 改旧测试时把守卫改松 | 每改一条写「原来守什么 → 现在守什么 / 为什么删」；评审逐条对 |
| 分支期间 5174 显示半成品 | 作者确认在 5174 做；每块开工前告知；自查不用 5174 |
| 自查碰到真书、真协作记录、模型档案 | 副本环境全经环境变量隔开（§12），用完删 |

## 10. 回退

- 每块一个提交（或一小串），任一块 `git revert` 不影响前面的块。
- 分支不合进 main 之前，main 一个字不变；作者不点头不合。
- 原型直到 B7 才删。
- 撤回两块可以整体不合：BU-B 的分支不合回、BU-F 不做，其余各块不依赖它们。

## 11. 决策清单（我这边定的，作者逐条看）

编号在 `prd.md`、`implement.md` 里引用。「作者 / CONTROL 已定」的不在这里（撤回的 C1–C3 见 §4.2.1）；被推翻的划线留痕。标【问作者】的，牵涉作者在界面上看到什么，由 CONTROL 拿去问；其余是机制，前端直接定。

| # | 决策 | 为什么 |
| --- | --- | --- |
| D1 | 提议卡保留正式 `ChangeListPanel` 的 `Item`（判定、按钮、落差、预览、写入口径全不动），只换「前→后」那一块的画法和抬头摆法；不搬原型那张简化卡 | 那张卡是采纳 / 放弃 / 重出 / 预览唯一的家（`VariantAWrite.tsx:1858-1862`） |
| D2 | ~~原型卡上的「撤回」不带进来~~——**作者 2026-09-14 推翻**：「这次一起做。如果已经无法撤回的，直接说明已经修改，无法撤回即可。」现为：撤回这次一起做；**只有「已采纳」那一档给撤回**（已放弃 / 被顶掉 / 已过期不给）；类别范围见 D43；做法见 §4.2 | 原理由被作者否了；范围只取已采纳，因为作者说的是把写进作品的改动反向写回，放弃本来没写进作品 |
| D3 | 按钮与状态文案沿用正式（应用 / 仍然应用 / 放弃 / 已采纳 / 已放弃 / 已被同组另一条顶掉 / 已过期），不改成原型的「采纳 / 拒绝 / 已拒绝」；待定的卡抬头挂「待你处理」。**修订**：新增撤回相关的字——「撤回」「已经修改，无法撤回」（作者原话）、「已撤回」（D45）、「采纳得早，无法撤回」（D51）、「这一类改动不能撤回」（D43）、「撤回没写进去，可以再点一次」、「正文已经改回去了，但清单上没记成已撤回」（D52） | 正式文案有测试与多处说明依赖；D 的原话说「状态徽标和按钮不变」 |
| D4 | 推翻侧栏卡「能预览就退成一句摘要」（设计文档 §六）：卡里照 D 画整段「前→后」 | 作者批准的 D 与之不能并存 |
| D5 | 「在正文里看」= 现成整章预览；只有能加载到正文上的条目才给 | 正文预览只接得住整章那一种（`ChangeListPanel.tsx:52-68`、`:685-688`） |
| D6 | 逐字 / 对照切换只在文本族；结构族照旧字段表 | 结构族本来就不是逐字 diff |
| D7 | 手动切过的逐字 / 对照记在本页内存，刷新清空 | 与原型一致 |
| D8 | 长改动量看不见的全摊开副本；每段露 4 行、折叠留 12 字、藏得下 20 字才收 | 原型上作者看过的数 |
| D9 | 纯函数都落 `diff.ts`；长改动摘要改名 `longChangeSummary` | 避开 `ChangeListPanel.tsx:284` 的同名函数 |
| D10 | 一轮去掉「整张卡收起」（39-D）。**修订**：作者 2026-09-14 确认 | 「找某一轮」由导航条接手 |
| D11 | 「根据：」换成「参考了」标签，口径仍是 `basisLines`，缺省可见，挪到气泡下 | 作者 2026-09-11 两条都保住 |
| D12 | `basisSources` 结构化，`basisLines` 由它投影 | 不照抄原型的正则 |
| D13 | 「本轮明细」挪到过程页签底部，默认收着 | 保住 `08-14` PRD:242-243 的承诺 |
| D14 | 相邻思考并成一步，工具一次一步；工具块折叠标题退场 | 保住判据 2-bis |
| D15 | 失败挂最后一轮：「无响应」+ 重试；重试走同一个 `send`；停用类仍是顶上告示 | BRIEF 原话；重试要守等写入落定 |
| D16 | `Round.createdAt`，只改前端 | 后端早已给 |
| D17 | 一切对着侧栏那一个滚动容器；导航条 sticky | 正式侧栏只有一个滚动容器 |
| D18 | 活对话导航条只在对话那一片摊开且 ≥ 2 轮时挂 | 折着卸掉、历史开着藏着 |
| D19 | 落点补救不用定时器：意图钉住 + `scrollend` / 重新可见时校正 | 落实 BRIEF 导航条第 4 条 |
| D20 | 历史改成「点一行进入那一条」；只读那一条结构上无写 | 进入之后才放得下导航条 |
| D21 | 只读历史里的提议画只读小卡，独立组件。**修订**：撤回按钮同样不出现在只读小卡上，这个文件也不 import 撤回的任何东西 | 开关式只读是 `CollabHistory.tsx:35-48` 警告的做法；撤回是写 |
| D22 | 目录行保留红点 + 数字 | 作者 2026-09-12 |
| D23 | 按章两个兜底组排最后；按时间今天 / 昨天 / 更早 | 保住删章那条照样列出 |
| D24 | 三筛选：待你处理 / 已采纳 / 只讨论，数据用现成两条 GET。**修订**：「已撤回」不算已采纳、不算待你处理、也不算只讨论（D46） | 不动后端 |
| D25 | 新增 `useThreadProposals` + 「做了决定」计数。**修订**：撤回成功也算 | 今天作者做决定没有信号往外报 |
| D26 | 「部分采纳」只在导航条小卡和历史行小方块上 | BRIEF「轮级结果先不放」 |
| D27 | 活对话顶上不加「章名 / 首句」抬头 | 作者 2026-09-14 刚删掉焦点横幅 |
| D28 | 入口一行照旧「▸ 历史　＋ 新对话」 | 作者 2026-09-12 选中的那一屏 |
| D29 | 目录里没说过话的那一行写「当前无协作记录」 | 作者 2026-09-14 的新说法 |
| D30 | 保留「以下 N 轮来自作品包里的协作记录」与两张告示 | 读失败不能画成空 |
| D31 | 轮次序号从第一轮起算 | 导航条与抬头同一个号 |
| D32 | 原型测试用例搬进正式测试 | 删原型不删守卫 |
| D33 | 分块做，B2 与 B3 可并行；前端块前端实现、Pi 评审；撤回拆 BU-B（后端 agent 实现、前端评审）与 BU-F（前端实现、后端 agent 评审） | 按文件所有权切 |
| D34 | 每块一提交、verify 绿 + 评审过才下一块；作者确认在 5174 / 主检出上做；真浏览器自查一律用书的副本 | 可逐块回退；5174 只留给作者验收 |
| D35 | 只在 316px 下验收 | 侧栏定宽 |
| D36 | 自查环境：临时目录放书与模型档案的副本；后端 `NAVELSTAR_CONFIG_HOME` + `NAVELSTAR_WORKS_HOME`、端口 8010；vite `VITE_API_TARGET` → 8010、`--host 127.0.0.1 --port 5180 --strictPort`；`nohup` 起、记 PID；用完删。`$HOME` 先不改，grep 后端 `Path.home()` / `expanduser` 有绕过再加 | `settings.py:31-48` 两个变量已够；改 `HOME` 可能连 Python 依赖都找不到 |
| D37 | `overflow: clip` 也用在限高框与折叠那一段；B3 评审 grep 把关 | 限高框同样是会被滚走的 `hidden` 盒子 |
| D38 | 撤回两块的文件所有权：BU-B 只动 `backend/**` 与生成的 `schema.ts`，在从 `collab-sidebar-d` 切出的独立工作树里做，评审过合回；BU-F 动 `changeList.ts`、`api/writes.ts`、`ChangeListPanel.tsx`、`VariantAWrite.tsx` 的 `ChangeListTab`、`collabOutcome.ts`、`session.tsx`（如需）与测试，排在 B4 之后、不与 B5 同时。**修订**：文件清单按定稿写实；BU-B 合回时与 BU-F 第一步同一次合并（见 D39） | 块间文件不重叠；后端改动未评审不进主检出 |
| D39 | `schema.ts` 只由 BU-B 用生成命令重写，其余各块不碰。**修订**：`ChangeStatus` 多了 `reverted` 会让前端按状态穷举的地方（`SETTLED` 等）编译先红，所以 BU-B 合回 `collab-sidebar-d` 的那一次合并里，由前端同时补上这些编译点（算 BU-F 第一步），合并提交 `verify` 绿 | `verify` 第一步 `api:check`、第二步类型检查，两个都要绿 |
| D40 | **新增**：撤回由前端编排、照采纳的路反着走——判定在前端对着当前作品算，反向写回走 `applyToWork` → `session.*`（与采纳同一套写入守卫、版本号、package generation），落盘后才调后端记账；后端不直接改作品。**不采用**调研 §6 倾向的「后端事务里反向写作品」 | 前端手上有作品活拷贝和防抖写入队列，后端直接改作品两者就对不上；采纳今天就是这条路；调研第 6 条的顺序问题因此不存在（§4.2.2） |
| D41 | **新增**：采纳记录在采纳成功那一次 `PATCH …/status` 里一起带（`{status: "adopted", application}`），后端存进条目、在 `ChangeItemView` 里带回；不另开接口 | 采纳记录和「记成已采纳」是同一刻的事，拆开就多一个半路失败的口子 |
| D42 | **新增**（C1 的实现口径，请 CONTROL 过目）：改正文的「那一段」= 采纳前后整章文本的公共前缀 / 后缀之间那一段；记旧文、新文和新文前后各最多 8 字上下文；撤回时找「前文 + 新文 + 后文」整串，恰好一处才换回；纯删除找「前文 + 后文」，追加到章末找「前文 + 新文」 | 只找新文本身会写错地方：短词（「退下」）那一处被改掉后，章里别处恰好还有一个，唯一匹配就落到别处。代价：紧挨着的 8 字以内被改过也算那一处改过 |
| D43 | **新增**【问作者】：撤回只做「改值」的五类——改正文、计划节点正文、卡片描述、时刻标题 / 描述、登场区间；新增 / 删除 / 挪动（时刻、计划节点、关系共六类）这次不做，卡上写「这一类改动不能撤回」。**推荐**：这样做 | 删除要连级联一起复原、挪动要复原兄弟顺序，都要另存完整快照（调研第 5 条）；把它们说成「已经修改，无法撤回」不对——它们可能一个字都没被改过 |
| D44 | **新增**：卡片描述按「采纳写的那一格」撤：记卡、`at`、那一格原来有没有自己的版本及原值、新值；当前那一格 = 新值才撤；原来有版本就写回原值，原来没有就删掉采纳时新立的那份快照（删快照的写路径现成）。不管当前投影（调研第 4 条） | 撤回的是采纳写下的那一笔；动投影会碰到作者后来在别的时刻立的版本 |
| D45 | **新增**【问作者】：状态值 `reverted`，界面「已撤回」；撤回后是收了口的终态，不能再应用，也不回到待定；同组先前被它顶掉的照旧顶掉。**推荐**：终态「已撤回」 | 回到待定的话，红点会再亮、作者还得再点一次「放弃」；想要回来可以让 agent 再提一次 |
| D46 | **新增**：「已撤回」怎么计——不进红点、不算已采纳 / 待你处理 / 只讨论；一轮里采纳 + 撤回算「部分采纳」，全撤回算「已撤回」；琥珀点只看待定（调研第 1 条） | 让红点、筛选、导航条对同一条的说法一致 |
| D47 | **新增**【问作者】：撤回前打一个历史点，标签「撤回变更前」；走采纳前 `ensurePoint` 那条路，记忆键按条目。**推荐**：这四个字 | 每次撤回都能从历史版本里回去（调研第 10 条）；和「应用变更前」成对 |
| D48 | **新增**（CONTROL 要求的「失败的撤回不留空历史版本」）：顺序 = 判定（不写）→ 打点（打不成就停）→ 写回（等落盘）→ 记账；判定不过不打点；写没落盘时那个点是真快照，再点凭指纹沿用同一个点 | 调研第 6 条的问题出在「先建快照再校验」；这里校验在任何写之前（§4.2.3） |
| D49 | **新增**：后端新增 `POST /change-items/{id}/revert`，只做 `adopted → reverted` 并记时刻；前提不满足回 409 + 稳定错误码（`not_adopted` / `no_application` / `already_reverted`）；不把 `reverted` 塞进 PATCH（调研第 9 条） | PATCH 只收作者的决定；撤回有前提要校验，冲突用 409 表达 |
| D50 | **新增**：整本还原之后不批量失效，照常动态判（调研第 7 条） | 动态判本来就对着当前作品；批量失效要跨库改协作记录 |
| D51 | **新增**【问作者】（CONTROL 要求定的）：这一版之前采纳、没有采纳记录的旧条目，卡上写「采纳得早，无法撤回」，不用「已经修改，无法撤回」。**推荐**：这一句 | 那一处可能根本没被改过，「已经修改」这句话不对 |
| D52 | **新增**：点「撤回」先确认这一条仍是已采纳且有采纳记录再动手；写回之后后端回 409 时说「正文已经改回去了，但清单上没记成已撤回」 | 与采纳「作品写进去了、清单状态没记上」对称（`ChangeListPanel.tsx:510`） |
| D53 | **新增**【问作者】：点「撤回」不另弹确认。**推荐**：不弹 | 前面有「撤回变更前」的历史点，点错能回去；采纳今天也不确认 |

## 12. 真浏览器自查环境（CONTROL 审阅 a、c）

- **5174 → 8000 只留给作者验收**。前端、评审的真浏览器自查一律用副本：造提议（含 500 多字的重写、大段续写）、让一轮失败、应用 / 放弃 / 撤回，全在副本上做。
- 副本环境：临时目录里一份 `data/巡夜录.navelstar` 的拷贝（`.navelstar` 是目录，`cp -R`）、一份作者模型档案（全局 `settings.json`，位置见 `backend/settings.py:31-37`）的拷贝；另起一个后端（端口 8010，`NAVELSTAR_CONFIG_HOME` / `NAVELSTAR_WORKS_HOME` 指到临时目录）、另起一个 vite（`VITE_API_TARGET=http://127.0.0.1:8010`，端口 5180，`--host 127.0.0.1`）。命令见 `implement.md` §0.2。
- 两个进程 `nohup` 起、确认孤儿化（父进程是 1），PID 记在临时目录里；用完关掉、删临时目录。模型档案的拷贝里有密钥，只在临时目录，不进库、不贴进报告。
- 与 5174 共用 `node_modules/.vite`：不带 `--force` 起；5180 起不来或 5174 冒出依赖错误，先停 5180、报告 CONTROL，不动 5174。
- BU-B 合回之前，副本后端跑的是 `collab-sidebar-d` 上的后端；BU-B 的评审在 BU-B 那棵工作树里另起一个副本后端（换一个端口）。
- 真实点击；结束关掉自己开的标签页。
