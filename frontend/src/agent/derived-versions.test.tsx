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
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-18T00:00:00Z", status: "pending" },
    { id: "s2", threadId: "t1", roundId: "r2", createdAt: "2026-09-18T00:01:00Z", status: "pending" },
  ];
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
      if (url.includes("/items")) return json(items.filter((one) => url.includes(one.setId)));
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
        applyToWork={async () => true}
        settleWork={() => null}
        saveStatus="idle"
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

/** 后来那几版各是哪一轮出的、那一轮作者说了什么、AI 说了什么（`CollabThread` 那一层算好交下来的那一份）。版本 3 那一轮 AI 没说话。 */
const VOICES = new Map([
  ["v2", { ordinal: 2, said: "再收一点", reply: "这一版把那一句收短了，只留动作。", running: false }],
  ["v3", { ordinal: 3, said: "更狠一点", reply: "", running: false }],
]);

type DeckSeen = Seen & { shown: [string, string][]; redrawn: string[]; dropped: string[] };

/**
 * 卡组那一路：同 `mount`，多给会话那一层（翻到哪一版、正在抽的那几页，`versions`）和对话那一层（`VersionThreadContext`）。翻到哪一版在这里用 state
 * 记着（同会话里那一份）。
 */
function mountDeck(
  items: ChangeItemView[],
  onlyItemIds: string[],
  options: { drawings?: Record<string, VersionDrawing>; voices?: ReadonlyMap<string, VersionVoice> } = {},
) {
  const seen: DeckSeen = { refined: [], revealed: [], shown: [], redrawn: [], dropped: [] };
  const sent = stub(items);
  /** 面板重读一遍（同一轮回完时 `activity` 涨一下）：`items` 是同一个数组，先往里加再叫它，读回来的就是新的那一份。 */
  const reread = { now: () => undefined as void };
  /** 正在跑的那一句拟好的话是哪一号、AI 正说到哪儿（对话那一层交下来的 `running`）；`null` = 这一轮跑完了。 */
  const talk = { now: (_running: VersionThread["running"]) => undefined as void };
  function Deck() {
    const [activity, setActivity] = useState(0);
    reread.now = () => setActivity((was) => was + 1);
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
      ordinalOf: (itemId) => ({ v1: 1, v2: 2, v3: 3 })[itemId] ?? null,
      running,
      showVersion: (rootId, itemId) => versions.show(rootId, itemId),
    };
    return (
      <VersionThreadContext.Provider value={thread}>
        {onlyItemIds.map((onlyItemId) => (
          <div key={onlyItemId} data-card={onlyItemId}>
            <ChangeListPanel
              threadId="t1"
              onlyItemId={onlyItemId}
              work={WORK}
              undoWork={NO_UNDO_WORK}
              timePoint={NO_TIME}
              applyToWork={async () => true}
              settleWork={() => null}
              saveStatus="idle"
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

describe("版本卡组（作者 10-28 继续抽卡几版并行；单子 order-fe-reroll-version-deck）", () => {
  it("一家三版画成一张卡组，在版本 1 那张卡原来的位置；默认最新那一版「版本 3 / 3」；后来那几版在各自那一轮只剩一行", async () => {
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    expect(document.querySelectorAll("[data-version-deck]")).toHaveLength(1);
    expect(card("v1").contains(deck())).toBe(true);
    expect(pagerLabel()).toBe("版本 3 / 3");
    // 后来那两版不再另画一整张卡（~~新那一轮里另画一张~~）。
    for (const later of ["v2", "v3"]) {
      expect(within(card(later)).queryByText(`第 ${later.slice(1)} 版的改法`)).not.toBeInTheDocument();
      expect(card(later).querySelector(`[data-version-stub="${later}"]`)?.textContent).toContain(`版本 ${later.slice(1)} 已经收进第 1 轮那张卡`);
    }
  });

  /** 此刻这一页顶上的作者气泡（没有是 `null`）。 */
  const bubble = (): string | null => deck().querySelector("[data-version-said]")?.textContent ?? null;

  it("← 翻到版本 2：内容、顶上作者那句话的气泡、「AI 说」换成版本 2 的；版本 1 没有气泡、没有「AI 说」", async () => {
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
    // 版本 3 那一轮 AI 没说话：不画「AI 说」。作者那句话在页面顶上的气泡里，前面不加「你说：」。
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
    expect(bubble()).toBe("更狠一点");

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
    expect(bubble()).toBeNull();
    expect(deck().querySelector("[data-version-voice]")).toBeNull();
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

  it("抽出来了（清单里多了一条照它改出来的、点的那一刻还没有的）：那一页收掉，翻到新那一版", async () => {
    const drawing: VersionDrawing = {
      requestId: 8, from: "v1", said: "再收一点", state: "done", why: null, knownIds: ["v1"],
      target: { threadId: "t1", text: "再收一点", derivedFromItemId: "v1", direction: null, quote: null },
    };
    const { seen } = mountDeck(twoVersions(), ["v1", "v2"], { drawings: { v1: drawing } });
    await screen.findByText("第 2 版的改法");
    await waitFor(() => expect(seen.dropped).toEqual(["v1"]));
    expect(seen.shown).toContainEqual(["v1", "v2"]);
    expect(pagerLabel()).toBe("版本 2 / 2");
    expect(deck().querySelector("[data-version-drawing]")).toBeNull();
  });

  it("抽出来的时候作者已经翻走了（在看版本 2）：那一页收掉，不把他拽到新那一版", async () => {
    const items = twoVersions();
    const drawing: VersionDrawing = {
      requestId: 9, from: "v2", said: "再狠一点", state: "running", why: null, knownIds: ["v1", "v2"],
      target: { threadId: "t1", text: "再狠一点", derivedFromItemId: "v2", direction: null, quote: null },
    };
    const { seen, reread } = mountDeck(items, ["v1", "v2"], { drawings: { v2: drawing } });
    await waitFor(() => expect(document.querySelector("[data-version-drawing]")).not.toBeNull());
    expect(pagerLabel()).toBe("版本 3 / 3");
    fireEvent.click(within(deck().querySelector("[data-version-pager]") as HTMLElement).getByRole("button", { name: "看版本 2" }));
    expect(pagerLabel()).toBe("版本 2 / 3");

    items.push(item({ id: "v3", versionRootId: "v1", versionNumber: 3, setId: "s2", position: 1, variantIndex: 3, payload: { text: "第 3 版的改法" }, derivedFromItemId: "v2" }));
    act(() => reread.now());
    await waitFor(() => expect(seen.dropped).toEqual(["v2"]));
    expect(pagerLabel()).toBe("版本 2 / 3");
    expect(seen.shown).not.toContainEqual(["v1", "v3"]);
    expect(within(deck()).getByText("第 2 版的改法")).toBeInTheDocument();
  });

  it("提的改动先到、还没说话：那一页换成新那一版，「AI 说」先画标题和小点；那一轮跑完、也没说话就不画", async () => {
    const quiet = new Map(VOICES).set("v3", { ordinal: 3, said: "更狠一点", reply: "", running: true });
    const { unmount } = mountDeck(threeVersions(), ["v1", "v2", "v3"], { voices: quiet });
    await screen.findByText("第 3 版的改法");
    expect(deck().querySelector("[data-version-voice-live]")).not.toBeNull();
    expect(deck().querySelector("[data-version-voice] p")).toBeNull();
    unmount();
    mountDeck(threeVersions(), ["v1", "v2", "v3"]);
    await screen.findByText("第 3 版的改法");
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
