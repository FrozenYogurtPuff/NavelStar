# 波 1 前端：我自己做的决策

给交叉评审。design 与 `dto-vs-types-ts.md` 写死的部分不在这里；这里只列**没写死、由我定**的，以及**发现但没改**的。

分支 `bb-fe-w1-work-read`，base `backend-backfill`（`7974db2`），一个 commit `5285eea`。只动了 `frontend/**` 和本任务目录。

## 两条上报了但没等到答复

`orca orchestration ask` 发出后 **两次超时**（900s + 1800s），协调端没有回。两条我都取了「不倒退、且答案回来时改动最小」的一侧，各自都是一处具名函数或一行。

### 一、交付物 #4 被后端挡住 —— 取了 B

`backend/app.py` 的 `get_work` 是 `-> dict[str, Any]`，全 `backend/` 零 Pydantic 模型，所以 `/openapi.json` 里 `/work` 的 200 响应是无结构开放对象，生成出来的 DTO 是 `{ [key: string]: unknown }`——**任何 `Work` 都满足它，漂移检测恒为零**。

我做的：生成链、`npm run api:generate`、`npm run api:check`（已验证：手改一个字符就失败）、`npm run verify` 全部建起来；`src/api/contract.ts` 里放了 design 3.5 要的那条断言（今天恒真），外加一条**绊线**——它只在 DTO 仍无结构时成立，后端一加响应模型就当场编译失败。完整记录见 [`openapi-dto-gap.md`](./openapi-dto-gap.md)。

**这是后端要补的东西，按分工我没有改 `backend/`。**

### 二、`concepts` / `relations` 恒为 `[]` —— 取了 B（继续从种子取）

切到后端后这两个恒为空（`08-15` 的后端已推迟）。**空的时候「世界观」页整页白屏**：`WorldWorkbench` 把 `undefined` 传给了 `ConceptCard`（`currentWork.concepts.find(...) ?? currentWork.concepts[0]` 的类型是骗人的）。

所以我做了两件事，任一答案都不倒退：

1. `withDeferredCards()` —— 和那五个假面板一样，暂时继续从种子取，设定页保持现状。要改成后端的 `[]`，删掉这一个函数调用即可。
2. **修掉白屏**——空列表时渲染一个空态。这个崩溃**改动之前就存在**（把卡片全删光就会触发），我的改动只是让它变成启动态。

## 自己定的（不需要拍板，记账用）

| # | 决策 | 为什么 |
| --- | --- | --- |
| 1 | `SessionProvider` 拆成「载入壳 + 状态体」，并加一个可选 `work` prop | 组件测试同步渲染、不发请求。**没有放松任何断言**，只是把作品显式交进去 |
| 2 | 段落对齐的那一遍搬进 `fixture.ts` | design 1.3 只说读取路径不许再跑，没说搬去哪。fixture 现在把自己的种子规格化成真正的 `Work`（位置来自数组下标、颜色/尾随取默认、范围跑一次对齐），行为逐行照搬 |
| 3 | fixture 里手写的 `wordCount`（2840/3120/1860）删掉，改成 `text.length` | 服务端就是这么算的；两处口径不能不一样。无任何测试断言过这三个数 |
| 4 | 三个旁路 Record **完全**收敛，从 `Session` 类型里删除 | 它们存在的唯一理由是 `Beat` 装不下。连带：`pickers.ts` / `model.ts` 排序从 `a.start` 改成 `a.position`（`start` 已不存在，而 `position` 正是后端保证的），picker 的「N 字」提示从旧 fixture 偏移变成实时范围 |
| 5 | `revisions`/`context`/`candidates`/`analysis`/`thread` 继续从种子取 | design 1.4 允许「种子或空数组」二选一；取不倒退的那个。一个具名函数 `withMockedPanels` |
| 6 | dev proxy `/api` → `127.0.0.1:8000`，并让它在上游没起来时回 503 | 不然「后端没起来」在界面上显示成「服务返回了 500」。客户端把 502/503/504 一并读成「连不上」 |
| 7 | 加了一个依赖：`openapi-typescript`（devDependency） | 手写 OpenAPI→TS 生成器不合理。ULID 按要求零依赖，`ids.ts` 八十行 |
| 8 | `k-new-*` / `rel-new-*` 也换成 ULID | 是 `08-15` 的领域，但发号在 `session.tsx`，同样的跨会话必撞 |
| 9 | 节拍调色板去重 | 原来在 `session.tsx` 和 `PlainTextManuscript.tsx` 各有一份，现在只在 `manuscript.ts` 的 `defaultBeatColor` |
| 10 | CI 校验落成 `npm run verify` | **仓库里根本没有任何 CI 配置**，而 `.github/**` 不在我的可动范围。`verify = api:check && typecheck && test:run && build`，谁建 CI 就跑这一条 |

## 测试

320 → **326**，全绿。没有放松任何既有断言。新增覆盖：ULID（形状/唯一/同毫秒单调）、API 客户端（六种失败各自可分辨）、载入壳（loading / 连不上 / 409 / 直接传 work / `?fixture=stress` 不发请求 / **读取路径不再对齐**）、以及节拍变更函数——**后者改动前一行覆盖都没有**，而我把它们全重写了。

`model.test.ts` 里那条「orders beats by their position in the text」改成了「by their own position」：数组仍然是乱序的，断言仍然是 early 必须排在 late 之前，只是权威从字符偏移换成了 `position` 字段。

## 发现但没改

- **后端没有响应模型**（见上，已上报）。
- `frontend/src/chronology.ts` 在 `git diff` 里显示成 binary：里面有一个 `"\0initial"` 的哨兵键，NUL 字节是**改动前就有的**、且是有意的。没动。
- 初始选中项仍是硬编码的 fixture id（`chapterId: "c3"`、`conceptId: "k1"` 等）。对种子包正好对得上；换一个任意包时 `chapterOf` 会退到第一章，卡片 id 悬空但不崩。本波不做「自动选第一个」的策略。

## 人工验证（后端真跑、浏览器真开）

包里的《巡夜录》：**8 章、2 卷、6 节拍、10 个时间节点（含空文件夹 `sf4`）、2 条线、8 个计划节点（`n8` 显示「第 3 / 5 处」）、2 张资料卡**，创作 / 故事计划 / 世界观三个面都无 console 报错。

改包内数据（章标题、作品名）→ 重启服务 → 点「重试」→ 界面跟着变；`packageName` 不随作品名走（它由目录名派生）。后端关掉 → 「连不上本机服务」并给出启动命令；指向不存在的包 → 「找不到那个项目包」；`schema_version` 改成 99 → 「这个包比本程序新」。三种互相可分辨，均不白屏。
