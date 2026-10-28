import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RECORD_BLOCKED_BY_GLOBAL_LOCK, type Handoff, type HandoffRecord } from "../api/handoffs";
import { HandoffCard } from "./HandoffCard";

/*
  交接单卡上「正文写好了，没记进清单」那一块（单子 order-be-keep-unrecorded-prose）：那一行、「写好的正文」（默认收着、点开看全文）、「再记一次」「复制正文」。
  夹具是编的正文。清单重读那一下（`noteChangeDecision`）问的是会话那一层：换成探针，问「记成了才调、记不成不调」。
*/

const noteChangeDecision = vi.fn();
vi.mock("../session", () => ({ useOptionalSession: () => ({ noteChangeDecision }) }));

const SHEET = {
  action: "insert_after", chapter_id: "c3", after_paragraph: 6, from_paragraph: null, to_paragraph: null, head: "第3回第6段：雨声一阵",
  volume_id: null, after_id: null, title: null, goal: "沈砚出门巡夜", viewpoint: "沈砚", characters: ["沈砚"], length: 300, avoid: [],
  refs: [], notes: { approach: "先写雨夜出门", details: ["提灯用右手"], open_questions: [] }, rationale: "接着写",
} as Handoff["handoff"];
const PROSE = "沈砚推门出去，雨还没停，檐下的水一串一串往下掉。\n他把灯笼提高了一点，照见巷口那块旧石碑。\n石碑后面有人影一闪。";
const REASON = "第 6 段现在开头是『第3回第6段改过了：灯早』，和你给的『第3回第6段：雨声一阵』对不上。";
const UNRECORDED: Handoff = {
  id: "h1", threadId: "work~t1", version: 2, editedBy: "ai", status: "pending", createdRoundId: "r1", updatedRoundId: "r1", handoff: SHEET,
  proposalItemId: null, lastError: { message: REASON }, approvedBy: null, unrecordedProse: PROSE,
};
const WRITTEN: Handoff = { ...UNRECORDED, status: "written", proposalItemId: "i-9", lastError: null, unrecordedProse: null };

function card(handoff: Handoff, options: { globalLock?: boolean; onRecord?: () => Promise<HandoffRecord> } = {}) {
  return render(
    <HandoffCard
      handoff={handoff}
      lookupChapterName={() => "第3回"}
      globalLock={options.globalLock ?? false}
      running={false}
      onSave={vi.fn()}
      onApprove={vi.fn()}
      onDiscard={vi.fn()}
      onRecord={options.onRecord ?? vi.fn()}
    />,
  );
}

const block = () => document.querySelector<HTMLElement>("[data-handoff-unrecorded]");
const prose = () => document.querySelector<HTMLElement>("[data-handoff-unrecorded-prose]")!;

afterEach(() => {
  noteChangeDecision.mockReset();
  vi.unstubAllGlobals();
});

describe("交接单卡 · 正文写好了、没记进清单", () => {
  it("抬头下面一行说清原因（替掉「上一次没写成」）；「写好的正文」默认收着，点开是全文、换行照原样", () => {
    card(UNRECORDED);

    expect(block()).not.toBeNull();
    expect(screen.getByText(`正文写好了，没记进清单：${REASON}`)).toBeInTheDocument();
    expect(screen.queryByText(/上一次没写成/)).toBeNull();
    expect(prose().dataset.open).toBe("false");
    expect(prose().className).toContain("line-clamp-2");
    expect(prose().style.whiteSpace).toBe("pre-wrap");

    fireEvent.click(screen.getByRole("button", { name: "点开看全文" }));

    expect(prose().dataset.open).toBe("true");
    expect(prose().className).not.toContain("line-clamp-2");
    expect(prose().textContent).toBe(PROSE);
  });

  it("改过交接单（原因清掉了、正文还在）：那一行只说没记进去", () => {
    card({ ...UNRECORDED, version: 3, lastError: null });
    expect(screen.getByText("正文写好了，没记进清单。")).toBeInTheDocument();
  });

  it("没有没记进去的正文：不画这一块，照旧「上一次没写成」", () => {
    card({ ...UNRECORDED, unrecordedProse: null, lastError: { message: "服务商出错了。" } });
    expect(block()).toBeNull();
    expect(screen.getByText("上一次没写成：服务商出错了。")).toBeInTheDocument();
  });

  it("「复制正文」把全文写进剪贴板", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    card(UNRECORDED);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "复制正文" })));

    expect(writeText).toHaveBeenCalledWith(PROSE);
    expect(screen.getByText("正文复制好了。")).toBeInTheDocument();
  });

  it("「再记一次」记成了：卡照回来的那一份画成「写好了」、这一块收掉，请清单重读一遍", async () => {
    const onRecord = vi.fn(async (): Promise<HandoffRecord> => ({ kind: "recorded", handoff: WRITTEN }));
    card(UNRECORDED, { onRecord });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "再记一次" })));

    expect(onRecord).toHaveBeenCalledTimes(1);
    const section = document.querySelector<HTMLElement>("[data-handoff-card]")!;
    expect(section.dataset.handoffStatus).toBe("written");
    expect(within(section).getByText("写好了")).toBeInTheDocument();
    expect(block()).toBeNull();
    expect(noteChangeDecision).toHaveBeenCalledTimes(1);
  });

  it("「再记一次」位置还不对：照回来的那一份换上新原因，不重复说一遍；正文照留，不请清单重读", async () => {
    const again = "第 6 段现在开头是『别的字』，对不上。";
    const onRecord = vi.fn(async (): Promise<HandoffRecord> => ({
      kind: "refused", message: again, current: { ...UNRECORDED, lastError: { message: again } },
    }));
    card(UNRECORDED, { onRecord });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "再记一次" })));

    expect(screen.getByText(`正文写好了，没记进清单：${again}`)).toBeInTheDocument();
    expect(screen.getAllByText(new RegExp(again.slice(0, 8)))).toHaveLength(1);
    expect(block()).not.toBeNull();
    expect(noteChangeDecision).not.toHaveBeenCalled();
  });

  it("只读锁定：「再记一次」灰掉，悬停说为什么；「复制正文」照常", () => {
    card(UNRECORDED, { globalLock: true });

    const button = screen.getByRole("button", { name: "再记一次" });
    expect(button).toBeDisabled();
    expect(button.closest("[title]")?.getAttribute("title")).toBe(RECORD_BLOCKED_BY_GLOBAL_LOCK);
    expect(screen.getByRole("button", { name: "复制正文" })).toBeEnabled();
  });
});
