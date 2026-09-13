# 波 4 · 时间轴接上写入 + 跨树 resetConfirmed —— 实现报告

分支 `wtw-fe-w4-timeline`，三个提交：

| 提交 | 内容 |
| --- | --- |
| `e850b3a` | 任务 A · 五个变更函数接上写入 |
| `0ffb346` | 任务 A 的守卫测试（`timeline.test.tsx`，29 条） |
| `25bf7c8` | 任务 B · `resetConfirmed()` 与 `reloadWork()` |

`npm run verify`：**23 文件 / 751 条全绿**（基线 22 / 714）。

> 中途见过两次「2 条超时失败、下一次又全绿」，失败的是 `VariantA` / `WorldWorkbench`
> 里各不相同的测试，都是 5000ms 超时。两次都发生在**变异脚本同时在跑另一个 vitest**
> 的时候；此后连跑四次全绿（`verify` 一次 + 单跑三次）。记在这里而不是抹掉：它是
> 机器争用，不是这一波引进来的，但下一个撞见的人值得先知道有过这回事。

---

## 任务 A

两个槽 `timeNodes`（`session.tsx:1327`）与 `chapterTimePoints`（`:1337`）从
`ReservedSlot` 翻成 live，**四片到此全部接线**。五个函数签名一律不变：

| 函数 | 形态 | 要点 |
| --- | --- | --- |
| `insertTimeNode` | `write` | 发**夹过之后**的 position（服务端对上界夹、对负数拒），id 同步返回 |
| `updateTimeNode` | `patch` | body 只有 `title` / `description`，**没有 `parentId` / `position`** |
| `relocateTimeNode` | `write` | `PUT /location`，目标父级 + 整组完整顺序；**腾空那一组的 position 一并补进已确认值** |
| `dissolveFolder` | `write` | `POST /dissolve`，另一条路由；快照与引用一律不碰 |
| `deleteTimeNode` | `queue.write`（多槽） | 四槽六样整体回滚 |

**全部默认回滚，一处都没传 `failureMode: "keep"`。**

### 删除的两份账

`deleted`（被删的时刻）与 `cleared`（只被清空一个字段、行还在的那些）**各对一次**，
不一致回 `cascade_mismatch`，不吞掉。

任务书写的是「拿 `cleared` 再清一次，应为幂等空操作」。**实现成了两份账相比**，
因为两者等价（前端清掉的恰好是它自己数出来的那一份，所以「再清一次是空操作」⇔
「两边数出来的是同一份」），而相比多看得见一个方向：**服务端清得比前端少**。
少的那半同样是数据在撒谎，只是撒在磁盘上——真去清第二遍看不出来。
两个方向各有一条测试（`timeline.test.tsx` 「多一个」/「少一个」）。

`GET /time-nodes/{id}/delete-impact` **没有调用**，确认框保持前端 `timePointUsage`
（design.md 5.3）。

### 三处防御性早退

`relocateTimeNode` / `dissolveFolder` / `deleteTimeNode` 在动作不成立时不发请求。
判据**拿模型函数的结果判，不把规则再写一遍**——`moveTimeNode` 对「父级不是文件夹」
「挪进自己的子树」是原样返回，服务端对同样两件事是 422，所以问「它到底挪过去了没有」
而不是重抄那两条规则。

---

## 任务 B

`writeQueue.resetConfirmed()`：四件一起做，**一个请求都不发**。
它**不碰任何一槽的 `confirmed`**——新包长什么样只有调用方知道。

`session.reloadWork(): Promise<boolean>`：
`GET /work` → `setWork` → `resetConfirmed()` → **七个槽逐个 commit 新值**。
读不回来就什么都不动、回 `false`，措辞由调用方给（链上那句横条讲的是写入，
这一次失败的是读；规格 4.1「任何一片都不许自己拼失败句子」）。

`work` 因此改为存在 state 里，prop 只是它的第一版。

### 顺带修掉的一个真问题

槽的**登记闭包**（`chapterTexts.read`、`beats.restore` 的章遍历、
`chapterTimePoints.read`、以及它调到的 `writeManuscript` 的章查找）捕获的是
**第一次渲染的 `work`**。平时无所谓——包不会变；`reloadWork()` 让它会变，
还原之后那些闭包会继续拿还原前的章去比对，而「哪几章对不上」正是它们要算的东西。
改走 `workRef`。

---

## 证伪：逐个打掉看红

`.trellis/spec/guides/can-this-check-fail.md`。**26 个变异，全部按预期变红**，
每一个都读过失败信息、确认指的是被测行为。

**任务 A（16 个）**：PATCH 带 `parentId`／移动只发被挪动的那一个／解散走 `DELETE`／
删除前不 flush／`confirm` 少 commit 四个槽各一次／`cleared` 不对账／对账整个去掉／
四个 `confirm` 各不推进已确认值／移动不补腾空那一组／插入位置原样转发。

**任务 B（10 个）**：`resetConfirmed` 四件各去掉一次（四次都红，且**各自只红自己
那一条**）／`reloadWork` 七个槽 commit 各去掉一次／不调 `resetConfirmed`／
读失败时照样清空。

### 第一轮有三条「绿得没有力量」，已修

1. **「移动 confirm 不补腾空那一组」全绿**——原断言挑的是 t0，它是 sf1 底下唯一
   一个，腾空后那一组是空的，**空集上的断言不可能失败**。改成挪 t1（腾空组仍有
   t2/sf3 要从 1、2 补成 0、1），并且**断言 position 而不是顺序**：两者排出来是同
   一串。
2. **「不调 resetConfirmed」全绿**——端到端那条在还原时合并器是空的、横条也没挂着，
   `resetConfirmed` 无事可做。改成还原前留一笔压在防抖里、外加一次失败的横条。
3. **「漏 commit 正文槽」全绿**——正文槽的 `restore` 不放回正文，只记下对不上的章，
   由节拍槽重排一个 job，而那个 job **压在合并器里**。断言在 flush 之前，问的是
   「这一瞬间发出去了没有」，答案永远是没有。改成 flush 之后再断言。

还原那条的假包**七个槽各改一样**：只改一片的话，「七个槽都要 commit」这句话就只有
那一片被守着。

---

## 两件要协调端定的事

### 1. `test-setup.ts` 的默认写入桩没有 `/time-nodes/` 分支（已提问，未授权改）

`deletionBody` 只认 concepts / relations / plan-nodes / text-refs。删时刻的 `DELETE`
只回 `{revision}`，被 `sendDeletion(path, true)` 判 `invalid_response`。**探针实测**：

```
writeError = 时间轴「南市火后」没能从包里删掉，刚才的改动已经还原。
             原因：服务返回了错误：删除响应里没有 revision 与 deleted。
t4 还在 = true      saveStatus = error
```

`TimelineWorkbench.test.tsx` 四处删除（`:174` / `:190` / `:434` / `:444`）今天仍绿，
**只因为断言是同步的、回滚落在其后**——正是 `test-setup.ts` 开头写着要防的那种
间歇性失败。`test-setup.ts` 不在本波的「只准动」清单里，所以没动。
建议照现有 plan-nodes 那条的形状加一个分支（`deleted` = 子树 id，`cleared` 按种子
的四组算），约 20 行。

### 2. 对账失败时那句话的「什么状态」是反的（跨波，不只时间轴）

`cascade_mismatch` 走的是「写入失败」这条路：回滚，横条说「刚才的改动已经还原」。
**但服务端确实删掉了**——包里没了，屏幕上放回来了，而那句话告诉作者「已还原」。
波 3 的 `deletePlanNode` 与卡片的删除同一形状。

改的话要动 `failureSentence` 的状态从句（按 `kind` 而不只按 `action` 分档），
影响三片，所以没有单为时间轴改——那正是规格 4.1 要防的分叉。**报出来，由协调端定
是否单开一片。**
