import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAppearance, reloadAppearanceStore } from "../appearance";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import type { CardStatus } from "../statusWords";
import { sectionHeadText, sectionOf } from "./LiveProgressCard";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 输入框上面那张提议列表按状态分段、能折叠（作者 11-21：「待处理、已采纳的那个列表，可以在内部进行聚类section显示：> 已采纳 (xx 条) v 待处理 (xx 条) 这样显示更直观」，
 * 单子 order-proposal-sections，`LiveProgressCard.tsx` 的 `StatusSections`）。不在预览（全部提议）、预览中（`Progress`）两种列表都分段。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊），只把网络换成桩（桩同 `live-panel.test.tsx`：状态和采纳记录真记下来）。样子、真浏览器里滚进眼前在 e2e
 * `proposal-sections.spec.ts`。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, position: number, anchor: string, text: string, status: ChangeItemView["status"] = "pending"): ChangeItemView {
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
    status,
  };
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
];

/** 四条：第一条已采纳、第二条已拒绝、后两条待处理（互不重叠）。 */
function mixed(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边", "adopted"),
    rewrite("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来", "rejected"),
    rewrite("c", "s2", 0, "南市方向有火光", "南边坊里有火光"),
    rewrite("d", "s2", 1, "铜铃声", "铜铃响"),
  ];
}

/** 三条都待处理（同 `live-panel.test.tsx` 的 `threeInTwoRounds`）。 */
function threePending(): ChangeItemView[] {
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
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as ChangeItemView["application"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: backend.bump() });
    }),
  );
}

function open() {
  const view = render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return view;
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const bar = () => document.querySelector<HTMLElement>("[data-proposal-bar]");
const popup = () => document.querySelector<HTMLElement>("[data-proposal-popup]");
const capsule = () => screen.queryByRole("group", { name: "审阅提议导航" });
const capsulePosition = () => capsule()?.querySelector("span.tabular-nums")?.textContent ?? null;
/** 弹出栏里各段的抬头（从上到下），写的是抬头上那一句。 */
const heads = () => [...(popup()?.querySelectorAll<HTMLElement>("[data-proposal-section-head]") ?? [])].map((one) => one.textContent);
const head = (section: string) => popup()!.querySelector<HTMLElement>(`[data-proposal-section-head="${section}"]`)!;
/** 那一段里画着的行（不在预览是 `data-proposal-row`，预览中是 `data-live-queue-row`）。收着的段里一行都不画。 */
const rowsIn = (section: string) =>
  [...(popup()?.querySelectorAll<HTMLElement>(`[data-proposal-section="${section}"] [data-section-row]`) ?? [])].map((one) => one.dataset.sectionRow);

async function cards(n: number) {
  await waitFor(() => expect(getCardJumps(sidebar(), "第3章 青绫纸")).toHaveLength(n));
  await act(async () => undefined);
}

/** 等清单读回来（卡都画出来：待处理的带 ↗，处理过的带已处理小签），打开输入框上面那一条的弹出栏（不在预览）。 */
async function openList(pending: number, settled: number) {
  await waitFor(() => {
    expect(getCardJumps(sidebar(), "第3章 青绫纸")).toHaveLength(pending);
    expect(sidebar().querySelectorAll("[data-settled-tag]")).toHaveLength(settled);
  });
  await act(async () => undefined);
  await waitFor(() => expect(bar()).not.toBeNull());
  fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
  await waitFor(() => expect(popup()?.querySelector("[data-proposal-list]")).not.toBeNull());
}

describe("提议列表按状态分段", () => {
  it("不在预览：一种状态一段，先后是已采纳 → 已拒绝 → 待处理（待处理贴着输入框），抬头写「已采纳 (1 条)」；没有条目的段不画", async () => {
    stub(mixed());
    open();
    await openList(2, 2);
    expect(heads()).toEqual(["已采纳 (1 条)", "已拒绝 (1 条)", "待处理 (2 条)"]);
    // 抬头是按钮、带 aria-expanded（Tab 得到、回车 / 空格开收）。
    for (const section of ["adopted", "rejected", "pending"]) expect(head(section).tagName).toBe("BUTTON");
    expect(popup()!.querySelector('[data-proposal-section-head="superseded"]')).toBeNull();
  });

  it("缺省：待处理开着、别的收着（收着的段里一行都不画）", async () => {
    stub(mixed());
    open();
    await openList(2, 2);
    expect(head("pending")).toHaveAttribute("aria-expanded", "true");
    expect(head("adopted")).toHaveAttribute("aria-expanded", "false");
    expect(head("rejected")).toHaveAttribute("aria-expanded", "false");
    expect(rowsIn("pending")).toEqual(["c", "d"]);
    expect(rowsIn("adopted")).toEqual([]);
    expect(rowsIn("rejected")).toEqual([]);
  });

  it("点抬头开收，开收跟着这台电脑记住（刷新以后照点过的样子）；键盘回车开收", async () => {
    stub(mixed());
    const view = open();
    await openList(2, 2);
    fireEvent.click(head("adopted"));
    expect(head("adopted")).toHaveAttribute("aria-expanded", "true");
    expect(rowsIn("adopted")).toEqual(["a"]);
    fireEvent.click(head("pending"));
    expect(rowsIn("pending")).toEqual([]);
    expect(getAppearance().proposalSections).toEqual({ adopted: true, pending: false });
    // 刷新：内存里那一份忘掉，从这台电脑上存下的那一份重读。
    view.unmount();
    reloadAppearanceStore();
    open();
    await openList(2, 2);
    expect(head("adopted")).toHaveAttribute("aria-expanded", "true");
    expect(head("pending")).toHaveAttribute("aria-expanded", "false");
    expect(head("rejected")).toHaveAttribute("aria-expanded", "false");
    // 按钮：键盘回车 / 空格就是点（浏览器自己派 click），这里直接派 click 代替按键。
    head("rejected").focus();
    expect(document.activeElement).toBe(head("rejected"));
    fireEvent.click(head("rejected"));
    expect(rowsIn("rejected")).toEqual(["b"]);
  });

  it("一条处理完：从待处理挪到已拒绝那一段，两段的数当场跟着变", async () => {
    stub(mixed());
    open();
    await openList(2, 2);
    const reject = within(popup()!.querySelector<HTMLElement>('[data-proposal-row="c"]')!).getByRole("button", { name: /^拒绝「/ });
    await waitFor(() => expect(reject).toBeEnabled());
    await act(async () => {
      fireEvent.click(reject);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(heads()).toEqual(["已采纳 (1 条)", "已拒绝 (2 条)", "待处理 (1 条)"]));
    expect(rowsIn("pending")).toEqual(["d"]);
    fireEvent.click(head("rejected"));
    expect(rowsIn("rejected")).toEqual(["b", "c"]);
  });

  it("多选跨段照样算：勾上待处理里那一条、把待处理收起来——「全部拒绝」照样是那一条、按下去那一条已拒绝", async () => {
    stub(mixed());
    open();
    await openList(2, 2);
    fireEvent.click(within(popup()!).getByRole("button", { name: "多选" }));
    const pick = popup()!.querySelector<HTMLInputElement>('[data-proposal-pick="d"]')!;
    await waitFor(() => expect(pick).toBeEnabled());
    fireEvent.click(pick);
    fireEvent.click(head("pending"));
    expect(rowsIn("pending")).toEqual([]);
    const rejectAll = popup()!.querySelector<HTMLButtonElement>("[data-proposal-reject-all]")!;
    expect(rejectAll).toBeEnabled();
    expect(rejectAll.title).toBe("拒绝勾上的 1 条");
    await act(async () => {
      fireEvent.click(rejectAll);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(heads()).toEqual(["已采纳 (1 条)", "已拒绝 (2 条)", "待处理 (1 条)"]));
    fireEvent.click(head("pending"));
    expect(rowsIn("pending")).toEqual(["c"]);
    // 全选照现在选哪些就选哪些：只选得上待处理的（收着的段里的也算）。
    fireEvent.click(head("pending"));
    fireEvent.click(within(popup()!).getByRole("button", { name: "全选" }));
    expect(popup()!.querySelector<HTMLButtonElement>("[data-proposal-reject-all]")!.title).toBe("拒绝勾上的 1 条");
  });

  it("预览中：胶囊 ‹ 跳到已采纳里那一条（那一段收着）→ 那一段自己打开、那一行是光标那一行；作者再收起它不马上又开", async () => {
    stub(threePending());
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(capsulePosition()).toBe("2/3"));
    // 应用了的那一条挪进已采纳那一段（收着）；光标在待处理里第 2 处。
    await waitFor(() => expect(heads()).toEqual(["已采纳 (1 条)", "待处理 (2 条)"]));
    expect(head("adopted")).toHaveAttribute("aria-expanded", "false");
    expect(rowsIn("adopted")).toEqual([]);
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    expect(head("adopted")).toHaveAttribute("aria-expanded", "true");
    expect(rowsIn("adopted")).toEqual(["a"]);
    expect(popup()!.querySelector('[data-live-queue-row="a"]')).toHaveAttribute("aria-current", "step");
    // 作者把它收起来：光标没换，不再自己打开。
    fireEvent.click(head("adopted"));
    await act(async () => undefined);
    expect(head("adopted")).toHaveAttribute("aria-expanded", "false");
  });

  it("预览中：作者收起待处理、胶囊 › 跳到待处理里下一条 → 待处理自己打开", async () => {
    stub(threePending());
    open();
    await cards(3);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));
    fireEvent.click(head("pending"));
    expect(rowsIn("pending")).toEqual([]);
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(capsulePosition()).toBe("2/3"));
    expect(head("pending")).toHaveAttribute("aria-expanded", "true");
    expect(popup()!.querySelector('[data-live-queue-row="b"]')).toHaveAttribute("aria-current", "step");
  });

  it("「失败」（显示层那一档，后端还是待处理）算进待处理那一段，行上照旧标「失败」，不另起一段", async () => {
    // 同 `live-panel.test.tsx`「预览中途变得用不上的那一条」：第 2 条要改的「浸透一角」就在第 1 条要换掉的那一截里。
    stub([rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"), rewrite("x", "s2", 0, "浸透一角", "浸透了一角")]);
    open();
    await cards(2);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(capsulePosition()).toBe("1/2"));
    fireEvent.click(within(capsule() as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(popup()!.querySelector('[data-live-queue-row="x"] [data-live-queue-status]')).toHaveAttribute("data-live-queue-status", "failed"));
    // 第 1 条记成已采纳比第 2 条变成「失败」晚一拍（采纳那一趟还在路上）：等两样都到。
    // 抬头把失败分开数，同顶上那一行「待处理 0 · 失败 1」对得上（UIPOLISH 7）。
    await waitFor(() => expect(heads()).toEqual(["已采纳 (1 条)", "待处理 (0 条) · 失败 (1 条)"]));
    expect(rowsIn("pending")).toEqual(["x"]);
    expect(sectionOf("failed")).toBe("pending");
  });
});

/**
 * 待处理那一段的抬头（通读清单 12-22 之后的小项，单子 UIPOLISH 7）：顶上写「待处理 6 · 失败 10」，下面那一段从前写「待处理 (16 条)」，两个数对不上。
 * 现在分开数；没有失败的不写后半截；别的段不受影响。
 */
describe("提议列表分段的抬头 · 待处理和失败分开数", () => {
  const many = (pending: number, failed: number): CardStatus[] => [
    ...Array.from({ length: pending }, () => "pending" as const),
    ...Array.from({ length: failed }, () => "failed" as const),
  ];
  it("待处理 6、失败 10：「待处理 (6 条) · 失败 (10 条)」", () => {
    expect(sectionHeadText("pending", many(6, 10))).toBe("待处理 (6 条) · 失败 (10 条)");
  });
  it("失败排在中间也照样分开数", () => {
    expect(sectionHeadText("pending", ["failed", "pending", "failed", "pending", "pending"])).toBe("待处理 (3 条) · 失败 (2 条)");
  });
  it("没有失败：不写后半截", () => {
    expect(sectionHeadText("pending", many(4, 0))).toBe("待处理 (4 条)");
  });
  it("别的段照旧：「已采纳 (12 条)」", () => {
    expect(sectionHeadText("adopted", Array.from({ length: 12 }, () => "adopted" as const))).toBe("已采纳 (12 条)");
  });
});
