# 协作栏换成原型 D · 执行计划

需求：`prd.md`；设计与决策清单（D1–D71；B8 那几条在 §13）：`design.md`；**后端块照 `design.md` §4.4「BU-B 合同」做**；现状：`research/gap-analysis.md` + `research/gap-analysis-fe-review.md`；撤回的后端调研：`research/undo-backend.md`。

**进度**：CONTROL 2026-09-14 放行；`task.py start` 已跑；B0 已提交（`2d53245`）。作者对五条【问作者】已回话（`design.md` §4.2.1），撤回定稿，没有待定项。

## 0. 规矩

### 0.1 分支与提交

- 主检出（`/Volumes/YumePower/Projects/NavelStarReload`）上的分支 `collab-sidebar-d`（作者确认就在 5174 做）。
  - `./data` 是作者唯一的活书（gitignore）。**禁止 `git clean -x`、禁止删检出**。
  - 5174 跑的就是主检出：每块开工前在报告里说一句「这一块做完 5174 上会看到什么」；要让作者回看 main 时由 CONTROL 切分支。
  - 8000 是作者的真后端：只有 BU-B 动后端，在独立工作树里做（D38），合回之后 8000 要不要重启由 CONTROL 定。
- 提交一律 `git commit -F <文件>`；结尾带仓库约定的署名行。只加这一块的文件（显式路径），不带无关的未跟踪文件。
- B7 最后一笔删掉全部原型和 `/proto` 路由。**合进 `main` 要作者点头**，不自动合。
- 每块结束：`npm run verify` 绿 → 提交 → 报 CONTROL 基线 sha → CONTROL 转派评审（评审和实现者不直接联系）→ 评审过 → 下一块。评审发现回到实现者原地修。交活最后一行：`BLOCK-DONE <块号> sha=<…> verify=<绿/红>`。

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

- 确认：8010 与 5180 都 `curl` 得通；两个 PID 的父进程是 1；在 5180 上改一个字后 `data/巡夜录.navelstar` 的修改时间不变。
- `grep` 若查出绕过那两个变量写到 `~` 的路径：再给后端加 `HOME="$SC/home"`，加之前确认后端依赖在 `HOME` 改掉之后仍能导入。
- 不带 `--force` 起 vite；5180 起不来或 5174 冒出依赖错误，先停 5180、报告 CONTROL，不碰 5174。
- 用完：`kill $(cat "$SC/backend.pid") $(cat "$SC/vite.pid")`，确认端口已空，`rm -rf "$SC"`。模型档案拷贝不进库、不贴报告。
- 浏览器：真实点击；自查完关掉自己开的标签页。

## 1. 分块总览

| 块 | 做什么 | 主要文件（只有这一块改） | 实现 / 评审 | 依赖 | 可并行 |
| --- | --- | --- | --- | --- | --- |
| B0 | 参照提交 | `prototypes/**`、`App.tsx`、任务目录 | 前端 / — | 放行 | —（**已完成** `2d53245`） |
| B1 | 纯函数与数据投影 | `diff.ts`、`diff.test.ts`（新）、`agent/rounds.ts`(+test)、`agent/toolSummary.ts`(+test)、`agent/collabOutcome.ts`(+test，新) | 前端 / 后端 agent | B0 | 与 BU-B |
| B2 | 一轮组件 + 活对话换上 + 失败与重试 | `agent/CollabRound.tsx`(+test，新)、`agent/CollabThread.tsx`、`CollabThread.test.tsx`、`margin-panel.test.tsx` | 前端 / 后端 agent | B1 | 与 B3、BU-B |
| B3 | 提议卡外观 | `agent/ChangeListPanel.tsx`、`ChangeListPanel.test.tsx`（可能加 `agent/changeText.tsx`） | 前端（或另派）/ 后端 agent | B1 | 与 B2、BU-B |
| B4 | 导航条 | `agent/JumpRail.tsx`、`agent/roundTracking.ts`、`agent/useThreadProposals.ts`（新，+test）、`session.tsx`（计数）、`CollabThread.tsx`（挂载）、`ChangeListPanel.tsx`（报一声） | 前端 / 后端 agent | B2、B3 | 与 BU-B |
| BU-B | 撤回 · 后端（**照 `design.md` §4.4**） | `backend/**`（`change_set.py`、`app.py`、时间轴 / 计划 / 卡片写入模块、DTO、`tests/**`）、生成的 `frontend/src/api/schema.ts` | 后端 agent / 前端 | B0 | 与 B1–B5 |
| BU-F | 撤回 · 前端 | `changeList.ts`(+test)、`api/writes.ts`(+test)、`agent/ChangeListPanel.tsx`、`ChangeListPanel.test.tsx`、`variants/VariantAWrite.tsx` 的 `ChangeListTab`、`agent/collabOutcome.ts`(+test)、`session.tsx` | 前端 / 后端 agent | B4、BU-B 评审过 | 不与 B5 同时 |
| B5 | 历史卷宗 + 只读那一条 | `agent/CollabHistory.tsx`、`agent/ReadOnlyProposal.tsx`（新）、`collab-history.test.tsx`、`multi-thread.test.tsx`、`variants/VariantAWrite.tsx` 的 `CollabTab` | 前端 / 后端 agent | B2、B4 | 与 BU-B |
| B6 | 全量回归与验收 | 不改功能 | 前端 / 后端 agent | B5、BU-F | — |
| B8 | 验收返修（作者 2026-09-15 五条） | `agent/foldAnchor.ts`(+test，新)、`agent/stepDescription.ts`(+test，新)、`agent/CollabPane.tsx`（新）、`agent/CollabRound.tsx`、`agent/CollabThread.tsx`、`agent/CollabHistory.tsx`、`agent/JumpRail.tsx`（只动滚动区的取法，若要）、`agent/changeText.tsx`、`agent/ChangeListPanel.tsx`（只动折叠回位）、`variants/VariantAWrite.tsx`、`variants/VariantA.tsx`、`variants/UnifiedSidebar.tsx`、各自的测试 | 前端 / 评审由 CONTROL 定 | B6 | — |
| B7 | 删原型与 `/proto` | `prototypes/**`、`App.tsx` | 前端 / 后端 agent | B8 做完、作者验收通过 | — |

**默认顺序**：B1 → B2 →（B3）→ B4 → BU-F（若 BU-B 已评审过）→ B5 → B6 → B8 → B7（D71：原型 B8 要照着做，B7 挪到它后面）；BU-B 由 CONTROL 派后端 agent 从规划补丁提交开独立工作树，全程并行。B5 开工时 BU-B 还没评审过就先做 B5，BU-F 挪到 B5 之后。

**同一文件的先后**：`ChangeListPanel.tsx`：B3 → B4 → BU-F；`VariantAWrite.tsx`：B5 与 BU-F 不同时；`CollabThread.tsx`：B2 → B4；`session.tsx`：B4 → BU-F；`collabOutcome.ts`：B1 → BU-F。

**评审**：每块写死基线 sha，报 CONTROL 转派；评审在游离检出里跑（`git worktree add --detach <path> <sha>`，`node_modules` 软链）。BU-B 前端评审；其余前端块后端 agent 评审。

## 2. 各块的步骤、验证与门槛

通用验证：`cd frontend && npm run verify`（api:check + typecheck + test:run + build）。满负载偶有 5s 超时假红：红在没碰过的文件上，先单跑再整跑。原始输出落盘再读。后端块另跑后端测试（命令照仓库现有写法，BU-B 开工时写进报告）。

### B1 · 纯函数与数据投影

1. `diff.ts`：搬判据与长改动那一族（D9），注释原样搬。
2. `diff.test.ts`（新）：搬原型两份测试用例；fixture 守卫改成直接给字符串。
3. `rounds.ts`：`Round.createdAt`（D16），先核 `AgentRound.createdAt` 的名字与可空性。
4. `toolSummary.ts`：`basisSources`（D12）；现有 `basisLines` 测试一条不改。
5. `collabOutcome.ts`（新）：一轮结果、结果行、筛选、`timeBucket`、按章分组、相对时间。
6. 核对项：`ChangeSetView` 有没有 `roundId`；没有写进报告，B5 降级。
- 验证：`npx vitest run src/diff.test.ts src/agent/rounds.test.ts src/agent/toolSummary.test.ts src/agent/collabOutcome.test.ts` + `npm run verify`。
- 变异：判据与长改动常量各改错一次；`basisSources` 去掉去重 / missed 闸门；`parseStoredThread` 不收 `createdAt`——必须红。
- 评审门槛：导出面只增不减；没有 UI 改动；变异结果附报告。

### B2 · 一轮组件 + 活对话换上

1. `CollabRound.tsx`（`design.md` §3）。
2. `CollabThread.tsx`：轮次换 `CollabRound`；旧 `RoundCard` 一族退场；`CollabHistory.tsx` 暂时只换 import 与调用。
3. 失败交给最后一轮；「重试」接 `send`（D15）。
4. `data-testid="collab-thread"` 保住。
5. 测试按 `design.md` §8；每删一条旧测试写理由（引 D 编号）。
- 验证：`npx vitest run src/agent/` + `npm run verify`。
- 真浏览器（副本 5180，316px）：分隔 / 抬头 / 气泡 / 参考了 / 页签；跳步；思考 5 行；本轮明细；副本模型档案填不可达地址看「无响应 + 重试」；三页各看。
- 变异：参考了闸门、相邻思考不并、失败不挂最后一轮、重试不走 `send`——必须红。
- 评审门槛：`CollabThread.tsx` 的 runtime / probe / pendingAsk / send / Composer 段落 diff 为零或只有调用点。

### B3 · 提议卡外观

1. 文本族 `TextChange`；结构族不动（D6）。
2. 删 `Summary` / `changeSummary` 与「退成摘要」那段，原注释划掉留痕（D4）。
3. 抬头「待你处理」；「在正文里看」只在 `onScreen !== null`（D5）；手动切换模块级 Map（D7）。
4. 裁切一律 `overflow: clip`（D37）。
5. 测试：`:445`、`:467` 换掉；加逐字 / 对照、长改动、在正文里看、结构族无切换。
- 验证：`npx vitest run src/agent/ChangeListPanel.test.tsx src/variants/VariantAWrite.test.tsx` + `npm run verify`。
- 真浏览器（副本 5180）：在副本上造只换一个词 / 碎改 / 500 多字重写 / 大段续写四张卡（CONTROL 审阅 c）；逐字 / 对照、展开全文 / 收回、「…未改 N 字…」、在正文里看；Tab 进限高卡、从参考了跳过去，卡内容不许被滚走。
- 变异：阈值改错、不可预览也出「在正文里看」、切换不记住——必须红。
- 评审门槛：`adopt` / `discard` / `askAgain` / 历史点 / 热刷新 diff 为零；采纳口径那一组一条没动；`grep -n "overflow-hidden\|overflow: \"hidden\"" frontend/src/agent/ChangeListPanel.tsx frontend/src/agent/changeText.tsx` 为零。

### B4 · 导航条

1. `roundTracking.ts`：`currentRoundAt` + 落点状态机（D19）。
2. `JumpRail.tsx`：照原型；闪底色 CSS 动画。
3. 滚动容器往上找（D17）；sticky。
4. `useThreadProposals` + `noteChangeDecision`；`ChangeListPanel` 调 `onDecision`（D25）。
5. 挂载按 D18。
- 验证：`npx vitest run src/agent/roundTracking.test.ts src/agent/JumpRail.test.tsx src/agent/` + `npm run verify`。
- 真浏览器（副本 5180，必须）：≥ 10 轮对话；慢滚一根深色；悬停让位；点第 5 根、最后一根；标签页切后台再点；键盘；应用一条后小点消失；三页各点。
- 变异：`currentRoundAt` 边界、程序滚动解钉、不重读——必须红。
- 评审门槛：`grep -n "setTimeout" frontend/src/agent/JumpRail.tsx frontend/src/agent/roundTracking.ts` 为零；`ChangeListPanel.tsx` 本块只有 `onDecision`。

### BU-B · 撤回 · 后端（后端 agent 实现，前端评审；**照 `design.md` §4.4**）

- 由 CONTROL 派：从规划补丁提交（`UNDO-DESIGN-UPDATED` 那一笔）开独立工作树，例如 `git worktree add ../NavelStarReload-undo-be -b collab-sidebar-d-undo-be <那一笔 sha>`。只动 `backend/**` 与生成的 `frontend/src/api/schema.ts`。
- 步骤：§4.4.1 状态 → §4.4.2 采纳记录 → §4.4.3 墓碑（三个 DELETE 的 `?tombstone=1` + 新表 + `GET /tombstones/{id}`）→ §4.4.4 两个新接口 → §4.4.5 错误码 → §4.4.7 测试 → 生成 `schema.ts`。
- 真浏览器：无；在 BU-B 工作树起的副本后端上用 `curl` 走一遍：采纳带记录 → `revert` 200 → 再 `revert` 409 `already_reverted`；旧条目 409 `no_application`；带墓碑删一个有子时刻、有引用的时刻 → `restore-removed` 200，逐项核复原；再造一个前提不满足的 → 409 `already_modified` 且作品不变、历史版本数不变。
- 变异：`revert` 放过非 `adopted` / 没记录；复原漏校验兄弟先后 / 漏校验某一种被清空的引用；复原漏回写某一种引用——后端测试必须红。
- 评审（前端）门槛：只动上列文件；§4.4.4 每条前提、§4.4.5 每个错误码都有测试；不带 `?tombstone=1` 的删除回包逐字段不变；采纳、同组替代老测试一条没改；后端测试全绿、`api:check` 绿。
- 合回：评审过后由前端合回 `collab-sidebar-d`，与 BU-F 第 0 步同一次合并（D39）；8000 要不要重启由 CONTROL 定。

### BU-F · 撤回 · 前端（前端实现，后端 agent 评审）

- 开工条件：B4 完成；BU-B 评审过；B5 不在进行中。
- 步骤（`design.md` §4.2）：
  0. 合回 BU-B 的同一次合并里补编译点：`SETTLED` 加「已撤回」，`awaitsDecision`、`collabOutcome.ts` 等按状态穷举的地方补齐；合并提交 `verify` 绿。
  1. `changeList.ts`：`applicationOf(item, apply, work)`（13 类，§4.4.2 的形状）；`assessUndo(item, work, tombstone?)`（13 类，§4.2.4 的条件）→ `revertible`（带逆操作）/ `modified`（含旧条目）；`ChangeApply` 加 `cardSnapshotRemove`、`restoreRemoved` 两支。纯函数。
  2. `api/writes.ts`：采纳带 `application`；三个删除可带 `?tombstone=1` 并交回 `tombstoneId`；`getTombstone(id)`；`revertChangeItem(id)`；`restoreRemovedChange(id)`。409 的码交给调用方。
  3. `session.tsx`：三个删除方法可要墓碑、落定后能取到 `tombstoneId`；`restoreRemoved(itemId)`：经写入链发复原接口，按回包 `restored` 放回 `planWork`（对账，同今天删除的对账）。
  4. `ChangeListPanel.tsx`：采纳记状态那一次带 `application`（删除类的 `tombstoneId` 在写落定之后向 `ChangeListTab` 要）；「已采纳」那一档两种长相；撤回动作按 `design.md` §4.2.3 的五步（含 `window.confirm`）；成功调 `onDecision`。
  5. `VariantAWrite.tsx` 的 `ChangeListTab`：`applyToWork` 认 `cardSnapshotRemove`、`restoreRemoved`；删除类采纳时要墓碑并把 `tombstoneId` 交回面板。
  6. `collabOutcome.ts`：「已撤回」计法（D46）。
- 测试：`design.md` §8「新增（撤回，BU-F）」；采纳口径那一组一条不动、照旧绿，另加断言 PATCH body 带 `application`。
- 真浏览器（副本 5180）：
  - 改正文：应用再撤回，正文复原、历史版本多一条「撤回变更前」；改那一段一个字 →「已经修改，无法撤回」；同章别处改一个字 → 仍能撤；同一处连着采纳两条 → 先撤后一条、前一条才撤得回。
  - 结构类：新增一个时刻再撤回（它消失）；新增之后在它下面挂一个子时刻 → 撤不回；删除一个带子时刻、有计划节点钉着、有卡片版本的时刻再撤回（逐项复原）；删除之后在原位置旁边加一个兄弟 → 撤不回；挪动一个计划节点再撤回（回原先）。
  - 确认框点取消什么都不发生；撤回之后导航条小点、历史红点与筛选跟着变；只读历史里没有撤回。
- 变异：`assessUndo` 只找新文不带上下文、结构类不查兄弟先后、新增的撤回不查挂载、判定不过也打点、确认取消仍往下走、写没落盘也记账——必须红。
- 评审（后端 agent）门槛：写作品只经 `applyToWork` / `session.*`；与 §4.4 合同一致；采纳口径那一组没动；`ChangeListPanel.tsx` 本块 diff 只在采纳记账那一处与「已采纳」那一档。

### B5 · 历史卷宗 + 只读那一条

1. `CollabHistory.tsx`：目录与只读那一条（D20–D24、D28、D29）。
2. `ReadOnlyProposal.tsx`：状态 + 「前→后」，无按钮（含撤回），不 import `ChangeListPanel` 与撤回（D21）。
3. `CollabTab`：传章的先后与当前章 id；排法与筛选 state。
4. 测试按 `design.md` §8；import 边界名单含撤回的四个名字。
- 验证：`npx vitest run src/agent/collab-history.test.tsx src/agent/multi-thread.test.tsx src/variants/chapter-delete.test.tsx` + `npm run verify`。
- 真浏览器（副本 5180）：按章贴顶、往回翻；按时间三组；三筛选；删一章看兜底组；只读那一条；接着这条说；返回当前；历史开着从底栏发一句。
- 变异：只读文件 import `Composer`；丢兜底组；「当前」走只读——必须红。
- 评审门槛：两份只读文件 import 逐行过；`CollabTab` 只有新增传参与两份 state。

### B6 · 全量回归与验收

- `npm run verify` 绿、后端测试绿；`grep -rn "prototypes/collab-history" frontend/src --include="*.ts" --include="*.tsx"` 只剩原型与 `App.tsx` 路由。
- 前端先在副本环境照 `prd.md`「验收」逐条过，附截图；再交 CONTROL 请作者在 5174 → 8000 上验收（撤回一项提醒作者先存一个历史版本或在副本上试，由 CONTROL 转告）。
- **B4 留下、必须在可见窗口里看**（B4 自查时标签页在后台：`visibilityState=hidden`、没有渲染帧，这四项量不到，只有单测与变异守着——CONTROL 2026-09-15 定）：
  1. 导航条横线的间距与竖向居中（轨道高度靠 `ResizeObserver` 量，后台不回调）。
  2. 点横线跳过去，卡片顶端落在侧栏可视区顶端下方 10px。
  3. 最后几轮滚不到顶时，跳过去之后「当前」仍是跳去的那一轮。
  4. 后台标签页里点了跳转，切回前台后落点被校正到位（`visibilitychange` / `scrollend`）。**历史里只读那一条的导航条也要看这一项**：B5 自查（标签页同样在后台）点最后一根横线，「当前」钉住了第 4 轮，但平滑滚动停在半路（`scrollTop` 107 → 目标约 1161），同一个原因。
- **BU-F 留下、要在可见窗口里看**（2026-09-15 前端自查，副本 5180 → 8011，标签页同样在后台；撤回本身各项都过了，这几条是点法与外壳）：
  1. **页面重载之后，真实点击按元素引用点页边卡上的「撤回」两次没反应**（T3 那一条；重载之前同样的点法 T1、T4 都成）。同一颗按钮用坐标点、用脚本点都成——撤回逻辑没问题，问的是「真人在重载之后点得到没有」。
  2. **左边作品结构树里点章那一行（「青绫纸」），真实点击两次没换章**：一次按元素引用、一次按坐标（坐标命中的正是那一行）；脚本点击一下就换了。结构树不是 BU-F 的文件，要在可见窗口里核一次是不是只有后台标签页才这样。
  3. **应用外壳那个 `overflow-hidden` 的容器会被滚动**：自查时对页边按钮调了 `scrollIntoView`，外壳（`relative h-full overflow-hidden`）被滚了 57px，顶栏整条推出视口，点「故事计划」落空。真人用键盘 Tab 进页边按钮也可能触发同一件事（同 D37 的道理）。不是 BU-F 的文件，看一眼要不要改 `overflow: clip`。
  4. **两条只有单测守着、浏览器里没走到的**：只剩已撤回的对话在三个筛选里都不出现（D46；这次每条对话都还留着一条已采纳，`collabOutcome.test.ts` 钉着）；旧条目（没有采纳记录）写「已经修改，无法撤回」（副本里那一条旧条目在一条不是当前的对话里，`ChangeListPanel.test.tsx` 钉着）。
  5. **页边那一栏里的「Webhook URL」输入框不是产品的**：是开发环境里 Agentation 标注工具栏的设置面板（`frontend/src/main.tsx:38` 只在 dev 挂 `<Agentation endpoint="http://localhost:4747" />`；这串字在 `node_modules/agentation/dist/index.js` 里）。只读历史那一栏本身没有输入框。作者在 5174 上看到它不必当成协作栏的东西；不用改。
  6. **`VariantAWrite.test.tsx` 满负载下的假红从 1 条涨到 3 条**（2026-09-15，`abb9ce2` 那次全量）：三条都是等页边卡上的按钮（「这一段可以照原样替换」×2、「让 agent 按新原文重出」×1）`findBy` 超时，单跑两次 150/150。B6 全量回归时留意是不是还在涨；要治的话是这一个文件里那几处等待的时限，不是撤回。

### B8 · 验收返修（作者 2026-09-15；`prd.md`「作者验收反馈」；`design.md` §13、D59–D71）

- 规矩同 §0：每一步 `npm run verify` 绿 → 提交（`-F`，显式路径）→ 报 CONTROL sha；变异照旧（守卫拆掉必须红）；删改的旧测试逐条写理由。
- 5174 跑的就是主检出：每一步开工前在报告里说一句「这一步做完 5174 上会看到什么」（下面每步都写了）。
- 自查只用副本（5180 → 8011，假 key，§0.2 的隔离）；5174 / 8000 与作者的书不碰；Chrome 只有前端一个在驱动。

1. **B8-1 收起回位（第 1、3 条，D59）**
   - 先在副本上复现第 3 条的两种读法（§13.1），量出差多少、是不是浏览器自己的 scroll anchoring，写进报告。
   - 新 `agent/foldAnchor.ts`(+test)：`foldScrollTarget` 纯函数 + `useFoldAnchor`；接到 `CollabRound.tsx` 的思考步、`changeText.tsx` 的「展开全文 / 收回」、`ChangeListPanel.tsx` 的「展开这 N 次单独修改」。
   - 测试：纯函数边界（顶端在上方 / 在可视区里 / 刚好齐）；组件测试给矩形与 `scrollTop` 打桩，断言收起后的 `scrollTop`、展开时不动。
   - 变异：拿掉回位；顶端在可视区里也回位；留白改 0——必须红。
   - 5174 上会看到：展开很长的「想了想」或长改动，滚到底点收起，那一块的顶端回到侧栏顶下方一点。
2. **B8-2 删「本轮明细」，描述并进「过程」（第 2 条，D61、D62）**
   - 先列表：每个读工具存下来的 `result` 长什么样，写进 `research/b8-step-descriptions.md`。
   - 新 `agent/stepDescription.ts`(+test)；`CollabRound.tsx` 删 `RoundDetail`、加第 1 步「带上了 N 项材料」、`ToolStep` 下一行描述；从思考步抽出共用折叠件（收起走 B8-1）；`answerUnavailable` 那句改指「过程」。
   - 测试：`CollabRound.test.tsx`、`CollabThread.test.tsx`、`margin-panel.test.tsx`、`screenWords.test.ts` 里认「本轮明细」的 20 处逐条改或删；新：描述在对应那一步下面、长的默认收着、纯讨论带清单的一轮有「过程 · 1 步」、提议那一步不写描述。
   - 变异：描述印原始 JSON；长描述默认摊开；清单那一步没了；没找到那一步不写「没找到」——必须红。
   - 5174：「过程」里每次读取下面多一行读到的内容；「展开本轮明细」没了。
3. **B8-3 侧栏只留协作，改成「目录 / 一条」（第 4、5 条，D60、D63、D65–D70）**
   - 新 `agent/CollabPane.tsx`：视图状态、三种抬头、只读底栏、各视图位置的记与还（§13.2）。
   - `CollabHistory.tsx` 拆成目录与只读那一条；`returnTo` 留着改由 `CollabPane` 管。
   - `CollabThread.tsx` 自带滚动区，导航条跟着它；离开记 `scrollTop`、回来还原。
   - `VariantAWrite.tsx`：`WriteSidebar` 只挂协作；`collabSection` / `useCollabReveal` / `historyOpen` 那一套换成 `CollabPane`。`VariantA.tsx` 故事计划页同样；世界观页照 D70。`UnifiedSidebar.tsx` 的 `keepMounted` / `reveal` 没人用了就删。
   - 测试：`collab-history.test.tsx`、`multi-thread.test.tsx`、`VariantAWrite.test.tsx`（`threadHeader` 那一类）、`margin-panel.test.tsx`、`modelHotRefresh.test.tsx`、`offline.test.tsx`、`saveStatus.test.tsx`、`materials.test.tsx`、`manuscript.test.tsx` 里认「协作」段落标头的逐条改；新：§13.2 那张表一行一条。
   - 变异：只读那一条的「‹ 历史」回到正在说的那一条；退回目录不还原位置；「当前」那一行走只读；发了不回到正在说的那一条；回来不还原位置；只读文件 import `Composer`——必须红。
   - 5174：侧栏没有「协作」那条可折叠的标头；打开就是正在说的这一条，左上「‹ 历史」进目录。
4. **B8-4 「正在参考」嵌进协作（第 4 条，D64）**
   - 三页上的 `contextSection` 拿掉；`ContextPanel` 挪进正在说的那一条末尾的「下一轮」卡（放哪个文件看依赖定，报告里说）；默认收着，摊开就是今天那一格；目录、只读那一条里没有。
   - 测试：认「正在参考」段落的测试改成认卡；新：条数与今天角标同一算法、只读里没有卡、收起走 B8-1、改了勾选下一轮送出去的清单跟着变。
   - 变异：只读里也画卡；默认摊开；条数把此刻还没出现的也算上——必须红。
   - 5174：侧栏里单独那一段「正在参考」没了，正在说的那一条最后多一张「下一轮会带上 · N 项」。
5. **B8-5 副本自查（真浏览器）**
   - 照 `prd.md`「B8 验收」逐条过（含 §13.2 那张表每一行），加回归：导航条落点与慢滚、撤回一条、只读那一条没有按钮、316px；每条截图。
   - 需要可见窗口的项先读 `document.visibilityState`；`hidden` 就停下找 CONTROL，请作者把 Chrome 切到前台。
   - 报告 `research/b8-selfcheck.md`（含给作者在 5174 上看的清单，用屏幕上的词），关标签页、停副本、删临时目录；最后一行 `BLOCK-DONE B8 sha=<…> verify=<…>`。

### B7 · 删原型

- B8 做完、作者验收通过后：删 `frontend/src/prototypes/` 与 `App.tsx` 的 `/proto` 分发；`grep -rn "prototypes/\|/proto/" frontend/src` 为零；`npm run verify` 绿；提交；等作者点头合 main。

## 3. 回退点

- 任一块 `git revert`；撤回两块可整体不合；B7 之前原型一直在；整单放弃由 CONTROL 切回 `main`。

## 4. 交给评审时附什么

- 基线 sha；这一块的文件清单；`verify`（与后端测试）原始输出路径；变异记录；删改的旧测试逐条理由（引 D 编号）；副本环境上的自查步骤、结果、截图（关标签页、停副本进程、删临时目录）。
