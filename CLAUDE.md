# NavelStar：给 AI 助手的说明

帮网文作者写长篇的本机单用户网页应用：Python（FastAPI + SQLite）后端，React 前端。上手和验证命令见 `README.md`。

- `docs/spec/`：分层的编码规矩。动哪一层，先读哪一层的 `index.md`（`backend/`、`frontend/`）；通用的思考方法在 `guides/`，先读 `can-this-check-fail.md`。
- `docs/tasks/`：历次任务的需求、设计、调研与工作记录（只做存档和查阅，不再是流程工具）。
- `tools/control/`：几个 AI 一起开发时总控用的脚本（`README.md`）；给 fe / be 的常设规矩在 `preamble-fe.md`、`preamble-be.md`。
- `docs/`：其余跨特性的设计与调研文档。过时的文档挪进了 `docs/archive/`（任务的在 `docs/tasks/archive/`），只留作记录，不再照着做。

这个仓库原来用 Trellis 管任务流程，2026-12-08 起停用：没有任务状态机、没有 `/trellis:*` 命令，不需要先建任务再动手。
