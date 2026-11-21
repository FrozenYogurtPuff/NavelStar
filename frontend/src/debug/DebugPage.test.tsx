import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnsweringThreads, type AnsweringThread } from "../agent/answering";
import type { DebugRound, DebugRounds, DebugThreads } from "../api/debug";
import { copyText } from "../copy";
import { saveBlob } from "../packages/download";
import { PageMemoryProvider } from "../pageMemory";
import type { Tab } from "../tabs/tabModel";
import { ListStripView, type StripList } from "../tabs/ListStrip";
import { ListColumn } from "../variants/LeftRail";
import { DebugPage } from "./DebugPage";
import { debugFixture } from "./debugFixtures.testkit";
import { HISTORY_THINKING_NOTE, LEAD_NOTE, NO_THINKING_NOTE } from "./format";

/**
 * 调试页（单子 order-debug-mode 第 2 节）：拿后端交的回包样例（同一条对话五轮：一轮旧的、一轮带工具调用、两轮长的、压缩以后一轮）问这一页画了什么、「复制」「存成文件」交出去的是什么。
 * 真后端真跑几轮、整页扫 key、两种窗口不溢出在 e2e `debug-page.spec.ts`。
 */

vi.mock("../copy", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../packages/download", () => ({ saveBlob: vi.fn() }));
let liveTab: Tab | null = null;
vi.mock("../tabs/TabsProvider", async (original) => ({
  ...(await original<typeof import("../tabs/TabsProvider")>()),
  useOptionalTabs: () => (liveTab === null ? null : { liveCollab: { side: "right", tab: liveTab } }),
}));

const THREAD = "work~01DEBUGRECORD00000000001";
const OTHER = "work~01DEBUGOTHER000000000002";
const OLD = "01OLDROUND0000000000000001";
const TOOLS = "a7a4197c-8b94-4145-a2ae-f5e9c4fa9b46";
const LONG_3 = "5fd8be4b-f0dc-477e-9573-2cc9b5393217";
const LONG_4 = "a95d115d-66ac-49f0-9074-a99b49b09ac5";
const AFTER = "56d31912-46c6-456c-8e52-7df07cc6d40a";

let threads: DebugThreads;
let rounds: Record<string, DebugRounds>;
let detail: Record<string, DebugRound>;
let calls: string[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  liveTab = null;
  threads = debugFixture<DebugThreads>("threads.json");
  rounds = { [THREAD]: debugFixture<DebugRounds>("rounds.json") };
  detail = { [OLD]: debugFixture("round-before.json"), [TOOLS]: debugFixture("round-tools.json"), [AFTER]: debugFixture("round-compressed.json") };
  calls = [];
  vi.mocked(copyText).mockClear();
  vi.mocked(saveBlob).mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      calls.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/api/agent/debug/threads") return json(threads);
      if (url.pathname === "/api/agent/debug/rounds") {
        const found = rounds[url.searchParams.get("thread") ?? ""];
        return found === undefined ? json({ error: "not_found", detail: "没有这条对话" }, 404) : json(found);
      }
      if (url.pathname === "/api/agent/debug/round") {
        const found = detail[url.searchParams.get("id") ?? ""];
        return found === undefined ? json({ error: "not_found", detail: "没有这一轮" }, 404) : json(found);
      }
      throw new Error(`意料之外的请求：${url.pathname}`);
    }),
  );
});

function Harness({ answering = new Map() }: { answering?: ReadonlyMap<string, AnsweringThread> }) {
  return (
    <AnsweringThreads.Provider value={answering}>
      <PageMemoryProvider>
        <DebugPage />
      </PageMemoryProvider>
    </AnsweringThreads.Provider>
  );
}

const list = () => screen.getByRole("navigation", { name: "轮次" });
const row = (roundId: string) => list().querySelector<HTMLElement>(`[data-debug-round="${roundId}"]`)!;
const marks = (roundId: string) => [...row(roundId).querySelectorAll("[data-debug-mark]")].map((one) => one.textContent);
const section = (key: string) => document.querySelector<HTMLElement>(`[data-debug-section="${key}"]`)!;
const toggle = (key: string) => within(section(key)).getAllByRole("button")[0];
const shownRound = () => document.querySelector("[data-debug-round-view]")?.getAttribute("data-debug-round-view") ?? null;

async function showRound(roundId: string) {
  fireEvent.click(row(roundId));
  await waitFor(() => expect(shownRound()).toBe(roundId));
}

async function opened() {
  render(<Harness />);
  await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(5));
}

describe("调试页", () => {
  it("列表栏：选对话那一格（第一句 · 几轮）；五轮各一行「第 N 轮 · 时间 · 那句话」，旧的标「记录之前」、压进摘要的标「已压进摘要」；缺省看最新那一轮", async () => {
    await opened();
    const picker = screen.getByRole("combobox", { name: "选择对话" });
    expect(picker).toHaveValue(THREAD);
    expect(within(picker).getAllByRole("option").map((one) => one.textContent)).toEqual(["旧的一轮：这一层之前存的 · 5 轮"]);
    expect(row(OLD)).toHaveTextContent(/^第 1 轮\d\d-\d\d \d\d:\d\d/);
    expect(marks(OLD)).toEqual(["已压进摘要", "记录之前"]);
    expect(marks(TOOLS)).toEqual(["已压进摘要"]);
    expect(marks(LONG_3)).toEqual(["已压进摘要"]);
    expect(marks(LONG_4)).toEqual([]);
    expect(marks(AFTER)).toEqual([]);
    expect(row(TOOLS)).toHaveTextContent("我的 key 是 〔密钥已隐去〕，帮我看看第三章、改一下 k1");
    // 太长的那一句截短。
    expect(row(LONG_3).textContent).toMatch(/…$/);
    await waitFor(() => expect(shownRound()).toBe(AFTER));
    expect(row(AFTER)).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("第 5 轮");
  });

  it("技术信息那一行：程序版本、后端地址、这本书、几条对话几轮（几轮记下了）", async () => {
    await opened();
    const tech = screen.getByRole("region", { name: "技术信息" });
    expect(tech.querySelector('[data-debug-tech-item="version"]')).toHaveTextContent("程序版本 dev");
    expect(tech.querySelector('[data-debug-tech-item="backend"]')).toHaveTextContent(/后端地址 http:\/\/.*\/api$/);
    expect(tech.querySelector('[data-debug-tech-item="book"]')).toHaveTextContent("这本书 巡夜录.navelstar");
    expect(tech.querySelector('[data-debug-tech-item="records"]')).toHaveTextContent("协作记录 1 条对话 · 5 轮（4 轮记下了发出去的内容）");
  });

  it("缺省看哪条对话：看得见的那个协作标签开着的那一条；没有就最近一条；作者自己选了就是选的那一条、轮次换成那一条的", async () => {
    threads = { ...threads, threads: [{ ...threads.threads[0], threadId: OTHER, firstMessage: "另一条：最近说过的", roundCount: 1 }, ...threads.threads] };
    rounds[OTHER] = { threadId: OTHER, status: "shown", rounds: [{ ...rounds[THREAD].rounds[3], roundId: "other-1", number: 1, userMessage: "另一条那一轮" }] };
    liveTab = { id: "t9", kind: "collab", target: `thread:${THREAD}` };
    const view = render(<Harness />);
    const picker = await screen.findByRole("combobox", { name: "选择对话" });
    await waitFor(() => expect(picker).toHaveValue(THREAD));
    await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(5));
    view.unmount();

    liveTab = { id: "t9", kind: "collab", target: "home:t9" };
    render(<Harness />);
    const again = await screen.findByRole("combobox", { name: "选择对话" });
    expect(again).toHaveValue(OTHER);
    await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(1));
    fireEvent.change(again, { target: { value: THREAD } });
    await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(5));
    await waitFor(() => expect(shownRound()).toBe(AFTER));
  });

  it("带工具调用的一轮：七段都在、抬头有数；系统提示词三组分开；工具一项一行、点开看参数；上下文按段分开（段名、每段的字照后端）；这一轮每一步的参数 / 返回", async () => {
    await opened();
    await showRound(TOOLS);
    const round = detail[TOOLS];
    const titles = [...document.querySelectorAll("[data-debug-section] h2 button")].map((one) => one.querySelector("span:nth-child(2)")?.textContent);
    expect(titles).toEqual(["概览", "系统提示词", "工具", "上下文", "历史", "这一轮", "原始数据"]);
    const size = (key: string) => section(key).querySelector("[data-debug-size]")!.textContent;
    expect(size("overview")).toBe("第一次请求约 29,371 token");
    expect(size("system")).toBe("3,976 字 · 约 3,243 token");
    expect(size("tools")).toMatch(/^4 个 · [\d,]+ 字 · 约 [\d,]+ token$/);
    expect(size("context")).toBe("2 段 · 51 字 · 约 44 token");
    expect(size("history")).toBe("1 轮 · 16 字 · 约 16 token");
    expect(size("thisRound")).toBe("3 步 · 发出去的那一条 31 字 · 约 25 token · 1 条提议");
    expect(size("raw")).toMatch(/^[\d,]+ 字（JSON）$/);
    // 缺省只展开概览。
    expect(toggle("overview")).toHaveAttribute("aria-expanded", "true");
    expect(section("overview").querySelector('[data-debug-overview="model"]')).toHaveTextContent("假档案 · fake-model-1 · 思考深度 mid");
    for (const key of ["system", "tools", "context", "history", "thisRound", "raw"]) expect(toggle(key)).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle("system"));
    const groups = [...section("system").querySelectorAll("[data-debug-group]")].map((group) => [
      group.getAttribute("data-debug-group"),
      [...group.querySelectorAll("[data-debug-block-title]")].map((one) => one.textContent),
    ]);
    expect(groups).toEqual([
      ["fixed", ["系统提示（固定） 1", "系统提示（固定） 2"]],
      ["instructions", ["说明（固定）"]],
      ["round", ["这一轮的说明"]],
    ]);
    expect(section("system").querySelectorAll("[data-debug-text]")[3].textContent).toBe(round.systemPrompt!.roundInstructions[0].text);

    fireEvent.click(toggle("tools"));
    const tools = [...section("tools").querySelectorAll("[data-debug-tool]")];
    expect(tools.map((one) => one.getAttribute("data-debug-tool"))).toEqual(round.tools!.map((one) => one.name));
    const first = tools[0].querySelector("details")!;
    expect(first.open).toBe(false);
    expect(first.querySelector("summary")).toHaveTextContent(round.tools![0].name);
    expect(first).toHaveTextContent('"directions"');

    fireEvent.click(toggle("context"));
    const blocks = [...section("context").querySelectorAll("[data-debug-block]")];
    expect(blocks.map((one) => one.querySelector("[data-debug-block-title]")!.textContent)).toEqual(["写作守则", "正文", "书名", "焦点", "点名的技能"]);
    expect(blocks.map((one) => one.querySelector("[data-debug-text]")!.textContent)).toEqual([
      ...round.context.sections.map((one) => one.text),
      ...round.context.roundParts.map((one) => one.text),
    ]);
    expect(blocks.map((one) => one.getAttribute("data-debug-block"))).toEqual(["rule", "text", "title", "focus", "forced_skills"]);

    fireEvent.click(toggle("thisRound"));
    const here = section("thisRound");
    expect(here).toHaveTextContent(NO_THINKING_NOTE);
    expect(here).toHaveTextContent("点名的技能：起名");
    const steps = [...here.querySelectorAll("[data-debug-step]")];
    expect(steps.map((one) => one.getAttribute("data-debug-step"))).toEqual(["tool", "tool", "text"]);
    expect(steps[0]).toHaveTextContent("第 1 步 · 调用工具 read_chapter");
    expect([...steps[0].querySelectorAll("[data-debug-block-title]")].map((one) => one.textContent)).toEqual(["参数", "返回"]);
    expect(steps[0].querySelectorAll("[data-debug-text]")[0].textContent).toBe('{\n  "chapter_id": "c3"\n}');
    expect(steps[0].querySelectorAll("[data-debug-text]")[1].textContent).toContain('"chapter_title": "青绫纸"');
    expect(steps[2]).toHaveTextContent("读过了，提了一条。");
    expect(here.querySelector("[data-debug-proposals]")).toHaveTextContent("propose_card · card.description · 已记入清单第 1 条");
    // 作者贴进去的那把 key 后端换成了「〔密钥已隐去〕」，这里照画。
    expect(here).toHaveTextContent("我的 key 是 〔密钥已隐去〕");
  });

  it("有思考、有交接写正文的一轮：思考按先后画成一步、不说「没有思考内容」；交接写正文单列一块（交给谁写、几次、用量），概览里也有", async () => {
    const writer = { profileName: "正文档", model: "writer-1", reasoningEffort: "high", usesChatModel: false, calls: 2, inputTokens: 5000, outputTokens: 2400, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 30500 };
    detail[TOOLS] = {
      ...detail[TOOLS],
      overview: { ...detail[TOOLS].overview, writer },
      thisRound: { ...detail[TOOLS].thisRound, writer, segments: [{ kind: "thinking", text: "先想想第三章哪里慢" }, ...detail[TOOLS].thisRound.segments] },
    };
    await opened();
    await showRound(TOOLS);
    fireEvent.click(toggle("thisRound"));
    const here = section("thisRound");
    expect(here).not.toHaveTextContent(NO_THINKING_NOTE);
    expect([...here.querySelectorAll("[data-debug-step]")].map((one) => one.getAttribute("data-debug-step"))).toEqual(["thinking", "tool", "tool", "text"]);
    expect(here.querySelector('[data-debug-step="thinking"]')).toHaveTextContent("第 1 步 · 思考先想想第三章哪里慢");
    expect(here.querySelector("[data-debug-writer]")).toHaveTextContent("正文档 · writer-1 · 思考深度 high · 2 次 · 输入 5,000 token / 输出 2,400 token · 缓存读 未知 / 写 未知 · 31 s");
    expect(section("overview").querySelector('[data-debug-overview="writer"]')).toHaveTextContent("正文档 · writer-1 · 思考深度 high · 2 次");
  });

  it("旧的一轮（记录之前）：照实说；系统提示词、工具、历史写「未记录」、不拿现在的代码补拼；上下文、这一轮照旧画", async () => {
    await opened();
    await showRound(OLD);
    expect(document.querySelector("[data-debug-record-note]")).toHaveTextContent("这一轮在记录之前，只有上下文和消息");
    for (const key of ["system", "tools", "history"]) {
      expect(section(key).querySelector("[data-debug-size]")).toHaveTextContent("未记录");
      fireEvent.click(toggle(key));
      expect(section(key).querySelector("[data-debug-missing]")).toHaveTextContent("这一轮在记录之前，只有上下文和消息");
    }
    fireEvent.click(toggle("context"));
    expect(section("context").querySelectorAll("[data-debug-block]")).toHaveLength(2);
    fireEvent.click(toggle("thisRound"));
    expect(section("thisRound")).toHaveTextContent("旧的一轮：这一层之前存的");
    expect(section("thisRound").querySelector("[data-debug-missing]")).toHaveTextContent("这一轮在记录之前，只有上下文和消息");
  });

  it("压缩以后那一轮：历史里「第 1–3 轮已换成摘要」、程序写的 / 模型归纳的分开，再是重发的第 4 轮（摘要发出去的那一段就是它前面「系统附上的开场内容」，只画那一次）；历史段那一句思考内容的说明", async () => {
    await opened();
    await waitFor(() => expect(shownRound()).toBe(AFTER));
    fireEvent.click(toggle("history"));
    const history = section("history");
    const round = detail[AFTER].history!;
    expect(history).toHaveTextContent(HISTORY_THINKING_NOTE);
    expect(history).toHaveTextContent(LEAD_NOTE);
    const summary = history.querySelector("[data-debug-summary]")!;
    expect(summary).toHaveTextContent("第 1–3 轮已换成摘要");
    expect([...summary.querySelectorAll("[data-debug-block-title]")].map((one) => one.textContent)).toEqual(["程序写的", "模型归纳的"]);
    expect(summary.querySelectorAll("[data-debug-text]")[0].textContent).toBe(round.summary!.programBlock.text);
    expect([...history.querySelectorAll("[data-debug-history-round]")].map((one) => one.getAttribute("data-debug-history-round"))).toEqual(["4"]);
    const fourth = history.querySelector('[data-debug-history-round="4"]')!;
    expect(fourth).toHaveTextContent("系统附上的开场内容");
    expect(fourth).toHaveTextContent("第四轮：接着说");
    // 发出去的那一段（摘要那一行起）整页只出现这一次。
    const sent = round.summary!.sent!.text;
    expect([...history.querySelectorAll("[data-debug-text]")].filter((one) => one.textContent === sent)).toHaveLength(1);
    expect(section("history").querySelector("[data-debug-size]")).toHaveTextContent(/^1 轮 · 含摘要 · /);
  });

  it("停了 / 出错的那一轮：列表栏、抬头、概览都标出来", async () => {
    rounds[THREAD] = { ...rounds[THREAD], rounds: rounds[THREAD].rounds.map((one) => (one.roundId === LONG_3 ? { ...one, ended: "stopped" } : one.roundId === TOOLS ? { ...one, ended: "failed" } : one)) };
    detail[TOOLS] = { ...detail[TOOLS], overview: { ...detail[TOOLS].overview, ended: "failed" } };
    detail[AFTER] = { ...detail[AFTER], overview: { ...detail[AFTER].overview, ended: "stopped" } };
    await opened();
    expect(marks(LONG_3)).toEqual(["停了", "已压进摘要"]);
    expect(marks(TOOLS)).toEqual(["出错", "已压进摘要"]);
    await waitFor(() => expect(shownRound()).toBe(AFTER));
    expect(document.querySelector('header [data-debug-mark="stopped"]')).toHaveTextContent("停了");
    expect(section("overview").querySelector('[data-debug-overview="ended"]')).toHaveTextContent("停了（作者点了停止）");
    await showRound(TOOLS);
    expect(document.querySelector('header [data-debug-mark="failed"]')).toHaveTextContent("出错");
    expect(section("overview").querySelector('[data-debug-overview="ended"]')).toHaveTextContent("出错");
  });

  it("读不出来的一轮：说读不出来（后端那一句），列表照旧能点别的", async () => {
    await opened();
    fireEvent.click(row(LONG_3));
    expect(await screen.findByRole("alert")).toHaveTextContent("这一轮读不出来：没有这一轮");
    await showRound(TOOLS);
  });

  it("「复制」：每段复制的就是那一段（系统提示词三组、上下文 = 清单原文 + 其余几块、原始数据整份 JSON）；「存成文件」交出整份 JSON、文件名带书名和第几轮", async () => {
    await opened();
    await showRound(TOOLS);
    const round = detail[TOOLS];
    const copied = async (label: string) => {
      vi.mocked(copyText).mockClear();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: label }));
      });
      expect(copyText).toHaveBeenCalledTimes(1);
      return vi.mocked(copyText).mock.calls[0][0];
    };
    // 照后端回包另拼一份来比（~~拿 `contextText` / `systemPromptText` 自己当答案~~：刀打在那几个函数上，两边一起变，测试照绿——刀 @4bfda3f k16）。
    const system = await copied("复制系统提示词");
    for (const block of [...round.systemPrompt!.fixed, ...round.systemPrompt!.instructions, ...round.systemPrompt!.roundInstructions]) expect(system).toContain(block.text);
    expect(system).toContain("【这一轮的说明】");
    expect(await copied("复制上下文")).toBe([round.context.text, ...round.context.roundParts.map((part) => `【${part.title}】\n${part.text}`)].join("\n\n"));
    expect(JSON.parse(await copied("复制原始数据"))).toEqual(round.raw);
    expect(await copied("复制概览")).toContain("模型：假档案 · fake-model-1 · 思考深度 mid");
    expect(JSON.parse(await copied("复制工具"))).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "存成文件" }));
    expect(saveBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0];
    expect(name).toBe("调试-巡夜录-第2轮.json");
    expect(blob.type).toBe("application/json");
    expect(JSON.parse(await blob.text())).toEqual(round.raw);
  });

  it("展开 / 收起记着：换一轮，展开着的那几段照旧展开着", async () => {
    await opened();
    await showRound(TOOLS);
    fireEvent.click(toggle("context"));
    fireEvent.click(toggle("overview"));
    await showRound(OLD);
    expect(toggle("context")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("overview")).toHaveAttribute("aria-expanded", "false");
  });

  it("这条对话正在回答：列表栏说一句「答完会自动刷新」；答完自己再读一遍轮次；「刷新」也再读一遍", async () => {
    let finish: () => void = () => undefined;
    function Live() {
      const [answering, setAnswering] = useState<ReadonlyMap<string, AnsweringThread>>(new Map([[THREAD, { firstMessage: "旧的一轮", roundCount: 5 }]]));
      finish = () => setAnswering(new Map());
      return <Harness answering={answering} />;
    }
    render(<Live />);
    await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(5));
    expect(screen.getByText("这条对话正在回答，答完会自动刷新。")).toBeInTheDocument();
    const reads = () => calls.filter((one) => one.startsWith("/api/agent/debug/rounds")).length;
    expect(reads()).toBe(1);
    rounds[THREAD] = { ...rounds[THREAD], rounds: [...rounds[THREAD].rounds, { ...rounds[THREAD].rounds[4], roundId: "r6", number: 6, userMessage: "第六轮：新答完的" }] };
    act(() => finish());
    await waitFor(() => expect(list().querySelectorAll("[data-debug-round]")).toHaveLength(6));
    expect(reads()).toBe(2);
    expect(screen.queryByText("这条对话正在回答，答完会自动刷新。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(reads()).toBe(3));
  });

  it("这本书还没有协作对话：说一句怎么才会有；读不出来：说读不出来", async () => {
    threads = { ...threads, info: { ...threads.info, threadCount: 0, roundCount: 0, recordedRoundCount: 0 }, threads: [] };
    const view = render(<Harness />);
    expect(await screen.findByText("这本书还没有协作对话。在协作里说一句话，这里就有第一轮。")).toBeInTheDocument();
    view.unmount();
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "boom", detail: "后端出错了" }, 500)));
    render(<Harness />);
    expect(await screen.findByText(/对话列表读不出来：/)).toBeInTheDocument();
  });

  it("这本书还没有协作对话：中间那块写「还没有对话。」，不一直停在「正在读取…」（没有对话时轮次那一格从来不读，不算在读）", async () => {
    threads = { ...threads, info: { ...threads.info, threadCount: 0, roundCount: 0, recordedRoundCount: 0 }, threads: [] };
    render(<Harness />);
    expect(await screen.findByText("这本书还没有协作对话。在协作里说一句话，这里就有第一轮。")).toBeInTheDocument();
    expect(screen.getByText("还没有对话。")).toBeInTheDocument();
    expect(screen.queryByText("正在读取…")).not.toBeInTheDocument();
  });
});

/*
  「标题」那一段（作者 11-18，单子 order-ai-thread-title fe 第 4 条）：这一轮结束以后另问的那一次起标题，单独一段——发了什么、回了什么、用时、用量，出错照实写；没有这一条的
  轮（旧轮、停掉的、出错的……后端回 `titleRequest: null` 或根本没有这一格）不画。
*/
describe("调试页「标题」那一段", () => {
  const asked = (over: Partial<NonNullable<DebugRound["titleRequest"]>> = {}): NonNullable<DebugRound["titleRequest"]> => ({
    outcome: "changed",
    failure: null,
    error: null,
    previousTitle: null,
    newTitle: "雨夜来信",
    instructions: "给这条对话起一个 16 个字以内的标题。",
    prompt: "【现在的标题】\n（还没有标题）\n\n【作者这一轮说的话】\n开头那两段是不是太慢了？\n\n【AI 这一轮的回答】\n收到。",
    response: '{"keep": false, "title": "雨夜来信"}',
    usage: { profileName: "桩", model: "model-a", reasoningEffort: "medium", inputTokens: 120, outputTokens: 9, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 1234 },
    at: "2026-11-18T10:00:00+00:00",
    ...over,
  });

  it("换了标题的一轮：「这一轮」后面一段「标题」——结果、原来的 / 现在的标题、模型、用量、耗时，发出去的两段和模型回的原文；「复制」是同一份字", async () => {
    detail[TOOLS] = { ...detail[TOOLS], titleRequest: asked() };
    await opened();
    await showRound(TOOLS);
    const titles = [...document.querySelectorAll("[data-debug-section] h2 button")].map((one) => one.querySelector("span:nth-child(2)")?.textContent);
    expect(titles).toEqual(["概览", "系统提示词", "工具", "上下文", "历史", "这一轮", "标题", "原始数据"]);
    expect(section("title").querySelector("[data-debug-size]")).toHaveTextContent("已更换 · 1.2 s");
    fireEvent.click(toggle("title"));
    const value = (key: string) => section("title").querySelector(`[data-debug-title-row="${key}"]`)?.textContent;
    expect(value("outcome")).toBe("已更换");
    expect(value("previous")).toBe("（没有标题）");
    expect(value("new")).toBe("雨夜来信");
    expect(value("model")).toBe("桩 · model-a · 思考深度 mid");
    expect(value("io")).toBe("120 token / 9 token");
    expect(value("cache")).toBe("未知 / 未知");
    expect(value("elapsed")).toBe("1.2 s");
    expect(value("error")).toBeUndefined();
    expect(within(section("title")).getByText("这一次的用量单独记，不算进上面概览里的用量。")).toBeInTheDocument();
    const blocks = [...section("title").querySelectorAll("[data-debug-block-title]")].map((one) => one.textContent);
    expect(blocks).toEqual(["发给模型的说明", "发给模型的内容", "模型返回的原文"]);
    expect(section("title").textContent).toContain('{"keep": false, "title": "雨夜来信"}');
    fireEvent.click(within(section("title")).getByRole("button", { name: "复制标题" }));
    await waitFor(() => expect(copyText).toHaveBeenCalled());
    const copied = String(vi.mocked(copyText).mock.calls.at(-1)?.[0]);
    expect(copied).toContain("结果：已更换");
    expect(copied).toContain("【发给模型的说明】\n给这条对话起一个 16 个字以内的标题。");
    expect(copied).toContain("【模型返回的原文】\n{\"keep\": false");
  });

  it("没成的一轮：结果写为什么（返回格式不对 / 超时），错误照实写一行；超时没有原文就说没有返回", async () => {
    detail[TOOLS] = {
      ...detail[TOOLS],
      titleRequest: asked({ outcome: "failed", failure: "bad_format", error: "没按格式回：标题：雨夜来信", newTitle: null, response: "标题：雨夜来信", usage: { ...asked().usage, reasoningEffort: null } }),
    };
    detail[AFTER] = { ...detail[AFTER], titleRequest: asked({ outcome: "failed", failure: "timeout", error: "20 秒内没有回", newTitle: null, response: null, usage: { ...asked().usage, elapsedMs: 20000 } }) };
    await opened();
    await showRound(TOOLS);
    expect(section("title").querySelector("[data-debug-size]")).toHaveTextContent("失败：返回格式不对");
    fireEvent.click(toggle("title"));
    expect(section("title").querySelector('[data-debug-title-row="error"]')).toHaveTextContent("没按格式回：标题：雨夜来信");
    // 思考深度是真发出去的那一档（be 521cf6e）：服务商不认、去掉重发的是 null，写「不发」。
    expect(section("title").querySelector('[data-debug-title-row="model"]')).toHaveTextContent("桩 · model-a · 思考深度 不发");
    await showRound(AFTER);
    expect(section("title").querySelector("[data-debug-size]")).toHaveTextContent("失败：超时 · 20 s");
    expect(within(section("title")).getByText("模型没有返回（超时或出错）。")).toBeInTheDocument();
  });

  it("没有这一条的轮（旧轮、后端没有这一格、回 null）：不画「标题」那一段", async () => {
    detail[AFTER] = { ...detail[AFTER], titleRequest: null };
    await opened();
    expect(document.querySelector('[data-debug-section="title"]')).toBeNull();
    await showRound(TOOLS);
    expect(document.querySelector('[data-debug-section="title"]')).toBeNull();
    await showRound(OLD);
    expect(document.querySelector('[data-debug-section="title"]')).toBeNull();
  });
});

describe("侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.10 节）", () => {
  const renderStrip = (list: StripList | null) => <ListStripView list={list} />;
  function InColumn({ collapsed }: { collapsed: boolean }) {
    return (
      <AnsweringThreads.Provider value={new Map()}>
        <PageMemoryProvider>
          <ListColumn head={<div />} collapsed={collapsed} renderStrip={renderStrip}>
            <DebugPage />
          </ListColumn>
        </PageMemoryProvider>
      </AnsweringThreads.Provider>
    );
  }
  const strip = () => document.querySelector<HTMLElement>("[data-list-strip]");
  const chips = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
  const keys = () => chips().map((one) => one.dataset.stripItem);
  const current = () => chips().filter((one) => one.getAttribute("aria-current") === "true").map((one) => one.dataset.stripItem);
  const expandedRows = () => [...list().querySelectorAll<HTMLElement>("[data-debug-round]")].map((one) => one.dataset.debugRound);

  it("读回来之前竖条里一条都没有；读回来以后：下拉框选着的那一条对话每一轮一条（调试图标、字是轮号），悬停「第 N 轮 · 时间 · 那句话」；当前是选着的那一轮；点了同点那一行", async () => {
    const view = render(<InColumn collapsed />);
    expect(strip()).not.toBeNull();
    expect(chips()).toHaveLength(0);
    await waitFor(() => expect(chips()).toHaveLength(5));
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：调试");
    expect(strip()!.querySelectorAll("[data-strip-break]")).toHaveLength(0);
    view.rerender(<InColumn collapsed={false} />);
    await waitFor(() => expect(expandedRows()).toHaveLength(5));
    const order = expandedRows();
    const picked = list().querySelector<HTMLElement>('[data-debug-round][aria-current="true"]')!.dataset.debugRound;
    const numbers = [...list().querySelectorAll<HTMLElement>("[data-debug-round]")].map((one) => /第 (\d+) 轮/.exec(one.textContent ?? "")?.[1]);
    view.rerender(<InColumn collapsed />);
    expect(keys()).toEqual(order);
    expect(chips().map((one) => one.lastElementChild?.textContent)).toEqual(numbers);
    expect(chips().every((one) => one.querySelector('svg[data-icon="rail-debug"]') !== null)).toBe(true);
    expect(chips()[0].title).toMatch(/^第 1 轮 · \d\d-\d\d \d\d:\d\d · /);
    // 作者那一句截到 30 个字（同那一行的截法）。
    expect(chips().find((one) => one.dataset.stripItem === TOOLS)!.title).toMatch(/ · 我的 key 是 〔密钥已隐去.*…$/);
    expect(chips().find((one) => one.dataset.stripItem === LONG_3)!.title).toMatch(/…$/);
    expect(current()).toEqual([picked]);

    fireEvent.click(chips().find((one) => one.dataset.stripItem === TOOLS)!);
    expect(current()).toEqual([TOOLS]);
    await waitFor(() => expect(shownRound()).toBe(TOOLS));
    view.rerender(<InColumn collapsed={false} />);
    expect(row(TOOLS)).toHaveAttribute("aria-current", "true");
  });

  it("一条对话都没有：竖条里一条都没有（工作台上只剩「展开侧栏」那一颗；这里没挂标签页那一层，那一颗不画）", async () => {
    threads = { ...threads, threads: [] };
    render(<InColumn collapsed />);
    await waitFor(() => expect(calls).toContain("/api/agent/debug/threads"));
    await act(async () => {});
    expect(strip()).not.toBeNull();
    expect(chips()).toHaveLength(0);
  });
});
