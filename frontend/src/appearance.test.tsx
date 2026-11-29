import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  FONTS,
  ICON_RAIL_WIDTH,
  LEFT_RANGE,
  MIN_VISIBLE_CENTER_WIDTH,
  RIGHT_RANGE,
  defaultSwappedRightWidth,
  effectiveRightWidth,
  fitWidths,
  getAppearance,
  reloadAppearanceStore,
  setAppearance,
  useAppearance,
  useSwapKeepLayoutWidth,
} from "./appearance";
import { PlainTextManuscript } from "./PlainTextManuscript";
import { FONT_SIZE_PRESETS, LEGACY_MEASURE_WIDTH, legacyParagraphGapPx } from "./textLayout";
import { PAPER_SWATCHES } from "./theme/choice";
import { themeValue } from "./theme/engine";
import { contrast, luminance, parseHex } from "./theme/oklch";
import { storageWrittenElsewhere } from "./test-setup";
import { TypographyPanel } from "./TypographyPanel";
import { ResizeHandle } from "./variants/ResizeHandle";

/**
 * 排版那五样 + 两栏宽度（作者 2026-09-20 的第四条和第一条之二）。
 *
 * **每一样都问两遍**，这是这一族的形状：
 *
 * 1. 改了它，**正文渲染跟着变**；
 * 2. 改了它，**取出来的字一个不变**。
 *
 * 第二问才是这一单真正的闸门。作者那本书 161 万字，正文那串字和它的偏移量是 AI 的
 * 「改第 5 段」、live diff、光标换算共同依赖的东西——往里插一个字符，那些定位会整体
 * 错位，而**屏幕上完全看不出来**。所以「首行缩进」那一条还单独再问一遍空格。
 *
 * jsdom 没有排版，所以第一问问的是**计算样式**（这几样都写在行内样式上，jsdom 读得到），
 * 不是像素。真排版那一头在 `e2e/manuscript-roundtrip.spec.ts` 和
 * `e2e/layout-spacing.spec.ts` 里。
 */

/* `never[]`，不是 `liveShadow` 的 `NO_BANDS`——那一个是**影子色带**的空表
   （`readonly LiveBand[]`），和节拍色带不是一回事。类型对不上，`npm run test:run`
   照样绿（运行时都是空数组），只有 typecheck 看得见。同一个写法在 `manuscript.test.tsx`
   里就是一个本地常量。 */
const NO_BEATS: never[] = [];

const TEXT = "第一段。\n第二段。\n第三段。";

function renderManuscript(text = TEXT) {
  render(
    <PlainTextManuscript
      chapterKey="c1"
      chapterTitle="第一章"
      text={text}
      resetSelectionToken={0}
      beatBands={NO_BEATS}
      onTextChange={() => undefined}
    />,
  );
  return screen.getByRole("textbox", { name: "章节正文" });
}

/** 三条取字路各取一次。占位、缩进、字号都不该让它们里面任何一条多出或少掉一个字符。 */
function readBack(editor: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(editor);
  return {
    // jsdom 没有 `innerText`，这里拿得到的只有另外两条；第三条在 e2e 里问。
    textContent: editor.textContent ?? "",
    rangeText: range.toString(),
  };
}

describe("排版设置 · 改了渲染跟着变，取出来的字一个不变", () => {
  it("字体：正文的 font-family 换成那一档的字体栈", () => {
    const editor = renderManuscript();
    const before = editor.style.fontFamily;

    act(() => setAppearance({ font: "kai" }));

    const kai = FONTS.find((one) => one.id === "kai");
    expect(kai).toBeDefined();
    expect(editor.style.fontFamily).not.toBe(before);
    // 断的是「换成了楷体那一档」，不是「变了」：只断「变了」的话，换成一个不存在的
    // 字体名也绿。
    expect(editor.style.fontFamily.replace(/["']/g, "")).toBe(
      (kai as { stack: string }).stack.replace(/["']/g, ""),
    );
    expect(readBack(editor).textContent).toBe(TEXT);
  });

  it("字号：正文字号跟着变，段落占位也跟着长高", () => {
    const editor = renderManuscript();
    const gap = () =>
      (editor.querySelector("[data-paragraph-gap]") as HTMLElement).style.height;
    const smallFont = editor.style.fontSize;
    const smallGap = gap();

    act(() => setAppearance({ fontSize: 28 }));

    expect(editor.style.fontSize).toBe("28px");
    expect(editor.style.fontSize).not.toBe(smallFont);
    /*
     * 占位**必须跟着字号长高**。它撑的是行盒 + 一道空隙，而行盒 = 字号 × 行高；
     * 高度写死在 20px 那一档上的话，作者把字号调到 28，段落之间反而比行距还窄
     * ——这一单第三条刚治好的毛病会原样回来。
     */
    expect(Number.parseFloat(gap())).toBeGreaterThan(Number.parseFloat(smallGap));
    expect(readBack(editor).textContent).toBe(TEXT);
  });

  it("字号改了**不重铺内容**：光标还在原处", () => {
    const editor = renderManuscript();
    const first = editor.firstChild as Text;

    act(() => setAppearance({ fontSize: 24 }));

    /*
     * 重铺一遍也能把占位改高，但那会 `resetFocus()` 把光标丢掉——作者正写着字、顺手
     * 调大一档字号，光标不该跑掉。判据落在**文本节点还是不是原来那一个**：重铺会把
     * 它整个换掉。
     */
    expect(editor.firstChild).toBe(first);
  });

  it("宽度：正文那一列的 max-width 换成设的那个数（~~那一档~~：作者 11-19 起按 px 手填，单子 order-1119-layout-text B）", () => {
    renderManuscript();
    const column = screen
      .getByRole("textbox", { name: "章节正文" })
      .parentElement as HTMLElement;
    expect(column.style.maxWidth).toBe(`${LEGACY_MEASURE_WIDTH.standard}px`);

    act(() => setAppearance({ measureWidth: LEGACY_MEASURE_WIDTH.narrow }));
    expect(column.style.maxWidth).toBe(`${LEGACY_MEASURE_WIDTH.narrow}px`);
    // 不在原来那三档上的数也照画。
    act(() => setAppearance({ measureWidth: 1080 }));
    expect(column.style.maxWidth).toBe("1080px");
    expect(readBack(column).textContent).toBe(TEXT);
  });

  it("背景：~~底色和墨色一起换，没有一档是同色~~——并进主题的正文纸面以后，纸面挑「夜间」：那一栏底色变深、墨色按纸面自己的深浅变浅，对比够 4.5", () => {
    const editor = renderManuscript();
    const scroller = editor.closest("[class*='overflow-y-auto']") as HTMLElement;
    // 编辑器读的是调色板那两格（`manuscriptLook`）：换纸面时变的是那两格在「正文纸面」那一块里的值，不是这里写的字。
    expect(scroller.style.backgroundColor).toBe("var(--c-fffdf9)");
    expect(editor.style.color).toBe("var(--c-302d2a)");

    const night = PAPER_SWATCHES.find((one) => one.id === "night")!;
    act(() => setAppearance({ theme: { id: "custom", custom: { from: "default", paper: night.paper, bg: null } } }));

    /*
     * **墨色必须跟着换。** 只换底色的话，「夜间」那一档就是深底深字，一个字都看不见
     * ——而这块屏幕上除了正文什么都没有，作者会以为是这一章空了。
     */
    const theme = getAppearance().theme;
    const paper = parseHex(themeValue(theme, "fffdf9", "paper"))!;
    const ink = parseHex(themeValue(theme, "302d2a", "paper"))!;
    expect(luminance(paper)).toBeLessThan(0.1);
    expect(contrast(paper, ink)).toBeGreaterThanOrEqual(4.5);
    expect(readBack(editor).textContent).toBe(TEXT);
  });

  it("首行缩进：用 text-indent 画，**正文里一个空格都没多**", () => {
    const editor = renderManuscript();
    expect(editor.style.textIndent).toBe("");

    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));

    /*
     * `each-line` 不是可有可无的：`white-space: pre-wrap` 里一个 `\n` 只是一次强制
     * 换行、不是新的块，光写 `text-indent: 2em` 只会缩进整篇的第一行。漏掉它，作者
     * 在屏幕上看到的是「只有第一段缩进了」。
     */
    expect(editor.style.textIndent).toBe("2em each-line");

    const got = readBack(editor);
    expect(got.textContent).toBe(TEXT);
    expect(got.rangeText).toBe(TEXT);
    // 直说一遍：全角空格、半角空格、制表符，一个都不许多出来。
    expect(got.textContent).not.toMatch(/[　 \t]/);
    expect(got.textContent.length).toBe(TEXT.length);
  });

  it("段距（~~宽 / 标准 / 窄三档~~ 11-19 起段前 + 段后几行）：段后变小 → 段落占位矮下去、`--paragraph-gap` 变小；段前段后加在一起；取出来的字一个不变", () => {
    // 作者 2026-09-28：「在「字」中加一个段落间距的控制，现在的可以算宽，再来一个标准和窄」；11-19：「参考 Word 的段落设置……段落间距」。
    const editor = renderManuscript();
    const gaps = () => [...editor.querySelectorAll<HTMLElement>("[data-paragraph-gap]")].map((one) => one.style.height);
    const variable = () => editor.style.getPropertyValue("--paragraph-gap");
    // 20px 字号：行盒 43，一行（单倍行距那一行）28.67。缺省段后 0.5 行 = 14（原来「宽」）；0.15 行 = 4（原来「窄」）；0.25 行 = 7（原来「标准」）。
    expect(gaps()).toEqual(["57px", "57px"]);
    expect(variable()).toBe("14px");

    act(() => setAppearance({ spaceAfter: 0.15 }));
    expect(gaps()).toEqual(["47px", "47px"]);
    expect(variable()).toBe("4px");

    act(() => setAppearance({ spaceAfter: 0.25 }));
    expect(gaps()).toEqual(["50px", "50px"]);
    expect(variable()).toBe("7px");

    // 段前、段后都画在两段之间，加在一起：0.25 + 0.25 = 0.5 行 = 14。
    act(() => setAppearance({ spaceBefore: 0.25, spaceAfter: 0.25 }));
    expect(variable()).toBe("14px");
    act(() => setAppearance({ spaceBefore: 0 }));

    // 按字号走，不是写死 px：28px 下一行 40.13，0.15 行取整 6，占位 = 行盒 60.2 + 6。
    act(() => setAppearance({ spaceAfter: 0.15, fontSize: 28 }));
    expect(variable()).toBe("6px");
    expect(Number.parseFloat(gaps()[0])).toBeCloseTo(28 * 2.15 + 6, 5);

    const got = readBack(editor);
    expect(got.textContent).toBe(TEXT);
    expect(got.rangeText).toBe(TEXT);
  });

  it("「字」一变，节拍标签重新量：改段距、改字号之后标签跟着行走，不挂在旧高度上", () => {
    /*
      标签是拿 `Range.getClientRects()` 量出行的位置再绝对定位的。jsdom 不排版，这里把它桩成「此刻那一行在 `lineTop`」：改排版的同时
      挪一下 `lineTop`（真浏览器里段距一收，段落就往上挪），标签的 `top` 必须跟着换——不重量的话它停在旧值上。
      fe-para-spacing 在真浏览器里撞见的：改完段距，「未拆的信」吊在上一段行尾。
    */
    const proto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] };
    const held = proto.getClientRects;
    let lineTop = 100;
    proto.getClientRects = () => [new DOMRect(0, lineTop, 120, 29)];
    try {
      render(
        <PlainTextManuscript
          chapterKey="c1"
          chapterTitle="第一章"
          text={TEXT}
          resetSelectionToken={0}
          beatBands={[{ id: "b1", title: "未拆的信", range: { start: 5, end: 9 }, colorIndex: 0, active: false }]}
          onTextChange={() => undefined}
        />,
      );
      const label = screen.getByRole("button", { name: "调整节拍「未拆的信」的正文范围" });
      // 行顶往上让半道行间空隙（20px 下 14 / 2）、再让标签自己一半高（6）。
      expect(label.style.top).toBe(`${100 - 7 - 6}px`);

      lineTop = 60;
      act(() => setAppearance({ spaceAfter: 0.15 }));
      expect(label.style.top).toBe(`${60 - 7 - 6}px`);

      lineTop = 80;
      act(() => setAppearance({ fontSize: 28 }));
      // 28px 下行间空隙 20，让一半 10。
      expect(label.style.top).toBe(`${80 - 10 - 6}px`);
    } finally {
      proto.getClientRects = held;
    }
  });

  it("升级不跳样子：老版本存的每一档字号 × 每一档段距，读成新的几格以后占位、`--paragraph-gap`、行高逐字和原来一样（单子 order-1119-layout-text B 第 3 条）", () => {
    /*
      ~~段距默认是「宽」，每一档字号下都和加段距之前逐字一样~~：11-19 起段距按「行」存（段后几行），新装的缺省 20px 下照旧是那 14px；老版本存的那一份
      升级时按它自己的字号换算（`legacySpaceAfter`），所以每一种组合都要逐字一样。期望值用**改之前那一版的式子**当场算（行盒 + 那一档的那一道），
      不借新代码里的式子——借了的话它自己变了，这一条跟着一起变。
    */
    const old = { wide: 1, standard: 0.5, narrow: 0.25 } as const;
    for (const size of FONT_SIZE_PRESETS) {
      for (const spacing of ["wide", "standard", "narrow"] as const) {
        cleanup();
        window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ fontSize: size, measure: "standard", indent: 0, paragraphSpacing: spacing }));
        reloadAppearanceStore();
        const editor = renderManuscript();
        const before = Math.round(Math.round(size * (2.15 - 29 / 20)) * old[spacing]);
        expect(legacyParagraphGapPx(size, spacing)).toBe(before);
        expect(editor.style.getPropertyValue("--paragraph-gap")).toBe(`${before}px`);
        expect(editor.style.lineHeight).toBe("2.15");
        for (const one of editor.querySelectorAll<HTMLElement>("[data-paragraph-gap]")) {
          expect(one.style.height).toBe(`${size * 2.15 + before}px`);
        }
      }
    }
  });

  it("六样一起开着，取出来的字仍旧一个不差", () => {
    const editor = renderManuscript();

    act(() =>
      setAppearance({
        font: "sans",
        fontSize: 24,
        measureWidth: 620,
        theme: { id: "custom", custom: { from: "default", paper: { mode: "custom", color: "#2c2b29" }, bg: null } },
        // ~~`indent: 2`、`paragraphSpacing: "narrow"`~~：11-19 起的那一套全开上（悬挂缩进、文本之前之后、段前段后、多倍行距、段落间显示空行）。
        indentBefore: 1.5,
        indentAfter: 2,
        firstLine: "hanging",
        firstLineChars: 2,
        spaceBefore: 0.5,
        spaceAfter: 1,
        lineSpacing: "multiple",
        lineMultiple: 2.5,
        blankLineBetween: true,
      }),
    );

    const got = readBack(editor);
    expect(got.textContent).toBe(TEXT);
    expect(got.rangeText).toBe(TEXT);
    expect(got.textContent.length).toBe(TEXT.length);
  });
});

describe("排版与栏宽 · 跟着人走，不跟着书走", () => {
  it("换一本书，这几样一个都不跟着换", () => {
    setAppearance({ fontSize: 24, leftWidth: 300 });
    // 「换一本书」在这一层就是换一个 `chapterKey` 并重挂——书的状态全在那边。
    const { unmount } = render(
      <PlainTextManuscript
        chapterKey="书一:c1"
        chapterTitle="第一章"
        text={TEXT}
        resetSelectionToken={0}
        beatBands={NO_BEATS}
        onTextChange={() => undefined}
      />,
    );
    unmount();
    render(
      <PlainTextManuscript
        chapterKey="书二:c9"
        chapterTitle="另一本的某一章"
        text="另一本书。"
        resetSelectionToken={0}
        beatBands={NO_BEATS}
        onTextChange={() => undefined}
      />,
    );

    expect(screen.getByRole("textbox", { name: "章节正文" }).style.fontSize).toBe("24px");
    expect(getAppearance().leftWidth).toBe(300);
  });

  it("落在 localStorage 上，不在作品包里", () => {
    setAppearance({ fontSize: 22, rightWidth: 400 });

    /*
     * 这一条钉的是**存在哪**。存进作品包的后果很具体：同一个人打开第二本书，侧栏和
     * 字号跳回去；把包发给别人，别人的屏幕被这台机器的宽度定死。
     *
     * 判据读的是那一把钥匙里真的有这两个值——只断「localStorage 里有点东西」的话，
     * 把它写成一个空对象也绿。
     */
    const raw = window.localStorage.getItem("navelstar.appearance.v1");
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw as string);
    expect(stored.fontSize).toBe(22);
    expect(stored.rightWidth).toBe(400);
  });

  it("改排版**不发任何请求**——它没有第二条通向作品包的路", () => {
    /*
     * 上面那一条问的是「存在哪把钥匙里」，这一条问的是「有没有别的出口」。两条都要：
     * 只问钥匙的话，一个「既写 localStorage、又顺手 PUT 进作品包」的实现照样绿，而那
     * 正是「跟着书走」最可能长出来的样子——包一存，换一本书就跳回去，发给别人就把
     * 这台机器的宽度定死在别人屏幕上。
     */
    const held = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return (held as typeof fetch)(input, init);
    }) as typeof fetch;

    try {
      setAppearance({ fontSize: 24, leftWidth: 300, firstLine: "first", firstLineChars: 2, spaceAfter: 1, lineSpacing: "double" });
    } finally {
      globalThis.fetch = held;
    }

    expect(calls).toEqual([]);
  });

  it("换过位置时右边那一格另记一个宽度：默认窗口一半（至少 520），拖了存下、刷新还在，和没换时那一个互不相干", () => {
    expect(getAppearance().rightWidthSwapped).toBeNull();
    expect(defaultSwappedRightWidth(1440)).toBe(720);
    expect(defaultSwappedRightWidth(900)).toBe(MIN_VISIBLE_CENTER_WIDTH);
    const look = { leftWidth: 232, rightWidth: 300, panesSwapped: true, rightWidthSwapped: null, railPosition: "left" as const };
    expect(effectiveRightWidth(look, 1440)).toBe(720);
    expect(effectiveRightWidth({ ...look, panesSwapped: false }, 1440)).toBe(300);
    // 换过时那一个也照样按窗口夹：上限 70%。
    expect(effectiveRightWidth({ ...look, rightWidthSwapped: 5000 }, 1440)).toBe(1008);

    setAppearance({ rightWidthSwapped: 777 });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string).rightWidthSwapped).toBe(777);
    reloadAppearanceStore();
    expect(getAppearance().rightWidthSwapped).toBe(777);
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    for (const bad of ["wide", 0, -5]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidthSwapped: bad }));
      reloadAppearanceStore();
      expect(getAppearance().rightWidthSwapped).toBe(bad === "wide" ? null : RIGHT_RANGE.min);
    }
  });

  it("右栏宽度读回来只夹下限：上限跟着窗口走，读的时候不知道窗口多宽", () => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 1800 }));
    expect(getAppearance().rightWidth).toBe(1800);
    for (const bad of ["wide", null, Number.NaN]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: bad }));
      reloadAppearanceStore();
      expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    }
  });

  /*
    右栏缺省 316 → 400 那一次（CONTROL 11-14）：外观设置是整份存的，改过字号就会把没拖过的 316 一起存下，分不出「拖到 316」和「没拖过」。
    存着的正好是 316、又没有记号（`rightWidthMigrated`）→ 当没拖过、读出来 400、当场写回去并记上记号；有记号的 316 是作者自己拖的，照旧 316；
    别的数一律不动（只补记号）。
  */
  it("右栏缺省换成 400：存着 316 且没有记号 → 读出来 400，并当场写上记号（只换这一次）", () => {
    const key = "navelstar.appearance.v1";
    window.localStorage.setItem(key, JSON.stringify({ rightWidth: 316, fontSize: 22 }));
    reloadAppearanceStore();
    expect(getAppearance().rightWidth).toBe(400);
    // 别的照旧：只动了右栏。
    expect(getAppearance().fontSize).toBe(22);
    const stored = JSON.parse(window.localStorage.getItem(key) as string);
    expect(stored.rightWidth, "换完没写回去：下次开页又从 316 读起").toBe(400);
    expect(stored.rightWidthMigrated, "换完没记记号：作者以后拖回 316 会被再改成 400").toBe(true);
    // 记号记上以后作者自己拖回 316：再读还是 316。
    setAppearance({ rightWidth: 316 });
    reloadAppearanceStore();
    expect(getAppearance().rightWidth).toBe(316);
  });

  it("右栏缺省换成 400：有记号的 316 照旧 316；没有记号、但不是 316 的照旧那个数（只补记号）", () => {
    const key = "navelstar.appearance.v1";
    window.localStorage.setItem(key, JSON.stringify({ rightWidth: 316, rightWidthMigrated: true }));
    reloadAppearanceStore();
    expect(getAppearance().rightWidth).toBe(316);
    expect(JSON.parse(window.localStorage.getItem(key) as string).rightWidth).toBe(316);

    window.localStorage.setItem(key, JSON.stringify({ rightWidth: 350 }));
    reloadAppearanceStore();
    expect(getAppearance().rightWidth).toBe(350);
    const stored = JSON.parse(window.localStorage.getItem(key) as string);
    expect(stored.rightWidth).toBe(350);
    expect(stored.rightWidthMigrated).toBe(true);
  });

  /*
    左栏缺省 232 → 240 那一次（作者 11-14 批的左侧导航，规矩同上面右栏那一条）：存着的正好是 232、又没有记号（`leftWidthMigrated`）→ 读出来 240、
    当场写回去并记上记号；有记号的 232 照旧；别的数不动（只补记号）。两样记号各管各的：只差左栏那一个的，右栏不跟着动。
  */
  it("左栏缺省换成 240：存着 232 且没有记号 → 读出来 240，并当场写上记号（只换这一次）", () => {
    const key = "navelstar.appearance.v1";
    window.localStorage.setItem(key, JSON.stringify({ leftWidth: 232, rightWidth: 350, rightWidthMigrated: true }));
    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(240);
    expect(getAppearance().rightWidth, "右栏那一条已经换过，不该跟着动").toBe(350);
    const stored = JSON.parse(window.localStorage.getItem(key) as string);
    expect(stored.leftWidth, "换完没写回去：下次开页又从 232 读起").toBe(240);
    expect(stored.leftWidthMigrated, "换完没记记号：作者以后拖回 232 会被再改成 240").toBe(true);
    setAppearance({ leftWidth: 232 });
    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(232);
  });

  it("左栏缺省换成 240：有记号的 232 照旧 232；没有记号、但不是 232 的照旧那个数（只补记号）", () => {
    const key = "navelstar.appearance.v1";
    window.localStorage.setItem(key, JSON.stringify({ leftWidth: 232, leftWidthMigrated: true, rightWidthMigrated: true }));
    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(232);
    window.localStorage.setItem(key, JSON.stringify({ leftWidth: 300, rightWidthMigrated: true }));
    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(300);
    const stored = JSON.parse(window.localStorage.getItem(key) as string);
    expect(stored.leftWidth).toBe(300);
    expect(stored.leftWidthMigrated).toBe(true);
  });

  it("读回来的那一份要过筛：越界的宽度、不认识的字体，都掉回默认", () => {
    window.localStorage.setItem(
      "navelstar.appearance.v1",
      JSON.stringify({ leftWidth: 5000, rightWidth: -20, font: "comic", fontSize: 999 }),
    );
    /*
     * localStorage 里那串字是上一版程序写的、也可能是人手改的。**逐项过筛**而不是
     * `{...DEFAULT, ...parsed}`：一个越界的宽度会把侧栏拖没，一个不认识的字体 id 会让
     * 正文掉回默认字体而面板上还高亮着它。
     */
    const held = getAppearance();
    expect(held.leftWidth).toBe(LEFT_RANGE.max);
    expect(held.rightWidth).toBe(RIGHT_RANGE.min);
    expect(held.font).toBe(DEFAULT_APPEARANCE.font);
    expect(held.fontSize).toBe(DEFAULT_APPEARANCE.fontSize);
  });

  it("段距（~~那一档~~ 11-19 起段后几行）存进那一份设置，刷新之后还是它；老版本存的不认识的那一档掉回「宽」（段后 0.5 行）", () => {
    setAppearance({ spaceAfter: 0.15 });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string).spaceAfter).toBe(0.15);

    // 刷新一次：内存那一份忘掉，从存下的那一份重读。
    reloadAppearanceStore();
    expect(getAppearance().spaceAfter).toBe(0.15);
    const editor = renderManuscript();
    expect(editor.style.getPropertyValue("--paragraph-gap")).toBe("4px");

    for (const bad of ["huge", 3, null, "Narrow"]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ paragraphSpacing: bad }));
      reloadAppearanceStore();
      expect(getAppearance().spaceAfter).toBe(0.5);
    }
  });

  it("协作栏和中间那一块换没换：存进那一份设置，刷新之后还是它；读回来只认 true，别的都当没换", () => {
    expect(getAppearance().panesSwapped).toBe(false);
    setAppearance({ panesSwapped: true });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string).panesSwapped).toBe(true);
    reloadAppearanceStore();
    expect(getAppearance().panesSwapped).toBe(true);

    for (const bad of ["true", 1, null, {}]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ panesSwapped: bad }));
      reloadAppearanceStore();
      expect(getAppearance().panesSwapped).toBe(false);
    }
  });

  /*
    ~~「显示节拍」：缺省列着，只认 false（`outlineBeats`）~~。作者 10-07 改成「显示全部节拍」，CONTROL 定换一个新键 `outlineAllBeats`、缺省不勾。
  */
  it("大纲页「显示全部节拍」：缺省不勾；勾上存进那一份设置，刷新之后还是勾着；读回来只认 true，写坏了当不勾", () => {
    expect(getAppearance().outlineAllBeats).toBe(false);
    setAppearance({ outlineAllBeats: true });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string).outlineAllBeats).toBe(true);
    reloadAppearanceStore();
    expect(getAppearance().outlineAllBeats).toBe(true);

    for (const bad of ["true", 1, null, {}]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ outlineAllBeats: bad }));
      reloadAppearanceStore();
      expect(getAppearance().outlineAllBeats).toBe(false);
    }
  });

  it("大纲页「显示全部节拍」：老键 `outlineBeats: true`（10-06 那一版存下的「勾着」）不认——升级后照样不勾，不会一下子全部展开", () => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ outlineBeats: true }));
    reloadAppearanceStore();
    expect(getAppearance().outlineAllBeats).toBe(false);
    // 下一次存的时候老键也不往回写。
    setAppearance({ outlineAllBeats: true });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string)).not.toHaveProperty("outlineBeats");
  });

  it("交换区域时不修改布局宽度：默认 false，写入并刷新保留，缺失/非法值安全回退 false，且 useSwapKeepLayoutWidth 隔离重画", () => {
    expect(DEFAULT_APPEARANCE.swapKeepLayoutWidth).toBe(false);
    expect(getAppearance().swapKeepLayoutWidth).toBe(false);

    // 写入 true 持久化，刷新（重载存储）后仍为 true。
    setAppearance({ swapKeepLayoutWidth: true });
    expect(JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") as string).swapKeepLayoutWidth).toBe(true);
    reloadAppearanceStore();
    expect(getAppearance().swapKeepLayoutWidth).toBe(true);

    // 旧版存储缺少该键或写入非法值时，一律安全回退 false。
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ fontSize: 22 }));
    reloadAppearanceStore();
    expect(getAppearance().swapKeepLayoutWidth).toBe(false);
    for (const bad of ["true", 1, null, {}, []]) {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ swapKeepLayoutWidth: bad }));
      reloadAppearanceStore();
      expect(getAppearance().swapKeepLayoutWidth).toBe(false);
    }

    // 跨标签页 storage 事件同步更新。
    getAppearance();
    storageWrittenElsewhere("navelstar.appearance.v1", JSON.stringify({ ...DEFAULT_APPEARANCE, swapKeepLayoutWidth: true }));
    expect(getAppearance().swapKeepLayoutWidth).toBe(true);

    // 选择器隔离：只订阅 useSwapKeepLayoutWidth 的组件在栏宽/字号变化时不重画，仅该位变化时重画。
    let renders = 0;
    let seen = false;
    function Probe() {
      seen = useSwapKeepLayoutWidth();
      renders += 1;
      return null;
    }
    render(<Probe />);
    const afterMount = renders;
    expect(seen).toBe(true);
    act(() => setAppearance({ leftWidth: 310, rightWidth: 460, fontSize: 24 }));
    expect(renders).toBe(afterMount);
    act(() => setAppearance({ swapKeepLayoutWidth: false }));
    expect(renders).toBe(afterMount + 1);
    expect(seen).toBe(false);
  });
});

describe("开着两个窗口 · 别的窗口改了，这一页跟上，不拿开页时那一份盖回去", () => {
  /*
   * order-fe-appearance-cross-tab（作者 10-30 转来的用户反馈：「字体设置不同步……字体设置就又改回去了」）：同一个地址开着两页，甲页换了
   * 字体，乙页手里还是开页时那一整份——屏幕上照旧是旧字体；乙页随便改一格，整份写回去，甲页换的字体被盖掉。
   *
   * 每一条都先让这一页**读过一次**（开页时那一份）再让别的窗口写：没读过的话，头一次读就读到那边写的，不听 `storage` 也照样绿。
   */
  const KEY = "navelstar.appearance.v1";
  const KAI = (FONTS.find((one) => one.id === "kai") as { stack: string }).stack.replace(/["']/g, "");

  it("别的窗口换了字体、字号：这一页不刷新就读到新的，正文跟着重画；收到了不往回写", () => {
    const editor = renderManuscript();
    expect(getAppearance().font).toBe("serif");

    const writes = storageWrittenElsewhere(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, font: "kai", fontSize: 24 }));

    expect(getAppearance()).toMatchObject({ font: "kai", fontSize: 24 });
    expect(editor.style.fontFamily.replace(/["']/g, "")).toBe(KAI);
    expect(editor.style.fontSize).toBe("24px");
    expect(writes).toBe(0);
  });

  it("收到之后这一页拖一下左栏：存下去的那一份字体是那边换的那个，不是这一页开页时的宋体", () => {
    renderManuscript();
    expect(getAppearance().font).toBe("serif");
    storageWrittenElsewhere(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, font: "kai", fontSize: 24 }));

    act(() => setAppearance({ leftWidth: 300 }));

    expect(JSON.parse(window.localStorage.getItem(KEY) as string)).toMatchObject({ font: "kai", fontSize: 24, leftWidth: 300 });
  });

  it("别的钥匙的 storage 不重读、不重画", () => {
    let renders = 0;
    function Probe() {
      useAppearance();
      renders += 1;
      return null;
    }
    render(<Probe />);
    const before = renders;
    // 这一把底下已经是楷体（这一页只是没收到它的事件）：拿别的钥匙的事件来重读的话，读到的就是它。
    window.localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, font: "kai" }));

    storageWrittenElsewhere("navelstar.floatWindows.v2:巡夜录.navelstar", JSON.stringify({ ...DEFAULT_APPEARANCE, font: "kai" }));

    expect(getAppearance().font).toBe("serif");
    expect(renders).toBe(before);
  });

  it("别的窗口删了这一把（newValue 为 null）：回默认；整个 clear()（key 为 null）也是", () => {
    const editor = renderManuscript();
    act(() => setAppearance({ font: "kai", fontSize: 24, leftWidth: 300 }));

    storageWrittenElsewhere(KEY, null);
    expect(getAppearance()).toEqual(DEFAULT_APPEARANCE);
    expect(editor.style.fontSize).toBe(`${DEFAULT_APPEARANCE.fontSize}px`);

    act(() => setAppearance({ font: "kai" }));
    storageWrittenElsewhere(null, null);
    expect(getAppearance()).toEqual(DEFAULT_APPEARANCE);
  });

  it("别的窗口写下的也要过筛：越界的宽度夹回去、不认识的字体掉回默认；不是 JSON 当没存", () => {
    getAppearance();
    storageWrittenElsewhere(KEY, JSON.stringify({ leftWidth: 5000, font: "comic", fontSize: 24 }));
    expect(getAppearance()).toMatchObject({ leftWidth: LEFT_RANGE.max, font: DEFAULT_APPEARANCE.font, fontSize: 24 });

    storageWrittenElsewhere(KEY, "{坏了");
    expect(getAppearance()).toEqual(DEFAULT_APPEARANCE);
  });
});

describe("两栏宽度 · 上下限", () => {
  it("各自夹回自己的范围：左栏 [180, 420]，右栏最窄 260、最宽是窗口宽的 70%", () => {
    const wide = fitWidths(9999, 9999, 4000, ICON_RAIL_WIDTH);
    expect(wide.left).toBe(LEFT_RANGE.max);
    expect(wide.right).toBe(2800);

    const thin = fitWidths(0, 0, 4000, ICON_RAIL_WIDTH);
    expect(thin.left).toBe(LEFT_RANGE.min);
    expect(thin.right).toBe(RIGHT_RANGE.min);
  });

  /*
   * 作者 2026-10-01：「如果用户执意用侧边栏的话，右侧侧边栏的比例应该能至少拖动到60%甚至70%左右」。~~上限 560~~，~~正文那 520px
   * 拖的时候保得住~~——中间那一格可以被挤小，挤小了盖模糊（`variants/centerSqueeze.ts`）。
   */
  it("右栏最宽到窗口宽的 70%，跟着窗口走；中间那一格不再挡（挤小了另有一层模糊）", () => {
    expect(fitWidths(232, 9999, 1440, ICON_RAIL_WIDTH).right).toBe(1008);
    expect(fitWidths(232, 9999, 1000, ICON_RAIL_WIDTH).right).toBe(700);
    // 70% 以内一个像素都不夹：中间只剩 1440 − 232 − 1000 = 208 也照样给。
    expect(fitWidths(232, 1000, 1440, ICON_RAIL_WIDTH).right).toBe(1000);
    expect(fitWidths(232, 1009, 1440, ICON_RAIL_WIDTH).right).toBe(1008);
  });

  it("右栏也不超过「窗口减图标栏、减左栏」：这一行装不下就不给", () => {
    // 1200 的 70% 是 840，但左栏 420 ~~只剩 780~~、最左边还有一条图标栏（`ICON_RAIL_WIDTH`，作者 11-14 批的左侧导航）：只剩 1200 − 68 − 420 = 712。
    expect(fitWidths(420, 9999, 1200, ICON_RAIL_WIDTH)).toEqual({ left: 420, right: 1200 - ICON_RAIL_WIDTH - 420 });
    expect(ICON_RAIL_WIDTH).toBe(68);
  });

  it("窗口变窄：存下的数不改，画的时候按这一刻的窗口夹回去；窗口拉回来，作者拖的那个宽度还在", () => {
    const stored = { leftWidth: 232, rightWidth: 1008, panesSwapped: false, rightWidthSwapped: null, railPosition: "left" as const };
    expect(effectiveRightWidth(stored, 1440)).toBe(1008);
    expect(effectiveRightWidth(stored, 1000)).toBe(700);
    expect(effectiveRightWidth(stored, 1440)).toBe(1008);
  });

  it("实在让不出来了就停在两边的下限上，不会算出负数", () => {
    const tiny = fitWidths(400, 500, 200, ICON_RAIL_WIDTH);
    expect(tiny.left).toBe(LEFT_RANGE.min);
    expect(tiny.right).toBe(RIGHT_RANGE.min);
  });

  it("默认那两个数：左栏 ~~232~~ 240（作者 11-14 批的左侧导航）；右栏 ~~316~~ 400（作者 11-14 · A：输入框挪进协作栏，右栏跟着加宽）", () => {
    // 232 / 316 从前写在 `w-[232px]` / `w-[316px]` 和底栏的 `left-[232px] right-[316px]`
    // 上。改成可拖之后它们只是**默认值**——这一条钉住「默认没有顺手变过」。右栏 11-14 起是 400（单子 order-collab-layout-abcf），
    // 左栏 11-14 起是 240（单子 order-left-rail：七页的列表栏同一个骨架，缺省 240）。
    expect(DEFAULT_APPEARANCE.leftWidth).toBe(240);
    expect(DEFAULT_APPEARANCE.rightWidth).toBe(400);
  });
});

describe("排版面板 · 点一下就改那一份设置", () => {
  function openPanel() {
    render(<TypographyPanel buttonClassName="" />);
    fireEvent.click(screen.getByRole("button", { name: "排版设置" }));
    return screen.getByRole("group", { name: "排版" });
  }

  it("~~六格都在，各自是「挑一个」~~ 11-19 起那一整套都在：字体、字号、宽度、背景，缩进（文本之前 / 之后、特殊格式），间距（段前 / 段后、行距、段落间显示空行），预览", () => {
    const panel = openPanel();
    for (const name of ["字体", "字号", "宽度", "背景", "缩进", "文本之前", "文本之后", "特殊格式", "间距", "段前", "段后", "行距", "预览"]) {
      expect(within(panel).getByRole("group", { name })).toBeInTheDocument();
    }
    expect(within(panel).getByRole("checkbox", { name: "段落间显示空行" })).not.toBeChecked();
  });

  it("~~段距一行「宽 / 标准 / 窄」~~ 段后那一格默认 0.5 行；填 0.15 回车，那一份设置跟着变", () => {
    const panel = openPanel();
    const after = within(panel).getByRole("textbox", { name: "段后" });
    expect(after).toHaveValue("0.5");
    fireEvent.change(after, { target: { value: "0.15" } });
    fireEvent.keyDown(after, { key: "Enter" });
    expect(getAppearance().spaceAfter).toBe(0.15);
    expect(after).toHaveValue("0.15");
  });

  it("挑一档字号 → 那一份设置跟着变，选中的那颗报 aria-pressed", () => {
    const panel = openPanel();
    const sizes = within(panel).getByRole("group", { name: "字号" });

    fireEvent.click(within(sizes).getByRole("button", { name: "24" }));

    expect(getAppearance().fontSize).toBe(24);
    expect(within(sizes).getByRole("button", { name: "24" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // 选中靠 `aria-pressed` 而不是只靠底色：只有底色的话，读屏的人听不出哪一档是当前的。
    expect(within(sizes).getByRole("button", { name: "20" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("首行缩进默认是「无」——作者原话「现在默认是0」（11-19 起在「特殊格式」里：无 / 首行缩进 / 悬挂缩进 + 度量值）", () => {
    const panel = openPanel();
    const special = within(panel).getByRole("combobox", { name: "特殊格式" });
    expect(special).toHaveValue("none");
    expect(DEFAULT_APPEARANCE.firstLine).toBe("none");
    // 选「无」时度量值那一格灰着。
    expect(within(panel).getByRole("textbox", { name: "度量值" })).toBeDisabled();

    fireEvent.change(special, { target: { value: "first" } });
    expect(getAppearance().firstLine).toBe("first");
    expect(getAppearance().firstLineChars).toBe(2);
    expect(within(panel).getByRole("textbox", { name: "度量值" })).toBeEnabled();
  });

  it("面板底下**没有**那句说明（作者 2026-09-20 让删掉的那一块）", () => {
    const panel = openPanel();

    /*
     * 作者原话：「这几样跟着你走，不跟着书走：换一本书还是这个排版。 删除这个描述，
     * 不需要下面的这个section」。整块连同那条分隔线一起撤了。
     *
     * **删的是这句话，不是行为**：这几样照旧存全局、跟着人走——那一条判据在上面
     * 「换一本书，这几样一个都不跟着换」和「改排版不发任何请求」，两条都还在、还绿。
     * 按文案查，不按 class 查：换个写法照样要红。
     */
    expect(panel.textContent ?? "").not.toContain("跟着你走");
    expect(panel.textContent ?? "").not.toContain("换一本书还是这个排版");
  });

  it("字体给的是一份列表，不是一个输入框", () => {
    const panel = openPanel();
    const fonts = within(panel).getByRole("group", { name: "字体" });
    // 自由输入能输进一个这台机器上没有的字体名：屏幕上悄悄掉回默认，面板上却还写着它。
    expect(within(fonts).queryByRole("textbox")).toBeNull();
    expect(within(fonts).getAllByRole("button")).toHaveLength(FONTS.length);
  });

  it("背景给的是几个预设，不是取色盘", () => {
    const panel = openPanel();
    const backgrounds = within(panel).getByRole("group", { name: "背景" });
    // 取色盘里选得出黑底黑字。
    expect(backgrounds.querySelector("input[type='color']")).toBeNull();
    expect(within(backgrounds).getAllByRole("button").length).toBeGreaterThan(1);
  });
});

describe("分割线 · 按住拖得动", () => {
  /*
   * jsdom 的窗口默认只有 1024 宽，而 232 + 316 + 正文那条 520 的底线已经是 1068——
   * 一上来就在「挤」的状态里，拖动会被那条底线整个吃掉（实测：往右拖 60，左栏反而从
   * 232 掉到 188）。**那是对的行为，不是 bug**，只是它会把这一组要问的「拖动本身」
   * 盖住。所以这里把窗口放宽，底线那一层单独在上面那一组里问。
   */
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1600,
    });
  });

  /**
   * jsdom 里没有 `setPointerCapture`（元素上压根没有这个方法），补一个空的。
   * **不补的话拖动第一步就抛**，而抛在事件处理器里，测试看到的只是「宽度没变」。
   */
  function stubPointerCapture() {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    const held = {
      set: proto.setPointerCapture,
      has: proto.hasPointerCapture,
      release: proto.releasePointerCapture,
    };
    proto.setPointerCapture = () => undefined;
    proto.hasPointerCapture = () => true;
    proto.releasePointerCapture = () => undefined;
    return () => {
      proto.setPointerCapture = held.set;
      proto.hasPointerCapture = held.has;
      proto.releasePointerCapture = held.release;
    };
  }

  function handle(side: "left" | "right") {
    render(<ResizeHandle side={side} />);
    return screen.getByRole("separator", {
      name: side === "left" ? "调整左侧栏宽度" : "调整右侧栏宽度",
    });
  }

  function drag(node: HTMLElement, by: number) {
    fireEvent.pointerDown(node, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(node, { clientX: 500 + by, pointerId: 1 });
  }

  it("左边那条：往右拖是变宽，往左拖是变窄", () => {
    const undo = stubPointerCapture();
    const node = handle("left");

    drag(node, 60);
    expect(getAppearance().leftWidth).toBe(DEFAULT_APPEARANCE.leftWidth + 60);

    fireEvent.pointerUp(node, { pointerId: 1 });
    drag(node, -40);
    expect(getAppearance().leftWidth).toBe(DEFAULT_APPEARANCE.leftWidth + 60 - 40);
    fireEvent.pointerUp(node, { pointerId: 1 });
    undo();
  });

  it("右边那条：符号相反——往右拖是变窄", () => {
    const undo = stubPointerCapture();
    const node = handle("right");

    drag(node, 40);

    // 右栏在正文的**右边**：鼠标往右走，它让出去的是自己的宽度。这一条要是写反了，
    // 拖动会朝着和手相反的方向跑，而两边都「有反应」，看着像能用。
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth - 40);
    fireEvent.pointerUp(node, { pointerId: 1 });
    undo();
  });

  it("拖不出上下限", () => {
    const undo = stubPointerCapture();
    const node = handle("left");

    drag(node, -9999);
    expect(getAppearance().leftWidth).toBe(LEFT_RANGE.min);

    fireEvent.pointerUp(node, { pointerId: 1 });
    drag(node, 9999);
    expect(getAppearance().leftWidth).toBe(LEFT_RANGE.max);
    fireEvent.pointerUp(node, { pointerId: 1 });
    undo();
  });

  it("拖的时候不选中文字、鼠标形状对；松手就撤掉", () => {
    const undo = stubPointerCapture();
    const node = handle("left");

    fireEvent.pointerDown(node, { button: 0, clientX: 500, pointerId: 1 });

    /*
     * 两笔都写在 `<body>` 上，不是写在热区上：鼠标早就离开热区了，选区是在它**经过的
     * 那些元素**上产生的，光标形状也一样——只写在热区上的话，拖到正文上方会变回文字
     * 光标，看着像已经松手了。
     */
    expect(document.body.style.userSelect).toBe("none");
    expect(document.body.style.cursor).toBe("col-resize");

    fireEvent.pointerUp(node, { pointerId: 1 });

    // 不撤掉的话整个应用从此选不中字，而且没有任何东西说得出为什么。
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");
    undo();
  });

  it("键盘也够得着：方向键走小步，按住 Shift 走大步", () => {
    const node = handle("left");

    fireEvent.keyDown(node, { key: "ArrowRight" });
    expect(getAppearance().leftWidth).toBe(DEFAULT_APPEARANCE.leftWidth + 16);

    fireEvent.keyDown(node, { key: "ArrowLeft", shiftKey: true });
    expect(getAppearance().leftWidth).toBe(DEFAULT_APPEARANCE.leftWidth + 16 - 64);
  });

  it("只认主键：右键按下不开始拖", () => {
    const undo = stubPointerCapture();
    const node = handle("left");

    fireEvent.pointerDown(node, { button: 2, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(node, { clientX: 600, pointerId: 1 });

    // 右键按下的那一刻就会弹出菜单，然后留下一个永远收不到 `pointerup` 的拖动状态。
    expect(getAppearance().leftWidth).toBe(DEFAULT_APPEARANCE.leftWidth);
    expect(document.body.style.userSelect).toBe("");
    undo();
  });
});
