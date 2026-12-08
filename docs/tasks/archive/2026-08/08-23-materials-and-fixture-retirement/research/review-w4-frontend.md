# 波 4 前端评审：资料与 fixture 退场

评审分支：`bb-fe-w4-materials`（当前评审 worktree HEAD `c358bae`）  
评审日期：2026-08-25  
结论：**通过，无需返修**。

## 基线与验证

- 当前分支相对前一基线新增测试后：`502 passed`，基线为 `482 passed`，测试数只增不减。
- 已执行：`cd frontend && npm ci && npm run verify`。
- 结果：`api:check`、TypeScript typecheck、Vitest（16 files / 502 tests）、Vite build 全绿。
- 已起 Vite dev 并在浏览器实际打开：**端口 `30979`**，前端通过 `VITE_API_TARGET=http://127.0.0.1:31357` 连接 `bb-be-w4-materials` 的后端 sample 包；浏览器实际显示《巡夜录》、世界观页和资料页。另在无后端时确认页面显示“连不上本机服务”，不是静默白屏。
- `git diff --check` 无输出。

## 逐条结论

### ① 资料卡真的能改了：通过

- `frontend/src/variants/VariantA.tsx` 的 `MaterialCard` 已由 `defaultValue` 改为受控的 `value`，正文、标题、何时参考均有 `onChange`。
- `frontend/src/session.tsx` 已有 `insertMaterial`、`updateMaterial`、`deleteMaterial` 与 `flushMaterialWrites`，并通过 `frontend/src/api/writes.ts` 调用 POST/PATCH/DELETE。
- 写入形态符合要求：先更新本地状态，再按队列发送；成功更新 revision/confirmed state；失败恢复已确认的资料快照并通过 `WriteErrorNotice` 提示。测试覆盖正文失败回滚、创建失败回滚、删除失败恢复、网络不可达及 503 代理错误；实际浏览器也确认资料列表、详情和入口可用。
- 已有新建/删除入口；空资料列表下显示 `EmptyMaterialPane` 且不显示删除按钮。
- **没有小问题。**

### ② 只接了资料这一片：通过

- `session.tsx` 的注释和实现均保持其余正文、节拍、计划、时间轴、设定/关系等变更函数为本地内存更新；本次新增的写 API 只被资料路径调用。
- `grep` 与 diff 检查未发现其他 slice 偷接写入。
- **没有小问题。**

### ③ fixture 退出运行路径（收窄判据）：通过

实测 grep（排除 `.test.*` 后）：

```text
frontend/src/session.tsx:18:import { work as sampleWork } from "./fixture";
```

这一个 import 只被 `withMockedPanels` 与 `withDeferredCards` 使用；两函数均仍在且职责清楚。除此之外运行路径没有 fixture import；`frontend/src/stressFixture.ts` 已删除；运行代码没有 `?fixture=stress` 分支。测试中的 fixture import 与 `session.test.tsx` 对 `?fixture=stress` 的回归测试不属于运行路径，符合收窄后的判据。

- **没有小问题。**

### ④ 两个临时函数没被动：通过

`withMockedPanels` 仍提供五个假面板（`revisions/context/candidates/analysis/thread`），`withDeferredCards` 仍提供设定/关系卡；本波没有删除、复制或改变其职责。与 design 2.0 的刻意混合状态一致。

- **没有小问题。**

### ⑤ 空包白屏记录是否够派工：通过，且不作为本波缺陷

`research/empty-package-blocks-ui.md` 足够直接派工，包含：

- 空包生成、后端启动、前端代理配置和打开 URL 的复现步骤；
- 七个 fixture 年代写死 id 逐个列出：`chapterId=c3`、`lineId=l1`、`nodeId=n3`、`relationId=rel1`、`conceptId=k1`、`materialId=m2`、`candidateId=v1`；
- 第一个崩点：`chapterOf` 返回 undefined 后 `useChapter` 读取 `loadedChapter.id`，并说明错误组件为 `WriteSurface`；
- 影响面：创作、故事计划、时间轴；资料页不受影响，并说明设定页已有空态；
- 修法建议：默认值取首项或 null、修正查找函数返回类型、三页空态、新增空作品测试；
- 明写这是**既有缺陷**，只是本波首次因空包可达而暴露；同时明确不要用 error boundary 掩盖。

- **没有小问题。**

### ⑥ 测试能证伪：通过

新增 `frontend/src/materials.test.tsx` 的测试不是恒真断言：它们用 stub fetch 检查具体 method、URL、请求 body、ULID、位置、乐观列表变化、失败回滚和错误提示；`session.test.tsx` 也验证 `?fixture=stress` 仍读取服务。故意让对应写调用或回滚逻辑缺失会使这些断言失败，满足 mutation-backed 评审要求。

- **没有小问题。**

## 评审决策记录

1. 按协调端收窄后的 fixture 判据评审，保留 `session.tsx` 中仅服务于两个已备案临时函数的 fixture import，不将其判为缺陷。
2. 按协调端裁定不把空包创作/计划/时间轴白屏列入本波返修；只检查派工记录完整性，记录内容足够。
3. 认定前端本次仅连接资料写入，其他变更函数保持纯内存，不扩大本波范围。
4. 认定 502 tests 相对 482 baseline 为只增不减，验证和浏览器实测均通过，因此本轮无返修意见。
