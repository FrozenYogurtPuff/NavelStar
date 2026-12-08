# 两树试合复跑（2026-08-30，等放行期间做的，只读）

复跑动机：CONTROL 的那份试合基线是 wtw=`cd253ae` / tap=`1e847cb`，且**不含 settings**，
并明说「settings 一并回，这份试合作废要重跑」。两边基线现在都动了，所以自己跑了一遍。

方法：`git merge-tree --write-tree --name-only`，**只在内存/odb 里跑，不建 worktree、不动任何 ref**。

## 0 · 基线已经漂了多远

| | CONTROL 试合基线 | 现在 | 漂移 |
| --- | --- | --- | --- |
| wtw | `cd253ae` | `342d816` | 4 个提交 |
| tap | `1e847cb` | `6f5eded` | 5 个提交 |

`tap-fe-settings`（`716b9dc`）**至今仍未并进 `the-agent-proposes`**（`merge-base --is-ancestor` 判否）。

## 1 · 复跑结果：结论不变，仍然只有一个假冲突

**A) `wire-the-writes`(342d816) × `the-agent-proposes`(6f5eded)**

```
Auto-merging backend/app.py
Auto-merging backend/tests/test_contract.py
Auto-merging frontend/src/api/schema.ts
Auto-merging frontend/src/api/writes.ts
CONFLICT (content): Merge conflict in frontend/src/api/writes.ts
Auto-merging frontend/src/variants/VariantA.tsx
Auto-merging frontend/src/variants/VariantAWrite.tsx
```

冲突标记落在 **`<<<<<<<` 445 / `=======` 646 / `>>>>>>>` 785**。
`445` 正是 CONTROL 划的那条线——**公共前缀 1–444 全自动合上，一处没碰**。

形状与 CONTROL 描述的一字不差：两侧各自往文件尾追加一整块，两块都被截在自己最后一个
`}` 之前，文件末尾那个 `}`（786）是共用的。所以 wtw 侧的 `deleteTimeNode` 缺一个收尾括号。
**解法仍是：两块都留，给 wtw 那块补一个 `}`。一行的事。**

**B) `wire-the-writes` × `tap-fe-settings`(716b9dc)** —— 用来预判「settings 一并回之后会不会更糟」

```
CONFLICT (content): Merge conflict in frontend/src/api/writes.ts     ← 仍然只有这一个
```

冲突标记落在 `452 / 653 / 792`。比 A 多的 7 行就是 settings 往公共段加的那段注释，
**自动合上了**。

**结论：settings 并回之后冲突面不会变大。**CONTROL 那条「作废要重跑」的告警已经跑掉了，
答案是不变。

## 2 · 一条要报的事实：settings 本身动了 445 行以前的公共段

CONTROL 给我的硬规矩是「在 `writes.ts` 里只往文件末尾追加，不要动 445 行以前的公共段」。
实测：**settings 那一侧已经动了**——相对 `the-agent-proposes` 的增量共 11 行：

```
-type Answered =                    →  +export type Answered =
-async function request(            →  +export async function request(
                                       + 7 行说明为什么 settings.ts 要复用 request 而不走 send
```

**今天无害，而且正是因为我这边一行没碰。**三方合并只在**两侧都改同一段**时才冲突；
wtw 在 445 之前是零改动，所以 settings 的这两个 `export` 直接自动合上了（B 的实测）。

→ **那条规矩对我继续有效，而且现在有了实测理由：它是这个假冲突之所以还是假的唯一原因。**

## 3 · 顺带核实：CONTROL 那条自我更正是对的

CONTROL 更正过「settings 落在 `VariantA.tsx` 不是 `VariantAWrite.tsx`」。核实：

```
git diff --stat the-agent-proposes...tap-fe-settings -- frontend/src/variants/VariantAWrite.tsx
→ 空
```

**settings 对 `VariantAWrite.tsx` 零改动**，`VariantA.tsx` 只 6 行。
（注意别被 `merge-base ... tap-fe-settings` 那个 94 行的数字骗了——那里面绝大部分是
tap 别的波次早就在分支上的工作，不是 settings 的。量增量要以 `the-agent-proposes` 为基准。）

所以波 5 动 `VariantAWrite.tsx` 的提示语那一行，**确实不会和 settings 撞车**。

## 4 · 对波 5 的影响

零。波 5 不碰 `writes.ts`，只碰 `VariantAWrite.tsx` 一个字符串字面量，
两处在上面都测过是干净的。
