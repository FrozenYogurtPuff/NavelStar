# 协作栏还不认得的 15 类提议 —— 前端设计稿

> 只写设计，不写代码。归属 `.trellis/tasks/09-15-ai-writing-tools`（PRD 的 E2 / E3 / C1 三条）。
> 基线：分支 `collab-sidebar-d`，HEAD `a631c17`。合同正文是 `design.md` §6.1（十二类）与 §5（C1 守则）；本稿不改合同，只写「前端怎么接」。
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

**本分支上还没有的 4 类**（只读看过 `ai-writing-tools`，不合、不 cherry-pick）：

- `chapter.split` / `beat.split`：提议工具、application kind、分组、`restore-structure` 都在那条分支上（`9ffd4c9`、`775aaa2`、`ec3985c`、`d949219`），本分支一行没有。
- `chapter.merge` / `beat.merge`：**只有写入口**（`03cea2f`、`7927444`）。那条分支的 `_APPLICATION_KINDS`、`APPLICATION_TO_PROPOSAL_KIND`、`append_item` 的分组里都**没有** merge 两类，提议工具和撤回也没交。

### 1.4 前端这一侧缺的不是判定，是写入口

判定层缺表是明的（1.2）。**没那么明的是：这 11 类里有一多半，前端今天根本没有能用的写法。**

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
每一类的细则在 §2.1 起，按同样的编号。**id 一律用 payload 里后端铸好的，前端不重铸**（`design.md §10`）。**页边卡与侧栏是同一个组件**（`VariantAWrite.tsx:1992`），所以「卡上写什么」这一列两处通用，不另列。

| # | kind | 卡 | 采纳 | 记录 | 撤回 | 组 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `chapter.rename` | 改章名 ·〈章〉；「章名」一行，旧 → 新 | `PATCH /chapters/{chapterId}` ← `{title: payload.title}` | `chapterRename` | 章在且现名 == `after.title` → 同一入口写 `before.title` | `{chapterId}` |
| 2 | `chapter.move` | 挪章 ·〈章〉；「所在卷」「排在谁后面」两行 | `PUT /chapters/{chapterId}/location` ← `{volumeId: payload.volumeId, orderedSiblingIds}`（由 `afterId` 现算） | `chapterMove` | 章在、现卷 == `after.volumeId`、目标组顺序 == `after.siblings`（跨组再比原组）→ 同一入口写 `before` | `{chapterId}` |
| 3 | `chapter.add` | 新添一章 ·〈卷〉；「章名」「正文」「章纲」「排在谁后面」四行，前一侧空 | `POST /chapters` ← `{id: payload.chapterId, volumeId, position（afterId→槽号）, title, text, outline}` | `chapterAdd` | 章在、四格全等、没钉时刻、没节拍、没引用 → `DELETE /chapters/{id}`（不带墓碑） | `{volumeId, 折空白后的 title}` |
| 4 | `chapter.remove` | 删章 ·〈章〉；一行「整章 → 删除」+ 连带几项（现查 delete-impact） | `DELETE /chapters/{chapterId}?tombstone=1` | `chapterRemove` | 读墓碑判（§5.3）→ `POST /change-items/{id}/restore-removed` | `{chapterId}` |
| 5 | `chapter.split` | **一张卡摆完整前后结构**（§4） | `POST /chapters/{chapterId}/split` ← `{newChapterId, offset, newTitle}` | `chapterSplit` | 现状结构 == `after` → `restore-structure` | `{chapterId}` |
| 6 | `chapter.merge` | **一张卡摆完整前后结构**（§4） | `POST /chapters/merge` ← `{chapterIds, keepChapterId}` | `chapterMerge` | 同 5 | `{chapterIds}`（有序） |
| 7 | `beat.add` | 新添节拍 · 在〈章〉；「节拍名」「范围」「排在谁后面」「颜色」「跟着正文长」五行 | `POST /chapters/{chapterId}/beats` ← `BeatBody{id: payload.beatId, position（afterId→槽号）, title, range, color, tailFollowing}` | `beatAdd` | 节拍在本章、五格全等、没有引用指着它 → `DELETE /beats/{id}`（不带墓碑） | `{chapterId, 折空白后的 title}` |
| 8 | `beat.remove` | 删节拍 ·〈节拍〉；一行「整条 → 删除」 | `DELETE /beats/{beatId}?tombstone=1` | `beatRemove` | 读墓碑判（§5.3）→ `restore-removed` | `{beatId}` |
| 9 | `beat.move` | 挪节拍 ·〈节拍〉；「排在谁后面」一行 | `PUT /chapters/{chapterId}/beats/order` ← `{beatIds}`（现有顺序去掉它再插在 `afterId` 后） | `beatMove` | 章在且本章顺序 == `after.siblings` → 同一入口写 `before.siblings` | `{beatId}` |
| 10 | `beat.range` | 改节拍范围 ·〈节拍〉；「范围」一行，旧 → 新（用正文前 8 字，不印数字） | `PATCH /beats/{beatId}` ← `{range: null 或 {start, end}}` | `beatRange` | 节拍在、现范围 == `after`、`before` 非空时仍落得下且不重叠 → 同一入口写 `before` | `{beatId}` |
| 11 | `beat.split` | **一张卡摆完整前后结构**（§4） | `POST /beats/{beatId}/split` ← `{newBeatId, offset, newTitle}` | `beatSplit` | 同 5 | `{beatId}` |
| 12 | `beat.merge` | **一张卡摆完整前后结构**（§4） | `POST /beats/merge` ← `{beatIds, keepBeatId}` | `beatMerge` | 同 5 | `{beatIds}`（有序） |
| 13 | `material.edit` | 改资料卡 ·〈卡〉；只摆真的要改的那几行（正文 / 使用提示） | `PATCH /materials/{materialId}` ← `payload.after`（只含要改的键） | `materialEdit` | 卡在且各键现值 == `after` → 同一入口写 `before` 的对应键 | `{materialId, fields}` |
| 14 | `material.add` | 新资料卡；「标题」「正文」「使用提示」「排在谁后面」四行，前一侧空 | `POST /materials` ← `{id: payload.materialId, position（afterId→槽号）, title, useWhen, body}` | `materialAdd` | 卡在且四格全等 → `DELETE /materials/{id}` | `{折空白后的 title}` |
| 15 | `writing.rule.add` | 加进写作守则；「守则」一行，前一侧空，摆全文 | `POST /writing-rules` ← `{text: payload.text, id: payload.ruleId, sourceChangeItemId: item.id}` | `writingRuleAdd` | 守则在、正文折空白后相等、仍启用 → `DELETE /writing-rules/{id}` | `{折空白后的 text}` |

第 5、6、11、12 行**后端还没交**（1.3）：5 / 11 在 `ai-writing-tools` 上，6 / 12 只有写入口。这四行照 `design.md §6.1` 写，等后端合进来再做（§8 的 S7 / S8）。

### 2.1 逐类细则（只写表里放不下的）

**判定的三档，口径照协作栏**（`ChangeListPanel.tsx:236` 起那几句话）：`missing`（目标已经找不到）、`drifted`（原文已变 / 已经变过 · X）、`ready`（这一条可以照原样应用）。逐类的判法照 `design.md §6.1.1` 各类的 ⑥。

1. **`chapter.rename`** — payload `{chapterId, title}`（title 提议时已过 `normalize_chapter_title`），base `{title}`。采纳走 `session.renameChapter`（`session.tsx:2708`）；它自己会再规整一次，payload 已经是规整过的，所以是个空操作——这正是合同要的「写进去的字和 payload 一字不差」（`design.md §6.1.0` 标题那一段）。撤回写回的旧名本来就是存储值，同理不会被改。
2. **`chapter.move`** — payload `{chapterId, volumeId, afterId}`，base `{volumeId, siblings}`。判定**不比 base**（别的兄弟挪过不妨碍这一笔落下），只判「章在、卷在、`afterId` 在目标组」——和 `landingExists`（`changeList.ts:802`）同一个形状，但**不许复用它**：那一个查的是 `work.timePoint`。这一族要自己的一份，理由和 `planLandingExists` 与它分家一字不差。
3. **`chapter.add`** — 六格全比（后端绑定已经这么要求）。`afterId → position` 的换算和时刻族的 `slotFor`（`VariantAWrite.tsx` 里那一处）同构、但**按卷分组**，不复用。撤回要的「没节拍、没引用」两项，今天的 `UndoWork` 答不了 —— §3 加宽之后才答得了。
4. **`chapter.remove`** — base 是 `{chapterId, siblings}`（`agent_tools.py:938`）。**这一处和合同对不上**：`design.md §6.1.1` 第 4 类 ③ 写的是 base `{title, volumeId}`（理由是「章删掉之后提议卡还要写得出是哪一章」）。实际交的是 siblings。按已交的后端为准，卡上那一行「是哪一章」只能靠 `payload.chapterId` 去查当前作品；章已经不在时查不到，就摆 id。**要不要回头把 base 改齐，是后端那边的事，不在这一单**——记在 §10。
7. **`beat.add`** — 八格全比。范围那两格在 payload 里是 `rangeStart` / `rangeEnd` 两个数，写入口收的是 `range: {start, end} | null`（`BeatBody`，`app.py:208`），中间要转一道。`drifted` 的判据多一条：范围非空时，它得**还落在本章当前正文里、且不和当前节拍重叠**。
9. **`beat.move`** — 写入口要求 `beatIds` **恰好是本章全部节拍**（`reorder_beats`），所以请求体从当前作品现拼，不是从 payload 抄。
10. **`beat.range`** — application **不带 `chapterId`**（`design.md §6.1.8` 第 1 条），撤回时按 `beatId` 从当前作品查所属章。
13. **`material.edit`** — payload 的 `after` 只含真的要改的键（`agent_tools.py:1041` 用 `fields` 收窄），后端绑定比的就是 `application["after"] == payload["after"]`，所以前端**原样抄 payload.after**，不要补全另一个键。`drifted` 只比要改的那几个字段——和 `assessTimePointRename`「只比这一条要写的那几个字段」（`changeList.ts` 那一段）同一条口径。
15. **`writing.rule.add`** — payload `{ruleId, text}`（**未折空白的原文**），target 里的 `text` 是折过的；后端绑定比的是「折空白后相等」。所以卡上摆 `payload.text`，写入口发 `payload.text`，撤回判定比「折空白后相等」。`sourceChangeItemId` 发条目 id：`WritingRuleCreate` 有这一格（`app.py:266`），填上之后守则页能回指是哪一条提议来的。

---

## 3. 共用件

### 3.1 注册表加行：**新开第三种 `shape`，不进结构族**

`ChangeKindSpec` 今天是两支（`changeList.ts` 的 `TextKindSpec` / `StructuralKindSpec`）。结构族那一支**强制**要 `merge` 和 `family: IdFamily`（`:1679`），而且有一道守卫：

> `changeList.test.ts:2408`「covers every 结构族 row in the registry」——`changeKinds()` 里每一个 `shape === "structural"` 的 kind，`contracts/structural-change-cases.json` 里必须有它的用例。

于是「把 15 行登记成结构族」和 `design.md §6.1.8` 第 14 条（**这 12 类不进 `structural-change-cases.json`，`merge` 一律回 `{skip:"unrecognised"}`**）是**直接冲突**的：登记了就要补 15+ 条用例，而那张表是前后端共读的（后端 `structural_change.py` 也读它），等于把这 15 类拖进另一套机器。

**定：新开第三种 `shape: "record"`**，只有 `assess` 和 `locate` 两件事，**没有 `merge`**。三条现成的路自然就对了：

- `mergeChange`（`changeList.ts:1897`）本来就写着 `spec.shape !== "structural"` → `{ skip: "unrecognised" }`——**正是 §6.1.8 第 14 条要的那个结果**，一个字不用改。
- `changeList.test.ts:2408` 那道守卫只遍历 `shape === "structural"`，第三种不受它管，不必补合同用例。
- `locate` 的驱动（`changeList.ts:2560`）分岔写的是 `if (spec.shape !== "structural") return spec.locate(...)`。第三种的 `locate` **一律回 `null`**：这 15 类不进合并视图（`design.md §6.1.8` 第 14 条），回 `null` 折叠层就记一条 skip，不抛。

代价，说清楚：**这一族不能复用 `facesOf` / `renderValue` / `IdFamily` 那套渲染**（`changeList.ts:630`–`:690`），因为那三样都拿 `structuralFamily(kind)` 分岔，对第三种回 `null`。所以这一族的 `assess` 自己拼 `Fields`（`changeList.ts` 的 `FieldView` / `Fields`），拼好之后仍然回 `StructuralDetail`（`{of:"structural", before, after}`）——**面板那一头一个字都不用改**：`FieldRows`（`ChangeListPanel.tsx` 里那个组件）认的是 `Fields`，不认 kind。

换来的是：`merge` 那条线彻底不碰，合同表不动，后端 `structural_change.py` 不动。

### 3.2 三张表要加宽

| 表 | 在哪儿 | 加什么 |
| --- | --- | --- |
| `WorkText` | `changeList.ts:36`，拼在 `VariantAWrite.tsx:2090` | `chapter(id)`（标题 / 卷 / 同组顺序 / 有没有节拍与引用）、`beat(id)`（所属章 / 标题 / 范围 / 颜色 / 尾随 / 同章顺序）、`material(id)`、`writingRule(id)`。一律「查不到回 `undefined`」，照现有 `timePoint` / `planNode` 的写法 |
| `UndoWork` | `changeList.ts:2880`，拼在 `VariantAWrite.tsx:2169` | 章那一格从 `Pick<Chapter,"id"\|"timePointId">` 放宽到带 `title` / `volumeId` / `position` / `beats`；加 `volumes`、`materials`、`writingRules` |
| `Application` | `changeList.ts:2899`（联合）+ `:2984`（`parseApplication`） | 加 11 支（15 类里 4 类后端还没交）。键集合**逐字照 `change_set.py:377` 那张 `fields` 表**，不自己起名 |

数据不必新取：`planWork`（`session.tsx:1364`）本来就是整份 `Work`（`types.ts:416`），这两张表都是从它收窄出来的。

### 3.3 字段标签

第三族自己一张标签表，键照 payload 的驼峰名（`design.md §6.1.0`「键的写法」：这 15 类的 payload 一律驼峰，和协作栏旧的结构提议下划线不同）：

`chapterId`→「章」、`volumeId`→「所在卷」、`afterId`→「排在谁后面」、`title`→「名字」、`text`→「正文」、`outline`→「章纲」、`beatId`→「节拍」、`rangeStart`/`rangeEnd`→ 合成一行「范围」、`color`→「颜色」、`tailFollowing`→「跟着正文长」、`materialId`→「资料卡」、`body`→「正文」、`useWhen`→「使用提示」、`ruleId`/`text`→「守则」。

id 翻成名字由 §3.2 的新查表来（`chapterId` / `volumeId` → 标题，`beatId` → 节拍名，`materialId` → 卡标题）；**翻不出来就把 id 原样摆出来，不回 `null`**——`null` 在这一层是「这一头没有」（排在最前 / 还没定范围），两件事不能混（理由与 `renderValue`，`changeList.ts:664`，一字不差）。

**范围那一行不印数字。** 作者不读 UTF-16 偏移。摆法：拿范围去当前正文里切出前 8 个字，写成「从「夜色沉下来」起」；`null` 写「还没定范围」。（写法待作者定，§9 第 3 条。）

### 3.4 跟现有几族能共用多少

- **能共用**：`FieldView` / `Fields` / `FieldRows`（卡的画法）、`ChangeVerdict` 四档与 `headline` 的措辞、`SETTLED` 那张收口表与撤回那一行（`ChangeListPanel.tsx:440`–`:460`）、`adopt` / `ensurePoint` / `settleUndo` 整条链（`:1487` / `:1534` / `:1777`）、`ApplyReceipt` 与 `ApplyEcho`。**这一单不新造任何状态机。**
- **不能共用**：`landingExists`（查的是时刻表）、`facesOf` / `renderValue` / `IdFamily` / `NAME_FIELD`（结构族专用，见 §3.1）、`PROPOSED_KEY`（文本族专用，这 15 类**不进**——它们的 payload 是几个字段一起说的一件事，没有「那一个字符串」给作者改；而且 `design.md §6.1.2` 末尾写死了这 12 类的 `PATCH …/payload` 回 422，所以面板也不该摆「改一改」）。
- `ChangeApply`（`changeList.ts:140`）与 `UndoApply`（`:3244`）各加 11 支；`applyToWork`（`VariantAWrite.tsx:2302`）那个 `if` 链各加一支，**每一支都走 `session.*`，一条都不许直接调 `writes.ts`**（规格 §6.7，该函数抬头写着）。

---

## 4. 拆 / 合四类的卡

作者定稿：**一张卡显示完整前后结构**（`design.md §9.1`，CONTROL 定、作者可改）。这四类的 payload 里带 `preview: {before, after}`（`ChapterStructure` / `BeatStructure`，`design.md §6.1.0`），卡直接画它，不自己算。

**拆章 / 合章**：上下两栏，「现在」和「改完之后」。每一栏一列章，每章一行：章名 ·（字数）· N 个节拍。变了的那几章底色轻标；合章时被并掉的那几章在「改完之后」那一栏消失，在「现在」那一栏标一下。

**拆节拍 / 合节拍**：同样上下两栏，一列节拍，每行：节拍名 · 从「前 8 字」起。范围跟着变的那几行标出来。

**长了怎么收**：照协作栏长改动那一族的规矩（`prd.md`「长改动」）——每栏最多露 8 行，末尾渐隐，底下「展开全文 / 收回」。卡片裁切**一律 `overflow: clip`**，不用 `hidden`（协作栏 `design.md §4.3`，D37）。

**引用怎么让作者看懂**：结构里的 `textRefs` 不逐条摆。只在受影响时摆一行小字：「有 N 处对应正文跟着挪」。逐条明细留给侧栏——这和「主界面只画直接目标、完整级联在侧栏卡里看」是同一条（live mode `prd.md`）。

**不做**：这四类不进合并视图（§3.1），所以没有「叠加预览」；也没有「改一改」（§3.4）。

---

## 5. 撤回

整条流程照协作栏 `design.md §4.2.3` 那五步，**一步不改**：重读并判定 → `window.confirm`（`UNDO_CONFIRM`，`ChangeListPanel.tsx:458`）→ 打「撤回变更前」的点（`pointOnce`，`:1740`）→ 反向写回 → `POST /change-items/{id}/revert`。判不过就是 `UNDO_MODIFIED`「已经修改，无法撤回」（`:457`），**没有按钮**。

15 类按「反向写回」那一步分三族：

### 5.1 逆写普通入口（6 类）

`chapter.rename`、`chapter.move`、`beat.move`、`beat.range`、`material.edit`、（`writing.rule.add` 的「停用」不走这条，见 5.2）。

判定→写，逐类见 §2 那张表的「撤回」列。一律**严格没变才撤**（D56），不做部分复原。

### 5.2 删掉它（4 类新增）

`chapter.add`、`beat.add`、`material.add`、`writing.rule.add`。

撤回 = 删掉它，而且**级联必须为空**——照 `timePointAdd` / `planNodeAdd` / `relationAdd` 那三支现成的判法（`changeList.ts:3392` 里对应分支）：

- `chapter.add`：章在、标题 / 正文 / 章纲 / 卷都 == 记录、没钉时刻、**没有节拍**、**没有引用的任何一端在这一章**。
- `beat.add`：节拍在且还在原章、五格 == 记录、**没有引用的 `fromBeatId` / `toBeatId` 是它**（`delete_beat` 不动引用，不查就会留下指向空处的引用）。
- `material.add`：卡在、四格 == 记录。
- `writing.rule.add`：守则在、正文折空白后 == 记录、仍启用。

用的是不带墓碑的 `DELETE`。这四条都要**新的会话写法**（§1.4）。

### 5.3 交给后端复原（2 类删除）

`chapter.remove`、`beat.remove` → `POST /change-items/{id}/restore-removed`（`app.py:1102`，白名单已含这两类，`:1119`）。

前端先读墓碑再判，后端在自己的事务里再判一遍、**后端那道是准的**（协作栏 `design.md §4.2.4` 末段）。墓碑读回来的路已经有：`getTombstone`（`writes.ts:1766`）、面板的预读 effect（`ChangeListPanel.tsx:1383`）、`assessUndo` 的 `tombstone` 第三参（`changeList.ts:3392`）——**都不用改**，只要 `parseApplication` 认得 `chapterRemove` / `beatRemove` 这两个带 `tombstoneId` 的形状。

前端判据照 `design.md §6.1.6`「复原前提」（章 7 条、节拍 4 条）。

**这一族要补的两处**（`design.md §6.1.6` 末尾点名，今天还没做）：

1. `isRestoreRemovedResponse`（`writes.ts:1789`）今天只验六组，要连 `chapters` / `beats` / `textRefs` 一起验——后端已经在回了（`response_models.py:423`）。
2. `applyRestored`（`session.tsx:3803`）要多三段落点：章插回它的组（按 `position`，组内重编）、节拍插回它的章（同理）、引用挂回 `nodeId` 那个计划节点的 refs（按 `position`，**不重编**）。

### 5.4 交给后端复原结构（4 类拆 / 合）

`chapter.split`、`chapter.merge`、`beat.split`、`beat.merge` → `POST /change-items/{id}/restore-structure`（`design.md §6.1.5`）。前端拿本地现状和 `application.after` 逐字比一遍决定亮不亮按钮，准的是后端那一道。**后端还没合进本分支**（1.3），这一族排在 S7 / S8。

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

放 `frontend/src/changeList.test.ts`（判定与记录）和 `frontend/src/agent/change-apply.test.tsx`（采纳 / 撤回走的通路）。名字固定：

- **`test_<kind>_adopt_calls_the_right_write_with_exact_body`**：采纳一条，断言**走的是哪个写入口**、**请求体逐字段等于 payload 算出来的那些**（尤其 id == `payload` 里那个，不是新铸的）。
- **`test_<kind>_undo_says_modified_when_touched`**：采纳之后把那一处改一个字，`assessUndo` 必须回 `modified`，卡上是「已经修改，无法撤回」且**没有按钮**。

再加三条通用的：

- **`test_all_fifteen_kinds_leave_unrecognised`**：15 个 kind 逐个过 `assess`，**一个都不许**是 `{outcome:"unrecognised"}`。这一条是「表少了一行」的唯一守卫（今天这件事没人守，见 1.2）。
- **`test_application_shape_matches_backend_fields_table`**：15 个驼峰 kind 的键集合，逐个对着 `change_set.py:377` 那张 `fields` 表核。（口径：从后端合同读，不在前端抄一份名单——同 `toolNames.test.ts:22` 的做法。）
- **`test_record_shape_never_merges`**：第三族每一个 kind 过 `mergeChange`，必须是 `{skip:"unrecognised"}`；过 `proposedText` 必须是 `null`（不摆「改一改」）。

### 7.2 新造的变异（24 条）

做法照 `implement.md §2.1`：rsync 副本里改一处，锚点恰好命中一次；先跑本步测试，绿了再跑全量；每条记「改哪一处 → 改成什么 → 红在哪条测试」。**判据一律写成「让 X 发生，测试必须红」**。

| # | 步 | 改哪一处 → 改成什么 | 必须红 |
| --- | --- | --- | --- |
| v1-1 | S1 | `CHANGE_KINDS` 里 `chapter.rename` 那一行删掉 | `test_all_fifteen_kinds_leave_unrecognised` |
| v1-2 | S1 | `assessUndo` 的 `chapterRename` 分支里「现名 == `after.title`」换成 `true` | `test_chapter_rename_undo_says_modified_when_touched` |
| v1-3 | S1 | `applicationOf` 的 `chapterRename` 支回 `null` | S1 的「采纳后卡上有撤回」那条 |
| v1-4 | S1 | `WorkText` 新加的 `chapter(id)` 恒回 `undefined` | S1 的「章不在时判 missing」那条 |
| v1-5 | S1 | `parseApplication` 的 `chapterRename` 支去掉 `after.title` 的类型检查 | `test_application_shape_matches_backend_fields_table` |
| v2-1 | S2 | `material.edit` 采纳时把 `payload.after` 补全成两个键 | `test_material_edit_adopt_calls_the_right_write_with_exact_body` |
| v2-2 | S2 | `writing.rule.add` 采纳时不发 `id`（让服务端自己铸） | `test_writing_rule_add_adopt_...`（断言请求体的 `id` == `payload.ruleId`） |
| v2-3 | S2 | `writing.rule.add` 撤回判定里「折空白后相等」换成 `===` 原文比较 | S2 的「守则被作者改了空白仍撤得回」那条 |
| v3-1 | S3 | `chapter.add` 采纳时用新铸的 id 发 `POST /chapters` | `test_chapter_add_adopt_...`（**继承变异 T5-2 第 1 条**） |
| v3-2 | S3 | `chapter.add` 的 `afterId → position` 换算不按卷分组 | S3 的「插在别卷某章后面算不出槽号」那条 |
| v3-3 | S3 | `material.add` 采纳时 `useWhen` 不发 | `test_material_add_adopt_...` 的 useWhen 那一例 |
| v4-1 | S4 | `beat.add` 采纳时 `rangeStart`/`rangeEnd` 不转成 `range` 对象 | `test_beat_add_adopt_...` |
| v4-2 | S4 | `beat.range` 的 drifted 判据里「仍落在本章正文里」那句删掉 | S4 的「正文被删短后改范围判 drifted」那条 |
| v4-3 | S4 | `beat.range` 撤回只比 `rangeStart` | S4 的撤回测试（**继承变异 T5-3**） |
| v5-1 | S5 | `chapter.move` 采纳时 `orderedSiblingIds` 只发挪动的那一章 | `test_chapter_move_adopt_...`（服务端 422 也算红，但断言要落在请求体上） |
| v5-2 | S5 | `assessUndo` 的 `chapterMove` 分支里「目标组现在的顺序 == `after.siblings`」换成 `true` | S5 的 chapterMove 撤回测试（**继承变异 T5-1**） |
| v5-3 | S5 | `beat.move` 撤回只比目标 id | S5 的 beatMove 撤回测试（**继承变异 T5-3**） |
| v6-1 | S6 | `chapter.remove` 采纳时不带 `?tombstone=1` | S6 的「采纳后拿得到墓碑 id」那条 |
| v6-2 | S6 | `isRestoreRemovedResponse` 里 `chapters` 那一组的验型删掉 | S6 的「复原回包缺章就不落地」那条 |
| v6-3 | S6 | `applyRestored` 里引用那一段改成重编 `position` | S6 的「复原后引用位置逐行等于删前」那条 |
| v6-4 | S6 | `chapter.add` / `beat.add` 撤回判定里「没挂节拍 / 引用」那道检查删掉 | S6 的撤回测试（**继承变异 T5-2 第 3 条**） |
| v6-5 | S6 | `chapter.add` 撤回判定里 `text` 的比较删掉 | S6 的 chapterAdd 撤回测试（**继承变异 T5-2 第 2 条**） |
| v7-1 | S7 | 拆章卡改成只画变了的那一章，不画整组 | S7 的「一张卡摆完整前后结构」那条 |
| v8-1 | S8 | 合章撤回前的「现状 == `after`」比对换成 `true` | S8 的合章撤回测试 |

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

| 步 | 做什么 | 做完之后 5174 上会看到什么 |
| --- | --- | --- |
| **S1** | §3 全部共用件（第三种 `shape`、三张表加宽、标签表）+ 注册 `chapter.rename` 一条打通全链 | AI 说「把第三章改名叫《夜巡》」：卡上是「改章名 · 第三章」和「名字：旧 → 新」，能应用；应用后章名变了，卡上「已采纳」+「撤回」；撤回后名字回去 |
| **S2** | `material.edit` + `writing.rule.add`（两条写入口最省事的；守则要新接 `writes.ts` + 会话写法） | 「把巡夜司那张资料的使用提示改成…」「别写回忆杀，记下来」两种提议都能采纳、能撤回 |
| **S3** | `chapter.add` + `material.add`（新增类；`afterId → 槽号` 换算；会话两条新写法） | 「在第五章后面加一章过渡」「新建一张巡夜司规矩的资料卡」能采纳；撤回把它删掉 |
| **S4** | `beat.add` + `beat.range`（会话两条新写法，含单个节拍的范围写法） | 「在这一章开头加一个节拍」「这个节拍的范围往后挪到…」能采纳、能撤回 |
| **S5** | `chapter.move` + `beat.move`（`writes.ts` 两条新接线：`/chapters/{id}/location`、`/chapters/{id}/beats/order`，各带一条账上的注销说明） | 「把第七章挪到卷二最前」「这个节拍往后挪」能采纳；撤回挪回去 |
| **S6** | `chapter.remove` + `beat.remove` + 复原那两处（`isRestoreRemovedResponse` 三组、`applyRestored` 三段落点） | 「这一章可以删了」能采纳；撤回把整章连节拍、引用原样放回去；中间改过就写「已经修改，无法撤回」 |
| **S7** | `chapter.split` + `beat.split`（**等后端合进本分支**） | 「把第五章拆成两章」出卡，一张卡摆完整前后结构，能采纳、能撤回 |
| **S8** | `chapter.merge` + `beat.merge`（**等后端交齐提议工具与撤回**） | 「把这两章合起来」出卡，同上 |

顺序的理由：S1 把机器立起来并用最短的一条（改名：写入口现成、撤回是逆写、只一个字段）验证它；S2–S4 是「写入口在、只缺会话写法」的；S5–S6 是「客户端也要新接」的；S7–S8 挂在后端上。

**回退点**：S1 单独 revert 会把后面全部带走（它是底座），所以 S1 的评审要过得比别的严；S2 起每一步只动自己那几个 kind 的行与写法，可单独 revert。

---

## 9. 待作者定（4 条）

用屏幕上的词问，每条给推荐和理由。

1. **AI 说「这一章可以删了」，作者点「应用」的时候，要不要先弹一下那个「这一章连带会删掉 N 个节拍、N 条对应正文、N 条对话」的确认框？**
   - 推荐：**要弹**，和作者自己在章上点删除一模一样。
   - 理由：那四个数是删章唯一一次说得清后果的地方（`session.tsx` 的 `deleteChapter` 今天就是这么做的）。采纳一条提议少弹一次，等于同一件事两条路后果不一样。
2. **采纳一条「新添一章」之后，光标要不要跳到新建的那一章去？**
   - 推荐：**不跳**。
   - 理由：和作者 2026-09-16 那句「跳过去会把光标从你正在写的地方拉走」同一条。作者可能正在别处写。
3. **节拍的「范围」在卡上怎么写？**
   - 推荐：**「从「夜色沉下来」起」**（用正文头几个字）。
   - 备选：「第 3–7 段」。
   - 理由：作者认得自己写的字，不认得段号；段号还会因为上面加减段落而跟着变。
4. **「把这两章合起来」这种一次动好几章的提议，卡上要不要多写一句「撤回会把这几章拆回原样」？**
   - 推荐：**要写**，就写在「撤回」那颗按钮旁边。
   - 理由：改名、挪章撤回的是一件小事，合章撤回的是一整片结构；不说一句，作者按下去才知道范围有多大。

---

## 10. 未核实的主张

下面几条我**没有读到代码**，是从提交信息、测试名或合同推出来的。开工前要自己核，不许当事实用。

1. **`ai-writing-tools` 上拆章 / 拆节拍的实现细节**。我只读了那条分支上 `propose_chapter_split` / `propose_beat_split` 的函数签名与 `append_item` 那一行（`agent_tools.py:955` / `:975`）、路由清单（`app.py:1310` / `:1318`）和 `_APPLICATION_KINDS` / `APPLICATION_TO_PROPOSAL_KIND` 里有没有它们。`manuscript_structure.py` 的 capture / plan / 写库、`restore-structure` 的实现（`app.py:1163`）**一行没读**。S7 开工前要照 `design.md §6.1.3`–`§6.1.5` 逐条核。
2. **合章 / 合节拍「只有写入口」这个判断**。依据是：那条分支的 `agent.py` 工具注册里没有 `propose_chapter_merge` / `propose_beat_merge`，`_APPLICATION_KINDS`（`:352`）与 `APPLICATION_TO_PROPOSAL_KIND`（`:610`）里没有 `chapterMerge` / `beatMerge`，`append_item` 的分组分支（`:256`）里也没有这两个点号 kind。我**没有**读那两个 merge 路由（`03cea2f`、`7927444`）的实现，也没确认它们是否已有测试。
3. **`chapter.remove` 的 base 与合同不符**（§2.1 第 4 条）。我读到的是 `agent_tools.py:938` 交的 `{chapterId, siblings}`，而 `design.md §6.1.1` 第 4 类 ③ 写的是 `{title, volumeId}`。我**没有**查这是有意改的、还是写漏了；也没查有没有测试钉着现在这一种。要回后端那边确认，别在前端自己兜。
4. **第三种 `shape` 在类型上真的落得下**。`mergeChange`（`:1897`）、`locate` 驱动（`:2560`）、`changeKinds()`（`:1881`）、那道结构族守卫（`changeList.test.ts:2408`）四处我都读了，分岔写的都是 `shape !== "structural"` 或 `shape === "structural"`，所以逻辑上通。但 `ChangeSpot`（`TextSpot | LocatedStructuralSpot`）这个联合、以及 `foldChanges` 里拿 `locate` 回 `null` 那一路，**我没有实际改过类型**，可能还要动一两处签名。S1 第一件事就是把这个探通，不通就回来改 §3.1。
5. **`beat.add` 撤回要查的「有没有引用指着它」**。依据是 `design.md §6.1.1` 第 7 类 ⑦ 那句「`delete_beat` 不动引用（`manuscript.py:418`）」。我读了 `delete_beat` 的位置（`manuscript.py:480`），**没读它的函数体**，所以「删节拍不会连带清掉指向它的引用」这一条是照合同抄的，不是我核过的。
