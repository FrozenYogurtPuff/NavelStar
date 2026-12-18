# 过时文档（存档）

这里的文档都已经过时：要么写的事已经做完、做法后来换了，要么是当时临时录的测试记录。代码和现行文档都不再引用它们，留着只作记录，**不要照着做**。

2026-12-18 从原来的位置挪过来（作者：「没用的不删了，全部移动到 archive 里」），`git log --follow` 能看到挪之前的历史。

| 文件 | 原来在 | 为什么过时 |
| --- | --- | --- |
| `ORCHESTRATION.md` | 仓库根 | 2026-08 Orca + Trellis 时期多个 AI 怎么分工。现在用 herdr，CONTROL 直接带 fe / be，做法见 `tools/control/README.md` 和那里的 `preamble-fe.md` / `preamble-be.md` |
| `conventions/worktree-naming.md` | `docs/conventions/` | 同一时期的工作树起名规矩（Orca 的特性分控 / worker 两层） |
| `frontend-roadmap.md` | `docs/` | 2026-08 fixture 阶段的前端路线，里面的事都做完或改了方向 |
| `predecessor.md` | `docs/` | 和前作仓库的对照，写于定第一版范围时；嵌入模型、模型协议、设定卡字段三处后来都改了 |
| `backlog/project-package-open-and-switch.md` | `docs/backlog/` | 待立项的作品新建 / 切换 / 导入 / 导出，已经做掉 |
| `backlog/deferred-card-backend-and-seed.md` | `docs/backlog/` | 设定卡后端缺位时的临时说明，后端早就接上了 |
| `ai-decide/event-order-*.txt`、`record_events.py`、`probe-frontend-runtime.test.tsx.txt` | `docs/ai-decide/` | 2026-10-11 设计「AI 照作者的话采纳 / 拒绝」时录的事件顺序和录法（探针）。设计本身还在 `docs/ai-decide/design-be-ai-decide.md` |
| `ai-decide/mcp-acceptance.md` | `docs/ai-decide/` | 11 月外部 AI 工具接入的验收稿。11-30 起外部工具可以按作者原话直接采纳，稿子里「只能提议」那几条已经不对 |
| `frontend/NOTES.md`、`frontend/README.md` | `frontend/` | 2026-08 前端刚起步时的说明，里面写的「正文刷新会丢」等早就不对了。现在怎么跑见仓库根的 `README.md` |

以前每项工作的需求、设计和记录另有一处存档：`docs/tasks/archive/`。
