import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
/** 停在目录上时框上面原来那一句（单 32，~~`NEW_THREAD_HINT`~~）。作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」这里只用来断言它**不在**。 */
const OLD_NEW_THREAD_HINT = "在这里发，会开一条新对话";

/**
 * ⑤ 的接续规则，**整条路**（判定层自己在 `continuation.test.ts`），单 32（作者 11-10）以后：开着哪一条就进哪一条；只有停在目录上发、点了「＋ 新对话」
 * 另起；刷新、重开书以后回到上次开着的那一条（记在后端协作库，`GET` / `PUT /agent/open-thread`）。
 *
 * **判据一律落在真的出到线上的那一份上**（`x-agent-thread-id`、请求体里那句话、`PUT /agent/open-thread` 的请求体），不落在界面上——「换了条对话」和
 * 「发给了别处」在界面上长得一模一样。
 *
 * **不拨时钟。** 「上一轮在别的章、很久以前」用**服务端存着的那一轮**造：它自己带 `focus` 和 `createdAt`（`5653a81` 起每一轮各写各的）。
 *
 * ~~规则三到五（换章马上问 / 换章隔得久开关开着直接开新的 / 开关关着先问一句）、框上「继续在当前对话」「创建新对话」、Esc 取消、设置读不回来时
 * 照 30 分钟判那三条~~——单 32 删了「跨章 + 超时另开」、那个框和设置里那两项，这几条断言的就是被删的行为，连同测试名一起拿掉。
 * ~~「重开之后停在目录、什么都没钉，第一句开了一条新的」（§10.2，作者 09-16 / 09-17）~~——作者 11-10 推翻：重开以后回到原来开着的那一条；「后端
 * 记着的是目录 / 读不到」那一半照旧守（下面「记着的是目录」那一条，多问一句框上那句提示）。
 */

type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null };

const C3 = "c3";
const MINUTES = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTES).toISOString();

type StoredRound = { question: string; answer: string; chapterId: string; createdAt: string };

/** `parseStoredThread` 认的那个形状（`rounds.ts`）。每一轮自己带 `focus`。 */
function storedThread(rounds: readonly StoredRound[]) {
  return {
    rounds: rounds.map((round, index) => ({
      id: `stored-${index}`,
      createdAt: round.createdAt,
      userMessage: round.question,
      contextText: "",
      assistantText: round.answer,
      assistantTextUnavailable: false,
      toolCalls: [],
      segments: [{ kind: "text", text: round.answer }],
      focus: { kind: "chapter", id: round.chapterId },
    })),
  };
}

type OpenThreadAnswer = { kind: "thread"; threadId: string } | { kind: "list" } | { kind: "new" };

type Backend = {
  /** 目录（`GET /agent/threads`）。 */
  threads?: readonly { threadId: string; chapterId: string; firstMessage: string }[];
  stored?: Record<string, ReturnType<typeof storedThread>>;
  /** `GET /agent/open-thread` 回什么；不给 = 还没记过（回 list，同后端）。给一个承诺 = 等它兑现才回（问「读回来之前作者先动了」）。 */
  open?: OpenThreadAnswer | Promise<OpenThreadAnswer>;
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

      if (url.endsWith("/agent/open-thread")) {
        if (method === "PUT") {
          const asked = JSON.parse(body ?? "{}") as { kind: string; threadId?: string };
          return json({ kind: asked.kind, threadId: asked.threadId ?? null });
        }
        const answer = await (backend.open ?? { kind: "list" });
        return json({ threadId: null, ...answer });
      }
      if (url.endsWith("/agent/threads")) {
        const now = new Date().toISOString();
        return json(
          (backend.threads ?? []).map((one) => ({
            threadId: one.threadId,
            focus: { kind: "chapter", id: one.chapterId },
            createdAt: now,
            updatedAt: now,
            roundCount: 1,
            firstMessage: one.firstMessage,
          })),
        );
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        return json(backend.stored?.[threadId] ?? { rounds: [] });
      }
      if (url.includes("/agent/chat")) {
        // 空请求体那一发是探测（`probeModel`），不算一轮。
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
      if (url.endsWith("/change-sets") || url.includes("/change-sets?")) return json([]);
      if (url.endsWith("/change-items")) return json([]);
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
const composer = () => screen.getByLabelText("对这一章说点什么");
/** 框上原来那句提示（11-14 去掉了）。整页找：在哪儿都不该有。 */
const hint = () => screen.queryByText(OLD_NEW_THREAD_HINT);
/** 目录那一片在不在眼前（筛选那一组只长在目录上）。 */
const directoryShown = () => within(sidebar()).queryByRole("group", { name: "筛选" });

function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

/** 真的走得通那条通道上的请求（探测那一发没有 body，不算）。 */
const chatRuns = (sent: Sent[]) =>
  sent.filter((one) => one.url.includes("/agent/chat") && one.body !== null);

const lastThreadId = (sent: Sent[]) => {
  const runs = chatRuns(sent);
  if (runs.length === 0) throw new Error("一轮都没发出去");
  return runs[runs.length - 1].headers["x-agent-thread-id"];
};

/** 写出去的「开着哪条」（`PUT /agent/open-thread`），按先后。 */
const openWrites = (sent: Sent[]) =>
  sent.filter((one) => one.url.endsWith("/agent/open-thread") && one.method === "PUT").map((one) => JSON.parse(one.body ?? "{}") as Record<string, unknown>);

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 第三章那条旧对话：上一轮在第三章、`minutes` 分钟前说的。 */
function bookWith(minutes: number, open?: Backend["open"]) {
  return stubBackend({
    threads: [{ threadId: "chapter:c3", chapterId: C3, firstMessage: "第三章那条问过的。" }],
    stored: {
      "chapter:c3": storedThread([
        {
          question: "第三章那条问过的。",
          answer: "第三章那条答过的。",
          chapterId: C3,
          createdAt: ago(minutes),
        },
      ]),
    },
    open,
  });
}

/** 打开、停在第三章、**在目录里点进**第三章那条旧对话（后端还没记过开着哪条：开页停在目录）。 */
async function openAtChapterThree() {
  openWrite();
  goToChapter("青绫纸");
  fireEvent.click(
    await within(sidebar()).findByRole("button", { name: /第三章那条问过的。/ }),
  );
  await waitFor(() => expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible());
}

describe("这一句进哪条对话 · 整条路", () => {
  it("同一章里连着问两句，两句进同一条", async () => {
    const sent = bookWith(1);
    await openAtChapterThree();

    await ask("第一句。");
    await ask("第二句。");

    const runs = chatRuns(sent);
    expect(runs).toHaveLength(2);
    expect(runs[0].headers["x-agent-thread-id"]).toBe(runs[1].headers["x-agent-thread-id"]);
  });

  it("换了一章、上一句是一年前说的：还是这一条，不弹框（单 32 删了「跨章 + 超时另开」）", async () => {
    const sent = bookWith(60 * 24 * 365);
    await openAtChapterThree();

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("隔了一年又换了章。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).toBe("chapter:c3");
    expect(chatRuns(sent)[0].body ?? "").toContain("隔了一年又换了章。");
    expect(screen.queryByRole("dialog", { name: "接着哪条对话" })).toBeNull();
  });

  it("反复换章：一条请求都不发，开着的还是那一条（判定在发问那一刻，不在切章的时候）", async () => {
    const sent = bookWith(60 * 24 * 365);
    await openAtChapterThree();

    for (const chapter of ["名册", "青绫纸", "名册", "青绫纸", "名册"]) {
      goToChapter(chapter);
      await waitFor(() => expect(composer()).toBeInTheDocument());
    }

    expect(chatRuns(sent)).toHaveLength(0);
    expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible();
    await ask("换了五次章以后。");
    expect(lastThreadId(sent)).toBe("chapter:c3");
  });

  it("刷新 / 重开书：后端记着的是第三章那一条 → 开页直接在那一条里（不是目录），再问进同一条", async () => {
    const sent = bookWith(1, { kind: "thread", threadId: "chapter:c3" });
    openWrite();
    goToChapter("青绫纸");

    // 一下都没点：读回来就落在那一条里。
    await waitFor(() => expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible());
    expect(directoryShown()).toBeNull();
    expect(hint()).toBeNull();
    await ask("刷新以后接着问。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).toBe("chapter:c3");
    // 开页那一下没有把记着的那一条写回成别的（读回来之前手上是初值「目录」）。
    expect(openWrites(sent)).toEqual([]);
  });

  it("后端记着的是目录（还没记过、或者记着的那一条已经没了，后端都回 list）：停在目录，框上没有「在这里发，会开一条新对话」那一行（作者 11-14 去掉），第一句不落进目录里任何一行", async () => {
    /*
      **「任何一行」要逐行比，而且开页那一刻的焦点章自己也得在目录里有一条说过话的**（原「重开之后停在目录」那一条留下的理由，照旧成立）：钉子若
      退回旧形状 id（`newThreadId` 直接回 `threadIdForFocus(focus)`），它是 `chapter:c1`——目录第一行，撞上；另起的那一条按发问时的焦点章铸，
      退回旧形状就是 `chapter:c3`——目录第二行，也撞上。
    */
    const listed = [
      { threadId: "chapter:c1", chapterId: "c1", firstMessage: "第一章那条问过的。" },
      { threadId: `chapter:${C3}`, chapterId: C3, firstMessage: "第三章那条问过的。" },
    ];
    const sent = stubBackend({
      threads: listed,
      stored: {
        "chapter:c1": storedThread([{ question: "第一章那条问过的。", answer: "第一章那条答过的。", chapterId: "c1", createdAt: ago(1) }]),
        [`chapter:${C3}`]: storedThread([{ question: "第三章那条问过的。", answer: "第三章那条答过的。", chapterId: C3, createdAt: ago(1) }]),
      },
      open: { kind: "list" },
    });
    openWrite();
    goToChapter("青绫纸");

    await waitFor(() => expect(directoryShown()).toBeVisible());
    expect(within(sidebar()).queryByText("第三章那条答过的。")).toBeNull();
    // ~~`expect(hint()).toBeVisible()`~~——作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」
    expect(hint()).toBeNull();

    await ask("停在目录上问一句。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(listed.map((one) => one.threadId)).not.toContain(lastThreadId(sent));
    // 只断 id 不同不够：换了条对话但话没送到，也满足那一句。
    expect(chatRuns(sent)[0].body ?? "").toContain("停在目录上问一句。");
    // 发出去就回到正在说的那一条（目录收起）；那句提示前后都不在。
    await waitFor(() => expect(directoryShown()).toBeNull());
    expect(hint()).toBeNull();
  });

  it("后端记着的是一条还没说过话的新对话：开页在新对话界面（不是目录），发出去的那一句不落进目录里任何一行", async () => {
    const sent = bookWith(1, { kind: "new" });
    openWrite();
    goToChapter("青绫纸");

    await waitFor(() => expect(within(sidebar()).getByRole("button", { name: "历史" })).toBeVisible());
    await act(async () => undefined);
    expect(directoryShown()).toBeNull();
    expect(within(sidebar()).queryByText("第三章那条答过的。")).toBeNull();
    expect(hint()).toBeNull();
    await ask("新对话里第一句。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).not.toBe("chapter:c3");
  });

  it("每切一次就写一次开着哪条：目录里点开 → thread；点「历史」回目录 → list；「＋ 新对话」→ new；新对话发出第一句 → 那一条", async () => {
    const sent = bookWith(1);
    await openAtChapterThree();
    await waitFor(() => expect(openWrites(sent)).toEqual([{ kind: "thread", threadId: "chapter:c3" }]));

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    await waitFor(() => expect(openWrites(sent).at(-1)).toEqual({ kind: "list" }));

    fireEvent.click(within(sidebar()).getAllByRole("button", { name: "＋ 新对话" })[0]);
    await waitFor(() => expect(openWrites(sent).at(-1)).toEqual({ kind: "new" }));

    await ask("新对话第一句。");
    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    const fresh = lastThreadId(sent);
    expect(fresh).not.toBe("chapter:c3");
    await waitFor(() => expect(openWrites(sent).at(-1)).toEqual({ kind: "thread", threadId: fresh }));
    // 同一处不重写：四次切换四笔。
    expect(openWrites(sent)).toHaveLength(4);
  });

  it("读回来之前作者已经点开了目录里一行：照作者点的那一条，读回来那一份不落", async () => {
    let answer: (value: OpenThreadAnswer) => void = () => undefined;
    const late = new Promise<OpenThreadAnswer>((resolve) => {
      answer = resolve;
    });
    const sent = stubBackend({
      threads: [
        { threadId: "chapter:c1", chapterId: "c1", firstMessage: "第一章那条问过的。" },
        { threadId: `chapter:${C3}`, chapterId: C3, firstMessage: "第三章那条问过的。" },
      ],
      stored: {
        "chapter:c1": storedThread([{ question: "第一章那条问过的。", answer: "第一章那条答过的。", chapterId: "c1", createdAt: ago(1) }]),
        [`chapter:${C3}`]: storedThread([{ question: "第三章那条问过的。", answer: "第三章那条答过的。", chapterId: C3, createdAt: ago(1) }]),
      },
      open: late,
    });
    openWrite();
    goToChapter("青绫纸");
    fireEvent.click(await within(sidebar()).findByRole("button", { name: /第三章那条问过的。/ }));
    await waitFor(() => expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible());

    await act(async () => {
      answer({ kind: "thread", threadId: "chapter:c1" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible();
    expect(within(sidebar()).queryByText("第一章那条答过的。")).toBeNull();
    // 作者点的那一条在读回来之后照写（之前没落完不写）。
    await waitFor(() => expect(openWrites(sent)).toEqual([{ kind: "thread", threadId: "chapter:c3" }]));
    await ask("照我点开的这一条问。");
    expect(lastThreadId(sent)).toBe("chapter:c3");
  });
});
