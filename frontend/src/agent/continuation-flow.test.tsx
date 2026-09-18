import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * ⑤ 的接续规则，**整条路**（判定层自己在 `continuation.test.ts`）。
 *
 * **判据一律落在真的出到线上的那一份上**（`x-agent-thread-id`、请求体里那句话），不落在界面
 * 上——「换了条对话」和「发给了别处」在界面上长得一模一样。
 *
 * **不拨时钟。** 「上一轮在别的章、很久以前」用**服务端存着的那一轮**造：它自己带 `focus` 和
 * `createdAt`（`5653a81` 起每一轮各写各的）。jsdom 里 `vi.setSystemTime` 要连假定时器一起开，
 * 而这一片到处是 `waitFor` 和 `setTimeout(…, 0)`，得不偿失。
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

type Backend = {
  /** 目录（`GET /agent/threads`）。 */
  threads?: readonly { threadId: string; chapterId: string; firstMessage: string }[];
  stored?: Record<string, ReturnType<typeof storedThread>>;
  /** `GET /settings/collaboration` 回什么；`"failed"` = 回 500（判定要退回那两个默认值）。 */
  settings?: { timeoutMinutes: number; crossChapter: boolean } | "failed";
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

      if (url.includes("/settings/collaboration")) {
        if (backend.settings === "failed") return json({}, 500);
        const chosen = backend.settings ?? { timeoutMinutes: 30, crossChapter: true };
        return json({
          collabNewThreadTimeoutMinutes: chosen.timeoutMinutes,
          collabNewThreadOnCrossChapterTimeout: chosen.crossChapter,
          // L9 起这个回包是三格；缺一格就是畸形（`parseCollaborationSettings`）。
          liveModeEnabled: true,
        });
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
const dialog = () => screen.queryByRole("dialog", { name: "接着哪条对话" });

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

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 第三章那条旧对话：上一轮在第三章、`minutes` 分钟前说的。 */
function bookWith(minutes: number, settings?: Backend["settings"]) {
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
    settings,
  });
}

/**
 * 打开、停在第三章、**在目录里点进**第三章那条旧对话（于是「在某条具体对话里」成立）。
 *
 * ~~等那条旧对话自己读回来~~ —— ⑤-3c 起开页停在目录、什么都不自动认（作者 2026-09-16「停在历史
 * 列表上，你自己点」，2026-09-17「打开后默认显示协作消息列表」）。**这一步不是把判据放松**：下面
 * 那些用例问的是「处于某对话时接着哪一条」，而「处于某对话」现在是作者自己点出来的；「不点会怎样」
 * 由「重开之后停在目录、什么都没钉，第一句开了一条新的」那一条单独守。
 */
async function openAtChapterThree() {
  openWrite();
  goToChapter("青绫纸");
  fireEvent.click(
    await within(sidebar()).findByRole("button", { name: /第三章那条问过的。/ }),
  );
  await waitFor(() => expect(within(sidebar()).getByText("第三章那条答过的。")).toBeVisible());
}

describe("接着哪条对话 · 整条路", () => {
  it("同一章里连着问两句，两句进同一条", async () => {
    const sent = bookWith(1);
    await openAtChapterThree();

    await ask("第一句。");
    await ask("第二句。");

    const runs = chatRuns(sent);
    expect(runs).toHaveLength(2);
    expect(runs[0].headers["x-agent-thread-id"]).toBe(runs[1].headers["x-agent-thread-id"]);
  });

  it("重开之后停在目录、什么都没钉，第一句开了一条新的", async () => {
    /*
      §10.2 那一行、research §1.3、`design.md` §14 表最后一行。作者 2026-09-16：「停在历史列表上，
      你自己点。」2026-09-17：「打开后默认显示协作消息列表。」

      两头都断：**屏幕上**看得出「不在任何一条对话里」（眼前是目录，那些旧对话一个字都没画出来），
      **出到线上的那一份**看得出「第一句没有落进目录里任何一行」。只断一头都不够——只看屏幕，
      背后照样可能钉着那条旧的；只看 id，屏幕上可能停在别处。

      **「任何一行」要逐行比，而且开页那一刻的焦点章自己也得在目录里有一条说过话的。** 原来这里
      只比了「不是第三章那一条」，而目录里也只有第三章那一条——于是「开页钉的不再是新 id，而是退
      回这一章的旧形状 id」（`newThreadId` 直接回 `threadIdForFocus(focus)`）这个改法照样全绿：钉子
      是**挂载那一刻**按当时的焦点章（第一章）铸的，换章不重钉，所以它落在 `chapter:c1` 上，而
      `chapter:c1` 那时根本不在目录里，比谁都不撞。作者的真书里正有这种旧形状的对话——真发生时，
      他在目录上说的第一句会掉进一条旧对话，正是 ⑤ 规则一要防的那件事。

      所以目录里现在两条都有（第一章、第三章），两条都说过话：
      - 钉子若退回旧形状，它是 `chapter:c1`——目录第一行，撞上；
      - 钉着的那条一旦「说过话」，规则一这一句会改走「另起一条」，那条新的按**发问时**的焦点章
        铸，退回旧形状就是 `chapter:c3`——目录第二行，也撞上。
      两条路都被这一个断言兜住，不必去猜它走哪一条。
    */
    const listed = [
      { threadId: "chapter:c1", chapterId: "c1", firstMessage: "第一章那条问过的。" },
      { threadId: `chapter:${C3}`, chapterId: C3, firstMessage: "第三章那条问过的。" },
    ];
    const sent = stubBackend({
      threads: listed,
      stored: {
        "chapter:c1": storedThread([
          {
            question: "第一章那条问过的。",
            answer: "第一章那条答过的。",
            chapterId: "c1",
            createdAt: ago(1),
          },
        ]),
        [`chapter:${C3}`]: storedThread([
          {
            question: "第三章那条问过的。",
            answer: "第三章那条答过的。",
            chapterId: C3,
            createdAt: ago(1),
          },
        ]),
      },
    });
    openWrite();
    goToChapter("青绫纸");

    await waitFor(() =>
      expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeVisible(),
    );
    expect(within(sidebar()).queryByText("第三章那条答过的。")).toBeNull();
    expect(within(sidebar()).queryByText("第一章那条答过的。")).toBeNull();

    await ask("重开之后第一句。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(listed.map((one) => one.threadId)).not.toContain(lastThreadId(sent));
    // 只断 id 不同不够：换了条对话但话没送到，也满足那一句。
    expect(chatRuns(sent)[0].body ?? "").toContain("重开之后第一句。");
  });

  it("规则三：换了章马上再问，还是同一条", async () => {
    // 上一轮就在一分钟前，没到超时——换了章也接着说。
    const sent = bookWith(1);
    await openAtChapterThree();

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("换章之后问一句。");

    expect(lastThreadId(sent)).toBe("chapter:c3");
    expect(dialog()).toBeNull();
  });

  it("规则四：换了章又隔得久，开关开着就直接开新的——话也真的送到了", async () => {
    const sent = bookWith(31);
    await openAtChapterThree();

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("隔了很久又换了章。");

    // 跨过一次重挂才发得出去（钉新的一条 → 那一格换 `key` → 新那一格的 `pendingAsk` effect 才发）。
    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).not.toBe("chapter:c3");
    // **只断 id 不同不够**：换了条对话但话没送到，也满足那一句。
    expect(chatRuns(sent)[0].body ?? "").toContain("隔了很久又换了章。");
    expect(dialog()).toBeNull();
  });

  it("规则五：开关关着就先问一句——作者答之前，一条请求都没有出去", async () => {
    const sent = bookWith(31, { timeoutMinutes: 30, crossChapter: false });
    await openAtChapterThree();

    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("这一句要先问过。");

    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(chatRuns(sent)).toHaveLength(0);
    // 那个开关是从后端读回来的，不是写死的默认——没人去读的话这一条走的就是「直接新开」那一支。
    expect(sent.some((one) => one.url.includes("/settings/collaboration"))).toBe(true);
  });

  it("框上点「继续在当前对话」：还是原来那一条", async () => {
    const sent = bookWith(31, { timeoutMinutes: 30, crossChapter: false });
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("接着原来那条说。");
    await waitFor(() => expect(dialog()).not.toBeNull());

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "继续在当前对话" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).toBe("chapter:c3");
  });

  it("框上点「创建新对话」：另起一条，而且话真的送到了那一条", async () => {
    const sent = bookWith(31, { timeoutMinutes: 30, crossChapter: false });
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("这一句另起一条。");
    await waitFor(() => expect(dialog()).not.toBeNull());

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "创建新对话" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).not.toBe("chapter:c3");
    expect(chatRuns(sent)[0].body ?? "").toContain("这一句另起一条。");
  });

  it("按 Esc 取消：一句都没发，字还在输入框里", async () => {
    const sent = bookWith(31, { timeoutMinutes: 30, crossChapter: false });
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("取消之后这句话不许没。");
    await waitFor(() => expect(dialog()).not.toBeNull());

    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(dialog()).toBeNull();
    expect(chatRuns(sent)).toHaveLength(0);
    // 靠的是「没兑现 `true` 就不清框」那条现成的规矩，不是谁把它放回去。
    expect(composer()).toHaveValue("取消之后这句话不许没。");
  });

  it("设置读不回来时，照 30 分钟和「自动新开」来判", async () => {
    // 隔 31 分钟、跨章：按默认（30 / 开）应当开新的一条。
    const sent = bookWith(31, "failed");
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("读不回来也要照默认判。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).not.toBe("chapter:c3");
    /*
      **这一句是承重的。** 不断它的话，这一条分不清「读回来了但读砸了」和「压根没人去读」——
      而后者正是实现时踩到的那个洞：`ensureCollabSettings()` 一度只有设置面板挂上时才调，于是
      判定永远按默认走，作者改的那两项一个都不生效，屏幕上还什么都不说。
    */
    expect(sent.some((one) => one.url.includes("/settings/collaboration"))).toBe(true);
  });

  it("设置读不回来时，正好隔 30 分钟就算超时——开的是新的一条", async () => {
    /*
      **正好踩在默认那个数上。** 作者的话是「小于超时时间……则继续使用本对话」，所以 30 分钟不是
      「还没到」。这一条同时是那个默认值的**行为**守卫：把 `DEFAULT_CONTINUATION_SETTINGS`
      的 30 改成 31，隔 31 分钟和隔 29 分钟那两条都还是绿的（31<31 假、29<31 真，结论都不变），
      只有这一条会红。
    */
    const sent = bookWith(30, "failed");
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("正好三十分钟。");

    await waitFor(() => expect(chatRuns(sent)).toHaveLength(1));
    expect(lastThreadId(sent)).not.toBe("chapter:c3");
  });

  it("设置读不回来时，隔 29 分钟还在默认超时之内——还是这一条", async () => {
    const sent = bookWith(29, "failed");
    await openAtChapterThree();
    goToChapter("名册");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("还没到三十分钟。");

    expect(lastThreadId(sent)).toBe("chapter:c3");
  });

  it("切章不触发判定：反复换章，一个框都不弹、一条请求都没有", async () => {
    // 作者追认第 4 点：规则在**发问那一刻**判，不是切章的时候判。
    const sent = bookWith(31, { timeoutMinutes: 30, crossChapter: false });
    await openAtChapterThree();

    for (const chapter of ["名册", "青绫纸", "名册", "青绫纸", "名册"]) {
      goToChapter(chapter);
      await waitFor(() => expect(composer()).toBeInTheDocument());
    }

    expect(dialog()).toBeNull();
    expect(chatRuns(sent)).toHaveLength(0);
  });
});
