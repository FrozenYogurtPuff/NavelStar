# AI 照作者的话采纳 / 拒绝之前的提议——第一步：核实与设计（be，2026-10-11）

作者原话：「ai交互应该可以调用工具放弃或采纳之前的proposal，比如用户如果说，可以，接着这个xx，那就可以接受。如果说你这个都太差了，你改成xxx，那就应该拒绝。」

**结论：走得通。** 前端在后端那一次工具调用返回之前，就看得到这次调用和完整参数，并且能动手；后端在工具里等，不卡事件循环，同一轮别的东西照常流。下面是核实（附录到的真实顺序）、设计、要动的文件，和几处要 CONTROL 定的。

录到的东西原来和这份放在同一个目录，2026-12-18 挪进了 `docs/archive/ai-decide/`：
- `event-order-server.txt`：真后端一轮的事件顺序；
- `event-order-frontend.txt`：前端 runtime 看到的那一份；
- 两份录法：`record_events.py`、`probe-frontend-runtime.test.tsx.txt`。都是探针，不是产品代码，也不进任何测试套件。

## 0. CONTROL 给的前提，我核过的

- **「应用」是前端写的**：对。卡上「应用」→ `decideCard` → 面板的 `adopt`（`ChangeListPanel.tsx` 约 :2862）。顺序是：
  1. `applyNow` 对着最新作品重判；
  2. `applyToWork` 经会话写入链写进作品；
  3. `settleWork` 等写落定；
  4. 落定了才 `PATCH /change-items/{id}/status` 记 `adopted` + `application`。
  - 后端自己不落作品；链 / 同一处走 `adoptTogether`，逐条走同一个 `adopt`。
  - 所以「后端看到 `adopted`」时，作品已经落盘。
- **「放弃」只记状态**：对。`PATCH …/status` 记 `rejected`，作品不动。
- **`update_status` 不查原来是什么状态**（只挡 `reverted`）：`rejected` 之后再 `PATCH adopted` 也收。下面「同时」那一条要用到。
- 提议工具都在 `backend/agent.py`（`propose_*`），实现在 `agent_tools.py`；回给模型的是 `{"message": "已记入清单第 N 条", "item": {…整条，含 id}}`。

## 1. 核实

### 1.1 前端能不能在工具还没返回之前看到调用和参数、并动手（**能**）

**后端那一侧，真 uvicorn 上录的一轮**（`event-order-server.txt`）：
- 真 `create_app`、真 `/agent/chat`，只有模型换成照稿子出的 `FunctionModel`；
- 模型先说一句话，再调 `offer_directions`，参数分两段流；
- 工具函数体里记一笔，然后在工具里每 50ms 读一次库，等一条待定提议的状态变；
- 客户端读到 `TOOL_CALL_END` 那一刻，另开两个请求：一个 `PATCH status`（模拟前端动手、记账），一个 `GET /work`（量后端还应不应答）。

```
1145.9 ms  SSE   TOOL_CALL_START offer_directions call-probe-1
1146.0 ms  SSE   TOOL_CALL_ARGS +51 字
1146.1 ms  SSE   TOOL_CALL_ARGS +52 字
1146.4 ms  SSE   TOOL_CALL_END
1146.4 ms  前端  发 PATCH status=rejected（模拟动手、记账）
1146.7 ms  旁路  发 GET /work（后端还应答吗）
1147.4 ms  tool  开始执行（线程 AnyIO worker thread）
1153.8 ms  旁路  GET /work 回来 200
1154.2 ms  前端  PATCH 回来 200
1204.0 ms  tool  等到的状态：rejected；返回
1206.0 ms  SSE   TOOL_CALL_RESULT {"message":"已提供方向"}
1207.1 ms  SSE   TEXT_MESSAGE_CONTENT '挑一个吧。'
1221.3 ms  SSE   RUN_FINISHED
```

- `TOOL_CALL_START / ARGS / END` 在模型那一次回复流完时就已经到了客户端。工具在那之后才开始执行（pydantic-ai 先收完一次回复，再执行工具）。
- `TOOL_CALL_RESULT` 要等工具返回。
- 工具等着的时候，前端那一趟写入和别的请求照常被服务。

**前端那一侧**（`event-order-frontend.txt`）：
- 真 `useAgUiRuntime` + 真 `NavelStarAgent`（`transport.ts`），喂一条在 `TOOL_CALL_END` 之后停住的流。
- runtime 那一刻给出的 assistant 消息里已经有那一段 `tool-call`：`toolName`、完整 `argsText`、解析好的 `args`，没有 `result`，消息状态 `running`。
- 放行之后才有 `result`、`complete`。
- assistant-ui 的聚合器（`@assistant-ui/react-ag-ui` 0.0.57，`run-aggregator.js`）对 `TOOL_CALL_END` 只发一次更新，不另外标「参数收完了」。
  - 但 `args` 只有 `argsText` 整串是完整 JSON 时才解析得出来（一个对象的前一截不是合法 JSON）。
  - 所以前端认「`args` 解析出来了、还没有 `result`」就是参数到齐、工具在等。

**dev 代理不攒包**：`live-capsule-first-entry.spec.ts` 第 d 条（gated 世界）里，模型停在第二次回复里、这一轮还没完时，浏览器里已经出了 live 胶囊、「1/1」。第一条提议那一次工具调用和结果，是在流还开着时经 vite 代理到的浏览器。走 vite 代理的 SSE 随到随发。第二步的 e2e 也走 vite，同作者那一套。

### 1.2 后端在工具里等，怎么等才不卡死事件循环

- 录到的那一轮里，同步工具在 AnyIO 的工作线程里跑（pydantic-ai 对 `def` 工具走 `anyio.to_thread.run_sync`）。它阻塞着等的 57ms 里，`GET /work`、`PATCH` 各 7–8ms 回来。同步工具里阻塞地等，不卡事件循环。
- **但我建议这个工具写成 `async def`、在协程里等**，理由是取消：
  - 同步工具是「取消时撒手不管」（`abandon_on_cancel`）：作者关了页面、连接断了，那个线程照样阻塞到 30 秒才走，期间一直占着一个工作线程。
  - 协程里等，连接一断，这一次就跟着取消。
- 等法：
  - 每 200ms 读一次那一条的状态（一次按 id 的查询，经 `anyio.to_thread.run_sync`，不在事件循环上碰 sqlite）。
  - 同时看前端报上来的「这一条没采纳成」（见 2.2）。
  - 三种结局：`adopted` → 成；前端报了失败 → 不成、带原因；到 30 秒 → 不成，「作者那边没有执行」。
- 工具登记成 `sequential=True`（同 `propose_*`）：同一次回复里排在它后面的工具，等它回来才跑。

### 1.3 live 开着、胶囊停在那一条、正在落定的时候，AI 来采纳

AI 采纳走的是**登记表里那一条的那一只手**（`LiveDeckHandle.adopt`，和胶囊 ✓ 用的是同一份登记，最终是 `decideCard`）。现有几道闸会这样：

| 闸 | 会怎样 |
|---|---|
| `liveLocked` | 只锁作者自己在正文 / 大纲上动手。胶囊 ✓ 在锁着时照样能按，AI 走同一只手，同样不受它挡。 |
| `noteLiveSettling` | 做这件事的那个面板自己报「开始落定 / 结束」（`ChangeListPanel` 里那个 effect，按面板自己的 `adopting` 走）。AI 走同一个面板，报法一样：落定那一拍「定位不住」照旧不认，胶囊照旧转圈。 |
| `afterDecision`（落定之后光标跳下一条） | 只挂在包过一层的那只手上（`session.liveDeckFor` / 胶囊）。**AI 走没包的那一只**（会话里 `liveDeckOf(id).handle`，同侧栏卡上那两颗按钮），光标不跳。胶囊正停在那一条上时，那一格原位换成「已应用」，作者自己往下走。理由：作者没按，光标不该被拽走。 |
| 作者正在对**同一条**落定（`handle.working` 不是 `null`） | AI 不再按第二下，等那一下的结果：后端看到 `adopted` 就回「已采纳」（是真的）；作者那一下是拒绝，就回「没采纳：作者把它拒绝了」。 |
| 那个面板正忙着别的一条（`handle.busy`） | 等它空出来再按，算在同一个 30 秒里。 |
| 卡没画出来（合成那一行折着、那一轮切到「过程」、协作栏收着） | 卡上的登记没有。`LiveDeckHost`（兜底面板，登记这条对话的每一条）现在只在预览开着时挂；改成**有 AI 的采纳在等时也挂**。登记表里卡上那一份优先，兜底那一份顶上。 |
| 后端拒绝的同时，作者正在采纳同一条 | `update_status` 不查原状态，后写的赢。极少见，记在风险里。 |

### 1.4 模型怎么知道提议的 id

- **这一轮提的**：`propose_*` 回给模型的结果里有整条 `item`，含 `id`。
- **历史轮里提的**：看得见。
  - `load_history` 把每一轮的工具调用和返回原样放回（`messages_json`）；`_clean_tool_history` 只去掉配不上对的。
  - 没有截断历史的处理器。
  - 所以早先几轮的 `item.id` 都在模型手上的历史里。
- **但不好找**：开场那一段「这条对话最近的提议结局」（`_proposal_outcomes`）只写「第 N 条｜kind｜名字｜状态」。
  - 没有 id。
  - 「第 N 条」是那一条在**它那一轮**里的位置，几轮下来重号。
  - 只列最近 20 条（`list_thread_items(limit=20)`，按创建先后），更早的待定提议不在里面。
- **建议**：这一段里**待定的那几条都写上 id**，待定的单独列全（上限 40 条），已经有结论的照旧只列最近 20 条。
  - 这一段在「这一轮的那一段」里（历史之后、作者这句话前面），不进固定段，提示词缓存不受影响。
  - 模型照它拿 id，不用去翻十几轮之前的工具返回。

## 2. 设计

### 2.1 工具 `decide_proposals`（`backend/agent.py`）

- **参数**：`decisions`，1–10 条，每条 `{item_id: str, decision: str}`。
  - `decision` 只收 `adopt` / `reject`。
  - **不用 `Literal`**（记忆：Literal 校验失败会让整轮中断），用 `str`，枚举写在 `json_schema_extra` 的 `enum` 里，工具里自己核。
- **逐条处理，一条不行不影响别的**。按给的次序：
  - 找不到：「找不到这一条提议」。
  - 不在这条对话里：「这一条不在这条对话里」。
  - 已经有结论（不是 `pending`）：「这一条已经有结论了（<已采纳 / 已拒绝 / 已被替代 / 已过期>），没再动」。
  - `decision` 认不出：「decision 只能是 adopt（采纳）或 reject（拒绝）」。
  - **拒绝**：后端当场 `update_status(…, "rejected")`，同作者点「放弃」那一路，不写理由 →「已拒绝「<名字>」」。
  - **采纳**：
    - 这一轮不是从界面上发的（请求里没有 `forwardedProps.canDecide: true`，比如 curl、e2e 夹具直接打）→ 当场回「没采纳：这一轮不是从界面上发的，作者那边没法执行」。不白等 30 秒。
    - 否则等（1.2）：
      - `adopted` →「已采纳「<名字>」」；
      - 前端报了失败 →「没采纳成：<原因>」；
      - 30 秒 →「没采纳：作者那边没有执行（等了 30 秒）」。
    - **任何时候都不回「已采纳」，除非库里真是 `adopted`。**
- **采纳成了之后**：`ctx.deps.work = load_work(package)`。
  - `agent.py` 里 33 处用 `ctx.deps.work`，读的工具都读它，那是开场那一刻的作品。
  - 不换的话，这一轮接着读、接着提的还是采纳之前的作品——正是作者那句「可以，接着这个写」要避开的。
- **回给模型的形状**：
  ```
  {"results": [{"item_id": …, "title": …, "outcome": "adopted" | "rejected" | "not_adopted" | "skipped", "message": "…"}]}
  ```
  - `title` 用开场那一段同一个名字（`_proposal_target_name`）；
  - `outcome` 给界面那一步认。
- 记进 `tool_call` 表、`deps.call` 照常。`sequential=True`。

### 2.2 前端

1. **`transport.ts`**：每一轮 `forwardedProps.canDecide: true`（界面发的一律带；见 2.1「不是从界面上发的」）。
2. **`CollabThread.tsx`**：在现有的 runtime 订阅里认出这一种段，交上去 `onAiDecision(callId, itemIds)`（只交采纳那几条，拒绝后端自己做）。
   - 认法：assistant 消息里 `toolName === "decide_proposals"`、`args` 已解析、还没有 `result`。
   - 按 `callId` 记一本账，同一次只交一次（StrictMode 双跑、每次重画都会再看到它）。
3. **`session.tsx`**：一个按次序做的小队列，每一条：
   1. 要 `LiveDeckHost` 挂上（会话里一格「AI 的采纳在等」）。
   2. 等登记表里有它，最多几秒。
   3. 不待定了就跳过——后端自己看得到结局。
   4. `working` / `busy` 就等。
   5. 按**没包的那只手**的 `adopt`，带 `onEnd` 拿结局。
   6. 没成就把原因报给后端（下一条）。
4. **报失败的口子**：`POST /agent/threads/{threadId}/decisions/{callId}` `{itemId, why}`。
   - 后端记进进程里的一张表，同 `collab.running_rounds`：只在内存，进程重启就没有，正在等的那一次也跟着没了。
   - 工具每一拍看一眼。
   - 成了不用报：库里的状态就是真相。
5. **`LiveDeckHandle.adopt` 多一个可选的 `onEnd`**（`ChangeListPanel.tsx` 的 `LiveDeckSlot`）：落定或停下时回 `{ok, why}`。
   - 停下的原因就是卡上那一句：`finish(false, why)`，同「一起采纳」停下那一路已经交出来的 `TogetherEnd.stop.why`。
   - 胶囊、面板不传，照旧。
6. **「过程」里那一步**（`toolSummary.ts` / `toolNames.ts` / `stepDescription.ts`）：
   - 「照你的话采纳了「<卡名>」」；
   - 「照你的话拒绝了「<卡名>」」；
   - 「没采纳「<卡名>」：<原因>」。
   - 卡名先用会话里记着的卡头标题（`LiveFace.title`），没有就用结果里的 `title`。
7. **卡上**：同一条路，状态照常变、采纳的照常能撤销。
   - 失败那一句挂在**做这件事的那个面板**上：卡画着时就是卡上，同作者自己点。
   - 卡没画着时是兜底面板，那一句卡上看不到，靠「过程」那一步说。

### 2.3 工具说明（给模型看的）草稿

> 照作者这一句话，对这条对话里**还待处理**的提议拍板：采纳（写进作品）或拒绝。
>
> - 只在作者这句话**明确**指向某几条时才用：「可以」「就这个」「接着这个写」，而你说得出是哪几条 → 采纳；「太差了」「不要这个」「换掉」 → 拒绝。
> - 指不清是哪几条（这条对话里待处理的不止一组，作者没说是哪一个），就别动，先问作者。
> - 作者说「你改成 xxx」：先用这个工具拒绝旧的那几条，再按他的话提新的。
> - 采纳要等作者那边真写进作品才算数。结果里每一条写明「已采纳」「已拒绝」或为什么没成；**没写「已采纳」的一律当没采纳**，别跟作者说已经改好了。
> - 要在采纳之后的作品上接着写：先**单独**调这个工具、等它回来，再读、再提议。和它同一次回复一起提的，是照采纳之前的作品写的。
>
> `decisions`：每一条 `{item_id, decision}`。
> - `item_id` 是提议的 id：提议工具回给你的 `item.id`，或者开场「提议结局」里待定那几条写着的 id。
> - `decision` 只能是 `adopt`（采纳）或 `reject`（拒绝）。
> - 一次最多 10 条。

### 2.4 要动的文件

**后端**
- `backend/agent.py`：
  - `decide_proposals` 工具和登记；
  - 「提议结局」那一段给待定的写 id、列全；
  - 认 `forwardedProps.canDecide`；
  - 采纳成了换 `deps.work`。
- `backend/collab.py`（或一个小新模块）：前端报的失败那张内存表。
- `backend/app.py` + `response_models.py`：`POST /agent/threads/{threadId}/decisions/{callId}`。
- `contracts/agent-tools.json`：新工具。
- 测试：
  - 走 `POST /agent/chat`：拒绝、采纳成、采纳报失败、超时、不是界面发的、不在这条对话、已有结论、混着几条；
  - 采纳成之后同一轮读到的是新作品；
  - 等着的时候别的请求照常回。

**前端**
- `agent/transport.ts`、`agent/CollabThread.tsx`、`session.tsx`（AI 采纳那个队列、`LiveDeckHost` 挂载条件那一格）、`variants/VariantAWrite.tsx`（`LiveDeckHost` 的挂载条件）；
- `agent/ChangeListPanel.tsx`（`LiveDeckSlot` 的 `adopt` 带 `onEnd`）；
- `api/writes.ts`（报失败）；
- `agent/toolSummary.ts`、`toolNames.ts`、`stepDescription.ts`；
- `api/schema.ts`（游离树生成）；
- 测试：vitest（认段、只交一次、走没包的那只手、光标不跳、`working` / `busy` 时等、失败报回去）。
- e2e：作者说「可以，就这个」→ 那张卡变已采纳、正文里有了；外加一条拒绝。
  - e2e 的模型要能调这个新工具：`e2e_fixture.py` 加一种照稿子调 `decide_proposals` 的模型，id 用库里那一条待定的。

## 3. 要 CONTROL 定的

1. **`ChangeListPanel.tsx` 要动一处**（`LiveDeckSlot` 的 `adopt` 加可选的 `onEnd`）。不动它就拿不到「为什么没成」，只能回一句笼统的「没采纳成」。
   - 那一块是卡上按钮那一层，fe 最近在改。要不要我改、还是等 fe 合了再改？
2. **AI 采纳之后光标跳不跳**：我建议不跳（同侧栏卡上的按钮）。要跳就走包过的那只手，同胶囊 ✓。
3. **超时 30 秒**：采纳中途可能要作者确认一下（收窄登场区间那道门）。作者 30 秒内没点，模型听到「没采纳」；之后作者点了确认，那一条还是会采纳。
   - 下一轮「提议结局」里会是「已采纳」，模型下一轮知道真相。
   - 我没打算做「超时之后撤回」：那等于替作者撤他刚点的确认。
4. **「不是从界面上发的」靠 `forwardedProps.canDecide` 认**：e2e 夹具、curl 打的一轮当场回「没采纳」，不白等 30 秒。也可以不加这一格、一律等 30 秒，只是慢。
5. **后端拒绝和作者同时在采纳同一条**：后写的赢（`update_status` 不查原状态）。要不要让工具拒绝时只认 `pending` 再加一道比对写？那是 `change_set.py` 里多一个带条件的 `UPDATE … WHERE status='pending'`，小改动，我倾向加。
6. 一次最多 10 条：一句话里指几条，10 条够了。

## 4. 第二步判据（草稿，供 CONTROL 改）

- 拒绝：走 `POST /agent/chat` 调一次 → 那一条 `rejected`、作品不动、结果「已拒绝」。刀：不写状态。
- 采纳：
  - 前端报成（测试里直接 `PATCH adopted`）→ 结果「已采纳」，同一轮后面那一次读拿到新作品。
  - 刀：不等就回「已采纳」；不换 `deps.work`。
- 采纳报失败 / 超时 / 不是界面发的：结果都不是「已采纳」、状态不变。刀：超时当成功。
- 不在这条对话、已有结论、认不出的 `decision`：这一条不动、说为什么，别的照做。
- 等着的时候 `GET /work` 照常回（测时长）。
- 前端：认段只交一次（包 StrictMode）；走没包的那只手（模块探针问 `decideCard` 调没调、`afterDecision` 没动光标）；`working` 时不按第二下；失败报回去那一趟的请求体。
- e2e：作者说「可以，就这个」→ 卡「已采纳」、正文里有新字；作者说「太差了，不要这个」→ 卡「已拒绝」、正文不动。
