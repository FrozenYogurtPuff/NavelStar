import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
  调色板在单元测试里（主题第 1 段，单子 order-themes）。写死的颜色收成了 `index.css` 里 `:root` 那一块调色板（`--c-<色值>`），类名成了
  `bg-(color:--c-fffdf9)`，样式里成了 `var(--c-…)`；角色名（`--color-paper`）在 `@theme static`，指向调色板。jsdom 不解析 `var()`、也没有 Tailwind 的样式，
  原来「量真样式表算出来的颜色」「从类名里取色值算对比度」那几条要问的仍是**默认主题下**是哪个颜色：这里照 `index.css` 换回默认值。
*/

let palette: Map<string, string> | null = null;
let roles: Map<string, string> | null = null;
let aliases: Map<string, string> | null = null;

function load(): void {
  if (palette !== null && roles !== null && aliases !== null) return;
  const css = readFileSync(join(__dirname, "index.css"), "utf8");
  palette = new Map();
  roles = new Map();
  aliases = new Map();
  for (const match of css.matchAll(/^\s*--c-([\w-]+):\s*([^;]+);/gm)) {
    const value = match[2].trim();
    // 颜色合并（作者 11-17）：被并掉的那一格是别名 `var(--c-<留下那一格>)`，默认值就是那一格的值。
    const alias = /^var\(--c-([\w-]+)\)$/.exec(value)?.[1];
    if (alias !== undefined) aliases.set(match[1], alias);
    else palette.set(match[1], value);
  }
  for (const [key, target] of aliases) palette.set(key, palette.get(target) ?? `var(--c-${target})`);
  for (const match of css.matchAll(/^\s*--color-([\w-]+):\s*var\(--c-([\w-]+)\);/gm)) roles.set(match[1], match[2]);
}

/** 调色板：`--c-` 后面那一截 → 默认值。 */
export function paletteDefaults(): Map<string, string> {
  load();
  return palette as Map<string, string>;
}

/** 别名（颜色合并并掉的那几格）→ 它指着的那一格。 */
export function paletteAliases(): Map<string, string> {
  load();
  return aliases as Map<string, string>;
}

/** 角色名（不带 `--color-`）→ 它指向的调色板那一格（`--c-` 后面那一截）。 */
export function roleKeys(): Map<string, string> {
  load();
  return roles as Map<string, string>;
}

/** 一段文本里的 `var(--c-…)`、`var(--color-<角色>)` 换成默认值（给原样注进 jsdom 的样式表、读 style 上的颜色用）。 */
export function resolveColorVars(text: string): string {
  const colors = paletteDefaults();
  const named = roleKeys();
  return text
    .replace(/var\(--c-([\w-]+)\)/g, (whole, key: string) => colors.get(key) ?? whole)
    .replace(/var\(--color-([\w-]+)\)/g, (whole, role: string) => colors.get(named.get(role) ?? "") ?? whole);
}

/**
 * 类名里某个前缀（`bg-`、`hover:bg-`）那一格的颜色，默认主题下的值：`bg-(color:--c-2f7d55)` → `#2f7d55`；还写着色值的 `bg-[#2f7d55]` 照旧取。
 * 带透明度后缀（`/30`）的不认（那不是一个整色）。没有就是 `undefined`。
 */
export function classColor(className: string, prefix: string): string | undefined {
  const colors = paletteDefaults();
  for (const one of className.split(/\s+/)) {
    if (!one.startsWith(prefix) || one.includes("/")) continue;
    const rest = one.slice(prefix.length);
    if (rest.startsWith("[#")) return rest.slice(1, rest.indexOf("]"));
    const key = /^\(color:--c-([\w-]+)\)$/.exec(rest)?.[1];
    if (key !== undefined && colors.has(key)) return colors.get(key);
  }
  return undefined;
}
