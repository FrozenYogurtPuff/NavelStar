# 对话面前端（`tap-fe-w2-chat`）的实测证据

配套代码：`frontend/src/agent/`、`frontend/src/variants/VariantAWrite.tsx` 的
`CollabTab`、`frontend/package.json`。

`npm run verify`：**30 files / 775 tests 全绿**，build 通过（进树前 704，本轮加了 71 条）。
合并 `the-agent-proposes`（含 `230cb81` 查询点）之后重跑过。

---

## 硬验收 2 · AG-UI 的 JS 这一半：**通的**

后端那半已由协调端实测（`agui-end-to-end.md`，26 事件）。这一半是拿
**真的 `@ag-ui/client@0.0.58`** 打**真的后端**（`ag-ui-protocol 0.1.20`，
`TestModel` 驱动，`serve_testmodel.py` 起在 127.0.0.1:8765）跑出来的：

```
LIVE_EVENT_KINDS ["RUN_FINISHED","RUN_STARTED","TEXT_MESSAGE_CONTENT",
                  "TEXT_MESSAGE_END","TEXT_MESSAGE_START","TOOL_CALL_ARGS",
                  "TOOL_CALL_END","TOOL_CALL_RESULT","TOOL_CALL_START"]
TOOL_CALL_RESULT × 5   （五个只读工具都真的被调了，返回也解得出来）
LIVE_FOCUS_HEADER  {"id":"c1","kind":"chapter"}
LIVE_409_MESSAGE   这条协作脉络已钉在另一个焦点上
LIVE_PROBE         {"kind":"not_configured","message":"未配置模型；请设置 …"}
```

跑完之后 `collab.sqlite3`：

```
context_snapshot  →  【正在参考】\n- 设定卡 · 沈砚      （就是我们送出去的那一段）
tool_call         →  search_text / read_chapter / read_setting_card
                     / read_plan_node / read_material
```

**版本没跑不通，不需要自出一条 SSE。**

复现：`research/agui-js-probe.mjs`（纯 JS 版）；更完整的那份是临时写在
`src/agent/__live.test.ts` 里跑完就删的，形状同上。

---

## 硬验收 1 · 断网启动零外发请求：**两条独立证据**

`@assistant-ui/react` 的依赖树里确实有 `assistant-cloud@0.1.42`
（`npm ls assistant-cloud` 看得到），它自己硬编码的地址是
`https://backend.assistant-api.com`。

### 证据一：打包产物里根本没有它

```
$ grep -oE 'https?://[^"'\'']+' dist/assets/index-*.js | sort -u
http://www.w3.org/1998/Math/MathML
http://www.w3.org/1999/xlink
http://www.w3.org/2000/svg
http://www.w3.org/XML/1998/namespace
https://github.com/uuidjs/uuid#getrandomvalues-not-supported
https://react.dev/errors/
```

四条是 XML 命名空间（不是请求），两条是报错文档链接。
`backend.assistant-api.com` / `assistant-ui.com` / `AssistantCloud` 出现 **0 次**——
没碰云端 API，摇树就把整个包丢掉了。

**这条 grep 能不能红，验过**：在 `CollabThread.tsx` 里加一行
`import { AssistantCloud } …` 再 build，`backend.assistant-api.com` 立刻变成 **1 次**；
去掉再 build，回到 **0 次**。

### 证据二：运行时把每一条外发通道都换成记录器

`src/agent/offline.test.tsx`：`fetch` / `XMLHttpRequest` / `WebSocket` /
`EventSource` / `navigator.sendBeacon` / `new Image().src` 全部替换，挂载对话面、
发一轮、再等 50ms，然后断言

- 每一条请求的地址都以 `/api` 开头；
- `fetch` 之外的通道一次都没被碰过；
- **并且请求条数 ≥ 2**——没有这条下界，把探测和读历史都删掉之后，
  「没有外发请求」会因为「根本没有请求」而永远成立。

三条断言各自反向验过一次：把 `AGENT_CHAT_URL` 指到云端 → 红；
把挂载时那两条请求删掉 → 下界那条红。

---

## 交接第 6 条：不需要后端补健康端点

**空请求体 POST `/agent/chat`** 就是一次零副作用探测。服务端的顺序是
「先查模型 → 再读 body → 再校验焦点」，于是

| 情况 | 返回 |
| --- | --- |
| 没配模型 | `503 {"error":"model_not_configured", "detail":"未配置模型；请设置 …"}` |
| 配了模型 | `400 {"detail":"request body must be non-empty JSON"}` |

两条都在建 thread / 落 round 之前就返回了。**实测**：反复探测之后
`select count(*) from thread where id='model-probe'` 是 **0**。

判据写成「**只有明确的 503 + `model_not_configured` 才算没配**」——把一个未知的
503 读成「没配模型」，作者会去改一个本来没错的配置。

---

## 界面上的三件事

- **焦点始终钉住可见**：顶上常驻「本条脉络钉在：<章>」。
  焦点是 `{kind:"chapter", id}`，**只有 id 没有标题**——标题放进去，作者改一次名
  就把整条脉络锁死（服务端比的是整个 focus 对象），而报的错还是「钉在另一个焦点
  上」，读起来像是他换了焦点。
  `threadId = threadIdForFocus(focus)` 是纯函数，所以「换焦点＝换脉络」是算出来的。
- **每一轮可展开**：本轮上下文清单原文 + 每一次工具调用的名字 / 参数 / 返回。
- **没配模型时优雅停用**：只停这一格，焦点横幅照常在；写作 / 历史版本 / 导入导出
  不受影响（那几条路根本不经过这里）。

### 发起一轮前先 flush

`CollabTab` 在每次发送前调 `session.flushCardWrites()` 与
`session.flushMaterialWrites()`（两处待写入各有各的防抖）。
测试里比的是**调用顺序**：flush 的 invocation order 必须早于那条 chat 请求。

**一处被接受的竞态，不是已解决的问题**：`flush()` 只把等在防抖里的写入**发出
去**，不等它们落盘——session 那两个函数都不返回 Promise，写入队列的 `onStatus`
也没有接出来（`session.tsx` 挂的是 `ignoreWriteStatus`）。于是 flush 发出的 PUT
与那一轮协作请求是两条并行的路，极端情况下工具会读到没落盘的旧状态。

协调端本轮判为可接受（写入链串行、防抖窗口几百毫秒，而一轮协作要等模型往返，量
级差很远），并要求把「为什么只能发不能等 / 竞态窗口是什么 / 将来 `flush()` 返回
Promise 之后改哪一行」写在调用点旁边。**已写**，见 `VariantAWrite.tsx` 的
`onFlushWrites`。要真的等落盘得动 `session.tsx` / `writeQueue.ts`，那是
wire-the-writes 那一趟的文件。

---

## 历史轮次的查询点：**已落地，桩已换成真的**

后端 `230cb81`（`GET /agent/threads/{thread_id}`）合进 `the-agent-proposes`，
本分支已 merge。`npm run api:check`：`schema.ts` 与后端 OpenAPI 一致。

**拿真的 `loadStoredThread()` 打真端点跑过**（先 POST 一轮，再 GET 读回来）：

```
LIVE_ROUNDS        1
LIVE_QUESTION      沈砚是谁？
LIVE_CONTEXT       "【正在参考】\n- 设定卡 · 沈砚"      ← 与送出去的一字不差
LIVE_TOOLS         ["search_text","read_chapter","read_setting_card",
                    "read_plan_node","read_material"]
LIVE_TOOL0_ARGS    { "keyword": "a", "chapter_ids": null }
LIVE_TOOL0_RESULT  { "now_time_id": null, …, "此刻": "初始", "found": false, … }
不存在的脉络        404 → absent
```

于是 `08-14` PRD:260 与 242-243 那两条（脉络重开可看、每轮可展开）现在真能过：
重开之后库里的轮次接在本次会话那几轮之前，展开看得到当时的清单原文与每一次工具
调用的名字 / 参数 / 返回。

**降级文案去掉了。** `unsupported` 这一支的含义随之改变：不再是「查询点还没落
地」，而是**一次真的读失败**（非 2xx / 不是 JSON / 没有 `rounds`）。界面上仍然
要说出来——一次 500 画成空脉络，作者看到的是「我上次说的话没了」，然后他会去找
记录。只有 404（服务端明确说这条脉络没有过一轮）才画成空的。

**键名对不对，编译期查。** `parseStoredThread` 是按键名从 `unknown` 里挑字段
的，挑不到就静默地少画一轮或少画一次工具调用。所以 `contract.ts` 拿生成的
`components["schemas"]["AgentThread"]` 把 `rounds` / `userMessage` /
`contextText` / `assistantText` / `toolCalls[{name,args,result}]` 钉了一次。
反向验过：把 `contextText` 写成 `context_text`，`typecheck` 红。

顶层的 `threadId` 与 `focus` **仍然不读**：焦点这一侧本来就知道（就是我们发出去
的那个），从响应里再读一遍只会多出一处可以不一致的地方，而不一致时没有任何一边
有权威。

---

## 测试里被逮到的两个「不会红的检查」

写的时候按 `can-this-check-fail.md` 逐条反向验，逮到两条：

1. **「不送前端工具」原本是假绿。** `prepareRunAgentInput` 默认就给
   `tools: []`，拿默认值去断言「是空的」，把清空逻辑整段删掉照样绿。
   改成先 `runAgent({tools:[…]})` 声明一个前端工具，再断言请求体里是 `[]`——
   现在删掉清空逻辑会红。
2. **「换一章就是另一条脉络」原本只比横幅。** 把焦点写死成第一章，横幅照样跟着
   章名变（当时标签和焦点各算各的），测试照样绿。两边都改了：
   横幅现在**从焦点里查章名**（焦点错了横幅跟着错），测试比的是真正送出去的
   `x-agent-thread-id`。现在把焦点写死会红。

另外逮到一个真的界面矛盾：历史读不回来时，界面同时说「历史读不回来」和
「这条脉络还没有说过话」。「还没说过话」现在只在服务端确认过是空的时候才出现。

反向验过的还有：清单不走 `forwardedProps` → 红；422 并进 409 → 红；
422 也提示换焦点 → 红；缺清单给空串而不是 `null` → 红；
认不出的响应当成空脉络 → 红；只保留最后一条消息里的工具 → 红；
`contract.ts` 里把 `toolName` 改名 → `typecheck` 红。

---

## 依赖

`frontend/package.json` 加了三个，不是两个：

```
"@assistant-ui/react": "^0.15.17"
"@assistant-ui/react-ag-ui": "^0.0.57"
"@ag-ui/client": "^0.0.58"        ← 任务书里没点名
```

`@ag-ui/client` 必须显式声明：`HttpAgent` 从它来（`react-ag-ui` 不转出），
只靠它是 `react-ag-ui` 的传递依赖去 import，某次 dedupe 就可能把它挪走。
版本与 `react-ag-ui` 自己要的 `^0.0.58` 同一条，`npm ls` 显示 deduped 成一份。

协调端本轮裁决：**留着**——显式声明自己直接 import 的包是对的，算修正任务书的疏漏。
