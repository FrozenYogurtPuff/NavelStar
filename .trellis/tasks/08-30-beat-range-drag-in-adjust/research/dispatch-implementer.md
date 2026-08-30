# 波5 实现派工单（FE 实现线 · Claude）

**Active task: `.trellis/tasks/08-30-beat-range-drag-in-adjust`**（状态已是 `in_progress`）

## 你是谁

**前端实现者。** 评审由**另一个实例（Pi）**在独立 worktree 做。
**你不评审自己的活**；评审员也不改你的代码，findings 回到你这里返修。

## 读什么，按这个顺序

1. `prd.md` —— R1–R7 与 **AC1–AC10（含 AC7b）**。判据在这里。
2. `design.md` —— 边界、现有机制、3.1–3.8 的每一处改法、取舍与记账。
3. `implement.md` —— 十步清单、验证命令、**第 4 节十条变异**、评审闸门、回滚点。
4. `implement.jsonl` / `check.jsonl` —— 该读的 spec / research 清单。

## 三条硬闸（不是建议）

1. **AC9 影响面。** `git diff --stat` 里出现 `frontend/src/api/writes.ts` 就打回；
   `frontend/src/variants/VariantAWrite.tsx` 的 diff 超出 `:1763` 提示语那一处也打回。
   集成分支已经钉在别的 sha 上起了，你在集成之外多改一行，那边就多解一处冲突。
   后端 / `app.py` / `schema.ts` / `test_contract.py` 本波**零改动**。
2. **十条变异必须真跑，红/绿逐条记在 `research/` 下**，写明**哪条测试、什么报错**。
   **复评看不到这份记录就是没验收**，不接受一句「都跑过了」。
   **M10 那条要同时记下 AC7 的绿**——「AC7b 红 + AC7 绿」是一条记录，不是两条；
   跑不出这个组合，说明 AC7b 写歪了，**重写 AC7b**，不要迁就。
3. **做成一个 commit，可整体 revert。**

## 任务书与源码打架时

**按事实处理，并把与事实不符的地方写回任务书。** 不要照着错的写，也不要默默绕过。
（上一波实现者就是这么做的，那是那一波质量最高的部分。）

## 做完怎么办

**不要合并回 `wire-the-writes`。** 提交留在你的分支上，
把「分支名 + HEAD sha + 十条变异记录的路径 + 全量验证输出」报给派你来的协调者。
并回主干由协调者在评审通过后做。
