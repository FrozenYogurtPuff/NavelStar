import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * live 队列的先后 = 协作栏里卡片从上往下的先后 = 回复里工具调用的先后（作者 2026-09-27：「明明现在节拍的proposal第一条是铺垫：
 * 教室里的战力争论。为什么这条反而会变成live mode队列中的第三条？换言之，live mode队列为什么不按照输出的顺序显示？」）。
 *
 * 真书上那一轮是 38 条节拍并发执行，落库抢锁，清单条目的 `position` 和回复里的先后对不上。这里造的是同一件事：一轮三条，回复里
 * 调用的先后是 c、a、b，`position` 却是 a、b、c。三条同一类（正文修改），合成一行——和作者那一轮一样。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-panel-deck.test.tsx`）。
 */

afterEach(restoreScrollProbe);

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, position: number, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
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

/** 落库的先后（`position`）：a、b、c。 */
function three(): ChangeItemView[] {
  return [
    rewrite("a", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", 1, "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", 2, "南市方向有火光", "南边坊里有火光"),
  ];
}

/** 回复里调用的先后：c、a、b。 */
const REPLY_ORDER = ["c", "a", "b"];

/**
 * 库里读回来的那一轮：一轮三次 `propose_text_change`，按 `REPLY_ORDER` 调的。工具返回里带着那一条的快照（`item`），同真后端——
 * 同一类的几条靠它认出类名、合成一行。
 */
function storedThread(items: readonly ChangeItemView[]) {
  return {
    rounds: [
      {
        id: "stored-round-0",
        userMessage: "这一章再顺一顺。",
        assistantText: "提了三条。",
        toolCalls: REPLY_ORDER.map((id, index) => ({
          name: "propose_text_change",
          args: {},
          result: { message: `已记入清单第 ${index + 1} 条`, item: items.find((one) => one.id === id) },
        })),
      },
    ],
  };
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "stored-round-0", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
];

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(items: ChangeItemView[]): Call[] {
  const calls: Call[] = [];
  const snapshot = storedThread(items.map((one) => ({ ...one })));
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
      if (url.includes("/agent/threads/")) return json(snapshot);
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
        }
        return json(target ?? {});
      }
      // 清单接口按 `position` 给（同真后端）。
      if (url.includes("/items")) {
        return json(
          items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)).sort((x, y) => x.position - y.position),
        );
      }
      if (url.includes("/change-sets")) return json(SETS);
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
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const deck = () => within(screen.getByRole("group", { name: "审阅提议导航" })).getByRole("group", { name: /^批阅/ });
const pill = (name: "多选" | "全选") => within(panel()).getByRole("button", { name });
/** 协作栏里提议卡从上往下的先后（`Reply` 里每张卡那一层的 `data-proposed-item-id`）。 */
const cardList = () =>
  [...sidebar().querySelectorAll<HTMLElement>("[data-proposed-item-id]")].map((one) => one.dataset.proposedItemId);
/** live 面板那一列，从上往下。 */
const panelRows = () =>
  [...panel().querySelectorAll<HTMLElement>("[data-live-queue-row]")].map((one) => one.dataset.liveQueueRow);

async function enter(n: number) {
  // 认输入框上面那一条自己那一格（第二期 2c）：这一份三条同一轮同一类，对话里合成一行，那一行的状态句也是「3 条待处理」（`ChangeListPanel` 的合成行）。
  await waitFor(() => expect(document.querySelector("[data-proposal-pending]")?.textContent).toBe(`${n} 条待处理`));
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
}

describe("live 队列的先后 = 协作栏里卡片的先后（回复里调用的先后），不是落库的 position", () => {
  it("一轮三条、position 和回复里的先后相反：胶囊 1/3 是回复里的第一条；面板那一列、拖动条那一份、卡片列表逐条同序", async () => {
    stub(three());
    const session = open();
    await enter(3);

    // 胶囊 1/3 停在回复里的第一条（照 `position` 会是 a）。
    expect(session().liveTarget?.itemId).toBe("c");
    // 面板那一列（DOM），和拖动条、面板共读的那一份（`liveProgress`）。
    await waitFor(() => expect(panelRows()).toEqual(REPLY_ORDER));
    expect(session().liveProgress?.map((row) => row.itemId)).toEqual(REPLY_ORDER);
    // 拖动条：悬停计数出拖动条；先到最末那一格（回复里的最后一条 b），再回最左那一格——它是回复里的第一条 c。
    const count = capsule().querySelector<HTMLElement>("[data-live-count]");
    if (count === null) throw new Error("胶囊上没有计数那一格");
    fireEvent.mouseEnter(count);
    await waitFor(() => expect(screen.getByRole("slider")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("slider"), { key: "End" });
    await waitFor(() => expect(position()).toBe("3/3"));
    expect(session().liveTarget?.itemId).toBe("b");
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Home" });
    await waitFor(() => expect(position()).toBe("1/3"));
    expect(session().liveTarget?.itemId).toBe("c");

    // 三条同一类，在协作栏里合成了一行（和作者那一轮 38 条节拍一样）；那一行里的先后是回复里的先后。
    const group = sidebar().querySelector<HTMLElement>("[data-proposal-group-members]");
    expect(group?.dataset.proposalGroupMembers).toBe(REPLY_ORDER.join(" "));
    // 卡片列表（光标停着的那一条所在的合成行自己展开着）逐条和队列同序。
    await waitFor(() => expect(cardList()).toEqual(REPLY_ORDER));
    expect(cardList()).toEqual(session().liveProgress?.map((row) => row.itemId));
  });

  it("多选批量 ✓ 按这个先后走：PATCH 的次序是回复里的先后", async () => {
    const items = three();
    const calls = stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 3 条" }));

    await waitFor(() => expect(items.every((one) => one.status === "adopted")).toBe(true));
    /*
      逐条调后端 adopt 的次序（`itemIds`，一趟一条）是回复里的先后。~~PATCH 的次序~~：正文两类的采纳搬到了后端（第 4 批，单子 order-adopt-b4），
      不再发 PATCH；测试名里的「PATCH」留着旧说法，问的是同一件事——落到后端的先后。
    */
    expect(
      calls
        .filter((call) => call.method === "POST" && call.url.includes("/change-items/adopt"))
        .flatMap((call) => (call.body?.["itemIds"] as string[] | undefined) ?? []),
    ).toEqual(REPLY_ORDER);
    // 屏幕上那一章是后端写过、接进来的那一份（同会话：`drafts[id] ?? chapter.text`；~~只看 `drafts`~~，前端不再自己写正文）。
    await waitFor(() =>
      expect(session().drafts["c3"] ?? session().bookWork.chapters.find((one) => one.id === "c3")?.text ?? "").toContain("南边坊里有火光"),
    );
  });
});
