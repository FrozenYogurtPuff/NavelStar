/**
 * 调色板里某个颜色此刻的值（主题第 1 段，单子 order-themes）。写死的颜色都收成了 `index.css` 里 `:root` 那一块调色板（`--c-<色值>`），样式里写
 * `var(--c-…)` 就跟着主题走；这里给**读不了 `var()` 的地方**：Web Animations 的关键帧（动画开始那一刻定值）。`key` 是 `--c-` 后面那一截（`fbf0d9`）。
 * 样式表没挂上时（jsdom 单元测试、`css: false`）读出来是空的，就用 `fallback`——传那个颜色的默认值（同调色板里那一行，`themeColors.test.ts` 守两处一致）。
 */
export function colorVar(key: string, fallback: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--c-${key}`).trim();
  return value === "" ? fallback : value;
}
