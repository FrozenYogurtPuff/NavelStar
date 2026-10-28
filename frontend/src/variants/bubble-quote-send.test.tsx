import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 气泡引用块的发送那一半，走真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-panel-deck.test.tsx`），
 * 判据落在**真的出到线上的那一份** `forwardedProps.quote` 上（作者 10-11）：
 *
 * - 卡那一路——卡上「继续抽卡」写一句 / 不写字、「让 agent 按新原文重出」不写字直接发出去、live 面板上的「继续抽卡」、多选「继续抽卡」逐条
 *   （~~「在此基础上修改」、✎~~，作者 10-11 改名）：都带这一张卡，
 *   字是那张卡头上显示的那个标题（`data-card-title`）；
 * - 方向那一路——点 AI 给的方向、「其他：我自己说」：都带那一块方向（工具调用 id、几个标题连起来）；
 * - 底下输入框发的不带。
 *
 * 这一轮的气泡上画出同一行字（`卡片：<标题>` / `方向：……`），在作者那句话上面。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string, base = chapterText): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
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
    base: { exists: true, chapter_id: "c3", text: base },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
  { id: "s3", threadId: "chapter:c3", roundId: "r3", createdAt: "2026-09-06T00:00:00Z", status: "pending" },
];

/** 三轮三条，互不重叠。`drifted`：第 2 条那一段在它提议之后被改过（「原文已变」，卡上才有「让 agent 按新原文重出」）。 */
function three(drifted = false): ChangeItemView[] {
  const was = chapterText.replace("外面仿得再像", "外面仿得再真");
  if (was === chapterText) throw new Error("fixture broken: 第 3 章里没有「外面仿得再像」");
  return [
    rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s2", "浆色也对不上", "浆色怎么也仿不出来", drifted ? was : chapterText),
    rewrite("c", "s3", "南市方向有火光", "南边坊里有火光"),
  ];
}

const CALL_ID = "call-offer-1";
const DIRECTIONS_LABEL = "收在动作上 / 保留心理";

/** 库里这条对话：三轮各提一条（同 `live-panel-deck`），再一轮给了两个方向（带工具调用 id 的那一种段）。 */
function storedThread(items: ChangeItemView[]) {
  const proposals = storedThreadWithProposals(items.map((entry) => entry.id));
  return {
    rounds: [
      ...proposals.rounds,
      {
        id: "stored-round-directions",
        userMessage: "这一段写得克制一点。",
        segments: [
          { kind: "text", text: "这两个方向你挑一个：" },
          {
            kind: "tool",
            name: "offer_directions",
            args: {
              directions: [
                { id: "d1", title: "收在动作上", note: "不写心理，只留动作和对话。" },
                { id: "d2", title: "保留心理", note: "" },
              ],
            },
            result: { message: "已提供方向" },
            callId: CALL_ID,
          },
        ],
      },
    ],
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(items: ChangeItemView[]): Call[] {
  const calls: Call[] = [];
  let chats = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThread(items));
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        chats += 1;
        const threadId = (init?.headers as Record<string, string> | undefined)?.["x-agent-thread-id"];
        // 晚一点回完：多选「继续抽卡」要等前一轮回完才发下一轮。
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId: `r-${chats}` },
            { type: "RUN_FINISHED", threadId, runId: `r-${chats}` },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/change-items/")) {
        return json(items.find((entry) => url.includes(`/change-items/${entry.id}`)) ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: 1 });
    }),
  );
  return calls;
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

/** 真发了一句话的那几趟 `/agent/chat`：最后那句用户消息、`forwardedProps.quote`（没有这一格是 `undefined`）。 */
const chats = (calls: Call[]) =>
  calls
    .filter((call) => call.url.includes("/agent/chat") && call.body !== null)
    .map((call) => {
      const body = call.body as { forwardedProps?: Record<string, unknown>; messages?: { role: string; content: unknown }[] };
      const last = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
      return { text: last?.content, quote: body.forwardedProps?.["quote"] };
    });

/** 对话里那一条提议的卡（`data-proposed-item-id` 那一层）。 */
const card = (itemId: string) => {
  const found = document.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"]`);
  if (found === null) throw new Error(`对话里没有 ${itemId} 那张卡`);
  return found;
};
/** 那张卡头上显示的标题。 */
const titleOf = (itemId: string) => card(itemId).querySelector("[data-card-title]")?.textContent ?? "";
const cardQuote = (itemId: string) => ({ kind: "card", targetId: itemId, label: titleOf(itemId) });

/** 本次会话里发的那几轮，气泡上的引用块（按先后）。库里读回来的轮没有引用。 */
const liveQuotes = () => [...document.querySelectorAll<HTMLElement>("[data-round-quote]")].map((one) => one.textContent);

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const deck = () => within(screen.getByRole("group", { name: "live mode 导航" })).getByRole("group", { name: /^批阅/ });
// ~~在卡里找（`panel().querySelector`）~~：作者 2026-10-14 胶囊挪到页面顶上，框跟着胶囊走，贴着胶囊条底下浮着（`[data-live-below]`）。
const dialog = () => {
  const found = document.querySelector<HTMLElement>("[data-live-below] [data-live-deck-dialog]");
  if (found === null) throw new Error("胶囊条下面没有开着的框");
  return within(found);
};

async function cardsShown() {
  await waitFor(() => expect(titleOf("c")).not.toBe(""));
  await act(async () => undefined);
}

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
}

describe("气泡引用块 · 卡那一路（都经 onRefine）", () => {
  it("卡上「继续抽卡」（~~「在此基础上修改」~~）写一句发出去：带这张卡（id、卡头上那个标题）；这一轮气泡顶上「卡片：<标题>」，下面是那句话", async () => {
    const calls = stub(three());
    open();
    await cardsShown();
    const title = titleOf("a");
    // 卡头上显示的那个（正文改写那一类，名字是它改的那一章）。
    expect(title).toBe("第3章 青绫纸");

    fireEvent.click(within(card("a")).getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(within(card("a")).getByLabelText("继续抽卡"), { target: { value: "还是个二次元社恐笨蛋宅女" } });
    fireEvent.click(within(card("a")).getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]).toEqual({ text: "还是个二次元社恐笨蛋宅女", quote: { kind: "card", targetId: "a", label: title } });
    await waitFor(() => expect(liveQuotes()).toEqual([`卡片：${title}`]));
    const bubble = document.querySelector<HTMLElement>("[data-round-quote]")?.parentElement as HTMLElement;
    expect(bubble.textContent).toBe(`卡片：${title}还是个二次元社恐笨蛋宅女`);
  });

  it("卡上「继续抽卡」不写字直接发：发的是替作者说的那一句，照样带这张卡、气泡顶上照样「卡片：<标题>」", async () => {
    // CONTROL 10-11：引用那一格只在接 `onRefine` 的那个回调里加，默认那句也经它发——这里守的就是「没写字那一下也走同一个口子」。
    const calls = stub(three());
    open();
    await cardsShown();
    const title = titleOf("a");

    fireEvent.click(within(card("a")).getByRole("button", { name: "继续抽卡" }));
    fireEvent.click(within(card("a")).getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]).toEqual({ text: "换一种写法，重新出一版。", quote: { kind: "card", targetId: "a", label: title } });
    await waitFor(() => expect(liveQuotes()).toEqual([`卡片：${title}`]));
  });

  it("「让 agent 按新原文重出」不写字直接发出去：同样带这张卡", async () => {
    const calls = stub(three(true));
    open();
    await cardsShown();

    fireEvent.click(await within(card("b")).findByRole("button", { name: "让 agent 按新原文重出" }));
    await act(async () => undefined);
    // 卡头上那个标题先记下：发出去以后卡组翻到「正在生成」那一页（单子 order-fe-reroll-version-deck 第 4 条），那张卡的标题就不在屏幕上了。
    const quoted = cardQuote("b");
    fireEvent.click(within(card("b")).getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]?.quote).toEqual(quoted);
    expect(String(chats(calls)[0]?.text)).toContain("外面仿得再像");
    await waitFor(() => expect(liveQuotes()).toEqual([`卡片：${quoted.label}`]));
  });

  it("live 面板上的「继续抽卡」（~~✎~~，胶囊那一颗，同走 decideCard）：带当前那一条", async () => {
    const calls = stub(three());
    open();
    await cardsShown();
    await enter(3);
    const quoted = cardQuote("a");

    fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(dialog().getByLabelText("继续抽卡"), { target: { value: "这段再收一点" } });
    fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]).toEqual({ text: expect.stringContaining("这段再收一点"), quote: quoted });
  });

  it("多选「继续抽卡」（~~✎~~）逐条各发一轮：每一轮带各自那一条", async () => {
    const calls = stub(three());
    open();
    await cardsShown();
    await enter(3);
    fireEvent.click(within(panel()).getByRole("button", { name: "多选" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "全选" }));
    const quoted = ["a", "b", "c"].map(cardQuote);
    fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡选中的 3 条" }));
    fireEvent.change(dialog().getByLabelText("继续抽卡"), { target: { value: "再收一点" } });
    fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(3));
    expect(chats(calls).map((chat) => chat.quote)).toEqual(quoted);
  });
});

describe("气泡引用块 · 方向那一路、底下输入框", () => {
  const block = () => document.querySelector<HTMLElement>(`[data-directions-call="${CALL_ID}"]`) as HTMLElement;
  const directionQuote = { kind: "direction", targetId: CALL_ID, label: DIRECTIONS_LABEL };

  it("点 AI 给的方向、「其他：我自己说」各发一轮：都带那一块（工具调用 id、几个标题连起来）；底下输入框发的不带", async () => {
    const calls = stub(three());
    open();
    await waitFor(() => expect(block()).not.toBeNull());

    fireEvent.click(within(block()).getByRole("button", { name: /^收在动作上/ }));
    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]).toEqual({ text: "按「收在动作上」这个方向写", quote: directionQuote });
    // 上一轮回完再点下一处（一轮在跑时不另起一轮）。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    fireEvent.click(within(block()).getByRole("button", { name: "其他：我自己说" }));
    fireEvent.change(within(block()).getByLabelText("其他：我自己说"), { target: { value: "让两个人都不说话" } });
    fireEvent.click(within(block()).getByRole("button", { name: "发送" }));
    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    expect(chats(calls)[1]).toEqual({ text: "让两个人都不说话", quote: directionQuote });
    // 上一轮回完再点下一处（一轮在跑时不另起一轮）。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "接着说说别的" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats(calls)).toHaveLength(3));
    expect(chats(calls)[2]).toEqual({ text: "接着说说别的", quote: undefined });

    // 气泡上：两轮各一条「方向：……」，底下输入框那一轮没有。
    await waitFor(() => expect(liveQuotes()).toEqual([`方向：${DIRECTIONS_LABEL}`, `方向：${DIRECTIONS_LABEL}`]));
  });
});
