import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANNOT_ADOPT } from "../agent/aiDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { liveNextPending } from "../liveMode";
import { manuscriptParagraphRanges } from "../manuscript";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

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

/** 五轮五条，互不重叠：队列里第 1–5 处就是 a–e，对话里每一轮底下一张卡。 */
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
    return rewrite("abcde"[index], `s${index + 1}`, anchor, text);
  });
}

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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/decisions/")) return json({ accepted: accept(reported++) });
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
      return json({ revision: 1 });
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
    const wrote = calls.findIndex((call) => call.method === "PUT" && JSON.stringify(call.body).includes("被雨气浸透了半边"));
    const recorded = calls.findIndex((call) => call.method === "PATCH" && call.url.endsWith("/change-items/b/status"));
    expect(wrote, "正文没写进去").toBeGreaterThan(-1);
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

  it("卡上没有「应用」（原文里找不到要改的那一句）：不按，报 CANNOT_ADOPT", async () => {
    const items = [...five().slice(0, 4), rewrite("e", "s5", "第三章里没有这一句", "改成什么都行")];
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
 * 卡上判成「原文已变」、那一颗是「覆盖应用」的（EXP-BATCH2 单 2 · H1 (c)，合同 `contracts/no-overwrite.json` 的 `needsAuthor` / `miss`）：AI 说「可以」也不替作者按，
 * 报回去那一笔带 `code: "needs_author"`、why 是卡上那一句（后端认 code，回给模型合同里那一句，be 那一半测）。这里一条记着原文的段号正文提议（不在采纳搬到
 * 后端的名单里，前端那只手）；~~一条计划节点正文也走这只手~~——计划节点正文第 3 批搬到了后端（单子 order-adopt-b3），原文已变由后端在工具里回
 * `needs_author`（`backend/tests/test_adopt_b3.py`），这只手对它不按、也不报。~~照样按「仍然应用」~~：作者后来改的字一句「可以」就没了。
 */
describe("原文已变（卡上「覆盖应用」）：AI 说「可以」也不替作者按，报回去带 needs_author", () => {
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

  it("一条段号正文、一条计划节点正文，作者都在提议之后改过：卡没被应用、还是待处理，作品没写；正文那一笔报回去带 needs_author、why 是卡上那一句，计划节点正文（名单里的类）这只手不按也不报", async () => {
    const items = [paragraphDrift(), nodeBodyDrift()];
    const calls = stub(items);
    const session = open();
    await listed(2);
    act(() => session().noteAiDecision(THREAD, "call-1", ["p", "n"]));
    await waitFor(() => expect(reports(calls)).toHaveLength(1));
    await tick();
    await tick();
    expect(statusOf(items)).toEqual(["p:pending", "n:pending"]);
    // 「开着哪条」那一笔（`PUT /agent/open-thread`，单 32：进到新对话界面那一下就写）只进协作库、不写作品，不算。
    expect(calls.filter((call) => (call.method === "PUT" && !call.url.endsWith("/agent/open-thread")) || (call.method === "PATCH" && call.url.includes("/change-items/")))).toEqual([]);
    expect(reports(calls).map((one) => one.body)).toEqual([
      { itemId: "p", why: "第 1 段在提议之后改过。按「覆盖应用」会换掉现在的第 1 段，改过的字也会一起换掉。", code: "needs_author" },
    ]);
    // 名单里的类（计划节点正文）：后端在工具里自己判、自己回 needs_author，这只手不碰它——不按（没有 adopt）、不报。
    expect(calls.filter((call) => call.url.endsWith("/change-items/adopt"))).toEqual([]);
    expect(reports(calls).every((one) => one.url.includes("/decisions/call-1"))).toBe(true);
  });

  /*
    报在后端登记「在等」之前（HAND30，be-cardtime gate-1 的 trace）：这一头在参数到齐时就看见那一次调用、当场报，后端要等工具开跑才登记，回
    `{accepted: false}`、不记。~~报一次、回包不看~~：后端白等 30 秒，回给模型「作者那边 30 秒内没有执行」。这一次调用还在等就再报，收下了就停。
  */
  it("报回去那一笔后端没收下（还没登记在等）、这一次调用还在等：再报一次，收下了就停（HAND30）", async () => {
    const calls = stub([paragraphDrift()], [], (nth) => nth > 0);
    const session = open();
    await listed(1);
    act(() => session().noteAiDecision(THREAD, "call-1", ["p"], () => true));
    await waitFor(() => expect(reports(calls)).toHaveLength(2));
    await tick();
    await tick();
    expect(reports(calls)).toHaveLength(2);
    expect(reports(calls).map((one) => one.body?.code)).toEqual(["needs_author", "needs_author"]);
  });

  it("这一次调用已经有结果了（不在等）：后端回没收下也不再报", async () => {
    const calls = stub([paragraphDrift()], [], () => false);
    const session = open();
    await listed(1);
    act(() => session().noteAiDecision(THREAD, "call-1", ["p"], () => false));
    await waitFor(() => expect(reports(calls)).toHaveLength(1));
    await tick();
    await tick();
    expect(reports(calls)).toHaveLength(1);
  });
});
