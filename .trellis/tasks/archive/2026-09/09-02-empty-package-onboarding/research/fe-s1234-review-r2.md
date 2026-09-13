# 前端波 1 独立复评 r2

评审对象：`f7465fc`（返修范围 `129260f..f7465fc`）。

## 结论

**有 finding，不通过。**

返修涉及的 AC9、AC10 两半及 `insertChapterAt` 主路径已复核；AC9 的变异确实红在 `POST /plan-nodes` 数量为 0，AC10 的两条变异也分别红在对应断言。跨页面 `session.lineId` 联动不是问题：活动线现在只有会话这一份来源，Chronology、Timeline、创作页切线后计划页跟随属于同一“当前线”语义，并没有发现与需求冲突的行为。

## Finding

### F1（中）：卷外回退没有覆盖“指向未知卷”的孤儿章，可能把新章插到卷外显示组中间

位置：`frontend/src/session.tsx:1813-1826`、`frontend/src/model.ts:325-356`。

问题：`VariantAWrite.tsx` 和 `pickers.ts` 都把 `volumeId === null` **或指向当前包不存在的卷**的章节合并到“未分卷/卷外”显示组；设计中的卷外兜底也要求没有当前章时落到卷外那一组末尾。但 `createChapter` 的 fallback 位置只计算 `volumeId === null` 的章，`insertChapterAt` 也只把 `volumeId` 严格相等的章视为同组。于是当包中存在一个 `volumeId` 指向未知卷的孤儿章、且当前没有有效当前章时，新章的请求 position 只按真正 `null` 章计数，数组插入点也只放在 null 章之后；如果未知卷孤儿章位于其后，新章会出现在“未分卷”显示桶的中间而不是末尾。

最小数据形状：`volumes: []`，`chapters: [{ id: "orphan", volumeId: "missing-volume", position: 0 }, { id: "loose", volumeId: null, position: 0 }]`，无当前章。显示代码会把两章放进同一个 orphan bucket；现实现 `position` 为 `1`，`insertChapterAt` 的插入索引为 null 章之后、未知卷章之前，得到 `[orphan, new, loose]`（新章不是卷外显示组末尾）。同样问题可在“有其他卷但没有当前章”的包复现。

建议：把“属于卷外显示组”的判定抽成与现有 `knownVolumeIds` 同口径的谓词，创建时 position 和 `insertChapterAt` 的数组落点都使用该谓词；或者明确将未知卷孤儿章从卷外组排除并同步修改已有显示/选择器规则。当前代码的注释已经承认编号分组与显示收容不同，但这会直接破坏 AC10 所要求的卷外组末尾语义。

## 重点复核结果

- `session.lineId` 跨页面联动：**无 finding**。删除 `PlanWorkbench` 局部 `lineFilter` 后，四处已有 `setLineId` 都会更新计划页活动线；这与“会话当前线只有一个来源”的实现语义一致。
- `AC9`：先跑现状测试通过；临时副本删除 `createStoryLine` 中的 `setLineId(id)` 后，`npx vitest run src/variants/Onboarding.test.tsx -t "makes the first insert slot work once a line exists"` 失败，原始错误为 `expected [] to have a length of 1 but got +0`，红在 `Onboarding.test.tsx:140` 的请求数量断言。AC1 既有“无故事线时请求为空”测试仍在，因此没有“永远不发”的假绿。
- `AC10` 前半：临时副本将 `volumeId` 改为无条件取 `null`，`npx vitest run src/variants/VariantAWrite.test.tsx -t "puts the new chapter in the volume the author is writing in"` 失败，原始错误为 `expected null to be 'v1'`，红在 `VariantAWrite.test.tsx:974`。
- `AC10` 后半：临时副本将 `volumeId` 改为无条件取第一个非空卷，`npx vitest run src/variants/VariantAWrite.test.tsx -t "keeps a chapter outside the volumes when the current one is outside too"` 失败，原始错误为 `expected 'v1' to be null`，红在 `VariantAWrite.test.tsx:995`。
- `insertChapterAt` 前提复核：`chapterPickerRows` 的卷内章节和 `VariantAWrite` 的分卷桶均按 `work.chapters` 的数组顺序取，没有发现按 `position` 排序的调用；`buildNarrativeOrder` 也明确以数组顺序展开。`anchor === undefined` 在无当前章、卷外 fallback 时可达；对有当前章的卷通常不可达，因为当前章本身就是同卷 sibling。其“空卷插数组开头”分支的局部前提不影响本 finding。
- `confirm(held)`：`held` 是队列保存的已确认值，不含乐观插入；`insertChapterAt(held, ...)` 不会重复插入。发送前的 `placed` 才含乐观章，确认时用已确认值重建一次，形状与 `insertNodeAt` 一致。

## 验证

- `cd frontend && npm ci`：成功，工作树无受版本控制改动。
- `cd frontend && npm run verify`：成功：API check、typecheck、25 个测试文件、797 个测试、build 全部通过。
- 未启动 dev server，未在 8000 起后端，未触碰 `backend/`，未修改实现代码或测试代码，未合并或 push。
