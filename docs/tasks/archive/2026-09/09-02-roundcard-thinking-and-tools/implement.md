# 施工 · 回合卡展开思考与工具轨迹

读序：`prd.md` → `design.md` → 这份。

分工不变：**后端实现 Pi，前端实现 Claude；前端评审 Pi，后端评审 Claude。**
每波一个 worktree，从 `the-agent-proposes` 开子树，任务书写死基线 sha。

## 授权范围（2026-09-02）

**波 0 已跑完，结论作者收了。波 1–5 全部放行，按原计划开工。**

历史记录（不删，说明这份文件为什么长这样）：
~~作者只授了波 0。波 1 到波 5 一律不许开工、不许派 worker。~~
那一天的限制是「等结论」不是取消，所以波 1–5 的内容当时原样留着；现在照着往下跑。

**另有一次性真模型探针**，闭合波 0 自己划出的 L1 缺口（模型真的回可见思考文本）。
它**不算波 1–5 的一部分**：单独一棵小树，跑完就收，不进这条施工线。

## 波 0 · 把 PRD §1.3 从论证变成事实（前端，最小代价）

`design.md` §8 说明了为什么它排最前：结论会改后面的形状。

做法：在 `frontend` 现有测试环境里，喂一条 `role === "reasoning"` 的 AG-UI 消息
走 `@assistant-ui/react-ag-ui` 的转换，断言它出来是
`content: [{ type: "reasoning", text }]`。**用它自己的转换函数，不要起服务、不要
连真模型。**测不到就退一步：直接查 `node_modules` 里 `conversions.js` 的当前实现
并把结论连同版本号写进本文件。

### 这条事实是一条链，别把一环当成整条

要证的是「思考今天已经到了前端，是我们自己扔的」。它是四环：

| 环 | 内容 | 好不好证 |
| --- | --- | --- |
| L1 | 后端适配器真的发 `REASONING_*` 事件 | 静态已核（版本过阈值）；实测要跑真模型，**这一波不做** |
| L2 | `@ag-ui/core` 认这些事件，产出 `role: "reasoning"` 的消息 | 可查源码 |
| L3 | `@assistant-ui/react-ag-ui` 把它转成 `{type:"reasoning", text}`，且 `showThinking` 默认 true | **可直接测** |
| L4 | 该片段确实进到 `buildRounds` 看到的 `message.content` | 部分可测 |

**报「成立」之前必须点名哪几环证了、哪几环还是假设。** 只测了 L3 就报「思考已经到
前端了」，那是把一环说成整条——下一个人照着它去实现，发现不成立时已经写完了。

产出：一行结论 + **逐环的处置**（每环写：证了 / 没证，依据是 `文件:行` 还是测试名），
写回本文件「波 0 结论」一节。

- 全链成立 → 波 2 照做（**但要等作者放行**）。
- 某一环不成立 → 波 2 的判据 4 顺延，**顺延不是取消**：写清楚顺延到哪、缺什么。

这一波**不改产品代码**。允许新增一个测试文件（它是取得结论的手段），但：
不改任何现有产品模块、不改任何现有测试、不动 `rounds.ts` / `CollabThread.tsx`。
新增的测试必须是**真守卫**——第三方那个转换哪天改了，它要红。

## 波 1 · 后端有序段流（Pi）

`backend/collab.py`。

1. `_assistant_text` 改成 `_project_response(messages_json) -> (segments, unavailable)`：
   按 `design.md` §2.1 的形状产出有序段流，call/return 按 §2.3 配对。
2. `load_thread` 里：`segments` 进投影；`assistantText` 与 `toolCalls`
   **从 `segments` 派生**（§2.2），不许各算各的。
3. 降级（§3）：解不开时 `segments` 从 `tool_call` 表回落，`assistantTextUnavailable: true`。
4. OpenAPI schema 里加 `segments`，让 `api:check` 能生成前端 DTO。

**判据 1、7、8、9、10**（PRD §4）。每条配一次实跑证伪，把红的 `file:line` 原文
写进收工消息。特别是 7 和 8 必须是**两条独立测试**（`design.md` §3 说明了为什么）。

边界：`tool_call` 写路径一个字不改；`settings.py` 不动；`app.py` 只在需要暴露
新字段时动，不改别的。

**不许把 thinking 打进日志**（`design.md` §6）；解析失败的错误信息里不许带
`messages_json` 的任何片段。

验证：`ruff check backend`、`mypy backend`、`python3 -m pytest backend/tests` 全绿。

## 波 2 · 前端数据层合流（Claude）

`frontend/src/agent/rounds.ts` + `contract.ts`。

1. `RoundSegment` 类型；`Round` 加 `segments`。
2. `segmentsOf(message)` 按 `content` 原序产段，认 `type === "reasoning"`（§4.1）。
3. `tools` / `answer` 改为从 `segments` 派生。
4. `parseStoredThread` 读 `segments`，**字段缺失回落到今天的行为**（§4.2）。
5. `contract.ts` 加两条 `Assert`：后端 `segments` 的 DTO、assistant-ui 的
   reasoning 片段类型（§7）。

**波 0 划出的两条限定，照做：**

- **只按流式路的形状写。** `segmentsOf` 遍历 `message.content` 认
  `type === "reasoning"`——这对流式路成立且已实测（`agUiReasoning.test.tsx`）。
  **不要为快照路加分支**（那条路 reasoning 单独成一条 assistant 消息，
  由 `fromAgUiMessages` 产出，只有 `MESSAGES_SNAPSHOT` 触发，我们后端从不发）。
  加了就是一段永远跑不到、也没法证伪的代码。
- **`segments` 要跨消息累加到轮。** 一轮里 assistant 消息可能不止一条
  （`buildRounds` 按 user 消息切轮），`tools` / `answer` 今天就是跨消息累加的，
  `segments` 必须同样——否则只拿到最后一条消息的段，前面的思考和工具全丢。
  这一条要有自己的测试：**一轮里放两条 assistant 消息，两条的段都要在。**

**判据 4。** 另外必须改写 `rounds.test.ts:110`：它钉的正是今天的丢弃行为，会红。
**改写不是删除**——换一个真正不认识的 `type` 继续守「一个不认识的片段不拖垮同轮
别的片段」，并把**改写的理由写进测试注释**。只改断言让它变绿的，返工。

依赖：第 4 步要等波 1 的 DTO 落地；1–3、5 不等。

验证：`npm run verify` 全绿。

## 波 3 · 工具摘要纯函数（Claude）

新文件 `toolSummary.ts` + 它的测试。句式表照 `prd.md` §3，一条不改一条不加。

- `read_chapter` 的 0 起半开 → 1 起闭区间换算**只在这里做一次**（`design.md` §5）。
- 未登记工具 / `args` 不是 dict → 返回 `null`，**不许有兜底文案**。

**判据 5、6。** 判据 6 的证伪就是「给未登记分支加一句兜底」，加了必须红。

不进组件、不依赖 React。章节名换算由调用方传入 `lookupChapterName`。

## 波 4 · 界面（Claude）

`CollabThread.tsx` 的 `RoundCard` 按 `segments` 原序渲染（`design.md` §4.4）。

- thinking 段各自一个折叠块，**默认折叠**，标题带段数。
- tool 段出摘要句；原始 args/result 的 `<pre>` **原地不动**（那是 C-U1，不做）。
- 「展开本轮依据 · 工具 N」按钮**不拆**（那是 C-U3，不做）。

**判据 2、3。**

**交错顺序这一侧不需要额外排序**（波 0 顺带确认）：`RunAggregator` 用 `partOrder`
按事件到达序排片段（`run-aggregator.js:475-540`），reasoning（`:609-610`）、
text（`:354-355`）、tool-call（`:273-274`）共用同一个数组。`segments` 原序渲染
就是发生序。**不要再按时间戳或别的键重排**——那只会把已经对的顺序弄乱。

不起开发服务器做验收，用 vitest。

## 波 5 · 评审

- 后端（波 1）→ Claude 评审。
- 前端（波 2/3/4）→ Pi 评审。

两份任务书都写死基线 sha。评审不改代码；证伪用的改坏用 `cp` 备份还原，
**不要 `git checkout <file>`**。

## 全任务纪律

- **不许合 `main`**。必须保持能并进 `two-roots-integration`。
- **每跑绿一条判据就提交一次**，不许攒。
- 证伪还原一律 `cp` 备份，不用 `git checkout <file>`。
- 收工消息写：基线 sha 复述、判据逐条处置、**每条证伪变红的 `file:line` 原文**、
  验证命令结果、commit hash（`git cat-file -e` 自验过）、`git status` 干净确认。
- 做不完直接说没做完。

## 拦路的

~~波 1–5 未获授权。~~ 已放行（2026-09-02）。
~~波 0 的结论会决定判据 4 是照做还是顺延。~~ 波 0 全链除 L1 外都证到了，
**判据 4 照做，不顺延**。

~~剩下的唯一缺口是 **L1**：模型真的回可见思考文本，波 0 没证到（原因见「还是没证的」）。
一次性真模型探针在单独一棵树上闭合它。**波 1–5 不等这个探针**——L1 不成立只会让
界面上没东西可展开，不会让 §2 的形状是错的。~~

**L1 已闭合（2026-09-02，探针实跑）：模型真的回可见思考文本。**
结论存档见下面「L1 · 探针结论」。**现在没有拦路项。**

## 波 0 结论

基线 `badeaa2`。前端 `npm ci` 于 2026-09-02 装出依赖后跑的（这棵树原来没有
`node_modules`）。

### 一行结论

**成立**：思考今天确实已经到了前端的 `message.content` 里，是 `rounds.ts` 自己滤掉的。
**但 PRD §1.3 举的证据指错了路**——它引的 `conversions.js` 我们这个应用永远不走；
真正把思考送到手上的是另一个文件，而**两条路产出的形状不一样**，这一点直接改波 2 的
`segmentsOf` 怎么写（见下面「对波 2 的影响」）。

L1 只证到「闸门是开的」，没证到「模型真会给出可见的思考文本」——那一环仍是假设。

### 逐环处置

| 环 | 处置 | 依据 | 跑的还是读的 |
| --- | --- | --- | --- |
| L1 | ~~**部分证**~~ → **证了** | 见下「L1」+「L1 · 探针结论」 | 波 0 里闸门是**跑**、发不发是**读**；内容条件由**探针跑**出来了 |
| L2 | **证了** | 测试 `L2 · 协议这一层认 reasoning` | **跑** |
| L3 | **证了**（流式路） | 测试 `L3/L4 · 流式路 › 思考段与文本段同处一条 assistant 消息，且按发生序` | **跑** |
| L3′ | 证了但**与我们无关**（快照路） | 测试 `L3 · 快照路 › …`（2 条） | **跑** |
| L4 | **证了** | 测试 `L3/L4 · 流式路 › 到了前端，然后被 buildRounds 扔掉` + `CollabThread.tsx:135`、`:159` | 前半**跑**，最后一跳（组件确实喂的是同一个来源）**读** |

#### L1 · 后端真的发 `REASONING_*`

**跑出来的部分**：`DEFAULT_AG_UI_VERSION` 实际解析为 `0.1.21`，`REASONING_VERSION` 是
`(0, 1, 13)`，`0.1.21 >= (0,1,13)` 为真——我在本机 import 这两个常量算了一遍，不是照抄
PRD。闸门开着。

- `pydantic_ai/ui/ag_ui/_utils.py:24`（`REASONING_VERSION`）、`:118`（`DEFAULT_AG_UI_VERSION`
  取的是**已装的 `ag-ui-protocol` 版本**，`ag-ui-protocol==0.1.21`）
- `pydantic_ai/ui/ag_ui/_event_stream.py:150`：`self._use_reasoning = parse_ag_ui_version(...) >= REASONING_VERSION`
- `backend/agent.py:199` 调 `AGUIAdapter.dispatch_request(...)` **没传 `ag_ui_version`**，
  所以吃的就是这个默认值。协议版本不是前端协商出来的。

**读出来的部分**：`_thinking_0_13.py` 里的发送序列是
`REASONING_START` → `REASONING_MESSAGE_START(role="reasoning")` → `REASONING_MESSAGE_CONTENT`
→ `REASONING_MESSAGE_END` → `REASONING_END`（`:38-41`、`:53-60`、`:74-88`）。
`REASONING_MESSAGE_ROLE` 实算为 `"reasoning"`（`_utils.py:121-122`，阈值 0.1.14，我们 0.1.21）。

**没证的那一条，也是这一环唯一的风险**：`_thinking_0_13.py:37` 是
`if part.content:`——**`ThinkingPart` 的 `content` 为空时，一条
`REASONING_MESSAGE_CONTENT` 都不发**。而 `backend/agent.py:193-198` 只设了
`openai_reasoning_effort`，**没有设任何「要思考摘要」的开关**。所以「后端真的发」
不只取决于版本闸门，还取决于模型愿不愿意回可见的思考文本。

有一条**强推断但不是实测**的旁证：PRD §1.1 记的演示包 part 分布里
`{'thinking': 2, ...}`，而 `save_round` 存的是同一次运行的 `result.new_messages()`——
那两个 `ThinkingPart` 的 `content` 非空，同一次流里就会走到 `:41`。
~~这仍是推断，坐实它要跑真模型，本波不做。~~ **已由探针坐实，见下一节。**

#### L1 · 探针结论（2026-09-02，一次性真模型探针，已闭合）

**这一节是结论存档，不是开工令。** 波 1–5 的形状不因它改动。

上面「没证的那一条」——`ThinkingPart.content` 会不会是空、从而一条
`REASONING_MESSAGE_CONTENT` 都不发——**答案是不会空，这一环成立**：

| 问的 | 答的 |
| --- | --- |
| `ThinkingPart.content` 非空还是空 | **非空**；同一条 assistant 消息里 `ThinkingPart` 与 `TextPart` 并存（`text_parts: 1`） |
| 到前端是不是流式路的形状 | **是**；逐个 `REASONING_START` / `REASONING_MESSAGE_*` / `REASONING_END`，随后同一条 assistant 消息流出 `TEXT_MESSAGE_START` / `CONTENT` / `END` |
| DeepSeek 实际回的字段名 | **`reasoning_content`**，不是 `reasoning`；返回 part 的 `ThinkingPart.id` 就是这个值 |

第二行**正面印证了波 0 定下的「`segmentsOf` 只按流式路写」**（见「对波 2 的影响」）：
真模型回来的就是流式路的形状，快照路依旧不触发，那条分支该不加就是不加。

派工时点名要排除的 A/B 歧义（`EffortRetryModel` 静默摘掉 `reasoning_effort`
重试一次，会让「没看到思考」被误报成「模型不思考」）——**假设 B 已排除**：
出站请求 `top_keys` = `["messages", "model", "reasoning_effort", "stream"]`，
`has_reasoning_effort: true`，`_EFFORT_UNSUPPORTED`（`settings.py:115`）为空。
参数是带着出去的，思考也是真回来的，两件事都不是推断。

旁证一条：`ThinkingPart.provider_details` 为 `null`、`provider_name` 为 `"openai"`
——SDK 已把 DeepSeek 的 `reasoning_content` 归一成标准 part，没有额外 provider 字段，
所以后端这一侧不需要为 DeepSeek 写任何特例。

**收尾**：探针基线 `3a5a4ab`，`git status` 干净，`/tmp` 下的探针脚本与临时空作品包已删。
`reasoningEffort` 按「原本没有就删掉、不是设成空」还原到位。我另核了作者的真实全局
配置 `~/.config/navelstar/settings.json`：仍是 `version: 1`、无 `profiles`、
mtime 停在 2026-09-01T23:18，**探针没有碰过它**（这份文件本来也不该有
`reasoningEffort`——那个键在作品包里，读取路径是 `agent.py:193` → `reasoning_effort(package)`
→ `settings.py:250-254`）。

**这份结论差点丢掉**：探针树的 `worker_done --body` 写在双引号里、正文全是反引号，
bash 把每个反引号词当命令跑了（工具结果里一整串 `command not found`），
消息 `msg_b6fe76aacda8` 发出去了但**正文被 shell 掏空**，编排通道这头看着像「没报」。
分支和 worktree 随后被清扫删掉，是从 Pi 的会话记录里取回来的。
教训归档在派工纪律里：**收工报文正文一律走文件或单引号，不要让 shell 有机会解释它。**

#### L2 · 协议这一层认这些事件

跑出来的：`@ag-ui/core@0.0.58` 的 `EventType` 里 `REASONING_START` /
`REASONING_MESSAGE_START` / `REASONING_MESSAGE_CONTENT` / `REASONING_MESSAGE_END` /
`REASONING_END` 都在。`THINKING_*` 仍在但标了 `@deprecated`
（`node_modules/@ag-ui/core/dist/index.d.ts:4153-4169`）。

**补一句 `implement.md` 原表里写岔的地方**：L2 写的是「`@ag-ui/core` …产出
`role: "reasoning"` 的消息」。`@ag-ui/core` 在这条链上**不产出消息**，它只提供事件
类型与 schema；把事件变成消息的是 `@assistant-ui/react-ag-ui` 自己的
`RunAggregator`。`ReasoningMessageSchema`（role 字面量 `"reasoning"`）确实在
`@ag-ui/core` 里，但那是**快照路**用的形状。

#### L3 · 转换成 `{type:"reasoning", text}`

**这一环 PRD §1.3 要更正。** `@assistant-ui/react-ag-ui@0.0.57` 里有两条互不相干的路：

| | 入口 | 触发它的事件 | 产出形状 |
| --- | --- | --- | --- |
| **快照路** | `fromAgUiMessages`（`conversions.js:436`、reasoning 分支 `:537-566`） | 只有 `MESSAGES_SNAPSHOT` | reasoning 单独成**一条新的 assistant 消息**，`content` 里只有它自己 |
| **流式路** | `RunAggregator`（`run-aggregator.js:154-188` 收事件，`:487-489` 出片段） | `REASONING_*` 逐个事件 | reasoning 片段与文本段**同处一条 assistant 消息**，按发生序 |

PRD §1.3 引的 `conversions.js` 行号没错（537 就是 `role === "reasoning"`，562 就是
`type: "reasoning"`），错的是**它不在我们走的那条路上**：

- `fromAgUiMessages` 在整个包里**只有一个调用点**，
  `AgUiThreadRuntimeCore.js:1075`，在 `importMessagesSnapshot()`（`:1071`）里；
- 那个函数**只由 `MESSAGES_SNAPSHOT` 事件触发**（同文件 `:965-966`）；
- 而 `MESSAGES_SNAPSHOT` 在 `pydantic_ai/ui/` 下**一处都搜不到**——我们的后端从不发它。

**所以对我们而言 `fromAgUiMessages` 是死路。** 我仍然给它留了两条测试（版本升级时
它是最早暴露形状变化的地方，代价一行），但**它绿不代表我们的链成立**。

真正成立的是流式路，且它是跑出来的：喂
`REASONING_START/MESSAGE_START/MESSAGE_CONTENT/MESSAGE_END/END` +
`TEXT_MESSAGE_*`，`runtime.thread.getState().messages` 里那条 assistant 消息的
`content` 是 `["reasoning", "text"]`，文本分别是 `"先看第三章"` 与 `"第三章讲的是"`。
**事件序列是照抄 `_thinking_0_13.py` 的真实发送序，不是编的**——编一串「看起来像」的
事件，测出来的绿证不了我们这条链。

`showThinking` 默认 `true` 两处都核了，且我们没有覆盖它：
`useAgUiRuntime.js:23`（`options.showThinking ?? true`）、`conversions.js:437`；
`CollabThread.tsx:99` 调 `useAgUiRuntime` 时**没传 `showThinking`**（全 `src/` 搜不到
这个词）。

#### L4 · 进到 `buildRounds` 看到的 `message.content`

跑出来的：同一条消息交给今天的 `buildRounds`，`answer` 是 `"第三章讲的是"`、
不含 `"先看第三章"`，`tools` 是空——`rounds.ts:99-113` 的 `textOf`/`toolsOf` 只认
`text` 与 `tool-call`，reasoning 被静默滤掉。**东西到了，是我们扔的。**

最后一跳是读出来的：`CollabThread.tsx:135-136` 读的正是
`runtime.thread.getState().messages`（和测试里同一个来源），`:159` 原样传给
`buildRounds`；`mergeRounds` 是纯拼接（`rounds.ts:173-175`），live 轮次不会被
stored 盖掉。

### 我实际看到的包版本

| 包 | 派工单/PRD 写的 | 我装出来的 | 对不对得上 |
| --- | --- | --- | --- |
| `@assistant-ui/react-ag-ui` | 0.0.57 | **0.0.57** | 对得上 |
| `@ag-ui/core` | 0.0.58 | **0.0.58** | 对得上 |
| `@ag-ui/client` | — | 0.0.58 | — |
| `ag-ui-protocol`（后端） | 0.1.21 | **0.1.21** | 对得上 |
| `pydantic-ai-slim` | — | 2.34.0 | — |

一处与派工单描述不同：`conversions.js` 不在 `runtime/` 下，实际路径是
`dist/runtime/adapter/conversions.js`。行号一致。

### 对波 2 的影响：判据 4 照做，但 `segmentsOf` 的形状要改一处

**判据 4 不顺延**，活路径确实有思考，照做。两条要写进波 2 的施工单：

1. **只按流式路的形状写。** `segmentsOf(message)` 遍历 `message.content` 认
   `type === "reasoning"`，这对流式路成立且已实测。**不要为快照路
   （reasoning 独立成一条 assistant 消息）加分支**——那条路我们的后端不触发，
   加了就是一段永远跑不到、也没法证伪的代码。
2. **`segments` 要跨消息累加到轮。** 一轮里 assistant 消息可能不止一条
   （`buildRounds` 是按 user 消息切轮的），`tools`/`answer` 今天就是跨消息累加的，
   `segments` 必须同样，否则只会拿到最后一条消息的段。

`design.md` §8 那句「若成立 → 活路径只差 `segmentsOf` 里认一个
`type === "reasoning"`」**成立**，加上上面这两条限定。

### 波 4 顺带确认（不是这一波的活，但已经知道了）

交错顺序在流式路上是**天然有的**：`RunAggregator` 用 `partOrder` 按事件到达序
排片段（`run-aggregator.js:475-540` 那个循环）。reasoning / text / tool-call 共用
同一个 `partOrder` 数组，各自在事件到达时 push——reasoning 在 `:609-610`
（`handleReasoningStart`，`:590`）、text 在 `:354-355`、tool-call 在 `:273-274`。
所以 PRD §2 那张图要的「先想了什么才去调工具」，前端这一侧不需要额外排序。

### 新增的文件

`frontend/src/agent/agUiReasoning.test.tsx`（5 条，新增；**没有改任何产品代码或现有测试**）。

### 证伪记录（守卫真的会红）

`node_modules` 下的第三方文件用 `cp` 备份、改坏、跑、再 `cp` 还原（还原后
`diff -q` 对过，`npm run verify` 全绿）：

| 改坏什么 | 变红的 | 原文 |
| --- | --- | --- |
| `conversions.js:437` `?? true` → `?? false` | `agUiReasoning.test.tsx:59`、`:76` | `AssertionError: expected [] to have a length of 1 but got +0` |
| `run-aggregator.js:478` `if (this.showThinking)` → `if (false)` | `agUiReasoning.test.tsx:174`、`:197` | `AssertionError: expected [ 'text' ] to deeply equal [ 'reasoning', 'text' ]` / `expected [ 'text' ] to include 'reasoning'` |

`:197` 那条是刻意加的**非空洞断言**：先钉住「思考确实在手上」，再断言 `buildRounds`
把它扔了。没有它，思考**根本没到**的时候那几条也会绿——那时它证的是「没有的东西
找不到」，不是「我们扔了」。

**L2 那条是弱守卫，说明白**：它只是对 `EventType` 上五个常量的存在性断言，
只在升级把 `REASONING_*` 改名或删掉时才红。那正是要防的失效，但它挡不住
「常量还在、语义变了」。

### 验证

`npm run verify`（`api:check` → `typecheck` → `test:run` → `build`）退出码 0，
39 个测试文件 / 891 条全绿。

### 还是没证的

- ~~**L1 的内容条件**：模型到底会不会回可见的思考文本（`part.content` 非空）。
  要跑真模型，本波按授权不做。若跑出来是空的，前端这条链仍然成立，只是没东西可显示，
  那时该动的是后端的 model settings，不是 `rounds.ts`。~~
  **已闭合（2026-09-02 探针）：`content` 非空，不需要动 model settings。**
  见上「L1 · 探针结论」。
- 存盘那条路（`parseStoredThread`）本波一个字没碰，它的思考要等波 1 的 `segments`。
