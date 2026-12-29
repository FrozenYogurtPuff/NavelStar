import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPOSAL_SECTIONS, setAppearance } from "../appearance";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import * as liveMode from "../liveMode";
import * as changeList from "../changeList";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { STATUS_INK } from "../statusWords";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * live mode 进度面板（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量
 * 等情况整理」；CONTROL 的读法 P4）。第二期 2c（作者 11-15，单子 order-tabs 5.2）起它在输入框上面那一条弹出来那一栏的下半截（`ProposalBar`），~~协作栏
 * 抬头下面、「上下文」卡上面那张卡~~；进了预览那一栏自己打开，所以下面这几条进了预览就直接找得到它。
 *
 * 挂的是真组合：`VariantA` + 真的协作栏、「上下文」卡、清单面板、胶囊，只把网络换成桩（桩同 `live-deck.test.tsx`：状态和采纳记录
 * 真记下来）。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, position: number, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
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

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
];

/** 两轮三条，互不重叠（同 `live-deck.test.tsx`）。 */
function threeInTwoRounds(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", "s2", 0, "南市方向有火光", "南边坊里有火光"),
  ];
}

function stub(items: ChangeItemView[]) {
  let revision = 0;
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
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
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: backend.bump() });
    }),
  );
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
const capsule = () => screen.queryByRole("group", { name: "审阅提议导航" });
/** 胶囊上那一格「i/N」。 */
const capsulePosition = () => capsule()?.querySelector("span.tabular-nums")?.textContent ?? null;
/**
 * 卡上说的「第几处」：~~抬头那一行里的「i/N」（卡里找）~~——作者 2026-10-14 胶囊挪到页面顶上，卡的抬头只剩「提议列表」和收起箭头，卡上不写这个数了；
 * 卡上说「第几处」的是光标那一行（`aria-current="step"`）排第几。~~卡里单写一行「第 i / N 处」（`data-live-panel-position`）~~。
 */
const position = () => {
  const all = [...panel().querySelectorAll<HTMLElement>("[data-live-queue-row]")];
  const at = all.findIndex((row) => row.getAttribute("aria-current") === "step");
  return at < 0 ? null : `${at + 1}/${all.length}`;
};
const counts = () => panel().querySelector("[data-live-panel-counts]")?.textContent ?? null;
const rows = () => [...panel().querySelectorAll<HTMLElement>("[data-live-queue-row]")];
const currentRow = () => panel().querySelector<HTMLElement>('[data-live-queue-row][aria-current="step"]');

/** 等清单读回来、卡都画出来，并且面板已经把它们报给会话。 */
async function cards(n: number) {
  await waitFor(() =>
    expect(getCardJumps(sidebar(), "第3章 青绫纸")).toHaveLength(n),
  );
  await act(async () => undefined);
}

/**
 * 这几条问的是行本身（次序、状态、行上那几颗），不是分段：先把各段都打开。作者 11-21 起这张列表按状态分段、缺省只开待处理（单子 order-proposal-sections），
 * 处理过的那几行在收着的段里不画；分段本身（先后、数、开收、记住、跳过去自己打开）在 `proposalSections.test.tsx`。
 */
const openAllSections = () => setAppearance({ proposalSections: Object.fromEntries(PROPOSAL_SECTIONS.map((one) => [one, true])) });

describe("live mode 进度面板", () => {
  it("多张卡共用一份清单，改正文只重判和重算一次，失效的提议从待处理里去掉", async () => {
    const items = Array.from({ length: 16 }, (_, index) =>
      rewrite(`p${index}`, index % 2 === 0 ? "s1" : "s2", index, "浆色也对不上", `新句${index}`),
    );
    stub(items);
    const reduce = vi.spyOn(liveMode, "liveReduce");
    const failed = vi.spyOn(changeList, "failedProposals");
    try {
      const session = open();
      await waitFor(() => expect(session().livePending).toBe(items.length));
      await act(async () => undefined);
      const count = () => reduce.mock.calls.filter(([, event]) => event.kind === "recount").length;
      expect(count()).toBe(1);
      reduce.mockClear();
      failed.mockClear();
      act(() => { session().setDraftText("c3", chapterText.replace("浆色也对不上", "换过了")); });
      await act(async () => undefined);
      expect(session().livePending).toBe(0);
      expect(session().liveOverview.rows).toHaveLength(items.length);
      expect(count()).toBe(1);
      expect(failed).toHaveBeenCalledTimes(1);
    } finally {
      reduce.mockRestore();
      failed.mockRestore();
    }
  });
  /*
    ~~「挂在「上下文」卡紧上面，和它同一格」（作者 2026-09-26）~~——第二期 2c / 2d（单子 5.2「完全拿掉协作栏上半截的「提议列表」卡和「上下文」卡那两个容器」）：
    提议列表在输入框上面那一条弹出来那一栏里、胶囊格下面；上下文是弹窗。
  */
  it("进了预览：提议列表在输入框上面那一条弹出来那一栏里、胶囊格下面；不在协作栏抬头下面", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    const popup = document.querySelector<HTMLElement>("[data-proposal-popup]");
    if (popup === null) throw new Error("弹出栏没开");
    expect(popup).toContainElement(panel());
    expect(popup).toContainElement(capsule());
    expect(capsule()!.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(popup.closest("[data-proposal-bar]")).not.toBeNull();
    expect(document.querySelector('[data-collab-view="live"] [data-live-panel]')).toBeNull();
  });

  it("不在预览时：「待处理 3 条」+「进入审阅提议」；按下去落在第 1 处，面板换成 i/N、四个数和队列", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await cards(3);

    // 首次打开不进预览（CONTROL 2026-09-23 第 5 条）：胶囊不在，面板说还有几条。
    expect(capsule()).toBeNull();
    expect(screen.getByText("3 条待处理")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));

    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    expect(session().liveTarget?.itemId).toBe("a");
    // 卡上说的就是这一处：1/3（抬头那一行在卡里）。
    expect(position()).toBe("1/3");
    expect(counts()).toBe("待处理 3 · 已采纳 0 · 已拒绝 0 · 失败 0");
    expect(screen.queryByRole("button", { name: "进入审阅提议" })).toBeNull();
    // 队列一格一行：提议类型的图标（正文）+ 标题 + 状态，当前那一行亮着。
    expect(rows().map((row) => row.dataset.liveQueueRow)).toEqual(["a", "b", "c"]);
    expect(rows().map((row) => row.dataset.liveQueueFamily)).toEqual(["text", "text", "text"]);
    expect(rows()[0].textContent).toContain("第3章 青绫纸");
    expect(rows()[0].querySelector("[aria-hidden='true']")).not.toBeNull();
    expect(currentRow()?.dataset.liveQueueRow).toBe("a");
  });

  it("预览中：胶囊上应用一条 → 数跟着变、跳到下一条待处理的第 2 / 3 处；点队列第 3 行 → 胶囊跳到 3/3，再点第 1 行回到 1/3", async () => {
    openAllSections();
    stub(threeInTwoRounds());
    const session = open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));

    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 2 · 已采纳 1 · 已拒绝 0 · 失败 0"));
    // 记下之后跳到下一条待处理的（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）；~~仍第 1 / 3 处~~。
    await waitFor(() => expect(capsulePosition()).toBe("2/3"));
    expect(position()).toBe("2/3");
    expect(rows()[0].querySelector("[data-live-queue-status]")?.getAttribute("data-live-queue-status")).toBe("adopted");
    expect(rows()[0]).toHaveAccessibleName("第3章 青绫纸 · 已采纳");
    // 那一颗和合成卡里同一张表（`STATUS_INK`，作者 09-28 改了颜色）：已采纳灰绿、待处理亮绿。~~墨点的底色~~——作者 10-15 换成图标，颜色在线上（`color`）。
    const ink = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-live-queue-status]")?.style.color;
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
    expect(ink(rows()[0])).toBe(rgb(STATUS_INK.adopted));
    expect(ink(rows()[1])).toBe(rgb(STATUS_INK.pending));

    fireEvent.click(rows()[2]);
    // 变异点：点一行只改面板自己的高亮、不走胶囊那一步——胶囊还停在 1/3。
    expect(capsulePosition()).toBe("3/3");
    expect(session().liveTarget?.itemId).toBe("c");
    expect(position()).toBe("3/3");
    expect(currentRow()?.dataset.liveQueueRow).toBe("c");

    fireEvent.click(rows()[0]);
    expect(capsulePosition()).toBe("1/3");
    expect(currentRow()?.dataset.liveQueueRow).toBe("a");
  });

  it("退出审阅：面板回到「待处理 N 条」，处理过的不算（和再进来时的总数同一个数）", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 2 · 已采纳 1 · 已拒绝 0 · 失败 0"));

    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "退出审阅" }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect(screen.getByText("2 条待处理")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/2"));
    expect(position()).toBe("1/2");
  });

  it("预览中途变得用不上的那一条：面板那一行是「失败」，失败那个数跟着加一（和胶囊上那一句同一个判据）", async () => {
    openAllSections();
    // 同 `live-deck.test.tsx` P6 那一条：第 2 条要改的「浸透一角」就在第 1 条要换掉的那一截里。
    stub([
      rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s2", 0, "浸透一角", "浸透了一角"),
    ]);
    open();
    await cards(2);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/2"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 0 · 已采纳 1 · 已拒绝 0 · 失败 1"));
    expect(rows()[1].querySelector("[data-live-queue-status]")?.getAttribute("data-live-queue-status")).toBe("failed");
    expect(rows()[1]).toHaveAccessibleName("第3章 青绫纸 · 失败");
    fireEvent.click(rows()[1]);
    // 读屏说「失败」（~~胶囊上一颗「失败」小签~~，作者 09-27：不再显示状态小签，状态由整枚胶囊的配色说）。
    expect(capsule()?.querySelector("[data-live-status]")?.textContent).toBe("失败");
    expect(capsule()?.querySelector("[data-live-note]")).toBeNull();
  });

  it("没有待处理的（唯一那一条用不上）：退出之后那一条只剩「提议 N 条」、没有进入钮；预览时那一串「提议列表」不在", async () => {
    stub([rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"), { ...rewrite("g", "s1", 1, "浆色也对不上", "换掉"), target: { chapter_id: "c3", anchor: "这一句早就删掉了" } }]);
    open();
    await waitFor(() => expect(screen.getByText("1 条待处理")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/1"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 0 · 已采纳 1 · 已拒绝 0 · 失败 0"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "退出审阅" }));
    await waitFor(() => expect(capsule()).toBeNull());
    // 剩下那一条找不到了（失败），不算待处理：输入框上面那一条只剩「提议 2 条」，没有「待处理」那一截、没有进入钮（第二期 2c；~~胶囊条第 1 种样子「目前无待处理」~~，
    // 作者 11-15 删了那一条）。不在预览，弹出栏下半截是这条对话全部的提议（`data-proposal-list`），不是预览时那一串「提议列表」。
    const bar = document.querySelector<HTMLElement>("[data-proposal-bar]")!;
    expect(bar.querySelector("[data-proposal-toggle]")?.textContent).toMatch(/^提议 2 条/);
    expect(bar.querySelector("[data-proposal-pending]")).toBeNull();
    expect(screen.queryByText("目前无待处理")).toBeNull();
    expect(screen.queryByRole("region", { name: "提议列表" })).toBeNull();
    expect(screen.queryByRole("button", { name: "进入审阅提议" })).toBeNull();
  });

  /*
    ~~可以收起：收着时抬头上带一句现在的样子~~（「live mode · 待处理 3 条」）——2026-10-05 抬头重做成一行；~~「不在预览时：卡的抬头只有「提议列表」和收起箭头；
    「待处理 3 条」+「进入」在胶囊条上，不在卡里」（作者 10-14 / 10-15）~~、~~「预览中收起：下面的计数、多选和队列收掉，胶囊条照样在」~~——第二期 2c：卡没了，
    「提议 N 条 · M 条待处理」+「进入」在输入框上面那一条上；收起的是整个弹出栏（⌃）。换成下面两条。
  */
  it("不在预览时：「3 条待处理」+「进入」在输入框上面那一条上；弹出栏没开，预览时那一串不在", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    const bar = document.querySelector<HTMLElement>("[data-proposal-bar]")!;
    expect(within(bar).getByText("3 条待处理")).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "进入审阅提议" })).toBeInTheDocument();
    expect(document.querySelector("[data-proposal-popup]")).toBeNull();
    expect(screen.queryByRole("region", { name: "提议列表" })).toBeNull();
  });

  it("预览中收起弹出栏：胶囊格、计数、队列跟着收，那一条上「审阅中 i/N」+ 退出；再打开胶囊照旧（下一处真跳、✓ 真采纳），那一条上的退出真退", async () => {
    const items = threeInTwoRounds();
    stub(items);
    const session = open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    fireEvent.click(screen.getByRole("button", { name: "收起提议" }));
    expect(capsule()).toBeNull();
    expect(screen.queryByRole("region", { name: "提议列表" })).toBeNull();
    const bar = document.querySelector<HTMLElement>("[data-proposal-bar]")!;
    expect(bar.querySelector("[data-proposal-previewing]")?.textContent).toBe("审阅中 1/3");

    fireEvent.click(screen.getByRole("button", { name: "展开提议" }));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "下一处" }));
    expect(capsulePosition()).toBe("2/3");
    expect(session().liveTarget?.itemId).toBe("b");
    await waitFor(() => expect(within(capsule() as HTMLElement).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(items.find((item) => item.id === "b")?.status).toBe("adopted"));
    await waitFor(() => expect(capsulePosition()).toBe("3/3"));

    fireEvent.click(screen.getByRole("button", { name: "收起提议" }));
    fireEvent.click(within(bar).getByRole("button", { name: "退出审阅" }));
    await waitFor(() => expect(bar.querySelector("[data-proposal-previewing]")).toBeNull());
    expect(screen.getByText("2 条待处理")).toBeInTheDocument();
  });

  /*
    第二期 2c 新加的那几颗（单子 order-tabs 5.2「下面一条一项……」）+ 5.2 补（作者 11-16：「右面有预览 / 应用 / 拒绝。顶上应该是多选，选中后有全部应用 / 全部拒绝」）：
    一行的「应用」走的是那一条登记上来的批阅入口（同胶囊 ✓、卡上「应用」），那一行换成「已采纳 · 撤回」；顶上「多选」→ 勾上的「全部应用」同 ✓✓ 那一条路（`adoptInOrder`）。
    ~~顶上「全部应用」直接把全部待处理的都采纳~~。
  */
  it("弹出栏一行的「应用」：那一条真采纳（落盘），那一行换成「已采纳 · 撤回」；多选、全选、「全部应用」把勾上的剩下两条都采纳", async () => {
    openAllSections();
    const items = threeInTwoRounds();
    stub(items);
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    const rowOf = (itemId: string) => panel().querySelector<HTMLElement>(`[data-live-queue-row="${itemId}"]`)!.closest("li")!;
    // 用最近一轮那一条（c）：更早几轮的采纳之后从队列里拿掉（作者 2026-10-12），最近一轮的留着、那一行还在。
    const apply = within(rowOf("c")).getByRole("button", { name: /^应用「/ });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(items.find((item) => item.id === "c")?.status).toBe("adopted"));
    await waitFor(() => expect(within(rowOf("c")).getByRole("button", { name: /^撤回「/ })).toBeInTheDocument());
    expect(rowOf("c").querySelector("[data-proposal-done]")?.textContent).toBe("已采纳");
    expect(within(rowOf("c")).queryByRole("button", { name: /^应用「/ })).toBeNull();

    // 多选没开：顶上没有「全部应用」「全部拒绝」。
    expect(panel().querySelector("[data-proposal-apply-all]")).toBeNull();
    fireEvent.click(within(panel()).getByRole("button", { name: "多选" }));
    const all = panel().querySelector<HTMLElement>("[data-proposal-apply-all]")!;
    // 一条没勾：灰着、悬停说先勾。
    expect(all).toBeDisabled();
    expect(all).toHaveAttribute("title", "先勾上要处理的几条");
    fireEvent.click(within(panel()).getByRole("button", { name: "全选" }));
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    await waitFor(() => expect(items.map((item) => item.status)).toEqual(["adopted", "adopted", "adopted"]));
  });

  /*
    原文已变的那一条（单子 order-fix-1127-be 第 1 条）：提议列表那一行的「应用」就是卡上那颗「覆盖应用」，悬停说卡上那一句（`ProposalBar` 的 `RowActions` 读
    `liveDeckFor(…).needsAuthor`）。~~会话转登记表那一层（`wrapLiveDeck`）不抄这一格~~——那一句永远不出（第 4 批报告第九节）。
  */
  it("原文已变的那一条：提议列表那一行的「应用」悬停说卡上那一句（第 3 段在提议之后改过……）", async () => {
    const paragraphs = chapterText.split("\n").filter((line) => line.trim() !== "");
    // 按段号换第 2–3 段，记下的第 3 段原文和书里现在那一段不一样：提议之后作者改过第 3 段。
    const drifted: ChangeItemView = {
      ...rewrite("d", "s1", 0, "被潮气浸透一角", "x"),
      target: {
        chapter_id: "c3",
        replace_from: 2,
        replace_to: 3,
        head: paragraphs[1].slice(0, 12),
        paragraph_texts: [paragraphs[1], `${paragraphs[2]}（提议那时候还有这一截）`],
      },
      payload: { text: "换掉的第二段。\n换掉的第三段。" },
    };
    stub([drifted]);
    open();
    await cards(1);
    const note = "第 3 段在提议之后改过。按「覆盖应用」会换掉现在的第 2–3 段，改过的字也会一起换掉。";
    // 卡上：原文已变、那一句、「覆盖应用」。
    await waitFor(() => expect(sidebar().querySelector("[data-card-drift-note]")?.textContent).toBe(note));
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/1"));
    const row = panel().querySelector<HTMLElement>('[data-live-queue-row="d"]')!.closest("li")!;
    const apply = within(row).getByRole("button", { name: /^应用「/ });
    await waitFor(() => expect(apply).toHaveAttribute("title", note));
  });
});

