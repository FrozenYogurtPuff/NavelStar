# 对话式协作与工具面

父任务：[`08-25-the-agent-proposes`](../08-25-the-agent-proposes/prd.md)
共享合同：父 [`design.md`](../08-25-the-agent-proposes/design.md) 第 1 / 2 / 3 节
既有结论：[`08-21-agent-context-retrieval/prd.md`](../08-21-agent-context-retrieval/prd.md)

## Goal

把页边协作变成一条**可以来回、agent 能调工具**的对话，并把投影下沉到后端，让工具返回的永远是「此刻」的样子。

## Requirements

### 对话

- 一条脉络钉在一个焦点上，**焦点始终可见**；不同焦点不混。
- 脉络、每轮的上下文清单、**每一次工具调用与它的返回**，存进 `collab.sqlite3`，重开作品后可查看、可继续。
- 开场上下文由前端把作者确认后的清单**渲染成文本原样发过来**（`renderContextList()` 的结果）——「作者确认的就是送出的」因此是字面成立的。
- 未配置模型 / 模型不可用：对话面明确停用，其余功能不受影响。
- 系统提示词由服务端持有（`manage_system_prompt='server'`，保持默认），前端不能决定。

### 投影下沉

- `backend/projection.py`：时间轴先序摊平 + `pointRank`、`project()` / `versionAt()`、**存在区间收窄导致的版本失效**。
- 共享黄金用例 `contracts/projection-golden.json`，Python 与 TS 两侧各自断言。
- ~~**不搬** `buildContextList()` 与 `currentStoryTime()`（理由见父 design 2.4）。~~
  **2026-09-06 作者推翻：`buildContextList()` 要搬。** 原话是对批 4 那两个工具的裁决「两个都建」。
  调度员当时的建议是只建便宜的那个、明说不搬 `buildContextList()`，作者不采纳。
  搬的代价照实记：`frontend/src/contextList.ts` 881 行，外加 9 个后端没有对应物的 model 辅助函数。
  防漂移用本仓库既有的黄金合同做法（`contracts/projection-golden.json` 那一路，已有三处先例），
  黄金值只能来自前端实现或手写，不许从新写的 Python 反推。`currentStoryTime()` 不在这次推翻范围内，仍然不搬。

### 工具面

- 批 1（本 child 必交）：`搜正文` / `读一章` / `读设定卡` / `读计划节点` / `读资料卡`。
- 批 4（2026-08-25 延后到作者 review 之后 → **2026-09-06 作者裁决「两个都建」，解冻**）：
  `重算本轮上下文清单(焦点, 此刻)` / `按若干时间点取一张卡的多版本`。两个都要，见上面「投影下沉」那条推翻。
- 批 2、批 3 的写工具属于 [`08-25-change-list`](../08-25-change-list/prd.md)。
- 三条硬约定：每个读工具的返回都带「此刻是哪个时间点」；查不到就说查不到、不猜；写工具的返回措辞是「已记入清单第 N 条」。
- 发起一轮之前先 `flush()` 待写入，否则工具读到的是还没落盘的旧状态。

## Acceptance Criteria

- [x] 选一段正文发起协作，能来回说三轮以上；关掉浏览器重开，脉络还在、能接着说。（2026-09-13 核过勾上：`backend/tests/test_e2e_agent.py::test_three_round_history_survives_reopen_and_reaches_fourth_model`，直接断言三轮、重建 app 后第四轮仍到同一 thread，出处 `backend/tests/test_e2e_agent.py:143-174`。）
- [x] 对话面任何时候都说得出这条脉络钉在哪。换焦点是另一条脉络。（2026-09-13 核过勾上：`frontend/src/agent/CollabThread.test.tsx:465-471` 直接断言脉络焦点与对应章节；另有 null focus 分支断言不伪造焦点。）
- [x] 展开任一轮，看得到：本轮上下文清单 + agent 调过哪些工具、取到了什么。（2026-09-13 核过勾上：`backend/tests/test_agent.py::test_get_agent_thread_projects_rounds_without_changing_context_text`，直接断言 `backend/tests/test_agent.py:35-70`；该测试文件的变异红由 `test_assistant_text_and_tool_calls_are_derived_from_the_same_segment_stream` 的有序流守卫证明。）
- [x] 问一张**此刻尚未出现**的卡：返回带「此刻尚未出现」标注，不剧透。把它的 `existsFrom` 改早，同一个问题的答案随之改变。（2026-09-13 核过勾上：`backend/tests/test_agent_tools.py::test_setting_card_projects_and_exposes_not_yet_context`，直接断言 `backend/tests/test_agent_tools.py:594-610`；该测试文件的变异红由 `test_read_context_list_resolves_now_to_the_current_projection_and_rejects_unknown` 的时间与未知点守卫证明。）
- [x] 问一张在某时间点有快照的卡：拿到的是**此刻应采用的那一版**，且返回里写明 `asOf`。（2026-09-13 核过勾上：`backend/tests/test_agent_tools.py::test_setting_card_uses_projected_snapshot_and_reports_all_states`，直接断言 `backend/tests/test_agent_tools.py:651-671`；该测试文件的变异红见 `backend/tests/test_read_context_list_resolves_now_to_the_current_projection_and_rejects_unknown`。）
- [x] 区间收窄后落在区间外的版本：工具**读不到**（与前端界面一致）。（2026-09-13 核过勾上：`backend/tests/test_agent_tools.py::test_limits_apply_to_explicit_ranges_and_empty_half_open_range_is_valid`，直接断言 `backend/tests/test_agent_tools.py:527-542`；该测试文件的变异红见 `backend/tests/test_read_context_list_resolves_now_to_the_current_projection_and_rejects_unknown`。）
- [x] 把闭区间改成开区间：`backend/tests/test_projection.py` 与 `frontend/src/model.test.ts` **各红一条**。 （2026-09-13 两边都照原文跑过，勾上（调度员指定 149-FE 勾）。**后端**：`backend/projection.py` 的 `standing_at` 把 `now < point_rank(work, start)` / `now > point_rank(work, until)` 改成 `<=` / `>=` → 红在 `backend/tests/test_projection.py::test_every_projection_golden_case`（`:35`）与 `::test_every_version_golden_case`（`:42`），就是那几例端点精确的金样；be 自己那一次也红在同一处。**前端**：`frontend/src/model.ts` 投影里同一对比较改成 `<=` / `>=` → `frontend/src/model.test.ts` 红 16 条，头一条是 `describe("projection golden contract")` 的「project · 'exact existsFrom'」（`model.test.ts:846`），另有「lists a card at its 退场时间, the last moment it still stands」等。两边都在 `c4786f4` 的游离树里跑，还原后逐字节一致。）
- [x] 未配置模型：对话面停用并说明；写作、历史版本、导入导出全部可用。（2026-09-13 核过勾上：对话停用由 `backend/tests/test_agent.py::test_agent_chat_reports_unconfigured_model_without_500` 直接断言 `backend/tests/test_agent.py:332-343`；四样照常由 `backend/tests/test_no_generation_model_writes.py::test_manuscript_writes_history_import_and_export_succeed_without_generation_models` 直接断言 `backend/tests/test_no_generation_model_writes.py:9-54`，并由 `frontend/src/variants/no-model.test.tsx` 的四个用例 `:141-218` 覆盖界面路径；后端 `test_agent.py` 与 `test_no_generation_model_writes.py` 的文件级变异证据分别见其真实守卫测试，前端变异不在本 BE 提交中冒充。）
- [x] 断网启动应用：除本机后端外**没有任何外发请求**。（2026-09-13 核过勾上：`frontend/e2e/no-outbound.spec.ts:27-80` 直接记录浏览器请求/WebSocket 并断言外域集合为空；调度员指定的 `58afade` 变异为 Google 字体外发，真实红。）
- [x] 批 1 之后跑一次回归剧本（10 条固定提问），记录每条的工具调用序列并留档。（批 4 的验收随它一起延后。）
      （2026-09-13 核过勾上：`.trellis/tasks/archive/2026-09/09-02-roundcard-thinking-and-tools/research/regression-10-thirteen-tools.md:1-17` 记录 `f5b7df7`、2026-09-06、原 10 条剧本、10 条均 `status=200`；`:18-35` 给出逐条调用/结果。该格是回归剧本的规划验收，不是逐守卫代码变异，故不适用代码变异；同文档 `:52-55` 明确五个结构族提议工具未被该剧本触发。）
- [x] `npm run verify` / `backend/` 四步全绿。（2026-09-13 核过勾上：调度员在游离树里对 `2d478ff` 串行跑——后端 `ruff check backend` 全过、`python3 -m pytest backend/tests`（HOME / 配置 / 作品目录全隔离）646 passed、`mypy` 0 错；前端 `npm run verify` 89 个文件 / 2495 条全过、typecheck 与 build 通过；浏览器整链 `npm run e2e` 两遍各 7 过。过程性条款，无代码可变异。）

## Out of Scope

- 写工具与变更清单（另一个 child）。
- 向量检索：工具用现有关键词检索。
- agent 自动规划多轮长任务：一轮对话一份清单，作者在环。
