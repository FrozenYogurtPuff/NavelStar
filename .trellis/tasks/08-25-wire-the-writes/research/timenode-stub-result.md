# 补 `test-setup.ts` 的 `/time-nodes/` 删除分支 · 交付

```
分支  wtw-fe-timenode-stub    base  wire-the-writes    动到的文件  2 个（都在准许范围内）
```

`frontend/src/api/writes.ts` 一行未改。`git diff --name-only` 只有：

```
frontend/src/test-setup.ts
frontend/src/variants/TimelineWorkbench.test.tsx
```

## 做了什么

**桩**（`test-setup.ts`）：照 `plan-nodes` 那条分支的形状补了 `/time-nodes/`。
`deleted` 走 `sampleWork.timeNodes` 取整棵子树；`cleared` 按种子真数四组——
计划节点的对应时间 / 对应正文的对应时间 / 章的钉住 / 卡片的快照与存在区间，
形状用从后端 schema 生成的 `ClearedRefs` 钉住（后端加一组、改个名，这里当场编译红）。
`cards` 的键是 `kind:id`，同 `session.tsx` 的 `clearedAccount`。
原有的长注释一句未删；新分支按同样口径补了它自己的边界说明。

**断言**（`TimelineWorkbench.test.tsx`）：四处删除全部改成 `async`，
先 `await settled()`（等顶栏那颗点离开「保存中」——`writeQueue.ts:443` 是同步推的这一档），
再断言 `writeErrorText()` 为 `null`。取横条的 `textContent` 而不是元素本身，
是为了红的时候失败信息里直接印出那句话。

## 实测：三条变异各自变红的是谁

命令：`cd frontend && npx vitest run src/variants/TimelineWorkbench.test.tsx`
（基线：43 passed。全量 `npm run verify`：23 files / 758 tests 全绿 + typecheck + api:check + build。）

| 变异 | 红 | 失败信息 |
| --- | --- | --- |
| 新分支整条删掉（回到 `return null`） | **4 条** | `删除响应里没有 revision 与 deleted` |
| `deleted` 只回它自己一条（不含子树） | **1 条**（删文件夹那条） | `删掉的时刻：服务端是 sf3，这边清掉的是 sf3、t3、t4、t5` |
| `cleared` 四组全填空 | **2 条** | `计划节点的对应时间：服务端清空的是（无），这边清空的是 n3；…卡片…concept:k1、concept:k3、concept:k5、relation:rel1` |

## 两处与任务书对不上的地方（都已按事实处理）

**1. 「四条删除测试」里有一条按构造不可能被这个变异打红。**
`:174` 那条（`spells out the damage…`）的 `window.confirm` 桩回的是 `false`，
所以它**一个请求都不发**——桩回什么它都看不见。它的红要靠另一种变异。
所以那一条改成问「有没有 DELETE 发出去」，并单独验过：
把组件的 `if (window.confirm(...))` 改成 `|| true`，它当场红，信息是
`expected [ '/api/time-nodes/t3' ] to deeply equal []`（探针，已还原，组件未提交任何改动）。

**2. 「`deleted` 不含子树」原本没有任何测试看得见。**
`:174/:190/:434/:444` 删的全是**叶子时刻**——一个没有子节点的时刻，整棵子树就是它自己。
所以补了一条 `takes the moments inside a folder down with it`：
选中「青绫案发」（sf3，里面压着 t3/t4/t5），走「连内容删除」。
它是上表第二行唯一的那条红。

**净结果仍是 4 条红**，只是那四条不是原来的四个点击点：
删叶子时刻 1 条 + 两条「全部删除」+ 新补的删文件夹 1 条；取消那条另有自己的变异。

## 一件与本任务无关、但顺手撞见的事（未动手）

`TimelineWorkbench.test.tsx:122` 那条改名测试留了一笔**防抖里的 `PATCH`**
（`{"title":"卷三"}`），它会落在后面某条测试的 `fetch` 桩上（桩是每条测试各装一个）。
所以「取消」那条断言写的是「没有 DELETE 发出去」，而不是「一个请求都没发过」——
后者会随测试顺序时红时绿。跨测试泄漏本身没碰，不在准许改动的范围里。
