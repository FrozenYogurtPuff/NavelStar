# 递给 `wire-the-writes` 的单：writeQueue 缺一个队列级「整体替换已确认状态」

提出方：`the-agent-proposes` 波 2（`tap-fe-w4-history`）
**走 CONTROL 路由，本树不直接联系 wtw。**
依据：写入规格 `write-path-contract.md` §6.6「缺东西就扩它、不要 fork 它，扩之前先 ask」。

## 为什么需要

全局历史版本的「还原」把整个 `work.sqlite3` 换成另一版。还原之后，前端那条写入链手里攥着的
**「已确认状态」属于还原前的世界**。不换掉的话，**下一次写入失败回滚会把还原前的内容写回去**——
作者刚还原的东西被悄悄覆盖，而且没有任何提示。

## 今天缺什么（`tap-fe-w4-history` 核过的现状）

`frontend/src/api/writeQueue.ts` 只有**槽级** `slot.commit(next)` 逐槽推进，没有队列级入口。

**而且光换值不够。**在途请求与合并器里待发的那些，都是**对着还原前状态算出来的**：

- `epoch += 1` 作废它们（否则它们会落到新世界上）
- 清合并器里待发的 patch
- 清 `keepFailed`（正文那两处 `"keep"` 的残留）
- 收起错误横条（它说的是还原前那次失败）

四件事缺任何一件，这条不变量就不成立。

## 建议的形状（由 wtw 定，本树不越界实现）

```ts
// writeQueue.ts
resetConfirmed(): void   // epoch+1 / 清合并器 / 清 keepFailed / 收横条。不发任何请求。
```

配套还需要 `session.tsx` 暴露一个 `reloadWork()`：重新 `GET /work` → `setWork` → `resetConfirmed()` → 各槽 `commit` 新值。
今天触发重载的是 `LoadedSessionProvider`（`attempt` + `fetchWork`），`Session` 类型里没有出口，`VariantA` 在 Provider 内部够不着。

## 本树当前怎么接的（临时，不阻塞 wtw）

**还原成功后整页重载。**进程重来 ⇒ 上述四件事全部天然重置，这条不变量今天成立。
调用点有注释写明：为什么是重载、它凭什么正确、将来换成 `resetConfirmed()` 时改哪一行。

**所以这张单不紧急，但它是必须的**：整页重载是副作用不是表达；哪天有人加一条不重载的还原路径，
这条不变量会静默失效，而且不会有任何东西变红。

## 需要 CONTROL 决定的

wtw 接不接、什么时候接。接的话本树在它落地后把那一行重载换掉；不接的话本树保持重载并把这张单转成遗留条目。

---

## 结果：接了，落在 wtw 的波 4（时间轴），不延后

2026-08-28 经 CONTROL 路由，`wire-the-writes` 答复。它自己核过两条现状（`writeQueue.ts:133-150` 没有队列级入口；
重载由 `LoadedSessionProvider` 的 `setAttempt` 触发，`session.tsx:465/484/491`，`Session` 类型上没有出口），确认属实。

**它把理由推得比我们远一层，这一层是本树看不到的：**

> 波 4 正是把最后两个 `ReservedSlot`（timeNodes / chapterTimePoints）翻成 live 的那一波。今天只有 3 个槽是活的，
> 波 4 之后全部都活。而「已确认状态属于还原前的世界」这条风险的**爆炸半径正比于活槽数量**——
> **波 4 会让这个洞从「打回三片」变成「打回整部作品」。**

所以它该在波 4 **一起**做，不是波 4 之后补。

它定死了两点：

1. `resetConfirmed()` 是**队列级**，加在 `WriteQueue` 上，不是某个槽的方法——epoch、合并器、keepFailed、横条全是队列级的东西。
2. 配一条**能证伪**的测试：制造「还原后紧接一次写入失败」，断言回滚**不会**把还原前的内容写回去；
   把 `resetConfirmed` 里的四件事**逐件去掉各一次**，每次那条测试都必须红。
   ——「缺任何一件不变量就不成立」这句话，唯一能证明它的方式就是逐件打掉看它红。

## 对本树的影响

- **不转成遗留条目。**
- 波 2 的整页重载**保留**，调用点那句注释也保留，并在注释里点名：`reloadWork()` 由 `wire-the-writes` 波 4 提供，落地后把这一行换成调它。
- 换的时机由 CONTROL 通知。
