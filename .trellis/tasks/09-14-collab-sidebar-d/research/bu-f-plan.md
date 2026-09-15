# BU-F 计划（撤回 · 前端）

- **状态**：只读准备，未开工。
- **依据**：`design.md` §4.2（撤回定稿）与 §4.4（BU-B 合同）；`implement.md`「BU-F · 撤回 · 前端」；`design.md` §8「新增（撤回，BU-F）」那一行。
- **合同版本**：按 `csd-be-w1-undo` 的 `c4ea725` 读的，外加 CONTROL 2026-09-15 对 2r1 定的三处（见 §A）。
- **开工时机**：等 CONTROL 通知「2r1 已提交、合同不再动」，再把 `csd-be-w1-undo` 合进 `collab-sidebar-d`，从第 0 步做起。合并后先对一遍生成的 `schema.ts`，与本计划不符的地方先报再动。

## A. CONTROL 定下、计划里必须照做的三处

1. **兄弟重排由前端做。** `restored` 只列复原的行，不列兄弟的新位置。
   - 前端删除对账时已经把兄弟压实了：
     - 时刻：`model.ts:1626` `removeTimeSubtree` → `withTimeOrderApplied`；
     - 计划：`model.ts:396` `removeNodeSubtree` → `:418` `withSiblingOrder`。
     - 两边我都核过，都重排。
   - 所以复原后只插回根，根会和它后一个兄弟同号。
   - `session.restoreRemoved` 放回根之后，照后端 `_restore_sibling_order`（`backend/tombstone.py:253-260`）重排那一组：取现在那一组的先后（等于墓碑里的 `siblingsAfter`，后端已校验），在根的 `position` 处插回根，再从 0 连续编号。时刻、计划两边各一次。
2. **`restored` 六组都已必填。** 后端去掉 `default_factory`，`schema.ts` 里不再可选。
   - 前端直接读，**不写 `?? []`**。
   - 解析回包时缺一组就当回包坏了、报错，不静默当成空。
3. **`existence.fields` 用 camelCase 的具名模型 `{ existsFrom?, existsUntil? }`。**
   - 前端只认这两个键，只写回给了的那一端。
   - 不认 `exists_from` / `exists_until`。

## B. 前置：合并前请后端补

- **关系删除的回包没有声明 `tombstoneId`。** `c4ea725` 上 `DELETE /relations/{id}` 的回包模型还是 `DeletionResponse`（`schema.ts` 的 `remove_relation…` 那一段）；时刻、计划两个已经是带 `tombstoneId` 的 `CascadeDeletionResponse` / `PlanDeletionResponse`。
- 后端实际会回（`delete_card` 带墓碑时返回 `tombstoneId`），但生成的类型里取不到。
- 请并进 2r1：给关系删除一个带 `tombstoneId?: string | null` 的回包模型。（CONTROL 2026-09-15：已并进 2r1。）
- **撤回点的 source（CONTROL 2026-09-15 定，选 (a)）**：2r1 在后端的 source 清单里加 `before-revert`，服务端定标签「撤回变更前」（`backend/history.py` 的 `HistorySource` 与 `SERVER_LABEL_SOURCES`）。前端的两处在第 0 步补。

## 0. 合并与补编译点（同一个合并提交，`verify` 绿；D39）

`ChangeStatus` 多了 `reverted`，要补的每一处：

| 位置 | 改什么 | 为什么 |
| --- | --- | --- |
| `api/writes.ts:1535` `CHANGE_STATUSES` | 加 `"reverted"` | 不补的话，清单里只要有一条已撤回，**整份解析失败**。这是运行时，不是编译错，最容易漏 |
| `agent/ChangeListPanel.tsx:408` `SETTLED` | 加 `reverted: "已撤回"` | 编译点 |
| `agent/ReadOnlyProposal.tsx:34`、`:42` | 加 `reverted` 的字与底色 | 编译点。B5 的文件，只加这两行，报告写明 |
| `agent/collabOutcome.ts` 的 `RoundOutcomeState`、`SETTLED_OUTCOME_LABEL` | 加 `reverted: "已撤回"`（计法见第 6 步） | D46 |
| `agent/CollabHistory.tsx` 的 `MARK_COLOR` | 加 `reverted` 的颜色 | `RoundOutcomeState` 一加，这里编译先红。B5 的文件，只加一行 |
| `history/versions.ts:45` `AUTOMATIC_REASON` | 加 `"before-revert": "撤回变更前"` | 重新生成 `schema.ts` 后 `HistorySource` 多一种，这张 `Record` 编译先红（CONTROL 定的 (a)） |
| `api/writes.ts:627` `HISTORY_SOURCES` | 加 `"before-revert"` | `isHistoryVersion`（`:641-648`）靠它判回包。不补的话，打撤回点那一下的回包解析失败，`ensurePoint` 当成没打成，每一次撤回都停在第 3 步；历史列表里只要有一条撤回点也整份读不回来。这也是运行时，不是编译错 |

- `awaitsDecision` 不动：`reverted` 不是待定。
- **验证**：`tsc` 零错；`npm run verify` 绿。

## 1. `changeList.ts`（纯函数）+ `changeList.test.ts`

**改什么**

- `ChangeApply` 加两支：
  - `{ to: "cardSnapshotRemove"; cardKind; id; at: string }`：卡片描述那一格原来没有自己的版本，撤回就删掉那一份快照（D44）；
  - `{ to: "restoreRemoved"; itemId }`：删除三类交给后端复原。
- `Application` 判别联合：前端自己照 §4.4.2 的 13 类写；`schema.ts` 里是 `{[key]: unknown}`。
- `parseApplication(unknown): Application | null`：形状不对就当旧条目。
- `applicationOf(item, apply, work): Application`：采纳那一刻、写之前，对着当前作品算。
  - `chapter`：整章前后的公共前缀 / 后缀之间取旧文、新文，各带最多 8 字上下文（D42）。
  - `node`：原正文、新正文。
  - `card`：`at`；那一格原来有没有自己的版本、原值；新值。
  - `timePointEdit` / `cardExistence`：各键原值、新值。
  - 新增三类：id（提议没铸就是接线层铸的那个）、父、`afterId`、字段。
  - 挪动两类：挪之前、挪之后那两组兄弟的先后。
  - 删除三类：只填 `targetId`；`tombstoneId` 在写落定之后补（见第 4、5 步）。
- `assessUndo(item, work, tombstone?)`：
  - 回 `{ outcome: "revertible", apply: ChangeApply }` 或 `{ outcome: "modified" }`。`modified` 含：不是 `adopted`、没有采纳记录（旧条目）、记录解析不了。
  - 13 类逐条照 §4.2.4 那张表：一律严格没变才撤（D56）。
  - 删除三类读墓碑 `payload`（`rootId`、`nodes`、`siblingsAfter`、`references`、`fields`……）先判一遍，后端复原接口再判一遍。

**测试**

- 13 类各一组撤得回，外加该类每一条「撤不回」条件各一条。
- D42 四种文本情形：
  1. 改一段；
  2. 纯删除；
  3. 追加到章末；
  4. 同章别处改过一个字，仍能撤。
- C2 逆序两组：
  - 文本：同一处连着采纳两条，先撤前一条撤不回，先撤后一条再撤前一条能撤；
  - 结构：先加一个时刻、再在它下面加一个，先撤父撤不回，先撤子再撤父能撤。
- 旧条目回 `modified`；`applicationOf` 每类一条。

## 2. `api/writes.ts` + `api/writes.test.ts`

**改什么**

- `setChangeItemStatus(itemId, status, application?)`：body 带 `application`。
- 三个删除加 `{ tombstone?: boolean }`：带上就发 `?tombstone=1`，回包多解析 `tombstoneId`（可空）。现有字段、对账一个不变。
- `getTombstone(id)`、`revertChangeItem(id)`、`restoreRemovedChange(id)`：
  - 409 / 422 的 `error` 码原样交给调用方：`already_modified` / `already_reverted` / `not_adopted` / `no_application` / `unsupported_kind` / `bad_application`。
- `restoreRemovedChange` 的回包解析：六组必填（§A-2）；`existence.fields` 只认 camelCase（§A-3）。

**测试**

- 每个新调用一条：URL、方法、body、错误码透传。
- 删除不带参数时 URL 与回包不变。
- 回包缺一组 → 解析失败。
- `fields` 用 snake 键 → 不认。

## 3. `session.tsx` + `session.test.ts`

**删除可要墓碑**

- `deleteTimeNode` / `deletePlanNode` / `deleteRelation` 加可选第二参数 `{ tombstone: true }`，回 `Promise<string | null>`：写落定后的 `tombstoneId`；失败或对账不一致是 `null`。
- 现有调用点照旧（不 await、不传参）。

**`restoreRemoved(itemId)`**

经写入链发复原接口，落定后按 `restored` 放回 `planWork`：

- `timeNodes`：放回，然后照 §A-1 重排原父级那一组。
- `planNodes`（含 `textRefs`）：放回，同样重排（按所在线 + 父级那一组）。
- `relations`：放回，登场 / 退场与各时刻版本随关系一起回来。
- `snapshots`：按 `(cardKind, cardId, timePointId)` 写回卡的 `snapshots`。
- `timeLinks`：按 `kind` 写回章 / 计划节点 / 对应正文的 `timePointId`。章走 `chapterTimePoints` 那张覆盖表，同 `deleteTimeNode` 清空时的做法。
- `existence`：按 camelCase 的 `fields` 只写回给了的那一端（§A-3）。
- 对账：放回后的前端值逐项与回包核，不一致照现有对账规矩说出来。
- 回 409 `already_modified` → `planWork` 一处不动，交给调用方。

**测试**

- 三个删除：`?tombstone=1` 透传，`tombstoneId` 交回；不带参数时行为不变。
- `restoreRemoved` 对账三类各一条。
- **兄弟重排两条**：时刻一组、计划一组，都是「删中间那个、再复原」——复原后顺序与删之前一致、`position` 从 0 连续、没有同号。
- 409 时 `planWork` 不变。

## 4. `agent/ChangeListPanel.tsx` + `ChangeListPanel.test.tsx`

**采纳（只动记账那一处）**

- 在 `applyToWork` 之前用 `applicationOf` 对着当前作品算好记录。
- 删除三类的 `tombstoneId` 由 `applyToWork` 在写落定之后交回（第 5 步）。
- 状态 PATCH 带上 `application`。
- 采纳口径那一组测试（`:724` 起）一条不动；另加一条：断 PATCH body 带 `application`。

**「已采纳」那一档两种长相（§4.2.5）**

- `assessUndo` 回 `revertible` → 一颗「撤回」（`BUTTON` 样式、`stopRow` 包着）。
- 否则一行「已经修改，无法撤回」，没有按钮。
- 删除三类先 `getTombstone` 再判。

**撤回的五步（§4.2.3）**

1. 重读并判定：不写任何东西；不成立就改成「已经修改，无法撤回」。
2. `window.confirm("撤回这一条？作品会改回采纳之前的样子。")`（D57）：取消就到此为止。
3. 打「撤回变更前」的点：
   - 走 `ensurePoint` 那条路，记忆键按**条目**（`undo:<条目 id>`），不按变更集（D47）。
   - 打不成就停，一个字不写。
   - **定稿（CONTROL 2026-09-15 选 (a)）**：`createHistoryVersion(null, "before-revert")`——不带 label，文案归后端，同 `ensurePoint` 现有的写法。列表上由 `AUTOMATIC_REASON` 显示「撤回变更前」。
   - ~~`createHistoryVersion` 带 label「撤回变更前」，后端 `POST /history` 收 label~~——走不通，理由留在这里：
     - `ensurePoint` 用的 `before-apply` 在 `SERVER_LABEL_SOURCES` 里（`backend/history.py:26`），带 label 会被 `HistoryCreate` 拒成 422（`backend/app.py:349-351`）。
     - 前端历史列表对自动的那几种只按 source 显示、不看 label（`history/versions.ts:85-93`），不加新 source 就不会出现「撤回变更前」。
   - 没选的两条：
     - (b) 照用 `before-apply`：列表上是「应用变更前」，D47 的名字就丢了。
     - (c) `manual` + label：会被当成作者自己存的。
   - `session` 不能用：`backend/history.py:428` 靠「今天有没有 session 那一行」判当天第一次改动的点。
4. 反向写回：`applyToWork(逆操作)`，等 `saveStatus` 先见 `saving` 再见 `saved`；删除三类走 `restoreRemoved`。
   - 409 → 「已经修改，无法撤回」，仍是「已采纳」。
   - 没落盘 → 「撤回没写进去，可以再点一次」，再点凭记忆键沿用同一个点。
5. `revertChangeItem`：成功 → 「已撤回」、没有按钮、`onDecision()`；回 409 → 「作品已经改回去了，但清单上没记成已撤回」（D52）。

**测试**

- 确认框取消：不打点、不写、不记账。
- §4.2.3 每一步失败各一条：判定不过、打点失败、写没落盘、复原 409、记账 409。
- 撤回成功：`onDecision` 被调一次、卡变「已撤回」、没有按钮。
- 旧条目写「已经修改，无法撤回」。
- 只读历史卡（`ReadOnlyProposal`）没有撤回：B5 的 import 边界测试已守。

## 5. `variants/VariantAWrite.tsx` 的 `ChangeListTab`

- `applyToWork` 改成回 `Promise<false | { tombstoneId: string | null }>`：只有删除三类会带 id，其余带 `null`。另开一个专用回调也行，开工时二选一，报告写明。
- 删除三类用 `{ tombstone: true }` 调 `session` 的删除，并把 `tombstoneId` 交回面板。
- 新两支：
  - `cardSnapshotRemove` → `session` 删快照那一支（`api/writes.ts:573` 的 `/cards/{kind}/{id}/snapshots/{at}`）；
  - `restoreRemoved` → `session.restoreRemoved`。
- 只改 `ChangeListTab`，`CollabTab` 不动；B5 已提交，满足「不与 B5 同时」。

## 6. `agent/collabOutcome.ts` + `collabOutcome.test.ts`

「已撤回」的计法（D46）：

- 一轮全撤回 → `reverted`（「已撤回」）。
- 采纳与撤回混着 → `partial`（「部分采纳」）。
- 琥珀点只看待定。
- 三个筛选都不收只剩已撤回的对话；`inThreadFilter` 现有写法已满足，补测试钉住。

## 7. 变异（开工后照做，全部须红）

`implement.md` 点名的六条：

1. `assessUndo` 改正文只找新文、不带前后文 → 同章另一处有相同新文时判错。
2. 结构类不查兄弟先后。
3. 新增的撤回不查挂载：子时刻、计划节点钉着、卡片版本、登场 / 退场。
4. 判定不过也打点：断言没有历史点请求。
5. 确认框取消仍往下走。
6. 写没落盘也记账：不等 `saved` 就调 `revert`。

CONTROL 定的三处与合同：

7. 拿掉兄弟重排（只插根不重排）→ 时刻、计划各一条红。
8. `restored` 缺一组时静默当空（写回 `?? []`）→ 解析测试红。
9. `existence` 读 snake 键 → 红。

补编译点与记账：

10. 采纳 PATCH 不带 `application` → 红。
11. `CHANGE_STATUSES` 漏 `reverted` → 读含已撤回条目的清单那条红。
12. `collabOutcome` 把 `reverted` 算进「已采纳」筛选或琥珀点 → 红。
13. 撤回的点记忆键改成按变更集 → 同一变更集第二条撤回不打点那条红。
14. 撤回的点改用 `before-apply`（或带上 label）→ 断「打点请求的 body 是 `{ source: "before-revert" }`」那条红。
15. `HISTORY_SOURCES` 漏 `before-revert` → 打撤回点那一下解析失败、撤回停在第 3 步，那条红；历史列表读含撤回点的回包那条红。

## 8. 验收（副本 5180 → 8011，开 Chrome 前报）

照 `implement.md` BU-F 那一节的真浏览器清单：

- **改正文**：应用再撤回；改那一段一个字后撤不回；同章别处改一个字仍能撤；同一处连着两条的逆序。
- **结构类**：新增 / 删除 / 挪动各类；「删除之后在原位置旁边加一个同级就撤不回」；删除的复原逐项核。
- **确认框取消**什么都不发生。
- **撤回之后**：导航条小点、历史红点与筛选跟着变；只读历史里没有撤回。
- **兄弟重排**：删中间那个时刻 / 计划节点再撤回，时间轴与计划树的先后与删之前一致。
