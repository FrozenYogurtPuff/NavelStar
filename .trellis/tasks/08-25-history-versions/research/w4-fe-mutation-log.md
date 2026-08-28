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

---

# 第二轮（返修，对 `review-fe-01`）

必修 1（还原成功后作者拿不到反馈）与 5 处「不能红的检查」一并收掉，另按裁决改了抽屉的 kicker。

## 必修 1 的修法与它自己的检查

回执穿过重载：`reloadAfterRestore` 在 `reload()` 之前把那句话写进 `sessionStorage`，
`TopBar` 的 `RestoreNotice` 读出来显示一次并清掉，横幅上带一颗「打开历史版本」（撤销就在那儿）。
读是纯的、清在 effect 里——应用跑在 `StrictMode` 下，一个「读出来顺手删掉」的函数会让
「那句话显示不显示」**取决于 React 保留的是哪一次的结果**。

**第一版的检查是不能红的，自己抓到了**：只测「回执已经在 sessionStorage 里」到界面这一半，
把 `reloadAfterRestore` 里的 `stashRestoreNotice` 删掉，58 条照样全绿。
补了一条端到端（点还原 → 断言 `sessionStorage` 里有回执，`window.location.reload` 打桩成间谍），
它才真的红：`expected null not to be null`。

## 这一轮的变异

| # | 把什么改坏 | 哪条红了 | 失败信息 |
| --- | --- | --- | --- |
| A | `reloadAfterRestore` 不存回执就重载（＝返修前的行为） | 端到端那条 | `expected null not to be null` |
| B | 顶栏不渲染 `RestoreNotice` | 回执那两条 | `Unable to find an accessible element with the role "status"` |
| C | `entry.test` 的 `initialSurface` 换成 `"write"` | 「世界观页面上看不到…」 | `Unable to find … role "group" and name "版本轴"` —— 换对照之前这一条是全绿的 |
| D | 组件层文案混进单独的「版本」二字（含评审举的「正在读版本…」） | 防混第 4 条 · 组件层 | 把违规那一屏的整段文字原样打出来 |
| E | `versionTitle` 改成 `(v) => v.packageTitle`（评审的探针） | 防混第 5 条 | `expected [Array(8)] to deeply equal []`，首项 `"青绫抵司"` —— 换数据之前这一条也是全绿的 |

## 5 处不能红，逐条怎么修的

1. **阳性对照没有分辨力** → 改取只在世界观页出现的 `role="group" aria-label="版本轴"`。变异 C 证实。
2. **防混第 5 条的输入里没有时间点名** → 把 `version` 工厂的 `packageTitle` 一律喂成真的时间点名
   （「青绫抵司」）。选 `packageTitle` 而不是 `label` 是有讲究的：**`label` 是作者自己打的字**，
   他把一份存成「结案前夜」是他的自由，界面照原样显示不算违规；`packageTitle` 是系统填的，
   它透传到界面就是回归。变异 E 证实。
3. **钉住一句生产里画不出来的话** → 改成断言回执**被交给调用点**
   （`toHaveBeenCalledWith(restored, expect.stringContaining("可以再撤销回去"))`），
   再加上面那条端到端。
4. **`write_busy` 分支生产不可达** → **删掉那一支**，并在 `reasonOf` 上方写清为什么不该加回来
   （history 四条路由不经过 `_write_package`；且 502-504 一律被判成 `unreachable`）。
   同时把它从防混用例的输入里换成可达的 `invalid_response`。
5. **防混第 4 条不覆盖组件层** → 新增一条把面板六屏（读取中 / 列表 / 确认框可还原 / 确认框损坏 /
   空 / 不可用）的正文与 `aria-label` 整个扫一遍；横幅那两条文案在 `entry.test` 里另扫一次。
   下界：六屏都断言含「历史版本」，否则扫到空串的过滤器也会说「合规」。

## 教训

这一轮我用 `git checkout <file>` 去撤销一次变异，**把同一个文件里还没提交的新测试一起冲掉了**，
重写了一遍。变异验证一律用 `cp` 备份 / 还原，不要用会连带工作区改动一起丢的 git 命令。

## 一次没能复现的失败，如实记下

改完之后有**一次** `npm run verify` 报 `1 failed | 688 passed`。那一次我把输出 grep 掉了，
**没留下是哪一条**，此后 18 次连跑（`vitest run` ×13 + `npm run verify` ×5）全部 689/689。

不假装它没发生过。当时套件里唯一一处不确定因素是我新加的读取中那一屏用了**永不落定**的
`fetch` 桩——整个 `frontend` 里只有那一处这样写。已改成由测试放行的 promise：捕完那一屏就
`release(...)` 让它落定，不再留未决请求。改完变异仍能红（评审举的「正在读版本…」照样被抓）。

**这不等于「查清了」**：我只能说那是当时唯一可疑的构造，已经拆掉，且此后复跑没再出现。
如果复审再遇到，请把完整输出留下来——`grep` 掉失败详情正是我这次犯的错。
