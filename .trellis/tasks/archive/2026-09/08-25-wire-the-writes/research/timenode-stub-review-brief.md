# 补 time-nodes 删除桩 · 评审任务书

```
worktree/分支  wtw-fe-timenode-stub-review    base  wtw-fe-timenode-stub    agent  pi    被评  4aae85e
```

这是一条**只动测试与测试桩**的小线（`test-setup.ts` + `TimelineWorkbench.test.tsx`，
`writes.ts` 一行未改）。它修的是一个**红不可达**的问题——四条删除测试原本绿，
绿的原因和它们问的事情无关。所以**本次评审的全部重量都在「红现在真的可达了吗」**。

## 开工前

1. `python3 ./.trellis/scripts/task.py start 08-25-wire-the-writes`
2. 补 `.trellis/.developer`（被 gitignore）：`name=froyo` / `initialized_at=<ISO8601>`
3. `cd frontend && npm ci`
4. 读三样：
   - 决策原文 `git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/coordinator-decisions.md`（**B6 段**）
   - 我给的任务书 `git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/timenode-stub-brief.md`
   - **实现者的交付报告** `.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/timenode-stub-result.md`（在被评分支上）
5. 改动：`git diff daa1b6e 4aae85e`

## 必须自己重跑的三条变异（不许信表）

| 变异 | 实现者报的红 |
| --- | --- |
| 新分支整条删掉（回到 `return null`） | 4 条，`删除响应里没有 revision 与 deleted` |
| `deleted` 只回它自己一条（不含子树） | 1 条（删文件夹那条），报出两边 id 列表 |
| `cleared` 四组全填空 | 2 条 |

**跑不出红的每一条都是 finding。** 红不可达的绿不是信息
（`.trellis/spec/guides/can-this-check-fail.md`）。

## 实现者做了两处偏离任务书的判断，**这两处是本次评审的核心**

**偏离 1 —— `:174` 那条按构造不可能被桩变异打红。**
它说该条的 `window.confirm` 桩回 `false`，因此**一个请求都不发**，桩回什么它都看不见；
于是把断言改成问「有没有 DELETE 发出去」，并用一个**组件探针**（把 `if (window.confirm(...))`
改成 `|| true`）验过红可达，探针已还原、组件未提交任何改动。

**你要独立验证的**：① `confirm` 回 `false` 时确实不发请求——**自己看代码确认，不要只信报告**；
② 改后的断言**确实有红可达的路径**，自己复现那个探针；③ 组件代码确实一行未改
（`git diff daa1b6e 4aae85e --name-only` 只应有两个文件加一份报告）。

**偏离 2 —— 「`deleted` 不含子树」原本没有任何测试看得见**，因为 `:174/:190/:434/:444`
删的全是**叶子时刻**（子树就是它自己）。于是补了一条删文件夹 `sf3`（内含 t3/t4/t5）、
走「连内容删除」的测试。

**你要独立验证的**：① 那四处删的确实都是叶子——**自己去种子里核**；
② 新补的那条确实是第二行变异唯一的红。

**如果你认为这两处判断有一处是错的,那就是 finding。** 但**判断本身正确却与我的任务书不符,
不是 finding**——任务书是我按当时掌握的事实写的,事实不对以事实为准。

## 还要看的三处

- [ ] **`cleared` 的四组数对不对**。`writes.ts:47` 列的是：计划节点 / 对应正文 / 钉在该时刻的章 /
      卡片快照。实现者说按种子真数算,并用生成的 `ClearedRefs` 钉住形状(后端改了当场编译红)。
      **自己拿种子数一遍**,数错了等于把一种失败换成另一种。
- [ ] **原有那几段解释边界的长注释一句没丢**,且新分支补了自己的边界说明。
- [ ] **`await settled()` 等的是对的东西**。实现者说它等顶栏那颗点离开「保存中」
      (`writeQueue.ts:443` 是同步推的这一档)。如果这个等待本身可能提前返回,
      那四条断言就又回到了「怎么改都绿」——**这是本线最要命的地方,重点看**。

## 实现者顺手报了一件与本任务无关的事（不要动手）

`TimelineWorkbench.test.tsx:122` 那条改名测试留了一笔防抖里的 `PATCH`,会落到后面某条测试的
`fetch` 桩上。它**没碰**,只是把「取消」那条的断言写成「没有 DELETE 发出去」而不是
「一个请求都没发过」以避开。**你也不要碰**,确认它确实没碰即可;要不要修由协调端另定。

## 你不做的事

- **评审者不改代码,一行都不改。** findings 回给实现者返修,你复评。
- **不要合并、不要推 `main`、不要碰 `wire-the-writes`。**
- **禁止执行** `orca orchestration run-create` / `run-use` / `run-current`——`run-use` 会静默
  顶掉协调端的 Run 绑定且没有任何提示。

## 与你无关的报错：抄一句报上去,别动手

判据一句话：**这条报错是不是你被派来做的那件事？** 不是的话**抄一句原文报上来,接着干自己的活**。
不要 kill 进程、不要跑修复命令、不要重启任何东西。**抄原文,别转述。**

## 交付

- 验证命令：`cd frontend && npm run verify`（基线应为 23 files / 758 tests + build）
- **上浮只传路径 / 状态 / 决策 / blocker,10 行以内。** 不要贴代码、diff、终端日志、测试输出。
- **报告写进文件并 `git commit` 到你自己这条分支**——留在 worktree 里没提交的东西,树外看不见。
- `worker_done` 发不出去**不要反复重试**：结论写进终端,**第一行写提交 hash**,然后停下。
- 结论只有两种：**通过**,或**需返修 + 逐条 finding（文件:行 + 为什么 + 建议）**。
