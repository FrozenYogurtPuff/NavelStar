import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { fadeDeclaration, floatAlphaCss } from "./floatAlphaCss";

/**
 * 浮窗里整页跟着透明度走那几条孪生规则（`floatAlphaCss.ts`，单子 order-float-page-alpha）。拿真 postcss 跑：开发时 Tailwind 出的嵌套写法、构建时展开过的写法都认。
 * 真浏览器里量出来的不透明度在 e2e `float-page-alpha.spec.ts`。
 */
const run = (css: string) => postcss([floatAlphaCss()]).process(css, { from: undefined }).css;
const FADE = (color: string) => `color-mix(in srgb, ${color} calc(var(--float-bg-in-text, 1) * 100%), transparent)`;

describe("floatAlphaCss", () => {
  it("底色那一条后面紧跟一条孪生：前面加 :where([data-float-alpha])、只留颜色、颜色乘 --float-bg-in-text；同一层", () => {
    const out = run("@layer utilities { .bg-a { background-color: #fffdf9; color: #38332e; padding: 4px } .p-2 { padding: 8px } }");
    expect(out).toBe(
      `@layer utilities { .bg-a { background-color: #fffdf9; color: #38332e; padding: 4px } :where([data-float-alpha]) .bg-a { background-color: ${FADE("#fffdf9")} } .p-2 { padding: 8px } }`,
    );
  });

  it("嵌套写法（开发时）：整条连 &:hover / @media 一起配孪生，只剩要改的那一格", () => {
    const out = run(".hover\\:bg-b { &:hover { @media (hover: hover) { background-color: var(--color-x); opacity: 0.5 } } }");
    expect(out).toContain(`:where([data-float-alpha]) .hover\\:bg-b { &:hover { @media (hover: hover) { background-color: ${FADE("var(--color-x)")} } } }`);
    expect(out.match(/opacity/g)?.length).toBe(1);
  });

  it("描边色、四边 / 逻辑方向的描边色、Tailwind 投影色都改；投影里夹着的颜色字面量改、偏移量不动", () => {
    expect(fadeDeclaration("border-color", "#ded4c9")).toBe(FADE("#ded4c9"));
    expect(fadeDeclaration("border-top-color", "rgb(1 2 3)")).toBe(FADE("rgb(1 2 3)"));
    expect(fadeDeclaration("border-inline-start-color", "#fff")).toBe(FADE("#fff"));
    expect(fadeDeclaration("--tw-shadow-color", "#000")).toBe(FADE("#000"));
    expect(fadeDeclaration("--tw-shadow", "0 1px 3px 0 var(--tw-shadow-color, rgb(0 0 0 / 0.1))")).toBe(
      `0 1px 3px 0 var(--tw-shadow-color, ${FADE("rgb(0 0 0 / 0.1)")})`,
    );
    expect(fadeDeclaration("box-shadow", "0 8px 24px rgba(56,40,20,0.25)")).toBe(`0 8px 24px ${FADE("rgba(56,40,20,0.25)")}`);
  });

  it("颜色收成调色板以后（主题第 1 段）：投影里的 var(--c-…) / var(--color-…) 也乘；外面那层 var(--tw-shadow-color, …) 不动；底色、描边色本来就认 var()", () => {
    expect(fadeDeclaration("--tw-shadow", "0 10px 28px var(--tw-shadow-color, var(--c-r73-58-43-0_18))")).toBe(
      `0 10px 28px var(--tw-shadow-color, ${FADE("var(--c-r73-58-43-0_18)")})`,
    );
    expect(fadeDeclaration("box-shadow", "0 8px 24px var(--c-r60-40-20-0_16)")).toBe(`0 8px 24px ${FADE("var(--c-r60-40-20-0_16)")}`);
    expect(fadeDeclaration("box-shadow", "inset 0 0 0 1px var(--color-line)")).toBe(`inset 0 0 0 1px ${FADE("var(--color-line)")}`);
    expect(fadeDeclaration("box-shadow", "0 1px 2px var(--tw-shadow-color)")).toBeNull();
    expect(fadeDeclaration("background-color", "var(--c-fffdf9)")).toBe(FADE("var(--c-fffdf9)"));
    expect(fadeDeclaration("border-color", "var(--c-d8cfc4)")).toBe(FADE("var(--c-d8cfc4)"));
  });

  it("不改的：字色、fill / stroke（图算字那一层）、焦点圈、渐变 / 带图的 background、关键字、没有颜色的投影", () => {
    for (const [prop, value] of [
      ["color", "#38332e"],
      ["fill", "#c59a62"],
      ["stroke", "currentColor"],
      ["outline-color", "#c59a62"],
      ["--tw-ring-color", "#c59a62"],
      ["background-image", "linear-gradient(#fff, #000)"],
      ["background", "url(a.png) no-repeat"],
      ["background-color", "transparent"],
      ["background-color", "inherit"],
      ["box-shadow", "var(--tw-inset-shadow), var(--tw-ring-shadow), var(--tw-shadow)"],
    ] as const) {
      expect(fadeDeclaration(prop, value), `${prop}: ${value}`).toBeNull();
    }
    expect(fadeDeclaration("background", "#fff")).toBe(FADE("#fff"));
  });

  it("@keyframes 里的不配孪生；没有要改的颜色的规则不配；只跑一遍不会给孪生再配孪生", () => {
    const out = run("@keyframes pulse { 0% { background-color: #fff } } .t { color: red } .b { background-color: #000 }");
    expect(out.match(/:where\(\[data-float-alpha\]\)/g)?.length).toBe(1);
    expect(out).toContain("@keyframes pulse { 0% { background-color: #fff } }");
  });

  it("一条规则好几个选择器：每个都加前缀", () => {
    const out = run(".a, .b:hover { border-color: #111 }");
    expect(out).toContain(`:where([data-float-alpha]) .a, :where([data-float-alpha]) .b:hover { border-color: ${FADE("#111")} }`);
  });
});
