import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillSummary } from "../api/skills";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";

/**
 * 协作栏「上下文」里那一行「技能（本轮直接带上）」（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口……你设计一下」，
 * CONTROL 定的样子）。从 `VariantA` 进来，真会话、真协作格，只把网络换成一个记状态的假后端（同 `empty-book-collab.test.tsx`）。
 *
 * 判据：清单只列开着、认得出的（关掉的、坏的、写作守则不在）；多选、最多 3；小签 ×；请求里带对 id；后端收下之后清空；422 时那句话
 * 显示出来、选中的不清；「过程」第一步「带上技能「…」」——本次发的那一轮、重开读回来的那一轮都有。
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const skill = (id: string, name: string, extra: Partial<SkillSummary> = {}): SkillSummary => ({
  id,
  name,
  description: `${name}时用`,
  source: "builtin",
  folder: id,
  enabled: true,
  mode: "on-demand",
  error: null,
  manageIn: null,
  ruleCount: null,
  ...extra,
});

const LISTED: SkillSummary[] = [
  {
    ...skill("managed:writing-rules", "写作守则"),
    source: "managed",
    folder: null,
    mode: "always",
    manageIn: "writing-rules",
    ruleCount: 2,
  },
  skill("卷纲规划", "卷纲规划"),
  skill("审稿", "审稿", { source: "file" }),
  skill("人设", "人设"),
  skill("感情线", "感情线"),
  skill("关掉的", "关掉的", { enabled: false }),
  skill("坏的", "坏的", { error: "缺少说明（description）", description: "" }),
];

type Chat = { forwardedProps: Record<string, unknown> };

function stubBackend(options: { refuse?: string } = {}) {
  const chats: Chat[] = [];
  const saved: Record<string, unknown>[] = [];
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/api/skills") return json({ root: "/data/skills", rootExists: true, skills: LISTED });
      if (path === "/api/agent/chat") {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const body = JSON.parse(raw) as Chat & { messages: { role: string; content: string }[] };
        chats.push({ forwardedProps: body.forwardedProps });
        const forced = (body.forwardedProps["forcedSkillIds"] as string[] | undefined) ?? [];
        if (options.refuse !== undefined && forced.length > 0) return json({ detail: options.refuse }, 422);
        const n = chats.length;
        const threadId = (init?.headers as Record<string, string>)["x-agent-thread-id"];
        const events = [
          { type: "RUN_STARTED", threadId, runId: `run-${n}` },
          { type: "TEXT_MESSAGE_START", messageId: `a-${n}`, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: `a-${n}`, delta: `收到第 ${n} 句。` },
          { type: "TEXT_MESSAGE_END", messageId: `a-${n}` },
          { type: "RUN_FINISHED", threadId, runId: `run-${n}` },
        ];
        const question = [...body.messages].reverse().find((one) => one.role === "user")?.content ?? "";
        saved.push({
          id: `round-${n}`,
          createdAt: new Date().toISOString(),
          focus: { kind: "chapter", id: "c1" },
          userMessage: question,
          contextText: body.forwardedProps["contextText"],
          assistantText: `收到第 ${n} 句。`,
          toolCalls: [],
          forcedSkills: forced.map((id) => ({ id, name: LISTED.find((one) => one.id === id)?.name ?? id })),
        });
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (path.startsWith("/api/agent/threads/")) return saved.length === 0 ? json({ detail: "no" }, 404) : json({ rounds: saved });
      if (path === "/api/agent/threads") return json([]);
      if (path === "/api/settings/collaboration") {
        return json({ collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true, liveModeEnabled: false });
      }
      if (path === "/api/change-sets" || path === "/api/change-items") return json([]);
      if (method !== "GET") return json({ revision: 1 });
      return json({});
    }),
  );
  return { chats, saved };
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const row = () => sidebar().querySelector<HTMLElement>("[data-forced-skills]") as HTMLElement;
const chips = () => [...row().querySelectorAll<HTMLElement>("[data-forced-skill]")].map((one) => one.dataset.forcedSkill);

async function openPicker() {
  fireEvent.click(within(row()).getByRole("button", { name: "＋ 选技能" }));
  return waitFor(() => {
    const picker = row().querySelector<HTMLElement>("[data-forced-skill-picker]");
    expect(picker?.querySelector("[data-forced-skill-option]")).not.toBeNull();
    return picker as HTMLElement;
  });
}

const option = (picker: HTMLElement, id: string) =>
  picker.querySelector<HTMLButtonElement>(`[data-forced-skill-option="${CSS.escape(id)}"]`);

async function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "对这一章说点什么" }), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 正在说的那一条里第 n 轮（从 0 数）切到「过程」：每一步是哪一种；带技能那一步的标题。 */
function processOf(index: number): { kinds: string[]; skills: string | null } {
  const round = sidebar().querySelectorAll<HTMLElement>('[data-collab-view="live"] article[data-round-index]')[index];
  fireEvent.click(within(round).getByRole("tab", { name: /^过程 · / }));
  return {
    kinds: [...round.querySelectorAll<HTMLElement>("li[data-step-kind]")].map((step) => step.dataset.stepKind ?? ""),
    skills: round.querySelector("[data-step-forced-skills]")?.textContent ?? null,
  };
}

/**
 * 一轮失败时库里漏出一个没人接的 rejection（`@assistant-ui/core` 把运行的错误在一个没人接的 `.catch` 里又抛了一遍；照抄
 * `live-panel-deck.test.tsx` 的 `absorbRunRejection`）。只接住**那一条**，别的原样交还给 vitest。
 */
function absorbRunRejection(expected: string) {
  const original = process.listeners("unhandledRejection");
  const absorbed: unknown[] = [];
  const listener = (reason: unknown, promise: Promise<unknown>) => {
    if (reason instanceof Error && reason.message === expected) {
      absorbed.push(reason);
      return;
    }
    for (const forward of original) forward(reason, promise);
  };
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  return {
    absorbed,
    restore() {
      process.off("unhandledRejection", listener);
      for (const forward of original) process.on("unhandledRejection", forward);
    },
  };
}

describe("「技能（本轮直接带上）」那一行", () => {
  it("下拉只列开着、认得出的技能（写作守则、关掉的、坏的都不在），每项名字 + 说明", async () => {
    stubBackend();
    open();
    expect(row().textContent).toContain("技能（本轮直接带上）");
    const picker = await openPicker();
    expect([...picker.querySelectorAll<HTMLElement>("[data-forced-skill-option]")].map((one) => one.dataset.forcedSkillOption)).toEqual([
      "卷纲规划",
      "审稿",
      "人设",
      "感情线",
    ]);
    expect(option(picker, "卷纲规划")?.textContent).toBe("卷纲规划卷纲规划时用");
  });

  it("多选、最多 3 项：第 4 项点不动、说一句；小签上的 × 拿掉一项，又能选了", async () => {
    stubBackend();
    open();
    const picker = await openPicker();
    for (const id of ["卷纲规划", "审稿", "人设"]) fireEvent.click(option(picker, id)!);
    expect(chips()).toEqual(["卷纲规划", "审稿", "人设"]);
    expect(option(picker, "感情线")).toBeDisabled();
    expect(picker.querySelector("[data-forced-skills-full]")?.textContent).toBe("一轮最多带 3 项技能");
    fireEvent.click(option(picker, "感情线")!);
    expect(chips()).toEqual(["卷纲规划", "审稿", "人设"]);

    fireEvent.click(within(row()).getByRole("button", { name: "这一轮不带技能「审稿」" }));
    expect(chips()).toEqual(["卷纲规划", "人设"]);
    expect(option(row(), "感情线")).toBeEnabled();
    // 再点一次选中的那一项也是拿掉。
    fireEvent.click(option(row(), "人设")!);
    expect(chips()).toEqual(["卷纲规划"]);
  });

  it("发一轮：请求带对 id；后端收下之后选中的清空；下一轮不带；「过程」第一步「带上技能「卷纲规划」、「审稿」」", async () => {
    const backend = stubBackend();
    open();
    const picker = await openPicker();
    fireEvent.click(option(picker, "卷纲规划")!);
    fireEvent.click(option(picker, "审稿")!);
    await ask("排一下第一卷");
    await waitFor(() => expect(backend.chats).toHaveLength(1));
    expect(backend.chats[0].forwardedProps["forcedSkillIds"]).toEqual(["卷纲规划", "审稿"]);
    await waitFor(() => expect(chips()).toEqual([]));

    await waitFor(() => expect(screen.getByText("收到第 1 句。")).toBeInTheDocument());
    expect(processOf(0)).toMatchObject({ kinds: ["skills", "context"], skills: "带上技能「卷纲规划」、「审稿」" });

    await ask("接着说");
    await waitFor(() => expect(backend.chats).toHaveLength(2));
    expect(backend.chats[1].forwardedProps).not.toHaveProperty("forcedSkillIds");
    await waitFor(() => expect(screen.getByText("收到第 2 句。")).toBeInTheDocument());
    expect(processOf(1)).toMatchObject({ kinds: ["context"], skills: null });
  });

  it("后端拒了（422）：那句话显示出来，选中的不清", async () => {
    const backend = stubBackend({ refuse: "技能「审稿」作者关掉了" });
    const rejection = absorbRunRejection(`HTTP 422: ${JSON.stringify({ detail: "技能「审稿」作者关掉了" })}`);
    try {
      open();
      const picker = await openPicker();
      fireEvent.click(option(picker, "审稿")!);
      await ask("看看这一段");
      await waitFor(() => expect(backend.chats).toHaveLength(1));
      await waitFor(() => expect(sidebar().textContent).toContain("技能「审稿」作者关掉了"));
      expect(chips()).toEqual(["审稿"]);
    } finally {
      rejection.restore();
    }
  });

  it("重开读回来的那一轮：「过程」第一步照样写着带了哪几项", async () => {
    const backend = stubBackend();
    open();
    const picker = await openPicker();
    fireEvent.click(option(picker, "感情线")!);
    await ask("写感情线");
    await waitFor(() => expect(screen.getByText("收到第 1 句。")).toBeInTheDocument());
    expect(backend.saved).toHaveLength(1);
    cleanup();
    open();
    await waitFor(() => expect(screen.getByText("收到第 1 句。")).toBeInTheDocument());
    expect(processOf(0).skills).toBe("带上技能「感情线」");
    expect(processOf(0).kinds[0]).toBe("skills");
  });
});
