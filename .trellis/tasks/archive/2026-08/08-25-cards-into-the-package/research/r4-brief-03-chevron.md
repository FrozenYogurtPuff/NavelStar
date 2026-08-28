# R4 第 3 条 · 折叠条的箭头改成 SVG chevron

作者原话：「符号不是标准下拉符号，和正确的上行符号比个头偏小且位置靠下，修改」
以及批复：「你确定你能改明白的话你就改，用 SVG 或 CSS 的话可以」。

## 一 · 根因

`⌄` 是 U+2304、`⌵` 是 U+2335，都在**技术符号区**——不是给界面用的字符，
各字体里字面大小与基线都不统一，所以又小又往下沉。换成另一个字符只是换一种歪法。

## 二 · 边界：只动 chevron 族，**不要碰实心三角**

这个文件里有两族，长得像但不是一件事：

| 族 | 干什么 | 现在 | 这次 |
| --- | --- | --- | --- |
| **实心三角** `▼` `►` | 树的文件夹开合 | `ui.tsx` 的 `<Caret>`，9 处在用 | **一个字都不要动。**它有文档、有理由、作者已 review 认可两轮 |
| **chevron** `⌄` `⌵` | 横栏展开 / 下拉指示 | 5 处手写字符 | **改成 SVG** |

`ui.tsx:41` 那段注释解释了实心三角为什么是字符而不是 SVG——**你新写的 chevron 组件旁边
要写一段对应的注释，说明为什么这一族是 SVG 而那一族保持字符**，否则下一个人会来「统一」它们。

## 三 · 本批改这三处（都在 `VariantA.tsx`，同一个文件）

| 行 | 是什么 | 状态 |
| --- | --- | --- |
| `:516` | 「计划检查 · N」折叠条 —— **作者点名的这处** | 有开合，**要旋转** |
| `:522` | 「对应时间 入司夜 ⌵」 | 点开弹选择器，**常态朝下，不旋转** |
| `:567` | 「选择章节或节拍 ⌵」 | 同上，不旋转 |

**不在本批**（不同文件，我已单独报给 CONTROL，等回话）：
`VariantAWrite.tsx:441`、`:554`，以及 `VersionDiff.tsx:44`。**不要顺手改它们。**

## 四 · 实现要求

**一个组件，两处共用**（不变量一），放在 `ui.tsx` 里 `Caret` 旁边：

```tsx
/** 横栏展开与下拉指示用的 chevron。open 省略时常态朝下（下拉指示），
 *  传 open 时用 transform 旋转表示状态。 */
export function Chevron({ open, className }: { open?: boolean; className?: string })
```

- **内联 SVG**，`stroke="currentColor"`、`stroke-width` 与 `stroke-linecap="round"` 写死，
  `fill="none"`；不要 `<path>` 之外的东西
- **尺寸写死**（建议 `w-3.5 h-3.5`，和 `Caret` 的 `w-3.5` 对齐），加 `shrink-0`
- **`aria-hidden="true"`**——按钮上已有 `aria-expanded`，箭头不该再被读一遍
- **旋转表示状态**：`transition-transform` + `open` 时 `rotate-180`。
  **不要换成第二个 path 或第二个字符**——旋转才能保证两个状态天然对齐
- 垂直居中靠固定尺寸 + 父层已有的 `items-center`，不要用 `relative top-[1px]` 之类的手动微调

## 五 · 测试（证伪要求照旧）

至少两条，且必须**红在不同的断言上**：

1. **去掉 `rotate-180`** → 必须红。断言展开态那个 svg 带着旋转类
2. **把 SVG 换回 `⌄` 字符** → 必须红。断言 DOM 文本里**不含** `⌄` / `⌵`
   （这一条同时防住「以后有人改回字符」）

跑完把**失败信息原文**抄进 `worker_done`。
提醒：先读 `.trellis/spec/guides/can-this-check-fail.md`——
「它红了」不等于「它守住了」，两条要是红在同一句，就说明只守住了一件事。

## 六 · 手续

- 就地改，分支还是 `citp-fe-overflow`，**不新开、不自增 `w`**
- 交活前 `npm run verify` 四步
- **绝对不要执行 `orca orchestration run-create` / `run-use` / `run-current`。你不是协调者。**
- `worker_done` 用 `orca orchestration send --type status`（`--type` 只认
  `question` / `status` / `heartbeat`，别的值会被拒）
