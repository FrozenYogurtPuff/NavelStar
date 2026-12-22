import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refKey, type CardRef } from "../cardTemplates";
import { cardsBook } from "../cardTemplates.testkit";
import { reloadFloatLayoutStore } from "../floatLayout";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { FLOAT_SIDEBAR_OVERLAY_WIDTH, FULLTEXT_DEBOUNCE_MS } from "./FloatSidebar";
import { FloatWindows } from "./FloatWindows";
import { VariantA } from "./VariantA";

/**
 * 浮窗的目录侧栏和「在主界面打开」（F2，设计 §3 §4 §12）。从浮窗那颗按钮一路点进来：十一组、类型筛选、按标题（连别名）搜、
 * 连正文一起搜、打开手势（点 / ⌘ / Ctrl / 中键）、宽窗口挤内容 / 窄窗口抽屉、空白标签页和「最近打开的」、每类「在主界面打开」落在哪、
 * 卡上选字不动主界面的选区。目录的行本身（挂法、筛选、合并命中）钉在 `cardDirectory.test.ts`。
 */

const JSDOM_VIEWPORT = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  act(() => {
    window.innerWidth = width;
    window.innerHeight = height;
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => setViewport(1440, 900));
afterEach(() => {
  vi.useRealTimers();
  setViewport(JSDOM_VIEWPORT.width, JSDOM_VIEWPORT.height);
});

function mount(book: Work = cardsBook) {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  const view = render(
    <SessionProvider work={book}>
      <Probe />
      <FloatWindows />
    </SessionProvider>,
  );
  return { view, session: () => captured! };
}

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  return frames().at(-1)!;
}

const sidebar = (frame: HTMLElement) => frame.querySelector<HTMLElement>("[data-float-sidebar]");
const shownCard = (frame: HTMLElement) =>
  frame.querySelector<HTMLElement>("[data-float-body] [data-card]")?.dataset.card ?? null;
const tabs = (frame: HTMLElement) => within(frame).getAllByRole("tab");
const tabTitles = (frame: HTMLElement) => tabs(frame).map((tab) => tab.textContent);
const selectedTab = (frame: HTMLElement) => tabs(frame).findIndex((tab) => tab.getAttribute("aria-selected") === "true");
/** 目录里此刻画出来的那几行（id）。 */
const visibleRows = (frame: HTMLElement) =>
  [...(sidebar(frame)?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])].map((row) => row.dataset.rowId!);

function ensureSidebar(frame: HTMLElement): HTMLElement {
  if (sidebar(frame) === null) fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  return sidebar(frame)!;
}

/** 目录里那张卡的那一行（那一组折着就先摊开）。 */
function directoryRow(frame: HTMLElement, ref: CardRef): HTMLElement {
  const panel = ensureSidebar(frame);
  const row = () => panel.querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`);
  if (row() === null) fireEvent.click(panel.querySelector<HTMLElement>(`[data-row-id="group:${ref.kind}"]`)!);
  if (row() === null) throw new Error(`目录里没有 ${refKey(ref)}`);
  return row()!;
}

function openHere(frame: HTMLElement, ref: CardRef) {
  fireEvent.click(directoryRow(frame, ref));
}

function middleClick(target: HTMLElement) {
  fireEvent(target, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
}

function searchDirectory(frame: HTMLElement, text: string) {
  fireEvent.change(within(ensureSidebar(frame)).getByRole("textbox", { name: "目录搜索" }), { target: { value: text } });
}

describe("目录：十二组、空白标签页", () => {
  it("新建的窗口是空白标签页：目录开着，十二组组头都在（N2 起多了笔记，09-29 起它排第一），右边一句「从左边挑一张卡打开」", () => {
    mount();
    const frame = newWindow();
    expect(sidebar(frame)).not.toBeNull();
    expect(visibleRows(frame).filter((id) => id.startsWith("group:"))).toEqual([
      "group:note",
      "group:chapter",
      "group:chapterOutline",
      "group:volume",
      "group:beat",
      "group:line",
      "group:planNode",
      "group:timeNode",
      "group:concept",
      "group:relation",
      "group:material",
      "group:writingRule",
    ]);
    expect(frame.querySelector("[data-float-blank]")!.textContent).toContain("从左边挑一张卡打开");
    // F1 那份临时的「全书卡片」清单换掉了。
    expect(frame.querySelector("[data-float-card-index]")).toBeNull();
  });

  it("☰ 开 / 收目录；收着时空白页说去点 ☰", () => {
    mount();
    const frame = newWindow();
    const toggle = within(frame).getByRole("button", { name: "目录" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(sidebar(frame)).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(frame.querySelector("[data-float-blank]")!.textContent).toContain("点左上角 ☰ 打开目录");
    fireEvent.click(toggle);
    expect(sidebar(frame)).not.toBeNull();
  });
});

describe("类型筛选", () => {
  it("点「设定」只剩设定卡那一组；再点「关系」两组；「全部」回到十二组", () => {
    mount();
    const frame = newWindow();
    const chips = within(within(frame).getByRole("group", { name: "按类型筛选" }));
    const groups = () => visibleRows(frame).filter((id) => id.startsWith("group:"));
    fireEvent.click(chips.getByRole("button", { name: "设定" }));
    expect(groups()).toEqual(["group:concept"]);
    expect(chips.getByRole("button", { name: "设定" })).toHaveAttribute("aria-pressed", "true");
    expect(chips.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(chips.getByRole("button", { name: "关系" }));
    expect(groups()).toEqual(["group:concept", "group:relation"]);
    fireEvent.click(chips.getByRole("button", { name: "全部" }));
    expect(groups()).toHaveLength(12);
  });

  it("「正文」管章和节拍两组，「大纲」管章纲和卷", () => {
    mount();
    const frame = newWindow();
    const chips = within(within(frame).getByRole("group", { name: "按类型筛选" }));
    fireEvent.click(chips.getByRole("button", { name: "正文" }));
    expect(visibleRows(frame).filter((id) => id.startsWith("group:"))).toEqual(["group:chapter", "group:beat"]);
    fireEvent.click(chips.getByRole("button", { name: "正文" }));
    fireEvent.click(chips.getByRole("button", { name: "大纲" }));
    expect(visibleRows(frame).filter((id) => id.startsWith("group:"))).toEqual(["group:chapterOutline", "group:volume"]);
  });
});

describe("笔记那一组在最上面，底下一条淡分割线；组名「正文」「卷纲」（作者 09-29）", () => {
  /** 目录里此刻画出来的行和分割线，照屏幕上的先后；分割线记成「——」。 */
  const sequence = (frame: HTMLElement) =>
    [...(sidebar(frame)?.querySelectorAll<HTMLElement>("[data-row-id], [data-row-divider]") ?? [])].map((one) =>
      one.dataset.rowDivider !== undefined ? "——" : one.dataset.rowId!,
    );
  const dividers = (frame: HTMLElement) => [...(sidebar(frame)?.querySelectorAll<HTMLElement>("[data-row-divider]") ?? [])];
  const chips = (frame: HTMLElement) => within(within(frame).getByRole("group", { name: "按类型筛选" }));
  const groupHead = (frame: HTMLElement, kind: string) =>
    sidebar(frame)!.querySelector<HTMLElement>(`button[data-row-id="group:${kind}"]`)!;
  /** 卡顶上那一条里的类型小签（记号是 `aria-hidden` 的，不算）。 */
  const kindTag = (frame: HTMLElement, kind: string) =>
    [...frame.querySelector<HTMLElement>(`[data-float-card-bar] [data-card-kind="${kind}"]`)!.childNodes]
      .filter((one) => !(one instanceof HTMLElement && one.getAttribute("aria-hidden") === "true"))
      .map((one) => one.textContent)
      .join("");

  it("一打开：笔记组头在最上面，紧接着一条分割线，再往下是书里的那些组；摊开笔记，线跟到它最后一张下面", () => {
    mount();
    const frame = newWindow();
    expect(sequence(frame).slice(0, 4)).toEqual(["group:note", "——", "group:chapter", "group:chapterOutline"]);
    expect(dividers(frame)).toHaveLength(1);
    expect(dividers(frame)[0]).toHaveAttribute("role", "separator");
    fireEvent.click(groupHead(frame, "note"));
    expect(sequence(frame).slice(0, 5)).toEqual(["group:note", "note:nt1", "note:nt2", "——", "group:chapter"]);
    expect(dividers(frame)).toHaveLength(1);
  });

  it("组名：「正文」（卷 → 章那一组）、「卷纲」（卷卡那一组）；「章纲」「节拍」照旧", () => {
    mount();
    const frame = newWindow();
    expect(groupHead(frame, "chapter").textContent).toMatch(/^正文\d+$/);
    expect(groupHead(frame, "volume").textContent).toMatch(/^卷纲\d+$/);
    expect(groupHead(frame, "chapterOutline").textContent).toMatch(/^章纲\d+$/);
    expect(groupHead(frame, "beat").textContent).toMatch(/^节拍\d+$/);
    expect(groupHead(frame, "note").textContent).toMatch(/^笔记\d+$/);
  });

  it("卡上的类型小签：卷卡跟着叫「卷纲」；章卡照旧是「章」（一张卡就是一章）", () => {
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "volume", id: "v1" });
    expect(kindTag(frame, "volume")).toBe("卷纲");
    openHere(frame, { kind: "chapter", id: "c3" });
    expect(kindTag(frame, "chapter")).toBe("章");
  });

  it("筛选：只看「正文」、只看「笔记」都没有线（不留一条孤零零的线）；笔记连着正文一起看，线回来", () => {
    mount();
    const frame = newWindow();
    fireEvent.click(chips(frame).getByRole("button", { name: "正文" }));
    expect(sequence(frame)).toEqual(["group:chapter", "group:beat"]);
    fireEvent.click(groupHead(frame, "chapter"));
    expect(sequence(frame)[0]).toBe("group:chapter");
    expect(dividers(frame)).toHaveLength(0);

    fireEvent.click(chips(frame).getByRole("button", { name: "正文" }));
    fireEvent.click(chips(frame).getByRole("button", { name: "笔记" }));
    expect(sequence(frame)).toEqual(["group:note"]);
    fireEvent.click(groupHead(frame, "note"));
    expect(sequence(frame)).toEqual(["group:note", "note:nt1", "note:nt2"]);
    expect(dividers(frame)).toHaveLength(0);

    // 「正文」那一组上面摊开过，还摊着。
    fireEvent.click(chips(frame).getByRole("button", { name: "正文" }));
    expect(sequence(frame).slice(0, 5)).toEqual(["group:note", "note:nt1", "note:nt2", "——", "group:chapter"]);
    expect(sequence(frame).at(-1)).toBe("group:beat");
    expect(dividers(frame)).toHaveLength(1);
  });

  it("搜：只命中笔记、只命中书里的，都没有线；两边都有命中，线在两段中间", () => {
    mount();
    const frame = newWindow();
    searchDirectory(frame, "用鼓");
    expect(sequence(frame)).toEqual(["group:note", "note:nt1"]);
    searchDirectory(frame, "青绫");
    expect(visibleRows(frame)).not.toContain("group:note");
    expect(dividers(frame)).toHaveLength(0);
    searchDirectory(frame, "巡夜");
    const both = sequence(frame);
    expect(both.slice(0, 3)).toEqual(["group:note", "note:nt1", "——"]);
    expect(both.filter((one) => one === "——")).toHaveLength(1);
    expect(both.length).toBeGreaterThan(4);
  });

  it("「笔记」那一枚筛选小签排在「全部」后面第一枚（照目录里各组的先后）", () => {
    mount();
    const frame = newWindow();
    expect(chips(frame).getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      "全部",
      "笔记",
      "正文",
      "大纲",
      "计划",
      "时间轴",
      "设定",
      "关系",
      "资料",
      "守则",
    ]);
  });
});

describe("按标题搜（前端，零请求）", () => {
  it("搜「青绫」：命中的卡连同它的抬头、组头都在（保留祖先），没命中的不在；一个请求都不发", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    mount();
    fetchSpy.mockClear();
    const frame = newWindow();
    searchDirectory(frame, "青绫");
    const shown = visibleRows(frame);
    expect(shown).toEqual(
      expect.arrayContaining([
        "group:chapter",
        "chapter>volume:v1",
        "chapter:c3",
        "group:concept",
        "shelf:concept:物件",
        "concept:k3",
        "group:material",
        "material:m2",
        "group:volume",
        "volume:v1",
      ]),
    );
    expect(shown).not.toContain("chapter:c1");
    expect(shown).not.toContain("group:writingRule");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("设定卡连别名一起搜：「沈夜官」找得到沈砚", () => {
    mount();
    const frame = newWindow();
    searchDirectory(frame, "沈夜官");
    expect(visibleRows(frame)).toEqual(["group:concept", "shelf:concept:人物", "concept:k1"]);
    expect(within(sidebar(frame)!).getByRole("button", { name: "选择 沈砚" })).toBeInTheDocument();
  });
});

describe("连正文一起搜（GET /search）", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const hit = (kind: string, id: string, field: string, count = 1) => ({
    kind,
    id,
    title: "",
    field,
    timePointId: null,
    path: "",
    count,
    excerpt: `…${kind} ${id} ${field}…`,
    match: id,
  });

  function stubSearch() {
    const calls: string[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/search?")) {
          calls.push(url);
          const q = new URL(url, "http://localhost").searchParams.get("q") ?? "";
          return json({
            query: q,
            truncated: false,
            hits: [hit("chapter", "c3", "title"), hit("chapter", "c3", "text", 2), hit("chapter", "c1", "outline"), hit("concept", "k3", "description")],
            groups: [
              { kind: "chapter", count: 3, more: 0 },
              { kind: "concept", count: 1, more: 0 },
            ],
          });
        }
        return base(input, init);
      }),
    );
    return calls;
  }

  it("打开开关、敲字：防抖之后只发最后那个词一次；一张卡一行（字段级命中合起来），抬头说只搜哪几类", async () => {
    mount();
    const calls = stubSearch();
    const frame = newWindow();
    fireEvent.click(within(sidebar(frame)!).getByRole("button", { name: "连正文一起搜" }));
    searchDirectory(frame, "青");
    searchDirectory(frame, "青绫");
    expect(calls).toEqual([]);
    const hits = await waitFor(
      () => {
        const found = [...frame.querySelectorAll<HTMLElement>("[data-float-hit]")].map((one) => one.dataset.floatHit);
        expect(found.length).toBeGreaterThan(0);
        return found;
      },
      { timeout: FULLTEXT_DEBOUNCE_MS * 8 },
    );
    expect(calls).toEqual([`/api/search?q=${encodeURIComponent("青绫")}`]);
    expect(hits).toEqual(["chapter:c3", "chapterOutline:c1", "concept:k3"]);
    const section = within(frame).getByRole("region", { name: "正文命中" });
    expect(section.textContent).toContain("只搜章、章纲、卷纲、故事线、计划节点、时间轴、设定卡、关系卡、参考资料、写作守则、笔记");
    // ~~只搜章、章纲、卷纲、计划节点、设定卡、关系卡、参考资料~~：单子 SEARCHALL（作者 12-08 批）后端补了故事线、时间轴、写作守则、笔记，这一路跟着搜得到（这一句由 `FULLTEXT_KINDS` 推出来）。
    expect(frame.querySelector('[data-float-hit="chapter:c3"]')!.textContent).toContain("3 处");
  });

  it("类型筛选也管正文命中那一段；关着开关不发请求", async () => {
    mount();
    const calls = stubSearch();
    const frame = newWindow();
    searchDirectory(frame, "青绫");
    await new Promise((resolve) => setTimeout(resolve, FULLTEXT_DEBOUNCE_MS * 2));
    expect(calls).toEqual([]);
    fireEvent.click(within(sidebar(frame)!).getByRole("button", { name: "连正文一起搜" }));
    fireEvent.click(within(within(frame).getByRole("group", { name: "按类型筛选" })).getByRole("button", { name: "设定" }));
    await waitFor(() => expect(frame.querySelectorAll("[data-float-hit]").length).toBeGreaterThan(0), {
      timeout: FULLTEXT_DEBOUNCE_MS * 8,
    });
    expect([...frame.querySelectorAll<HTMLElement>("[data-float-hit]")].map((one) => one.dataset.floatHit)).toEqual(["concept:k3"]);
  });
});

describe("打开手势：点 = 本页；⌘ / Ctrl / 中键 = 后台新标签页", () => {
  it("目录里点一行：换掉当前这一页，不多开", () => {
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "chapter", id: "c3" });
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸"]);
    openHere(frame, { kind: "material", id: "m1" });
    expect(tabTitles(frame)).toEqual(["唐代巡夜职掌摘录"]);
  });

  it("⌘ 点、Ctrl 点、中键点目录的一行：后台多一个标签页（名字是卡名），当前这一页不动、不切过去", () => {
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "chapter", id: "c3" });
    fireEvent.click(directoryRow(frame, { kind: "concept", id: "k1" }), { metaKey: true });
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸", "沈砚"]);
    expect(selectedTab(frame)).toBe(0);
    expect(shownCard(frame)).toBe("chapter:c3");
    fireEvent.click(directoryRow(frame, { kind: "material", id: "m1" }), { ctrlKey: true });
    middleClick(directoryRow(frame, { kind: "timeNode", id: "t3" }));
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸", "沈砚", "唐代巡夜职掌摘录", "青绫抵司"]);
    expect(selectedTab(frame)).toBe(0);
    expect(shownCard(frame)).toBe("chapter:c3");
    // 切到后台开的那一页：就是那张卡。
    fireEvent.click(tabs(frame)[1]);
    expect(shownCard(frame)).toBe("concept:k1");
  });

  it("卡上的链接同一套：点 = 本页换，⌘ 点 / 中键 = 后台新标签页", () => {
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "chapter", id: "c3" });
    const chip = (ref: CardRef) =>
      frame.querySelector<HTMLElement>(`[data-float-body] [data-card-links="out"] [data-card-link="${refKey(ref)}"]`)!;
    fireEvent.click(chip({ kind: "beat", id: "b5" }), { metaKey: true });
    middleClick(chip({ kind: "timeNode", id: "t3" }));
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸", "未拆的信", "青绫抵司"]);
    expect(shownCard(frame)).toBe("chapter:c3");
    fireEvent.click(chip({ kind: "beat", id: "b5" }));
    expect(tabTitles(frame)).toEqual(["未拆的信", "未拆的信", "青绫抵司"]);
    expect(shownCard(frame)).toBe("beat:b5");
  });
});

describe("侧栏：宽窗口挤内容，窄窗口是抽屉", () => {
  it("窄窗口（< 520）：侧栏盖在内容上；本页开一张卡，抽屉收起", () => {
    mount();
    const frame = newWindow();
    expect(parseFloat(frame.style.width)).toBeLessThan(520);
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("overlay");
    openHere(frame, { kind: "chapter", id: "c3" });
    expect(sidebar(frame)).toBeNull();
    // ⌘ 点后台开的不收（作者还在目录里挑）。
    fireEvent.click(directoryRow(frame, { kind: "concept", id: "k1" }), { metaKey: true });
    expect(sidebar(frame)).not.toBeNull();
  });

  it("宽窗口（≥ 520）：侧栏贴左挤内容；开卡之后不收", () => {
    setViewport(2800, 1500);
    mount();
    const frame = newWindow();
    expect(parseFloat(frame.style.width)).toBeGreaterThanOrEqual(520);
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("push");
    openHere(frame, { kind: "chapter", id: "c3" });
    expect(sidebar(frame)).not.toBeNull();
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("push");
    expect(shownCard(frame)).toBe("chapter:c3");
  });

  /*
    作者 09-30：「当浮窗半透明时，展开侧栏应该保证：浮窗整体仍是半透明，正文未被侧栏盖住部分仍然半透明，正文被侧栏盖住部分透明度将为0，最上层
    侧栏也是半透明」。窄窗口里侧栏盖在卡片上时，卡片那一格按侧栏的宽从左边裁掉（侧栏自己读的是同一串 `FLOAT_SIDEBAR_OVERLAY_WIDTH`）。
    这里问「什么时候裁」；「裁掉的那一块真的没画、侧栏外的照旧半透明」要看像素，在 `e2e/float-sidebar-overlay.spec.ts`。
  */
  it("窄窗口：侧栏盖在卡片上时卡片那一格按侧栏的宽裁掉左边；侧栏收起不裁；空白标签页上开着也裁", () => {
    mount();
    const frame = newWindow();
    const card = () => frame.querySelector<HTMLElement>("[data-float-card-scroll]")!;
    const covered = `inset(0 0 0 ${FLOAT_SIDEBAR_OVERLAY_WIDTH})`;
    // 新建的窗口：空白标签页、目录开着、盖在上面。
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("overlay");
    expect(card().style.clipPath).toBe(covered);
    openHere(frame, { kind: "chapterOutline", id: "c3" });
    // 窄窗口开了卡，抽屉收起：整块都画。
    expect(sidebar(frame)).toBeNull();
    expect(card().style.clipPath).toBe("");
    fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("overlay");
    expect(card().style.clipPath).toBe(covered);
    fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
    expect(card().style.clipPath).toBe("");
  });

  it("宽窗口：侧栏贴左挤着、和卡片并排不叠，不裁", () => {
    setViewport(2800, 1500);
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "chapterOutline", id: "c3" });
    expect(sidebar(frame)!.dataset.floatSidebar).toBe("push");
    expect(frame.querySelector<HTMLElement>("[data-float-card-scroll]")!.style.clipPath).toBe("");
  });

  it("侧栏是窗口的：换标签页，搜索词还在", () => {
    setViewport(2800, 1500);
    mount();
    const frame = newWindow();
    openHere(frame, { kind: "chapter", id: "c3" });
    searchDirectory(frame, "青绫");
    fireEvent.click(within(frame).getByRole("button", { name: "新标签页" }));
    expect(within(sidebar(frame)!).getByRole("textbox", { name: "目录搜索" })).toHaveValue("青绫");
  });
});

describe("空白标签页的「最近打开的」", () => {
  it("换掉、关掉的卡记下来（最近的在前），「+」出来的空白页上列着；点一下在这一页打开；刷新之后还在", () => {
    const { view } = mount();
    let frame = newWindow();
    openHere(frame, { kind: "chapter", id: "c3" });
    openHere(frame, { kind: "material", id: "m1" });
    fireEvent.click(within(frame).getByRole("button", { name: "新标签页" }));
    const recent = () => [...frame.querySelectorAll<HTMLElement>("[data-float-recent]")].map((one) => one.dataset.floatRecent);
    expect(sidebar(frame)).not.toBeNull();
    expect(recent()).toEqual(["chapter:c3"]);
    // 关掉开着资料卡的那一页：它也进「最近打开的」。
    fireEvent.click(within(tabs(frame)[0].parentElement!).getByRole("button", { name: "关闭标签页" }));
    expect(recent()).toEqual(["material:m1", "chapter:c3"]);
    // 刷新：卸掉、忘掉内存里那一份（localStorage 不抹），再挂回来，从列表点开这个窗口。只在内存里改的话，这里是空的。
    const id = frame.dataset.floatWindow!;
    view.unmount();
    reloadFloatLayoutStore();
    mount();
    fireEvent.click(launcher());
    fireEvent.click(list()!.querySelector<HTMLElement>(`[data-float-row="${id}"] [data-float-row-main]`)!);
    frame = frames().find((one) => one.dataset.floatWindow === id)!;
    expect(recent()).toEqual(["material:m1", "chapter:c3"]);
    fireEvent.click(frame.querySelector<HTMLElement>('[data-float-recent="chapter:c3"]')!);
    expect(shownCard(frame)).toBe("chapter:c3");
  });
});

describe("在主界面打开 ↗", () => {
  function revealFrom(frame: HTMLElement, ref: CardRef) {
    openHere(frame, ref);
    expect(shownCard(frame)).toBe(refKey(ref));
    fireEvent.click(within(frame).getByRole("button", { name: "在主界面打开" }));
  }

  it("每一类落在主界面该去的那一处", () => {
    const { session } = mount();
    const frame = newWindow();
    const at = () => session();

    expect(at().chapterId).not.toBe("c4");
    revealFrom(frame, { kind: "chapter", id: "c4" });
    expect([at().surface, at().chapterId]).toEqual(["write", "c4"]);

    revealFrom(frame, { kind: "beat", id: "b3" });
    expect([at().surface, at().chapterId, at().beatId]).toEqual(["write", "c2", "b3"]);

    revealFrom(frame, { kind: "planNode", id: "n2" });
    expect([at().surface, at().planPane, at().lineId, at().nodeId]).toEqual(["plan", "tree", "l1", "n2"]);

    revealFrom(frame, { kind: "line", id: "l2" });
    expect([at().surface, at().planPane, at().lineId]).toEqual(["plan", "tree", "l2"]);

    revealFrom(frame, { kind: "timeNode", id: "t4" });
    expect([at().surface, at().planPane, at().timeNodeId]).toEqual(["plan", "timeline", "t4"]);

    revealFrom(frame, { kind: "concept", id: "k5" });
    expect([at().surface, at().worldPane, at().settingView, at().conceptId]).toEqual(["world", "setting", "concept", "k5"]);

    revealFrom(frame, { kind: "relation", id: "rel2" });
    expect([at().surface, at().worldPane, at().settingView, at().relationId]).toEqual(["world", "setting", "relation", "rel2"]);

    revealFrom(frame, { kind: "material", id: "m2" });
    expect([at().surface, at().worldPane, at().materialId]).toEqual(["world", "material", "m2"]);

    revealFrom(frame, { kind: "chapterOutline", id: "c2" });
    expect([at().surface, at().planPane, at().outlineTarget?.scope, at().outlineTarget?.id]).toEqual(["plan", "volumes", "chapter", "c2"]);

    revealFrom(frame, { kind: "volume", id: "v2" });
    expect([at().surface, at().planPane, at().outlineTarget?.scope, at().outlineTarget?.id]).toEqual(["plan", "volumes", "volume", "v2"]);

    revealFrom(frame, { kind: "writingRule", id: "r1" });
    expect(at().settingsCategory).toBe("rules");
  });

  /*
    ~~设置框弹出来、人还在创作页~~——作者 11-15「设置也做成全局页面吧」：换到设置页、落在「写作守则」；正文页那一格（`surface`）不动，图标栏点「正文」回去
    还是原来那样（设置页是叠在它上面的那一页，`session.page`）。
  */
  it("挂着主界面、从创作页点：写作守则那张卡 → 换到设置页、落在「写作守则」，不弹框", () => {
    let captured: Session | null = null;
    function Probe() {
      captured = useSession();
      return null;
    }
    render(
      <SessionProvider work={cardsBook} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    const frame = newWindow();
    revealFrom(frame, { kind: "writingRule", id: "r1" });
    expect(captured!.surface).toBe("write");
    expect(captured!.page).toBe("settings");
    expect(screen.queryByRole("dialog", { name: "项目设置" })).toBeNull();
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    expect(within(nav).getByRole("button", { name: /写作守则/ })).toHaveAttribute("aria-current", "page");
  });

  // ~~「浮窗那一层跟着创作页卸掉」~~——作者 09-29 要浮窗跨页（F3′ 追加 3）：跳过去浮窗照样在，还是那张卡。
  it("挂着主界面、从创作页点：设定卡 → 世界观页、选中那张卡；浮窗照样在", () => {
    let captured: Session | null = null;
    function Probe() {
      captured = useSession();
      return null;
    }
    render(
      <SessionProvider work={cardsBook} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    const frame = newWindow();
    revealFrom(frame, { kind: "concept", id: "k5" });
    expect([captured!.surface, captured!.conceptId]).toEqual(["world", "k5"]);
    expect(frames()).toEqual([frame]);
    expect(shownCard(frame)).toBe("concept:k5");
  });

  it("那颗按钮写着「跳转 ↗」（作者 10-10），读屏名字、悬停提示照旧是「在主界面打开」；卡上没有说明那一句；空白标签页上没有这颗按钮", () => {
    mount();
    const frame = newWindow();
    expect(within(frame).queryByRole("button", { name: "在主界面打开" })).toBeNull();
    openHere(frame, { kind: "concept", id: "k1" });
    const reveal = within(frame).getByRole("button", { name: "在主界面打开" });
    expect(reveal.textContent).toBe("跳转↗");
    expect(reveal.getAttribute("title")).toBe("在主界面打开（去完整页面改）");
    expect(frame.querySelector("[data-card-readonly-note]")).toBeNull();
    expect(frame.textContent).not.toMatch(/点右上角|去完整页面改，|能在这里直接改|浮窗里只看/);
  });
});

describe("卡上的字能选：不动主界面的选区、不出底栏引用条", () => {
  function openWrite() {
    let captured: Session | null = null;
    function Probe() {
      captured = useSession();
      return null;
    }
    render(
      <SessionProvider work={cardsBook} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    return () => captured!;
  }

  // 按的是**只读**的字（节拍卡那一截）：F3′ 起章卡上的正文是编辑器了，按在它上面的那几条在 `float-cards-edit.test.tsx`。
  it("按在卡上的字上：不拦（浏览器照常选字）；按在链接、标签条、窗口边上：照旧拦（不挪焦点）", () => {
    openWrite();
    const frame = newWindow();
    openHere(frame, { kind: "beat", id: "b5" });
    const paragraph = frame.querySelector<HTMLElement>("[data-card-manuscript] p")!;
    expect(fireEvent.mouseDown(paragraph, { button: 0 })).toBe(true);
    const chip = frame.querySelector<HTMLElement>('[data-card-links="out"] [data-card-link]')!;
    expect(fireEvent.mouseDown(chip, { button: 0 })).toBe(false);
    expect(fireEvent.mouseDown(frame.querySelector<HTMLElement>("[data-float-tabstrip]")!, { button: 0 })).toBe(false);
    expect(fireEvent.mouseDown(frame.querySelector<HTMLElement>("[data-float-card-bar]")!, { button: 0 })).toBe(false);
  });

  it("在浮窗卡上选中一段字：session.selection 不变，底栏没有引用条", () => {
    const session = openWrite();
    const frame = newWindow();
    openHere(frame, { kind: "beat", id: "b5" });
    const before = session().selection;
    const paragraph = frame.querySelector<HTMLElement>("[data-card-manuscript] p")!;
    const text = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 6);
    act(() => {
      fireEvent.mouseDown(paragraph, { button: 0 });
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      fireEvent.mouseUp(paragraph, { button: 0 });
    });
    expect(window.getSelection()!.toString()).toBe(text.textContent!.slice(0, 6));
    expect(session().selection).toEqual(before);
    expect(document.querySelector("[data-quote-text]")).toBeNull();
  });
});
