# 资料持久化与 fixture 退场

父任务：[`08-23-backend-backfill`](../08-23-backend-backfill/prd.md)　对应 `docs/frontend-roadmap.md:58` 切片 6 的收尾。

## 顺序

**最后一个 child。** 需要前面四条都落地——「fixture 退出运行路径」这件事，只有在所有对象都有真实来源之后才能真正做到。

## Goal

两件事：把世界观页那个「能打字但存不下」的资料卡补成真的；把 `fixture.ts` / `stressFixture.ts` 从运行路径里彻底摘掉。

## 关于资料卡：这是本树唯一一处多走的一步

`VariantA.tsx:972` 的 `<textarea defaultValue={material.body}>` 是**非受控且没有 `onChange`**，`session.tsx` 里也没有任何 material 变更函数——也就是说资料卡的写入**在前端就没实现**，严格说不属于「给已实现的前端功能补后端」。

本树仍然把它补上，理由：字段只有三个（`types.ts:153-158`），没有时态、没有树、没有跨对象引用，补齐成本远小于让这个 textarea 长期骗作者——它现在看起来能改，实际一刷新就没。这一步已在父任务 prd 能力清单 #36 备案，**用户 2026-08-23 已同意**（原话「B5要补」）。

## Requirements

### 后端

- `material` 表 CRUD：新建、改标题 / 何时参考 / 正文、删除、重排。
- 作品元信息读写：`work.title`。`packageName` 仍是派生值，不入库（父任务 design 1.3）。
- 新建空包时的种子数据入口：让 `fixture.ts` 里那部作品能作为「示例包」被生成出来，供开发与测试用。

### 前端

- 世界观页资料详情：textarea 改成受控 + 写入；补上新建 / 删除资料卡的入口。
- `session.tsx` 增加 material 变更函数，形态与其余保持一致（乐观更新 + 失败回滚）。
- **`session.tsx:16-20` 那段运行时 `?fixture=stress` 分支删掉**，改成「后端加载一个压力测试种子包」。
- 运行路径不再 import `fixture.ts` / `stressFixture.ts`；两者只留给测试与种子生成。
- `types.ts` 里 `Work` 的 `revisions` / `context` / `candidates` / `analysis` / `thread`（`:207-211`）——本树不为它们建表。本 child 决定它们在 DTO 里怎么表示（给空数组，还是从 `Work` 里暂时摘出去），并把选择写进父任务 design。**无论选哪个，都不建表。**

## Acceptance Criteria

- [ ] 新建资料卡、改标题 / 何时参考 / 正文、删除，逐项重开后仍正确。
- [ ] 世界观页的资料 textarea 不再是非受控的 `defaultValue`；改完确实存下来了。
- [ ] `grep -rn "fixture" frontend/src --include='*.tsx' --include='*.ts'` 的结果里，**运行路径**（非 `.test.` 文件）不再出现 import，**`withMockedPanels` / `withDeferredCards` 这两个已备案的临时函数除外**。

  判据于 2026-08-25 收窄，协调端裁定。原判据是代理指标，它代理的真实目标——「应用读的是包，不是写死的假数据」——已经达成：作品来自 `GET /work`，剩下的那一处 `session.tsx` → `fixture.ts` 只喂这两个垫片，垫的是后端还不拥有的数据（五个假面板无表，设定/关系卡归 `08-15` 且后端已推迟）。把种子值复制进第二个模块能让 grep 字面全绿，代价是种子数据出现两份、`08-15` 那天要记得删两处——正是本树一路在拒绝的「两个真相」。留在原地，则 `08-15` 删掉这两个函数那天，这条 import 跟着一起消失。
- [ ] `?fixture=stress` 不再是前端运行时分支；压力规模改由种子包提供，且仍能开出约 240 个时间点的作品。

  `frontend/src/stressFixture.ts` 于 2026-08-25 删除：删掉运行时分支后它零 import、零测试引用，而后端 `storage.py` 的 `stress_seed()` 已用 Python 重写同一份数据。压力数据现在唯一的来源是后端种子，前端不再有副本。
- [ ] ~~新建一个空包，能得到可用的空作品~~；用示例种子生成一个包，得到「巡夜录」。

  **这一条于 2026-08-25 收窄，协调端裁定**（原文划掉部分即收窄前的写法，留着是为了看得出它被改过）。原写法跨了本 child 的边界。现在分成两半：

  - **本 child 负责**：后端能建出结构正确的空包（`python3 -m backend.seed <path>`，不带 `--sample`），以及**资料这一片的空态**（`EmptyMaterialPane`，无卡时不出现「删除资料」）。两者都已达成。
  - **移出本 child**：**前端在空作品下可用**。空包打开后整页白屏，根因是 `session.tsx` 里七个 fixture 年代写死的初始选中 id，崩在创作 / 计划 / 时间轴三页，与资料无关。这是既有缺陷，**本波是第一次让它变得可达**（在此之前没有「空包」这种东西可开）。要动那三页的默认选中与空态，另排一条线。可直接派工的记录见 [`research/empty-package-blocks-ui.md`](./research/empty-package-blocks-ui.md)。
- [ ] 父任务 prd 的「跨 child 验收标准」10 条全部可以在此时逐条走通——本 child 收尾时由父任务验收。
- [ ] 前后端验证命令全绿。
