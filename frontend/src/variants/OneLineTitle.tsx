import { useRef } from "react";
import { useFieldSizingFallback } from "../fieldSizingFallback";

/**
 * 世界观页那几张卡的大标题那一格（设定卡、参考资料；作者 10-21：「世界观卡的标题应该显示全，修改」）：**存的是一行字，显示上折行**。
 * ~~单行 `<input>`~~：字比框长，后半截就看不见了（作者截图里「木漏日漫画喫茶（网…」被右边登场 / 退场那一块挡住一半）。
 *
 * - 框是 `textarea`（`rows=1`）：放不下一行就折到第二行、第三行，框跟着字长高，删短了缩回去。认的浏览器靠 `field-sizing: content`；不认的
 *   （Firefox 152、Safari 26.2 之前）走 `useFieldSizingFallback`，只写高——宽就是那一格的宽（`w-full`）。
 * - 存的还是一行字：
 *   - 回车不换行，**按回车失焦**（同改完了收手，外面挂的 `onBlur` 照常走）；输入法组字时的回车照常上屏，不算。
 *   - 粘贴进来的字里的换行换成空格（`oneLine`）：走 `insertText`，撤销还是一步；浏览器不给 `insertText` 时自己拼好交给 `onChange`。
 *   - 拖进来、别的路进来的换行，在 `onChange` 里再兜一道。
 */
export function OneLineTitle({
  label,
  value,
  readOnly = false,
  onChange,
  onBlur,
  className = "",
}: {
  label: string;
  value: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  onBlur?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useFieldSizingFallback(ref, value);
  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={label}
      value={value}
      readOnly={readOnly}
      onChange={(event) => onChange(oneLine(event.target.value))}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      onPaste={(event) => {
        const text = event.clipboardData.getData("text/plain");
        if (readOnly || !/[\r\n]/.test(text)) return;
        event.preventDefault();
        const flat = oneLine(text);
        if (typeof document.execCommand === "function" && document.execCommand("insertText", false, flat)) return;
        const field = event.currentTarget;
        onChange(oneLine(field.value.slice(0, field.selectionStart) + flat + field.value.slice(field.selectionEnd)));
      }}
      onBlur={onBlur}
      className={`block w-full resize-none overflow-hidden [field-sizing:content] ${className}`}
    />
  );
}

/** 一行字：换行（`\r\n`、`\r`、`\n`）一律换成一个空格。 */
export function oneLine(text: string): string {
  return text.replace(/\r\n|\r|\n/g, " ");
}
