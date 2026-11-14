import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 胶囊条空着的那一种（`LiveHead.tsx` 的 `LiveBar` 第 1 种样子，作者 2026-10-16：「没有待审阅提议或者没有进对话的时候，右上角那个胶囊条就显示类似
 * 目前无待处理啊之类的」）：一行淡字「目前无待处理」，没有进入钮。~~什么都不画~~。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 顶栏的胶囊条），只把网络换成桩（同 `live-panel.test.tsx`）。淡字、不铺底、不描边、鼠标不变手形
 * 是样式，jsdom 不排 Tailwind，量在 `e2e/live-capsule-empty.spec.ts`。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, anchor: string, text: string, status: ChangeItemView["status"]): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: id === "a" ? 0 : 1,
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

const SETS: ChangeSetView[] = [{ id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" }];

const twoItems = (status: ChangeItemView["status"]) => [
  rewrite("a", "被潮气浸透一角", "被雨气浸透了半边", status),
  rewrite("b", "浆色也对不上", "浆色怎么也仿不出来", status),
];

/** `conversations: false`：书里一段对话都没有（对话一律 404、没有变更集），同一本刚打开、还没和 AI 说过话的书。 */
function stub(items: ChangeItemView[], { conversations = true }: { conversations?: boolean } = {}) {
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return conversations ? json(storedThreadWithProposals(items.map((entry) => entry.id))) : json({ detail: "thread not found" }, 404);
      }
      if (url.includes("/agent/chat")) return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      if (url.includes("/change-items/")) return json(items.find((entry) => url.includes(`/change-items/${entry.id}`)) ?? {});
      if (url.includes("/items")) return json(items);
      if (url.includes("/change-sets")) return json(conversations ? SETS : []);
      revision += 1;
      return json({ revision });
    }),
  );
}

function mount() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

/** 进第 3 章那一段对话（同 `live-panel.test.tsx` 的 `open`）。 */
function openConversation() {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

/** 等清单读回来、卡都画出来，并且面板已经把它们报给会话（同 `live-panel.test.tsx` 的 `cards`）。 */
async function cards(n: number) {
  const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
  await waitFor(() => expect(getCardJumps(sidebar, "第3章 青绫纸")).toHaveLength(n));
  await act(async () => undefined);
}

/**
 * 等这条对话的 `n` 张提议卡都画出来、报给了会话（清单到了），并且确实一条待处理的都没有：「提议列表」那张卡不画。~~等那张卡上说「这段对话里
 * 没有待处理的提议」~~——作者 11-14（单子 order-collab-layout-abcf · B）：没有待处理时那张卡整个不画，「清单到了」改由卡都画出来了来认（不是还没读回来）。
 */
async function noneLeft(n: number) {
  // 处理过的卡没有「↗」（进不了预览，`cards` 认不到）：认卡上那一枚已处理的小签。
  const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
  await waitFor(() => expect(sidebar.querySelectorAll("[data-settled-tag]")).toHaveLength(n));
  await act(async () => undefined);
  expect(screen.queryByRole("region", { name: "提议列表" })).toBeNull();
}

const bar = () => document.querySelector<HTMLElement>("[data-live-bar]")!;

describe("胶囊条空着的时候：「目前无待处理」", () => {
  it("没进对话（书里一段对话都没有）：胶囊条那一段是一行「目前无待处理」，没有进入钮，不是「待处理 N 条」", async () => {
    stub([], { conversations: false });
    mount();
    await act(async () => undefined);
    expect(bar()).toHaveAttribute("data-live-bar", "none");
    // 变异点：空着时照旧什么都不画。
    expect(bar().querySelector("[data-live-empty]")?.textContent).toBe("目前无待处理");
    expect(bar().textContent).toBe("目前无待处理");
    expect(within(bar()).queryByRole("button")).toBeNull();
    expect(bar().querySelector("[data-live-invite]")).toBeNull();
  });

  it("进了对话、一条待处理的都没有（都处理过了）：同一行「目前无待处理」，没有进入钮", async () => {
    stub(twoItems("rejected"));
    mount();
    openConversation();
    await noneLeft(2);
    expect(bar()).toHaveAttribute("data-live-bar", "none");
    expect(bar().textContent).toBe("目前无待处理");
    expect(within(bar()).queryByRole("button", { name: "进入 live mode" })).toBeNull();
  });

  it("有待处理：没有「目前无待处理」，是「待处理 2 条」+ 进入钮", async () => {
    stub(twoItems("pending"));
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()).toHaveAttribute("data-live-bar", "invite"));
    expect(bar().querySelector("[data-live-empty]")).toBeNull();
    expect(bar().querySelector("[data-live-pending]")?.textContent).toBe("待处理 2 条");
    expect(within(bar()).getByRole("button", { name: "进入 live mode" })).toBeInTheDocument();
  });
});
