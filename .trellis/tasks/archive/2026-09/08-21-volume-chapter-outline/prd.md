# 卷纲与章纲

父任务：`08-15-story-structure-unification`
起因：`08-15-relation-cards-injection` 的上下文清单里有「计划」一区，其中「卷纲 · 章纲」这一行目前只能占位——数据结构里根本没有这两个字段。

## Goal

让作者能为每一卷、每一章写一段纲目，并让它进入上下文清单的「计划」区。

它回答的是模型最缺的一个问题：**这一章是干什么用的。**今天模型只能从正文往回猜。有了章纲，「这一章要把墨点这条线收掉一半」这种意图可以直接给出去。

## 现状

- `Volume` 类型只有 `{ id, title }`。
- `Chapter` 有 `title / volumeId / wordCount / timePointId / beats / text`，**没有纲目字段**。

## Requirements

- `Volume` 与 `Chapter` 各增加一个可空的纲目字段。
- 在故事计划页的卷 / 章上就地编辑，不新开页面。
- 进入上下文清单「计划」区，与计划节点同区：**当前章的章纲、当前章所属卷的卷纲**自动带出；「＋ 添加大纲」可手工追加别的卷章的纲目。
  - 这颗按钮的字：~~「＋ 加入大纲」~~ →「＋ 添加大纲」。**作者 2026-09-11 裁决**：右栏那一排五颗按钮统一用「添加」——`＋ 添加计划节点 / ＋ 添加大纲 / ＋ 添加正文 / ＋ 添加设定 / ＋ 添加资料`。本行原来写的「加入」**自 2026-09-11 起作废**：它已经照着自己把这颗按钮翻回去过一次（`94d9d5b`），别再拿它当判据。判据是 `VariantAWrite.test.tsx` 里那条 `describe("上下文清单 · 右栏那一排「添加」按钮是一族")`——改坏了它会红。
- 纲目是意图，**不参与时态投影**——它不按故事时间分版本，也没有存在区间。这一条要明确写在实现里，避免以后有人顺手把它 `Tensed` 化。

## Acceptance Criteria

- [x] 卷与章都能写纲目并保存。 （2026-09-13 核过勾上：`frontend/src/session.test.tsx` 的 `describe("SessionProvider · 纲目的写入")`——「puts 章纲 at its own route and does not bump the chapter's version」`expect(put?.url).toBe("/api/chapters/c1/outline")`、「puts 卷纲 at the volume's own route」`expect(put?.url).toBe("/api/volumes/v2/outline")`；落库那一半是后端 `backend/tests/test_manuscript.py::test_outline_writes_persist_without_changing_chapter_version`。在 `73b009a` 的游离树里把章纲的写入地址改掉 → 章纲那两条和 `chapter-delete.test.tsx` 那条红；`test_manuscript.py` 由 `PUT /chapters/{id}/text` 不落库那条变异证过会红（红 8 条）。）
- [x] 在故事计划页就地编辑，无需跳转。 （2026-09-13 核过勾上：`frontend/src/variants/chapter-delete.test.tsx`::「防抖里还压着一笔章纲，DELETE 之前先把它发出去」——在故事计划「卷与章」那一格上直接往 `outlineBox("第3章 青绫纸")` 里打字，`expect(outline).toBeGreaterThanOrEqual(0)`（`PUT /api/chapters/c3/outline` 真的发出去了）；同一个变异（章纲写入地址改掉）让它红。）
- [x] 上下文清单「计划」区自动带出当前章的章纲与所属卷的卷纲。 （2026-09-13 核过勾上：`frontend/src/contextList.test.ts`::「gives 卷纲 and 章纲 a row each, and the id carries which 卷 / 章 it is」，站在第一章 `expect(outline.map((entry) => entry.id)).toEqual(["plan:outline:volume:v1", "plan:outline:chapter:c1"])`。这个文件由下两格的变异证过会红。）
- [x] 「＋ 添加大纲」可追加别的卷 / 章的纲目。（按钮的字：~~「加入」~~ →「添加」，作者 2026-09-11 裁决，见上节同一条。） （2026-09-13 核过勾上：`frontend/src/variants/volumes.test.tsx`::「加进去的那一条出现在清单里」，从「＋ 添加大纲」选第5章之后 `screen.getByRole("group", { name: "章纲 · 第5章 火班" })` 在，且 `getByLabelText("手动添加")`。把章纲那一格的标题改成不带「章纲」→ 这条和下一格那条红。）
- [x] 送出文本中纲目与计划节点同区，标注为安排而非已发生的正文。 （2026-09-13 核过勾上：`contextList.test.ts`::「sends 纲目 as 安排, never inside 【正文】」，`expect(plan).toContain(`c1 · 章纲 · 第1章 入司 —— ${body}`)`（`plan` 是「【这一段的安排」那一段）与 `expect(text).not.toContain(body)`（`text` 是「【正文】」那一段）。同上一格那条变异让它红。）
- [x] `npm run typecheck`、`npm run test:run`、`npm run build` 通过。 （2026-09-13 在 `73b009a` 上真跑：导出树原样 `npm run verify`（它就是 `api:check && typecheck && test:run && build`）→ 全过，vitest **89 个文件 / 2476 条**。）

## Out of Scope

- 纲目的时态版本（不按故事时间分版本）
- 独立的大纲页
- 从正文自动生成纲目
