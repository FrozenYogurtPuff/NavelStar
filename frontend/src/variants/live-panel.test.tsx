import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { STATUS_INK } from "../statusWords";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * live mode 进度面板（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量
 * 等情况整理」；CONTROL 的读法 P4）。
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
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
      revision += 1;
      return json({ revision });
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
const capsule = () => screen.queryByRole("group", { name: "live mode 导航" });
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

describe("live mode 进度面板", () => {
  /*
    ~~「挂在「上下文」卡紧下面」~~——作者 2026-09-26：「右侧上栏中 live mode 放在上面，上下文 放在 下面」。
  */
  it("挂在「上下文」卡紧上面，和它同一格；两张卡中间没有别的", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    // 「上下文」卡作者 11-14（单子 order-collab-layout-abcf · B） 起默认收成输入框上面那一排标签：摊开了它才在面板下面。
    fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
    const context = screen.getByRole("region", { name: "上下文" });
    expect(panel().nextElementSibling).toBe(context);
    expect(panel().compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const dock = panel().closest("[data-context-dock]");
    expect(dock).not.toBeNull();
    expect(context.closest("[data-context-dock]")).toBe(dock);
  });

  it("不在预览时：「待处理 3 条」+「进入 live mode」；按下去落在第 1 处，面板换成 i/N、四个数和队列", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await cards(3);

    // 首次打开不进预览（CONTROL 2026-09-23 第 5 条）：胶囊不在，面板说还有几条。
    expect(capsule()).toBeNull();
    expect(screen.getByText("待处理 3 条")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));

    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    expect(session().liveTarget?.itemId).toBe("a");
    // 卡上说的就是这一处：1/3（抬头那一行在卡里）。
    expect(position()).toBe("1/3");
    expect(counts()).toBe("待处理 3 · 已采纳 0 · 已拒绝 0 · 失败 0");
    expect(screen.queryByRole("button", { name: "进入 live mode" })).toBeNull();
    // 队列一格一行：提议类型的图标（正文）+ 标题 + 状态，当前那一行亮着。
    expect(rows().map((row) => row.dataset.liveQueueRow)).toEqual(["a", "b", "c"]);
    expect(rows().map((row) => row.dataset.liveQueueFamily)).toEqual(["text", "text", "text"]);
    expect(rows()[0].textContent).toContain("第3章 青绫纸");
    expect(rows()[0].querySelector("[aria-hidden='true']")).not.toBeNull();
    expect(currentRow()?.dataset.liveQueueRow).toBe("a");
  });

  it("预览中：胶囊上应用一条 → 数跟着变、跳到下一条待处理的第 2 / 3 处；点队列第 3 行 → 胶囊跳到 3/3，再点第 1 行回到 1/3", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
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

  it("退出预览：面板回到「待处理 N 条」，处理过的不算（和再进来时的总数同一个数）", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 2 · 已采纳 1 · 已拒绝 0 · 失败 0"));

    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "退出 live mode" }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect(screen.getByText("待处理 2 条")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/2"));
    expect(position()).toBe("1/2");
  });

  it("预览中途变得用不上的那一条：面板那一行是「失败」，失败那个数跟着加一（和胶囊上那一句同一个判据）", async () => {
    // 同 `live-deck.test.tsx` P6 那一条：第 2 条要改的「浸透一角」就在第 1 条要换掉的那一截里。
    stub([
      rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s2", 0, "浸透一角", "浸透了一角"),
    ]);
    open();
    await cards(2);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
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

  it("没有待处理的（唯一那一条用不上）：退出之后「提议列表」那张卡不画（~~卡上说「没有待处理的提议」~~），不摆按钮", async () => {
    stub([rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"), { ...rewrite("g", "s1", 1, "浆色也对不上", "换掉"), target: { chapter_id: "c3", anchor: "这一句早就删掉了" } }]);
    open();
    await waitFor(() => expect(screen.getByText("待处理 1 条")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/1"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(counts()).toBe("待处理 0 · 已采纳 1 · 已拒绝 0 · 失败 0"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "退出 live mode" }));
    await waitFor(() => expect(capsule()).toBeNull());
    // 剩下那一条找不到了（失败），不算待处理：胶囊条是第 1 种样子（一行「目前无待处理」，作者 2026-10-16；~~什么都不画~~）。「提议列表」那张卡
    // 不画了（作者 11-14（单子 order-collab-layout-abcf · B）：「没有待处理提议时『提议列表』那张卡不显示（抬头『目前无待处理』已经说了）」；~~卡上说这段对话里没有待处理的~~）。
    expect(document.querySelector("[data-live-bar]")).toHaveAttribute("data-live-bar", "none");
    expect(document.querySelector("[data-live-bar]")?.textContent).toBe("目前无待处理");
    expect(screen.queryByRole("region", { name: "提议列表" })).toBeNull();
    expect(screen.queryByRole("button", { name: "进入 live mode" })).toBeNull();
  });

  /*
    ~~可以收起：收着时抬头上带一句现在的样子~~（「live mode · 待处理 3 条」；收起时「进入 live mode」跟着藏）——2026-10-05 抬头重做成一行
    （单子：「收起时抬头照样是这一行、按钮照样能按。收起只收下面的计数和队列，不收抬头」）。不在预览时下面没东西可收，这一行不摆收起
    箭头，「待处理 N 条」和「进入」一直在。
  */
  /*
    ~~「不在预览时：抬头一行就是全部——『待处理 3 条』+『进入』，没有收起箭头」~~——作者 2026-10-14：「绿框部分的列表表头的 live mode 改名「提议列表」，
    仅保留该标题、右上角的收缩按钮」；10-15 补充单：「待处理 N 条」和进入钮挪到胶囊条上（第 2 种样子）。
  */
  it("不在预览时：卡的抬头只有「提议列表」和收起箭头；「待处理 3 条」+「进入」在胶囊条上，不在卡里", async () => {
    stub(threeInTwoRounds());
    open();
    await cards(3);
    const head = panel().querySelector<HTMLElement>("[data-live-head]")!;
    expect(head.textContent).toBe("提议列表");
    expect(within(head).getAllByRole("button").map((one) => one.getAttribute("aria-label"))).toEqual(["收起队列"]);
    expect(within(panel()).queryByRole("button", { name: "进入 live mode" })).toBeNull();
    expect(panel().querySelector("[data-live-queue]")).toBeNull();
    const bar = document.querySelector<HTMLElement>("[data-live-bar]")!;
    expect(bar).toHaveAttribute("data-live-bar", "invite");
    expect(within(bar).getByText("待处理 3 条")).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "进入 live mode" })).toBeInTheDocument();
  });

  it("预览中收起：下面的计数、多选和队列收掉，胶囊条照样在、按钮照样能按（下一处真跳、✓ 真采纳、退出真退）", async () => {
    const items = threeInTwoRounds();
    stub(items);
    const session = open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    const caret = within(panel()).getByRole("button", { name: "收起队列" });
    expect(caret).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(caret);
    const reopen = within(panel()).getByRole("button", { name: "展开队列" });
    expect(reopen).toHaveAttribute("aria-expanded", "false");
    expect(counts()).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(within(panel()).queryByRole("button", { name: "多选" })).toBeNull();

    // 胶囊不在卡里（~~抬头那一行还在卡里~~，作者 10-14 挪到页面顶上），收起卡不碍它：前后跳、✓、退出都还在、都生效。
    const head = capsule() as HTMLElement;
    expect(panel().contains(head)).toBe(false);
    fireEvent.click(within(head).getByRole("button", { name: "下一处" }));
    expect(capsulePosition()).toBe("2/3");
    expect(session().liveTarget?.itemId).toBe("b");
    await waitFor(() => expect(within(capsule() as HTMLElement).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(items.find((item) => item.id === "b")?.status).toBe("adopted"));
    await waitFor(() => expect(capsulePosition()).toBe("3/3"));
    // 收着的那一块收了一整轮还是收着。
    expect(rows()).toHaveLength(0);
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "退出 live mode" }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect(screen.getByText("待处理 2 条")).toBeInTheDocument();
  });
});
