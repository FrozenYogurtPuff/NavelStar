import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView, ChangeStatus } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { CollabHistory, type DirectoryMemory, type HistoryGroupBy } from "./CollabHistory";
import { ReadOnlyProposal } from "./ReadOnlyProposal";
import type { ThreadFilter } from "./collabOutcome";

/**
 * 协作历史 —— 整本书的协作脉络在协作那一格里摊开。
 *
 * 作者的裁决是**两件事**：点一条就**原地只读**摊开；想接着说，另有一个明确动作把
 * 作者**切到那一章**去。所以这里问的也是两件：
 *
 * - 只读那一片里**结构上就没有发送这回事**（§2）。不是「输入框藏起来了」——藏起来
 *   的输入框还是输入框。
 * - 「接着这条说」和作者自己去点那一章是**同一回事**（§5）：切过去之后活
 *   脉络钉的焦点，必须就是那条历史的焦点。
 *
 * 外加一条最容易被悄悄做没的：**章被删掉的那条脉络照样要列出来**，写明「已删除的
 * 章」，切换动作明确不可用并说清为什么。
 */

type Sent = { url: string; headers: Record<string, string>; body: string | null };

/** 目录里那四行。顺序照服务端给的（`updated_at DESC`）原样排。 */
const NOW = new Date().toISOString();

function summaries() {
  return [
    {
      threadId: "chapter:c3",
      focus: { kind: "chapter", id: "c3" },
      createdAt: NOW,
      updatedAt: NOW,
      roundCount: 4,
      firstMessage: "青绫纸这一段的浆色对不上。",
    },
    {
      threadId: "chapter:c1",
      focus: { kind: "chapter", id: "c1" },
      createdAt: NOW,
      updatedAt: NOW,
      roundCount: 2,
      firstMessage: "入司这一场再紧一点。",
    },
    {
      threadId: "chapter:zzz",
      focus: { kind: "chapter", id: "zzz" },
      createdAt: NOW,
      updatedAt: NOW,
      roundCount: 1,
      firstMessage: "这一章后来被删掉了。",
    },
    {
      threadId: "chapter:c5",
      focus: { kind: "chapter", id: "c5" },
      createdAt: NOW,
      updatedAt: NOW,
      roundCount: 0,
      firstMessage: null,
    },
  ];
}

/** 每条脉络里的那一轮。key 是 `threadId`。 */
const STORED: Record<string, { question: string; answer: string }> = {
  "chapter:c1": { question: "入司这一场再紧一点。", answer: "把点卯那两句并了。" },
  "chapter:zzz": { question: "这一章后来被删掉了。", answer: "那时候还在的时候说的。" },
};

/**
 * `threads` 只有那条改名守卫会传（它要的是「一条都没有」那一态）。
 *
 * `chat` 只有「一轮正在跑的时候摊开历史」那一条会传：它要一条**不马上关**的流。缺省
 * 是一轮当场说完的空对话。
 */
function stubBackend(
  threads: ReturnType<typeof summaries> = summaries(),
  chat?: (threadId: string) => Response,
): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push({ url, headers, body: init?.body === undefined ? null : String(init.body) });
      // 目录：`/agent/threads` 后面**没有**那一道斜杠。
      if (url.endsWith("/agent/threads")) {
        return new Response(JSON.stringify(threads), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        const one = STORED[threadId];
        const rounds =
          one === undefined
            ? []
            : [
                {
                  id: "r1",
                  userMessage: one.question,
                  contextText: "（清单）",
                  assistantText: one.answer,
                  assistantTextUnavailable: false,
                  // 段流在手上就以它为准（`parseStoredThread`），空数组会被当成
                  // 「这一轮什么都没发生」——那样这条测试问的就不是回答了。
                  segments: [{ kind: "text", text: one.answer }],
                  toolCalls: [],
                },
              ];
        return new Response(JSON.stringify({ rounds }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/agent/chat")) {
        if (init?.body === undefined || init.body === null) {
          return new Response(JSON.stringify({ detail: "request body must be non-empty JSON" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (chat !== undefined) return chat(headers["x-agent-thread-id"]);
        const events = [
          { type: "RUN_STARTED", threadId: headers["x-agent-thread-id"], runId: "r1" },
          { type: "RUN_FINISHED", threadId: headers["x-agent-thread-id"], runId: "r1" },
        ];
        return new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      return new Response(JSON.stringify({ revision: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return sent;
}

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

function sidebar() {
  return screen.getByRole("complementary", { name: "统一侧边栏" });
}

/**
 * 章那一行。认的是章名**那一个节点**：松筛整行的可访问名会连纲目预览（一段纲目里
 * 可以出现别的章的名字）和右边那颗「去故事计划改…的章纲」的箭头一起捞到。
 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

/** 进目录（正在说的那一条左上「‹ 历史」，B8-3），等目录读回来。 */
async function openHistory() {
  fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
  await waitFor(() =>
    expect(within(sidebar()).getByRole("button", { name: /入司这一场再紧一点/ })).toBeInTheDocument(),
  );
}

/** 目录里那一行（章名 · 首句 · 轮数 · 时间连起来就是它的可访问名）。 */
function row(pattern: RegExp) {
  return within(sidebar()).getByRole("button", { name: pattern });
}

/** 摊开的那一片只读区。它是唯一一个叫这个名字的 region。 */
function readOnly() {
  return within(sidebar()).getByRole("region", { name: "只读的协作记录" });
}

/** 目录里标「当前」的那一行（`aria-current`）。点它回到正在说的那一条（B8-3，§13.2）。只在目录里找，正好一行。 */
function currentRow() {
  const found = sidebar().querySelectorAll<HTMLElement>('[data-collab-scroll="index"] button[aria-current="true"]');
  if (found.length !== 1) throw new Error(`目录里标「当前」的应当正好一行，现在是 ${found.length} 行`);
  return found[0];
}

/** 正在说的那一条的滚动区。抬头另算：抬头上也写着这一条的第一句（B8-3，同原型 D）。 */
function live() {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-scroll="live"]');
  if (pane === null) throw new Error("正在说的那一条的滚动区不在");
  return pane;
}

/** 眼前是正在说的那一条：目录、只读那一条都不在，它的滚动区看得见。 */
function expectLive() {
  expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
  expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull();
  expect(live()).toBeVisible();
}

/** 「发送」真的走得通那一条通道上的请求（探测那一发没有 body，不算）。 */
function chatRuns(sent: Sent[]) {
  return sent.filter((one) => one.url.includes("/agent/chat") && one.body !== null);
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("协作历史", () => {
  it("目录一行写清四件事：章名、首句、轮数、最近时间", async () => {
    stubBackend();
    openWrite();
    await openHistory();

    const c1 = row(/入司这一场再紧一点/);
    // ~~章名在这一行的可访问名里~~——B5 按章归档（原型 C 的卷宗）：章名在这一行所在那一组的组头上，一章一组。
    expect(within(sidebar()).getByRole("group", { name: "第1章 入司" })).toContainElement(c1);
    expect(c1).toHaveAccessibleName(expect.stringContaining("2 轮"));
    // ~~`clockLabel` 那套写法：刚刚更新过的那条念「今天 HH:MM」~~——prd「历史」：相对时间（`relativeTime`），
    // 刚刚更新过的那条念「刚刚」。仍然不是一串 ISO。
    expect(c1.textContent ?? "").toContain("刚刚");
    expect(c1.textContent ?? "").not.toMatch(/\d{4}-\d\d-\d\d/);
  });

  it("没有说过话的那一条，首句那一格给的是退路文案，不是空白", async () => {
    stubBackend();
    openWrite();
    await openHistory();

    // `firstMessage` 是 `null`。这一行照样认得出是第五章（在「火班」那一组里，B5），也照样说得出它是空的。
    const c5 = within(within(sidebar()).getByRole("group", { name: /火班/ })).getByRole("button", { name: /轮/ });
    // ~~「还没有说过话」~~——D29：和空对话那一句同一件事一个说法。
    expect(c5).toHaveAccessibleName(expect.stringContaining("当前无协作记录"));
    expect(c5).toHaveAccessibleName(expect.stringContaining("0 轮"));
  });

  it("当前这一章那条标着「当前」，点它是回到正在说的那一条", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();

    // ~~摊开历史时活的那一格是**卸掉**的，不是藏起来。~~ 2026-09-11 作者推翻：「这个问答
    // 底栏总是出现，不与旁边的历史挂钩。」摊开历史时底栏**还在**，而且还在正文那一列里、
    // 不在侧边栏里——问的是 DOM 位置，口径同 `VariantAWrite.test.tsx`「协作输入框 · 浮在
    // 正文底栏上」。
    expect(screen.getByRole("main")).toContainElement(screen.getByLabelText("对这一章说点什么"));
    expect(within(sidebar()).queryByLabelText("对这一章说点什么")).toBeNull();

    const current = row(/青绫纸这一段的浆色对不上/);
    expect(current).toHaveAccessibleName(expect.stringContaining("当前"));
    expect(current).toBe(currentRow());
    // 当前那条不进只读——同一条脉络当场两份，作者分不清哪份是真的。~~点它是收起历史~~ 点它是回到正在说的那一条
    // （B8-3，§13.2）。
    fireEvent.click(current);
    expectLive();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  });

  it("只读那一片里没有任何可提交的输入，也没有起过一轮", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();
    const before = sent.filter((one) => one.url.includes("/agent/chat")).length;

    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());

    // §2 的那一句：**结构上没有发送这回事**。三个问法各挡一种「只是没画出来」。
    expect(within(readOnly()).queryByLabelText("对这一章说点什么")).toBeNull();
    expect(within(readOnly()).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(readOnly()).queryByRole("button", { name: "发送" })).toBeNull();
    // ~~整格里也不该有——活的那一格已经卸掉了，多出来一个就是历史自己带来的。~~
    // 2026-09-11 起底栏常驻：整页上**有**一个，但它在正文那一列里；侧边栏里一个都不许
    // 有——那里多出来一个，就是历史自己带来的。
    expect(within(sidebar()).queryByLabelText("对这一章说点什么")).toBeNull();
    expect(screen.getByRole("main")).toContainElement(screen.getByLabelText("对这一章说点什么"));

    // 也没有 runtime：摊开只读没有往 `/agent/chat` 上发过任何东西（连探测都没有）。
    expect(sent.filter((one) => one.url.includes("/agent/chat"))).toHaveLength(before);
  });

  it("章被删掉的那条照样列出来，切换动作明确不可用并说了为什么", async () => {
    stubBackend();
    openWrite();
    await openHistory();

    // 不许悄悄滤掉，也不许显示空白：作者要能认出这是哪一条。B5 起它在最后一组「已删除的章」里（D23）。
    const gone = row(/这一章后来被删掉了/);
    const groups = within(sidebar())
      .getAllByRole("group")
      .filter((group) => group.hasAttribute("data-history-group"));
    expect(groups[groups.length - 1]).toHaveAccessibleName("已删除的章");
    expect(groups[groups.length - 1]).toContainElement(gone);

    fireEvent.click(gone);
    await waitFor(() =>
      expect(within(readOnly()).getByText("那时候还在的时候说的。")).toBeInTheDocument(),
    );
    const move = within(readOnly()).getByRole("button", { name: "接着这条说" });
    expect(move).toBeDisabled();
    expect(within(readOnly()).getByText(/这一章已经不在作品里了/)).toBeInTheDocument();
  });

  /**
   * **没起名 ≠ 已删除。**
   *
   * 目录每一行的标题都从 `VariantAWrite` 的 `lookupChapterName` 来，而那个函数的
   * `null` 有专门含义：这一章不在书里了，于是上面那一行印「已删除的章」。空名要是
   * 也走进那一支，一章还好端端在书里、只是没起名，作者却被告知它已经删了——比留一
   * 片空白还糟。空白同样不行：这一行左右两种失败态都是有字的，一行空白混在里面，
   * 作者看见的是「这一行坏了」。
   *
   * 变异：`lookupChapterName` 改回裸 `title` → 这一条必须红。
   */
  it("没起名的那一章，历史那一行写着「未命名」，不是空白也不是「已删除的章」", async () => {
    stubBackend();
    openWrite({
      ...work,
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c3" ? { ...chapter, title: "" } : chapter,
      ),
    });
    await openHistory();

    // B5 起章名在这一行所在那一组的组头上（按章归档），问的是那一组叫什么。
    const unnamed = row(/青绫纸这一段的浆色对不上/).closest<HTMLElement>("[data-history-group]");
    expect(unnamed).toHaveAccessibleName(expect.stringContaining("第3章 未命名"));
    expect(unnamed).toHaveAccessibleName(
      expect.not.stringContaining("已删除的章"),
    );
  });

  it("「接着这条说」之后，活脉络钉的就是那条历史的那一章", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();

    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());
    fireEvent.click(within(readOnly()).getByRole("button", { name: "接着这条说" }));

    // 切过去之后历史收起来，作者面对的是活的那一格。
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());

    // §5 的判据：真发一轮出去，服务端收到的焦点必须就是那条历史的焦点。
    // 光看界面不算数——「打开了另一条 thread 还允许发送」在界面上长得一模一样。
    await ask("接着上次那句说。");
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    expect(runs[0].headers["x-agent-thread-id"]).toBe("chapter:c1");
    expect(JSON.parse(runs[0].headers["x-agent-focus"])).toEqual({ id: "c1", kind: "chapter" });
  });

  it("一条都没有时那句退路文案说的是「协作记录」，不是改名前的「协作脉络」", async () => {
    // **这条守的是界面上的字，不是仓里的字。** 全仓 grep 「协作脉络」会把注释、
    // prd 和归档记录一起扫进去——那些是记录，改名不该动它们（`CollabHistory.tsx`
    // 抬头引的就是作者说这句话时的原词）。所以判据落在**渲染出来的那一片**上：
    // 注释和文档结构上就进不了 `textContent`，不需要另写一套「怎么把注释排除掉」。
    //
    // 管的范围到此为止：协作那一格渲染出来的文字。只读那一片的**可访问名**不在
    // `textContent` 里，它由上面 `readOnly()` 那三处 `getByRole` 咬着——改回旧名，
    // 那三条当场找不到这个 region。两处合起来才是这次改名的全部用户可见面。
    stubBackend([]);
    openWrite();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));

    await waitFor(() =>
      expect(within(sidebar()).getByText(/这本书还没有过协作记录/)).toBeInTheDocument(),
    );
    expect(sidebar().textContent ?? "").not.toContain("协作脉络");
  });
});

// ---------------------------------------------------------------------------
// B5：卷宗目录（按章 / 按时间 / 三个筛选 / 小方块）+ 点进那一条（只读、导航条、只读提议卡）
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/**
 * 一本有五条对话的书：今天一条（第三章，两轮都提过东西）、昨天一条（第一章，提过一条被放弃的）、更早三条（第一章另
 * 一条只讨论的、钉在已删除的章上的、认不出钉在哪的）。服务端次序照 `updated_at DESC`。
 */
const BOOK_THREADS = [
  { threadId: "chapter:c3", focus: { kind: "chapter", id: "c3" }, updatedAt: ago(0), roundCount: 3, firstMessage: "青绫纸这一段的浆色对不上。" },
  { threadId: "chapter:c1", focus: { kind: "chapter", id: "c1" }, updatedAt: ago(DAY), roundCount: 2, firstMessage: "入司这一场再紧一点。" },
  { threadId: "chapter:c1~b", focus: { kind: "chapter", id: "c1" }, updatedAt: ago(10 * DAY), roundCount: 1, firstMessage: "点卯那一段先放着。" },
  { threadId: "chapter:zzz", focus: { kind: "chapter", id: "zzz" }, updatedAt: ago(10 * DAY), roundCount: 1, firstMessage: "这一章后来被删掉了。" },
  { threadId: "world:w", focus: { kind: "world" }, updatedAt: ago(10 * DAY), roundCount: 1, firstMessage: "世界观这边问一句。" },
];

/** 原文与修改后一个字都不重，逐字 / 对照两种摆法下都各自连成一段，`textContent` 认得出来。 */
const REPLACED = "巡夜司灯笼亮到北衙";
const REPLACEMENT = "青绫纸浆色偏了一线";

function bookItem(id: string, setId: string, status: ChangeStatus, extra: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: REPLACED },
    payload: { text: REPLACEMENT },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: "整章正文" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
    ...extra,
  };
}

const BOOK_SETS: ChangeSetView[] = [
  // 故意倒着给：小方块按那一轮记下的时刻排，不按清单给的次序。
  { id: "sb", threadId: "chapter:c3", roundId: "rb", createdAt: ago(DAY / 24), status: "pending" },
  { id: "sa", threadId: "chapter:c3", roundId: "ra", createdAt: ago(DAY / 12), status: "pending" },
  { id: "sc", threadId: "chapter:c1", roundId: "rc", createdAt: ago(DAY), status: "pending" },
];

const BOOK_ITEMS: ChangeItemView[] = [
  bookItem("a1", "sa", "adopted"),
  bookItem("b1", "sb", "pending", {
    kind: "card.description",
    target: { kind: "concept", id: "k1" },
    payload: { description: "巡夜司夜官，已认出青绫纸。" },
    base: { exists: true, kind: "concept", id: "k1", description: "巡夜司夜官。", at: null },
  }),
  bookItem("c1x", "sc", "rejected"),
];

function stubBook(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, headers, body });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) {
        return json(BOOK_THREADS.map((one) => ({ ...one, createdAt: one.updatedAt })));
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        return json(threadId === "chapter:c3" ? storedThreadWithProposals(["a1", "b1"]) : { rounds: [] });
      }
      if (url.includes("/agent/chat")) {
        if (body === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headers["x-agent-thread-id"];
        const events = [
          { type: "RUN_STARTED", threadId, runId: "r1" },
          { type: "RUN_FINISHED", threadId, runId: "r1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.endsWith("/change-items")) return json(BOOK_ITEMS);
      if (url.includes("/items")) return json(BOOK_ITEMS.filter((item) => url.includes(`/${item.setId}/items`)));
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId");
        return json(asked === null ? BOOK_SETS : BOOK_SETS.filter((set) => set.threadId === asked));
      }
      return json({ revision: 1 });
    }),
  );
  return sent;
}

/** 目录里的分组（章、两个兜底组、时间段），按 DOM 次序。 */
function historyGroups() {
  return within(sidebar())
    .getAllByRole("group")
    .filter((group) => group.hasAttribute("data-history-group"));
}

const groupNames = () => historyGroups().map((group) => group.getAttribute("aria-label"));
const chip = (label: string) => within(sidebar()).getByRole("button", { name: new RegExp(`^${label}`) });
const byTime = () => within(sidebar()).getByRole("button", { name: "按时间" });

describe("历史卷宗（B5）：按章 / 按时间 / 三个筛选", () => {
  it("按章：章按书里的先后，当前章那一组标「当前章」；已删除的章、认不出钉在哪各成一组排在最后", async () => {
    stubBook();
    openWrite();
    await openHistory();

    expect(groupNames()).toEqual(["第1章 入司", "第3章 青绫纸", "已删除的章", "认不出钉在哪"]);
    // 一上来光标在第一章。
    const first = within(sidebar()).getByRole("group", { name: "第1章 入司" });
    expect(within(first).getByText("当前章")).toBeInTheDocument();
    expect(within(sidebar()).getByRole("group", { name: "第3章 青绫纸" })).not.toHaveTextContent("当前章");
    // 同一章的两条都在这一组里；认不出钉在哪的那条照样列出来。
    expect(first).toContainElement(row(/入司这一场再紧一点/));
    expect(first).toContainElement(row(/点卯那一段先放着/));
    expect(within(sidebar()).getByRole("group", { name: "认不出钉在哪" })).toContainElement(row(/世界观这边问一句/));
  });

  it("按时间：今天 / 昨天 / 更早，每行上面写在哪一章；切到按时间、回到正在说的那一条，下次进目录还是按时间", async () => {
    stubBook();
    openWrite();
    await openHistory();

    fireEvent.click(byTime());
    expect(groupNames()).toEqual(["今天", "昨天", "更早"]);
    expect(within(sidebar()).getByRole("group", { name: "昨天" })).toContainElement(row(/入司这一场再紧一点/));
    const earlier = within(sidebar()).getByRole("group", { name: "更早" });
    expect(within(earlier).getByRole("button", { name: /点卯那一段先放着/ })).toHaveAccessibleName(
      expect.stringContaining("第1章 入司"),
    );
    expect(within(earlier).getByRole("button", { name: /这一章后来被删掉了/ })).toHaveAccessibleName(
      expect.stringContaining("已删除的章"),
    );

    fireEvent.click(currentRow());
    expect(within(sidebar()).queryByRole("group", { name: "今天" })).toBeNull();
    await openHistory();
    expect(byTime()).toHaveAttribute("aria-pressed", "true");
    expect(groupNames()).toEqual(["今天", "昨天", "更早"]);
  });

  it("三个筛选带着条数；按下去只剩那一类，换到按时间照样筛着；再按一次取消", async () => {
    stubBook();
    openWrite();
    await openHistory();

    // 待你处理：还有待定的（第三章那条）；已采纳：至少采纳过一条（也是第三章那条）；只讨论：一条提议都没有。
    expect(chip("待你处理")).toHaveAccessibleName(/^待你处理\s*1$/);
    expect(chip("已采纳")).toHaveAccessibleName(/^已采纳\s*1$/);
    expect(chip("只讨论")).toHaveAccessibleName(/^只讨论\s*3$/);

    fireEvent.click(chip("待你处理"));
    expect(chip("待你处理")).toHaveAttribute("aria-pressed", "true");
    expect(row(/青绫纸这一段的浆色对不上/)).toBeInTheDocument();
    expect(within(sidebar()).queryByRole("button", { name: /入司这一场再紧一点/ })).toBeNull();
    fireEvent.click(byTime());
    expect(row(/青绫纸这一段的浆色对不上/)).toBeInTheDocument();
    expect(within(sidebar()).queryByRole("button", { name: /入司这一场再紧一点/ })).toBeNull();

    fireEvent.click(chip("只讨论"));
    for (const shown of [/点卯那一段先放着/, /这一章后来被删掉了/, /世界观这边问一句/]) {
      expect(row(shown)).toBeInTheDocument();
    }
    expect(within(sidebar()).queryByRole("button", { name: /青绫纸这一段的浆色对不上/ })).toBeNull();
    // 放弃过一条的那条不算只讨论：它提过东西。
    expect(within(sidebar()).queryByRole("button", { name: /入司这一场再紧一点/ })).toBeNull();

    fireEvent.click(chip("只讨论"));
    expect(chip("只讨论")).toHaveAttribute("aria-pressed", "false");
    expect(row(/入司这一场再紧一点/)).toBeInTheDocument();
  });

  it("每一行：提过东西的那几轮各一个小方块，按那一轮的先后；「N 轮」照写总数；红点照旧", async () => {
    stubBook();
    openWrite();
    await openHistory();

    const marksOf = (pattern: RegExp) =>
      [...(row(pattern).querySelector("[data-round-marks]")?.children ?? [])].map(
        (mark) => (mark as HTMLElement).dataset.mark,
      );
    expect(marksOf(/青绫纸这一段的浆色对不上/)).toEqual(["adopted", "pending"]);
    expect(marksOf(/入司这一场再紧一点/)).toEqual(["rejected"]);
    expect(marksOf(/点卯那一段先放着/)).toEqual([]);
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(expect.stringContaining("3 轮"));
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(expect.stringMatching(/1\s*条提议没处理/));
  });
});

describe("只读卡 · 长改动「收回」回位（D59）", () => {
  it("回到的是整张只读卡的开头，不是正文那一截", () => {
    const run = (count: number, start: number) =>
      Array.from({ length: count }, (_, index) => String.fromCodePoint(start + index)).join("");
    const item = bookItem("ro-long", "sa", "adopted", {
      target: { chapter_id: "c3", anchor: run(150, 0x4e00) },
      payload: { text: run(150, 0x5e00) },
    });
    render(
      <div style={{ overflowY: "auto" }}>
        <ReadOnlyProposal item={item} summary="提议改 第3章 青绫纸" />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开全文" }));
    const back = screen.getByRole("button", { name: "收回" });
    const card = back.closest("[data-fold-block]") as HTMLElement;
    expect(card).toHaveAttribute("data-read-only-proposal", "ro-long");
    // jsdom 不排版：位置由这里给。副本上量到的那一次：卡顶离可视顶端 −2240.5。
    const pane = card.parentElement as HTMLElement;
    let scrollTop = 2395;
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    pane.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    card.getBoundingClientRect = () => ({ top: 100 - 2240.5 }) as DOMRect;
    fireEvent.click(back);
    expect(scrollTop).toBe(2395 - 2250.5);
  });
});

describe("历史里点进一条（B5，D20 / D21）", () => {
  it("顶上「‹ 历史 · 章名 · 只读」、右边导航条；提议卡只读：状态 + 自己记下的前→后，没有一颗动作按钮", async () => {
    stubBook();
    openWrite();
    await openHistory();
    fireEvent.click(row(/青绫纸这一段的浆色对不上/));

    await waitFor(() => expect(readOnly().querySelectorAll("[data-read-only-proposal]")).toHaveLength(2));
    const view = readOnly();
    expect(within(view).getByRole("button", { name: "历史" })).toBeInTheDocument();
    expect(within(view).getByText("第3章 青绫纸")).toBeInTheDocument();
    expect(within(view).getByText("只读")).toBeInTheDocument();
    expect(within(view).getByRole("listbox", { name: "快速跳转" })).toBeInTheDocument();
    // 目录那一片换走了（D20：点进那一条，不是在那一行底下摊开）。
    expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull();

    const adopted = view.querySelector<HTMLElement>('[data-read-only-proposal="a1"]');
    const pending = view.querySelector<HTMLElement>('[data-read-only-proposal="b1"]');
    if (adopted === null || pending === null) throw new Error("只读提议卡没画出来");
    expect(within(adopted).getByText("已采纳")).toBeInTheDocument();
    // 前→后是这一条自己记下的：原文是要换掉的那一截（不是 `base.text` 那一整章），修改后是 agent 的原话。
    expect(adopted.textContent).toContain(REPLACED);
    expect(adopted.textContent).toContain(REPLACEMENT);
    expect(adopted.textContent).not.toContain("整章正文");
    expect(within(pending).getByText("待你处理")).toBeInTheDocument();
    // 没有任何动作：卡里的按钮只许是「看的方式」。
    for (const card of [adopted, pending]) {
      for (const button of within(card).queryAllByRole("button")) {
        expect(["逐字", "对照", "展开全文", "收回"]).toContain(button.textContent);
      }
    }
    expect(within(view).queryByRole("button", { name: /^(应用|仍然应用|放弃|撤回)$/ })).toBeNull();
  });

  it("「‹ 历史」回到目录；「返回当前」回到正在说的那一条", async () => {
    stubBook();
    openWrite();
    await openHistory();

    fireEvent.click(row(/青绫纸这一段的浆色对不上/));
    await waitFor(() => expect(within(readOnly()).getByRole("button", { name: "历史" })).toBeInTheDocument());
    fireEvent.click(within(readOnly()).getByRole("button", { name: "历史" }));
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
    expect(row(/青绫纸这一段的浆色对不上/)).toBeVisible();

    fireEvent.click(row(/青绫纸这一段的浆色对不上/));
    await waitFor(() => expect(within(readOnly()).getByRole("button", { name: "返回当前" })).toBeInTheDocument());
    fireEvent.click(within(readOnly()).getByRole("button", { name: "返回当前" }));
    expectLive();
  });
});

/**
 * D21：只读那一片**结构上**没有写这回事——不是「按钮藏起来了」。判据落在 import 上：这两份文件要能发送、能改清单、能
 * 撤回，得先在 import 里写出那几个名字。名单：`design.md` §6.2 的八个（含撤回的三个）+ 撤回在会话上的那一个
 * （`restoreRemoved`）+ 会话本身、清单写口、runtime 两个包。
 *
 * 变异：往 `CollabHistory.tsx` 头上加一行 `import { Composer } from "./CollabThread";`——这一条必须红。
 */
describe("只读那两份文件的 import（D21）", () => {
  const FORBIDDEN_NAMES = [
    "Composer",
    "ChangeListPanel",
    "ChangeListTab",
    "useAgUiRuntime",
    "AssistantRuntimeProvider",
    "probeModel",
    "PendingAsk",
    "useSession",
    "setChangeItemStatus",
    "revertChangeItem",
    "restoreRemovedChange",
    "assessUndo",
    "restoreRemoved",
    "getTombstone",
    "applicationOf",
  ];
  const FORBIDDEN_MODULES = ["./ChangeListPanel", "../session", "@assistant-ui/react", "@assistant-ui/react-ag-ui"];

  for (const file of ["CollabHistory.tsx", "ReadOnlyProposal.tsx"]) {
    it(`${file} 不 import 任何会写的东西`, () => {
      const source = readFileSync(join(__dirname, file), "utf8");
      // 只认行首的 import 语句：文件抬头的注释里就写着「不 import `Composer`」，不能被当成一条 import。
      const imports = [...source.matchAll(/^import\s+(?:type\s+)?([\s\S]*?)\s+from\s+"([^"]+)";/gm)];
      // 前提：真的量到了 import。量不到就是正则坏了，下面几句会白绿。
      expect(imports.length).toBeGreaterThanOrEqual(3);
      const names = imports.flatMap((match) =>
        match[1]
          .replace(/[{}]/g, " ")
          .split(/[\s,]+/)
          .filter((word) => word !== "" && word !== "type" && word !== "as"),
      );
      const modules = imports.map((match) => match[2]);
      for (const name of FORBIDDEN_NAMES) expect(names, `${file} import 了 ${name}`).not.toContain(name);
      for (const module of FORBIDDEN_MODULES) expect(modules, `${file} import 了 ${module}`).not.toContain(module);
      expect(source).not.toMatch(/\bimport\(/);
    });
  }
});

/**
 * 「按章显示的时候默认 scroll 到当前章为起始的位置」（作者）。jsdom 不排版：目录的滚动区（B8-3 起它自己一个，D66）可视区顶在 0、高 300；按内容坐标，
 * 第一章那一组顶在 0，第三章那一组（当前章）顶在 200，目录内容到 350 为止——当前章下面不够一屏，不垫滚不到。
 */
describe("按章打开：当前章组头贴在可视区顶端（B5）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const GROUP_TOP: Record<string, number> = { c1: 0, c3: 200 };

  function Harness() {
    const [groupBy, setGroupBy] = useState<HistoryGroupBy>("chapter");
    const [filter, setFilter] = useState<ThreadFilter | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const [memory, setMemory] = useState<DirectoryMemory | null>(null);
    const names: Record<string, string> = { c1: "第1章 入司", c3: "第3章 青绫纸" };
    // B8-3：目录、只读那一条各自一个滚动区（D66）；在哪一种视图、目录滚到哪儿由上一层记（`CollabTab`），这里照它接。
    return (
      <div>
        <CollabHistory
          openId={openId}
          onOpen={setOpenId}
          onBack={() => setOpenId(null)}
          newThread={{ blocked: false, onNew: () => {} }}
          directoryMemory={memory}
          onDirectoryMemory={setMemory}
          currentThreadId="chapter:c1"
          currentChapterId="c3"
          chapterOrder={["c1", "c3"]}
          groupBy={groupBy}
          onGroupBy={setGroupBy}
          filter={filter}
          onFilter={setFilter}
          nowTimeId={null}
          lookupChapterName={(id) => names[id] ?? null}
          lookupTimePointTitle={() => null}
          lookupCardLabel={() => null}
          lookupBeatTitle={() => null}
          lookupPlanNodeDescendantCount={() => null}
          onContinue={() => {}}
          onBackToLive={() => {}}
        />
      </div>
    );
  }

  /** 目录自己的滚动区（D66）。从只读那一条退回来时目录是重挂的，所以每次现找。 */
  const indexPane = () => document.querySelector<HTMLElement>('[data-collab-scroll="index"]');

  async function mountAnchored() {
    stubBook();
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "index" ? 300 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const pane = indexPane();
      const shift = pane?.scrollTop ?? 0;
      const group = this.dataset.chapterGroup;
      const box =
        this === pane
          ? { top: 0, bottom: 300 }
          : pane !== null && this.parentElement === pane
            ? { top: -shift, bottom: 350 - shift }
            : group !== undefined && group in GROUP_TOP
              ? { top: GROUP_TOP[group] - shift, bottom: GROUP_TOP[group] + 100 - shift }
              : { top: 0, bottom: 0 };
      return { ...box, left: 0, right: 0, width: 0, height: box.bottom - box.top, x: 0, y: box.top, toJSON: () => ({}) } as DOMRect;
    });
    // 照应用的样子包一层 `StrictMode`（`main.tsx`）：开发态下 layout effect 会跑两遍。「退回来回到原处」第一版在第一遍
    // 里把记下的位置用掉、第二遍就当没有、又拽回当前章——不包这一层测不出来（B5 真浏览器自查时抓到的）。
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByRole("group", { name: "第3章 青绫纸" })).toBeInTheDocument());
    const pane = indexPane();
    if (pane === null) throw new Error("目录的滚动区不在");
    return pane;
  }

  it("当前章那一组的组头贴顶，前面的章还在上面；当前章下面不够一屏就垫够", async () => {
    const pane = await mountAnchored();
    expect(pane.scrollTop).toBe(200);
    const current = screen.getByRole("group", { name: "第3章 青绫纸" });
    expect(
      screen.getByRole("group", { name: "第1章 入司" }).compareDocumentPosition(current) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 200 + 300 − 350 = 150：垫上这么多，第三章那一组才滚得到顶。
    const spacer = pane.lastElementChild as HTMLElement | null;
    expect(spacer?.style.height).toBe("150px");
  });

  it("换到按时间再换回按章，重新贴顶；从一条只读退回目录，回到点进去之前的位置，不再拽回当前章", async () => {
    const pane = await mountAnchored();
    pane.scrollTop = 40;
    fireEvent.click(screen.getByRole("button", { name: "按时间" }));
    // 按时间从最近往下读：目录顶端在可视区上面，拉到顶上。
    expect(pane.scrollTop).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "按章" }));
    expect(pane.scrollTop).toBe(200);

    // 作者往回翻到第一章，点开那边的一条，再退回来。位置是滚的时候记下的（真浏览器里写 `scrollTop` 也会发滚动事件）。
    pane.scrollTop = 120;
    fireEvent.scroll(pane);
    fireEvent.click(screen.getByRole("button", { name: /点卯那一段先放着/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "历史" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "历史" }));
    // 退回来的目录是重挂的一片（只读那一条换走了它），不是原来那个节点。
    expect(indexPane()).not.toBe(pane);
    expect(indexPane()?.scrollTop).toBe(120);
  });
});

/** 创作页上那一列正文。这一屏上 `<main>` 只有一个（故事计划页那个不在这一屏）。 */
function main() {
  return screen.getByRole("main");
}

function composer() {
  return screen.getByLabelText("对这一章说点什么");
}

/** 顶栏上那三页。同 `VariantAWrite.test.tsx` 的 `goToSurface`。 */
function goToSurface(label: "创作" | "故事计划" | "世界观") {
  fireEvent.click(
    within(screen.getAllByRole("banner")[0]).getByRole("button", { name: label }),
  );
}

/**
 * 「不画」= 要么不在 DOM 里，要么在一片 `hidden` 底下。两种都算：这里问的是作者眼前
 * 有没有第二份对话，不问它是卸掉的还是藏起来的——卸掉那一种由判据 A / D 去咬。
 */
function expectNotDrawn(node: HTMLElement | null) {
  if (node !== null) expect(node).not.toBeVisible();
}

/**
 * 一条**不马上关**的流：先说半句，等测试喊 `finish` 再说完。`running` 在这中间一直是真。
 */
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
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  return { make, finish: () => finish() };
}

/**
 * 作者 2026-09-11：「底栏与历史不进行联动。也就是说，这个问答底栏总是出现，不与旁边
 * 的历史挂钩。」推翻的是 `VariantAWrite` 里 `CollabTab` 那段「摊开历史时活的那一格是
 * **卸掉**的」。
 *
 * 五条判据，一条一个 `it`：
 *
 * - **A** 摊开历史时正文底下那条输入栏还在，能打字、能发；
 * - **B** 那时发出去的那一轮发给**当前这一章**，不是历史里点开的那一条；而且发出去
 *   那一下「历史」收起（作者 2026-09-12：「发了就自动收起历史」），三页一样；
 * - **C** 侧边栏里仍旧只看得见历史，活脉络的轮次不同时画出来；
 * - **D** 正在跑的那一轮摊开历史再收起，没被掐断；
 * - 故事计划页没有正文底栏，输入框画在侧边栏原地——那里摊开历史，它同样不藏。
 *
 * 「它挂在哪」一律问 **DOM 位置**（`toContainElement`），口径同
 * `VariantAWrite.test.tsx`「协作输入框 · 浮在正文底栏上」：「屏幕上有一个输入框」这种问
 * 法，输入框留在侧边栏原地照样绿。
 */
describe("协作底栏 · 摊开历史也还在", () => {
  it("A：摊开历史时底栏还在正文那一列里，打得了字、发得出去", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();

    expect(main()).toContainElement(composer());
    expect(within(sidebar()).queryByLabelText("对这一章说点什么")).toBeNull();

    await ask("还在吗？");
    expect(chatRuns(sent)).toHaveLength(1);
    // 发完清空——这一下落在 portal 那一侧的 state 上，接错树也会红。
    expect(composer()).toHaveValue("");
  });

  it("B：摊开历史时从底栏发出去——发给当前这一章，不是历史里点开的那一条；发出去那一下回到正在说的那一条", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    // 点开的是第一章那一条：只读那一片摊在眼前，作者最容易以为自己在跟它说话。
    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());

    await ask("这一处再压一压。");

    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    expect(runs[0].headers["x-agent-thread-id"]).toBe("chapter:c3");
    expect(JSON.parse(runs[0].headers["x-agent-focus"])).toEqual({ id: "c3", kind: "chapter" });
    // ~~从底栏发出去不收起历史：作者说的就是「不与旁边的历史挂钩」。~~ 作者 2026-09-12：
    // 「发了就自动收起历史」。~~发出去那一下历史收起~~ B8-3（§13.2、D69）：发出去那一下回到正在说的这一条，问的
    // 那句当场看得见——而它发给的仍是上面断过的第三章，不是刚才点开的第一章。
    expectLive();
    await waitFor(() => expect(within(live()).getByText("这一处再压一压。")).toBeVisible());
  });

  /**
   * ~~「钉在哪一章」也不画~~——那个「本条脉络钉在：」横幅作者 2026-09-14 整个删了，这一条里只剩活脉络
   * 那几轮要断。
   */
  it("C：摊开历史时侧边栏里只有历史——活脉络那几轮都不画", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("这一章还缺什么？");
    // 前提：这一轮真的画在活脉络里、看得见。不然下面那几句「看不见」是白断。
    await waitFor(() => expect(within(live()).getByText("这一章还缺什么？")).toBeVisible());

    await openHistory();

    // B8-3 起这一句在正在说的那一条里有两处：抬头（第一句）和那一轮。两处都不许画。
    for (const node of within(sidebar()).queryAllByText("这一章还缺什么？")) expectNotDrawn(node);
    // 历史自己是看得见的。
    expect(row(/入司这一场再紧一点/)).toBeVisible();
  });

  it("D：一轮正在跑的时候进目录、再点「当前」回来——那一轮没断，回来还是那一轮", async () => {
    const held = heldStream();
    stubBackend(summaries(), held.make);
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("慢慢说。");
    await waitFor(() =>
      expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(within(sidebar()).getByText(/前半句/)).toBeVisible());

    await openHistory();
    // 摊开着：底栏还在，而且还是「正在回答…」——这一轮没有被掐断。
    expect(within(main()).getByRole("button", { name: "正在回答…" })).toBeInTheDocument();

    fireEvent.click(currentRow());
    // 回来之后看到的和进目录前是同一份：问的那句、说了一半的那句都在。
    expect(within(live()).getByText("慢慢说。")).toBeVisible();
    expect(within(live()).getByText(/前半句/)).toBeVisible();

    // 流接着往下走，落在的仍是这一轮上。
    await act(async () => {
      held.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(within(sidebar()).getByText("前半句，后半句。")).toBeVisible());
    await waitFor(() =>
      expect(within(main()).getByRole("button", { name: "发送" })).toBeInTheDocument(),
    );
  });

  /**
   * 故事计划页与世界观页**没有**正文底栏的挂点（`agent/composerSlot.tsx`），输入框画在
   * 侧边栏「协作」那一段原地。那两页也有「历史」这颗按钮——量过：`collabSection()`
   * 三页都挂，`CollabTab` 那一行一个字不分页。
   *
   * 裁的是：**那里的输入框同样不藏**，排在历史下面。作者那句话管的是「问答底栏」和历史
   * 的关系，没说哪一页例外；按页分两套规矩，就得在这一格里写「现在是哪一页」，而这一格
   * 从来只认「有没有挂点」。
   */
  it("故事计划页：输入框在侧边栏原地，摊开历史它也还在，排在历史下面、不进只读那一片", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    goToSurface("故事计划");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // 前提：这一页真的没有底栏，输入框在侧边栏里。
    expect(sidebar()).toContainElement(composer());

    await openHistory();
    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());

    expect(sidebar()).toContainElement(composer());
    expect(composer()).toBeVisible();
    expect(readOnly()).not.toContainElement(composer());
    // 排在历史下面：只读那一片在 DOM 次序上先于输入框。~~目录那一行~~——点进一条之后目录换成那一条（D20）。
    expect(
      readOnly().compareDocumentPosition(composer()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await ask("计划页上问一句。");
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    expect(runs[0].headers["x-agent-thread-id"]).not.toBe("chapter:c1");
    // 「发了就自动收起历史」（作者 2026-09-12）同一条规矩，不分页：~~发出去那一下历史收起~~ 发出去那一下回到正在说的
    // 那一条（B8-3），问的那句在侧栏里看得见。
    expectLive();
    await waitFor(() => expect(within(live()).getByText("计划页上问一句。")).toBeVisible());
  });
});

/**
 * §13.2 那张表，一行一条（B8-3）。
 *
 * jsdom 不排版：位置全靠 `scrollTop` 自己记着的那个数。浏览器里藏起来（`display: none`）的滚动区位置会清零、jsdom 不会，
 * 所以凡是问「回来还原」的，都在藏着的时候手动清一次零——不清的话，拿掉还原那一段这几条照样绿（B8-1 复现里差 2651px
 * 的那一下就是它）。位置是滚的时候记的，所以设完 `scrollTop` 都补一个滚动事件（真浏览器里写 `scrollTop` 也会发）。
 *
 * 表里另外两行不在这一组：换排法 / 换筛选、只读那一条「‹ 历史」回目录的位置（上面「按章打开」那一组第二条）。换章不动
 * 滚动区那一行两处守：`VariantAWrite.test.tsx`「光标换章不会把侧栏拽走」数的是谁被滚过，可 jsdom 里 `scrollHeight` 是 0，
 * 「停到最底下」写不下去，那一条看不见它（B8-3 变异 `chapter-switch-lands-bottom` 在那边是绿的）；这一组那一条给了高度。
 *
 * 落点是跟着正在说的那一条报上来的轮数走的，报数在 effect 里，比屏幕上的字晚一拍：断言落点要 `waitFor` 它落定，不能字
 * 一出来就量（满负载下会假红，B8-3 变异基线上抓到的）。
 */
describe("进出落点（§13.2）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const indexPane = () => {
    const pane = sidebar().querySelector<HTMLElement>('[data-collab-scroll="index"]');
    if (pane === null) throw new Error("目录的滚动区不在");
    return pane;
  };

  /** 正在说的那一条的抬头（章名 + 第一句）。 */
  const liveTitle = () => {
    const header = sidebar().querySelector<HTMLElement>('[data-collab-view="live"] header');
    if (header === null) throw new Error("正在说的那一条的抬头不在");
    return header;
  };

  /** 在第三章正在说的那一条里说一句，再把它滚到 500。 */
  async function liveAt500() {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("这一章还缺什么？");
    await waitFor(() => expect(within(live()).getByText("这一章还缺什么？")).toBeVisible());
    const pane = live();
    pane.scrollTop = 500;
    fireEvent.scroll(pane);
    return pane;
  }

  it("目录里点「当前」：回到离开时的位置", async () => {
    const pane = await liveAt500();
    await openHistory();
    pane.scrollTop = 0;
    fireEvent.click(currentRow());
    expectLive();
    expect(live()).toBe(pane);
    expect(pane.scrollTop).toBe(500);
  });

  it("只读那一条点「返回当前」：回到离开时的位置", async () => {
    const pane = await liveAt500();
    await openHistory();
    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());
    pane.scrollTop = 0;
    fireEvent.click(within(readOnly()).getByRole("button", { name: "返回当前" }));
    expectLive();
    expect(pane.scrollTop).toBe(500);
  });

  it("再进目录：回到上次离开目录时的位置", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    const first = indexPane();
    first.scrollTop = 80;
    fireEvent.scroll(first);
    fireEvent.click(currentRow());
    expectLive();

    await openHistory();
    const again = indexPane();
    // 目录是重挂的（回到正在说的那一条时它卸掉了）：位置是记下来还回去的，不是原来那个节点留着的。
    expect(again).not.toBe(first);
    expect(again.scrollTop).toBe(80);
  });

  it("目录里点别的一行：只读那一条停在最底下", async () => {
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "thread" ? 2000 : 0;
    });
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());
    const pane = readOnly().querySelector<HTMLElement>('[data-collab-scroll="thread"]');
    expect(pane?.scrollTop).toBe(2000);
  });

  it("「接着这条说」：等那一条读回来再停到最底下——不拿上一条手上的轮次先落", async () => {
    /*
     * 换过去那一下，协作这一格手上的轮数还是上一条报的（新那一条挂上、报一次之前）。只看「有没有轮次」的话，落点
     * 当场就用掉了，落在上一条的高度上；这一条读回来之后没人再落。滚动区的总高跟着里面的字走，两条不一样高，先落就红。
     */
    STORED["chapter:c3"] = {
      question: "青绫纸这一段的浆色对不上。",
      answer: "浆色那一处改成了月白，前后三处一起改，第二章那一处不动。",
    };
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live"
          ? (this.textContent ?? "").length * 10
          : 0;
      });
      stubBackend();
      openWrite();
      goToChapter("入司");
      await waitFor(() => expect(within(live()).getByText("把点卯那两句并了。")).toBeVisible());
      await openHistory();
      fireEvent.click(row(/青绫纸这一段的浆色对不上/));
      const answer = STORED["chapter:c3"].answer;
      await waitFor(() => expect(within(readOnly()).getByText(answer)).toBeInTheDocument());

      fireEvent.click(within(readOnly()).getByRole("button", { name: "接着这条说" }));

      await waitFor(() => expect(within(live()).getByText(answer)).toBeVisible());
      // 落点跟着「这一条报上来的轮数」走，比字晚一拍到（报数在 effect 里）——等它落定，不是等字。
      await waitFor(() => {
        expect(live().scrollTop).toBeGreaterThan(0);
        expect(live().scrollTop).toBe(live().scrollHeight);
      });
    } finally {
      delete STORED["chapter:c3"];
    }
  });

  it("在目录上从输入框发一句：回到正在说的那一条，新的那一轮顶端停在可视区顶端下方 10px", async () => {
    // 每一轮卡 400 高、一张接一张，第一张顶在内容顶端下 30；正在说的那一条的滚动区顶在 0。内容够高，顶端 +10 够得着
    // （够不着的那一路见下面「一时够不着」那一条）。
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 5000 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const pane = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
      const index = this.dataset.roundIndex;
      const top = index === undefined ? 0 : 30 + Number(index) * 400 - (pane?.scrollTop ?? 0);
      return { top, bottom: top + 400, left: 0, right: 0, width: 0, height: 400, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("第一句。");
    await waitFor(() => expect(within(live()).getByText("第一句。")).toBeVisible());
    await openHistory();

    await ask("第二句。");

    expectLive();
    await waitFor(() => expect(within(live()).getByText("第二句。")).toBeVisible());
    // 第二轮（`data-round-index` 1）的顶端在内容里 430，停在 430 − 10。
    await waitFor(() => expect(live().scrollTop).toBe(420));
  });

  it("在结构树里换章：正在说的那一条不动滚动区（光标换章不许把侧栏拽走）", async () => {
    // 滚动区要有高度，「停到最底下」才写得下去——jsdom 里 `scrollHeight` 是 0，换章时要是落了一次也看不出来
    // （`VariantAWrite.test.tsx`「光标换章不会把侧栏拽走」那一条就是这样漏过去的）。
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 2000 : 0;
    });
    const pane = await liveAt500();
    goToChapter("入司");
    await waitFor(() => expect(within(live()).getByText("把点卯那两句并了。")).toBeVisible());
    // 等抬头换成这一章那一条的第一句：轮数和它是同一次报上来的，要落早落了。
    await waitFor(() => expect(liveTitle()).toHaveTextContent("入司这一场再紧一点。"));
    expect(live()).toBe(pane);
    expect(pane.scrollTop).toBe(500);
  });

  it("目录没能读回来：那一片底下有「返回当前」，点它回到正在说的那一条", async () => {
    // 目录不在，「当前」那一行也不在；不给这一颗，作者就困在这一片里（B8-3 实现时核出来的死路）。
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // 认这一章接着哪一条也读这份目录，所以等章开好了再让它读砸。
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/agent/threads")) return new Response("{}", { status: 500 });
        return base(input, init);
      }),
    );

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    await waitFor(() => expect(within(sidebar()).getByText("协作历史没能读回来")).toBeInTheDocument());
    fireEvent.click(within(sidebar()).getByRole("button", { name: "返回当前" }));
    expectLive();
  });

  /** 自己塞一个能手动触发的 `ResizeObserver`（jsdom 没有）：「内容又长了」那一下由测试喊。挂载之前塞。 */
  function stubResizeObserver() {
    const callbacks: (() => void)[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    return {
      grew: () => act(() => callbacks.forEach((callback) => callback())),
      restore: () => {
        if (original === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
        else Object.defineProperty(globalThis, "ResizeObserver", original);
      },
    };
  }

  it("「接着这条说」停到底之后内容又长了（提议卡读回来）：跟着再贴底；作者自己滚了就不追", async () => {
    // 副本上量到的：落在轮次一报上来那一刻，5 张提议卡随后读回来，又长了 424px，离底差一截（B8-5）。
    const observer = stubResizeObserver();
    STORED["chapter:c3"] = { question: "青绫纸这一段的浆色对不上。", answer: "浆色那一处改成了月白。" };
    let extra = 0;
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live"
          ? (this.textContent ?? "").length * 10 + extra
          : 0;
      });
      stubBackend();
      openWrite();
      goToChapter("入司");
      await waitFor(() => expect(within(live()).getByText("把点卯那两句并了。")).toBeVisible());
      await openHistory();
      fireEvent.click(row(/青绫纸这一段的浆色对不上/));
      await waitFor(() => expect(within(readOnly()).getByText("浆色那一处改成了月白。")).toBeInTheDocument());
      fireEvent.click(within(readOnly()).getByRole("button", { name: "接着这条说" }));
      await waitFor(() => {
        expect(live().scrollTop).toBeGreaterThan(0);
        expect(live().scrollTop).toBe(live().scrollHeight);
      });

      extra = 424;
      observer.grew();
      expect(live().scrollTop).toBe(live().scrollHeight);

      // 作者自己滚了：放手，内容再长也不拽他。
      fireEvent.wheel(live());
      live().scrollTop = 100;
      extra = 900;
      observer.grew();
      expect(live().scrollTop).toBe(100);
    } finally {
      delete STORED["chapter:c3"];
      observer.restore();
    }
  });

  it("从目录发一句、新那一轮顶端 +10 一时够不着：先停在最底下，内容长了再追到 +10", async () => {
    // 副本上量到的：新那一轮只有问的那句，下面内容不够一屏，停在当时的最底下（B8-5）。回答长出来之后要追上去。
    const observer = stubResizeObserver();
    let height = 300;
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? height : 0;
      });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const pane = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
        const index = this.dataset.roundIndex;
        const top = index === undefined ? 0 : 30 + Number(index) * 400 - (pane?.scrollTop ?? 0);
        return { top, bottom: top + 400, left: 0, right: 0, width: 0, height: 400, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
      });
      stubBackend();
      openWrite();
      goToChapter("青绫纸");
      await waitFor(() => expect(composer()).toBeInTheDocument());
      await ask("第一句。");
      await waitFor(() => expect(within(live()).getByText("第一句。")).toBeVisible());
      await openHistory();

      await ask("第二句。");

      expectLive();
      // 第二轮顶端在内容里 430，要停在 420；可内容只有 300 高（jsdom 的可视高是 0），先停在够得着的最底下。
      await waitFor(() => expect(live().scrollTop).toBe(300));
      height = 1400;
      observer.grew();
      expect(live().scrollTop).toBe(420);
    } finally {
      observer.restore();
    }
  });

  it("「＋ 新对话」：停在顶上；目录里给这一条新的补一行「当前」，点它回来", async () => {
    const pane = await liveAt500();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "＋ 新对话" }));
    expect(pane.scrollTop).toBe(0);

    await openHistory();
    // 新的那一条一句还没说，服务端的目录里没有它：补一行「当前」（原型 D 的 `showNewRow`），不然回不来。
    const current = currentRow();
    expect(current).toHaveTextContent("当前无协作记录");
    expect(row(/青绫纸这一段的浆色对不上/)).not.toHaveAttribute("aria-current");
    fireEvent.click(current);
    expectLive();
  });
});

/**
 * 「下一轮」卡（B8-4，`design.md` §13.4、D64）只在正在说的那一条里；收起走 D59。卡的其余几件在 `VariantAWrite.test.tsx`
 * 「「下一轮」卡（B8-4）」那一组。
 */
describe("「下一轮」卡只在正在说的那一条里（B8-4）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("目录、只读那一条里都没有它", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(within(live()).getByRole("region", { name: "下一轮会带上" })).toBeVisible();

    await openHistory();
    expect(within(sidebar()).queryByRole("region", { name: "下一轮会带上" })).toBeNull();

    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());
    expect(within(sidebar()).queryByRole("region", { name: "下一轮会带上" })).toBeNull();
    expect(readOnly().querySelector("[data-next-round]")).toBeNull();
  });

  it("摊开着往下读过了头再收起：卡顶端放回可视区顶端下方 10px（D59）", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    const pane = live();
    // jsdom 不认 Tailwind 的类名，`scrollPaneOf` 按算出来的 overflow 找滚动区。
    pane.style.overflowY = "auto";
    const card = within(pane).getByRole("region", { name: "下一轮会带上" });
    const toggle = within(card).getByRole("button", { name: /^下一轮会带上/ });
    fireEvent.click(toggle);
    // 摊开之后往下读：卡顶端在内容里 200，滚到 900，卡顶端已经在可视区上面 700。
    pane.scrollTop = 900;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this === card ? 200 - pane.scrollTop : 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // 900 −（0 + 10 −（−700））= 190：卡顶端落在可视区顶端下方 10px。
    expect(pane.scrollTop).toBe(190);
  });
});
