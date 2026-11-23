import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPOSAL_SECTIONS, setAppearance } from "../appearance";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 输入框上面那一条（第二期 2c，作者 11-15，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面：「提议 N 条 · M 条待处理 · ~~最新：~~第 N 轮：……」+ 向上箭头；没有提议时
 * 这一条不出现」；5.1「删除协作对话主页的「目前无待处理」条」，`variants/ProposalBar.tsx`）。~~胶囊条空着的那一种：一行淡字「目前无待处理」~~（`LiveBar` 第 1 种样子，
 * 作者 2026-10-16）——这一份原来守的三条换成新口径：没对话 → 那一条不出现；都处理过 → 「提议 2 条」、没有进入钮；有待处理 → 「2 条待处理」+ 进入钮。
 * 再加弹出栏里一行的「预览」「不要」。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板），只把网络换成桩（同 `live-panel.test.tsx`）。样子量在 e2e。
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
      if (url.includes("/change-items/")) {
        // 改状态（弹出栏那一行的「不要」）照写进去，下一次读就是新的（同 `multi-thread.test.tsx`）。
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const status = (JSON.parse(raw) as { status?: ChangeItemView["status"] }).status;
          if (status !== undefined) target.status = status;
        }
        return json(target ?? {});
      }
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

const bar = () => document.querySelector<HTMLElement>("[data-proposal-bar]");
const popup = () => document.querySelector<HTMLElement>("[data-proposal-popup]");

/**
 * 这几条问的是行本身（次序、状态、行上那几颗），不是分段：先把各段都打开。作者 11-21 起这张列表按状态分段、缺省只开待处理（单子 order-proposal-sections），
 * 处理过的那几行在收着的段里不画；分段本身（先后、数、开收、记住、跳过去自己打开）在 `proposalSections.test.tsx`。
 */
const openAllSections = () => setAppearance({ proposalSections: Object.fromEntries(PROPOSAL_SECTIONS.map((one) => [one, true])) });

describe("输入框上面那一条（第二期 2c）", () => {
  it("没进对话（书里一段对话都没有）：那一条不出现；也没有「目前无待处理」", async () => {
    stub([], { conversations: false });
    mount();
    await act(async () => undefined);
    // 变异点：没有提议照样画（「提议 0 条」）。
    expect(bar()).toBeNull();
    expect(screen.queryByText("目前无待处理")).toBeNull();
  });

  it("进了对话、两条都处理过了：「提议 2 条」，没有「待处理」那一截、没有进入钮；弹出栏里两行都是「已拒绝」那颗图标", async () => {
    openAllSections();
    stub(twoItems("rejected"));
    mount();
    openConversation();
    await noneLeft(2);
    await waitFor(() => expect(bar()).not.toBeNull());
    expect(bar()!.querySelector("[data-proposal-toggle]")!.textContent).toMatch(/^提议 2 条/);
    expect(bar()!.querySelector("[data-proposal-pending]")).toBeNull();
    expect(within(bar()!).queryByRole("button", { name: "进入审阅提议" })).toBeNull();
    fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
    const rows = [...popup()!.querySelectorAll<HTMLElement>("[data-proposal-row]")];
    expect(rows).toHaveLength(2);
    expect(rows.every((one) => within(one).queryByRole("img", { name: "已拒绝" }) !== null)).toBe(true);
  });

  it("有待处理：「提议 2 条 · 2 条待处理 · 第 N 轮：…」（~~最新：~~，5.2 补 2）+ 进入钮；点进入弹出栏自己打开、胶囊在最上面一格", async () => {
    stub(twoItems("pending"));
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()?.querySelector("[data-proposal-pending]")?.textContent).toBe("2 条待处理"));
    // 「第 N 轮：<最新那条的一句说明>」：夹具没写理由，退回卡上那个标题；轮号和对话里那一轮头上同一个数。
    await waitFor(() => expect(bar()!.querySelector("[data-proposal-latest]")?.textContent).toMatch(/^第 \d+ 轮：第3章 青绫纸/));
    expect(bar()!.textContent).not.toContain("最新：");
    fireEvent.click(within(bar()!).getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(popup()).not.toBeNull());
    expect(within(popup()!).getByRole("group", { name: "审阅提议导航" })).toBeInTheDocument();
    expect(popup()!.querySelector("[data-live-count]")?.textContent).toBe("1/2");
    // 进了预览，进入钮不在那一条上了（提议条那一框里只有一颗「退出审阅」，在胶囊格里；横幅上那颗同名，作者 11-17 统一叫「退出审阅」，不在这一框里）。
    expect(within(bar()!).queryByRole("button", { name: "进入审阅提议" })).toBeNull();
    expect(within(bar()!).getAllByRole("button", { name: "退出审阅" })).toHaveLength(1);
    expect(within(popup()!).getAllByRole("button", { name: "退出审阅" })).toHaveLength(1);
  });

  /*
    点外面收起要等那一下点完（`click`），~~按下（`pointerdown`）就收~~：弹出栏占地方，按下就收的话对话那一片往下挪，松开时鼠标底下换了别的、那一下点击落空
    （e2e card-categories / plan-node-proposals：卡上「撤回」点了没反应，探针 probe-p3 记下按下在「撤回」上、松开和 click 在一个 div 上）。jsdom 不排版，这里问的是收的时机。
  */
  it("弹出栏开着（不在预览）：在外面按下不收，点完那一下才收；点在弹出栏里不收", async () => {
    stub(twoItems("pending"));
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()).not.toBeNull());
    fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
    expect(popup()).not.toBeNull();
    const outside = screen.getAllByRole("complementary")[0];
    fireEvent.pointerDown(outside);
    expect(popup()).not.toBeNull();
    fireEvent.click(popup()!);
    expect(popup()).not.toBeNull();
    fireEvent.click(outside);
    await waitFor(() => expect(popup()).toBeNull());
  });

  it("不在预览时弹出栏一行一项：点第二行的「预览」= 进预览、停在第二处", async () => {
    stub(twoItems("pending"));
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()).not.toBeNull());
    fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
    const rows = () => [...popup()!.querySelectorAll<HTMLElement>("[data-proposal-row]")];
    expect(rows()).toHaveLength(2);
    fireEvent.click(within(rows()[1]).getByRole("button", { name: /^预览「/ }));
    await waitFor(() => expect(popup()!.querySelector("[data-live-count]")?.textContent).toBe("2/2"));
  });

  it("弹出栏里一行的「拒绝」（~~不要~~，5.2 补）：那一条记成已拒绝（同卡上「放弃」那一路），那一行「已拒绝 · 撤回」", async () => {
    openAllSections();
    const items = twoItems("pending");
    stub(items);
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()).not.toBeNull());
    fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
    const first = popup()!.querySelectorAll<HTMLElement>("[data-proposal-row]")[0];
    const reject = within(first).getByRole("button", { name: /^拒绝「/ });
    await waitFor(() => expect(reject).toBeEnabled());
    await act(async () => {
      fireEvent.click(reject);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bar()?.querySelector("[data-proposal-pending]")?.textContent).toBe("1 条待处理"));
    const done = popup()!.querySelectorAll<HTMLElement>("[data-proposal-row]")[0];
    await waitFor(() => expect(done.querySelector("[data-proposal-done]")?.textContent).toBe("已拒绝"));
    expect(within(done).getByRole("button", { name: /^撤回「/ })).toBeInTheDocument();
  });

  it("不在预览、弹出栏里多选：一条没勾时「全部应用」「全部拒绝」灰着；勾第二行「全部拒绝」→ 只那一条已拒绝，第一行照旧待处理（5.2 补）", async () => {
    const items = twoItems("pending");
    stub(items);
    mount();
    openConversation();
    await cards(2);
    await waitFor(() => expect(bar()).not.toBeNull());
    fireEvent.click(bar()!.querySelector<HTMLElement>("[data-proposal-toggle]")!);
    const list = () => popup()!.querySelector<HTMLElement>("[data-proposal-list]")!;
    expect(list().querySelector("[data-proposal-reject-all]")).toBeNull();
    fireEvent.click(within(list()).getByRole("button", { name: "多选" }));
    const rejectAll = list().querySelector<HTMLElement>("[data-proposal-reject-all]")!;
    expect(rejectAll).toBeDisabled();
    expect(list().querySelector<HTMLElement>("[data-proposal-apply-all]")).toBeDisabled();
    const rows = () => [...list().querySelectorAll<HTMLElement>("[data-proposal-row]")];
    const second = rows()[1].getAttribute("data-proposal-row")!;
    fireEvent.click(rows()[1].querySelector<HTMLElement>("[data-proposal-pick]")!);
    await waitFor(() => expect(rejectAll).toBeEnabled());
    await act(async () => {
      fireEvent.click(rejectAll);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(items.find((item) => item.id === second)?.status).toBe("rejected"));
    expect(items.filter((item) => item.id !== second).map((item) => item.status)).toEqual(["pending"]);
  });
});
