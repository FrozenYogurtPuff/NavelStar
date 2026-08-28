# 波 2 前端 · 变异验证记录

> 依据 `.trellis/spec/guides/can-this-check-fail.md`：**绿只有在红可达时才是信息。**
> 这棵树被同一个形状咬过七次，所以这一格的检查逐条产出过一次失败，并且**读了失败信息**
> 确认它说的是那件事、不是旁边那件事。

分支 `tap-fe-w4-history`。全套：`frontend` 下 `npm run verify`。

---

## 五次变异，五次红

| # | 把什么改坏 | 哪条红了 | 失败信息说的是什么 |
| --- | --- | --- | --- |
| 1 | `HistoryPanel.openConfirm` 不调 `fetchRestoreImpact`，改用列表行上的 `packageTitle` / `createdAt` 合成一份预检 | `HistoryPanel.test.tsx` 三条：「确认框问的是 restore-impact…」「integrityOk 为假时还原按钮点不下去」「预检就 404 时不给还原按钮」 | `Unable to find an element with the text: /快照里的真作品名/` —— 确认框没显示快照里的作品名，正是交接第 1 条要防的那件事 |
| 2 | `groupVersions` 去掉自己那次 `sort`，沿用后端的 `ORDER BY` | 「两组各自新的在前，且不靠后端的 ORDER BY」 | `expected [ 'm-old', 'm-new' ] to deeply equal [ 'm-new', 'm-old' ]` —— 顺序反了，说的就是顺序 |
| 3 | `restoreConfirmView` 里 `if (!impact.integrityOk)` 改成 `if (false)` | 「integrityOk 为假时还原按钮点不下去」（面板层与判断层各一条） | `Received element is not disabled` —— 那颗必然失败的按钮可以点了 |
| 4 | `automaticSummary` 改成「自动存下的**版本**（N 份）」 | 防混第 4 条 | `expected [ '自动存下的版本（7 份）' ] to deeply equal []` —— 把违规那句原样打了出来 |
| 5 | `AUTOMATIC_REASON.session` 改成「青绫抵司那次改动前」 | 防混第 5 条 | `expected [ '青绫抵司那次改动前', … ] to deeply equal []` —— 把混进来的时间点名原样打了出来 |

## 一次没有行为的重构，全绿

`groupVersions` 改成「先整体排一次，再分两组」，并把两个键在返回的对象里对调：
**46 条全绿。** 这一条是反向证据——测试描述的是这个函数的承诺，不是它当下写成什么样。

## 对集合求值的断言，先钉非空

防混那两条对「这个模块能对作者说出来的每一句话」求值。集合空掉的话两条都会无条件通过，
而**那正是咬过这棵树的第一个形状**。所以两条都先 `expect(sentences.length).toBeGreaterThan(20)`；
第 5 条另外钉住 `timePointNames` 非空且确实含「青绫抵司」，否则「没有时间点名泄漏」
说的可能只是「我没拿到任何时间点名」。

`versionTitle` 那条「四种自动来源都有话可说」同理，先 `expect(automatic.length).toBe(4)`。
