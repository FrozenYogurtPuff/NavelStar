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
 * 胶囊上的 ✓✓「连同前面的一起同意」（作者 2026-09-27：「胶囊上 ✓ 后面再加一个 重叠的 ✓ icon按钮（也就是 icon上有多个 ✓），表示
 * 从开始到现在的都一次性同意」）：队列第 1 处到光标停着的这一处（含）之间还待处理的，按队列先后逐条采纳；已决策的跳过。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-panel-deck.test.tsx`）：状态、采纳记录真
 * 记下来，`POST /change-items/adopt` 的先后就是逐条采纳的先后（~~PATCH 的先后~~：正文两类的采纳搬到了后端，第 4 批，单子 order-adopt-b4）。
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

/** 五轮五条，互不重叠：队列里第 1–5 处就是 a–e。 */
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
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(items: ChangeItemView[]): Call[] {
  const calls: Call[] = [];
  const sets = setsOf(items);
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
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
        return json({ id: `h${calls.length}`, createdAt: "2026-09-27T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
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

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const checkAll = () => within(capsule()).getByRole("button", { name: "连同前面的一起同意" });
const note = () => document.querySelector("[data-live-check-all-note]")?.querySelector("p")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
/**
 * 「应用」那几趟 `POST /change-items/adopt`，按先后：每一趟的 body（前端逐条调，`itemIds` 一次一条）。~~采纳 / 放弃落到后端的那几趟 PATCH~~：
 * 正文两类的采纳搬到了后端（第 4 批，单子 order-adopt-b4），不再发 PATCH。
 */
const adopts = (calls: readonly Call[]) =>
  calls.filter((call) => call.method === "POST" && call.url.includes("/change-items/adopt")).map((call) => call.body ?? {});
/** 同上，只要条目 id。 */
const adopted = (calls: readonly Call[]) => adopts(calls).flatMap((body) => (body["itemIds"] as string[] | undefined) ?? []);
/** 屏幕上那一章的正文（同会话：`drafts[id] ?? chapter.text`）。后端写的书接进来以后草稿那一层清掉，字在 `bookWork` 上（第 4 批）。 */
const shown = (session: () => Session) =>
  session().drafts["c3"] ?? session().bookWork.chapters.find((one) => one.id === "c3")?.text ?? "";

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("胶囊 ✓✓ · 连同前面的一起同意", () => {
  it("停在第 4 处、第 2 处已拒绝：按下去第 1、3、4 处按队列先后采纳；第 2 处不动，第 5 处以后不动", async () => {
    const items = five();
    const calls = stub(items);
    const session = open();
    await enter(5);

    // 第 2 处：放弃（理由框空着直接放弃）。
    await step("2/5");
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
    if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");
    await waitFor(() => expect(statusOf(items)).toContain("b:rejected"));
    // 放弃之后跳到下一条待处理的（作者 2026-09-27）：第 3 处。退回已拒绝的第 2 处看 ✓✓。
    await waitFor(() => expect(position()).toBe("3/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("2/5"));
    // 停在已拒绝的这一条：它自己没什么可做的，但前面第 1 处还待处理——✓✓ 照样在、能按。
    await waitFor(() => expect(checkAll()).toBeEnabled());
    expect(checkAll()).toHaveAttribute("title", "同意第 1–2 处里还待处理的 1 条");

    await step("3/5");
    await step("4/5");
    // 紧跟在 ✓ 后面；悬停提示说范围和条数。
    const buttons = within(within(capsule()).getByRole("group", { name: "批阅" })).getAllByRole("button");
    expect(buttons.map((one) => one.getAttribute("aria-label")).slice(0, 2)).toEqual(["应用", "连同前面的一起同意"]);
    await waitFor(() => expect(checkAll()).toBeEnabled());
    expect(checkAll()).toHaveAttribute("title", "同意第 1–4 处里还待处理的 3 条");

    const before = adopts(calls).length;
    fireEvent.click(checkAll());
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:rejected", "c:adopted", "d:adopted", "e:pending"]));
    // 写完跳到下一条待处理的：第 5 处。全部写成不留话（作者 2026-09-28：「全部完成就消失」；~~「一次同意：第 1–4 处里待处理的 3 条都
    // 写进了作品。」~~），「正在应用」那一行也没了。
    await waitFor(() => expect(position()).toBe("5/5"));
    expect(note()).toBeNull();
    expect(document.querySelector("[data-live-applying]")).toBeNull();
    /*
      按队列先后逐条调后端（第 4 批，单子 order-adopt-b4：~~PATCH 的先后~~），每一趟带着这一趟**从这一步起**还要写的那几条（`batch`）：「应用变更前」
      那个点由后端打，名字照它拼（「应用变更前 · 第3章 正文 等 3 条」，CONTROL 2026-09-30）——还原到头一个点，三条都没了；还原到最后一个，只少了第 4 处。
      ~~前端自己 `POST /history` 打三个点（一个变更集一个点）~~：搬到了后端，前端一个点都不打。
    */
    expect(adopts(calls).slice(before).map((body) => ({ itemIds: body["itemIds"], batch: body["batch"] }))).toEqual([
      { itemIds: ["a"], batch: ["a", "c", "d"] },
      { itemIds: ["c"], batch: ["c", "d"] },
      { itemIds: ["d"], batch: ["d"] },
    ]);
    expect(calls.filter((call) => call.method === "POST" && call.url.includes("/history"))).toEqual([]);
    // 屏幕上那一章是后端写过、接进来的那一份（~~`drafts` 那一层~~：前端不再自己写正文，第 4 批）。
    await waitFor(() => expect(shown(session)).toContain("南边坊里有火光"));
    const text = shown(session);
    for (const written of ["雨下到三更才歇", "浆色怎么也仿不出来", "南边坊里有火光"]) expect(text).toContain(written);
    expect(text).not.toContain("被雨气浸透了半边");
    expect(text).not.toContain("远处隐隐的铜铃");
  });

  it("中间一条写不成：停在那一条，那句话说清停在第几条、第几处、为什么、后面几条没写；已经写成的不回滚", async () => {
    // `x` 要改的「浸透一角」就在 `b` 要换掉的那一截里：`b` 一写，`x` 就找不到了（同 `live-panel-deck.test.tsx` 那个夹具）。
    const items = [
      rewrite("a", "s1", "雨落到第三更才停", "雨下到三更才歇"),
      rewrite("b", "s2", "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s3", "浸透一角", "浸透了一角"),
      rewrite("d", "s4", "南市方向有火光", "南边坊里有火光"),
    ];
    const calls = stub(items);
    const session = open();
    await enter(4);
    await step("2/4");
    await step("3/4");
    await step("4/4");
    await waitFor(() => expect(checkAll()).toHaveAttribute("title", "同意第 1–4 处里还待处理的 4 条"));
    fireEvent.click(checkAll());

    await waitFor(() => expect(note()).not.toBeNull());
    // 停下的理由是后端那一句（第 4 批，单子 order-adopt-b4）：~~「目标已经找不到」~~ 是前端老路的说法。
    expect(note()).toBe(
      `一次同意停在第 3 / 4 条（第 3 处）：${RESPONSE_SHAPE.sentences.textReplaceGone}。后面 1 条没有写。已经写进作品的 2 条不回滚。`,
    );
    expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "x:pending", "d:pending"]);
    /*
      逐条调后端：`x` 那一趟后端判找不到、一字不写，停在那儿；`d` 一趟都没发（第 4 批，单子 order-adopt-b4：~~PATCH 只有 a、b~~——
      `x` 前端对着还没接回来的书判得成，交给后端判）。
    */
    expect(adopted(calls)).toEqual(["a", "b", "x"]);
    await waitFor(() => expect(shown(session)).toContain("被雨气浸透了半边"));
    expect(shown(session)).not.toContain("南边坊里有火光");
  });

  it("这之前没有待处理的了：按钮灰掉，提示说这一句", async () => {
    stub(five());
    open();
    await enter(5);
    // 第 1 处先用 ✓ 采纳掉（记下之后跳到第 2 处），退回去：第 1–1 处里一条待处理的都不剩。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "撤销" })).toBeInTheDocument());
    await waitFor(() => expect(checkAll()).toBeDisabled());
    expect(checkAll()).toHaveAttribute("title", "这之前没有待处理的了");
    // 往后走一处，范围里又有一条待处理的了。
    await step("2/5");
    await waitFor(() => expect(checkAll()).toBeEnabled());
    expect(checkAll()).toHaveAttribute("title", "同意第 1–2 处里还待处理的 1 条");
  });
});
