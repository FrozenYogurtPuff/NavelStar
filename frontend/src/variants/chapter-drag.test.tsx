import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { chapterOrderAfterDrop, volumeBuckets } from "../model";
import { SessionProvider, useSession, type Session } from "../session";
import type { Chapter, Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 拖一章换顺序、换卷（作者 2026-09-30：「在侧边栏cursor移动到章节左侧的 · 附近时会变成可移动光标，此时按住章节拖动可以更换顺序
 * （有虚影+插入线提示位置），松手后插入；也可以拖动到其它卷中」）。
 *
 * 两半：落点换成那一组的新顺序（`chapterOrderAfterDrop`，纯函数）；树上真按下、拖、松手（`chapterDrag.ts` + `StructureTree`）。
 *
 * **jsdom 没有排版**，落点又是按坐标量的，所以第二半把树上那几样（每一组、抬头、章块、章那一行、「＋ 添加章」）照 DOM 先后桩成
 * 一格 30px 高、两组之间空 20px 的一列（`installLayout`），「拖到第 N 行的下半截」才说得出来。真浏览器里真鼠标拖一遍在
 * `e2e/chapter-drag.spec.ts`。
 */

// ---------------------------------------------------------------------------
// 落点 → 那一组的新顺序
// ---------------------------------------------------------------------------

describe("chapterOrderAfterDrop", () => {
  const chapters = work.chapters;
  it("同一卷往下挪：排在某一章前面、排到末尾", () => {
    expect(chapterOrderAfterDrop(chapters, "c3", "v1", "c6")).toEqual(["c1", "c2", "c4", "c5", "c3", "c6"]);
    expect(chapterOrderAfterDrop(chapters, "c3", "v1", null)).toEqual(["c1", "c2", "c4", "c5", "c6", "c3"]);
  });

  it("同一卷往上挪", () => {
    expect(chapterOrderAfterDrop(chapters, "c5", "v1", "c2")).toEqual(["c1", "c5", "c2", "c3", "c4", "c6"]);
    expect(chapterOrderAfterDrop(chapters, "c6", "v1", "c1")).toEqual(["c6", "c1", "c2", "c3", "c4", "c5"]);
  });

  it("挪进别的卷：中间、末尾；交回的是目标那一组的整组", () => {
    expect(chapterOrderAfterDrop(chapters, "c3", "v2", "c8")).toEqual(["c7", "c3", "c8"]);
    expect(chapterOrderAfterDrop(chapters, "c3", "v2", null)).toEqual(["c7", "c8", "c3"]);
  });

  it("挪进、挪出「未分卷」", () => {
    expect(chapterOrderAfterDrop(chapters, "c3", null, null)).toEqual(["c3"]);
    const loose: Chapter[] = chapters.map((chapter) =>
      chapter.volumeId === "v2" ? { ...chapter, volumeId: null } : chapter,
    );
    expect(chapterOrderAfterDrop(loose, "c3", null, "c7")).toEqual(["c3", "c7", "c8"]);
    expect(chapterOrderAfterDrop(loose, "c8", "v1", "c1")).toEqual(["c8", "c1", "c2", "c3", "c4", "c5", "c6"]);
  });

  it("落回原处一笔不写：排在自己前面、排在紧跟它那一章前面、本来就在末尾又落到末尾", () => {
    expect(chapterOrderAfterDrop(chapters, "c3", "v1", "c3")).toBeNull();
    expect(chapterOrderAfterDrop(chapters, "c3", "v1", "c4")).toBeNull();
    expect(chapterOrderAfterDrop(chapters, "c6", "v1", null)).toBeNull();
  });

  it("落点那一章已经不在那一组里、拖的那一章不在了：不挪", () => {
    expect(chapterOrderAfterDrop(chapters, "c3", "v2", "c1")).toBeNull();
    expect(chapterOrderAfterDrop(chapters, "gone", "v1", null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 树上真拖
// ---------------------------------------------------------------------------

type Call = { url: string; method: string; body: unknown };

function stubServer(): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (method === "GET") {
        if (url.includes("/existence-impact")) {
          return new Response(JSON.stringify({ snapshotsOutsideRange: 0 }), { status: 200 });
        }
        throw new Error(`chapter-drag.test: 没有预料到的读请求 ${method} ${url}。`);
      }
      revision += 1;
      return new Response(JSON.stringify({ revision }), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

let live: Session | null = null;
function Probe() {
  live = useSession();
  return null;
}
const session = () => {
  if (live === null) throw new Error("会话还没挂上");
  return live;
};

const ROW = 30;
const GAP = 20;
const TREE_TOP = 100;
const box = (top: number, height: number, left = 0, width = 232) =>
  ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

const heldBox = Element.prototype.getBoundingClientRect;
/** 树上那几样照 DOM 先后排成一列：每一格 30px，两组之间空 20px，树从 y=100 起、宽 232。别的元素一律是 0。 */
function installLayout() {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const tree = document.querySelector("[data-tree-group]")?.parentElement;
    if (tree == null) return box(0, 0, 0, 0);
    if (this === tree) return box(TREE_TOP, 700);
    let y = TREE_TOP;
    for (const group of tree.querySelectorAll("[data-tree-group]")) {
      const top = y;
      for (const part of group.children) {
        if (!part.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]")) continue;
        if (this === part || this === part.querySelector("[data-chapter-row]")) return box(y, ROW);
        y += ROW;
      }
      if (this === group) return box(top, y - top);
      y += GAP;
    }
    return box(0, 0, 0, 0);
  };
}

/** 屏幕上第几格（从 0 数，跨组照数，含抬头和「＋ 添加章」）那一格的纵坐标：`part` 0 是上沿、1 是下沿。 */
function slotY(slot: number, part: number) {
  const tree = document.querySelector("[data-tree-group]")!.parentElement!;
  let y = TREE_TOP;
  let at = 0;
  for (const group of tree.querySelectorAll("[data-tree-group]")) {
    for (const piece of group.children) {
      if (!piece.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]")) continue;
      if (at === slot) return y + part * ROW;
      y += ROW;
      at += 1;
    }
    y += GAP;
  }
  throw new Error(`没有第 ${slot} 格`);
}

/** 那一章在屏幕上是第几格。 */
function slotOf(chapterId: string) {
  const tree = document.querySelector("[data-tree-group]")!.parentElement!;
  const pieces = [...tree.querySelectorAll("[data-tree-group] > *")].filter((piece) =>
    piece.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]"),
  );
  return pieces.findIndex((piece) => piece.getAttribute("data-chapter-block") === chapterId);
}
function headSlot(volumeTitle: string) {
  const tree = document.querySelector("[data-tree-group]")!.parentElement!;
  const pieces = [...tree.querySelectorAll("[data-tree-group] > *")].filter((piece) =>
    piece.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]"),
  );
  return pieces.findIndex((piece) => piece.matches("[data-tree-head]") && (piece.textContent ?? "").includes(volumeTitle));
}

/** 那一组末尾「＋ 添加章」那一行是第几格。 */
function tailSlot(volumeTitle: string) {
  const tree = document.querySelector("[data-tree-group]")!.parentElement!;
  const pieces = [...tree.querySelectorAll("[data-tree-group] > *")].filter((piece) =>
    piece.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]"),
  );
  return pieces.findIndex(
    (piece) => piece.matches("[data-tree-tail]") && piece.closest("[data-tree-group]")?.getAttribute("data-tree-group") === volumeTitle,
  );
}

const handleOf = (chapterId: string) =>
  document.querySelector<HTMLElement>(`[data-chapter-block="${chapterId}"] [data-drag-handle]`)!;
const mainButtonOf = (chapterId: string) =>
  document.querySelector<HTMLElement>(`[data-chapter-block="${chapterId}"] button`)!;

/** 按下那一章的「·」，交回那个事件（要读它的 `defaultPrevented`）。 */
function press(chapterId: string) {
  const handle = handleOf(chapterId);
  const y = slotY(slotOf(chapterId), 0) + ROW / 2;
  const event = createEvent.pointerDown(handle, { pointerId: 7, button: 0, clientX: 14, clientY: y });
  fireEvent(handle, event);
  return { event, y };
}
const moveTo = (x: number, y: number) => fireEvent.pointerMove(window, { pointerId: 7, clientX: x, clientY: y });
const release = (x: number, y: number) => fireEvent.pointerUp(window, { pointerId: 7, clientX: x, clientY: y });

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  installLayout();
}

const locations = (calls: Call[]) =>
  calls.filter((call) => call.method === "PUT" && call.url.includes("/location")).map((call) => [call.url, call.body]);
const dot = () => screen.getByTestId("save-status").textContent ?? "";
const settled = () => waitFor(() => expect(dot()).not.toContain("保存中"));
/** 树上每一组底下的章，照屏幕先后。 */
const groups = () =>
  volumeBuckets(session().planWork).map((bucket) => [bucket.title, bucket.chapters.map((chapter) => chapter.id)]);

afterEach(() => {
  Element.prototype.getBoundingClientRect = heldBox;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  live = null;
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
});

describe("创作 · 拖一章", () => {
  it("抓手只是「·」那一小块：它带抓手光标，章名那一大片不带", () => {
    stubServer();
    openWrite();
    const handle = handleOf("c3");
    expect(handle.textContent).toBe("·");
    expect(handle.className).toContain("cursor-grab");
    expect(mainButtonOf("c3").className).not.toContain("cursor-grab");
    expect(mainButtonOf("c3").contains(handle)).toBe(true);
  });

  it("按在章名那一大片上拖：拖不起来——抓手只有「·」那一小块（作者：「· 附近」，调度端：「别整行都是」）", async () => {
    const calls = stubServer();
    openWrite();
    const name = within(mainButtonOf("c3")).getByText("青绫纸");
    const y = slotY(slotOf("c3"), 0) + ROW / 2;
    const down = createEvent.pointerDown(name, { pointerId: 7, button: 0, clientX: 80, clientY: y });
    fireEvent(name, down);
    expect(down.defaultPrevented).toBe(false);
    moveTo(80, slotY(slotOf("c6"), 0) + 5);
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    release(80, slotY(slotOf("c6"), 0) + 5);
    await settled();
    expect(locations(calls)).toEqual([]);
  });

  it("同一卷里往下拖：路上有虚影、跟手的那一行、插入线；松手插进去，号跟着变，发的是那一组整组的新顺序", async () => {
    const calls = stubServer();
    openWrite();
    const { event, y } = press("c3");
    // 按下就拦：不从这里起划选，也不把焦点从正文挪走。
    expect(event.defaultPrevented).toBe(true);
    // 没挪出门槛：还不算拖。
    moveTo(15, y + 2);
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();

    // 拖到「对质」（c6）那一格的上半截：排在它前面。
    const target = slotY(slotOf("c6"), 0) + 5;
    moveTo(60, target);
    const ghost = document.querySelector<HTMLElement>("[data-drag-ghost]");
    expect(ghost).not.toBeNull();
    expect(ghost!.textContent).toContain("青绫纸");
    expect(ghost!.style.transform).toBe(`translate(${60 + 14}px, ${target - 14}px)`);
    expect(document.querySelector(`[data-chapter-block="c3"]`)!.className).toContain("opacity-40");
    const line = document.querySelector<HTMLElement>("[data-drop-line]");
    expect(line).not.toBeNull();
    expect(line!.style.top).toBe(`${slotY(slotOf("c6"), 0) - TREE_TOP - 1}px`);
    expect(document.body.style.userSelect).toBe("none");

    release(60, target);
    // 松手带出来的那一下 click 落在那颗按钮上：不是「点了这一章」。
    fireEvent.click(mainButtonOf("c3"));
    await settled();

    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    expect(document.body.style.userSelect).toBe("");
    expect(session().chapterId).not.toBe("c3");
    expect(locations(calls)).toEqual([
      ["/api/chapters/c3/location", { volumeId: "v1", orderedSiblingIds: ["c1", "c2", "c4", "c5", "c3", "c6"] }],
    ]);
    expect(groups()).toEqual([
      ["卷一 · 青绫", ["c1", "c2", "c4", "c5", "c3", "c6"]],
      ["卷二 · 未名", ["c7", "c8"]],
    ]);
    // 号跟着位置走：青绫纸现在是第 5 章。
    expect(within(mainButtonOf("c3")).getByText("5")).toBeInTheDocument();
    // 节拍挂在章底下，跟着章走：三拍一拍不少、还是它的。
    expect(session().planWork.chapters.find((one) => one.id === "c3")!.beats.map((beat) => beat.id)).toEqual([
      "b4",
      "b5",
      "b6",
    ]);
  });

  it("拖到别的卷那一行上：放进那一卷末尾，那一行亮一下", async () => {
    const calls = stubServer();
    openWrite();
    const { y } = press("c1");
    moveTo(20, y + 10);
    const head = slotY(headSlot("卷二 · 未名"), 0) + 10;
    moveTo(60, head);
    const headButton = screen.getByRole("button", { name: /^卷二 · 未名/ });
    expect(headButton.className).toContain("bg-(color:--c-f3e6d2)");
    release(60, head);
    await settled();

    expect(locations(calls)).toEqual([
      ["/api/chapters/c1/location", { volumeId: "v2", orderedSiblingIds: ["c7", "c8", "c1"] }],
    ]);
    expect(groups()).toEqual([
      ["卷一 · 青绫", ["c2", "c3", "c4", "c5", "c6"]],
      ["卷二 · 未名", ["c7", "c8", "c1"]],
    ]);
    expect(within(mainButtonOf("c1")).getByText("8")).toBeInTheDocument();
    expect(headButton.className).not.toContain("bg-(color:--c-f3e6d2)");
  });

  it("拖到别的卷两章之间、拖到一卷末尾「＋ 添加章」那一行上", async () => {
    const calls = stubServer();
    openWrite();
    let { y } = press("c2");
    moveTo(20, y + 10);
    moveTo(60, slotY(slotOf("c8"), 0) + 3);
    release(60, slotY(slotOf("c8"), 0) + 3);
    await settled();
    ({ y } = press("c4"));
    moveTo(20, y + 10);
    // 卷一末尾「＋ 添加章」那一行。
    const tail = slotY(tailSlot("v1"), 0) + 10;
    moveTo(60, tail);
    release(60, tail);
    await settled();

    expect(locations(calls)).toEqual([
      ["/api/chapters/c2/location", { volumeId: "v2", orderedSiblingIds: ["c7", "c2", "c8"] }],
      ["/api/chapters/c4/location", { volumeId: "v1", orderedSiblingIds: ["c1", "c3", "c5", "c6", "c4"] }],
    ]);
  });

  it("Esc：放弃这一次，一笔不写，树原样，Esc 不往下传", async () => {
    const calls = stubServer();
    openWrite();
    const { y } = press("c3");
    moveTo(60, slotY(slotOf("c6"), 1) - 3);
    expect(document.querySelector("[data-drop-line]")).not.toBeNull();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    fireEvent.keyDown(window, { key: "Escape" });
    document.removeEventListener("keydown", heard);
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    release(60, y);
    await settled();
    expect(heard).not.toHaveBeenCalled();
    expect(locations(calls)).toEqual([]);
    expect(groups()[0]).toEqual(["卷一 · 青绫", ["c1", "c2", "c3", "c4", "c5", "c6"]]);
    expect(document.body.style.cursor).toBe("");
  });

  it("拖出这棵树再松手：不挪；落回原处：一笔不写", async () => {
    const calls = stubServer();
    openWrite();
    let { y } = press("c3");
    moveTo(60, slotY(slotOf("c5"), 0) + 3);
    moveTo(600, slotY(slotOf("c5"), 0) + 3);
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    release(600, slotY(slotOf("c5"), 0) + 3);
    ({ y } = press("c3"));
    moveTo(60, y - 10);
    moveTo(60, slotY(slotOf("c4"), 0) + 3);
    release(60, slotY(slotOf("c4"), 0) + 3);
    await settled();
    expect(locations(calls)).toEqual([]);
  });

  it("没挪出门槛就松手：还是那颗按钮原来那一下（切到这一章），一笔不写", async () => {
    const calls = stubServer();
    openWrite();
    const { y } = press("c5");
    release(14, y);
    fireEvent.click(mainButtonOf("c5"));
    await settled();
    expect(session().chapterId).toBe("c5");
    expect(locations(calls)).toEqual([]);
  });

  it("拖着停在一卷折起来的抬头上，停一会儿那一卷自己展开", () => {
    vi.useFakeTimers();
    stubServer();
    openWrite();
    const fold = screen.getByRole("button", { name: /^卷二 · 未名/ });
    fireEvent.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "false");
    const { y } = press("c3");
    moveTo(20, y + 10);
    moveTo(60, slotY(headSlot("卷二 · 未名"), 0) + 10);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(window, { key: "Escape" });
  });
});

// ---------------------------------------------------------------------------
// 拖章时临时露出来的「未分卷」落点（CONTROL 09-30）
// ---------------------------------------------------------------------------

describe("创作 · 拖一章进「未分卷」", () => {
  const zone = () => document.querySelector<HTMLElement>("[data-loose-drop]");
  const zoneRow = () => zone()?.querySelector<HTMLElement>("[data-tree-head]") ?? null;
  /** 那一格在屏幕上是第几格（它在树的最后）。 */
  const zoneSlot = () => {
    const tree = document.querySelector("[data-tree-group]")!.parentElement!;
    const pieces = [...tree.querySelectorAll("[data-tree-group] > *")].filter((piece) =>
      piece.matches("[data-tree-head], [data-chapter-block], [data-tree-tail]"),
    );
    return pieces.findIndex((piece) => piece.closest("[data-loose-drop]") !== null);
  };

  it("书里的章全在卷里：不拖时没有那一格；拖起来树的最下面露出来（虚线框、那句话），指上去亮、不画插入线；松手这一章进未分卷——发 `volumeId: null`、号变成最后一章，侧栏多出「未分卷」那一组", async () => {
    const calls = stubServer();
    openWrite();
    // 前提：这本书没有「未分卷」那一组。
    expect(volumeBuckets(session().planWork).some((bucket) => bucket.volume === null)).toBe(false);
    expect(zone()).toBeNull();

    const { y } = press("c3");
    // 按下了、还没挪出门槛：还不算拖，那一格不出。
    moveTo(15, y + 2);
    expect(zone()).toBeNull();
    moveTo(20, y + 10);
    expect(zone()).not.toBeNull();
    expect(zoneRow()!.textContent).toBe("拖到这里：移出卷，放进未分卷");
    expect(zoneRow()!.className).toContain("border-dashed");
    // 它在树的最下面：最后一格，在卷二末尾「＋ 添加章」那一行后面。
    expect(zoneSlot()).toBe(tailSlot("v2") + 1);
    expect(zoneRow()).not.toHaveAttribute("data-lit");

    // 指上去：亮，插入线不画。
    const at = slotY(zoneSlot(), 0) + 10;
    moveTo(60, at);
    expect(zoneRow()).toHaveAttribute("data-lit");
    expect(zoneRow()!.className).toContain("bg-(color:--c-f3e6d2)");
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    // 挪开：不亮了，插入线回来。
    moveTo(60, slotY(slotOf("c6"), 0) + 5);
    expect(zoneRow()).not.toHaveAttribute("data-lit");
    expect(document.querySelector("[data-drop-line]")).not.toBeNull();

    moveTo(60, at);
    release(60, at);
    await settled();

    expect(locations(calls)).toEqual([["/api/chapters/c3/location", { volumeId: null, orderedSiblingIds: ["c3"] }]]);
    expect(groups()).toEqual([
      ["卷一 · 青绫", ["c1", "c2", "c4", "c5", "c6"]],
      ["卷二 · 未名", ["c7", "c8"]],
      ["未分卷", ["c3"]],
    ]);
    // 未分卷总在最后：青绫纸现在是第 8 章。
    expect(within(mainButtonOf("c3")).getByText("8")).toBeInTheDocument();
    // 拖完那一格收掉；「未分卷」那一组是真的那一组（不是那一格）。
    expect(zone()).toBeNull();
    const real = document.querySelector<HTMLElement>('[data-tree-group="未分卷"]');
    expect(real).not.toBeNull();
    expect(real!.querySelector('[data-chapter-block="c3"]')).not.toBeNull();
  });

  it("Esc 放弃、拖出树松手：那一格跟着收掉，一笔不写", async () => {
    const calls = stubServer();
    openWrite();
    let { y } = press("c1");
    moveTo(20, y + 10);
    moveTo(60, slotY(zoneSlot(), 0) + 10);
    expect(zoneRow()).toHaveAttribute("data-lit");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(zone()).toBeNull();
    release(60, y);
    ({ y } = press("c1"));
    moveTo(20, y + 10);
    expect(zone()).not.toBeNull();
    moveTo(600, y + 10);
    release(600, y + 10);
    expect(zone()).toBeNull();
    await settled();
    expect(locations(calls)).toEqual([]);
  });

  it("书里本来有「未分卷」那一组：拖起来不另画一格，照旧落在那一组里（排在它末尾）", async () => {
    const calls = stubServer();
    const loose: Work = {
      ...work,
      chapters: work.chapters.map((chapter) => (chapter.volumeId === "v2" ? { ...chapter, volumeId: null } : chapter)),
    };
    openWrite(loose);
    const before = document.querySelectorAll("[data-tree-group]").length;
    const { y } = press("c3");
    moveTo(20, y + 10);
    expect(zone()).toBeNull();
    expect(document.querySelectorAll("[data-tree-group]")).toHaveLength(before);
    const head = slotY(headSlot("未分卷"), 0) + 10;
    moveTo(60, head);
    release(60, head);
    await settled();
    expect(locations(calls)).toEqual([["/api/chapters/c3/location", { volumeId: null, orderedSiblingIds: ["c7", "c8", "c3"] }]]);
    expect(groups().at(-1)).toEqual(["未分卷", ["c7", "c8", "c3"]]);
  });
});
