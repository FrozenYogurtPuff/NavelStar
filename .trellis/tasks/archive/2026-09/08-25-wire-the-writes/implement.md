# 执行计划：把写入接到后端

设计见 `design.md`。这份只管顺序、每步做完能验证什么、在哪里停下来回看。

**并行度由文件所有权决定，不由工作量决定。**

---

## 波 0 · 协调端自己做，不派工

在开第一个子 worktree 之前，全部完成：

- [ ] 确认 `cards-into-the-package` 已并入 `main`。**没并入就不开工**——本任务全部按它合并后的形态设计
- [ ] 核对 citp 交回来的 `api/writeQueue.ts` 与 `research/write-path-contract.md` 是否一致，把偏差记进波 1 的任务书
- [ ] `git merge main` 进 `wire-the-writes`，解冲突
- [ ] `cd frontend && npm ci && npm run api:generate`，核对 `npm run api:check` 通过（citp 的后端会动 schema）
- [ ] `npm run verify` 与 `ruff check backend && mypy backend && python3 -m pytest backend/tests` 全绿
- [ ] **重核 `design.md` 里的每一处行号**，改掉过期的（citp 波 1 动过 `session.tsx:388-414` 一带，行号一定会漂）
- [ ] `task.py start 08-25-wire-the-writes`
- [ ] **planning baseline commit 落到 `wire-the-writes`**——必须在开第一个子 worktree 之前，否则子分支的 base 上没有规划产物，Worker 读不到任务书之外的上下文
- [ ] `orca orchestration run-create` **建自己的 Run**。**绝不 `run-use` 绑到 CONTROL 的 Run**——那会静默顶掉上层绑定且没有任何提示

---

## 波 1 · 地基（并行，文件零重叠）

### FE-a　收编写入链　`wtw-fe-w1-write-queue`　Claude 实现 / Pi 评审

**前提变了**：`api/writeQueue.ts` 由 `cards-into-the-package` 的 `citp-fe-cards` 先建（照 `research/write-path-contract.md`），所以本线不是「建链」而是「收编 + 补齐」。**动手前先读那份规格与 citp 的实现，核对两者一致**；不一致的地方以规格为准，改动前 `ask`。

**只准动**：`frontend/src/api/writeQueue.ts`、`frontend/src/api/writeQueue.test.ts`、`frontend/src/session.tsx`、`frontend/src/variants/VariantA.tsx`、`frontend/src/test-setup.ts`

- [ ] **资料从它的私有机制（`session.tsx:1179-1299`）搬到链上**，行为零变化
- [ ] 搬家时那套注释一句都不许丢
- [ ] `Session` 暴露 `saveStatus`，`VariantA.tsx:145` 那颗写死的绿点接上（三档，**没有 `conflict`**）
- [ ] 为波 2/3/4 注册好已确认状态的槽，**不接变更函数**

**2026-08-28 核过、已由 citp 完成、不要重做**：链的全部签名、失败措辞一处组装、`failureMode: "keep"` 三条规矩连测试、`test-setup.ts` 默认写入桩。

**验收**：资料的行为与本轮之前完全一致（`materials.test.tsx` **一行不改**仍全绿）；顶栏三档能被测试驱动出来；链只有一份。

**回看点**：这条线的价值是**把两份机制收成一份**。如果最后 `session.tsx` 里资料和卡片各自还留着一套，这一波就白做了。

### FE-b　写入路由　`wtw-fe-w1-write-routes`　Claude 实现 / Pi 评审

**只准动**：`frontend/src/api/writes.ts`、`frontend/src/api/contract.ts`、`frontend/src/api/writes.test.ts`（新）

- [ ] 三片的客户端函数全部补齐（`design.md` 5.2），**不含**批量范围端点（它在波 2）
- [ ] 请求体类型一律从 `api/schema.ts` 的 `operations[...]` 取，**不再手写**
- [ ] 删掉 `writes.ts` 顶部「材料路由还不在生成的 schema 里」那段**已经过期**的注释
- [ ] `WriteResult` 多一个变体承载 `deleted` / `cleared`，调用方不用自己 `as`
- [ ] `design.md` 5.3 那张「建了但不接」的表，**逐条抄进 `writes.ts` 的文件注释**

**验收**：后端把任一写入模型改一个字段，`npm run typecheck` 当场红。

**回看点**：**不要给没有前端调用点的端点造函数**（删节拍 / 重排节拍 / 故事线增删 / `PATCH /work` / `delete-impact`），沿用 `writes.ts` 对 `PUT /materials/order` 的既有处理。

### BE　批量节拍范围　`wtw-be-w1-beat-ranges`　Pi 实现 / Claude 评审　**【已批准，必开】**

**只准动**：`backend/**`、`frontend/src/api/schema.ts`（重新生成）

- [ ] `PUT /chapters/{chapter_id}/beat-ranges`，body `{ranges: [{beatId, range|null}, …]}`，**一个事务里整组落库**，校验在整组落定之后跑
- [ ] **不加 migration**（citp 占了 2 号，本端点是纯加法）
- [ ] 重放幂等；少给 / 混进别章的 beatId / 塞重复 各自被 422 挡掉
- [ ] `npm run api:generate` 并提交生成物

**验收**：一次把「A 右移、B 右移」整组发过去成功，而拆成两次逐条发必然有一种顺序被旧校验判重叠——新端点两种情况都对。

---

## 门 G1

| 线 | 评审 | 必查 |
| --- | --- | --- |
| FE-a | **Pi** | `materials.test.tsx` **真的一行没改**；epoch 的证伪测试（把 epoch 检查删掉，测试必须红）；顶栏三档不是写死的；抽取过程里注释没丢 |
| FE-b | **Pi** | 类型真是从生成物取的（改后端一个字段 → typecheck 红）；**没有给无调用点的端点造函数**；`deleted`/`cleared` 不靠 `as` |
| BE | **Claude** | 整组落库在一个事务里；校验在整组落定后跑而不是逐条跑；没有偷加 migration；错误与日志里**不含正文片段** |

---

## 波 2 · 正文与节拍　`wtw-fe-w2-manuscript`　Claude 实现 / Pi 评审

**只准动**：`frontend/src/session.tsx`、`frontend/src/api/writes.ts`、`frontend/src/beats.test.tsx`、`frontend/src/manuscript.test.tsx`（新，若需要）

- [ ] `setDraftText` 接 `PUT /chapters/{id}/text`：防抖写，**切章 / 失焦立即 flush**
- [ ] `setBeatRanges` 接范围写入。**拖拽草稿帧不许发请求**——`onBeatRangesDraft` 与 `onBeatRangesCommit` 调的是同一个函数（`VariantAWrite.tsx:1793-1804`），靠防抖分开，**不改签名**
- [ ] `addBeat` → `POST /chapters/{id}/beats`，**发之前先 flush 正文**（服务端拿已存正文长度校验范围）
- [ ] `addBeat` 同时对上一个节拍发 `PATCH tailFollowing:false`
- [ ] `renameBeat` / `setBeatColor` / `setBeatTailFollowing` → `PATCH /beats/{id}`
- [ ] 范围写入走 `PUT /chapters/{id}/beat-ranges`，**整组一次发**（3.1B 已批准；逐条 `PATCH` 的路线作废）
- [ ] 正文与范围**合成一个 job**，`send` 内部先正文后范围，正文没存住就不动范围（`write-path-contract.md` 5B）
- [ ] `setDraftText` 与 `setBeatRanges` 传 `failureMode: "keep"`——**只有这两处**；同片的 `addBeat` / `renameBeat` / `setBeatColor` / `setBeatTailFollowing` 走默认回滚
- [ ] 横条给正文那条配〔重试保存〕，调 `queue.retry()`

**验收**：打一段字 → 关浏览器重开 → 字还在；断开后端打字 → 顶栏「未保存」、横条说得出原因；拖节拍边界全程只发一次请求。

**回看点**：`setDraftText` 里那段范围重映射（`session.tsx:1606-1279`）**不要动逻辑**，只在它算完之后决定发什么。它是 `remapBeatRangesAfterTextChange` 加末尾跟随的三种情形，改一行就可能让节拍在改稿时错位。

## 门 G2 · Pi 评

必查：草稿帧真的不发请求（把防抖去掉，测试必须红）；`addBeat` 之前正文确实先落库；正文与范围是**一个 job** 而不是靠排队顺序；**只有那两处**传了 `"keep"`；断后端打字**字不消失**且重试能存进去；**日志与错误里不含正文片段**。

---

## 波 3 · 故事计划树　`wtw-fe-w3-plan-tree`　Claude 实现 / Pi 评审

**只准动**：`frontend/src/session.tsx`、`frontend/src/session.test.tsx`、`frontend/src/plan.test.tsx`（新）

- [ ] 八个变更函数接上（`design.md` 2.2 的表）
- [ ] **`POST /plan-nodes` 的 body 不带 `textRefs`**——写入模型是 `extra="forbid"`，带了就是 422
- [ ] 重排发 `PUT /story-lines/{lineId}/node-order`，给**整组兄弟的完整顺序**，禁止「挪到第 N 位」
- [ ] 删除后拿响应 `deleted` 与本地 `removedIds` 对账，不一致当错误报
- [ ] **`insertPlanNode` / `addTextRef` / `ensureChildAndDrill` 的同步返回 id 不许破坏**

**验收**：建树 / 下钻 / 拖排 / 删子树各走一遍，重开后层级与顺序一致，编号仍是 `2.1.1`；下钻不闪不等。

**回看点**：不要为「插入后重新编号」再补一次重排请求——服务端 `_insert_at` 已经把同级兄弟顺次挪开了（`backend/plan.py:218`）。

## 门 G3 · Pi 评

必查：`textRefs` 真的没发出去（构造一次创建，断言 body 的键集合）；重排是整组；`ensureChildAndDrill` 仍在同一 tick 返回 id；断后端建节点会回滚且选中项回到原处。

---

## 波 4 · 时间轴　`wtw-fe-w4-timeline`　Claude 实现 / Pi 评审

**只准动**：`frontend/src/session.tsx`、`frontend/src/timeline.test.tsx`（新）

- [ ] 五个变更函数接上（`design.md` 2.3 的表）
- [ ] `PATCH` **不带** `parentId` / `position`；移动一律走 `PUT /time-nodes/{id}/location`，给 `{parentId, orderedSiblingIds}`
- [ ] 解散走 `POST /time-nodes/{id}/dissolve`，**不是**带 flag 的删除
- [ ] `deleteTimeNode` 的六样本地级联要能**整体回滚**
- [ ] 成功后拿响应 `cleared` 再清一次（应为幂等空操作；不是就报错）
- [ ] 确认框保持前端 `timePointUsage`（`design.md` 5.3 已记账，不调 `delete-impact`）

**验收**：拖动 / 套文件夹 / 解散 / 删除各走一遍，重开后一模一样；`--stress` 包（约 240 个时间点）下可用；断后端删除时六样一起回到删除前。

**回看点**：解散只动分组，**快照与引用一律不碰**。别顺手把它实现成「删除但保留子节点」。

## 门 G4 · Pi 评

必查：`PATCH` 的 body 键集合；解散与删除是两条不同请求；**回滚的证伪测试**（把某一样从回滚里去掉，测试必须红）；`cleared` 不一致时真的报错而不是吞掉。

---

## 收尾

- [ ] `cd frontend && npm run verify`
- [ ] `ruff check backend && mypy backend && python3 -m pytest backend/tests`
- [ ] 浏览器回归，三个包各走一遍：
  ```bash
  python3 -m backend.seed --sample /tmp/巡夜录.navelstar    # 样例
  python3 -m backend.seed --stress /tmp/压力.navelstar      # 约 240 个时间点
  python3 -m backend.seed         /tmp/空包.navelstar        # 空包
  python3 -m backend <包路径> --port <随机端口>
  ```
  **注意**：`?fixture=stress` 已经不再切任何东西（`stressFixture.ts` 已随波 4 退役），压力数据只能从包来。ORCHESTRATION 收尾条里「两条 fixture 怎么切」那句对本树已经过期
- [ ] 每一片各做一次**断电测试**：写入过程中关掉后端，看屏幕说的话对不对
- [ ] `.trellis/spec/frontend/` 记下本轮学到的（写入链的形状、防抖与 flush 的分工、默认写入桩）
- [ ] 顺手改掉 `.trellis/spec/frontend/state-management.md` 开头那句已经过期的「nothing is persisted — reloading the page returns to the fixture」
- [ ] **复核 `research/write-path-contract.md`** —— 它是交给 citp 的交接文档，会被本树自己的后续波次追上（行号、「只有两处」之类的事实）。收口时核一遍，不是写完就封存
- [ ] journal **记「判断错的地方」，不记「做了什么」**——做了什么 git log 里都有
- [ ] 起 dev（随机端口 + `--strictPort`）请作者 review，**不自行合并**
  ```bash
  PORT=$((RANDOM % 10000 + 30000))
  cd frontend && npm run dev -- --port $PORT --strictPort
  ```

---

## 为什么波 2 / 3 / 4 不并行

三片的变更函数**全在 `session.tsx` 这一个文件里**（正文节拍在 `:1223-1356`，计划树在 `:581-700` 与 `:1194`，时间轴在 `:708-760` 与 `:1040-1100`），而并行度按文件所有权定。三个 worker 同时改同一个文件不是并行，是三份互相覆盖的返工。

**考虑过、否掉了**：先把三片的变更函数抽成 `writes/manuscript.ts` / `writes/plan.ts` / `writes/timeline.ts` 三个模块，波 1 搬家、波 2 三线并行。否掉的理由是这些函数读着十几个 ref 与 setter（`deleteTimeNode` 一个就要 nodes / chapters / concepts / relations / 三个 override / planFocus），把它们参数化只是为了迁就排期，换来的是一个更难读的 `session.tsx` 和一次高风险的大搬家——**而且正好落在另一棵树刚改完同一个文件之后**。不值。

真正的并行在波 1（两到三条线）与四道评审门。波 2/3/4 每一波本身很小（各 60–120 行接线），串行是可接受的代价。

---

## 已结束的临时例外：前端评审曾改用 Claude（2026-08-28 当天开始、当天结束）

**用户裁定的临时例外，已恢复原分工。收尾汇报必须列出这一条。**

| 项 | 内容 |
| --- | --- |
| **例外内容** | 仅**前端评审**改用 Claude 实例（独立 worktree、独立上下文、与实现方不同实例）。**后端实现始终只能是 Pi**，从未放宽 |
| **原因** | Codex 短窗配额打满（`Codex S ████████ 100%`）。Pi 终端一律回 `Error: Codex error: The usage limit has been reached`，前端评审无人可派 |
| **涉及的 worktree** | `wtw-fe-w1-write-queue-r2-review`、`wtw-fe-w1-write-routes-r2-review`、`wtw-fe-w2-manuscript-r2-review`、`wtw-fe-w3-plan-tree-review` |
| **恢复时间与依据** | 2026-08-28，用户更换为有余额的模型后。CONTROL 用可证伪探针确认（向此前不执行的 Pi 终端发写文件命令，文件出现），不是听说 |
| **恢复后的处置** | 例外期内已完成或在跑的 Claude 评审**结论有效、照常收口合入**，不推倒重来。换回只针对此后新派的评审 |

**波 4 的评审用 Pi。**

---

## 返回值只回答「我这一步做成了」，不回答「对面怎么了」

**今天四次事故是同一个形状**，写在这里免得第五次：

| 现象 | 返回值说的 | 真相 |
| --- | --- | --- |
| `terminal send` 漏 `--enter` | `ok: true` | 字停在对方输入行里，从没提交 |
| 参数名写错（`--text` 之于 `--body`、`--from` 之于 `check`） | `ok: false` | 但输出看着像成功，退出码还是 0 |
| handle 取错 | `ok: false` | 发给了不存在的终端 |
| `worker_done` 通道作废 | worker 侧报错 | 与「还在干活」长得一模一样 |

**唯一挡得住的做法是换一个能证伪的观测点**，而且这个观测点必须**不经过你刚才那次调用**：

1. **读对方输入行** —— `orca terminal read --terminal <h> --screen`，
   内容在 `result.terminal.tail`，**不在 `result` 顶层**
2. **transcript mtime** —— Claude worker 最可靠的存活信号
3. **发一条写文件的探针** —— 让对方 `echo alive > /tmp/xxx`，文件出现才算活着
4. **数分支提交数 / 工作区改动** —— 交付与否的独立事实

今天判 Pi 死活、判自己有没有在等、判 worker 交没交，全靠这四样，**没有一样是靠返回值**。

**每次用一个新观测点之前，先拿一个「我确知在干活」的对象做对照。** 今天两个观测点
（`terminal read` 的错误解析、工作区文件 mtime）都是靠对照才发现它们对任何输入都给同一个答案。

---

## 派发

- **分工**：前端实现 `claude` / 前端评审 `pi`；后端实现 `pi` / 后端评审 `claude`
- **命名**：`<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]`，本任务 initials = **`wtw`**
- **base**：**实现** worktree 一律 `--base-branch wire-the-writes`；**评审** worktree 的 base 必须是**被评审的那条实现分支**，不是特性分支。
  base 挑错的话，评审者在一份没有那些改动的代码上核验，会报出一堆假的「不通过」——这是诊断表里点名的坑，出现异常先怀疑它
- **`w` 只标 sub-feature**；评审意见与对应修改**不许自增 `w`**，优先交回原 implementer 与原 reviewer 原地闭环，原地做不了才 `-r<N>`
- **reviewer 只出意见，一行都不改**
- **上浮**：拿不准就 `ask` 阻塞；有把握且属于记账 / 机制 / 被技术约束逼出来的自己定，在 `worker_done` 里说一声
- 每份任务书交代：`task.py start`、补 `.trellis/.developer`、`cd frontend && npm ci`、验证命令、**只准动哪些文件**、禁止 `run-create` / `run-use` / `run-current`、做完提交到本子分支
- 心跳改成 20 分钟一次
- **派完就更新那个子 worktree 的卡片**，写一句它在做什么；收活或退回时改掉
- **一波收口之后自己接着派下一波，不等 CONTROL 回话。** 只有三件事该停：需要人拍板（用 `ask` 阻塞）、撞上跨树的事、整棵树干完了
- **每份任务书必须写「`worker_done` 发不出去时把 hash 写在终端第一行然后停下」**（见 `research/w1-briefs.md` 公共段）
- **每个回合的最后一个工具调用必须是 `check --wait`。** 总结写在等待**之前**，不写在之后——
  一句「等结论出来我再处理」是计划不是动作，回合一结束就没人在等，worker 报上来的东西
  只会躺在收件箱里。自查一招：`orca terminal read --terminal <自己的 handle>`，
  看状态栏有没有 `N shell`；没有就是没在等
- **收尾的 `check` 必须带上一轮的 `--ack <delivery_id>`**（2026-08-30 查明）。绑定 Run
  **会一直重放同一批投递直到 ack**（`check --help` 原文）。只跑 `check --wait` 不 ack，
  队列被旧批顶死原地打转，新消息永远排在后面进不来。
  **「`--wait` 立刻返回同一条」是没 ack 的症状，不是通道故障**——我曾据此误判「dispatch 通道
  不可靠」并上报，错了。一条 2026-08-28 的越界请示就这么卡了两天（见决策 #21）。

- **`--return-preamble` 的输出千万别用 `tail` 截**。前导**只在 dispatch 当刻产生、不落库**，
  `dispatch-show` 只回状态行不回正文，截掉就再也取不回来。**一律 `> 文件`，再核对字节数与
  TASK 段**。取不回时的唯一出路：`worker-abandon --dispatch <ctx>` 围掉旧 dispatch
  （保留终端进程）→ `task-update --status ready` → 重新 dispatch。

- **`worker-start` 报 `dispatch_input: agent_prompt_stalled` 之后，那个失败的 dispatch 仍然是
  active**，会挡住 `task-update --status ready`（「cannot move to ready while Dispatch … is
  active」）。完整顺序是：`worker-start`（预期失败）→ **`worker-abandon` 掉它报出的 ctx** →
  `task-update --status ready` → `dispatch --return-preamble > 文件` → `terminal send --enter`。

- **`--effort` 必须配 `--model`**，单独给会被拒。

- **发前导之前必须先 `terminal read` 看输入行,而且这条不能只做一半**（2026-08-30 又踩一次）。
  `worker-start` 的 `agent_prompt_stalled` 意思是**旧前导已经被打进输入行、只差回车**。
  我的新前导接在它后面发出去,agent 读到的是**先出现的那个 ctx**——也就是我刚
  `worker-abandon` 掉的那个,于是它的 `ask` / `send` / `worker_done` 全被判
  「capability is revoked」。
  **故障签名:worker 在用一个我已经 abandon 的 ctx。** 两台机器同一轮里,
  pi 那台我读了输入行(干净,pi 刚启动)所以没事,claude 这台我没读——**漏的是我自己定的规矩**。
  补救有效:发一行短消息把有效 `--dispatch-id` 告诉它,任务内容不用重发。
  真正的预防:`worker-abandon` 之后、发新前导之前,**先把输入行清干净再发**。

- **长任务书一律写文件、只发一行路径**（2026-08-30 用户裁定）。往输入行灌几千字本身就是
  那条吃字故障的触发条件；任务书先提交到 base 分支，派工消息里只给「分支 + 仓库内相对路径」。
  **放行阀**：改动小、只碰一两个文件时，通道再吃一次就别再修了——协调端自己实现、提交，
  在上浮里注明「本轮 FC 直接实现，原因是 dispatch 通道不可靠」。目标是用户看到结果，不是保住派活姿势。

- **派工前先清空对方的输入行**（2026-08-30 查明的根因，比下面那条更靠前）：

  `worker-start` 报 `stage=dispatch_input` 失败时，它**已经把 A 前导敲进了对方的输入行、但没按回车**。
  你随后 `terminal send` 的正文是**追加**上去的，而一段几千字的粘贴接在一段没提交的长文本后面，
  会被终端的行编辑吃掉中间一大段——2026-08-30 实测：我送进去 6248 字（B 前导 + 任务段），
  落地的那条消息里 **B 前导整段没了、任务规格被切成两半拼在一起**，只有末尾的任务段完好。
  `terminal send` 照样返回 `ok: true`。

  **所以顺序是**：`--interrupt` 或先送一次空回车把输入行清干净 → 再送正文 → 再验 ctx。
  验的时候不要只 `grep`：**把 transcript 里那条 user 消息整段取出来看首尾**，
  长度对不上就是被吃了，而不是没送到。

- **派工后必须验「它拿到的是哪个 dispatch id」**（2026-08-28 实测，四例三反一正）：

  `worker-start` 在启动 agent 时**自己注入了一份前导**（dispatch A），而五步流程里的
  `task-update --status ready` **正是把 A 作废的那一步**。随后 `dispatch --return-preamble`
  取到的是 B，但 worker 的上下文里往往只有 A —— 于是它干完活报 `worker_done`，
  收到 `Dispatch ctx_... capability is revoked`，**那条通道已作废，重试多少次都没用**。

  | worker | transcript 里的 ctx | 送进去的 ctx | 报告 |
  | --- | --- | --- | --- |
  | write-queue / write-routes / BE 评审 | 只有 A | B | 全被拒 |
  | 波 2 manuscript | A **和** B 都有 | B | **成功** |

  **派完立刻验**（一条命令，比事后巡检便宜得多）：

  ```bash
  grep -c "<你送进去的 ctx>" ~/.claude/projects/<worktree 路径转->/*.jsonl
  ```

  数到 0 就说明**这个 worker 报不出来**——别再等它的 `worker_done`，直接按扫分支收。
  Pi worker 没有 transcript，验不了，一律当作报不出来处理。

- **消息通道不可靠时，收活靠扫分支，不靠等消息。** 所以 `check --wait` 的 timeout 要短
  （几分钟量级），**让每次醒来都做一次扫描**——超时设 50 分钟而分支 7 分钟前就好了，
  等于白等 43 分钟。扫描是主循环的常态动作，不是超时后的补救。

- **怎么判一个 worker 是在想还是停住了**（2026-08-28 实测，别再重新试一遍）：

  | 探针 | 对 Claude worker | 对 Pi worker |
  | --- | --- | --- |
  | transcript mtime（`~/.claude/projects/<路径转->/`）| **可靠**，几秒内还在写就是在干活 | 无 transcript，用不了 |
  | `orca terminal read --screen` | **可靠且必做** —— 屏幕上常常直接印着原因 | **可靠**，Pi 唯一能用的探针 |
  | worktree 的 `lastActivityAt` | **不可靠**，正在写代码的 worker 显示 73 分钟没动 | 同样不可靠 |
  | 工作区文件 mtime（含 `.git`）| 会漏，评审跑完变异会改回去 | **已交报告的对照也是 0**，分不出来 |

  **读终端的正确姿势**（2026-08-28 血的教训）：输出在 `result.terminal.tail` 里，**不在
  `result` 顶层**。我一度在顶层找 `text` / `content` / `output`，取不到就报「0 字」，
  据此断言「这个探针没用」并写进了这份文件——**一条建立在我自己解析 bug 上的规矩**。

  ```bash
  orca terminal read --terminal <handle> --screen --limit 60 --json \
    | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["terminal"]["tail"])'
  ```

  **探针失败时，读屏幕是必做的下一步，不是可选项。** 「没反应」只是症状，
  原因往往原样印在屏幕上——这次印的是 `Error: Codex error: The usage limit has been reached`
  和状态条 `Codex S ████████ 100%`。我少了这一步，就把「配额打满」误判成了「Pi 全线故障」，
  还向上报了一个「波及所有树」的错误结论（实际别的树的 Pi 正在干活）。

  这与 `ok: true` 那条是同一类：**返回值只回答「我这一步做成了没有」，不回答「对面发生了什么」。**

  **每次用一个新探针之前，先拿一个「我确知在干活」的终端做对照。** 这一天里两个探针
  都是靠对照才发现它们对任何输入都给同一个答案的。

- **`check --wait` 超时后第一件事是扫分支，不是接着等**：
  ```bash
  for B in <本波每条 worker 分支>; do echo "$B: $(git rev-list --count wire-the-writes..$B)"; done
  ```
  **超时不等于没进展。** worker 报不出来时，沉默和「还在干活」长得一模一样——2026-08-28
  就是这么白等了 12 分钟，三条线其实早已交付。分支领先数是不依赖消息通道的独立信号
- 波 1 三份任务书已备好：`research/w1-briefs.md`

**同波内没有任何文件被两个 worker 共享。**`session.tsx` 归 FE-a 一条线，波 2/3/4 是它的第二、三、四次派工。

## 第六条协议修正：清输入行要用 `Esc`，`^U ^K` 清不掉多行草稿（2026-08-30）

派 `wtw-fe-ui4` 时又撞上 `agent_prompt_stalled`。这次我按规矩**先看了输入行**，
看到整段 preamble 以 `draft` 的形态躺在那里（打进去了，没回车）。

**清它的时候发现记在这里的手法是错的：**

```
连发 6 次 \x15\x0b（^U ^K）→ draft 仍在，只是被削短
连发 3 次 \x1b（Esc）      → draft = None
```

`^U`/`^K` 是**单行**编辑键，Claude Code 的 TUI 里一段多行粘贴它们只能啃掉一行。
**Esc 才是清整个输入框的那个键。**

以后六步里的第三步写死为：

```
orca terminal send --terminal <T> --text $'\x1b'   # ×3
orca terminal read  --terminal <T> --json | ... 断言 draft == None
```

**断言那一步不能省。**「我发了 Esc」和「输入行空了」是两件事——
返回值只回答「我这一步做成了」。这次是 `draft = None` 让我确信可以往下走。

另：新 preamble 送出去之后，我 grep 了它里面的 `ctx_`：
新的 `ctx_cb07660b089b` 出现 3 次，被弃的 `ctx_729d4d7cc1ed` 出现 **0 次**。
上一轮就是这一处没查，实现者读到了旧 ctx，`worker_done` 全被判「能力已撤销」。
**这个 grep 从今天起是六步的一部分。**

## 第七条协议修正：`check --wait` 会静默饿死，每轮必须先跑一次裸 `check`（2026-08-30）

第 4 批派工后，我连着约两小时每轮都以 `check --wait` 收尾，每一次都回
「Wait timed out; no messages were consumed.」我据此认为「实现者还在干活，没消息」。

**实际上同一时刻队列里堆着 26 条。** 一次裸 `check --json` 把 26 条全倒了出来。

`--wait` 空手而归**不等于**没有消息。这两小时里实现者是被我卡住的：它问了一个
需要我回答的问题，然后发了约 10 条心跳、一次重问，最后停止轮询。它没有做错任何事。

以后每轮收尾写死为两步：

```
orca orchestration check --json        # 裸的，先跑，看真实队列
orca orchestration check --wait ...    # 再挂等，仍然是本轮最后一个调用
```

**裸 `check` 不能省。**「`--wait` 超时」只回答「我这一次挂等期间没被唤醒」，
它从不回答「对面没给我发东西」——又一次「返回值只说明我这一步成功了」。

代价记在这里：一个实现者被空等了两小时，而我每一轮都以为自己在正常等待。
这条卡点是我的信道造成的，已经如实告诉过它。

## 第八条协议修正：输入行空的**也会**被吃——真正的前提是「对方正忙」（2026-08-30）

派 UI4 返修时又被吃了一次,而且这次**六步我是照做了的**:
`terminal read` 看过输入行、发过 `Esc` ×3、前导取到文件里核过字节数和 ctx（4939 字,新 ctx ×3、旧 ctx ×0）。

送进去 5134 字节,`accepted: true`。**落地的只有末尾七个字:「main。改完回报。」**

差别在哪:上一次(第六条)的前提是「输入行里有未提交的草稿」。**这一次输入行是空的**,
但对方 agent 正在跑一个工具调用(终端尾部是 `· Ionizing… (37s)`)。

**所以真正的触发条件不是「草稿非空」,是「对方正忙」。**
`Esc` 清得掉草稿,清不掉「它正在思考」这件事;长粘贴打进一个正在渲染的 TUI 就会被截。

以后六步的第三步补一句:

```
清完输入行之后,再确认对方是 idle——终端尾部不能有 “· …ing…” 那行活动指示
不是 idle 就别发长前导,等,或者改发短消息
```

补救仍然有效(第六条里记的那条):**发一条短消息把有效 `--dispatch-id` 和文件路径告诉它,
任务内容不用重发。** 这次就是这么救回来的,短消息没有被吃。

代价:一次多余的往返。比起上一次(实现者拿着作废 ctx 干完一整轮活)便宜得多,
因为这一次我**发完就验了 transcript**,当场看见只落地七个字,而不是等它报 `worker_done` 才发现。
**「发完立刻验落地」这一步是这次唯一让它没变成事故的东西。**

## 前端评审的标准：**评审自己也要跑变异**（2026-08-30，CONTROL 定，往后照此办）

UI4 那份 Pi 评审（`wtw-fe-ui4-review` 的 `research/ui4-review.md`）立了标准，往后前端评审都按它：

**它没有只读实现者的报告。** 三件事它自己动手跑了：

1. 把 `manuscript.ts:45` 的 `*` 在**临时副本里**恢复成 `+` 实跑，拿到 `3 failed / 2 passed` 和具体行号。
2. 后端镜像照做，拿到 `test_seed.py:120` 的实际失败。
3. `/\n\s*/g` 与 `/\n\s*\n*/g` 是否等价，它不靠论证——7 种字符（`a` `b` 空格 Tab 换行 CR NBSP）
   组长度 0–6 共 **823,543 个输入**穷举，比对全部匹配位置与匹配文本，零差异。

**为什么这条要立成标准**：实现者报「变异没打红」时，评审只有两条路——信它，或者自己跑一遍。
信它的评审只能复述实现者的话；自己跑的评审能分辨「变异写坏了」和「这段代码根本没人依赖」，
而这两者的修法完全相反。UI4 的 F1 正是后者，靠读报告读不出来。

**但要防一处误用**：等价性证明（第 3 条）证的是「新旧规则行为相同」，
**不证明「这段代码有测试覆盖」**。它不能当免测理由——UI4 的 F1 覆盖缺口，在那份穷举之后原样存在。

## 第九条协议修正：`check --json` 回的 `runId` 是**我自己的收件箱**，不是 CONTROL（2026-08-30）

上浮时把 `--to run:run_84e1a9fe64c3` 当成了 CONTROL，那是**我自己的 run**——
`orca orchestration check --json` 回的 `runId` 字段就是它，形状和 CONTROL 的 run id 一模一样。
消息 `accepted: true`、`to_handle` 回显正常，**投进了我自己的收件箱**。

**这个错误没有任何返回值能告诉你。** 发送成功、回执完整、字段全对，只是收件人是自己。
要到 CONTROL 那边久久没有回音，才会开始怀疑——那时候已经等掉一轮。

- **CONTROL 的 run 是 `run_9902db8349e9`。** 上浮一律 `--to run:run_9902db8349e9`。
- **`check` 回的 `runId` 只能用来读，不能用来发。**
- 发完之后要确认收件人的，看 `--json` 里的 `message.to_handle`，
  确认它**不等于**你自己 `check` 里的那个 `runId`。

同一族的老毛病（第七条、第八条）：**返回值只回答「我这一步做成了」，不回答「对面收到了没有」。**
这一条更狠一点——它连「对面是谁」都不回答。
