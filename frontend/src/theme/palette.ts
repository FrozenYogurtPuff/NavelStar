import indexCss from "../index.css?raw";
import { oklch2rgb, parseHex, type Rgb } from "./oklch";

/**
 * 调色板（主题第 1 段收进 `index.css` 的那一块 `:root { --c-<色值>: <色值> }`）读成一张表：主题换的就是这张表里每一格的值。
 *
 * **直接读 `index.css` 的原文**（`?raw`），不另抄一份：调色板加一格、删一格，这里跟着变，不会两份对不上。每一格的键本身就写着默认值
 * （`--c-fffdf9`、`--c-r60-40-20-0_10`），值和键对得上由 `themeColors.test.ts` 守着。
 *
 * - `family`：那一格在 `index.css` 里排在哪一组底下（surface / line / ink / accent / ok / danger / info / tint / shadow）——照用法分的，主题要它分出
 *   阴影（深色主题下阴影换成黑的、浓一点）和「底」（背景图要透过来的那几格）。
 * - 角色名（`@theme` 里 `--color-paper: var(--c-fffdf9)` 那种）：Tailwind 把它们写在 `:root` 上，`var()` 在 `:root` 上就换成了值、往下传的是换好的值。
 *   某一块区域（图标栏、列表栏、正文纸面）另有一组颜色时，那一块里要把这些角色名重新声明一遍，不然它们还是 `:root` 上那一套。
 * - Tailwind 自带的几种颜色（`bg-white` 那些，`var(--color-white)`）也归主题：`bg-white` 用了 347 处，深色主题里不换就是一块块白的。
 */
export type PaletteEntry = {
  key: string;
  rgb: Rgb;
  /** 0–1；不透明的是 1。 */
  alpha: number;
  family: string;
};

const ENTRY = /^\s*--c-([\w-]+):\s*([^;]+);/;
const ALIAS = /^\s*--c-([\w-]+):\s*var\(--c-([\w-]+)\);/gm;
const FAMILY = /^\s*\/\*\s*([a-z]+)\s*\*\/\s*$/;
const ROLE = /--color-([\w-]+):\s*var\(--c-([\w-]+)\)/g;

function parseValue(value: string): { rgb: Rgb; alpha: number } | null {
  const hex = value.trim().toLowerCase();
  const eight = /^#([0-9a-f]{6})([0-9a-f]{2})$/.exec(hex);
  if (eight !== null) {
    const rgb = parseHex(`#${eight[1]}`);
    return rgb === null ? null : { rgb, alpha: parseInt(eight[2], 16) / 255 };
  }
  const plain = parseHex(hex);
  if (plain !== null) return { rgb: plain, alpha: 1 };
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(hex);
  if (rgba !== null) return { rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], alpha: rgba[4] === undefined ? 1 : Number(rgba[4]) };
  return null;
}

export function parsePalette(css: string): PaletteEntry[] {
  const start = css.indexOf(":root {");
  const end = css.indexOf("\n}", start);
  const block = start < 0 || end < 0 ? "" : css.slice(start, end);
  const entries: PaletteEntry[] = [];
  let family = "other";
  for (const line of block.split("\n")) {
    const fam = FAMILY.exec(line);
    if (fam !== null) {
      family = fam[1];
      continue;
    }
    const m = ENTRY.exec(line);
    if (m === null) continue;
    const parsed = parseValue(m[2]);
    if (parsed !== null) entries.push({ key: m[1], ...parsed, family });
  }
  return entries;
}

/**
 * 颜色合并（作者 11-17「合，正文字色不动」）以后被并掉的那几格：`--c-a1968b: var(--c-a0958a)`。它们没有自己的值，跟着指着的那一格走——主题只算留下的那几格，
 * 别名在 `:root` 上自己就解开成换过的那一格；某一块区域里另有一组颜色时，别名要和角色名一样在那一块里重新声明（`engine.ts`）。
 */
export function parseAliases(css: string): { key: string; target: string }[] {
  const start = css.indexOf(":root {");
  const end = css.indexOf("\n}", start);
  const block = start < 0 || end < 0 ? "" : css.slice(start, end);
  return [...block.matchAll(ALIAS)].map((m) => ({ key: m[1], target: m[2] }));
}

export function parseRoles(css: string): { role: string; key: string }[] {
  return [...css.matchAll(ROLE)].map((m) => ({ role: m[1], key: m[2] }));
}

export const PALETTE: readonly PaletteEntry[] = parsePalette(indexCss);
export const ROLES: readonly { role: string; key: string }[] = parseRoles(indexCss);
export const ALIASES: readonly { key: string; target: string }[] = parseAliases(indexCss);

/**
 * Tailwind 自带、界面里用到的那几种（`frontend/node_modules/tailwindcss/theme.css` 里的值；全仓 grep 过：white 347 处、black 3、另 emerald / rose / sky / amber
 * 共 14 处）。默认主题不覆盖它们，Tailwind 自己的值原样。
 */
const OKLCH_BUILTINS: readonly [string, number, number, number][] = [
  ["amber-50", 0.987, 0.022, 95.277],
  ["amber-500", 0.769, 0.188, 70.08],
  ["emerald-500", 0.696, 0.17, 162.48],
  ["emerald-700", 0.508, 0.118, 165.612],
  ["emerald-800", 0.432, 0.095, 166.913],
  ["sky-50", 0.977, 0.013, 236.62],
  ["rose-50", 0.969, 0.015, 12.422],
  ["rose-500", 0.645, 0.246, 16.439],
  ["rose-700", 0.514, 0.222, 16.935],
  ["rose-800", 0.455, 0.188, 13.697],
];

export const TAILWIND_BUILTINS: readonly { name: string; rgb: Rgb }[] = [
  { name: "white", rgb: [255, 255, 255] },
  { name: "black", rgb: [0, 0, 0] },
  ...OKLCH_BUILTINS.map(([name, L, C, H]) => ({ name, rgb: oklch2rgb(L, C, H) })),
];
