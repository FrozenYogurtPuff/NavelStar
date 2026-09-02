# 复审：波 2 时间轴线后端（`bb-be-w2-timeline`，第 3 轮 · 定向证伪）

评审人 Claude（`bb-be-w2-timeline-review`）｜2026-08-24｜实现方 Pi
被评审范围：`b3ead08`（在 `7d028ba` 之上）——**只动了 `backend/tests/test_timeline_writes.py`，+22/−1**
前两轮：[`review-w2-timeline.md`](./review-w2-timeline.md)｜[`review-w2-timeline-round2.md`](./review-w2-timeline-round2.md)

## 结论：**通过。**

三条 P1 逐个证伪全部变红，且每条都是**由对应的那条新测试**逮住的，不是别的测试连坐；实现零改动；变异存活数没有回升，从 7 降到 4。

`ruff check backend` / `mypy backend`（16 files）/ `python3 -m pytest backend/tests` = **67 passed**。

---

## 一、三处定向证伪

| # | 回退掉的东西 | 变红的测试 | 结果 |
| --- | --- | --- | --- |
| 1 | `TimeNodePatch` 加 `parentId` + `update_time_node` 把它拼进 SET（＝ `PATCH` 真能搬动节点） | `test_patch_updates_fields_without_moving_node` | 🔴 **1 failed, 66 passed** |
| 2 | `relocate_time_node` 里跨父移动后补齐源分组的那两行 | `test_cross_parent_relocation_repairs_source_group` | 🔴 **1 failed, 66 passed** |
| 3 | `dissolve_folder` 的 `kind != "folder"` 校验 | `test_only_folders_can_be_dissolved` | 🔴 **1 failed, 66 passed** |

三次都是**恰好一条**测试红，且红的正是为它写的那条。上一轮这三个变异体都是 65 条全绿。

### 逐条看它们现在怎么守住的

**1｜P1-A** —— 实现方没有按我建议的「拆成两个请求」改，而是加了一条**结构断言**：

```python
assert set(TimeNodePatch.model_fields) == {"title", "description"}
```

比我的建议更结实。我原来的问题是那条测试的 payload 同时带 `parentId` 和 `position`，`extra="forbid"` 撞上任意一个就 422，于是 `parentId` 变成合法字段时它照样绿。现在字段集被直接钉死，任何人往 `TimeNodePatch` 里加字段都会立刻失败——而且原有的请求级断言（422 + `parentId`/`position` 未变）一条没删，是结构 + 行为双保险。

一句话记在这里给后来者：这条断言钉的是**模型**。若将来有人绕过模型让 `PATCH` 搬动节点（例如从 query 参数读 `parentId`），它逮不住。当前形状下不是问题，`update_time_node` 的签名里也没有 `parent_id`。

**2｜P1-B** —— 新测试做了本线**第一次真正的跨父移动**（`t1` 从 `sf2` 移进 `sf1`），并且**两个分组都断**：

```python
assert source == [("sf3", 1), ("t2", 0)]     # sf2 剩下的孩子重排回 0..1
assert target == [("t0", 0), ("t1", 1)]      # sf1 的新顺序
```

断的是精确位次而不是「连续即可」，所以上一轮那个把 `sf2` 剩下的孩子留在 `-1000001 / -1000000` 的回退现在必红。这是三条里我最在意的一条——它是唯一会把**负位次写进作者作品**的口子。

**3｜P1-C** —— 除了断 `pytest.raises(PackageError, match="only folders")`，还断了两件事：一个时间节点都没少，以及 `n1.timePointId` 仍是 `t1`。也就是说它同时守住了「不能经由 dissolve 路由静默删掉一个时间点」和「引用不会被留成悬空」——上一轮校验失效时那两件正是同时发生的。

## 二、只改了测试

```
git diff --name-only 7d028ba..bb-be-w2-timeline
  backend/tests/test_timeline_writes.py
```

`backend/timeline.py` / `app.py` / `storage.py` / `aggregate.py` / `response_models.py` 与 `.trellis/spec/` 的 diff **为空**。另外把第 2 轮与第 3 轮的 `backend/` 目录整树比对，除我自己跑出来的缓存目录外，只有那一个测试文件不同。

既有测试没被改松：第 2 轮 → 第 3 轮的 `test_timeline_writes.py` 去掉全部空白后做序列 diff，**只有插入**（`TimeNodePatch` 这个 import、那条 `model_fields` 断言、两个新测试函数），无删除、无替换。测试数 53（基线）→ 58 → 65 → **67**。

## 三、变异存活数没有回升

40 个变异体全套重跑：**36 killed，4 存活**（上一轮 33 killed / 7 存活）。第 2 轮已 killed 的 33 个逐个复跑**无一回归**。

```
13 存活（第 1 轮，32 个变异体）
 → 7 存活（第 2 轮，40 个变异体）
 → 4 存活（第 3 轮，40 个变异体）
```

本轮消掉的 3 个正是那三条 P1：`PATCH 模型加上 parentId` / `relocate 跨父后源分组不补齐` / `dissolve 的只有文件夹能解散校验删掉`。

剩下的 4 个，按第 2 轮的分类原样成立，**都不是这一轮的范围**（协调端本轮明确只要这三条 P1）：

| 存活变异体 | 定性 |
| --- | --- |
| `relocate` 兄弟 id 去重校验删掉 | **等价变异，不算洞**。拿掉后重复 id 被下游完整组校验的长度比较逮住，行为不变（只是错误消息换一个）。不建议补测试，也不建议删那行——留着让消息更准 |
| `relocate` 不能移进自己子树的校验删掉 | P2。实测会造出真环（`sf3` ⇄ `sf2`）；HTTP 层原样是 422，行为对，只是没测试 |
| `kind` 校验删掉 | P3。兜底删掉之后它是把 `CHECK constraint failed` 挡在 500 之外的唯一防线 |
| ULID 格式校验删掉 | P3 |

**实际未覆盖的行为只剩 3 条**（P2 一条 + P3 两条），每条一行断言即可。这三条不阻塞合并——它们守的都是「校验被人为摘掉」这种情形，而不是现有代码路径里的缺陷。要不要在合之前顺手补，是 owner 的取舍。

## 四、评审过程说明

- **本评审未改动任何被评审代码。** 实现方 worktree 与 `.git/worktrees` 全程未被触碰。
- 三处证伪与 40 个变异体都跑在 scratchpad 的 `git archive` 副本上（`tl3/` 原样，`f1/` `f2/` `f3/` 与 `mwork3/` 为一次性变异拷贝），跑完即丢，无需 `git checkout` 还原。
- 本文件是本轮唯一产物。
