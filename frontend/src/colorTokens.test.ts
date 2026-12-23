import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `src/` 里用到的每一个 `--c-xxxxxx`（调色板那一族，六位十六进制）都要在 `index.css` 里有定义（单子 UIPOLISH 返修 2）。没定义的那一个浏览器退回继承的颜色，
 * 灰着的按钮看着和能点的一样——右键菜单灰着那一项用的 `--c-b4aaa0` 就是这样，546 个里就它一个，没有哪条测试红过（jsdom 不算颜色）。
 * 只扫产品代码（不扫 `*.test.*`、夹具）：测试里写的颜色不上屏幕。
 */
const ROOT = __dirname;
const TOKEN = /--c-([0-9a-f]{6})(?![0-9a-z_-])/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    if (!/\.(tsx?|css)$/.test(name) || /\.test\.|testkit|test-setup|fixture/.test(name)) return [];
    return [path];
  });
}

function undefinedColorTokens(files: readonly { name: string; text: string }[], css: string): string[] {
  const defined = new Set([...css.matchAll(/--c-([0-9a-f]{6})\s*:/g)].map((match) => match[1]));
  const missing: string[] = [];
  for (const file of files) {
    for (const match of file.text.matchAll(TOKEN)) {
      if (!defined.has(match[1])) missing.push(`${file.name}: --c-${match[1]}`);
    }
  }
  return [...new Set(missing)].sort();
}

describe("调色板 · 用到的颜色都有定义", () => {
  it("src/ 里每一个 --c-xxxxxx 都在 index.css 里定义过", () => {
    const css = readFileSync(join(ROOT, "index.css"), "utf8");
    const files = sources(ROOT).map((path) => ({ name: relative(ROOT, path), text: readFileSync(path, "utf8") }));
    expect(files.length).toBeGreaterThan(100);
    expect(undefinedColorTokens(files, css)).toEqual([]);
  });

  it("判据认得出没定义的那一个（不是一句永远说「没有」的话）", () => {
    const css = ":root { --c-111111: #111111; }";
    expect(undefinedColorTokens([{ name: "a.tsx", text: 'className="text-(color:--c-111111) bg-(color:--c-222222)"' }], css)).toEqual(["a.tsx: --c-222222"]);
  });
});
