# 复审：波 2 时间轴线后端（`bb-be-w2-timeline`，第 4 轮 · 最小确认）

评审人 Claude（`bb-be-w2-timeline-review`）｜2026-08-24｜实现方 Pi
被评审范围：`aa8cf3d`（在 `b3ead08` 之上）——**只动了 `backend/tests/test_timeline_writes.py`，+19/−0**
前三轮：[第 1 轮](./review-w2-timeline.md)｜[第 2 轮](./review-w2-timeline-round2.md)｜[第 3 轮](./review-w2-timeline-round3.md)

## 结论：**通过。** 附一条一行的改进建议，不阻塞合并。

`ruff check backend` / `mypy backend`（16 files）/ `pytest backend/tests` = **70 passed**。

---

## 一、三条定向证伪：各自变红，恰好一条，不连坐

| 回退掉的实现 | 变红的测试 | pytest |
| --- | --- | --- |
| `relocate_time_node` 的「不能移进自己子树」校验 | `test_location_rejects_moving_folder_into_its_descendant` | 🔴 **1 failed, 69 passed** |
| `create_time_node` 的 `kind` 校验 | `test_create_rejects_unknown_kind` | 🔴 **1 failed, 69 passed** |
| `create_time_node` 的 ULID 格式校验 | `test_create_rejects_malformed_ulid` | 🔴 **1 failed, 69 passed** |

三次都是恰好一条红，红的正是为它写的那条。

`kind` 那条顺带印证了第 2 轮的判断——兜底删掉之后，领域校验是把约束冲突挡在 500 之外的唯一防线：

```
E   sqlite3.IntegrityError: CHECK constraint failed: kind IN ('point','folder')
```

## 二、实现没有被动过

```
git diff --name-only b3ead08..aa8cf3d
  backend/tests/test_timeline_writes.py
```

`timeline.py` / `app.py` / `storage.py` / `aggregate.py` / `response_models.py` 与 `.trellis/spec/` 的 diff **为空**。测试数 53（基线）→ 58 → 65 → 67 → **70**。

## 三、变异存活数没有回升：**4 → 1**

40 个变异体全套重跑：**39 killed，1 存活**。

```
13 存活（第 1 轮，32 个变异体）
 →  7 存活（第 2 轮，40 个）
 →  4 存活（第 3 轮，40 个）
 →  1 存活（第 4 轮，40 个）
```

唯一存活的是 `relocate: sibling-id dedupe check removed`——**第 2 轮已定性的等价变异**，协调端本轮确认不补也不删。拿掉那行后重复 id 会被下游完整组校验的长度比较逮住，行为不变，只是错误消息换一个；留着让消息更准。

**至此，本线所有非等价变异体全部被杀。**

---

## 四、一条一行的改进建议（不阻塞）

### P2 那条测试**红得不是因为它守住了**

```python
def test_location_rejects_moving_folder_into_its_descendant(seeded: Path) -> None:
    with pytest.raises(PackageError, match="own subtree"):
        relocate_time_node(seeded, "sf2", parent_id="sf3", ordered_sibling_ids=["t3", "t4", "sf2"])
```

`sf3` 的孩子实际是 `['t3', 't4', 't5']`，这里给的兄弟组**少了 `t5`**。把守卫摘掉之后实测：

```
测试给的（少了 t5）   -> PackageError: ordered sibling ids must be the complete target sibling group
完整目标组            -> 成功！cycles=['sf2', 'sf3']        ← 真环
```

也就是说：守卫摘掉后这个请求根本走不到危险状态，它被**下游的完整组校验**挡住了。测试确实变红——因为 `match="own subtree"` 匹不上 “complete target sibling group” 这句话——但红的原因与它的名字无关，它从没真正走到会造环的那条路径上。

**这与第 2 轮那条「撒谎的守卫」不是同一档**，所以我判通过而不是再走一轮：

| | 第 2 轮的 PATCH 守卫 | 本轮的 P2 守卫 |
| --- | --- | --- |
| 实现出问题时 | **保持绿**，零保护 | **变红**，有保护 |
| 保护来自 | —— | `match=` 字符串 |
| 风险 | 缺陷可以静默落地 | 有人把断言放宽成裸 `pytest.raises(PackageError)` 时保护消失 |

**改法：一行内的一处编辑。** `["t3", "t4", "sf2"]` → `["t3", "t4", "t5", "sf2"]`。改完之后，挡在这个请求与一个真环之间的就只剩被测的那条守卫本身；顺带还可以断一句「库里没有环」，把协调端在意的那件事（`_preorder` 遇环是追加不是丢弃，作者看得见却查不出原因）直接钉住。

合之前顺手改还是记成后续，是 owner 的取舍——我不阻塞。

---

## 五、评审过程说明

- **本评审未改动任何被评审代码。** 实现方 worktree 与 `.git/worktrees` 全程未被触碰。
- 三处证伪、P2 的成因探测与 40 个变异体都跑在 scratchpad 的 `git archive` 副本上（`tl4/` 原样，`g_p2/` `g_p3a/` `g_p3b/` 与 `mwork4/` 为一次性变异拷贝），跑完即丢，无需 `git checkout` 还原。
- 本文件是本轮唯一产物。
