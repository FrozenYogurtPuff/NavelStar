import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adoptForAi, rejectForAi } from "../agent/aiDecisions";
import { AUTO_RUNNING_TITLE, settleAutoDecisions } from "../agent/autoMode";
import type { LiveDeckHandle } from "../agent/cardDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { GLOBAL_LOCK_PROPOSAL_TITLE, LOCKED_PROPOSAL_TITLE } from "../lockView";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 自动模式（作者 10-21，单子 order-fe-auto-mode）会话这一层：替身拍板走的是**哪一只手**，和跑着的时候卡上、胶囊上作者点得到什么。
 *
 * - **拍板走 `adoptForAi` / `rejectForAi`**（单子：「`decisions` 逐条走 `adoptForAi` 那只手……不许另写一条写作品的路」；memory「同一个函数要
 *   用模块探针守」）：探针包的是真实现（`vi.mock` + `vi.fn(actual)`），问的是「会话交出去的那一下有没有调它、调的是哪一条」，作品、状态照真的
 *   记下来。另写一条写作品的路（直接 PUT 正文、PATCH 状态）这里两样都看得见：探针没被调，或者调了却不是那几条。
 * - **跑着时那几颗灰**：卡上「应用」「放弃」、胶囊上那一排，悬停「全自动模式进行中，点右下角的停止就停」；停止照样按得下去，左下角那个下拉灰着
 *   （~~「自动模式」开关照样按得下去、关掉就是中断~~，10-26 起是三个模式那个下拉）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + live 卡），网络换成桩（同 `ai-decide.test.tsx`）。
 */

vi.mock("../agent/aiDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/aiDecisions")>();
  return { ...actual, adoptForAi: vi.fn(actual.adoptForAi), rejectForAi: vi.fn(actual.rejectForAi) };
});

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
  vi.mocked(adoptForAi).mockClear();
  vi.mocked(rejectForAi).mockClear();
});

const THREAD = "chapter:c3";

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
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
    status: "pending",
  };
}

/** 三轮三条，互不重叠：对话里每一轮底下一张卡。 */
function three(): ChangeItemView[] {
  const anchors: [string, string][] = [
    ["雨落到第三更才停", "雨下到三更才歇"],
    ["被潮气浸透一角", "被雨气浸透了半边"],
    ["浆色也对不上", "浆色怎么也仿不出来"],
  ];
  return anchors.map(([anchor, text], index) => {
    if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
    return rewrite("abc"[index], `s${index + 1}`, anchor, text);
  });
}

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: THREAD,
    roundId: `r${index + 1}`,
    createdAt: `2026-10-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const frame = (events: Record<string, unknown>[]) =>
  new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

/**
 * `hang`：作者那一句（第 0 步）那一轮挂着不收尾，问「跑着的时候」。`steps`：替身按先后回的那几份。`holdFirstText`：第一笔写正文的 PUT 攥在桩手里，
 * 这个承诺兑现了才回（问「第一条还没落定时作者关了开关」）。
 */
function stub(
  items: ChangeItemView[],
  options: { hang?: boolean; steps?: Record<string, unknown>[]; holdFirstText?: Promise<void> } = {},
): Call[] {
  const sets = setsOf(items);
  const calls: Call[] = [];
  const steps = [...(options.steps ?? [])];
  /** 每一轮各用各的消息 id（同后端）：两轮撞了同一个 id，runtime 会把后一轮的话接在前一轮那一条上，这一轮就一直不算回完。 */
  let rounds = 0;
  let heldOnce = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      if (method === "PUT" && url.endsWith("/text") && options.holdFirstText !== undefined && !heldOnce) {
        heldOnce = true;
        await options.holdFirstText;
      }
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/auto-step")) {
        const asked = JSON.parse(raw ?? "{}") as { runId: string; step: number };
        const answer = steps.shift() ?? { next: { kind: "stop", reason: "桩里没有了" } };
        return json({ runId: asked.runId, step: asked.step, decisions: [], dropped: [], ...answer });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = (init?.headers as Record<string, string>)["x-agent-thread-id"];
        rounds += 1;
        const message = `m-auto-${rounds}`;
        const opening = [
          { type: "RUN_STARTED", threadId, runId: `r-auto-${rounds}` },
          { type: "TEXT_MESSAGE_START", messageId: message, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: message, delta: "好。" },
        ];
        if (options.hang === true) {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(frame(opening));
              init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
            },
          });
          return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
        }
        return new Response(
          frame([...opening, { type: "TEXT_MESSAGE_END", messageId: message }, { type: "RUN_FINISHED", threadId, runId: `r-auto-${rounds}` }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/history")) {
        const source = (JSON.parse(raw ?? "{}") as { source?: string }).source ?? "before-apply";
        return json({ id: `h-${source}`, createdAt: "2026-10-22T00:00:00Z", label: "全自动模式开始前", packageTitle: "巡夜录", source });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as ChangeItemView["application"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
  return calls;
}

function open(): () => Session {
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
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
const card = (itemId: string) => document.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
/** 左下角那个下拉（三个模式，~~「自动模式」开关~~）。 */
const modeTrigger = () => screen.getByRole("button", { name: /^AI 模式：/ });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => screen.queryByRole("group", { name: "live mode 导航" })?.querySelector("[data-live-count]")?.textContent ?? null;

async function listed(n: number) {
  await waitFor(() => expect(screen.getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
}

/** 下拉选「全自动模式」、填步数、写目标、按发送（从底栏那一个走，同作者）。 */
async function start(goal: string, maxSteps: string) {
  fireEvent.click(modeTrigger());
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^全自动模式/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "最大步数" }), { target: { value: maxSteps } });
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: goal } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("替身拍板走的是哪一只手", () => {
  it("采纳走 adoptForAi、放弃走 rejectForAi（模块探针，包的是真实现）：书里是新字、状态记上，气泡那一行「采纳了 1 条、放弃了 1 条」", async () => {
    const items = three();
    const calls = stub(items, {
      steps: [
        {
          decisions: [
            { itemId: "b", decision: "adopt" },
            { itemId: "c", decision: "reject" },
          ],
          next: { kind: "say", text: "第一步：接着写", chosenDirectionId: null },
        },
      ],
    });
    open();
    await listed(3);
    await start("把这一章收一收", "1");

    await waitFor(() => expect(document.querySelector("[data-auto-end]")?.textContent).toBe("到了最大步数（1 步）"));
    expect(vi.mocked(adoptForAi).mock.calls.map(([itemIds]) => itemIds)).toEqual([["b"]]);
    expect(vi.mocked(rejectForAi).mock.calls.map(([itemIds]) => itemIds)).toEqual([["c"]]);
    expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:rejected"]);
    // 正文那一笔是采纳那条路写的：先 PUT 新字，再记成已采纳。
    const wrote = calls.findIndex((call) => call.method === "PUT" && JSON.stringify(call.body).includes("被雨气浸透了半边"));
    const recorded = calls.findIndex((call) => call.method === "PATCH" && call.url.endsWith("/change-items/b/status"));
    expect(wrote, "正文没写进去").toBeGreaterThan(-1);
    expect(wrote).toBeLessThan(recorded);
    // 开跑前那一份快照：先于第 0 步那一轮。
    const snapshot = calls.findIndex((call) => call.method === "POST" && call.url.endsWith("/history") && call.body?.source === "before-auto");
    const first = calls.findIndex((call) => call.url.includes("/agent/chat") && call.body !== null);
    expect(snapshot).toBeGreaterThan(-1);
    expect(snapshot).toBeLessThan(first);
    const bubble = document.querySelector("[data-auto-bubble='1']");
    expect(bubble?.querySelector("[data-auto-tally]")?.textContent).toBe("采纳了 1 条、放弃了 1 条");
  });

  it("没做成的那几条照为什么分：锁着、只读锁定中、卡上没有入口（登记表里那只手是 null）都算没动，探针照样被调", async () => {
    const handle = (itemId: string, over: Partial<LiveDeckHandle>): LiveDeckHandle => ({
      itemId,
      busy: false,
      working: null,
      adopt: null,
      unsaved: false,
      targetLocked: false,
      lockedTitle: null,
      reject: null,
      revise: null,
      undo: null,
      adoptTogether: null,
      ...over,
    });
    const handles = new Map([
      ["locked", handle("locked", { targetLocked: true, lockedTitle: LOCKED_PROPOSAL_TITLE })],
      ["global", handle("global", { targetLocked: true, lockedTitle: GLOBAL_LOCK_PROPOSAL_TITLE })],
      ["gone", handle("gone", {})],
      ["ok", handle("ok", { adopt: (onEnd) => onEnd?.({ ok: true }) })],
    ]);
    const tally = await settleAutoDecisions(
      ["locked", "global", "gone", "ok"].map((itemId) => ({ itemId, decision: "adopt" as const })),
      { deckOf: (itemId) => handles.get(itemId) ?? null, sleep: () => Promise.resolve(), now: () => 0 },
      () => false,
    );
    expect(tally).toEqual({ adopted: 1, rejected: 0, locked: 1, globalLocked: 1, other: 1 });
    expect(vi.mocked(adoptForAi).mock.calls.map(([itemIds]) => itemIds)).toEqual([["locked"], ["global"], ["gone"], ["ok"]]);
  });
});

describe("半路关开关", () => {
  it("替身给了两条采纳，第一条还没落定时作者关了开关：第一条照它自己落定，第二条不再替他按——探针只调第一条、书里没有第二条的字", async () => {
    const items = three();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const calls = stub(items, {
      holdFirstText: held,
      steps: [
        {
          decisions: [
            { itemId: "a", decision: "adopt" },
            { itemId: "b", decision: "adopt" },
          ],
          next: { kind: "say", text: "第一步：接着写", chosenDirectionId: null },
        },
      ],
    });
    open();
    await listed(3);
    await start("把这一章收一收", "");

    // 第一条（a）已经按下去、正文那一笔攥在桩手里：这时点停止（~~关开关~~）。
    await waitFor(() => expect(calls.some((call) => call.method === "PUT" && JSON.stringify(call.body).includes("雨下到三更才歇"))).toBe(true));
    expect(vi.mocked(adoptForAi).mock.calls.map(([itemIds]) => itemIds)).toEqual([["a"]]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止回复" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector("[data-auto-end]")?.textContent).toBe("你停下了全自动模式");

    // 放开：a 照它自己那一下落定；之后放空几拍，b 一直没被按。
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(statusOf(items)[0]).toBe("a:adopted"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(vi.mocked(adoptForAi).mock.calls.map(([itemIds]) => itemIds)).toEqual([["a"]]);
    expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]);
    expect(calls.some((call) => call.method === "PUT" && JSON.stringify(call.body).includes("被雨气浸透了半边"))).toBe(false);
    // 第 1 步那一句也没发出去。
    expect(calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null)).toHaveLength(1);
  });
});

describe("跑着的时候", () => {
  it("卡上「应用」「放弃」、胶囊上那一排灰掉、悬停那一句；下拉灰着、停止能点；停了以后都回来", async () => {
    const items = three();
    stub(items, { hang: true });
    open();
    await listed(3);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    const apply = () => within(card("a") as HTMLElement).getByRole("button", { name: "应用" });
    const reject = () => within(card("a") as HTMLElement).getByRole("button", { name: "放弃" });
    await waitFor(() => expect(apply()).toBeEnabled());

    await start("把这一章收一收", "");
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeEnabled());
    for (const button of [apply(), reject()]) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("title", AUTO_RUNNING_TITLE);
    }
    for (const name of ["应用", "放弃", "连同前面的一起同意"]) {
      const button = within(capsule()).getByRole("button", { name });
      expect(button, name).toBeDisabled();
      expect(button).toHaveAttribute("title", AUTO_RUNNING_TITLE);
    }
    expect(screen.getByLabelText("对这一章说点什么")).toBeDisabled();
    expect(modeTrigger()).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止回复" }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.querySelector("[data-auto-end]")?.textContent).toBe("你停下了全自动模式");
    await waitFor(() => expect(apply()).toBeEnabled());
    expect(reject()).toBeEnabled();
    expect(apply()).not.toHaveAttribute("title", AUTO_RUNNING_TITLE);
    expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled();
  });
});
