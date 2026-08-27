# ⑫ 变异验证记录（`citp-fe-window`）

分支 `citp-fe-window`，提交 `233c618`。`npm run verify` 四步全绿，**529 → 555**。

每条新测试都做了一次变异：把它该守的东西改坏、跑、**读报错**，确认红的原因正是它要守的那件事。
下面按变异分组，每条列出「改坏了什么 → 报错是什么 → 因此守住了什么」。

---

## 实现落点（先说改了哪五处，变异才好对号）

| 处 | 改动 |
| --- | --- |
| `model.ts` `standingAt()` | **新增**。把 `project()` 里的区间比较拆出来。`project()` 自己也改成问它 |
| `model.ts` `versionAt()` | 候选快照多一道 `standingAt(work, card, 该快照的时间点) === "active"` |
| `model.ts` `cardsAt()` | 卡在这一刻不在场就整个排除（`changingAt` / `AppearingAt` / `EndingAt` 共用这一处） |
| `versionRail.ts` `updatedMoments()` | 步进的落点表跳过失效版本；`初始` 永不跳过 |
| `pickers.ts` `momentPickerRows()` | 区间外的行禁选，理由分「这一刻卡未登场」/「这一刻卡已退场」 |
| `pickers.ts` `defaultMoments()` | 此刻那一版读不到就不算「此刻正在改变」 |
| `TreePicker.tsx` | `unavailable` 多一条**行自带理由**的路子，与 `{ids, reason}` 汇到同一个 `blockedReason` |

`contextList.ts` **一个字没改**——`buildCardEntry()` 本来就走 `versionAt()`，自动一致。
`variants/VersionRail.tsx` 也没改——`stepUpdate()` 修好，视觉本来就不用动。

---

## M1 · `versionAt()` 不再跳过失效快照

删掉 `.filter((id) => standingAt(work, card, id) === "active")`。

| 报错 | 守住的 |
| --- | --- |
| `expected { text: '最早', asOf: 't0' } to deeply equal { text: '初始描述', asOf: null }` | 收窄后 t0 那一版仍被当成答案端了出来 |
| `expected { state: 'active', text: '只此一版', …} to deeply equal { …text: '初始描述' }` | **4.3 的推论**：区间 `[t1,t2]`、版本只在 t0 → t1 该读到初始描述 |
| `expected '◷ 青绫抵司' to be '◷ 初始'` | 清单的 badge 报出了卡自己读不到的那一刻 |
| `- "asOf": null / + "asOf": "t3"`（完整 diff） | 清单端出了失效版本的正文 |

→ 覆盖 model ①③、contextList ②④⑤。

## M2 · `cardsAt()` 不再排除不在场的卡

删掉 `.filter((entry) => standingAt(...) === "active")`。

```
expected [ { id: 'k', label: '设定 k', …(3) } ] to deeply equal []
+ { "after": "初始描述", "before": null, "id": "k", "kind": "concept" }
```

t1 上有快照、卡却从 t3 才登场，仍被报成「此刻在变」。`after` 甚至不是那份快照——
没有这道闸，「在变」这件事连自己都对不上。

→ 覆盖 model「does not call a card changing at a moment it cannot be read at」。

## M3 · `updatedMoments()` 不再跳过失效版本

```
stepUpdate(narrow, "t2", 1)   expected 't3' to be undefined        ← 步进落在读不到的那一版上
updatedMoments               expected [null,'t0'] to deeply equal [null]
defaultMoments               expected {selected:['t0','t3']} to deeply equal {selected:[null,'t3']}
defaultMoments               expected {selected:['t0','t3']} to deeply equal {selected:['t3']}
```

第一条正是作者那句「作者到了那一刻却读不到那一版」。

→ 覆盖 versionRail ②、pickers「steps over a silenced version」「says the card is not turning」。

## M4a · `momentPickerRows()` 不再禁选

`unavailable` 恒为 `undefined`。

```
expected undefined to be '这一刻卡未登场'
expect(element).toBeDisabled()                              ← 那一行还点得动
expected [ [ null, 't0', 't1' ] ] to deeply equal [ [ null, 't1' ] ]   ← t0 真被取进去了
```

第三条是最硬的一条：**不是「样式不对」，是失效版本真的进了送出去的选择**。

## M4b · 两个理由对调

`not-yet` 说成「已退场」、`ended` 说成「未登场」。

```
expected '这一刻卡已退场' to be '这一刻卡未登场'
expected '选择 三年前 · 更新 · 这一刻卡已退场' to be '选择 三年前 · 更新 · 这一刻卡未登场'
```

→ 守住「理由要说清是哪一侧」，而不只是「有个理由」。

## M5 · `defaultMoments()` 不再看此刻这一版读不读得到

```
- "changingNow": false
+ "changingNow": true
+ null,   "t1"
```

卡从 t3 登场，却在 t1 被说成「此刻正在改变」。

## M6 · `TreePicker` 忽略行自带的理由

`blockedReason` 只认 `unavailable?.ids`。

```
expect(element).toBeDisabled()
expected [ [ null, 't0', 't1' ] ] to deeply equal [ [ null, 't1' ] ]
```

同时确认：原来那批 `{ids, reason}` 的测试**全绿**——两种形式各自有守。

## M7 / M7b · 把闭区间改成开区间

`existsFrom` 用 `<=`（M7）、`existsUntil` 用 `>=`（M7b）。

```
M7   expected { state: 'not-yet' } to match object { asOf: 't1' }        ← 登场那一刻写的那版没了
M7   expected [null,'t1','t2','t3'] to deeply equal [null,'t0',…]
M7   expected '这一刻卡未登场' to be undefined                            ← 登场那一刻被误禁
M7   expect(element).toBeEnabled()                                       ← 区间内的时刻被误禁
M7b  expected undefined to be 't3'
M7b  expected '这一刻卡已退场' to be undefined
M7b  expect(element).toBeEnabled()                                       ← 放宽后仍被禁
```

→ 守住 4.2「**这本来就是闭区间**」，并证明那几条「区间够宽时一切照旧」的对照测试**真的会红**，不是摆设。

## M8b / M8c · 把「算出来的」改成「存下来的」

这一组专守 ①：加一个只增不减的记账（M8b 记在 `versionAt`、M8c 记在 `standingAt`），
**收窄照常生效，放宽不再恢复**——正是「存 `disabled` 字段」漏掉一条同步路径时的样子。

```
M8b  expected { state:'active', text:'初始描述' } to match object { text:'最早', asOf:'t0' }
M8b  expected {…} to match object { versions: [ { at:'t5', … } ] }        ← 清单侧放宽后没回来
M8c  expected [null,'t1','t2'] to deeply equal [null,'t0','t1','t2','t3']
M8c  expected '这一刻卡未登场' to be undefined
M8c  expected {selected:['t3']} to deeply equal {selected:['t0','t3']}
M8c  expect(element).toBeEnabled()
```

→ 这是判别性测试**放宽那一半**的证明：它红的原因确实是「没自动回来」，
而不是「收窄没生效」。第一次试的双向记账（M8）红在收窄那一半，**判为不算数、重做成单向**。

## M9 / M9b · 动初始描述

- **M9**：`初始` 跟着一起失效 → `expected [] to deeply equal [ null ]`（步进把初始跳掉了）
- **M9b**：兜底不再返回 `card.description` → `expected { text: '' } to match object { text: '初始描述' }`

→ 守住 ③「初始描述不受影响」。

## M10 · `project()` 自己再写一遍区间比较

把 `project()` 里的 `standingAt()` 换回一份就地比较，并把一端写错。

```
expected 'active' to be 'not-yet'
```

→ 守住 4.7：同一张卡同一刻不能有两个答案。**这条测试就是为「另写一个」准备的。**

## M11 · `momentPickerRows()` 把失效行滤掉而不是禁掉

```
expected [ 'sf1', 'sf2', 't1', 't2', …(2) ] to include 't0'
```

→ 守住「留在原地、灰掉、写明理由」，而不是消失。

## M12 · 版本轴把失效版本的点画成空心

```
- "updated": true
+ "updated": false
```

→ 守住 4.5「**视觉不用改**」：那些点确实各有一份版本，整段的灰才是「这里读不到」。

---

## 两次「红了但不算数」，都退回重做

记在这里，因为这正是本轮反复栽的那个坑。

1. **TreePicker 那两条**（M4a 下）原本红成
   `Unable to find an accessible element with the role "checkbox" and name "选择 三年前 · 更新 · 这一刻卡未登场"`
   ——红在**查询找不到元素**，而不是红在「这一行还能选」。改名字也会红成同一句。
   **改法**：按时刻名字用正则找行（理由没写出来也照样拿得到那一行），再断言 `toBeDisabled()`
   和 `picked` 的内容。重跑后红成 `expect(element).toBeDisabled()` 与
   `expected [[null,'t0','t1']] to deeply equal [[null,'t1']]`，指向的才是要守的东西。

2. **pickers「keeps a blocked row in the list」**（M11 下）原本红成
   `Cannot read properties of undefined (reading 'selectable')`——一个 TypeError，
   没说出「那一行不见了」。**改法**：先断言 `rows.map(id)` 里含 `t0`。
   重跑后红成 `expected [ 'sf1', 'sf2', 't1', 't2', …(2) ] to include 't0'`。

另外有一条**测试前提写错**、被实现纠正的：原本写「前一版落在区间外 ⇒ 不是转折」，
但初始描述本身就是一个合法的「前一版」，所以那张卡**确实在转变**，只是转变前那一版是初始。
改成守更强的一句：**越过失效的 t0 落到初始**，而不是就近抓上一个有快照的时刻。

---

## 判别性测试（完成标准那一条）

`model.test.ts › narrowing the existence range › silences the versions that fall outside, and gives them back on widening`

1. 区间 `t0-t3`：t0 与 t3 上的版本都读得到；
2. 收成 `t1-t2`：`versionAt` 在 t0 退回初始描述、在 t3 退回 t2 那一版；
3. `expect(narrow.snapshots).toEqual(wide.snapshots)` —— **一个字都没删**；
4. 放宽回 `t0-t3`：不做任何恢复动作，两份版本自己回来。

第 2 步由 M1 守，第 4 步由 M8b / M8c 守，第 3 步是「没删」的直接断言。

界面那一路同样走完：`TreePicker.test.tsx › picker · 落在存在区间外的版本` 四条，
从「灰掉、点不动、各说各的理由」到「点了也真的取不到」再到「放宽回去自己回来」。
