import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 「同一处连着改了几次」搬到「回复」（作者 2026-09-23：「同一处改了好几次合成一行……可以。」）：一轮里对同一处连改几次 →
 * 一行「最初 → 最后」，展开是每一步，每一步是同一张卡；同一条既落进同一处又落进同类时，同一处赢。
 *
 * 从真挂载点画：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapter3 = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

type Call = { tool: string; args: Record<string, unknown>; item: ChangeItemView };

const common = { rationale: "因为", variantIndex: 1, editedByAuthor: false, status: "pending" as const };

/** 一条正文修改。`base.text` 是提议那一刻的第 3 章（这一轮一条都还没采纳）。 */
function prose(id: string, position: number, anchor: string, text: string, rationale = "因为"): Call {
  return {
    tool: "propose_text_change",
    args: { chapter_id: "c3", action: "replace_exact", exact_text: anchor, new_text: text },
    item: {
      ...common,
      rationale,
      id,
      versionRootId: id,
      versionNumber: 1,
      setId: "s1",
      position,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor },
      payload: { text },
      base: { exists: true, chapter_id: "c3", text: chapter3 },
      variantGroup: `g-${id}`,
    },
  };
}

/*
  **同一处连改三次，产品里造得出来的那个形状**：第 3 章开头紧挨着的三句，一句一条。三条的原文都在当前正文里、各恰好一处
  （后端 `propose_text_change` 只收这样的），叠起来一条接一条落在上一条的末尾——叠加把紧挨着的改动算作同一处
  （`stackOn` 的 `start <= region.end`）。
*/
const OPENING = ["雨落到第三更才停。", "沈砚站在巡夜司廊下，", "手里那封未拆的信已经被潮气浸透一角。"];
if (!chapter3.startsWith(OPENING.join(""))) throw new Error("fixture broken: 第 3 章开头变了");
const chain: Call[] = [
  prose("a", 0, OPENING[0], "三更过后，雨才歇了。", "第一步"),
  prose("b", 1, OPENING[1], "巡夜司的廊檐下，沈砚还站着，", "第二步"),
  prose("c", 2, OPENING[2], "袖中那封没拆的信，一角早叫潮气浸透。", "第三步"),
];

function stub(round: readonly Call[]) {
  const items = round.map((call) => structuredClone(call.item));
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" },
  ];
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
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "第 1 轮",
              assistantText: "提好了。",
              toolCalls: round.map((call) => ({
                name: call.tool,
                args: call.args,
                result: { message: "已记入清单", item: call.item },
              })),
            },
          ],
        });
      }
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
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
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

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const sameSpotRows = () => [...sidebar().querySelectorAll<HTMLElement>("[data-proposal-same-spot]")];
const categoryRows = () => [...sidebar().querySelectorAll<HTMLElement>("[data-proposal-group]")];
const card = (root: HTMLElement, itemId: string) =>
  root.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
/**
 * 右上角那颗 chevron（作者 2026-09-23 晚 P2：「展开按钮改到右上角」）。~~「展开这 3 次单独修改」那一行~~：同一处那一行和同类那一行
 * 同一个合成卡样子，名字统一成「展开这 N 条 / 收起」。
 */
const toggle = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-collection-toggle]") as HTMLElement;

describe("同一处连改几次 → 「回复」里一行「最初 → 最后」", () => {
  it("连改 3 次：一行，折着时是这一处、改了 3 次、最初 → 最后；展开是 3 步，每一步是同一张卡、画这一步自己的前→后", async () => {
    stub(chain);
    open();
    await waitFor(() => expect(sameSpotRows()).toHaveLength(1));
    const row = sameSpotRows()[0];
    expect(row.dataset.proposalGroupMembers).toBe("a b c");
    // 三条都是正文修改，但同一处赢：没有另成一行「正文修改」，三张卡也不在外面单摆。
    expect(categoryRows()).toHaveLength(0);
    expect(sidebar().querySelectorAll("[data-proposed-item-id]")).toHaveLength(0);

    /*
      **等摘要那句话真出来，再拿摘要那一格。** 那一行是照这一轮的工具调用当场画的；摘要要等变更清单读回来才画（`ChangeListPanel` 的
      `sameSpotOf`：读回来之前那一行里摆的是「这几条正在从变更清单里读出来…」）。~~拿到那一行就去找摘要~~：满负载时清单晚到，摘要还
      不在，`within(null)` 当场抛（10-05 门槛撞到过；桩里 `/change-sets` 晚 300ms 回来，改前 5/5 红在这一句）。
    */
    const said = await within(row).findByText("这一处被连着改了 3 次");
    const summary = said.closest<HTMLElement>("[data-same-spot-summary]") as HTMLElement;
    expect(summary, "那句话不在摘要那一格里").not.toBeNull();
    // 合成卡的抬头：类名 + 圈数（~~「正文修改：第3章 青绫纸」~~，作者 2026-09-23 晚 P2）。
    expect(summary.querySelector("[data-collection-name]")?.textContent).toBe("正文修改");
    expect(summary.querySelector("[data-collection-count]")?.textContent).toBe("3");
    // 一步一行「标题 — 理由」、右端一个小状态。
    expect(
      [...summary.querySelectorAll("[data-proposal-group-line]")].map((line) => line.textContent),
    ).toEqual(["第3章 青绫纸 — 第一步", "第3章 青绫纸 — 第二步", "第3章 青绫纸 — 第三步"]);
    expect([...summary.querySelectorAll("[data-line-status]")].map((one) => one.textContent)).toEqual([
      "待处理",
      "待处理",
      "待处理",
    ]);
    // 最初 → 最后收着只两行（同单张卡）；「展开」看完整的：三句原文都在（划掉的那一侧），三句新文也都在（添上的那一侧）——一整段，
    // 不是三小块。
    expect(summary.querySelector("[data-same-spot-result] [data-card-peek]")).toHaveClass("line-clamp-2");
    fireEvent.click(within(summary).getByRole("button", { name: "展开" }));
    const faces = summary.querySelector("[data-same-spot-result]")?.textContent ?? "";
    for (const one of ["第三更才停", "巡夜司廊下", "未拆的信", "雨才歇了", "廊檐下", "没拆的信"]) {
      expect(faces).toContain(one);
    }
    expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理");

    expect(toggle(row)).toHaveAccessibleName("展开这 3 条");
    // 同一处那一行同样是一叠：叠影从右上角露出来（作者 2026-09-24），展开之后没有。
    const layers = [...row.querySelectorAll<HTMLElement>("[data-collection-stack]")];
    expect(layers).toHaveLength(2);
    expect(layers[0]).toHaveClass("-right-2", "-top-2");
    expect(layers[1]).toHaveClass("-right-1", "-top-1");
    fireEvent.click(toggle(row));
    await waitFor(() => expect(card(row, "c")).not.toBeNull());
    expect(row.querySelectorAll("[data-collection-stack]")).toHaveLength(0);
    /*
      展开之后只留表头（作者 2026-09-24）：类名、圈数、「这一处被连着改了 3 次」在；「最初 → 最后」那一块、一步一行、状态句都不画；
      三步都在同一个外框里。
    */
    expect(within(summary).getByText("这一处被连着改了 3 次")).toBeInTheDocument();
    expect(summary.querySelector("[data-collection-name]")?.textContent).toBe("正文修改");
    expect(summary.querySelector("[data-same-spot-result]")).toBeNull();
    expect(summary.querySelectorAll("[data-proposal-group-line]")).toHaveLength(0);
    expect(row.querySelector("[data-proposal-group-status]")).toBeNull();
    const frame = row.querySelector<HTMLElement>("[data-collection-frame]") as HTMLElement;
    for (const id of ["a", "b", "c"]) expect(frame).toContainElement(card(row, id));
    const steps = ["a", "b", "c"].map((id) => card(row, id) as HTMLElement);
    // 同一张卡：抬头「类名：标题名」、依据、「应用」都在。
    for (const [index, step] of steps.entries()) {
      // 标题行只写名字（~~「正文修改：第3章 青绫纸」~~，类名由首行 badge 说，作者 2026-09-23）。
      expect(within(step).getByText("第3章 青绫纸", { selector: "[data-card-title]" })).toBeInTheDocument();
      expect(within(step).getByText(["第一步", "第二步", "第三步"][index])).toBeInTheDocument();
      expect(within(step).getByRole("button", { name: "应用" })).toBeInTheDocument();
    }
    /*
      每一步摆的是**这一步自己**的「前→后」，「前」是上一步叠完之后的中间态（`FoldStep`）：第二步的「前」里第一句已经是第一步
      改出来的样子、原文那一句不在了；第二步自己把第二句换掉；第三句它不碰，新旧都不在它上面。
    */
    // 完整的前→后在卡的「展开」里（收着那两行是逐字交错的）。
    fireEvent.click(within(steps[1]).getByRole("button", { name: "展开" }));
    expect(steps[1].textContent).toContain("雨才歇了");
    expect(steps[1].textContent).not.toContain("第三更才停");
    expect(steps[1].textContent).toContain("巡夜司廊下");
    expect(steps[1].textContent).toContain("廊檐下");
    expect(steps[1].textContent).not.toContain("未拆的信");
    expect(steps[1].textContent).not.toContain("没拆的信");
  });

  it("应用第一步之后那一行不散：还是 3 次，第一步已采纳、后两步照旧在展开里", async () => {
    stub(chain);
    open();
    await waitFor(() => expect(sameSpotRows()).toHaveLength(1));
    const row = sameSpotRows()[0];
    fireEvent.click(toggle(row));
    await waitFor(() => expect(card(row, "a")).not.toBeNull());
    fireEvent.click(within(card(row, "a") as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect((card(row, "a") as HTMLElement).querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"),
    );
    // 作品里第一句换了，叠加里第一步已经叠不上去——这一行照旧是那三条，没有散成「两次」加一张单摆的卡。
    expect(sameSpotRows()).toHaveLength(1);
    expect(sameSpotRows()[0]).toBe(row);
    expect(row.dataset.proposalGroupMembers).toBe("a b c");
    expect(toggle(row)).toHaveAttribute("aria-expanded", "true");
    expect(toggle(row)).toHaveAccessibleName("收起");
    expect(sidebar().querySelectorAll("[data-proposed-item-id]")).toHaveLength(3);
    expect((card(row, "a") as HTMLElement).querySelector("[data-settled-tag]")?.textContent).toBe("已采纳");
    // 展开着只画表头、不画状态句（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头」），收起来再看那一句。
    expect(row.querySelector("[data-proposal-group-status]")).toBeNull();
    fireEvent.click(toggle(row));
    await waitFor(() =>
      expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("2 条待处理 · 1 条已采纳"),
    );
  });

  it("收起这几次单独修改：这一行的顶端已在可视顶端之上，回到它开头（D59）", async () => {
    // ~~整格清单里那一行（`MergedRow`）的同一条判据~~：那一路删了（CONTROL 2026-09-23 D），这一行搬到了「回复」里（`FoldedRow`）。
    stub(chain);
    open();
    await waitFor(() => expect(sameSpotRows()).toHaveLength(1));
    const row = sameSpotRows()[0];
    fireEvent.click(toggle(row));
    const fold = toggle(row);
    expect(fold).toHaveAccessibleName("收起");
    // jsdom 不排版：这一行外面那一层当滚动区，位置由这里给。
    const pane = row.parentElement as HTMLElement;
    pane.style.overflowY = "auto";
    let scrollTop = 800;
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    pane.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    row.getBoundingClientRect = () => ({ top: 40 }) as DOMRect;
    fireEvent.click(fold);
    expect(toggle(row)).toHaveAccessibleName("展开这 3 条");
    expect(scrollTop).toBe(800 - 70);
  });

  it("同一处赢过同类：同一处 3 条 + 别处 2 条正文修改 → 一行同一处（3 次）+ 一行「正文修改」（2 条）", async () => {
    stub([
      chain[0],
      prose("x", 3, "浆色也对不上", "浆色怎么也仿不出来"),
      chain[1],
      prose("y", 4, "南市方向有火光", "南边坊里有火光"),
      chain[2],
    ]);
    open();
    await waitFor(() => expect(sameSpotRows()).toHaveLength(1));
    expect(sameSpotRows()[0].dataset.proposalGroupMembers).toBe("a b c");
    await waitFor(() => expect(categoryRows()).toHaveLength(1));
    const category = categoryRows()[0];
    expect(category.dataset.proposalGroup).toBe("正文修改");
    expect(category.dataset.proposalGroupMembers).toBe("x y");
    await waitFor(() => expect(category.querySelector("[data-collection-count]")?.textContent).toBe("2"));
    expect(category.querySelector("[data-collection-name]")?.textContent).toBe("正文修改");
    // 一行挂在第一条的位置：同一处那一行在前（a 是这一轮第一条），同类那一行在后（x 是第二条）。
    expect(
      sameSpotRows()[0].compareDocumentPosition(category) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("两处各改一次（不是同一处）→ 不合成同一处那一行", async () => {
    stub([prose("x", 0, "浆色也对不上", "浆色怎么也仿不出来"), prose("y", 1, "南市方向有火光", "南边坊里有火光")]);
    open();
    await waitFor(() => expect(categoryRows()).toHaveLength(1));
    expect(sameSpotRows()).toHaveLength(0);
  });
});
