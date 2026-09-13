# 前端复核报告：tap-fe-w2-chat `4c963b1`

评审范围：目标提交 `4c963b1`（当前工作树已确认包含该提交，工作树无实现改动）。

验证说明：先执行 `uptime`，当时 load average 为 `8.50 15.15 15.32`；未重复协调端已完成的整套 verify，改做定向 typecheck、agent 测试与反向验证。首次直接运行 `cd frontend && npm run typecheck` 因 worktree 未安装依赖原样报错：`sh: tsc: command not found`；按任务书提示执行 `cd frontend && npm ci` 后，`npm run typecheck` 和 `npx vitest run src/agent --reporter=dot` 均通过，结果为 7 files / 71 tests。

## 七条交接逐条核对

### 1. 开场上下文清单唯一通道 —— 确认

`NavelStarAgent.requestInit()` 将清单写入 `forwardedProps.contextText`，不使用已删除的 `x-agent-context`，也没有依赖 AG-UI `state` / `context`。测试从真实请求 body 读取并断言，不是只断言构造意图。

### 2. 焦点逐字节稳定、换焦点换 thread —— 确认

`AgentFocus` 只有 `{kind, id}`，`focusHeader()` 对键序和非 ASCII 做了稳定编码；章标题和字数没有进入 focus。标题仅作为单独的展示 label，`CollabTab` 的 label 还从 focus id 对应章查询，避免显示标题与实际 focus 分离。`CollabThread` 用 `threadIdForFocus(focus)` 并以 thread id 作为 `PinnedThread` 的 key，换焦点会更换 runtime/thread。请求测试实际比较 `x-agent-focus` 与 `x-agent-thread-id`，且已有反向证据：把 focus 写死会使 thread id 断言失败。

### 3. 不注册前端工具 —— 确认

请求层明确覆盖 `tools: []`。测试先通过 `runAgent({ tools: [...] })` 声明一个前端工具，再检查发出的 body 为空数组；因此删除清空逻辑会红，不是默认空数组造成的假绿。

### 4. 客户端不重发历史 —— 确认

实现将当前 runtime 消息用于 live rounds，存档历史通过 `GET /agent/threads/{threadId}` 读取；未见将整条 thread 重发给后端以补历史的逻辑。存档轮次与当前轮次由 `mergeRounds(stored, live)` 先旧后新合并。

### 5. `x-agent-now-time-id` 未由后端校验，前端保证 id 存活 —— 问题（行为缺陷）

`CollabTab` 通过 `liveNowTimeId(liveTimeNodeIds, session.nowTimeId)` 做存在性检查，但 `liveTimeNodeIds` 是由 `session.planWork.timeNodes.map(node => node.id)` 构成，**没有过滤 `node.kind === "point"`**。因此在以下输入下会错：`session.nowTimeId` 指向一个仍存在的 timeline folder（例如 folder id 被误设为当前/override，或未来某调用路径把 folder id 传入），前端会把该 folder id 放进 `x-agent-now-time-id`；后端不校验该 id，五个工具会静默按错误时点回答，而不是退回 `null`（初始）。

既有 `liveNowTimeId` 测试只覆盖未知 id、有效 id 和 null，没有 folder fixture，因此该行为缺陷目前未被钉住。这里的正确行为应是只把仍存在且 `kind: "point"` 的 id 视为可发送。

### 6. 未配置模型通过一次 POST 探测 —— 确认

`probeModel()` 只在明确的 503 且 body `error === "model_not_configured"` 时返回 `not_configured`；400 空 body 视为 configured，未知 503 不误判为未配置，网络失败为 `unreachable`。探测没有 body，测试也固定了 `method: POST` 与 body 缺失；UI 只停用对话区，焦点横幅仍显示。

### 7. 422 与 409 分开处理 —— 确认

`classifyChatFailure()` 先按 409 归类 `focus_conflict`，再仅对 422 且 detail 以“协作历史无法读取”开头归类 `history_unreadable`；422 的 remedy 为 null、禁用对话但不提示换焦点。历史 GET 路径同样明确分为：404=`absent`，匹配的 422=`unreadable`，其它读失败=`unsupported`。UI 对 `unreadable` 原样显示服务端消息，没有换焦点或清作品包文案。测试覆盖 chat 422、GET 422 和 UI 422。

## `unsupported` 分流 —— 确认

语义已经从旧的“端点尚未落地”改为真实读失败。`loadStoredThread()` 按状态码分流：

- 404 → `absent`，允许显示空脉络；
- 422 + 明确历史损坏 detail → `unreadable`；
- 其它非 2xx、网络异常、2xx 非 JSON 或缺少 `rounds` → `unsupported`。

测试钉住了 500、网络异常、404、422，以及 200 malformed/缺 rounds 经 `parseStoredThread()` 变成 `unsupported`；UI 500 测试还断言不显示“还没有说过话”。因此“500 画空脉络但同时告知读失败、只有 404 画真空”的分流不是仅靠注释宣称。

## `contract.ts` 编译期断言 —— 确认

`_StoredThreadFits` 使用生成的 `components["schemas"]["AgentThread"] extends StoredThreadShape` 约束 `rounds/userMessage/contextText/assistantText/toolCalls[{name,args,result}]` 字段。实际复制到临时目录后将 `StoredThreadShape` 中 `contextText` 改为 `context_text`，运行 `tsc --noEmit` 得到：

`src/agent/contract.ts(70,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.`

因此后端生成 DTO 的字段名变化确实会让 typecheck 失败，而不是静默导致工具栏为空。

## `flush()` 三句注释 —— 确认

`VariantAWrite.tsx` 的 `onFlushWrites` 调用点明确说明：

1. 为什么只能发不能等：两个 flush 函数不返回 Promise，写入队列 `onStatus` 也未接出，当前侧拿不到落盘信号；
2. 竞态窗口：flush 发出的 PUT 与 chat 请求并行，极端情况下工具读取未落盘旧状态；这是已接受风险，不是已解决问题；
3. 将来改哪：回调改 async、await 两个 flush，放宽 `onFlushWrites` 类型，并在 send 中 await 后再 append。

注释把它写成 accepted risk，未声称竞态已经解决。

## “不能红的检查”复核 —— 确认（并发现一个测试覆盖缺口）

- `errors.test.ts` 的参数化表有 `CASES.length >= 6` 下界，避免数据源为空时 `it.each` 静默消失；
- 前端工具清空检查使用非空输入工具；
- 焦点测试比较真实发送的 thread id，而非只比较横幅；
- `unsupported`、422/409 分流、contextText 通道、contract 字段名等均有可触发失败的断言；
- 反向 typecheck 已实际执行并失败；agent 定向测试 71/71 通过。

不过 `liveNowTimeId` 的测试没有包含 folder 输入，所以未能暴露第 5 条指出的行为问题。

## 最终结论

**仍有必须先修的行为缺陷：`liveNowTimeId` 的存活集合包含 timeline folder，未限制为 point。** 当传入仍存在的 folder id 时，前端会发送后端不校验的错误时点 id，导致工具静默以错误时点作答。除此之外，本轮核查的七条交接、unsupported 按状态码分流、422/409 隔离、编译期 contract 断言、flush 风险注释及不可红检查均确认通过；建议先修上述单项行为缺陷后再收口。
---

## 收口（CONTROL 补记，2026-09-02）

**上面那条 finding 已经修掉了，这份报告是历史记录，不是待办。**

报告的基线是 `4c963b1`。实现树在 `a5137b0`（2026-08-29 02:23）已经收口，
提交标题就是「「此刻」的守卫漏了文件夹」，正文写明「评审逮到，是我引入的」。

修的位置对：`liveNowTimeId` 的签名从 `ReadonlySet<string>` 换成
`readonly {id, kind}[]`，`kind === "point"` 的判断收进函数自己，而不是留给
调用方去记得先筛一遍。唯一调用点 `VariantAWrite.tsx:812` 现在直接传
`session.planWork.timeNodes`，**退回旧写法 `.map(n => n.id)` 会编译期红**。
`focus.test.ts:82` 与 `:91` 两条钉着 folder id → `null`。

**订正我自己在 `87a707b` 提交信息里的一句话。** 那条提交说「这条缺陷目前没有
守卫钉住」——错的。我按报告钉死的基线 `4c963b1` 读，没有往实现树的后续提交看，
把一条三天前就收口的 finding 报成了未决。守卫不但存在，而且比测试更硬：
类型系统在调用点就把它挡住了。
