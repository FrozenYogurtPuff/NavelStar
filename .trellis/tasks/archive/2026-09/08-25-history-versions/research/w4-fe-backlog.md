# 历史版本界面 · 收口后的遗留（2 行 + 1 条归属未定）

来源：`review-fe-01.md` 第二轮复审。**行为缺陷 0 条**，两轮共 1 条必修 + 10 处装饰检查全部关闭。

## 1. 那次 `1 failed` 至今未定位、未复现

实现方改完时遇到过一次 `npm run verify` 报 `1 failed`，**输出被 grep 掉了，没留下是哪条**。

评审尽力查过，**查不出来**，而且它把「查过哪些地方」写清楚了：

- **98 次连跑 0 失败**：文件顺序随机 12 / 用例顺序随机 10 / CPU 压满 6 / 只跑 history 四文件 40 / 完整 verify 3 / `--no-isolate` 2 / 默认顺序加负载 25
- **8 条泄漏面逐条排除**：DOM 没清、全局桩没恢复、假时钟、`sessionStorage` 串用例、未落定 promise、随机 id 顺序、当前时钟断言、隐藏的未处理错误
- **两把尺子量余量**：RTL 异步等待压到 150ms 恰好红 1 条（`materials.test.tsx:132`，等的是 `MATERIAL_WRITE_DELAY=300`），**输出正是「1 failed | 688 passed」那一行**——但 400ms 全绿、余量 3.3×；`testTimeout` 压到 2000ms 全绿、1000ms 才红 3 条、余量至少 2.5×

**两处都不足以断言就是它，所以根因写成未知。**这个结论比「应该是时序问题」诚实。

**下次必须保留完整输出**（`--reporter=junit --outputFile`）。**这次查不下去的唯一原因，就是那一行里没有用例名。**

## 2. `restoreNotice.test.ts:78` 的用例名与实测不符

用例名说「取用本身就抛」，实测的却是「注入的 store 方法抛」——把 `storeOf` 的 `try/catch` 拆掉，那 7 条原样全绿。
**只加一条测试就能收，不动实现。**

## 3. 写作页「修订历史」抽屉的归属 —— 我定：不属于本树

评审两轮都问了这条。**裁决：**

- 本轮已做的：按防混第 4 条把 kicker `版本与恢复` 改成 `本章修订`（只改这一行）。
- **章级修订的真实实现不在本树范围**：`revisions` 至今是 `withMockedPanels` 的种子数据，
  五个面板（`revisions` / `context` / `candidates` / `analysis` / `thread`）里，本树只接手其中三个
  （`context` / `candidates` / `thread` 分别由波 2、波 3 落地）。
- **`revisions` 单独留桩，随「章级修订的真实实现」另立任务**。删 `withMockedPanels` 的时机因此不是波 3 收口，
  而是那个任务落地时——见 `08-25-the-agent-proposes/research/post-merge-audit.md` 第一节，**该处的结论按本条更新**。

## 评审确认成立、不必再验的

- `sessionStorage` 的失败面：取用本身抛、`setItem` 抛（配额）两种，**还原都照常成功**，
  `POST /restore` 发得出去、**`window.location.reload()` 照常被调用**——
  这条最关键：stash 要是抛了导致重载不发生，交接③那个窗口（在途写入落到新世界上）会重新打开。
  `error` / `unhandledrejection` 一次都没触发。
- StrictMode 下横幅正好一条、storage 确实被清（现有测试原本没有这条，评审补验了）。
