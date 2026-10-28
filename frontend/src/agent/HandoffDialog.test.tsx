import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Handoff, HandoffSave } from "../api/handoffs";
import { HandoffCard } from "./HandoffCard";
import * as sheet from "./handoffSheet";
import { ParagraphLinkContext, type ParagraphLinks } from "./paragraphLinks";

// 「对话框里、卡上展开画的是同一份」（返修 fix1）：只比画出来的样子拦不住逐字副本，探针包住真的 `HandoffSheet`，问两处各调没调它。
vi.mock("./handoffSheet", async (importOriginal) => {
  const real = await importOriginal<typeof import("./handoffSheet")>();
  return { ...real, HandoffSheet: vi.fn(real.HandoffSheet) };
});

/*
  交接单对话框（作者 10-28：「发挥你的设计感，重新设计一下交接单卡……如果你觉得点击后打开modal显示更合适，那就改成modal」；单子 order-fe-handoff-redesign）：
  抬头的放大图标开（看的样子）、「改」开（改的样子）；开了焦点在框里、关了还回去；Esc / × / 遮罩关；有没存的改动先不关；原位改；只读那三种底栏只有「关闭」；
  在框里批走的是卡上那一个回调；点要照应的前文先关框再跳。返修 fix1：卡上「展开全部」/ 点卡身在卡里摊开四组（和对话框同一个 `HandoffSheet`，模块探针守），
  不开对话框。存、409、在框里批发出去的那一轮走真 `CollabThread` 的在 `handoffThread.test.tsx`。
*/

const SHEET = {
  action: "insert_after", chapter_id: "c3", after_paragraph: 2, from_paragraph: null, to_paragraph: null, head: "信是用旧年的青绫纸封的。",
  volume_id: null, after_id: null, title: null, goal: "沈砚拆信之前先看封口\n收在他没拆", viewpoint: "沈砚", characters: ["沈砚", "伍长"], length: 300,
  avoid: ["不写信里写了什么", "不让伍长看见信", "不提北衙的人名"],
  refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }, { chapter_id: "c3", paragraph_start: 4, paragraph_end: 5 }],
  notes: { approach: "先写手上的动作\n再写他想起北衙内库", details: ["信封是青绫纸", "灯笼在伍长手上"], open_questions: ["领纸的簿子前文没写过"] },
  rationale: "接着写",
} as Handoff["handoff"];
const PENDING: Handoff = {
  id: "h1", threadId: "work~t1", version: 2, editedBy: "ai", status: "pending", createdRoundId: "r1", updatedRoundId: "r1", handoff: SHEET,
  proposalItemId: null, lastError: null, approvedBy: null, unrecordedProse: null,
};

function mount(handoff: Handoff = PENDING, links: ParagraphLinks | null = null) {
  const onApprove = vi.fn();
  const onSave = vi.fn(async (version: number): Promise<HandoffSave> => ({ kind: "saved", handoff: { ...handoff, version: version + 1 } }));
  const view = render(
    <ParagraphLinkContext.Provider value={links}>
      <HandoffCard
        handoff={handoff}
        lookupChapterName={(id) => (id === "c3" ? "青绫纸" : null)}
        globalLock={false}
        running={false}
        onSave={onSave}
        onApprove={onApprove}
        onDiscard={vi.fn(async () => ({ kind: "ok" as const }))}
        onRevealProposal={vi.fn()}
        onRecord={vi.fn()}
      />
    </ParagraphLinkContext.Provider>,
  );
  return { onApprove, onSave, view };
}

/** 首字缩进几个字：算出来的 `text-indent` 除以这一块算出来的字号（jsdom 把 em 折成 px）。 */
const indentEm = (element: Element): number => {
  const style = getComputedStyle(element);
  return Number.parseFloat(style.textIndent) / Number.parseFloat(style.fontSize);
};
const card = () => document.querySelector<HTMLElement>("[data-handoff-card]")!;
const dialog = () => screen.getByRole("dialog", { name: "交接单" });
/** 抬头右上角的放大图标（返修 fix1；~~「看全文 · 改」~~）。 */
const openButton = () => within(card()).getByRole("button", { name: "放大看交接单" });
const esc = () => fireEvent.keyDown(document, { key: "Escape" });

describe("摘要卡", () => {
  it("要完成什么最多露三行、两段两块每块首字缩进；一行要点、一行条数（0 条的不出）；格子不摊在卡上", () => {
    mount({ ...PENDING, handoff: { ...SHEET, notes: { ...SHEET.notes, open_questions: [] } } });
    const goal = card().querySelector("[data-handoff-goal]") as HTMLElement;
    expect(goal.className).toContain("line-clamp-3");
    expect([...goal.children].map((one) => [one.textContent, indentEm(one)])).toEqual([
      ["沈砚拆信之前先看封口", 2],
      ["收在他没拆", 2],
    ]);
    expect(card().querySelector("[data-handoff-points]")?.textContent).toBe("视点 沈砚 · 出场 沈砚、伍长 · 约 300 字");
    expect(card().querySelector("[data-handoff-counts]")?.textContent).toBe("不许写的 3 条 · 照应前文 2 处 · 细节 2 条");
    expect(card().querySelector("[data-handoff-place]")?.getAttribute("title")).toBe("青绫纸 · 在第 2 段后插入");
    expect(card().querySelector("[data-handoff-row]")).toBeNull();
  });

  it("没填的那几样不出：只有字数时要点一行只写字数；一条都没有就没有条数那一行", () => {
    mount({ ...PENDING, handoff: { ...SHEET, viewpoint: null, characters: [], avoid: [], refs: [], notes: { approach: "先写", details: [], open_questions: [] } } });
    expect(card().querySelector("[data-handoff-points]")?.textContent).toBe("约 300 字");
    expect(card().querySelector("[data-handoff-counts]")).toBeNull();
  });
});

describe("打开、关上", () => {
  it("点「看全文 · 改」：开了焦点在框里；Esc 关；关了焦点回到那颗按钮", () => {
    mount();
    openButton().focus();
    fireEvent.click(openButton());
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    expect(dialog().contains(document.activeElement)).toBe(true);
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(openButton());
  });

  it("卡上「改」：开框，一打开就是改的样子（框在原来那几格里）；关了焦点回到「改」", () => {
    mount();
    const edit = within(card()).getByRole("button", { name: "改" });
    edit.focus();
    fireEvent.click(edit);
    expect(dialog().hasAttribute("data-editing")).toBe(true);
    expect(within(dialog()).getByLabelText("要完成什么").closest("[data-handoff-row]")?.getAttribute("data-handoff-row")).toBe("goal");
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(within(card()).getByRole("button", { name: "改" }));
  });

  it("放大图标在抬头那一行右上角；放大图标开的是看的样子", () => {
    mount();
    const zoom = openButton();
    expect(zoom.getAttribute("title")).toBe("放大看交接单");
    expect(zoom.querySelector('[data-testid="fullscreen-expand-icon"]')).not.toBeNull();
    // 和「交接单」、状态、第几版同一行（抬头），不在按钮行。
    expect(zoom.parentElement?.querySelector("[data-handoff-version-line]")).not.toBeNull();
    fireEvent.click(zoom);
    expect(dialog().hasAttribute("data-editing")).toBe(false);
    expect(within(dialog()).getByRole("button", { name: "改" })).toBeInTheDocument();
  });

  it("点遮罩关；点框里不关，也不会关了又开", () => {
    mount();
    fireEvent.click(openButton());
    fireEvent.click(dialog());
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.click(document.querySelector("[data-handoff-dialog-backdrop]") as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("有没存的改动：Esc 不关，底栏换成「有没保存的改动」+「保存」「放弃改动」；「放弃改动」才关，一个字没存", () => {
    const { onSave } = mount();
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "改" }));
    // 点了「改」没动字：照样能关。
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "改" }));
    fireEvent.change(within(dialog()).getByLabelText("要完成什么"), { target: { value: "改过的" } });
    esc();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(dialog().querySelector("[data-handoff-unsaved]")?.textContent).toBe("有没保存的改动");
    // 遮罩、× 也一样先拦下。
    fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: "放弃改动" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("有没存的改动时那一行里点「保存」：照现在那一版的版本号存，存成了框关上", async () => {
    const { onSave } = mount();
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "改" }));
    fireEvent.change(within(dialog()).getByLabelText("要完成什么"), { target: { value: "改过的" } });
    esc();
    await act(async () => fireEvent.click(within(dialog()).getByRole("button", { name: "保存" })));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toBe(2);
    expect((onSave.mock.calls[0] as unknown as [number, Handoff["handoff"]])[1].goal).toBe("改过的");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("对话框里", () => {
  it("四组的先后；组名、每格标题 13px 粗一档；成段的两格每段首字缩进，一两个词的不缩", () => {
    mount();
    fireEvent.click(openButton());
    expect([...dialog().querySelectorAll("[data-handoff-group]")].map((group) => group.getAttribute("aria-label"))).toEqual(["任务", "人物", "约束", "交接笔记"]);
    const title = dialog().querySelector('[data-handoff-row="goal"] dt > span') as HTMLElement;
    expect([getComputedStyle(title).fontSize, getComputedStyle(title).fontWeight]).toEqual(["13px", "500"]);
    for (const key of ["goal", "approach"]) {
      const body = dialog().querySelector(`[data-handoff-row="${key}"] dd`) as HTMLElement;
      expect([...body.children].map((one) => indentEm(one)), key).toEqual([2, 2]);
    }
    expect((dialog().querySelector('[data-handoff-row="viewpoint"] dd') as HTMLElement).children).toHaveLength(0);
  });

  it("点「改」：框就在原来那一格里（同一个 `data-handoff-row`），组和先后不动；写在哪、要照应的前文照旧是字，旁边「跟 AI 说才能改」；没有另开的一块", () => {
    mount();
    fireEvent.click(openButton());
    const keys = () => [...dialog().querySelectorAll("[data-handoff-row]")].map((row) => row.getAttribute("data-handoff-row"));
    const before = keys();
    fireEvent.click(within(dialog()).getByRole("button", { name: "改" }));
    expect(keys()).toEqual(before);
    expect(dialog().querySelector("[data-handoff-editor]")).toBeNull();
    for (const [key, label] of [
      ["goal", "要完成什么"],
      ["length", "字数（大约多少字）"],
      ["viewpoint", "视点"],
      ["characters", "出场的人（用顿号隔开）"],
      ["avoid", "不许写的（一行一条）"],
      ["details", "要保持一致的细节（一行一条）"],
      ["approach", "思路"],
      ["open_questions", "拿不准的（一行一条）"],
    ] as const) {
      expect(within(dialog()).getByLabelText(label).closest("[data-handoff-row]")?.getAttribute("data-handoff-row"), label).toBe(key);
    }
    const refs = dialog().querySelector('[data-handoff-row="refs"]') as HTMLElement;
    expect(refs.querySelector("textarea, input")).toBeNull();
    expect(refs.querySelector("[data-handoff-row-hint]")?.textContent).toBe("跟 AI 说才能改");
    expect(dialog().querySelector("[data-handoff-place] [data-handoff-row-hint]")?.textContent).toBe("跟 AI 说才能改");
    // 框里一行一条、出场的人用顿号隔开（同原来）。
    expect((within(dialog()).getByLabelText("不许写的（一行一条）") as HTMLTextAreaElement).value).toBe("不写信里写了什么\n不让伍长看见信\n不提北衙的人名");
    expect((within(dialog()).getByLabelText("出场的人（用顿号隔开）") as HTMLTextAreaElement).value).toBe("沈砚、伍长");
  });

  it("改了再点「取消」：回到显示的样子，一个字不动", () => {
    const { onSave } = mount();
    fireEvent.click(openButton());
    const shown = () => [...dialog().querySelectorAll("[data-handoff-row]")].map((row) => row.querySelector("dd")?.textContent);
    const before = shown();
    fireEvent.click(within(dialog()).getByRole("button", { name: "改" }));
    fireEvent.change(within(dialog()).getByLabelText("要完成什么"), { target: { value: "随便改改" } });
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    expect(dialog().querySelector("textarea, input")).toBeNull();
    expect(shown()).toEqual(before);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("在框里点「批准，开始写」：调的就是卡上那一颗调的那一个回调，框关上", () => {
    const { onApprove } = mount();
    // 卡上没有「看全文」那种字按钮了（返修 fix1）。
    expect(within(card()).queryByRole("button", { name: /看全文|^看交接单$/ })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "批准，开始写" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "批准，开始写" }));
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("只读（在写、不要了）底栏只有「关闭」；写好了另加「看写好的那一条」", () => {
    for (const [status, buttons] of [
      ["writing", ["关闭"]],
      ["discarded", ["关闭"]],
      ["written", ["看写好的那一条", "关闭"]],
    ] as const) {
      const { view } = mount({ ...PENDING, status, proposalItemId: status === "written" ? "i-9" : null });
      fireEvent.click(openButton());
      const actions = dialog().querySelector("[data-handoff-dialog-actions]") as HTMLElement;
      expect(within(actions).getAllByRole("button").map((button) => button.textContent), status).toEqual(buttons);
      expect(within(dialog()).queryByRole("button", { name: "改" })).toBeNull();
      view.unmount();
    }
  });

  it("点要照应的前文那一处：先关框，再照外面那一层跳到那几段（同回复里的段号链接）", () => {
    const open = vi.fn();
    mount(PENDING, { chapterIdOf: () => null, open });
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "青绫纸 · 第 5 段" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveBeenCalledWith({ chapterId: "c3", from: 5, to: 5 });
    // 写在哪的章名也是一处：插在第 2 段后面，跳到第 2 段。
    fireEvent.click(openButton());
    fireEvent.click(within(dialog().querySelector("[data-handoff-place]") as HTMLElement).getByRole("button", { name: "青绫纸" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveBeenLastCalledWith({ chapterId: "c3", from: 2, to: 2 });
  });
});

describe("卡上展开（返修 fix1：「类似章纲一样在小窗里也能看」）", () => {
  it("「展开全部」：四组、每一格都在卡里，首字缩进同对话框；不开对话框；「收起」回到摘要", () => {
    mount();
    expect(card().querySelector("[data-handoff-group]")).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "展开全部 ▾" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([...card().querySelectorAll("[data-handoff-group]")].map((group) => group.getAttribute("aria-label"))).toEqual(["任务", "人物", "约束", "交接笔记"]);
    expect([...card().querySelectorAll("[data-handoff-row]")].map((row) => row.getAttribute("data-handoff-row"))).toEqual([
      "goal", "length", "viewpoint", "characters", "avoid", "refs", "details", "approach", "open_questions",
    ]);
    const goal = card().querySelector('[data-handoff-row="goal"] dd') as HTMLElement;
    expect([...goal.children].map((one) => indentEm(one))).toEqual([2, 2]);
    // 卡上那一档：标题 12px 粗一档。
    const title = card().querySelector('[data-handoff-row="goal"] dt > span') as HTMLElement;
    expect([getComputedStyle(title).fontSize, getComputedStyle(title).fontWeight]).toEqual(["12px", "500"]);
    // 摘要那几行收掉（同一样东西不说两遍）。
    expect(card().querySelector("[data-handoff-goal]")).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "收起 ▴" }));
    expect(card().querySelector("[data-handoff-group]")).toBeNull();
    expect(card().querySelector("[data-handoff-goal]")).not.toBeNull();
  });

  it("点卡身（按钮以外）切展开、收起，不开对话框", () => {
    mount();
    fireEvent.click(card().querySelector("[data-handoff-goal]") as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(card().hasAttribute("data-expanded")).toBe(true);
    fireEvent.click(card().querySelector('[data-handoff-row="approach"] dd') as HTMLElement);
    expect(card().hasAttribute("data-expanded")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("展开了的这一次打开里记住：卡卸了再挂照旧展开", () => {
    const { view } = mount({ ...PENDING, id: "h-remember" });
    fireEvent.click(within(card()).getByRole("button", { name: "展开全部 ▾" }));
    view.unmount();
    mount({ ...PENDING, id: "h-remember" });
    expect(card().hasAttribute("data-expanded")).toBe(true);
    // 别的那一张不跟着展开。
    fireEvent.click(within(card()).getByRole("button", { name: "收起 ▴" }));
  });

  it("卡上展开和对话框画的是同一个 `HandoffSheet`（卡上一档、对话框一档）", () => {
    const spy = vi.mocked(sheet.HandoffSheet);
    spy.mockClear();
    mount();
    fireEvent.click(within(card()).getByRole("button", { name: "展开全部 ▾" }));
    expect(spy.mock.calls.some(([props]) => props.density === "card")).toBe(true);
    expect(spy.mock.calls.some(([props]) => props.density === "dialog")).toBe(false);
    fireEvent.click(openButton());
    expect(spy.mock.calls.some(([props]) => props.density === "dialog")).toBe(true);
    // 框里那四组也在框里（不是卡上那一份冒出来）。
    expect(dialog().querySelectorAll('[data-handoff-group][data-density="dialog"]')).toHaveLength(4);
  });
});
