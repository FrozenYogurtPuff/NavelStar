import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 内部词不上屏（单 copy-pass A 段补 3，同 be 那条 AST 守卫的意思）：前端会上屏的字串里不许有「墓碑」。
 *
 * 「墓碑」是删除记录在代码里的叫法（`?tombstone=1`、`tombstoneId`），作者在屏幕上看到的应该是「删除记录」。11-12 清点时前端自己还有三处
 * （`session.tsx` 两处「那一次删除没拿到墓碑，撤不回来。」、`writes.ts`「墓碑的响应形状不对。」），后端那一处是 404 的 detail。
 *
 * 怎么查：`src` 下产品源码（测试、测试用的假服务、`test-setup.ts` 不算）去掉注释，看每一个字符串字面量（'…'、"…"、`…`）。
 * 注释、标识符、属性名里写「墓碑」照样可以——那不上屏。
 */

const SRC = join(import.meta.dirname, ".");
const INTERNAL_WORDS = ["墓碑"] as const;

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return productFiles(path);
    if (!/\.tsx?$/.test(entry.name)) return [];
    if (/\.test\.tsx?$/.test(entry.name) || /\.testkit\.tsx?$/.test(entry.name) || entry.name === "test-setup.ts") return [];
    return [path];
  });
}

/** 一份源码里的字符串字面量（带行号），注释跳过。模板字符串连 `${…}` 一起算一个（里面嵌的字面量也在这一段里）。 */
function stringLiterals(source: string): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  let i = 0;
  let line = 1;
  /** 上一个有意义的字符：判断 `/` 是除号还是正则开头。 */
  let previous = "";
  const n = source.length;

  const readTemplate = (start: number): number => {
    // start 指在反引号后面；返回收尾那个反引号后面的位置。
    let at = start;
    let depth = 0;
    while (at < n) {
      const c = source[at];
      if (c === "\n") line += 1;
      if (depth === 0) {
        if (c === "\\") {
          at += 2;
          continue;
        }
        if (c === "`") return at + 1;
        if (c === "$" && source[at + 1] === "{") {
          depth = 1;
          at += 2;
          continue;
        }
      } else if (c === "'" || c === '"') {
        const quote = c;
        at += 1;
        while (at < n && source[at] !== quote && source[at] !== "\n") at += source[at] === "\\" ? 2 : 1;
      } else if (c === "`") {
        at = readTemplate(at + 1);
        continue;
      } else if (c === "{") {
        depth += 1;
      } else if (c === "}") {
        depth -= 1;
      }
      at += 1;
    }
    return at;
  };

  while (i < n) {
    const c = source[i];
    if (c === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      i = end === -1 ? n : end;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      for (let k = i; k < stop; k += 1) if (source[k] === "\n") line += 1;
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      let at = i + 1;
      while (at < n && source[at] !== c && source[at] !== "\n") at += source[at] === "\\" ? 2 : 1;
      found.push({ line, text: source.slice(i + 1, at) });
      i = at + 1;
      previous = "s";
      continue;
    }
    if (c === "`") {
      const startLine = line;
      const end = readTemplate(i + 1);
      found.push({ line: startLine, text: source.slice(i + 1, end - 1) });
      i = end;
      previous = "s";
      continue;
    }
    if (c === "/" && /^$|[(,=:[!&|?{};]/.test(previous)) {
      // 正则字面量：读到收尾的 `/`（字符类里的不算），整段跳过。
      let at = i + 1;
      let inClass = false;
      while (at < n && source[at] !== "\n") {
        if (source[at] === "\\") {
          at += 2;
          continue;
        }
        if (source[at] === "[") inClass = true;
        else if (source[at] === "]") inClass = false;
        else if (source[at] === "/" && !inClass) break;
        at += 1;
      }
      if (source[at] === "/") {
        i = at + 1;
        previous = "s";
        continue;
      }
    }
    if (!/\s/.test(c)) {
      const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 64));
      if (word !== null) {
        previous = word[0] === "return" ? "(" : "a";
        i += word[0].length;
        continue;
      }
      previous = c;
    }
    i += 1;
  }
  return found;
}

describe("内部词不上屏", () => {
  it("取字面量那一步认得出注释、正则、模板里嵌的字（守卫自己先过一遍）", () => {
    const sample = [
      "// 墓碑在注释里不算",
      "/* 墓碑 */ const a = \"删除记录\";",
      "const re = /\"墓碑\"/; const b = `连同 ${count} 样「${name}」`;",
      "const c = '墓碑';",
    ].join("\n");
    const texts = stringLiterals(sample).map((one) => one.text);
    expect(texts).toEqual(["删除记录", "连同 ${count} 样「${name}」", "墓碑"]);
    expect(stringLiterals(sample).find((one) => one.text === "墓碑")?.line).toBe(4);
  });

  it("前端产品源码的字符串字面量里没有「墓碑」", () => {
    const files = productFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const path of files) {
      for (const literal of stringLiterals(readFileSync(path, "utf8"))) {
        if (INTERNAL_WORDS.some((word) => literal.text.includes(word))) hits.push(`src/${relative(SRC, path)}:${literal.line}  ${literal.text}`);
      }
    }
    expect(hits).toEqual([]);
  });

  /*
    单 copy-pass A 段补 2：失败句只有一个前缀（「{操作}失败：{原因}」），认不出的原因走共用那一份（`failureReason.ts`：中文原样、英文说通用一句）。
    ~~导出 / 搜索 / 导入 / 迁移 / 作品包 / 写入队列各自兜底「服务返回了错误：{detail}」「服务返回了 {码}：{detail}」~~——哪一处再写回来，这一条红。
  */
  it("前端产品源码的字符串字面量里没有「服务返回了」", () => {
    const hits: string[] = [];
    for (const path of productFiles(SRC)) {
      for (const literal of stringLiterals(readFileSync(path, "utf8"))) {
        if (literal.text.includes("服务返回了")) hits.push(`src/${relative(SRC, path)}:${literal.line}  ${literal.text}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
