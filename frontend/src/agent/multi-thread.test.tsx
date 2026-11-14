import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { foldChanges, type WorkText } from "../changeList";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { discardWithoutNote, enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { VariantA } from "../variants/VariantA";

/**
 * 一章多条对话 +「＋ 新对话」+「接着这条说」，以及「协作」折起来也在。
 *
 * 作者 2026-09-12 的几句裁决：
 *
 * - 「一章可有多条，手动开新的」——~~打开一章默认接着这章最近说过话的那条~~（2026-09-16：
 *   重开停在历史列表上，不自动认）；点「新对话」后，下一句起一条新的，旧的收进历史；
 *   ~~只读那一格里的按钮改成「接着这条说」：切到那一章，并且接着的就是这一条~~——只读那一层
 *   2026-09-16 整层删了，**目录里点一行就是进这条对话**，而且**不跳章**。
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
  /**
   * 全书的变更集（`GET /change-sets` 不带 `threadId` 时回这一份）。历史里那几颗小红点靠它
   * 把条目对到对话上。带 `threadId` 问的那一路照旧原样回回去（页边提议卡用）。
   */
  sets?: readonly { id: string; threadId: string }[];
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
      // 全书的条目：`GET /change-items`，后面没有 `/`（带 `/` 的是改某一条的状态）。
      if (url.endsWith("/change-items") || url.includes("/change-items?")) {
        return json(backend.items ?? []);
      }
      if (url.includes("/change-items/")) {
        const target = backend.items?.find((entry) => url.includes(entry.id));
        if (target !== undefined && body !== null) target.status = JSON.parse(body)["status"];
        return json(target);
      }
      if (url.includes("/items")) return json(backend.items ?? []);
      if (url.includes("/change-sets")) {
        // 按对话筛是服务端的事，这里把问的那一根原样回回去。
        const asked = new URL(url, "http://x").searchParams.get("threadId");
        if (asked === null) {
          return json(
            (backend.sets ?? []).map((one) => ({
              id: one.id,
              threadId: one.threadId,
              roundId: "r1",
              createdAt: NOW,
              status: "pending",
            })),
          );
        }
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
/** 底部协作栏（LB 起三页外面唯一的一条浮层，`variants/CollabDock.tsx`；DOM 上不在 `<main>` 里了）。 */
const main = () => {
  const bar = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (bar === null) throw new Error("底栏不在");
  return bar;
};
const composer = () => screen.getByLabelText("对这一章说点什么");
/** 「协作」那一段的标题条。可访问名是「协作 + 提示 + 角标」，所以认开头。 */
/** 目录里标「当前」的那一行（`aria-current`）：点它回到正在说的那一条（B8-3，§13.2）。只在目录里找，正好一行。 */
function currentRow() {
  const found = sidebar().querySelectorAll<HTMLElement>('[data-collab-scroll="index"] button[aria-current="true"]');
  if (found.length !== 1) throw new Error(`目录里标「当前」的应当正好一行，现在是 ${found.length} 行`);
  return found[0];
}
/** 正在说的那一条的滚动区（抬头上也写着第一句，另算）。 */
function live() {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-scroll="live"]');
  if (pane === null) throw new Error("正在说的那一条的滚动区不在");
  return pane;
}
/**
 * 正在说的那一条**整片**：抬头、「上下文」卡、对话都在里面。卡 2026-09-17 起钉在抬头下面
 * （`CollabPane` 的 `nextRound`），不在 `live()` 那个滚动区里了，所以找它要用这一层。
 */
function livePane() {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-view="live"]');
  if (pane === null) throw new Error("正在说的那一条不在");
  return pane;
}
const newThreadButton = () => within(sidebar()).getByRole("button", { name: "＋ 新对话" });
/*
  ~~`readOnly()`：摊开的那一片只读区~~——只读这一层 2026-09-16 删了（作者「去掉吧」）。目录里点
  一行进的就是那条对话，用 `live()` 看。
*/
const row = (pattern: RegExp) => within(sidebar()).getByRole("button", { name: pattern });

/** 章那一行。认的是章名那一个节点再爬回按钮，理由同 `collab-history.test.tsx`。 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const button = within(structure).getByText(shortTitle).closest("button");
  if (button === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(button);
}

/**
 * 进目录。**已经在目录里就什么都不点**：2026-09-16 起开页就停在目录（作者「停在历史列表上，你自己
 * 点」），那颗「‹ 历史」长在正在说的那一条的抬头上，这时候根本不在屏幕上。
 */
async function openHistory(expectedRow: RegExp) {
  const toIndex = within(sidebar()).queryByRole("button", { name: "历史" });
  if (toIndex !== null) fireEvent.click(toIndex);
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
  /**
   * ~~A2：打开一章，接着的是这章最后说过话的那条~~ —— **改写**（⑤-3c，2026-09-17）。
   *
   * 作者 2026-09-16：「停在历史列表上，你自己点。」2026-09-17：「打开后默认显示协作消息列表。」
   * 「打开一章默认接着这章最近说过话的那条」（他 09-12 说的那半句）**被他自己推翻了**，认那一条
   * 的整条路（`resolveThreadId` / `useResolveThreadPin`）跟着删了。
   *
   * 这一条于是钉住改完之后的样子，**两半都断**：开页什么都没认（两条的回答一个字都没画出来），
   * 以及点了最近那一行之后接着的确实是它——后半句正是原来那条守的东西，一个字没丢。
   *
   * 单 32（作者 11-10）以后开页回的是**后端记着的上次开着的那一条**（`continuation-flow.test.tsx` 那几条）；这里后端不回 `/agent/open-thread`
   * （= 还没记过），所以照旧停在目录——这一条问的是「不按章、不按最近去认」，那一半没变。
   */
  it("A2：打开一章（后端还没记过开着哪条）停在目录、不按章去认；点最近说过话的那一行，接着的才是它", async () => {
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

    await openHistory(/新那条问过的/);
    // 一条都没认：两条的回答都没在屏幕上。
    expect(within(sidebar()).queryByText(NEW.answer)).toBeNull();
    expect(within(sidebar()).queryByText(OLD.answer)).toBeNull();

    fireEvent.click(row(/新那条问过的/));
    await waitFor(() => expect(within(live()).getByText(NEW.answer)).toBeVisible());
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
    // ⑤-3c：开页停在目录、不自动认——这一条问的是「在一条说过话的对话上点＋新对话」，先点进去。
    await openHistory(/旧那条问过的/);
    fireEvent.click(row(/旧那条问过的/));
    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeInTheDocument());
    await waitFor(() => expect(newThreadButton()).toBeEnabled());

    fireEvent.click(newThreadButton());

    await waitFor(() =>
      expect(within(sidebar()).getByText("当前无协作记录")).toBeInTheDocument(),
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
      expect(within(sidebar()).getByText("当前无协作记录")).toBeInTheDocument(),
    );
    await ask("再换一个。");
    const second = lastThreadId(sent);
    expect(second.startsWith("chapter:c3~")).toBe(true);
    expect(second).not.toBe(first);
  });

  it("A3：点了新对话、一句没说就换走再回来——**还是那条空的**，换章不重认", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question }],
      stored: { "chapter:c3": OLD },
    });
    openWrite();
    goToChapter("青绫纸");
    // ⑤-3c：开页停在目录、不自动认——先点进旧那条（同上一条）。
    await openHistory(/旧那条问过的/);
    fireEvent.click(row(/旧那条问过的/));
    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeInTheDocument());
    await waitFor(() => expect(newThreadButton()).toBeEnabled());
    fireEvent.click(newThreadButton());
    await waitFor(() =>
      expect(within(sidebar()).getByText("当前无协作记录")).toBeInTheDocument(),
    );

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    goToChapter("青绫纸");

    /*
      ~~回到的是旧那条，空的那条不留下~~ —— 那是「钉子按章失效、回来重认一遍」时代的行为。
      ⑤-3b 起**换章一个字都不动钉子**（接续规则第三条离不开这一点），所以走一圈回来还是刚点出来
      的那条空的：屏幕上仍是「当前无协作记录」，下一句开在它里面（`chapter:c3~…`），不是旧那条。

      「空的那条不在服务端目录里」这件事本身没变，只是它现在**由钉子记着**，不靠每次换章重认。
    */
    await waitFor(() =>
      expect(within(sidebar()).getByText("当前无协作记录")).toBeInTheDocument(),
    );
    await ask("还是那条空的。");
    const after = lastThreadId(sent);
    expect(after.startsWith("chapter:c3~")).toBe(true);
    expect(after).not.toBe("chapter:c3");
  });

  it("这一条一轮都还没说过时，「＋ 新对话」按不下去——它本来就是新的", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // ⑤-3c：开页停在目录，那句「当前无协作记录」在目录那一行上也写着一份——先进正在说的那一条，
    // 这一条问的是**那一条空对话**上的「＋ 新对话」按不按得下去。
    enterLiveThread();
    await waitFor(() =>
      expect(within(live()).getByText("当前无协作记录")).toBeInTheDocument(),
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
      expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument(),
    );
    expect(newThreadButton()).toBeDisabled();

    // 就算真点下去，那一轮也还在：换一条就是换 `key`，runtime 会连着那一轮一起卸掉。
    fireEvent.click(newThreadButton());
    expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument();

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
  it("A5 / A4：目录里点一行——接着的就是这一条，而且**不跳章**；历史里「当前」认的也是它", async () => {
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

    // 先在光标所在那一章发一句，把「这一章的焦点长什么样」记下来——下面要拿它对
    // 「点一行没把光标拽走」。**不写死章 id**：写死了，夹具换一章这条就悄悄不成立了。
    await ask("先在这一章问一句。");
    const focusBefore = JSON.parse(chatRuns(sent)[0].headers["x-agent-focus"]);

    await openHistory(/旧那条问过的/);
    fireEvent.click(row(/旧那条问过的/));

    await waitFor(() => expect(within(sidebar()).getByText(OLD.answer)).toBeVisible());
    await ask("接着旧那条说。");

    const runs = chatRuns(sent);
    // 接着的就是点的那一条（A5）。
    expect(lastThreadId(sent)).toBe("chapter:c3~a");
    // ~~切到那一章：焦点变成 c3~~——作者 2026-09-16「不跳。对话已经不属于任何章，跳过去会把光标
    // 从你正在写的地方拉走。」所以反过来钉住：焦点**一个字都没变**。
    expect(JSON.parse(runs[runs.length - 1].headers["x-agent-focus"])).toEqual(focusBefore);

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
    // ⑤-3c：开页停在目录、不自动认——点进那一条，页边那张卡才读得起来。
    await openHistory(/新那条问过的/);
    fireEvent.click(row(/新那条问过的/));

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
    versionRootId: "i1",
    versionNumber: 1,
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

/**
 * ~~「协作」折起来也在~~——B8-3 起「协作」没有能折的标题条了（作者 2026-09-15 第 4 条，D63）。那一组问的事换了一个动作
 * 还在：离开正在说的那一条（进目录、点进只读的一条）时，它**藏着不卸**，底栏还在正文那一列里，正在跑的那一轮不断，发一句
 * 就回到它（§13.2）。
 *
 * B3「折起再摊开，页边提议卡重新读了一遍清单」改写成「回到正在说的那一条时重读一遍」。~~删了，理由是「没有一个动作会只
 * 把对话那一片卸掉再挂上」~~——那句只说了卸载，B3 守的是**重新看见的时候重读**（CONTROL 2026-09-16 读 `74d7776` 时指出）。
 * 进目录只是藏起来；回来那一下由 `onBackToLive` 涨一次 `collabActivity`，页边那张卡重读清单。
 */
describe("离开正在说的那一条时它也在（B8-3）", () => {
  it("进目录：底栏还在正文那一列里，看得见；侧栏上没有「协作」那条能折的标题条", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(within(sidebar()).queryByRole("button", { name: /^协作/ })).toBeNull();
    // ⑤-3c：开页就停在目录——这一条问的是**离开**正在说的那一条，所以先进去再点「历史」出来。
    enterLiveThread();

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));

    expect(live()).not.toBeVisible();
    expect(main()).toContainElement(composer());
    expect(composer()).toBeVisible();
  });

  it("在目录上从底栏发一句——**开的是一条新的**（⑤ 规则一），回到它，问的那句当场看得见", async () => {
    const sent = stubBackend({
      threads: [{ threadId: "chapter:c3~b", chapterId: "c3", firstMessage: NEW.question }],
      stored: { "chapter:c3~b": NEW },
    });
    openWrite();
    goToChapter("青绫纸");
    // ⑤-3c：开页停在目录、不自动认。这一条要的是「**正在说的那一条已经说过话**，此刻人在目录上」
    // ——那才分得出「另起一条」和「就在手上这条空的里说」，所以先点进那一条。
    await openHistory(/新那条问过的/);
    fireEvent.click(row(/新那条问过的/));
    await waitFor(() => expect(within(live()).getByText(NEW.answer)).toBeInTheDocument());

    await openHistory(/新那条问过的/);
    await ask("目录上也问一句。");

    /*
      ~~发给正在说的那条（`chapter:c3~b`）~~ —— 作者 ⑤ 的原话：「如果当前侧边协作栏在一个新对话
      或者在历史列表（**不在任何具体对话**）中，则在新对话/创建新对话进行。」在目录上就是「不在
      任何具体对话」，所以这一句**另起一条**。D69 那一半去向已在 `design.md` / `prd.md` 上划线留痕。
    */
    /*
      **等它真的出去，不是当场断。** 这一句要跨过一次重挂才发得出去：钉上新的一条 → 协作那一格
      连 `key` 一起换 → 新的 `PinnedThread` 挂起来 → 它自己那个 `pendingAsk` effect 才把话交出去。
      `ask()` 只放一拍，等不到。（`waitFor` 等不到照样红，所以这不是把判据放松。）
    */
    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    const opened = lastThreadId(sent);
    expect(opened).not.toBe("chapter:c3~b");
    expect(opened.startsWith("chapter:c3~")).toBe(true);
    // 「话真的送到了那一条」——只断 id 不同不够：换了条对话但话没送到，也满足那一句。
    expect(chatRuns(sent)[0].body ?? "").toContain("目录上也问一句。");
    await waitFor(() => expect(within(live()).getByText("目录上也问一句。")).toBeVisible());
    expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull();
  });

  it("目录里点一行再发一句：目录收掉，回到那条对话，发给的就是它", async () => {
    const sent = stubBackend({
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
    fireEvent.click(row(/入司这一场再紧一点/));

    await ask("进来之后问一句。");

    // ~~发给的是原来正在说的那一条（`chapter:c3`）~~——点一行现在是**进那条对话**（2026-09-16），
    // 所以这一句落在点的那一条上。
    expect(lastThreadId(sent)).toBe("chapter:c1");
    expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull();
    await waitFor(() => expect(within(live()).getByText("进来之后问一句。")).toBeVisible());
  });

  it("一轮正在跑的时候进目录再点「当前」回来——那一轮没断，轮次都在", async () => {
    const held = heldStream();
    stubBackend({ chat: held.make });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("慢慢说。");
    await waitFor(() =>
      expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(within(live()).getByText(/前半句/)).toBeVisible());

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    // 在目录上：底栏还是「停止回复」——这一轮没有被掐断。
    expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument();

    // 目录里没有这一条（服务端那份是空的），标「当前」的那一行是补上的（原型 D 的 `showNewRow`）。
    fireEvent.click(await waitFor(() => currentRow()));
    await waitFor(() => expect(within(live()).getByText("慢慢说。")).toBeVisible());
    expect(within(live()).getByText(/前半句/)).toBeVisible();

    await act(async () => {
      held.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(within(live()).getByText("前半句，后半句。")).toBeVisible());
  });

  it("B3：进目录的时候那一条在别处被放弃了——点「当前」回来，页边提议卡重读了清单，看到的是「已拒绝」", async () => {
    const items = [pendingCardItem()];
    stubBackend({
      // ⑤-3c 起开页什么都不自动认，所以这条对话得在目录里有一行，作者才点得进去（原来靠
      // 「打开一章接着这章最近说过话的那条」白送）。
      threads: [{ threadId: "chapter:c3", chapterId: "c3", firstMessage: OLD.question }],
      stored: { "chapter:c3": { proposals: ["i1"] } },
      items,
    });
    openWrite();
    goToChapter("青绫纸");
    await openHistory(/旧那条问过的/);
    fireEvent.click(row(/旧那条问过的/));
    await screen.findByRole("button", { name: "应用" });

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    // 服务端那一侧改 `status`，不经过这一格的任何一个动作：只有回来时重读一遍才看得见。
    items[0].status = "rejected";
    fireEvent.click(await waitFor(() => currentRow()));

    await waitFor(() => expect(within(live()).getByText("已拒绝")).toBeInTheDocument());
    expect(within(live()).queryByRole("button", { name: "应用" })).toBeNull();
  });

  it("「下一轮」卡跟着正在说的那一条：进目录就看不见，点「当前」回来还在（B8-4）", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // ⑤-3c：开页停在目录——这一条问的是「卡跟着正在说的那一条藏 / 现」，先进去。
    enterLiveThread();
    // ⑤-3d：**先说一句**，这条对话才建得起来。回来那一下点的是目录里标「当前」那一行，而那一行只认
    // 建起来的那一条（作者 2026-09-17：对话在作者发出第一句时才建）。这一步不改这一条问的事——卡藏
    // 没藏、回来还在不在，和它属于哪一条对话无关。
    await ask("先说一句，这条对话才建得起来。");
    // ~~「正在参考」折起来照旧卸掉~~——B8-4 起侧栏里没有「正在参考」那一段了（D64），它是正在说的那一条最后那张卡。
    expect(within(sidebar()).queryByRole("button", { name: /^正在参考/ })).toBeNull();
    // ~~`within(live())`~~：卡 2026-09-17 起不在对话那个滚动区里，钉在抬头下面（整片还是这一片）。作者 11-14（单子 order-collab-layout-abcf · B） 起卡默认收成输入框上面
    // 那一排标签，先点「共 N 项」摊开。
    fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
    const card = within(livePane()).getByRole("region", { name: "上下文" });

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    expect(card).not.toBeVisible();

    fireEvent.click(await waitFor(() => currentRow()));
    expect(card).toBeVisible();
  });
});

/**
 * 没处理的提议：小红点 + 数字。
 *
 * 作者 2026-09-12：「如果有提议没处理，对话折叠和展开时右上角都有小红点+数字未处理条数就完了」。
 *
 * **数的是作者会看到的卡。** 页边提议卡是每一次 `propose_*` 调用底下一张，那一路**不合并**
 * （`ChangeListPanel` 的 `onlyItemId` 分支：「合并显示（`merged`）在这一路上不参与」）——同一段
 * 被连着改两次，作者点进那条对话看到的是两张卡。下面第一条就钉这件事：先断这两条在整份清单那
 * 一路上**真的会合成一处**（地基，不然这一条问不出「合没合」），再断红点是 2、页边是两张卡。
 */
describe("没处理的提议：历史里的小红点 + 数字", () => {
  const chapter3 = () => {
    const found = work.chapters.find((chapter) => chapter.id === "c3");
    if (found === undefined) throw new Error("fixture broken: 作品里没有 c3");
    return found.text;
  };

  /** 第三章开头那一句被连着改两刀：A1 换掉，A2 接着改 A1 换上去的那一句。 */
  function chain(): ChangeItemView[] {
    const text = chapter3();
    const one = (id: string, position: number, anchor: string, replacement: string) => ({
      id,
      versionRootId: id,
      versionNumber: 1,
      setId: "sa",
      position,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor },
      payload: { text: replacement },
      rationale: "润一下",
      base: { exists: true, chapter_id: "c3", text },
      variantGroup: `g-${id}`,
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending" as const,
    });
    return [
      one("p1", 0, "雨落到第三更才停", "雨到三更才停"),
      one("p2", 1, "雨到三更才停", "雨直到三更才歇"),
    ];
  }

  const threads = [
    { threadId: "chapter:c3", chapterId: "c3", firstMessage: "青绫纸这一段的浆色对不上。" },
    { threadId: "chapter:c3~a", chapterId: "c3", firstMessage: OLD.question },
  ];

  /**
   * 红点那两条读（全书的变更集 + 全书的条目）落定了没有。
   *
   * 可访问名里数字和后半句之间**没有空格**（「2条提议没处理」——读屏那半句前面那个空格在
   * 算可访问名时被收掉了），所以下面一律用 `\s*` 去认。
   */
  const awaitingReads = (sent: Sent[]) =>
    sent.filter((one) => one.method === "GET" && one.url.endsWith("/change-items")).length;

  async function settleAwaiting(sent: Sent[], atLeast: number) {
    await waitFor(() => expect(awaitingReads(sent)).toBeGreaterThanOrEqual(atLeast));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("同一段被两条待定提议连着改——页边是两张卡，红点就是 2；折着那一行和摊开那一格都挂", async () => {
    const items = chain();
    // 地基：这两条在整份清单那一路上真的会合成「一处」。
    const text: WorkText = {
      chapters: { c3: chapter3() },
      nodeBodies: {},
      cardTextAt: () => undefined,
      timePoint: () => undefined,
      cardExistence: () => undefined,
      planNode: () => undefined,
      relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
      chapter: () => undefined,
      beat: () => undefined,
      material: () => undefined,
      writingRule: () => undefined,
      volume: () => undefined,
      manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    };
    const spots = foldChanges(items, text).spots;
    expect(spots).toHaveLength(1);
    expect(spots[0].steps).toHaveLength(2);

    const sent = stubBackend({
      threads,
      stored: { "chapter:c3~a": { proposals: ["p1", "p2"] } },
      sets: [{ id: "sa", threadId: "chapter:c3~a" }],
      items,
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    await openHistory(/旧那条问过的/);
    await settleAwaiting(sent, 1);
    expect(row(/旧那条问过的/)).toHaveAccessibleName(expect.stringMatching(/2\s*条提议没处理/));
    // 当前那条（旧形状）一条待定都没有：不挂。
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(
      expect.not.stringContaining("条提议没处理"),
    );

    // ~~点一行进只读那一片，那里是两张只读卡（B5，D21）：说「待你处理」但一颗能点的都没有~~——
    // 只读那一层 2026-09-16 删了。点一行进的就是那条对话，页边直接是两张**还能点**的卡。
    fireEvent.click(row(/旧那条问过的/));
    await waitFor(() =>
      expect(within(sidebar()).getAllByRole("button", { name: "放弃" })).toHaveLength(2),
    );
  });

  it("一条对话全处理完——没有红点，也不挂一个「0」", async () => {
    const [adopted, rejected] = chain();
    const sent = stubBackend({
      threads,
      stored: { "chapter:c3~a": { proposals: ["p1", "p2"] } },
      sets: [{ id: "sa", threadId: "chapter:c3~a" }],
      items: [
        { ...adopted, status: "adopted" },
        { ...rejected, status: "rejected" },
      ],
    });
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    await openHistory(/旧那条问过的/);
    await settleAwaiting(sent, 1);
    expect(row(/旧那条问过的/)).toHaveAccessibleName(expect.not.stringContaining("条提议没处理"));
    expect(within(row(/旧那条问过的/)).queryByText("0")).toBeNull();

    // 进那条对话之后也一样：没有红点，也不挂一个「0」。（~~只读那一片里~~——只读 2026-09-16 删了。）
    fireEvent.click(row(/旧那条问过的/));
    // 这一条的 stored 是 `{ proposals: [...] }`，轮次里是 `storedThreadWithProposals` 写的那句话，
    // **没有** `OLD.answer`——拿它等会等不到。
    await waitFor(() => expect(within(live()).getByText("这一段再想想。（1）")).toBeVisible());
    expect(within(live()).queryByText(/条提议没处理/)).toBeNull();
    expect(within(live()).queryByText("0")).toBeNull();
  });

  it("当前那条：放弃一条之后再摊开历史，那一行的数跟着变", async () => {
    const items = [{ ...pendingCardItem(), id: "q1", setId: "sc" }];
    const sent = stubBackend({
      threads: [threads[0]],
      stored: { "chapter:c3": { proposals: ["q1"] } },
      sets: [{ id: "sc", threadId: "chapter:c3" }],
      items,
    });
    openWrite();
    goToChapter("青绫纸");
    // ⑤-3c：开页停在目录、不自动认——先点进那一条，页边那张卡才读得起来。
    await openHistory(/青绫纸这一段的浆色对不上/);
    fireEvent.click(row(/青绫纸这一段的浆色对不上/));
    await screen.findByRole("button", { name: "应用" });

    await openHistory(/青绫纸这一段的浆色对不上/);
    await settleAwaiting(sent, 1);
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(
      expect.stringMatching(/1\s*条提议没处理/),
    );

    // ~~收起历史~~ 回到正在说的那一条（B8-3），在页边那张卡上放弃它。
    fireEvent.click(currentRow());
    discardWithoutNote(within(sidebar()).getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(items[0].status).toBe("rejected"));

    const before = awaitingReads(sent);
    await openHistory(/青绫纸这一段的浆色对不上/);
    await settleAwaiting(sent, before + 1);
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(
      expect.not.stringContaining("条提议没处理"),
    );
  });
});
