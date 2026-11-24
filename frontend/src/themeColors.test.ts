import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { paletteAliases, paletteDefaults, roleKeys } from "./colorVars.testkit";
import { parseHex, rgb2oklch } from "./theme/oklch";

/*
  主题第 1 段（单子 order-themes）：写死的颜色收成 `index.css` 里 `:root` 那一块调色板（`--c-<色值>`，默认值就是原来那个值），角色名在 `@theme static`
  （`--color-paper: var(--c-fffdf9)`）。这一份守三件事：
  1. 调色板里每一格的值都是一个颜色、键就是那个颜色；角色名都指向调色板里有的一格；
  2. 非测试源码里**写死的颜色只剩名单里这几处**（每一处写着为什么不归主题管）——新写的界面再写死一个颜色，换主题时那一处不变色，这里先红；
  3. 源码里用到的调色板（`var(--c-…)`、`bg-(color:--c-…)` 那种类）和角色名（`var(--color-…)`）都有定义——名字打错了 Tailwind 不报错，只是那一处没颜色。
  外加：`colorVar(键, 兜底)` 的兜底值要和调色板里那一格一致（兜底只在样式表没挂上时用，两处说法不许分叉）。
  颜色合并（作者 11-17「合，正文字色不动」，单子 order-color-merge-preview）以后：被并掉的那几格是别名（`--c-a1968b: var(--c-a0958a)`），守三件——别名指着一格
  真颜色、同一个角色组、差不超过 1.5；不许再留着两格差不多的颜色（只有角色名那几格和作者定不动的正文墨色之间许）；正文墨色不被并掉。
  作者 11-18 又定一格不并：`#faf8f4`（时间轴节点摘要背后的底，并掉以后提示字只剩 2.98:1）——护栏里只放它这一格，它的邻居写死。
*/

const SRC = __dirname;
// `rgb(` 前面不许紧挨着字母数字：`oklch2rgb(` 那种函数名不是色值（主题第 2 段的换色代码）；`_rgba(`（Tailwind 中括号里的空格）照旧算。
const COLOR = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b|(?<![A-Za-z0-9])rgba?\([^)]*\)/g;

/**
 * 不归主题管、照旧写死的颜色（文件 → 色值 → 为什么）。单子第 1 节：「作者自己给的颜色（故事线、节拍、设定分类这类数据里存的颜色）」不归主题管；
 * 书架封面、品牌色、开发夹具同理；JS 里拿色值做运算的那一族（状态墨点色：取通道、加透明度、混白、压黑）换成 var() 就算不出来，第 2 段在 JS 里换。
 */
const KEPT: Record<string, { values: string[]; why: string }> = {
  "manuscript.ts": { values: ["#2aa8a0", "#3cb371", "#5b8def", "#6b9e3a", "#8a7ce6", "#d4679a", "#d49a18", "#e07a4c"], why: "故事线 / 节拍的默认色盘（数据色）" },
  "session.tsx": { values: ["#5b8def"], why: "新建故事线的默认色（数据色）" },
  "variants/VariantAWrite.tsx": {
    values: ["#2aa8a0", "#3cb371", "#5b8def", "#6b9e3a", "#8a7ce6", "#d4679a", "#d49a18", "#e07a4c", "#b3a89c", "#b87819"],
    why: "故事线 / 节拍色盘（数据色）；没挂线的节点、没选节拍时的兜底色（走数据色那一路）",
  },
  "variants/ChapterOverview.tsx": { values: ["#b3a89c"], why: "没挂线的节点兜底色（走数据色那一路）" },
  "variants/ChronologyWorkbench.tsx": { values: ["#8b8177"], why: "没挂线的节点兜底色（走数据色那一路）" },
  "variants/TimelineWorkbench.tsx": { values: ["#8b8177"], why: "没挂线的节点兜底色（走数据色那一路）" },
  "outline/OutlineDetails.tsx": { values: ["#9a8f84"], why: "没挂线的节点兜底色（走数据色那一路）" },
  "outline/OutlineWorkbench.tsx": { values: ["#9a8f84"], why: "没挂线的节点兜底色（走数据色那一路）" },
  "packages/bookshelf.ts": {
    values: ["#2e4057", "#2f4f4a", "#3d5a66", "#574a62", "#5b6340", "#6b5443", "#7a3b3b", "#8a5a3b", "#ece3cd", "#eee6d2", "#efe6cf", "#efe6d8", "#f1ead5", "#f2e8d6", "#f3e6d3", "#f5ead6"],
    why: "书架上每本书的封面配色（一本书一种，像封面图）",
  },
  "packages/WorkHome.tsx": { values: ["rgba(0,0,0,0.10)", "rgba(0,0,0,0.30)", "rgba(0,0,0,0.6)", "rgba(255,255,255,0.14)", "rgba(255,255,255,0.9)"], why: "封面上的明暗（压在封面配色上）" },
  "settings/ProtocolIcon.tsx": { values: ["#c15f3c", "#3b6fd8"], why: "服务商的品牌色" },
  "fixture.ts": { values: ["#0f766e", "#b45309"], why: "开发用的夹具数据" },
  "agent/CollabThread.tsx": { values: ["#000"], why: "遮罩（mask-image）只看透明度，不是显示出来的颜色" },
  "statusWords.ts": { values: ["#22c55e", "#5f5a55", "#8da394", "#9e6f6b", "#c98579", "#cdc5bb"], why: "状态墨点色：JS 里取通道算透明度、混白、压黑（第 2 段在 JS 里换）" },
  "agent/CollabHistory.tsx": { values: ["#b59a3c", "#c4b8aa", "#e6ded3"], why: "同状态墨点色那一族（和 STATUS_INK 摆在一张表里，第 2 段一起换）" },
  "variants/LiveHead.tsx": { values: ["rgb(243, 230, 207)"], why: "live 胶囊的金色那一档，和状态墨点色一起在 JS 里混色（第 2 段一起换）" },
  // ~~`appearance.ts` 正文纸色、墨色那几档~~：并进了主题的「正文纸面」（第 2 段），那几档成了下面 `theme/choice.ts` 里正文纸面的几个快捷色。
  "theme/choice.ts": {
    values: ["#f7f0e2", "#e9f0e6", "#2c2b29", "#f5f1eb", "#e8edf2", "#dfe9df", "#f1e6e6", "#e9e4f0", "#2b2f36", "#1f2a2a"],
    why: "外观里给作者挑的颜色（正文纸面的米黄 / 豆绿 / 夜间、主配色那一排常用色点）：是选项本身，挑了以后才算主题，不跟着主题变",
  },
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.(ts|tsx|css)$/.test(name) || /\.test\.|\.testkit\.ts$|^test-setup\.ts$/.test(name)) return [];
    return [path];
  });
}

/** 注释换成等长空白（注释里写的旧色值、删线不算）。 */
function withoutComments(text: string, css: boolean): string {
  const blank = (match: string) => match.replace(/[^\n]/g, " ");
  const out = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  return css ? out : out.replace(/(^|[^:"'`\\])\/\/[^\n]*/gm, (match, lead: string) => lead + blank(match.slice(lead.length)));
}

const files = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path).split("\\").join("/"), text: withoutComments(readFileSync(path, "utf8"), path.endsWith(".css")) }));

describe("调色板（主题第 1 段）", () => {
  it("调色板：每一格的值都是一个颜色、键就是那个颜色（`--c-fffdf9: #fffdf9`、`--c-r60-40-20-0_10: rgba(60,40,20,0.1)`）；角色名都指向有的那一格", () => {
    const palette = paletteDefaults();
    expect(palette.size).toBeGreaterThan(500);
    // 十六进制：键就是色值。rgba：键里的透明度照原来的写法（`0_10`，不规整——Tailwind 按类名自然序排先后，规整了会翻），按数值和值对上。
    const sameColor = (key: string, value: string): boolean => {
      if (value.startsWith("#")) return key === value.slice(1);
      const fromKey = /^r(\d+)-(\d+)-(\d+)-([\d_]+)$/.exec(key);
      const fromValue = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(value);
      if (fromKey === null || fromValue === null) return false;
      return [1, 2, 3, 4].every((at) => Number(fromKey[at].replace("_", ".")) === Number(fromValue[at]));
    };
    // 颜色合并的别名另外守（下面三条）：它的「值」是它指着的那一格。
    const aliases = paletteAliases();
    expect([...palette].filter(([key, value]) => !aliases.has(key) && (!/^(#[0-9a-f]{6}|#[0-9a-f]{8}|rgba\(\d+,\d+,\d+,[\d.]+\))$/.test(value) || !sameColor(key, value)))).toEqual([]);
    const roles = roleKeys();
    expect(roles.get("paper")).toBe("fffdf9");
    expect(roles.get("primary")).toBe("172c2a");
    expect([...roles].filter(([, key]) => !palette.has(key))).toEqual([]);
  });

  it("非测试源码里写死的颜色只剩名单里那几处（数据色、封面、品牌色、夹具、遮罩、JS 里做运算的那一族）", () => {
    const stray: string[] = [];
    for (const { rel, text } of files) {
      if (rel === "index.css") {
        // index.css 里只有调色板（`:root` 那一块）和两块 @theme 能写色值。
        const outside = text.replace(/@theme[^{]*\{[\s\S]*?\n\}/g, "").replace(/:root \{[\s\S]*?\n\}/g, (block) => (block.includes("--c-") ? "" : block));
        for (const match of outside.matchAll(COLOR)) stray.push(`${rel}: ${match[0]}`);
        continue;
      }
      // colorVar 的兜底值另外核（最后一条），这里跳过。
      const body = text.replace(/colorVar\("[\w-]+",\s*"[^"]+"\)/g, "");
      // 色值不分大小写（`#C15F3C` = `#c15f3c`）。
      const allowed = (KEPT[rel]?.values ?? []).map((value) => value.toLowerCase());
      // `rgba(${…})` 那种模板字串是拼出来的（状态墨点色加透明度），不是写死的色值。
      for (const match of body.matchAll(COLOR)) if (!match[0].includes("$") && !allowed.includes(match[0].toLowerCase())) stray.push(`${rel}: ${match[0]}`);
    }
    expect(stray).toEqual([]);
  });

  it("名单里每一处都还在（删干净了就从名单里拿掉，名单不留空话）", () => {
    const missing: string[] = [];
    for (const [rel, { values }] of Object.entries(KEPT)) {
      const text = (files.find((one) => one.rel === rel)?.text ?? "").toLowerCase();
      for (const value of values) if (!text.includes(value.toLowerCase())) missing.push(`${rel}: ${value}`);
    }
    expect(missing).toEqual([]);
  });

  it("用到的调色板、角色名都有定义：`var(--c-…)`、`(color:--c-…)` 那种类、`var(--color-…)`", () => {
    const palette = paletteDefaults();
    const roles = roleKeys();
    const missing = new Set<string>();
    for (const { rel, text } of files) {
      for (const match of text.matchAll(/(?:var\(|\(color:)--c-([\w-]+)\)/g)) if (!palette.has(match[1])) missing.add(`${rel}: --c-${match[1]}`);
      for (const match of text.matchAll(/var\(--color-([\w-]+)\)/g)) if (!roles.has(match[1]) && !/^auto-/.test(match[1])) missing.add(`${rel}: --color-${match[1]}`);
    }
    expect([...missing]).toEqual([]);
  });

  it("`colorVar(键, 兜底)` 的兜底值 = 调色板里那一格的默认值", () => {
    const palette = paletteDefaults();
    const calls = files.flatMap(({ rel, text }) => [...text.matchAll(/colorVar\("([\w-]+)",\s*"([^"]+)"\)/g)].map((match) => ({ rel, key: match[1], fallback: match[2].toLowerCase() })));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((call) => palette.get(call.key) !== call.fallback)).toEqual([]);
  });

  describe("颜色合并（作者 11-17：合，正文字色不动）", () => {
    /** 调色板每一格在 `index.css` 里排在哪一组底下（surface / line / ink / …）。 */
    const familyOf = (() => {
      const css = readFileSync(join(SRC, "index.css"), "utf8");
      const block = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
      const out = new Map<string, string>();
      let family = "other";
      for (const line of block.split("\n")) {
        const fam = /^\s*\/\*\s*([a-z]+)\s*\*\/\s*$/.exec(line);
        if (fam !== null) family = fam[1];
        const key = /^\s*--c-([\w-]+):/.exec(line);
        if (key !== null) out.set(key[1], family);
      }
      return out;
    })();
    /** OKLab 距离 ×100（合并的尺子：1 大约是并排放着细看才分得出）。 */
    const distance = (a: string, b: string): number => {
      const [L1, C1, H1] = rgb2oklch(...parseHex(`#${a}`)!);
      const [L2, C2, H2] = rgb2oklch(...parseHex(`#${b}`)!);
      const ab = (C: number, H: number) => [C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)];
      const [a1, b1] = ab(C1, H1);
      const [a2, b2] = ab(C2, H2);
      return Math.hypot(L1 - L2, a1 - a2, b1 - b2) * 100;
    };
    /** 合并时当中心、谁也不吞的那几格：角色名指着的，加上作者定不动的正文墨色。 */
    const PROTECTED = new Set([...roleKeys().values(), "302d2a"]);
    /**
     * 作者明说不并的一格（11-18，看了 COLORMERGE 的时间轴截图「先修那 3 行」）：时间轴节点摘要那几行提示字压在 `#faf8f4` 上，它并进窗口底
     * `#f7f3ee` 以后对比只剩 2.98:1（要 3）。它和下面这几格差不到 1.5，照样留着——护栏只放它这一格，邻居写死：以后再有一格颜色留在它旁边，照样红。
     */
    const KEPT_APART = { key: "faf8f4", neighbours: ["f7f3ee", "fdf8ef", "fffdf9"] };

    it("被并掉的那一格是别名，指着一格真颜色（不是别名）、同一个角色组、差不超过 1.5", () => {
      const aliases = paletteAliases();
      expect(aliases.size).toBeGreaterThan(300);
      const bad: string[] = [];
      for (const [key, target] of aliases) {
        if (aliases.has(target)) bad.push(`${key} → ${target}（指着的也是别名）`);
        else if (familyOf.get(key) !== familyOf.get(target)) bad.push(`${key} → ${target}（不是同一组）`);
        else if (distance(key, target) > 1.5) bad.push(`${key} → ${target}（差 ${distance(key, target).toFixed(2)}）`);
      }
      expect(bad).toEqual([]);
    });

    it("不许再留着两格差不多的颜色：同一组里差 ≤ 1.5 的两格都还是真颜色，只许两格都是不动的那几格（角色名、正文墨色），外加作者明说不并的 #faf8f4 和它写死的那几格邻居——漏并的一格在这里红", () => {
      const aliases = paletteAliases();
      const kept = [...familyOf.keys()].filter((key) => /^[0-9a-f]{6}$/.test(key) && !aliases.has(key));
      const twins: string[] = [];
      const apart: string[] = [];
      for (const [i, a] of kept.entries()) {
        for (const b of kept.slice(i + 1)) {
          if (familyOf.get(a) !== familyOf.get(b) || (PROTECTED.has(a) && PROTECTED.has(b))) continue;
          if (distance(a, b) > 1.5) continue;
          if (a === KEPT_APART.key || b === KEPT_APART.key) apart.push(a === KEPT_APART.key ? b : a);
          else twins.push(`${a} ≈ ${b}（${distance(a, b).toFixed(2)}）`);
        }
      }
      expect(twins).toEqual([]);
      expect(apart.sort()).toEqual(KEPT_APART.neighbours);
    });

    it("正文的墨色（「字」面板那一档，`#302d2a`）不被并掉：还是它自己的值", () => {
      expect(paletteAliases().has("302d2a")).toBe(false);
      expect(paletteDefaults().get("302d2a")).toBe("#302d2a");
    });

    it("时间轴节点摘要背后的底（`#faf8f4`，作者 11-18 定不并）还是它自己的值：并进窗口底那几行提示字只剩 2.98:1", () => {
      expect(paletteAliases().has(KEPT_APART.key)).toBe(false);
      expect(paletteDefaults().get(KEPT_APART.key)).toBe(`#${KEPT_APART.key}`);
    });
  });
});
