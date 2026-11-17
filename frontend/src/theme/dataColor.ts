import { useCallback } from "react";
import { useThemeChoice } from "../appearance";
import { isDarkChoice } from "./engine";
import { invertL } from "./mapper";
import { oklch2rgb, parseHex, rgb2oklch, toHex } from "./oklch";

/**
 * 作者自己给的颜色（故事线、节拍这类数据里存的颜色）：**不归主题管**（单子第 1 节）——浅色主题下原样；深色主题下只调明暗、色相不动（单子补：第 2 段照做）。
 *
 * 调法照原型 `mapper.mjs` 里状态色在深色主题下的那一条：很浅的（L > .8）倒过来、浓淡收一点；很深的（L < .4）倒过来；中间的提亮 .08（最多到 .86）。色相一点
 * 不动，浓淡只在很浅那一档收（倒成深色时太艳）。
 *
 * **只在画的那一处换**（圆点、色条、节拍标签、线），数据本身不动：存回去的、提议里比的、编辑颜色那一格里显示的都是作者给的原值。浅色主题原样返回同一个字串，
 * 默认主题下一个像素、一个字都不变。跟着「整页是不是深色」走（`html[data-theme-dark]`）；砚台左边那一块深色、自定义的深色最左栏里那几处数据色不另调
 * （小圆点在深底上照样看得出）。
 */
export function liftForDark(color: string): string {
  const rgb = parseHex(color);
  if (rgb === null) return color;
  const [L, C, H] = rgb2oklch(...rgb);
  if (L > 0.8) return toHex(oklch2rgb(invertL(L), Math.min(C, 0.045), H));
  if (L < 0.4) return toHex(oklch2rgb(invertL(L), C, H));
  return toHex(oklch2rgb(Math.min(0.86, L + 0.08), C, H));
}

const identity = (color: string): string => color;

/** 画数据色的那几处用它：返回一个「这一刻该画成什么色」的函数（深色主题下调明暗，否则原样）。主题换了明暗，用它的组件跟着重画。 */
export function useDataColor(): (color: string) => string {
  const dark = isDarkChoice(useThemeChoice());
  return useCallback((color: string) => (dark ? liftForDark(color) : identity(color)), [dark]);
}
