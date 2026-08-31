# `4aae85e` · time-nodes 删除桩评审

## 结论

**通过。** 未发现需返修项。

评审范围：`daa1b6e..4aae85e`。实现提交只改了两份获准的前端测试文件，并新增实现者交付报告；`frontend/src/api/writes.ts`、组件实现与写入队列均未改。

## 核心核验

### 1. 三条规定变异均能独立打红

定向命令：`cd frontend && npx vitest run src/variants/TimelineWorkbench.test.tsx`。

| 变异 | 实测结果 | 判断 |
| --- | --- | --- |
| 删除 `/time-nodes/` 整条默认桩分支，退回只返回 `{revision}` | **4 红 / 39 绿**；四条分别是删叶子、删文件夹、两条“全部删除”，失败横条均指出“删除响应里没有 revision 与 deleted” | 通过 |
| `deleted` 只返回请求目标自身，不含子树 | **1 红 / 42 绿**；仅 `takes the moments inside a folder down with it` 红，失败信息列出“服务端是 sf3，这边清掉的是 sf3、t3、t4、t5” | 通过 |
| `cleared` 四组全置空 | **2 红 / 41 绿**；删 `t3` 与删 `sf3` 两条红，失败信息逐组列出服务端空账与客户端真实 ID | 通过 |

所有临时变异均已还原，工作树中未留下实现文件改动。

### 2. 两处偏离任务书的判断成立

- `TimelineWorkbench.tsx` 的叶子删除入口明确由 `if (window.confirm(...))` 包住；`confirm=false` 时不会调用 `session.deleteTimeNode`。把该条件临时改成 `window.confirm(...) || true` 后，取消测试独立变红：收到 `['/api/time-nodes/t3']`，期望 `[]`。说明新的 DELETE 请求断言有真实红路径。
- 种子中 `t3/t4/t5` 均为叶子；原有叶子删除和两条“新建后全部删除”都无法观察“子树漏删”。`sf3` 的直接子项为 `t3/t4/t5`，新增的文件夹删除测试正是 `deleted` 漏子树变异唯一打红者。

### 3. `cleared` 四组按种子真数正确

- 删 `t3`：`planNodes=[n3]`，`textRefs=[ref-n8-3]`，`chapters=[c3]`，`cards=[concept:k1, concept:k3, concept:k5, relation:rel1]`。
- 删 `sf3` 子树：`planNodes=[n3,n4,n6,n8]`，`textRefs=[ref-n8-3,ref-n8-4]`，`chapters=[c3]`，卡片组同上。
- 桩的计算口径与 `session.tsx` 的 `clearedAccount` 一致：快照键、`existsFrom`、`existsUntil` 任一命中均计入卡片账；卡片 ID 使用 `kind:id`。

### 4. 等待点与注释

- `queue.submit()` 在排入链时同步推送 `saving`；每笔请求在 `finally` 中减少 `outstanding`，仅在 `outstanding===0 && pending.size===0 && !failed` 时推送 `saved`，失败则推送 `error`。因此 `settled()` 等待顶栏离开“保存中”能够覆盖成功或回滚收场；批量两笔删除也会等到两笔都结束。
- 取消测试本身不会进入“保存中”，但其关键证据是 DELETE 调用列表，且组件探针已证明该断言可红，不依赖这个等待制造证据。
- 原有默认桩关于“按种子计算、看不见测试临时数据”的边界长注释保留；新 time-node 分支补了同口径说明。
- 实现者提到的改名测试遗留防抖 `PATCH` 未被本提交处理；取消断言仅过滤 DELETE，符合本次边界。

## 验证

- 定向基线：`43 passed`。
- 全量：`cd frontend && npm run verify`：OpenAPI schema check、TypeScript、**23 files / 758 tests**、Vite build 全部通过。
