import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 「重新抽卡」（~~「在此基础上继续修改」~~，作者 2026-10-11 改名、文本可选）与两版并排（L7，作者 2026-09-17 选定的样子）。
 *
 * 作者原话（prd 第 42 行）：新一版挂在他发「继续修改」之后 AI 的那一轮回答里，**旧卡
 * 留在原处**，不把两张卡挪到一起；两张卡各加一行互指——旧卡「已有新一版 · 看新一版」、
 * 新卡「由上一版改出 · 看上一版」，点了滚过去。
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

/** 第 1 版，和照着它改出来的第 2 版（后端把 `derivedFromItemId` 记在新那一条上）。 */
function twoVersions(): ChangeItemView[] {
  return [
    item(),
    item({
      id: "v2",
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

describe("提议卡 · 重新抽卡（~~在此基础上继续修改~~，作者 2026-10-11）", () => {
  it("卡上只有「重新抽卡」：没有「改一改」「在此基础上修改」", async () => {
    // 作者 2026-10-11：「卡片上的『改一改』和『在此基础上修改』合并为『重新抽卡』」。判成 `ready`、拿得到原话的这一条，从前两颗都摆。
    mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    expect(screen.getByRole("button", { name: "重新抽卡" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "改一改" })).toBeNull();
    expect(screen.queryByRole("button", { name: /在此基础上/ })).toBeNull();
  });

  it("写一段话发出去，带着的是这张卡的 id、发的就是那句话", async () => {
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));
    fireEvent.change(screen.getByLabelText("重新抽卡"), {
      target: { value: "这段再收一点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));

    // 变异点：发出去时不带 `itemId`（或者带上别人的），这一条红。
    expect(seen.refined).toEqual([{ itemId: "v1", text: "这段再收一点" }]);
  });

  it("发出去之后框就关掉，那句话不留在框里", async () => {
    // 留在框里作者会以为还没发——这一轮要等 AI 答回来才有东西看，屏幕上没有第二处
    // 说它出去了。
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));
    fireEvent.change(screen.getByLabelText("重新抽卡"), {
      target: { value: "这段再收一点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));

    expect(seen.refined).toHaveLength(1);
    expect(screen.queryByLabelText("重新抽卡")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新抽卡" })).toBeInTheDocument();
  });

  it("一个字没写也按得下去，发的是替作者说的那一句；只打了空白也算没写", async () => {
    /*
      作者 2026-10-11：「点击时输入可选文本框」。不写就发 `换一种写法，重新出一版。`（CONTROL 定，逐字），照样带着这张卡的 id（接线层
      据此带 `derivedFromItemId`，出新的一版、并排）。~~一个字没写就按不下去~~（CONTROL 09-17 的口径）。
      变异点：按钮照旧 `disabled={empty}` / `submit` 里照旧空话不发——第一句红；补那一句换成发空串——`toEqual` 红。
    */
    const { seen } = mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));
    const send = within(screen.getByLabelText("重新抽卡").parentElement!).getByRole("button", { name: "重新抽卡" });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(seen.refined).toEqual([{ itemId: "v1", text: "换一种写法，重新出一版。" }]);

    fireEvent.click(screen.getByRole("button", { name: "重新抽卡" }));
    fireEvent.change(screen.getByLabelText("重新抽卡"), {
      target: { value: "   \n  " },
    });
    fireEvent.click(within(screen.getByLabelText("重新抽卡").parentElement!).getByRole("button", { name: "重新抽卡" }));
    expect(seen.refined).toEqual([
      { itemId: "v1", text: "换一种写法，重新出一版。" },
      { itemId: "v1", text: "换一种写法，重新出一版。" },
    ]);
  });

  it("已经采纳 / 放弃的那一条，卡上没有这个入口", async () => {
    /*
      口径（CONTROL 定）：新一版会落进同一个 `variantGroup`，而那一组已经有结论了
      ——再提一版只会立刻被顶成 `superseded`，作者白等一轮。

      两档一起问：两档卡上都有「撤回」（已拒绝的那一档作者 2026-10-11 起也撤得回），但都不该有「重新抽卡」。
    */
    for (const status of ["adopted", "rejected"] as const) {
      const { unmount } = mount([item({ status })], ["v1"]);
      await waitFor(() =>
        expect(screen.queryByText("这一条正在从变更清单里读出来…")).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole("button", { name: "重新抽卡" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("上层没接这条路时，那个入口整个不画", async () => {
    const { seen } = mount([item()], ["v1"], { refine: false });
    await screen.findByText("第 1 版的改法");

    // 摆一颗按不出任何结果的按钮，比没有这颗按钮更糟。
    expect(screen.queryByRole("button", { name: "重新抽卡" })).not.toBeInTheDocument();
    expect(seen.refined).toEqual([]);
  });
});

describe("提议卡 · 两版并排、互相跳得过去", () => {
  it("新一版回来了，旧那张卡还在原处画着它自己那一版", async () => {
    /*
      **「不是把旧的换掉」那一句话就守在这里。** 旧那一轮底下的卡要问的是「那一次
      调用提了哪一条」，不是「这一处最新是哪一版」——顺着血缘往下找最新的那一版，
      作者回头看自己那一轮对话，看到的会是他还没读过的另一个改法。
    */
    mount(twoVersions(), ["v1", "v2"]);
    await screen.findByText("第 1 版的改法");

    expect(within(card("v1")).getByText("第 1 版的改法")).toBeInTheDocument();
    expect(within(card("v1")).queryByText("第 2 版的改法")).not.toBeInTheDocument();
    expect(within(card("v2")).getByText("第 2 版的改法")).toBeInTheDocument();
  });

  it("两张卡各有一行指向对方，点了跳过去", async () => {
    const { seen } = mount(twoVersions(), ["v1", "v2"]);
    await screen.findByText("第 1 版的改法");

    // 变异点：只画一边（删掉 `previous` 或 `next` 那一支），这一条红。
    const forward = within(card("v1")).getByRole("button", { name: "已有新一版 · 看新一版" });
    const back = within(card("v2")).getByRole("button", { name: "由上一版改出 · 看上一版" });
    // 反过来的那一行谁都不该有：旧卡说「已有新一版」，新卡说「由上一版改出」。
    expect(
      within(card("v1")).queryByRole("button", { name: "由上一版改出 · 看上一版" }),
    ).not.toBeInTheDocument();
    expect(
      within(card("v2")).queryByRole("button", { name: "已有新一版 · 看新一版" }),
    ).not.toBeInTheDocument();

    fireEvent.click(forward);
    fireEvent.click(back);
    // 点旧卡跳到新那一条，点新卡跳回旧那一条——不是各跳各的自己。
    expect(seen.revealed).toEqual(["v2", "v1"]);
  });

  it("只有一版时，两头都不画", async () => {
    mount([item()], ["v1"]);
    await screen.findByText("第 1 版的改法");

    expect(screen.queryByRole("button", { name: "已有新一版 · 看新一版" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "由上一版改出 · 看上一版" }),
    ).not.toBeInTheDocument();
  });

  it("指回去的那一条不在这份清单里，就不摆那一行", async () => {
    /*
      旧脉络、旧库、或者上一版被真删掉了（`discard` 走的是 DELETE）。摆一行「看上一版」
      点下去屏幕上什么都不动，比不摆更糟——作者会以为是卡住了，再点几次。
    */
    mount([item({ id: "v2", payload: { text: "第 2 版的改法" }, derivedFromItemId: "没有这一条" })], [
      "v2",
    ]);
    await screen.findByText("第 2 版的改法");

    expect(
      screen.queryByRole("button", { name: "由上一版改出 · 看上一版" }),
    ).not.toBeInTheDocument();
  });

  it("一条链上中间那一版，上下两头都跳得过去", async () => {
    const items = [
      ...twoVersions(),
      item({
        id: "v3",
        setId: "s2",
        variantIndex: 3,
        payload: { text: "第 3 版的改法" },
        derivedFromItemId: "v2",
      }),
    ];
    const { seen } = mount(items, ["v2"]);
    await screen.findByText("第 2 版的改法");

    fireEvent.click(within(card("v2")).getByRole("button", { name: "由上一版改出 · 看上一版" }));
    fireEvent.click(within(card("v2")).getByRole("button", { name: "已有新一版 · 看新一版" }));
    expect(seen.revealed).toEqual(["v1", "v3"]);
  });

  it("对着同一版说了两次，「看新一版」指的是最近那一版", async () => {
    /*
      作者可以对着第 1 版连着说两次（第一次答得不满意，换个说法再说一遍）。这时候
      `derivedFromItemId` 指向 v1 的有两条，「看新一版」该领他去**最近**那一条——取第
      一条就是把他领回一个更早的改法，而那正是他刚才不满意的那一版。
    */
    const items = [
      ...twoVersions(),
      item({
        id: "v2b",
        setId: "s2",
        variantIndex: 3,
        payload: { text: "又一个改法" },
        derivedFromItemId: "v1",
      }),
    ];
    const { seen } = mount(items, ["v1"]);
    await screen.findByText("第 1 版的改法");

    fireEvent.click(within(card("v1")).getByRole("button", { name: "已有新一版 · 看新一版" }));
    expect(seen.revealed).toEqual(["v2b"]);
  });

  it("上层没给跳转那条路时，互指那一行不画", async () => {
    mount(twoVersions(), ["v1"], { reveal: false });
    await screen.findByText("第 1 版的改法");

    expect(screen.queryByRole("button", { name: "已有新一版 · 看新一版" })).not.toBeInTheDocument();
  });
});
