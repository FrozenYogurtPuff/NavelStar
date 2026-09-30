import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 胶囊上的 ✓✓「一次同意到这一条」（作者 2026-09-27：「胶囊上 ✓ 后面再加一个 重叠的 ✓ icon按钮（也就是 icon上有多个 ✓），表示
 * 从开始到现在的都一次性同意」）：队列第 1 处到光标停着的这一处（含）之间还待处理的，按队列先后逐条采纳；已决策的跳过。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-panel-deck.test.tsx`）：状态、采纳记录真
 * 记下来，PATCH 的先后就是逐条采纳的先后。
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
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

const panel = () => screen.getByRole("region", { name: "live mode 进度" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const checkAll = () => within(capsule()).getByRole("button", { name: "一次同意到这一条" });
const note = () => document.querySelector("[data-live-check-all-note]")?.querySelector("p")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
/** 采纳 / 放弃落到后端的那几趟 PATCH，按先后：条目 id。 */
const patched = (calls: readonly Call[]) =>
  calls
    .filter((call) => call.method === "PATCH" && call.url.includes("/change-items/"))
    .map((call) => call.url.split("/change-items/")[1]?.split(/[/?]/)[0]);

async function enter(n: number) {
  await waitFor(() => expect(within(panel()).getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("胶囊 ✓✓ · 一次同意到这一条", () => {
  it("停在第 4 处、第 2 处已拒绝：按下去第 1、3、4 处按队列先后采纳；第 2 处不动，第 5 处以后不动", async () => {
    const items = five();
    const calls = stub(items);
    const session = open();
    await enter(5);

    // 第 2 处：放弃（理由框空着直接放弃）。
    await step("2/5");
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    const dialog = document.querySelector<HTMLElement>("[data-live-deck-dialog]");
    if (dialog === null) throw new Error("胶囊底下没开放弃的理由框");
    fireEvent.click(within(dialog).getByRole("button", { name: "放弃" }));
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
    const buttons = within(within(capsule()).getByRole("group", { name: "批阅这一条" })).getAllByRole("button");
    expect(buttons.map((one) => one.getAttribute("aria-label")).slice(0, 2)).toEqual(["应用", "一次同意到这一条"]);
    await waitFor(() => expect(checkAll()).toBeEnabled());
    expect(checkAll()).toHaveAttribute("title", "同意第 1–4 处里还待处理的 3 条");

    const before = patched(calls).length;
    fireEvent.click(checkAll());
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:rejected", "c:adopted", "d:adopted", "e:pending"]));
    // 写完跳到下一条待处理的：第 5 处。全部写成不留话（作者 2026-09-28：「全部完成就消失」；~~「一次同意：第 1–4 处里待处理的 3 条都
    // 写进了作品。」~~），「正在应用」那一行也没了。
    await waitFor(() => expect(position()).toBe("5/5"));
    expect(note()).toBeNull();
    expect(document.querySelector("[data-live-applying]")).toBeNull();
    expect(patched(calls).slice(before)).toEqual(["a", "c", "d"]);
    /*
      「应用变更前」那个点带着这一趟要写的那几条（只给 id，名字由后端拼：「应用变更前 · 第3章 正文 等 3 条」，CONTROL 2026-09-30）。
      五条分属五轮、五个变更集，照「一个变更集一个点」打了三个点；每一个说的是**从这一步起**这一趟还要写的那几条——还原到头一个
      点，三条都没了；还原到最后一个，只少了第 4 处。
    */
    expect(
      calls.filter((call) => call.method === "POST" && call.url.includes("/history")).map((call) => call.body),
    ).toEqual([
      { source: "before-apply", itemIds: ["a", "c", "d"] },
      { source: "before-apply", itemIds: ["c", "d"] },
      { source: "before-apply", itemIds: ["d"] },
    ]);
    const text = session().drafts["c3"] ?? "";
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
    expect(note()).toBe(
      "一次同意停在第 3 / 4 条（第 3 处）：目标已经找不到。后面 1 条没有写。已经写进作品的 2 条不回滚。",
    );
    expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "x:pending", "d:pending"]);
    expect(patched(calls)).toEqual(["a", "b"]);
    expect(session().drafts["c3"] ?? "").not.toContain("南边坊里有火光");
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
