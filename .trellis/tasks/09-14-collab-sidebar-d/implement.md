# 协作栏换成原型 D · 执行计划

需求：`prd.md`；设计与决策清单（D1–D53）：`design.md`；现状：`research/gap-analysis.md` + `research/gap-analysis-fe-review.md`；撤回的后端调研：`research/undo-backend.md`。

**开工条件**：作者 2026-09-14「改完直接开工」，**放行由 CONTROL 给**。放行之前不 `task.py start`、不建分支、不写代码；放行之后第一件事 `python3 ./.trellis/scripts/task.py start .trellis/tasks/09-14-collab-sidebar-d`（`task.py` 若要别的写法照它的帮助改），然后 B0。撤回已定稿（`design.md` §4.2）；标【问作者】的五条（D43、D45、D47、D51、D53）等作者回话，BU-F 开工前没有回话就按推荐做——它们只影响文案和一处判断，不挡 BU-B。

## 0. 规矩

### 0.1 分支与提交

- 在**主检出**（`/Volumes/YumePower/Projects/NavelStarReload`）上从 `main` 开分支 `collab-sidebar-d`（作者确认就在 5174 做）。
  - 主检出的 `./data` 是作者唯一的活书（被 gitignore）。换分支不碰它；**禁止 `git clean -x`、禁止删检出**。
  - 5174 跑的就是主检出：分支期间作者在 5174 上看到的是分支。每块开工前在报告里说一句「这一块做完 5174 上会看到什么」；要让作者回看 main 时由 CONTROL 切分支。
  - 8000 是作者的真后端：只有 BU-B 动后端，在独立工作树里做（D38），合回之后 8000 要不要重启由 CONTROL 定。
- 提交一律 `git commit -F <文件>`；结尾带仓库约定的署名行。
- **第一笔提交（B0）**：`frontend/src/prototypes/` 整份 + `App.tsx` 的 `/proto` 路由，当参照。**最后一笔（B7）**：删掉全部原型和 `/proto` 路由。
- **合进 `main` 要作者点头**，不自动合。
- 每块结束：`npm run verify` 绿 → 提交 → 交评审 → 评审过 → 下一块。评审的发现回到实现者手里原地修（评审者不改代码）。

### 0.2 真浏览器自查环境：书的副本（CONTROL 审阅 a；`design.md` §12、D36）

5174 → 8000 只留给作者验收。前端和评审的真浏览器自查一律在副本上做。

开工前核一次（只读）：

```bash
grep -rn "Path.home()\|expanduser" backend/*.py     # 看有没有绕过下面两个变量、会落到 ~ 的写路径
```

起副本（每次自查前）：

```bash
SC=$(mktemp -d /tmp/navelstar-selfcheck.XXXXXX)
mkdir -p "$SC/works" "$SC/config"
cp -R data/巡夜录.navelstar "$SC/works/"                                     # .navelstar 是目录
cp "${XDG_CONFIG_HOME:-$HOME/.config}/navelstar/settings.json" "$SC/config/"  # 作者的模型档案（含密钥，只放这里）
( NAVELSTAR_CONFIG_HOME="$SC/config" NAVELSTAR_WORKS_HOME="$SC/works" \
  nohup python3 -m backend "$SC/works/巡夜录.navelstar" --port 8010 > "$SC/backend.log" 2>&1 & echo $! > "$SC/backend.pid" )
( cd frontend && VITE_API_TARGET=http://127.0.0.1:8010 \
  nohup npx vite --host 127.0.0.1 --port 5180 --strictPort > "$SC/vite.log" 2>&1 & echo $! > "$SC/vite.pid" )
```

- 确认：8010 与 5180 都 `curl` 得通；两个 PID 的父进程是 1；在 5180 上改一个字后，`data/巡夜录.navelstar` 的修改时间不变。
- `grep` 若查出有路径绕过那两个变量写到 `~`：再给后端加 `HOME="$SC/home"`，加之前先确认后端依赖在 `HOME` 改掉之后仍能导入。
- 不带 `--force` 起 vite；5180 起不来或 5174 冒出依赖错误，先停 5180、报告 CONTROL，不碰 5174。
- 用完：`kill $(cat "$SC/backend.pid") $(cat "$SC/vite.pid")`，确认端口已空，`rm -rf "$SC"`。模型档案的拷贝不进库、不贴进报告。
- 浏览器：真实点击；自查完关掉自己开的标签页（一台 Chrome 同一时间只让一个 agent 驱动）。

## 1. 分块总览

| 块 | 做什么 | 主要文件（只有这一块改） | 实现 / 评审 | 依赖 | 可并行 |
| --- | --- | --- | --- | --- | --- |
| B0 | 参照提交 | `prototypes/**`、`App.tsx` | 前端 / — | 放行 | — |
| B1 | 纯函数与数据投影 | `diff.ts`、`diff.test.ts`（新）、`agent/rounds.ts`(+test)、`agent/toolSummary.ts`(+test)、`agent/collabOutcome.ts`(+test，新) | 前端 / Pi | B0 | 与 BU-B |
| B2 | 一轮组件 + 活对话换上 + 失败与重试 | `agent/CollabRound.tsx`(+test，新)、`agent/CollabThread.tsx`、`CollabThread.test.tsx`、`margin-panel.test.tsx` | 前端 / Pi | B1 | 与 B3、BU-B |
| B3 | 提议卡外观 | `agent/ChangeListPanel.tsx`、`ChangeListPanel.test.tsx`（可能加 `agent/changeText.tsx`） | 前端（或另派的前端）/ Pi | B1 | 与 B2、BU-B |
| B4 | 导航条 | `agent/JumpRail.tsx`、`agent/roundTracking.ts`、`agent/useThreadProposals.ts`（新，+test）、`session.tsx`（计数）、`CollabThread.tsx`（挂载）、`ChangeListPanel.tsx`（报一声） | 前端 / Pi | B2、B3 | 与 BU-B |
| BU-B | 撤回 · 后端 | `backend/change_set.py`、`backend/app.py`、后端 DTO 所在文件、`backend/tests/**`、生成的 `frontend/src/api/schema.ts` | 后端 agent / 前端 | 放行 | 与 B1–B5 |
| BU-F | 撤回 · 前端 | `changeList.ts`(+test)、`api/writes.ts`(+test)、`agent/ChangeListPanel.tsx`、`ChangeListPanel.test.tsx`、`variants/VariantAWrite.tsx` 的 `ChangeListTab`、`agent/collabOutcome.ts`(+test)、`session.tsx`（如需） | 前端 / 后端 agent | B4、BU-B 评审过 | 不与 B5 同时 |
| B5 | 历史卷宗 + 只读那一条 | `agent/CollabHistory.tsx`、`agent/ReadOnlyProposal.tsx`（新）、`collab-history.test.tsx`、`multi-thread.test.tsx`、`variants/VariantAWrite.tsx` 的 `CollabTab` | 前端 / Pi | B2、B4 | 与 BU-B |
| B6 | 全量回归与验收 | 不改功能 | 前端 / Pi | B5、BU-F | — |
| B7 | 删原型与 `/proto` | `prototypes/**`、`App.tsx` | 前端 / Pi | 作者验收通过 | — |

**默认顺序**：B0 → B1 → B2 →（B3）→ B4 → BU-F（若 BU-B 已评审过）→ B5 → B6 → B7；BU-B 由后端 agent 放行即开、全程并行。B5 开工时 BU-B 还没评审过，就先做 B5，BU-F 挪到 B5 之后——两者不同时做。CONTROL 若另派一个前端实现者，B3 交给他与 B2 同时做。

**同一文件的先后**：`ChangeListPanel.tsx`：B3 → B4 → BU-F；`VariantAWrite.tsx`：B5 与 BU-F 不同时；`CollabThread.tsx`：B2 → B4；`session.tsx`：B4 → BU-F；`collabOutcome.ts`：B1 → BU-F。

**评审**：每块写死基线 sha；评审在游离检出里跑（`git worktree add --detach <path> <sha>`，`node_modules` 软链）。BU-B 前端评审；BU-F 后端 agent 评审。

## 2. 各块的步骤、验证与门槛

通用验证命令（每块都跑）：

```bash
cd frontend && npm run verify          # api:check + typecheck + test:run + build
```

`verify` 满负载偶有组件测试 5s 超时假红：红在没碰过的文件上，先单跑那个文件、再整跑一次再下结论。原始输出落盘再读（rtk 会压掉数字）。后端块另跑后端测试（命令照仓库现有写法，BU-B 开工时写进这里）。

### B0 · 参照提交

- 在 main 上 `git switch -c collab-sidebar-d`；`npm run verify` 绿；提交 `frontend/src/prototypes/**` + `frontend/src/App.tsx`，说明写「参照：原型 A/B/C/D，B7 删除」。
- 门槛：`git show --stat HEAD` 只有这两处。

### B1 · 纯函数与数据投影

1. `diff.ts`：搬判据与长改动那一族（D9），注释原样搬。
2. `diff.test.ts`（新）：搬原型两份测试的用例；fixture 守卫改成直接给字符串。
3. `rounds.ts`：`Round.createdAt`（D16）。先核 `AgentRound.createdAt` 的名字与可空性。
4. `toolSummary.ts`：`basisSources`（D12）；现有 `basisLines` 测试一条不改。
5. `collabOutcome.ts`（新）：一轮结果、结果行、筛选归属、`timeBucket`、按章分组、相对时间。
6. 核对项：`ChangeSetView` 有没有 `roundId`；没有就写进报告，B5 降级。
- 验证：`npx vitest run src/diff.test.ts src/agent/rounds.test.ts src/agent/toolSummary.test.ts src/agent/collabOutcome.test.ts` + `npm run verify`。
- 变异（副本检出里）：判据与长改动常量各改错一次；`basisSources` 去掉去重 / missed 闸门；`parseStoredThread` 不收 `createdAt`——对应测试必须红。
- 评审门槛：导出面只增不减；没有 UI 改动；变异结果附报告。

### B2 · 一轮组件 + 活对话换上

1. `CollabRound.tsx`（`design.md` §3）；「本轮明细」进过程页签底部（D13）。
2. `CollabThread.tsx`：轮次那一片换成 `CollabRound`；旧 `RoundCard` 一族退场；`CollabHistory.tsx` 暂时也换成 `CollabRound`（只换 import 与调用）。
3. 失败交给最后一轮；「重试」接 `send(question)`（D15）。
4. `data-testid="collab-thread"` 保住。
5. 测试按 `design.md` §8；每删一条旧测试写明理由（引 D 编号）。
- 验证：`npx vitest run src/agent/` + `npm run verify`。
- 真浏览器（副本 5180，316px）：分隔 / 抬头 / 气泡 / 参考了 / 页签；跳步高亮；思考 5 行；本轮明细；在副本的模型档案里填一个不可达的地址，看「无响应 + 重试」；三页各看一次。
- 变异：参考了去掉 missed 闸门 / 混进提议、相邻思考不并、失败不挂最后一轮、重试不走 `send`——对应测试必须红。
- 评审门槛：`CollabThread.tsx` 里 runtime / probe / pendingAsk / send / Composer 段落 diff 为零或只有调用点。

### B3 · 提议卡外观

1. 文本族换成 `TextChange`（逐字 / 对照 + 长改动）；结构族不动（D6）。
2. 删 `Summary` / `changeSummary` 与「退成摘要」那段；原注释划掉留痕（D4）。
3. 抬头「待你处理」；「在正文里看」只在 `onScreen !== null` 时出现（D5）；手动切换记在模块级 Map（D7）。
4. 裁切一律 `overflow: clip`（D37）。
5. 测试：`:445`、`:467` 摘要断言换掉；加逐字 / 对照、长改动、在正文里看、结构族无切换。
- 验证：`npx vitest run src/agent/ChangeListPanel.test.tsx src/variants/VariantAWrite.test.tsx` + `npm run verify`。
- 真浏览器（副本 5180）：**在副本上**让 agent 造一张只换一个词、一张碎改、一张 500 多字的重写、一张大段续写（CONTROL 审阅 c）；逐字 / 对照、展开全文 / 收回、「…未改 N 字…」、在正文里看进出预览；Tab 进限高卡里的按钮、再从参考了跳过去，卡内容不许被滚走。
- 变异：长改动阈值改错、在正文里看对不可预览条目也出现、切换不记住——必须红。
- 评审门槛：`adopt` / `discard` / `askAgain` / 历史点 / 热刷新 diff 为零；采纳口径那一组（`:724` 起）一条没动；`grep -n "overflow-hidden\|overflow: \"hidden\"" frontend/src/agent/ChangeListPanel.tsx frontend/src/agent/changeText.tsx` 为零。

### B4 · 导航条

1. `roundTracking.ts`：`currentRoundAt` + 落点状态机（D19）。
2. `JumpRail.tsx`：照原型；闪底色 CSS 动画。
3. 滚动容器往上找（D17）；sticky 右栏。
4. `useThreadProposals` + `noteChangeDecision`；`ChangeListPanel` 做完决定调 `onDecision`（D25）。
5. 挂载按 D18。
- 验证：`npx vitest run src/agent/roundTracking.test.ts src/agent/JumpRail.test.tsx src/agent/` + `npm run verify`。
- 真浏览器（副本 5180，必须）：≥ 10 轮的对话（在副本上多问几轮）：慢滚只一根深色；悬停让位；点第 5 根、最后一根；**标签页切到后台再点**；键盘；应用一条后小点消失；三页各点一次。
- 变异：`currentRoundAt` 边界、程序滚动解钉、不重读状态——必须红。
- 评审门槛：`grep -n "setTimeout" frontend/src/agent/JumpRail.tsx frontend/src/agent/roundTracking.ts` 为零；`ChangeListPanel.tsx` 本块只有 `onDecision` 那几行。

### BU-B · 撤回 · 后端（后端 agent 实现，前端评审）

- 在独立工作树里做：`git worktree add ../NavelStarReload-undo-be -b collab-sidebar-d-undo-be collab-sidebar-d`（路径与分支名可由 CONTROL 改）。只动下列文件。
- 步骤（`design.md` §4.2.5）：
  1. `backend/change_set.py`：`ChangeStatus` 加 `reverted`；两张表 CHECK 照现有重建表迁移更新；`change_item` 加 `application_json`、`reverted_at`（没有采纳时刻列就加 `adopted_at`）；`update_status(adopted)` 收并校验 `application`（按 `design.md` §4.2.4 那张表的五类形状，闭集）；新 `revert_item(id)`：`adopted` 且有采纳记录 → `reverted` + `reverted_at`，否则抛 `not_adopted` / `no_application` / `already_reverted`。
  2. `backend/app.py`：PATCH status 的 body 收可选 `application`；新增 `POST /change-items/{id}/revert`，409 + 错误码。
  3. DTO：`ChangeItemView` 加 `application`、`revertedAt`；`ChangeStatusBody` 加 `application`。
  4. 测试：`test_change_set.py`（迁移、合法 / 非法转换、重复撤回、旧条目 `no_application`、同组不复活、PATCH 收 / 拒 `application`）；`test_contract.py` 闭集、`test_response_shapes.py`；agent 读条目状态的工具若念状态给模型，`test_agent_tools.py` 确认 `reverted` 不被当 `pending` / `adopted`。
  5. 在干净的后端检出上重新生成 `frontend/src/api/schema.ts`，`npm run api:check` 绿（D39）。
- 不做：后端不写作品、不做反向写回、不建依赖表、不区分改动来源（D40、C2、C3）。
- 真浏览器：无（后端块）；接口用 `curl` 在 BU-B 那棵树起的副本后端上走一遍：采纳带记录 → 撤回 200 → 再撤回 409 `already_reverted`；旧条目撤回 409 `no_application`。
- 变异：`revert_item` 放过非 `adopted`、放过没采纳记录、PATCH 收了不认识的类别——后端测试必须红。
- 评审（前端）门槛：只动了上列文件；每个错误码都有测试；采纳那条老路（同组顶掉）测试一条没改；后端测试全绿、`api:check` 绿。
- 合回：评审过后由前端合回 `collab-sidebar-d`，**与 BU-F 第 0 步同一次合并**（D39）。8000 要不要重启由 CONTROL 定。

### BU-F · 撤回 · 前端（前端实现，后端 agent 评审）

- 开工条件：B4 完成；BU-B 评审过；B5 不在进行中；【问作者】五条有回话就照回话，没有就按推荐。
- 步骤（`design.md` §4.2）：
  0. 合回 BU-B 的同一次合并里补上编译点：`ChangeStatus` 多了 `reverted`，`SETTLED` 加「已撤回」，其余按状态穷举的地方（`awaitsDecision`、`collabOutcome.ts` 等）补齐；合并提交 `verify` 绿。
  1. `changeList.ts`：`applicationOf(item, apply, work)`；`assessUndo(item, work)` → `revertible`（带逆操作）/ `modified` / `legacy` / `unsupported`；`ChangeApply` 加 `cardSnapshotRemove` 一支（D44）。纯函数，放 `assess` 旁边。
  2. `api/writes.ts`：`setChangeItemStatus` 带 `application`；`revertChangeItem(id)`，把 409 的错误码交给调用方。
  3. `ChangeListPanel.tsx`：采纳记状态那一次带上 `applicationOf(...)`；「已采纳」那一档按 `assessUndo` 画四种长相（`design.md` §4.2.6）；撤回动作按 `design.md` §4.2.3 的四步；成功调 `onDecision`；记忆键按条目的「撤回变更前」点。
  4. `VariantAWrite.tsx` 的 `ChangeListTab`：`applyToWork` 认 `cardSnapshotRemove`（接 session 现成的删快照写路径，`session.tsx:3525`）；其余逆操作本来就是现有的 `ChangeApply` 形状。
  5. `collabOutcome.ts`：「已撤回」的计法（D46）。
- 测试（`design.md` §8「新增（撤回，BU-F）」那一格）；采纳口径那一组一条不动、照旧绿，另加一条断言 PATCH body 带 `application`。
- 真浏览器（副本 5180）：在副本上应用一条改正文再撤回，正文回到原样、历史版本里多一条「撤回变更前」；应用之后在正文里改那一段一个字 →「已经修改，无法撤回」；同章别处改一个字 → 仍能撤；一起采纳两条（同一处连着改）→ 前一条撤不回、后一条撤了之后前一条能撤；卡片描述在某一刻新立版本的那种撤回后那一刻回到沿用；新增类的卡上「这一类改动不能撤回」；撤回之后导航条小点、历史红点与筛选跟着变；只读历史里没有撤回。
- 变异：`assessUndo` 只找新文不带上下文（「别处恰好有同样的字」那条必须红）、判定不过也打点、写没落盘也记账、撤回不报 `onDecision`——必须红。
- 评审（后端 agent）门槛：写作品只经 `applyToWork` / `session.*`；与 BU-B 的合同一致；采纳口径那一组一条没动；`ChangeListPanel.tsx` 本块 diff 只在采纳记账那一处与「已采纳」那一档。

### B5 · 历史卷宗 + 只读那一条

1. `CollabHistory.tsx`：目录（按章 / 按时间、三筛选、sticky 组头、滚到当前章、红点、「当前」回活的、两个兜底组）；只读那一条（D20–D24、D28、D29）。
2. `ReadOnlyProposal.tsx`：状态 + 「前→后」，无按钮（含撤回），不 import `ChangeListPanel` 与撤回（D21）。
3. `VariantAWrite.tsx` 的 `CollabTab`：传章的先后与当前章 id；排法与筛选的 state。
4. 测试按 `design.md` §8；加 import 边界测试（名单含 `revertChangeItem`、`assessUndo`）。
- 验证：`npx vitest run src/agent/collab-history.test.tsx src/agent/multi-thread.test.tsx src/variants/chapter-delete.test.tsx` + `npm run verify`。
- 真浏览器（副本 5180）：按章贴顶、往回翻；按时间三组；三筛选；在副本上删一章看兜底组；只读那一条有导航条、无输入框、无卡片按钮；接着这条说；返回当前；历史开着从底栏发一句，历史收起。
- 变异：只读文件 import 一个 `Composer`；按章丢兜底组；「当前」走只读——必须红。
- 评审门槛：两份只读文件的 import 逐行过；`CollabTab` 只有新增传参与两份 state。

### B6 · 全量回归与验收

- `npm run verify` 绿；后端测试绿；`grep -rn "prototypes/collab-history" frontend/src --include="*.ts" --include="*.tsx"` 只剩原型自己与 `App.tsx` 路由。
- 前端先在**副本环境**照 `prd.md`「验收」逐条过一遍，附截图；再交 CONTROL，请作者在 **5174 → 8000** 上验收（撤回一项作者自己试时，提醒先存一个历史版本或在副本上试——由 CONTROL 转告）。
- 作者提的问题回到对应的块修。

### B7 · 删原型

- 作者验收通过后：删 `frontend/src/prototypes/` 与 `App.tsx` 的 `/proto` 分发；`grep -rn "prototypes/\|/proto/" frontend/src` 为零；`npm run verify` 绿；build 产物里没有原型的串。
- 提交；交 CONTROL，等作者点头合进 main。

## 3. 回退点

- 任一块：`git revert` 那一块，前面的块不受影响。
- 撤回两块可以整体不合（BU-B 分支不合回、BU-F 不做）。
- B7 之前原型一直在，可在分支上打开 `/proto/collab-history/d` 对照。
- 整单放弃：CONTROL 把主检出切回 `main`，分支留着不删。

## 4. 交给评审时附什么

- 基线 sha；这一块的文件清单（只含上表那一块的文件）。
- `npm run verify`（与后端块的后端测试）原始输出落盘路径。
- 变异记录。
- 删掉 / 改掉的旧测试逐条：原来守什么、现在守什么或为什么删（引 D 编号）。
- 真浏览器自查：副本环境上的步骤、结果、截图；关标签页、停副本进程、删临时目录。
