import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { useState } from "react";
import type { VersionDrawing } from "../types";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";
import { RerollLine, VersionThreadContext, type VersionDeckState, type VersionThread } from "./VersionDeck";
import type { Round } from "./rounds";
import type { VersionVoice } from "./versionFamilies";
import * as cards from "./cardDecisions";
import * as lines from "./ChangeLine";

// 「应用本版」走的就是卡上原来那一路（单子判据：模块探针）：包住真的 `decideCard`，问卡组那一页按下去调没调它、带的是不是这一版。
vi.mock("./cardDecisions", async (importOriginal) => {
  const real = await importOriginal<typeof import("./cardDecisions")>();
  return { ...real, decideCard: vi.fn(real.decideCard) };
});
// 继续抽卡折成的那一行和换档、换模型那一行是同一份画法（单子 fix1 第 4 条「共用那一份」）：包住真的 `ChangeLine`，问那一行是不是它画的。
vi.mock("./ChangeLine", async (importOriginal) => {
  const real = await importOriginal<typeof import("./ChangeLine")>();
  return { ...real, ChangeLine: vi.fn(real.ChangeLine) };
});

/**
 * 「继续抽卡」（~~「在此基础上继续修改」「重新抽卡」~~，作者 2026-10-11 改名、文本可选；10-28 改叫继续抽卡）与一家几版的版本卡组（作者 10-28：「新版本与
 * 旧版本是并行的，而不是替代关系，改名叫版本1、版本2」「新版本直接显示在提议卡片的右侧，呈横向<>切换风格」；单子 order-fe-reroll-version-deck）。
 * ~~两版并排、各加一行互指（L7，作者 2026-09-17）~~。
 *
 * ## 这里为什么挂两份面板
 *
 * 屏幕上那两张卡在生产里**就是两份面板**：每一次 `propose_*` 底下一张卡，各挂一个
 * `ChangeListPanel onlyItemId=…`（`VariantAWrite` 的 `renderProposedItem`）。挂一份
 * 整清单去数两行，问的是另一个组件的另一条路——而「旧卡有没有被新一版顶掉」恰恰只在
 * 这条路上才答得出来。
 */

type Sent = { url: string; method: string };

const CHAPTER = "开头。旧那一句。结尾。";

function stub(items: ChangeItemView[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push({ url, method: init?.method ?? "GET" });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      const setIds = [...new Set(["s1", "s2", ...items.map((one) => one.setId)])];
      const sets: ChangeSetView[] = setIds.map((id, idx) => ({
        id,
        threadId: "t1",
        roundId: `r${idx + 1}`,
        createdAt: `2026-09-18T00:0${idx}:00Z`,
        status: "pending",
      }));
      if (url.includes("/items")) {
        const match = /\/change-sets\/([^/]+)\/items/.exec(url);
        const setId = match?.[1];
        return json(items.filter((one) => (setId ? one.setId === setId : url.includes(one.setId))));
      }
      if (url.includes("/change-sets")) return json(sets);
      return json({});
    }),
  );
  return sent;
}

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "v1",
    versionRootId: "v1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "旧那一句" },
    payload: { text: "第 1 版的改法" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: CHAPTER },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 第 1 版，和照着它改出来的第 2 版（后端把 `derivedFromItemId` 记在新那一条上，第几版那两格是 be 514bda6 起给的）。 */
function twoVersions(): ChangeItemView[] {
  return [
    item(),
    item({
      id: "v2",
      versionRootId: "v1",
      versionNumber: 2,
      setId: "s2",
      variantIndex: 2,
      payload: { text: "第 2 版的改法" },
      derivedFromItemId: "v1",
    }),
  ];
}

const WORK: WorkText = {
  chapters: { c1: CHAPTER },
  nodeBodies: {},
  cardTextAt: () => undefined,
  timePoint: () => undefined,
  cardExistence: () => undefined,
  planNode: () => undefined,
  relation: () => undefined,
  storyLine: () => undefined,
  concept: () => undefined,
  chapter: () => undefined,
  beat: () => undefined,
  material: () => undefined,
  writingRule: () => undefined,
  volume: () => undefined,
  manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
};

const NO_UNDO_WORK: UndoWork = {
  chapterTexts: {},
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [],
  materials: [],
  writingRules: [],
};

const NO_TIME: ChangeListPanelProps["timePoint"] = {
  now: null,
  cardOverrides: {},
  titleOf: () => null,
};

const NO_PREVIEW: ChangePreview = { itemId: null, toggle: () => {}, clear: () => {} };

type Seen = {
  refined: { itemId: string; text: string }[];
  revealed: string[];
};

/**
 * 挂 `onlyItemId` 里列出的每一条各一份面板——生产里那几张卡就是这么长出来的。
 *
 * `onRefine` / `onRevealItem` 不传就是「上层没接这条路」，那一档也要问得出来，所以两个
 * 都给得了 `null`。
 */
function mount(
  items: ChangeItemView[],
  onlyItemIds: string[],
  options: { refine?: boolean; reveal?: boolean } = {},
) {
  const seen: Seen = { refined: [], revealed: [] };
  stub(items);
  const one = (onlyItemId: string) => (
    <div key={onlyItemId} data-card={onlyItemId}>
      <ChangeListPanel
        threadId="t1"
        onlyItemId={onlyItemId}
        work={WORK}
        undoWork={NO_UNDO_WORK}
        timePoint={NO_TIME}
        onRefine={
          options.refine === false
            ? undefined
            : (itemId, text) => seen.refined.push({ itemId, text })
        }
        onRevealItem={
          options.reveal === false ? undefined : (itemId) => seen.revealed.push(itemId)
        }
        preview={NO_PREVIEW}
        activity={0}
      />
    </div>
  );
  const view = render(<>{onlyItemIds.map(one)}</>);
  return { ...view, seen };
}

/** 那一张卡这一片。两张卡的字长得很像，别让断言落到另一张上去。 */
function card(itemId: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-card="${itemId}"]`)!;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("提议卡 · 继续抽卡（~~在此基础上继续修改~~，作者 2026-10-11）", () => {
  it("卡上只有「继续抽卡」：没有「改一改」「在此基础上修改」", async () => {
    // 作者 2026-10-11：「卡片上的『改一改』和『在此基础上修改』合并为『继续抽卡』」。判成 `ready`、拿得到原话的这一条，从前两颗都摆。
    mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    expect(screen.getByRole("button", { name: "继续抽卡" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "改一改" })).toBeNull();
    expect(screen.queryByRole("button", { name: /在此基础上/ })).toBeNull();
  });

  it("写一段话发出去，带着的是这张卡的 id、发的就是那句话", async () => {
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(screen.getByLabelText("继续抽卡"), {
      target: { value: "这段再收一点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));

    // 变异点：发出去时不带 `itemId`（或者带上别人的），这一条红。
    expect(seen.refined).toEqual([{ itemId: "v1", text: "这段再收一点" }]);
  });

  it("发出去之后框就关掉，那句话不留在框里", async () => {
    // 留在框里作者会以为还没发——这一轮要等 AI 答回来才有东西看，屏幕上没有第二处
    // 说它出去了。
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(screen.getByLabelText("继续抽卡"), {
      target: { value: "这段再收一点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));

    expect(seen.refined).toHaveLength(1);
    expect(screen.queryByLabelText("继续抽卡")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续抽卡" })).toBeInTheDocument();
  });

  it("一个字没写也按得下去，发的是替作者说的那一句；只打了空白也算没写", async () => {
    /*
      作者 2026-10-11：「点击时输入可选文本框」。不写就发 `换一种写法，重新出一版。`（CONTROL 定，逐字），照样带着这张卡的 id（接线层
      据此带 `derivedFromItemId`，出新的一版、并排）。~~一个字没写就按不下去~~（CONTROL 09-17 的口径）。
      变异点：按钮照旧 `disabled={empty}` / `submit` 里照旧空话不发——第一句红；补那一句换成发空串——`toEqual` 红。
    */
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
    const send = within(screen.getByLabelText("继续抽卡").parentElement!).getByRole("button", { name: "继续抽卡" });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(seen.refined).toEqual([{ itemId: "v1", text: "换一种写法，重新出一版。" }]);

    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(screen.getByLabelText("继续抽卡"), {
      target: { value: "   \n  " },
    });
    fireEvent.click(within(screen.getByLabelText("继续抽卡").parentElement!).getByRole("button", { name: "继续抽卡" }));
    expect(seen.refined).toEqual([
      { itemId: "v1", text: "换一种写法，重新出一版。" },
      { itemId: "v1", text: "换一种写法，重新出一版。" },
    ]);
  });

  it("已经采纳 / 放弃的那一条，卡上没有这个入口", async () => {
    /*
      口径（CONTROL 定）：新一版会落进同一个 `variantGroup`，而那一组已经有结论了
      ——再提一版只会立刻被顶成 `superseded`，作者白等一轮。

      两档一起问：两档卡上都有「撤回」（已拒绝的那一档作者 2026-10-11 起也撤得回），但都不该有「继续抽卡」。
    */
    for (const status of ["adopted", "rejected"] as const) {
      const { unmount } = mount([item({ status })], ["v1"]);
      await waitFor(() =>
        expect(screen.queryByText("这一条正在从变更清单里读出来…")).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole("button", { name: "继续抽卡" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("上层没接这条路时，那个入口整个不画", async () => {
    const { seen } = mount([item()], ["v1"], { refine: false });
    await screen.findByText("第 1 版的改法");

    // 摆一颗按不出任何结果的按钮，比没有这颗按钮更糟。
    expect(screen.queryByRole("button", { name: "继续抽卡" })).not.toBeInTheDocument();
    expect(seen.refined).toEqual([]);
  });
});

/** 三版：版本 2、3 都照版本 1 改出来（几版并行，都待处理）。 */
function threeVersions(): ChangeItemView[] {
  return [
    ...twoVersions(),
    item({ id: "v3", versionRootId: "v1", versionNumber: 3, setId: "s2", position: 1, variantIndex: 3, payload: { text: "第 3 版的改法" }, derivedFromItemId: "v1" }),
  ];
}

/** 全家族各版（含版本 1）所在轮次的作者话与 AI 回复（`CollabThread` 那一层算好交下来的那一份）。 */
const VOICES = new Map<string, VersionVoice>([
  ["v1", { ordinal: 1, said: "第一句改法", reply: "第 1 版说明。", running: false }],
  ["v2", { ordinal: 2, said: "再收一点", reply: "这一版把那一句收短了，只留动作。", running: false }],
  ["v3", { ordinal: 3, said: "更狠一点", reply: "第 3 版说明。", running: false }],
]);

type DeckSeen = Seen & { shown: [string, string][]; redrawn: string[]; dropped: string[] };

/**
 * 卡组那一路：同 `mount`，多给会话那一层（翻到哪一版、正在抽的那几页，`versions`）和对话那一层（`VersionThreadContext`）。翻到哪一版在这里用 state
 * 记着（同会话里那一份）。`reread.now(nextIds)` 可同时推进挂着的面版列表（模拟新轮落库或删掉最新轮）。
 */
function mountDeck(
  items: ChangeItemView[],
  onlyItemIds: string[],
  options: {
    drawings?: Record<string, VersionDrawing>;
    voices?: ReadonlyMap<string, VersionVoice>;
    ordinals?: Readonly<Record<string, number>>;
  } = {},
) {
  const seen: DeckSeen = { refined: [], revealed: [], shown: [], redrawn: [], dropped: [] };
  const sent = stub(items);
  /** 面板重读一遍（同一轮回完或删轮时 `activity` 涨一下）：`items` 是同一个数组，先增删再叫它，读回来的就是新的那一份。 */
  const reread = { now: (_nextIds?: string[]) => undefined as void };
  /** 正在跑的那一句拟好的话是哪一号、AI 正说到哪儿（对话那一层交下来的 `running`）；`null` = 这一轮跑完了。 */
  const talk = { now: (_running: VersionThread["running"]) => undefined as void };
  const ordinals: Readonly<Record<string, number>> = options.ordinals ?? { v1: 1, v2: 2, v3: 3 };
  function Deck() {
    const [activity, setActivity] = useState(0);
    const [mountedIds, setMountedIds] = useState<string[]>(onlyItemIds);
    reread.now = (nextIds?: string[]) => {
      if (nextIds !== undefined) setMountedIds(nextIds);
      setActivity((was) => was + 1);
    };
    const [running, setRunning] = useState<VersionThread["running"]>(null);
    talk.now = setRunning;
    const [shown, setShown] = useState<Record<string, string>>({});
    const [drawings, setDrawings] = useState<Record<string, VersionDrawing>>(options.drawings ?? {});
    const versions: VersionDeckState = {
      shown,
      show: (rootId, itemId) => {
        seen.shown.push([rootId, itemId]);
        setShown((was) => ({ ...was, [rootId]: itemId }));
      },
      noteFamily: () => undefined,
      drawings,
      dropDrawing: (from) => {
        seen.dropped.push(from);
        setDrawings(({ [from]: _gone, ...rest }) => rest);
      },
      redraw: (from) => seen.redrawn.push(from),
    };
    const thread: VersionThread = {
      voices: options.voices ?? VOICES,
      ordinalOf: (itemId) => ordinals[itemId] ?? null,
      running,
      showVersion: (rootId, itemId) => versions.show(rootId, itemId),
    };
    return (
      <VersionThreadContext.Provider value={thread}>
        {mountedIds.map((onlyItemId) => (
          <div key={onlyItemId} data-card={onlyItemId}>
            <ChangeListPanel
              threadId="t1"
              onlyItemId={onlyItemId}
              work={WORK}
              undoWork={NO_UNDO_WORK}
              timePoint={NO_TIME}
              onRefine={(itemId, text) => seen.refined.push({ itemId, text })}
              onRevealItem={(itemId) => seen.revealed.push(itemId)}
              versions={versions}
              preview={NO_PREVIEW}
              activity={activity}
            />
          </div>
        ))}
      </VersionThreadContext.Provider>
    );
  }
  return { ...render(<Deck />), seen, sent, reread, talk };
}

const deck = (): HTMLElement => document.querySelector<HTMLElement>("[data-version-deck]")!;
const pagerLabel = (): string => deck().querySelector("[data-version-pager-label]")?.textContent ?? "";

describe("版本卡组（作者 10-28 并行版本 + 2026-11-29 改画在最新一版所在轮）", () => {
  /** 此刻这一页顶上的作者气泡（没有是 `null`）。 */
  const bubble = (): string | null => deck().querySelector("[data-version-said]")?.textContent ?? null;

  it("2 版（R1 v1 + R2 v2）：卡组画在最新一版 R2，R1 显示指向第 2 轮的跳转条；R2 宿主页不重复画作者气泡与「AI 说」，翻回 v1 时展示 R1 的上下文", async () => {
    const { seen } = mountDeck(twoVersions(), ["v1", "v2"]);
    await screen.findByText("第 2 版的改法");
    expect(document.querySelectorAll("[data-version-deck]")).toHaveLength(1);
    expect(card("v2").contains(deck())).toBe(true);
    expect(deck().getAttribute("data-version-deck")).toBe("v1");
    expect(pagerLabel()).toBe("版本 2 / 2");
    // R1 原位置只剩指向第 2 轮的 VersionStub，不再画卡组。
    expect(within(card("v1")).queryByText("第 1 版的改法")).not.toBeInTheDocument();
    expect(card("v1").querySelector('[data-version-stub="v1"]')?.textContent).toContain("版本 1 已经收进第 2 轮那张卡");
    // 宿主轮（R2）默认页不重复画作者气泡与「AI 说」（外层 R2 已有）。
    expect(bubble()).toBeNull();
    expect(deck().querySelector("[data-version-voice]")).toBeNull();

    // 点 R1 跳转条「看这一版」：翻到版本 1，此时展示 R1 的作者气泡与「AI 说」。
    fireEvent.click(within(card("v1")).getByRole("button", { name: "看这一版" }));
    expect(seen.shown).toContainEqual(["v1", "v1"]);
    expect(pagerLabel()).toBe("版本 1 / 2");
    expect(within(deck()).getByText("第 1 版的改法")).toBeInTheDocument();
    expect(bubble()).toBe("第一句改法");
    expect(deck().querySelector("[data-version-voice]")?.textContent).toContain("第 1 版说明。");
  });

  it("一家三版画成一张卡组，在最新一版（版本 3）原来所在轮次；默认「版本 3 / 3」不重复画气泡与回复；旧轮（v1、v2）留指向第 3 轮的跳转条", async () => {
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    expect(document.querySelectorAll("[data-version-deck]")).toHaveLength(1);
    expect(card("v3").contains(deck())).toBe(true);
    expect(deck().getAttribute("data-version-deck")).toBe("v1");
    expect(pagerLabel()).toBe("版本 3 / 3");
    // 版本 1、版本 2 在各自旧轮次只剩一行指向第 3 轮。
    for (const older of ["v1", "v2"]) {
      expect(within(card(older)).queryByText(`第 ${older.slice(1)} 版的改法`)).not.toBeInTheDocument();
      expect(card(older).querySelector(`[data-version-stub="${older}"]`)?.textContent).toContain(`版本 ${older.slice(1)} 已经收进第 3 轮那张卡`);
    }
    // 宿主页（版本 3）本身不重复画作者气泡与「AI 说」。
    expect(bubble()).toBeNull();
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
  });

  it("← 翻到更早版本（版本 2、版本 1）：内容、顶上作者气泡、「AI 说」换成对应轮的；再翻回宿主版本 3 隐藏气泡与「AI 说」", async () => {
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    expect(bubble()).toBeNull();
    expect(deck().querySelector("[data-version-voice]")).toBeNull();

    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    expect(pagerLabel()).toBe("版本 2 / 3");
    expect(within(deck()).getByText("第 2 版的改法")).toBeInTheDocument();
    expect(within(deck()).queryByText("第 3 版的改法")).not.toBeInTheDocument();
    expect(bubble()).toBe("再收一点");
    // 气泡在这一页最上面（卡的前头）。
    const page = deck().querySelector("[data-version-page]") as HTMLElement;
    expect(page.firstElementChild?.querySelector("[data-version-said]")).not.toBeNull();
    expect(deck().querySelector("[data-version-voice]")?.textContent).toContain("这一版把那一句收短了，只留动作。");

    fireEvent.click(within(deck().querySelector("[data-version-pager]") as HTMLElement).getByRole("button", { name: "看版本 1" }));
    expect(pagerLabel()).toBe("版本 1 / 3");
    expect(within(deck()).getByText("第 1 版的改法")).toBeInTheDocument();
    expect(bubble()).toBe("第一句改法");
    expect(deck().querySelector("[data-version-voice]")?.textContent).toContain("第 1 版说明。");

    // 翻回宿主版本 3：不重复画本轮外层已有的作者气泡与 AI 回复。
    fireEvent.keyDown(deck(), { key: "ArrowRight" });
    fireEvent.keyDown(deck(), { key: "ArrowRight" });
    expect(pagerLabel()).toBe("版本 3 / 3");
    expect(bubble()).toBeNull();
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
  });

  it("混合轮（R3 有独立卡 sA + a1 + b1，R5 有 a2 + b2 + 独立新卡 c1）：R3 保留 sA 完整卡与指向第 5 轮的 2 条跳转条，R5 完整画 2 张卡组 + 1 张独立新卡", async () => {
    const mixed: ChangeItemView[] = [
      item({ id: "sA", versionRootId: "sA", versionNumber: 1, setId: "s3", position: 0, payload: { text: "第 3 轮独立卡 sA" } }),
      item({ id: "a1", versionRootId: "a1", versionNumber: 1, setId: "s3", position: 1, payload: { text: "A 处第 1 版" } }),
      item({ id: "b1", versionRootId: "b1", versionNumber: 1, setId: "s3", position: 2, payload: { text: "B 处第 1 版" } }),
      item({ id: "a2", versionRootId: "a1", versionNumber: 2, setId: "s5", position: 0, payload: { text: "A 处第 2 版" }, derivedFromItemId: "a1" }),
      item({ id: "b2", versionRootId: "b1", versionNumber: 2, setId: "s5", position: 1, payload: { text: "B 处第 2 版" }, derivedFromItemId: "b1" }),
      item({ id: "c1", versionRootId: "c1", versionNumber: 1, setId: "s5", position: 2, payload: { text: "第 5 轮独立新卡 c1" } }),
    ];
    const mixedVoices = new Map<string, VersionVoice>([
      ["a1", { ordinal: 3, said: "第 3 轮改三处", reply: "第 3 轮回复。", running: false }],
      ["b1", { ordinal: 3, said: "第 3 轮改三处", reply: "第 3 轮回复。", running: false }],
      ["a2", { ordinal: 5, said: "第 5 轮重抽两处加一处新改", reply: "第 5 轮回复。", running: false }],
      ["b2", { ordinal: 5, said: "第 5 轮重抽两处加一处新改", reply: "第 5 轮回复。", running: false }],
    ]);
    mountDeck(mixed, ["sA", "a1", "b1", "a2", "b2", "c1"], {
      ordinals: { sA: 3, a1: 3, b1: 3, a2: 5, b2: 5, c1: 5 },
      voices: mixedVoices,
    });
    await screen.findByText("A 处第 2 版");
    await screen.findByText("B 处第 2 版");
    // R3：独立卡 sA 照常完整展示；a1、b1 显示指向第 5 轮的 VersionStub。
    expect(within(card("sA")).getByText("第 3 轮独立卡 sA")).toBeInTheDocument();
    expect(card("sA").querySelector("[data-version-deck]")).toBeNull();
    expect(card("sA").querySelector("[data-version-stub]")).toBeNull();
    expect(card("a1").querySelector('[data-version-stub="a1"]')?.textContent).toContain("版本 1 已经收进第 5 轮那张卡");
    expect(card("b1").querySelector('[data-version-stub="b1"]')?.textContent).toContain("版本 1 已经收进第 5 轮那张卡");
    // R5：a2、b2 各挂一张 VersionDeck（data-version-deck 仍是各自 root），c1 作为独立新卡完整展示在 R5。
    expect(document.querySelectorAll("[data-version-deck]")).toHaveLength(2);
    expect(card("a2").querySelector('[data-version-deck="a1"] [data-version-pager-label]')?.textContent).toBe("版本 2 / 2");
    expect(card("b2").querySelector('[data-version-deck="b1"] [data-version-pager-label]')?.textContent).toBe("版本 2 / 2");
    expect(card("a2").querySelector("[data-version-voice]")).toBeNull();
    expect(card("b2").querySelector("[data-version-voice]")).toBeNull();
    expect(within(card("c1")).getByText("第 5 轮独立新卡 c1")).toBeInTheDocument();
    expect(card("c1").querySelector("[data-version-deck]")).toBeNull();
  });

  it("删除最新一版所在轮（删掉 v3）后，剩余最新一版（v2）自动接管宿主画卡组，v1 跳转条自动更新指向第 2 轮", async () => {
    const items = threeVersions();
    const { reread } = mountDeck(items, ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    expect(card("v3").contains(deck())).toBe(true);
    expect(card("v1").querySelector('[data-version-stub="v1"]')?.textContent).toContain("第 3 轮");

    // 删掉第 3 轮（v3 从清单消失）：v2 自动接管宿主画 2/2 卡组，v1 跳转条改指第 2 轮。
    items.pop();
    act(() => reread.now(["v1", "v2"]));
    await screen.findByText("第 2 版的改法");
    expect(document.querySelectorAll("[data-version-deck]")).toHaveLength(1);
    expect(card("v2").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 2 / 2");
    expect(card("v1").querySelector('[data-version-stub="v1"]')?.textContent).toContain("版本 1 已经收进第 2 轮那张卡");
  });

  it("没有边沿露出的前后几版（作者嫌割裂）；翻页只走胶囊、← →；胶囊占满卡组的宽，字始终居中（没有按宽靠左那一档）；箭头是画的，不是字符", async () => {
    const { seen } = mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    const edgeless = () => expect(deck().querySelectorAll("[data-version-edge]")).toHaveLength(0);
    edgeless();
    fireEvent.click(within(deck().querySelector("[data-version-pager]") as HTMLElement).getByRole("button", { name: "看版本 2" }));
    expect(pagerLabel()).toBe("版本 2 / 3");
    edgeless();
    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    expect(pagerLabel()).toBe("版本 1 / 3");
    edgeless();
    // 翻到哪一版报给会话那一份（正文里的 live、胶囊跟着它）。
    expect(seen.shown).toEqual([
      ["v1", "v2"],
      ["v1", "v1"],
    ]);
    // jsdom 不排版：量位置在 e2e（316 / 520 两种侧栏宽、三样的竖直中心），这里钉住类和图标。~~宽过 420px 靠左那一档~~：作者 10-28 返修 fix2 改成始终居中。
    const pager = deck().querySelector("[data-version-pager]") as HTMLElement;
    expect(pager.className.split(/\s+/)).toEqual(expect.arrayContaining(["w-full", "items-center"]));
    const label = (deck().querySelector("[data-version-pager-label]") as HTMLElement).className.split(/\s+/);
    expect(label).toEqual(expect.arrayContaining(["flex-1", "text-center"]));
    expect(label.filter((one) => one.startsWith("@"))).toEqual([]);
    expect([...pager.querySelectorAll("button svg")].map((icon) => icon.getAttribute("data-icon"))).toEqual(["arrow-left", "arrow-right"]);
    expect(pager.textContent).not.toMatch(/[‹›]/);
  });

  it("「应用本版」「舍弃本版」「继续抽卡」照卡上原来那一路走；两版以上待处理时末尾一颗「舍弃全部」，调 `reject-versions`", async () => {
    const { sent } = mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    for (const name of ["应用本版", "舍弃本版", "继续抽卡", "舍弃全部"]) expect(within(deck()).getByRole("button", { name })).toBeInTheDocument();
    expect(within(deck()).queryByRole("button", { name: "应用" })).toBeNull();
    fireEvent.click(within(deck()).getByRole("button", { name: "舍弃全部" }));
    await waitFor(() => expect(sent.some((one) => one.method === "POST" && one.url.endsWith("/change-items/v3/reject-versions"))).toBe(true));
  });

  it("「应用本版」走的是卡上原来那一路（`decideCard` 的 adopt），带的是此刻翻到的那一版", async () => {
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    const spy = vi.mocked(cards.decideCard);
    spy.mockClear();
    fireEvent.click(within(deck()).getByRole("button", { name: "应用本版" }));
    expect(spy.mock.calls.map(([, item, decision]) => [item.id, decision.kind])).toEqual([["v2", "adopt"]]);
  });

  it("只有一版待处理时没有「舍弃全部」；已拒绝的那一页照样翻得过去、看得见内容，撤回叫「放回待处理」", async () => {
    const items = threeVersions().map((one) => (one.id === "v3" ? one : { ...one, status: "rejected" as const }));
    mountDeck(items, ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    expect(within(deck()).queryByRole("button", { name: "舍弃全部" })).toBeNull();
    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    expect(within(deck()).getByText("第 2 版的改法")).toBeInTheDocument();
    expect(deck().querySelector("[data-settled-tag]")?.textContent).toBe("已拒绝");
    expect(within(deck()).getByRole("button", { name: "放回待处理" })).toBeInTheDocument();
  });

  it("正在生成的那一页：卡组马上多一页「版本 4 · 正在生成……」并翻过去；第一段字到了它就不在了、字在「AI 说」里、标题旁一个小点；跑完小点消失、字留着", async () => {
    const running: VersionDrawing = {
      requestId: 7, from: "v3", said: "再狠一点", state: "running", why: null, knownIds: ["v1", "v2", "v3"],
      target: { threadId: "t1", text: "再狠一点", derivedFromItemId: "v3", direction: null, quote: null },
    };
    const { talk } = mountDeck(threeVersions(), ["v1", "v2", "v3"], { drawings: { v3: running } });
    await waitFor(() => expect(document.querySelector("[data-version-drawing]")).not.toBeNull());
    expect(pagerLabel()).toBe("版本 4 / 4");
    expect(deck().querySelector("[data-version-generating]")?.textContent).toBe("版本 4 · 正在生成……");
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
    // 作者那句话照样在页面顶上。
    expect(bubble()).toBe("再狠一点");
    // 别的那一句在说话（不是这一页的那一号）：这一页照旧在等。
    act(() => talk.now({ requestId: 6, answer: "别处的话" }));
    expect(deck().querySelector("[data-version-generating]")).not.toBeNull();

    act(() => talk.now({ requestId: 7, answer: "我再" }));
    expect(deck().querySelector("[data-version-generating]")).toBeNull();
    expect(deck().querySelector("[data-version-voice] p")?.textContent).toBe("我再");
    expect(deck().querySelector("[data-version-voice-live]")).not.toBeNull();
    act(() => talk.now({ requestId: 7, answer: "我再狠一点。" }));
    expect(deck().querySelector("[data-version-voice] p")?.textContent).toBe("我再狠一点。");
    // 这一轮跑完了、新那一版还没读回来：小点消失，字留着，不缩回「正在生成」。
    act(() => talk.now(null));
    expect(deck().querySelector("[data-version-voice-live]")).toBeNull();
    expect(deck().querySelector("[data-version-generating]")).toBeNull();
    expect(deck().querySelector("[data-version-voice] p")?.textContent).toBe("我再狠一点。");
  });

  it("没抽出来：写原因、「再抽一次」「放弃这一页」", async () => {
    const running: VersionDrawing = {
      requestId: 7, from: "v3", said: "再狠一点", state: "running", why: null, knownIds: ["v1", "v2", "v3"],
      target: { threadId: "t1", text: "再狠一点", derivedFromItemId: "v3", direction: null, quote: null },
    };
    const { seen } = mountDeck(threeVersions(), ["v1", "v2", "v3"], { drawings: { v3: { ...running, state: "failed", why: "服务商没回" } } });
    await screen.findByText("没抽出来：服务商没回");
    fireEvent.click(within(deck()).getByRole("button", { name: "再抽一次" }));
    expect(seen.redrawn).toEqual(["v3"]);
    fireEvent.click(within(deck()).getByRole("button", { name: "放弃这一页" }));
    expect(seen.dropped).toEqual(["v3"]);
    expect(pagerLabel()).toBe("版本 3 / 3");
  });

  it("抽出来了且宿主迁移到新一轮（v1 → v2）：正在生成页收掉、卡组平滑迁移到 v2 所在轮并停在版本 2 / 2、v1 变为跳转条", async () => {
    const items = [item()];
    const drawing: VersionDrawing = {
      requestId: 8, from: "v1", said: "再收一点", state: "running", why: null, knownIds: ["v1"],
      target: { threadId: "t1", text: "再收一点", derivedFromItemId: "v1", direction: null, quote: null },
    };
    const { seen, reread } = mountDeck(items, ["v1"], { drawings: { v1: drawing } });
    await waitFor(() => expect(document.querySelector("[data-version-drawing]")).not.toBeNull());
    expect(card("v1").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 2 / 2");

    // 第 2 轮落库产生 v2：宿主从 v1 迁移到 v2，drawing 收掉并落到版本 2。
    items.push(twoVersions()[1]);
    act(() => reread.now(["v1", "v2"]));
    await screen.findByText("第 2 版的改法");
    await waitFor(() => expect(seen.dropped).toEqual(["v1"]));
    expect(seen.shown).toContainEqual(["v1", "v2"]);
    expect(card("v2").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 2 / 2");
    expect(deck().querySelector("[data-version-drawing]")).toBeNull();
    expect(card("v1").querySelector('[data-version-stub="v1"]')?.textContent).toContain("版本 1 已经收进第 2 轮那张卡");
  });

  it("抽出来且宿主迁移（v2 → v3）时作者已经翻走了（在看版本 2）：那一页收掉，不把他拽到新那一版", async () => {
    const items = twoVersions();
    const drawing: VersionDrawing = {
      requestId: 9, from: "v2", said: "再狠一点", state: "running", why: null, knownIds: ["v1", "v2"],
      target: { threadId: "t1", text: "再狠一点", derivedFromItemId: "v2", direction: null, quote: null },
    };
    const { seen, reread } = mountDeck(items, ["v1", "v2"], { drawings: { v2: drawing } });
    await waitFor(() => expect(document.querySelector("[data-version-drawing]")).not.toBeNull());
    expect(card("v2").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 3 / 3");
    fireEvent.click(within(deck().querySelector("[data-version-pager]") as HTMLElement).getByRole("button", { name: "看版本 2" }));
    expect(pagerLabel()).toBe("版本 2 / 3");

    items.push(item({ id: "v3", versionRootId: "v1", versionNumber: 3, setId: "s2", position: 1, variantIndex: 3, payload: { text: "第 3 版的改法" }, derivedFromItemId: "v2" }));
    act(() => reread.now(["v1", "v2", "v3"]));
    await waitFor(() => expect(seen.dropped).toEqual(["v2"]));
    expect(card("v3").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 2 / 3");
    expect(seen.shown).not.toContainEqual(["v1", "v3"]);
    expect(within(deck()).getByText("第 2 版的改法")).toBeInTheDocument();
  });

  it("旧版本页「AI 说」在那一轮未完且没字时先画标题和小点，跑完没字就不画；宿主页始终不重复画「AI 说」", async () => {
    const liveEarlier = new Map(VOICES)
      .set("v2", { ordinal: 2, said: "再收一点", reply: "", running: true })
      .set("v3", { ordinal: 3, said: "更狠一点", reply: "", running: true });
    const { unmount } = mountDeck(threeVersions(), ["v1", "v2", "v3"], { voices: liveEarlier });
    await screen.findByText("第 3 版的改法");
    // 宿主页（v3）即使 running=true 也不重复画「AI 说」（外层本轮在流式渲染）。
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
    // 翻到更早版本（v2）时，「AI 说」先画标题和小点。
    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    expect(deck().querySelector("[data-version-voice-live]")).not.toBeNull();
    expect(deck().querySelector("[data-version-voice] p")).toBeNull();
    unmount();

    const silentEarlier = new Map(VOICES).set("v2", { ordinal: 2, said: "再收一点", reply: "", running: false });
    mountDeck(threeVersions(), ["v1", "v2", "v3"], { voices: silentEarlier });
    await screen.findByText("第 3 版的改法");
    fireEvent.keyDown(deck(), { key: "ArrowLeft" });
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
  });

  it("对话里那一轮折成的那一行：字恰好是「第 2 轮 · 版本 2」（不带作者那句话、不带「继续抽卡」），整行一颗按钮、点了翻到版本 2；行尾「▾」看那一轮原样；画法就是换档那一行的 `ChangeLine`", () => {
    const [, v2] = twoVersions();
    const round = { id: "r2", question: "再收一点「浆色也对不上」", answer: "这一版收短了。", running: false, tools: [] } as unknown as Round;
    const shown: string[] = [];
    let opened = 0;
    const spy = vi.mocked(lines.ChangeLine);
    spy.mockClear();
    render(<RerollLine round={round} ordinal={2} versions={[v2]} onOpen={() => (opened += 1)} onShow={(one) => shown.push(one.id)} />);
    const line = document.querySelector("[data-reroll-line]") as HTMLElement;
    const row = within(line).getByRole("button", { name: "第 2 轮 · 版本 2" });
    expect(row.textContent).toBe("第 2 轮 · 版本 2");
    for (const gone of ["再收一点", "继续抽卡", "看这一版"]) expect(line.textContent, gone).not.toContain(gone);
    fireEvent.click(row);
    expect(shown).toEqual(["v2"]);
    expect(opened).toBe(0);
    fireEvent.click(within(line).getByRole("button", { name: "看第 2 轮原样" }));
    expect(opened).toBe(1);
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls.every(([props]) => props.text === "第 2 轮 · 版本 2" && props.onClick !== undefined)).toBe(true);
  });

  it("屏幕上没有「新版本」「旧版本」「改自」「新一版」「重新抽卡」「正在抽」「你说：」「最初那一版」这些说法（几页都翻一遍，连正在生成那一页）", async () => {
    const running: VersionDrawing = {
      requestId: 7, from: "v3", said: "再狠一点", state: "running", why: null, knownIds: ["v1", "v2", "v3"],
      target: { threadId: "t1", text: "再狠一点", derivedFromItemId: "v3", direction: null, quote: null },
    };
    mountDeck(threeVersions(), ["v1", "v2", "v3"], { drawings: { v3: running } });
    await waitFor(() => expect(document.querySelector("[data-version-drawing]")).not.toBeNull());
    const seenText: string[] = [document.body.textContent ?? ""];
    for (let step = 0; step < 3; step += 1) {
      fireEvent.keyDown(deck(), { key: "ArrowLeft" });
      seenText.push(document.body.textContent ?? "");
    }
    expect(pagerLabel()).toBe("版本 1 / 4");
    for (const old of ["新版本", "旧版本", "改自", "新一版", "上一版", "重新抽卡", "正在抽", "你说：", "最初那一版"]) {
      for (const text of seenText) expect(text, old).not.toContain(old);
    }
  });

  it("没给会话那一层（`versions`）的面板照旧一条一张卡：后来那一版自己一张，没有卡组", async () => {
    mount(twoVersions(), ["v1", "v2"]);
    await screen.findByText("第 1 版的改法");
    expect(document.querySelector("[data-version-deck]")).toBeNull();
    expect(within(card("v2")).getByText("第 2 版的改法")).toBeInTheDocument();
  });
});
