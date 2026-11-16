import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillSummary } from "../api/skills";
import { work } from "../fixture";
import type { Work } from "../types";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { LANDING_MARGIN } from "../agent/roundTracking";
import { VariantA } from "./VariantA";

/**
 * 协作栏「上下文」里点名本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口……你设计一下」）。从
 * `VariantA` 进来，真会话、真协作格，只把网络换成一个记状态的假后端（同 `empty-book-collab.test.tsx`）。
 *
 * 10-10 作者几句改了摆法：「上下文展开时，技能也应像其他部分一样在内部显示」「选技能部分也弹出一个全局modal」「应该在写作守则的下面
 * 显示「技能」，然后下方一行有「＋ 添加技能」」（~~按钮放进「计划」那一排~~：作者随后更正「我看错了，按钮不应该放在一起」）。所以：
 * - 摊开：「写作守则」下一个兄弟就是「技能」那一块，小签带 ×，块底下一颗「＋ 添加技能」（「计划」那一排没有它）；点开全局框「添加技能」
 *   （能搜；点一项带上、框关；已带上的、满 3 项时其余的点不动，理由逐字）。
 * - 收着：摘要里一行「技能（N 条）：A、B」，排在「写作守则」那一行下面；没点不出；收着时没有「＋ 添加技能」。抬头的 N 算进去。
 *
 * 照旧：清单只列开着、认得出的（关掉的、坏的、写作守则不在）；请求里带对 id；后端收下之后清空；422 时那句话显示出来、选中的不清；「过程」
 * 第一步「带上技能「…」」——本次发的那一轮、重开读回来的那一轮都有。
 *
 * 10-11 作者：「「添加技能」改为「添加内置技能」，旁边再加上「添加外部技能」」。块底下两颗、各开各的框：内置框只列内置的（「内置技能总览」
 * 第一个），外部框只列作者文件夹里的（一项都没有时说怎么加）；一轮最多 3 项是两类合起来算，满了两个框都灰。小签、摘要那一行不分类。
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

const MANAGED: SkillSummary = {
  ...skill("managed:writing-rules", "写作守则"),
  source: "managed",
  folder: null,
  mode: "always",
  manageIn: "writing-rules",
  ruleCount: 2,
};

/**
 * 后端给的次序（按名字码位排）。「内置技能总览」故意不在内置的第一个：框里它要挪到最前面，其余照这个次序。外部的（`source: "file"`）
 * 两项开着、一项关着。
 */
const LISTED: SkillSummary[] = [
  MANAGED,
  skill("卷纲规划", "卷纲规划"),
  skill("内置技能总览", "内置技能总览"),
  skill("审稿", "审稿", { source: "file" }),
  skill("人设", "人设"),
  skill("对白", "对白", { source: "file" }),
  skill("感情线", "感情线"),
  skill("关掉的", "关掉的", { enabled: false }),
  skill("外部关掉的", "外部关掉的", { source: "file", enabled: false }),
  skill("坏的", "坏的", { error: "缺少说明（description）", description: "" }),
];

type Chat = { forwardedProps: Record<string, unknown> };

function stubBackend(options: { refuse?: string; skillsDown?: boolean; skills?: SkillSummary[] } = {}) {
  const chats: Chat[] = [];
  const saved: Record<string, unknown>[] = [];
  const reads = { skills: 0 };
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/api/skills") {
        reads.skills += 1;
        return options.skillsDown
          ? json({ detail: "技能文件夹读不了" }, 500)
          : json({ root: "/data/skills", rootExists: true, skills: options.skills ?? LISTED });
      }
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
      if (path === "/api/change-sets" || path === "/api/change-items") return json([]);
      if (method !== "GET") return json({ revision: 1 });
      return json({});
    }),
  );
  return { chats, saved, reads };
}

/** 一条开着的写作守则：收着时摘要里有「写作守则」那一行，才问得出技能那一行是不是紧跟在它下面。 */
const RULED: Work = {
  ...work,
  writingRules: [
    { id: "r1", text: "对白少用感叹号", enabled: true, createdAt: "2026-10-10T00:00:00Z", updatedAt: "2026-10-10T00:00:00Z", sourceChangeItemId: null, scope: [] },
  ],
};

function open(book: Work = work) {
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
/** 「上下文」那张卡：作者 11-14（单子 order-collab-layout-abcf · B） 起收着时不画，摊开才有。 */
const card = () => screen.getByRole("dialog", { name: "上下文" }); // 第二期 2d：盖在整页上的弹窗，不在协作栏里。
const queryCard = () => screen.queryByRole("dialog", { name: "上下文" });
/** 输入框上面那一排上下文标签（收着时就是它）。 */
const chipRow = () => {
  const found = document.querySelector<HTMLElement>("[data-context-chips]");
  if (found === null) throw new Error("输入框上面没有那一排标签");
  return found;
};
/** 「共 N 项」那一枚：摊开 / 收回整张卡。~~卡抬头「上下文 · N 项」那一行~~。 */
const toggle = () => within(chipRow()).getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
const count = () => Number(/共 (\d+) 项/.exec(toggle().textContent ?? "")?.[1] ?? NaN);
function openCard() {
  if (queryCard() === null) fireEvent.click(toggle());
}
function closeCard() {
  const shown = queryCard();
  if (shown !== null) fireEvent.click(within(shown).getByRole("button", { name: "关闭上下文" }));
}
/** 摊开时技能那一块（收着时没有）。 */
const block = () => document.querySelector<HTMLElement>("[data-forced-skills]");
const chips = () => [...(block()?.querySelectorAll<HTMLElement>("[data-forced-skill]") ?? [])].map((one) => one.dataset.forcedSkill);
/** 收着时标签那一排里技能那一枚（~~收着时摘要里技能那一行~~，作者 11-14（单子 order-collab-layout-abcf · B））。 */
const skillChip = () => document.querySelector<HTMLElement>('[data-context-chip="skills"]');
const region = (name: string) => within(card()).getByRole("region", { name });

type Kind = "builtin" | "file";
const WORDS: Record<Kind, { button: string; title: string; placeholder: string }> = {
  builtin: { button: "＋ 添加内置技能", title: "添加内置技能", placeholder: "搜索内置技能…" },
  file: { button: "＋ 添加外部技能", title: "添加外部技能", placeholder: "搜索外部技能…" },
};

/** 点技能那一块底下那一颗（内置 / 外部），等框里读回来的那几行。 */
async function openPicker(kind: Kind) {
  fireEvent.click(within(block()!).getByRole("button", { name: WORDS[kind].button }));
  const dialog = screen.getByRole("dialog", { name: WORDS[kind].title });
  await waitFor(() => expect(dialog.querySelector("button[data-row-id]")).not.toBeNull());
  return dialog;
}

const option = (dialog: HTMLElement, id: string) =>
  dialog.querySelector<HTMLButtonElement>(`button[data-row-id="${CSS.escape(id)}"]`);
const rowIds = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll<HTMLElement>("button[data-row-id]")].map((one) => one.dataset.rowId);

/** 开那一类的框、点一项（框随即关上）。哪一类按夹具里它的来源。 */
async function pick(id: string) {
  const kind = LISTED.find((one) => one.id === id)?.source === "file" ? "file" : "builtin";
  const dialog = await openPicker(kind);
  fireEvent.click(option(dialog, id)!);
  expect(screen.queryByRole("dialog", { name: WORDS[kind].title })).toBeNull();
}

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

describe("「添加内置技能」「添加外部技能」两把全局框", () => {
  it("两颗在技能那一块底下那一排（同别的区的「＋ 添加…」），先内置、后外部；「计划」那一排没有；没有「＋ 添加技能」了", () => {
    stubBackend();
    open();
    openCard();
    const row = block()!.lastElementChild as HTMLElement;
    // 块底下那一排：块里最后一个孩子，里面就这两颗。
    expect([...row.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["＋ 添加内置技能", "＋ 添加外部技能"]);
    expect(within(region("计划")).queryByRole("button", { name: /添加.*技能/ })).toBeNull();
    expect(within(card()).queryByRole("button", { name: "＋ 添加技能" })).toBeNull();
  });

  it("内置框：抬头「添加内置技能」、淡字「搜索内置技能…」；只列内置的、开着、认得出的（外部的、写作守则、关掉的、坏的都不在），「内置技能总览」第一个、其余照后端次序；能搜；每次点开现读", async () => {
    const backend = stubBackend();
    open();
    openCard();
    const dialog = await openPicker("builtin");
    // 盖在整个页面上，不画在卡里（同那几把，`PickerHost`）。
    expect(dialog.closest("[data-next-round]")).toBeNull();
    expect(rowIds(dialog)).toEqual(["内置技能总览", "卷纲规划", "人设", "感情线"]);
    expect(option(dialog, "卷纲规划")?.textContent).toBe("卷纲规划卷纲规划时用");
    expect(option(dialog, "卷纲规划")?.querySelector("[data-row-description]")?.textContent).toBe("卷纲规划时用");
    const search = within(dialog).getByRole("textbox", { name: "添加内置技能搜索" });
    expect(search).toHaveAttribute("placeholder", "搜索内置技能…");
    fireEvent.change(search, { target: { value: "人" } });
    expect(rowIds(dialog)).toEqual(["人设"]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(backend.reads.skills).toBe(1);
    await openPicker("builtin");
    expect(backend.reads.skills).toBe(2);
  });

  it("外部框：抬头「添加外部技能」、淡字「搜索外部技能…」；只列作者文件夹里的、开着的（内置的、写作守则、关掉的都不在），照后端次序", async () => {
    stubBackend();
    open();
    openCard();
    const dialog = await openPicker("file");
    expect(rowIds(dialog)).toEqual(["审稿", "对白"]);
    expect(within(dialog).getByRole("textbox", { name: "添加外部技能搜索" })).toHaveAttribute("placeholder", "搜索外部技能…");
    fireEvent.click(option(dialog, "对白")!);
    expect(screen.queryByRole("dialog", { name: "添加外部技能" })).toBeNull();
    expect(chips()).toEqual(["对白"]);
  });

  it("外部框一项都没有：那一格说怎么加，带上技能文件夹那条完整路径（逐字）；内置框照旧", async () => {
    stubBackend({ skills: LISTED.filter((one) => one.source !== "file") });
    open();
    openCard();
    fireEvent.click(within(block()!).getByRole("button", { name: "＋ 添加外部技能" }));
    const dialog = screen.getByRole("dialog", { name: "添加外部技能" });
    await waitFor(() =>
      expect(dialog.textContent).toContain("还没有外部技能：在技能文件夹 /data/skills 里建一个文件夹、放一个 SKILL.md，就会出现在这里。"),
    );
    expect(dialog.querySelector("button[data-row-id]")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(rowIds(await openPicker("builtin"))).toEqual(["内置技能总览", "卷纲规划", "人设", "感情线"]);
  });

  it("外部的有、但都关着：不说「怎么加」（文件夹里明明有），说没有能带上的", async () => {
    stubBackend({ skills: [...LISTED.filter((one) => one.source !== "file"), skill("外部关掉的", "外部关掉的", { source: "file", enabled: false })] });
    open();
    openCard();
    fireEvent.click(within(block()!).getByRole("button", { name: "＋ 添加外部技能" }));
    const dialog = screen.getByRole("dialog", { name: "添加外部技能" });
    await waitFor(() => expect(dialog.textContent).toContain("没有能带上的技能：技能都关着，或者还没有。"));
    expect(dialog.textContent).not.toContain("还没有外部技能");
  });

  it("点一项就带上、框关上；再开，已带上的那一项点不动，理由「已经带上了」", async () => {
    stubBackend();
    open();
    openCard();
    await pick("卷纲规划");
    expect(chips()).toEqual(["卷纲规划"]);
    const dialog = await openPicker("builtin");
    const taken = within(dialog).getByRole("button", { name: "选择 卷纲规划 · 已经带上了" });
    expect(taken).toBeDisabled();
    fireEvent.click(taken);
    expect(screen.getByRole("dialog", { name: "添加内置技能" })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: "选择 人设" })).toBeEnabled();
  });

  it("满 3 项是两类合起来算：内置两项 + 外部一项，两个框里其余的都点不动，理由「一轮最多带 3 项」；小签上的 × 拿掉一项，两边又能选了", async () => {
    stubBackend();
    open();
    openCard();
    for (const id of ["卷纲规划", "审稿", "人设"]) await pick(id);
    // 小签不分类，两类混在一排、按点的先后。
    expect(chips()).toEqual(["卷纲规划", "审稿", "人设"]);
    let dialog = await openPicker("builtin");
    expect(within(dialog).getByRole("button", { name: "选择 感情线 · 一轮最多带 3 项" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "选择 内置技能总览 · 一轮最多带 3 项" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "选择 人设 · 已经带上了" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    dialog = await openPicker("file");
    expect(within(dialog).getByRole("button", { name: "选择 对白 · 一轮最多带 3 项" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "选择 审稿 · 已经带上了" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(within(block()!).getByRole("button", { name: "这一轮不带技能「审稿」" }));
    expect(chips()).toEqual(["卷纲规划", "人设"]);
    dialog = await openPicker("file");
    expect(within(dialog).getByRole("button", { name: "选择 对白" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "选择 审稿" })).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    dialog = await openPicker("builtin");
    expect(within(dialog).getByRole("button", { name: "选择 感情线" })).toBeEnabled();
  });

  it("读不到技能：框照样开，列表那一格说为什么", async () => {
    stubBackend({ skillsDown: true });
    open();
    openCard();
    fireEvent.click(within(block()!).getByRole("button", { name: "＋ 添加内置技能" }));
    const dialog = screen.getByRole("dialog", { name: "添加内置技能" });
    await waitFor(() => expect(dialog.textContent).toContain("没能读到技能："));
    expect(dialog.querySelector("button[data-row-id]")).toBeNull();
  });
});

describe("「技能」跟别的部分一个摆法", () => {
  it("摊开：技能那一块在摊开的那一段里，和别的区是兄弟（同一个容器），不在抬头下面；是「写作守则」那一块的下一个兄弟", () => {
    stubBackend();
    open();
    expect(block()).toBeNull();
    openCard();
    const mine = block()!;
    expect(mine).toHaveAttribute("aria-label", "技能");
    expect(mine.parentElement).toBe(region("计划").parentElement);
    expect(mine.parentElement).not.toBe(card());
    expect(mine.previousElementSibling).toBe(region("写作守则"));
    // 块头、空着那一句、底下那两颗同别的区（`SectionHeading` / `EmptySection` / `AddButton`）。
    expect(mine.textContent).toBe("技能0 项这一区暂时没有内容＋ 添加内置技能＋ 添加外部技能");
    closeCard();
    expect(block()).toBeNull();
  });

  it("收着：点了两项（一项内置、一项外部），标签那一排多一枚「技能 2」，紧跟在「写作守则」那一枚后面；「共 N 项」多 2；卡收着、没有添加技能那两颗", async () => {
    stubBackend();
    open(RULED);
    const before = count();
    expect(skillChip()).toBeNull();
    openCard();
    await pick("卷纲规划");
    await pick("审稿");
    closeCard();
    // ~~摘要里一行「技能（2 条）：卷纲规划、审稿」，紧跟在「写作守则」那一行下面~~——作者 11-14（单子 order-collab-layout-abcf · B） 起是标签，位置同摊开时（「写作守则」后面）。
    const chip = skillChip()!;
    expect(chip.textContent).toBe("技能2");
    expect(chip.dataset.contextCount).toBe("2");
    // 一行里各项之间隔着一个「·」（第二期 2d，单独一格、读屏不念）：跳过它找前一项。
    let previous = chip.previousElementSibling;
    while (previous !== null && !previous.hasAttribute("data-context-chip")) previous = previous.previousElementSibling;
    expect(previous?.getAttribute("data-context-chip")).toBe("rule");
    expect(count()).toBe(before + 2);
    expect(queryCard()).toBeNull();
    expect(screen.queryByRole("button", { name: /添加.*技能/ })).toBeNull();
    expect(document.querySelector("[data-forced-skill]")).toBeNull();

    // 点那一枚：摊开，技能那一块在。
    fireEvent.click(chip);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(chips()).toEqual(["卷纲规划", "审稿"]);
  });

  it("收着时点技能那一枚：摊开，并且把技能那一块滚进卡那一格的可视区（滚的只有卡自己那一格，对话那一片不动）", async () => {
    /*
      同别的段那一条（`VariantAWrite.test.tsx`「点哪一枚标签：摊开，并且滚到那一段」）的测法。jsdom 不排版、矩形全是 0——不装尺寸
      就量不出落点，判据会退化成「点了、摊开了」（CONTROL 复打 S1：删掉 reveal 那一句只留摊开，原来那几条全绿）。所以装上：卡那一格顶 100、
      高 300、原本已经滚到 500；技能那一块（摊开后才挂上来）顶 700。卡那一格也是摊开那一下才挂上来（作者 11-14（单子 order-collab-layout-abcf · B）：收着时整格不画），
      尺寸装在原型上。
    */
    stubBackend();
    open();
    openCard();
    await pick("卷纲规划");
    await pick("审稿");
    closeCard();

    const talk = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
    if (talk === null) throw new Error("对话那一片不在");
    talk.scrollTop = 123;
    let scrollTop = 500;
    // `scrollTop` 长在 `Element.prototype` 上：在 `HTMLElement.prototype` 上盖一层，用完删掉那一层就回到原样。
    const scrollTopOf = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.collabScroll === "context" ? scrollTop : scrollTopOf.get!.call(this);
      },
      set(this: HTMLElement, value: number) {
        if (this.dataset.collabScroll === "context") scrollTop = value;
        else scrollTopOf.set!.call(this, value);
      },
    });
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function getRect(this: HTMLElement) {
      if (this.dataset.collabScroll === "context") return { top: 100, bottom: 400, height: 300 } as DOMRect;
      if (this.dataset.forcedSkills !== undefined) return { top: 700, bottom: 760, height: 60 } as DOMRect;
      return rect.call(this);
    };

    try {
      fireEvent.click(skillChip()!);

      expect(toggle()).toHaveAttribute("aria-expanded", "true");
      // 滚的是弹窗里那一片清单（第二期 2d；~~卡外面那一格~~）：技能那一块在它里面。
      const pane = card().querySelector<HTMLElement>('[data-collab-scroll="context"]');
      expect(pane).not.toBeNull();
      expect(pane).toContainElement(block());
      // 技能那一块在卡那一格里的位置（内容坐标）：块顶 - 格顶 + 点之前的 scrollTop。滚完之后它要落在 [scrollTop, scrollTop + 格高) 里。
      const blockTop = 700 - 100 + 500;
      expect(blockTop).toBeGreaterThanOrEqual(scrollTop);
      expect(blockTop).toBeLessThan(scrollTop + 300);
      // 落点按 `scrollRowIntoPane`：块顶对齐格顶，留 `LANDING_MARGIN`。
      expect(scrollTop).toBe(blockTop - LANDING_MARGIN);
      // 对话那一片一动不动。
      expect(talk.scrollTop).toBe(123);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTop");
    }
  });

  it("没点：标签那一排没有技能那一枚，「共 N 项」不算", () => {
    stubBackend();
    open();
    expect(skillChip()).toBeNull();
    expect(chipRow().textContent).not.toContain("技能");
  });
});

describe("只管这一轮", () => {
  it("发一轮：请求带对 id；后端收下之后选中的清空；下一轮不带；「过程」第一步「带上技能「卷纲规划」、「审稿」」", async () => {
    const backend = stubBackend();
    open();
    openCard();
    await pick("卷纲规划");
    await pick("审稿");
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
      openCard();
      await pick("审稿");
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
    openCard();
    await pick("感情线");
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
