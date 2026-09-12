import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { storedThreadWithProposals } from "../test-setup";
import { VariantA } from "../variants/VariantA";

/**
 * 一章多条对话 +「＋ 新对话」+「接着这条说」，以及「协作」折起来也在。
 *
 * 作者 2026-09-12 的几句裁决：
 *
 * - 「一章可有多条，手动开新的」——打开一章默认接着这章最近说过话的那条；点「新对话」后，
 *   下一句起一条新的，旧的收进历史；只读那一格里的按钮改成「接着这条说」：切到那一章，
 *   并且接着的就是这一条。
 * - 「折起来也在」——把侧栏「协作」整段折起来，正文底下那条底栏照旧在。
 * - 「发了就自动摊开『协作』」——折着的时候从底栏发出去，「协作」摊开，回答当场看得见。
 *
 * **判据一律落在出到线上的那一份上**（`x-agent-thread-id`、`/change-sets?threadId=`），不
 * 落在界面上：「发给了另一条对话」在界面上可以长得一模一样。
 */

type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null };

const NOW = new Date().toISOString();

type Summary = { threadId: string; chapterId: string; firstMessage: string };
type Stored = { question: string; answer: string } | { proposals: readonly string[] };

type Backend = {
  /** 目录（`GET /agent/threads`），照服务端的次序给——最后说过话的在前。 */
  threads?: readonly Summary[];
  /** 每条对话里存着的东西，key 是 thread id。没有的回一条空对话。 */
  stored?: Record<string, Stored>;
  /** 换掉默认那一轮（当场说完的空对话）。 */
  chat?: (threadId: string) => Response;
  /** 清单上的条目。测试直接改它的 `status`，下一次 GET 就读得到。 */
  items?: ChangeItemView[];
};

function stubBackend(backend: Backend = {}): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, headers, body });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      // 目录：`/agent/threads` 后面**没有**那一道斜杠。
      if (url.endsWith("/agent/threads")) {
        return json(
          (backend.threads ?? []).map((one) => ({
            threadId: one.threadId,
            focus: { kind: "chapter", id: one.chapterId },
            createdAt: NOW,
            updatedAt: NOW,
            roundCount: 1,
            firstMessage: one.firstMessage,
          })),
        );
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        const one = backend.stored?.[threadId];
        if (one === undefined) return json({ rounds: [] });
        if ("proposals" in one) return json(storedThreadWithProposals(one.proposals));
        return json({
          rounds: [
            {
              id: `r-${threadId}`,
              userMessage: one.question,
              contextText: "（清单）",
              assistantText: one.answer,
              assistantTextUnavailable: false,
              segments: [{ kind: "text", text: one.answer }],
              toolCalls: [],
            },
          ],
        });
      }
      if (url.includes("/agent/chat")) {
        // 空体那一发是 `probeModel` 的探测：回 400 它才判成「配了模型」。
        if (body === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headers["x-agent-thread-id"];
        if (backend.chat !== undefined) return backend.chat(threadId);
        const events = [
          { type: "RUN_STARTED", threadId, runId: "r1" },
          { type: "RUN_FINISHED", threadId, runId: "r1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.includes("/history")) {
        return json({
          id: "h1",
          createdAt: NOW,
          label: "应用变更前",
          packageTitle: "某本书",
          source: "before-apply",
        });
      }
      if (url.includes("/change-items/")) {
        const target = backend.items?.find((entry) => url.includes(entry.id));
        if (target !== undefined && body !== null) target.status = JSON.parse(body)["status"];
        return json(target);
      }
      if (url.includes("/items")) return json(backend.items ?? []);
      if (url.includes("/change-sets")) {
        // 按对话筛是服务端的事，这里把问的那一根原样回回去。
        const asked = new URL(url, "http://x").searchParams.get("threadId") ?? "";
        return json([
          { id: "s1", threadId: asked, roundId: "r1", createdAt: NOW, status: "pending" },
        ]);
      }
      return json({ revision: 1 });
    }),
  );
  return sent;
}

function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const main = () => screen.getByRole("main");
const composer = () => screen.getByLabelText("对这一章说点什么");
/** 「协作」那一段的标题条。可访问名是「协作 + 提示 + 角标」，所以认开头。 */
const collabHeader = () => within(sidebar()).getByRole("button", { name: /^协作/ });
const newThreadButton = () => within(sidebar()).getByRole("button", { name: "＋ 新对话" });
const readOnly = () => within(sidebar()).getByRole("region", { name: "只读的协作记录" });
const row = (pattern: RegExp) => within(sidebar()).getByRole("button", { name: pattern });

/** 章那一行。认的是章名那一个节点再爬回按钮，理由同 `collab-history.test.tsx`。 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const button = within(structure).getByText(shortTitle).closest("button");
  if (button === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(button);
}

async function openHistory(expectedRow: RegExp) {
  fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
  await waitFor(() => expect(row(expectedRow)).toBeInTheDocument());
}

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 真发出去的那几轮（探测那一发没有 body，不算）。 */
function chatRuns(sent: Sent[]) {
  return sent.filter((one) => one.url.includes("/agent/chat") && one.body !== null);
}

function lastThreadId(sent: Sent[]): string {
  const runs = chatRuns(sent);
  if (runs.length === 0) throw new Error("一轮都没发出去");
  return runs[runs.length - 1].headers["x-agent-thread-id"];
}

/** 一条不马上关的流：先说半句，等测试喊 `finish` 再说完。 */
function heldStream() {
  let finish = () => {};
  const make = (threadId: string) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        const push = (event: Record<string, unknown>) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        push({ type: "RUN_STARTED", threadId, runId: "r1" });
        push({ type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" });
        push({ type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "前半句，" });
        finish = () => {
          push({ type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "后半句。" });
          push({ type: "TEXT_MESSAGE_END", messageId: "am1" });
          push({ type: "RUN_FINISHED", threadId, runId: "r1" });
          controller.close();
        };
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  return { make, finish: () => finish() };
}

const OLD = { question: "旧那条问过的。", answer: "旧那条的回答。" };
const NEW = { question: "新那条问过的。", answer: "新那条的回答。" };

describe("一章多条对话", () => {
  it("A2：打开一章，接着的是这章最后说过话的那条——不是旧形状那条", async () => {
    const sent = stubBackend({
      threads: [
        { threadId: "chapter:c3~b", chapterId: "c3", firstMessage: NEW.question },
        { threadId: "chapter:c1", chapterId: "c1", firstMessage: "入司这一场再紧一点。" },
        { threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question },
      ],
      stored: { "chapter:c3~b": NEW, "chapter:c3": OLD },
    });
    openWrite();
    goToChapter("青绫纸");

    await waitFor(() => expect(within(sidebar()).getByText(NEW.answer)).toBeInTheDocument());
    expect(within(sidebar()).queryByText(OLD.answer)).toBeNull();

    await ask("接着说。");
    expect(lastThreadId(sent)).toBe("chapter:c3~b");
  });

  it("A3 / A1：点「＋ 新对话」——侧栏回到空的，下一句起一条新的，旧的收进历史；再点一次又是另一条", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question }],
      stored: { "chapter:c3": OLD },
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeInTheDocument());
    await waitFor(() => expect(newThreadButton()).toBeEnabled());

    fireEvent.click(newThreadButton());

    await waitFor(() =>
      expect(within(sidebar()).getByText(/这条脉络还没有说过话/)).toBeInTheDocument(),
    );
    expect(within(sidebar()).queryByText(OLD.answer)).toBeNull();

    await ask("换个思路重来。");
    const first = lastThreadId(sent);
    expect(first).not.toBe("chapter:c3");
    expect(first.startsWith("chapter:c3~")).toBe(true);
    // A1：进 header 的，只能是可见 ASCII；不许有 `/`（`GET /agent/threads/{id}` 不是 `:path`）。
    expect(first).toMatch(/^[\x21-\x7e]+$/);
    expect(first).not.toContain("/");

    // 旧的收进历史：目录里那一行还在，而且不再是「当前」。
    await openHistory(/旧那条问过的/);
    expect(row(/旧那条问过的/)).toHaveAccessibleName(expect.not.stringContaining("当前"));

    // 同一章再开一条：不许和上一条撞。
    await waitFor(() => expect(newThreadButton()).toBeEnabled());
    fireEvent.click(newThreadButton());
    await waitFor(() =>
      expect(within(sidebar()).getByText(/这条脉络还没有说过话/)).toBeInTheDocument(),
    );
    await ask("再换一个。");
    const second = lastThreadId(sent);
    expect(second.startsWith("chapter:c3~")).toBe(true);
    expect(second).not.toBe(first);
  });

  it("A3：点了新对话、一句没说就换走再回来——回到的是旧那条，空的那条不留下", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question }],
      stored: { "chapter:c3": OLD },
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeInTheDocument());
    await waitFor(() => expect(newThreadButton()).toBeEnabled());
    fireEvent.click(newThreadButton());
    await waitFor(() =>
      expect(within(sidebar()).getByText(/这条脉络还没有说过话/)).toBeInTheDocument(),
    );

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    goToChapter("青绫纸");

    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeInTheDocument());
    await ask("还是这条。");
    expect(lastThreadId(sent)).toBe("chapter:c3");
  });

  it("这一条一轮都还没说过时，「＋ 新对话」按不下去——它本来就是新的", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await waitFor(() =>
      expect(within(sidebar()).getByText(/这条脉络还没有说过话/)).toBeInTheDocument(),
    );

    expect(newThreadButton()).toBeDisabled();
  });

  it("正在回答时「＋ 新对话」按不下去——点了也掐不断那一轮", async () => {
    const held = heldStream();
    const sent = stubBackend({ chat: held.make });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    await ask("慢慢说。");
    await waitFor(() =>
      expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument(),
    );
    expect(newThreadButton()).toBeDisabled();

    // 就算真点下去，那一轮也还在：换一条就是换 `key`，runtime 会连着那一轮一起卸掉。
    fireEvent.click(newThreadButton());
    expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument();

    await act(async () => {
      held.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(within(sidebar()).getByText("前半句，后半句。")).toBeInTheDocument());
    expect(chatRuns(sent)).toHaveLength(1);
  });

  /**
   * 同一章**两条**、点**较旧**那条——只有这样，「接着这条说」和「接着那一章最新那条」、
   * 「接着旧形状那条」才分得开。两条都不是旧形状的 id。
   */
  it("A5 / A4：「接着这条说」——切到那一章，接着的就是这一条；历史里「当前」认的也是它", async () => {
    const sent = stubBackend({
      threads: [
        { threadId: "chapter:c3~b", chapterId: "c3", firstMessage: NEW.question },
        { threadId: "chapter:c1", chapterId: "c1", firstMessage: "入司这一场再紧一点。" },
        { threadId: "chapter:c3~a", chapterId: "c3", firstMessage: OLD.question },
      ],
      stored: { "chapter:c3~b": NEW, "chapter:c3~a": OLD },
    });
    openWrite();
    // 先经第三章：一上来展开的是第一章，它的节拍里也有「名册」两个字，直接找会撞上两个
    // 节点（同 `margin-panel.test.tsx` 的 `openChangeList`）。
    goToChapter("青绫纸");
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    await openHistory(/旧那条问过的/);
    fireEvent.click(row(/旧那条问过的/));
    await waitFor(() => expect(within(readOnly()).getByText(OLD.answer)).toBeInTheDocument());
    fireEvent.click(within(readOnly()).getByRole("button", { name: "接着这条说" }));

    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeVisible());
    await ask("接着旧那条说。");

    const runs = chatRuns(sent);
    expect(lastThreadId(sent)).toBe("chapter:c3~a");
    expect(JSON.parse(runs[runs.length - 1].headers["x-agent-focus"])).toEqual({
      id: "c3",
      kind: "chapter",
    });

    await openHistory(/旧那条问过的/);
    expect(row(/旧那条问过的/)).toHaveAccessibleName(expect.stringContaining("当前"));
    expect(row(/新那条问过的/)).toHaveAccessibleName(expect.not.stringContaining("当前"));
  });

  it("A6：页边提议卡读的是正在说的那一条的清单——不是旧形状那条", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3~b", chapterId: "c3", firstMessage: NEW.question }],
      stored: { "chapter:c3~b": { proposals: ["i1"] } },
      items: [pendingCardItem()],
    });
    openWrite();
    goToChapter("青绫纸");

    await screen.findByRole("button", { name: "应用" });
    const asked = sent
      .filter((one) => one.method === "GET" && one.url.includes("/change-sets?"))
      .map((one) => new URL(one.url, "http://x").searchParams.get("threadId"));
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(["chapter:c3~b"]));
  });
});

/** 一条改 `k1` 描述、还没处理的提议——照原样替换得上，所以卡上有「应用」。 */
function pendingCardItem(): ChangeItemView {
  const card = work.concepts.find((item) => item.id === "k1");
  if (card === undefined) throw new Error("fixture broken: 作品里没有概念卡 k1");
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "card.description",
    target: { kind: "concept", id: "k1" },
    payload: { description: "巡夜司夜官。已认出青绫纸来自北衙内库，决定越界。" },
    rationale: "第三章末尾他已经拿定主意了。",
    base: { exists: true, kind: "concept", id: "k1", description: card.description, at: null },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

describe("「协作」折起来也在", () => {
  it("B1：折起「协作」——底栏还在正文那一列里，看得见", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    fireEvent.click(collabHeader());

    expect(collabHeader()).toHaveAttribute("aria-expanded", "false");
    expect(main()).toContainElement(composer());
    expect(composer()).toBeVisible();
  });

  it("折着的时候从底栏发一句——发给正在说的那条，「协作」自己摊开，问的那句当场看得见", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3~b", chapterId: "c3", firstMessage: NEW.question }],
      stored: { "chapter:c3~b": NEW },
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(within(sidebar()).getByText(NEW.answer)).toBeInTheDocument());

    fireEvent.click(collabHeader());
    expect(collabHeader()).toHaveAttribute("aria-expanded", "false");
    await ask("折着也问一句。");

    expect(chatRuns(sent)).toHaveLength(1);
    expect(lastThreadId(sent)).toBe("chapter:c3~b");
    // 作者 2026-09-12：「发了就自动摊开『协作』」。
    await waitFor(() => expect(collabHeader()).toHaveAttribute("aria-expanded", "true"));
    await waitFor(() => expect(within(sidebar()).getByText("折着也问一句。")).toBeVisible());
  });

  it("历史开着 +「协作」折着：发出去之后两件一起发生——摊开「协作」、收起历史", async () => {
    stubBackend({
      threads: [
        { threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question },
        { threadId: "chapter:c1", chapterId: "c1", firstMessage: "入司这一场再紧一点。" },
      ],
      stored: { "chapter:c3": OLD },
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory(/入司这一场再紧一点/);
    fireEvent.click(collabHeader());

    await ask("两件一起。");

    await waitFor(() => expect(collabHeader()).toHaveAttribute("aria-expanded", "true"));
    expect(within(sidebar()).getByRole("button", { name: "历史" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
    await waitFor(() => expect(within(sidebar()).getByText("两件一起。")).toBeVisible());
  });

  it("B2：一轮正在跑的时候折起「协作」再摊开——那一轮没断，轮次都在", async () => {
    const held = heldStream();
    stubBackend({ chat: held.make });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("慢慢说。");
    await waitFor(() =>
      expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(within(sidebar()).getByText(/前半句/)).toBeVisible());

    fireEvent.click(collabHeader());
    // 折着：底栏还是「正在回答…」——这一轮没有被掐断。
    expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument();

    fireEvent.click(collabHeader());
    await waitFor(() => expect(within(sidebar()).getByText("慢慢说。")).toBeVisible());
    expect(within(sidebar()).getByText(/前半句/)).toBeVisible();

    await act(async () => {
      held.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(within(sidebar()).getByText("前半句，后半句。")).toBeVisible());
  });

  /**
   * `UnifiedSidebar` 那一条承重的：「清单不轮询……所以『重新摊开』必须是一次重挂，重挂才
   * 会重新去拉一遍」。「协作」折起来不卸之后，这一条靠的是**对话那一片在折着时卸掉**。
   *
   * 造的是「折着的时候那一条在别处被处理掉了」：服务端那一侧改 `status`，不经过这一格的
   * 任何一个动作，也不涨 `collabActivity`——只有重新去拉一遍才看得见。
   */
  it("B3：折起再摊开，页边提议卡重新读了一遍清单——折着的时候被处理掉的那一条，摊开看到的是新的", async () => {
    const items = [pendingCardItem()];
    const sent = stubBackend({ stored: { "chapter:c3": { proposals: ["i1"] } }, items });
    openWrite();
    goToChapter("青绫纸");
    await screen.findByRole("button", { name: "应用" });
    const itemReads = () =>
      sent.filter((one) => one.method === "GET" && one.url.includes("/items")).length;

    fireEvent.click(collabHeader());
    const before = itemReads();
    items[0].status = "rejected";
    fireEvent.click(collabHeader());

    await waitFor(() => expect(itemReads()).toBeGreaterThan(before));
    await waitFor(() => expect(within(sidebar()).getByText("已放弃")).toBeInTheDocument());
    expect(within(sidebar()).queryByRole("button", { name: "应用" })).toBeNull();
  });

  it("B4：只有「协作」折起来还挂着——「正在参考」折起来照旧卸掉", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    const contextHeader = within(sidebar()).getByRole("button", { name: /^正在参考/ });
    fireEvent.click(contextHeader);
    expect(contextHeader).toHaveAttribute("aria-expanded", "false");
    // 身体整个不在：标题条后面什么都没有。
    expect(contextHeader.nextElementSibling).toBeNull();

    fireEvent.click(collabHeader());
    // 「协作」的身体还在，只是藏起来了。
    const body = collabHeader().nextElementSibling;
    expect(body).not.toBeNull();
    expect(body).toHaveAttribute("hidden");
  });
});
