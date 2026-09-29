import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, FONTS } from "./appearance";
import { manuscriptLook } from "./PlainTextManuscript";

/**
 * 正文的「宋体 / 黑体」用的是软件自带的思源宋体 / 思源黑体（作者 2026-09-29：「用自带思源宋体和思源黑体」）。
 *
 * 字体表写的名字和自带那两个包注册的名字对不上时，浏览器不报错、不警告，正文悄悄掉到下一个名字上——09-13 到 09-29 正文就这样
 * 一直是系统的 Songti SC / PingFang SC，没有一条测试红过。所以这里不抄名字：从包自己的样式表里读它注册了什么，再拿字体表去对。
 * 「屏幕上真的是它画的」只有真浏览器答得了，在 `e2e/bundled-fonts.spec.ts`。
 */

// 自带那两份字体的样式表原文（`src/main.tsx` 挂的就是这两个文件）：名字从这里来，不在测试里再写一遍。
// ~~`?raw` 导入~~：vitest 这边 `css: false`，`.css?raw` 拿回来是空串，一条都对不上还全红——照文件读。
const resolve = createRequire(import.meta.url).resolve;
const serifCss = readFileSync(resolve("@fontsource-variable/noto-serif-sc/wght.css"), "utf8");
const sansCss = readFileSync(resolve("@fontsource-variable/noto-sans-sc/wght.css"), "utf8");
const indexCss = readFileSync(join(__dirname, "index.css"), "utf8");

function registered(css: string): Set<string> {
  return new Set([...css.matchAll(/font-family:\s*['"]([^'"]+)['"]/g)].map((match) => match[1]));
}

function families(stack: string): string[] {
  return stack.split(",").map((one) => one.trim().replace(/^["']|["']$/g, ""));
}

const SERIF = registered(serifCss);
const SANS = registered(sansCss);
const BUNDLED = new Set([...SERIF, ...SANS]);

const stackOf = (id: string) => families(FONTS.find((one) => one.id === id)!.stack);

describe("正文字体用的是软件自带的那两份", () => {
  it("自带的两个包各注册一个名字（名字变了，下面几条跟着它走）", () => {
    expect([...SERIF]).toHaveLength(1);
    expect([...SANS]).toHaveLength(1);
  });

  it("字体表和 @theme 里写的每个 Noto 名字，都是自带那两个包注册过的", () => {
    const written = [
      ...FONTS.flatMap((font) => families(font.stack)),
      ...[...indexCss.matchAll(/--font-(?:sans|serif):([^;]+);/g)].flatMap((match) => families(match[1])),
    ].filter((name) => name.startsWith("Noto"));
    expect(written.length).toBeGreaterThanOrEqual(6);
    expect(written.filter((name) => !BUNDLED.has(name))).toEqual([]);
  });

  it("宋体那一档首选自带的思源宋体，黑体那一档首选自带的思源黑体；系统字体排在后面兜底", () => {
    expect(SERIF.has(stackOf("serif")[0])).toBe(true);
    expect(stackOf("serif")).toContain("Songti SC");
    expect(SANS.has(stackOf("sans")[0])).toBe(true);
    expect(stackOf("sans")).toContain("PingFang SC");
  });

  it("楷体、仿宋照旧首选系统字体，排在后面兜底的是自带的思源宋体", () => {
    for (const id of ["kai", "fangsong"]) {
      const stack = stackOf(id);
      expect(BUNDLED.has(stack[0])).toBe(false);
      expect(stack.filter((name) => SERIF.has(name))).toHaveLength(1);
    }
  });

  it("默认是宋体那一档；正文和 live 预览读的是同一张表（manuscriptLook），首选自带的思源宋体", () => {
    expect(DEFAULT_APPEARANCE.font).toBe("serif");
    const look = manuscriptLook(DEFAULT_APPEARANCE);
    expect(SERIF.has(families(String(look.text.fontFamily))[0])).toBe(true);
    expect(SANS.has(families(String(manuscriptLook({ ...DEFAULT_APPEARANCE, font: "sans" }).text.fontFamily))[0])).toBe(true);
  });
});
