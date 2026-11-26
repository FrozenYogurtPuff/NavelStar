import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 批阅完一条跳到下一条待审批的（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）：光标之后第一条待处理
 * 的，后面没有了绕回第一条待处理的；一条都不剩了才停下——✓ 那一路停在它的正式页面（~~✓ 之后一律停在正式页面~~，作者 09-27 选直接
 * 跳），胶囊是「全部处理完」那一套。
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
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
/**
 * 采纳 / 放弃落到后端的那几趟，按先后：条目 id。放弃是 PATCH 状态那一趟；采纳是 `POST /change-items/adopt` 里的 `itemIds`
 * （第 4 批，单子 order-adopt-b4：正文两类的采纳搬到了后端，~~采纳也是 PATCH 状态那一趟~~）。
 */
const decided = (calls: readonly Call[]) =>
  calls.flatMap((call) => {
    if (call.method === "POST" && call.url.includes("/change-items/adopt")) return (call.body?.["itemIds"] as string[] | undefined) ?? [];
    if (call.method === "PATCH" && call.url.includes("/change-items/")) return [call.url.split("/change-items/")[1]?.split(/[/?]/)[0]];
    return [];
  });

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

const formal = (session: () => Session) => session().liveFormalPlace;

async function reject() {
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
  fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
  // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
  if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");
}

async function adopt() {
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
  fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
}

async function back(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("审批完自动跳下一条待审批的", () => {
  it("5 条里停在第 2 条按 ✓：跳到第 3 条（待处理）的预览，不停在第 2 条的正式页面", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    await step("2/5");
    await adopt();
    await waitFor(() => expect(position()).toBe("3/5"));
    expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:pending", "d:pending", "e:pending"]);
    expect(session().liveTarget?.itemId).toBe("c");
    expect(formal(session)).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("✕ 同样跳；前面已处理的跳过；最后一条之后绕回第一条待处理的；最后一条待处理的 ✓ 之后停在它的正式页面、胶囊完成绿", async () => {
    const items = five();
    const calls = stub(items);
    const session = open();
    await enter(5);

    // 第 3 处 ✕：跳到第 4 处。
    await step("2/5");
    await step("3/5");
    await reject();
    await waitFor(() => expect(position()).toBe("4/5"));
    expect(statusOf(items)[2]).toBe("c:rejected");
    expect(session().liveTarget?.itemId).toBe("d");

    // 退回第 2 处 ✓：第 3 处已处理，跳过它、落到第 4 处。
    await back("3/5");
    await back("2/5");
    await adopt();
    await waitFor(() => expect(position()).toBe("4/5"));
    expect(statusOf(items)[1]).toBe("b:adopted");

    // 第 4 处 ✓ → 第 5 处；第 5 处 ✓ → 后面没有了，绕回第 1 处（还待处理）。
    await adopt();
    await waitFor(() => expect(position()).toBe("5/5"));
    await adopt();
    await waitFor(() => expect(position()).toBe("1/5"));
    expect(session().liveTarget?.itemId).toBe("a");
    expect(formal(session)).toBeNull();
    expect(capsule()).not.toHaveAttribute("data-live-done");

    // 第 1 处是最后一条待处理的：✓ 之后没有下一条了——停在它的正式页面，胶囊全部处理完那一套。
    await adopt();
    await waitFor(() => expect(formal(session)).toMatchObject({ page: "write", chapterId: "c3" }));
    expect(position()).toBe("1/5");
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(capsule()).toHaveAttribute("data-live-done", "");
    expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:rejected", "d:adopted", "e:adopted"]);
    // 落到后端的先后（放弃的 PATCH、采纳的 adopt）就是作者一条条批阅的先后。~~只数 PATCH~~：采纳搬到了后端（第 4 批，单子 order-adopt-b4）。
    expect(decided(calls)).toEqual(["c", "b", "d", "e", "a"]);
  });

  it("全部处理完、最后那一下是 ✕：停在那一条上（不切正式页面），胶囊完成绿", async () => {
    const items = five().slice(0, 2);
    stub(items);
    const session = open();
    await enter(2);
    await adopt();
    await waitFor(() => expect(position()).toBe("2/2"));
    await reject();
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-done", ""));
    expect(position()).toBe("2/2");
    expect(formal(session)).toBeNull();
  });

  it("多选批量没选上光标停着的那一条（它还待处理）：批完不跳，光标还在它身上", async () => {
    const items = five();
    stub(items);
    const session = open();
    await enter(5);
    fireEvent.click(within(panel()).getByRole("button", { name: "多选" }));
    fireEvent.click(within(panel()).getByRole("checkbox", { name: "选中第 2 处" }));
    fireEvent.click(within(panel()).getByRole("checkbox", { name: "选中第 3 处" }));
    fireEvent.click(within(within(screen.getByRole("group", { name: "审阅提议导航" })).getByRole("group", { name: /^批阅/ })).getByRole("button", { name: "应用选中的 2 条" }));
    await waitFor(() => expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:adopted", "d:pending", "e:pending"]));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(position()).toBe("1/5");
    expect(session().liveTarget?.itemId).toBe("a");
    expect(formal(session)).toBeNull();
  });

  it("✓✓ 中途停下（后面那一条写不成）：光标跳到停下的那一条、显示它的预览，停下那一句照旧摆着；不切最后写成那一条的正式页面", async () => {
    // `x` 要改的「浸透一角」就在 `b` 要换掉的那一截里：`b` 一写，`x` 就找不到了。
    const items = [
      rewrite("a", "s1", "雨落到第三更才停", "雨下到三更才歇"),
      rewrite("b", "s2", "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s3", "浸透一角", "浸透了一角"),
      rewrite("d", "s4", "南市方向有火光", "南边坊里有火光"),
    ];
    stub(items);
    const session = open();
    await enter(4);
    await step("2/4");
    await step("3/4");
    await step("4/4");
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "连同前面的一起同意" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "连同前面的一起同意" }));
    await waitFor(() => expect(document.querySelector("[data-live-check-all-note]")).not.toBeNull());
    expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "x:pending", "d:pending"]);
    /*
      跳到停下的那一条（第 3 处）：它没写成，就是下一条要审批的（CONTROL 09-28 定）。~~停在最后写成的第 2 处的正式页面~~——作者看着
      写好的那一条，要审的那一条还得自己找。
    */
    await waitFor(() => expect(position()).toBe("3/4"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(position()).toBe("3/4");
    expect(formal(session)).toBeNull();
    expect(document.querySelector("[data-formal-landing]")).toBeNull();
    // 停下那一句照旧摆着。
    expect(document.querySelector("[data-live-check-all-note]")?.textContent).toContain("一次同意停在第 3 / 4 条（第 3 处）");
  });
});
