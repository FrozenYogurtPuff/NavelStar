import type { KeyboardEvent } from "react";

/**
 * 这一下键是不是给输入法的：中文输入法正在拼字 / 选候选词。是的话，回车是在选词、Esc 是在撤掉拼了一半的字，**都不是给这个框的
 * 命令**——当成「提交」，作者打「主线」选字一回车，线就以没选完的拼音建出来了（10-06 fe 在「新建故事线」上发现的）。
 *
 * 两条都认：
 *
 * - `isComposing`：标准说法，Chrome / Edge / Firefox 在拼字期间的 keydown 上都是 `true`；
 * - `keyCode` 229：Safari 选字确认那一下，`compositionend` 先到、`keydown` 后到，那时 `isComposing` 已经是 `false`，只剩 229
 *   说得出来。打出来的包是在作者自己的默认浏览器里开的（`backend.launcher` 打开默认浏览器），Mac 上就可能是 Safari。
 *
 * **每个认 Enter 的输入框都过这一句**，放在 `onKeyDown` 的最前面（Esc 那一支一起守住）。各写各的就会像从前那样，有的只认
 * `isComposing`、有的一句都没有。
 */
export function imeComposing(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}
