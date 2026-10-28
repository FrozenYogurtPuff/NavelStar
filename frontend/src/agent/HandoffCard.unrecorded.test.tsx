import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RECORD_BLOCKED_BY_GLOBAL_LOCK, type Handoff, type HandoffRecord } from "../api/handoffs";
import { HandoffCard } from "./HandoffCard";

/*
  交接单卡上「正文写好了，没记进清单」那一块（单子 order-be-keep-unrecorded-prose）：那一行、「写好的正文」（露两行；10-28 起点开是对话框）、「再记一次」「复制正文」。
  夹具是编的正文。清单重读那一下（`noteChangeDecision`）问的是会话那一层：换成探针，问「记成了才调、记不成不调」。
*/

const noteChangeDecision = vi.fn();
const toggleChangePreview = vi.fn();
const session = {
  noteChangeDecision, toggleChangePreview, liveTarget: null as { itemId: string } | null, planWork: { chapters: [] }, drafts: {}, globalLock: false,
};
vi.mock("../session", () => ({ useOptionalSession: () => session }));
// 「看写好的那一条」那一路：清单里那一条、L2 的落点换成探针——问的是「回复里找不到卡时走清单那一路、拿那一条去进预览」，不是落点怎么算。
const listAllChangeItems = vi.fn();
vi.mock("../api/writes", () => ({ listAllChangeItems: () => listAllChangeItems() }));
const TARGET = { itemId: "i-9", kind: "text" };
vi.mock("../liveTarget", () => ({ liveTargetOf: () => TARGET, isUnlocatable: () => false }));
vi.mock("../variants/VariantAWrite", () => ({ workTextOf: () => ({ chapters: {} }) }));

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

function card(
  handoff: Handoff,
  options: { globalLock?: boolean; onRecord?: () => Promise<HandoffRecord>; onRevealProposal?: (itemId: string) => void; replies?: string[] } = {},
) {
  return render(
    <div data-collab-view="live">
      {/* 回复里已经画着的提议卡（`revealProposedItem` 认的那一层）。 */}
      {(options.replies ?? []).map((itemId) => (
        <div key={itemId} data-proposed-item-id={itemId} />
      ))}
      <HandoffCard
        handoff={handoff}
        lookupChapterName={() => "第3回"}
        globalLock={options.globalLock ?? false}
        running={false}
        onSave={vi.fn()}
        onApprove={vi.fn()}
        onDiscard={vi.fn()}
        onRevealProposal={options.onRevealProposal ?? vi.fn()}
        onRecord={options.onRecord ?? vi.fn()}
      />
    </div>,
  );
}

/** 首字缩进几个字：算出来的 `text-indent` 除以这一块算出来的字号（jsdom 把 em 折成 px）。 */
const indentEm = (element: Element): number => {
  const style = getComputedStyle(element);
  return Number.parseFloat(style.textIndent) / Number.parseFloat(style.fontSize);
};
const block = () => document.querySelector<HTMLElement>("[data-handoff-unrecorded]");
const prose = () => document.querySelector<HTMLElement>("[data-handoff-unrecorded-prose]")!;

afterEach(() => {
  noteChangeDecision.mockReset();
  toggleChangePreview.mockReset();
  listAllChangeItems.mockReset();
  session.liveTarget = null;
  vi.unstubAllGlobals();
});

describe("交接单卡 · 正文写好了、没记进清单", () => {
  it("抬头下面一行说清原因（替掉「上一次没写成」）；「写好的正文」卡上露两行、按段首字缩进；点开是对话框，全文在最前那一组、按段缩进", () => {
    card(UNRECORDED);

    expect(block()).not.toBeNull();
    expect(screen.getByText(`正文写好了，没记进清单：${REASON}`)).toBeInTheDocument();
    expect(screen.queryByText(/上一次没写成/)).toBeNull();
    expect(prose().className).toContain("line-clamp-2");
    // 按段一块、每块首字缩进两个字（10-28，单子 order-fe-handoff-redesign）。
    const blocks = (root: Element) => [...root.children].map((one) => [one.textContent, indentEm(one)]);
    expect(blocks(prose())).toEqual(PROSE.split("\n").map((text) => [text, 2]));
    // 原因下面一句小字：作者接下来怎么办（返修 fix1）。
    expect(screen.getByText("位置不对的话，跟 AI 说写在哪，它改好交接单后再点「再记一次」。")).toBeInTheDocument();

    // ~~点开在卡上展开~~：全文到对话框里看。
    fireEvent.click(screen.getByRole("button", { name: "点开看全文" }));

    const dialog = screen.getByRole("dialog", { name: "交接单" });
    const group = dialog.querySelector('[data-handoff-group="unrecorded"]') as HTMLElement;
    expect(dialog.querySelector("[data-handoff-group]")).toBe(group);
    expect(within(group).getByText(`正文写好了，没记进清单：${REASON}`)).toBeInTheDocument();
    expect(blocks(group.querySelector("[data-handoff-unrecorded-full]") as HTMLElement)).toEqual(PROSE.split("\n").map((text) => [text, 2]));
    expect(within(group).getByRole("button", { name: "再记一次" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "复制正文" })).toBeInTheDocument();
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

  it("正文里有一行开头带着段号标记：小字换成「复制下来删掉开头的标记再用。」", () => {
    card({ ...UNRECORDED, unrecordedProse: "新写的一段。\n[8] 抄进来的一段。", lastError: { message: "正文里有几行开头带着段号标记，记不进去。" } });
    expect(screen.getByText("复制下来删掉开头的标记再用。")).toBeInTheDocument();
    expect(screen.queryByText(/位置不对的话/)).toBeNull();
  });

  it("有没记进去的正文：「批准，开始写」退成浅色、改叫「批准，重新写」，悬停说重写一遍；「再记一次」是深色那一颗", () => {
    card(UNRECORDED);
    const rewrite = screen.getByRole("button", { name: "批准，重新写" });
    expect(rewrite.getAttribute("title")).toBe("交给正文模型重写一遍");
    expect(rewrite.className).toContain("bg-white");
    expect(rewrite.className).not.toContain("bg-[#172c2a]");
    expect(screen.getByRole("button", { name: "再记一次" }).className).toContain("bg-[#172c2a]");
    expect(screen.queryByRole("button", { name: "批准，开始写" })).toBeNull();
  });

  it("没有没记进去的正文：照旧深色的「批准，开始写」", () => {
    card({ ...UNRECORDED, unrecordedProse: null, lastError: null });
    expect(screen.getByRole("button", { name: "批准，开始写" }).className).toContain("bg-[#172c2a]");
    expect(screen.queryByRole("button", { name: "批准，重新写" })).toBeNull();
  });
});

describe("交接单卡 · 看写好的那一条", () => {
  it("回复里有它的卡：照旧交给上层滚过去闪一下，不进预览", async () => {
    const onRevealProposal = vi.fn();
    card(WRITTEN, { onRevealProposal, replies: ["i-9"] });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "看写好的那一条" })));

    expect(onRevealProposal).toHaveBeenCalledWith("i-9");
    expect(listAllChangeItems).not.toHaveBeenCalled();
    expect(toggleChangePreview).not.toHaveBeenCalled();
  });

  it("回复里没有它的卡（「再记一次」记下的那一条）：照清单那一路，拿那一条去进预览", async () => {
    const onRevealProposal = vi.fn();
    listAllChangeItems.mockResolvedValue({ ok: true, value: [{ id: "i-8" }, { id: "i-9" }] });
    card(WRITTEN, { onRevealProposal });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "看写好的那一条" })));

    expect(toggleChangePreview).toHaveBeenCalledWith(TARGET);
    expect(onRevealProposal).not.toHaveBeenCalled();
  });

  it("已经在预览它：不再点一下（那一下是退出）", async () => {
    // 清单读得到那一条：拿掉「已经在预览」那一道的话，这一下照样会走到 `toggleChangePreview`、把预览关掉（刀要红在下面那一句上，不是崩在读清单上）。
    listAllChangeItems.mockResolvedValue({ ok: true, value: [{ id: "i-9" }] });
    session.liveTarget = { itemId: "i-9" };
    card(WRITTEN);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "看写好的那一条" })));

    expect(listAllChangeItems).not.toHaveBeenCalled();
    expect(toggleChangePreview).not.toHaveBeenCalled();
  });
});
