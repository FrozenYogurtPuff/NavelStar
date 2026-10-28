import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView, ChangeStatus } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 删协作记录（作者 10-07：「历史协作可以删除单轮，或删除整个thread。在最外部thread list中可以删除 thread，删除x在右上角，hover可见；
 * thread里可以删除某一轮，也是删除x在右上角hover可见。」；order-fe-collab-delete）。
 *
 * 假后端照真后端的规矩记状态（`backend/collab.py` 的 `delete_round` / `delete_thread`）：删一轮连它提的提议一起删、删到最后一轮整条
 * 对话一起删、在跑的那一轮 409。测试问屏幕上变成了什么、发了哪几笔、live 那一队变成了什么。
 *
 * 书：「chapter:c3」两轮——ra（a1 已采纳、a2 待处理）、rb（b1 待处理）；「chapter:c1」一轮 rc（c1x 已放弃）。提议改的是第 3 章里真有的
 * 两句（live 那一队要定位得住才算数）。
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function item(id: string, setId: string, status: ChangeStatus, anchor: string, text: string): ChangeItemView {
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
    status,
  };
}

type StoredRound = { id: string; userMessage: string; itemIds: string[] };
type Sent = { method: string; url: string };

function backend(options: { runningRound?: string } = {}) {
  const threads = new Map<string, StoredRound[]>([
    ["chapter:c3", [
      { id: "ra", userMessage: "第一轮：浆色那一段", itemIds: ["a1", "a2"] },
      { id: "rb", userMessage: "第二轮：铜铃那一句", itemIds: ["b1"] },
    ]],
    ["chapter:c1", [{ id: "rc", userMessage: "入司这一场再紧一点", itemIds: ["c1x"] }]],
  ]);
  let items: ChangeItemView[] = [
    item("a1", "ra", "adopted", "被潮气浸透一角", "被雨气浸透了半边"),
    item("a2", "ra", "pending", "浆色也对不上", "浆色怎么也仿不出来"),
    item("b1", "rb", "pending", "远处隐约的铜铃声", "远处隐隐的铜铃"),
    { ...item("c1x", "rc", "rejected", "南市方向有火光", "南边坊里有火光") },
  ];
  const sets = (): ChangeSetView[] =>
    [...threads.entries()].flatMap(([threadId, rounds]) =>
      rounds
        .filter((round) => round.itemIds.length > 0)
        .map((round) => ({ id: round.id, threadId, roundId: round.id, createdAt: "2026-10-07T00:00:00Z", status: "pending" as const })),
    );
  const sent: Sent[] = [];
  let minted = 0;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push({ method, url });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.includes("/agent/chat")) {
        const body = init?.body === undefined || init.body === null ? null : String(init.body);
        // 空体那一趟是探测模型配没配：回 400 = 配了。
        if (body === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = ((init?.headers ?? {}) as Record<string, string>)["x-agent-thread-id"];
        const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages;
        const said = String(messages.filter((one) => one.role === "user").at(-1)?.content ?? "");
        // 真后端：这一轮跑完存进协作库，轮 id 是它自己铸的（`uuid4`），前端看不到。
        threads.set(threadId, [...(threads.get(threadId) ?? []), { id: `srv-${++minted}`, userMessage: said, itemIds: [] }]);
        const events = [
          { type: "RUN_STARTED", threadId, runId: "client-run" },
          { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "好的。" },
          { type: "TEXT_MESSAGE_END", messageId: "m1" },
          { type: "RUN_FINISHED", threadId, runId: "client-run" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      const roundHit = /\/agent\/threads\/([^/?]+)\/rounds\/([^/?]+)$/.exec(url);
      if (method === "DELETE" && roundHit !== null) {
        const threadId = decodeURIComponent(roundHit[1]);
        const roundId = decodeURIComponent(roundHit[2]);
        if (roundId === options.runningRound) return json({ detail: "这一轮还在进行，等它结束再删" }, 409);
        const rounds = threads.get(threadId);
        const target = rounds?.find((round) => round.id === roundId);
        if (rounds === undefined || target === undefined) return json({ detail: "没有这一轮" }, 404);
        items = items.filter((one) => one.setId !== roundId);
        const left = rounds.filter((round) => round.id !== roundId);
        if (left.length === 0) threads.delete(threadId);
        else threads.set(threadId, left);
        return json({ deletedRounds: 1, deletedItems: target.itemIds.length });
      }
      const threadHit = /\/agent\/threads\/([^/?]+)$/.exec(url);
      if (method === "DELETE" && threadHit !== null) {
        const threadId = decodeURIComponent(threadHit[1]);
        const rounds = threads.get(threadId);
        if (rounds === undefined) return json({ detail: "没有这条对话" }, 404);
        const gone = new Set(rounds.map((round) => round.id));
        const count = items.filter((one) => gone.has(one.setId)).length;
        items = items.filter((one) => !gone.has(one.setId));
        threads.delete(threadId);
        return json({ deletedRounds: rounds.length, deletedItems: count });
      }
      if (url.endsWith("/agent/threads")) {
        return json(
          [...threads.entries()].map(([threadId, rounds]) => ({
            threadId,
            focus: { kind: "chapter", id: "c3" },
            createdAt: "2026-10-07T00:00:00Z",
            updatedAt: "2026-10-07T00:00:00Z",
            roundCount: rounds.length,
            firstMessage: rounds[0]?.userMessage ?? null,
          })),
        );
      }
      if (threadHit !== null) {
        const rounds = threads.get(decodeURIComponent(threadHit[1]));
        if (rounds === undefined) return json({ detail: "thread not found" }, 404);
        return json({
          rounds: rounds.map((round) => ({
            id: round.id,
            userMessage: round.userMessage,
            assistantText: "提了几条。",
            toolCalls: round.itemIds.map((id) => ({
              name: "propose_text_change",
              args: {},
              result: { message: "已记入清单", item: { id } },
            })),
          })),
        });
      }
      if (url.includes("/change-items/")) return json(items.find((one) => url.includes(`/change-items/${one.id}`)) ?? {});
      if (url.endsWith("/change-items")) return json(items);
      if (url.includes("/items")) return json(items.filter((one) => url.includes(`/change-sets/${one.setId}/items`)));
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId");
        return json(asked === null ? sets() : sets().filter((set) => set.threadId === asked));
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-10-07T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      return json({ revision: 1 });
    }),
  );
  return { sent, threads: () => threads, items: () => items };
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const chapter = within(structure).getByText("青绫纸").closest("button");
  if (chapter === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(chapter);
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const directory = () => {
  const found = sidebar().querySelector<HTMLElement>('[data-collab-scroll="index"]');
  if (found === null) throw new Error("目录不在");
  return found;
};
const threadRow = (threadId: string) => directory().querySelector<HTMLElement>(`[data-thread-row="${threadId}"]`);
const rounds = () => [...sidebar().querySelectorAll<HTMLElement>('[data-collab-view="live"] article[data-round-index]')];
const deletes = (sent: Sent[]) => sent.filter((one) => one.method === "DELETE").map((one) => decodeURIComponent(one.url.replace(/^.*\/agent\//, "")));

async function openDirectory() {
  const toIndex = within(sidebar()).queryByRole("button", { name: "历史" });
  if (toIndex !== null) fireEvent.click(toIndex);
  await waitFor(() => expect(threadRow("chapter:c1")).not.toBeNull());
}

async function enterC3() {
  await openDirectory();
  fireEvent.click(within(threadRow("chapter:c3")!).getByRole("button", { name: /第一轮：浆色那一段/ }));
  await waitFor(() => expect(rounds()).toHaveLength(2));
}

/** 删除 × 的样子：平时看不见，指到那一行 / 那张卡、键盘落到里面时才出来（jsdom 不排版，只能按类名认）。 */
function expectHoverOnly(x: HTMLElement) {
  const classes = (x.getAttribute("class") ?? "").split(/\s+/);
  expect(classes).toContain("opacity-0");
  expect(classes).toContain("group-hover:opacity-100");
  expect(classes).toContain("group-focus-within:opacity-100");
  expect(classes).toContain("focus-visible:opacity-100");
  expect(x.parentElement?.classList.contains("group")).toBe(true);
}

const dialog = () => screen.getByRole("alertdialog");

describe("删协作记录 · 目录里删一整条", () => {
  it("每一行右上角一颗 ×，悬停 / 键盘聚焦才出来，读屏名「删除这条对话」；是那一行的兄弟，不在行按钮里面", async () => {
    backend();
    open();
    await openDirectory();
    for (const threadId of ["chapter:c3", "chapter:c1"]) {
      const row = threadRow(threadId)!;
      const x = within(row).getByRole("button", { name: "删除这条对话" });
      expectHoverOnly(x);
      expect(x.closest("button:not([data-delete-thread])")).toBeNull();
    }
  });

  it("确认框说清会一起没的：几轮、几条提议、几条没处理、已采纳的不撤回；焦点在「取消」，取消一笔不发", async () => {
    const book = backend();
    open();
    await openDirectory();
    fireEvent.click(within(threadRow("chapter:c3")!).getByRole("button", { name: "删除这条对话" }));
    expect(dialog()).toHaveAccessibleName("删除这条对话");
    expect(dialog()).toHaveTextContent(
      "删除这条对话？里面 2 轮对话和 3 条改动提议会一起删掉。其中 2 条还没处理。已经采纳进书里的改动不会撤回。",
    );
    expect(within(dialog()).getByRole("button", { name: "取消" })).toHaveFocus();
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    await act(async () => undefined);
    expect(deletes(book.sent)).toEqual([]);
    expect(threadRow("chapter:c3")).not.toBeNull();

    // 只有已放弃的那一条：不说没处理、不说已采纳。
    fireEvent.click(within(threadRow("chapter:c1")!).getByRole("button", { name: "删除这条对话" }));
    expect(dialog()).toHaveTextContent("删除这条对话？里面 1 轮对话和 1 条改动提议会一起删掉。");
    expect(dialog().textContent).not.toMatch(/还没处理|不会撤回/);
  });

  it("点头之后发 DELETE、那一行没了、目录原地重读", async () => {
    const book = backend();
    open();
    await openDirectory();
    const listReads = () => book.sent.filter((one) => one.method === "GET" && one.url.endsWith("/agent/threads")).length;
    const before = listReads();
    fireEvent.click(within(threadRow("chapter:c1")!).getByRole("button", { name: "删除这条对话" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(threadRow("chapter:c1")).toBeNull());
    expect(deletes(book.sent)).toEqual(["threads/chapter:c1"]);
    await waitFor(() => expect(listReads()).toBeGreaterThan(before));
    expect(threadRow("chapter:c3")).not.toBeNull();
  });

  it("删的是正开着的那一条：解钉、目录里「当前」那一行没了，进去是一条新的空对话", async () => {
    backend();
    open();
    await enterC3();
    expect(session().threadPin?.threadId).toBe("chapter:c3");
    await openDirectory();
    fireEvent.click(within(threadRow("chapter:c3")!).getByRole("button", { name: "删除这条对话" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(threadRow("chapter:c3")).toBeNull());
    expect(session().threadPin).toBeNull();
    expect(directory().querySelector('button[aria-current="true"]')).toBeNull();
    expect(session().draftThread?.threadId).not.toBe("chapter:c3");
  });
});

describe("删协作记录 · 对话里删一轮", () => {
  it("每一轮右上角一颗 ×，悬停 / 键盘聚焦才出来，读屏名「删除这一轮」", async () => {
    backend();
    open();
    await enterC3();
    for (const round of rounds()) expectHoverOnly(within(round).getByRole("button", { name: "删除这一轮" }));
  });

  it("确认框：这一轮几条提议、几条没处理、已采纳的不撤回；取消一笔不发", async () => {
    const book = backend();
    open();
    await enterC3();
    fireEvent.click(within(rounds()[0]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() =>
      expect(dialog()).toHaveTextContent(
        "删除这一轮？这一轮的对话和它提的 2 条改动提议会一起删掉。其中 1 条还没处理。已经采纳进书里的改动不会撤回。",
      ),
    );
    expect(dialog()).toHaveAccessibleName("删除这一轮");
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    fireEvent.click(within(rounds()[1]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toHaveTextContent("删除这一轮？这一轮的对话和它提的 1 条改动提议会一起删掉。其中 1 条还没处理。"));
    expect(dialog().textContent).not.toContain("不会撤回");
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    await act(async () => undefined);
    expect(deletes(book.sent)).toEqual([]);
    expect(rounds()).toHaveLength(2);
  });

  it("点头之后删的是后端那一轮；那一轮不见了，别的轮照旧在、重新编号；它待处理的那条从 live 那一队、「待处理 N 条」里没了", async () => {
    const book = backend();
    open();
    await enterC3();
    // 两条待处理（a2、b1）都报进了 live 那一份目录。
    await waitFor(() => expect(session().livePending).toBe(2));
    fireEvent.click(within(rounds()[1]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(rounds()).toHaveLength(1));
    expect(deletes(book.sent)).toEqual(["threads/chapter:c3/rounds/rb"]);
    expect(rounds()[0]).toHaveTextContent("第 1 轮");
    expect(rounds()[0]).toHaveTextContent("第一轮：浆色那一段");
    await waitFor(() => expect(session().livePending).toBe(1));
    // 后端那边：rb 的提议没了，ra 的一条不少。
    expect(book.items().map((one) => one.id).sort()).toEqual(["a1", "a2", "c1x"]);
  });

  it("live 正预览着、队列里有它提的那一条：删掉之后这一次预览收掉，再进时队列里没有它", async () => {
    backend();
    open();
    await enterC3();
    await waitFor(() => expect(session().livePending).toBe(2));
    // live 面板上那颗「进入 live mode」走的就是这一下。
    act(() => session().liveEnter());
    await waitFor(() => expect(session().liveNav?.total).toBe(2));
    fireEvent.click(within(rounds()[1]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(session().liveNav).toBeNull());
    expect(session().livePending).toBe(1);
    act(() => session().liveEnter());
    await waitFor(() => expect(session().liveNav?.total).toBe(1));
    expect(session().liveProgress?.map((one) => one.itemId)).toEqual(["a2"]);
  });

  it("删掉剩下的最后一轮：整条对话跟着没了，回到目录、换一条新的空对话", async () => {
    const book = backend();
    open();
    await openDirectory();
    fireEvent.click(within(threadRow("chapter:c1")!).getByRole("button", { name: /入司这一场再紧一点/ }));
    await waitFor(() => expect(rounds()).toHaveLength(1));
    fireEvent.click(within(rounds()[0]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeInTheDocument());
    expect(deletes(book.sent)).toEqual(["threads/chapter:c1/rounds/rc"]);
    expect(session().threadPin).toBeNull();
    await waitFor(() => expect(threadRow("chapter:c1")).toBeNull());
  });

  it("那一轮后端说还在跑（409）：一行不删，说「没有删：这一轮还在进行，等它结束再删」", async () => {
    backend({ runningRound: "rb" });
    open();
    await enterC3();
    fireEvent.click(within(rounds()[1]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(within(sidebar()).getByRole("alert")).toHaveTextContent("没有删：这一轮还在进行，等它结束再删"));
    expect(rounds()).toHaveLength(2);
  });

  it("本次会话里刚说完的那一轮（屏幕上是 live-N）：删之前认出后端那一轮的 id，删的是它", async () => {
    const book = backend();
    open();
    await openDirectory();
    fireEvent.click(
      within(sidebar())
        .getAllByRole("button", { name: "＋ 新对话" })
        .find((button) => button.closest('[data-collab-view="live"]') === null)!,
    );
    fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "沈砚这一段再紧一点" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(rounds()).toHaveLength(1));
    await waitFor(() => expect(within(rounds()[0]).getByRole("button", { name: "删除这一轮" })).toBeInTheDocument());
    const threadId = session().threadPin?.threadId ?? session().draftThread?.threadId;
    fireEvent.click(within(rounds()[0]).getByRole("button", { name: "删除这一轮" }));
    await waitFor(() => expect(dialog()).toHaveTextContent("删除这一轮？这一轮的对话会一起删掉。"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(deletes(book.sent)).toEqual([`threads/${threadId}/rounds/srv-1`]));
    expect(book.threads().has(threadId!)).toBe(false);
  });
});
