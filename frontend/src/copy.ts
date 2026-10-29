/**
 * 复制成纯文本（作者 10-28：「所有的卡片，所有交接单，所有的用户气泡右下角，所有的AI回答右下角，所有正文工具栏，都要添加一个复制全部的icon……允许用户快速
 * 复制内容」；单子 order-fe-copy-everywhere）。**全应用只有这一个写剪贴板的函数**：各处那颗「复制」（`CopyButton`，正文工具栏那一颗也是它：~~正文工具栏复制选区那一颗~~ 10-29 合进去了）、交接单上
 * 「复制」写好的内容那一颗都调它，不各写一份（测试拿模块探针问每一处调没调它）。
 *
 * 先走 `navigator.clipboard.writeText`；没有这个 API（非安全上下文、老浏览器）或者被拒，退回 `document.execCommand("copy")`：一个看不见的
 * `textarea` 装上字、选中、复制、拿掉，焦点和原来的选区还回去（浏览器支持标准 caniuse ≥ 95%：`writeText` 不到那一档，两样合起来到）。两样都不行
 * 回 `false`，由调用方说「复制失败」——不弹框。
 */
export async function copyText(text: string): Promise<boolean> {
  const board = (navigator as Navigator & { clipboard?: { writeText?: (text: string) => Promise<void> } }).clipboard;
  if (typeof board?.writeText === "function") {
    try {
      await board.writeText(text);
      return true;
    } catch {
      // 被拒（没拿到权限、页面不在前台……）：往下退回老路，老路也不行才算失败。
    }
  }
  return copyByCommand(text);
}

/** 老路：`execCommand("copy")` 只复制选中的字，所以临时放一个 `textarea` 装上要复制的字、选中它。 */
function copyByCommand(text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = document.getSelection();
  const ranges = selection === null ? [] : Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index));
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  // 放在视口里、看不见：放到视口外，有的浏览器选中时会把页面滚过去。
  Object.assign(area.style, { position: "fixed", top: "0", left: "0", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
  document.body.appendChild(area);
  let copied = false;
  try {
    // 先给它焦点再选中：有的浏览器只复制有焦点的那个框里选着的字。
    area.focus({ preventScroll: true });
    area.select();
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    area.remove();
    // 焦点、选区还回去：作者在正文里选着的那一段、刚点的那颗按钮，复制完照旧在。
    active?.focus({ preventScroll: true });
    if (selection !== null && ranges.length > 0) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
  return copied;
}
