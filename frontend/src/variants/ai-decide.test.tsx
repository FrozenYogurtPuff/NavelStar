import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANNOT_ADOPT } from "../agent/aiDecisions";
import { needsAuthorOf } from "../agent/needsAuthor";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { liveNextPending } from "../liveMode";
import { manuscriptParagraphRanges } from "../manuscript";
import { beatStructureNow } from "../manuscriptStructure";
import { SessionProvider, useSession, type Session } from "../session";
import { manuscriptOf, plannedBeatSplit } from "../structureSplit.testkit";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * AI 照作者的话采纳之前的提议（作者 2026-10-11：「ai交互应该可以调用工具放弃或采纳之前的proposal……」），前端那一半的会话这一层
 * （`session.noteAiDecision`，CONTROL 10-11 定的判据）：
 *
 * - **走没包的那只手**：替 AI 按「应用」用的是登记表里那一条的入口（同侧栏卡上那两颗），不是胶囊 ✓ 那一层——落定之后 live 光标原地
 *   不动，胶囊停在那一条上就换成已应用。`afterDecision` 是会话里的闭包，探针打在它落定时唯一调的那个模块函数上（`liveMode` 的
 *   `liveNextPending`，全会话只有那一处调它）；对照那一条（作者自己在卡上按）证明这只探针咬得住。
 * - **卡没画出来照样成**：那一轮切到「过程」、预览没开，登记表里没有它；AI 的采纳在等时兜底面板（`LiveDeckHost`）挂上、登记、做完卸掉。
 * - **没成报回去**：把停下那一句报给后端那一次调用（`POST /agent/threads/{id}/decisions/{call}`）；卡上照旧是作者自己点失败时那一句。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + live 卡），网络换成桩（同 `live-card-decide.test.tsx`）：状态、采纳记录真记下来。
 */

vi.mock("../liveMode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../liveMode")>();
  return { ...actual, liveNextPending: vi.fn(actual.liveNextPending) };
});

afterEach(restoreScrollProbe);

const THREAD = "chapter:c3";

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 「未拆的信」(b5) 此刻的范围：夹具按段落对齐过（`placeBeats`），不是种子里写的 [28, 96)。 */
const b5 = (() => {
  const found = work.chapters.find((item) => item.id === "c3")?.beats.find((beat) => beat.id === "b5")?.range;
  if (found === undefined || found === null) throw new Error("fixture broken: 第 3 章没有安放好的 b5");
  return found;
})();
const SPLIT_OFFSET = b5.start + 10;
const B5_SPLIT_BEFORE = (() => {
  const found = beatStructureNow(manuscriptOf(work), "c3", ["b5"]);
  if (found === null) throw new Error("fixture broken: 现算不出 b5 的结构");
  return found;
})();
const B5_SPLIT_AFTER = plannedBeatSplit(B5_SPLIT_BEFORE, "b5", SPLIT_OFFSET, "b5b", "拆出后半");

/**
 * 拆第 3 章一拍（`beat.split`，第 6 批，还在采纳搬到后端名单外）：替 AI 按「应用」的还是前端那只手，写的是 `POST /beats/b5/split`。
 * ~~改节拍范围（`beat.range`）~~第 5 批搬到了后端（单子 order-adopt-b5）。
 */
function beatSplitItem(id: string, setId: string, over: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    ...rewrite(id, setId, "", ""),
    kind: "beat.split",
    target: { beatId: "b5" },
    payload: {
      beatId: "b5",
      newBeatId: "b5b",
      offset: SPLIT_OFFSET,
      newTitle: "拆出后半",
      preview: { before: B5_SPLIT_BEFORE, after: B5_SPLIT_AFTER },
    },
    base: B5_SPLIT_BEFORE,
    ...over,
  };
}

/**
 * 五轮五条，互不重叠：队列里第 1–5 处就是 a–e，对话里每一轮底下一张卡。
 *
 * AI 替它按的那一条（b）是拆节拍（第 6 批，名单外）：~~节拍范围~~第 5 批、~~正文替换~~第 4 批搬到了后端，AI 的采纳后端在工具里就做了，这只手
 * 不按它们（`aiDecisions.ts`）；「这只手按的是没包的那一只、光标不跳」只剩名单外的类问得出来。别的四条照旧是正文替换，只占队列里的位置。
 */
function five(): ChangeItemView[] {
  const anchors: [string, string][] = [
    ["雨落到第三更才停", "雨下到三更才歇"],
    ["被潮气浸透一角", "被雨气浸透了半边"],
    ["浆色也对不上", "浆色怎么也仿不出来"],
    ["南市方向有火光", "南边坊里有火光"],
    ["远处隐约的铜铃声", "远处隐隐的铜铃"],
  ];
  return anchors.map(([anchor, text], index) => {
    if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
    return index === 1 ? beatSplitItem("b", "s2") : rewrite("abcde"[index], `s${index + 1}`, anchor, text);
  });
}

/** 拆 b5 那一笔（前端那只手写进作品的那一下）。 */
const isSplitWrite = (call: Call) =>
  call.method === "POST" && call.url.endsWith("/beats/b5/split") && call.body?.["newBeatId"] === "b5b";

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: THREAD,
    roundId: `r${index + 1}`,
    createdAt: `2026-10-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { method: string; url: string; body: Record<string, unknown> | null };

/**
 * `refuse`：这几条记状态那一趟 PATCH 回 500——作品写进去了、状态没记上（卡上说 `STRANDED` 那一句），也就是没采纳成。
 * `accept`：报「没采纳成」的第几笔（0 起）后端收不收（`{accepted}`），缺省一律收——收不下是后端那一次调用还没登记在等（HAND30）。
 */
function stub(items: ChangeItemView[], refuse: readonly string[] = [], accept: (nth: number) => boolean = () => true): Call[] {
  const sets = setsOf(items);
  const calls: Call[] = [];
  let reported = 0;
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/decisions/")) return json({ accepted: accept(reported++) });
      if (method === "POST" && url.endsWith("/beats/b5/split")) {
        return json({ revision: backend.bump(), before: B5_SPLIT_BEFORE, after: B5_SPLIT_AFTER });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-10-11T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && method === "PATCH" && refuse.includes(target.id)) {
          return json({ detail: "数据库正忙" }, 500);
        }
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as ChangeItemView["application"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
  return calls;
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => screen.queryByRole("group", { name: "审阅提议导航" })?.querySelector("[data-live-count]")?.textContent ?? null;
const tone = () => document.querySelector("[data-live-tone]")?.getAttribute("data-live-tone") ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
/** 放空一拍：该落定的都落定了，再看光标有没有被谁拽走。 */
const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
const reports = (calls: readonly Call[]) =>
  calls.filter((call) => call.method === "POST" && call.url.includes("/decisions/")).map((call) => ({ url: call.url, body: call.body }));

function card(itemId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
}

async function listed(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
}

async function enter(n: number) {
  await listed(n);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("AI 照作者的话采纳（decide_proposals，作者 2026-10-11）：会话替它按「应用」", () => {
  it("预览开着、光标停在那一条上：写成之后光标原地不动、那一格换成已采纳；afterDecision 没走（模块探针）", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    await step("2/5");
    vi.mocked(liveNextPending).mockClear();
    act(() => session().noteAiDecision(THREAD, "call-1", ["b"]));
    await waitFor(() => expect(statusOf(items)[1]).toBe("b:adopted"));
    await tick();
    // 变异点：AI 走包过的那只手（`session.liveDeckFor` / 胶囊 ✓ 那一层），这里光标跳到 3/5、探针被调过。
    expect(position()).toBe("2/5");
    expect(tone()).toBe("adopted");
    expect(vi.mocked(liveNextPending)).not.toHaveBeenCalled();
  });

  it("对照：同一处作者自己在卡上按「应用」——探针被调、光标跳到下一条（这只探针咬得住）", async () => {
    const items = five();
    stub(items);
    open();
    await enter(5);
    await step("2/5");
    vi.mocked(liveNextPending).mockClear();
    const found = card("b");
    if (found === null) throw new Error("对话里没有 b 那张卡");
    await waitFor(() => expect(within(found).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(found).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("3/5"));
    expect(vi.mocked(liveNextPending)).toHaveBeenCalled();
  });

  it("卡没画出来（那一轮切到「过程」）、预览没开：AI 采纳照样成——兜底面板挂上、登记、做完卸掉", async () => {
    const items = five();
    const calls = stub(items);
    const session = open();
    await listed(5);
    fireEvent.click(within(sidebar()).getAllByRole("tab", { name: /^过程 · / })[1]);
    await waitFor(() => expect(card("b")).toBeNull());
    await tick();
    expect(session().liveDeckFor("b")).toBeNull();
    act(() => session().noteAiDecision(THREAD, "call-2", ["b"]));
    expect(session().aiAdopting).toBe(true);
    // 变异点：兜底面板只在预览开着时挂（不看 `aiAdopting`），登记表里一直没有 b，这里等不到。
    await waitFor(() => expect(statusOf(items)[1]).toBe("b:adopted"));
    // ~~写正文那一笔 PUT / 改节拍范围那一笔 PATCH~~：第 4、5 批搬到了后端，b 换成了第 6 批名单外的拆节拍，先写的是拆节拍那一笔。
    const wrote = calls.findIndex(isSplitWrite);
    const recorded = calls.findIndex((call) => call.method === "PATCH" && call.url.endsWith("/change-items/b/status"));
    expect(wrote, "拆节拍没写进去").toBeGreaterThan(-1);
    expect(wrote).toBeLessThan(recorded);
    await waitFor(() => expect(session().aiAdopting).toBe(false));
    await tick();
    // 卸掉了：卡还折在「过程」底下，登记表里又没有 b 了。预览也没被拽开。
    expect(session().liveDeckFor("b")).toBeNull();
    expect(position()).toBeNull();
    expect(reports(calls)).toEqual([]);
  });

  it("没采纳成：把停下那一句报给后端那一次调用；卡上和作者自己点失败时一字不差", async () => {
    // 先让作者自己在卡上按一次（同一个场景：记状态那一趟回 500），记下那张卡落定之后写着什么。
    const byAuthor = five();
    const authorCalls = stub(byAuthor, ["b"]);
    open();
    await listed(5);
    const authorCard = card("b");
    if (authorCard === null) throw new Error("对话里没有 b 那张卡");
    await waitFor(() => expect(within(authorCard).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(authorCard).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(authorCalls.some((call) => call.method === "PATCH" && call.url.endsWith("/change-items/b/status"))).toBe(true));
    await tick();
    const authorSays = card("b")?.textContent ?? "";
    cleanup();

    const items = five();
    const calls = stub(items, ["b"]);
    const session = open();
    await listed(5);
    act(() => session().noteAiDecision(THREAD, "call-3", ["b"]));
    await waitFor(() => expect(reports(calls)).toHaveLength(1));
    expect(reports(calls)).toEqual([
      {
        url: expect.stringMatching(/\/agent\/threads\/chapter%3Ac3\/decisions\/call-3$/) as unknown as string,
        body: { itemId: "b", why: "这一步没有写进作品、也没有记成已采纳" },
      },
    ]);
    expect(statusOf(items)[1]).toBe("b:pending");
    await tick();
    expect(authorSays).not.toBe("");
    expect(card("b")?.textContent).toBe(authorSays);
  });

  it("卡上没有「应用」（要拆的那一拍已经不在了）：不按，报 CANNOT_ADOPT", async () => {
    // ~~原文里找不到要改的那一句（正文替换）/ 要改范围的那一拍不在了~~：第 4、5 批搬到了后端，这只手对它们不按也不报；换成名单外的拆节拍，那一拍不在了。
    const items = [
      ...five().slice(0, 4),
      beatSplitItem("e", "s5", {
        target: { beatId: "b9" },
        payload: { beatId: "b9", newBeatId: "b9b", offset: SPLIT_OFFSET, newTitle: "拆出后半", preview: { before: B5_SPLIT_BEFORE, after: B5_SPLIT_AFTER } },
      }),
    ];
    const calls = stub(items);
    const session = open();
    // 对不上的那一条不算待处理（面板上那个数是 4），等它那张卡画出来、登记上。
    await waitFor(() => expect(card("e")).not.toBeNull());
    await tick();
    expect(session().liveDeckFor("e")?.adopt).toBeNull();
    act(() => session().noteAiDecision(THREAD, "call-4", ["e"]));
    await waitFor(() => expect(reports(calls)).toHaveLength(1));
    expect(reports(calls)[0]?.body).toEqual({ itemId: "e", why: CANNOT_ADOPT });
    expect(calls.some((call) => call.method === "PATCH" && call.url.endsWith("/change-items/e/status"))).toBe(false);
  });
});

/**
 * 原文已变（EXP-BATCH2 单 2 · H1）与 HAND30 报失败重试：
 * - 第 5 批之后，所有判成 `drifted` 仍给「覆盖应用」的类（正文、计划节点正文、节拍范围……）全部搬到了后端，原文已变由后端在工具里自己回 `needs_author`
 *   （`backend/tests/test_adopt_b3.py` / `test_adopt_b4.py` / `test_adopt_b5_moves.py`），前端这只手对它们既不按也不报；
 * - 名单外剩下的拆 / 合四类（第 6 批）原文已变时不给「覆盖应用」（`adopt === null`），这只手照旧经同一条 `reportUntilHeard` 通道报 `CANNOT_ADOPT`（HAND30）。
 *   `adoptForAi` 带 `needs_author` 报回去那一段单测在 `agent/aiDecisions.test.ts` 里继续钉着。
 */
describe("原文已变：名单里的类这只手不碰；名单外报失败走 reportUntilHeard（HAND30）", () => {
  const first = chapterText.slice(0, manuscriptParagraphRanges(chapterText)[0].to);

  /** 「替换第 1 段」，记下的原文是作者改之前那一版（现在的第 1 段已经和它不一样了）。 */
  function paragraphDrift(): ChangeItemView {
    return {
      ...rewrite("p", "s1", "", "改写过的第一段。"),
      target: {
        chapter_id: "c3",
        replace_from: 1,
        replace_to: 1,
        head: [...first].slice(0, 12).join(""),
        // 提议那一刻第 1 段末尾是另一句（作者后来改掉了）。
        paragraph_texts: [`${first.slice(0, -1)}，提议那一刻还在的半句。`],
      },
    };
  }

  /** 计划节点 n1 的正文：提议那一刻是另一版（base），作者后来改成了现在这样。 */
  function nodeBodyDrift(): ChangeItemView {
    return {
      ...rewrite("n", "s2", "", ""),
      kind: "plan.node.body",
      target: { id: "n1" },
      payload: { description: "AI 给的新正文。" },
      base: { exists: true, body: "提议那一刻的正文。" },
    };
  }

  /** 「未拆的信」(b5) 的范围（第 5 批搬到后端）：提议那一刻起点早 10 个字，作者后来拖成了现在这样。 */
  function rangeDrift(): ChangeItemView {
    return {
      ...rewrite("r", "s3", "", ""),
      kind: "beat.range",
      target: { beatId: "b5" },
      payload: { beatId: "b5", rangeStart: b5.start, rangeEnd: b5.end - 20 },
      base: { chapterId: "c3", rangeStart: b5.start - 10, rangeEnd: b5.end },
    };
  }

  /** 名单外的拆节拍（第 6 批），那一拍已经不在了：卡上没有「应用」，`adoptForAi` 经 `reportUntilHeard` 报 `CANNOT_ADOPT`。 */
  function missingSplit(): ChangeItemView {
    return beatSplitItem("m", "s4", {
      target: { beatId: "b9" },
      payload: { beatId: "b9", newBeatId: "b9b", offset: SPLIT_OFFSET, newTitle: "拆出后半", preview: { before: B5_SPLIT_BEFORE, after: B5_SPLIT_AFTER } },
    });
  }

  it("段号正文、计划节点正文、节拍范围（均已搬到后端）原文已变：卡上照旧标原文已变，前端这只手对它们既不按也不报，作品和清单都不动", async () => {
    const items = [paragraphDrift(), nodeBodyDrift(), rangeDrift()];
    const calls = stub(items);
    const session = open();
    await listed(3);
    expect(needsAuthorOf(rangeDrift(), workTextOf(work, {}), undefined)).toBe("已经变过 · 范围");
    act(() => session().noteAiDecision(THREAD, "call-1", ["p", "n", "r"]));
    await tick();
    await tick();
    expect(statusOf(items)).toEqual(["p:pending", "n:pending", "r:pending"]);
    expect(
      calls.filter(
        (call) =>
          (call.method === "PUT" && !call.url.endsWith("/agent/open-thread")) ||
          (call.method === "PATCH" && (call.url.includes("/change-items/") || call.url.includes("/beats/"))),
      ),
    ).toEqual([]);
    expect(calls.filter((call) => call.url.endsWith("/change-items/adopt"))).toEqual([]);
    expect(reports(calls)).toEqual([]);
  });

  /*
    报在后端登记「在等」之前（HAND30，be-cardtime gate-1 的 trace）：这一头在参数到齐时就看见那一次调用、当场报，后端要等工具开跑才登记，回
    `{accepted: false}`、不记。~~报一次、回包不看~~：后端白等 30 秒，回给模型「作者那边 30 秒内没有执行」。这一次调用还在等就再报，收下了就停。
  */
  it("报回去那一笔后端没收下（还没登记在等）、这一次调用还在等：再报一次，收下了就停（HAND30）", async () => {
    // ~~段号正文 / 节拍范围~~：第 4、5 批搬到了后端，这只手不报它们；换成名单外的拆节拍。
    const calls = stub([missingSplit()], [], (nth) => nth > 0);
    const session = open();
    await waitFor(() => expect(card("m")).not.toBeNull());
    await tick();
    act(() => session().noteAiDecision(THREAD, "call-1", ["m"], () => true));
    await waitFor(() => expect(reports(calls)).toHaveLength(2));
    await tick();
    await tick();
    expect(reports(calls)).toHaveLength(2);
    expect(reports(calls).map((one) => one.body)).toEqual([
      { itemId: "m", why: CANNOT_ADOPT },
      { itemId: "m", why: CANNOT_ADOPT },
    ]);
  });

  it("这一次调用已经有结果了（不在等）：后端回没收下也不再报", async () => {
    const calls = stub([missingSplit()], [], () => false);
    const session = open();
    await waitFor(() => expect(card("m")).not.toBeNull());
    await tick();
    act(() => session().noteAiDecision(THREAD, "call-1", ["m"], () => false));
    await waitFor(() => expect(reports(calls)).toHaveLength(1));
    await tick();
    await tick();
    expect(reports(calls)).toHaveLength(1);
  });
});
