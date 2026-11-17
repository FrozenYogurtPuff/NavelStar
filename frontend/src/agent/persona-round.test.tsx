import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CollabRound, replyCopyText, type RoundLookups } from "./CollabRound";
import {
  PERSONA_EVENT,
  PERSONA_FAILED_NOTE,
  PERSONA_PENDING,
  PERSONA_QUOTE_NOTE,
  VIEW_TITLE,
  parseStoredPersona,
  scanPersona,
  type RoundPersona,
} from "./persona";
import { buildRounds, type Round, type RoundMessage, type RoundSegment, type ToolTrace } from "./rounds";

/**
 * 协作栏里一轮的人设回复（单子 order-fe-persona「协作栏里」，合同 `contracts/persona.json`）：抬头「人设：{名称}」、「回复」那一栏是改写后的字、
 * 「设定 / 原始」来回切（作者 11-12 加、11-13 改名，单子 order-persona-3 / 3b；~~「查看原回复」文字按钮~~、~~「原 / 设」~~）、进行中「正在生成回复…」、
 * 退回原回复的两种各一句、用量那一行多一份「人设回复」；**没用人设的轮 DOM 和现在一模一样**。
 *
 * 按钮上的字 = 现在显示的那一版（单子 order-persona-3b）：显示人设回复时「设定」、显示原始回复时「原始」；名字（提示文字）说点了会怎样。
 * 下面按字面断言，不读 `VIEW_GLYPH`（刀：两格对调要红在这里）。
 */
const SHOWING_PERSONA = "正在显示人设回复，点击切换为原始回复";
const SHOWING_ORIGINAL = "正在显示原始回复，点击切换为人设回复";
/** 此刻那一颗按钮上的字；没有那一颗是 `null`。 */
const viewGlyph = () => document.querySelector("[data-persona-view]")?.textContent ?? null;

const LOOKUPS: RoundLookups = {
  lookupChapterName: () => null,
  lookupTimePointTitle: () => null,
  lookupCardLabel: () => null,
  lookupBeatTitle: () => null,
  lookupPlanNodeDescendantCount: () => null,
};

const PROPOSAL: ToolTrace = {
  id: "t-prop",
  name: "propose_text_change",
  args: JSON.stringify({ chapter_id: "c3", anchored_text: "雨停了", new_text: "雨没有停", rationale: "上一段刚说雨大" }),
  result: '{"found":true}',
  proposedItemId: "item-9",
  proposedKind: null,
  proposedItem: null,
  missed: false,
};

const text = (value: string): RoundSegment => ({ kind: "text", text: value });
const call = (trace: ToolTrace): RoundSegment => ({ kind: "tool", tool: trace });
const ORIGINAL = "这一章和前面对得上。第三段「雨停了」和上一段冲突，我提了一处改动。";
const REWRITE = "且看——这一章大体对得上。第三段「雨停了」和上一段冲突，改了一处，罢了。";
const USAGE = { profileName: "主力", model: "deepseek-chat", inputTokens: 1200, outputTokens: 80, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 2300 };

function makeRound(overrides: Partial<Round> = {}): Round {
  const segments = [text(ORIGINAL), call(PROPOSAL)];
  return {
    id: "r1",
    question: "这一章和前面对得上吗？",
    contextText: "",
    segments,
    tools: [PROPOSAL],
    answer: ORIGINAL,
    answerUnavailable: false,
    running: false,
    createdAt: null,
    focus: null,
    source: "stored",
    ...overrides,
  };
}

const CARD = (itemId: string) => <div data-test-card={itemId}>提议卡</div>;
const renderRound = (round: Round) => render(<CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />);
const persona = (status: RoundPersona["status"], textValue = REWRITE, extra: Partial<RoundPersona> = {}): RoundPersona => ({
  name: "沈砚",
  status,
  writing: true,
  showOriginalFirst: true,
  text: textValue,
  original: ORIGINAL,
  message: null,
  usage: null,
  ...extra,
});
const reply = () => document.querySelector<HTMLElement>("[data-persona-reply]");

describe("一轮的人设回复：画法", () => {
  it("没用人设：抬头没有「人设：」、回复是原回复、没有切换按钮——DOM 和不带这一格时一模一样", () => {
    const { container: withNull } = renderRound(makeRound({ persona: null }));
    // `useId` 的 id 跨两次渲染会递增（「:r3:」「:r7:」），比之前抹平。
    const plain = (html: string) => html.replace(/:r[0-9a-z]+:/g, ":id:");
    const htmlNull = plain(withNull.innerHTML);
    expect(withNull.querySelector("[data-round-persona]")).toBeNull();
    expect(withNull.querySelector("[data-persona-view]")).toBeNull();
    expect(withNull).toHaveTextContent(ORIGINAL);
    const { container: without } = renderRound(makeRound());
    expect(plain(without.innerHTML)).toBe(htmlNull);
  });

  it("改写成了：抬头「人设：沈砚」，回复是改写后的字、原回复的字不画，提议卡照旧在；「设定 / 原始」来回切（原始那一版次一级颜色）；复制的是画出来的那一份", () => {
    const round = makeRound({ persona: persona("ok") });
    renderRound(round);
    expect(document.querySelector("[data-round-persona]")).toHaveTextContent("人设：沈砚");
    expect(reply()).toHaveTextContent(REWRITE);
    expect(document.body).not.toHaveTextContent(ORIGINAL);
    expect(document.querySelector('[data-test-card="item-9"]')).not.toBeNull();
    expect(replyCopyText(round)).toBe(REWRITE);
    // 气泡右下角那一颗：显示的是人设回复，按钮写「设定」；名字说点了切到原始回复。
    expect(VIEW_TITLE).toEqual({ persona: SHOWING_PERSONA, original: SHOWING_ORIGINAL });
    expect(screen.getByRole("button", { name: SHOWING_PERSONA })).toHaveTextContent(/^设定$/);
    expect(screen.getByRole("button", { name: SHOWING_PERSONA })).toHaveAttribute("title", SHOWING_PERSONA);
    fireEvent.click(screen.getByRole("button", { name: SHOWING_PERSONA }));
    expect(reply()).toBeNull();
    expect(document.body).toHaveTextContent(ORIGINAL);
    expect(document.querySelector('[data-reply-text="original"]')).toHaveClass("text-(color:--c-8b8177)");
    expect(document.querySelector('[data-test-card="item-9"]')).not.toBeNull();
    expect(replyCopyText(round, true)).toBe(ORIGINAL);
    // 显示的是原始回复：按钮变「原始」，名字说点了切回人设回复。
    expect(screen.getByRole("button", { name: SHOWING_ORIGINAL })).toHaveTextContent(/^原始$/);
    expect(screen.getByRole("button", { name: SHOWING_ORIGINAL })).toHaveAttribute("title", SHOWING_ORIGINAL);
    fireEvent.click(screen.getByRole("button", { name: SHOWING_ORIGINAL }));
    expect(reply()).toHaveTextContent(REWRITE);
    expect(viewGlyph()).toBe("设定");
  });

  it("旧后端（开着人设不推原回复）：segments 里没有原回复的字，切到原文画后端给的 originalText，卡照旧在", () => {
    const round = makeRound({ source: "live", segments: [call(PROPOSAL)], answer: "", persona: persona("ok") });
    renderRound(round);
    expect(reply()).toHaveTextContent(REWRITE);
    expect(document.querySelector("[data-reply-silent]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: SHOWING_PERSONA }));
    expect(viewGlyph()).toBe("原始");
    expect(document.querySelector("[data-persona-original]")).toHaveTextContent(ORIGINAL);
    expect(document.querySelector('[data-test-card="item-9"]')).not.toBeNull();
    expect(replyCopyText(round, true)).toBe(ORIGINAL);
  });

  it("改写进行中：还没流出字时「正在生成回复…」，不说「正在读作品…」；流出来多少画多少；那一颗在、写「设定」（可以点一下先看原始回复）", () => {
    const pending = (textValue: string) => makeRound({ running: true, source: "live", segments: [call(PROPOSAL)], answer: "", persona: persona("pending", textValue, { original: "" }) });
    const { rerender } = renderRound(pending(""));
    expect(reply()).toHaveTextContent(PERSONA_PENDING);
    expect(document.body).not.toHaveTextContent("正在读作品…");
    expect(screen.getByRole("button", { name: SHOWING_PERSONA })).toHaveTextContent(/^设定$/);
    rerender(<CollabRound round={pending("且看——")} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />);
    expect(reply()).toHaveTextContent("且看——");
    expect(reply()).not.toHaveTextContent(PERSONA_PENDING);
  });

  it("退回原回复两种：没生成出来 / 改动了引用的原文——画原回复，底下说后端那一句（没带就用同一句），没有切换按钮", () => {
    const { unmount } = renderRound(makeRound({ persona: persona("failed", ORIGINAL, { message: "人设回复生成失败，已显示原回复。" }) }));
    expect(reply()).toBeNull();
    expect(document.body).toHaveTextContent(ORIGINAL);
    expect(document.querySelector("[data-persona-note]")).toHaveTextContent(PERSONA_FAILED_NOTE);
    expect(document.querySelector("[data-persona-view]")).toBeNull();
    // 原回复就是正式答案：正常颜色（CONTROL 补定），不是原文那一版的灰。
    expect(document.querySelector('[data-reply-text="original"]')).toBeNull();
    expect(document.querySelector("[data-round-persona]")).toHaveTextContent("人设：沈砚");
    unmount();
    // 本次会话里的轮次退回：原回复不在 segments 里，画 done 的 text（就是原回复）。
    renderRound(makeRound({ source: "live", segments: [call(PROPOSAL)], answer: "", persona: persona("quote_changed", ORIGINAL, { original: ORIGINAL }) }));
    expect(document.querySelector("[data-persona-original]")).toHaveTextContent(ORIGINAL);
    expect(document.body).not.toHaveTextContent(REWRITE);
    expect(document.querySelector("[data-persona-note]")).toHaveTextContent(PERSONA_QUOTE_NOTE);
  });

  it("改写因为模型用不了没生成（作者 11-12 补：改写可以单独选模型）：小字照后端那一句，不换成前端的", () => {
    // 合同 `contracts/persona.json` 的 `round.statuses.failed`：选的改写模型用不了时「人设回复生成失败：{reason}。已显示原回复。」。
    const said = "人设回复生成失败：人设改写模型所在的档案已删除。已显示原回复。";
    renderRound(makeRound({ persona: persona("failed", ORIGINAL, { message: said }) }));
    expect(document.querySelector("[data-persona-note]")).toHaveTextContent(said);
    expect(document.querySelector("[data-persona-note]")).not.toHaveTextContent(PERSONA_FAILED_NOTE);
  });

  it("改写那一次没发（选的改写模型用不了，be 给 usage: null）：不画「人设回复」那一行，对话那一行照旧一行、不打头「对话」", () => {
    const usage = { requests: 1, inputTokens: 1200, outputTokens: 80, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 200, firstTokenMs: null, tps: null };
    renderRound(makeRound({ usage, persona: persona("failed", ORIGINAL, { message: "人设回复生成失败：人设改写模型所在的档案已删除。已显示原回复。", usage: null }) }));
    expect(document.querySelector("[data-round-persona-usage]")).toBeNull();
    expect(document.querySelectorAll("[data-round-usage]")).toHaveLength(1);
    expect(document.querySelector("[data-usage-who]")).toBeNull();
  });

  it("用量那一行：人设改写那一次单记一份「人设回复 · ↑ · ↓ · 耗时」，对话那一份打头写「对话」；没用人设照旧一行", () => {
    const usage = { requests: 2, inputTokens: 9000, outputTokens: 400, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 8000, firstTokenMs: null, tps: null };
    const { unmount } = renderRound(makeRound({ usage, persona: persona("ok", REWRITE, { usage: USAGE }) }));
    const line = document.querySelector("[data-round-persona-usage]");
    expect(line).toHaveTextContent("人设回复");
    expect(line).toHaveTextContent("↑ 1.2k");
    expect(document.querySelectorAll("[data-round-usage]")).toHaveLength(1);
    expect(document.querySelector('[data-usage-who="chat"]')).toHaveTextContent("对话");
    unmount();
    renderRound(makeRound({ usage }));
    expect(document.querySelector("[data-round-persona-usage]")).toBeNull();
    expect(document.querySelector("[data-usage-who]")).toBeNull();
  });
});

describe("一轮的人设回复：认流里的事件、读回来的那一格", () => {
  it("waiting → writing → delta… → done：done 的 text 换掉 delta 拼的字，原回复、用量从 done 拿", () => {
    expect(scanPersona([])).toBeNull();
    const waiting = { phase: "waiting", personaId: "p1", personaName: "沈砚" };
    expect(scanPersona([waiting])).toEqual({ name: "沈砚", status: "pending", writing: false, showOriginalFirst: true, text: "", original: "", message: null, usage: null });
    // waiting 带开跑那一刻的「未改写完成前显示原文」；writing 一到就算改写开始了。
    expect(scanPersona([{ ...waiting, showOriginalWhileRewriting: false }])).toMatchObject({ writing: false, showOriginalFirst: false });
    expect(scanPersona([{ ...waiting, showOriginalWhileRewriting: false }, { phase: "writing" }])).toMatchObject({ writing: true, showOriginalFirst: false });
    const streaming = scanPersona([waiting, { phase: "writing" }, { phase: "delta", delta: "且看" }, { phase: "delta", delta: "——" }]);
    expect(streaming).toMatchObject({ status: "pending", text: "且看——" });
    const done = scanPersona([waiting, { phase: "writing" }, { phase: "delta", delta: "且看" }, { phase: "done", personaId: "p1", name: "沈砚", status: "ok", text: REWRITE, originalText: ORIGINAL, message: null, usage: USAGE }]);
    expect(done).toEqual({ name: "沈砚", status: "ok", writing: true, showOriginalFirst: true, text: REWRITE, original: ORIGINAL, message: null, usage: USAGE });
  });

  it("done skipped（没有回复文字、主请求出错）：当没用人设", () => {
    expect(scanPersona([{ phase: "waiting", personaName: "沈砚" }, { phase: "done", status: "skipped", text: "", originalText: "", message: null, usage: null }])).toBeNull();
  });

  it("读回来的一轮那一格 persona：null、状态认不出都当没用", () => {
    expect(parseStoredPersona(null)).toBeNull();
    expect(parseStoredPersona({ name: "沈砚", status: "weird", text: "x" })).toBeNull();
    expect(parseStoredPersona({ personaId: "p1", name: "沈砚", status: "quote_changed", text: ORIGINAL, originalText: ORIGINAL, message: PERSONA_QUOTE_NOTE, usage: USAGE })).toEqual({
      name: "沈砚",
      status: "quote_changed",
      writing: true,
      showOriginalFirst: true,
      text: ORIGINAL,
      original: ORIGINAL,
      message: PERSONA_QUOTE_NOTE,
      usage: USAGE,
    });
  });

  it("buildRounds：流里那几块 navelstar.persona 拼进这一轮的 persona；没有那几块的轮是 null", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "这一章和前面对得上吗？" }] },
      {
        role: "assistant",
        content: [
          { type: "data", name: PERSONA_EVENT, data: { phase: "waiting", personaId: "p1", personaName: "沈砚" } },
          { type: "data", name: PERSONA_EVENT, data: { phase: "writing" } },
          { type: "data", name: PERSONA_EVENT, data: { phase: "delta", delta: "且看" } },
          { type: "data", name: PERSONA_EVENT, data: { phase: "done", name: "沈砚", status: "ok", text: REWRITE, originalText: ORIGINAL, message: null, usage: null } },
        ],
      },
      { role: "user", content: [{ type: "text", text: "下一句" }] },
      { role: "assistant", content: [{ type: "text", text: "好的。" }] },
    ] as unknown as RoundMessage[];
    const rounds = buildRounds(messages);
    expect(rounds[0].persona).toMatchObject({ name: "沈砚", status: "ok", text: REWRITE, original: ORIGINAL });
    expect(rounds[1].persona).toBeNull();
  });
});

describe("「设定 / 原始」（作者 11-12 加、11-13 改名，单子 order-persona-3 / 3b）：流式过程、只管这一个气泡；按钮上的字是现在显示的那一版", () => {
  // 主请求还在跑（改写没开始）：原回复照常以 TEXT_MESSAGE 推过来，segments 里流到哪是哪。
  // 不能是作者那句问话里有的字（「这一章和前面对得上吗？」）：否定式会被问话那一行撞上。
  const STREAMED = "原回复流到这里";
  const live = (p: RoundPersona, said = STREAMED) =>
    makeRound({ id: "live-1", running: true, source: "live", segments: [text(said)], answer: said, persona: p });
  const rerenderWith = (rerender: (ui: React.ReactElement) => void, round: Round) =>
    rerender(<CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />);
  const view = () => document.querySelector("[data-persona-view]")?.getAttribute("data-persona-view") ?? null;
  const press = () => fireEvent.click(document.querySelector("[data-persona-view]") as HTMLElement);

  it("勾上（缺省）：主请求期间原始回复流式、次一级颜色、按钮「原始」；改写一开始自动切到人设回复、按钮「设定」、原文消失", () => {
    const { rerender } = renderRound(live(persona("pending", "", { writing: false, showOriginalFirst: true, original: "" })));
    expect(view()).toBe("original");
    expect(document.querySelector('[data-reply-text="original"]')).toHaveTextContent(STREAMED);
    expect(document.querySelector('[data-reply-text="original"]')).toHaveClass("text-(color:--c-8b8177)");
    expect(reply()).toBeNull();
    expect(screen.getByRole("button", { name: SHOWING_ORIGINAL })).toHaveTextContent(/^原始$/);
    rerenderWith(rerender, live(persona("pending", "且看", { writing: true, showOriginalFirst: true, original: "" }), ORIGINAL));
    expect(view()).toBe("persona");
    expect(screen.getByRole("button", { name: SHOWING_PERSONA })).toHaveTextContent(/^设定$/);
    expect(reply()).toHaveTextContent("且看");
    expect(document.body).not.toHaveTextContent(ORIGINAL);
  });

  it("没勾：主请求期间一直是人设那一版「正在生成回复…」、按钮「设定」，不自动进原始回复；点一下看得到正在流的原文、按钮「原始」；再点回「设定」", () => {
    const { rerender } = renderRound(live(persona("pending", "", { writing: false, showOriginalFirst: false, original: "" })));
    expect(view()).toBe("persona");
    expect(viewGlyph()).toBe("设定");
    expect(reply()).toHaveTextContent(PERSONA_PENDING);
    expect(document.body).not.toHaveTextContent(STREAMED);
    rerenderWith(rerender, live(persona("pending", "", { writing: false, showOriginalFirst: false, original: "" }), `${STREAMED}对得上`));
    expect(view()).toBe("persona");
    expect(viewGlyph()).toBe("设定");
    fireEvent.click(screen.getByRole("button", { name: SHOWING_PERSONA }));
    expect(view()).toBe("original");
    expect(viewGlyph()).toBe("原始");
    expect(document.querySelector('[data-reply-text="original"]')).toHaveTextContent(`${STREAMED}对得上`);
    fireEvent.click(screen.getByRole("button", { name: SHOWING_ORIGINAL }));
    expect(view()).toBe("persona");
    expect(viewGlyph()).toBe("设定");
    expect(reply()).toHaveTextContent(PERSONA_PENDING);
  });

  it("作者手动点过的照他点的：勾上时主请求期间点成「设定」，改写开始后也不再自动切；改写期间点成「原始」，改写接着流也留在原始回复", () => {
    const { rerender } = renderRound(live(persona("pending", "", { writing: false, showOriginalFirst: true, original: "" })));
    expect(viewGlyph()).toBe("原始");
    press();
    expect(view()).toBe("persona");
    expect(viewGlyph()).toBe("设定");
    rerenderWith(rerender, live(persona("pending", "且看", { writing: true, showOriginalFirst: true, original: "" }), ORIGINAL));
    expect(view()).toBe("persona");
    press();
    expect(viewGlyph()).toBe("原始");
    rerenderWith(rerender, live(persona("pending", "且看——这一章", { writing: true, showOriginalFirst: true, original: "" }), ORIGINAL));
    expect(view()).toBe("original");
    expect(viewGlyph()).toBe("原始");
    expect(document.querySelector('[data-reply-text="original"]')).toHaveTextContent(ORIGINAL);
  });

  it("两个气泡各切各的：第一个点成「原始」，第二个照旧「设定」；重新挂上（刷新）后都是「设定」", () => {
    const both = () => (
      <div>
        <div data-test-round="a">
          <CollabRound round={makeRound({ id: "a", persona: persona("ok") })} ordinal={1} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />
        </div>
        <div data-test-round="b">
          <CollabRound round={makeRound({ id: "b", persona: persona("ok") })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />
        </div>
      </div>
    );
    const { unmount } = render(both());
    const inRound = (key: string, selector: string) => document.querySelector(`[data-test-round="${key}"] ${selector}`);
    expect(inRound("a", "[data-persona-view]")).toHaveTextContent(/^设定$/);
    fireEvent.click(inRound("a", "[data-persona-view]") as HTMLElement);
    expect(inRound("a", "[data-persona-view]")).toHaveAttribute("data-persona-view", "original");
    expect(inRound("a", "[data-persona-view]")).toHaveTextContent(/^原始$/);
    expect(inRound("b", "[data-persona-view]")).toHaveAttribute("data-persona-view", "persona");
    expect(inRound("b", "[data-persona-view]")).toHaveTextContent(/^设定$/);
    expect(inRound("b", "[data-persona-reply]")).toHaveTextContent(REWRITE);
    unmount();
    render(both());
    expect(inRound("a", "[data-persona-view]")).toHaveTextContent(/^设定$/);
    expect(inRound("b", "[data-persona-view]")).toHaveTextContent(/^设定$/);
  });

  it("按钮和「复制」同高（28px 那一档）、字不换行、宽度跟着字走", () => {
    renderRound(makeRound({ persona: persona("ok") }));
    const button = document.querySelector("[data-persona-view]") as HTMLElement;
    expect(button).toHaveClass("h-7", "whitespace-nowrap", "min-w-7", "shrink-0");
    expect(button).not.toHaveClass("w-7");
    expect(document.querySelector("[data-copy-button]")).toHaveClass("h-7");
  });

  it("字后面跟一颗循环图标（作者 11-13 补）：在同一颗按钮里、排在字后面、不读出来；点图标那一块也能切；两种状态同一颗", () => {
    renderRound(makeRound({ persona: persona("ok") }));
    const button = () => document.querySelector("[data-persona-view]") as HTMLElement;
    const icon = () => button().querySelector('svg[data-icon="cycle"]');
    expect(icon()).not.toBeNull();
    expect(icon()).toHaveAttribute("aria-hidden", "true");
    // 字在前、图标在后，名字照旧是那一句（图标不进名字）。
    expect(button().firstChild?.textContent).toBe("设定");
    expect(button().lastElementChild).toBe(icon());
    expect(screen.getByRole("button", { name: SHOWING_PERSONA })).toBe(button());
    const drawn = icon()?.outerHTML;
    fireEvent.click(icon() as Element);
    expect(viewGlyph()).toBe("原始");
    expect(icon()?.outerHTML).toBe(drawn);
    fireEvent.click(icon() as Element);
    expect(viewGlyph()).toBe("设定");
  });
});
