# 合 main 之后的差异核对

2026-08-28，合入 `main`（citp，`88176f4`）之后逐项核过。规划写于 citp 落地之前，下面是**对不上的地方**，不是复述。

四步全绿：`ruff check backend` / `mypy backend` / `python3 -m pytest backend/tests`（125 passed）/ `cd frontend && npm run verify`（631 tests）。

---

## 一、`withMockedPanels` 没走，而且它点名等的就是本树

`session.tsx:391` 还在，`revisions` / `context` / `candidates` / `analysis` / `thread` 五片仍来自种子。citp **刻意留的**，理由写在函数上方（`session.tsx:365-389`）：

> 它走的那天是这些面板被设计出来的那天，不是它邻居走的那天。

**那天就是本树。**所以多一条本树的交付物，规划里原来没有：

- 波 2 落地讨论脉络（`thread`）与每轮上下文清单（`context`）之后、波 3 落地变更清单（接手 `candidates` 的位置）之后，**删掉 `withMockedPanels`**。
- 它一走，`fixture.ts` 就彻底退出运行路径，citp 记的那条验收（「除这一个已备案的临时函数外，运行路径不再 import fixture」）随之收紧成「运行路径不再 import fixture」。
- `revisions` 是章级修订，**不归本树**（本树做的是全局历史版本，两个粒度）。所以删 `withMockedPanels` 时 `revisions` 要有个交代：要么随「章级修订」另立任务，要么这一片继续留桩。**这一条到波 3 收口时再定，先记着。**

## 二、写入通路规格已经存在，而且已经被实现过一遍

规格 `write-path-contract.md` 在 `wire-the-writes` 分支上（`ce867db`），`frontend/src/api/writeQueue.ts` 的注释直接钉住这个提交，citp 的卡片那一片已经照它接完。**所以不用等一份会动的转述，按这份钉住的读。**

对本树有约束力的五条：

| 规格 | 对本树意味着 |
| --- | --- |
| §3 + §6.7 **组件不许直接调 `writes.ts`，变更函数是唯一调用者** | 印证了 design 4.5：采纳走 `session.*`，不开批量端点。**这不再是我的判断，是规格** |
| §6.6 **缺东西就扩它、不要 fork，扩之前先 `ask`** | 变更清单如果需要链上没有的东西，走 CONTROL 路由，不自己加一条 |
| §6.1 / §6.4 纯界面状态与「要等答复才能继续」的流程不走链 | **变更集自身的读写（暂存、改状态、拒绝）不走这条链**——它写的是 `collab.sqlite3`，不是作品内容。只有「采纳落到作品上」那一步走 |
| §5.1 全项目允许 `"keep"` 的**只有** `setDraftText` 与 `setBeatRanges` | 采纳文本类条目复用 `setDraftText`，**继承 `"keep"`**：写失败时字留在屏幕上、横条给〔重试保存〕 |
| §5A / §5B 整组端点、有顺序依赖的多请求合成一个 job | 结构类采纳（波 4）会撞上，到时按规格来 |

### 由此长出一个待解的设计点（波 3 解，不是现在）

采纳一条文本条目之后，**什么时候把条目标成 `adopted`**？

- 内容写入是乐观的、可能失败；`confirm` 是纯函数、**不许在里面 setState**（§3 规矩 2）。
- 立刻标 `adopted`：屏幕与条目一致，但磁盘可能还没有——和作者手打时「屏幕领先磁盘」是同一种状态，可以接受。
- 但它和 design 4.4 那条「重复采纳会撞上『原文已变』」要一起想：`keep` 模式下失败的写入**留在合并器里等下次 flush 自动重发**，所以不存在「永远没写进去」的静默状态。

**倾向**：立刻标 `adopted`，并在条目上显示写入状态（复用顶栏与横条，不另造）。波 3 开工时定，写进那一格的任务书。

## 三、`api/writes.ts` 只有两片，wtw 没有合入

`main` 上的 `writes.ts` 只有**资料**与**卡片**的传输函数。正文 / 节拍 / 计划树 / 时间轴四片仍在 `wire-the-writes` 手上，它的任务目录也不在 `main` 上。

**对波次的实际影响（比我上一次说的准）：**

- 波 1、波 2 **完全不受影响**——投影、只读工具、历史版本、对话贯通，一样都不碰写入路径。
- 波 3 **可以实现**：采纳调 `session.setDraftText`，那个变更函数今天就在，只是还没接写调用。
- 波 3 的**验收**有一条要等 wtw：「采纳后刷新页面，改动还在」。在 wtw 合入之前这条验不了，其余全部可验。

上一次我把这说成「波 3 卡住」，说重了：卡的是一条验收，不是实现。

## 四、几处小的，核过没问题

- `renderContextList` 还在（`contextList.ts:793`），`VariantAWrite.tsx:972` 在用 —— design 2.4「开场清单由前端渲染成文本原样发过来」的前提成立。
- `diff.ts` 与 `VersionDiff.tsx` 都在，形状没变 —— 文本类预览的复用前提成立。
- 「当前故事时间来源」那条横条已删（`VariantAWrite.test.tsx:660` 守着）—— 对话面可以占这块位置。
- `model.ts` 少了 `timeUncoveredByChildren`（用户 2026-08-28 看到实物后撤回，`model.ts:542` 有记录）—— 本树没用过它，无影响。
- `ui.tsx` 的 `Chevron` / `Caret` 已是 SVG —— 本树复用它们时直接用，不要再画一套。
- `session.tsx` 里「没有选中」现在是合法状态 —— 对话面与清单面板必须容忍 `selection === null`，本来就是这么设计的（`MarginPanel` 收的就是 `ManuscriptSelection | null`）。

## 五、验证命令：规划里写错了，已改

`.trellis/spec/backend/index.md` 写的是**从仓库根**跑。`cd backend && pytest` 会红两条，报 `No module named 'backend'`——`test_materials.py` 会 spawn `python3 -m backend.seed`。**那是跑错位置，不是代码坏了。**两份 worker 任务书已改。
