# 交接 · `wire-the-writes`

写于 2026-08-28。**只写别处没有的东西**——规划、设计、评审结论、决策台账都在库里，下面给路径。

---

## 1 · 现在停在哪一步，下一个动作是什么

特性分支 `wire-the-writes`，HEAD = `d23648b`。**四片里三片已合入并验证**（22 文件 / 714 条全绿）。

**唯一在跑的是波 4**，worktree `wtw-fe-w4-timeline`，终端 handle 见下：

```
已提交   e850b3a  任务A——时间轴五个变更函数接上写入
未提交   frontend/src/api/writeQueue.ts   任务B 的 resetConfirmed（49 行，四件齐全，已读过，写得对）
未跟踪   frontend/src/timeline.test.tsx   842 行 / 34 条，其中 7 条守卫形状；16 个变异已全部按预期变红
未做     session.tsx 的 reloadWork()      任务B 的另一半，尚未动
```

**下一个动作**（接手后第一件事，不要重新规划）：

```bash
# 1. 看它还活着没有 —— 这是唯一可靠的存活探针
D=~/.claude/projects/-Users-froyo--orca-worktrees-NavelStarReload-wtw-fe-w4-timeline
find "$D" -name '*.jsonl' -exec stat -f '%m %N' {} \; | sort -rn | head -1   # mtime 几秒内 = 在干活

# 2. 读它的屏幕，原因通常原样印在上面
orca terminal read --terminal term_aa2402e0-82e5-40b6-b841-fa606f137ac2 --screen --limit 40 --json \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["terminal"]["tail"])'

# 3. 它交付后：核范围 -> 跑验证 -> 派 Pi 评审（base 必须是它那条分支）
cd /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w4-timeline/frontend && npm run verify
```

**波 4 交完之后的完整剩余路线**：Pi 评审波 4（分工已复原，前端评审用 Pi）→ 返修闭环到无意见 →
合入特性分支 → 收尾（`implement.md` 的「收尾」一节，含起 dev、三包浏览器回归、spec 沉淀、
journal、**不自动合并 main**）。

**别忘了**：`implement.md` 里那条「已结束的临时例外」**收尾汇报必须列出来**。

---

## 2 · 已经写好的东西在哪（别重复读、别重写）

| 要什么 | 去哪 |
| --- | --- |
| 这棵树要做什么、四片各接什么端点 | `../design.md` |
| 波次划分、文件所有权、派工规矩、收尾清单 | `../implement.md` |
| 我做的每一个决策与理由（18 条） | `coordinator-decisions.md` |
| 写入链的形状与用法（跨树权威规格） | `write-path-contract.md` |
| 波 3 / 波 4 的任务书原文 | `w3-w4-briefs.md` |
| 各线评审报告 | `review-w1-*.md` / `review-w2-*.md` / `review-w3-*.md` |
| 判断错的地方 | `docs/tasks/archive/trellis-workspace/froyo/journal-1.md` 末节 |

---

## 3 · 今天踩出来的，不在任何文档里

### 3.1 探针：哪个能用，哪个骗人

判「worker 是在想还是停住了」，我试了六个，**四个不能用**：

| 探针 | 能不能用 |
| --- | --- |
| `orca terminal read --screen` | **能用，而且该第一个用** —— 原因常常原样印在屏幕上（配额打满、usage limit、跑到哪一步）。**内容在 `result.terminal.tail`，不在 `result` 顶层**，我一度在顶层找 `text`/`content` 取不到，就断言这个工具没用、还写进了文档 |
| Claude worker 的 transcript mtime | **能用**，几秒内还在写就是在干活 |
| 「让它写个文件」的主动探针 | **能用**，Pi 唯一能用的一个 |
| 分支提交数 / 工作区 diff 大小 | **能用**，交付与否的独立事实。**diff 大小比「有没有未提交」更能分出推进与原地打转** |
| worktree 的 `lastActivityAt` | **骗人** —— 正在写代码的 worker 显示 73 分钟没动 |
| 工作区文件 mtime（含 `.git`） | **骗人** —— 已经交了报告的评审同样是 0 |

**每次用一个新探针之前，先拿一个「我确知在干活」的对象做对照。** 上面两个「骗人」的都是靠对照才发现——它们对任何输入都给同一个答案。

### 3.2 worker 报不出来时怎么收

**`worker_done` 经常发不出去**，报 `Dispatch ctx_... capability is revoked`。查明的原因：
`worker-start` 启动 agent 时自己注入了一份前导（dispatch A），而五步流程里的
`task-update --status ready` **正是把 A 作废的那一步**；随后 `dispatch --return-preamble`
取到的 B 往往没进 worker 的上下文，于是它一律用 A 去报，一律被拒。

- **派完立刻验**：`grep -c "<送进去的 ctx>" ~/.claude/projects/<路径转->/*.jsonl`，数到 0 就是报不出来
- **Pi 没有 transcript，验不了，一律当作报不出来处理**
- **收活靠扫分支，不靠等消息**。`check --wait` 的 timeout 要短（4–5 分钟），让扫描成为常态
- **被拒的 `worker_done` 会以新 delivery id 反复重放**，别把它当唤醒信号；`--types` 里去掉它
- **ack 收的是 batch 级的 `result.deliveryId`**，不是消息 id。用消息 id 会报 `stale_delivery`，
  那个错误信息会让你以为消息不属于这个 Run，其实只是参数类型不对

### 3.3 评审慢到什么程度该催，怎么催

今天波 3 的评审第一轮跑了**六小时**，第二轮三小时。它方法是对的（编号变异、探针验桩、跑完即还原），
慢在每条变异都要跑一遍全量。

- **别在变异中途打断** —— 那会把 `session.tsx` 留在被改坏的状态。判据：`git diff` 是「把正确实现换成错的那一种、且只动一处」= 变异中，不是越界
- **催的时候要给判据，不只是催**。我第一次只说「先交部分」，它继续纠结要不要给结论；第二次补了
  「**已验过的那几处都红了就判通过、把剩下的列为未覆盖；只有验到某一处不红才判需返修**」，
  它一小时内就交了。**卡住的往往不是干活，是不知道怎样才算干完**
- **实现方也一样**：波 4 五个函数已绿却压着不提交，催的理由不是进度，是
  「**这些改动只存在于工作区，在你提交之前，从树外看你等于什么都没交**」
- 一个反直觉的有效手法：**给它现成的参照，把探索面收窄**。波 4 读了两小时不落笔，
  我告诉它「`planNodes` 那一组就是波 3 刚做完的同形状，照抄；先把槽翻成 `live: true`，
  **让编译器告诉你范围，比读 2773 行找范围快**」——它当轮就开始写

### 3.4 别再踩的几个小坑

- `orca orchestration send` **不唤醒对方终端**，要对方立刻动作一律用 `terminal send`。
  我用它发 blocker，CONTROL 一直没看见
- `terminal send` **漏 `--enter` 会返回 `ok: true`**，但字只停在对方输入行里
- `check` 命令**没有 `--from` 这个 flag**，写了会 `ok:false` 但 shell 退出码仍是 0
- 后台轮询循环末尾要加 `exit 0`，否则跑满会被 harness 报成 failed，看着像出事
- **本项目没有 `lint` 脚本**。验证只有一条：`cd frontend && npm run verify`
- 收尾要的三个包我已预建验证过：
  `python3 -m backend.seed --sample|--stress|<不带> <路径>.navelstar`。
  **压力包实际 270 个时间点**，PRD 写的「约 240」不准，按实际报

### 3.5 最后一个动作永远是等待，不是总结

**我今天在这条上失守过两次**，第二次是在刚把它写进 `implement.md` 之后——所以它不是
记性问题，是需要一个动作来守。

一句「等结论出来我再处理」是计划不是动作：**回合一结束就没人在等**，worker 报上来的
东西只会躺在收件箱里，直到有人巡检才被发现。写完这份交接文档我又犯了一次——文档第 1 节
写着「下一个动作是看它还活着没有」，而我写完就结束了回合，那件事没人在做。

自查一招（十秒）：

```bash
orca terminal read --terminal <你自己的 handle> --screen --limit 5 --json \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["terminal"]["tail"])'
# 状态栏没有 `N shell` = 你没在等
```

**总结写在等待之前。**

### 3.6 一条贯穿全天的形状

**六次误判，同一个形状：我用了对任何输入都给同一个答案的检查。**

退出码 0 却 `ok:false`、关键词只在 `--display-name` 里所以「不含」、数「含 review 的文件个数」
数到 base 里原有的那份、diff 方向反了把「分支落后」看成「删了 1500 行」、`grep -A 12` 窗口
越界读到下一个槽、`keep` 计数拿记忆当基线。

**每一次的解法都是同一个：先去查真实基线，再下结论。** 这跟我们要求评审做的「变异验证」
是同一件事，只是用在自己身上。

---

## 4 · 手上的活动资源

```
Run            run_84e1a9fe64c3           （我的 Run，别用 run-use 绑到别的）
Trellis 任务   docs/tasks/archive/2026-09/08-25-wire-the-writes/   状态 in_progress
波4 终端       term_aa2402e0-82e5-40b6-b841-fa606f137ac2
波4 worktree   /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w4-timeline
```

其余子 worktree 均已 `completed` 且领先数为 0（已全部合入）。

**跨树未结**：`the-agent-proposes` 那张 `resetConfirmed` 单已接、落在波 4，
`writeQueue.ts` 那半边已写好，`session.tsx` 的 `reloadWork()` 还没做。
它那边用「还原后整页重载」临时接住了，不阻塞它。
