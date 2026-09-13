import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

/**
 * 屏幕上不出现「时刻」——整族守卫。
 *
 * 出处：`.trellis/tasks/archive/2026-09/08-15-story-structure-unification/prd.md:88`「界面上不再出现『基线』
 * 『有效时点』『落点』『时刻』，统一为『初始』『当前故事时间』『对应正文』『对应时间』。」
 * 作者 2026-09-12 裁决「按文档，23 处都改掉」（调度端推荐的是「允许『时刻』、划掉禁令」，作者
 * 没采纳）。其余三个词量过已经是 0 处（「落点」只剩开发者报错里的两句），这一条只守「时刻」。
 *
 * ## 扫描口径
 *
 * - **范围**：`frontend/src` 下所有 `.ts` / `.tsx`，除了测试文件（`*.test.*`）和两份只给测试用
 *   的帮手（`test-setup.ts`、`variants/scrollProbe.ts`——应用代码一次都没 import 过它们）。
 * - **看什么**：会变成字的语法节点——字符串字面量、模板字符串的每一段、JSX 文本、正则字面量。
 *   用 TypeScript 自己的解析器切，**注释天然不在语法树里**：注释不上屏、不在禁令里（「此刻」
 *   「那一刻」本来也不在禁令里——禁的是「时刻」这个词）。
 * - **比「上屏」宽一点，故意的**：`aria-label`、`title`、写入失败条上那句开发者口吻的报错都算。
 *   它们要么上屏、要么被读屏念出来；逐句判「这句永远不会上屏」是判不准的（`session.tsx` 的
 *   `cascadeMismatch` 看着像开发者报错，实际就印在写入失败条上），一律算最稳。
 * - **例外只有样例书里作者写的内容**，逐条列（文件 + 原文），不是整个文件放行。列了的每一条
 *   还得真的找得到——找不到就红：例外名单不许烂在这里，改掉的那一句该从名单上划掉。
 *
 * 不扫后端返回的字（工具结果在「展开本轮明细」里原样上屏）——那是后端的字，单子 132-BE 管；
 * 前端也不拿后端那几句原文当判据，所以后端改字这边不会跟着断。
 */

// 同 `sourceBytes.test.ts`：从这个文件自己所在的目录往下走；vitest 这边 `import.meta.url`
// 不是 `file:` scheme，所以用 `__dirname`。`typescript` 是 CommonJS 包，用 `require` 取整个
// 模块对象，不走 ESM 那一层互操作（那一层认不出它导出的名字）。
const SRC_ROOT = __dirname;
const ts = createRequire(__filename)("typescript") as typeof TS;

const WORD = "时刻";

/** 只给测试用的帮手：路径相对 `SRC_ROOT`。 */
const TEST_ONLY = new Set(["test-setup.ts", join("variants", "scrollProbe.ts")]);

/**
 * 样例书里作者写的内容。**不是界面字**：`fixture.ts` 的 `timeNodes` 是样例书那条时间轴上一个
 * 文件夹的描述，作者怎么写他的书不归界面口径管。真机上 `fixture.ts` 只剩 `withMockedPanels`
 * 取 `thread` 那一格在运行路径上，这一句不在里面。
 */
const AUTHOR_CONTENT: readonly { file: string; text: string }[] = [
  { file: "fixture.ts", text: "界限被试探之后的三个时刻。" },
];

type Found = { line: number; text: string };

/** 一份源码里所有会变成字的节点，连同行号。注释不是节点，所以不在这里。 */
function textsIn(fileName: string, source: string): Found[] {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Found[] = [];
  const visit = (node: TS.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node) ||
      ts.isRegularExpressionLiteral(node)
    ) {
      found.push({
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        text: node.text.trim(),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    if (!/\.tsx?$/.test(entry.name)) return [];
    if (/\.test\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) return [];
    if (TEST_ONLY.has(relative(SRC_ROOT, path))) return [];
    return [path];
  });
}

describe("屏幕上的字 · 不出现「时刻」", () => {
  it("frontend/src 里会变成字的地方一处「时刻」都没有（样例书作者内容除外，逐条列）", () => {
    const files = sourceFilesUnder(SRC_ROOT);
    // 扫空了下面那一句就恒真。这一行测的是守卫自己还醒着（今天是 83 个非测试源文件）。
    expect(files.length).toBeGreaterThan(50);

    const hits = files.flatMap((path) => {
      const file = relative(SRC_ROOT, path);
      return textsIn(path, readFileSync(path, "utf8"))
        .filter((found) => found.text.includes(WORD))
        .map((found) => ({ file, ...found }));
    });
    const isAuthorContent = (hit: { file: string; text: string }) =>
      AUTHOR_CONTENT.some((allowed) => allowed.file === hit.file && allowed.text === hit.text);

    // 收成「文件:行 原文」再比，红的时候直接看得见是哪一处。
    expect(
      hits.filter((hit) => !isAuthorContent(hit)).map((hit) => `${hit.file}:${hit.line} ${hit.text}`),
    ).toEqual([]);
    // 例外名单上的每一条都还真的在：改掉了就该从名单上划掉。
    for (const allowed of AUTHOR_CONTENT) {
      expect(hits.some((hit) => hit.file === allowed.file && hit.text === allowed.text)).toBe(true);
    }
  });

  /**
   * 守卫自己的正向对照：字面量、模板每一段、JSX 文本、JSX 属性、正则里的那个词都认得出来，
   * 注释里的不认。没有这一条，上面那句 `toEqual([])` 可能只是因为扫描器什么都认不出。
   */
  it("扫描器认得出每一种会变成字的写法，不认注释", () => {
    const source = [
      "// 注释里的时刻不算",
      "/* 块注释里的时刻也不算 */",
      'const a = "字面量里的时刻";',
      "const b = `模板头时刻${a}模板中时刻${a}模板尾时刻`;",
      "const c = `无替换模板时刻`;",
      "const d = /正则时刻/;",
      'const e = <span title="属性时刻">JSX 文本时刻</span>;',
    ].join("\n");
    const hits = textsIn("probe.tsx", source)
      .filter((found) => found.text.includes(WORD))
      .map((found) => found.text);

    expect(hits).toEqual([
      "字面量里的时刻",
      "模板头时刻",
      "模板中时刻",
      "模板尾时刻",
      "无替换模板时刻",
      "/正则时刻/",
      "属性时刻",
      "JSX 文本时刻",
    ]);
  });
});
