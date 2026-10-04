import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

/**
 * **`line-clamp-*` 不许和 `display` 那一族的类写在同一个字面量里**（10-05，be 的 live 收尾报告 §4 第 1 条，CONTROL 定的「都修」）。
 *
 * `line-clamp-N` 靠的是 `display: -webkit-box`，`block` / `flex` / `grid` / `inline*` 也都写 `display`。两个写在一起时谁赢**看生成的样式表里
 * 谁在后面**，不看类名的先后——而 `.block` 就排在三个 `.line-clamp-*` 后面（`vite build` 出来的 CSS 里核过），行数限制当场失效。改之前
 * 全仓 10 处写的是 `block line-clamp-*`：计划页左栏节点那一行写的是「一行」，真浏览器里摆了 2–3 行。jsdom 不排版，这件事组件测试里看不见，
 * 所以这里守写法；真浏览器量高度的在 `e2e/line-clamp-and-live-rows.spec.ts`。
 *
 * 扫描口径同 `layers.test.ts`：`frontend/src` 下的 `.ts` / `.tsx`，测试文件除外；TypeScript 自己的解析器切，只看字符串字面量和模板字符串
 * 的每一段——**注释不在语法树里**，注释里写着的旧写法不算。按整词比（`flex-1` 不是 `flex`），变体前缀要一样才算叠写（`hidden md:line-clamp-2`
 * 是两个断点各说各的，不算）。`open ? "block" : "line-clamp-3"` 那种二选一是两个字面量，也不算。
 */

const SRC_ROOT = __dirname;
const ts = createRequire(__filename)("typescript") as typeof TS;

/** 写 `display` 的那几个类（Tailwind 4）。 */
const DISPLAY = new Set([
  "block",
  "inline-block",
  "inline",
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "table",
  "inline-table",
  "flow-root",
  "contents",
  "list-item",
  "hidden",
]);

type Found = { file: string; line: number; text: string };

/** 一段类名里有没有叠写：同一个变体前缀下，既有 `line-clamp-N` 又有一个 `display` 类。 */
function clashes(text: string): boolean {
  const byVariant = new Map<string, Set<string>>();
  for (const word of text.split(/\s+/)) {
    if (word === "") continue;
    const at = word.lastIndexOf(":");
    const variant = at < 0 ? "" : word.slice(0, at);
    const token = (at < 0 ? word : word.slice(at + 1)).replace(/^!/, "");
    const held = byVariant.get(variant) ?? new Set<string>();
    held.add(token);
    byVariant.set(variant, held);
  }
  return [...byVariant.values()].some(
    (tokens) => [...tokens].some((token) => /^line-clamp-(\d+|\[\d+\])$/.test(token)) && [...tokens].some((token) => DISPLAY.has(token)),
  );
}

/** 一份源码里叠写的那几段。 */
function clashesIn(file: string, source: string): Found[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Found[] = [];
  const visit = (node: TS.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (clashes(node.text)) {
        found.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, text: node.text.trim() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("line-clamp 不和 display 类叠写", () => {
  it("扫描器认得出叠写、放得过不算的那几种（不然下面那一条扫了个空也是绿的）", () => {
    const sample = [
      "export const A = () => <span className=\"mt-1 block line-clamp-1 text-[13px]\">x</span>;",
      "export const B = (n: string) => <span className={`mt-0.5 line-clamp-2 block ${n}`}>x</span>;",
      "export const C = (open: boolean) => <span className={open ? \"block\" : \"line-clamp-3\"}>x</span>;",
      "export const D = () => <span className=\"line-clamp-2 flex-1 min-w-0\">x</span>;",
      "export const E = () => <span className=\"hidden md:line-clamp-2\">x</span>;",
      "/* 注释里写着 `block line-clamp-1` 不算 */",
    ].join("\n");
    expect(clashesIn("sample.tsx", sample).map((one) => one.line)).toEqual([1, 2]);
  });

  it("frontend/src 里一处都没有", () => {
    const found = sourceFilesUnder(SRC_ROOT).flatMap((path) => clashesIn(relative(SRC_ROOT, path), readFileSync(path, "utf-8")));
    expect(found).toEqual([]);
  });
});
