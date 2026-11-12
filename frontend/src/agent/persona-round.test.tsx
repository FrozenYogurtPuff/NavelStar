import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CollabRound, type RoundLookups } from "./CollabRound";
import { PERSONA_FAILED_NOTE, PERSONA_PENDING, PERSONA_QUOTE_NOTE, SHOW_ORIGINAL, SHOW_PERSONA, type RoundPersona } from "./persona";
import type { Round, RoundSegment, ToolTrace } from "./rounds";

/**
 * 协作栏里一轮的人设回复（单子 order-fe-persona「协作栏里」）：抬头「人设：{名称}」、「回复」那一栏是改写后的字、「查看原回复」来回切、
 * 进行中「正在生成回复…」、退回原回复的两种各一句；**没用人设的轮 DOM 和现在一模一样**。
 *
 * 这一层只认 `Round.persona`（`persona.ts`）；那一格从流里、从读回来的轮次怎么填，到了 PERSONA IFACE 照合同接（`rounds.ts`），e2e 走真后端。
 */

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
const persona = (status: RoundPersona["status"], textValue = REWRITE): RoundPersona => ({ name: "沈砚", status, text: textValue });
const reply = () => document.querySelector<HTMLElement>("[data-persona-reply]");

describe("一轮的人设回复", () => {
  it("没用人设：抬头没有「人设：」、回复是原回复、没有切换按钮——DOM 和不带这一格时一模一样", () => {
    const { container: withNull } = renderRound(makeRound({ persona: null }));
    // `useId` 的 id 跨两次渲染会递增（「:r3:」「:r7:」），比之前抹平。
    const plain = (html: string) => html.replace(/:r[0-9a-z]+:/g, ":id:");
    const htmlNull = plain(withNull.innerHTML);
    expect(withNull.querySelector("[data-round-persona]")).toBeNull();
    expect(withNull.querySelector("[data-persona-toggle]")).toBeNull();
    expect(withNull).toHaveTextContent(ORIGINAL);
    const { container: without } = renderRound(makeRound());
    expect(plain(without.innerHTML)).toBe(htmlNull);
  });

  it("改写成了：抬头「人设：沈砚」，回复是改写后的字、原回复的字不画，提议卡照旧在；「查看原回复」来回切", () => {
    renderRound(makeRound({ persona: persona("ok") }));
    expect(document.querySelector("[data-round-persona]")).toHaveTextContent("人设：沈砚");
    expect(reply()).toHaveTextContent(REWRITE);
    expect(document.body).not.toHaveTextContent(ORIGINAL);
    expect(document.querySelector('[data-test-card="item-9"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: SHOW_ORIGINAL }));
    expect(reply()).toBeNull();
    expect(document.body).toHaveTextContent(ORIGINAL);
    expect(document.querySelector('[data-test-card="item-9"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: SHOW_PERSONA }));
    expect(reply()).toHaveTextContent(REWRITE);
  });

  it("改写进行中：还没流出字时「正在生成回复…」，不说「正在读作品…」；流出来多少画多少", () => {
    const { rerender } = renderRound(makeRound({ running: true, segments: [call(PROPOSAL)], persona: persona("pending", "") }));
    expect(reply()).toHaveTextContent(PERSONA_PENDING);
    expect(document.body).not.toHaveTextContent("正在读作品…");
    expect(screen.queryByRole("button", { name: SHOW_ORIGINAL })).toBeNull();
    rerender(<CollabRound round={makeRound({ running: true, persona: persona("pending", "且看——") })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />);
    expect(reply()).toHaveTextContent("且看——");
    expect(reply()).not.toHaveTextContent(PERSONA_PENDING);
  });

  it("退回原回复两种：改写没生成出来 / 改动了引用的原文——画原回复，底下说一句，没有切换按钮", () => {
    const { unmount } = renderRound(makeRound({ persona: persona("failed", "") }));
    expect(reply()).toBeNull();
    expect(document.body).toHaveTextContent(ORIGINAL);
    expect(document.querySelector("[data-persona-note]")).toHaveTextContent(PERSONA_FAILED_NOTE);
    expect(screen.queryByRole("button", { name: SHOW_ORIGINAL })).toBeNull();
    expect(document.querySelector("[data-round-persona]")).toHaveTextContent("人设：沈砚");
    unmount();
    renderRound(makeRound({ persona: persona("quote_changed") }));
    expect(document.body).toHaveTextContent(ORIGINAL);
    expect(document.body).not.toHaveTextContent(REWRITE);
    expect(document.querySelector("[data-persona-note]")).toHaveTextContent(PERSONA_QUOTE_NOTE);
  });
});
