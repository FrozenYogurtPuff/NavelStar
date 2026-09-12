import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { VariantA } from "../variants/VariantA";

/**
 * 协作历史 —— 整本书的协作脉络在协作那一格里摊开。
 *
 * 作者的裁决是**两件事**：点一条就**原地只读**摊开；想接着说，另有一个明确动作把
 * 作者**切到那一章**去。所以这里问的也是两件：
 *
 * - 只读那一片里**结构上就没有发送这回事**（§2）。不是「输入框藏起来了」——藏起来
 *   的输入框还是输入框。
 * - 「切换到该章继续对话」和作者自己去点那一章是**同一回事**（§5）：切过去之后活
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

/** 摊开协作历史，等目录读回来。 */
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
    expect(c1).toHaveAccessibleName(expect.stringContaining("入司"));
    expect(c1).toHaveAccessibleName(expect.stringContaining("2 轮"));
    // `clockLabel` 那套写法：刚刚更新过的那条念「今天 HH:MM」，不是一串 ISO。
    expect(c1.textContent ?? "").toMatch(/今天 \d\d:\d\d/);
  });

  it("没有说过话的那一条，首句那一格给的是退路文案，不是空白", async () => {
    stubBackend();
    openWrite();
    await openHistory();

    // `firstMessage` 是 `null`。这一行照样认得出是第五章，也照样说得出它是空的。
    const c5 = row(/火班/);
    expect(c5).toHaveAccessibleName(expect.stringContaining("还没有说过话"));
    expect(c5).toHaveAccessibleName(expect.stringContaining("0 轮"));
  });

  it("当前这一章那条标着「当前」，点它是收起历史回到活的那一格", async () => {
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
    // 当前那条不摊开只读——同一条脉络当场两份，作者分不清哪份是真的。
    fireEvent.click(current);
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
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

    // 不许悄悄滤掉，也不许显示空白：作者要能认出这是哪一条。
    const gone = row(/这一章后来被删掉了/);
    expect(gone).toHaveAccessibleName(expect.stringContaining("已删除的章"));

    fireEvent.click(gone);
    await waitFor(() =>
      expect(within(readOnly()).getByText("那时候还在的时候说的。")).toBeInTheDocument(),
    );
    const move = within(readOnly()).getByRole("button", { name: "切换到该章继续对话" });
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

    const unnamed = row(/青绫纸这一段的浆色对不上/);
    expect(unnamed).toHaveAccessibleName(expect.stringContaining("第3章 未命名"));
    expect(unnamed).toHaveAccessibleName(
      expect.not.stringContaining("已删除的章"),
    );
  });

  it("「切换到该章继续对话」之后，活脉络钉的就是那条历史的那一章", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();

    fireEvent.click(row(/入司这一场再紧一点/));
    await waitFor(() => expect(within(readOnly()).getByText("把点卯那两句并了。")).toBeInTheDocument());
    fireEvent.click(within(readOnly()).getByRole("button", { name: "切换到该章继续对话" }));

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

  it("B：摊开历史时从底栏发出去——发给当前这一章，不是历史里点开的那一条；发出去那一下历史收起", async () => {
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
    // 「发了就自动收起历史」。发出去那一下历史收起，侧栏回到正在说的这一条，问的那句当场
    // 看得见——而它发给的仍是上面断过的第三章，不是刚才点开的第一章。
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
    expect(within(sidebar()).getByRole("button", { name: "历史" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await waitFor(() => expect(within(sidebar()).getByText("这一处再压一压。")).toBeVisible());
  });

  it("C：摊开历史时侧边栏里只有历史——活脉络那几轮和「钉在哪一章」都不画", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await ask("这一章还缺什么？");
    // 前提：这一轮真的画在活脉络里、看得见。不然下面那几句「看不见」是白断。
    await waitFor(() => expect(within(sidebar()).getByText("这一章还缺什么？")).toBeVisible());
    expect(within(sidebar()).getByText(/本条脉络钉在/)).toBeVisible();

    await openHistory();

    expectNotDrawn(within(sidebar()).queryByText("这一章还缺什么？"));
    expectNotDrawn(within(sidebar()).queryByText(/本条脉络钉在/));
    // 历史自己是看得见的。
    expect(row(/入司这一场再紧一点/)).toBeVisible();
  });

  it("D：一轮正在跑的时候摊开历史、再收起——那一轮没断，收起后还是那一轮", async () => {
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

    fireEvent.click(within(sidebar()).getByRole("button", { name: "历史" }));
    // 收起来之后看到的和摊开前是同一份：问的那句、说了一半的那句都在。
    expect(within(sidebar()).getByText("慢慢说。")).toBeVisible();
    expect(within(sidebar()).getByText(/前半句/)).toBeVisible();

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
    // 排在历史下面：目录那一行在 DOM 次序上先于输入框。
    expect(
      row(/入司这一场再紧一点/).compareDocumentPosition(composer()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await ask("计划页上问一句。");
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    expect(runs[0].headers["x-agent-thread-id"]).not.toBe("chapter:c1");
    // 「发了就自动收起历史」（作者 2026-09-12）同一条规矩，不分页：发出去那一下历史收起，
    // 问的那句在侧栏里看得见。
    expect(within(sidebar()).queryByRole("region", { name: "只读的协作记录" })).toBeNull();
    await waitFor(() => expect(within(sidebar()).getByText("计划页上问一句。")).toBeVisible());
  });
});
