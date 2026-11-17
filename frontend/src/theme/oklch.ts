/**
 * sRGB ↔ OKLCH（Björn Ottosson 的 OKLab），照主题原型 `exp-batch9-evidence/ui/theme/oklch.mjs` 抄过来（单子 order-themes 第 2 节「照抄或改进都行」）：
 * 换主题时一种颜色按角色在 OKLCH 里换色相、浓淡、明暗，再落回 sRGB；落不进 sRGB 的把浓淡一点点收小直到落进来。另带对比度（WCAG 2 的相对亮度）。
 */
export type Rgb = readonly [number, number, number];

export const toLin = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

export const fromLin = (c: number): number => {
  const x = Math.min(1, Math.max(0, c));
  const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(v * 255);
};

export function rgb2oklch(r: number, g: number, b: number): [number, number, number] {
  const R = toLin(r);
  const G = toLin(g);
  const B = toLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, Bb), ((Math.atan2(Bb, A) * 180) / Math.PI + 360) % 360];
}

export function oklch2rgb(L: number, C: number, H: number): [number, number, number] {
  for (let c = C; c >= 0; c -= 0.004) {
    const a = c * Math.cos((H * Math.PI) / 180);
    const b = c * Math.sin((H * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    if (r >= -0.002 && r <= 1.002 && g >= -0.002 && g <= 1.002 && bb >= -0.002 && bb <= 1.002) return [fromLin(r), fromLin(g), fromLin(bb)];
  }
  const v = fromLin(Math.max(0, L) ** 3);
  return [v, v, v];
}

/** `#rrggbb` / `#rgb` → [r, g, b]。认不得的给 `null`。 */
export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (m === null) return null;
  const h = m[1].length === 3 ? [...m[1]].map((ch) => ch + ch).join("") : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 2 的相对亮度。 */
export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/** 两种不透明颜色的对比度（1–21）。 */
export function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 半透明的 `top`（alpha 0–1）叠在不透明的 `under` 上，照浏览器在 sRGB 里按 alpha 混的算法。 */
export function over(top: Rgb, alpha: number, under: Rgb): [number, number, number] {
  return [0, 1, 2].map((i) => Math.round(top[i] * alpha + under[i] * (1 - alpha))) as [number, number, number];
}
