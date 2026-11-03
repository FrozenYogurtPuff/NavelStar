# 「采纳」搬到后端——设计（be，2026-11-01）

单子 `order-be-adopt-on-backend-design`。作者原话（11-01）：「按理说AI调用工具不需要走前端，你这样太耦合了」。这一步只出设计，不写产品代码。

**结论：**

- **采纳只留一份实现，放在后端。** 卡上「应用」、AI 的 `decide_proposals`、全自动模式的替身，三条路都调后端同一个函数。这个函数依次做六件事：判能不能采纳、打「应用变更前」的点、写书、拼采纳记录、记 `adopted`、回结果，一趟做完。页面只负责两件事：按之前把没存的写入落定，写完以后重读。
- **判定留两份。** 卡上「能不能应用」要跟着作者打字即时变，所以前端那一份必须留着，只读、只管显示。后端那一份是采纳那一刻的权威。两份靠同一份夹具两边各跑一遍来保证一样。仓库里已经有三处这样做的先例：结构类的叠加、正文锚点替换、锁定判定；其中锁定那一份覆盖了 69 类，有 170 条用例。
- **撤回跟着同一批一起搬。** 每一类搬过去，就是采纳、撤回两个方向都到后端。
- **分 6 批，按类搬。**
  - 第 1 批连带搭好入口，搬七类带墓碑的删除。11-01 出事的「删章」在这一批里，它也是真书里 AI 唯一替作者采纳过的一类。
  - 没搬到的类，过渡期照旧走前端。是否已搬由一张两边共读的名单决定。
- **要 CONTROL 定的有 9 处，列在第九节。** 最要紧的是第 3 条：AI 那一路去写「整格覆盖、有防抖」的那几格（正文、章纲、卷纲、节点正文、卡片描述……）时，作者恰好在同一格打字，作者那一份的下一次保存会悄悄盖掉 AI 刚写的。现有的「这一章在你打字时被整章换过」只能把作者的字留在屏幕上，挡不住这一下覆盖。要彻底挡住，得在保存这一层加「底稿校验」。

---

## 0. 现在是怎么走的（核过 CONTROL 给的前提）

### 0.1 卡上「应用」

起点是 `ChangeListPanel.tsx` 的 `adopt`（约 :3111）。按下去之后依次是：

1. **两道闸**：作者在 diff 上改的字还没存上（`unsavedEdits`）、动到的东西锁着（`lockOfItem`），都停下。
2. **打点**：`ensurePoint` 打「应用变更前」那个点，一个变更集只打一个（约 :3061）。认三道凭据：本次挂载打过、这个集里已经有 `adopted`、`sessionStorage` 里记着而且正文指纹对得上。
3. **重判**：`applyNow` 对着最新作品重判（约 :908）。
   - 按下那一刻是 `ready`、这一刻成了 `drifted`：停下。
   - `ambiguous`（同一处有几处一样的字）：只在那一章一个字没变时，照作者指的那一处写。
4. **写**：`applyToWork(writing, echo)` 写进作品（`VariantAWrite.tsx` :4001–4870）。共 81 支（69 类各一支，加撤回才有的那十来支，最后还有一支兜底的删对应正文），全走 `session.*` 的写入链。删除类经 `echo.tombstone` 交回墓碑 id，新增类交回新 id，拆 / 合交回结构。
5. **等落定**：`settleWork()` 等写入链落定。
6. **记账**：`applicationOf(apply, before, after, receipt)` 拼采纳记录（`changeList.ts` :11479，68 支），再 `PATCH /change-items/{id}/status` 记 `adopted` 带上它，然后重读清单。

「一起采纳」见 `adoptTogether`（约 :3635），逐条走同一个 `adopt`，一条不成就停。

### 0.2 AI 的 `decide_proposals`

后端那一侧（`backend/agent.py` :618–751）：

- **拒绝**：当场 `reject_if_pending`。
- **采纳**：`_await_adoption` 每 0.2 秒读一次库，等前端把它变成 `adopted`，或者等前端报「没成」（`ai_decisions.py` 那张内存表），最多 30 秒。

前端那一侧：

1. 从流里认出参数到齐、还没有结果的那一次调用（`aiDecisions.ts` 的 `waitingAdoptions`）。
2. 替 AI 按登记表里**没包的那只手**（`adoptForAi` → `LiveDeckHandle.adopt`）。这一步要求卡画着；卡没画着时，由兜底面板 `LiveDeckHost` 登记。

**11-01 那 11 条删章为什么一章没删**（CONTROL 查的，我沿代码核过）：

1. 替 AI 按的那一下，走进 `applyToWork` 的 `chapterRemove` 分支（:4398）。
2. 采纳时面板给了 `echo.tombstone`，所以走的是带确认框的那一支：`confirmDeleteChapter`，也就是 `window.confirm`。
3. 确认框回了 `false`，`deleteChapter` 跟着回 `false`。
4. `adopt` 那里 `applied === false`，于是 `finish(false)`，不带原因。
5. `adoptTogether` 那里落到通用的一句：`outcome.why ?? "这一步没有写进作品、也没有记成已采纳"`（:3680）。
6. `onEnd` 把这一句报回后端，模型听到的是「没采纳成：这一步没有写进作品、也没有记成已采纳」。

真书里能对上（只数行数，见附录）：`decide_proposals` 一共调过 6 次。11 条采纳全是 `chapter.remove`，结果全是 `not_adopted`；14 条拒绝全成了。

### 0.3 全自动模式的替身

见 `agent/autoMode.ts`。每一轮收尾后问后端 `POST /agent/threads/{id}/auto-step`，拿回替身的拍板，再由前端照着做：采纳走 `adoptForAi`，放弃走 `rejectForAi`，用的是同一只没包的手。**这是第三个调前端采纳的地方**，单子里没提，设计里一起算进去。

### 0.4 后端现在已经有的（每一类都有）

- **写接口**：69 类要写的东西，每一样都有现成的写接口和领域函数。前端写书走的全是它们（第一节表里「前端写」那一列）。
- **锁定判定**：`locks.PROPOSAL_TOUCHES`，69 类各一行，说明「这一条会动到哪几样」。和前端 `lockTouches.ts` 共用一份对拍用例 `contracts/proposal-locks-golden.json`，170 条；新加一类、合同里没有它的用例，测试就红。
- **采纳记录的核对**：`update_status` 里（`change_set.py` :1983–2154）每一类都拿记录和提议逐格比，包括 `_check_*_application` 那几个函数；还核目标在不在、落点成不成立（比如 `validate_plan_node_landing`）。也就是说，后端已经读得懂每一类记录。
- **记录形状的合同**：`contracts/change-applications.json`，68 种记录、带老形状 `legacyFields`，两边各一条测试钉住。
- **撤回删除和拆 / 合，已经由后端判**：`restore-removed`、`restore-structure`，作品被改过就回 409 `already_modified`。

---

## 一、清点（每一类一行）

列的意思：

- **前端判**：`CHANGE_KINDS` 里那一行的判定函数。
- **前端写**：判定交出来的写法分支 `ChangeApply.to`，以及那一支经 `session.*` 最终打的后端接口。
- **采纳记录的键**：除 `kind` 以外的键，照合同。
- **后端另外已有的**：在 0.4 那几样之外还有的。
- **前端行数**：判 / 记 / 撤分别是判定函数本体、`applicationOf` 那一支、`assessUndo` 那一支（落到共用帮手上的，帮手的行数算进去），由脚本现量，用来估「搬过去要写多少」，不是精确的移植量：
  - 判定函数里有一半左右是给卡面摆字的（faces、标签）。后端不要这部分，只要「能不能采纳 + 写什么」。
  - 共用的落点、解析帮手没算进去。
- **真书已采纳**：四本真书加起来、状态是 `adopted` 的行数。
- **批**：见第八节。

表由 `changeList.ts`、合同、真书行数现生成，脚本放在仓库外。69 类与 `CHANGE_KINDS` 一一对上，每一类的判定都只交出一种写法（章纲 / 卷纲各一种）。

| 类 | 前端判 | 前端写（`ChangeApply` → 后端写接口） | 采纳记录（`application`）的键 | 后端另外已有的 | 前端行数 判 / 记 / 撤 | 真书已采纳 | 批 |
|---|---|---|---|---|---|---|---|
| `text.replace` | `assessText` | `chapter` → `PUT /chapters/{id}/text`（经正文队列） | `chapter`：after、before、chapterId、contextAfter、contextBefore | 锚点替换 `change_transform`；段号落点 `agent_tools._land_paragraph_item`（记提议时用） | 42 / 23 / 19 | 1 | 4 |
| `text.insert` | `assessText` | `chapter` → `PUT /chapters/{id}/text`（经正文队列） | `chapter`：after、before、chapterId、contextAfter、contextBefore | 同上 | 42 / 23 / 19 | 0 | 4 |
| `plan.node.body` | `assessNodeBody` | `node` → `PATCH /plan-nodes/{id}` body | `node`：after、before、nodeId | — | 59 / 4 / 6 | 4 | 3 |
| `card.description` | `assessCardDescription` | `card` → `PUT /cards/{kind}/{id}/text` | `card`：after、at、before、cardId、cardKind、hadOwnVersion | — | 40 / 15 / 21 | 10 | 3 |
| `time.point.rename` | `assessTimePointRename` | `timePointEdit` → `PATCH /time-nodes/{id}` | `timePointEdit`：after、before、timeNodeId | 叠加 `structural_change.merge` | 45 / 11 / 10 | 0 | 3 |
| `time.point.move` | `assessTimePointMove` | `timePointMove` → `PUT /time-nodes/{id}/location` | `timePointMove`：after、before、timeNodeId | 叠加 `structural_change.merge` | 43 / 10 / 23 | 0 | 5 |
| `time.point.remove` | `assessTimePointRemove` | `timePointRemove` → `DELETE /time-nodes/{id}?tombstone=1` | `timePointRemove`：targetId、tombstoneId | 墓碑 + `restore-removed`；叠加 `structural_change.merge` | 39 / 1 / 54 | 0 | 1 |
| `card.existence` | `assessCardExistence` | `cardExistence` → 问 `existence-impact`（门）→ `PATCH /cards/{kind}/{id}/existence` | `cardExistence`：after、before、cardId、cardKind | `existence-impact`；叠加 `structural_change.merge` | 72 / 12 / 15 | 1 | 3 |
| `time.point.add` | `assessTimePointAdd` | `timePointAdd` → `POST /time-nodes` + `PATCH` | `timePointAdd`：afterId、description、parentId、timeNodeId、title | 叠加 `structural_change.merge` | 44 / 12 / 21 | 0 | 2 |
| `plan.node.add` | `assessPlanNodeAdd` | `planNodeAdd` → `POST /plan-nodes` + `PATCH` | `planNodeAdd`：afterId、body、lineId、parentId、planNodeId、title | `validate_plan_node_landing`；叠加 `structural_change.merge` | 62 / 10 / 18 | 8 | 2 |
| `plan.node.remove` | `assessPlanNodeRemove` | `planNodeRemove` → `DELETE /plan-nodes/{id}?tombstone=1` | `planNodeRemove`：targetId、tombstoneId | 墓碑 + `restore-removed`；叠加 `structural_change.merge` | 36 / 1 / 29 | 0 | 1 |
| `plan.node.move` | `assessPlanNodeMove` | `planNodeMove` → `POST /plan-nodes/{id}/move` | `planNodeMove`：after、before、planNodeId | `_check_plan_node_move_application`；叠加 `structural_change.merge` | 54 / 17 / 50 | 0 | 5 |
| `relation.add` | `assessRelationAdd` | `relationAdd` → `POST /relations`（+ `PATCH`）+ `PUT …/text` | `relationAdd`：aId、bId、description、directed、relationId、type、value | 叠加 `structural_change.merge` | 75 / 12 / 25 | 0 | 2 |
| `relation.remove` | `assessRelationRemove` | `relationRemove` → `DELETE /relations/{id}?tombstone=1` | `relationRemove`：targetId、tombstoneId | 墓碑 + `restore-removed`；叠加 `structural_change.merge` | 57 / 2 / 20 | 0 | 1 |
| `chapter.rename` | `assessChapterRename` | `chapterRename` → `PATCH /chapters/{id}` title | `chapterRename`：after、before、chapterId | — | 34 / 12 / 14 | 0 | 3 |
| `material.edit` | `assessMaterialEdit` | `materialEdit` → `PATCH /materials/{id}` | `materialEdit`：after、before、materialId | — | 41 / 13 / 17 | 5 | 3 |
| `card.fields` | `assessCardFields` | `cardFields` → `PATCH /concepts/{id}` 或 `/relations/{id}` + 别名 + `PUT …/text`（看改哪几格） | `cardFields`：after、before、cardId、cardKind | — | 51 / 13 / 21 | 0 | 3 |
| `card.remove` | `assessCardRemove` | `conceptRemove` → `DELETE /concepts/{id}?tombstone=1` | `conceptRemove`：targetId、tombstoneId | 墓碑（连带关系卡）+ `restore-removed` | 32 / 8 / 27 | 0 | 1 |
| `card.field_values` | `assessCardFieldValues` | `cardFieldValues` → `PUT /cards/{kind}/{id}/field-values` | `cardFieldValues`：after、at、before、cardId、cardKind、hadOwnValues | — | 53 / 32 / 50 | 0 | 3 |
| `writing.rule.add` | `assessWritingRuleAdd` | `writingRuleAdd` → `POST /writing-rules` | `writingRuleAdd`：ruleId、scope、text | — | 36 / 6 / 15 | 0 | 2 |
| `writing.rule.edit` | `assessWritingRuleEdit` | `writingRuleEdit` → `PATCH /writing-rules/{id}` | `writingRuleEdit`：after、before、ruleId、updatedAt | — | 33 / 6 / 14 | 1 | 3 |
| `writing.rule.remove` | `assessWritingRuleRemove` | `writingRuleRemove` → `DELETE /writing-rules/{id}` | `writingRuleRemove`：createdAt、enabled、ruleId、scope、sourceChangeItemId、text、updatedAt | — | 23 / 14 / 13 | 0 | 5 |
| `work.title` | `assessWorkTitle` | `workTitle` → `PATCH /work` | `workTitle`：after、before | — | 23 / 2 / 3 | 0 | 3 |
| `chapter.add` | `assessChapterAdd` | `chapterAdd` → `POST /chapters` | `chapterAdd`：afterId、chapterId、outline、text、title、volumeId | — | 66 / 13 / 41 | 0 | 2 |
| `material.add` | `assessMaterialAdd` | `materialAdd` → `POST /materials` | `materialAdd`：afterId、body、materialId、title、useWhen | — | 48 / 9 / 24 | 2 | 2 |
| `material.move` | `assessMaterialMove` | `materialMove` → `PUT /materials/order` | `materialMove`：after、before、materialId | — | 22 / 6 / 9 | 0 | 5 |
| `material.remove` | `assessMaterialRemove` | `materialRemove` → `DELETE /materials/{id}` | `materialRemove`：body、materialId、position、title、useWhen | — | 24 / 7 / 13 | 0 | 5 |
| `note.add` | `assessNoteAdd` | `noteAdd` → `POST /notes` | `noteAdd`：body、folderId、noteId | — | 23 / 2 / 80 | 0 | 2 |
| `note.edit` | `assessNoteEdit` | `noteEdit` → `PATCH /notes/{id}` | `noteEdit`：after、before、noteId、updatedAt | — | 19 / 5 / 80 | 0 | 3 |
| `note.move` | `assessNoteMove` | `noteMove` → `PUT /notes/{id}/location` | `noteMove`：after、before、noteId | — | 22 / 5 / 80 | 0 | 5 |
| `note.remove` | `assessNoteRemove` | `noteRemove` → `DELETE /notes/{id}` | `noteRemove`：body、createdAt、folderId、noteId、updatedAt | — | 18 / 13 / 80 | 0 | 5 |
| `note.folder.add` | `assessNoteFolderAdd` | `noteFolderAdd` → `POST /note-folders` | `noteFolderAdd`：folderId、parentId、title | — | 18 / 2 / 80 | 0 | 2 |
| `note.folder.rename` | `assessNoteFolderRename` | `noteFolderRename` → `PATCH /note-folders/{id}` | `noteFolderRename`：after、before、folderId | — | 17 / 5 / 80 | 0 | 3 |
| `note.folder.move` | `assessNoteFolderMove` | `noteFolderMove` → `PUT /note-folders/{id}/location` | `noteFolderMove`：after、before、folderId | — | 22 / 10 / 80 | 0 | 5 |
| `note.folder.remove` | `assessNoteFolderRemove` | `noteFolderRemove` → `DELETE /note-folders/{id}` | `noteFolderRemove`：folderId、parentId、title | — | 22 / 5 / 81 | 0 | 5 |
| `card.add` | `assessCardAdd` | `cardAdd` → `POST /concepts`（+ `PATCH …/existence`） | `cardAdd`：afterId、cardId、cardKind、cardType、description、existsFrom、existsUntil、title | — | 98 / 15 / 39 | 21 | 2 |
| `beat.add` | `assessBeatAdd` | `beatAdd` → `POST /chapters/{id}/beats` | `beatAdd`：afterId、beatId、chapterId、color、rangeEnd、rangeStart、tailFollowing、title | — | 84 / 14 / 39 | 14 | 2 |
| `beat.range` | `assessBeatRange` | `beatRange` → `PATCH /beats/{id}` range | `beatRange`：after、beatId、before | — | 56 / 15 / 32 | 0 | 5 |
| `time.folder.add` | `assessTimeFolderAdd` | `timeFolderAdd` → `POST /time-nodes` + `PATCH` | `timeFolderAdd`：afterId、description、folderId、parentId、title | — | 29 / 9 / 10 | 0 | 2 |
| `time.folder.dissolve` | `assessTimeFolderDissolve` | `timeFolderDissolve` → `POST /time-nodes/{id}/dissolve` | `timeFolderDissolve`：childIds、description、folderId、parentId、position、title | — | 31 / 15 / 16 | 0 | 5 |
| `beat.fields` | `assessBeatFields` | `beatFields` → `PATCH /beats/{id}` | `beatFields`：after、beatId、before | — | 26 / 7 / 8 | 0 | 3 |
| `chapter.move` | `assessChapterMove` | `chapterMove` → `PUT /chapters/{id}/location`（前端现拼整组先后） | `chapterMove`：after、before、chapterId | — | 40 / 23 / 38 | 0 | 5 |
| `beat.move` | `assessBeatMove` | `beatMove` → `PUT /chapters/{id}/beats/order`（前端现拼） | `beatMove`：after、beatId、before、chapterId | — | 49 / 27 / 26 | 0 | 5 |
| `chapter.remove` | `assessChapterRemove` | `chapterRemove` → 问 `delete-impact` → 确认框 → `DELETE /chapters/{id}?tombstone=1` | `chapterRemove`：targetId、tombstoneId | `delete-impact`；墓碑 + `restore-removed` | 22 / 1 / 62 | 0 | 1 |
| `beat.remove` | `assessBeatRemove` | `beatRemove` → `DELETE /beats/{id}?tombstone=1` | `beatRemove`：targetId、tombstoneId | 墓碑 + `restore-removed` | 20 / 1 / 30 | 0 | 1 |
| `chapter.split` | `assessChapterSplit` | `chapterSplit` → `POST /chapters/{id}/split`（冻住几章） | `chapterSplit`：after、before、chapterId、newChapterId、newTitle、offset | 后端现算现拼（回包 structure）+ `restore-structure` | 49 / 13 / 6 | 0 | 6 |
| `beat.split` | `assessBeatSplit` | `beatSplit` → `POST /beats/{id}/split` | `beatSplit`：after、beatId、before、newBeatId、newTitle、offset | 同上 | 45 / 14 / 17 | 0 | 6 |
| `chapter.merge` | `assessChapterMerge` | `chapterMerge` → `POST /chapters/merge`（冻住几章） | `chapterMerge`：after、before、chapterIds、keepChapterId | 同上 | 53 / 11 / 10 | 0 | 6 |
| `beat.merge` | `assessBeatMerge` | `beatMerge` → `POST /beats/merge` | `beatMerge`：after、beatIds、before、keepBeatId | 同上 | 45 / 15 / 15 | 0 | 6 |
| `chapter.outline` | `assessOutline` | `chapterOutline` → `PUT /chapters/{id}/outline`（300 ms 合并器） | `chapterOutline`：after、before、chapterId | — | 24 / 5 / 6 | 10 | 3 |
| `volume.outline` | `assessOutline` | `volumeOutline` → `PUT /volumes/{id}/outline`（合并器） | `volumeOutline`：after、before、volumeId | — | 24 / 6 / 6 | 7 | 3 |
| `story_line.add` | `assessStoryLineAdd` | `storyLineAdd` → `POST /story-lines` | `storyLineAdd`：afterId、color、lineId、title | — | 52 / 2 / 18 | 5 | 2 |
| `story_line.rename` | `assessStoryLineRename` | `storyLineRename` → `PATCH /story-lines/{id}` | `storyLineRename`：after、before、lineId | — | 18 / 5 / 6 | 0 | 3 |
| `story_line.move` | `assessStoryLineMove` | `storyLineMove` → `PUT /story-lines/order`（前端现拼） | `storyLineMove`：after、before、lineId | — | 18 / 7 / 9 | 0 | 5 |
| `story_line.remove` | `assessStoryLineRemove` | `storyLineRemove` → `DELETE /story-lines/{id}` | `storyLineRemove`：color、description、fields、lineId、position、title | `delete-impact` | 19 / 16 / 15 | 0 | 5 |
| `story_line.settings` | `assessStoryLineSettings` | `storyLineSettings` → `PATCH /story-lines/{id}`（可带 dropValues） | `storyLineSettings`：after、before、droppedValues、lineId | `fields-impact`（算清掉哪些值） | 64 / 25 / 46 | 0 | 5 |
| `card_category.add` | `assessCardCategoryAdd` | `cardCategoryAdd` → `POST /card-categories`（带整份先后） | `cardCategoryAdd`：afterId、cardKind、categoryId、name | — | 55 / 2 / 19 | 0 | 2 |
| `card_category.rename` | `assessCardCategoryRename` | `cardCategoryRename` → `PATCH /card-categories/{id}` | `cardCategoryRename`：after、before、categoryId | — | 32 / 5 / 9 | 0 | 3 |
| `card_category.move` | `assessCardCategoryMove` | `cardCategoryMove` → `PUT /card-categories/order`（前端现拼） | `cardCategoryMove`：after、before、categoryId | — | 27 / 9 / 12 | 0 | 5 |
| `card_category.remove` | `assessCardCategoryRemove` | `cardCategoryRemove` → `DELETE /card-categories/{id}` | `cardCategoryRemove`：cardKind、categoryId、description、fields、name、position、template | — | 37 / 14 / 19 | 0 | 5 |
| `card_category.settings` | `assessCardCategorySettings` | `cardCategorySettings` → `PATCH /card-categories/{id}`（可带 dropValues） | `cardCategorySettings`：after、before、categoryId、droppedValues | `fields-impact` | 52 / 31 / 58 | 0 | 5 |
| `volume.add` | `assessVolumeAdd` | `volumeAdd` → `POST /volumes`（+ 卷纲） | `volumeAdd`：afterId、outline、title、volumeId | — | 35 / 8 / 11 | 1 | 2 |
| `volume.rename` | `assessVolumeRename` | `volumeRename` → `PATCH /volumes/{id}` | `volumeRename`：after、before、volumeId | — | 23 / 10 / 6 | 1 | 3 |
| `volume.move` | `assessVolumeMove` | `volumeMove` → `PUT /volumes/order`（前端现拼） | `volumeMove`：after、before、volumeId | — | 25 / 7 / 9 | 0 | 5 |
| `volume.remove` | `assessVolumeRemove` | `volumeRemove` → `DELETE /volumes/{id}` | `volumeRemove`：outline、position、title、volumeId | — | 26 / 11 / 14 | 0 | 5 |
| `plan.node.ref.add` | `assessPlanNodeRefAdd` | `planNodeRefAdd` → `POST /plan-nodes/{id}/text-refs` | `planNodeRefAdd`：fromBeatId、fromChapterId、nodeId、refId、timePointId、toBeatId、toChapterId | — | 32 / 2 / 6 | 0 | 2 |
| `plan.node.ref.update` | `assessPlanNodeRefUpdate` | `planNodeRefUpdate` → `PATCH /text-refs/{id}` | `planNodeRefUpdate`：after、before、nodeId、refId | — | 50 / 11 / 12 | 0 | 3 |
| `plan.node.ref.remove` | `assessPlanNodeRefRemove` | `planNodeRefRemove` → `DELETE /text-refs/{id}?tombstone=1` | `planNodeRefRemove`：targetId、tombstoneId | 墓碑 + `restore-removed` | 39 / 8 / 22 | 0 | 1 |
| `plan.node.fields` | `assessPlanNodeFields` | `planNodeFields` → `PATCH /plan-nodes/{id}`（标题 / 时间 / 字段值） | `planNodeFields`：after、before、planNodeId | — | 77 / 29 / 36 | 8 | 3 |

**汇总**（按批）：

| 批 | 类数 | 判 | 记 | 撤 | 真书已采纳 |
|---|---|---|---|---|---|
| 1 带墓碑的删除 | 7 | 245 | 22 | 244 | 0（AI 采纳过的 11 条全在这里） |
| 2 新增 | 15 | 757 | 118 | 446 | 51 |
| 3 整格改字 | 20 | 761 | 208 | 420 | 47 |
| 4 正文 | 2 | 84 | 46 | 38 | 1 |
| 5 挪动 / 设置 / 不带墓碑的删除 | 21 | 694 | 287 | 723 | 0 |
| 6 拆 / 合 | 4 | 192 | 53 | 48 | 0 |
| 合计 | 69 | 2,733 | 734 | 约 1,350 | 99 |

笔记那八类的撤回共用一个约 80 行的 `undoNote`，「撤」的合计只算一次；表里逐行都把它算上了。

### 搬过去要写什么（不分类的那一部分）

后端每一类要补的是四样，判定里给卡面摆字的那一半不搬：

1. **判**：只交出 `outcome` + 写什么（`ChangeApply` 的 JSON，同前端那一份）。
2. **写**：照 `ChangeApply` 调领域函数。前端现在做的那几样「接线层」换算也搬过来：
   - `afterId` 换槽号：`slotFor` / `chapterSlotFor` / `positionAfterByPosition`；
   - 现拼整组先后：`chapterOrderFor` / `beatOrderFor` / `orderAfter` / `categoryOrderWith`。
3. **记**：拼采纳记录。可以在同一处拿写之前和写之后的那一份，比前端现在「等落定以后再取 `undoWork`」更准。
4. **撤**：见第七节。

**前端现在分几笔写的那几类**（大约 12 类），后端要合成一个事务：

- 新建时刻 / 分组 = 建 + 改名字和说明；
- 新建节点 = 建 + 改标题和正文；
- 新建关系 = 建 + 改分类、线上的字、方向 + 写描述；
- 新建设定卡 = 建 + 在场区间；
- 新建卷 = 建 + 卷纲；
- 改设定卡几格、改节点几格、改线 / 分类设置 = 几个写法各写一格。

领域函数现在各开各的事务（`storage._write_package`），要拆出收 `conn` 的内层，外面那层留给 HTTP 路由。这一项要单算工作量，不在上面的行数里。

---

## 二、判定只留一份——怎么选

卡上的「应用 / 原文已变 / 找不到 / 有好几处」要跟着作者打字即时变，判的对象是**带着没存草稿的那一份作品**（`workTextOf(planWork, drafts)`），所以前端非判不可。可只要前端还判，判定就有两份。下面三条路：

| 做法 | 行不行 |
|---|---|
| **A. 前端留只读判定、后端是采纳那一刻的权威，两份靠共用夹具对拍** | **推荐。** 这个仓库已经这样做过三处：`structural_change.py` ↔ `mergeChange`（`structural-change-cases.json`），`change_transform.py` ↔ `transform`（`change-transform-cases.json`），`locks.py` ↔ `lockTouches.ts`（69 类、170 条）。 |
| B. 只有后端判，卡上每次去问 | 不行。作者每敲一个字都要往返一次；而且后端看不到没存的草稿，判的不是作者眼前那一份。 |
| C. 后端嵌一个 JS 引擎，跑前端那一份判定（QuickJS 之类） | 字面上只有一份，但代价不小：便携版三个平台要多带一个原生依赖；`changeList.ts` 有 14k 行，牵着 `model.ts` 等一串，要打包成不碰 DOM 的纯函数；出错要跨语言查。写书那一层照样是 Python。**现在不推荐**，留作「两份老是对不上」时的退路。 |

### 2.1 两份怎么保证一样（A 的做法）

- **合同文件** `contracts/adopt-cases.json`：
  - `kinds`：69 类，必须等于前端 `changeKinds()`，也等于后端登记表的键。
  - `cases`：每一条是 `{name, work, item, expect}`：
    - `work` 是 `GET /work` 的形状，也就是后端 `load_work` 那一份；前端用 `workTextOf(work, {})` 转。
    - `item` 是 `ChangeItemView`。
    - `expect` 是 `{outcome, apply}`。**只比这两样**，卡面上摆的字（`detail` / faces）不进合同，只在前端。
  - `records`：每一条是 `{apply, before, after, receipt, expect: application}`，钉住两边拼出来的采纳记录**逐字一样**（第七节靠它）。
  - `undo`：每一条是 `{item, now, tombstone, expect: {outcome, apply}}`。
- **前端测试**：`assess(item, workTextOf(work, {}))`、`applicationOf(...)`、`assessUndo(...)` 逐条比。
  - 撤回那一部分要先把 `VariantAWrite.tsx` :3642 内联的 `undoWork` 构造抽成纯函数 `undoWorkOf(work)`。这是前端唯一一处要先挪的东西。
- **后端测试**：`adopt_judge.judge(item, work)`、`adopt_record.application_of(...)`、`adopt_undo.assess(...)` 逐条比同一份。
- **覆盖**：两边各一条测试——
  - 登记表里每一类至少一条 `ready`、一条采纳不了的（`missing` / `drifted` / `ambiguous` / `unrecognised` 之一）；
  - 判定函数里写着的每一种 `outcome` 在合同里都有一条：靠评审对着函数体点，刀来证明（见第八节）。
- **期望值从哪来**：
  1. 第一次由一个生成脚本，拿**现在的前端判定**跑一组手搭场景，冻成合同。今天的真相是前端那一份。
  2. 后端的移植要逐条对上。
  3. 之后改行为，是两边一起改、一起改合同。
- **刀**：
  - 只动后端某一类判定的一支 → 后端合同测试红、前端不红；
  - 只动前端 → 前端红、后端不红；
  - 删掉某一类的用例 → 覆盖测试红。
  - 两把单边的刀必须红在不同测试上，同「自证的合同测试」那条规矩。

### 2.2 两份对不上时听谁的

听后端。卡上按「应用」时，把**作者看到的那个结论**一起交上去（`seen`），后端照它重判，取代前端现在的 `applyNow`。规则和 `applyNow` 一字不差：

| 后端此刻判成 | 按下去那一刻（`seen`） | 后端怎么做 |
|---|---|---|
| `ready` | 任意 | 写 |
| `drifted`（有写法的那种） | `drifted` | 写：作者对着「原文已变」按的「仍然应用」 |
| `drifted` | `ready` | 不写，回「按下「应用」之后这一处又被改过了……看一眼再应用」（`STALE_SENTENCE`） |
| `ambiguous` | `ambiguous`，带 `occurrence`（第几处）和 `textHash`（那一章正文的指纹），而且指纹没变 | 照作者指的那一处写 |
| 其余 | — | 不写，回为什么 |

后端回包里带后端的结论，卡照它说。前端判成能采纳、后端判成不能，作者看到的是后端那一句；反过来（前端没给「应用」），作者按不到，不会出事。

**AI 和替身那一路没有 `seen`**，只有后端此刻的判定：

| 后端此刻判成 | 后端怎么做 |
|---|---|
| `ready` | 写 |
| `drifted` | **不写**，回 `needs_author`「作者在提议之后改过这一处，要作者自己看过点「仍然应用」」（`adopt.NEEDS_AUTHOR`），条目照旧待处理；`decide_proposals` 原样回给模型，让它告诉作者 |
| `ambiguous` | 不写，回「同一处有几处一样的字，要作者在卡上选」 |
| 其余 | 不写，回为什么 |

作者 11-03 定 D-1：AI 和替身替作者采纳时，「原文已变」的一律不写，回给作者。~~`ready`、`drifted` 都写（**同现在**：替 AI 按的那只手对 `drifted` 也照写，`deckFacts` 约 :1993）。回给模型的那一句带上「原文已变，照现在的原文写了」。~~
名单外的类走前端那只手：它对着「原文已变」也不按「仍然应用」，报「没成」时带 `code: needs_author`（`contracts/no-overwrite.json` 的 `miss`），后端回给模型的是同一句。替身的待处理清单给每一条一格 `drifted`（后端判得了的照实给，判不了的 `null`）。

---

## 三、后端那一个入口

### 3.1 形状

一个函数：

```
adopt_items(package, thread_id, item_ids, *, by: "author" | "ai" | "auto", seen=None, batch=None) -> AdoptOutcome
```

| 谁调 | 怎么调 |
|---|---|
| 卡上按钮 | 新路由 `POST /change-items/adopt`，请求体 `{itemIds, seen, batch}` |
| `decide_proposals` | 工具里直接调 |
| `auto-step` | 端点里直接调 |

回的东西：

```
{"results": [{"itemId", "outcome": "adopted" | "refused", "why"?, "item"?}], "stoppedAt": 第几条 | null, "revision", "historyVersionId"?}
```

几个参数和字段：

- `itemIds` 按给的先后逐条做。一条不成就停，前面写成的不回滚，同 `adoptTogether` 现在的样子。
- `batch` 只用来给「应用变更前」那个点起名字（「……等 3 条」）。

### 3.2 一条采纳做哪几步

整段拿一把**按书的采纳锁**（进程内 `threading.Lock`，同 `collab.running_rounds` 那一套）。卡上按钮、AI 工具、替身三条路可能同时到，锁住以后一条一条来。

1. **读条目**：
   - 不在：不写，「这一条提议不见了」。
   - 已经不是 `pending`：不写，「已经有结论了（已采纳 / 已拒绝 / …）」，同 `decide_proposals` 现在那一句。
2. **锁定**：`thread_item_lock_message`（`agent_tools.py` :1003，现在 `decide_proposals` 就在用）。锁着就不写、照那一句说。
3. **判**：`judge(item, load_work(package))` + 第二节那张表。
4. **打点**：见 5.1。判过了才打，判不过的一个点都不多打。
5. **写**：照判出来的写法调领域函数。
   - 一类几笔的，尽量在一个作品库事务里（第一节末尾）。
   - 带墓碑的那几类传 `tombstone=True`，拿回墓碑 id。
6. **记**：
   - 在同一处拼采纳记录。
   - 用现有的 `update_status(…, "adopted", application)` 记：它那一大段逐类核对照旧跑一遍，当作自检——核不过就是后端自己拼错了，按 bug 抛、写进日志，不翻成作者看的话。
   - 状态改成「只认 `pending`」的带条件写，同 `reject_if_pending`。

### 3.3 和 HTTP 写入一样要过的几道闸

卡上那一路是 HTTP 请求，中间件照常管；工具和替身那一路在进程里直接写，要自己调同几道：

- 当天第一次改动前那个点：中间件 `history_write_guard` → `ensure_session_snapshot`。
- 数据迁移正在做（`migration_busy`）、作品已经被切换（`package_switched`）时不写。
- 全局只读锁定：**第 2 步那个判定不认它**。`thread_item_lock_message` 落到 `item_lock_message`，只看一条条锁；整本只读是记提议时 `locks.check_proposal` 那一道认的。`decide_proposals` 现在靠只读那一轮根本不给这个工具挡着，卡上那一路靠前端挡着。后端入口要另查一次，不能只靠前端。

### 3.4 两个库不在一个事务里

- 作品在 `work.sqlite3`，清单和墓碑在 `collab.sqlite3`。WAL 下 ATTACH 起来的多库事务只对每个库各自原子，跨库不原子，所以没法一个事务做完。
- 顺序是**先写作品、再记账**，同现在。中间失败就是「作品改了、清单上还是待处理」，和前端现在的 `STRANDED` / `unrecorded` 同一类。差别在于这里同进程、中间没有网络往返，窗口小得多。
- 失败照实回那一句，不做补偿。补偿等于再写一次书，更容易出错。

---

## 四、页面怎么知道书被改了

前提：页面上那几笔**还没发出去的写入**（正文队列、章纲 / 卷纲 300 ms 合并器、卡片写入……）要先落定，后端再写；后端写完，页面把新的那一份接进来，而且不能吞掉作者后来打的字。

### 4.1 卡上按钮那一路

1. **落定**：`settleWrites()` 落定了才发。落定是 `false`（有改动没存上）就不发，卡上说「刚才的改动还没存进包里，存好再应用」。同发一句话之前那一道（`VariantAWrite.tsx` :2964 的 `onFlushWrites`）。
2. **冻住这一条碰到的那几章**：正文、章纲、节拍。用拆 / 合现在那一套 `freezeChapters`（`session.tsx` :7812 起），按下到落地之间这几章打不进字，所以不会出现「往返途中作者又打了字」。
   - 碰到哪几章由一张小表给：正文两类、章纲、节拍几类、拆 / 合是 `target` 里那一章或那几章；别的类不碰正文。
   - 这张表前端要留，它说的是「哪一格有防抖、会被整格覆盖」，和判定是两回事。
3. **发**：`POST /change-items/adopt`。
4. **接**：新加 `session.landRemoteWork(items)`。拿 `GET /work` 读整本，然后：
   - 每个写入槽的「已确认值」换成读回来的那一份；
   - 这一条碰到的那几格清掉覆盖层（草稿、章纲覆盖、钉的覆盖），**作者往返途中又改过的那几格除外**，用 `landChapterRows` 那一套编辑计数比；
   - 不碰作者没碰过的别的格。
   - 它是 `reloadWork`（:8392）的一个变体：`reloadWork` 是还原和导入用的，会把草稿整份丢掉，这里不能丢。
5. **解冻**，重读清单，叫一声 `onDecision`。

### 4.2 AI 那一路

1. **起点是同步的**：发这一句话之前，页面已经等写入落定了（`onFlushWrites` → `settleWrites`，没存上就不发），所以这一轮开始时书和页面是同一份。
2. **后端写**：`decide_proposals` 在工具里直接 `adopt_items(by="ai")`，不再等前端、不再 30 秒、不再需要 `forwardedProps.canDecide`。
3. **页面怎么知道**：
   - 前端在现有的工具结果订阅里，认出 `decide_proposals` 的结果里有 `outcome: "adopted"`，就 `landRemoteWork(那几条)`；
   - 清单那一边照旧靠 `activity` 跟着工具结果重读。
   - **不用新的事件类型**：结果里本来就有每一条的 `item_id` 和 `outcome`；哪几格要清覆盖层，用 4.1 第 2 步那张小表从条目算。
   - 要更准（比如以后 AI 一次改很多），再加一个 AG-UI 自定义事件 `navelstar.work_changed`（先例是 `navelstar.round_live`）。现在不加。
4. **作者恰好在那一格打字**：这一轮开始以后作者又在同一章打了字，分两种情形：
   - **字已经存进去了**：后端写的时候读到的就是含作者新字的那一份，照锚点 / 段号落点写进去。正文判定本来就是对着当前正文找落点，所以没事。
   - **字还在页面上没发出去**（防抖窗口里、或者那一次保存正好在路上）：正文保存（`saveChapterText`）是**整章覆盖、不带底稿**，作者那一份的下一次保存会把 AI 刚写进去的整章盖掉。这时清单上照样是「已采纳」，可书里没有——清单在撒谎。
5. **现有的「这一章在你打字时被整章换过」那一套，能用一半**：
   - **能用的**：`landChapterRows` 处理「整章被服务端换掉以后，怎么把回包那一份落到本地」——草稿、章纲覆盖、钉的覆盖三层，加上写入链里那一格已存值的修正（`amend`）。这一套直接用。
   - **不够的**：它在「作者往返途中打过字」时，选的是把作者那一份留在屏幕上，抬头说一句，**再打字就把屏幕上这一份存进去**。拆 / 合靠冻结，让这一支走不到（`session.tsx` :7816 那段写着为什么）；AI 那一路没法事先冻结（这正是解耦要的），这一支走得到，走到了就是上面那种覆盖。
6. **要彻底挡住，得在保存那一层加「底稿校验」**：
   - 整格覆盖、有防抖的那几笔保存（正文、章纲 / 卷纲、节点正文、卡片描述，以及笔记 / 资料 / 守则正文这类整格 PATCH）带上**这一笔是从哪一份改来的**，也就是写入链里那一格已确认值的指纹。后端存的已经不是那一份，就回 409 `base_changed`、一个字不写。
   - 前端收到 409：重读那一格，屏幕上留作者那一份，抬头说「AI 刚照你的话改了这一章，你打的字还没存进去」，**不自动再存**，作者看过再决定。
   - 以后可以做三方合并（作者改的那几段和 AI 改的那几段不重叠时自动合上），不在这一单。
   - 这是要 CONTROL 定的第 3 条。不做也有一条退路：过渡期这几类（第 3、4 批）的 AI 采纳继续走前端那条老路，按钮那一路照样搬（它靠冻结就够了）。
7. **整组先后 / 整章范围那几笔**（`PUT …/order`、`PUT /chapters/{id}/beat-ranges`）在 AI 那一路也可能撞上：后端刚新加的那一行，不在前端那一份整组里。我预计多半是后端核「每一行恰好一次」当场 422，而不是悄悄盖掉，但**没逐个核**。列进第 1 批的清单：逐个写探针确认，悄悄盖掉的那几种归到底稿校验那一单。

### 4.3 全自动模式的替身

`auto-step` 端点在回包之前就在后端把拍板做了：采纳走 `adopt_items(by="auto")`，放弃走 `reject_if_pending`；回包里带每一条的结局。前端照 4.2 第 3 步接，`adoptForAi` / `rejectForAi` 最后整个删掉。替身跑的时候作者不能干预（「运行期间用户不能干预」，作者 10-21），所以 4.2 第 4 步那种打字冲突在这一路几乎没有。

---

## 五、几处现有行为搬过去以后的样子

### 5.1 「应用变更前」那个历史点

规矩不变：一个变更集只打一个，名字照这一趟要应用的那几条拼。

后端认「打过了」改成两道：

1. 这个变更集里已经有 `adopted`。同现在第二道凭据，`superseded` 照旧不算。
2. `collab.sqlite3` 里记一张小表 `adopt_point(set_id, version_id, revision)`：给这个集打过点，**而且作品的 revision 从那以后没变过**，就沿用那一个。

前端那三道凭据（本次挂载、清单状态、`sessionStorage` + 正文指纹）整个不要了。

后端是先判、判过了才打点（3.2），所以「点打了、这个集里却还没有 `adopted`」只剩一种情形：打完点、写那一步失败了，作者再点一次。第 1 道管平常（一个集里第二条起都沿用）；第 2 道只管这一种。在这一种情形里，和现在比：

- **更严**：revision 是整本书的，任何一笔写都会动它；现在的指纹只盖章正文和节点正文，作者只改了卡片描述就判成「没变」、沿用旧点（`ensurePoint` 头上自己写着的残余）。
- **代价**：两次之间作者改了一处不相干的地方，也会另打一个点。方向是「宁可多存一份」，同现在那一段的兜底原则。这是要定的第 4 条。
- **补上一个洞**：登场区间那道门、删章确认框挪到调后端之前（5.4），作者在框上按取消就根本没发请求，不会多出一个空打的 `before-apply` 点。现在 `ensurePoint` 头上写着这个洞：点先打、门后问。

`ensurePoint` / `pointOnce` / `pointMemory.ts` 在采纳那一侧不再用；撤回那一侧跟着第七节一起搬。

### 5.2 墓碑

- 后端删的时候传 `tombstone=True`，拿回墓碑 id，拼进记录 `{kind, targetId, tombstoneId}`。
- 墓碑照现在那样存进 `collab.sqlite3`，在作品那一笔提交之后存（`manuscript.delete_chapter` 现在就是这个顺序）。
- 撤回照旧 `restore-removed`，见第七节。前端 `ApplyEcho.tombstone` 那条回传就不要了。

### 5.3 同一处多条一起采纳（「一起采纳」、多选 ✓、✓✓）

- 后端那一圈：
  - 逐条判，判的都是**上一条写完以后**的那一份书；
  - `drifted` 照走，理由同 `adoptTogether` 头上那段：A1 采纳了，A2 必然读成 `drifted`；
  - 一条不成就停，交回已经写成的几条和停在哪一条、为什么。形状同现在的 `TogetherEnd`。
- **前端仍旧一条一条调**：每次传一条，`batch` 传这一趟剩下的那几条，用来给点起名。理由：
  - 胶囊下面「正在应用 3 / 7」要逐条报（`onStep`）；
  - 历史点按 5.1 只打一次。
- 整本重读放在这一趟走完之后读一次，不是每一条读一次：
  - 后端判下一条不需要页面上的新作品；
  - 最大那本真书的作品库约 8 MB，读 7 次没必要。
- 「`GET /work` 一次多久」放进第 1 批的判据去量。

### 5.4 确认框

**AI 和替身那一路：不弹。** 作者那句话就是确认，删错了能撤回，「应用变更前」那个点也在。回给模型的那一句带上后果，模型能照实转述，例如「删掉了「第 3 章」（连带 2 个节拍、1 段对应正文；能撤回）」。数字由后端在删之前现算，同 `delete-impact`。

**作者自己点「应用」：推荐照旧弹两道，挪到调后端之前，由前端问。**

- 删章影响框（`confirmDeleteChapter`）：删章那张卡上**不摆**连带删掉多少。`assessChapterRemove` 头上写着三条理由：四个数里有一个前端数不出来；卡挂得久、数会变；那个框是删章唯一说清后果的地方。按钮这一路要是不弹，作者一次点击就删掉一整章，事先一个数都没看到。
- 收窄登场区间那道门（`existenceGate`）：理由同上，卡上不说有几份版本会落到区间外。
- 两道框都在前端问，问完才发 `POST /change-items/adopt`。取消就什么都不发：不打点、不写、不记。
- **可选**：「一起采纳 / 多选」里有几条删章时，合成一个框说总数，不连弹 N 个。不改也行，现在就是逐个弹。

### 5.5 live 那几处

- **卡上、胶囊上按的那一路**：
  - 面板还是那个面板，`adopt` 只是把「写 + 等落定 + 记账」换成一次请求加一次落地。
  - `adopting` 的转圈、`noteLiveSettling`（落定那一拍「定位不住」不认）、`afterDecision`（胶囊 ✓ 之后光标跳下一条）都不动。
- **AI 和替身那一路**：
  - 不经过任何面板，所以没有转圈。
  - 那一条在胶囊、卡上原位换成「已应用」，靠清单重读。
  - 光标不跳，同 10-11 定的「作者没按，不拽他」。
  - 兜底面板 `LiveDeckHost` 现在在「有 AI 的采纳还没走完」时也挂（`Session.aiAdopting`，`session.tsx` :551），为的是替 AI 按的那只手有地方登记。这个条件可以删。
- **AI 采纳的同时作者在按同一条**：后端那把采纳锁加「只认 `pending`」的带条件写，后到的那一条拿到「已经有结论了」，卡上照说。

### 5.6 `decide_proposals` 搬完以后

- 采纳：直接 `adopt_items(by="ai")`，`outcome` 是 `adopted` 或 `not_adopted`，`message` 是后端判定那一句为什么，不再是「作者那边没有执行」。
- 采纳成了照旧换 `deps.work`（「可以，接着这个写」）。
- 拒绝：不变。
- 以下这些整个删掉：`ADOPT_WAIT_SECONDS`、`_await_adoption`、`ai_decisions.py`、`POST /agent/threads/{id}/decisions/{call}`、`forwardedProps.canDecide`、前端 `aiDecisions.ts` 的采纳那一半、会话里替 AI 按的那条队。
- 工具说明里「采纳要等作者那边真写进作品才算数」那一句跟着改。

---

## 六、页面上要新加 / 要改的（前端那一单的范围，fe 做）

1. `session.landRemoteWork(items)`（4.1 第 4 步）。
2. 冻结从拆 / 合推广到「这一条碰到的那几章」（4.1 第 2 步）。
3. `ChangeListPanel` 的 `adopt` 对已搬的类改成调 `POST /change-items/adopt`，带上 `seen`。没搬的类照旧。
4. 确认框挪到调用之前（5.4）。
5. 工具结果里认出 `decide_proposals` 采纳成了就落地（4.2 第 3 步）；替身的回包同样处理。
6. 合同测试：`undoWorkOf` 抽成纯函数；三份合同的前端测试。
7. 各批里删掉已搬那几类的 `applyToWork` 分支和 `applicationOf` 分支（撤回那几支跟着第七节删）。

---

## 七、撤回

**推荐一起搬，每一批连撤回一起。** 撤回也写书，留在前端就是同一件事两份写法：写回那一步和采纳那一步是同一组领域函数，分在两层迟早写得不一样。另外 AI 以后要「撤回刚才那一条」，也是同一个函数。

**后端撤回** `POST /change-items/{id}/undo`，一趟做完：

1. 读条目、记录（删除类加墓碑）；
2. 判（`assessUndo` 的移植）；
3. 打「撤回变更前」的点（`before_revert`）；
4. 写回；
5. `revert_status`。

**前端留着的**：

- 只读的 `assessUndo`，用来摆「撤回」还是「已经修改，无法撤回」，同第二节的做法、进同一份合同；
- 撤回前的确认框 `UNDO_CONFIRM`，照旧在前端，问完才调。

**已经由后端判的那两组**，第 1、6 批的撤回几乎只是接线：

- 带墓碑的删除（`restore-removed`，`RestoreConflict` → `already_modified`）；
- 拆 / 合（`restore-structure`）。

**老记录的兼容**：

- **记录形状的合同不动**：`contracts/change-applications.json`，含 `legacyFields`。
- **后端撤回要认每一种形状，包括老形状**：后端现在 `_validate_application` + `LEGACY_APPLICATION_FIELDS` 就认得这些形状，撤回沿用同一套解析。
- **后端拼出来的记录，要和前端 `applicationOf` 会拼出来的逐字一样**（2.1 的 `records` 那一段）：这样过渡期任何一边都撤得了任何一条记录。一类的撤回还没搬时，后端采纳出来的记录照样能被前端撤；反过来也一样。
- **真书里的现状**（只数行数）：
  - 已采纳 99 条，98 条带记录、1 条不带。不带记录的照旧是「已经修改，无法撤回」。
  - 带记录的分布：`cardAdd` 21、`beatAdd` 14、`chapterOutline` 10、`card` 10、`planNodeAdd` 8、`planNodeFields` 8、`volumeOutline` 7、`storyLineAdd` 5、`materialEdit` 5、`node` 4、`materialAdd` 2，`cardExistence` / `volumeAdd` / `volumeRename` / `writingRuleEdit` 各 1。
  - 合同里要有这几种记录的撤回用例；带老形状的那几类（`planNodeMove`、`storyLineRemove`、`writingRuleAdd`、`writingRuleRemove`）各补一条老形状用例。内容是手搭的，不抄真书。

---

## 八、分几批

**过渡期怎么并存**：一份两边共读的名单 `contracts/adopt-on-backend.json`，列已经搬到后端的类。

- 卡上按钮：类在名单里 → 调后端；不在 → 老路。
- `decide_proposals` / 替身：类在名单里 → 后端直接做；不在 → 老路（等前端那一套原样留着）。
- 每一批合并时，往名单里加这一批的类，同时删掉前端这几类的写法分支。
- 最后一批合完，老路和名单一起删。

| 批 | 内容 | 为什么排这里 |
|---|---|---|
| **1** | **入口本身**：`adopt_items`、`POST /change-items/adopt`、`/undo`、采纳锁、5.1 的历史点规矩、三份合同的骨架和覆盖测试、名单、前端 `landRemoteWork` 和冻结推广、`decide_proposals` / 替身按名单分流。<br>**加上七类带墓碑的删除**：`chapter.remove`、`beat.remove`、`plan.node.remove`、`card.remove`、`relation.remove`、`time.point.remove`、`plan.node.ref.remove`。 | 11-01 出事的就在这里，真书里 AI 采纳过的也只有它。判定最简单（目标在不在），写只有一笔 `DELETE ?tombstone=1`，撤回已经是后端判的，拿它把整条入口打通最便宜。 |
| 2 | 新增 15 类 | 作者最常采纳的：真书 99 条里 51 条在这一批（新建设定卡 21、新增节拍 14、新增节点 8、新增故事线 5……）。不碰正文那种整格覆盖，不依赖底稿校验。 |
| 2½ | **底稿校验**（4.2 第 6 步），只在 CONTROL 定了做时才有 | 第 3、4 批的 AI 那一路要它。 |
| 3 | 整格改字 20 类 | 真书 47 条（章纲 10、卡片描述 10、节点几格 8、卷纲 7、资料 5、节点正文 4……）。按钮那一路靠冻结就够；AI 那一路等 2½，没做就先留在老路。 |
| 4 | 正文 2 类（`text.replace` / `text.insert`） | 判定最重：锚点、段号、校验头、`ambiguous` 选第几处。后端已有锚点替换和段号落点（记提议时用的）可以接着用。 |
| 5 | 挪动 / 设置 / 不带墓碑的删除 21 类 | 真书里一条都没有；整组先后的换算要搬，「换模板清掉哪些值」那两类最绕。 |
| 6 | 拆 / 合 4 类 | 后端本来就现算现拼、撤回也在后端，搬的主要是判定和冻结。 |

**每一批的判据**（每批单独合、单独核）：

1. **合同**：这一批每一类的判定、记录、撤回用例两边都绿；覆盖测试绿；名单里的类在后端登记表里都有。
2. **刀**（每一刀写明必须红在哪一条、不许红在哪几条）：
   - 后端某一类判定的一支翻掉 → 后端合同红；
   - 前端同一支翻掉 → 前端合同红；
   - 后端写了不记 / 记了不写 → 后端采纳测试红；
   - 不打点 → 红；
   - 不查锁 → 红；
   - 跳过「只认 `pending`」→ 并发那一条红；
   - `landRemoteWork` 不清覆盖层 → vitest 红。
3. **pytest**：走 `POST /agent/chat`（模型换成照稿子调 `decide_proposals` 的那一种）和 `POST /change-items/adopt` 两条路：
   - 采纳成：书变了、条目 `adopted`、记录和合同里那一份逐字一样；
   - 每一种采纳不了：书一个字不动、照说为什么；
   - 撤回成 / 撤回不了。
4. **e2e**：
   - 逐类应用 / 撤回那一套全绿（现在就有，搬过去以后走后端）；
   - AI 那一路：作者说「可以，就这个」→ 卡「已采纳」、书里有了、**没有确认框**、这一轮里就有；
   - 第 1 批另加：AI 删章（11-01 那一种）删成、能撤回；作者自己点删章照旧弹框，按取消一个字不写、不多打点。
5. **第 1 批另量**：最大那本书 `GET /work` 一次多久，落地那一下前端卡多久。
6. 门槛五格。

---

## 九、风险，要 CONTROL 定的

**要定的：**

1. **判定两份 + 合同对拍**（第二节 A）。推荐 A；C（后端跑 JS）留作退路。
2. **作者自己点「应用」时的确认框**（5.4）。推荐删章影响框、收窄登场区间那道门照旧弹，挪到调后端之前。几条删章一起时合成一个框：可选。
3. **AI 那一路碰到整格覆盖的那几格**（4.2 第 4–6 步）。
   - 推荐做「底稿校验」：后端拒收过时的整格保存，前端留住作者那一份并说一句、不自动再存。它是一个独立的小单（后端几条保存接口加一格，前端写入链认一种 409），排在第 3 批之前。
   - 不做：第 3、4 批的 AI 采纳留在前端老路，按钮那一路照搬。
4. **历史点按 revision 判「书没变」**（5.1）。只影响「点打了、写没成、再点一次」那一种情形。推荐：比现在的指纹严，代价是那种情形里偶尔多打一个点。
5. **AI 采纳「原文已变」的照写**（2.2）。推荐保持现状（现在替 AI 按的那只手也照写），回给模型的那一句说清楚。也可以改成 AI 只采纳 `ready`。
6. **撤回一起搬，每批连撤回**（第七节）。推荐。
7. **替身（全自动模式）也改走后端**（4.3）。推荐。单子里没提，但它是第三个调前端采纳的地方，不搬就还有一份前端写法。
8. **「一起采纳」前端仍逐条调**（5.3），为了「正在应用 3 / 7」。推荐。
9. **两个库不在一个事务里**（3.4）：先写作品后记账，中间失败照实说、不补偿，同现在。推荐。

**风险：**

- **两份判定会漂。** 合同 + 覆盖测试 + 刀能管住「改了一边忘了另一边」，管不住「两边一起写错」，那一种和今天只有一份时一样。
- **整组先后 / 范围那几笔在 AI 那一路的撞法**没逐个核（4.2 第 7 步），第 1 批里逐个写探针。
- **作者正在 diff 上改那一条提议的字**（`proposalEdits`，还没存）时 AI 采纳了它：后端采纳的是库里存着的那一份，作者没存的那几个字就作废了。
  - 卡上按钮那一路现在就挡着（`unsavedEdits`），不受影响。
  - AI 那一路：建议 `landRemoteWork` 看见这一条有没存的改字，就丢掉并在卡上说一句「AI 已经照原来那一份采纳了」。小，列进第 1 批。
- **采纳锁是进程内的。** 便携版和开发版都是单进程，够用；将来多进程要换成文件锁或库里的锁。
- **第一节「搬过去」那几列是行数，不是工作量。** 一类几笔写合成一个事务要拆领域函数，这一块不在行数里，第 2、3 批最明显。

---

## 附录：真书里的数（只数行数，四本加起来）

读法：`?mode=ro&immutable=1`，只跑 `GROUP BY` 计数；`decide_proposals` 那几次只按「提议类 × 拍板」数条数。不读正文、不读内容、不记书名。

**`change_item` 按类 × 状态**：表里只列有行的类；其余类一条都没有。

| 类 | 已采纳 | 待处理 | 已拒绝 | 被顶掉 |
|---|---|---|---|---|
| `card.add` | 21 | 0 | 2 | 0 |
| `beat.add` | 14 | 24 | 4 | 0 |
| `chapter.outline` | 10 | 0 | 0 | 0 |
| `card.description` | 10 | 0 | 0 | 1 |
| `plan.node.add` | 8 | 4 | 7 | 0 |
| `plan.node.fields` | 8 | 0 | 0 | 8 |
| `volume.outline` | 7 | 1 | 2 | 1 |
| `story_line.add` | 5 | 0 | 3 | 0 |
| `material.edit` | 5 | 0 | 2 | 2 |
| `plan.node.body` | 4 | 1 | 0 | 0 |
| `material.add` | 2 | 1 | 7 | 0 |
| `card.existence` | 1 | 0 | 0 | 0 |
| `text.replace` | 1 | 0 | 2 | 0 |
| `volume.add` | 1 | 0 | 0 | 0 |
| `volume.rename` | 1 | 0 | 0 | 2 |
| `writing.rule.edit` | 1 | 0 | 0 | 0 |
| `chapter.add` | 0 | 1 | 0 | 0 |
| `chapter.remove` | 0 | 105 | 0 | 0 |

**`decide_proposals`**：6 次调用。

| 提议类 | 拍板 | 条数 | 结局 |
|---|---|---|---|
| `chapter.remove` | adopt | 11 | 全 `not_adopted` |
| `plan.node.add` | reject | 7 | 全 `rejected` |
| `card.add` | reject | 2 | 全 `rejected` |
| `material.edit` | reject | 2 | 全 `rejected` |
| `volume.outline` | reject | 2 | 全 `rejected` |
| `text.replace` | reject | 1 | `rejected` |

**作品库文件大小**：约 0.25 / 1.2 / 5.2 / 8.1 MB。

---

## 十、CONTROL 11-01 定

CONTROL 核过 7cde555 之后定的。前文照原样留着；和下面对不上的地方，以这一节为准。

### 10.1 第九节那九条

1. **判定**：选 A，前端只读判定 + 后端权威 + `contracts/adopt-cases.json` 对拍（第二节）。C（后端跑 JS）留作退路。
2. **作者自己点「应用」时的确认框**：删章影响框、收窄登场区间那道门照旧弹，挪到调后端之前（5.4）。**几条删章合成一个框，这次不做**，5.4 末尾那条「可选」作废。
3. **底稿校验：做。** 就是第八节表里的「2½」那一单（4.2 第 6 步）。冲突时屏幕上长什么样，到那一单再出截图给作者看，这里不定。第 3、4 批的 AI 那一路排在它后面。
4. **历史点认 revision**（5.1）。
5. ~~**AI 采纳「原文已变」的：保持现状。** `drifted` 而且有写法的照写，回给模型的那一句说清「原文已变，照现在的原文写了」（2.2）。~~
   作者 11-03 定 D-1：AI 和替身替作者采纳时，「原文已变」的一律不写，回给作者（`needs_author`，2.2 那张表；单子 order-be-h1-no-overwrite）。
6. **撤回一起搬，每批连撤回**：照推荐（第七节）。
7. **替身（全自动模式）也改走后端**：照推荐（4.3）。
8. **「一起采纳」前端仍逐条调**：照推荐（5.3）。
9. **两个库不在一个事务里**：先写作品后记账，中间失败照实说、不补偿，照推荐（3.4）。

### 10.2 补进第 1 批：AI 删掉的那一章 / 节拍上作者没存的字，不许丢

**情形**：

- AI 那一路照作者的话删了 X 章（或一个节拍）。这一轮里作者恰好在 X 上打了字，还没存：正文、章纲在防抖窗口里，节拍名还没发出去，或者那一笔保存正在路上。
- 照现在的写法，下一次保存打到一个已经不在的东西上，回 404，作者打的字就悄悄没了。
- 撤回删章也找不回这几个字：撤回照墓碑放回的是删之前**存进包里**的那一份。

**要做到的**（`landRemoteWork` 里认出来）：

- 读回来的作品里 X 已经不在，而页面上 X 还有作者没存的字：草稿、章纲覆盖、节拍那几格，或者写入链里排着、正在路上的、指着 X 的那几笔。
  - 那几个字**留在屏幕上**，作者能选中、复制走；
  - 抬头说一句：它被 AI 照作者的话删掉了，这几个字没存进去，可以复制走；撤回删章能把那一章按存进去的样子放回来。
  - 具体措辞和样子到第 1 批的单子里出截图定。
- 指着 X 的那几笔保存不再发出去；已经在路上的那一笔回 404 时，认得出是「这一章刚被采纳删掉了」，不出那条通用的失败横条，也不把它当成一次没存上的写入去重试。
- 节拍同理：被删的节拍上作者改了还没存的名字，留着能拿走。节拍删了正文不跟着删（`delete_beat` 不动正文），所以要留的只有节拍自己那几格。

**判据**：

- **e2e（CONTROL 定）**：这一轮里在 X 章打字，AI 删 X → 打的字还在、能复制。
  - 写法（be 补的）：用 Playwright 的路由拦住那一笔 `PUT /chapters/{X}/text`，让它停在路上，再让照稿子的模型调 `decide_proposals` 采纳删 X；放行之后断言打的字在屏幕上、能选中复制，抬头那一句在。
- **be 补的一条**：同一条 e2e 里核那一笔保存不再发出去（或回 404 也不出失败横条）。
- **刀**：`landRemoteWork` 不认这种情形（照常整份换掉）→ 这条 e2e 红；放出那一笔保存 → 「不再发出去」那一句红。

### 10.3 先不动产品代码

- 作者点头以后，CONTROL 再派第 1 批的单子。
- 还要等 fe 手上的 `fe-preview-lock` 合了，因为动的是同几个文件。
- 这棵树（`be-adopt-backend-design`）先留着。
