import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";
import { LAYER, PAGE_CEILING, type Layer } from "./layers";

/**
 * 页面上谁压着谁（`layers.ts`）。
 *
 * 1. **那几档的先后**——CONTROL 09-30 定的那一条规矩本身：页面本身 < 常驻浮层 < 浮窗 < 弹层 < 模态框 < 确认框 / 选择框 < 拖动时跟手的。
 *    真浏览器里「那一点上到底是谁」量在 `e2e/float-layers.spec.ts`（`elementFromPoint`）；这里守的是数。
 * 2. **源码里没有散落的数**：各页里面那几格自己的层级不过 `PAGE_CEILING`，要浮在页面上的都走 `LAYER`。在哪个新弹层上顺手写一个
 *    `z-40`，它今天压得住浮窗，档位一挪它就掉到浮窗底下——这一条红，让它换成 `LAYER.popup`。
 *
 * 扫描口径同 `screenWords.test.ts`：`frontend/src` 下的 `.ts` / `.tsx`，测试文件除外；用 TypeScript 自己的解析器切，只看字符串字面量、
 * 模板字符串的每一段，和 `zIndex: <数>` 那一种行内样式——**注释不在语法树里**，注释里写着的旧数（`~~z-30~~`）不算。
 */

const SRC_ROOT = __dirname;
const ts = createRequire(__filename)("typescript") as typeof TS;

const ORDER: readonly Layer[] = ["dock", "float", "popup", "modal", "liveBar", "confirm", "drag"];

/** 一个 z 类名写的是几：`z-40` / `z-[35]` / `-z-10`。认不出来是 `null`。 */
function zValue(token: string): number | null {
  const match = /^(-?)z-(?:(\d+)|\[(\d+)\])$/.exec(token);
  if (match === null) return null;
  const value = Number(match[2] ?? match[3]);
  return match[1] === "-" ? -value : value;
}

/**
 * `history/` 下那两个框身上还写着 `z-40`：fe 的活（历史版本面板），这一轮没动；那个数就是 `LAYER.modal`。收进 `LAYER` 之后把这一条删掉。
 * 只放行「在 `history/` 底下、正好等于 `modal` 那一档」这一种，别的数照红。
 */
function allowed(file: string, value: number): boolean {
  return file.startsWith(`history${sep}`) && value === zValue(LAYER.modal);
}

type Found = { file: string; line: number; token: string; value: number };

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** 一份源码里写着的层级：类名里的 `z-*`（带变体前缀的也算，`hover:z-10`），和 `zIndex: <数>`。 */
function layersIn(path: string): Found[] {
  const file = relative(SRC_ROOT, path);
  const source = readFileSync(path, "utf-8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Found[] = [];
  const at = (node: TS.Node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  const visit = (node: TS.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      for (const word of node.text.split(/\s+/)) {
        const token = word.split(":").at(-1)?.replace(/^!/, "") ?? "";
        const value = zValue(token);
        if (value !== null) found.push({ file, line: at(node), token: word, value });
      }
    }
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "zIndex" &&
      ts.isNumericLiteral(node.initializer)
    ) {
      found.push({ file, line: at(node), token: `zIndex: ${node.initializer.text}`, value: Number(node.initializer.text) });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("页面上的层级（layers.ts）", () => {
  it("从下到上：页面本身 < 常驻浮层 < 浮窗 < 弹层 < 模态框 < live 里那一行 < 确认框 / 选择框 < 拖动时跟手的", () => {
    const ladder = ORDER.map((layer) => ({ layer, value: zValue(LAYER[layer]) }));
    for (const { layer, value } of ladder) expect(value, `LAYER.${layer} 认不出是几：${LAYER[layer]}`).not.toBeNull();
    // 常驻浮层要压得住页面里任何一格。
    expect(ladder[0].value!).toBeGreaterThan(PAGE_CEILING);
    for (let index = 1; index < ladder.length; index += 1) {
      expect(ladder[index].value!, `${ladder[index].layer} 要在 ${ladder[index - 1].layer} 上面`).toBeGreaterThan(ladder[index - 1].value!);
    }
    // 这几档本身是 Tailwind 认得的类名（从源码里认，所以是整串写在 `layers.ts` 里的字面量）。
    expect(Object.values(LAYER).every((token) => /^z-(\d+|\[\d+\])$/.test(token))).toBe(true);
  });

  it("源码里再没有散落的数：各页里面那几格不过 30，浮在页面上的都走 LAYER", () => {
    const files = sourceFilesUnder(SRC_ROOT).filter((path) => relative(SRC_ROOT, path) !== "layers.ts");
    // 扫空了下面那一句就恒真：先问这道守卫自己还醒着（同 `sourceBytes.test.ts`）。
    expect(files.length).toBeGreaterThan(100);
    const all = files.flatMap(layersIn);
    // 真有东西被认出来——各页里那几格（正文的节拍标签 `z-[22]`、「移除范围」小圈 `z-30`……）都在里面。
    expect(all.some((one) => one.file === "PlainTextManuscript.tsx" && one.token === "z-[22]")).toBe(true);
    const offenders = all
      .filter((one) => one.value > PAGE_CEILING && !allowed(one.file, one.value))
      .map((one) => `${one.file}:${one.line} ${one.token}`);
    expect(offenders).toEqual([]);
  });
});
