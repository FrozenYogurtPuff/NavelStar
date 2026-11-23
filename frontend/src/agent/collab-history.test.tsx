import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView, ChangeStatus } from "../api/writes";
import { work } from "../fixture";
import { STATUS_INK } from "../statusWords";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { CollabHistory, RoundMarks, type DirectoryMemory } from "./CollabHistory";
import type { ThreadFilter } from "./collabOutcome";
import { railButton, railLabel } from "../variants/railTestKit";

/**
 * 协作历史 —— 整本书的协作脉络在协作那一格里摊开。
 *
 * ~~作者的裁决是两件事：点一条就原地只读摊开；想接着说，另有一个明确动作把作者切到那一章去。~~
 * **2026-09-16 整条作废**（作者「去掉吧」）。现在问的是：
 *
 * - **目录里点一行 = 进这条对话**：钉上它、回到正在说的那一条；接着发出去的那一句必须落在**它**
 *   上面。判据在 `x-agent-thread-id` 上，不在界面上——「打开了另一条却发给别处」在界面上长得一
 *   模一样。
 * - **不跳章**：点一行不许动作者的光标（作者：「跳过去会把光标从你正在写的地方拉走」）。
 * - 目录这一片自己**不发消息**：收窄后的 import 边界。
 *
 * 外加一条最容易被悄悄做没的：**章被删掉的那条脉络照样要列出来**，写明「已删除的
 * 章」——~~切换动作明确不可用并说清为什么~~（那颗按钮没了，它现在照样点得进去）。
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

/**
 * 创作页 + 一个能读到 `Session` 的探针。
 *
 * 「列表上打了一半的字」那一条要用：它得在点「＋ 新对话」**之前**读到手上那枚草稿 id，而那枚 id 屏幕上
 * 哪儿都没写着——还没建的那条对话不进目录、也还没发过任何请求。
 */
function openWriteWithSession(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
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
  // 那一章已经开着（作者 11-19 多开）：直接切过去（作者 11-21，单子 order-copies-active「补 2」；~~弹小列表，点头一行切过去~~）。
  fireEvent.click(row);
}

/**
 * 进目录（正在说的那一条左上「‹ 历史」，B8-3），等目录读回来。
 *
 * **已经在目录里就什么都不点**：2026-09-16 起开页就停在目录（作者「停在历史列表上，你自己点」），
 * 那颗「‹ 历史」长在正在说的那一条的抬头上，这时候根本不在屏幕上。
 */
async function openHistory() {
  const toIndex = within(sidebar()).queryByRole("button", { name: "列表" });
  if (toIndex !== null) fireEvent.click(toIndex);
  await waitFor(() =>
    expect(within(sidebar()).getByRole("button", { name: /入司这一场再紧一点/ })).toBeInTheDocument(),
  );
}

/** 目录里那一行（章名 · 首句 · 轮数 · 时间连起来就是它的可访问名）。 */
function row(pattern: RegExp) {
  return within(sidebar()).getByRole("button", { name: pattern });
}

/*
  ~~`readOnly()`：摊开的那一片只读区~~——只读这一层 2026-09-16 删了（作者「去掉吧」），
  没有那个 region 了。点一行之后作者面对的是正在说的那一条，用 `live()` / `expectLive()`。
*/

/** 目录里点一行：进那条对话。等它在正在说的那一条里露出来（那一条是常驻的，只是先前藏着）。 */
async function enterThread(pattern: RegExp, shown: string) {
  fireEvent.click(row(pattern));
  await waitFor(() => expect(within(live()).getByText(shown)).toBeVisible());
}

/*
  ~~`currentRow()`：目录里标「当前」的那一行（`aria-current`）~~——作者 11-15（单子 order-tabs 5.1）：主页不再标「当前」，回到那一条按那一条自己的字找那一行（`row(/…/)`）。
*/

/** 正在说的那一条的滚动区。抬头另算：抬头上也写着这一条的第一句（B8-3，同原型 D）。 */
function live() {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-scroll="live"]');
  if (pane === null) throw new Error("正在说的那一条的滚动区不在");
  return pane;
}

/**
 * 正在说的那一条**整片**：抬头、「上下文」卡、对话都在这一片里。
 *
 * 卡 2026-09-17 起钉在抬头下面、不随对话滚（作者：「上下文·X项的部分和顶栏一起float」，`CollabPane` 的
 * `nextRound`），所以它**不在** `live()` 那个滚动区里了；问「卡在不在眼前」要用这一层。
 */
function livePane() {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-view="live"]');
  if (pane === null) throw new Error("正在说的那一条不在");
  return pane;
}

/* ~~`contextDock`：「上下文」卡自己那一格（抬头正下方那一格）~~——第二期 2d 那一格拆了，上下文是弹窗。 */

/* ~~`mirrorScrollStyles`：把类名上的 `overflow-y-auto` 镜像成行内样式~~——只给 D59 那一条用，那一条拿掉了（作者 11-14 · B）。 */

/** 眼前是正在说的那一条：目录不在，它的滚动区看得见。 */
function expectLive() {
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
    // ~~章名在这一行的可访问名里~~ B5 按章归档：章名在组头上，一章一组 ~~~~——B9-3 取消归属关系之后按章分组没了，
    // 章名回到**这一行**上（那一小行写「聊过哪一章」）。绕了一圈回到最早那个位置，判据也跟着回来。
    expect(c1).toHaveAccessibleName(expect.stringContaining("第1章 入司"));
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

    // `firstMessage` 是 `null`。这一行照样认得出是第五章（~~在「火班」那一组里~~ B9-3 之后章名在行上），也照样说得出它是空的。
    const c5 = within(sidebar()).getByRole("button", { name: /火班/ });
    expect(c5).toHaveAccessibleName(expect.stringContaining("火班"));
    // ~~「还没有说过话」~~——D29：和空对话那一句同一件事一个说法。
    expect(c5).toHaveAccessibleName(expect.stringContaining("当前无协作记录"));
    expect(c5).toHaveAccessibleName(expect.stringContaining("0 轮"));
  });

  it("刚才说的那一条在主页上不标「当前」（作者 11-15）；点它是回到那一条", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();
    /*
      ⑤-3c 起开页停在目录、**什么都不自动认**（作者 2026-09-16「停在历史列表上，你自己点」）。
      「当前」认的是正在说的那一条，所以得先有一条正在说的：点进第三章那一行。这一条问的还是
      原来那件事——标「当前」的那一行点下去回到正在说的那一条。
    */
    fireEvent.click(row(/青绫纸这一段的浆色对不上/));
    await openHistory();

    // ~~摊开历史时活的那一格是**卸掉**的，不是藏起来。~~ 2026-09-11 作者推翻：「这个问答
    // 底栏总是出现，不与旁边的历史挂钩。」摊开历史时底栏**还在**，而且还在底栏里（LB 起是三页外面那一条，横铺正文
    // 那一列）、不在侧边栏里——问的是 DOM 位置，口径同 `VariantAWrite.test.tsx`「协作输入框 · 浮在正文底栏上」。
    // ~~还在底栏里（LB 起是三页外面那一条，横铺正文那一列）、不在侧边栏里~~——作者 11-14（单子 order-collab-layout-abcf · A）：在协作栏（侧栏）最底下、不在正文那一列里。
    expect(sidebar()).toContainElement(screen.getByLabelText("对这一章说点什么"));
    expect(main()).toContainElement(screen.getByLabelText("对这一章说点什么"));

    const current = row(/青绫纸这一段的浆色对不上/);
    // ~~标着「当前」~~——作者 11-15（单子 order-tabs 5.1「退出对话到历史列表的时候，就不应该有「当前」了」）。点它照旧回到那一条。
    expect(current).not.toHaveAccessibleName(expect.stringContaining("当前"));
    expect(current).not.toHaveAttribute("aria-current");
    // 当前那条不进只读——同一条脉络当场两份，作者分不清哪份是真的。~~点它是收起历史~~ 点它是回到正在说的那一条
    // （B8-3，§13.2）。
    fireEvent.click(current);
    expectLive();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  });

  /*
    ~~it「只读那一片里没有任何可提交的输入，也没有起过一轮」~~ —— **删**（作者 2026-09-16
    「去掉吧」，只读这一层整层拿掉）。它问的是「只读那一片有没有被写」，而那一片不存在了；
    点一行进去的就是那条对话本身，**有**输入框正是现在要的。它那一半仍然成立的意思
    （目录这一片自己不发消息）由下面「目录这一片不自己发消息」那条 import 边界守着。
  */

  it("目录里点一行，下一句就发给那一行", async () => {
    // 判据落在真的出去的那一份上：界面上「进了另一条」和「发给了别处」长得一模一样。
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();

    await enterThread(/入司这一场再紧一点/, "把点卯那两句并了。");
    expectLive();

    await ask("接着这条说点什么。");
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    expect(runs[0].headers["x-agent-thread-id"]).toBe("chapter:c1");
  });

  it("点一行不跳章：光标还在原来那一章", async () => {
    // 作者 2026-09-16：「不跳。对话已经不属于任何章，跳过去会把光标从你正在写的地方拉走。」
    // 判据同样落在出去的那一份上——`x-agent-focus` 是光标所在那一章算出来的。
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();

    // 点的是第 1 章那条对话，而光标停在第 3 章。
    await enterThread(/入司这一场再紧一点/, "把点卯那两句并了。");
    await ask("光标别动。");

    const runs = chatRuns(sent);
    expect(JSON.parse(runs[runs.length - 1].headers["x-agent-focus"])).toEqual({
      id: "c3",
      kind: "chapter",
    });
  });

  it("点一行之后「＋ 新对话」按得下去——那一条已经说过话了", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await openHistory();
    await enterThread(/入司这一场再紧一点/, "把点卯那两句并了。");

    // 等它落定，不是等字：轮数由 `onConversationState` 在 effect 里报上来，比屏幕上那句话晚一拍
    // （同「进出落点」那一组里落点的理由）。「＋ 新对话」按不按得下去读的正是那个轮数。
    await waitFor(() =>
      expect(within(sidebar()).getByRole("button", { name: "＋ 新对话" })).not.toBeDisabled(),
    );
  });

  it("章被删掉的那条照样列出来，写明「已删除的章」，而且照样点得进去", async () => {
    stubBackend();
    openWrite();
    await openHistory();

    // 不许悄悄滤掉，也不许显示空白：作者要能认出这是哪一条。
    // ~~B5 起它在最后一组「已删除的章」里（D23）~~——B9-3 取消归属关系之后没有按章分出来的组了，
    // 「已删除的章」回到**这一行**的章名小字上；「照样列出来」这件事本身一字未改。
    const gone = row(/这一章后来被删掉了/);
    expect(gone).toHaveAccessibleName(expect.stringContaining("已删除的章"));

    // ~~切换动作明确不可用并说了为什么~~——那颗「接着这条说」2026-09-16 删了（作者「去掉吧」），
    // 「切不过去」这回事跟着没了。反过来钉住：删掉的章那一条**照样进得去**。
    await enterThread(/这一章后来被删掉了/, "那时候还在的时候说的。");
    expectLive();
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

    // ~~B5 起章名在这一行所在那一组的组头上（按章归档），问的是那一组叫什么。~~
    // B9-3 之后没有按章分出来的组了，章名在**这一行**上——判据跟着搬回行上，守的还是同一件事：
    // 空名走的是「未命名」那一支，不是 `lookupChapterName` 给 `null` 的「已删除的章」那一支。
    const unnamed = row(/青绫纸这一段的浆色对不上/);
    expect(unnamed).toHaveAccessibleName(expect.stringContaining("第3章 未命名"));
    expect(unnamed).toHaveAccessibleName(
      expect.not.stringContaining("已删除的章"),
    );
  });

  /*
    ~~it「『接着这条说』之后，活脉络钉的就是那条历史的那一章」~~ —— **改写成上面那两条**
    （「目录里点一行，下一句就发给那一行」＋「点一行不跳章」）。理由：那颗按钮 2026-09-16 删了，
    而它守的两件事一分为二——「接着的是这一条」原样保留（判据仍落在 `x-agent-thread-id` 上），
    「切到那一章」则被作者当天推翻（「不跳」），所以反过来钉住：焦点**不许**跟着变。
  */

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
    // ~~点「历史」进目录~~——⑤-3c 起开页就停在目录（作者 2026-09-17「打开后默认显示协作消息
    // 列表」），那颗按钮长在正在说的那一条的抬头上，这时候根本不在屏幕上。

    await waitFor(() =>
      expect(within(sidebar()).getByText(/这本书还没有过协作记录/)).toBeInTheDocument(),
    );
    expect(sidebar().textContent ?? "").not.toContain("协作脉络");
  });
});

// ---------------------------------------------------------------------------
// B5：卷宗目录（按章 / 按时间 / 三个筛选 / 每轮一颗状态图标，~~小方块~~ 作者 2026-10-19 换成图标）+ 点进那一条（只读、导航条、只读提议卡）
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
    versionRootId: id,
    versionNumber: 1,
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
  // 故意倒着给：每轮那颗图标按那一轮记下的时刻排，不按清单给的次序。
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

type Book = { threads: typeof BOOK_THREADS; sets: readonly ChangeSetView[]; items: readonly ChangeItemView[] };
const BOOK: Book = { threads: BOOK_THREADS, sets: BOOK_SETS, items: BOOK_ITEMS };

/**
 * 上面那本书多一条对话（最近说过话，排最上面），六轮各提过东西，六种结果各一轮：待处理、全部采纳、全部拒绝、全部撤回（09-23 之前的老
 * 条目）、部分采纳（一条采纳一条拒绝）、未采纳（一条拒绝一条被顶掉）。变更集故意乱序给：那一排照那一轮记下的时刻排。
 */
const SIX_OUTCOMES_BOOK: Book = {
  threads: [
    { threadId: "chapter:c2", focus: { kind: "chapter", id: "c2" }, updatedAt: ago(0), roundCount: 6, firstMessage: "六种结果都在这一条里。" },
    ...BOOK_THREADS,
  ],
  sets: [
    ...[
      { id: "s6", roundId: "r6", hoursAgo: 1 },
      { id: "s3", roundId: "r3", hoursAgo: 4 },
      { id: "s1", roundId: "r1", hoursAgo: 6 },
      { id: "s5", roundId: "r5", hoursAgo: 2 },
      { id: "s2", roundId: "r2", hoursAgo: 5 },
      { id: "s4", roundId: "r4", hoursAgo: 3 },
    ].map(({ id, roundId, hoursAgo }) => ({ id, threadId: "chapter:c2", roundId, createdAt: ago((hoursAgo * DAY) / 24), status: "pending" as const })),
    ...BOOK_SETS,
  ],
  items: [
    bookItem("x1", "s1", "pending"),
    bookItem("x2", "s2", "adopted"),
    bookItem("x3", "s3", "rejected"),
    bookItem("x4", "s4", "reverted"),
    bookItem("x5a", "s5", "adopted"),
    bookItem("x5b", "s5", "rejected"),
    bookItem("x6a", "s6", "rejected"),
    bookItem("x6b", "s6", "superseded"),
    ...BOOK_ITEMS,
  ],
};

function stubBook(book: Book = BOOK): Sent[] {
  const { threads, sets, items } = book;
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
        return json(threads.map((one) => ({ ...one, createdAt: one.updatedAt })));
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
      if (url.endsWith("/change-items")) return json(items);
      if (url.includes("/items")) return json(items.filter((item) => url.includes(`/${item.setId}/items`)));
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId");
        return json(asked === null ? sets : sets.filter((set) => set.threadId === asked));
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
/** 目录里那一行「N 轮」后面那一排，每轮一颗（`RoundMarks`）：哪一档、画的哪颗图标、什么颜色、悬停的字。 */
const roundMarks = (pattern: RegExp) => [...row(pattern).querySelectorAll<HTMLElement>("[data-round-marks] > [data-mark]")];
const marksOf = (pattern: RegExp) => roundMarks(pattern).map((mark) => mark.dataset.mark);
const iconsOf = (pattern: RegExp) => roundMarks(pattern).map((mark) => mark.querySelector("svg")?.getAttribute("data-icon") ?? null);
const inkOf = (pattern: RegExp) => roundMarks(pattern).map((mark) => mark.style.color);
const titlesOf = (pattern: RegExp) => roundMarks(pattern).map((mark) => mark.title);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

/** 图标 `viewBox` 里的一个点（16 见方）。 */
type Point = readonly [number, number];

/** 只认 `M` / `L` / `l` 的折线（这几颗状态图标都这么画），拆成一串点；别的命令（圆弧、闭合……）一律不认，直接抛。 */
function polylineOf(d: string): Point[] {
  if (!/^[MLl\d\s.,-]+$/.test(d)) throw new Error(`不是一笔折线：${d}`);
  const points: Point[] = [];
  for (const [, command, rest] of d.matchAll(/([MLl])([^MLl]*)/g)) {
    const numbers = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    for (let at = 0; at + 1 < numbers.length; at += 2) {
      const [x, y] = points.at(-1) ?? [0, 0];
      points.push(command === "l" ? [x + numbers[at], y + numbers[at + 1]] : [numbers[at], numbers[at + 1]]);
    }
  }
  return points;
}

/** 两段直线交在哪：各自从头走到交点那一截占全长几成；交不上（平行、或交点落在哪一段外面）是 `null`。 */
function crossingOf([a, b]: readonly [Point, Point], [c, d]: readonly [Point, Point]) {
  const r = [b[0] - a[0], b[1] - a[1]];
  const s = [d[0] - c[0], d[1] - c[1]];
  const denominator = r[0] * s[1] - r[1] * s[0];
  if (denominator === 0) return null;
  const alongFirst = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / denominator;
  const alongSecond = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / denominator;
  if (alongFirst < 0 || alongFirst > 1 || alongSecond < 0 || alongSecond > 1) return null;
  return { alongFirst, alongSecond };
}

/*
  ~~`byTime`：顶上那个「按时间」按钮~~——B9-3 之后没有排法开关了，取不着也不该取。
*/

describe("历史卷宗（B5）：只按时间 / 三个筛选", () => {
  it("目录只按时间排：没有「按章 / 按时间」那个开关，也没有按章分出来的组", async () => {
    stubBook();
    openWrite();
    await openHistory();

    // ~~按章：章按书里的先后，当前章那一组标「当前章」；已删除的章、认不出钉在哪各成一组排在最后~~
    // ——作者 2026-09-16 第二轮验收第 5 条取消了协作对话与章的归属关系（B9-3），整套删掉。
    // 反过来钉住：谁把开关、或者按章分出来的组加回来，这一条就红。
    expect(groupNames()).toEqual(["今天", "昨天", "更早"]);
    expect(within(sidebar()).queryByRole("group", { name: "排列方式" })).toBeNull();
    expect(within(sidebar()).queryByRole("button", { name: "按章" })).toBeNull();
    expect(within(sidebar()).queryByRole("button", { name: "按时间" })).toBeNull();
    expect(within(sidebar()).queryByText("当前章")).toBeNull();
    expect(within(sidebar()).queryByRole("group", { name: "第1章 入司" })).toBeNull();
    expect(within(sidebar()).queryByRole("group", { name: "认不出钉在哪" })).toBeNull();

    // 每一条都还在，只是不再按章归堆。
    for (const shown of [/入司这一场再紧一点/, /点卯那一段先放着/, /世界观这边问一句/]) {
      expect(row(shown)).toBeInTheDocument();
    }
  });

  it("今天 / 昨天 / 更早，聊过哪一章写在那一行上面；没有章的那一条不写", async () => {
    stubBook();
    openWrite();
    await openHistory();

    expect(groupNames()).toEqual(["今天", "昨天", "更早"]);
    expect(within(sidebar()).getByRole("group", { name: "昨天" })).toContainElement(row(/入司这一场再紧一点/));
    const earlier = within(sidebar()).getByRole("group", { name: "更早" });
    // 章名留着：那是「这条对话聊过哪一章」，不是归属（B9-3 删的是归属）。
    expect(within(earlier).getByRole("button", { name: /点卯那一段先放着/ })).toHaveAccessibleName(
      expect.stringContaining("第1章 入司"),
    );
    expect(within(earlier).getByRole("button", { name: /这一章后来被删掉了/ })).toHaveAccessibleName(
      expect.stringContaining("已删除的章"),
    );
    // ~~没有章的那一条顶着「认不出钉在哪」~~——B9-3 之后「不属于任何章」是常态，不是认不出，那一行不写章名。
    expect(row(/世界观这边问一句/)).not.toHaveAccessibleName(expect.stringContaining("认不出钉在哪"));

    /*
      回到正在说的那一条，再进目录：照旧是这三组。

      ~~点目录里标「当前」那一行~~ —— ⑤-3d 起走到这里时**一条对话都还没建起来**（作者 2026-09-17：
      「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。」），目录里因此没有「当前」
      那一行可点。改点屏幕上此刻真有的那一颗（`enterLiveThread` 按当下有哪一颗挑）；这一条问的还是
      同一件事：离开目录再回来，分组不变。
    */
    enterLiveThread();
    expect(within(sidebar()).queryByRole("group", { name: "今天" })).toBeNull();
    await openHistory();
    expect(groupNames()).toEqual(["今天", "昨天", "更早"]);
  });

  it("三个筛选带着条数；按下去只剩那一类；再按一次取消", async () => {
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
    // ~~换到按时间照样筛着~~：B9-3 之后没有第二种排法可换，筛选本身照旧（三个筛选和章无关）。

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

  /*
    作者 11-14（EXP-BATCH24）：「空对话时『待你处理 0 / 已采纳 0 / 只讨论 0』：0 时可以不显示数字」。数是 0 的那颗只留字；大于 0 照旧带数；
    按钮照旧按得下（按下去筛出来是空的，照现在的样子）。名字按**整串**比（`^…$`）：「待你处理 0」也以「待你处理」开头，只比开头咬不住。
  */
  /** 进目录、等三个筛选出来（`openHistory` 等的是 `BOOK` 里那一行，这两条的书里没有它）。 */
  async function openFilters() {
    const toIndex = within(sidebar()).queryByRole("button", { name: "列表" });
    if (toIndex !== null) fireEvent.click(toIndex);
    await waitFor(() => expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeInTheDocument());
  }

  it("空书（没有协作记录）：三个筛选只有字、没有数字，照旧按得下", async () => {
    stubBook({ threads: [], sets: [], items: [] });
    openWrite();
    await openFilters();
    await waitFor(() => expect(within(sidebar()).getByText(/这本书还没有过协作记录/)).toBeInTheDocument());
    await waitFor(() => expect(chip("待你处理")).toBeEnabled());

    for (const label of ["待你处理", "已采纳", "只讨论"]) {
      expect(chip(label), `${label}：带着数字`).toHaveAccessibleName(new RegExp(`^${label}$`));
      expect(chip(label).textContent).toBe(label);
      expect(chip(label)).toBeEnabled();
    }
    fireEvent.click(chip("待你处理"));
    expect(chip("待你处理")).toHaveAttribute("aria-pressed", "true");
  });

  it("有一条待处理：「待你处理 1」，另外两个是 0、不带数字", async () => {
    stubBook({
      threads: [{ ...BOOK_THREADS[0], roundCount: 1 }],
      sets: [{ id: "sp", threadId: "chapter:c3", roundId: "rp", createdAt: ago(DAY / 24), status: "pending" }],
      items: [bookItem("p1", "sp", "pending")],
    });
    openWrite();
    await openFilters();
    await waitFor(() => expect(chip("待你处理")).toHaveAccessibleName(/^待你处理\s*1$/));

    expect(chip("已采纳")).toHaveAccessibleName(/^已采纳$/);
    expect(chip("只讨论")).toHaveAccessibleName(/^只讨论$/);
  });

  it("每一行：提过东西的那几轮各一颗状态图标，按那一轮的先后；「N 轮」照写总数；红点照旧", async () => {
    stubBook();
    openWrite();
    await openHistory();

    expect(marksOf(/青绫纸这一段的浆色对不上/)).toEqual(["adopted", "pending"]);
    expect(marksOf(/入司这一场再紧一点/)).toEqual(["rejected"]);
    expect(marksOf(/点卯那一段先放着/)).toEqual([]);
    /*
      ~~颜色断的是小方块的底色（`style.backgroundColor`）~~——作者 2026-10-19 换成图标（「这个东西也改成更通俗易懂的icon」）：
      形状自己分得出（`data-icon`，同提议列表那一列），颜色照旧是那一档，落在图标的字色上（描边是 `currentColor`）。
      和提议卡那颗墨点同名的几档读同一张表（`STATUS_INK`，作者 09-28 改了颜色）：待处理亮绿、已采纳灰绿、已拒绝深灰。
    */
    expect(iconsOf(/青绫纸这一段的浆色对不上/)).toEqual(["status-adopted", "status-pending"]);
    expect(iconsOf(/入司这一场再紧一点/)).toEqual(["status-rejected"]);
    expect(inkOf(/青绫纸这一段的浆色对不上/)).toEqual([rgb(STATUS_INK.adopted), rgb(STATUS_INK.pending)]);
    expect(inkOf(/入司这一场再紧一点/)).toEqual([rgb(STATUS_INK.rejected)]);
    expect(titlesOf(/青绫纸这一段的浆色对不上/)).toEqual(["已采纳", "待处理"]);
    expect(titlesOf(/入司这一场再紧一点/)).toEqual(["已拒绝"]);
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(expect.stringContaining("3 轮"));
    expect(row(/青绫纸这一段的浆色对不上/)).toHaveAccessibleName(expect.stringMatching(/1\s*条提议没处理/));
  });

  it("一条对话里六种结果各一颗：待处理 ○、已采纳 ✓、已拒绝 ✕、已撤回 ↶、部分采纳 半对、未采纳 ⊘；颜色、悬停的字各是那一档", async () => {
    /*
      作者 2026-10-19：「这个东西也改成更通俗易懂的icon，就是之前说的那个什么对错之类的。」对照是 CONTROL 定的（同提议列表那一列，
      部分采纳另画一颗）。走真组合（`VariantA` → 协作历史）：六轮故意乱序给，次序要照那一轮记下的时刻。
      还没读回来那一档这条路走不到（条目和状态是同一份清单给的），在下面那一条里单独画。
    */
    stubBook(SIX_OUTCOMES_BOOK);
    openWrite();
    await openHistory();

    const six = /六种结果都在这一条里/;
    expect(marksOf(six)).toEqual(["pending", "adopted", "rejected", "reverted", "partial", "notAdopted"]);
    expect(iconsOf(six)).toEqual(["status-pending", "status-adopted", "status-rejected", "undo", "status-partial", "status-void"]);
    expect(inkOf(six)).toEqual([
      rgb(STATUS_INK.pending),
      rgb(STATUS_INK.adopted),
      rgb(STATUS_INK.rejected),
      rgb(STATUS_INK.reverted),
      rgb("#b59a3c"),
      rgb("#c4b8aa"),
    ]);
    expect(titlesOf(six)).toEqual(["待处理", "已采纳", "已拒绝", "已撤回", "部分采纳", "未采纳"]);
    // 外面那一层照旧 `aria-hidden`：这一行按钮的名字不念这一排（悬停的字只给鼠标）。
    expect(row(six).querySelector("[data-round-marks]")).toHaveAttribute("aria-hidden", "true");
    expect(row(six)).toHaveAccessibleName(expect.stringContaining("6 轮"));
    for (const word of ["已采纳", "已拒绝", "已撤回", "部分采纳", "未采纳"]) {
      expect(row(six)).not.toHaveAccessibleName(expect.stringContaining(word));
    }
  });

  it("七档各一颗（`RoundMarks`）：还没读回来的那一档不画结论，是一颗淡色小圆点", () => {
    render(<RoundMarks marks={["pending", "adopted", "rejected", "reverted", "partial", "notAdopted", "unknown"]} />);
    const marks = [...document.querySelectorAll<HTMLElement>("[data-round-marks] > [data-mark]")];
    expect(marks.map((mark) => mark.dataset.mark)).toEqual(["pending", "adopted", "rejected", "reverted", "partial", "notAdopted", "unknown"]);
    expect(marks.map((mark) => mark.querySelector("svg")?.getAttribute("data-icon") ?? null)).toEqual([
      "status-pending",
      "status-adopted",
      "status-rejected",
      "undo",
      "status-partial",
      "status-void",
      null,
    ]);
    expect(marks.map((mark) => mark.style.color)).toEqual([
      rgb(STATUS_INK.pending),
      rgb(STATUS_INK.adopted),
      rgb(STATUS_INK.rejected),
      rgb(STATUS_INK.reverted),
      rgb("#b59a3c"),
      rgb("#c4b8aa"),
      rgb("#e6ded3"),
    ]);
    expect(marks.map((mark) => mark.title)).toEqual(["待处理", "已采纳", "已拒绝", "已撤回", "部分采纳", "未采纳", "还没读回来"]);
    // 还没读回来：一个结论图标都没有，只有那颗小圆点（底色跟着字色走）。
    const unknown = marks[6];
    expect(unknown.querySelector("svg")).toBeNull();
    expect(unknown.querySelector("[data-mark-dot]")).not.toBeNull();
    expect(unknown.querySelectorAll("[data-mark-dot]")).toHaveLength(1);
    expect(marks.slice(0, 6).every((mark) => mark.querySelector("[data-mark-dot]") === null)).toBe(true);
  });

  it("部分采纳那颗是「半对」：已采纳那一笔 ✓，外加一道横穿 ✓ 长笔正中的短笔；全是描边、没有圈；和已采纳那颗差的就是那一道", () => {
    /*
      作者 2026-10-20：「部分采纳的icon改成半对，现在这种半圆icon让人误解」。~~待处理那个空心圈、左半边填实~~。形状 CONTROL 定的：
      批改作业的「半对」，✓ 用 `statusAdopted` 同一笔，长的那一笔中间斜着划一小道「\」横穿过去；那一道不能长到整颗像 ✕。
    */
    render(<RoundMarks marks={["adopted", "partial"]} />);
    const glyph = (mark: string) => {
      const svg = document.querySelector(`[data-round-marks] > [data-mark="${mark}"] svg`);
      if (svg === null) throw new Error(`${mark} 那一颗没画图标`);
      return svg;
    };
    const adopted = glyph("adopted");
    const partial = glyph("partial");
    expect(partial).toHaveAttribute("data-icon", "status-partial");

    // 全是描边：整颗不填，哪一笔都不自己带填色（~~填实的左半边~~），也没有圈。粗细、圆头圆角同已采纳那颗。
    expect(partial).toHaveAttribute("fill", "none");
    expect([...partial.querySelectorAll("*")].filter((shape) => shape.hasAttribute("fill"))).toEqual([]);
    expect(partial.querySelectorAll("circle")).toHaveLength(0);
    for (const name of ["stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"]) {
      expect(partial.getAttribute(name), name).toBe(adopted.getAttribute(name));
    }
    expect(partial).toHaveAttribute("stroke-width", "1.8");

    // 两笔：头一笔就是已采纳那颗的 ✓，一字不差；已采纳只有这一笔，多出来的是第二笔。
    expect([...adopted.children].map((shape) => shape.tagName)).toEqual(["path"]);
    expect([...partial.children].map((shape) => shape.tagName)).toEqual(["path", "path"]);
    const [check, slash] = [...partial.children].map((shape) => shape.getAttribute("d") ?? "");
    expect(check).toBe(adopted.children[0].getAttribute("d"));
    expect(partial.innerHTML).not.toBe(adopted.innerHTML);

    // 第二笔：一道直线、「\」那个斜向（往右下），横穿 ✓ 长的那一笔，交在长笔中间那一段。
    const [, bottom, top] = polylineOf(check);
    const stroke = polylineOf(slash);
    expect(stroke, "那一道是一笔直线").toHaveLength(2);
    const [from, to] = stroke;
    expect(Math.sign(to[0] - from[0]), "那一道「\\」的斜向").toBe(Math.sign(to[1] - from[1]));
    const cross = crossingOf([bottom, top], [from, to]);
    expect(cross, "那一道和 ✓ 长的那一笔交得上").not.toBeNull();
    expect(cross?.alongFirst ?? 0, "交在长笔的哪儿（0 是 ✓ 的底尖，1 是右上那一头）").toBeGreaterThan(0.35);
    expect(cross?.alongFirst ?? 1).toBeLessThan(0.65);
    // 横穿：两头各露在长笔一边，不是贴着长笔的一头。
    expect(cross?.alongSecond ?? 0, "交在那一道的哪儿").toBeGreaterThan(0.3);
    expect(cross?.alongSecond ?? 1).toBeLessThan(0.7);
    // 短笔：不到长笔一半，长了两道一交叉整颗就像 ✕；也不能短成一个点。
    const long = Math.hypot(top[0] - bottom[0], top[1] - bottom[1]);
    const short = Math.hypot(to[0] - from[0], to[1] - from[1]);
    expect(short / long, "那一道和长笔的比").toBeLessThan(0.5);
    expect(short / long).toBeGreaterThan(0.25);
  });
});

/*
  ~~describe「只读卡 · 长改动『收回』回位（D59）」~~ —— **删**（作者 2026-09-16「去掉吧」）：
  它直接渲染 `ReadOnlyProposal`，那个组件整个文件删了。

  **核过不会净减守卫**：D59 这件事在活卡上另有 `ChangeListPanel.test.tsx`「长改动『收回』：卡顶
  已在可视顶端之上，放回可视顶端下方 10px（D59）」，纯函数另有 `foldAnchor.test.ts` 八条，折叠件
  另有 `CollabRound.test.tsx`「超过 5 行：截住，点正文展开、再点收回」。

  ~~describe「历史里点进一条（B5，D20 / D21）」两条~~ —— **删**，换成上面那三条新的
  （点一行就发给那一行 / 不跳章 / ＋新对话按得下去）和下面这一条（进去之后提议卡能采纳）。
  理由：「顶上『‹ 历史 · 章名 · 只读』、提议卡没有一颗动作按钮」问的正是作者要去掉的那个东西。
*/

describe("目录里点一行 = 进这条对话（2026-09-16）", () => {
  it("进了一条旧对话，它的提议卡在页边能采纳——不再是只读的", async () => {
    stubBook();
    openWrite();
    await openHistory();

    // `chapter:c3` 那条存着两条提议（`storedThreadWithProposals(["a1", "b1"])`），其中 b1 待你处理。
    // 等的是**轮次里**那句话（`storedThreadWithProposals` 写的 `userMessage`）：`REPLACEMENT` 是提议
    // 卡的载荷，画在卡上、不在对话里，拿它等会等不到。
    await enterThread(/青绫纸这一段的浆色对不上/, "这一段再想想。（1）");

    // 只读时代这里一颗动作按钮都没有；现在它就是正在说的那一条，页边卡上动作齐全。
    await waitFor(() =>
      expect(within(sidebar()).getAllByRole("button", { name: "放弃" }).length).toBeGreaterThan(0),
    );
    expect(within(sidebar()).getAllByRole("button", { name: /^(应用|覆盖应用)$/ }).length).toBeGreaterThan(0);
  });
});

/**
 * D21：只读那一片**结构上**没有写这回事——不是「按钮藏起来了」。判据落在 import 上：这两份文件要能发送、能改清单、能
 * 撤回，得先在 import 里写出那几个名字。名单：`design.md` §6.2 的八个（含撤回的三个）+ 撤回在会话上的那一个
 * （`restoreRemoved`）+ 会话本身、清单写口、runtime 两个包。
 *
 * 变异：往 `CollabHistory.tsx` 头上加一行 `import { Composer } from "./CollabThread";`——这一条必须红。
 */
describe("目录这一片不自己发消息（收窄后的 import 边界）", () => {
  /*
    ~~名单里原来还有 `ChangeListPanel` / `ChangeListTab` / `PendingAsk` / `useSession` /
    `setChangeItemStatus` / 撤回那一串（`revertChangeItem`、`restoreRemovedChange`、
    `assessUndo`、`restoreRemoved`、`getTombstone`、`applicationOf`），模块名单里还有
    `./ChangeListPanel` 与 `../session`~~ —— 那些守的是「只读那一片不许写」，而只读这一层
    2026-09-16 删了：点进去之后就是那条对话本身，采纳 / 撤回那条路**本来就该通**，再禁它们
    就是禁一件应该发生的事。

    **收窄保留，不整组删**：整组删掉，「目录这一片哪天自己挂上 runtime、自己发消息」就没人
    守了——那是净减守卫。发消息的口子只该有一个（`CollabThread` 的 `PinnedThread`）。
  */
  const FORBIDDEN_NAMES = ["Composer", "useAgUiRuntime", "AssistantRuntimeProvider", "probeModel"];
  const FORBIDDEN_MODULES = ["@assistant-ui/react", "@assistant-ui/react-ag-ui"];

  for (const file of ["CollabHistory.tsx"]) {
    it(`${file} 不 import 任何能自己发消息的东西`, () => {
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
 * ~~「按章显示的时候默认 scroll 到当前章为起始的位置」（作者）~~——B9-3 取消了对话与章的归属关系，贴顶那一套
 * （当前章组头贴在可视区顶端、当前章下面不够一屏就垫够）连同按章排一起删了。
 *
 * ~~这一组留下的是 §13.2 那张表里另一半：从只读那一条「‹ 历史」退回目录，回到点进去之前的位置（D60）。~~
 * 只读那一层 2026-09-16 删了，「从只读退回目录」这条路没了；D60 剩下的那一半（**再进目录回到上次的位置**）
 * 由「进出落点（§13.2）」那一组里「再进目录：回到上次离开目录时的位置」守着。这一组留下的是「进目录停在顶上」。
 * jsdom 不排版，位置全靠 `scrollTop` 自己记着的那个数。
 */
describe("目录的位置（D60）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function Harness() {
    const [filter, setFilter] = useState<ThreadFilter | null>(null);
    const [memory, setMemory] = useState<DirectoryMemory | null>(null);
    const names: Record<string, string> = { c1: "第1章 入司", c3: "第3章 青绫纸" };
    // 目录自己一个滚动区（D66）；目录滚到哪儿由上一层记（`CollabTab`），这里照它接。
    // ~~`openId` / `onOpen` / `onBack` / `onContinue` / `nowTimeId` / 四个查表~~：只读那一层
    // 2026-09-16 删了，目录没有第二种样子可进，那几样也跟着从 props 里没了。
    return (
      <div>
        <CollabHistory
          newThread={{ blocked: false, onNew: () => {} }}
          directoryMemory={memory}
          onDirectoryMemory={setMemory}
          // 目录里真有这一行（`summaries()`），所以「还没落库就补一行」那一支走不到；这里给的是它
          // 在目录里的那一份，不另编一个。
          current={{ threadId: "chapter:c1", roundCount: 2, firstMessage: "入司这一场再紧一点。" }}
          chatDisabled={false}
          filter={filter}
          onFilter={setFilter}
          lookupChapterName={(id) => names[id] ?? null}
          onEnter={() => {}}
          onBackToLive={() => {}}
        />
      </div>
    );
  }

  /** 目录自己的滚动区（D66）。回到正在说的那一条时目录卸掉，再进来是重挂的一片，所以每次现找。 */
  const indexPane = () => document.querySelector<HTMLElement>('[data-collab-scroll="index"]');

  async function mountAnchored() {
    stubBook();
    // ~~这里原来还装了 `clientHeight` 和 `getBoundingClientRect` 两个桩~~：贴顶那一套要量当前章那一组的位置、
    // 要算垫块高度，所以非量不可。B9-3 之后目录进来就停在顶上，什么都不用量，两个桩跟着删。
    // 照应用的样子包一层 `StrictMode`（`main.tsx`）：开发态下 layout effect 会跑两遍。「退回来回到原处」第一版在第一遍
    // 里把记下的位置用掉、第二遍就当没有、又拽回当前章——不包这一层测不出来（B5 真浏览器自查时抓到的）。
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    // ~~等「第3章 青绫纸」那一组~~：按章分组没了（B9-3），等时间那一组。
    await waitFor(() => expect(screen.getByRole("group", { name: "更早" })).toBeInTheDocument());
    const pane = indexPane();
    if (pane === null) throw new Error("目录的滚动区不在");
    return pane;
  }

  it("进目录停在顶上：没有贴顶那一套，也不再垫一块空白", async () => {
    const pane = await mountAnchored();

    // ~~当前章那一组的组头贴顶（`scrollTop` 落在 200），底下垫 150px~~——B9-3 删掉了整套。
    // 反过来钉住：谁把贴顶或者垫块加回来，这一条就红。
    //
    // 垫块那一半要问「滚动区里有没有一块 `aria-hidden` 的空 div」。**不能问 `lastElementChild` 是不是它**：
    // 垫块删掉之后最后一个子节点变成了列表容器，那一问永远为真，是条假绿。
    expect(pane.scrollTop).toBe(0);
    expect(pane.querySelector('div[aria-hidden="true"]:empty')).toBeNull();
  });

  /*
    ~~it「从一条只读退回目录，回到点进去之前的位置」~~ —— **删**（作者 2026-09-16「去掉吧」）：
    它走的是「点一行 → 只读那一条 → 『‹ 历史』退回来」，中间那一站没了。

    D60「再进目录回到上次的位置」**没有跟着丢**：它在「进出落点（§13.2）」那一组里由
    「再进目录：回到上次离开目录时的位置」守着（走的是「点『当前』回到正在说的那一条 → 再进目录」）。
  */
});

/**
 * 底部协作栏那一条。~~创作页上那一列正文（`<main>`）~~——LB（作者 2026-09-18）起底栏是三页外面**唯一的一条**浮层
 * （`variants/CollabDock.tsx`），横铺在正文那一列底部，DOM 上不在 `<main>` 里了。名字留着 `main`：下面几条问的一直是
 * 「输入框在底栏里、不在侧栏里」。
 */
// 作者 11-14（单子 order-collab-layout-abcf · A）：「底栏」那一截挪进了协作栏最底下（还是 `[data-collab-dock]`），这个帮手交回的就是那一截。
function main() {
  const bar = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (bar === null) throw new Error("底栏不在");
  return bar;
}

function composer() {
  return screen.getByLabelText("对这一章说点什么");
}

/** 顶栏上那三页。同 `VariantAWrite.test.tsx` 的 `goToSurface`。 */
function goToSurface(label: "创作" | "故事计划" | "世界观") {
  fireEvent.click(
    railButton(railLabel(label)),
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
  it("A：摊开历史时输入框还在协作栏最底下（不进目录那一片），打得了字、发得出去", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();

    // ~~还在正文那一列里、不在侧边栏里~~——作者 11-14（单子 order-collab-layout-abcf · A）：在协作栏最底下那一截里，目录那一片之外。
    expect(sidebar()).toContainElement(composer());
    expect(composer().closest("[data-collab-dock]")).not.toBeNull();
    expect(sidebar().querySelector('[data-collab-scroll="index"]')).not.toContainElement(composer());

    await ask("还在吗？");
    expect(chatRuns(sent)).toHaveLength(1);
    // 发完清空——这一下落在 portal 那一侧的 state 上，接错树也会红。
    expect(composer()).toHaveValue("");
  });

  it("B：在目录上从底栏发出去——发给正在说的那一条；发出去那一下回到它", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    /*
      ~~先点开第一章那一条（只读那一片摊在眼前，作者最容易以为自己在跟它说话），再从底栏发一句~~
      ——只读那一层 2026-09-16 删了，**点一行现在就是进那条对话**，「点开了却发给别处」这个陷阱
      不存在了（点一行之后发给谁，由「目录里点一行，下一句就发给那一行」那一条守）。
      这一条留下的是它真正的主题：**在目录上底栏照样能发**，而且发给的是正在说的那一条。
    */
    await ask("这一处再压一压。");

    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    /*
      ~~发给的是正在说的那一条（`chapter:c3`）~~ —— 那是「开页自动认这一章最近那条」时代的判据。
      ⑤-3c 起开页钉的是一条 mint 出来的空对话、停在目录，所以这一句进的是**那条空的**：id 的前
      半截仍是这一章（`newThreadId`），但它不是目录里任何一行。

      「在目录上发一句开的是一条新的」（⑤ 规则一）由 `multi-thread.test.tsx` 那一条守（那里正在
      说的那条已经说过话，才分得出「另起一条」和「就在空的这条里说」）。这一条留下的是它真正的
      主题：**在目录上底栏照样发得出去**，而且发完回到正在说的那一条、那句话当场看得见。
    */
    expect(runs[0].headers["x-agent-thread-id"]).toMatch(/^chapter:[^~/]+~[0-9A-Z]+$/);
    // 不是目录里任何一行：那几条都是旧形状的 id（`chapter:c1` / `chapter:c3` / …）。
    expect(runs[0].headers["x-agent-thread-id"]).not.toBe("chapter:c3");
    expect(JSON.parse(runs[0].headers["x-agent-focus"])).toEqual({ id: "c3", kind: "chapter" });
    // ~~从底栏发出去不收起历史：作者说的就是「不与旁边的历史挂钩」。~~ 作者 2026-09-12：
    // 「发了就自动收起历史」。~~发出去那一下历史收起~~ B8-3（§13.2、D69）：发出去那一下回到正在说的这一条，问的
    // 那句当场看得见。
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
    //
    // **范围收到「正在说的那一条」那一片**（⑤-3d）：这一句现在在目录里**也有**一份——刚说上话的
    // 那条对话还没落库，目录给它补的那一行写的就是第一句（作者 2026-09-17 要的正是「列表里这一行
    // 显示的是第一句」）。拿整条侧栏去找，会把目录里那一行也当成「活脉络画出来了」。
    // **这不是把判据放松**：紧接着反过来断它在目录里看得见，两句合起来比原来一句问得细。
    const livePane = sidebar().querySelector<HTMLElement>('[data-collab-view="live"]');
    if (livePane === null) throw new Error("正在说的那一条那一片不在");
    for (const node of within(livePane).queryAllByText("这一章还缺什么？")) expectNotDrawn(node);
    // 目录里补的那一行写着它，而且看得见。
    expect(row(/这一章还缺什么/)).toHaveTextContent("这一章还缺什么？");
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
      expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(within(sidebar()).getByText(/前半句/)).toBeVisible());

    await openHistory();
    // 摊开着：底栏还在，而且还是「停止回复」——这一轮没有被掐断。
    expect(within(main()).getByRole("button", { name: "停止回复" })).toBeInTheDocument();

    fireEvent.click(row(/慢慢说/));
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
   * ~~故事计划页与世界观页**没有**正文底栏的挂点，输入框画在侧边栏「协作」那一段原地~~——LB（作者 2026-09-17「在所有页面，
   * 都应该有底部协作栏」）起三页的输入框都在主内容区底部那一条里（`variants/CollabDock.tsx`），侧栏里不再有输入框。
   *
   * 裁的仍是那一条：**输入框不跟着历史藏**。作者那句话管的是「问答底栏」和历史的关系，没说哪一页例外。~~排在历史下面~~
   * 那半句跟着没了：输入框已经不在侧栏里，谈不上排在目录下面；要问的换成「不在侧栏里、也不在目录那一片里」。
   */
  it("故事计划页：输入框在协作栏最底下，摊开历史它也还在，不进目录那一片", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    goToSurface("故事计划");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // 前提：这一页的输入框在协作栏最底下那一截里（~~在底栏里，不在侧边栏里~~，作者 11-14（单子 order-collab-layout-abcf · A））。
    expect(composer().closest("[data-collab-dock]")).not.toBeNull();
    expect(sidebar()).toContainElement(composer());

    await openHistory();

    expect(sidebar()).toContainElement(composer());
    expect(composer()).toBeVisible();
    const index = sidebar().querySelector<HTMLElement>('[data-collab-scroll="index"]');
    if (index === null) throw new Error("目录的滚动区不在");
    expect(index).not.toContainElement(composer());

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
 * 表里另外两行不在这一组：换筛选（~~换排法~~ B9-3 之后没有排法了）、只读那一条「‹ 历史」回目录的位置（上面「目录的位置（D60）」那一组第二条）。换章不动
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
    fireEvent.click(row(/这一章还缺什么/));
    expectLive();
    expect(live()).toBe(pane);
    expect(pane.scrollTop).toBe(500);
  });

  /*
    ~~it「只读那一条点『返回当前』：回到离开时的位置」~~ —— **删**（作者 2026-09-16「去掉吧」）：
    那颗「返回当前」在只读那一条的底栏上，随只读整层没了。「回到离开时的位置」这件事由上面
    「目录里点『当前』：回到离开时的位置」守着，是同一条路。
  */

  it("再进目录：回到上次离开目录时的位置", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    const first = indexPane();
    first.scrollTop = 80;
    fireEvent.scroll(first);
    // ~~点目录里标「当前」那一行~~ —— 同上一处：⑤-3d 起这时一条对话都还没建起来，没有那一行。
    // 离开目录用屏幕上此刻真有的那一颗；这一条量的是**目录自己的位置记没记住**，和用哪一颗离开无关。
    enterLiveThread();
    expectLive();

    await openHistory();
    const again = indexPane();
    // 目录是重挂的（回到正在说的那一条时它卸掉了）：位置是记下来还回去的，不是原来那个节点留着的。
    expect(again).not.toBe(first);
    expect(again.scrollTop).toBe(80);
  });

  /*
    ~~it「目录里点别的一行：只读那一条停在最底下」~~ —— 落点这件事没变，只是到达的那一片从
    「只读那一条」换成了「正在说的那一条」（作者 2026-09-16「去掉吧」）。原样并进下面那一条
    （它量的是同一个落点，而且多守一道「等这一条报上来再落」）。
  */

  it("目录里点一行：等那一条读回来再停到最底下——不拿上一条手上的轮次先落", async () => {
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
      // ⑤-3c：开页停在目录、不自动认。这一条量的是**从一条切到另一条**的落点，所以先自己点进
      // 入司那一条，再去点第三章那一行。
      await openHistory();
      fireEvent.click(row(/入司这一场再紧一点/));
      await waitFor(() => expect(within(live()).getByText("把点卯那两句并了。")).toBeVisible());
      await openHistory();
      const answer = STORED["chapter:c3"].answer;

      fireEvent.click(row(/青绫纸这一段的浆色对不上/));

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

  /*
    ~~it「在目录上从输入框发一句：回到正在说的那一条，新的那一轮顶端停在可视区顶端下方 10px」~~——SENDFOLLOW（作者 11-22「回车后页面总是跳到开始」，
    单子 order-send-follow「口径」：从协作主页发第一句也算作者发出一句）：到最底下、跟着回答长。「顶端 +10」够着了就不再跟，回答一长过一屏，后面那截
    长在视线下面。卡的位置照旧摆着（第一张顶在内容里 30）：退回 +10 那一路就停在 20，这一条红。
  */
  it("在目录上从输入框发一句：回到正在说的那一条，停在最底下", async () => {
    // 每一轮卡 400 高、一张接一张，第一张顶在内容顶端下 30；正在说的那一条的滚动区顶在 0。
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
    /*
      ~~第二轮（`data-round-index` 1）的顶端在内容里 430，停在 430 − 10 = 420。~~

      ⑤-3b 起在目录上发一句**开的是一条新的**（规则一：目录 = 不在任何具体对话）。新那一条只有
      刚问的这一轮，`data-round-index` 是 0、顶端在内容里 30，~~所以停在 30 − 10~~ 停在最底下（jsdom 的可视高是 0，最底下 = `scrollHeight`）。
    */
    await waitFor(() => expect(live().scrollTop).toBe(5000));
  });

  it("在结构树里换章：正在说的那一条不动滚动区（光标换章不许把侧栏拽走）", async () => {
    // 滚动区要有高度，「停到最底下」才写得下去——jsdom 里 `scrollHeight` 是 0，换章时要是落了一次也看不出来
    // （`VariantAWrite.test.tsx`「光标换章不会把侧栏拽走」那一条就是这样漏过去的）。
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 2000 : 0;
    });
    const pane = await liveAt500();
    goToChapter("入司");
    /*
      ~~等抬头换成这一章那一条的第一句~~ —— ⑤-3b 起**换章不重认对话**（接续规则第三条离不开这
      一点），侧栏不会换成入司那一条了。

      抬头那一行是「章名 · 第一句」，而**章名读的是光标所在那一章**（`CollabPane` 的
      `chapterLabel`，从 `focus` 算）、**第一句读的是这条对话**。所以这一行同时证明两件事，
      这一条也就不会因为「`goToChapter` 根本没生效」而恒绿：
    */
    // 章真的换了：
    await waitFor(() => expect(liveTitle()).toHaveTextContent("入司"));
    // 而对话没跟着换——还是第三章里说的那一句：
    expect(liveTitle()).toHaveTextContent("这一章还缺什么？");
    expect(live()).toBe(pane);
    expect(pane.scrollTop).toBe(500);
  });

  it("目录没能读回来：那一片底下有「返回当前」，点它回到正在说的那一条", async () => {
    // 目录不在，「当前」那一行也不在；不给这一颗，作者就困在这一片里（B8-3 实现时核出来的死路）。
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // ⑤-3c 起开页停在目录：先回到正在说的那一条，「点『历史』进目录、那一趟读砸了」这条路才走得到。
    // ~~认这一章接着哪一条也读这份目录，所以等章开好了再让它读砸~~——开页不再读目录了（那一趟随
    // `useResolveThreadPin` 一起删了），这里只剩目录自己那一趟。
    enterLiveThread();
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/agent/threads")) return new Response("{}", { status: 500 });
        return base(input, init);
      }),
    );

    fireEvent.click(within(sidebar()).getByRole("button", { name: "列表" }));
    await waitFor(() => expect(within(sidebar()).getByText("协作历史没能读回来")).toBeInTheDocument());
    fireEvent.click(within(sidebar()).getByRole("button", { name: "返回当前" }));
    expectLive();
  });

  /**
   * 自己塞一个能手动触发的 `ResizeObserver`（jsdom 没有）：「内容又长了」那一下由测试喊。挂载之前塞。
   *
   * 喊的时候照浏览器的规矩**递一个 entries 列表**（这里是空的）：浏览器从不空着手叫回调。~~`callback()`~~——正文那一列也挂了一个
   * （`PlainTextManuscript` 跟着排版重量，fe-beat-remeasure），它要遍历 entries，空着手叫会抛 `entries is not iterable`。空列表 =
   * 「这一回没有正文那一列的尺寸变化」，它什么都不做。
   */
  function stubResizeObserver() {
    const callbacks: ((entries: ResizeObserverEntry[]) => void)[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        constructor(callback: (entries: ResizeObserverEntry[]) => void) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    return {
      grew: () => act(() => callbacks.forEach((callback) => callback([]))),
      restore: () => {
        if (original === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
        else Object.defineProperty(globalThis, "ResizeObserver", original);
      },
    };
  }

  it("点一行停到底之后内容又长了（提议卡读回来）：跟着再贴底；作者自己滚了就不追", async () => {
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
      // ⑤-3c：开页停在目录、不自动认——先自己点进入司那一条（同上一条）。
      await openHistory();
      fireEvent.click(row(/入司这一场再紧一点/));
      await waitFor(() => expect(within(live()).getByText("把点卯那两句并了。")).toBeVisible());
      await openHistory();
      fireEvent.click(row(/青绫纸这一段的浆色对不上/));
      await waitFor(() => expect(within(live()).getByText("浆色那一处改成了月白。")).toBeVisible());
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

  /*
    ~~it「从目录发一句、新那一轮顶端 +10 一时够不着：先停在最底下，内容长了再追到 +10」~~——SENDFOLLOW 起从目录发也落到底（见上面「在目录上从输入框发一句」
    那一条的删线）：回答长出来一直跟着贴底，不再停在 +10。内容从 10 长到 1400：退回 +10 那一路就停在 20，这一条红。
  */
  it("从目录发一句：先停在当时的最底下，回答长出来跟着贴底", async () => {
    // 副本上量到的：新那一轮只有问的那句，下面内容不够一屏，停在当时的最底下（B8-5）。回答长出来之后要跟上去。
    const observer = stubResizeObserver();
    /*
      ~~300~~ —— ⑤-3b 起在目录上发一句开的是一条新的，新那一条只有一轮、落点是 30 − 10 = 20，
      300 高一下就够得着了，「够不着」这件事根本不发生，这一条会变成**永远成立**。把内容压到 10：
      落点重新够不着，这一条守的那件事（先停在够得着的最底下、内容长了再追上去）原样保住。
    */
    let height = 10;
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
      // 内容只有 10 高（jsdom 的可视高是 0）：停在最底下。~~新那一条第一轮顶端在内容里 30，要停在 20~~。
      await waitFor(() => expect(live().scrollTop).toBe(10));
      height = 1400;
      observer.grew();
      expect(live().scrollTop).toBe(1400);
    } finally {
      observer.restore();
    }
  });

  /*
    SENDFOLLOW（作者 11-22「现在在协作对话栏输入内容回车后页面总是跳到开始」；SENDJUMP 记的 A′）：作者往上翻看过前面、再在这一条里发一句，
    ~~协作栏停在原地~~——刚发的那句和回答长在视线下面，看着就是「停在上面、看不见刚发的」。口径同常见聊天软件（单子 order-send-follow）。
    jsdom 的可视高是 0，最底下 = `scrollHeight`。
  */
  it("在正在说的那一条里往上翻过再发一句：当场到最底下、回答长出来跟着贴底；长的时候往上滚就不跟，滚回最底下接着跟", async () => {
    const observer = stubResizeObserver();
    let extra = 0;
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 3000 + extra : 0;
      });
      stubBackend();
      openWrite();
      goToChapter("青绫纸");
      await waitFor(() => expect(composer()).toBeInTheDocument());
      await ask("第一句。");
      await waitFor(() => expect(within(live()).getByText("第一句。")).toBeVisible());
      const pane = live();
      // 作者往上翻回去看前面。
      fireEvent.wheel(pane, { deltaY: -400 });
      pane.scrollTop = 200;
      fireEvent.scroll(pane);

      await ask("第二句。");

      await waitFor(() => expect(within(live()).getByText("第二句。")).toBeVisible());
      // 还是这一条（接续规则判成接着说），不是另起了一条落在新的那一格上。
      expect(live()).toBe(pane);
      await waitFor(() => expect(pane.scrollTop).toBe(3000));
      // 回答长出来：跟着贴底。
      extra = 500;
      observer.grew();
      expect(pane.scrollTop).toBe(3500);

      // 回答长着，作者往上滚：放手，内容再长也不拽他。
      fireEvent.wheel(pane, { deltaY: -300 });
      pane.scrollTop = 3200;
      fireEvent.scroll(pane);
      extra = 900;
      observer.grew();
      expect(pane.scrollTop).toBe(3200);

      // 作者自己滚回最底下：接着跟。
      fireEvent.wheel(pane, { deltaY: 300 });
      pane.scrollTop = 3900;
      fireEvent.scroll(pane);
      extra = 1400;
      observer.grew();
      expect(pane.scrollTop).toBe(4400);

      // 贴着底再往下滚（滚不动、没有滚动事件）：不算放手，照样跟。
      fireEvent.wheel(pane, { deltaY: 200 });
      extra = 1800;
      observer.grew();
      expect(pane.scrollTop).toBe(4800);
    } finally {
      observer.restore();
    }
  });

  it("一大段平滑滚回去比 600ms 还长：一路滚着，到底那一帧也算作者滚的，接着跟", async () => {
    const observer = stubResizeObserver();
    let extra = 0;
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 3000 + extra : 0;
      });
      stubBackend();
      openWrite();
      goToChapter("青绫纸");
      await waitFor(() => expect(composer()).toBeInTheDocument());
      await ask("第一句。");
      await waitFor(() => expect(within(live()).getByText("第一句。")).toBeVisible());
      const pane = live();
      fireEvent.wheel(pane, { deltaY: -2000 });
      pane.scrollTop = 1000;
      fireEvent.scroll(pane);
      await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
      // 滚轮往下一大格，浏览器平滑滚过去：一帧一帧地到，前后 800ms 多（帧与帧之间 50ms，远小于 600ms）。
      fireEvent.wheel(pane, { deltaY: 2000 });
      for (let step = 1; step <= 16; step += 1) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        pane.scrollTop = Math.min(3000, 1000 + step * 125);
        fireEvent.scroll(pane);
      }
      expect(pane.scrollTop).toBe(3000);
      extra = 500;
      observer.grew();
      expect(pane.scrollTop).toBe(3500);
    } finally {
      observer.restore();
    }
  });

  it("放手以后过了一阵，程序把协作栏滚到了最底下（导航条跳到最后一轮、回来还原位置）：不算作者滚回去，不接着跟", async () => {
    const observer = stubResizeObserver();
    let extra = 0;
    try {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 3000 + extra : 0;
      });
      stubBackend();
      openWrite();
      goToChapter("青绫纸");
      await waitFor(() => expect(composer()).toBeInTheDocument());
      await ask("第一句。");
      await waitFor(() => expect(within(live()).getByText("第一句。")).toBeVisible());
      const pane = live();
      // 刚滚过，紧接着按在卡上（导航条、卡里的按钮）：按下去引起的程序滚动停在底上，不接着跟——滚动那一路在按下去那一下掐断。
      fireEvent.wheel(pane, { deltaY: -300 });
      pane.scrollTop = 2000;
      fireEvent.scroll(pane);
      const card = pane.querySelector<HTMLElement>("article[data-round-index]");
      if (card === null) throw new Error("那一轮的卡不在");
      fireEvent.pointerDown(card);
      pane.scrollTop = 3000;
      fireEvent.scroll(pane);
      extra = 200;
      observer.grew();
      expect(pane.scrollTop).toBe(3000);

      // 作者往上滚过（放手了）。要是不分谁滚的，下面那一下程序滚到底就会接着跟，内容长了被拽到 3500。
      fireEvent.wheel(pane, { deltaY: -300 });
      pane.scrollTop = 2000;
      fireEvent.scroll(pane);
      // 作者动手之后过了 `AUTHOR_SCROLL_MS`（600ms）还多：再来的滚动是程序滚的。真等，不假时钟（React 排程也读 `performance.now`）；机器再慢只会等得更久。
      await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
      // 停在此刻的最底下（3200）。
      pane.scrollTop = pane.scrollHeight;
      fireEvent.scroll(pane);
      extra = 500;
      observer.grew();
      expect(pane.scrollTop).toBe(3200);
    } finally {
      observer.restore();
    }
  });

  it("「＋ 新对话」：停在顶上", async () => {
    const pane = await liveAt500();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "＋ 新对话" }));
    /*
      ~~同一个滚动区回到 0~~：标签页里「＋ 新对话」开在新标签里（单子 5.1），每个协作标签一份协作格（单子 order-dual-run）——眼前是新那个标签那一份，停在顶上；
      原来那一条的标签留着、它那一格的位置没被拽动。
    */
    await waitFor(() => expect(live()).not.toBe(pane));
    expect(live().scrollTop).toBe(0);
    expect(pane.scrollTop).toBe(500);
  });

  /*
    ~~上面这一条后半截「目录里给这一条新的补一行『当前』，点它回来」~~、
    ~~it「重开之后：目录顶上就有那一行『当前』，点它进得去（⑤-3c）」~~（连同它引的 §12.2 / §12.3
    那段「保留，加强」的理由）—— **作者 2026-09-17 把它们守的那件事整个推翻了**。他看到开页之后
    「历史」里多出那一行，问是不是启动时建了一条对话，然后定：

    > 「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。在用户发问时，按照逻辑，
    > 如果需要创建再进行创建。」

    追问「＋ 新对话」是不是同一个原则，答「同意」。所以这两处**不是改判据，是判据反过来了**：
    这两种时候目录里都**不该**有那一行。反向的守卫在下面「空对话（⑤-3d）」那一组，一条不落地
    接走了它们原来守的东西（「回得去」由「＋ 新对话」在目录上按得下去接走，见那一组第 3、4 条）。

    「停在顶上」那一半**原样留着**：那是 §13.2 落点表里的一行，作者没动它。
  */
});

/**
 * 空对话（⑤-3d）——**对话在作者发出第一句时才建**。
 *
 * 作者 2026-09-17 看到开页之后「历史」列表里「今天」底下多了一行「当前无协作记录 · 0 轮 · 当前 ·
 * 刚刚」，问是不是启动时建了一条对话，然后定：
 *
 * > 「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。在用户发问时，按照逻辑，
 * > 如果需要创建再进行创建。」
 *
 * 问「＋ 新对话」照不照同一个原则（点了只进一个还没建的新对话界面，列表里不多一行，发出第一句
 * 才建），答：「同意。」
 *
 * **判据分两头**：列表那一头问屏幕（多没多出一行、那一行写的什么），发出去那一头问**真的出到线上
 * 的那一份**（`x-agent-thread-id`）——「建了一条」和「发给了别处」在屏幕上长得一模一样。
 */
describe("空对话（⑤-3d）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 目录那一片里的行。抬头（三个筛选、「＋ 新对话」）不在这个滚动区里，所以这里数到的就是行。 */
  // 每一行旁边那颗删除 ×（作者 10-07）也是按钮，不算一行。
  const indexRows = () => [
    ...sidebar().querySelectorAll<HTMLElement>('[data-collab-scroll="index"] button:not([data-delete-thread])'),
  ];
  const currentRows = () =>
    indexRows().filter((one) => one.getAttribute("aria-current") === "true");
  /** 目录抬头上那颗「＋ 新对话」。正在说的那一条的抬头上还有一颗同名的（D68），别认错。 */
  function newThreadInIndex() {
    const found = within(sidebar())
      .getAllByRole("button", { name: "＋ 新对话" })
      .find((button) => button.closest('[data-collab-view="live"]') === null);
    if (found === undefined) throw new Error("目录抬头上那颗「＋ 新对话」不在");
    return found;
  }

  it("空对话 · 重开之后：列表里只有存下来的对话，没有「当前无协作记录」那一行", async () => {
    const listed = summaries();
    stubBackend(listed);
    openWrite();
    goToChapter("青绫纸");
    await openHistory();

    // 服务端给几条，列表里就是几条——一行都不多。
    expect(indexRows()).toHaveLength(listed.length);
    // 一行都不标「当前」：眼下没有建起来的对话。
    expect(currentRows()).toHaveLength(0);
    /*
      「当前无协作记录」只剩服务端那条真的一句没说过的（`chapter:c5`，`firstMessage` 是 `null`）——
      那一行是**库里真有的一条**，不是客户端补的。

      **范围必须收在目录这一片里**：正在说的那一条藏在 `hidden` 底下，它那一片也写着同一句话，
      拿整条侧栏去数，这一条会恒绿。
    */
    const empty = indexRows().filter((one) => (one.textContent ?? "").includes("当前无协作记录"));
    expect(empty).toHaveLength(1);
    expect(empty[0]).toBe(row(/火班/));
  });

  it("空对话 · 在列表上发第一句：这时才建；发出去的 id 不在目录任何一行；列表里这一行显示的是第一句", async () => {
    const listed = summaries();
    const sent = stubBackend(listed);
    openWrite();
    goToChapter("青绫纸");
    await openHistory();

    await ask("列表上问的第一句。");

    // 真发出去了，而且落在一条**不在目录里**的新对话上（⑤ 规则一：在历史列表 = 不在任何具体对话）。
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    const opened = runs[0].headers["x-agent-thread-id"];
    expect(listed.map((one) => one.threadId)).not.toContain(opened);
    // 只断 id 不同不够：换了条对话但话没送到，也满足那一句。
    expect(runs[0].body ?? "").toContain("列表上问的第一句。");
    /*
      **「发出去了、服务端还没存下」那一刻**：发完当场回到正在说的那一条（D69），目录这一片连同
      它可能补的那一行一起卸掉——那一瞬间屏幕上根本没有列表，也就不可能出现 0 轮的空行。这一句
      断的就是它（`onComposerSend` 里钉上和切视图是同一拍）。
    */
    expectLive();
    expect(sidebar().querySelector('[data-collab-scroll="index"]')).toBeNull();
    await waitFor(() => expect(within(live()).getByText("列表上问的第一句。")).toBeVisible());

    // 回列表：这时才多出这一行，而且写的是**第一句**，不是「当前无协作记录 · 0 轮」。
    await openHistory();
    expect(indexRows()).toHaveLength(listed.length + 1);
    const current = row(/列表上问的第一句/);
    expect(current).toHaveTextContent("列表上问的第一句。");
    expect(current).not.toHaveTextContent("当前无协作记录");
    expect(current).toHaveTextContent("1 轮");
  });

  it("空对话 · 点「＋ 新对话」：进新对话界面，列表不多一行；不发就退回，列表原样", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await openHistory();
    const before = indexRows().map((one) => one.textContent);

    fireEvent.click(newThreadInIndex());

    // 进到一个还没建的新对话：眼前是它，不是列表。
    expectLive();

    // 什么都不发就退回列表：一行都没多，和进去之前一模一样，也没有哪一行标「当前」。
    fireEvent.click(within(sidebar()).getByRole("button", { name: "列表" }));
    await waitFor(() => expect(row(/入司这一场再紧一点/)).toBeInTheDocument());
    expect(indexRows().map((one) => one.textContent)).toEqual(before);
    expect(currentRows()).toHaveLength(0);
  });

  it("空对话 · 新对话界面里：输入框在、「上下文」在（输入框上面那一排标签，点开就是那张卡）", async () => {
    // 作者要的第 3 条：点「＋ 新对话」进到的那个界面是空的，**但输入框在、「上下文」卡在**——
    // 没有这两样，那个界面就只是一块什么都做不了的空白。作者 11-14（单子 order-collab-layout-abcf · B） 起「上下文」默认收成输入框上面那一排标签，点「共 N 项」才是那张卡。
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await openHistory();

    fireEvent.click(newThreadInIndex());

    expect(composer()).toBeVisible();
    expect(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
    // 第二期 2d：上下文是盖在整页上的弹窗（不在正在说的那一条里）。
    expect(screen.getByRole("dialog", { name: "上下文" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭上下文" }));
    // 在这个界面里再点一次「＋ 新对话」什么都不发生（作者原话）——它本来就是空的，按不下去。
    expect(within(sidebar()).getByRole("button", { name: "＋ 新对话" })).toBeDisabled();
  });

  it("空对话 · 列表上打了一半的字：点「＋ 新对话」不许把它清掉", async () => {
    /*
      ⑤-3d 的后半截：**手上本来就是一条还没建的草稿时，「＋ 新对话」一枚都不换。**

      作者会走的正是这条路：打开停在列表上 → 底下框里打了半句 → 点「＋ 新对话」。重铸一枚草稿等于换
      `CollabThread` 的 `key`（输入框住在 `PinnedThread` 里，框里的字是它的 `draft`），那半句话会跟着重挂
      一起没掉，而屏幕上什么都没变——看着就像这一下把字吃了。这也正是作者那句「在这个界面里再点『＋ 新
      对话』什么都不发生」。

      **只加测试，产品代码一个字没改**：`onNew` 里那道 `if (pinnedThreadId !== null)` 是 `6c59b47` 就写下的，
      但没有一条判据守着它——把它拆成无条件重铸，协作栏四份测试当时全绿（CONTROL 2026-09-17 核过）。
    */
    const sent = stubBackend();
    const session = openWriteWithSession();
    goToChapter("青绫纸");
    await openHistory();

    // 列表上手里是一枚**还没建**的草稿：一条都没钉（⑤-3d：目录里一行都不多），草稿那一枚在。
    // ~~`session().draftThread`~~：协作主页不跟 live 以后（作者 11-16「回到主页就收掉」，order-tabs2-fixups ②A）主页那一份的草稿不写到会话上，认那一份协作格手上跑的那一枚。
    expect(session().threadPin).toBeNull();
    const draft = sidebar().querySelector('[data-testid="collab-thread"]')?.getAttribute("data-thread-id") ?? undefined;
    if (draft === undefined) throw new Error("列表上手里没有那枚草稿");

    fireEvent.change(composer(), { target: { value: "打了一半的这句话" } });

    fireEvent.click(newThreadInIndex());

    // 进了那条还没建的新对话，框里还是那段字。
    expectLive();
    expect(composer()).toHaveValue("打了一半的这句话");

    /*
      再发出去：落在**点之前那一枚**草稿上。

      两句缺一不可——只断「字还在」的话，换一枚 id 但把字搬过去照样绿，而那已经是另一条对话了；只断 id
      的话，字没了也照样绿。
    */
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const runs = chatRuns(sent);
    expect(runs).toHaveLength(1);
    /*
      ~~落在点之前那一枚草稿上~~——标签页里「＋ 新对话」开的是一个新对话标签（单子 5.1），每个协作标签一份协作格（作者 11-16，单子 order-dual-run），那个标签手上是它自己
      那一枚：主页那一枚留给主页（两个标签拿着同一枚，先发的那个建起来，后发的那一句就进了别人那一条）。字跟过去了（上面那一句）；发出去的是一条还没建的新对话。
    */
    expect(runs[0].headers["x-agent-thread-id"]).toMatch(/^chapter:c3~[0-9A-Z]+$/);
    expect(runs[0].headers["x-agent-thread-id"]).not.toBe(draft);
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

  /*
    ~~「目录里没有它；点一行进了那条对话之后它又回来了」「停在目录上点输入框上面那一排的「共 N 项」：回到正在说的那一条、卡摊开；再回目录那一枚不说摊开着」~~——
    第二期 2d（作者 11-15，单子 order-tabs 5.2）：摊开卡换成弹窗，不挂在哪一条里，主页上也开得了，不用先回到正在说的那一条。
  */
  it("停在主页上点输入框上面那一行的「共 N 项」：开上下文弹窗，主页不动；关上之后那一枚不说开着", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    await openHistory();
    const chip = () => screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
    expect(chip()).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(chip());
    expect(screen.getByRole("dialog", { name: "上下文" })).toBeVisible();
    expect(chip()).toHaveAttribute("aria-expanded", "true");
    // 主页还是主页：没被拽回正在说的那一条。
    expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭上下文" }));
    expect(screen.queryByRole("dialog", { name: "上下文" })).toBeNull();
    expect(chip()).toHaveAttribute("aria-expanded", "false");
  });

  /*
    ~~「摊开着往下读过了头再收起：卡顶端放回可视区顶端下方 10px（D59）；对话那一片的位置不动」~~——作者 11-14（单子 order-collab-layout-abcf · B）：收起这一下卡整个不画了
    （抬头下面那一格没别的东西时也跟着不画），没有「收起后卡顶端落在哪」可言；对话那一片的位置照旧不动由「点哪一枚标签」那一条守
    （`VariantAWrite.test.tsx`）。
  */
});

/**
 * 「上下文」那一格压在对话上面（作者 2026-09-17：「稍微在上下文卡片的下边沿加一点层次感，现在平铺看不出
 * z-index关系，容易眼晕」）。
 *
 * **jsdom 只钉得住声明**：它不排版、不合成，量不出投影落在谁上面。所以这一条钉的是那一格上有没有那两样
 * ——下沿的投影，和把它抬到对话那一片上面的层级。真样子在副本上看。
 *
 * 两样各断一句，不并成一句：**没有层级的投影等于没有投影**（紧接着的兄弟就是对话那个滚动区，两个都不定位
 * 的话它按文档顺序画在后面，正好盖掉），所以「投影还在」单独绿不说明那一格真的压着谁。
 */
/*
  ~~describe「「上下文」那一格压在对话上面（作者 2026-09-17）」：那一格下沿有投影、抬在对话那一片上面~~——第二期 2d（作者 11-15，单子 order-tabs 5.2「完全拿掉协作栏上半截的……
  「上下文」卡那两个容器」）：那一格没了，上下文是弹窗（`VariantAWrite.test.tsx`「上下文是盖在整页上的弹窗」那一条）。
*/
