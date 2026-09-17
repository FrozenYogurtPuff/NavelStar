# 协作栏还不认得的 15 类提议 —— 前端设计稿

> 只写设计，不写代码。归属 `.trellis/tasks/09-15-ai-writing-tools`（PRD 的 E2 / E3 / C1 三条）。
> 基线：分支 `collab-sidebar-d`，HEAD `a631c17`（r1 改稿时工具分支已到 `b360e52`）。合同正文是 `design.md` §6.1（十二类）与 §5（C1 守则）。
> **r1（CONTROL 审阅后）改了 7 处**：§3.1 补合同原话与推翻理由、§1.3 / §2 / §10 跟上工具分支、§2.1 两类删除的 base、§7.1 加合同 JSON 与 S0、测试名改成本仓库的中文写法、§9 收到 1 条、§8 写清依赖。
> 开工顺序由 CONTROL 跟作者确认；`implement.md` 第 3 行原写「前端等协作栏合 main 再做」。

---

## 0. 一句话

做完之后，AI 说「把第五章拆成两章」「这个节拍往后挪」「这条记进写作守则」的时候，侧栏那张卡上不再是「这一条我暂时不认识」，而是摆出改的是哪一章、哪个节拍、前后各是什么样，底下有「应用」和「放弃」；采纳之后那一行变「已采纳」，旁边一颗「撤回」；撤不回的地方照协作栏的规矩写「已经修改，无法撤回」。

---

## 1. 现状

### 1.1 一条提议今天走的整条路

| 步 | 在哪儿 | 做什么 |
| --- | --- | --- |
| 1 | `backend/agent.py:115` 起 | 注册 `propose_*` 工具 |
| 2 | `backend/agent_tools.py`（各 `propose_*`） | 算出 `kind` / `target` / `payload` / `base`，调 `append_item` |
| 3 | `backend/change_set.py:216` | 落库；`:224–236` 按 kind 算 `group_target`，同 thread + 同 kind + 同 group 的归一组 |
| 4 | `ChangeListPanel`（`frontend/src/agent/ChangeListPanel.tsx`） | 拉清单，逐条渲染 `Item`（`:642`） |
| 5 | `changeList.ts:1917` `assess(item, work)` | 查 `CHANGE_KINDS`（`:1723`）那张表 |
| 6 | `ChangeListPanel.tsx:230` `headline` | 把判定翻成给作者看的一句话 |
| 7 | 作者点「应用」 | `adopt`（`:1534`）→ `applyToWork`（`VariantAWrite.tsx:2302`）→ `session.*` 写 |
| 8 | 写落定之后 | `applicationOf`（`changeList.ts:3104`）算采纳记录 → `setChangeItemStatus(..., "adopted", application)`（`writes.ts:1705`） |
| 9 | 撤回 | `assessUndo`（`changeList.ts:3392`）判 → 逆写 → `revertChangeItem`（`writes.ts:1772`） |

### 1.2 这 15 类走到第 5 步就停了

`CHANGE_KINDS`（`changeList.ts:1723`）今天**只有 14 行**：`text.replace`、`text.insert`、`plan.node.body`、`card.description`、`time.point.rename` / `move` / `remove` / `add`、`card.existence`、`plan.node.add` / `remove` / `move`、`relation.add` / `remove`。这 15 类一行都没有。

表里没有的一律回 `{ outcome: "unrecognised", kind }`（`changeList.ts:1919`）。后果，按屏幕上从上到下：

- **卡上那句话**：`headline` 的 `unrecognised` 那一支 → **「这一条我暂时不认识」**（`ChangeListPanel.tsx:244`）。
- **按钮**：「应用」只挂在 `ready`（`ChangeListPanel.tsx:890` 起），「仍然应用」只挂在 `drifted`（`:925` 起），「就用这一处」只挂在 `ambiguous`（`:857` 起）。`unrecognised` 一颗都没有——**采纳不了**。只有「放弃」还在（`:962`），因为它不看判定。
- **「改一改」也没有**：`proposedText` 查的是 `PROPOSED_KEY`（`changeList.ts:1950`），那张表只收文本族四行，认不出的 kind 回 `null`，面板据此不摆这条路。
- **合并视图**：`mergeChange`（`changeList.ts:1897`）表里没有就回 `{ skip: "unrecognised" }`，折叠层记一条 skip，理由是 **「这一条的形状我暂时不认识」**（`changeList.ts:2651`，`skipDetail` 在 `:2660` 同一句）。
- **页边卡**：页边那一栏渲染的是**同一个组件**（`VariantAWrite.tsx:1992` 的 `renderProposedItem={(itemId) => <ChangeListTab onlyItemId={itemId} />}`，`ChangeListTab` 在 `:2048`），所以页边卡上是同一句话。
- **撤回**：`parseApplication`（`changeList.ts:2984`）的 `switch` 里没有这 15 类的驼峰 kind，落到 `default: return null`；`assessUndo` 拿到 `null` 就回 `MODIFIED`。就算有人绕过前端把条目改成 `adopted`，卡上也只会是「已经修改，无法撤回」。

**没有任何一道守卫会因此变红。** 后端的提议 kind 不是一个闭集：`change_set.py` 建表时只对 `status` 加了 CHECK（`:47` 的 `_status_check_sql`），`kind` 那一列没有约束；前端也没有任何测试拿后端的 kind 名单去核 `CHANGE_KINDS`（`changeKinds()`，`changeList.ts:1881`，今天只被两条前端自洽的断言用：`changeList.test.ts:1665` 与 `:2408`）。所以「AI 提得出、前端认不得」这件事是**安静**的。

### 1.3 后端这一侧齐到哪一步

**本分支上已经交齐的 11 类**（`31d88e4` 那次合并带进来的，`f330a60` 及之前）：

| 提议 kind | 工具（`agent_tools.py` 的 `append_item` 行） | application kind |
| --- | --- | --- |
| `chapter.rename` | `:914` | `chapterRename` |
| `chapter.add` | `:929` | `chapterAdd` |
| `chapter.remove` | `:938` | `chapterRemove` |
| `chapter.move` | `:965` | `chapterMove` |
| `beat.add` | `:1102` | `beatAdd` |
| `beat.remove` | `:946` | `beatRemove` |
| `beat.move` | `:988` | `beatMove` |
| `beat.range` | `:1008` | `beatRange` |
| `material.add` | `:1024` | `materialAdd` |
| `material.edit` | `:1041` | `materialEdit` |
| `writing.rule.add` | `:1051` | `writingRuleAdd` |

这 11 个驼峰 kind 都已在 `_APPLICATION_KINDS`（`change_set.py:326`）、`_validate_application` 的 `fields` 表（`:377` 起）、`APPLICATION_TO_PROPOSAL_KIND` 与 `update_status` 的采纳绑定里。中文名在 `toolNames.ts:51–62`，摘要句在 `toolSummary.ts:174–235`——**这两处不缺**，所以「过程」页签里这 11 个工具已经有中文名和人话摘要，不会掉进「未登记的工具」。

写入口也齐：`POST /chapters`（`app.py:1247`，`ChapterCreate` 的 `text` / `outline` 已按 `design.md §6.1.8` 第 17 条写成 `X | None = None`，`app.py:191`）、`PATCH /chapters/{id}`（`:1263`）、`PUT /chapters/{id}/location`（`:1269`）、`DELETE /chapters/{id}?tombstone=1`（`:1255`）、`POST /chapters/{id}/beats`（`:1291`）、`PATCH /beats/{id}`（`:1297`）、`DELETE /beats/{id}?tombstone=1`（`:1303`）、`PUT /chapters/{id}/beats/order`（`:1311`）、`POST` / `PATCH` / `DELETE /materials`（`:1227` / `:1231` / `:1235`）、`POST` / `PATCH` / `DELETE /writing-rules`（`:1215` / `:1219` / `:1223`）。
`create_beat` 已经是「插入并顺延」（`manuscript.py:309`，`:325` 那段停车位重编号）。两个删除的回包都已带 `tombstoneId`（`response_models.py:470` / `:474`），墓碑的 capture / validate / restore 章与节拍都在（`tombstone.py:140` / `:283` / `:531`，`:171` / `:347` / `:573`），`restore-removed` 的白名单已含这两类（`app.py:1119`）。

**本分支上还没有的 4 类**（只读看过 `ai-writing-tools`，不合、不 cherry-pick；下面按工具分支 `b360e52` 那一刻的状态写）：

| 类 | 工具分支上有什么 | 还缺什么 |
| --- | --- | --- |
| `chapter.split` / `beat.split` | 提议工具（`agent_tools.py:955` / `:975`）、application 闭集与绑定、分组、写入口、`restore-structure`（`app.py:1163`） | 只缺「合进本分支」这一下 |
| `chapter.merge` / `beat.merge` | 写入口（`03cea2f`、`7927444`）；**采纳校验已交**（`b360e52`）：提议 kind 闭集 `change_set.py:27` / `:33`、分组 `:258` / `:260`、`_APPLICATION_KINDS` `:356`、`fields` `:514` / `:516`、类型检查 `:601` / `:623`、`APPLICATION_TO_PROPOSAL_KIND` `:645`、采纳绑定 `:675` / `:681` | **两个提议工具（T5-6d）**：`agent.py` 里查不到 `propose_chapter_merge` / `propose_beat_merge`；**合并的撤回（T5-6e）**：`restore-structure` 的白名单今天是 `{"chapterSplit", "beatSplit"}`，不收 merge 两类 |

CONTROL 在游离树里核过 `b360e52`（后端 1131、变异 18/18）。上表的「有什么 / 缺什么」是我在工具分支上逐处 grep 过的。

### 1.4 前端这一侧缺的不是判定，是写入口

判定层缺表是明的（1.2）。**没那么明的是：这 11 类里有一多半，前端今天没有能用的写法。**

`writes.ts` 抬头有一张账，记着「服务端有、这一端故意没接」的路由（`frontend/src/api/writes.ts:49` 起）。`:56` 那一行原话：

> `DELETE /beats/{id}`, `PUT /chapters/{id}/beats/order` | No surface deletes a beat, and none reorders one (grepped across `frontend/src`). A client function with no call site is a function nobody tests

同一张账的规矩是「谁加了这个界面，就在同一个 PR 里接上它的写」。这一单正是那个界面。逐条：

| 要写的 | `writes.ts` | `session.tsx` | 结论 |
| --- | --- | --- | --- |
| `PATCH /chapters/{id}`（改名） | `patchChapter`（`:1226`） | `renameChapter`（`:2708`） | **齐** |
| `POST /chapters` | `createChapter(body)`（`:1192`） | `createChapter(title, volumeId)`（`:2531`）自己铸 id、落在**那一卷末尾** | 客户端够用；会话那一层**要新写**：收 payload 的 id、`afterId`、正文、章纲 |
| `DELETE /chapters/{id}` | `deleteChapter`（`:1282`） | `deleteChapter(chapterId, ask)`（签名 `:465`）强制走预检 + 问作者，**没有 `TombstoneWrite` 那一格**（时刻 / 计划节点 / 关系三类有） | 会话那一层要加墓碑那一格；另需一条不带确认的删（撤回「新增一章」用） |
| `PUT /chapters/{id}/location` | **没有**（全文件只有 `/time-nodes/{id}/location`，`:1545`） | 没有 | 两层都要新写 |
| `POST /chapters/{id}/beats` | `createBeat`（`:1380`） | `addBeat(chapterId, title)`（`:4412`）自己铸 id、追加到**末尾**、范围由「上一个节拍之后剩下的正文」推出来 | 客户端够用；会话那一层要新写：收 payload 的 id、`afterId`、范围、颜色、尾随 |
| `PATCH /beats/{id}`（改范围） | `patchBeat`（`:1391`） | 只有整章的 `setBeatRanges` → `putBeatRanges`（`:1417`） | 会话那一层要一条**单个节拍**的范围写法。`writes.ts` 在 `putBeatRanges` 头上写明「one beat's range is a legitimate request」，单条提议正是那种情形（合同理由见 `design.md §6.1.8` 第 1 条） |
| `DELETE /beats/{id}` | **没有**（账上那一行） | 没有 | 两层都要新写，带 `?tombstone=1` |
| `PUT /chapters/{id}/beats/order` | **没有**（账上那一行） | 没有 | 两层都要新写 |
| `POST /materials` | `createMaterial(material)`（`:507`） | `insertMaterial()`（`:3451`）**不收参数**，自己铸 id，标题写死「新资料」 | 客户端够用；会话那一层要新写 |
| `PATCH /materials/{id}` | `patchMaterial`（`:518`） | `updateMaterial(id, patch)`（`:3473`） | **齐** |
| `DELETE /materials/{id}` | `deleteMaterial`（`:530`） | `deleteMaterial(id)` | **齐** |
| `POST` / `DELETE /writing-rules` | **没有** | 没有 | 两层都要新写。读那一侧已经有了：`Work.writingRules`（`types.ts:416`、`:414`） |

还有两张表不够宽：

- **`WorkText`**（`changeList.ts:36`，在 `VariantAWrite.tsx:2090` 拼）：只有章**正文**（`chapters: Record<string, string>`）、节点正文、卡片描述、时刻、计划节点、关系六样。**查不到**章这条记录（标题 / 卷 / 位置）、节拍、资料卡、守则。判定层要摆「前→后」、要判 missing / drifted，非有不可。
- **`UndoWork`**（`changeList.ts:2880`，在 `VariantAWrite.tsx:2169` 拼）：章那一格只有 `Pick<Chapter, "id" | "timePointId">`。**没有**章标题 / 卷 / 兄弟顺序、没有节拍、没有资料卡、没有守则。撤回判定非有不可。
  好消息是**数据本来就在**：`planWork`（`session.tsx:1364`）是一整份 `Work`，卷、章（含 `beats`）、资料、守则都在（`types.ts:416` 起）。这两张表是**收窄**出来的，加宽即可，不必新取数据。

最后，**删除类撤回的落地那一半也还没接**：`RestoredRows` 后端已有九组（`response_models.py:423`，含 `chapters` / `beats` / `text_refs`），但前端 `isRestoreRemovedResponse` 只验六组（`writes.ts:1789`），`applyRestored`（`session.tsx:3803`）也只把时刻 / 计划节点 / 关系 / 快照 / 时间钉 / 登场区间放回去——章、节拍、引用**没有落点**。这正是 `design.md §6.1.6` 末尾「前端（T10）要改的两处」。

---

## 2. 逐类表（15 行）

列的意思：**卡**＝卡上那一行标题 + 前后怎么摆；**采纳**＝调哪个写入口 ← 请求体每格从哪儿来；**记录**＝采纳记录（驼峰 kind）；**撤回**＝判什么 → 调哪个；**组**＝`group_target`（`change_set.py:224–236`）。
每一类的细则在 §2.1，按同样的编号。**id 一律用 payload 里后端铸好的，前端不重铸**（`design.md §10`）。**页边卡与侧栏是同一个组件**（`VariantAWrite.tsx:1992`），所以「卡上写什么」这一列两处通用，不另列。

| # | kind | 卡 | 采纳 | 记录 | 撤回 | 组 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `chapter.rename` | 改章名 ·〈章〉；「章名」一行，旧 → 新 | `PATCH /chapters/{chapterId}` ← `{title: payload.title}` | `chapterRename` | 章在且现名 == `after.title` → 同一入口写 `before.title` | `{chapterId}` |
| 2 | `chapter.move` | 挪章 ·〈章〉；「所在卷」「排在谁后面」两行 | `PUT /chapters/{chapterId}/location` ← `{volumeId: payload.volumeId, orderedSiblingIds}`（由 `afterId` 现算） | `chapterMove` | 章在、现卷 == `after.volumeId`、目标组顺序 == `after.siblings`（跨组再比原组）→ 同一入口写 `before` | `{chapterId}` |
| 3 | `chapter.add` | 新添一章 ·〈卷〉；「章名」「正文」「章纲」「排在谁后面」四行，前一侧空 | `POST /chapters` ← `{id: payload.chapterId, volumeId, position（afterId→槽号）, title, text, outline}` | `chapterAdd` | 章在、四格全等、没钉时刻、没节拍、没引用 → `DELETE /chapters/{id}`（不带墓碑） | `{volumeId, 折空白后的 title}` |
| 4 | `chapter.remove` | 删章 ·〈章名，取自 base〉；一行「整章 → 删除」~~+ 连带几项（现查 delete-impact）~~（连带几项**只在采纳时弹的删章影响确认框里说**，卡上不摆，理由见 §5.3「提议卡 S6 核过」） | `DELETE /chapters/{chapterId}?tombstone=1` | `chapterRemove` | 读墓碑判（§5.3）→ `POST /change-items/{id}/restore-removed` | `{chapterId}` |
| 5 | `chapter.split` | **一张卡摆完整前后结构**（§4） | `POST /chapters/{chapterId}/split` ← `{newChapterId, offset, newTitle}` | `chapterSplit` | 现状结构 == `after` → `restore-structure` | `{chapterId}` |
| 6 | `chapter.merge` | **一张卡摆完整前后结构**（§4） | `POST /chapters/merge` ← `{chapterIds, keepChapterId}` | `chapterMerge` | 同 5 + 被并掉的章 id 本地不许又存在（~~**后端的 `restore-structure` 还不收 merge**，见 1.3~~ T5-6e 已交，§5.4「合并章 / 合并节拍」） | `{chapterIds}`（有序） |
| 7 | `beat.add` | 新添节拍 · 在〈章〉；「节拍名」「范围」「排在谁后面」「颜色」「跟着正文长」五行 | `POST /chapters/{chapterId}/beats` ← `BeatBody{id: payload.beatId, position（afterId→槽号）, title, range, color, tailFollowing}` | `beatAdd` | 节拍在本章、五格全等（节拍名 / 范围两格 / 颜色 / 跟着正文长，**位置不在里面**，见 §5.2）、没有引用指着它 → `DELETE /beats/{id}`（不带墓碑） | `{chapterId, 折空白后的 title}` |
| 8 | `beat.remove` | 删节拍 ·〈节拍名，取自 base〉；一行「整条 → 删除」 | `DELETE /beats/{beatId}?tombstone=1` | `beatRemove` | 读墓碑判（§5.3）→ `restore-removed` | `{beatId}` |
| 9 | `beat.move` | 挪节拍 ·〈节拍〉；「排在谁后面」一行 | `PUT /chapters/{chapterId}/beats/order` ← `{beatIds}`（现有顺序去掉它再插在 `afterId` 后） | `beatMove` | 章在且本章顺序 == `after.siblings` → 同一入口写 `before.siblings` | `{beatId}` |
| 10 | `beat.range` | 改节拍范围 ·〈节拍〉；「范围」一行，旧 → 新（~~用正文前 8 字~~ 首尾都引，见 §3.3；不印数字） | `PATCH /beats/{beatId}` ← `{range: null 或 {start, end}}` | `beatRange` | 节拍在、现范围 == `after`、`before` 非空时仍落得下且不重叠 → 同一入口写 `before` | `{beatId}` |
| 11 | `beat.split` | **一张卡摆完整前后结构**（§4） | `POST /beats/{beatId}/split` ← `{newBeatId, offset, newTitle}` | `beatSplit` | 同 5 | `{beatId}` |
| 12 | `beat.merge` | **一张卡摆完整前后结构**（§4） | `POST /beats/merge` ← `{beatIds, keepBeatId}` | `beatMerge` | 同 6 | `{beatIds}`（有序） |
| 13 | `material.edit` | 改资料卡 ·〈卡〉；只摆真的要改的那几行（正文 / 使用提示） | `PATCH /materials/{materialId}` ← `payload.after`（只含要改的键） | `materialEdit` | 卡在且各键现值 == `after` → 同一入口写 `before` 的对应键 | `{materialId, fields}` |
| 14 | `material.add` | 新资料卡；「标题」「正文」「使用提示」「排在谁后面」四行，前一侧空 | `POST /materials` ← `{id: payload.materialId, position（afterId→槽号）, title, useWhen, body}` | `materialAdd` | 卡在且~~四格全等~~**标题 / 正文 / 使用提示三格全等**（位置不比，见 §5.2） → `DELETE /materials/{id}` | `{折空白后的 title}` |
| 15 | `writing.rule.add` | 加进写作守则；「守则」一行，前一侧空，摆全文 | `POST /writing-rules` ← `{text: payload.text, id: payload.ruleId, sourceChangeItemId: item.id}` | `writingRuleAdd` | 守则在、正文折空白后相等、仍启用 → `DELETE /writing-rules/{id}` | `{折空白后的 text}` |

第 5、6、11、12 行的后端**还没进本分支**（1.3）：5 / 11 在 `ai-writing-tools` 上已经齐了，只等合；6 / 12 的写入口与采纳校验已交（`b360e52`），~~**还差两个提议工具与合并的撤回**~~（T5-6d / T5-6e 已交，S8 开工时核过）。这四行照 `design.md §6.1` 写，等后端到位再做（§8 的 S7 / S8）。

### 2.1 逐类细则（只写表里放不下的）

**判定的三档，口径照协作栏**（`ChangeListPanel.tsx:236` 起那几句话）：`missing`（目标已经找不到）、`drifted`（原文已变 / 已经变过 · X）、`ready`（这一条可以照原样应用）。逐类的判法照 `design.md §6.1.1` 各类的 ⑥。

1. **`chapter.rename`** — payload `{chapterId, title}`（title 提议时已过 `normalize_chapter_title`），base `{title}`。采纳走 `session.renameChapter`（`session.tsx:2708`）；它自己会再规整一次，payload 已经是规整过的，所以是个空操作——这正是合同要的「写进去的字和 payload 一字不差」（`design.md §6.1.0` 标题那一段）。撤回写回的旧名本来就是存储值，同理不会被改。
2. **`chapter.move`** — payload `{chapterId, volumeId, afterId}`，base `{volumeId, siblings}`。判定**不比 base**（别的兄弟挪过不妨碍这一笔落下），只判「章在、卷在、`afterId` 在目标组」——和 `landingExists`（`changeList.ts:802`）同一个形状，但**不许复用它**：那一个查的是 `work.timePoint`。这一族要自己的一份，理由和 `planLandingExists` 与它分家一字不差。
3. **`chapter.add`** — 六格全比（后端绑定已经这么要求）。`afterId → position` 的换算和时刻族的 `slotFor`（`VariantAWrite.tsx` 里那一处）同构、但**按卷分组**，不复用。撤回要的「没节拍、没引用」两项，今天的 `UndoWork` 答不了 —— §3 加宽之后才答得了。
4. **`chapter.remove` 的 base 和合同对不上——已核实，定后端改回合同。**
   - 合同（`design.md §6.1.1` 第 4 类 ③）：base `{title, volumeId}`，理由写在合同里——「章删掉之后，提议卡还要写得出是哪一章」。
   - 后端实际交的（`agent_tools.py:938`）：`{chapterId, siblings}`。
   - **没有测试钉着它**：全仓唯一一处给 `chapter.remove` 写 base 的测试是 `backend/tests/test_tombstone.py:996`，那是手搭一条 item、`base={}`，根本没走工具；`test_tombstone.py:1044–1050` 调了工具但只取 `["item"]` 比分组。所以这是**漏的，不是有意改的**。
   - **定**（CONTROL）：后端改回合同（CONTROL 排给 be），前端**照合同的 base 设计**——卡上「删章 ·〈章名〉」那个名字取自 `base.title`，不从当前作品查（章已经删了就查不到）。
5. **`chapter.split` / 6. `chapter.merge`** — 见 §4。
8. **`beat.remove` 的 base 同一个毛病，一起改。**
   - 合同（`design.md §6.1.1` 第 8 类 ③）：base `{chapterId, title}`。
   - 后端实际交的（`agent_tools.py:946`）：`{chapterId, siblings}`——少了 `title`，多了 `siblings`。
   - 同样没有测试钉着。处置同第 4 条：后端改回合同，卡上的节拍名取自 `base.title`。
   - 另外 6 类（改章名、挪章、新添一章、新添节拍、挪节拍、改节拍范围）CONTROL 逐个比过，和合同一致；工具分支上拆章 / 拆节拍的 base 是 `preview.before`，也一致。**只有这两类删除是漏的。**
7. **`beat.add`** — 八格全比。范围那两格在 payload 里是 `rangeStart` / `rangeEnd` 两个数，写入口收的是 `range: {start, end} | null`（`BeatBody`，`app.py:208`），中间要转一道。`drifted` 的判据多一条：范围非空时，它得**还落在本章当前正文里、且不和当前节拍重叠**。
9. **`beat.move`** — 写入口要求 `beatIds` **恰好是本章全部节拍**（`reorder_beats`），所以请求体从当前作品现拼，不是从 payload 抄。
10. **`beat.range`** — application **不带 `chapterId`**（`design.md §6.1.8` 第 1 条），撤回时按 `beatId` 从当前作品查所属章。
13. **`material.edit`** — payload 的 `after` 只含真的要改的键（`agent_tools.py:1041` 用 `fields` 收窄），后端绑定比的就是 `application["after"] == payload["after"]`，所以前端**原样抄 payload.after**，不要补全另一个键。`drifted` 只比要改的那几个字段——和 `assessTimePointRename`「只比这一条要写的那几个字段」（`changeList.ts` 那一段）同一条口径。
15. **`writing.rule.add`** — payload `{ruleId, text}`（**未折空白的原文**），target 里的 `text` 是折过的；后端绑定比的是「折空白后相等」。所以卡上摆 `payload.text`，写入口发 `payload.text`，撤回判定比「折空白后相等」。`sourceChangeItemId` 发条目 id：`WritingRuleCreate` 有这一格（`app.py:266`），填上之后守则页能回指是哪一条提议来的。
    **「id 已经在守则里」故意不拦**（S2 定），交给后端 409 `rule_exists`：在这里拦要说的那句
    「目标已经找不到」是错的——这一条的目标不是那条已有的守则，它要新添一条。`chapter.add` 的
    「`chapterId` 已存在」照同一条口径划掉了，两处互相指（`design.md §6.1.1` 第 3 类 ⑥）。

---

## 3. 共用件

### 3.1 注册表加行：合同原写 `family: "manuscript"`，这一稿改成第三种 `shape`

**合同原话**（`design.md §6.1.8` 第 14 条，原样引）：

> 14. **合并视图不收这 12 类。**
>     - `contracts/structural-change-cases.json` 是叠加多条待定结构提议的规格，前后端共读（`backend/tests/test_structural_change.py`、`frontend/src/changeList.test.ts`），这 12 类不进这张表。
>     - T10 在 `CHANGE_KINDS`（`changeList.ts:1723`）登记这 12 行时新开 `family: "manuscript"`，`merge` 一律回 `{skip: "unrecognised"}`。
>     - 章节结构提议的叠加画法留给 live mode 设计（design §7）。

**照这半句做会撞上一道守卫。** `family` 是 `StructuralKindSpec` 上的一格（`changeList.ts:1679`），也就是说「新开 `family: "manuscript"`」= 把这些行登记成 `shape: "structural"`。而结构族每加一行，`changeList.test.ts:2408`「covers every 结构族 row in the registry」就要求 `contracts/structural-change-cases.json` 里有它的用例：

> `for (const { kind, shape } of changeKinds()) { if (shape === "structural") expect(kinds.has(kind)) … }`

于是第 14 条自己的前半句（**这 12 类不进这张表**）和后半句（**登记成结构族**）互相打架：登记了就要补用例，补了就进了那张表，而那张表是前后端共读的（后端 `structural_change.py` 也读），等于把这些类拖进另一套机器。

**定：新开第三种 `shape: "record"`**，只有 `assess` 和 `locate` 两件事，**没有 `merge`**、**没有 `family`**。第 14 条的**意图**（合并视图不收、`merge` 回 `{skip:"unrecognised"}`、不进合同表）三条全部达成，而且三条现成的路自然就对：

- `mergeChange`（`changeList.ts:1897`）本来就写着 `spec.shape !== "structural"` → `{ skip: "unrecognised" }`——正是第 14 条要的那个结果，一个字不用改。
- `changeList.test.ts:2408` 那道守卫只遍历 `shape === "structural"`，第三种不受它管，不必补合同用例。
- `locate` 的驱动（`changeList.ts:2560`）分岔写的是 `if (spec.shape !== "structural") return spec.locate(...)`。第三种的 `locate` **一律回 `null`**：这些类不进合并视图，回 `null` 折叠层就记一条 skip，不抛。

**代价，说清楚**：这一族不能复用 `facesOf` / `renderValue` / `IdFamily` / `NAME_FIELD` 那套渲染（`changeList.ts:630`–`:690`），因为那几样都拿 `structuralFamily(kind)` 分岔，对第三种回 `null`。所以这一族的 `assess` 自己拼 `Fields`（`changeList.ts` 的 `FieldView` / `Fields`），拼好之后仍然回 `StructuralDetail`（`{of:"structural", before, after}`）——**面板那一头一个字都不用改**：`FieldRows`（`ChangeListPanel.tsx` 里那个组件）认的是 `Fields`，不认 kind。换来的是 `merge` 那条线彻底不碰，合同表不动，后端 `structural_change.py` 不动。

**S1 那一笔同时改 `design.md §6.1.8` 第 14 条**：原句**划线保留**（被推翻的方案要留痕），后面写清改成了 `shape: "record"`、为什么（上面那道守卫）、以及意图三条如何仍然成立。**不许只删不留痕。**

**还有一处要在第 14 条上说明**：合同第 14 条说的是 **12 类**（E2 那十二类）。这一稿管的是 **15 类**——多出 `material.edit`、`material.add`（E3）和 `writing.rule.add`（C1）。这三类同样不进合并视图、同样走第三种 `shape`，理由一样（payload 是几个字段一起说的一件事，叠加没有意义）。改第 14 条时把「12 类」一并改成「这 15 类」，并点明多出来的是哪三类。

### 3.2 三张表要加宽

| 表 | 在哪儿 | 加什么 |
| --- | --- | --- |
| `WorkText` | `changeList.ts:36`，拼在 `VariantAWrite.tsx:2090` | `chapter(id)`（标题 / 卷 / 同组顺序 / 有没有节拍与引用）、`beat(id)`（所属章 / 标题 / 范围 / 颜色 / 尾随 / 同章顺序）、`material(id)`、`writingRule(id)`。一律「查不到回 `undefined`」，照现有 `timePoint` / `planNode` 的写法 |
| `UndoWork` | `changeList.ts:2880`，拼在 `VariantAWrite.tsx:2169` | 章那一格从 `Pick<Chapter,"id"\|"timePointId">` 放宽到带 `title` / `volumeId` / `position` / `beats`；加 `volumes`、`materials`、`writingRules` |
| `Application` | `changeList.ts:2899`（联合）+ `:2984`（`parseApplication`） | 加 11 支（15 类里 4 类后端还没进本分支）。键集合**逐字照 `change_set.py:377` 那张 `fields` 表**，不自己起名；核它的办法见 §7.1 与 S0 |

数据不必新取：`planWork`（`session.tsx:1364`）本来就是整份 `Work`（`types.ts:416`），这两张表都是从它收窄出来的。

### 3.3 字段标签

第三族自己一张标签表，键照 payload 的驼峰名（`design.md §6.1.0`「键的写法」：这 15 类的 payload 一律驼峰，和协作栏旧的结构提议下划线不同）：

`chapterId`→「章」、`volumeId`→「所在卷」、`afterId`→「排在谁后面」、`title`→「名字」、`text`→「正文」、`outline`→「章纲」、`beatId`→「节拍」、`rangeStart`/`rangeEnd`→ 合成一行「范围」、`color`→「颜色」、`tailFollowing`→「跟着正文长」、`materialId`→「资料卡」、`body`→「正文」、`useWhen`→「使用提示」、`ruleId`/`text`→「守则」。

id 翻成名字由 §3.2 的新查表来（`chapterId` / `volumeId` → 标题，`beatId` → 节拍名，`materialId` → 卡标题）；**翻不出来就把 id 原样摆出来，不回 `null`**——`null` 在这一层是「这一头没有」（排在最前 / 还没定范围），两件事不能混（理由与 `renderValue`，`changeList.ts:664`，一字不差）。

**范围那一行不印数字**：~~拿范围去当前正文里切出前 8 个字，写成「从「夜色沉下来」起」~~ 拿范围去当前正文里切出那一段，**首尾都引**：`从「首 8 字」到「尾 8 字」`；那一段不超过 16 个字就整段引一次：`「整段文字」`；引文里的换行折成一个空格；`null` 写「还没定范围」。这和「过程」里工具摘要的引法是**同一个函数**（`frontend/src/beatRangeQuote.ts` 的 `quoteBeatRange`，`design.md §6.1.7`），作者在两处看到的是同一种引文（§9「CONTROL 定」第 2 条）。

> ~~**提议卡 S4 核过（2026-09-17）：今天两处不是逐字同一句，待 CONTROL 定。** 卡上照上面这一段做了；
> 「过程」里那两句（`frontend/src/agent/toolSummary.ts`，S4 不碰）是：~~
>
> | | 有范围 | 没有范围 |
> | --- | --- | --- |
> | `propose_beat_add` | ~~`从「前 8 字」起`（一致）~~ | ~~`暂不定范围`（卡上 `还没定范围`）~~ |
> | `propose_beat_range` | ~~`改为「前 12 字」`（卡上 `从「前 8 字」起`）~~ | ~~`清除范围`（卡上 `还没定范围`）~~ |
>
> ~~`propose_beat_range` 那一句和 `design.md §6.1.7` 自己那一格（`从「{range_text 前 8 字}」起，或「清掉范围」`）也对不上。
> 另外一处后果要作者看过：「范围」一行只写起点，一条**只改末端**的提议（把下一段也收进来）两侧那句话逐字相同。
> 那一行照摆、不会被当成「没变」滤掉（守卫「改节拍范围 · 只改末端：两侧那句话逐字一样，这一行照摆」），
> 但作者从卡上看不出末端动了。~~
>
> **CONTROL 定（2026-09-17），落在「范围措辞」那一笔：**
>
> 1. **卡上「范围」那一行首尾都引**：`从「首 8 字」到「尾 8 字」`，不超过 16 个字整段引 `「整段文字」`，换行折成一个空格，
>    还没定范围照旧 `还没定范围`。理由：只引起点，一条只改末端的提议两侧逐字一样，作者看不出动了什么
>    （守卫改名为「改节拍范围 · 只改末端：两侧那一行不一样了」）。
> 2. **「过程」里的摘要用同一种引法**：
>
>    | | 有范围 | 没有范围 |
>    | --- | --- | --- |
>    | `propose_beat_add` | `〈引文〉` | `还没定范围` |
>    | `propose_beat_range` | `改为〈引文〉` | `清掉范围`（和 `design.md §6.1.7` 那一格对齐） |
>
>    卡上那一行说的是**状态**（这个节拍现在 / 采纳后管哪一段），摘要说的是**动作**（改为 / 清掉），所以动词不同是对的；
>    **引文两处是同一个函数**（`quoteBeatRange`），守卫是 `beatRangeQuote.test.ts`「卡上「范围」那一行和两句摘要都调
>    quoteBeatRange，引出来逐字一样；拆开其中一处要红」。

### 3.4 跟现有几族能共用多少

- **能共用**：`FieldView` / `Fields` / `FieldRows`（卡的画法）、`ChangeVerdict` 四档与 `headline` 的措辞、`SETTLED` 那张收口表与撤回那一行（`ChangeListPanel.tsx:440`–`:460`）、`adopt` / `ensurePoint` / `settleUndo` 整条链（`:1487` / `:1534` / `:1777`）、`ApplyReceipt` 与 `ApplyEcho`。**这一单不新造任何状态机。**
- **不能共用**：`landingExists`（查的是时刻表）、`facesOf` / `renderValue` / `IdFamily` / `NAME_FIELD`（结构族专用，见 §3.1）、`PROPOSED_KEY`（文本族专用，这 15 类**不进**——它们的 payload 是几个字段一起说的一件事，没有「那一个字符串」给作者改；而且 `design.md §6.1.2` 末尾写死了这 12 类的 `PATCH …/payload` 回 422，所以面板也不该摆「改一改」）。
- `ChangeApply`（`changeList.ts:140`）与 `UndoApply`（`:3244`）各加 11 支；`applyToWork`（`VariantAWrite.tsx:2302`）那个 `if` 链各加一支，**每一支都走 `session.*`，一条都不许直接调 `writes.ts`**（规格 §6.7，该函数抬头写着）。

---

## 4. 拆 / 合四类的卡

作者定稿：**一张卡显示完整前后结构**（`design.md §9.1`，CONTROL 定、作者可改）。这四类的 payload 里带 `preview: {before, after}`（`ChapterStructure` / `BeatStructure`，`design.md §6.1.0`），卡直接画它，不自己算。

**拆章 / 合章**：上下两栏，「现在」和「改完之后」。每一栏一列章，每章一行：章名 ·（字数）· N 个节拍。变了的那几章底色轻标；合章时被并掉的那几章在「改完之后」那一栏消失，在「现在」那一栏标一下。

**拆节拍 / 合节拍**：同样上下两栏，一列节拍，每行：节拍名 · ~~从「前 8 字」起~~ 范围的引文（§3.3 那一个 `quoteBeatRange`，首尾都引）。范围跟着变的那几行标出来。

**长了怎么收**：照协作栏长改动那一族的规矩（`prd.md`「长改动」）——每栏最多露 8 行~~，末尾渐隐~~，底下「展开全文 / 收回」。卡片裁切**一律 `overflow: clip`**，不用 `hidden`（协作栏 `design.md §4.3`，D37）。

> **提议卡 S7 改（2026-09-17，CONTROL 定，作者可改）：露出来的那 8 行不是「前 8 行」，是以变了的那几章为中心开的一窗**（`changeList.ts` 的 `structureWindow`）；变了的比一窗还多，就从第一处变的开始。窗外前后各一行「前面还有 N 章 / 后面还有 N 章」（节拍那一种是「N 个节拍」），后面还有的时候窗底渐隐，「展开全文」照旧看全部。
> 理由：每栏列的是这一卷**整组**章，照字面露前 8 行，被拆的那一章排在第 12 章时收着的卡上根本看不到它——卡上摆的是一片和这一条无关的章。守卫：`changeList.test.ts`「拆章 · 被拆的章排在第 12 章：收着的卡上露出来的那一窗里有它」、`change-apply.test.tsx`「拆章 · 被拆的章排在第 12 章时，收着的卡里也看得到它」。

**引用怎么让作者看懂**：结构里的 `textRefs` 不逐条摆。只在受影响时摆一行小字：「有 N 处对应正文跟着挪」。逐条明细留给侧栏——这和「主界面只画直接目标、完整级联在侧栏卡里看」是同一条（live mode `prd.md`）。

**合并那两类的卡上多一句**：「撤回会把这几章拆回原样」（合节拍同理），挂在「撤回」那颗按钮旁边（§9「CONTROL 定」第 3 条）。

**不做**：这四类不进合并视图（§3.1），所以没有「叠加预览」；也没有「改一改」（§3.4）。

---

## 5. 撤回

整条流程照协作栏 `design.md §4.2.3` 那五步，**一步不改**：重读并判定 → `window.confirm`（`UNDO_CONFIRM`，`ChangeListPanel.tsx:458`）→ 打「撤回变更前」的点（`pointOnce`，`:1740`）→ 反向写回 → `POST /change-items/{id}/revert`。判不过就是 `UNDO_MODIFIED`「已经修改，无法撤回」（`:457`），**没有按钮**。

15 类按「反向写回」那一步分三族：

### 5.1 逆写普通入口（6 类）

`chapter.rename`、`chapter.move`、`beat.move`、`beat.range`、`material.edit`、以及 `writing.rule.add` 之外的都在这里。逐类的判定→写见 §2 那张表的「撤回」列。一律**严格没变才撤**（D56），不做部分复原。

**两类挪动（提议卡 S5 核过，2026-09-17）：**

- **比的是整串**：挪章比目标组现在的顺序 == `after.siblings`，跨组时再比原组 == `before.siblings` 去掉它；挪节拍比本章现在的顺序 == `after.siblings`。只比「它自己在第几个 / 前面是谁」的话，采纳之后作者挪了同组别的章 / 对调了别的节拍，写回 `before` 会把那一下抹掉。守卫：「挪章 · 撤回：采纳后又挪了别的章 → 已经修改，无法撤回」「挪章 · 撤回：跨卷时原来那一组也要严格没变」「挪节拍 · 撤回：采纳后本章顺序变了 → 已经修改，无法撤回」。
- **挪章多查一道「原来那一卷（非空时）还在」**，CONTROL 给的判据里没有，照 `timePointMove` 查原上级那一道补的：卷删了、原组那一串空着也比得上，而服务端 `relocate_chapter` 对不存在的卷回 404——摆出来的「撤回」按下去必然失败。
- **写回走同一个入口、同一支 `ChangeApply`**：`afterId` 取 `before.siblings` 上它前面那一个。现状两组都严格等于记录，所以接线层「现有顺序去掉它、插在 `afterId` 后」拼出来的正好是 `before.siblings`（守卫「挪章 / 挪节拍 · 撤回：写回原来的顺序」断的就是请求体 == `before.siblings`）。
- **请求体整组现拼在接线层**（`VariantAWrite.tsx` 的 `chapterOrderFor` / `beatOrderFor`），会话层 `relocateChapter` / `reorderBeats` 原样发出去；本地章表与已确认值用同一个 `relocateChapterIn`（`model.ts`）按那一份顺序摆，**连数组先后一起挪**——全书先后与侧栏按 `work.chapters` 的数组先后画。
- **卡上两行 / 一行一律照摆**，不走「没变就滤掉」：同卷里挪「所在卷」两侧一样，挪到另一卷最前「排在谁后面」两侧都是（无），滤掉哪一行卡上都少说一半挪到了哪儿。卷外那一组写「卷外」。

### 5.2 删掉它（4 类新增）

`chapter.add`、`beat.add`、`material.add`、`writing.rule.add`。

撤回 = 删掉它，而且**级联必须为空**——照 `timePointAdd` / `planNodeAdd` / `relationAdd` 那三支现成的判法（`changeList.ts:3392` 里对应分支）：

- `chapter.add`：章在、标题 / 正文 / 章纲 / 卷都 == 记录、没钉时刻、**没有节拍**、**没有引用的任何一端在这一章**。
- `beat.add`：节拍在且还在原章、五格 == 记录、**没有引用的 `fromBeatId` / `toBeatId` 是它**（`delete_beat` 不动引用，不查就会留下指向空处的引用）。
  - **「五格」是哪五格（提议卡 S4 核过，2026-09-17）**：节拍名、范围两格（`rangeStart` / `rangeEnd`）、颜色、
    跟着正文长——`design.md §6.1.1` 第 7 类 ⑦ 原话就是「标题、范围两格、颜色、`tailFollowing`」。**位置不在里面**，
    和 S3 那两条「新添」的「位置不比」本来就对齐，不是改出来的：别人在它前面插一个节拍会改掉它的 `afterId`，
    而删掉它不会误伤任何东西。守卫是「新添节拍 · 撤回：别人在它前面插了一个节拍 → 照样撤得回（位置不比）」。
- `material.add`：卡在、~~四格 == 记录~~ **标题 / 正文 / 使用提示三格 == 记录；「排在谁后面」不比**。
  - **改于提议卡 S3（2026-09-17，CONTROL 裁决）**，和上面 `chapter.add` 的「位置不比」对齐。
    理由：别人在它前后插一张卡就会改掉它的 `afterId`，而删掉它**不会误伤任何东西**——资料卡
    没有级联可查，位置也不是这一笔写下去的内容。比位置只会让一条本来好好的撤回莫名其妙撤不回。
    记录里 `afterId` 那一格**照旧记**（合同的键集合含它，后端绑定也比它），只是撤回不拿它当判据。
    守卫是「新资料卡 · 撤回：前面又插了一张卡 → 照样撤得回」那一条。
- `writing.rule.add`：守则在、正文折空白后 == 记录、仍启用。

用的是不带墓碑的 `DELETE`。这四条都要**新的会话写法**（§1.4）。

### 5.3 交给后端复原（2 类删除）

`chapter.remove`、`beat.remove` → `POST /change-items/{id}/restore-removed`（`app.py:1102`，白名单已含这两类，`:1119`）。

前端先读墓碑再判，后端在自己的事务里再判一遍、**后端那道是准的**（协作栏 `design.md §4.2.4` 末段）。墓碑读回来的路已经有：`getTombstone`（`writes.ts:1766`）、面板的预读 effect（`ChangeListPanel.tsx:1383`）、`assessUndo` 的 `tombstone` 第三参（`changeList.ts:3392`）——**都不用改**，只要 `parseApplication` 认得 `chapterRemove` / `beatRemove` 这两个带 `tombstoneId` 的形状。

前端判据照 `design.md §6.1.6`「复原前提」（章 7 条、节拍 4 条）。

**这一族要补的两处**（`design.md §6.1.6` 末尾点名，今天还没做）：

1. `isRestoreRemovedResponse`（`writes.ts:1789`）今天只验六组，要连 `chapters` / `beats` / `textRefs` 一起验——后端已经在回了（`response_models.py:423`）。
2. `applyRestored`（`session.tsx:3803`）要多三段落点：章插回它的组（按 `position`，组内重编）、节拍插回它的章（同理）、引用挂回 `nodeId` 那个计划节点的 refs（按 `position`，**不重编**）。

**删章 / 删节拍（提议卡 S6 核过，2026-09-17）：**

- **采纳删章弹删章影响确认框**（§9 作者没回，CONTROL 按推荐定）：和作者自己在章上点删除是同一个框、同一句话（`VariantAWrite.tsx` 的 `confirmDeleteChapter`，四个数照旧由 `session.deleteChapter` 现问预检）。分岔看的是 `echo.tombstone`——面板只在采纳时给它；撤回「新添一章」同样走 `deleteChapter`，不要墓碑、`ask` 恒 `true`（S3 定的，不变）。作者按取消 → `deleteChapter` 回 `false`（这一步把它的返回值从 `void` 改成「排进写入链了没有」）→ `applyToWork` 回 `false`，条目留待处理，一个 `DELETE` 都不发。**按取消之前已经出门的**：「应用变更前」那个历史点和删章预检那一条 `GET`——前者是 `ensurePoint` 抬头写明的那个洞（登场区间那道门同样），后者是框上那四个数的来源。删节拍没有框：`delete_beat` 不连带删任何东西。
- **连带几项不摆在卡上**（§2 表第 4 行划线）：① 四个数里「协作脉络」前端数不出来，卡上要摆齐就是每张卡各问一次预检，一列卡里没有哪一处能把它们并成一次、后端也没有批量那条路；只摆前端数得出的三个，卡上和框里就是两句不一样长的话。② 卡在清单里挂得久，数会跟着作品变；框是删的那一刻现算的。③ 那道框本来就是删章「唯一一次说得清后果的地方」（§9 推荐理由），采纳这条路照样经过它。
- **前端先判与后端原因一一对上**（`changeList.ts` 的 `undoChapterRemove` / `undoBeatRemove`，每一条注释里写着后端那一条的原因字样）：
  - 章：章 id 不在、墓碑里的节拍 id 都不在（全书找）、卷为空或在、那一组顺序 == `siblingsAfter`、钉的时刻为空或在；每条引用：id 不在、计划节点在、`(nodeId, position)` 空着、时刻为空或在、不在这一章的那一端章在且节拍（若有）在那一章。
  - 节拍：节拍 id 不在（全书找）、所属章在、本章顺序 == `siblingsAfter`、范围为空或落在**屏幕上那份**正文里且不和现有节拍重叠（半开区间）。后端比的是包里已存的正文；`restoreRemoved` 先 flush，发到服务端时两份是同一份。
  - **交给服务端 409 的**：只有包里有、会话里没有的东西（别的窗口 / 进程在这期间写进包里的章、节拍、引用、卷、时刻）。墓碑读不懂一格，前端判「已经修改，无法撤回」，不猜。
  - 守卫：`changeList.undo.test.ts`「删章 / 删节拍 · 撤回：前端先判与后端 validate_chapter / validate_beat 的原因逐条对上」，一条原因一个只动一处的现状。
- **落地**：章用 `insertChapterAt` 在回包那个号上插回（本地那一组删章时已经压实，撤回判定又要求它 == `siblingsAfter`，所以排出来就是后端那一组），数组先后跟着插；复原回来那一章的节拍整组取自回包那一章的 `beats`（回包 `beats` 组里同一批跳过），单独复原的节拍按号插回本章并重编；引用按 id 挂回、号原样，数组按号排。
- **回包验型九组一组都不许缺**，新三组验到落地要读的每一格（章：卷 / 号 / 正文 / 节拍；节拍：所属章 / 号 / 范围；引用：所属节点 / 号 / 两端）。

### 5.4 交给后端复原结构（4 类拆 / 合）

`chapter.split`、`chapter.merge`、`beat.split`、`beat.merge` → `POST /change-items/{id}/restore-structure`（`design.md §6.1.5`）。前端拿本地现状和 `application.after` 逐字比一遍决定亮不亮按钮，准的是后端那一道。
~~**两类后端状态不同**：split 两类在工具分支上已经齐了，只等合；merge 两类的 `restore-structure` 白名单今天还是 `{"chapterSplit", "beatSplit"}`，**不收 merge**（1.3）。所以 S8 开工前先确认 T5-6e 交了。~~ T5-6e 已交：白名单是四类（`app.py` `post_restore_structure`），merge 两类走 `restore_chapter_merge` / `restore_beat_merge`（S8 开工时核过）。

**拆章 / 拆节拍（提议卡 S7 核过，2026-09-17）：**

- **两种结构前端只有一份**（`frontend/src/manuscriptStructure.ts`）：回包验型、采纳记录验型、判定与撤回判定里的「本地现在是什么结构」、落地，全用它。三种行逐键照后端 `chapter_row` / `beat_row` / `text_ref_row`（七 / 八 / 八键，章那一行**没有** `wordCount` / `version` / `beats`）；现算照 `capture_chapter_structure` / `capture_beat_structure` 一步一步抄（章按 `(position, id)`、节拍先按章序再按号、引用按 id 升序），正文用屏幕上那一份；逐字比照 Python `==`（数组有序、键集合一样、不看键序）。守卫：`manuscriptStructure.test.ts`「拆章 · 本地现算的结构和提议里的 base 逐字相等」（照后端手写的 base，数组先后故意打乱）。
- **判「原文已变」不给采纳**（`design.md §6.1.8` 第 2 条）：卡上没有「仍然应用」，只有「让 agent 按新原文重出」「放弃」。~~只动这两类~~ 只动拆 / 合四类（S8 合章 / 合节拍接上之后同样不给，判定尾巴共用一个 `structureVerdict`），别的类照旧。「新 id 已存在 → missing」不做（`design.md` 第 5、11 类 ⑥ 划线）。
- **采纳顺序**：先冲写入链里等着的正文保存（`queue.flush()`，§6.1.8 第 15 条）→ **冻结参与的那一章** → 发拆分 → 回包 `after` 落地、`before` / `after` 原样进采纳记录。
- **往返期间冻结**（CONTROL 2026-09-17 裁决）：从冲刷完到落地（或失败）这一章的正文、章纲、节拍改动一律不响应（`session.tsx` 的 `isFrozen` 挡在 `setDraftText` / `setOutlineText` / 节拍那几条开头），正文编辑器只读，抬头一行「正在拆这一章…」（拆节拍「正在拆这个节拍…」，撤回「正在撤回…」）；解冻挂在写入链的 `settled`（成了、失败、没发都放开）。**为什么非冻不可**：正文写入不带版本、是整章覆盖——往返期间打一个字，本地那份是「整章旧正文 + 新字」，落地之后就被存回拆完的前半截，后半截在新章里又有一份。S6 修里「往返期间打过字就留着草稿、抬头说一句」那条路在拆 / 合上挡不住这一下，所以这几条路上干脆打不进字。守卫：`session.test.tsx`「拆章 · 往返期间这一章冻结……存进去的是拆完的前半截」（去掉冻结红在「整章旧正文被存回了拆完的前半截」那一句上）。
- **落地**（`design.md §6.1.5`）：章按 id 覆盖、`prior` 有 `next` 没有的章删掉、这一卷顺序照 `siblings`（数组先后跟着排）；**字数前端按正文数；`version` 照旧**——已有的章留本地那个号，拆出来的新章记 0（后端建它时写的就是 0，§6.1.3）；节拍按章整组覆盖；引用按 id 覆盖到 `nodeId` 那个计划节点、号不重编。本地状态与写入链已存值用同一组函数落（已存值走 `amend` 只改这几格）。落完正文、章纲、钉那三层覆盖交给 S6 修的 `landChapterRows`（清掉、已存值换成回包那一份）。
- **撤回**：本地现状和 `application.after` 逐字比决定亮不亮按钮 → `restore-structure`（无请求体）→ `restored` 落地（`after` 有、`restored` 没有的删掉）→ `/revert`。409 `already_modified` 同复原删除：「已经修改，无法撤回」。
- **S6 修里那句提示改了措辞**：~~「要留的字先复制出来，重新打开这本书就是包里那一份」~~ →「屏幕上是你打的那一份；再打字，存进去的就是屏幕上这一份」。正文存的是整章，再敲一个字屏幕上这一份就进包了，「重新打开就是包里那一份」在下一个字之后不成立。

**合并章 / 合并节拍（提议卡 S8 核过，2026-09-17）：** 结构、验型、落地、冻结、开窗、「原文已变不给采纳」全部复用上面拆分那一套（`manuscriptStructure.ts`、`structureVerdict`、`landStructure`、`freezeChapters`、`StructureRows`），只写和拆分不一样的地方：

- **判定**：合章任一参与的章不在 → missing；`chapterStructureNow(chapterIds)` ≠ base 或现算不出（已经不同卷）→ drifted、不给采纳；不相邻不另判，`siblings` 跟着变结构就不等。合节拍的所在章**照后端取法按 `beatIds[0]` 现在在哪一章**（`merge_beats`），任一节拍不在 → missing，有一个换了章就现算不出 → drifted。后端合并入口同拆分一样现取现算、不比 base，前端这一道是唯一的闸。
- **往返期间冻结参与的全部几章**，不只是留下的那一章（`session.mergeChapters`，抬头「正在合并这几章…」；合节拍冻 `beatIds[0]` 所在那一章，「正在合并这几个节拍…」）。只冻留下那一章：在它里面打一个字，本地是「它自己的旧正文 + 字」，落地整章存回去，并进来的正文没了；在被并掉的那一章里打字，落地之后那一章没了，字静默丢掉。守卫：`session.test.tsx`「合并章 · 往返期间保留章和被并掉的章都打不进字……」。
- **落地**：`landStructure` 原样；被并掉的章 `prior` 有 `next` 没有，删掉；正在读它的落到 `next.chapters[0]`——合并的 after 只有留下的那一章，所以就是它。
- **撤回多一道「被并掉的不许又存在」**（照 `restore_chapter_merge` / `restore_beat_merge` 的两道）：① 留下那一个现在的结构 == `application.after`（章取 `[keepChapterId]`、节拍取 `after.chapterId` 里的 `[keepBeatId]`）；② `before` 有、`after` 没有的章 / 节拍 id 本地都不存在（全书找）。只有第 ①：被并掉的 id 在别的卷 / 别的章里又冒出来，第 ① 道一个字不变，按钮亮着、后端 409 `exists again`。守卫：`changeList.undo.test.ts`「合并章 · 撤回：被并掉的章 id 本地又出现了 → 已经修改，无法撤回」（故意放在卷外，先断第 ① 道仍相等）。
- **撤回插回的章 `version` 记 0**（后端 `INSERT … version 0`，`manuscript_structure.py` `restore_chapter_merge`）：`landChapters` 对本地没有的章本来就记 0，同拆出来的新章；留下那一章照旧。插回来的那一章在合并之前留在本地的正文草稿 / 章纲覆盖（合并落地时它不在 `after.chapters` 里、没被清），撤回落地时由 `landChapterRows` 清掉，屏幕上是复原回包那一份。守卫：`session.test.tsx`「合并章 · 撤回：restored 落地后被并掉的章插回来（version 0）……」。
- **卡上**：标题行对象名是参与者按 `chapterIds` / `beatIds` 的先后用「、」连起来（现名优先、查不到退回 base 里的名字，同 `chapterSplitSubject`）；「现在」那一栏被并掉的几行行尾一行小字「并进〈留下那一个的名字〉」（`StructureLine.mergedInto`），「改完之后」那一栏本来就没有它们；「撤回」按钮旁边一句「撤回会把这几章拆回原样」/「撤回会把这几个节拍拆回原样」（§9.1 第 3 条），**只跟着按钮出现**——「已经修改，无法撤回」那一档不摆，说一件做不了的事。

### 5.5 失败怎么说

三句话已经在 `ChangeListPanel.tsx:457–460`，一句不新造：`UNDO_MODIFIED`（判不过 / 复原接口 409）、`UNDO_UNWRITTEN`（点没打成 / 没落盘，按钮还在）、`UNDO_UNRECORDED`（作品改回去了、记账没成，**不再给按钮**）。

---

## 6. 不在这一份里

- **live mode 的画法**。它要从这一单拿三样：① 稳定的 `itemId` + kind + target（它只认这三样，不认模型文本，`design.md §7`）；② 这 15 类各自的**直接目标 id**（章 / 节拍 / 资料卡 / 守则），用来注册进 live target registry——它的 `LiveTarget` 联合里 `chapterList` 与 `beat` 两支就是留给这一族的（live-mode `design.md` §4.2 / §4.3）；③ 结构类的「原位置红影 + 新位置绿影」要的前后位置，正好是 §2 表里 `before` / `after` 那两格。**节拍单独提议本来就是从 live mode 挪到这一单的**（live-mode `prd.md`：「节拍单独提议挪到 AI 工具提案 E2 另案一起做」）。
- **写作守则页**（C1 的界面：设置页 + 协作栏各一个入口，作者 2026-09-15 定）。这一单只做「加进守则」那张**提议卡**和它的采纳 / 撤回；守则怎么看、怎么改、怎么停用是另一份。
- **卡片上的别名 / 称谓**（B2）。
- **工具中文名与「过程」里的描述**。这 11 个已经有了（`toolNames.ts:51–62`、`toolSummary.ts:174–235`），拆 / 合那 4 个的中文名与句子写在 `design.md §6.1.7`，跟着后端那一步走，不在这一份。
- **合并视图里怎么叠这 15 类**。定了不叠（§3.1）。章节结构提议的叠加画法留给 live mode。

---

## 7. 测试与变异清单

### 7.1 每一类至少两条

放 `frontend/src/changeList.test.ts`（判定与记录）和 `frontend/src/agent/change-apply.test.tsx`（采纳 / 撤回走的通路）。

**名字照本仓库前端的写法**：`it("中文描述")`（例：`continuation.test.ts:38`「规则一：不在任何一条对话里，这一句另起一条」），不用 `test_snake_case`。每一类一个**固定前缀**方便 grep，前缀就用「过程」里那个中文工具名去掉「提议」两字（`toolNames.ts:51–62`）：改章名 / 挪章 / 新添一章 / 删章 / 拆章 / 合并章 / 新添节拍 / 删节拍 / 挪节拍 / 改节拍范围 / 拆节拍 / 合并节拍 / 改资料卡 / 新资料卡 / 加进写作守则。

每类两条：

- `it("<前缀> · 采纳：走 <入口>，请求体逐字段对", …)` —— 断言**走的是哪个写入口**、**请求体逐字段等于 payload 算出来的那些**（尤其 id == `payload` 里那个，不是新铸的）。
- `it("<前缀> · 撤回：<那一处被改过> → 已经修改，无法撤回", …)` —— 采纳之后把那一处改一个字，`assessUndo` 必须回 `modified`，卡上是「已经修改，无法撤回」且**没有按钮**。

例：`it("改章名 · 采纳：走 PATCH /chapters/{id}，请求体逐字段对", …)`、`it("改章名 · 撤回：采纳后改过一个字 → 已经修改，无法撤回", …)`。

再加三条通用的：

- `it("十五类一个都不许判成「我暂时不认识」", …)` —— 15 个 kind 逐个过 `assess`，**一个都不许**是 `{outcome:"unrecognised"}`。这一条是「表少了一行」的唯一守卫（今天这件事没人守，见 1.2）。
- `it("采纳记录的键集合逐字等于后端合同", …)` —— 见下面 7.1.1。
- `it("这一族既不进合并视图，也没有「改一改」", …)` —— 第三族每一个 kind 过 `mergeChange` 必须是 `{skip:"unrecognised"}`，过 `proposedText` 必须是 `null`。

#### 7.1.1 这条测试今天写不出来，要先有一份合同 JSON

原想照 `toolNames.test.ts:22`（「合同里的每一个工具都查得到中文名」）的办法，从后端合同读、前端一个名字都不抄。**但那条路今天不通**：`toolNames` 读的是 `contracts/agent-tools.json`，而采纳记录的键表只活在 `change_set.py` 的 Python 代码里（`_validate_application` 的 `fields`，`:377` 起）。核过：`contracts/` 下没有这份 JSON（目录里只有 `agent-tools` / `change-transform-cases` / `chapter-title-cases` / `context-list-golden` / `projection-golden` / `search-golden` / `structural-change-cases` / `txt-split-cases` 八份），`frontend/src/api/schema.ts` 里 `chapterRename` 是 **0 处**——生成的类型里也没有。

所以要先有：

- **`contracts/change-applications.json`**：每个驼峰 kind → 它的键集合。
- **后端一条测试**断言这份 JSON 和 `_validate_application` 的 `fields` 表**逐字相等**（谁改了 Python 没改 JSON，红在后端）。

这两样由 be 做，排在 S1 **之前**（§8 的 S0）。前端那条 `it("采纳记录的键集合逐字等于后端合同")` 读这份 JSON，**不在前端抄一份名单**。

### 7.2 新造的变异（24 条）

做法照 `implement.md §2.1`：rsync 副本里改一处，锚点恰好命中一次；先跑本步测试，绿了再跑全量；每条记「改哪一处 → 改成什么 → 红在哪条测试」。**判据一律写成「让 X 发生，测试必须红」**。

| # | 步 | 改哪一处 → 改成什么 | 必须红（测试名） |
| --- | --- | --- | --- |
| v1-1 | S1 | `CHANGE_KINDS` 里 `chapter.rename` 那一行删掉 | 「十五类一个都不许判成「我暂时不认识」」 |
| v1-2 | S1 | `assessUndo` 的 `chapterRename` 分支里「现名 == `after.title`」换成 `true` | 「改章名 · 撤回：采纳后改过一个字 → 已经修改，无法撤回」 |
| v1-3 | S1 | `applicationOf` 的 `chapterRename` 支回 `null` | 「改章名 · 采纳后卡上有「撤回」」 |
| v1-4 | S1 | `WorkText` 新加的 `chapter(id)` 恒回 `undefined` | 「改章名 · 章已经不在 → 目标已经找不到」 |
| v1-5 | S1 | `parseApplication` 的 `chapterRename` 支去掉 `after.title` 的类型检查 | 「采纳记录的键集合逐字等于后端合同」 |
| v2-1 | S2 | `material.edit` 采纳时把 `payload.after` 补全成两个键 | 「改资料卡 · 采纳：走 PATCH /materials/{id}，请求体逐字段对」 |
| v2-2 | S2 | `writing.rule.add` 采纳时不发 `id`（让服务端自己铸） | 「加进写作守则 · 采纳：走 POST /writing-rules，请求体逐字段对」 |
| v2-3 | S2 | `writing.rule.add` 撤回判定里「折空白后相等」换成原文 `===` | 「加进写作守则 · 撤回：作者只改了空白 → 仍撤得回」 |
| v3-1 | S3 | `chapter.add` 采纳时用新铸的 id 发 `POST /chapters` | 「新添一章 · 采纳：走 POST /chapters，请求体逐字段对」（**继承变异 T5-2 第 1 条**） |
| v3-2 | S3 | `chapter.add` 的 `afterId → position` 换算不按卷分组 | 「新添一章 · 落点在别卷 → 目标已经找不到」 |
| v3-3 | S3 | `material.add` 采纳时 `useWhen` 不发 | 「新资料卡 · 采纳：走 POST /materials，请求体逐字段对」 |
| v4-1 | S4 | `beat.add` 采纳时 `rangeStart`/`rangeEnd` 不转成 `range` 对象 | 「新添节拍 · 采纳：走 POST /chapters/{id}/beats，请求体逐字段对」 |
| v4-2 | S4 | `beat.range` 的 drifted 判据里「仍落在本章正文里」那句删掉 | 「改节拍范围 · 正文被删短 → 原文已变」 |
| v4-3 | S4 | `beat.range` 撤回只比 `rangeStart` | 「改节拍范围 · 撤回：只改了范围末端 → 已经修改，无法撤回」（**继承变异 T5-3**） |
| v5-1 | S5 | `chapter.move` 采纳时 `orderedSiblingIds` 只发挪动的那一章 | 「挪章 · 采纳：走 PUT /chapters/{id}/location，请求体逐字段对」 |
| v5-2 | S5 | `assessUndo` 的 `chapterMove` 分支里「目标组现在的顺序 == `after.siblings`」换成 `true` | 「挪章 · 撤回：采纳后又挪了别的章 → 已经修改，无法撤回」（**继承变异 T5-1**） |
| v5-3 | S5 | `beat.move` 撤回只比目标 id | 「挪节拍 · 撤回：采纳后本章顺序变了 → 已经修改，无法撤回」（**继承变异 T5-3**） |
| v6-1 | S6 | `chapter.remove` 采纳时不带 `?tombstone=1` | 「删章 · 采纳后拿得到墓碑 id」 |
| v6-2 | S6 | `isRestoreRemovedResponse` 里 `chapters` 那一组的验型删掉 | 「删章 · 复原回包缺章就不落地」 |
| v6-3 | S6 | `applyRestored` 里引用那一段改成重编 `position` | 「删章 · 撤回：引用位置逐行等于删前」 |
| v6-4 | S6 | `chapter.add` / `beat.add` 撤回判定里「没挂节拍 / 引用」那道检查删掉 | 「新添一章 · 撤回：新章底下加了节拍 → 已经修改，无法撤回」（**继承变异 T5-2 第 3 条**） |
| v6-5 | S6 | `chapter.add` 撤回判定里 `text` 的比较删掉 | 「新添一章 · 撤回：新章正文改过一个字 → 已经修改，无法撤回」（**继承变异 T5-2 第 2 条**） |
| v7-1 | S7 | 拆章卡改成只画变了的那一章，不画整组 | 「拆章 · 一张卡摆完整前后结构」 |
| v8-1 | S8 | 合章撤回前的「现状 == `after`」比对换成 `true` | 「合并章 · 撤回：保留章上加了节拍 → 已经修改，无法撤回」 |

### 7.3 `implement.md §2.1`「T10 继承的变异」五条，逐条落位（延后不是取消）

| 原派在 | 变异 | 落在本稿哪一条 |
| --- | --- | --- |
| T5-1 | 撤回跳过 siblings 比对 | **v5-2**（S5） |
| T5-2 | 采纳时重铸 id | **v3-1**（S3） |
| T5-2 | 撤回新增不比正文 | **v6-5**（S6） |
| T5-2 | 撤回新增时去掉「没挂节拍 / 引用」 | **v6-4**（S6） |
| T5-3 | `beatMove` / `beatRange` 撤回只比一半 | **v4-3** + **v5-3**（S4、S5） |

五条全部有落点，一条不丢。

---

## 8. 小步拆分

一步一个提交，每步可单独回退。**每步门槛**：`cd frontend && npm run verify` 全绿 + 这一步的变异全红。
（`npm run verify` 满负载时组件测试会假红——红在没碰过的文件上，先单跑那几个文件、再复跑一次全量，两次都红才算真的；报告里两次都写。）

| 步 | 做什么 | 依赖 | 做完之后 5174 上会看到什么 |
| --- | --- | --- | --- |
| **S0**（后端，be 做） | `contracts/change-applications.json` + 后端一条测试断言它和 `_validate_application` 的 `fields` 表逐字相等（§7.1.1）。**顺带**：把 `chapter.remove` / `beat.remove` 两类的 base 改回合同（§2.1 第 4、8 条） | 无 | 界面无变化（这一步不动前端） |
| **S1** | §3 全部共用件（第三种 `shape`、三张表加宽、标签表）+ 注册 `chapter.rename` 一条打通全链；**同一笔改 `design.md §6.1.8` 第 14 条**（§3.1 末段） | S0（那条测试要读 JSON） | AI 说「把第三章改名叫《夜巡》」：卡上是「改章名 · 第三章」和「名字：旧 → 新」，能应用；应用后章名变了，卡上「已采纳」+「撤回」；撤回后名字回去 |
| **S2** | `material.edit` + `writing.rule.add`（守则要新接 `writes.ts` + 会话写法） | S1。**后端已在本分支** | 「把巡夜司那张资料的使用提示改成…」「别写回忆杀，记下来」两种提议都能采纳、能撤回 |
| **S3** | `chapter.add` + `material.add`（新增类；`afterId → 槽号` 换算；会话两条新写法） | S1。**后端已在本分支** | 「在第五章后面加一章过渡」「新建一张巡夜司规矩的资料卡」能采纳；撤回把它删掉 |
| **S4** | `beat.add` + `beat.range`（会话两条新写法，含单个节拍的范围写法） | S1。**后端已在本分支** | 「在这一章开头加一个节拍」「这个节拍的范围往后挪到…」能采纳、能撤回 |
| **S5** | `chapter.move` + `beat.move`（`writes.ts` 两条新接线：`/chapters/{id}/location`、`/chapters/{id}/beats/order`，各带一条账上的注销说明） | S1。**后端已在本分支** | 「把第七章挪到卷二最前」「这个节拍往后挪」能采纳；撤回挪回去 |
| **S6** | `chapter.remove` + `beat.remove` + 复原那两处（`isRestoreRemovedResponse` 三组、`applyRestored` 三段落点） | S1；base 那一处要 S0 先落 | 「这一章可以删了」能采纳；撤回把整章连节拍、引用原样放回去；中间改过就写「已经修改，无法撤回」 |
| **S7** | `chapter.split` + `beat.split` | **等工具分支上拆分那一块合进本分支**（1.3：那边已经齐了，只差合） | 「把第五章拆成两章」出卡，一张卡摆完整前后结构，能采纳、能撤回 |
| **S8** | `chapter.merge` + `beat.merge` | **等 T5-6d（两个提议工具）与 T5-6e（合并的撤回）交齐再合进本分支**（1.3；~~今天 `restore-structure` 还不收 merge~~ T5-6e 已交） | 「把这两章合起来」出卡，同上 |

**S1–S6 这 11 类的后端已经在本分支上**（1.3 那张表），不等工具分支再合——这是这份拆法能先动起来的全部理由。

顺序的理由：S1 把机器立起来并用最短的一条（改名：写入口现成、撤回是逆写、只一个字段）验证它；S2–S5 是「写入口在、只缺会话写法」的；S6 是「客户端也要新接 + 复原要落地」的；S7–S8 挂在后端合入上。

**回退点**：S1 单独 revert 会把后面全部带走（它是底座），所以 S1 的评审要过得比别的严；S2 起每一步只动自己那几个 kind 的行与写法，可单独 revert。

---

## 9. 待作者定（1 条）

**AI 说「这一章可以删了」，作者点「应用」的时候，要不要先弹一下那个「这一章连带会删掉 N 个节拍、N 条对应正文、N 条对话」的确认框？**

- 推荐：**要弹**，和作者自己在章上点删除一模一样。
- 理由：那四个数是删章唯一一次说得清后果的地方（`session.tsx` 的 `deleteChapter` 今天就是这么做的）。采纳一条提议少弹一次，等于同一件事两条路后果不一样。
- **作者没回，CONTROL 按推荐定（2026-09-17，提议卡 S6 照做）**：采纳弹同一个框；取消 → 这一次采纳作罢、条目留待处理。作者看过可改。

### 9.1 CONTROL 定、作者可改（3 条）

原先这三条也写成「问作者」，CONTROL 审阅时判定它们各有现成的依据，不必再占作者一次回话：

1. **采纳一条「新添一章」之后，光标不跳到新那一章。**
   依据：作者 2026-09-16 说过「对话已经不属于任何章，跳过去会把光标从你正在写的地方拉走」（`09-14-collab-sidebar-d/prd.md`「作者裁决（2026-09-16，⑤-3）」第 2 条）。同一条原则，作者可能正在别处写。
2. **节拍的「范围」在卡上写成~~「从「夜色沉下来」起」（正文前 8 字）~~ 首尾都引的引文**（§3.3，CONTROL 2026-09-17 改），不写段号、不写数字。
   依据：「过程」里的工具摘要用同一个引文函数（`design.md §6.1.7`）。两处用同一种引文，作者不必学两套。
3. **合章 / 合节拍的卡上，「撤回」按钮旁边写一句「撤回会把这几章拆回原样」。**
   依据：改名、挪章撤回的是一件小事，合章撤回的是一整片结构；不说一句，作者按下去才知道范围有多大。这是 S8 的卡面措辞，做完作者在浏览器里看到再改。
   **S8 已做**：只跟着「撤回」按钮出现，「已经修改，无法撤回」那一档不摆（§5.4「合并章 / 合并节拍」）。

---

## 10. 未核实的主张（3 条）

下面几条我**没有读到代码**，是从提交信息、测试名或合同推出来的。开工前要自己核，不许当事实用。

1. **`ai-writing-tools` 上拆章 / 拆节拍的实现细节**。我只读了那条分支上 `propose_chapter_split` / `propose_beat_split` 的函数签名与 `append_item` 那一行（`agent_tools.py:955` / `:975`）、路由清单（`app.py:1310` / `:1318`）、`restore-structure` 的 kind 白名单（`{"chapterSplit","beatSplit"}`），以及闭集与对照表里有没有它们。`manuscript_structure.py` 的 capture / plan / 写库、`restore-structure` 的复原实现**一行没读**。S7 开工前要照 `design.md §6.1.3`–`§6.1.5` 逐条核。
2. **第三种 `shape` 在类型上真的落得下**。`mergeChange`（`:1897`）、`locate` 驱动（`:2560`）、`changeKinds()`（`:1881`）、那道结构族守卫（`changeList.test.ts:2408`）四处我都读了，分岔写的都是 `shape !== "structural"` 或 `shape === "structural"`，所以逻辑上通。但 `ChangeSpot`（`TextSpot | LocatedStructuralSpot`）这个联合、以及 `foldChanges` 里拿 `locate` 回 `null` 那一路，**我没有实际改过类型**，可能还要动一两处签名。S1 第一件事就是把这个探通，不通就回来改 §3.1。
3. **`beat.add` 撤回要查的「有没有引用指着它」**。依据是 `design.md §6.1.1` 第 7 类 ⑦ 那句「`delete_beat` 不动引用（`manuscript.py:418`）」。我读了 `delete_beat` 的位置（`manuscript.py:480`），**没读它的函数体**，所以「删节拍不会连带清掉指向它的引用」这一条是照合同抄的，不是我核过的。
