# 派发台账 · 08-25-cards-into-the-package

协调者 worktree：`/Users/froyo/.orca/worktrees/NavelStarReload/relation-cards-injection`
（分支已切到 `cards-into-the-package`；目录名仍是上一轮的，未改名——改名要连分支一起动）
协调者终端：`term_036fad90-6df6-4584-8bcf-4fd6bbf71284`
Run：`run_9734d618e96c`
特性分支：`cards-into-the-package` · planning baseline `250317c` · 从 `main(eed2ea6)` 分出

命名 initials = **`citp`**。规范：`<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]`。
本轮四条线是**同一波内的四个 sub-feature**，各自有 slug，不带 `w` 号。

---

## 第 1 波（四条线并行，文件零重叠）

| | citp-be-cards | citp-fe-empty | citp-fe-panel | citp-fe-overflow |
| --- | --- | --- | --- | --- |
| 交付 | 卡片后端 | 空包不白屏 | 右栏九条 | 两条越界提示 |
| agent | **pi** | claude | claude | claude |
| task | `task_38480dbb0d0a` | `task_cf254e550927` | `task_8eae226ed964` | `task_8ca811079c20` |
| dispatch | `ctx_9447fccfc843` | `ctx_73581ed5d3db` | `ctx_80badd91bc11` | `ctx_324d79688ec7` |
| terminal | `term_e0a2fdf9-…fc96e` | `term_1289469a-…5bae69` | `term_a2c53f10-…0369a727` | `term_3d765af5-…2648d974` |
| 只准动 | `backend/**` | `session.tsx` | `VariantAWrite.tsx`、`TreePicker.tsx`、`PickerHost.tsx` | `VariantA.tsx`、`model.ts` |

四条 `worker-start` 均如期在 `dispatch_input` 握手失败（worktree 与终端已建好），
按流程复位 → `dispatch --return-preamble` **各取各的** → `terminal send`。

**这次加了一道断言**：核对前导 TASK block 里的 task id 与目标任务一致，四条都通过。
（坑表里「不要拿一份改 ID 复用」是靠人记的，改成脚本断言之后就不靠记了。）

---

## 本轮几条写进任务书的关键约束

- **后端返回原始时态数据，不返回投影结果。**投影本轮留前端——`08-21` 还没排期，
  现在搬过去就是造一份没有调用方的第二实现。
- **迁移号占 2**（已核 `storage.py:18/128`，`08-23` 后续波次没占 2）；
  `cards` 硬编码**两处**（`timeline.py:269` 与 `:280`，交接文档只提了一处）。
- **⑤⑥⑦⑧ 的禁用样式要做成可复用的**——第二波的 ⑫ 会用同一套视觉表示「这一项存在但此刻不能选」。
  任务书里明写了「别写死成『已添加』专用」。
- **空包那条线若挖出一大批空态缺口，先报再做**，不许闷头把范围撑大。它的边界是 `session.tsx`。
- **⑨⑩ 的测试要断言到具体名字**，不能只断言「提示出现了」——只断言出现的话，把名字拼错也照样绿。

---

## 监督方法的一个盲区（本轮发现）

坑表里那条「读 worker 进展看 `~/.claude/projects/<编码路径>/*.jsonl` 的 mtime」**只对 claude worker 有效**。
`citp-be-cards` 是 **pi**，那个目录下没有它的 transcript。

对 pi worker 只能看**它 worktree 的 `git status` 有没有在变**（本轮 22:38 时 `files=10`，在写）。
判据仍然成立——「有产出且在变 = 在干活」——只是取证的地方不同。

另：`check --wait --types worker_done,escalation,question` 的 `--types` **只过滤唤醒条件**，
投递批次仍按 FIFO 返回最旧的一条未 ack 消息，所以心跳照样会被投出来。ack 掉再等即可，不是故障。

---

## 又一个 orchestration 坑：`waiter_exists`

`check --wait` 报 `waiter_exists: Run ... already has an active actionable waiter`，
但本地 `ps` 查不到任何 `orchestration check` 进程——**等待者是服务端持有的，本地进程死了它也不会跟着消失。**

`orca orchestration reset` 只有 `--all` / `--tasks` / `--messages` 三档，**全都会毁掉本 Run 的任务记录**，
为了清一个 waiter 不值得。

**处理办法：改用不带 `--wait` 的轮询**（`check --json` 单次读取不占等待者名额），
等上一次的 `--timeout-ms` 到期后 waiter 自然释放，再恢复 `--wait`。

一并记的两条相关经验：
- **判 reviewer 死活不能看它的分支**——reviewer 按定义不改代码，分支永远不动。要看 transcript 的 mtime。
- **`--types` 只过滤唤醒条件**，投递批次仍按 FIFO 返回最旧的未 ack 消息，心跳照样会被投出来。

---

## 待办

- [ ] 第 1 波四条收回 → G1（BE 评审 **claude**；三条 FE 评审 **pi**）
- [ ] 第 2 波：`citp-fe-cards`（session.tsx 接后端）‖ `citp-fe-window`（⑫）→ G2
- [ ] 收尾：spec 沉淀 / 浏览器回归（样例包 + **空包**）/ 回写归档 design:600 / 起 dev 请作者 review
