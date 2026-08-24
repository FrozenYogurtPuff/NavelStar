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
- [ ] **除 `withMockedPanels` / `withDeferredCards` 这两个已备案的临时函数外**，运行路径（非 `.test.` 文件）不再 import fixture。

  > 判据 2026-08-25 收窄。原文是「运行路径不再出现 import」，那是个**代理指标**，代理的真实目标是「应用读的是包，不是写死的假数据」——那个目标由 `GET /work` 已经达成。剩下 `session.tsx` 那一处 import 只喂那两个垫片，垫的是后端还不拥有的数据（概念/关系归 `08-15`，五个假面板的界面本身还没做）。
  >
  > 保留它而不是复制一份种子数据，是为了让 `08-15` 删掉那两个函数那天，**这条 import 跟着一起消失**，不留第二处要记得删的地方。
- [ ] `?fixture=stress` 不再是前端运行时分支；压力规模改由种子包提供，且仍能开出约 240 个时间点的作品。
- [ ] 新建一个空包，能得到可用的空作品；用示例种子生成一个包，得到「巡夜录」。
- [ ] 父任务 prd 的「跨 child 验收标准」10 条全部可以在此时逐条走通——本 child 收尾时由父任务验收。
- [ ] 前后端验证命令全绿。
