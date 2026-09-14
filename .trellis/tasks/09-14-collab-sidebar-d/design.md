# 协作栏换成原型 D · 技术设计

需求见 `prd.md`；现状与差距见 `research/gap-analysis.md`（后端 agent）和 `research/gap-analysis-fe-review.md`（前端复核，更正与补漏）；撤回的后端调研见 `research/undo-backend.md`（后端 agent）。这里写**怎么做**：边界、合同、数据流、取舍、回退。**后端块 BU-B 照 §4.4「BU-B 合同」做。**

> **修订记录**
> - 2026-09-14 初稿（决策 D1–D35）。
> - 2026-09-14 第一次修订：作者看过计划后定了四件事（撤回这次一起做、整轮收起照旧去掉、就在 5174 做、改完即开工），CONTROL 审阅三条（自查用书的副本、卡片裁切用 `overflow: clip`、500 多字的重写在副本上造）。D2 推翻；D3 / D10 / D21 / D24 / D25 / D33 / D34 修改；新增 D36–D39；新增 §4.2、§4.3、§12。
> - 2026-09-14 第二次修订：撤回定稿。依据 `research/undo-backend.md`，以及 CONTROL 定的三条（§4.2.1 的 C1–C3）和两条要求。新增 D40–D53；D2 / D3 / D24 / D38 / D39 修改。
> - 2026-09-14 第三次修订：作者回了五条【问作者】——D43 推翻（新增 / 删除 / 挪动也要能撤）、D53 推翻（点撤回先弹确认）、D51 推翻（旧条目也写「已经修改，无法撤回」）、D45 照推荐、D47 未表态按推荐。结构类撤回逐类定稿（§4.2.4）；新增 §4.4「BU-B 合同」；D40 修改；新增 D54–D58；D3 / D38 修改。

## 1. 总体边界

一句话：**D 只换「画什么」，不换「谁在跑」**；唯一新增的写路径是撤回。撤回照采纳的路反着走；只有「删除的撤回」要后端新开一条复原的写接口。

| 不动的（正式里的承重件） | 位置 | D 之后 |
| --- | --- | --- |
| 活对话容器：AG-UI runtime、`probeModel`、`pendingAsk`、`send`（先等写入落定）、失败状态、`mergeRounds`、`onCollabActivity`、Composer portal | `agent/CollabThread.tsx` 的 `PinnedThread`（`:296-817`）与 `Composer`（`:1478-1696`） | 原样留着；只把它渲染轮次那一片（`:696-735`）换成新的一轮组件 + 导航条 |
| 只读历史「结构上没有发送」 | `agent/CollabHistory.tsx:35-48` | 照旧：新的历史文件不 import Composer、不建 runtime、不 probe、不认 pendingAsk；也不 import 撤回 |
| 提议卡的一切逻辑：判定、按钮、写入口径、预览、历史点、热刷新 | `agent/ChangeListPanel.tsx`（`Item` `:628-933`） | 照旧；换 `Item` 里「前→后」那一块的画法和抬头的摆法；「已采纳」那一档加撤回（§4.2） |
| 宿主接线：焦点、钉子、换章、新对话、历史开合、发了收历史 / 摊开协作 | `variants/VariantAWrite.tsx` 的 `CollabTab`（`:1457-1868`） | 照旧；多传几样历史要的东西；`ChangeListTab` 的 `applyToWork` 多认几种逆操作（§4.2.4） |
| 侧栏壳：折叠段落、「协作」折起来也在 | `variants/UnifiedSidebar.tsx` | 不改；导航条和历史对着它那一个滚动容器量（`:140`） |
| 新增：撤回 | 后端：状态 `reverted`、采纳记录、墓碑、记撤回与复原两个接口；前端：判定、反向写回、界面 | 拆成后端块 BU-B（照 §4.4）与前端块 BU-F |

## 2. 文件与所有权

新前端文件都放在 `frontend/src/agent/`。「块」一栏见 `implement.md`；同一时间一个文件只归一块。

| 文件 | 新 / 改 | 放什么 | 块 |
| --- | --- | --- | --- |
| `diff.ts` + `diff.test.ts`（新测试文件） | 改 | 判据与长改动那一族（D9） | B1 |
| `agent/rounds.ts` + 测试 | 改 | `Round.createdAt`（D16） | B1 |
| `agent/toolSummary.ts` + 测试 | 改 | `basisSources`（D12） | B1 |
| `agent/collabOutcome.ts` + 测试 | 新 | 一轮结果、结果行、筛选、`timeBucket`、按章分组、相对时间；BU-F 加「已撤回」计法 | B1、BU-F |
| `agent/CollabRound.tsx` + 测试 | 新 | 一轮（纯展示） | B2 |
| `agent/CollabThread.tsx` | 改 | 轮次换 `CollabRound`；失败对到最后一轮；挂导航条 | B2、B4 |
| `agent/ChangeListPanel.tsx` + 测试 | 改 | B3：「前→后」、抬头、「在正文里看」；B4：报一声；BU-F：采纳带采纳记录、已采纳那一档的撤回 | B3 → B4 → BU-F |
| `agent/JumpRail.tsx`、`agent/roundTracking.ts`、`agent/useThreadProposals.ts`（+ 测试） | 新 | 导航条 | B4 |
| `session.tsx` | 改 | B4：`changeDecisionCount`；BU-F：三个删除方法可要墓碑、`restoreRemoved`（发复原接口并对账） | B4 → BU-F |
| `agent/CollabHistory.tsx`、`agent/ReadOnlyProposal.tsx`（新）+ 测试 | 改 / 新 | 卷宗 + 只读那一条 | B5 |
| `variants/VariantAWrite.tsx` | 改（小） | B5：`CollabTab` 多传两样；BU-F：`ChangeListTab` 的 `applyToWork` 认逆操作、删除类交回墓碑 id | B5、BU-F（不同时） |
| `changeList.ts` + 测试 | 改 | `applicationOf`、`assessUndo`（纯函数，放 `assess` 旁边）；`ChangeApply` 加逆操作的几支 | BU-F |
| `api/writes.ts` + 测试 | 改 | 采纳带 `application`、三个删除带 `?tombstone=1`、`revertChangeItem`、`restoreRemovedChange` | BU-F |
| `backend/**`（`change_set.py`、`app.py`、时间轴 / 计划 / 卡片各写入模块、DTO、`tests/**`） | 改 | §4.4 全部 | BU-B |
| `frontend/src/api/schema.ts` | 生成 | 只由生成命令写（D39） | BU-B |
| `App.tsx`、`prototypes/collab-history/**` | 删 | `/proto` 路由与整个原型目录 | B7 |

## 3. 一轮（`CollabRound`）

### 3.1 合同

```ts
type CollabRoundProps = {
  round: Round;                 // 带 createdAt
  ordinal: number;              // 从 1 数，库里的 + 本次的合并后
  nowTimeId: string | null;
  lookups: RoundLookups;        // 今天那五个 lookup 收成一个对象
  renderProposedItem?: (itemId: string) => ReactNode;  // 活对话传 ChangeListTab；历史传只读小卡
  failure?: ChatFailure | null; // 只有最后一轮可能有
  onRetry?: () => void;         // 不传 = 不画「重试」（历史里）
  flashing?: boolean;           // 导航条跳过来时闪一下
  processRequest?: number | null; // 导航条要求切到过程页签的一次性令牌
};
```

每一轮外层带 `data-round-index`；过程清单里每个工具行带 `data-step={tool.id}`。

### 3.2 片段怎么进页签

- 回复页签：`text` 段按原序画成 markdown；工具段若 `proposedItemId !== null`，在它出现的位置画 `renderProposedItem(id)`（等价于今天「块这一层、在 `ToolBlock` 外面」，`CollabThread.tsx:1245-1266`）。
- 过程页签：思考与工具按原序；相邻思考并成一步（D14）；工具一次一步（`toolDisplayName` + `toolSummary`）。
- 过程页签底部「本轮明细」（`CollabThread.tsx:1316-1386` 那两节），默认收着（D13）。
- 没有过程不出页签。「参考了」：`basisSources(...)`，点了切过程 + 滚到 + 高亮（D11、D12）。
- 没有「收起这一轮」（D10）。

### 3.3 失败与重试（D15）

- `disablesChat === false` 的失败交给最后一轮：「无响应」+ `message` + `remedy` + 「重试」；`disablesChat === true` 的仍是顶上告示。
- 「重试」= `send(round.question)`，先等写入落定；新起一轮。

### 3.4 时间（D16）

- 库里的取 DTO `createdAt`（`api/schema.ts:1262`）；本次的在 `send` 里记发送时刻，`buildRounds` 按位置配回。相对时间先试 `clockLabel`。

## 4. 提议卡（`ChangeListPanel` 的 `Item`）

### 4.1 「前→后」怎么画（B3）

- 判定、按钮、提示一概不动（D1、D3）。文本族 → `TextChange`（逐字 / 对照 + 长改动，手动切换记在模块级 Map，D7）；结构族 `FieldRows` 照旧（D6）；`ambiguous` 照旧。
- 删 `Summary` / `changeSummary` 与「能预览就退成摘要」那段（D4）。
- 「在正文里看」只在 `onScreen !== null` 时画，调 `actions.preview.toggle`（D5）。
- 抬头「待你处理」；长改动量看不见的全摊开副本（D8）。
- 做了决定报一声：应用、放弃、一起采纳每一步、撤回成功之后调 `onDecision?.()`（B4 / BU-F）。

### 4.2 撤回（BU-B + BU-F，定稿）

来源：作者 2026-09-14「这次一起做。如果已经无法撤回的，直接说明已经修改，无法撤回即可。」；作者对五条的回话（下）；`research/undo-backend.md`；CONTROL 定的 C1–C3 与两条要求；其余前端裁决（D40–D58）。

#### 4.2.1 定下的规矩

- **作者**：已采纳的提议能撤回；撤不回的直说「已经修改，无法撤回」。**新增 / 删除 / 挪动也要能撤**（作者选，推翻 D43 的推荐）。**点「撤回」先弹确认**（作者选，推翻 D53）。**旧条目也写「已经修改，无法撤回」**（作者选，推翻 D51）。撤回之后是「已撤回」终态（作者照推荐，D45）。历史版本名「撤回变更前」（作者未表态，按推荐，D47）。
- **C1（CONTROL）**：文本按「那一段」判，同章别处改过不影响；怎么找见 D42。
- **C2（CONTROL）**：一起采纳的几条后采纳的先撤，自然逆序；不做「整组撤回」、不建依赖表。前端核过，在 D42 的找法下与结构类的「严格没变」判法（D56）下都不会写坏作品：后一条撤掉会把那一处 / 那一组精确恢复成前一条采纳后的样子，前一条的判定于是重新成立；后一条没撤时前一条那一处 / 那一组已经变了，判撤不回，不会误写。
- **C3（CONTROL）**：不区分作者手改与别的提议改。
- **范围**：只有「已采纳」给撤回；已放弃 / 被顶掉 / 已过期不给（D2）。13 类改动全部给撤回（§4.2.4）。

#### 4.2.2 谁来做（D40、D54、D55）

- **判定**在前端（`changeList.ts` 的 `assessUndo`），对着作者当前的作品（session 上的 `planWork` 与各章正文）算，同 `assess` 的口径。
- **反向写回**：
  - 改值五类、新增三类、挪动两类：走 `ChangeListTab` 的 `applyToWork` → 现成的 `session.*` 写（和采纳同一套写入守卫、版本号、package generation）。新增的撤回就是删掉它；挪动的撤回就是挪回去。
  - 删除三类：级联掉的整批（子树、对应正文、被清空的引用、卡片版本……）只有后端知道得全，前端模型未必每一列都有。所以删除时由后端记下**墓碑**（带 `?tombstone=1` 的 DELETE 才记，存协作库，DELETE 的回包多一个 `tombstoneId`，D54）；撤回时由后端新开的写接口 `POST /change-items/{id}/restore-removed` 在一个事务里按原 id、原位置复原（过同一套写入守卫与 package generation，D55）；前端经 `session.restoreRemoved` 发出去，按回包把复原的东西放回 `planWork`（对账，同今天删除的对账）。
- **记账**：写回（或复原）落定之后，前端调 `POST /change-items/{id}/revert`，后端只改协作库：`adopted → reverted`。
- 不采用调研 §6「后端在一个事务里反向写一切」：除删除以外，前端的活拷贝与写入队列都得跟着走，后端直接改会让两者对不上。

#### 4.2.3 一次撤回的顺序（D48、D52、D53）

1. **重读并判定**（不写任何东西）：仍是 `adopted`、有采纳记录、`assessUndo` 撤得回。不成立 → 卡上「已经修改，无法撤回」，到此为止，不打点、不写。
2. **确认**：`window.confirm("撤回这一条？作品会改回采纳之前的样子。")`（D57）。取消 → 到此为止。
3. **打「撤回变更前」的历史点**：走采纳前 `ensurePoint` 那条路（`ChangeListPanel.tsx:1290-1380`），记忆键按条目。打不成 → 停，一个字不写（D47）。
4. **反向写回 / 复原**：`applyToWork(逆操作)`；等 `saveStatus` 先见 `saving` 再见 `saved`。登场区间那道门被取消 → 到此为止，仍是「已采纳」。复原接口回 409 `already_modified`（判定之后作品又变了）→ 卡上「已经修改，无法撤回」，仍是「已采纳」。删除类撤回的服务端对账不一致 → 照现有对账规矩回滚并说出来。
5. **记账**：`POST /change-items/{id}/revert`。成功 → 「已撤回」，`onDecision()`。
- 第 4 步没落盘：点已经打了，是真快照不是空版本；卡上「撤回没写进去，可以再点一次」；再点凭指纹沿用同一个点。
- 第 5 步回 409：说「作品已经改回去了，但清单上没记成已撤回」（D52）。
- 失败的撤回不留空历史版本（CONTROL 要求）：判定与确认都在打点之前；复原接口的前提校验在它自己的事务里、写之前，不满足就 409、一行不写（§4.4.4）。

#### 4.2.4 每一类：记什么、怎么判撤不回、怎么写回

「记什么」= 采纳时随 `PATCH …/status` 带上的采纳记录 `application`（形状见 §4.4.2）。「撤得回的条件」任一不满足 → 「已经修改，无法撤回」。一律**严格没变**才撤，不做部分复原（D56）。

| 类别（`ChangeApply.to`） | 记什么 | 撤得回的条件 | 怎么写回 |
| --- | --- | --- | --- |
| `chapter`（改正文、追加到章末） | 章 id；采纳前后整章文本的公共前缀 / 后缀之间：旧文、新文；新文前后各最多 8 字上下文（D42） | 章在；「前文 + 新文 + 后文」全章恰好一处（纯删除找「前文 + 后文」，追加到章末找「前文 + 新文」） | 那一处的新文换回旧文 → `{ to: "chapter" }` |
| `node`（计划节点正文） | 节点 id、原正文、新正文 | 节点在；正文 = 新正文 | `{ to: "node", body: 原正文 }` |
| `card`（卡片描述） | 卡类别、id、`at`；那一格原来有没有自己的版本、原值；新值（D44） | 卡在；那一格 = 新值 | 原有版本 → 写回原值；原来没有 → 删掉那一份快照（`{ to: "cardSnapshotRemove" }`，接 `session.tsx:3525` 的删快照写路径） |
| `timePointEdit`（时刻标题 / 描述） | 时刻 id；各键原值、新值 | 时刻在；各键 = 新值 | `{ to: "timePointEdit", patch: 原值 }` |
| `cardExistence`（登场区间） | 卡类别、id；各键原值、新值 | 卡在；各键 = 新值 | `{ to: "cardExistence", patch: 原值 }`（过登场区间那道门） |
| `timePointAdd`（新增时刻） | 建出来的时刻 id（提议没铸就是采纳时铸的那个）、父、排在谁后面、标题、描述 | 时刻在；标题、描述、父级与采纳时一样；**没有子时刻**；**没有东西挂在它上面**：没有计划节点、对应正文、章钉在它上面，没有卡片在这一刻有自己的版本，没有卡片的登场 / 退场指向它 | 删掉它 → `{ to: "timePointRemove" }`，**级联必须为空**；服务端对账回来的级联不为空（判定之后又挂了东西）→ 照现有对账回滚并说出来（D58） |
| `planNodeAdd`（新增计划节点） | 节点 id、所在线、父、排在谁后面、标题、正文 | 节点在；标题、正文、所在线、父级、对应时间与采纳时一样；**没有子节点**；**没有对应正文** | 删掉它 → `{ to: "planNodeRemove" }`，级联必须为空（D58） |
| `relationAdd`（新增关系） | 关系 id、两端、类型、有无方向、初始描述 | 关系在；两端、类型、方向、初始描述与采纳时一样；**没有任何时刻的版本**；登场 / 退场都没设 | 删掉它 → `{ to: "relationRemove" }`，级联必须为空（D58） |
| `timePointMove`（挪动时刻） | 时刻 id；挪之前：父、那一组兄弟的先后（含它）；挪之后：父、那一组兄弟的先后（含它） | 时刻在；原父级（不是根时）还在；**原组现在的先后 = 挪之前那组去掉它**；**新组现在的先后 = 挪之后那组** | 挪回原父、排在原先的前一个后面 → `{ to: "timePointMove" }` |
| `planNodeMove`（同级挪动计划节点） | 节点 id、父；挪之前、挪之后那一组兄弟的先后 | 节点在；那一组现在的先后 = 挪之后那组 | 挪回原先 → `{ to: "planNodeMove", afterId: 原先的前一个 }` |
| `timePointRemove`（删除时刻） | 墓碑 id（后端删除时记下整棵子树每个时刻的全部字段与先后、原父级下删掉之后那一组兄弟的先后，以及级联清空的：计划节点 / 对应正文 / 章的钉、各卡在这些时刻的版本、指向这些时刻的登场 / 退场，D54） | **子树里的 id 现在都不存在**；原父级（不是根时）还在；**原父级下那一组兄弟现在的先后 = 墓碑里记的删掉之后那一组**；**每一处被清空的引用：目标还在，且那个字段现在仍是空的**；各卡还在 | `{ to: "restoreRemoved", itemId }` → 后端复原接口一个事务里按原 id、原位置、原字段复原子树与每一处引用 |
| `planNodeRemove`（删除计划节点） | 墓碑 id（整棵子树每个节点全部字段与先后、原父级下删掉之后兄弟的先后、它们的对应正文全部字段） | 子树 id 都不存在；所在线在；原父级（不是线的根时）还在；兄弟先后 = 墓碑记的那一组；对应正文指向的章都还在 | 同上 |
| `relationRemove`（删除关系） | 墓碑 id（关系全部字段、它在各时刻的版本、登场 / 退场） | 关系 id 不存在；两端卡都还在；它各时刻版本对应的时刻都还在；登场 / 退场指向的时刻都还在 | 同上 |

- 前端判定所需的「现在」都在 session 上：`planWork.timeNodes` / `nodes`（含 `textRefs`、`timePointId`）/ `relations` / `concepts`（含 `snapshots`、`existsFrom` / `existsUntil`）/ `chapters`（含 `timePointId`）与各章正文。删除类的判定要读墓碑内容：采纳记录只存墓碑 id，前端撤回前先 `GET` 墓碑内容做判定（§4.4.4），后端复原接口再按同一套条件校验一遍（两道，后端那道是准的）。
- **整本还原之后**照常动态判（D50）。**同组被顶掉的**撤回后不复活（D45）。
- **旧条目**（没有采纳记录）：「已经修改，无法撤回」（作者选，推翻 D51）。

#### 4.2.5 界面（BU-F）

- 「已采纳」那一行结论旁边：撤得回一颗「撤回」（`BUTTON` 样式、`stopRow` 包着）；撤不回一行「已经修改，无法撤回」、没有按钮。
- 点「撤回」：先 `window.confirm("撤回这一条？作品会改回采纳之前的样子。")`（D57），再往下走。
- 撤回成功：结论行变「已撤回」，没有任何按钮（D45）。
- 只读历史里的小卡没有撤回（D21）。

#### 4.2.6 计数、筛选、导航条（D46）

- `reverted` 算收了口：不进红点、不算已采纳 / 待你处理 / 只讨论。
- 一轮：采纳 + 撤回混着算「部分采纳」，全撤回「已撤回」；琥珀点只看待定。
- 撤回成功算「做了决定」（D25）。

### 4.3 卡片裁切一律用 `overflow: clip`（CONTROL 审阅 b）

- 卡片外框、每段限高框、「…未改 N 字…」那一段，一律 `overflow: clip`，不用 `hidden`（D37）。`hidden` 的盒子能被 `scrollIntoView` / 聚焦滚走内容。
- 守卫：B3 评审 grep；真浏览器 Tab 进限高卡里的按钮，卡内容不许动。

### 4.4 BU-B 合同（后端 agent 照这一节做）

后端只做这一节列的；前端（BU-F）照同一节接。有拿不准的回到 CONTROL，不自己改合同。

#### 4.4.1 状态

- `ChangeStatus` 加 `reverted`（界面词「已撤回」）。两张表的 CHECK 照现有重建表迁移更新（`backend/change_set.py:18-123`）。
- 唯一合法的新转换：`adopted → reverted`，只能经 `POST /change-items/{id}/revert`。`PATCH …/status` 不收 `reverted`。`reverted` 是终态：不能再改成任何状态。
- 同组替代逻辑（采纳一条把同组没收口的改 `superseded`，`:301-309`）不动；撤回不复活被顶掉的。

#### 4.4.2 采纳记录

- `change_item` 加列：`application_json`（TEXT，可空；旧条目为空）、`adopted_at`（没有现成列就加）、`reverted_at`（可空）。
- `PATCH /change-items/{id}/status`：body 在 `status: "adopted"` 时收可选的 `application`；其他状态带了 `application` → 422。`application` 形状按 `kind` 闭集校验，不认识的 `kind`、缺字段、类型不对 → 422 `bad_application`。
- `ChangeItemView` 加 `application`（可空）、`adoptedAt`（可空）、`revertedAt`（可空）；`ChangeStatusBody` 加 `application`。
- `application` 的形状（`kind` 与前端 `ChangeApply.to` 同名；id 都是字符串，`null` 表示根 / 初始 / 不设限）：

```ts
type Application =
  | { kind: "chapter"; chapterId: string; before: string; after: string; contextBefore: string; contextAfter: string }
  | { kind: "node"; nodeId: string; before: string; after: string }
  | { kind: "card"; cardKind: "concept" | "relation"; cardId: string; at: string | null;
      hadOwnVersion: boolean; before: string | null; after: string }
  | { kind: "timePointEdit"; timeNodeId: string;
      before: { title?: string; description?: string }; after: { title?: string; description?: string } }
  | { kind: "cardExistence"; cardKind: "concept" | "relation"; cardId: string;
      before: { existsFrom?: string | null; existsUntil?: string | null };
      after: { existsFrom?: string | null; existsUntil?: string | null } }
  | { kind: "timePointAdd"; timeNodeId: string; parentId: string | null; afterId: string | null; title: string; description: string }
  | { kind: "planNodeAdd"; planNodeId: string; lineId: string; parentId: string | null; afterId: string | null; title: string; body: string }
  | { kind: "relationAdd"; relationId: string; aId: string; bId: string; type: string; directed: boolean; description: string }
  | { kind: "timePointMove"; timeNodeId: string;
      before: { parentId: string | null; siblings: string[] }; after: { parentId: string | null; siblings: string[] } }
  | { kind: "planNodeMove"; planNodeId: string; parentId: string | null; before: { siblings: string[] }; after: { siblings: string[] } }
  | { kind: "timePointRemove" | "planNodeRemove" | "relationRemove"; targetId: string; tombstoneId: string };
```

- 后端**不**用这些字段判断作品状态（除删除三类的复原接口外）；它们给前端判定用，后端只校验形状、存、原样带回。删除三类：`tombstoneId` 必须是一个存在的墓碑，且墓碑的 `kind` / `targetId` 与之相符，否则 422 `bad_application`。

#### 4.4.3 墓碑（删除时记下级联的整批）

- `DELETE /time-nodes/{id}`、`DELETE /plan-nodes/{id}`、`DELETE /relations/{id}` 收一个查询参数 `?tombstone=1`。带了它：在同一次删除里把**这一次删掉和清空的全部东西**记成一份墓碑，存进协作库新表 `tombstone(id, kind, target_id, created_at, payload_json)`，回包在现有字段之外多一个 `tombstoneId`。不带就和今天一样（不记、不多字段）。
- 现有回包字段（`revision`、`deleted`、`cleared` 等）**一个不改**：前端今天的删除对账（`session.tsx`、`test-setup.ts` 的默认桩那几段）照旧成立。
- 墓碑内容（`payload_json`，版本号 `v: 1`；由后端定义、后端解读；前端只读不改）：
  - `timePointRemove`：子树里每个时刻的全部持久化字段（含 id、父、先后位置）；原父级 id；原父级下删掉之后那一组兄弟的先后；级联清空的每一处引用及其原值——计划节点的 `timePointId`、对应正文的 `timePointId`、章的 `timePointId`、各卡在这些时刻的快照（卡类别、卡 id、时刻 id、原文）、指向这些时刻的登场 / 退场（卡类别、卡 id、字段、原值）。
  - `planNodeRemove`：子树里每个节点的全部持久化字段（含 id、所在线、父、先后位置、对应时间）；原父级 id；原父级下删掉之后那一组兄弟的先后；这些节点的全部对应正文（全部持久化字段）。
  - `relationRemove`：关系的全部持久化字段（含两端、类型、方向、初始描述、登场 / 退场）；它在各时刻的快照。
- 以「全部持久化字段」为准，不以前端模型为准：复原出来要和删除前那一行一模一样（除版本号外）。
- 新增 `GET /tombstones/{id}`：回 `{ id, kind, targetId, createdAt, payload }`，给前端撤回前判定用（只读，不过写入守卫）。

#### 4.4.4 两个新接口

1. `POST /change-items/{id}/revert`（只写协作库，不过历史守卫）
   - 前提：状态是 `adopted`，且 `application` 不为空。
   - 成功：改 `reverted`、记 `reverted_at`，回 200 + 更新后的 `ChangeItemView`。
   - 不检查作品（作品已由前端写回或由复原接口复原）。
2. `POST /change-items/{id}/restore-removed`（**作品写**：和其他作品写路由过同一套依赖——package generation、历史守卫，`backend/app.py:462-510`）
   - 前提：状态是 `adopted`；`application.kind` 是删除三类之一；墓碑存在且与之相符。
   - **先校验、后写**，全部在一个作品库事务里；任一条件不满足 → 409 `already_modified`，作品一行不动。校验条件逐类同 §4.2.4 那张表的「撤得回的条件」（删除三行）：
     - `timePointRemove`：子树里任一 id 现存 → 不满足；原父级（不是根）不存在 → 不满足；原父级下当前兄弟先后 ≠ 墓碑记的那一组 → 不满足；任一被清空的引用：目标不存在，或那个字段当前不是空的（计划节点 / 对应正文 / 章的 `timePointId` 不为空、那一格快照已有、登场 / 退场不为空）→ 不满足；任一卡不存在 → 不满足。
     - `planNodeRemove`：子树任一 id 现存；所在线不存在；原父级（不是线的根）不存在；兄弟先后不等；任一对应正文指向的章不存在——任一即不满足。
     - `relationRemove`：关系 id 现存；任一端卡不存在；任一快照 / 登场 / 退场指向的时刻不存在——任一即不满足。
   - 成功：按原 id、原父级、原先后、原字段复原墓碑里的全部行与每一处引用；版本号照常加一；回 200：`{ revision, restored }`，`restored` 用现有读 DTO 的形状列出复原的每一样东西（时刻、计划节点、对应正文、关系、快照、被恢复的引用字段），给前端对账放回 `planWork`。
   - **不改条目状态**（仍是 `adopted`）；前端落定之后再调 `revert`（§4.2.3 第 5 步）。
   - 历史守卫若在路由前建快照（调研第 6 条的顾虑），BU-B 要保证校验失败的这一次**不留下可见的历史版本**：做法由 BU-B 在守卫与路由之间选（例如把本路由的前提校验放进守卫之前的依赖、或校验失败时撤销守卫这一次的快照），写进测试。

#### 4.4.5 错误码

| 码 | HTTP | 什么时候 |
| --- | --- | --- |
| `bad_application` | 422 | PATCH 带的 `application` 形状不对、`kind` 不认识、在非 `adopted` 状态上带了它、删除类的墓碑不存在或对不上 |
| `not_adopted` | 409 | `revert` / `restore-removed` 时条目不是 `adopted`（含 `reverted`，见下一行） |
| `already_reverted` | 409 | 条目已经是 `reverted`（优先于 `not_adopted`） |
| `no_application` | 409 | 条目是 `adopted` 但没有采纳记录（旧条目） |
| `unsupported_kind` | 409 | 对不是删除三类的条目调 `restore-removed` |
| `already_modified` | 409 | `restore-removed` 的前提校验不过；body 的 `detail` 列出哪几条不满足（给日志和测试，不给作者看） |

- 旧 generation 的请求照现有规矩 409（`backend/tests/test_package_management.py:266-276` 那一族），不改作品。
- 新路由与新 DTO 登记进 `backend/tests/test_contract.py` 的闭集与 `test_response_shapes.py`。

#### 4.4.6 后端不做的

- 不在 `revert` 里写作品；不替前端判定改值 / 新增 / 挪动那十类撤不撤得回；不做部分复原；不建提议之间的依赖表；不区分改动来源。
- 不改现有删除、采纳、同组替代的行为（只在带 `?tombstone=1` 时多记一份墓碑）。
- agent 读条目状态的工具若会念状态给模型，`reverted` 不当成 `pending` / `adopted`（`test_agent_tools.py`）。

#### 4.4.7 后端测试要求（BU-B 自带）

- 迁移：旧库升级后 `reverted` 可写、旧条目 `application` 为空。
- 状态：`adopted → reverted` 合法；其余转换非法；重复撤回 `already_reverted`；旧条目 `no_application`；PATCH 收合法 `application`、拒不合法（每类至少一条）。
- 墓碑：三类删除各一组——带参数记下、不带参数不记、回包现有字段不变；墓碑内容覆盖 §4.4.3 列的每一类级联（时刻删除要覆盖五种被清空的引用）。
- 复原：三类各一组成功用例（复原后逐行、逐字段与删除前一致，含 id、父、先后、引用）；§4.4.4 列的**每一条**前提各一条失败用例（409 `already_modified`，作品不变，**不留历史版本**）；旧 generation 409；`unsupported_kind`。
- 合同：`test_contract.py`、`test_response_shapes.py` 闭集。
- 生成：干净后端检出上重新生成 `frontend/src/api/schema.ts`，`npm run api:check` 绿（D39）。

## 5. 导航条（`JumpRail` + `roundTracking`）

### 5.1 滚动容器（D17）

- 对着侧栏那一个滚动容器（`UnifiedSidebar.tsx:140`）；导航条 sticky 在协作段右侧；「当前」= 第一张底边还在可视区顶端以下的那一轮（`currentRoundAt`）；跳过去留 10px。

### 5.2 落点补救不用定时器（D19）

- 「当前」按意图钉住，作者自己动手滚才解钉；位置在 `scrollend` 与 `visibilitychange` 时校正；闪底色用 CSS 动画。守卫见 `roundTracking.test.ts`。

### 5.3 挂载时机（D18）

- 活对话：`transcriptMounted && !transcriptHidden && rounds.length >= 2`；历史只读那一条同一个组件。

### 5.4 状态（D25、D26、D46）

- `useThreadProposals(threadId)`；在 `collabActivity` / `changeDecisionCount` 涨了时重读；琥珀点 = 至少一条待定；偏红 = 失败；结果行含「已撤回」一种。

## 6. 历史（`CollabHistory`）

### 6.1 目录

- 数据：`loadThreadList()` + 全书变更集与条目（`CollabHistory.tsx:166-175`）；红点、三筛选（D24、D46）、每轮小方块（归属靠 `roundId`，B1 核）。
- 按章：书里先后，「已删除的章」「认不出钉在哪」两组最后（D23）；组头 sticky；打开时当前章组头贴顶。按时间：今天 / 昨天 / 更早。
- 排法与筛选的 state 在 `CollabTab`。每行：首句（无则「当前无协作记录」）、N 轮 + 小方块 + 时间、红点、「当前」回活的。

### 6.2 只读那一条（D20、D21）

- 顶上「‹ 返回历史 · 章名 · 只读」；中间 `CollabRound`（只读小卡、不传 `onRetry`）；右边 `JumpRail`；底下「返回当前」「接着这条说」。
- 结构上无写：不 import `Composer`、`ChangeListPanel`、`useAgUiRuntime`、`probeModel`、`PendingAsk`、`revertChangeItem`、`restoreRemovedChange`、`assessUndo`。

## 7. 纯函数搬家（D9、D32）

- `diff.ts` 收判据与长改动那一族，注释一并搬；原型测试用例搬进 `diff.test.ts` / `ChangeListPanel.test.tsx`；原件 B7 删。

## 8. 测试怎么跟着换

| 测试 | 处置 |
| --- | --- |
| `CollabThread.test.tsx:321-443`、`:545-679`、`:1381-1470`、`:1481-1564`、`:1761-1939` | 不动 |
| `CollabThread.test.tsx:482-510` | 改：先切「过程」、再点「本轮明细」 |
| `CollabThread.test.tsx:732-1178` | 改：挪到过程页签；折叠 / 段数 / 工具块标题删，换成「过程 · N 步」、相邻思考并一步、思考 5 行 |
| `CollabThread.test.tsx:1179-1227` | 删（D10） |
| `CollabThread.test.tsx:1228-1380` | 改成「参考了」 |
| `CollabThread.test.tsx:1564-1760` | 改：卡在「回复」页签 |
| `margin-panel.test.tsx:226`、`:282-509` | 改：先切过程页签 |
| `collab-history.test.tsx:199-340`、`:432-560` | 改行结构；保留全部意图 |
| `multi-thread.test.tsx` | 红点三条改到新行结构 |
| `ChangeListPanel.test.tsx:381-470` | `:445`、`:467` 摘要断言换掉 |
| `ChangeListPanel.test.tsx` 采纳口径那一组（`:724` 起） | 一条不动；BU-F 另加一条断言 PATCH body 带 `application` |
| 删除对账那几条（`session` / 各删除测试、`test-setup.ts` 默认桩） | 不动；BU-B 保证不带 `?tombstone=1` 时回包不变 |
| `VariantAWrite.test.tsx` 协作那几组、`modelHotRefresh.test.tsx:198`、`chapter-delete.test.tsx:304-316` | 跑一遍看 / 不动 |
| 新增（D 各块） | `diff.test.ts`、`collabOutcome.test.ts`、`roundTracking.test.ts`、`CollabRound.test.tsx`、`JumpRail.test.tsx`、`basisSources`、`createdAt`、历史各项、import 边界 |
| 新增（撤回，BU-B） | §4.4.7 |
| 新增（撤回，BU-F） | `changeList` 的 `applicationOf` / `assessUndo`：13 类各一组撤得回 + 该类每一条「撤不回」条件各一条；D42 的四种文本情形；C2 的逆序（文本一组、结构一组：先加一个时刻再在它下面加一个——先撤父撤不回、先撤子再撤父能撤）；旧条目。`ChangeListPanel.test.tsx`：确认框取消不打点不写；§4.2.3 的每一步失败；撤回后 `onDecision`；`session` 的 `restoreRemoved` 对账；`api/writes.test.ts` 新调用 |

每条新守卫都要过一次变异。jsdom 量不了的只在真浏览器上验。

## 9. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 活对话被历史切换卸掉 | 不动「活的常驻、历史开着只藏」 |
| 只读历史被开关式只读绕过 | 独立组件 + import 边界测试 |
| 状态两个家 | 都读服务端状态；「做了决定」计数重读 |
| 撤回写错地方 | D42 整串唯一；结构类严格没变（D56）；判不准一律撤不回；自查只在副本上 |
| 删除的复原复原错（少一处引用、先后错位） | 墓碑由后端按「全部持久化字段」记（D54）；复原逐行逐字段对比测试（§4.4.7）；前后端各校验一道（§4.2.4） |
| 复原接口前提不过却留下历史版本 | §4.4.4 末条，BU-B 写进测试 |
| 撤回写了一半 / 状态没记上 | 顺序见 §4.2.3；复原一个事务；记账失败说出来 |
| 新增的撤回删的时候带出级联（判定之后又挂了东西） | 级联必须为空，服务端对账不为空就回滚并报（D58） |
| BU-B 合同一变前端编译先红 | BU-B 合回与 BU-F 第 0 步同一次合并（D39） |
| 撤回的后端改动未评审就走到 8000 | BU-B 在独立工作树，评审过才合回（D38） |
| 其余（sticky 三页、卡片内部被滚走、`ChangeListPanel.tsx` 三块都动、改测试改松、5174 半成品、自查碰到真书） | 同上一版：三页各验、`overflow: clip`、依次做、每条写理由、开工前告知、副本环境 |

## 10. 回退

- 每块一个提交，`git revert` 不影响前面的块；分支不合进 main 之前 main 一个字不变；原型直到 B7 才删。
- 撤回两块可以整体不合：BU-B 分支不合回、BU-F 不做。

## 11. 决策清单（我这边定的，作者逐条看）

编号在 `prd.md`、`implement.md` 里引用。「作者 / CONTROL 已定」的不在这里（撤回的 C1–C3 见 §4.2.1）；被推翻的划线留痕。

| # | 决策 | 为什么 |
| --- | --- | --- |
| D1 | 提议卡保留正式 `Item`，只换「前→后」画法和抬头摆法；不搬原型简化卡 | 那张卡是采纳 / 放弃 / 重出 / 预览唯一的家 |
| D2 | ~~原型卡上的「撤回」不带进来~~——**作者 2026-09-14 推翻**：「这次一起做。如果已经无法撤回的，直接说明已经修改，无法撤回即可。」现为：撤回这次一起做；只有「已采纳」给撤回；13 类改动全部给（作者选）；做法见 §4.2 | 放弃本来没写进作品 |
| D3 | 文案沿用正式（应用 / 仍然应用 / 放弃 / 已采纳 / 已放弃 / 已被同组另一条顶掉 / 已过期）；待定挂「待你处理」。**修订**：撤回相关的字——「撤回」「已经修改，无法撤回」（作者原话）、「已撤回」（D45）、确认框「撤回这一条？作品会改回采纳之前的样子。」（D57）、「撤回没写进去，可以再点一次」、「作品已经改回去了，但清单上没记成已撤回」（D52）。~~「采纳得早，无法撤回」~~（D51 已推翻）、~~「这一类改动不能撤回」~~（D43 已推翻） | 正式文案有测试依赖 |
| D4 | 推翻侧栏卡「能预览就退成一句摘要」（设计文档 §六） | 与作者批准的 D 不能并存 |
| D5 | 「在正文里看」= 现成整章预览；只有能加载到正文上的才给 | 正文预览只接得住整章 |
| D6 | 逐字 / 对照只在文本族 | 结构族本来不是逐字 diff |
| D7 | 手动切换记在本页内存 | 与原型一致 |
| D8 | 长改动量全摊开副本；露 4 行、留 12 字、藏得下 20 字才收 | 原型上作者看过 |
| D9 | 纯函数落 `diff.ts`；摘要改名 `longChangeSummary` | 避开同名函数 |
| D10 | 去掉「整张卡收起」。**修订**：作者确认 | 导航条接手 |
| D11 | 「根据：」→「参考了」，口径不变、缺省可见 | 作者 2026-09-11 两条都保住 |
| D12 | `basisSources` 结构化 | 不照抄正则 |
| D13 | 「本轮明细」挪到过程页签底部 | 保住 08-14 PRD 承诺 |
| D14 | 相邻思考并一步；工具块标题退场 | 保住判据 2-bis |
| D15 | 失败挂最后一轮 +「重试」走 `send` | BRIEF 原话 |
| D16 | `Round.createdAt`，只改前端 | 后端早已给 |
| D17 | 对着侧栏那一个滚动容器；导航条 sticky | 只有一个滚动容器 |
| D18 | 导航条挂的时机 | 折着卸掉、历史开着藏着 |
| D19 | 落点补救不用定时器 | 落实 BRIEF 加固 |
| D20 | 历史改成点进那一条 | 放得下导航条 |
| D21 | 只读历史里画只读小卡，独立组件；撤回不出现、不 import | 开关式只读是被警告的做法 |
| D22 | 保留红点 + 数字 | 作者 2026-09-12 |
| D23 | 按章两个兜底组；按时间三组 | 删章那条照样列出 |
| D24 | 三筛选口径；「已撤回」三个都不进 | 不动后端 |
| D25 | `useThreadProposals` + 「做了决定」计数；撤回也算 | 做决定没有信号 |
| D26 | 「部分采纳」只在导航条小卡和历史小方块 | BRIEF 先不放 |
| D27 | 活对话顶上不加章名抬头 | 作者刚删焦点横幅 |
| D28 | 入口一行照旧 | 作者 2026-09-12 |
| D29 | 空首句写「当前无协作记录」 | 同一件事一个说法 |
| D30 | 保留「以下 N 轮…」与两张告示 | 读失败不能画成空 |
| D31 | 轮次序号从第一轮起 | 导航条与抬头同一个号 |
| D32 | 原型测试用例搬进正式测试 | 删原型不删守卫 |
| D33 | 分块，B2 与 B3 可并行；撤回拆 BU-B（后端实现、前端评审）与 BU-F（前端实现、后端评审） | 按文件所有权切 |
| D34 | 每块一提交、verify 绿 + 评审过才下一块；在 5174 / 主检出做；自查用副本 | 可回退；5174 留给作者 |
| D35 | 只在 316px 验收 | 侧栏定宽 |
| D36 | 自查环境：副本 + 环境变量 + 8010 / 5180 + 用完删；`$HOME` 查到绕过再改 | 两个变量已够 |
| D37 | `overflow: clip` 也用在限高框与折叠段 | 同样会被滚走 |
| D38 | 撤回两块文件所有权：BU-B 只动 `backend/**` 与生成的 `schema.ts`，在独立工作树做，评审过合回；BU-F 动 `changeList.ts`、`api/writes.ts`、`ChangeListPanel.tsx`、`VariantAWrite.tsx` 的 `ChangeListTab`、`session.tsx`、`collabOutcome.ts` 与测试，排 B4 之后、不与 B5 同时。**修订**：BU-B 的后端文件含时间轴 / 计划 / 卡片各写入模块（墓碑与复原）；BU-F 的 `session.tsx` 多了删除要墓碑与 `restoreRemoved` | 块间文件不重叠 |
| D39 | `schema.ts` 只由 BU-B 生成；BU-B 合回与 BU-F 第 0 步（补编译点）同一次合并 | `api:check` 与类型检查都要绿 |
| D40 | 撤回照采纳的路反着走：判定在前端，写回走 `applyToWork` → `session.*`，落定后调后端记账。**修订**：删除三类的撤回例外——由后端复原接口在一个事务里复原（D55），前端仍经 session 发、对账；不采用「后端一个事务反向写一切」 | 前端活拷贝与写入队列；删除的级联只有后端知道得全 |
| D41 | 采纳记录随采纳成功那一次 PATCH 带上，后端存、`ChangeItemView` 带回 | 同一刻的事不拆开 |
| D42 | 改正文找「前文 8 字 + 新文 + 后文 8 字」整串全章唯一（CONTROL 过目同意） | 只找新文会写错地方 |
| D43 | ~~撤回只做改值五类；新增 / 删除 / 挪动写「这一类改动不能撤回」~~——**作者 2026-09-14 推翻**：选「新增 / 删除 / 挪动也要能撤」。现为：13 类都能撤，逐类判法见 §4.2.4 | —— |
| D44 | 卡片描述按「采纳写的那一格」撤；原来没有版本就删那份快照 | 不碰作者后来别处立的版本 |
| D45 | 状态 `reverted`、界面「已撤回」，终态不能再应用；被顶掉的不复活。**修订**：作者照推荐 | 回到待定会让红点再亮 |
| D46 | 「已撤回」不进红点、不算三筛选任何一个；一轮里混着算部分采纳 | 各处说法一致 |
| D47 | 撤回前打历史点「撤回变更前」，走 `ensurePoint`，记忆键按条目。**修订**：作者未表态，按推荐 | 与「应用变更前」成对 |
| D48 | 顺序：判定 → 确认 → 打点 → 写回 / 复原 → 记账；判定与确认不过不打点；复原接口先校验后写（**修订**：加入确认一步） | 失败的撤回不留空历史版本 |
| D49 | `POST /change-items/{id}/revert` 只做 `adopted → reverted`，409 + 稳定错误码；不塞进 PATCH | PATCH 只收作者的决定 |
| D50 | 整本还原之后照常动态判 | 批量失效要跨库改 |
| D51 | ~~旧条目写「采纳得早，无法撤回」~~——**作者 2026-09-14 推翻**：选「也写『已经修改，无法撤回』」。现为：旧条目（没有采纳记录）写「已经修改，无法撤回」 | —— |
| D52 | 撤回前再核一次状态；记账 409 时说「作品已经改回去了，但清单上没记成已撤回」 | 与采纳对称 |
| D53 | ~~点「撤回」不另弹确认~~——**作者 2026-09-14 推翻**：选「弹一下确认」。现为：点「撤回」先弹确认（D57） | —— |
| D54 | **新增**：删除的级联整批由后端在删除时记成墓碑（只有带 `?tombstone=1` 的 DELETE 才记，存协作库新表），DELETE 回包多一个 `tombstoneId`；采纳记录只存墓碑 id；墓碑按「全部持久化字段」记，前端只读不改 | 只有后端知道级联的每一行每一列；存 id 不存大块 JSON，前端也改不了它 |
| D55 | **新增**：删除的撤回 = 后端 `POST /change-items/{id}/restore-removed`：作品写、过同一套写入守卫与 package generation；先校验后写、一个事务、按原 id 原位置复原；不改条目状态，前端落定后再调 `revert` | 级联复原要原子；与其余各类同一个记账顺序 |
| D56 | **新增**：结构类一律「严格没变」才撤——新增的：自己的字段、父级跟采纳时一样且没挂任何东西；挪动的：两组兄弟先后跟采纳后一模一样；删除的：原 id 没被占、原父级还在、兄弟先后跟删掉之后一模一样、每一处被清空的引用仍是空的。任一处变了一律「已经修改，无法撤回」，不做部分复原 | CONTROL：「原位置的兄弟 / 父级已经变了就判撤不回」「兄弟组变了就判撤不回」；严格判才能保证 C2 的逆序不写坏作品 |
| D57 | **新增**（作者可见的字，作者要改再改）：确认用 `window.confirm`，照产品里删除类确认的写法（如 `VariantA.tsx:1566`），写「撤回这一条？作品会改回采纳之前的样子。」 | 作者选了「弹一下确认」；产品里确认一律是这个样子 |
| D58 | **新增**：新增的撤回走现成删除，判定要求级联为空；服务端对账回来的级联不为空（判定之后又挂了东西）就照现有对账规矩回滚并说出来，卡仍是「已采纳」 | 判定和写之间有空档；对账是现成的第二道 |

## 12. 真浏览器自查环境（CONTROL 审阅 a、c）

- **5174 → 8000 只留给作者验收**。自查一律用副本：造提议、让一轮失败、应用 / 放弃 / 撤回，全在副本上做。
- 副本：临时目录里书的拷贝（`cp -R`）与模型档案的拷贝（`backend/settings.py:31-37`）；后端 8010（`NAVELSTAR_CONFIG_HOME` / `NAVELSTAR_WORKS_HOME`）、vite 5180（`VITE_API_TARGET`、`--host 127.0.0.1`）。命令见 `implement.md` §0.2。
- `nohup` 起、确认孤儿化、记 PID；用完关、删临时目录；模型档案拷贝不进库、不贴报告。不带 `--force` 起 vite。
- BU-B 合回之前副本后端跑 `collab-sidebar-d` 的后端；BU-B 评审在 BU-B 工作树里另起副本后端（换端口）。
- 真实点击；结束关掉自己的标签页。
