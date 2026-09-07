# 回合卡展开思考与工具轨迹

作者试用合并原型后，对着 `CollabThread` 的回合卡提的第三件事。与
`09-01-settings-trim-and-hot-refresh`（任务 A）、`09-01-provider-profiles`（任务 B）
并列，不并进它们，排期互不影响。

作者原话：

> 协作可以继续细化，其中调用工具也加上 · 工具：xxxx 调用工具读取 xxxx
> 添加思考部分。思考在一个 toggle block 里可以折叠
> 进一步打磨 TAP 交互界面的整体 UI。

## 1 · 事实基线（已核实，不要重查）

协调端交接了三条，我逐条在代码里对过。**其中一条要更正，而且更正的方向决定了这个
任务的形状。**

### 1.1 思考内容已经在磁盘上 —— 成立

`save_round`（`collab.py:167-170`）用 `ModelMessagesTypeAdapter.dump_json(messages)`
把整份 pydantic-ai 消息列表写进 `round.messages_json`，`ThinkingPart` 一起进去。
演示包实测的 part 分布 `{'thinking': 2, 'text': 2, 'tool-call': 5, 'tool-return': 5}`
由协调端提供，不重跑。

### 1.2 它在读取路径上被丢掉 —— 成立

`_assistant_text`（`collab.py:78-91`）第 88 行：

```python
if part.__class__.__name__ != "TextPart":
    continue
```

thinking 死在这一行。这是**存盘那条读路**。

### 1.3 「前端全文搜 thinking / reasoning 零命中」 —— **不成立**

`frontend/src/agent/` 有两条读路，不是一条：

| | 来源 | 入口 | 顺序信息 |
| --- | --- | --- | --- |
| **活的** | AG-UI 事件流 → assistant-ui 消息 | `buildRounds()`（`rounds.ts`） | 消息与片段**天然有序** |
| **存盘的** | `GET /agent/threads/{id}` | `parseStoredThread()`（`rounds.ts`） | 已被后端拍平 |

活的那条上，思考**很可能今天就已经到了前端**，是我们自己扔掉的：

- 后端装的 `ag-ui-protocol` 是 **0.1.21**，`pydantic_ai.ui.ag_ui` 的阈值是
  `REASONING_VERSION = (0, 1, 13)`（`_utils.py:25`）——已过阈值，适配器发的是
  `REASONING_*` 事件，且 `dump_messages` 会把 `ThinkingPart` 作为 `ReasoningMessage` 带出去。
- 前端 `@ag-ui/core@0.0.58` 的 `EventType` 里 `REASONING_*` 一族齐全（61 处引用，
  `THINKING_*` 已标 `@deprecated`）。**两侧协议对得上。**
- `@assistant-ui/react-ag-ui` 的 `useAgUiRuntime` 默认 `showThinking: true`
  （`useAgUiRuntime.js:23`、`conversions.js:437` 两处都是 `?? true`，
  `CollabThread.tsx:99` 没传这个参数、全 `src/` 搜不到它）。
- 片段是 `RunAggregator` 出的：`run-aggregator.js:154-188` 收 `REASONING_*` 事件，
  `:475-540` 那个循环按 `partOrder`（事件到达序）排片段，`:487-489` 产出
  `{ type: "reasoning", text }`。reasoning 片段与文本段**同处一条 assistant 消息**。
- 而 `rounds.ts` 的 `textOf`/`toolsOf` 只认 `type === "text"` 与 `type === "tool-call"`，
  reasoning 片段被静默滤掉。**`rounds.test.ts:110` 就是钉住这个丢弃行为的测试**
  （「认不出的片段不影响别的片段」，喂的正是 `part({ type: "reasoning", text: "..." })`）。

**这一条本来引错了路。** 原文写的是 ~~`conversions.js:537-566` 把 `role === "reasoning"`
的消息转成 `content: [{ type: "reasoning", text }]`~~——行号没错，但那是
`fromAgUiMessages` 的**快照路**，全包只有 `AgUiThreadRuntimeCore.js:1075` 一个调用点，
只由 `MESSAGES_SNAPSHOT` 触发，而这个事件在 `pydantic_ai/ui/` 下一处都搜不到：
**我们的后端从不发它，对我们而言那条路是死的。** 波 0 实测更正，改引上面的流式路。

两条路的**产出形状不同**，这不是同一件事的两种写法：

| | 入口 | 触发它的事件 | reasoning 落在哪 |
| --- | --- | --- | --- |
| 快照路（**我们不走**） | `fromAgUiMessages`（`conversions.js:436`，reasoning 分支 `:537-566`） | 只有 `MESSAGES_SNAPSHOT` | **单独成一条新的 assistant 消息**，`content` 里只有它自己 |
| 流式路（**我们走这条**） | `RunAggregator`（`run-aggregator.js:154-188` 收，`:475-540` 排，`:487-489` 出） | `REASONING_*` 逐个事件 | 与文本段**同处一条消息**，按发生序 |

因此 **`segmentsOf` 只按流式路写**：遍历 `message.content` 认 `type === "reasoning"`。
不给快照路加分支——那条路后端不触发，加了就是一段永远跑不到、也没法证伪的代码。

结论：活的那条路上思考离界面只差一个判断；被丢的地方在**我们的代码**里，不在协议里。
**这条已由波 0 实测确认**（`frontend/src/agent/agUiReasoning.test.tsx`：喂照抄
`_thinking_0_13.py` 真实发送序的事件，消息 `content` 是 `["reasoning","text"]`，
再交给今天的 `buildRounds`，`answer` 只剩文本、思考不见了），不再是静态论证。
~~唯一没证到的是 L1——模型真的回可见思考文本，见 `implement.md` 波 0 结论「还是没证的」。~~
**L1 也已闭合（2026-09-02 真模型探针）**：`ThinkingPart.content` 非空，思考与文本在
同一条 assistant 消息里，到前端就是流式路的形状（正面印证了上面「只按流式路写」）；
DeepSeek 实际回的字段名是 `reasoning_content`。结论存档在 `implement.md`
「L1 · 探针结论」。**这条链现在整条都是实测过的。**

### 1.4 工具轨迹是纯显示工作 —— 成立，但界面现状比派工单描述的更糟

`agent.py:25-28` 采集 `{name, arguments, result}`；`save_round` 写进独立的 `tool_call`
表（`collab.py:193`）；`load_thread` 投影成 `toolCalls`（`collab.py:135`），键名是
`{name, args, result}`（`collab.py:122-127`，**入库叫 `arguments`，出库叫 `args`**）。

界面上不是「折叠成一句『工具 5』」那么简单：展开之后
`CollabThread.tsx:352-357` 把 `tool.args` 和 `tool.result` **原样 JSON 打进 `<pre>`**。
读一章的返回是整章段落的 JSON，一张卡能撑满几屏。

## 2 · 目标形状（作者已定：按时间线交错）

两种摆法给作者选过，他选了交错：

```
┌─ 回合 ────────────────────────┐
│ 你：测试，调用所有工具        │
│                               │
│ ▸ 思考 (2 段)  ············ 展开│
│                               │
│ · 工具：read_outline           │
│   读取 大纲/第三章             │
│ · 工具：read_manuscript        │
│   读取 正文 1200-1800 字       │
│ · 工具：list_characters        │
│   读取 人物名册                │
│                               │
│ ▸ 思考 (1 段)  ············ 展开│
│                               │
│ 我看了第三章……（正文）        │
└───────────────────────────────┘
```

**按 agent 真实发生的顺序渲染。** 思考块出现在它真实发生的位置，每块各自可折叠，
默认折叠。作者要看的是「先想了什么才去调工具、调完又想了什么」——拍平成一坨正好
丢掉这条信息。

## 3 · 每个工具的摘要句式（`· 工具：xxx` 的后半句）

**不许把 args 原样 JSON 打到界面上。** 十五个工具逐个写死句式：

（下表里的 `agent.py` 不带行号是**故意的**：原先写的 `agent.py:56-84` 和下面
`read_chapter` 那张表的 `agent.py:61-67`，在后端加了 `read_timeline` 之后一起指错了
地方——两处在同一笔提交里同时腐烂。工具函数按 `@target.tool` 的名字去文件里搜，比行号
活得久。）

| 工具 | args 形状（`agent.py`） | 后半句 |
| --- | --- | --- |
| `search_text` | `{keyword, chapter_ids}` | `chapter_ids` 空 → `搜索「{keyword}」`；非空 → `在 {n} 章里搜索「{keyword}」` |
| `read_chapter` | `{chapter_id, paragraph_start, paragraph_end}` | 见下 |
| `read_setting_card` | `{title_or_id}` | `读取设定卡 · {title_or_id}` |
| `read_plan_node` | `{title_or_id}` | `读取计划节点 · {title_or_id}` |
| `read_material` | `{title_or_id}` | `读取资料卡 · {title_or_id}` |
| `read_timeline` | `{at}` | 见下 |
| `read_card_versions` | `{title_or_id, at_ids}` | 见下 |
| `read_context_list` | `{chapter_id, beat_id, selection, at}` | 见下 |
| `propose_text_change` | `{chapter_id, anchored_text, new_text, rationale}` | `提议改 {章节名} · 「{anchored_text}」`；见下 |
| `propose_description_change` | `{target, new_description, rationale, at}` | 见下 |
| `propose_time_point_add` | `{parent_id, after_id, title, description, rationale}` | 见下 |
| `propose_time_point_move` | `{id, parent_id, after_id, rationale}` | 见下 |
| `propose_time_point_rename` | `{id, title, description, rationale}` | `提议改时刻 · {时刻标题}`；见下 |
| `propose_time_point_remove` | `{id, rationale}` | `提议删时刻 · {时刻标题}`；见下 |
| `propose_card_existence` | `{id, exists_from, exists_until, rationale}` | `提议改卡片在场区间 · {卡片标签}`；见下 |
| `propose_plan_node_add` | `{line_id, parent_id, after_id, title, body, rationale}` | `提议建计划节点 · {标题} · {在「上级」下／在最外层} · {排在「谁」之后／排在最前}` |
| `propose_plan_node_remove` | `{id, rationale}` | `提议删计划节点 · {标题}（带 N 个子节点）` |
| `propose_plan_node_move` | `{id, after_id, rationale}` | `提议移计划节点 · {标题} · {排在「谁」之后／排在最前}` |
| `propose_relation_add` | `{a_id, b_id, type, description, rationale, directed}` | `提议建关系 · {甲} ↔ {乙}` |
| `propose_relation_remove` | `{id, rationale}` | `提议删关系 · {关系现在的名字}`（`relationLabel`，形如 `沈砚 →怀疑→ 程录事`） |
| 未登记的工具名 | — | **只写工具名，后半句留空**；不许编 |

建关系与删关系那两行的写法**故意不同**。`propose_relation_add` 发生在关系还不存在的那一刻，
手里只有两端的概念 id，只能报两端，所以是 `{甲} ↔ {乙}`；`propose_relation_remove` 指的是一张
已经在册的卡，它在别处已经有名字了（`model.ts` 的 `relationLabel`），摘要行用那个名字——
**同一张卡在两处不能叫两个名字**。为了让删的那一行也印成 `{甲} ↔ {乙}`，就得为它单开一个查两端
的查表，换来一个信息更少、且和界面别处对不上的名字，不划算。

`propose_plan_node_remove` 的 `N` 是**整棵子树的后代数、不含自己**，对齐后端
`change_set.py` 里 `plan.node.remove` 的 `descendants`（BFS 铺开全部层级，不只直接子女）。
`N` 为 0、或节点已不在树上查不到数时，**整块括号不印**——那半句存在的理由只有一个：
警告这一删会连带整棵子树。

`propose_plan_node_add` 和 `propose_plan_node_move` 这两行**写出落在哪儿，和时刻那一族
（`propose_time_point_add` / `propose_time_point_move`）写成同一个样子**。这是作者定的：
不写落点，一轮里三笔「建计划节点」除了标题就长得一模一样，作者看不出哪一笔落在哪儿。
缺省时那两句是**「在最外层」「排在最前」**，和时刻那边的「在顶层」「到顶层」**故意不同**，
也是作者定的——没有上级的计划节点不在整棵树的顶上，它挂在那条脉络下面的最外一层，写
「顶层」会让人以为它跑到脉络外面去了。

**落点三截里只写两截：`line_id` 留在句子外。** `parent_id`（上级）和 `after_id`（排在谁
后面）存的是计划节点 id，查得到标题；`line_id` 存的是脉络 id，而这一侧没有脉络的查表
（`toolSummary.ts` 的 `LookupCardLabel` 认概念、关系、计划节点，不认脉络），印出来只会是
一串裸 id——一行字里夹一串 ULID，比少说一截更糟。三截仍然由变更清单那一格完整显示。

移那一行**没有「在「谁」下」那一截**，不是为了和建那一行对称少写了：`propose_plan_node_move`
的参数里压根没有 `parent_id`，它只在同一层里换位置，编一截出来就是替一件不会发生的事说话。

`read_chapter` 的四种情况（`agent.py` 里 `read_chapter_tool` 的区间语义是半开
`[start, end)`）：

| 存下来的 args | 实际读了 | 后半句 |
| --- | --- | --- |
| 两端都是 `null` | 整章（上限 100 段） | `读取 {章节名}` |
| `start=s, end=e` | `[s, e)` | `读取 {章节名} 第 {s+1}–{e} 段` |
| `start=s, end=null` | `[s, s+100)` | `读取 {章节名} 第 {s+1} 段起` |
| `start=null, end=e` | `[0, e)` | `读取 {章节名} 前 {e} 段` |

**段号用 1 起、闭区间显示**（`s+1` 到 `e`），因为存的是 0 起半开区间，直接印
`第 {s}–{e} 段` 会把同一组段落说成另一组。这两种写法覆盖的是同一批段落，换算在
渲染层做一次。

`{章节名}` 由前端拿 `chapter_id` 到已加载的作品树里换。**换不到就原样显示 id**，
不留空、不写「未知章节」。代价写在 `design.md` §4.3：章节改名后回看历史轮次，
显示的是**现在**的名字，不是当时的名字。

`read_timeline` 的四种情况（`agent.py` 里 `read_timeline_tool` 的 `at` 是可选的
`str | None`，缺省就是「列出整条时间轴」）：

| 存下来的 args | 实际读了 | 后半句 |
| --- | --- | --- |
| 没有 `at`（缺 / `null` / `undefined`） | 整条时间轴 | `读取时间轴` |
| `at: "origin"` | 起点那个虚拟时刻 | `读取时刻 · 初始` |
| `at: "<时刻 id>"` | 那一个时刻的聚合详情 | `读取时刻 · {时刻标题}` |
| `at` 在场但不是字符串、或是空串 | — | **只写工具名，后半句留空** |

`"origin"` 是后端定死的一个小写记号（`agent_tools.py` 里 `origin_point` 出的那条
`{"id": "origin", "title": "初始"}`），真实时刻 id 是大写 Crockford base32 的 ULID
（`ids.ts` 的字母表里没有小写字母），所以这一支**按字母表就撞不上**真 id，不是靠运气。
界面上写「初始」而不是「origin」，因为作者在时间轴上看见的就是「初始」两个字。

`{时刻标题}` 和 `{章节名}` 同一套规矩：由前端拿时刻 id 到已加载的时间轴里换，
**换不到就原样显示 id**，不留空、不写「未知时刻」；代价同样是 `design.md` §4.3 那一条
（时刻改名后回看历史轮次，显示的是现在的名字）。

`read_card_versions` = **按若干时间点取一张卡的多版本**（`08-25-agent-conversation-tools`
的 prd 批 4，作者 2026-09-06 裁「两个都建」）。`title_or_id` 和 `read_setting_card`
同名同义；`at_ids` 是**一组**时刻 id，可缺省：

| 存下来的 args | 实际读了 | 后半句 |
| --- | --- | --- |
| 没有 `at_ids`（缺 / `null`），或空数组 | 这张卡自己真的变过的那几刻 | `读取设定卡版本 · {title_or_id} · 变过的每一刻` |
| `at_ids` 是非空数组 | 那 `n` 个时刻上各自在效的那一版 | `读取设定卡版本 · {title_or_id} · {n} 个时刻` |
| `at_ids` 在场但不是数组 | — | **只写工具名，后半句留空** |
| `title_or_id` 缺 / 不是字符串 / 空串 | — | **只写工具名，后半句留空** |

空数组和缺省折进同一句，抄的是 `search_text` 的 `chapter_ids`：两种写法后端读回来
是同一批版本，界面上说成两句话只会让作者以为发生了两件事。

**印的是个数，不是把时刻标题逐个列出来。** 一轮里 `at_ids` 常常有五六个，逐个印
标题会把一行撑成一段（同 §3.1 那条界线）。个数本身就是定位：它说的是「这一次翻了
几刻」。前缀写「设定卡版本」而不是「卡版本」，因为分版本的只有概念卡和关系卡，
界面上这两样一直合称「设定卡」（同 §3.1 `propose_description_change` 的前缀）。

`read_context_list` = **重算本轮上下文清单(焦点, 此刻)**（同上，批 4）。四个参数
**全是定位**，四个都在句子里说话。整句是各节按顺序用 ` · ` 接起来：

| 这一节 | 在场 | 缺 / `null` |
| --- | --- | --- |
| 章 | `{章节名}` | `chapter_id` 是必填：缺了**只写工具名** |
| 节拍 | `「{节拍标题}」这一节拍` | **整节不出**——焦点就是整章 |
| 选区 | `「{选区}」` | **整节不出**——光标停在某处，没有选中字 |
| 此刻 | `在「{时刻标题}」`（`at: "origin"` → `在「初始」`） | **整节不出** |

四节都在的完整样子：

```
重算上下文清单 · 第三章 青绫纸 · 「未拆的信」这一节拍 · 「名册上第三十七行被墨点过…」 · 在「青绫抵司」
```

三个可缺省的槽里，任何一个**在场但不是字符串、或是空串** → 只写工具名。这和「缺省」
不是一回事：缺省是「本来就没有这一节」，在场却说不出话是「args 没存住」，替它编一
句就是在说一件不会发生的事（同 `placementClause` 抬头那条）。

「节拍」和「选区」的措辞不是新发明的，抄的是 `contextList.ts` 里
`{章节名} ·「{节拍标题}」这一节拍` 那一处——同一件东西在两处各写一遍，迟早长歪。
`{节拍标题}` 走和 `{章节名}` / `{时刻标题}` 同一套规矩：由前端拿 `beat_id` 到已加载
的作品树里换，**换不到就原样显示 id**，代价同样是 `design.md` §4.3。`{选区}` 和
`anchored_text` 同一套：压掉空白、截到 12 个字、末尾补一个 `…`。

**`at` 缺省这一支和 `propose_description_change` 不同，别照搬。** 那边缺省是「初始」，
因为后端那一行明写着 `at_id = None if at in (None, "origin") else at`；这边的后端
还没写，缺省归到哪一刻**前端不知道**。不知道就不说——印一句「在「初始」」而后端其实
按最新时刻算，那是编，比留空更糟（§3 开头那条）。`"origin"` 在场是另一回事：那是
后端定死的记号，印「初始」有据可依。后端落地之后若确认缺省就是初始，把这一节的缺省
支改成 `在「初始」` 是一行的事。

**`word_budget` / `cap` 不在签名里**，所以也不在这张表上：那是宿主侧的旋钮，agent
不传。

**`selection` 按「选中的那段文字」读。** 它要是一对偏移量而不是文字，句子会退回只写
工具名（`requiredString` 那一支）——不会印出一行数字来冒充选区。这一条同样等后端落地
时核。

**摘要行是定位，不是内容。** `new_text` / `new_description` / `rationale` 一律**不进**
这一行：那三样由变更清单那一层完整显示，而且它们常常是整段话——塞进摘要就是把一行
撑成一段。反过来，`chapter_id`、`anchored_text`、`target`、`at` 都是定位，**都得在
句子里说话**。

之所以印锚点而不是只印章节名：模型一轮里常常在同一章提三笔，只印章节名的话作者看到
的是三行一模一样的字，分不出哪一行提的是哪一处。

`propose_text_change` 的后半句是 `提议改 {章节名} · 「{anchored_text}」`：

| 存下来的 args | 后半句 |
| --- | --- |
| `chapter_id` + 非空 `anchored_text` | `提议改 {章节名} · 「{anchored_text}」` |
| `anchored_text` 超过 12 个字 | 截到前 12 个字，末尾补一个 `…`（U+2026，**一个字符**，不是三个点） |
| `chapter_id` 或 `anchored_text` 缺 / 不是字符串 / 空串 | **只写工具名，后半句留空** |

截断按**字**数（`Array.from(s).length`）不按 UTF-16 长度，否则表情和生僻字会被劈成
半个码位，印出来是一个方框。锚点里的换行和制表符先各换成一个空格、连续空白压成一个，
再截断——单行布局里塞进真换行会撞坏排版。`{章节名}` 和 `read_chapter` 同一套规矩
（换不到就原样显示 id）。

`propose_description_change` 的前缀由**反查到的是什么**决定，不由 AI 在 `target.kind`
里报的词决定（后端在波 B 之后也不再信它）：

| `target.id` 在作品树里查到的 | 后半句 |
| --- | --- |
| 概念卡 | `提议改设定卡描述 · {概念标题} · 在「{时刻标题}」` |
| 关系卡 | `提议改设定卡描述 · {关系标签} · 在「{时刻标题}」` |
| 计划节点 | `提议改计划节点描述 · {节点标题}` |
| 查不到，但 AI 报的 kind 认得（`concept` / `relation` / `plan.node`） | 同上，`{标题}` 位置原样显示 id |
| `target` 不是 dict、或没有非空字符串 `id`；或查不到且报的词也不认得 | **只写工具名，后半句留空** |

`{关系标签}` 用的是关系卡在别处已经在用的那一套（`relationLabel`），不另写一份，
否则两处会各自漂。

`at` 说的是「改哪一刻的这张卡」，缺省或 `"origin"` 都是「初始」——这一点和
`read_timeline` **不同**：那边缺省是「整条时间轴」，这边缺省是「初始」，因为后端
（`agent_tools.py` 里 `at_id = None if at in (None, "origin") else at`）就是这么归的。
`at` 在场但不是字符串、或是空串 → 只写工具名。**计划节点那一支不印时刻**，因为后端
只在卡片描述那一支读 `at`，计划节点根本不读它——印出来就是在说一件不会发生的事。

### 结构族那五个提议工具

界线还是上面那条：句子说的是**这一笔提在哪儿**（定位），不是**它提成什么**（内容）。
这一族比 `propose_text_change` 更需要定位——作者一轮里可能连着看见「加时刻」「挪时刻」
「改时刻」三笔，句子里只有工具名的话，面板上就是三行一模一样的字。五个工具都有
`rationale`，五个都**不进**句子（同上面「摘要行是定位，不是内容」那条）。

`{时刻标题}` 在这一族里一律走同一条规矩，三个时刻槽（`id` / `parent_id` / `after_id`）
不分彼此：`"origin"` → `初始`；别的拿 id 到已加载的时间轴里换，**换不到就原样显示 id**
（同 `read_timeline` / `read_chapter`，代价同样是 `design.md` §4.3）。

`propose_time_point_add` = `提议加时刻 · {title} · {挂在哪儿} · {排在哪儿}`。新的这一刻
**还没有 id**，所以主语只能是 `title`：缺 / 不是字符串 / 空串 → 只写工具名。

| 槽 | 缺 / `null` | 非空字符串 | 在场但不是字符串、或是空串 |
| --- | --- | --- | --- |
| `parent_id` | `在顶层` | `在「{时刻标题}」下` | **只写工具名** |
| `after_id` | `排在最前` | `排在「{时刻标题}」之后` | **只写工具名** |

```
提议加时刻 · 雨夜之后 · 在「青绫抵司」下 · 排在「初始」之后
```

**缺省那一支和 `read_context_list` 的三个可缺省槽不是一回事，别照搬。** 那边缺省是
「没有这一节」，整节不出现；这边缺省是**另一件事**——挂在顶层、排在最前，两句话都有据
可依（后端就是这么归的），有话可说。而「在场却说不出话」两边同一条：那是 args 没存住，
替它编一句「在顶层」，说的是一件不会发生的事。

`propose_time_point_move` = `提议挪时刻 · {时刻标题} · {挪到哪儿} · {排在哪儿}`。主语是
`id` 换来的**旧标题**——这个工具压根没有 `title` 参数；`id` 缺 / 不是字符串 / 空串 →
只写工具名。两个可缺省槽和 `add` 同形，只有 `parent_id` 那两句改用「到」而不是「在」，
因为这一笔说的是**往哪儿去**：

| 槽 | 缺 / `null` | 非空字符串 | 在场但不是字符串、或是空串 |
| --- | --- | --- | --- |
| `parent_id` | `到顶层` | `到「{时刻标题}」下` | **只写工具名** |
| `after_id` | `排在最前` | `排在「{时刻标题}」之后` | **只写工具名** |

`propose_time_point_rename` / `propose_time_point_remove` 只说**动的是哪一刻**：
`提议改时刻 · {时刻标题}` / `提议删时刻 · {时刻标题}`，标题都由 `id` 换来，`id` 缺 /
不是字符串 / 空串 → 只写工具名。

**改名那一支印的是旧名字，这是故意的。** 提议还没落地，作者眼前的时间轴上还是旧名字；
摘要行要是已经在说新名字，他找不到那一刻在哪儿。`title` 和 `description` 在这里都是
内容，归变更清单——这和 `propose_time_point_add` 的 `title` **相反**，而那一条的理由是
「那时还没有 id，标题是它唯一的身份」，改名这边 id 把定位说完了。

`propose_card_existence` = `提议改卡片在场区间 · {卡片标签}`。`{卡片标签}` 按 `id` 反查，
走的是 `propose_description_change` 那同一个查表（概念卡用标题、关系卡用 `relationLabel`），
**查不到、或查到的标签是空串，就原样显示 id**。这里没有 `propose_description_change` 那种「反查落空就退回 AI 报的
kind」的分支：那个工具靠 `target.kind` 挑前缀，这个工具按 id 寻址，前缀只有一个。

`exists_from` / `exists_until` **不进**这一行：那是新值本身，是内容，而且是两个时刻 id，
印出来就是一行 id。**这两个和 `propose_description_change` 的 `at` 不一样，别照搬**——
那个 `at` 说的是「在改哪一刻的版本」，是定位；这两个是这一笔要改成的东西。

## 4 · 验收判据

每条都写成「让 X 发生，测试必须红」。做不到证伪的判据不算判据。

### 顺序与内容

1. **交错顺序来自真实发生序**：构造一轮 `thinking → tool-call → thinking → text`
   的 `messages_json`，投影出的有序流必须是这四项同序。
   *证伪*：把后端投影改成「先出全部 thinking 再出全部 tool」，这条必须红。
2. **每块思考独立成块**：上面那一轮渲染出**两个**思考 toggle，不是一个合并的。
   *证伪*：把两块 thinking 合并成一块，这条必须红。
3. **默认折叠**：初次渲染时思考正文不在文档里（`queryByText` 为 null），点开后在。
   *证伪*：把默认 `open` 改成 `true`，这条必须红。
4. **活的那条路也有思考**：给 `buildRounds` 喂一条含 `{type:"reasoning"}` 片段的
   assistant 消息，产出的轮次里有对应的思考段。
   *证伪*：把 `rounds.ts` 里认 reasoning 的那个判断删掉，这条必须红。
   *注*：`rounds.test.ts:110` 现有那条「认不出的片段不影响别的片段」要改写，
   因为它钉的正是今天的丢弃行为——**改写它的理由要写进测试注释**，不许默默改绿。
5. **工具摘要不是 JSON**：`read_chapter` 那次调用渲染出 `读取 {名} 第 6–105 段`，
   且卡片里**不出现** `paragraph_start` 这个字符串。
   *证伪*：把摘要函数改回 `JSON.stringify(args)`，这条必须红。
6. **未登记的工具不编话**：喂一个 `name: "some_new_tool"` 的调用，渲染出工具名，
   不渲染任何后半句，不抛异常。
   *证伪*：给未登记分支加一句兜底文案，这条必须红。

### 降级（硬约束 1）

7. **`messages_json` 解不开时这一轮仍然画得出来**：喂一份坏的 `messages_json`，
   该轮仍返回、仍标 `assistantTextUnavailable`、界面仍显示这一轮并说明读不出来。
   *证伪*：把解析失败改成抛异常穿透，这条必须红（现在是 `collab.py:79-81` 的
   `return "", True`）。
8. **解不开时工具轨迹不跟着消失**：同一份坏的 `messages_json`，但 `tool_call` 表里
   有 3 条记录 —— 投影出的工具调用仍是 3 条。
   *证伪*：把降级分支里的表回落删掉，这条必须红。
   **这条是新投影引入的风险**：今天工具来自表，解析失败只丢回答；改成从
   `messages_json` 解析之后，不做回落就会连工具一起丢，比现在更差。
9. **`assistantText` 与有序流不会各说各话**：任一轮里，有序流中全部文本段拼起来
   必须等于 `assistantText`。
   *证伪*：让后端的两处分别计算（而不是一处派生），构造一轮让它们不一致，这条必须红。

### 安全（硬约束 2）

10. **新投影带不出 key**：把 key 配成一个可搜索的哨兵串，跑一轮（打桩服务商），
    断言 `GET /agent/threads/{id}` 的**整份响应体文本**里不出现该串。
    *证伪*：在投影里随便塞一个字段带上 key，这条必须红。
    这条要覆盖新增的思考段与工具段，不只是旧字段。

## 5 · 硬约束

### 5.1 降级路径不许丢

见判据 7、8。多解析了思考不能变成抛异常 / 白屏。

### 5.2 密钥五条，原文照抄，一条不打折

- API key **绝不写入 `.navelstar` 作品包**，因此也绝不会进历史版本快照。
- key 回给前端时必须遮蔽（只回「已配置」或末四位），不回明文。
- **任何日志、错误信息、协作记录里都不许出现 key。**
- 作者会把作品包发给别人——这是这条约束的由来，不是洁癖。
- 界面上任何地方都不许显示明文，不许把 key 写进任何本地缓存或作品包。

这次尤其要紧：本任务做的事就是「把原始消息流的更多部分投影到界面上」，正是最容易
顺手带出不该带的东西的改动。逐字段的论证写在 `design.md` §5。

### 5.3 思考内容属于作者自己的作品数据

里面会引用他的正文。按现有协作记录一样对待：不额外外传、不额外落盘到包外。
特别是**不许为了调试把思考打进后端日志**——那等于把作者的正文写进日志。

## 6 · 「进一步打磨 TAP 整体 UI」：候选清单，只列不做

作者这句是开放的。下面是读代码时看到的、具体的、能一句话说清的界面问题。
**一条都不动**，等作者逐条批。

| 编号 | 现在什么样 | 问题 | 改成什么样 |
| --- | --- | --- | --- |
| C-U1 | 工具返回原样 JSON 打进 `<pre>`（`CollabThread.tsx:355-357`） | 读一章的返回是整章段落的 JSON，一张卡撑满几屏，作者要找的那句话埋在里面 | 默认只显示一行摘要（命中几段 / 读了多少字），「看原始返回」再展开 |
| C-U2 | 工具参数原样 JSON（`:352-354`） | 同上，且参数是给模型看的形状不是给人看的 | **本任务 §3 已覆盖**，列在这里是让作者知道它不用单独批 |
| C-U3 | 一个按钮同时收着「本轮上下文清单」和「agent 调过的工具」两节（`:316-324`） | 作者只想看工具时，被迫连清单一起展开 | 两节各自可折叠，或工具那节默认展开 |
| C-U4 | 进行中只有一句「协作 · 正在读作品…」（`:298`） | 不说在读什么；一轮调五个工具时界面十几秒没有任何变化 | 把当前正在跑的那次工具调用的摘要句显示出来 |
| C-U5 | 回答是 `whitespace-pre-wrap` 纯文本（`:312-314`），全仓无任何 markdown 依赖 | 模型回的列表和强调原样显示成 `-` 和 `**` | 引入 markdown 渲染，或在提示词里要求纯文本（两条路代价不同，要作者定） |
| C-U6 | 后端投影里有 `createdAt`（`collab.py:132`），`parseStoredThread` 根本没读 | 回看历史时没有任何时间信息，多轮之间分不清先后与间隔 | 卡片上显示这一轮发生的时间 |

## 7 · 非目标

- 不改重试、不改「此刻」、不改焦点、不改上下文清单的生成。
- 不动 `tool_call` 表的写入路径（见 `design.md` §2.4：它继续写，作为降级来源）。
- 不做 §6 里的任何一条。
- 不改 `settings.py:74` 的遮蔽，不开任何例外。
