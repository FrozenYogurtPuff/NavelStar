# 技术设计：Beat 范围与正文焦点交互

## Nullable range authority

Beat 的前端权威范围改为显式 nullable，避免用 `start === end` 猜测无范围：

```ts
type BeatTextRange = { start: number; end: number } | null;

type BeatRangeUpdate = {
  beatId: string;
  range: BeatTextRange;
};
```

`Session` 提供一次函数式 state update 应用全部 updates。sidebar、band renderer 和 remap 都必须识别 `null`。

## Atomic shared-boundary transfer

把单范围回调替换为批量更新：

```ts
onBeatRangesDraft(updates: readonly BeatRangeUpdate[]): void;
onBeatRangesCommit(updates: readonly BeatRangeUpdate[]): void;
```

- start handler：更新 active + previous；previous 的最后一段被拿走时可变为 null。
- end handler：更新 active + next；next 的最后一段被拿走时可变为 null。
- pointercancel 保存并恢复所有受影响 Beat 的原始 nullable range。
- 更新集合先在段落 index 层计算，再统一换算为 UTF-16 offsets。

## Remove-range affordance

`BeatVisual` 计算实际文本 rect 的右上边界，渲染圈 `×` button。点击后提交 `{ beatId, range: null }` 并通知父组件退出 Beat 模式，避免立刻进入 dim 标定造成意外模式切换。

## Initial range selection state machine

```ts
type InitialBeatRangeSession = {
  beatId: string;
  anchorParagraph: number | null;
  draftStartParagraph: number | null;
  draftEndParagraph: number | null;
  originalRanges: readonly BeatRangeUpdate[];
};
```

1. 点击无范围 Beat：创建 session，显示 dim 引导，尚无 draft。
2. editor pointerdown：记录 anchor，立即生成单段 draft。
3. pointermove：用 anchor 与当前 paragraph 计算连续区间。
4. 每次 draft 原子更新 active、previous、next；直接相邻 Beat 被裁剪，最后一段被拿走时置 null。
5. pointerup：commit 并结束初始模式。
6. pointercancel/Escape/dim click：恢复 originalRanges 并退出。

初始选择只允许在按 Beat 顺序由 previous 起点到 next 终点形成的局部窗口内操作，不跨越非相邻 Beat。

## Dimming

`WriteSurface` 提供相对定位的模式层：正文 scroll/editor 提升到 dim 层之上，其余创作页由半透明遮罩覆盖。遮罩承载简短提示并捕获取消点击；不改变三栏布局尺寸。

## Click routing

`PlainTextManuscript` 在 `mouseup` 后检查原生 selection：

- collapsed caret + 普通 Beat 模式：根据 caret offset 找到所属 band，并通知父组件切换 Beat。
- non-empty selection：只同步协作焦点，不切换 Beat。
- 初始标定模式：pointer 事件交给上述 state machine，不创建正文 caret 协作焦点。
- 未归属段落：保持当前 Beat。

## Exit surfaces and collaboration dismiss

- scroll canvas 比较指针 X 与 editor DOM rect；仅左右画布空白退出普通 Beat 模式。
- 协作卡容器持有 ref。卡片打开时监听 document pointerdown；目标不在卡片内时只关闭 panel，不调用 `resetFocus`，因此 `✦` 自动出现。

## Highlight cleanup

Beat range 的 `getClientRects()` 只接受具有实际文本宽度的 rect；换段符与 collapsed rect 不生成 highlight div。

## Model cleanup

删除 `Beat.done`、fixture 字段，以及旧 `CheckDot`/完成色引用。Beat 不再具有任务完成语义。
