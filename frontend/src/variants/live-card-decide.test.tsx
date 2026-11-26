import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { RESPONSE_SHAPE, textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 对话里那张提议卡上的「应用」「放弃」，和胶囊上的 ✓ ✕ 一样跳（作者 2026-10-11：「ai对话页面，现在只有点击live mode上面的✅按钮才会自动
 * 跳转到下一个，而点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）。
 *
 * 规矩一条不另写（CONTROL 10-11）：预览开着、这一处在这一次的队列里，按下去走同一个 `afterDecision`——记下来才跳、没写成不跳、按下去之后
 * 作者走开了不跳、一条都不剩时 ✓ 停在正式页面 ✕ 停在它身上；光标停着的那一条还待处理时不动。预览没开照旧不跳。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + live 卡），网络换成桩（同 `live-auto-next.test.tsx`）：状态、采纳记录真记下来。点的是
 * **对话里那张卡**（`[data-proposed-item-id]` 底下那一张），不是 live 卡抬头上的那几颗。
 */

afterEach(restoreScrollProbe);

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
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
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 五轮五条，互不重叠：队列里第 1–5 处就是 a–e，对话里每一轮底下一张卡。 */
function five(): ChangeItemView[] {
  return [
    rewrite("a", "s1", "雨落到第三更才停", "雨下到三更才歇"),
    rewrite("b", "s2", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("c", "s3", "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("d", "s4", "南市方向有火光", "南边坊里有火光"),
    rewrite("e", "s5", "远处隐约的铜铃声", "远处隐隐的铜铃"),
  ];
}

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-10-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

/**
 * `refuse`：这几条后端采纳时「写进作品那一步没成」（替身的 `refuse` → `write_failed`，一字不写、停在这一条），也就是「没写成」：面板永远报不上来
 * 它有了结论。~~记状态那一趟 PATCH 回 500——作品写进去了、状态没记上（卡上说 `STRANDED` 那一句）~~：正文两类的采纳搬到了后端（第 4 批，单子
 * order-adopt-b4），判、写、记在后端一趟做完，没有「写进去了、状态没记上」那一拍。
 *
 * 交回「应用」打到后端的那几条（`POST /change-items/adopt` 的 `itemIds`，按先后）。
 */
function stub(items: ChangeItemView[], refuse: readonly string[] = []): string[] {
  const sets = setsOf(items);
  /** 「应用」那一趟 `POST /change-items/adopt` 打到了哪几条（按先后）。~~记状态那一趟 PATCH~~（第 4 批）。 */
  const sent: string[] = [];
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work, { refuse: (itemId) => (refuse.includes(itemId) ? "write_failed" : null) });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      if (method === "POST" && url.includes("/change-items/adopt") && raw !== null) {
        sent.push(...((JSON.parse(raw) as { itemIds?: string[] }).itemIds ?? []));
      }
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      // 空体那一趟是探测模型配没配：回 400 = 配了。
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-10-11T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
          if (typeof patch["outcomeNote"] === "string") target.outcomeNote = patch["outcomeNote"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
  return sent;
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

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => screen.queryByRole("group", { name: "审阅提议导航" })?.querySelector("[data-live-count]")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
const formal = (session: () => Session) => session().liveFormalPlace;
/** 放空一拍：该落定的都落定了，再看光标有没有被谁拽走。 */
const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));

/** 对话里那一条的卡（不是 live 卡抬头上的那几颗）。 */
function card(itemId: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
  if (found === null) throw new Error(`对话里没有 ${itemId} 那张卡`);
  return found;
}

async function adoptOnCard(itemId: string) {
  await waitFor(() => expect(within(card(itemId)).getByRole("button", { name: "应用" })).toBeEnabled());
  fireEvent.click(within(card(itemId)).getByRole("button", { name: "应用" }));
}

/** 卡上「放弃」先开理由框，框里那一颗才是确认（作者 2026-09-23）。 */
async function rejectOnCard(itemId: string) {
  await waitFor(() => expect(within(card(itemId)).getByRole("button", { name: "放弃" })).toBeEnabled());
  fireEvent.click(within(card(itemId)).getByRole("button", { name: "放弃" }));
  fireEvent.click(within(card(itemId)).getByRole("button", { name: "放弃" }));
}

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("对话卡片上的「应用」「放弃」和胶囊 ✓ ✕ 一样跳（作者 2026-10-11）", () => {
  it("卡上「应用」：预览开着、它在队里、光标停在它身上 → 写成之后光标跳到下一条待处理的", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    await step("2/5");
    await adoptOnCard("b");
    // 变异点：卡上那一路不走 `afterDecision`（`liveCardDecided` 什么都不做），这里停在 2/5。
    await waitFor(() => expect(position()).toBe("3/5"));
    expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:pending", "d:pending", "e:pending"]);
    expect(session().liveTarget?.itemId).toBe("c");
    expect(formal(session)).toBeNull();
  });

  it("卡上「应用」没写成（作品写进去了、状态没记上）：不跳", async () => {
    const items = five();
    const sent = stub(items, ["b"]);
    open();
    await enter(5);
    await step("2/5");
    await adoptOnCard("b");
    /*
      「应用」那一趟打出去、后端写进作品那一步没成（`write_failed`）：这一条永远报不上来「已采纳」，卡上说后端那一句，光标就留在原处。
      ~~记状态那一趟打出去、回了 500（卡上按新正文重判成「失败」）~~：采纳搬到了后端（第 4 批，单子 order-adopt-b4），没有「写进去了、状态没记上」那一拍。
    */
    await waitFor(() => expect(sent).toContain("b"));
    await waitFor(() => expect(card("b").textContent).toContain(RESPONSE_SHAPE.sentences.writeFailed));
    await tick();
    expect(statusOf(items)[1]).toBe("b:pending");
    expect(position()).toBe("2/5");
  });

  it("预览没开：卡上「应用」照旧只是应用，不跳、也不把预览拽开", async () => {
    const items = five();
    stub(items);
    const session = open();
    await waitFor(() => expect(screen.getByText("5 条待处理")).toBeInTheDocument());
    await adoptOnCard("b");
    await waitFor(() => expect(statusOf(items)[1]).toBe("b:adopted"));
    await tick();
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    expect(formal(session)).toBeNull();
    expect(session().liveTarget).toBeNull();
  });

  it("卡上「放弃」：光标停在它身上 → 记下之后跳到下一条待处理的", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    await step("2/5");
    await step("3/5");
    await rejectOnCard("c");
    // 变异点：卡上那一路不走 `afterDecision`，这里停在 3/5。
    await waitFor(() => expect(position()).toBe("4/5"));
    expect(statusOf(items)[2]).toBe("c:rejected");
    expect(session().liveTarget?.itemId).toBe("d");
  });

  it("一条都不剩：卡上 ✕ 停在它身上（不切正式页面）；卡上 ✓ 停在它的正式页面（同胶囊）", async () => {
    const items = five().slice(0, 2);
    stub(items);
    const session = open();
    await enter(2);
    await adoptOnCard("a");
    await waitFor(() => expect(position()).toBe("2/2"));
    await rejectOnCard("b");
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-done", ""));
    await tick();
    expect(position()).toBe("2/2");
    expect(formal(session)).toBeNull();
  });

  it("一条都不剩、最后那一下是卡上 ✓：停在它的正式页面，胶囊完成绿", async () => {
    const items = five().slice(0, 2);
    stub(items);
    const session = open();
    await enter(2);
    await rejectOnCard("a");
    await waitFor(() => expect(position()).toBe("2/2"));
    await adoptOnCard("b");
    // 变异点：卡上那一路不走 `afterDecision`，这里没有正式页面（`liveFormalPlace` 是 null）。
    await waitFor(() => expect(formal(session)).toMatchObject({ page: "write", chapterId: "c3" }));
    expect(position()).toBe("2/2");
    expect(capsule()).toHaveAttribute("data-live-done", "");
  });

  it("卡上处理的不是光标那一条、光标那一条还待处理：不动；按下去也不顺带算一次「点卡」（光标不挪到它身上）", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    // 光标在第 1 处（a，待处理）；作者在对话里第 3 张卡上按「应用」。
    await adoptOnCard("c");
    await waitFor(() => expect(statusOf(items)[2]).toBe("c:adopted"));
    await tick();
    /*
      两件事一起断：没跳到下一条（a 还待处理，它就是下一条要审的）；也没被拽到 3/5——按钮拦着冒泡（`stopRow`），卡身上那个「在正文上看
      这一条」收不到这一下。变异点：去掉 `stopRow` 的 `stopPropagation`，这里是 3/5（点卡把光标挪到 c 身上）。
    */
    expect(position()).toBe("1/5");
    expect(session().liveTarget?.itemId).toBe("a");
  });

  it("按下去之后作者自己走开了（按了「上一处」）：落定时不跳", async () => {
    const items = five();
    stub(items);
    open();
    await enter(5);
    await step("2/5");
    await adoptOnCard("b");
    // 写作品那一趟晚 20ms 回来：落定之前作者已经退回第 1 处。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("1/5"));
    await waitFor(() => expect(statusOf(items)[1]).toBe("b:adopted"));
    await tick();
    expect(position()).toBe("1/5");
  });
});
