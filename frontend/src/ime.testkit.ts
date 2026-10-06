/**
 * 「输入法正在选字」的两种说法（`ime.ts`）：标准的 `isComposing`，和 Safari 选字确认那一下只剩的 `keyCode` 229。每个认 Enter 的
 * 输入框，测试都按这两种各按一遍（`it.each(COMPOSING)`），再按一下不带标记的同一个键——先问「不带标记会提交」，「带了不提交」才有分量。
 */
export const COMPOSING: [string, { isComposing?: boolean; keyCode?: number }][] = [
  ["isComposing", { isComposing: true }],
  ["keyCode 229", { keyCode: 229 }],
];
