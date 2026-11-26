import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Handoff } from "../api/handoffs";
import { HandoffCard } from "./HandoffCard";

/*
  外部对话（外面的 AI 工具经 MCP 开的，MCP 第一步 1b）里的交接单：网页上照样能改、能批准（作者 11-26 定第 9 条的例外），批准走后台那一条（`approveExternalHandoff`），
  没批准那一句写在卡上；批准了不是正文模型写，是等外面的 AI 来拿写作要求、自己照着写——「在写」那一句跟着换。
*/

const session = { noteChangeDecision: vi.fn(), toggleChangePreview: vi.fn(), liveTarget: null, planWork: { chapters: [] }, drafts: {}, globalLock: false };
vi.mock("../session", () => ({ useOptionalSession: () => session }));
vi.mock("../api/writes", () => ({ listAllChangeItems: vi.fn() }));
vi.mock("../liveTarget", () => ({ liveTargetOf: () => null, isUnlocatable: () => false }));
vi.mock("../variants/VariantAWrite", () => ({ workTextOf: () => ({ chapters: {} }) }));

const SHEET = {
  action: "insert_after", chapter_id: "c3", after_paragraph: 2, from_paragraph: null, to_paragraph: null, head: "信是用旧年的青绫纸封的。",
  volume_id: null, after_id: null, title: null, goal: "沈砚拆信之前先看封口。", viewpoint: "沈砚", characters: ["沈砚"], length: 200, avoid: [],
  refs: [], notes: { approach: "先写手上的动作", details: [], open_questions: [] }, rationale: "接着写",
} as Handoff["handoff"];
const PENDING: Handoff = {
  id: "h1", threadId: "work~ext", version: 1, editedBy: "ai", status: "pending", createdRoundId: "r1", updatedRoundId: "r1", handoff: SHEET,
  proposalItemId: null, lastError: null, approvedBy: null, unrecordedProse: null,
};

function card(handoff: Handoff, onApprove: () => void | Promise<string | null>, externalClient: string | null = "Claude Code") {
  return render(
    <HandoffCard
      handoff={handoff}
      lookupChapterName={() => "第3章 青绫纸"}
      globalLock={false}
      running={false}
      onSave={vi.fn()}
      onApprove={onApprove}
      onDiscard={vi.fn()}
      onRestore={vi.fn()}
      externalClient={externalClient}
    />,
  );
}

describe("外部对话里的交接单", () => {
  it("批准以后「在写」那一句说等外面那个工具写，不说正文模型；网页里的对话照旧", () => {
    const writing = { ...PENDING, status: "writing" as const, approvedBy: "author" as const };
    const { unmount } = card(writing, vi.fn());
    expect(document.querySelector("[data-handoff-writing]")?.textContent).toBe("已批准，等 Claude Code 拿到写作要求、照这一版写；写好了会加入提议列表。");
    unmount();
    card(writing, vi.fn(), null);
    expect(document.querySelector("[data-handoff-writing]")?.textContent).toBe("正文模型在照这一版写，写好了会加入提议列表。");
  });

  it("点「开始撰写」走交上来的那只手；后台没批准，那一句写在卡上", async () => {
    let answer: (why: string | null) => void = () => undefined;
    const onApprove = vi.fn(() => new Promise<string | null>((done) => (answer = done)));
    card(PENDING, onApprove);
    fireEvent.click(screen.getByRole("button", { name: /开始撰写/ }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    await act(async () => answer("现在是只读锁定，交接单不能批准。"));
    expect(screen.getByRole("status").textContent).toBe("现在是只读锁定，交接单不能批准。");
  });

  it("批准成了（交回 null）卡上什么都不多写", async () => {
    card(PENDING, () => Promise.resolve(null));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /开始撰写/ })));
    expect(document.querySelector("[data-handoff-note]")).toBeNull();
  });
});
