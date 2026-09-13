# 全局历史版本

父任务：[`08-25-the-agent-proposes`](../08-25-the-agent-proposes/prd.md)
共享合同：父 [`design.md`](../08-25-the-agent-proposes/design.md) 第 5 / 6 节
实测：[`research/snapshot-cost.md`](../08-25-the-agent-proposes/research/snapshot-cost.md)

## Goal

给整部作品加一套按**编辑时间**的历史版本：手动存、按事件自动存、可切换、可还原，**还原本身也能撤销**。它是作者敢让 agent 动手的前提。

## Requirements

- 一份历史版本 = 作品全部权威内容在某一编辑时刻的样子：**正文修改、计划节点、时间节点、设定、资料，全部包含**。
- 机制：对 `work.sqlite3` 执行 `VACUUM INTO`。**不能用文件拷贝**——包是 WAL 模式，拷主库会静默丢掉 WAL 里的已提交内容。
- **手动保存**：随时存，作者起名。
- **自动保存**（按事件，不按定时。**四个事件 2026-08-25 已拍板全要**；注意这一条讲的不是「改动存不存」——改动一直在保存，这里只是定在哪些时刻额外打一个可以回去的点）：
  - 应用变更集**之前**（**没有「之后」**，理由见父 design 5.2）
  - 导入之前
  - 还原之前（这就是「完整撤销」本身）
  - 本次打开作品后第一次写入之前，一天至多一条（兜底——**它接住的正是「整天自己写、没用 agent」的日子，而那可能是大多数天**）
- **保留策略**：手动的永不自动清理；自动的近 7 天全留、更早每天留最后一条、超 30 天每周留一条。
- **协作记录与历史版本索引本身不随还原回退** —— 靠文件边界保证，不靠合并逻辑。
- `derived/` 不进快照；还原时直接删掉，由它自己的机制重建。
- **界面上不能与设定卡的「版本轴」被并排误读** —— 父 design 第 6 节五条硬约束。

## Acceptance Criteria

- [x] 手动存一份并起名，列表里看得到，重开作品仍在。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_uncovered_history_routes_round_trip` 与 `test_manual_history_survives_reopening_the_app`，直接断言 `backend/tests/test_history.py:35-54,63-75`；前端存名与列表行为由 `frontend/src/history/HistoryPanel.test.tsx:145-171` 直接断言；`test_history.py` 文件级 restore 回执变异红见 `backend/tests/test_history.py:60`。）
- [x] 应用变更清单之前自动存了一份；导入之前、还原之前各自动存了一份。（2026-09-13 核过勾上：`backend/tests/test_history.py:133-144,193-200` 与 `backend/tests/test_package_transfer.py:383-430`；前端应用变更前的浏览器闭环由 `frontend/e2e/apply-change-set.spec.ts` 证明。）
- [x] 作者整天自己写、没触发任何事件：仍然有当天那条兜底版本。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_first_real_write_creates_the_session_fallback_snapshot`，直接驱动 `PATCH /work` 并断言 session 快照于 `backend/tests/test_history.py:343-353`；helper 的同日去重由 `:346-350` 的邻接测试覆盖；`test_history.py` 文件级变异红见 `backend/tests/test_history.py:60`。）
- [x] 还原到某一版：正文、计划、时间轴、设定、资料**全部**回到那一版（每一类各验一处）。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_restore_returns_all_five_content_categories_to_snapshot`，直接断言 `backend/tests/test_history.py:217-245`；该测试文件的真实变异红已由 `test_uncovered_history_routes_round_trip` 的 restore 回执标题守卫在 `backend/tests/test_history.py:60` 证明。）
- [x] 还原之后**协作记录仍在**：讨论脉络、每轮上下文清单、变更清单一条不少。（证据：`.trellis/tasks/archive/2026-09/08-25-history-versions/research/review-01.md:110-132`；评审造出多张协作表并核对所有行仍在，且文件普查只改变 `work.sqlite3`/sidecar、`derived/` 与 history 索引。）
- [x] 还原之后**历史版本列表完整**，且能再还原回还原前的状态。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_restore_can_be_undone_by_restoring_before_restore_version`，直接断言 `backend/tests/test_history.py:248-268`；同文件变异红见 `backend/tests/test_history.py:60`。）
- [x] 还原之后前端拿到的是新内容，**且写入链的「已确认状态」也换成了新内容**——断开后端制造一次写入失败，回滚回到的是还原后的内容，不是还原前的。（2026-09-13 核过勾上：`frontend/e2e/restore-confirmed-state.spec.ts:162,207`（还原前那批发不出去的字不再钻进包里；还原后链上的已确认值换成新内容）——调度员在 `2d478ff` 上跑浏览器整链两遍，这两条都过。）
- [ ] 200 万字量级的包上存一份不卡（作废：作者已撤销该性能门禁，见 `overturned.md` §一第 2 条）。
- [x] 保留策略生效：造 40 条自动版本，按规则清理后条数与预期一致，**手动的一条没少**。（2026-09-13 核过勾上：`backend/tests/test_history.py::test_manual_never_cleaned_and_automatic_retention`，直接断言 `backend/tests/test_history.py:336-379`；同文件变异红见 `backend/tests/test_history.py:60`。）
- [x] 删掉 `derived/` 后打开包，历史版本功能不受影响。（证据：`.trellis/tasks/archive/2026-09/08-25-history-versions/research/review-01.md:309-340`；文件普查确认整个 `derived/` 被删除并重建，历史索引与快照边界仍成立。）
- [x] 防混五条逐条核对：不同框 / 词汇不同源 / 「还原」只属历史版本 / 不单用「版本」二字 / 列表里不出现时间点名。（证据：`.trellis/tasks/archive/2026-09/08-25-history-versions/research/w4-fe-mutation-log.md:11-19,39-76`；五条真实变异分别在预检来源、损坏禁用、组件文案、自动来源文案上变红，且修复后的第二轮 C/D/E 也各自变红。）
- [x] `npm run verify` / `backend/` 四步全绿。（2026-09-13 核过勾上：调度员在游离树里对 `2d478ff` 串行跑——后端 `ruff check backend` 全过、`python3 -m pytest backend/tests`（HOME / 配置 / 作品目录全隔离）646 passed、`mypy` 0 错；前端 `npm run verify` 89 个文件 / 2495 条全过、typecheck 与 build 通过；浏览器整链 `npm run e2e` 两遍各 7 过。过程性条款，无代码可变异。）

## Out of Scope

- **逐字差异视图**：列表 + 一句话概要 + 还原。整部作品的字级考古界面不做（`08-14` PRD:274 仍成立）。
- **分支 / 合并**：只有线性的「存 → 还原 → 还原也能撤销」。
- **压缩**：实测 gzip 3.1× 但要 331 ms，先不做；保留策略比压缩有效。
- 章级修订（`revisions`）的真实实现：那是正文自身的历史，与本 child 是两个粒度，不在本轮。
