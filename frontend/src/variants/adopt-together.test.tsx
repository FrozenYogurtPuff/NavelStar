import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeListPanel } from "../agent/ChangeListPanel";
import { decideCard, type LiveDeckHandle } from "../agent/cardDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork } from "../changeList";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

// 模块探针：卡上那颗按钮、胶囊上的「应用」各调没调**这一个** `decideCard`（逐字抄一份的副本拦不住，见 `cardDecisions.ts`）。
vi.mock("../agent/cardDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/cardDecisions")>();
  return { ...actual, decideCard: vi.fn(actual.decideCard) };
});

/**
 * 「连同它依赖的那几条一起采纳」搬到「回复」（作者 2026-09-23：「可以。」）：「同一处」那一行展开里，接在前一步后面、单独判成
 * 「目标已经找不到」的那一张卡上给这颗按钮；按提议次序逐条走同一条采纳通路，中途一条不成就停下、说清停在哪一步。胶囊上
 * 停在这种卡时，「应用」就是这一下。
 */

beforeEach(() => {
  vi.mocked(decideCard).mockClear();
});

afterEach(() => {
  restoreScrollProbe();
});

const chapter3 = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

const OPENING = "雨落到第三更才停。";
const FIRST = "三更过后，雨才歇了。";
const SECOND = "三更过后，雨才歇了，檐下还在滴水。";
if (!chapter3.startsWith(OPENING)) throw new Error("fixture broken: 第 3 章开头变了");

const common = { variantIndex: 1, editedByAuthor: false, status: "pending" as const, setId: "s1" };

/**
 * 两步：第一步把开头那句换掉；第二步改的是**第一步写出来的那句**——作者先采纳了第一步、AI 接着提了第二步、作者又撤销了
 * 第一步，手上就是这两条（产品工具一轮里提不出这个形状，见 `e2e/lib/world.ts` 的 `proposeStackedRound`）。
 */
function pair(): ChangeItemView[] {
  return [
    {
      ...common,
      id: "a",
      position: 0,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: OPENING },
      payload: { text: FIRST },
      rationale: "开头要慢一点",
      base: { exists: true, chapter_id: "c3", text: chapter3 },
      variantGroup: "g-a",
    },
    {
      ...common,
      id: "b",
      position: 1,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: FIRST },
      payload: { text: SECOND },
      rationale: "补一个声音",
      base: { exists: true, chapter_id: "c3", text: chapter3.replace(OPENING, FIRST) },
      variantGroup: "g-b",
    },
  ];
}

type Sent = { url: string; method: string; body: string | null };

function stub(
  items: ChangeItemView[],
  options: {
    textWriteFails?: boolean;
    /** 写作品那几趟同轮就回：回包抢在 React 下一次渲染之前落地（`change-apply.test.tsx` 里「写入回包早于下一帧渲染」那一组）。 */
    sameTurn?: boolean;
  } = {},
): Sent[] {
  const sent: Sent[] = [];
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, body: raw });
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）。
      if (method !== "GET" && options.sameTurn !== true) await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "第 1 轮",
              assistantText: "提好了。",
              toolCalls: pair().map((item) => ({
                name: "propose_text_change",
                args: {},
                result: { message: "已记入清单", item },
              })),
            },
          ],
        });
      }
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.endsWith("/chapters/c3/text") && options.textWriteFails === true) {
        return json({ error: "internal", detail: "写不进去" }, 500);
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}/`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
  return sent;
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const sameSpotRow = () => sidebar().querySelector<HTMLElement>("[data-proposal-same-spot]");
const card = (itemId: string) =>
  sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
const TOGETHER = "连同它依赖的那几条一起采纳";

async function expanded() {
  await waitFor(() => expect(sameSpotRow()).not.toBeNull());
  const row = sameSpotRow() as HTMLElement;
  // 右上角那颗 chevron（~~「展开这 2 次单独修改」~~，作者 2026-09-23 晚 P2：同一处那一行照合成卡的样子）。
  fireEvent.click(within(row).getByRole("button", { name: "展开这 2 条" }));
  await waitFor(() => expect(card("b")).not.toBeNull());
  return row;
}

const textWrites = (sent: Sent[]) =>
  sent.filter((one) => one.method === "PUT" && one.url.endsWith("/chapters/c3/text"));
const statusPatches = (sent: Sent[]) =>
  sent
    .filter((one) => one.method === "PATCH" && one.url.includes("/change-items/"))
    .map((one) => one.url.replace(/^.*\/change-items\/([^/]+)\/.*$/, "$1"));

describe("连同它依赖的那几条一起采纳（卡上那颗按钮，真挂载点）", () => {
  it("第二步单独判「找不到」、卡上有这颗按钮（第一步没有）；点了按提议次序两条都落盘、都已采纳", async () => {
    const sent = stub(pair());
    open();
    await expanded();
    const a = card("a") as HTMLElement;
    const b = card("b") as HTMLElement;
    expect(within(a).queryByRole("button", { name: TOGETHER })).toBeNull();
    expect(within(a).getByRole("button", { name: "应用" })).toBeInTheDocument();
    // 第二步：判定是「目标已经找不到」，卡上说的是「接着上面那一条改出来的」，没有「应用」，有这一颗。
    // ~~「这一条是接着上面那一条改出来的：……」~~ → 按钮旁一句极短的（作者 2026-09-23 嫌判定句啰嗦）；它在等，不是「失败」。
    expect(within(b).getByText("接在上一步后面")).toBeInTheDocument();
    expect(within(b).getByText("待处理")).toBeInTheDocument();
    expect(within(b).queryByRole("button", { name: "应用" })).toBeNull();

    fireEvent.click(within(b).getByRole("button", { name: TOGETHER }));
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "b" }),
      { kind: "adoptTogether", itemIds: ["a", "b"] },
    );

    await waitFor(() => expect(statusPatches(sent)).toEqual(["a", "b"]));
    // 先写第一步、再写第二步：最后落进正文的是第二步写出来的那一句。
    const writes = textWrites(sent).map((one) => JSON.parse(one.body ?? "{}")["text"] as string);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes[writes.length - 1].startsWith(SECOND)).toBe(true);
    await waitFor(() => expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    expect(card("a")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳");
    // 展开着只画表头、不画状态句（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头」），收起来再看那一句。
    fireEvent.click(within(sameSpotRow() as HTMLElement).getByRole("button", { name: "收起" }));
    await waitFor(() =>
      expect(sameSpotRow()?.querySelector("[data-proposal-group-status]")?.textContent).toBe("2 条已采纳"),
    );
  });

  it("第一步没写进去：停下，第二步不写，卡上说停在第 1 步", async () => {
    const sent = stub(pair(), { textWriteFails: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    await waitFor(
      () =>
        expect(
          within(card("b") as HTMLElement).getByText(
            "一起采纳停在第 1 步：这一步没有写进作品、也没有记成已采纳。第 2 步没有写。",
          ),
        ).toBeInTheDocument(),
    );
    // 一条都没记成已采纳；正文那一笔只试过第一步（写失败），第二步的字从没发出去。
    expect(statusPatches(sent)).toEqual([]);
    expect(textWrites(sent).length).toBeGreaterThan(0);
    for (const one of textWrites(sent)) expect(one.body ?? "").not.toContain("檐下还在滴水");
  });
});

describe("一起采纳 · 按钮一出现就点（同一拍）", () => {
  /*
    全量 verify 里「第二步单独判……两条都落盘」三次偶发红，签名是 `expected [] to deeply equal ['a', 'b']`——一条状态 PATCH 都没发。
    ~~判断是整条链在负载下 5 秒走不完~~：量过，负载到 74 整条链也只要 150–330 毫秒（全量 verify 里面那一次 183 毫秒）；链根本没
    开始走。

    它等的那件事：面板把清单抄进 `latest.current`（「一起采纳」读的就是它）是**提交之后的被动 effect**，而这颗按钮是那次提交画
    出来的。测试看见按钮就点（`waitFor` 靠 MutationObserver，微任务），负载下被动 effect 被挤到后面——点下去那一刻清单还是空的，链停在
    「这一条已经不在变更清单上了」。产品竞态，不是测试写法：改在 `ChangeListPanel`（`useLayoutEffect`）。

    这一条把那一拍钉死：卡 b 那颗按钮**一插进 DOM 就在同一拍点**（MutationObserver 的回调里点，被动 effect 还没轮到）。
  */
  it("链照样按提议次序走完，两条都记已采纳，不停在「这一条已经不在变更清单上了」", async () => {
    const sent = stub(pair());
    open();
    await waitFor(() => expect(sameSpotRow()).not.toBeNull());
    let clicked = false;
    const observer = new MutationObserver(() => {
      if (clicked) return;
      const b = card("b");
      const together = b === null ? null : within(b).queryByRole("button", { name: TOGETHER });
      if (together === null) return;
      clicked = true;
      together.click();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      fireEvent.click(within(sameSpotRow() as HTMLElement).getByRole("button", { name: "展开这 2 条" }));
      await waitFor(() => expect(clicked).toBe(true));
    } finally {
      observer.disconnect();
    }
    await waitFor(() => expect(statusPatches(sent)).toEqual(["a", "b"]));
    expect(card("b")?.textContent ?? "").not.toContain("一起采纳停在");
  });
});

describe("一起采纳 · 写入回包早于下一帧渲染", () => {
  /*
    写那几趟同轮就回（fe-writeq）：从前面板要先看见「保存中」、再看见「已保存」才让链往下走，两次状态并成一次渲染时链停在
    第 1 步、卡一直 busy。现在每一步等的是写入链交回来的落定（`settleWork`）。
  */
  it("两条照样按次序都落盘、都已采纳", async () => {
    const sent = stub(pair(), { sameTurn: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    await waitFor(() => expect(statusPatches(sent)).toEqual(["a", "b"]));
    const writes = textWrites(sent).map((one) => JSON.parse(one.body ?? "{}")["text"] as string);
    expect(writes[writes.length - 1].startsWith(SECOND)).toBe(true);
    await waitFor(() => expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
  });

  it("第一步写失败：照样停在第 1 步、说清楚，不许挂在半空", async () => {
    const sent = stub(pair(), { sameTurn: true, textWriteFails: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    await waitFor(
      () =>
        expect(
          within(card("b") as HTMLElement).getByText(
            "一起采纳停在第 1 步：这一步没有写进作品、也没有记成已采纳。第 2 步没有写。",
          ),
        ).toBeInTheDocument(),
    );
    expect(statusPatches(sent)).toEqual([]);
    for (const one of textWrites(sent)) expect(one.body ?? "").not.toContain("檐下还在滴水");
  });
});

/*
  胶囊上的「应用」（C 的另一半）：胶囊调的是面板登记上来的那只 `LiveDeckHandle.adopt`（`session.tsx` 的 `liveDeck`）。

  **真挂载点上胶囊停不到这种卡**：live 那一队只收主界面上定位得住的条目（`liveMode.ts`「定位不住的不进队列」），而这一步
  要改的那句话还不在正文里。所以这一段在「只画一条」的面板这一层验——产品给每张卡挂的就是这一层（`ChangeListTab` →
  `ChangeListPanel onlyItemId`，`liveDeck` 就是 `session.registerLiveDeck`），只是外面没包 `VariantA`。
*/
describe("胶囊停在这种卡上时，「应用」就是这一下（同一个 decideCard）", () => {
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

  it("登记给胶囊的那一只 adopt 调的是 decideCard，主意和卡上那颗按钮一模一样", async () => {
    stub(pair());
    // 这一条只问分派给了谁：写永远不落定，链停在第一步，不往下发 PATCH。
    const settleWork = vi.fn(() => new Promise<boolean>(() => {}));
    const handles = new Map<string, LiveDeckHandle>();
    render(
      <ChangeListPanel
        threadId="chapter:c3"
        onlyItemId="b"
        sameSpot={["a", "b"]}
        work={workTextOf(work, {})}
        undoWork={NO_UNDO_WORK}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        applyToWork={async () => true}
        settleWork={settleWork}
        saveStatus="idle"
        activity={0}
        preview={{ itemId: null, toggle: () => {}, clear: () => {} }}
        liveDeck={(handle) => {
          handles.set(handle.itemId, handle);
          return () => {};
        }}
      />,
    );
    await screen.findByRole("button", { name: TOGETHER });
    /*
      **卡上那颗按钮画出来，和它登记给胶囊，是两拍**：按钮在那一次提交里就进了 DOM，登记在那次提交之后才跑的 effect 里（`LiveDeckSlot`）。
      `findByRole` 看见按钮就回来（它盯的是 DOM 变化），testing-library 再垫一个 `setTimeout(0)`；React 那一拍 effect 排在调度器
      自己的任务里，平时抢在前面，满负载时两者先后会翻——那时表里还没有 `b`（或者还是上一次提交登记的那一只）。~~取到就用、
      `expect(handle?.adopt).not.toBeNull()`~~：`undefined` 也过得了这一句，`adopt?.()` 什么都不调，红在下面「调了 1 次」上。

      所以等登记**真到了**再取：表里的 `b` 带着一只能调的 `adopt`；再让 React 把手上的活做完（`act`），表里那一只就是眼前这张卡
      同一次提交登记的——下面「两处递的是同一双手」比的才是同一次渲染的手。
    */
    await waitFor(() => expect(handles.get("b")?.adopt).toEqual(expect.any(Function)));
    await act(async () => undefined);
    const handle = handles.get("b") as LiveDeckHandle;

    handle.adopt?.();
    expect(vi.mocked(decideCard)).toHaveBeenCalledTimes(1);
    const fromCapsule = vi.mocked(decideCard).mock.calls[0];
    expect(fromCapsule[1]).toMatchObject({ id: "b" });
    expect(fromCapsule[2]).toEqual({ kind: "adoptTogether", itemIds: ["a", "b"] });

    vi.mocked(decideCard).mockClear();
    fireEvent.click(screen.getByRole("button", { name: TOGETHER }));
    const fromCard = vi.mocked(decideCard).mock.calls[0];
    expect(fromCard[2]).toEqual(fromCapsule[2]);
    /*
      两处的手是同一个面板的：主意分派给的是同一个面板。~~同一双手（`toBe`）~~——2026-10-11 起卡上递的是 `cardHands`：应用 / 放弃 / 一起采纳
      先报给 live、再交给同一个面板那一只（作者：「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）。~~其余几只原样就是
      胶囊那一双，比没包的那一只（`fromCard[0].undo` toBe `fromCapsule[0].undo`）~~——2026-10-14 起卡上五只都先报一声「作者对这张卡动手了」
      （`onCardTouched`，作者：「点击具体卡片时，停止 live mode 轮播」），一只没包的都不剩了。「同一个面板」改由下面那一句证：两下起的两条
      「一起采纳」的链，都停在**这一个面板**的 `settleWork` 上。
    */
    expect(fromCard[0]).not.toBe(fromCapsule[0]);
    /*
      **两下各起了一条「一起采纳」的链，等它们都停稳了再收尾。** 每一条先打「应用变更前」那个点（桩里非 GET 晚 20ms 回），再写、
      再在 `settleWork` 那里停住，紧跟着还有一下 `setAwaiting`。~~断言完就收尾~~：链比用例活得久——量过 20 次，用例结束那一刻两条链
      一条都还没走到 `settleWork`；量过一次时间，是这一份的 `afterAll` 之后约 55ms 才走到。整套跑满时那一刻 jsdom 已经拆了，
      `setAwaiting` 撞上 `window is not defined`，成了 vitest 的 Unhandled Rejection，verify 红（10-07 门槛第 1 遍）。
      `settleWork` 被调过两次 = 两条链都停在了它上面（这一个面板的那一只，上面「同一个面板」靠的就是它），之后再没有别的动静。
    */
    await waitFor(() => expect(settleWork).toHaveBeenCalledTimes(2));
  });
});

/**
 * 卡上这颗按钮也报给 live（作者 2026-10-11：「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」；CONTROL：卡上要是也有批量
 * 按钮，照 `adoptTogether` 那一路同样处理）：按下去报一次是哪几条（`onCardTogether`），走完 / 停下叫回来一声——跳去哪由会话那一层照
 * 胶囊 ✓✓ 那一路走（`session.tsx` 的 `afterTogether`，`live-auto-next.test.tsx` 断着它）。**停下那一句照旧挂在这张卡上**：叫回来那一声
 * 不是 `onEnd`，不把那一句接走。
 */
describe("卡上「连同它依赖的那几条一起采纳」报给 live", () => {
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

  it("按下去报一次这几条；停下时叫回来那一声带着停在哪，停下那一句照旧挂在卡上", async () => {
    stub(pair());
    const watch = vi.fn();
    const onCardTogether = vi.fn((_itemIds: readonly string[]) => watch);
    render(
      <ChangeListPanel
        threadId="chapter:c3"
        onlyItemId="b"
        sameSpot={["a", "b"]}
        // 作品这一份不跟着写变：第一步写完，第二步对着的还是旧正文、判「找不到」——停在第 2 步。
        work={workTextOf(work, {})}
        undoWork={NO_UNDO_WORK}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        applyToWork={async () => true}
        settleWork={async () => true}
        saveStatus="idle"
        activity={0}
        preview={{ itemId: null, toggle: () => {}, clear: () => {} }}
        onCardTogether={onCardTogether}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: TOGETHER }));
    expect(onCardTogether).toHaveBeenCalledTimes(1);
    expect(onCardTogether).toHaveBeenCalledWith(["a", "b"]);

    // 变异点：卡上那一路的 `adoptTogether` 不把叫回来那一只带进去，这里一次都等不到。
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    expect(watch.mock.calls[0][0]).toMatchObject({ written: ["a"], stop: { index: 1 } });
    expect(screen.getByText(/^一起采纳停在第 2 步：/)).toBeInTheDocument();
  });
});
