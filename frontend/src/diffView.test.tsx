import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveColorVars } from "./colorVars.testkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TextChange } from "./agent/changeText";
import { CardFaces, CardPeek } from "./agent/proposalFaces";
import { getAppearance, reloadAppearanceStore, resetAppearanceStore, setAppearance } from "./appearance";
import type { ChangeItemView } from "./api/writes";
import { DIFF_SIDE, DIFF_VIEWS, diffHiddenSelector, diffParagraphs, diffText, peekParts, type DiffView } from "./diff";
import { work } from "./fixture";
import { firstLiveMark } from "./landing";
import { isUnlocatable, liveTargetOf } from "./liveTarget";
import { SessionProvider, useSession, type Session } from "./session";
import { LiveCharDiff } from "./variants/liveShadowUi";
import { VariantA } from "./variants/VariantA";
import { workTextOf } from "./variants/VariantAWrite";
import { openConversationTab } from "./variants/conversationTab.testkit";

/**
 * diff 三种看法（作者 10-15 第 3 条）：「所有 diff 界面，在 livemode 胶囊上都支持选择『显示新版+/显示旧版-/显示对照』，默认显示对照。选择显示新版时
 * 去掉所有红项，选择显示旧版时去掉所有绿项；本身增删的背景颜色保留但是变淡。」
 *
 * 判据问的是**真样式表算出来的样子**：把 `diffView.css` 原样注进 jsdom，挂上 `<html data-diff-view>`，量 `getComputedStyle`（藏没藏、底色淡没淡、
 * 删除线去没去），不只断类名——类名都在、那一条规则没写对，屏幕上照旧是对照。Tailwind 那几串类 jsdom 里没有样式，所以「淡」问的是压淡那一条规则
 * 落没落到它身上（底色是不是那一档）。真浏览器里的颜色在 `e2e/diff-view-modes.spec.ts` 里量。
 */

/**
 * 真样式表，**按文件读**。~~`import css from "./diffView.css?raw"`~~：vitest 缺省把样式文件换成空模块，`?raw` 拿到的是空串——一条规则都没注进去，
 * 「显示对照」那几条照样绿、别的全红，看着像规则写错了。
 */
// 颜色收成了调色板（主题第 1 段）：jsdom 不解析 var()，注进去之前换回默认值（`colorVars.testkit.ts`）。
const css = resolveColorVars(readFileSync(join(__dirname, "diffView.css"), "utf8"));

const FAINT_GREEN = "rgba(223, 240, 226, 0.4)";
const FAINT_RED = "rgba(246, 224, 224, 0.4)";
const GREEN = "rgb(223, 240, 226)";
const RED = "rgb(246, 224, 224)";

/**
 * Tailwind 那几串类在 jsdom 里没有样式：照它们的样子补三条替身，排在 `diffView.css` **前面**（真页面上它们在 `@layer utilities` 里，同样压不过
 * 层外那几条）。没有这三条，对照那一档本来就没有删除线、没有底色，「显示旧版去掉删除线」「底色变淡」两句白白成立。
 */
const TAILWIND_STAND_IN = `
.line-through { text-decoration-line: line-through; }
[class~="bg-(color:--c-dff0e2)"] { background-color: #dff0e2; }
[class~="bg-(color:--c-f6e0e0)"] { background-color: #f6e0e0; }
`;

let style: HTMLStyleElement | null = null;

beforeEach(() => {
  style = document.createElement("style");
  style.textContent = TAILWIND_STAND_IN + css;
  document.head.appendChild(style);
  resetAppearanceStore();
});

afterEach(() => {
  style?.remove();
  style = null;
  delete document.documentElement.dataset.diffView;
  resetAppearanceStore();
});

/** 页面根上挂哪一档（会话在 live 里时 `useDiffViewOnPage` 挂的就是这一格；共用部件那几条直接挂，不起会话）。 */
function look(view: DiffView) {
  if (view === "compare") delete document.documentElement.dataset.diffView;
  else document.documentElement.dataset.diffView = view;
}

/** 屏幕上看不看得见：它自己和外面每一层都不是 `display: none`（jsdom 的 `display` 不往下继承，得一层一层问）。 */
function shown(element: Element | null): boolean {
  if (element === null) return false;
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (getComputedStyle(at).display === "none") return false;
  }
  return true;
}

const background = (element: Element) => getComputedStyle(element).backgroundColor;
const decoration = (element: Element) => getComputedStyle(element).textDecorationLine;

const one = (root: ParentNode, selector: string): HTMLElement => {
  const found = root.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`没找到 ${selector}`);
  return found;
};

describe("diff 三种看法 · 画逐字 diff 的共用部件（LiveCharDiff 一行）", () => {
  const draw = () => render(<LiveCharDiff before="沈砚入巡夜司" after="沈砚入北衙" oneLine />).container;

  it("显示对照：红绿都在，底色不是压淡那一档", () => {
    look("compare");
    const root = draw();
    const removed = one(root, '[data-diff="removed"]');
    const added = one(root, '[data-diff="added"]');
    expect([shown(removed), shown(added)]).toEqual([true, true]);
    expect(background(added)).toBe(GREEN);
    expect(background(removed)).toBe(RED);
    expect(decoration(removed)).toBe("line-through");
  });

  it("显示新版：红的都不画，绿的照画在原位、底色变淡", () => {
    look("new");
    const root = draw();
    for (const removed of root.querySelectorAll('[data-diff="removed"]')) expect(shown(removed)).toBe(false);
    const added = one(root, '[data-diff="added"]');
    expect(shown(added)).toBe(true);
    expect(background(added)).toBe(FAINT_GREEN);
    // 读出来就是新版。
    expect(Array.from(root.children).filter(shown).map((node) => node.textContent).join("")).toBe("沈砚入北衙");
  });

  it("显示旧版：绿的都不画，红的照画、底色变淡、删除线去掉", () => {
    look("old");
    const root = draw();
    for (const added of root.querySelectorAll('[data-diff="added"]')) expect(shown(added)).toBe(false);
    const removed = one(root, '[data-diff="removed"]');
    expect(shown(removed)).toBe(true);
    expect(background(removed)).toBe(FAINT_RED);
    expect(decoration(removed)).toBe("none");
    expect(Array.from(root.children).filter(shown).map((node) => node.textContent).join("")).toBe("沈砚入巡夜司");
  });
});

describe("diff 三种看法 · 交错分开摆的那种（整段原文在上、改后在下）", () => {
  // 一句整句改碎：按段判，整段原文一块、改后一块，中间一道间距（同 `diffStacked.test.tsx` 第 5 段）。
  const draw = () => render(<LiveCharDiff before="夜漏尽街使巡行。" after="夜尽时街使巡城。" />).container;
  const blocks = (root: HTMLElement) => ({
    before: one(root, '[data-stacked="before"]'),
    after: one(root, '[data-stacked="after"]'),
    gap: one(root, "[data-stacked-gap]"),
  });

  it("显示对照：原文、改后两块都在，中间那道间距也在", () => {
    look("compare");
    const { before, after, gap } = blocks(draw());
    expect([shown(before), shown(gap), shown(after)]).toEqual([true, true, true]);
  });

  it("显示新版：只剩改后那一块（淡绿），原文那一块、间距都不画", () => {
    look("new");
    const { before, after, gap } = blocks(draw());
    expect([shown(before), shown(gap), shown(after)]).toEqual([false, false, true]);
    expect(background(after)).toBe(FAINT_GREEN);
  });

  it("显示旧版：只剩原文那一块（淡红、不划线），改后那一块、间距都不画", () => {
    look("old");
    const { before, after, gap } = blocks(draw());
    expect([shown(before), shown(gap), shown(after)]).toEqual([true, false, false]);
    expect(background(before)).toBe(FAINT_RED);
    expect(decoration(before)).toBe("none");
  });
});

describe("diff 三种看法 · 提议卡上「对照」那一档（原文 / 修改后两块）", () => {
  const draw = () => {
    const { container } = render(<TextChange before="北衙与南衙心照不宣。" after="两衙之间谁都不提。" layoutKey="view-modes-card" />);
    fireEvent.click(within(container).getByRole("button", { name: "对照" }));
    return { before: one(container, '[data-stacked-block="before"]'), after: one(container, '[data-stacked-block="after"]'), container };
  };

  it("显示对照：「原文」「修改后」两块都在", () => {
    look("compare");
    const { before, after } = draw();
    expect([shown(before), shown(after)]).toEqual([true, true]);
  });

  it("显示新版：「原文」那一块连同那行小字不画；「修改后」里加上的字底色变淡", () => {
    look("new");
    const { before, after } = draw();
    expect([shown(before), shown(after)]).toEqual([false, true]);
    const added = Array.from(after.querySelectorAll(`.${DIFF_SIDE.added}`));
    expect(added.length).toBeGreaterThan(0);
    for (const mark of added) expect(background(mark)).toBe(FAINT_GREEN);
  });

  it("显示旧版：「修改后」那一块不画；「原文」里删掉的字底色变淡", () => {
    look("old");
    const { before, after } = draw();
    expect([shown(before), shown(after)]).toEqual([true, false]);
    const removed = Array.from(before.querySelectorAll(`.${DIFF_SIDE.removed}`));
    expect(removed.length).toBeGreaterThan(0);
    for (const mark of removed) expect(background(mark)).toBe(FAINT_RED);
  });
});

/**
 * 显示旧版、卡上收着的两行（`CardPeek`）开头那几枚删掉的换行（OLDPREVIEW，作者 11-19「先合，小毛病接着修」；单子 order-1119-followups-be 第 ③ 节）：
 * AI 提议删最后一段，删的那一截是「↵↵这一段的字」（DELBLANK）。显示旧版时每一枚删掉的换行各换一行（上面那一条），两行的预览里就只剩两枚
 * 「↵」——开头那几枚在预览里不画，直接从那一段的字摆起；摊开以后照画。删第一段 / 中间一段（接缝在字后面）、替换时删掉两段之间的换行，照旧。
 * 卡上那一截删的是什么就照 `changeList.ts` 的 `deletedSpan` 摆（删最后一段：上一段末尾那一处接缝 + 这一段）。
 */
describe("diff 三种看法 · 卡上收着的两行：开头那几枚换行不画（OLDPREVIEW：显示旧版删最后一段；③ 补：插一段）", () => {
  const LAST = "可火光已经亮了。";
  const peekOf = (before: string, after: string) => {
    const { container } = render(<CardPeek view={{ of: "faces", faces: { of: "text", before, after } }} />);
    const peek = one(container, "[data-card-peek]");
    return { peek, marks: Array.from(peek.querySelectorAll('[data-newline="removed"]')) };
  };

  it.each([
    ["段间空一行，删最后一段", `\n\n${LAST}`, 2],
    ["段间不空行，删最后一段", `\n${LAST}`, 1],
  ])("%s：显示旧版时那几枚一枚都不画，预览从那一段的字摆起；显示对照照画", (_name, deleted, count) => {
    look("old");
    const old = peekOf(deleted, "");
    expect(old.marks).toHaveLength(count);
    expect(old.marks.map(shown)).toEqual(Array(count).fill(false));
    // 那一段的字照摆（不是连字一起藏了）。
    expect(shown(old.peek.firstElementChild)).toBe(true);
    expect(old.peek.textContent).toContain(LAST);

    look("compare");
    const compare = peekOf(deleted, "");
    expect(compare.marks.map(shown)).toEqual(Array(count).fill(true));
  });

  it.each([
    ["段间空一行，删第一段", "雨落到第三更才停。\n\n"],
    ["段间空一行，删中间一段", "「报。」沈砚把信收进袖里，「先报火班，再报我。」\n\n"],
    ["段间不空行，删中间一段", "「报。」沈砚把信收进袖里。\n"],
  ])("%s：接缝在那一段的字后面，显示旧版时照画（同改前）", (_name, deleted) => {
    look("old");
    const { marks } = peekOf(deleted, "");
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.map(shown)).toEqual(Array(marks.length).fill(true));
  });

  it("替换时删掉两段之间的换行（两段并成一段）：那两枚在预览中间、后面没跟着字，显示旧版时照画（同改前）", () => {
    look("old");
    const { marks } = peekOf("甲段。\n\n乙段。", "甲段。乙段。");
    expect(marks).toHaveLength(2);
    expect(marks.map(shown)).toEqual([true, true]);
  });

  /*
   * ③ 补（CONTROL 11-19）：段间空一行的章里 AI 插一段，插进去的那一截也是「↵↵这一段的字」（AINOBLANK），加上的换行每一档都真换一行——显示对照、
   * 显示新版下开头那几枚（连同后面那一处换行）不画；显示旧版绿的整截不画（作者 10-15「去掉所有绿项」），同改前。
   */
  const INSERTED = "新写的一段，窗外又起了风。";
  const insertPeek = (after: string) => {
    const { container } = render(<CardPeek view={{ of: "faces", faces: { of: "text", before: "", after } }} />);
    const peek = one(container, "[data-card-peek]");
    return {
      peek,
      marks: Array.from(peek.querySelectorAll('[data-newline="added"]')),
      breaks: Array.from(peek.querySelectorAll("[data-newline-break]")),
    };
  };

  it.each(["compare", "new"] as const)("段间空一行的章插一段，%s：开头那两枚加上的换行连同后面那一处换行都不画，预览从那一段的字摆起", (view) => {
    look(view);
    const { peek, marks, breaks } = insertPeek(`\n\n${INSERTED}`);
    expect(marks).toHaveLength(2);
    expect(breaks).toHaveLength(2);
    expect([...marks, ...breaks].map(shown)).toEqual([false, false, false, false]);
    expect(shown(peek.firstElementChild)).toBe(true);
    // 看得见的那一串（藏起来的那几格不算）就是那一段的字。
    const copy = peek.cloneNode(true) as Element;
    for (const hidden of copy.querySelectorAll("[data-newline-lead]")) hidden.remove();
    expect(copy.textContent).toBe(INSERTED);
  });

  it("段间空一行的章插一段，显示旧版：绿的那一截整个不画（同改前）", () => {
    look("old");
    const { peek } = insertPeek(`\n\n${INSERTED}`);
    expect(shown(peek.firstElementChild)).toBe(false);
  });

  it("插在第一段前面（「这一段的字↵↵」，开头不是换行）：那两枚照画、照换行（同改前）", () => {
    look("compare");
    const { marks, breaks } = insertPeek(`${INSERTED}\n\n`);
    expect(marks).toHaveLength(2);
    expect(breaks).toHaveLength(0);
    expect(marks.map(shown)).toEqual([true, true]);
  });

  it("摊开以后（`CardFaces`）插一段：显示对照下开头那两枚加上的换行照画（逐字对照不能少记号）", () => {
    look("compare");
    const { container } = render(
      <CardFaces view={{ of: "faces", faces: { of: "text", before: "", after: `\n\n${INSERTED}` } }} layoutKey="old-preview-insert-open" />,
    );
    expect(container.querySelector("[data-card-peek]")).toBeNull();
    const marks = Array.from(container.querySelectorAll('[data-newline="added"]'));
    expect(marks).toHaveLength(2);
    expect([...marks, ...container.querySelectorAll("[data-newline-break]")].map(shown).every(Boolean)).toBe(true);
  });

  it("摊开以后（`CardFaces`）不是那两行：显示旧版时删最后一段那两枚照画（逐字对照不能少记号）", () => {
    look("old");
    const { container } = render(
      <CardFaces view={{ of: "faces", faces: { of: "text", before: `\n\n${LAST}`, after: "" } }} layoutKey="old-preview-open" />,
    );
    expect(container.querySelector("[data-card-peek]")).toBeNull();
    const marks = Array.from(container.querySelectorAll('[data-newline="removed"]'));
    expect(marks).toHaveLength(2);
    expect(marks.map(shown)).toEqual([true, true]);
  });
});

/* ==========================================================================
 * 结构类（大纲：删一个节点连子树、新添一个节点），从真会话、真 `VariantA` 进去
 * ========================================================================== */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = (): Session => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  // 右组新开一个对话标签：live 只跟看得见的对话标签（作者 11-16「回到主页就收掉」，`conversationTab.testkit.ts`）。
  openConversationTab();
}

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function pick(entry: ChangeItemView) {
  const target = liveTargetOf(entry, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
}

const addUnderN6 = () =>
  item({
    id: "pa7",
    kind: "plan.node.add",
    target: { line_id: "l1", parent_id: null, after_id: "n6" },
    payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FD1", title: "收网", body: "" },
    base: {},
  });
/** 删「青绫私信」（n3）连同它底下的「南市放火」（n4）。 */
const removeN3 = () =>
  item({
    id: "pr7",
    kind: "plan.node.remove",
    target: { id: "n3" },
    payload: {},
    base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
  });

const tree = () => screen.getByRole("tree", { name: "故事线大纲" });
const row = (id: string) => one(tree(), `[data-outline-row="${id}"]`);
const ghost = (title: string) => one(tree(), `[data-live-ghost="${title}"]`);

describe("diff 三种看法 · 结构类（大纲：删一个节点连子树、新添一个节点）", () => {
  /** 一条新添（先走过，画浅）、一条删除（正看着），两样同时画在大纲上。 */
  const both = () => {
    open();
    pick(addUnderN6());
    pick(removeN3());
    // 夹具得真画出来：要删的那一行罩红、连带的子节点淡红、新添的那一行绿影。
    expect(row("n3").dataset.liveMark).toBe("removed");
    expect(row("n4").className).toContain(DIFF_SIDE.removed);
    expect(ghost("收网")).toBeTruthy();
  };

  it("显示对照：要删的那一行、连带的子节点、新添的那一行绿影都在", () => {
    both();
    look("compare");
    expect([shown(row("n3")), shown(row("n4")), shown(ghost("收网"))]).toEqual([true, true, true]);
    expect(background(row("n3"))).toBe(RED);
    expect(decoration(one(row("n3"), "[data-live-title] .line-through"))).toBe("line-through");
  });

  it("显示新版：要删的那一行和它连带的子节点不画，新添的那一行绿影照画、底色变淡", () => {
    both();
    look("new");
    expect([shown(row("n3")), shown(row("n4")), shown(ghost("收网"))]).toEqual([false, false, true]);
    expect(background(ghost("收网"))).toBe(FAINT_GREEN);
    // 别的节点照旧。
    expect(shown(row("n1"))).toBe(true);
  });

  it("显示旧版：新添的那一行绿影不画；要删的那几行照画、底色变淡、名字不划线", () => {
    both();
    look("old");
    expect([shown(row("n3")), shown(row("n4")), shown(ghost("收网"))]).toEqual([true, true, false]);
    expect(background(row("n3"))).toBe(FAINT_RED);
    expect(decoration(one(row("n3"), "[data-live-title] .line-through"))).toBe("none");
  });
});

/* ==========================================================================
 * 开关本身：胶囊条上那一颗，记住选择，只在 live 里生效
 * ========================================================================== */

describe("diff 三种看法 · 胶囊条上的开关", () => {
  const picker = () => screen.getByRole("button", { name: /^diff 怎么看：/ });

  it("缺省显示对照；点开是三行，字照作者的写；选「显示新版 +」→ 存进偏好、页面根上挂这一档；退出 live 摘掉，再进 live 还是这一档", () => {
    open();
    pick(removeN3());
    expect(picker()).toHaveAccessibleName("diff 怎么看：显示对照");
    expect(picker().textContent).toBe("±");
    expect(document.documentElement.dataset.diffView).toBeUndefined();

    fireEvent.click(picker());
    const menu = screen.getByRole("menu", { name: "diff 怎么看" });
    expect(within(menu).getAllByRole("menuitemradio").map((entry) => [entry.textContent?.slice(1), entry.getAttribute("aria-checked")])).toEqual([
      ["显示对照", "true"],
      ["显示新版 +", "false"],
      ["显示旧版 −", "false"],
    ]);
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /显示新版/ }));
    expect(screen.queryByRole("menu", { name: "diff 怎么看" })).toBeNull();
    expect(getAppearance().diffView).toBe("new");
    expect(document.documentElement.dataset.diffView).toBe("new");
    expect(picker()).toHaveAccessibleName("diff 怎么看：显示新版 +");
    expect(picker().textContent).toBe("+");

    // 退出 live：屏幕回到对照（开关只在 live 那一段上，不在 live 里看不见它）；偏好还是新版。
    act(() => session().liveExit());
    expect(document.documentElement.dataset.diffView).toBeUndefined();
    expect(getAppearance().diffView).toBe("new");
    pick(removeN3());
    expect(document.documentElement.dataset.diffView).toBe("new");
  });

  it("记住选择：存下去的是这一格，刷新（重读偏好）还是上次那一种；读到认不得的值当显示对照", () => {
    setAppearance({ diffView: "old" });
    reloadAppearanceStore();
    expect(getAppearance().diffView).toBe("old");
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ diffView: "both" }));
    reloadAppearanceStore();
    expect(getAppearance().diffView).toBe("compare");
  });

  it("只改怎么看：换一档不碰提议（会话手上那一条落点原样）", () => {
    open();
    pick(removeN3());
    const before = session().liveTarget;
    fireEvent.click(picker());
    fireEvent.click(within(screen.getByRole("menu", { name: "diff 怎么看" })).getByRole("menuitemradio", { name: /显示旧版/ }));
    expect(session().liveTarget).toBe(before);
    expect(row("n3").dataset.liveMark).toBe("removed");
  });
});

describe("diff 三种看法 · 跟着它走的那几处", () => {
  it("落点不落到藏起来的那一侧：显示新版时第一块删字不认，落到加上的那一块", () => {
    const { container } = render(<LiveCharDiff before="潮气浸透一角" after="雨气浸透了半边" oneLine />);
    look("compare");
    expect(firstLiveMark(container)?.dataset.diff).toBe("removed");
    look("new");
    expect(firstLiveMark(container)?.dataset.diff).toBe("added");
    look("old");
    expect(firstLiveMark(container)?.dataset.diff).toBe("removed");
  });

  it("只露一两行的预览：显示旧版时改得碎的那一句留原句（`peekParts` 的 `side`），不是「改后去掉绿字」", () => {
    const paragraphs = diffParagraphs(diffText("巡夜司不查文官私信。这是北衙与南衙心照谁都不宣的界限。", "巡夜司不查文官私信。这是两衙之间谁都不提的那条线。"));
    const text = (side: "after" | "before") => peekParts(paragraphs, side).map((part) => part.text).join("");
    expect(text("after")).toBe("巡夜司不查文官私信。这是两衙之间谁都不提的那条线。");
    expect(text("before")).toBe("巡夜司不查文官私信。这是北衙与南衙心照谁都不宣的界限。");
  });

  it("藏哪几个记号：样式表里那几条和 `diffHiddenSelector` 是同一份说法（落点那一层按后者跳过）", () => {
    for (const { id } of DIFF_VIEWS) {
      const expected = diffHiddenSelector(id);
      const rule = new RegExp(`((?::root\\[data-diff-view="${id}"\\] \\.[a-z-]+,?\\s*)+)\\{\\s*display: none !important;`);
      const found = css.match(rule);
      if (expected === null) {
        expect(found).toBeNull();
        continue;
      }
      const selectors = (found?.[1] ?? "").match(/\.[a-z-]+/g) ?? [];
      expect(selectors.sort()).toEqual(expected.split(", ").sort());
    }
  });
});
