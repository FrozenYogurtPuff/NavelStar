import { oklch2rgb, rgb2oklch, type Rgb } from "./oklch";

/**
 * 一种颜色 → 这套主题里的颜色，**按角色**（照主题原型 `exp-batch9-evidence/ui/theme/mapper.mjs`，作者 11-15 看过 14 套的截图「都可以」）：
 *
 * - **中性**（底、框线、字：暖色相里浓淡不超过纸面那一档的，或者任何浓淡很低的）→ 换成主题的中性色相、浓淡按比例；浅色主题明暗照旧（可以整体挪一点），
 *   深色主题明暗倒过来；
 * - **强调色**（琥珀那一族：暖色相、比纸面浓的）→ 换成主题的强调色相；
 * - **状态色**（绿点、红色删除、蓝色信息……）→ 色相不动；深色主题只调明暗。
 *
 * 参数（`ThemeParams`）：dark；nh / nk 中性色相、浓淡倍数；sc 浅色底最少多浓；sL / bL / tL 浅色主题里底 / 框线 / 字的明暗挪多少；dL 深色主题明暗挪多少；
 * ah / ak / adL 强调色色相、浓淡倍数、明暗挪多少。
 *
 * **和原型差的一处（改进）**：某一个角色的参数没给（`nh` 没给 = 中性色照旧，`ah` 没给 = 强调色照旧），这一类颜色原样返回、不在 OKLCH 里绕一圈——绕一圈
 * 会差 ±1。默认主题是一个参数都不给，所以每一种颜色都原样（单子：默认主题一个像素都不变）；「自定义」只改了强调色时，底和字也一点不动。原型里浅色主题的
 * 状态色也绕一圈，这里原样返回（色相、明暗本来就都不动）。
 */
export type ThemeParams = {
  dark?: boolean;
  nh?: number;
  nk?: number;
  sc?: number;
  sL?: number;
  bL?: number;
  tL?: number;
  dL?: number;
  ah?: number;
  ak?: number;
  adL?: number;
};

export type ColorKind = "neutral" | "accent" | "semantic";

const clamp = (x: number, a: number, c: number): number => Math.min(c, Math.max(a, x));
/** 深色主题把明暗倒过来：纸面 L .994 → .175，正文字 L .35 → .79。 */
export const invertL = (L: number): number => clamp(1.13 - 0.96 * L, 0.12, 0.96);

export function colorKind(L: number, C: number, H: number): ColorKind {
  const warm = H >= 50 && H <= 100;
  const base = L > 0.94 ? 0.009 : L > 0.85 ? 0.018 : 0.026;
  if (warm) return C - base > 0.006 ? "accent" : "neutral";
  return C >= 0.04 || (L > 0.85 && C >= 0.012) ? "semantic" : "neutral";
}

export function mapRgb(P: ThemeParams, rgb: Rgb): Rgb {
  const [L, C, H] = rgb2oklch(rgb[0], rgb[1], rgb[2]);
  const kind = colorKind(L, C, H);
  if (kind === "neutral") {
    if (P.nh === undefined && P.dark !== true) return rgb;
    const H2 = P.nh ?? H;
    let C2 = P.nh === undefined ? C : Math.min(C * (P.nk ?? 1), 0.06);
    if (L > 0.85 && P.sc) C2 = Math.max(C2, P.sc);
    const L2 =
      P.dark === true
        ? invertL(L) + (P.dL ?? 0)
        : clamp(L + (L > 0.85 ? (P.sL ?? 0) : 0) + (L > 0.85 && L < 0.935 ? (P.bL ?? 0) : 0) + (L < 0.75 ? (P.tL ?? 0) : 0), 0.08, 1);
    return oklch2rgb(L2, C2, H2);
  }
  if (kind === "accent") {
    if (P.ah === undefined && P.dark !== true) return rgb;
    const H2 = P.ah ?? H;
    let C2 = C * (P.ak ?? 1);
    let L2: number;
    if (P.dark === true) {
      if (L > 0.8) {
        L2 = invertL(L) + 0.02 + (P.dL ?? 0);
        C2 = Math.min(C2, 0.045);
      } else L2 = Math.max(0.72, L + 0.22);
    } else L2 = clamp(L + (L < 0.8 ? (P.adL ?? 0) : (P.sL ?? 0) * 0.6), 0.1, 0.99);
    return oklch2rgb(L2, C2, H2);
  }
  if (P.dark !== true) return rgb;
  if (L > 0.8) return oklch2rgb(invertL(L) + (P.dL ?? 0), Math.min(C, 0.045), H);
  if (L < 0.4) return oklch2rgb(invertL(L), C, H);
  return oklch2rgb(Math.min(0.86, L + 0.08), C, H);
}

/** 这一组参数动不动某一类颜色（一个都不动的就是默认主题）。 */
export function isIdentity(P: ThemeParams): boolean {
  return P.nh === undefined && P.ah === undefined && P.dark !== true;
}
