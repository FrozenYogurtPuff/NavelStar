# 复核 · `GET /agent/threads/{thread_id}`（`230cb81`）

评审对象：`tap-be-w2-collab-read` 的 `230cb81`，base 已含它（`git log` 确认 HEAD 即 `230cb81`）。
评审人不改任何代码：所有变异实验都在 `git archive HEAD` 出来的沙盒副本里跑，本树工作区始终 clean。

复跑基线（从仓库根）：`ruff check backend` All checks passed · `mypy backend` 36 files, no issues ·
`python3 -m pytest backend/tests` **186 passed**。与协调端一致。

---

## 摘要

五条里 **1 确认一半、2 确认、3 确认、4 是真缺陷、5 找到 9 处**。
另外独立发现一处**内容事故**（推理模型的内心独白被当正文吐给作者）。

必须先修 3 条（第 1/4 条 + 内心独白），都不是风格问题，都写清了「什么输入下它会错」。

---

## 1 · `assistantText` 取不出来时给空串而不抛

**确认一半，另一半是缺陷。**

### 确认的那一半

造了 6 种「解得动但结构不同」的 `messages_json`，全部 200、全部空串或正确正文，无一抛出：

| `messages_json` | 结果 |
| --- | --- |
| `[]` | 200 `assistantText=''` |
| 只有 `ModelRequest`（`UserPromptPart`） | 200 `''` |
| `ModelResponse` 只带 `ToolCallPart`（无 `.content`） | 200 `''` |
| `ModelResponse(parts=[])` | 200 `''` |
| 两个 `ModelResponse` 各一段 `TextPart` | 200 `'甲乙'` |
| `ModelResponse` 带 `ThinkingPart` + `TextPart` | 200 —— **见下方「内心独白」** |

`_assistant_text`（`backend/collab.py:78`）用 `getattr(part, "content", None)` + `isinstance(..., str)`
兜住了「这个 part 没有 content」和「content 不是字符串」两类结构差异，这一层是对的。

### 缺陷 —— 一条解不动的轮次拖垮整条脉络

`_assistant_text` 第一行就是 `_decode_messages`（`backend/collab.py:67`），它抛
`InvalidCollaborationHistoryError`，在 `load_thread` 里被 `except InvalidCollaborationHistoryError: raise`
（`backend/collab.py:132`）原样放行，直达路由的 422。**整条脉络打不开，不是那一轮打不开。**

**什么输入下它会错**：pydantic_ai 2.34 对未知 `part_kind` 与未知 message `kind` 都是 `ValidationError`
（实测；未知的**额外字段**则解得动）。也就是说，一条用更新版本的 pydantic_ai / 更新的 build 写下的轮次，
会让作者连同一条脉络里**所有旧轮次**的 `userMessage` / `contextText` / `toolCalls` 一起看不到。
这正是 `08-14` PRD:260「可恢复的讨论脉络」与本 PRD 验收「展开任一轮，看得到本轮上下文清单 + agent 调过哪些工具」
要保的东西。

值得一提，这个仓库对「更新的 build 写下的数据」已经有一条现成约定：
`FutureSchemaError → 409 unsupported_schema`（`backend/app.py:301`），而
`InvalidCollaborationHistoryError` 的 docstring 恰恰写的是 *"cannot be decoded by this build"*。

已就此 `ask`，协调端拍板：**改成逐轮兜住**，并附三条约束——

1. decode 失败只影响那一轮，整条脉络仍可打开；
2. 那一轮要在返回里**被标出来**，作者要能分清「这一轮没回答」和「这一轮读不出来」（字段名由实现方定）；
3. **不许把解析异常的文本放进返回**（`str(exc)` 带 `input_value`，那就是作品正文）。

> 注意副作用：`test_corrupt_agent_thread_read_has_safe_error`（`backend/tests/test_no_content_leaks.py:154`）
> 只有一轮，改完它会从 422 变 200，那条测试得跟着改。改的时候第 3 条约束不能松——
> 它现在断言的 `secret not in response.text` 与 `"input_value" not in response.text` 要在新形状下继续成立。

---

## 独立发现 · `assistantText` 把模型的内心独白当正文吐出来

**这条不在任务书五条里，是查第 1 条时撞见的，协调端已确认按必修记。**

`_assistant_text`（`backend/collab.py:84-87`）挑 part 的判据是「有没有一个字符串 `content`」，
不是「这个 part 构不构成回答」。枚举 pydantic_ai 2.34 的 `ModelResponsePart` 联合类型，
`ModelResponse` 里带 `str` 型 `content` 的有三个：`TextPart`、**`ThinkingPart`**、**`CompactionPart`**。

**什么输入下它会错**：作者把 `NAVELSTAR_AGENT_MODEL` 配成任一推理模型时，
`result.new_messages()` 里的 `ModelResponse` 会带 `ThinkingPart`，`save_round`（`backend/collab.py:159`）
原样落库。实测：

```
ModelResponse(parts=[ThinkingPart(content="内心秘密-不该给用户"), TextPart(content="正式回答")])
  -> assistantText = '内心秘密-不该给用户正式回答'
```

直播那一轮时 AG-UI 把 thinking 走的是独立事件，作者看到的是「正式回答」；
**重开作品再展开这一轮，看到的是内心独白拼在回答前面**。同一轮内容前后不一致，
而且泄漏的是模型对作者作品的内部推理。`CompactionPart`（pydantic_ai 的历史压缩摘要）同理。

修法方向：按 part 类型白名单取（只取 `TextPart`），不要按「有没有字符串 content」取。

顺带：多段正文用 `"".join(parts)` 直接粘（`backend/collab.py:88`），
两段 `TextPart` 回来是 `'甲乙'`。一轮里模型先说「我先查一下」再给结论时，界面上会连成一句。
这条我只记为观察，不列必修——白名单改完顺手定一个分隔符即可。

---

## 2 · 契约表

**确认，没有绕开 `APIRoute`。**

- `("get", "/agent/threads/{thread_id}"): ("AgentThread", {"threadId","focus","rounds"})`
  进了 `expected`（`backend/tests/test_contract.py:166`），与 `delete-impact` 两处先例同一档。
- 路由集合断言（`test_contract.py:225-230`）是 `set(expected) | {四条豁免} == app_routes` 的**等式**，
  且 `app_routes` 就是 `isinstance(route, APIRoute)` 扫出来的。新路由既没被塞进那四条豁免，
  也没有任何形式的 `APIRoute` 规避——**它必须同时出现在 `expected` 和真实路由表里，等式才成立**。
- 上一格那个「端点不进 openapi 而 `api:check` 依然全绿」的代价，这里不成立：
  变异掉 `responses={200: {"model": AgentThread}}`（`backend/app.py:376`）→ **红**（`test_contract.py` 1 failed）。
- `response_model=None` 与 `test_write_routes_disable_response_filtering`（`test_contract.py:256`）相容，
  这条断言仍然在管着它。
- 生成的 `frontend/src/api/schema.ts` 与运行时载荷键名逐个对得上
  （`threadId`/`createdAt`/`userMessage`/`contextText`/`toolCalls`/`assistantText`），
  `package` 查询参数也进了 operation（`schema.ts:1361-1371`）。

**一处结构性观察（不是本格缺陷）**：`response_model=None` 意味着 OpenAPI 里声明的 `AgentThread`
与 `load_thread` 真正返回的 dict **没有任何东西对表**。`GET /work` 有
`test_work_model_still_describes_what_load_work_returns`（`test_contract.py:284`）付这笔账，
`AgentThread` 没有对应物。现在两边确实一致，但没有机制保证它继续一致。

---

## 3 · 与 `/agent/chat` 的一致性

**确认，一字不差。** 同一份损坏历史喂两条路径，实测：

```
GET  /agent/threads/t  422 {"detail":"协作历史无法读取；请保留作品包并联系支持人员"}
POST /agent/chat       422 {"detail":"协作历史无法读取；请保留作品包并联系支持人员"}
body identical: True
```

两边都是 `InvalidCollaborationHistoryError`，都在路由层 `raise HTTPException(422, detail=str(exc))`
（`backend/app.py:369` / `backend/app.py:381`）。`程录事` / `沈砚` 都不出现。

**但这句安全话在 `collab.py` 里有三份拷贝**（`:73` `_decode_messages`、`:135` `load_thread` 自己的
`except (TypeError, ValueError)`、`:153` `load_history`），测试也各自硬写了字面量。
不变量一「一件事只有一份说法」。眼下三份一致，但改其中一份时只会红对应那一条测试，
改测试就把分叉坐实了——而且第 `:135` 份**连红都不会红**（见第 5 条 N9）。

---

## 4 · `package` 参数与包不存在 —— **真缺陷**

**任务书那句「`history_write_guard` 会不会先抛 404」正中要害：写方法会，这条 GET 不会。**

`history_write_guard`（`backend/app.py:260`）第一行就是
`if request.method in {"POST","PUT","PATCH","DELETE"} ...`。实测把一个不存在的包喂给守卫，
它抛 `PackageNotFoundError` → 404 处理器。所以 `POST /agent/chat` 对幽灵包是
`404 {"error":"package_not_found",...}` **且不建目录**。
GET 走不到这条守卫，直落 `load_thread` → `_connect`，而 `_connect` 第三行就是
`root.mkdir(parents=True, exist_ok=True)`（`backend/collab.py:25`）。

实测对照，同一批路径：

| 请求 | 结果 | 磁盘副作用 |
| --- | --- | --- |
| `GET /agent/threads/x?package=<不存在>.navelstar` | `404 {"detail":"thread not found"}` | **建出目录 + `collab.sqlite3`** |
| `GET /work?package=<不存在>.navelstar` | `404 {"error":"package_not_found",...}` | 无 |
| `GET /history?package=<不存在>.navelstar` | `404 {"error":"package_not_found",...}` | 无 |
| `GET /agent/threads/x?package=<不带 .navelstar 后缀的路径>` | `404 {"detail":"thread not found"}` | **建出目录 + `collab.sqlite3`** |
| `GET /work?package=<同上>` | `422 {"error":"invalid_package","detail":"package path must end in .navelstar"}` | 无 |
| `GET /agent/threads/x?package=<只读目录下的路径>` | **500 Internal Server Error**（裸 `PermissionError`） | — |
| `GET /work?package=<同上>` | `404 {"error":"package_not_found",...}` | — |
| `GET /agent/threads/x?package=<一个普通文件>` | **500 Internal Server Error**（裸 `FileExistsError`） | — |
| `GET /work?package=<一个普通文件>` | `422 {"error":"invalid_package",...}` | — |

**什么输入下它会错**，三个都是真会发生的：

1. **作者打错路径 / 前端拿着改名前的旧路径刷新**：界面上看到的是「这条脉络不存在」（一条空对话），
   而不是「这个包找不到」——作者会以为脉络丢了，去找的是错的东西。
   同时磁盘上那个打错的路径处**多出一个只装着 `collab.sqlite3` 的目录**。
   `backend/storage.py:181-184` 的 docstring 专门写死了相反的约定：
   *"This is the open path and it never creates a package: a mistyped path raises `PackageNotFoundError`
   instead of leaving a new empty book on disk."*
2. **包在只读位置**（外接盘、只读挂载的备份卷、SMB 只读共享）：`/work` 正常，写作、历史全能用，
   **一点开对话面就是 500**。
3. `package` 是任意查询串，等于让一个 GET 在服务进程有写权限的**任何位置** `mkdir -p`。

协调端确认：loop 那轮评审把 `_connect` 的 mkdir 记成「够不到的雷」（守卫在写方法前挡着），
**这条 GET 把它变成了真缺陷**。读路径要先校验包存在。

---

## 5 · 不能红的检查 —— **9 处**

方法：在 `git archive HEAD` 的沙盒副本上逐个做单点变异，每次跑全量 `backend/tests` 再还原。
**下面 9 个变异全部 186 passed。**

| # | 把实现改成…… | 位置 | 全量测试 |
| --- | --- | --- | --- |
| N1 | `createdAt` 恒为 `"1970-01-01T00:00:00+00:00"` | `collab.py:126` | 绿 |
| N2 | 轮次顺序整个倒过来（`ORDER BY rowid DESC`） | `collab.py:105` | 绿 |
| N3 | 上下文快照取**最早**那条而非最新（`id ASC`） | `collab.py:111` | 绿 |
| N4 | 工具调用顺序倒过来（`ORDER BY id DESC`） | `collab.py:115` | 绿 |
| N5 | 不再只挑 `ModelResponse`（`ModelRequest` 的正文也拼进 `assistantText`） | `collab.py:82` | 绿 |
| N6 | 多段正文改成带分隔符拼（`"\n---\n".join`） | `collab.py:88` | 绿 |
| N7 | `focus` 不是 dict 时不再报错，原样吐出去（返回 `"focus": [1,2]`） | `collab.py:101` | 绿 |
| N8 | `except (TypeError, ValueError)` 收窄成 `except ValueError`（N7 那条 `TypeError` 逃出去 → 500） | `collab.py:134` | 绿 |
| N9 | `load_thread` 自己那份安全话换回 `str(exc)` | `collab.py:135` | 绿 |

对照——这些变异**是**红的，说明测试确实在管：`contextText` 恒空、`userMessage` 恒空、
`focus` 恒空 dict、`assistantText` 恒空、`args` 改名、`result` 不解 JSON、
`_decode_messages` 那份安全话改掉、`load_history` 那份安全话改掉、去掉 `responses={200:...}`、404 改 410、
不再捕 `InvalidCollaborationHistoryError`。

### 三处值得单独说

**N9 是协调端那句验证的漏网。** 「把安全措辞换回 `str(exc)` → 红」对 `collab.py:73`（`_decode_messages`）
成立，对 `collab.py:135`（`load_thread` 自己的兜底）**不成立**。后者兜的是损坏的
`focus_json` / `arguments_json` / `result_json` ——实测这三种输入现在都正确回 422 + 安全话，
但没有任何测试钉住它。眼下那些异常（`json.JSONDecodeError` / 裸 `TypeError`）的 `str()` 只带位置不带内容，
所以**不是现行泄漏**，是**没上锁的门**。第 1 条改成逐轮兜住时会重写这一带，正好补上。

**N2 / N4 是「脉络顺序」本身没有测试。** 现有两条新测试都是**单轮、单工具调用**，
`test_get_agent_thread_projects_rounds_without_changing_context_text` 里
`rounds` 长度恒为 1。PRD 验收第一条是「能来回说三轮以上；关掉浏览器重开，脉络还在」——
**多轮排序是这条 GET 的主职责，而它一次都没被跑到。** 实现现在是对的
（`_now()` 是等长 ISO，字典序 == 时序；实测三轮乱序插入回来是 `b, c, a` 正确），
但没有东西拦住它变错。

**N1 是测试自己写进去的。** `test_agent.py:33` 那行
`"createdAt": response.json()["rounds"][0]["createdAt"]` 拿返回值填期望值，
自己等于自己。它只钉住了「这个键存在」（缺了会 `KeyError`），值是什么永远不检查。

### 顺带纠正协调端一条验证前提

「`contextText` 逐字节相同（存一段**带换行**与全角标点的清单）」——
`test_agent.py:19` 的字面量是 `"清单第一行\\n特殊字符：{} []\\n最后一行"`，
`od -c` 确认源码里是**反斜杠 + n 两个字符**，不是换行符。这条测试实际覆盖的是反斜杠、全角标点、
花括号方括号的 JSON 往返，**真换行没被覆盖**。
我另行实测了真换行：`"第一行\n第二行\r\n带回车\t制表 行分隔"` 存进去读回来**逐字节相同**，
所以**行为是对的，只是那条测试没在测它宣称在测的东西**。不列为缺陷，列为该改的字面量。

---

## 结论

**仍有必须先修的。** 三条，都是行为缺陷：

1. **`assistantText` 把 `ThinkingPart` / `CompactionPart` 的 content 拼进正文。**
   配推理模型时，重开作品展开那一轮，作者看到的是模型的内心独白拼在回答前面——
   与直播时看到的内容不一致，且泄漏模型对作品的内部推理。改成按 part 类型白名单取。
2. **一条解不动的轮次让整条脉络 422。** 一条用更新 build 写下的轮次（未知 `part_kind` / 未知 message `kind`），
   会让同一条脉络里所有旧轮次的 `userMessage` / `contextText` / `toolCalls` 一起看不到。
   按协调端拍板改成逐轮兜住，那一轮要在返回里被标出来，且**不许把 `str(exc)` 放进返回**。
   `test_corrupt_agent_thread_read_has_safe_error` 要跟着从 422 改成 200，安全断言在新形状下继续成立。
3. **这条 GET 会对任意 `package` 路径 `mkdir -p` 出一个带 `collab.sqlite3` 的目录再回 404 `thread not found`；
   只读位置或路径指向普通文件时是裸 500。** 写路由靠 `history_write_guard` 先抛
   404 `package_not_found` 挡着，而守卫只跑写方法。读路径要先校验包存在，
   按 `storage.package_db_path` 已经写死的约定来。

不构成阻塞、但建议随修一并处理的：N2 / N4（补一条多轮 + 多工具调用的顺序测试，这是本 GET 的主职责却零覆盖）、
N1（`createdAt` 那行自己等于自己）、`test_agent.py:19` 的 `\\n` 字面量、
安全话在 `collab.py` 的三份拷贝。

契约表（第 2 条）和与 `/agent/chat` 的措辞一致性（第 3 条）**确认无问题**，不必返工。

---

# 收口复核 · `fbf5159`（第二轮）

base 已追平（`55de774` merge，含 `fbf5159`）。复跑：**187 passed** · `ruff check backend` All checks passed ·
`mypy backend` 36 files, no issues。

> **负载纪律**：按协调端要求先 `uptime`。首次 187 passed 时 1 分钟负载 14.82（合格）。
> 变异批跑到一半负载冲到 66，**那一批里 N7 报了红**——单跑复核是绿的（`187 passed`，rc=0）。
> **那是假红，不是守卫。** 下面所有「红」的结论都单跑复核过并记下了失败测试名；所有「绿」是 187 全过，
> 超时只会把绿变红、不会把红变绿，所以绿的结论不受负载影响。

## 一 · 四条必修，逐条

### 必修 1 · 内心独白进正文 —— **关闭**

`_assistant_text` 加了 `part.__class__.__name__ != "TextPart"` 白名单（`collab.py:85`）。
实测一轮里同时塞 `CompactionPart` + `ThinkingPart` + `TextPart`：

```
assistantText = '正式回答'      内心独白/摘要泄漏: False
```

`ThinkingPart` 和 `CompactionPart` 都被挡住了——我上一轮点名的两个 part 类型都覆盖到。
**守卫真实**：去掉白名单 → 红，失败的是
`test_agent.py::test_get_agent_thread_projects_rounds_without_changing_context_text`
（该测试现在把 `ThinkingPart(content="内心独白")` 写进了夹具）。

### 必修 2 · 一坏轮拖垮整条 —— **关闭**

`_assistant_text` 改成返回 `(text, unavailable)`，decode 失败就地兜住返回 `("", True)`（`collab.py:79-82`）。
造了一条**三轮、中间那轮用未知 `part_kind` 写坏**的脉络：

```
status: 200
  a: userMessage='提问a' contextText='清单a' assistantText='第一轮回答' unavailable=False
  b: userMessage='提问b' contextText='清单b' assistantText=''         unavailable=True
  c: userMessage='提问c' contextText='清单c' assistantText='第三轮回答' unavailable=False
坏轮正文泄漏: False | input_value 出现: False
```

协调端拍板的三条约束全部落地：整条打得开、坏那轮被标出来、`str(exc)` 没进返回。
**守卫真实**：逐轮兜底改回抛 → 红（`test_no_content_leaks.py::test_corrupt_agent_thread_read_has_safe_error`）；
把坏轮的 `userMessage` 也吞掉 → 红（同一条测试）——**「其余字段照读」也被钉住了**，不只是状态码。

422 并没有变成死路：`focus_json` 坏 / 是数组 / `arguments_json` 坏 / `result_json` 坏，四种输入
实测仍是 422 + 那句固定安全话，四种都不泄漏。这条对前端要紧，见下面第三节。

### 必修 3 · GET 建空包 —— **关闭**

`package_db_path(selected)` + `collab.sqlite3` 存在性校验前置到路由里（`app.py:387-390`）。
与 `/work` 逐个对照，**三种输入现在完全一致，且磁盘上什么都不建**：

| 输入 | GET /agent/threads | GET /work | 新建目录 |
| --- | --- | --- | --- |
| 不存在的包 | 404 `package_not_found` | 404 `package_not_found` | 否 |
| 不带 `.navelstar` 后缀 | 422 `invalid_package` | 422 `invalid_package` | 否 |
| 路径指向普通文件 | 422 `invalid_package` | 422 `invalid_package` | 否 |
| 合法包、还没有过对话 | 404 `thread not found` | — | 否（`collab.sqlite3` 没被建出来） |

只读的合法包（外接盘 / 只读挂载）两边都是 500——**这条我上一轮列在必修 3 里，现在它不再是本端点的偏差，
而是全站读路径共有的行为**（`/work` 一模一样）。按「剩余守卫缺口进遗留清单」处理，见下。

### 必修 4 · 测试字面量 —— **关闭**

`test_agent.py:19` 从 `"...\\n..."` 改成 `"...\n..."`。求值确认：

```
修前: 含真换行符 False   含字面反斜杠n True
修后: 含真换行符 True    含字面反斜杠n False
```

现在测的是它宣称在测的东西。代价是**字面反斜杠的往返覆盖没了**（两者本来可以并存）；
不是缺陷，进遗留清单。

## 二 · 有没有新引入的

**没有新的行为缺陷。** 逐项查过：

- 新字段 `assistantTextUnavailable` 进了 `AgentRound`、进了 OpenAPI、`schema.ts` 已重生成。
  恒 `False` → 红，恒 `True` → 红，两个方向都被钉住。
- `load_thread` 里那句 `except InvalidCollaborationHistoryError: raise`（`collab.py:139`）**现在是死代码**——
  try 块内已经没有东西会抛它了（`_assistant_text` 自己兜住了）。不影响行为，可删。
- 新测试 `test_get_agent_thread_preserves_round_order` 有效但**只挡住一半**：见遗留清单 R2。
- 契约表、`test_write_routes_disable_response_filtering`、与 `/agent/chat` 的措辞一致性，均未被这次改动动摇。

## 三 · 遗留清单

### ⚠️ 前端对话面会撞上的（只有这一条，但它是必须处理的）

**F1 · `assistantTextUnavailable` 会被前端静默丢掉，坏轮画成一个空的回答气泡。**

对话面在 `the-agent-proposes` 上（`tap-fe-w2-chat` 合回的），**不在本评审 base 上**，所以这一条是跨树读代码得出的：

- `frontend/src/agent/rounds.ts` 的 `parseStoredThread` 按键名挑五个字段
  （`id` / `userMessage` / `contextText` / `assistantText` / `toolCalls`），
  新字段不在其中，`Round` 类型里也没有位置放它 → **直接丢掉**。
  坏轮的 `assistantText` 是 `""` → `answer: ""` → 画出来就是一轮「agent 什么也没说」。
- `frontend/src/agent/contract.ts` 的 `_StoredThreadFits` 是
  `components["schemas"]["AgentThread"] extends StoredThreadShape` —— **`extends` 对多出来的字段是放行的**，
  所以 `npm run api:check` + `typecheck` 全绿，编译期一个信号都不会有。
- 更要紧的是这与前端**自己写下的规矩**直接冲突。`rounds.ts:168-172` 原文：
  > `unsupported` 是**读回来的东西不认识**……它和 `absent`（404，服务端明确说这条脉络没有过一轮）是两件事，
  > 而且**不能画成同一个样子**——一次读失败画成空脉络，作者看到的是「我上次说的话没了」，
  > 然后他会去找记录。所以这一支要在界面上说出来。

  后端这次把「读不出正文」从 422（前端 `unreadable` 分支，会渲染 `<Notice title="协作记录读不动">`）
  搬进了 200 的正常分支。**前端那句规矩在轮这一级上正好被绕过去了。**
- 协调端给这次修复的约束 2 是「作者要能分清『这一轮没回答』和『这一轮读不出来』」。
  **后端已经把这个区分带出来了，前端把它扔了——端到端还没成立。**

前端要做的：`Round` 上加一个位，`parseStoredThread` 里读 `assistantTextUnavailable`，
在那一轮的位置上画一句「这一轮的回答读不出来」，与「没回答」区分开。

附带两条，前端顺手要知道：
- 前端的 `unreadable`（422）分支**没有死**，仍然由坏掉的 `focus_json` / `arguments_json` / `result_json` 触发（实测四种都是 422），保留。
- `rounds.test.ts:145` 那段「从跑起来的服务上抄下来的」夹具现在缺 `assistantTextUnavailable`，与真实响应已经不一致了。

### 后端守卫缺口（都不是行为缺陷，现行行为实测正确，只是没上锁）

按重要性排：

| # | 缺口 | 单点变异结果 |
| --- | --- | --- |
| R1 | **必修 3 整条零覆盖**：去掉 `package_db_path(selected)`，或去掉 `collab.sqlite3` 存在性校验 | 都是 187 passed（协调端已在表里标 `—`） |
| R2 | **轮次顺序只挡住一半**：新测试的夹具两轮按 `created_at` 与 rowid **正好反向**，所以 `ORDER BY rowid DESC` 和 `ORDER BY id` 都能通过；只有 `created_at DESC` 会红。补一轮（三轮、rowid 与时序同向）即可全挡 | `rowid DESC` 绿 / `ORDER BY id` 绿 / `created_at DESC` **红** |
| R3 | `load_thread` 自己那份安全话换回 `str(exc)`（兜的是坏 `focus_json` / `arguments_json` / `result_json`） | 绿。**现行不泄漏**（那些异常的 `str()` 只带位置不带内容），是没上锁的门 |
| R4 | 工具调用顺序倒过来 | 绿。「agent 调过哪些工具」按调用序读，顺序错了没人管 |
| R5 | 上下文快照取最早那条而不是最新 | 绿。`save_round` 一轮只插一条，够不到 |
| R6 | `focus` 不是 dict 时不再报错、原样吐出去 | 绿（**批跑时的红是负载 66 的假红，单跑复核 rc=0**） |
| R7 | `except (TypeError, ValueError)` 收窄成 `except ValueError`（R6 那条 `TypeError` 逃出去 → 500） | 绿 |
| R8 | `createdAt` 换成固定 ISO 串 | 绿。比上一轮好了一点（现在断言非空且含 `T`），值仍然不检查 |
| R9 | 多段正文改成带分隔符拼 | 绿 |
| R10 | 只读的合法包 → 裸 500 | 全站读路径共有（`/work` 同样 500），不是本端点的事 |

另两条非缺口的清理项：`collab.py:139` 那句死掉的 `except InvalidCollaborationHistoryError: raise`；
`test_agent.py:19` 丢掉的字面反斜杠覆盖。

`_assistant_text` 里 `message.__class__.__name__ != "ModelResponse"` 那道过滤现在是**冗余**的
（`ModelRequest` 里没有 `TextPart`），去掉它测试也绿——但这是因为白名单已经更严，**不列为缺口**。

## 四 · 收口结论

**建议收口。**

四条必修全部关闭，我逐条独立复验过，不是照抄协调端的结论：
内心独白（`ThinkingPart` + `CompactionPart` 都挡住了）、
一坏轮不再拖垮整条（三轮脉络 200 打得开、坏轮标出、其余字段照读、不泄漏）、
GET 不再建包（与 `/work` 三种输入逐个一致）、测试字面量（求值确认是真换行）。
前两条的守卫我单跑复核过，红在正确的测试上。**没有新引入的行为缺陷。**

后端这一格可以收。**但 F1 必须开一格前端的活**——不是打磨，是这次修复的后半截：
后端已经把「这一轮读不出来」和「这一轮没回答」分开了，前端现在把这个区分丢在地上，
而 `api:check` 和 `typecheck` 都不会告诉任何人。在前端补上之前，
协调端给这次修复的约束 2 在作者眼里还没成立。

R1–R10 是守卫缺口，行为实测都对，按遗留清单走，不阻塞收口。
