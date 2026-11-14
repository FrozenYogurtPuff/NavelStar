import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAppearance, reloadAppearanceStore } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import {
  COLLAB_SPLIT_MIN_BOTTOM,
  COLLAB_SPLIT_MIN_TOP,
  COLLAB_SPLIT_MIN_TOP_WITH_LIVE,
} from "./ResizeHandle";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/**
 * 协作那一格上下两半之间的分割线可以上下拖（作者 2026-09-26：「这个上半部分和下半部分的栏之间的分割线，也变成可以上下拖拽调整
 * 高度的」）。上半是上下文卡 + live mode 面板，下半是对话。
 *
 * 挂的是真组合（`VariantA` 里三页共用的那一格协作），网络换成最小的桩。jsdom 不排版：这一片和上半那一格的尺寸由每条测试自己给
 * （`layout`），拖出来的上限读的是那一格的行内样式和存下的那一份程序设置。
 */

/**
 * 这条对话里有没有一条待处理的提议。作者 11-14（单子 order-collab-layout-abcf · B） 起「提议列表」那张卡只在有待处理（或在预览里）时才画，要它在上半里的那几条把这一位打开
 * （~~live mode 一直开着，那张卡一直在~~）。每条测试开头复位。
 */
let withPending = false;

const PENDING_CHAPTER = work.chapters.find((item) => item.id === "c3")!.text;
const PENDING_ITEM: ChangeItemView = {
  id: "p1",
  versionRootId: "p1",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", anchor: "被潮气浸透一角" },
  payload: { text: "被雨气浸透了半边" },
  rationale: "",
  base: { exists: true, chapter_id: "c3", text: PENDING_CHAPTER },
  variantGroup: "g-p1",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending",
};
const PENDING_SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
];

beforeEach(() => {
  withPending = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(withPending ? storedThreadWithProposals(["p1"]) : { rounds: [] });
      if (url.includes("/agent/chat") && raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (withPending && url.includes("/items")) return json([PENDING_ITEM]);
      if (url.includes("/change-sets")) return json(withPending ? PENDING_SETS : []);
      return json({ revision: 1 });
    }),
  );
});

afterEach(() => {
  restoreScrollProbe();
});

/**
 * 开书、到第 3 章、进正在说的那一条。`context`：顺手摊开「上下文」那张卡（作者 11-14（单子 order-collab-layout-abcf · B） 起默认收着；上半那一格要有东西才画，分割线才在）。
 */
function open({ context = true }: { context?: boolean } = {}) {
  const view = render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  if (context) fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
  return view;
}

/** 上半那一格（上下文卡 + live mode 面板）。 */
const dock = () => {
  const found = document.querySelector<HTMLElement>("[data-context-dock]");
  if (found === null) throw new Error("上半那一格不在");
  return found;
};
/** 正在说的那一条整片：比例按它的高度算。 */
const pane = () => {
  const found = dock().closest<HTMLElement>('[data-collab-view="live"]');
  if (found === null) throw new Error("正在说的那一条不在");
  return found;
};
const handle = () => screen.getByRole("separator", { name: "调整上下文与对话的分界" });

const VIEW_HEIGHT = 800;
/** 抬头（「‹ 历史 · 章名 · ＋ 新对话」）那一行，上半从它底下起。 */
const HEADER = 50;

/** 给这一片和上半那一格尺寸：整片 800 高、上半从 50 起、此刻 `height` 高。 */
function layout(height: number) {
  const rect = (top: number, h: number) =>
    ({ top, bottom: top + h, left: 0, right: 316, width: 316, height: h, x: 0, y: top }) as DOMRect;
  pane().getBoundingClientRect = () => rect(100, VIEW_HEIGHT);
  dock().getBoundingClientRect = () => rect(100 + HEADER, height);
}

function drag(by: number, from = 400) {
  fireEvent.pointerDown(handle(), { button: 0, clientY: from, pointerId: 1 });
  fireEvent.pointerMove(handle(), { clientY: from + by, pointerId: 1 });
}
const release = () => fireEvent.pointerUp(handle(), { pointerId: 1 });

/** 上半那一格行内 `max-height` 里那个百分比（`max(52px, min(37.5%, …))` 里的 37.5）。没拖过是 `null`。 */
const percent = () => {
  const matched = /min\(([\d.]+)%/.exec(dock().style.maxHeight);
  return matched === null ? null : Number(matched[1]);
};

describe("协作那一格 · 上下两半的分割线", () => {
  it("没拖过：默认最多一半（`max-h-[50%]`），分割线上是一条能拖的把手", () => {
    open();
    expect(dock().className).toContain("max-h-[50%]");
    expect(dock().style.maxHeight).toBe("");
    expect(handle()).toHaveAttribute("aria-orientation", "horizontal");
    expect(handle().className).toContain("cursor-row-resize");
    expect(getAppearance().collabSplit).toBeNull();
  });

  it("往下拖上半变高、往上拖变矮：上限跟着手走（按这一格的比例存），对话那一片就是剩下的", () => {
    open();
    layout(200);
    drag(100);
    // 200 + 100 = 300，整片 800：37.5%。
    expect(getAppearance().collabSplit).toBe(0.375);
    expect(percent()).toBe(37.5);
    expect(dock().className).not.toContain("max-h-[50%]");
    expect(dock().dataset.collabSplit).toBe("0.375");
    // 同一下里再往上：200 - 50 = 150 → 18.75%。
    fireEvent.pointerMove(handle(), { clientY: 350, pointerId: 1 });
    expect(getAppearance().collabSplit).toBe(0.1875);
    expect(percent()).toBe(18.75);
    release();
    // 松手之后再动鼠标，不算拖。
    fireEvent.pointerMove(handle(), { clientY: 700, pointerId: 1 });
    expect(getAppearance().collabSplit).toBe(0.1875);
  });

  /*
    上半的下限要保证两张卡的抬头露着。live mode 面板 2026-09-26 起排在最上面（作者：「右侧上栏中 live mode 放在上面，上下文 放在
    下面」），所以面板在时下限量的是上下文卡抬头那一行的下沿（量不到时两张都收着的那个数，95px）；面板不在时上下文卡那一行，52px。
  */
  it("拖过两头停住：live mode 面板在、上下文卡摊开着时上半不矮于两行抬头（量不到时 95px），对话不矮于一张卡（220px）；卡收着时只露面板那一行（52px）", async () => {
    withPending = true;
    open({ context: false });
    await screen.findByRole("region", { name: "提议列表" });
    // 卡收着（作者 11-14（单子 order-collab-layout-abcf · B）：默认收成输入框上面那一排标签）：上半只有面板那一张，露它那一行抬头就够。
    layout(200);
    drag(-1000);
    expect(getAppearance().collabSplit).toBe(Math.round((COLLAB_SPLIT_MIN_TOP / VIEW_HEIGHT) * 10000) / 10000);
    release();
    fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
    layout(200);
    drag(1000);
    // 800 - 抬头 50 - 对话至少 220 = 530。
    expect(getAppearance().collabSplit).toBe((VIEW_HEIGHT - HEADER - COLLAB_SPLIT_MIN_BOTTOM) / VIEW_HEIGHT);
    release();
    drag(-1000);
    // 比例存四位小数：95 / 800 = 0.11875 存成 0.1188。
    expect(getAppearance().collabSplit).toBe(Math.round((COLLAB_SPLIT_MIN_TOP_WITH_LIVE / VIEW_HEIGHT) * 10000) / 10000);
    release();
    // 窗口之后变矮时的兜底也在样式里：上半不矮于 52px、不高于「整片减去抬头和一张卡」。
    expect(dock().style.maxHeight).toMatch(/^max\(52px, min\([\d.]+%, (calc\()?100% - 270px\)?\)\)$/);
  });

  it("live mode 面板在：下限跟着上下文卡抬头那一行走（面板摊开着，那一行排得低，下限就高）", async () => {
    withPending = true;
    // 上下文卡作者 11-14（单子 order-collab-layout-abcf · B） 起默认收着：`open` 摊开它，两张卡的抬头都在上半里。
    open();
    await screen.findByRole("region", { name: "提议列表" });
    layout(300);
    // 上半那一格顶在 150；上下文卡抬头那一行的下沿在 150 + 140（面板摊开着排在它上面）。
    const head = dock().querySelector<HTMLElement>("[data-next-round] > [data-next-round-head]");
    if (head === null) throw new Error("上下文卡的抬头不在");
    head.getBoundingClientRect = () => ({ top: 256, bottom: 290, left: 0, right: 316, width: 316, height: 34, x: 0, y: 256 }) as DOMRect;
    drag(-1000);
    expect(getAppearance().collabSplit).toBe((140 + 4) / VIEW_HEIGHT);
    release();
  });

  /*
    ~~「live mode 在设置里关着（面板不画）：上半只要上下文卡那一行抬头露着，52px」~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，
    live mode永远不可禁用」。「提议列表」那张卡一直在，这一种摆法走不到了（`ResizeHandle.tsx` 里「没有那张卡」那一支只剩协作那一格还没挂上的时候）。
  */

  it("键盘：↓ 长 16px、Shift+↓ 长 64px，↑ 反之", () => {
    open();
    layout(200);
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    expect(getAppearance().collabSplit).toBe(216 / VIEW_HEIGHT);
    fireEvent.keyDown(handle(), { key: "ArrowUp", shiftKey: true });
    expect(getAppearance().collabSplit).toBe(136 / VIEW_HEIGHT);
  });

  it("拖过的高度存进程序设置：重开（从存下的那一份重读、重挂）还是那样；换到另外两页，同一格同一个高度", () => {
    const first = open();
    layout(200);
    drag(100);
    release();
    expect(getAppearance().collabSplit).toBe(0.375);
    first.unmount();

    // 刷新：内存里那一份忘掉，从 localStorage 重读。
    act(() => reloadAppearanceStore());
    open();
    expect(getAppearance().collabSplit).toBe(0.375);
    expect(percent()).toBe(37.5);

    for (const page of ["故事计划", "世界观"]) {
      fireEvent.click(railButton(railLabel(page)));
      expect(percent()).toBe(37.5);
    }
  });

  it("双击分割线：回到默认（最多一半），存下的那一份也回到默认", () => {
    open();
    layout(200);
    drag(100);
    release();
    expect(percent()).toBe(37.5);

    fireEvent.doubleClick(handle());
    expect(getAppearance().collabSplit).toBeNull();
    expect(dock().className).toContain("max-h-[50%]");
    expect(dock().style.maxHeight).toBe("");
    act(() => reloadAppearanceStore());
    expect(getAppearance().collabSplit).toBeNull();
  });
});
