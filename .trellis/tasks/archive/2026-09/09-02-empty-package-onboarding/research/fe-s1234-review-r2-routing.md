# 前端波1 复评 r2 · 收口与裁定

**报告**：`wtw-fe-w1-onboarding-review-r2:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/research/fe-s1234-review-r2.md` @ `40f93e5`
**评审对象**：`f7465fc`　**结论**：不通过，1 条 finding（F1，中）

## 三条重点复核，评审都给了明确结论（这一轮我要的就是这个）

- **跨页 `session.lineId` 联动**：无 finding。删掉 `PlanWorkbench` 的局部 `lineFilter` 之后，
  另外四处 `setLineId` 会一并改计划页的活动线；评审认为这与「当前线只有一个来源」同义，
  不与需求冲突。**上一轮我点名不许沉默的那一条，答了。**
- **AC9 / AC10 三条变异**：评审亲手跑，红在该红的断言上（`Onboarding.test.tsx:140`、
  `VariantAWrite.test.tsx:974` 与 `:995`），与实现者的记录对得上。AC1 仍在，没有「永远不发」的假绿。
- **`insertChapterAt` 的前提**：核过了——`chapterPickerRows`、`VariantAWrite` 的分卷桶、
  `buildNarrativeOrder` 都按数组顺序取，没有一处先按 `position` 排。`confirm(held)` 收到的是
  **已确认值、不含乐观插入**，不会插两次。这两条我原本担心的都被排除了。

## F1 的裁定：**不返修**，记录在案，并给波2 挂一条前置条件

F1 说的是：显示上的「未分卷」桶收 `volumeId === null` **或指向不存在的卷**的章
（`pickers.ts:129`、`VariantAWrite.tsx:101`、`model.ts:158` 三处同一口径），
而 `createChapter` 的卷外兜底与 `insertChapterAt` 只按 `volumeId === null` 严格分组，
于是「孤儿章」在场时新章可能落在显示桶的中间而不是末尾。

### 我自己跑过，机制成立，但评审给的那个数据形状复现不出来

评审写的形状是 `chapters: [orphan(volumeId:"missing-volume"), loose(volumeId:null)]`，
声称结果是 `[orphan, new, loose]`。我照 `insertChapterAt` 的原文跑了一遍：

```
[orphan, loose] → position=1 → [orphan, loose, new]   桶末尾，new 在末尾 ✓（复现不出来）
[loose, orphan] → position=1 → [loose, new, orphan]   桶中间，new 不在末尾 ✗（这才是能复现的形状）
```

**条件是「孤儿章排在最后一个 `null` 章之后」**，评审把数组顺序写反了。结论仍成立，形状要改。

### 不返修的两条理由

1. **他建议的修法会把真正要紧的那一半改坏。** 报告建议「创建时 `position` 和
   `insertChapterAt` 的数组落点都使用 `knownVolumeIds` 同口径的谓词」。
   `position` 那一半不能这么改：服务端的作用域谓词是 `volume_id IS ?`（`design.md §4.1`，
   后端评审 `4f8ab98` 逐条核过），孤儿章在服务端属于**它自己那一组**，把它数进 null 组
   会发出一个错的 `position`。**能改的只有数组落点那一半，那一半是显示顺序，不是契约。**
2. **今天这个状态无路可达。** 全仓没有任何一处会造出孤儿章：
   `backend/app.py` 没有卷的路由，`INSERT INTO volume` 只出现在 `backend/storage.py:329`
   （种子），没有 `DELETE FROM volume`，前端没有 `setVolumes`。要有孤儿章，只能手改包文件。
   零影响的不一致先延后，不在写入路径上再加一份谓词。

实现者的注释早就写了这个区分（「那是显示上的收容，不是编号的分组」）——他是知道的，不是漏了。

### 波2 的前置条件（这条别丢）

**`09-02-package-management` 若引入「删卷」，必须同时裁定卷内章的去向。**
把章留成孤儿，这条不一致当场变成可达；卷内章一并置 `volumeId: null` 则它永远不可达。
选后者的话 F1 自动消失；选前者的话 F1 要在那一波连同显示口径一起修，
**而且 `position` 那一半仍然不能跟着改**（理由同上）。

## 波1 前端：判定为通过

r2 的「不通过」只挂在 F1 上，F1 已裁为不返修。AC1/2/3/5/6/7/8 上一轮通过，
AC9/AC10 这一轮由评审亲手变异验过。前端实现树 `wtw-fe-w1-onboarding` 收在 `f7465fc`。

**还没收的只剩 S5**（`api:generate` + 换掉手写的 `ChapterCreateBody`），
它要两棵树合到一起才做得了，属集成方，不动任一树的评审基线。
