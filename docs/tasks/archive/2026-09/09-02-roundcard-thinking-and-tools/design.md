# 设计 · 回合卡展开思考与工具轨迹

读 `prd.md` 之后再读这份。这里只写形状、边界和代价，不写施工顺序（那在
`implement.md`）。

## 1 · 一句话

**把「一轮里发生的事」从三个各自为政的字段，变成一条有序的段流；`assistantText`
和 `toolCalls` 从此是这条流的投影，不再是另外算出来的东西。**

今天一轮在接口上是三样并列的东西：`assistantText`（从 `messages_json` 里滤 TextPart）、
`toolCalls`（从 `tool_call` 表读）、`contextText`（从 `context_snapshot` 读）。
三者之间**没有任何顺序关系**——这正是作者要的那条信息（先想了什么才去调工具）
被丢掉的地方，也是 PRD §2 那张图画不出来的原因。

## 0 · 派工单三个岔路的裁定

派工单 §3 点名了三条要我在这里定、不许回去问的。先给结论和理由，展开在后面。

### D-C1 · 工具顺序从哪儿来 → **取 (a)：从 `messages_json` 解析有序流**

真实的交错顺序**只存在于 `messages_json`**，`tool_call` 表的 `id` 序里没有 thinking
可以夹进去。(b) 要造一套把表和消息流对齐的逻辑，而对齐一旦对不上就是**静默错序**——
界面照画，画的是假的先后关系，而先后关系正是作者要看的那条信息。宁可动解析。

但 `tool_call` 表**不退成冗余**，它换了一个身份：**降级来源**（§3）。写路径因此一个字
不改（`prd.md` §7 那条非目标的真实理由在这里）。展开见 §2.3、§3。

### D-C2 · 契约怎么改 → **加字段并存，不换掉 `assistantText`**

先按要求把消费方数清楚（`41a4f9b` 上实测）：

| `assistantText` 出现的地方 | 数量 | 是什么 |
| --- | --- | --- |
| `collab.py:136` | 1 | **产出方** |
| `rounds.ts:239` / `:243` | 1 | **产品代码里唯一的读者** |
| `schema.ts:705,707` | — | 生成的 DTO，跟着 OpenAPI 走 |
| `contract.ts:60-61` | — | 编译期断言 |
| 测试 | 11 处 | `CollabThread.test.tsx` / `transport.test.ts` / `rounds.test.ts` / `test_agent.py` / `test_no_content_leaks.py` |

`toolCalls` 同形：产出 `collab.py:135`，产品代码唯一读者 `rounds.ts:231,236`。

所以**「换掉会波及一大片」不成立**——产品代码各只有一处。并存的理由是别的两条：

1. **`assistantTextUnavailable` 是降级那一轮唯一能把话说出口的位。** 解不开时
   `segments` 回落成纯 tool 段（§3），此时「这一轮的回答读不出来」和「他那轮没说话」
   在段流上长得一模一样。换掉 `assistantText` 就得把这一位重新长在 `segments` 旁边，
   那是把同一件事换个地方说，不是简化。
2. **并存不产生「两个可能不一致的真相」**，因为 §2.2 让它们是**派生**的，不是并行计算的。
   这是并存的通常代价，而这个设计把它消掉了；消不掉的话我会选换掉。

### D-C3 · `· 工具：xxx` 的后半句怎么生成 → **逐工具写死句式的纯函数**

五个工具逐个写死，句式表在 `prd.md` §3；函数形状与「不许有兜底文案」在 §5。
未登记的工具**只写工具名、后半句留空**——编一句通用话比留空更糟，它看起来像知道。

## 2 · 数据形状

### 2.1 新的段类型（前后端同名同序）

```
segment := { kind: "thinking", text: string }
         | { kind: "tool",     name: string, args: object|null, result: unknown|null, callId: string|null }
         | { kind: "text",     text: string }
```

一轮的 `segments` 是**按发生顺序**的段数组。三种 kind 穷尽，前端遇到不认识的 kind
**整段跳过**，不抛异常、不影响同轮别的段（沿用 `rounds.ts` 现有的宽容姿态）。

### 2.2 `segments` 是唯一真相，另外两个是它的投影

- `assistantText` ≡ `segments` 里全部 `kind==="text"` 的 `text` 依序拼接。
- `toolCalls` ≡ `segments` 里全部 `kind==="tool"` 依序投影成今天的 `{name,args,result}`。

**两者都由后端从同一条 `segments` 派生，不许各算各的。** 这是判据 9 的形状来源：
只要它们是派生的，「各说各话」就不是一个能发生的状态，而不是一个要靠测试盯住的状态。

保留这两个字段不是向后兼容的礼貌，是**降级路径需要它们**（§3）以及**前端旧包路径
需要它们**（§4.2）。

### 2.3 工具的 call 与 return 在 `messages_json` 里是分开的两段

`ToolCallPart`（在 `ModelResponse` 里）带 `tool_name` / `args` / `tool_call_id`；
`ToolReturnPart`（在下一条 `ModelRequest` 里）带 `content` / `tool_call_id`。

配对规则：

- 段的**位置**取 call 出现的位置。return 不产生自己的段。
- 用 `tool_call_id` 配对；配不上的 return **丢弃**（它没有可归属的位置）。
- 配不上 return 的 call → `result: null`，界面显示「（还没有返回）」，与今天一致。
- `args` 在协议里可能是 dict 也可能是 JSON 字符串。**规范化成 dict**；
  解不出 dict 的一律 `args: null`，前端据此只写工具名、不写后半句（判据 6 的同一条分支）。

`tool_call_id` 只用于配对，**不出现在界面上**。

### 2.4 `tool_call` 表继续写，一个字不改

写路径（`collab.py:193`）不动。它现在有了第二个身份：**降级来源**（§3）。
这也是 PRD §7 那条非目标的理由——不是「懒得改」，是「它是那条兜底」。

## 3 · 降级：`messages_json` 解不开的那一轮

今天的行为（`collab.py:79-81`）：`_assistant_text` 吞掉 `InvalidCollaborationHistoryError`，
返回 `("", True)`，那一轮**照样返回**，只是标了 `assistantTextUnavailable`。
工具因为来自表，**不受影响**。

`segments` 从 `messages_json` 解析，所以这里有一个**新引入的回归风险**：不做回落，
解析失败就连工具一起没了，比今天更差。

规则：

| `messages_json` | `segments` | `assistantText` | `assistantTextUnavailable` |
| --- | --- | --- | --- |
| 解得开 | 有序段流 | 从流派生 | `false` |
| 解不开 | **从 `tool_call` 表回落**，全是 `kind:"tool"`，按表的 `id` 序 | `""` | `true` |

回落之后段流里没有 thinking、没有 text——**这是诚实的**：那些确实读不出来了。
`assistantTextUnavailable` 已经把这件事说给界面听（`Round.answerUnavailable`，
`rounds.ts` 那段注释解释过为什么空串和「读不出来」必须分开）。

判据 7 和 8 分别钉住这张表的两列。**它们必须是两条测试**：只写「解不开时仍返回」
那一条，把表回落整个删掉它依然绿。

## 4 · 前端：两条读路合流

### 4.1 活的那条（`buildRounds`）

`rounds.ts` 现在的 `textOf` / `toolsOf` 各扫一遍 `message.content` 并**丢掉顺序**。
改成一个 `segmentsOf(message)`：按 `content` 原序走一遍，产出段。

- `type === "text"` → text 段
- `type === "tool-call"` → tool 段（`argsText` 解成 dict；解不出 `args: null`）
- `type === "reasoning"` → thinking 段 ← **今天被静默丢掉的就是这一支**
- 其它 → 跳过

`Round.tools` 与 `Round.answer` 改为从 `segments` 派生，与后端同一条规则（§2.2）。
外部读这两个字段的地方一律不动。

**`rounds.test.ts:110`（「认不出的片段不影响别的片段」）钉的正是今天的丢弃行为**，
它会红。改写它，不是删掉它：它要守的东西（一个不认识的片段不能拖垮同轮别的片段）
仍然成立，只是**举例要换成一个真正不认识的 type**，因为 reasoning 从此认识了。
改写的理由写进测试注释——不写理由的改绿，下一个人无法判断它是不是被改坏了。

### 4.2 存盘那条（`parseStoredThread`）

读 `record.segments`。**字段缺失时回落到今天的行为**（`toolCalls` + `assistantText`
拼成一条「先全部工具、再文本」的段流）。

**理由不是「作者手上有旧包」——那条不成立，先说清楚：** 包里存的是 `messages_json`，
`segments` 是后端**读的时候**算出来的（`load_thread`）。后端一升级，旧包读出来照样有
`segments`。拿旧包当理由是把一件不会发生的事写进设计。

真实的两条理由：

1. **波 2 前端先落地、波 1 后端还没并进来的那个窗口里，界面必须还能画。**
   这是本任务施工单里确实存在的一段时间（`implement.md`），不是假想。
2. **这是 `parseStoredThread` 已有的、写下过理由的姿态。** 它每个字段都是
   `typeof record.X === "string" ? … : 默认值`，注释里写着「字段缺了（旧包、或者哪天
   形状变了）按『读得出来』算」。新字段照同一条走，而不是新开一种更严的态度。

回落出来的顺序是假的，但它和今天界面上的顺序**一模一样**，不构成退步。

### 4.3 章节名换不到的代价（PRD §3 引用此处）

工具摘要里的 `{章节名}` 由前端拿 `chapter_id` 到**已加载的作品树**里换。

- 换不到 → 原样显示 `chapter_id`。不留空、不写「未知章节」——「未知」是一句比 id
  信息量更少的话，而 id 至少能被搜索。
- 换得到 → 显示的是**现在**的章节名。作者改过章名之后回看历史轮次，看到的是新名字，
  不是当时的名字。**这是有意的**：另一条路是把章名快照进 `tool_call` 表，那要动
  写路径（PRD §7 非目标），而且会让同一次调用在库里有两个可能冲突的名字来源。
  代价记在这里，作者哪天觉得不对，改的是这一段而不是去猜。

### 4.4 界面

`RoundCard`（`CollabThread.tsx:284`）按 `segments` 原序渲染。

- thinking 段：折叠块，**默认折叠**，标题带段落数。
  ~~**每块一个**，不合并（判据 2）——合并就把「调工具之前想的」和「调完之后想的」
  抹成一件事。~~ **2026-09-04 改为：相邻的 thinking 段并成一块，被 tool/text 隔开
  的另起一块**（w7:p1 裁决 Q1 取 (b)，判据 2-bis）。为什么改：模型连着吐的两小段
  本来就是**一次**想，被流式切成两段是实现细节；照原案拆成两个折叠块，等于把
  「服务端分了几个 delta」这件跟作者无关的事画到界面上，还多一次点击。原案真正
  要守的那件事没丢——隔着一次工具调用的思考仍然另起一块，「调工具之前想的」和
  「调完之后想的」照样分得开。
- tool 段：`· 工具：{name}` + 摘要句（§5 的 `toolSummary`）。原始 args/result 的
  `<pre>` 转到「看原始返回」之后——但**那是 C-U1，本任务不做**；本任务只是让摘要句
  出现在上面，`<pre>` 原地不动。
- text 段：与今天一致的 `whitespace-pre-wrap`。

现有的「展开本轮依据 · 工具 N」按钮（`:316-324`）**本任务不拆**（那是 C-U3）。

## 5 · 工具摘要是一个纯函数

`toolSummary(name, args, lookupChapterName) -> string | null`，独立文件、独立测试，
不进组件。返回 `null` 表示**没有后半句**（未登记的工具、`args` 不是 dict）。

句式表在 `prd.md` §3，不在这里重复。两件实现上的事：

- `read_chapter` 的段号换算（0 起半开 → 1 起闭区间）只在这个函数里做一次。
  别在组件里再算一遍——两处换算迟早差一。
- 未登记工具走 `null` 分支。**不许有兜底文案**（判据 6 的证伪就是给它加一句兜底）。

## 6 · 安全：这次改动逐字段过一遍

本任务做的事就是「把原始消息流的更多部分投影到界面上」，是最容易顺手带出不该带的
东西的改动形状。逐段论证：

| 段 | 内容来自 | 会不会带出 key |
| --- | --- | --- |
| `kind:"text"` | `TextPart.content` | 与今天的 `assistantText` **同源同内容**，不新增暴露面 |
| `kind:"tool"` | `tool_name` / `args` / `result` | 与今天的 `toolCalls` **同源同内容**，不新增暴露面 |
| `kind:"thinking"` | `ThinkingPart.content` | **新增的暴露面** |

只有 thinking 是新的。它是模型自己的推理文本，key 不在模型的上下文里（key 用于
建连，不进提示词），所以**理论上**带不出 key；但判据 10 不靠这个论证，它把哨兵串
配成 key 之后断言**整份响应体文本**里不出现该串——覆盖新增的思考段与工具段，
而不是只查旧字段。

三条继续照抄执行：`settings.py:74` 的遮蔽不动；任何日志/错误信息里不出现 key；
key 不进作品包。

**另有一条这次特有的**（PRD §5.3）：思考内容是作者自己的作品数据，里面会引用他的
正文。**不许为了调试把 thinking 打进后端日志**——那等于把作者的正文写进日志，
和后端 spec 的「Errors and logs carry no manuscript text」是同一条。
解析失败的错误信息里也不许带 `messages_json` 的任何片段。

## 7 · 契约在编译期钉住

`contract.ts` 现有四个 `Assert` 把两条读路的形状钉在编译期（改名 → `npm run
typecheck` 红，而不是界面静默少画东西）。新增字段照同样的办法钉：

- 后端投影的 `segments` 对生成的 DTO；
- 活路径的 `reasoning` 片段对 assistant-ui 的片段类型。

第二条尤其要紧：`@assistant-ui/react-ag-ui` 把 reasoning 转成
`{type:"reasoning", text}` 是**它的**实现细节，它改名我们这边会静默地又开始丢思考。
钉住之后，那天是 typecheck 红，不是作者发现思考不见了。

## 8 · 波 0 要实测的那件事

PRD §1.3 是**静态论证**：协议阈值、包版本、转换代码逐个对过，结论是「思考今天很可能
已经到了前端，被我们自己扔了」。它不是实测。

波 0 花最小代价把它变成事实或推翻它（做法在 `implement.md`）。这件事排在最前面，
是因为**结论会改形状**：

- 若成立 → 活路径只差 `segmentsOf` 里认一个 `type === "reasoning"`。
- 若不成立（事件到不了，或到了但被 runtime 丢在更上游）→ 活路径这一支要么另找入口，
  要么本任务只交存盘那条路，判据 4 顺延。**顺延不是取消**，写进任务里留痕。

**波 0 已跑完（2026-09-02）：成立，走第一支，判据 4 照做。** 加两条限定，
细节在 `implement.md` 波 2：

1. `segmentsOf` **只按流式路**（`RunAggregator`）的形状写，不为快照路
   （`fromAgUiMessages`，只由 `MESSAGES_SNAPSHOT` 触发、我们后端不发）加分支。
2. `segments` 必须**跨消息累加到轮**，和今天的 `tools` / `answer` 一样。

~~唯一没闭合的是 L1（模型真的回可见思考文本），由一次性真模型探针单独处理；
它不成立只会让界面上没东西可展开，**不改本节任何形状**。~~

**L1 已闭合（2026-09-02 探针）：模型真的回可见思考文本，`ThinkingPart.content` 非空。**
它到前端就是流式路的形状——**上面第 1 条限定因此不只是「保守起见」，是有实测支撑的**。
本节形状不变。结论存档在 `implement.md`「L1 · 探针结论」。

## 9 · 不做的事

- 不改重试、不改「此刻」、不改焦点、不改上下文清单生成。
- 不动 `tool_call` 写路径。
- PRD §6 的 C-U1..C-U6 一条不做（C-U2 已被 §5 覆盖）。
- 不改 `settings.py:74`。
