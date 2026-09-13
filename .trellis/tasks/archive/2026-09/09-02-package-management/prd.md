# 波2：包管理（新建包 / 切包）——只规划

父任务：`.trellis/tasks/archive/2026-09/09-02-new-work-and-chapter`

## 本任务这一轮**不实现**

只出 `prd.md` + `design.md`。**故意不写 `implement.md`** ——
这一波推翻一条明确写下来的架构决定，执行计划要等作者批了那条决定之后再写。
写在前面等于替作者把账认了。

## Goal

「新建作品入口」的第二个读法：作者能在界面里**造一个新的 `.navelstar` 包**、
并**在多个包之间切换**，不用回命令行敲 `python3 -m backend.seed`。

## Requirements

- R1　在界面里新建一个 `.navelstar` 包（今天只有 `python3 -m backend.seed <路径>`）。
- R2　在界面里切换当前包（今天只有启动参数 `create_app(default_package)`）。
- R3　切包之后，屏幕上的一切——包括**队列里还没落地的写入**——都对得上新包。

## 这一波要花的账（`design.md` 逐条摊开）

1. 前端**从不发 `?package=`** 这条决定被推翻。
2. 后端**只有开包，没有建包**路由。
3. 浏览器**没有文件对话框**。
4. 切包会把整个 `work` 换掉，而写入队列的闭包捕获的是**登记时那一刻**的 `work`。
5. 一条**已经写在 spec 里、点名等这一波的指令**：包路径不能继续走 query string
   （`.trellis/spec/backend/logging-guidelines.md:26`）。

## Acceptance Criteria

**本轮的验收对象是「规划产物」，不是代码：**

- [x] **AC1**　`design.md` 把上面 5 笔账逐条摊开，每一笔都给出**代价**和**至少两个选项**，（2026-09-13 核过勾上：`.trellis/tasks/archive/2026-09/09-02-package-management/design.md:45-126` 逐笔写出第 1–5 笔账、代价及至少两个选项；规划条款，无代码可变异。）
      不预设结论。
- [x] **AC2**　被推翻的那条决定，**原文引到**，并写清它当初为什么成立、现在为什么不成立。（2026-09-13 核过勾上：`.trellis/tasks/archive/2026-09/09-02-package-management/design.md:8-31` 引出原决定及合并前后两时期，`:113-129` 引出 spec 原文与当前代价，`:152-166` 记录作者裁决；规划条款，无代码可变异。）
      注意它分两个时期（`design.md` §0）：今天在本树上只是一个**行为**，
      写下来的那条理由长在 `the-agent-proposes` / `two-roots-integration` 的
      `frontend/src/api/settings.ts` 里，**合并之后才落进来**。
      开工前重新核一遍它在不在、在哪一行，别照着一个过期的行号引。
- [x] **AC3**　这份设计**单独**拿给作者批，**不并进波 1 的汇报**。（2026-09-13 核过勾上：`.trellis/tasks/archive/2026-09/09-02-package-management/design.md:147-155` 记录作者裁决后前提解除，`implement.md:7-17` 记录作者 2026-09-08 单独裁决「现在做，连 8.6 的洞一起封」及执行前置核对；规划条款，无代码可变异。）

## Constraints

1. **不许合 `main`。**
2. 本轮**不动一行产品代码**。
3. 波 1 岔路 A 的选择会改变这一波的成本 —— 见 `design.md` 第 4 节。
