import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeListPanel } from "../agent/ChangeListPanel";
import { decideCard, type LiveDeckHandle } from "../agent/cardDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork } from "../changeList";
import { work } from "../fixture";
import { RESPONSE_SHAPE, textBackend, type TextBackend } from "../test-fixtures/textBackend";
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
      versionRootId: "a",
      versionNumber: 1,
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
      versionRootId: "b",
      versionNumber: 1,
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
    /**
     * 正文写不进去：后端写进作品那一步出错（替身的 `refuse` 给 `write_failed`，一字不写、停在这一条）。~~`PUT /chapters/c3/text` 回 500~~——
     * 正文采纳搬到了后端（第 4 批，单子 order-adopt-b4），页面不再自己 PUT。
     */
    textWriteFails?: boolean;
    /** 写作品那几趟同轮就回：回包抢在 React 下一次渲染之前落地（`change-apply.test.tsx` 里「写入回包早于下一帧渲染」那一组）。 */
    sameTurn?: boolean;
  } = {},
): { sent: Sent[]; backend: TextBackend } {
  const sent: Sent[] = [];
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" },
  ];
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work, options.textWriteFails === true ? { refuse: () => "write_failed" } : {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      // 替身答的那几趟（`POST …/adopt` 等）也记下来：采纳的先后照它们的 `itemIds` 看（第 4 批）。
      sent.push({ url, method, body: raw });
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）；`POST …/adopt` 也是写作品那一趟。
      if (method !== "GET" && options.sameTurn !== true) await new Promise((resolve) => setTimeout(resolve, 20));
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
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
      return json({ revision: backend.bump() });
    }),
  );
  return { sent, backend };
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

/*
  ~~`textWrites`（`PUT /chapters/c3/text` 那几趟）、`statusPatches`（`PATCH …/status` 那几条的 id）~~：正文采纳搬到了后端（第 4 批，单子 order-adopt-b4），
  判、写、记一趟在后端做完。采纳的先后照 `POST /change-items/adopt` 那几趟的 `itemIds` 看（一起采纳逐条调，一趟一条），写成了什么照后端那本书看。
*/
const adoptRequests = (sent: Sent[]) =>
  sent
    .filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))
    .flatMap((one) => (JSON.parse(one.body ?? "{}") as { itemIds?: string[] }).itemIds ?? []);
/** 后端那本书里第 3 章的正文（替身写的就是它）。 */
const bookText = (backend: TextBackend) => backend.book.chapters.find((one) => one.id === "c3")?.text ?? "";
/** 一起采纳停在第 1 步时卡上那一句：为什么照后端回的 `why`（写进作品那一步没成，`RESPONSE_SHAPE.sentences.writeFailed`）。 */
const STOPPED_AT_FIRST = `一起采纳停在第 1 步：${RESPONSE_SHAPE.sentences.writeFailed}。第 2 步没有写。`;

describe("连同它依赖的那几条一起采纳（卡上那颗按钮，真挂载点）", () => {
  it("第二步单独判「找不到」、卡上有这颗按钮（第一步没有）；点了按提议次序两条都落盘、都已采纳", async () => {
    const { sent, backend } = stub(pair());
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

    // 按提议次序逐条调后端（第 4 批：~~`PATCH …/status` 的先后~~），一趟一条。
    await waitFor(() => expect(adoptRequests(sent)).toEqual(["a", "b"]));
    /*
      先写第一步、再写第二步：最后落进正文的是第二步写出来的那一句。~~`PUT …/text` 至少两笔、最后一笔以第二步开头~~——正文搬到后端写（第 4 批），
      第二步对着的是第一步写完的那一份（第一步没写成的话它判「找不到」、后端停下），后端那本书最后以第二步那一句开头。
    */
    await waitFor(() => expect(bookText(backend).startsWith(SECOND)).toBe(true));
    await waitFor(() => expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    expect(card("a")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳");
    // 展开着只画表头、不画状态句（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头」），收起来再看那一句。
    fireEvent.click(within(sameSpotRow() as HTMLElement).getByRole("button", { name: "收起" }));
    await waitFor(() =>
      expect(sameSpotRow()?.querySelector("[data-proposal-group-status]")?.textContent).toBe("2 条已采纳"),
    );
  });

  it("第一步没写进去：停下，第二步不写，卡上说停在第 1 步", async () => {
    const { sent, backend } = stub(pair(), { textWriteFails: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    // 停在第 1 步那一句的「为什么」照后端回的（第 4 批：~~「这一步没有写进作品、也没有记成已采纳」~~，前端那一句兜底）。
    await waitFor(() => expect(within(card("b") as HTMLElement).getByText(STOPPED_AT_FIRST)).toBeInTheDocument());
    /*
      一条都没记成已采纳；正文那一笔只试过第一步（写失败），第二步从没发出去。第 4 批：~~`PATCH …/status` 一条都没有、`PUT …/text` 只带第一步的字~~
      ——后端只收到过第一步那一趟、书一个字没动，两张卡都还是待处理。
    */
    expect(adoptRequests(sent)).toEqual(["a"]);
    expect(bookText(backend)).toBe(chapter3);
    expect(bookText(backend)).not.toContain("檐下还在滴水");
    expect(card("a")?.querySelector("[data-settled-tag]")?.textContent).not.toBe("已采纳");
    expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).not.toBe("已采纳");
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
    const { sent } = stub(pair());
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
    // 第 4 批：照 `POST …/adopt` 的先后看（~~`PATCH …/status`~~）；两条都记已采纳。
    await waitFor(() => expect(adoptRequests(sent)).toEqual(["a", "b"]));
    await waitFor(() => expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    expect(card("a")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳");
    expect(card("b")?.textContent ?? "").not.toContain("一起采纳停在");
  });
});

describe("一起采纳 · 写入回包早于下一帧渲染", () => {
  /*
    写那几趟同轮就回（fe-writeq）：从前面板要先看见「保存中」、再看见「已保存」才让链往下走，两次状态并成一次渲染时链停在
    第 1 步、卡一直 busy。现在每一步等的是写入链交回来的落定（`settleWork`）。
  */
  it("两条照样按次序都落盘、都已采纳", async () => {
    const { sent, backend } = stub(pair(), { sameTurn: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    // 第 4 批：先后照 `POST …/adopt`、写成的照后端那本书（~~`PATCH …/status`、最后一笔 `PUT …/text`~~）。
    await waitFor(() => expect(adoptRequests(sent)).toEqual(["a", "b"]));
    await waitFor(() => expect(bookText(backend).startsWith(SECOND)).toBe(true));
    await waitFor(() => expect(card("b")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
  });

  it("第一步写失败：照样停在第 1 步、说清楚，不许挂在半空", async () => {
    const { sent, backend } = stub(pair(), { sameTurn: true, textWriteFails: true });
    open();
    await expanded();
    fireEvent.click(within(card("b") as HTMLElement).getByRole("button", { name: TOGETHER }));

    await waitFor(() => expect(within(card("b") as HTMLElement).getByText(STOPPED_AT_FIRST)).toBeInTheDocument());
    // 第 4 批：后端只收到第一步那一趟、书一个字没动（~~`PATCH …/status` 一条都没有、`PUT …/text` 不带第二步的字~~）。
    expect(adoptRequests(sent)).toEqual(["a"]);
    expect(bookText(backend)).toBe(chapter3);
    expect(bookText(backend)).not.toContain("檐下还在滴水");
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
    // 这一条只问分派给了谁：后端采纳永远不回包，链停在第一步。
    const remoteAdopt = vi.fn(() => new Promise<never>(() => {}));
    const remote = {
      open: (batchId?: string | null) => ({ since: { text: {}, outline: {} }, frozen: new Set<string>(), adopted: 0, lost: false, batchId: batchId ?? null }),
      adopt: remoteAdopt,
      close: async () => true,
      undo: async () => ({ sent: false as const, failure: "unused" }),
      undoBatch: async () => ({ sent: false as const, failure: "unused" }),
      gate: async () => true,
      gateMany: async () => true,
    };
    const handles = new Map<string, LiveDeckHandle>();
    render(
      <ChangeListPanel
        threadId="chapter:c3"
        onlyItemId="b"
        sameSpot={["a", "b"]}
        work={workTextOf(work, {})}
        undoWork={NO_UNDO_WORK}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        remote={remote}
        activity={0}
        preview={{ itemId: null, toggle: () => {}, clear: () => {} }}
        liveDeck={(handle) => {
          handles.set(handle.itemId, handle);
          return () => {};
        }}
      />,
    );
    await screen.findByRole("button", { name: TOGETHER });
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
    expect(fromCard[0]).not.toBe(fromCapsule[0]);
    expect(fromCard[0].undo).toBe(fromCapsule[0].undo);
    await waitFor(() => expect(remoteAdopt).toHaveBeenCalledTimes(2));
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
    const items = pair();
    stub(items);
    const watch = vi.fn();
    const onCardTogether = vi.fn((_itemIds: readonly string[]) => watch);
    const remote = {
      open: (batchId?: string | null) => ({ since: { text: {}, outline: {} }, frozen: new Set<string>(), adopted: 0, lost: false, batchId: batchId ?? null }),
      adopt: async (run: { adopted: number }, itemId: string) => {
        if (itemId === "a") {
          run.adopted += 1;
          return {
            sent: true as const,
            response: {
              revision: 2,
              historyVersionId: "h1",
              stoppedAt: null,
              results: [{ itemId: "a", outcome: "adopted" as const, code: null, why: null, item: { ...items[0], status: "adopted" as const } }],
            },
          };
        }
        return {
          sent: true as const,
          response: {
            revision: 2,
            historyVersionId: null,
            stoppedAt: 1,
            results: [{ itemId: "b", outcome: "refused" as const, code: "target_missing" as const, why: "找不到目标正文", item: items[1] }],
          },
        };
      },
      close: async () => true,
      undo: async () => ({ sent: false as const, failure: "unused" }),
      undoBatch: async () => ({ sent: false as const, failure: "unused" }),
      gate: async () => true,
      gateMany: async () => true,
    };
    render(
      <ChangeListPanel
        threadId="chapter:c3"
        onlyItemId="b"
        sameSpot={["a", "b"]}
        work={workTextOf(work, {})}
        undoWork={NO_UNDO_WORK}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        remote={remote}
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
