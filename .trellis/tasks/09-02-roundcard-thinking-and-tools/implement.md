# 施工 · 回合卡展开思考与工具轨迹

读序：`prd.md` → `design.md` → 这份。

分工不变：**后端实现 Pi，前端实现 Claude；前端评审 Pi，后端评审 Claude。**
每波一个 worktree，从 `the-agent-proposes` 开子树，任务书写死基线 sha。

## 波 0 · 把 PRD §1.3 从论证变成事实（前端，最小代价）

`design.md` §8 说明了为什么它排最前：结论会改后面的形状。

做法：在 `frontend` 现有测试环境里，喂一条 `role === "reasoning"` 的 AG-UI 消息
走 `@assistant-ui/react-ag-ui` 的转换，断言它出来是
`content: [{ type: "reasoning", text }]`。**用它自己的转换函数，不要起服务、不要
连真模型。**测不到就退一步：直接查 `node_modules` 里 `conversions.js` 的当前实现
并把结论连同版本号写进本文件。

产出：一行结论 + 依据（文件:行 或 测试名），写回本文件「波 0 结论」一节。

- 成立 → 波 2 照做。
- 不成立 → 波 2 的判据 4 顺延，**顺延不是取消**：在这里写清楚顺延到哪、缺什么。

这一波**不改产品代码**。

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

- **本任务尚未经作者逐件批准**，`prd.md` / `design.md` 写完就停在 `planning`。
  作者点头之前不激活、不派工。
- 波 0 的结论会决定判据 4 是照做还是顺延。

## 波 0 结论

（待填。做完波 0 的人把结论、依据、以及对波 2 的影响写在这里。）
