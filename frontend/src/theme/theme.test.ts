import { describe, expect, it } from "vitest";
import { paletteDefaults } from "../colorVars.testkit";
import { sanitizeTheme } from "./choice";
import {
  contrastTarget,
  customFrom,
  DEFAULT_THEME,
  ensureContrast,
  isDarkChoice,
  isForeground,
  seedOf,
  themeCss,
  themeValue,
  themeZones,
  type ThemeChoice,
} from "./engine";
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { resetAppearanceStore, setAppearance } from "../appearance";
import { liftForDark, useDataColor } from "./dataColor";
import { mapRgb } from "./mapper";
import { contrast, luminance, parseHex, rgb2oklch, type Rgb } from "./oklch";
import { ALIASES, PALETTE, ROLES, TAILWIND_BUILTINS } from "./palette";
import { PRESETS, type PresetId } from "./presets";

/*
  主题第 2 段（单子 order-themes 第 2、3、5 节）：主题是一组参数，颜色由它算出来。这一份守算法本身——默认参数算出来的每一格就是现在的值（第 5 节「生成算法有
  单元测试」）、14 套预设、自定义五项、对比度兜底、老的正文背景搬家。挂到页面上那一层（`apply.ts`）、外观页在别的测试里。
*/
const preset = (id: PresetId): ThemeChoice => ({ id, custom: DEFAULT_THEME.custom });
const custom = (patch: Partial<ThemeChoice["custom"]>): ThemeChoice => ({ id: "custom", custom: { from: "default", bg: null, ...patch } });
const rgbOf = (hex: string): Rgb => parseHex(hex)!;
/** 样式里 `html:root{…}` 或某一块区域里某一格的值。 */
function declared(css: string, selector: string, name: string): string | undefined {
  const block = css.split("\n").find((line) => line.startsWith(`${selector}{`));
  return block === undefined ? undefined : new RegExp(`(?:\\{|;)${name}:([^;}]+)`).exec(block)?.[1];
}

describe("调色板读成表", () => {
  it("`index.css` 里每一格都读到了，值和键对得上（`themeColors.test.ts` 用的是另一份读法，两份数一样）", () => {
    const defaults = paletteDefaults();
    // 颜色合并以后被并掉的那几格是别名（`ALIASES`），不在这张表里：表里加别名正好是调色板全部那几格。
    expect(PALETTE.length + ALIASES.length).toBe(defaults.size);
    expect(ALIASES.length).toBeGreaterThan(300);
    for (const entry of PALETTE) expect(defaults.has(entry.key)).toBe(true);
    expect(PALETTE.find((one) => one.key === "fffdf9")).toMatchObject({ rgb: [255, 253, 249], alpha: 1, family: "surface" });
    expect(PALETTE.find((one) => one.key === "r60-40-20-0_10")).toMatchObject({ rgb: [60, 40, 20], alpha: 0.1, family: "shadow" });
    expect(ROLES.find((one) => one.role === "paper")?.key).toBe("fffdf9");
    expect(TAILWIND_BUILTINS.map((one) => one.name)).toEqual(expect.arrayContaining(["white", "black"]));
  });
});

describe("默认主题：一个像素都不变", () => {
  it("默认参数算出来的每一格 == 现在的值（一种颜色都不在 OKLCH 里绕一圈）", () => {
    const { params, zones } = themeZones(DEFAULT_THEME);
    expect(zones).toEqual([]);
    for (const entry of PALETTE) expect(mapRgb(params, entry.rgb)).toEqual(entry.rgb);
    for (const entry of PALETTE) expect(themeValue(DEFAULT_THEME, entry.key)).toBe(`#${entry.key}`);
  });

  it("默认主题、没有背景图：样式是空的（`index.css` 里的调色板原样生效）", () => {
    expect(themeCss(DEFAULT_THEME)).toBe("");
  });

  it("从默认出发点「自定义」、五项一项都没动：还是空的——点进「自定义」屏幕不跳", () => {
    expect(themeCss(custom({}))).toBe("");
    expect(themeCss({ id: "custom", custom: customFrom(DEFAULT_THEME) })).toBe("");
  });
});

describe("14 套预设", () => {
  it("14 套，名字照原型；深色的是夜墨、深海、墨绿、暮紫", () => {
    expect(PRESETS).toHaveLength(14);
    expect(PRESETS.map((one) => one.name)).toEqual(["默认 · 暖纸", "月白", "竹青", "宣纸", "雾灰", "樱粉", "紫藤", "护眼", "高对比", "夜墨", "深海", "墨绿", "暮紫", "砚台"]);
    expect(PRESETS.filter((one) => isDarkChoice(preset(one.id))).map((one) => one.name)).toEqual(["夜墨", "深海", "墨绿", "暮紫"]);
  });

  it("每一套（除了默认）都换了纸面、正文字、强调色；每一格都有值", () => {
    for (const one of PRESETS.slice(1)) {
      const css = themeCss(preset(one.id));
      for (const key of ["fffdf9", "3f3934", "8b5716"]) {
        const value = declared(css, "html:root", `--c-${key}`);
        expect(value, `${one.name} --c-${key}`).toMatch(/^#[0-9a-f]{6}$/);
        if (one.id !== "inkstone") expect(value, `${one.name} --c-${key}`).not.toBe(`#${key}`);
      }
      for (const entry of PALETTE) expect(declared(css, "html:root", `--c-${entry.key}`), `${one.name} --c-${entry.key}`).toBeDefined();
    }
  });

  it("深色：纸面变深、正文字变浅，`color-scheme: dark`；阴影换成黑的；黑色遮罩还是黑的", () => {
    const css = themeCss(preset("sea"));
    expect(luminance(rgbOf(declared(css, "html:root", "--c-fffdf9")!))).toBeLessThan(0.05);
    expect(luminance(rgbOf(declared(css, "html:root", "--c-3f3934")!))).toBeGreaterThan(0.4);
    expect(declared(css, "html:root", "color-scheme")).toBe("dark");
    expect(declared(css, "html:root", "--c-r60-40-20-0_10")).toMatch(/^rgba\(0,0,0,0\.\d+\)$/);
    expect(declared(css, "html:root", "--color-black")).toBe("#000000");
    expect(luminance(rgbOf(declared(css, "html:root", "--color-white")!))).toBeLessThan(0.05);
  });

  it("砚台：图标栏 + 列表栏那一块深色、角色名在那一块里重新声明；纸面还是浅的", () => {
    const css = themeCss(preset("inkstone"));
    const left = "nav[data-icon-rail], [data-list-column], [data-list-strip]";
    expect(luminance(rgbOf(declared(css, left, "--c-ece5dc")!))).toBeLessThan(0.05);
    expect(declared(css, left, "--color-rail")).toBe("var(--c-ece5dc)");
    expect(declared(css, left, "color-scheme")).toBe("dark");
    expect(luminance(rgbOf(declared(css, "html:root", "--c-fffdf9")!))).toBeGreaterThan(0.9);
  });
});

describe("自定义五项", () => {
  it("从哪一套出发、五项都没动：和那一套一模一样（单子：点「自定义」时五项先填成当前那一套的值）", () => {
    for (const one of PRESETS) expect(themeCss({ id: "custom", custom: customFrom(preset(one.id)) }), one.name).toBe(themeCss(preset(one.id)));
  });

  it("填进去的值：主配色是那一套的列表栏颜色；砚台的最左栏是「深色」", () => {
    expect(seedOf("default").main).toBe("#f5f1eb");
    expect(seedOf("inkstone").rail).toEqual({ mode: "dark" });
    expect(seedOf("sea").main).toBe(themeValue(preset("sea"), "f5f1eb"));
  });

  it("主配色选深的就是深色界面（明暗并进主配色，不另设开关）", () => {
    expect(isDarkChoice(custom({ main: "#2b2f36" }))).toBe(true);
    expect(isDarkChoice(custom({ main: "#e8edf2" }))).toBe(false);
  });

  it("正文纸面：白色 = 那一栏纸面纯白；深色主配色 + 白色纸面，纸面里是深色字（截图 a2/2）", () => {
    const choice = custom({ main: "#2b2f36", paper: { mode: "white" } });
    const css = themeCss(choice);
    const zone = '[data-theme-zone="paper"]';
    expect(declared(css, zone, "--c-fffdf9")).toBe("#ffffff");
    expect(declared(css, zone, "color-scheme")).toBe("light");
    expect(luminance(rgbOf(declared(css, zone, "--c-302d2a")!))).toBeLessThan(0.05);
    expect(luminance(rgbOf(declared(css, "html:root", "--c-302d2a")!))).toBeGreaterThan(0.5);
  });

  it("最左栏：深色 / 自选 都是图标栏那一块自己的颜色；跟主配色没有这一块", () => {
    expect(themeZones(custom({ rail: { mode: "dark" } })).zones.map((z) => z.name)).toEqual(["rail"]);
    expect(themeZones(custom({ rail: { mode: "custom", color: "#3d4a5c" } })).zones.map((z) => z.name)).toEqual(["rail"]);
    expect(themeZones(custom({ rail: { mode: "follow" } })).zones).toEqual([]);
    expect(themeZones(custom({ rail: { mode: "follow" }, from: "inkstone" })).zones).toEqual([]);
  });

  it("强调色自选：强调色那一族换成它的色相，底和字一点不动", () => {
    const css = themeCss(custom({ accent: { mode: "custom", color: "#2f6fb0" } }));
    expect(declared(css, "html:root", "--c-fffdf9")).toBe("#fffdf9");
    expect(declared(css, "html:root", "--c-3f3934")).toBe("#3f3934");
    expect(declared(css, "html:root", "--c-8b5716")).not.toBe("#8b5716");
  });
});

describe("对比度兜底（每一块区域按它自己的底色算）", () => {
  const SURFACES = ["fffdf9", "f7f3ee", "f5f1eb", "ece5dc"];
  /** 某一块里前景那几格对这一块几层底最差的对比，有没有低于要求的。 */
  function failures(choice: ThemeChoice, zone?: "rail" | "paper"): string[] {
    const bad: string[] = [];
    const surfaces = [...SURFACES.map((key) => rgbOf(themeValue(choice, key, zone))), rgbOf(themeValue(choice, "ffffff", zone))];
    for (const entry of PALETTE) {
      if (!isForeground(entry)) continue;
      const fg = rgbOf(themeValue(choice, entry.key, zone));
      const worst = Math.min(...surfaces.map((s) => contrast(fg, s)));
      if (worst < contrastTarget(entry.rgb) - 0.01) bad.push(`${entry.key} ${worst.toFixed(2)}`);
    }
    return bad;
  }

  it("14 套预设：每一格前景都够（正文、标题 4.5；默认里本来就没到 4.5 的够 3）", () => {
    for (const one of PRESETS.slice(1)) {
      expect(failures(preset(one.id)), one.name).toEqual([]);
      if (one.id === "inkstone") expect(failures(preset(one.id), "rail"), `${one.name} 左边`).toEqual([]);
    }
  });

  it("主配色挑纯黑、纯白、正黄、正红，正文纸面三种、最左栏三种：每一块都够（单子第 5 节）", () => {
    const papers = [{ mode: "derived" }, { mode: "white" }, { mode: "custom", color: "#ff0000" }] as const;
    const rails = [{ mode: "follow" }, { mode: "dark" }, { mode: "custom", color: "#ffff00" }] as const;
    for (const main of ["#000000", "#ffffff", "#ffff00", "#ff0000"]) {
      for (const paper of papers) {
        for (const rail of rails) {
          const choice = custom({ main, paper, rail });
          const label = `${main} 纸面 ${paper.mode} 最左栏 ${rail.mode}`;
          expect(failures(choice), label).toEqual([]);
          expect(failures(choice, "paper"), `${label} 纸面那一块`).toEqual([]);
          expect(failures(choice, "rail"), `${label} 最左栏那一块`).toEqual([]);
        }
      }
    }
  });

  it("兜不住的颜色只挪明暗、往离底色远的方向挪", () => {
    const paper: Rgb = [255, 253, 249];
    const pale: Rgb = [200, 190, 180];
    const fixed = ensureContrast(pale, [paper], 4.5);
    expect(contrast(fixed, paper)).toBeGreaterThanOrEqual(4.5);
    expect(luminance(fixed)).toBeLessThan(luminance(pale));
    expect(ensureContrast([60, 50, 40], [paper], 4.5)).toEqual([60, 50, 40]);
  });

  it("背景图开到 50%：底色叠上图最暗、最亮那一块也都够（单子第 5 节）", () => {
    const image = { opacity: 0.5, darkest: [10, 10, 10] as Rgb, lightest: [250, 250, 250] as Rgb };
    const css = themeCss(custom({ bg: { opacity: 0.5 } }), image, "blob:x");
    expect(css).toContain('--theme-bg-image:url("blob:x")');
    expect(css).toContain("background-attachment:fixed");
    const ink = rgbOf(declared(css, "html:root", "--c-3f3934")!);
    const paper = rgbOf(declared(css, "html:root", "--c-fffdf9")!);
    const overDark: Rgb = [0, 1, 2].map((i) => Math.round(paper[i] * 0.5 + 5)) as unknown as Rgb;
    expect(contrast(ink, overDark)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("存下的那一格过筛、老的正文背景搬家", () => {
  it("认不得的套名、坏的颜色都不收", () => {
    expect(sanitizeTheme({ id: "nope", custom: { from: "sea", main: "red", paper: { mode: "custom", color: "#12" }, bg: { opacity: 9 } } }, undefined)).toEqual({
      id: "default",
      custom: { from: "sea", bg: { opacity: 0.5 } },
    });
    expect(sanitizeTheme("x", undefined)).toEqual(DEFAULT_THEME);
  });

  it("没存过主题、存着老的正文背景：纸白 = 默认；纯白 / 米黄 / 豆绿 / 夜间 = 自定义（从默认出发）的正文纸面", () => {
    expect(sanitizeTheme(undefined, "paper")).toEqual(DEFAULT_THEME);
    expect(sanitizeTheme(undefined, "plain")).toEqual(custom({ paper: { mode: "white" } }));
    expect(sanitizeTheme(undefined, "night")).toEqual(custom({ paper: { mode: "custom", color: "#2c2b29" } }));
    // 存着主题的不看老的那一格。
    expect(sanitizeTheme({ id: "sea", custom: { from: "default", bg: null } }, "night").id).toBe("sea");
  });
});

describe("颜色合并的别名（作者 11-17）", () => {
  it("按调色板的键取：别名解开成它指着的那一格；墨点色那一路（传的是色值）不解开——live 胶囊的金色、混白用的白还是原来那个", () => {
    const merged = ALIASES.find((one) => one.key === "f3e6cf");
    expect(merged).toBeDefined();
    expect(themeValue(DEFAULT_THEME, "f3e6cf")).toBe(`#${merged!.target}`);
    expect(themeValue(DEFAULT_THEME, "f3e6cf", undefined, false)).toBe("#f3e6cf");
    expect(themeValue(DEFAULT_THEME, "ffffff", undefined, false)).toBe("#ffffff");
  });
});

describe("数据色（作者给的线色、节拍色）：浅色主题原样，深色主题只调明暗、色相不动", () => {
  it("深色主题下：中间的提亮、很深的倒成浅的、很浅的倒成深的；色相差不过 2°", () => {
    for (const hex of ["#5b8def", "#3cb371", "#d49a18", "#8a7ce6", "#d4679a", "#2e4057", "#f6e7b0"]) {
      const [L, , H] = rgb2oklch(...rgbOf(hex));
      const lifted = liftForDark(hex);
      const [L2, C2, H2] = rgb2oklch(...rgbOf(lifted));
      if (C2 > 0.02) expect(Math.abs(((H2 - H + 540) % 360) - 180), `${hex} → ${lifted} 色相`).toBeLessThan(2);
      if (L > 0.8) expect(L2, hex).toBeLessThan(0.4);
      else expect(L2, hex).toBeGreaterThan(L);
    }
  });

  it("`useDataColor`：默认主题原样返回同一个字串；换成深色主题以后画的是提亮过的", () => {
    resetAppearanceStore();
    const { result, rerender } = renderHook(() => useDataColor());
    expect(result.current("#5b8def")).toBe("#5b8def");
    act(() => setAppearance({ theme: preset("sea") }));
    rerender();
    expect(result.current("#5b8def")).toBe(liftForDark("#5b8def"));
    expect(result.current("#5b8def")).not.toBe("#5b8def");
    act(() => resetAppearanceStore());
  });

  it("画在哪一块看哪一块：深色主配色 + 白色纸面，纸面里的原样、别处提亮；砚台的列表栏提亮、纸面原样", () => {
    resetAppearanceStore();
    act(() => setAppearance({ theme: custom({ main: "#2b2f36", paper: { mode: "white" } }) }));
    const paper = renderHook(() => useDataColor("paper"));
    const page = renderHook(() => useDataColor());
    expect(paper.result.current("#5b8def")).toBe("#5b8def");
    expect(page.result.current("#5b8def")).toBe(liftForDark("#5b8def"));
    act(() => setAppearance({ theme: preset("inkstone") }));
    const list = renderHook(() => useDataColor("list"));
    paper.rerender();
    expect(list.result.current("#5b8def")).toBe(liftForDark("#5b8def"));
    expect(paper.result.current("#5b8def")).toBe("#5b8def");
    act(() => resetAppearanceStore());
  });
});
