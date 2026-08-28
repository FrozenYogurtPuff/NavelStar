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
