# T7 前端面：哪些地方认工具名和工具参数

> CONTROL 2026-09-19 派的准备单，**前端一个字的产品代码都没改**。
>
> 基准：`contracts/agent-tools.json` 今天那 42 个名字（不是记忆里的名单）；合并后的 22 个
> 签名见 `../t7-for-author.md`；三批的顺序见 `../implement.md` §12。
>
> 这一份回答三件事：**哪些地方会因为改名而坏**、**22 个工具屏幕上该写什么**、**三批各自
> fe 要动哪几个文件、哪几条测试当场红**。

---

## 0. 怎么找的

从合同里取名字，再拿这 42 个名字全域 grep，不靠「我记得是 `toolNames.ts` 和
`toolSummary.ts`」：

```bash
# 名字从合同来，不手写
python3 -c "import json;print('|'.join(sorted(json.load(open('contracts/agent-tools.json')))))"
# 拿它去全域搜（产品代码、测试、e2e 一起）
grep -rnE "<上面那串>" frontend/ --include=*.ts --include=*.tsx
```

命中 **760 行 / 37 个文件**。760 行里绝大多数是测试和注释——**真正会因为改名而坏掉的代码
只有 6 处**，下面分类列全。`offer_directions` 那次 main 红三个提交，就是因为没人知道其中
两处是硬门槛。

---

## 1. 认工具名或参数的地方：**6 处硬依赖**，分三类

### 甲 · 硬门槛：合同一改，这两处不跟就当场红（2 处）

| 地方 | 是什么 | 谁守着它 |
|---|---|---|
| `frontend/src/agent/toolNames.ts:34` | `TOOL_NAMES_IN_CHINESE`，42 个键的中文名表 | `agent/toolNames.test.ts`「合同里的每一个工具都查得到中文名」——遍历合同的每个键去查这张表 |
| `frontend/src/agent/toolSummary.ts:144` | `toolSummary` 里那个 `switch (name)`，42 个 `case` | `agent/toolSummary.test.ts`「乙 · 合同里的每个工具，要么出得来句子，要么在「故意不出句子」名单上」；参数一侧由「甲 · 合同里的每个参数都得对句子有影响」守 |

**这两处是 T7 每一批的必做项。** 后端合同一提交，不跟就是主干红。

配套还有**三张住在测试里的表**，它们也认工具名 / 参数名，合并时同样要动：

| 地方 | 今天有多少 | 不动会怎样 |
|---|---|---|
| `agent/toolSummary.test.ts:2192` `PARAM_NOT_IN_SENTENCE` | 22 个工具的参数豁免 | 「不许有合同上没有的工具名或参数名 —— 那是过期的豁免」当场红 |
| `agent/toolSummary.test.ts:2147` `IN_THE_PRD_TABLE` | 20 个名字 | 「合同得盖住 prd §3 那张表上的每一个工具」当场红 |
| `agent/toolSummary.test.ts:2181` `NO_SENTENCE_ON_PURPOSE` | **今天是空的 `{}`** | 往里加名字会同时把「甲」对那个工具关掉，另有一条绊线测试盯着它别被填 |

### 乙 · 硬分支，**但没有守卫**：改名不红，屏幕悄悄退化（3 处）

这三处才是这一单最该写下来的东西——它们不会在 CI 上说话。

| 地方 | 是什么 | 改名之后会怎样 |
|---|---|---|
| `frontend/src/agent/stepDescription.ts:101` | `READERS`，14 个读工具各自一段「这一次读到了什么」 | 认不出的工具落到「原样印 JSON」那一支。屏幕上从几行人话变成一坨 JSON，**没有任何测试会红** |
| `frontend/src/agent/stepDescription.ts:53` | `MISSES`，只有 `read_appearances` 一个键（「卡不存在」和「卡在但正文没出现」说法不同） | 那条特殊说法退回通用的「没找到」 |
| `frontend/src/agent/toolSummary.ts:384` | `basisPart` 里**第二个** `switch (name)`，8 个读工具的「参考了」那一行 | 那一行整条不画。合同那三道探针只跑 `summaryOf`，**够不到这里** |
| `frontend/src/agent/CollabRound.tsx:760` | `glyphFor`，5 个 `case` + `startsWith("propose_")` | 记号退回默认的 `▱`。`propose_*` 那条前缀判断在合并后仍然成立（22 个新名字里 11 个仍以 `propose_` 打头），但 `search_text` 改名之后 ⌕ 会悄悄没掉 |

（表里是 4 行、算 3 处：`stepDescription.ts` 的两张表挨在一起，动一处必动另一处。）

### 丙 · 写死一个名字的常量（1 处）

| 地方 | 是什么 |
|---|---|
| `frontend/src/agent/directions.ts:21` | `export const OFFER_DIRECTIONS = "offer_directions"`。T7 不动这个工具，这一处三批都不用改；列在这里是为了下次全域找的时候它不再是漏网的 |

### 丁 · 只在注释里提到工具名（13 个文件，约 26 行）

改名**不会红、也不会坏**，但那些句子会变成假话。今天的位置：`changeList.ts`（7）、
`beatRangeQuote.ts`（3）、`draftIssues.ts`（3）、`agent/rounds.ts`（2）、
`variants/VariantAWrite.tsx`（2）、`api/semanticSearch.ts`（2）、`writingBrief.ts`、
`search.ts`、`agent/markdown.tsx`、`agent/CollabThread.tsx`、`contextList.ts`、
`api/writes.ts`、`SearchLayer.tsx` 各 1。

**口径建议**：每一批只改**那一批动到的名字**所在的注释，别顺手全文替换——注释里有不少是
「后端 `propose_time_point_add` 的 payload 里那个 ULID」这种指向**落库字段**的话，而
`implement.md` §12 已经定了落库字段不改。

### 戊 · 测试里写死名字（18 个文件、582 行）+ e2e 1 个文件

`toolSummary.test.ts` 一家就占 370 行。其余靠前的：`agent/rounds.test.ts`(74)、
`agent/stepDescription.test.ts`(39)、`agent/CollabThread.test.tsx`(36)、
`agent/CollabRound.test.tsx`(14)、`beatRangeQuote.test.ts`(12)、
`agent/margin-panel.test.tsx`(10)，另有 11 个文件各 1–4 行，以及
`frontend/src/test-setup.ts`（那份假回包每轮一次 `propose_text_change`）。

**e2e**：`frontend/e2e/gated-mid-response.spec.ts` 2 行。这一族 fe 不碰（be 的边界），
但合并到 `propose_text_change` 所在那一批时要提醒 be 一起改。

**这一句 2026-09-19 应验了，而且是以最难看的方式**：R2 把 `propose_description_change`
拆并进 `propose_card` 之后，那条断言还写着旧名字，**红了整整一批**没人发现——R2、R3 两次
收尾的 `npm run verify` 都是全绿的。

**下次怎么防（两条，缺一不可）：**

1. **每一批合并，收尾之前跑一次 `npm run e2e`，把那个数报进收尾行。**
   `npm run verify` **不跑 e2e**（`api:check` + typecheck + `test:run` + `build`，见
   `quality-guidelines.md` 那一节），所以单元测试全绿**拦不住**这一类——那两行根本不在
   verify 的视野里。「verify 绿了就交」在这一族上是不够的。
2. **写死工具名的 e2e 文件，要列进那一批自己的清单里**，和 `toolNames` / `toolSummary`
   那几处并排写。它属于「戊类」（改名不会让 typecheck 红，只会让一条跑得很慢、又不在
   verify 里的测试红），**最容易在派工时被整段忘掉**——这一次就是派单时没把这一句转下去。

### 顺带查出来的两处旧账（不在这一单修）

1. **`toolNames.ts:89` 的注释是旧的**：它说「两个渲染口（折叠标题 `toolBlockTitle`、展开行
   `ToolLine`）走的都是这一句」。全仓已经**没有** `toolBlockTitle` 了，今天只有
   `CollabRound.tsx:813` 一处在用 `toolDisplayName`。
2. **`api/schema.ts` 那两行是误命中**：`search_semantic_search_semantic_get` 是 OpenAPI 的
   operationId，不是工具名。全域替换时别扫进去。

---

## 2. 合并后 22 个工具：中文名与摘要该印什么

### 先定一条口径：名字和摘要**从不同时出现**

`agent/CollabRound.tsx:813`：

```ts
const line = summary ?? toolDisplayName(tool.name);
```

**二选一，不是拼接。** 摘要出得来就只印摘要；出不来（参数坏了 / 这个工具没登记）才退回中文
名。这一条决定了下面两件事：

- **摘要必须按 `action` 分开印。** 作者在协作栏读到的就是这一行。八个带 `action` 的工具如果
  只按工具名印，同一句「提议改章」会同时用在加一章和删一章上——而作者要的正是这两者的区别
  （「提议章」和「改章名」不是一回事）。
- **中文名不按 `action` 分，改成族名。** 它只在摘要出不来时露面，而那种时候 `action` 本来
  就可能是坏的或缺的；这时候印「提议删章」是在替模型编一件它没说过的事。`toolDisplayName`
  的签名只吃名字（不吃 args），保持这样即可，**不用为 T7 改它的形状**。

### 22 个工具一览

「摘要」一列写的是句式；`{…}` 是从 args 里取的值，反查的那几样照旧走现有的 lookup。

| 工具 | 中文名（兜底用） | 摘要 |
|---|---|---|
| `offer_directions` | 给几个方向 | `给了 N 个方向 · {标题} / {标题}`（已在，不动） |
| `search_manuscript` | 搜索正文 | `mode=keyword`：`搜索「{query}」`／带 `chapter_ids`：`在 N 章里搜索「{query}」`；`mode=semantic`：`按意思找了「{query}」`。**按 `mode` 分两句**，理由同 `action` |
| `find_style_examples` | 找文风样本 | 不动 |
| `read_timeline` | 读取时间点 | 不动 |
| `read_chapter` | 读取章节 | 不动 |
| `read_card` | 读取设定卡 | `读取设定卡 · {标题}`，后面按 `include` 追加 `· 历次改动`／`· 出场`／`· 别名和称谓`。四合一之后 `include` 是唯一能分辨这次读了什么的那一格，**必须进句子**（否则「甲」会报它掉出句子） |
| `read_plan_node` | 读取计划节点 | 不动 |
| `read_material` | 读取资料卡 | 不动 |
| `read_context_list` | 重算上下文清单 | 不动 |
| `read_writing_rules` | 读写作守则 | 去掉 `at` 那一格之后，句子里那句「（此刻）」跟着去掉 |
| `check_draft` | 检查草稿 | 不动 |
| `propose_text_change` | 提议改正文 | 按 `action` 四支：`insert_after`→`在第 N 段后插入`；`replace_range`→`替换第 N–M 段`；`delete_range`→`删除第 N–M 段`；`replace_exact`→`「{exact_text}」`。**措辞仍走 `changeList.ts` 的 `paragraphSpanLabel`**，不在这里另写一份（今天就是这么接的） |
| `propose_writing_rule` | 提议加写作守则 | 不动 |
| `propose_material` | 资料卡提议 | `add`→`提议新添资料卡「{title}」…`；`edit`→`提议改资料卡 · {标题} …`（两句都照今天原样搬过来） |
| `propose_chapter` | 章提议 | `add`→`提议新添一章「{title}」…`；`rename`→`提议改章名 · {章名}`；`move`→`提议挪章 · {章名} · …`；`remove`→`提议删章 · {章名}` |
| `propose_chapter_structure` | 章结构提议 | `split`→`提议拆章 · {章名} · …`；`merge`→`提议合并章 · …` |
| `propose_beat` | 节拍提议 | `add`／`move`／`set_range`／`remove` 各一句，照今天四个工具的原句 |
| `propose_beat_structure` | 节拍结构提议 | `split`／`merge` 各一句，同上 |
| `propose_time_point` | 时间点提议 | `add`→`提议加时间点 · {标题}`；`move`→`提议挪时间点 · {标题} · …`；`edit`→`提议改时间点 · {标题}`；`remove`→`提议删时间点 · {标题}` |
| `propose_plan_node` | 计划节点提议 | `add`→`提议建计划节点 · {标题} · …`；`edit_body`→`提议改描述 · {标题}`；`move`→`提议移计划节点 · {标题} · …`；`remove`→`提议删计划节点 · {标题}（带 N 个子节点）` |
| `propose_card` | 设定卡提议 | `set_description`→`提议改描述 · {卡片标签}`；`set_existence`→`提议改卡片在场区间 · {卡片标签} · …` |
| `propose_relation` | 关系提议 | `add`→`提议建关系 · {甲} ↔ {乙}`；`remove`→`提议删关系 · {关系现在的名字}` |

### 为什么族名写成「章提议」这种词

今天的名字（「提议改章名」「提议删章」）各自对着一个动作，合并后没有哪一个能代表四支。
兜底名要的是「这是哪一族工具」，不是「这一次干了什么」——后者由摘要说。**族名里保留
「提议」二字**：屏幕上「提议」意味着侧栏会长出一张待处理的卡，读工具没有这两个字
（这条区分是 `offer_directions` 那次定下来的，方向不是提议）。

### 一条必须一起改的：`action` 要进 `PARAM_NOT_IN_SENTENCE` 的反面

`action` 是**决定句子长什么样**的那一格，所以它天然满足「甲」（换个值句子就变）。
**不要**把它写进豁免表——真写进去，八个工具的 action 分支就全部失去守卫。

---

## 3. 三批各自 fe 要改什么

每一批的形状（`implement.md` §12）：be 先交后端 + 合同，fe 紧跟。fe 接力时照 be 收尾行里
那两格（消失的名字 / 新增的名字）改，不读 diff 猜。

### R1 · 资料卡 2→1、关系卡 2→1、时刻 4→1（−5）

消失：`propose_material_add` `propose_material_edit` `propose_relation_add`
`propose_relation_remove` `propose_time_point_add` `propose_time_point_move`
`propose_time_point_rename` `propose_time_point_remove`
新增：`propose_material` `propose_relation` `propose_time_point`

| 文件 | 改什么 |
|---|---|
| `agent/toolNames.ts` | 删 8 个键、加 3 个族名 |
| `agent/toolSummary.ts` | 8 个 `case` 收成 3 个，各自按 `action` 分支；`propose_relation_add` 的 `type` 要跟着改成 `relation_type`（T7 签名改了名） |
| `agent/toolSummary.test.ts` | `PARAM_NOT_IN_SENTENCE` 里那 8 个键换成 3 个；`IN_THE_PRD_TABLE` 里有 6 个这一批的名字（4 个时刻 + 2 个关系）要处理 |

**当场红的测试**（合同一提交就红，不用等 fe 动手）：

- `toolNames.test.ts`「合同里的每一个工具都查得到中文名」——报 3 个新名字
- `toolSummary.test.ts`「乙 · 合同里的每个工具，要么出得来句子……」——同上
- `toolSummary.test.ts`「「故意不进句子」名单里不许有合同上没有的工具名或参数名」——报 8 个过期豁免
- `toolSummary.test.ts`「合同得盖住 prd §3 那张表上的每一个工具」——报 6 个名字不在合同里（4 个时刻 + 2 个关系）
- `toolSummary.test.ts`「甲 · 合同里的每个参数都得对句子有影响」——`propose_relation` 的 `relation_type` / `action` 掉出句子

**这一批不碰**：`stepDescription.ts`（只认读工具）、`basisPart`（同上）、`glyphFor`（没有这三族的 case）。

### R2 · 计划节点 4→1、卡面 2→1、正文加 `action`（−4）

消失：`propose_plan_node_add` `propose_plan_node_move` `propose_plan_node_remove`
`propose_description_change` `propose_card_existence`
新增：`propose_plan_node` `propose_card`（`propose_text_change` 名字不变，加 `action`）

| 文件 | 改什么 |
|---|---|
| `agent/toolNames.ts` | 删 5 个、加 2 个 |
| `agent/toolSummary.ts` | 5 个 `case` 收成 2 个；`propose_text_change` 那一支加 `action` 分岔 |
| `agent/toolSummary.test.ts` | 两张表跟着改；`IN_THE_PRD_TABLE` 里有 5 个这一批的名字（`propose_description_change`、`propose_card_existence`、3 个计划节点） |

**注意一件已经定好的事**：`implement.md` §12 写死了**正文那一条只改工具参数，落库的
`target` 字段名一个不改**。所以 `changeList.ts` 的 `paragraphTargets`（读
`after_paragraph` / `replace_from` / `delete_from` / `head`）**一个字都不用动**——它读的是
落库形状，不是工具参数。`propose_description_change` 按目标拆回两处之后，
`changeList.ts` 里那几条注释会变成假话（丁类），跟着改。

**当场红**：同 R1 那五条（名字换成这一批的）。

### R3 · 章 6→2、节拍 6→2、`read_card` 四合一、搜索 3→2（−12）

消失：6 个 `propose_chapter_*`、6 个 `propose_beat_*`、`read_setting_card`
`read_card_versions` `read_appearances` `read_aliases_terms` `search_text` `semantic_search`
新增：`propose_chapter` `propose_chapter_structure` `propose_beat` `propose_beat_structure`
`read_card` `search_manuscript`

**这一批是唯一碰到「乙类」那三处没守卫的地方的**，也是最容易悄悄坏掉的一批：

| 文件 | 改什么 | 有没有测试会红 |
|---|---|---|
| `agent/toolNames.ts` | 删 18 个、加 6 个 | 有 |
| `agent/toolSummary.ts:144` | 12 个结构类 `case` 收成 4 个；读那一侧 4 个收成 `read_card`（按 `include` 追加）、2 个收成 `search_manuscript`（按 `mode` 分两句） | 有 |
| `agent/toolSummary.ts:384` `basisPart` | `read_setting_card` / `read_card_versions` / `search_text` 三个 case 要改 | **没有**——「参考了」那一行会整条消失，合同探针够不到 |
| `agent/stepDescription.ts:101` `READERS` | 6 个键（4 个读卡 + 2 个搜索）收成 2 个 | **没有**——退化成印一坨 JSON |
| `agent/stepDescription.ts:53` `MISSES` | `read_appearances` 那个键 | **没有** |
| `agent/CollabRound.tsx:760` `glyphFor` | `search_text` → `search_manuscript` | **没有**——⌕ 悄悄变 ▱ |
| `agent/toolSummary.test.ts` | 两张表大改；`IN_THE_PRD_TABLE` 里有 3 个这一批的名字（`search_text`、`read_setting_card`、`read_card_versions`） | —— |

**建议**：R3 落地时，**先给那三处没守卫的地方各补一条合同驱动的判据**（照
`toolNames.test.ts` 那条的写法：遍历合同的键，要求 `READERS` / `basisPart` / `glyphFor`
要么认得、要么在一张写明理由的豁免表上），再动名字。不然这一批改完，CI 全绿而屏幕上少了
三样东西——和 `offer_directions` 那次同一种口子，只是那次至少有测试会红。

### 三批都要做的一件

每批改完跑 `npm run verify`（`api:check` + typecheck + 全量 + build）和 `npm run e2e`。
`kind` 一个不改，所以 `changeList` / `liveTarget` / 撤回那几族**一条都不该红**——真红了说明
后端顺手改了落库形状，那是要退回去问的事，不是前端跟着改的事。

---

## 收尾

- 清单文件：本文件
- 全域 grep 口径：见 §0（名字从合同取，`grep -rnE` 扫 `frontend/`，含测试与 e2e）
- 认工具名的地方：**6 处硬依赖**（2 处有守卫、3 处没守卫、1 处写死常量）+ 3 张住在测试里
  的表 + 13 个文件的注释 + 18 个测试文件 + 1 个 e2e
- 按 action 分支的摘要：**要分**——屏幕上名字和摘要二选一（`CollabRound.tsx:813`），摘要是
  作者唯一读到的那一行；中文名不分，改成族名当兜底
