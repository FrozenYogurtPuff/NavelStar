import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchThreadLength, fetchThreadSummary, startCompress, undoCompress, type ActiveSummary } from "../api/compaction";
import {
  COMPACTING_NOTE,
  COMPRESSING_LABEL,
  CompactedDivider,
  CompressButton,
  LONG_THREAD_HINT,
  LongThreadNotes,
  TIGHT_WINDOW_SETTINGS_LABEL,
  TOO_LONG_WAITING,
  TooLongNote,
  autoResentLine,
  compactedLabel,
  compressNotDoneLine,
  summaryReplacesLine,
  tightWindowLine,
} from "./CompactionBits";
import { collapseResent, type Round } from "./rounds";
import {
  compressThread,
  refreshAfterRound,
  refreshThreadLength,
  resetCompactionStore,
  shouldHintCompaction,
  undoThreadCompress,
  waitForAttemptSince,
} from "./compactionStore";

/**
 * 长对话第二步（EXP-BATCH13 单 33 ④ 提示、⑤ 压缩；合同 `contracts/long-chat-2.json`）前端那一层：读长度 / 开压 / 撤回 / 看摘要那四条路认回包形状；
 * 每条对话一份的状态（在压就每秒读到它停、过了自动线跟一小会儿、太长失败等这一次压完）；提示条、分隔线、摘要、太长失败那两颗按钮的字和灰不灰。
 * 真后端那一侧（过提示线、点压缩、自动压、太长重发）在 e2e `long-chat-compress.spec.ts`。
 */

const THREAD = "t-long";
const AT = "2026-11-11T08:00:00+00:00";

type Attempt = { outcome: string; reason: string; detail: string | null; at: string };
type Active = ActiveSummary;
type Tight = { limit: number; fixed: number; limitSource: string };

/**
 * `…/length` 的回包（合同 long-chat-2.json；COMPACTFIX 那几格 be 8796875，`length.compactionFix`）：`tokens` 只量能压的那几轮，整份请求在 `requestTokens`。
 * `suggestCompress` 缺省照后端的判法算（过提示线、有能压的轮次、窗口够用），一条一条也能直接给。
 */
function lengthBody(
  over: {
    tokens?: number;
    running?: boolean;
    active?: Active | null;
    last?: Attempt | null;
    compressibleRounds?: number;
    suggestCompress?: boolean;
    tightWindow?: Tight | null;
  } = {},
) {
  const tokens = over.tokens ?? 5000;
  const prompt = 10000;
  const compressibleRounds = over.compressibleRounds ?? 3;
  const tightWindow = over.tightWindow ?? null;
  return {
    tokens,
    source: "estimated",
    estimatedTokens: tokens,
    calibration: 1,
    roundTokens: [2000, 3000],
    requestTokens: tokens + 40000,
    fixedTokens: 40000,
    historySpace: 88000,
    limit: 128000,
    limitSource: "default",
    lines: { prompt, auto: 20000, control: 4000 },
    compressibleRounds,
    suggestCompress: over.suggestCompress ?? (tokens >= prompt && compressibleRounds > 0 && tightWindow === null),
    tightWindow,
    compaction: { running: over.running ?? false, active: over.active ?? null, last: over.last ?? null },
  };
}

const ACTIVE: Active = {
  summaryId: "s1",
  firstRound: 1,
  lastRound: 40,
  lastRoundId: "r40",
  reason: "manual",
  createdAt: AT,
  model: "model-a",
  inputTokens: 9000,
  outputTokens: 600,
  cacheReadTokens: 8000,
};

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

type Sent = { method: string; path: string };

/** 一个按路由回话的假后端：`length` 每读一次取下一份（取到最后一份就一直是它）。 */
function backend(script: { lengths?: unknown[]; compress?: Response; undo?: Response; summary?: Response }) {
  const sent: Sent[] = [];
  const lengths = [...(script.lengths ?? [lengthBody()])];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://test.local");
      const method = (init?.method ?? "GET").toUpperCase();
      const path = url.pathname.replace(/^\/api(?=\/)/, "");
      sent.push({ method, path });
      if (method === "GET" && path === `/agent/threads/${THREAD}/length`) {
        const body = lengths.length > 1 ? lengths.shift() : lengths[0];
        return body instanceof Response ? body : json(body);
      }
      if (method === "POST" && path === `/agent/threads/${THREAD}/compress`) return script.compress ?? json({ status: "started" });
      if (method === "POST" && path === `/agent/threads/${THREAD}/compress/undo`) return script.undo ?? json({ undone: true });
      if (method === "GET" && path === `/agent/threads/${THREAD}/summary`) {
        return script.summary ?? json({ ...ACTIVE, programBlock: "第 1 轮 作者：雨夜那一场再紧一点", aiBlock: "作者要求：对白里不用感叹号（第 3 轮）。", text: "…" });
      }
      return json({ detail: "没有" }, 404);
    }),
  );
  return sent;
}

beforeEach(() => {
  resetCompactionStore();
});

afterEach(() => {
  resetCompactionStore();
  vi.useRealTimers();
});

describe("四条路认回包形状（合同 long-chat-2.json）", () => {
  it("长度：三条线、压缩状态、COMPACTFIX 那几格都在才认；少一格是「响应形状不对」", async () => {
    backend({ lengths: [lengthBody({ active: ACTIVE, last: { outcome: "replaced", reason: "manual", detail: null, at: AT } })] });
    const read = await fetchThreadLength(THREAD);
    expect(read.ok && read.value.compaction.active?.lastRound).toBe(40);
    backend({ lengths: [{ ...lengthBody(), lines: { prompt: 1 } }] });
    const bad = await fetchThreadLength(THREAD);
    expect(bad.ok ? null : bad.failure.kind).toBe("invalid_response");
    // be 8796875 之前的回包（没有 requestTokens / suggestCompress / tightWindow 那几格）：认不出，不拿缺省值补。
    for (const missing of ["requestTokens", "fixedTokens", "historySpace", "compressibleRounds", "suggestCompress", "tightWindow"]) {
      const body: Record<string, unknown> = { ...lengthBody() };
      delete body[missing];
      backend({ lengths: [body] });
      const old = await fetchThreadLength(THREAD);
      expect(old.ok ? missing : old.failure.kind).toBe("invalid_response");
    }
    backend({ lengths: [lengthBody({ tightWindow: { limit: 36000, fixed: 38000, limitSource: "learned" } })] });
    const tight = await fetchThreadLength(THREAD);
    expect(tight.ok && tight.value.tightWindow?.limitSource).toBe("learned");
  });

  it("开压 started / running 都算发出去了；正在回答 409 round_running 交回后端那一句", async () => {
    backend({ compress: json({ status: "running" }) });
    expect(await startCompress(THREAD)).toEqual({ ok: true });
    backend({ compress: json({ error: "round_running", detail: "这条对话还在回答，答完再压。" }, 409) });
    expect(await startCompress(THREAD)).toEqual({ ok: false, failure: { kind: "round_running", detail: "这条对话还在回答，答完再压。" } });
  });

  it("撤回：undone 才算；现在没有压缩 409 not_compressed", async () => {
    backend({});
    expect(await undoCompress(THREAD)).toEqual({ ok: true });
    backend({ undo: json({ error: "not_compressed", detail: "现在没有压缩。" }, 409) });
    expect(await undoCompress(THREAD)).toEqual({ ok: false, failure: { kind: "not_compressed", detail: "现在没有压缩。" } });
  });

  it("摘要：两块都在才认", async () => {
    backend({});
    const read = await fetchThreadSummary(THREAD);
    expect(read.ok && read.value.programBlock).toBe("第 1 轮 作者：雨夜那一场再紧一点");
    backend({ summary: json(ACTIVE) });
    const bad = await fetchThreadSummary(THREAD);
    expect(bad.ok).toBe(false);
  });
});

describe("每条对话一份的状态（compactionStore）", () => {
  // ~~刚压完再读一次~~（fc5e839 那一条）：修在后端源头（be LENFIX 7d43ff4，`thread_length` 读的长度和压缩状态是同一刻的），前端不留补丁。
  it("后端在压就每秒再读一次，停了就不再读", async () => {
    vi.useFakeTimers();
    const sent = backend({ lengths: [lengthBody({ running: true }), lengthBody({ running: true }), lengthBody({ running: false, active: ACTIVE })] });
    await refreshThreadLength(THREAD);
    const reads = () => sent.filter((one) => one.path.endsWith("/length")).length;
    expect(reads()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(reads()).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(reads()).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(reads()).toBe(3);
  });

  it("一轮说完过了自动线：后端还没开压就隔一秒再读，看见在压为止；不过自动线只读一次", async () => {
    vi.useFakeTimers();
    const over = lengthBody({ tokens: 25000 });
    const sent = backend({ lengths: [over, over, lengthBody({ tokens: 25000, running: true })] });
    const following = refreshAfterRound(THREAD, () => true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await following;
    expect(sent.filter((one) => one.path.endsWith("/length")).length).toBeGreaterThanOrEqual(3);

    resetCompactionStore();
    const quiet = backend({ lengths: [lengthBody({ tokens: 5000 })] });
    await refreshAfterRound(THREAD, () => true);
    expect(quiet.filter((one) => one.path.endsWith("/length"))).toHaveLength(1);
  });

  it("太长失败等的是「这一句发出去之后」的那一次结果：先读到的旧结果不算，等到新的那一次", async () => {
    vi.useFakeTimers();
    const old: Attempt = { outcome: "replaced", reason: "auto", detail: null, at: "2026-11-11T07:00:00+00:00" };
    const fresh: Attempt = { outcome: "replaced", reason: "too_long", detail: null, at: "2026-11-11T08:00:05+00:00" };
    backend({ lengths: [lengthBody({ last: old }), lengthBody({ running: true, last: old }), lengthBody({ last: fresh })] });
    let got: Attempt | null | undefined;
    void waitForAttemptSince(THREAD, "2026-11-11T08:00:00+00:00", () => true).then((attempt) => {
      got = attempt;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(got?.reason).toBe("too_long");
  });

  it("后端一直没开压（不在压、也没有新结果）：等满一小会儿就不等了", async () => {
    vi.useFakeTimers();
    backend({ lengths: [lengthBody()] });
    let got: unknown = "还在等";
    void waitForAttemptSince(THREAD, AT, () => true, 2000).then((attempt) => {
      got = attempt;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(got).toBeNull();
  });

  it("点「压缩」：发 POST 再读；没发出去记下「压缩失败：{原因}」；撤回同理", async () => {
    const sent = backend({ compress: json({ error: "round_running", detail: "这条对话还在回答，答完再压。" }, 409), undo: json({ error: "not_compressed", detail: "现在没有压缩。" }, 409) });
    render(<LongThreadNotes threadId={THREAD} answering={false} newThread={undefined} />);
    await act(async () => {
      await compressThread(THREAD);
    });
    expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([`POST /agent/threads/${THREAD}/compress`, `GET /agent/threads/${THREAD}/length`]);
    expect(screen.getByText("压缩失败：这条对话还在回答，答完再压。")).toBeInTheDocument();
    await act(async () => {
      await undoThreadCompress(THREAD);
    });
    expect(screen.getByText("撤回压缩失败：现在没有压缩。")).toBeInTheDocument();
  });
});

describe("对话底下那一块（LongThreadNotes）", () => {
  const newThread = { blocked: false, onNew: vi.fn() };

  it("没过提示线：什么都不画", async () => {
    backend({ lengths: [lengthBody({ tokens: 9999 })] });
    const { container } = render(<LongThreadNotes threadId={THREAD} answering={false} newThread={newThread} />);
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("过了提示线：作者那句话 +「压缩」「＋ 新对话」两颗按钮；点「＋ 新对话」走同抬头那一颗", async () => {
    backend({ lengths: [lengthBody({ tokens: 10000 })] });
    render(<LongThreadNotes threadId={THREAD} answering={false} newThread={newThread} />);
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
    const hint = document.querySelector("[data-long-thread-hint]") as HTMLElement;
    expect(hint.textContent).toBe(`${LONG_THREAD_HINT}压缩或＋ 新对话`);
    expect(within(hint).getByRole("button", { name: "压缩" })).toBeEnabled();
    fireEvent.click(within(hint).getByRole("button", { name: "＋ 新对话" }));
    expect(newThread.onNew).toHaveBeenCalledTimes(1);
  });

  it("正在回答：「压缩」灰着（「＋ 新对话」照上层给的 blocked）", async () => {
    backend({ lengths: [lengthBody({ tokens: 12000 })] });
    render(<LongThreadNotes threadId={THREAD} answering newThread={{ blocked: true, onNew: vi.fn() }} />);
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
    const hint = document.querySelector("[data-long-thread-hint]") as HTMLElement;
    expect(within(hint).getByRole("button", { name: "压缩" })).toBeDisabled();
    expect(within(hint).getByRole("button", { name: "＋ 新对话" })).toBeDisabled();
  });

  it("正在压：「压缩」写「正在压缩…」灰着，底下一句「正在压缩前面的轮次…」", async () => {
    vi.useFakeTimers();
    backend({ lengths: [lengthBody({ tokens: 12000, running: true })] });
    render(<LongThreadNotes threadId={THREAD} answering={false} newThread={newThread} />);
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
    const hint = document.querySelector("[data-long-thread-hint]") as HTMLElement;
    expect(within(hint).getByRole("button", { name: COMPRESSING_LABEL })).toBeDisabled();
    expect(screen.getByText(COMPACTING_NOTE)).toBeInTheDocument();
  });

  it("点过「压缩」、这一次没换上：说后端那一句（「压缩未完成：…」）；没点过、也没过提示线的旧结果不说", async () => {
    // detail 照后端返修 a 之后的说法（`compaction.py`，前缀只前端这一个）。
    const notShorter: Attempt = { outcome: "not_shorter", reason: "manual", detail: "摘要没有明显缩短，已保留原对话。", at: new Date(Date.now() + 1000).toISOString() };
    backend({ lengths: [lengthBody({ last: notShorter })] });
    const { container } = render(<LongThreadNotes threadId={THREAD} answering={false} newThread={newThread} />);
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
    expect(container).toBeEmptyDOMElement();
    await act(async () => {
      await compressThread(THREAD);
    });
    expect(screen.getByText("压缩未完成：摘要没有明显缩短，已保留原对话。")).toBeInTheDocument();
  });
});

describe("压缩只按能压的那几轮判断（单子 order-compaction-fix）：提示照后端的 suggestCompress", () => {
  const newThread = { blocked: false, onNew: vi.fn() };
  const notes = (onOpen?: () => void) => render(<LongThreadNotes threadId={THREAD} answering={false} newThread={newThread} onOpenContextSettings={onOpen} />);
  const read = async () => {
    await act(async () => {
      await refreshThreadLength(THREAD);
    });
  };
  const LEARNED: Tight = { limit: 36000, fixed: 38412, limitSource: "learned" };

  it("过了提示线、但没有能压的轮次（后端 suggestCompress false）：不提示", async () => {
    backend({ lengths: [lengthBody({ tokens: 12000, compressibleRounds: 0 })] });
    const { container } = notes();
    await read();
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(LONG_THREAD_HINT)).toBeNull();
  });

  it("后端说该提示（suggestCompress true）：提示（作者那句话 +「压缩」「＋ 新对话」）", async () => {
    backend({ lengths: [lengthBody({ tokens: 12000, compressibleRounds: 2 })] });
    notes();
    await read();
    expect(document.querySelector("[data-long-thread-hint]")?.textContent).toBe(`${LONG_THREAD_HINT}压缩或＋ 新对话`);
    expect(document.querySelector("[data-tight-window]")).toBeNull();
  });

  it("单一来源：只照 suggestCompress，这一侧不自己拼条件（过线、有得压，后端说 false 就不提示；后端说 true 就提示）", async () => {
    backend({ lengths: [lengthBody({ tokens: 12000, compressibleRounds: 5, suggestCompress: false })] });
    const first = notes();
    await read();
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    resetCompactionStore();
    backend({ lengths: [lengthBody({ tokens: 3000, compressibleRounds: 1, suggestCompress: true })] });
    notes();
    await read();
    expect(document.querySelector("[data-long-thread-hint]")).not.toBeNull();
    const of = (body: ReturnType<typeof lengthBody>) => body as unknown as Parameters<typeof shouldHintCompaction>[0];
    expect(shouldHintCompaction(null)).toBe(false);
    expect(shouldHintCompaction(of(lengthBody({ tokens: 12000, compressibleRounds: 0 })))).toBe(false);
  });

  it("窗口太小（tightWindow）：不提示压缩，改说窗口太小那一句 +「前往设置」；请求超长调低的多半句「（请求超长后自动调低）」", async () => {
    const onOpen = vi.fn();
    backend({ lengths: [lengthBody({ tokens: 12000, compressibleRounds: 3, tightWindow: LEARNED })] });
    notes(onOpen);
    await read();
    expect(document.querySelector("[data-long-thread-hint]")).toBeNull();
    const tight = document.querySelector("[data-tight-window]") as HTMLElement;
    expect(tight).toHaveAttribute("data-tight-window", "learned");
    expect(tight.textContent).toBe(
      `这个模型的上下文窗口为 36k（请求超长后自动调低），每次请求固定要带约 38k 的说明，留给对话的空间很少。${TIGHT_WINDOW_SETTINGS_LABEL}`,
    );
    fireEvent.click(within(tight).getByRole("button", { name: "前往设置" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("窗口太小那一句：窗口是自定义 / 默认的，不带括号那半句；没过提示线也说（新对话也可能撞上）", async () => {
    expect(tightWindowLine({ limit: 32000, fixed: 37600, limitSource: "setting" })).toBe(
      "这个模型的上下文窗口为 32k，每次请求固定要带约 38k 的说明，留给对话的空间很少。",
    );
    backend({ lengths: [lengthBody({ tokens: 300, compressibleRounds: 0, tightWindow: { limit: 32000, fixed: 37600, limitSource: "table" } })] });
    notes(vi.fn());
    await read();
    expect(document.querySelector("[data-tight-window]")?.textContent).toContain("这个模型的上下文窗口为 32k，每次请求");
  });

  it("一轮说完过了自动线、但没有能压的轮次 / 窗口太小：后端不压，只读这一次", async () => {
    vi.useFakeTimers();
    const sent = backend({ lengths: [lengthBody({ tokens: 25000, compressibleRounds: 0 })] });
    await refreshAfterRound(THREAD, () => true);
    expect(sent.filter((one) => one.path.endsWith("/length"))).toHaveLength(1);
    resetCompactionStore();
    const tight = backend({ lengths: [lengthBody({ tokens: 25000, compressibleRounds: 2, tightWindow: { limit: 36000, fixed: 38000, limitSource: "learned" } })] });
    await refreshAfterRound(THREAD, () => true);
    expect(tight.filter((one) => one.path.endsWith("/length"))).toHaveLength(1);
  });
});

describe("手动点「压缩」压不了（outcome nothing，单子 order-compaction-fix「补」CONTROL 11-14）", () => {
  const NOTHING = "暂无可压缩的轮次：之前的对话内容还不多。";

  it("就说后端那一句，不带「压缩未完成：」前缀，平常说明的颜色；别的 outcome 照旧带前缀、深色", async () => {
    const nothing: Attempt = { outcome: "nothing", reason: "manual", detail: NOTHING, at: new Date(Date.now() + 1000).toISOString() };
    backend({ lengths: [lengthBody({ compressibleRounds: 0, last: nothing })] });
    render(<LongThreadNotes threadId={THREAD} answering={false} newThread={undefined} />);
    await act(async () => {
      await compressThread(THREAD);
    });
    const line = document.querySelector("[data-long-thread-not-done]") as HTMLElement;
    expect(line).toHaveAttribute("data-long-thread-not-done", "nothing");
    expect(line.textContent).toBe(NOTHING);
    expect(line.textContent).not.toContain("压缩未完成");
    expect(line).toHaveClass("text-(color:--c-a0958a)");
    expect(line).not.toHaveClass("text-(color:--c-8b5716)");

    expect(compressNotDoneLine("nothing", NOTHING)).toBe(NOTHING);
    for (const outcome of ["failed", "mismatch", "not_shorter", "interrupted"]) {
      expect(compressNotDoneLine(outcome, "摘要没有明显缩短，已保留原对话。")).toBe("压缩未完成：摘要没有明显缩短，已保留原对话。");
    }
  });
});

describe("分隔线、摘要（CompactedDivider）", () => {
  it("「第 1–40 轮已压缩 · 查看摘要 · 撤回压缩」，底下一行压那一下的用量（同每轮气泡底下那一行）", () => {
    backend({});
    render(<CompactedDivider threadId={THREAD} active={ACTIVE} />);
    const line = document.querySelector("[data-compacted-divider]") as HTMLElement;
    expect(line.querySelector("[data-compacted-label]")?.textContent).toBe("第 1–40 轮已压缩");
    expect(line.textContent).toContain("查看摘要");
    expect(line.textContent).toContain("撤回压缩");
    expect(line.querySelector("[data-compacted-usage]")?.textContent).toBe("↑ 9.0k·↓ 600·缓存 读 8.0k");
  });

  it("服务商没报用量：底下那一行不画；只压了一轮写「第 1 轮已压缩」", () => {
    backend({});
    render(<CompactedDivider threadId={THREAD} active={{ ...ACTIVE, lastRound: 1, inputTokens: null, outputTokens: null, cacheReadTokens: null }} />);
    expect(document.querySelector("[data-compacted-usage]")).toBeNull();
    expect(compactedLabel({ firstRound: 1, lastRound: 1 })).toBe("第 1 轮已压缩");
  });

  it("查看摘要：只读的框，程序整理、AI 归纳两块；Esc 关", async () => {
    backend({});
    render(<CompactedDivider threadId={THREAD} active={ACTIVE} />);
    fireEvent.click(screen.getByRole("button", { name: "查看摘要" }));
    const dialog = await screen.findByRole("dialog", { name: "压缩摘要" });
    await waitFor(() => expect(within(dialog).getByText("第 1 轮 作者：雨夜那一场再紧一点")).toBeInTheDocument());
    expect(within(dialog).getByText("程序整理")).toBeInTheDocument();
    expect(within(dialog).getByText("AI 归纳")).toBeInTheDocument();
    expect(within(dialog).getByText("作者要求：对白里不用感叹号（第 3 轮）。")).toBeInTheDocument();
    // 返修 d：标题下一行，轮号同分隔线；只压了一轮写「第 1 轮」。
    expect(dialog.querySelector("[data-summary-replaces]")?.textContent).toBe("以下内容会代替第 1–40 轮发送给 AI");
    expect(summaryReplacesLine({ firstRound: 1, lastRound: 1 })).toBe("以下内容会代替第 1 轮发送给 AI");
    expect(dialog.querySelectorAll("textarea, input, [contenteditable='true']")).toHaveLength(0);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "压缩摘要" })).toBeNull();
  });

  it("撤回压缩：发 POST …/compress/undo，再读一次长度", async () => {
    const sent = backend({});
    render(<CompactedDivider threadId={THREAD} active={ACTIVE} />);
    fireEvent.click(screen.getByRole("button", { name: "撤回压缩" }));
    await waitFor(() =>
      expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([`POST /agent/threads/${THREAD}/compress/undo`, `GET /agent/threads/${THREAD}/length`]),
    );
  });
});

describe("抬头那颗「压缩」、太长失败那两颗", () => {
  it("还没说过话的新对话（threadId null）灰着；点了发 POST …/compress", async () => {
    const sent = backend({});
    const { rerender } = render(<CompressButton threadId={null} answering={false} tone="header" />);
    expect(screen.getByRole("button", { name: "压缩" })).toBeDisabled();
    rerender(<CompressButton threadId={THREAD} answering={false} tone="header" />);
    fireEvent.click(screen.getByRole("button", { name: "压缩" }));
    await waitFor(() => expect(sent[0]).toEqual({ method: "POST", path: `/agent/threads/${THREAD}/compress` }));
  });

  it("太长失败：在压时一句「正在压缩前面的轮次，完成后自动重新发送。」；不重发了给「压缩」「＋ 新对话」", () => {
    backend({});
    const onNew = vi.fn();
    const { rerender } = render(<TooLongNote phase="waiting" threadId={THREAD} answering={false} newThread={{ blocked: false, onNew }} />);
    expect(screen.getByRole("status")).toHaveTextContent(TOO_LONG_WAITING);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<TooLongNote phase="gave_up" threadId={THREAD} answering={false} newThread={{ blocked: false, onNew }} />);
    expect(screen.getByRole("button", { name: "压缩" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "＋ 新对话" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});

describe("太长 → 自动压缩 → 重发成了：失败的那一次收起来（返修 c，`collapseResent`）", () => {
  const shaped = (id: string, question: string, extra: Partial<Round> = {}): Round => ({ id, question, answer: "", running: false, tools: [], ...extra }) as unknown as Round;
  const over = { firstRound: 1, lastRound: 6 };

  it("重发那一轮答完了、没失败：失败那一轮不在轮次里，重发那一轮前面记一行；那一行的字", () => {
    const rounds = [shaped("r1", "前一句"), shaped("bad", "再收紧一点", { failed: true }), shaped("ok", "再收紧一点", { answer: "收到。" })];
    const { rounds: shown, notes } = collapseResent(rounds, new Map([["bad", over]]), false);
    expect(shown.map((one) => one.id)).toEqual(["r1", "ok"]);
    expect([...notes]).toEqual([["ok", over]]);
    expect(autoResentLine(over)).toBe("已自动压缩第 1–6 轮并重新发送");
    expect(autoResentLine({ firstRound: 1, lastRound: 1 })).toBe("已自动压缩第 1 轮并重新发送");
  });

  it("重发那一轮还在跑、又失败了（failed，或最后一轮那一句失败还挂着）、还没发出去：照旧摆着，没有那一行", () => {
    const resent = new Map([["bad", over]]);
    const failedRound = shaped("bad", "再收紧一点", { failed: true });
    for (const [rounds, lastFailed] of [
      [[failedRound, shaped("ok", "再收紧一点", { running: true })], false],
      [[failedRound, shaped("ok", "再收紧一点", { failed: true })], false],
      [[failedRound, shaped("ok", "再收紧一点")], true],
      [[failedRound], false],
      [[failedRound, shaped("other", "别的话")], false],
    ] as const) {
      const out = collapseResent(rounds, resent, lastFailed);
      expect(out.rounds).toBe(rounds);
      expect(out.notes.size).toBe(0);
    }
  });

  it("没有要收的：交回原来那一个数组（RoundList 照它 memo）", () => {
    const rounds = [shaped("r1", "一")];
    expect(collapseResent(rounds, new Map(), false).rounds).toBe(rounds);
  });
});
