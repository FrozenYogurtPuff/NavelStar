import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { classColor as classColorOf } from "../colorVars.testkit";
import type { Handoff, HandoffRestore, HandoffSave } from "../api/handoffs";
import { copyText } from "../copy";
import { HandoffCard } from "./HandoffCard";
import * as sheet from "./handoffSheet";
import { ParagraphLinkContext, type ParagraphLinks } from "./paragraphLinks";

// 「对话框里、卡上展开画的是同一份」（返修 fix1）：只比画出来的样子拦不住逐字副本，探针包住真的 `HandoffSheet`，问两处各调没调它。
// 「复制」那一颗（单子 order-fe-copy-everywhere 第 2 条）调的是全应用那一个复制函数：换成 `vi.fn`，问交进去的是什么字。
vi.mock("../copy", () => ({ copyText: vi.fn(async () => true) }));

vi.mock("./handoffSheet", async (importOriginal) => {
  const real = await importOriginal<typeof import("./handoffSheet")>();
  return { ...real, HandoffSheet: vi.fn(real.HandoffSheet) };
});

/*
  交接单对话框（作者 10-28：「发挥你的设计感，重新设计一下交接单卡……如果你觉得点击后打开modal显示更合适，那就改成modal」；单子 order-fe-handoff-redesign）：
  抬头的放大图标开（看的样子）、「修改」开（改的样子）；开了焦点在框里、关了还回去；Esc / × / 遮罩关；有没存的改动先不关；原位改；在框里开始撰写走的是卡上
  那一个回调；点要照应的前文先关框再跳。返修 fix1：卡上「展开全部」/ 点卡身在卡里摊开四组（和对话框同一个 `HandoffSheet`，模块探针守），不开对话框。返修 fix2：
  按钮改字改色（「✓ 开始撰写」绿实底、「✎ 修改」、「舍弃」、「查看正文」、状态「已舍弃」）、表头只留抬头（写在哪进「任务」组第一格）、底栏不要「关闭」。撤回（单子
  order-handoff-undo-discard B 段）：已舍弃那一行、展开以后、对话框底栏的「撤回」。存、409、在框里开始撰写发出去的那一轮、撤回发出去的那一下走真 `CollabThread`
  的在 `handoffThread.test.tsx`。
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

type MountOptions = { globalLock?: boolean; onRestore?: () => Promise<HandoffRestore> };

function mount(handoff: Handoff = PENDING, links: ParagraphLinks | null = null, options: MountOptions = {}) {
  const onApprove = vi.fn();
  const onRestore = vi.fn(options.onRestore ?? (async (): Promise<HandoffRestore> => ({ kind: "restored", handoff: { ...handoff, status: "pending" } })));
  const onSave = vi.fn(async (version: number): Promise<HandoffSave> => ({ kind: "saved", handoff: { ...handoff, version: version + 1 } }));
  const view = render(
    <ParagraphLinkContext.Provider value={links}>
      <HandoffCard
        handoff={handoff}
        lookupChapterName={(id) => (id === "c3" ? "青绫纸" : null)}
        globalLock={options.globalLock ?? false}
        running={false}
        onSave={onSave}
        onApprove={onApprove}
        onDiscard={vi.fn(async () => ({ kind: "ok" as const }))}
        onRestore={onRestore}
        onRevealProposal={vi.fn()}
        onRecord={vi.fn()}
      />
    </ParagraphLinkContext.Provider>,
  );
  return { onApprove, onSave, onRestore, view };
}

/**
 * 带上层的样子：撤回成了上层把回来的那一份换上（同 `CollabThread` 的 `onRestore`），卡、框跟着变。真上层（发 `POST …/restore`、换上回包那一份）在
 * `handoffThread.test.tsx`。
 */
function mountWithParent(initial: Handoff, back: Handoff) {
  const onApprove = vi.fn();
  const onRestore = vi.fn();
  function Parent() {
    const [handoff, setHandoff] = useState(initial);
    return (
      <HandoffCard
        handoff={handoff}
        lookupChapterName={(id) => (id === "c3" ? "青绫纸" : null)}
        globalLock={false}
        running={false}
        onSave={vi.fn()}
        onApprove={onApprove}
        onDiscard={vi.fn(async () => ({ kind: "ok" as const }))}
        onRestore={async () => {
          onRestore();
          setHandoff(back);
          return { kind: "restored", handoff: back };
        }}
        onRevealProposal={vi.fn()}
        onRecord={vi.fn()}
      />
    );
  }
  render(<Parent />);
  return { onApprove, onRestore };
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
    expect(card().querySelector("[data-handoff-place]")?.getAttribute("title")).toBe("青绫纸 · 插在第 2 段之后");
    expect(card().querySelector("[data-handoff-row]")).toBeNull();
  });

  it("没填的那几样不出：只有字数时要点一行只写字数；一条都没有就没有条数那一行", () => {
    mount({ ...PENDING, handoff: { ...SHEET, viewpoint: null, characters: [], avoid: [], refs: [], notes: { approach: "先写", details: [], open_questions: [] } } });
    expect(card().querySelector("[data-handoff-points]")?.textContent).toBe("约 300 字");
    expect(card().querySelector("[data-handoff-counts]")).toBeNull();
  });
});

describe("打开、关上", () => {
  it("点「看全文 · 改」：开了焦点在框里（右上「×」上）；Esc 关；关了焦点回到那颗按钮", () => {
    mount();
    openButton().focus();
    fireEvent.click(openButton());
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "关闭交接单" }));
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(openButton());
  });

  it("卡上「修改」：开框，一打开就是改的样子（框在原来那几格里）；关了焦点回到「修改」", () => {
    mount();
    const edit = within(card()).getByRole("button", { name: "修改" });
    edit.focus();
    fireEvent.click(edit);
    expect(dialog().hasAttribute("data-editing")).toBe(true);
    expect(within(dialog()).getByLabelText("要完成什么").closest("[data-handoff-row]")?.getAttribute("data-handoff-row")).toBe("goal");
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(within(card()).getByRole("button", { name: "修改" }));
  });

  it("放大图标在抬头那一行右上角；放大图标开的是看的样子", () => {
    mount();
    const zoom = openButton();
    expect(zoom.getAttribute("title")).toBe("放大看交接单");
    expect(zoom.querySelector('[data-testid="fullscreen-expand-icon"]')).not.toBeNull();
    // 和「交接单」、状态、第几版同一行（抬头），不在按钮行。
    expect(zoom.closest("[data-handoff-head]")?.querySelector("[data-handoff-version-line]")).not.toBeNull();
    // 左边紧挨着那颗「复制」（单子 order-fe-copy-everywhere 第 2 条：表头右侧、放大图标旁边）。
    expect(zoom.previousElementSibling?.getAttribute("aria-label")).toBe("复制这张交接单");
    fireEvent.click(zoom);
    expect(dialog().hasAttribute("data-editing")).toBe(false);
    expect(within(dialog()).getByRole("button", { name: "修改" })).toBeInTheDocument();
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
    fireEvent.click(within(dialog()).getByRole("button", { name: "修改" }));
    // 点了「改」没动字：照样能关。
    esc();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "修改" }));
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
    fireEvent.click(within(dialog()).getByRole("button", { name: "修改" }));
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

  it("点「修改」：框就在原来那一格里（同一个 `data-handoff-row`），组和先后不动；写在哪、要照应的前文照旧是字，旁边「跟 AI 说才能改」；没有另开的一块", () => {
    mount();
    fireEvent.click(openButton());
    const keys = () => [...dialog().querySelectorAll("[data-handoff-row]")].map((row) => row.getAttribute("data-handoff-row"));
    const before = keys();
    fireEvent.click(within(dialog()).getByRole("button", { name: "修改" }));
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
    expect(dialog().querySelector('[data-handoff-row="place"] [data-handoff-row-hint]')?.textContent).toBe("跟 AI 说才能改");
    expect(dialog().querySelector('[data-handoff-row="place"]')?.querySelector("textarea, input")).toBeNull();
    // 框里一行一条、出场的人用顿号隔开（同原来）。
    expect((within(dialog()).getByLabelText("不许写的（一行一条）") as HTMLTextAreaElement).value).toBe("不写信里写了什么\n不让伍长看见信\n不提北衙的人名");
    expect((within(dialog()).getByLabelText("出场的人（用顿号隔开）") as HTMLTextAreaElement).value).toBe("沈砚、伍长");
  });

  it("改了再点「取消」：回到显示的样子，一个字不动", () => {
    const { onSave } = mount();
    fireEvent.click(openButton());
    const shown = () => [...dialog().querySelectorAll("[data-handoff-row]")].map((row) => row.querySelector("dd")?.textContent);
    const before = shown();
    fireEvent.click(within(dialog()).getByRole("button", { name: "修改" }));
    fireEvent.change(within(dialog()).getByLabelText("要完成什么"), { target: { value: "随便改改" } });
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    expect(dialog().querySelector("textarea, input")).toBeNull();
    expect(shown()).toEqual(before);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("在框里点「开始撰写」：调的就是卡上那一颗调的那一个回调，框关上", () => {
    const { onApprove } = mount();
    // 卡上没有「看全文」那种字按钮了（返修 fix1）。
    expect(within(card()).queryByRole("button", { name: /看全文|^看交接单$/ })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "开始撰写" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "开始撰写" }));
    expect(onApprove).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("底栏只摆动作、没有「关闭」（右上 × 就够了）：待批准是开始撰写 / 修改 / 舍弃；写好了是查看正文；已舍弃是撤回（~~没有动作~~）；在写没有动作，底栏整条不画", () => {
    for (const [status, buttons] of [
      ["pending", ["开始撰写", "修改", "舍弃"]],
      ["writing", null],
      ["discarded", ["撤回"]],
      ["written", ["查看正文"]],
    ] as const) {
      const { view } = mount({ ...PENDING, status, proposalItemId: status === "written" ? "i-9" : null });
      fireEvent.click(openButton());
      const actions = dialog().querySelector("[data-handoff-dialog-actions]") as HTMLElement | null;
      expect(actions === null ? null : within(actions).getAllByRole("button").map((button) => button.textContent), status).toEqual(buttons);
      expect(dialog().querySelector("footer") !== null, status).toBe(buttons !== null);
      expect(within(dialog()).queryByRole("button", { name: "关闭" }), status).toBeNull();
      // × 照旧在右上角、照旧关。
      fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));
      expect(screen.queryByRole("dialog"), status).toBeNull();
      view.unmount();
    }
    // 改的时候：保存 / 取消。
    mount();
    fireEvent.click(within(card()).getByRole("button", { name: "修改" }));
    expect(within(dialog().querySelector("[data-handoff-dialog-actions]") as HTMLElement).getAllByRole("button").map((button) => button.textContent)).toEqual(["保存", "取消"]);
  });

  it("点要照应的前文那一处：先关框，再照外面那一层跳到那几段（同回复里的段号链接）", () => {
    const open = vi.fn();
    mount(PENDING, { chapterIdOf: () => null, open });
    fireEvent.click(openButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "青绫纸 · 第 5 段" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveBeenCalledWith({ chapterId: "c3", from: 5, to: 5 });
    // 写在哪的章名也是一处（「任务」那一组第一格）：插在第 2 段后面，跳到第 2 段。
    fireEvent.click(openButton());
    fireEvent.click(within(dialog().querySelector('[data-handoff-row="place"]') as HTMLElement).getByRole("button", { name: "青绫纸" }));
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
      "place", "goal", "length", "viewpoint", "characters", "avoid", "refs", "details", "approach", "open_questions",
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

/**
 * 类里那一格的颜色（不带前缀的那一格；`hover:` 那一格另取）。~~`bg-[#2f7d55]` 那种写法里抠色值~~：颜色收成了调色板（主题第 1 段），类名是
 * `bg-(color:--c-2f7d55)`，照 `index.css` 取默认主题下的值（`colorVars.testkit.ts`）。
 */
function classColor(className: string, prefix: string): [number, number, number] {
  const hit = classColorOf(className, prefix);
  expect(hit, `${prefix} 那一格`).toBeDefined();
  const hex = (hit as string).slice(1, 7);
  return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}
const WHITE: [number, number, number] = [255, 255, 255];
/** 相对亮度、对比度（WCAG 2 那一套）。 */
const luminance = (rgb: readonly number[]): number => {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: readonly number[], b: readonly number[]): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
/** 色相（度）。 */
const hue = ([r, g, b]: readonly number[]): number => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const h = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
  return (h * 60 + 360) % 360;
};
/** 绿那一族：G 分量最大，色相落在黄绿到青绿之间（~~深色 `#172c2a`~~ 那种墨绿近青，色相 174°，不算）。 */
const isGreen = (rgb: readonly number[]): boolean => rgb[1] > rgb[0] && rgb[1] > rgb[2] && hue(rgb) >= 90 && hue(rgb) <= 160;

describe("返修 fix2（作者 10-28 看截图：按钮名和颜色、表头只留抬头、写在哪进卡里、没放进提议列表那一块的字、对话框不要底部「关闭」）", () => {
  it("「✓ 开始撰写」：勾是画的（不是字符）；绿色实底、白字，对比 ≥ 4.5，悬停再深一档（对比更高）；卡上、对话框里同一颗；「加入提议列表」同一种绿", () => {
    const first = mount();
    const start = within(card()).getByRole("button", { name: "开始撰写" });
    expect(start.textContent).toBe("开始撰写");
    expect(start.querySelector('svg[data-icon="status-adopted"]')).not.toBeNull();
    const fill = classColor(start.className, "bg-");
    const hover = classColor(start.className, "hover:bg-");
    expect(isGreen(fill), `底色 ${fill}`).toBe(true);
    expect(isGreen(hover), `悬停 ${hover}`).toBe(true);
    expect(start.className.split(/\s+/)).toContain("text-white");
    expect(contrast(fill, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(luminance(hover)).toBeLessThan(luminance(fill));
    const startClass = start.className;
    fireEvent.click(openButton());
    expect(within(dialog()).getByRole("button", { name: "开始撰写" }).className).toBe(startClass);
    first.view.unmount();

    mount({ ...PENDING, id: "h-unrecorded", unrecordedProse: "写好的一段。", lastError: { message: "那一处锁着（『青绫纸』）。" } });
    const record = within(card()).getByRole("button", { name: "加入提议列表" });
    expect(record.className).toBe(startClass);
  });

  it("「✎ 修改」带笔图标；「舍弃」；状态「已舍弃」（状态胶囊、收成一行那张卡、对话框抬头）；写好了「查看正文」", () => {
    const first = mount();
    const edit = within(card()).getByRole("button", { name: "修改" });
    expect(edit.querySelector('svg[data-icon="pen"]')).not.toBeNull();
    expect(within(card()).getByRole("button", { name: "舍弃" })).toBeInTheDocument();
    first.view.unmount();
    // 另起一个 id：前面几条展开过 `h1`，展开了哪几张这一次打开里记着（`EXPANDED`）。
    const { view } = mount({ ...PENDING, id: "h-discarded", status: "discarded" });
    expect(card().querySelector("[data-handoff-collapsed-line]")?.textContent).toBe("交接单 · 第 2 版 · 已舍弃");
    fireEvent.click(openButton());
    expect(dialog().querySelector("[data-handoff-status-label]")?.textContent).toBe("已舍弃");
    view.unmount();
    mount({ ...PENDING, status: "written", proposalItemId: "i-9" });
    expect(card().querySelector("[data-handoff-status-label]")?.textContent).toBe("写好了");
    expect(within(card()).getByRole("button", { name: "查看正文" })).toBeInTheDocument();
  });

  it("表头只留抬头：卡、对话框的表头里没有章名、段号、「插」字；收起时摘要第一行是写在哪（12px 淡色、不带段落开头）；展开 / 对话框里「写在哪」是「任务」组第一格，段落开头那几个字退成下面一行淡色小字", () => {
    // 另起一个 id：展开了哪几张这一次打开里记着（`EXPANDED`），别让后面几条从展开开始。
    mount({ ...PENDING, id: "h-head" });
    const head = card().querySelector("[data-handoff-head]") as HTMLElement;
    for (const word of ["青绫纸", "段", "插"]) expect(head.textContent, word).not.toContain(word);
    // 收起：抬头下面紧跟着的那一行就是写在哪。
    const place = head.nextElementSibling as HTMLElement;
    expect(place.getAttribute("data-handoff-place")).toBe("");
    expect(place.textContent).toBe("青绫纸 · 插在第 2 段之后");
    expect(place.className.split(/\s+/)).toEqual(expect.arrayContaining(["text-[12px]", "text-(color:--c-a0958a)"]));
    expect(card().textContent).not.toContain("信是用旧年的青绫纸封的");

    const firstCell = (root: Element) => {
      const task = root.querySelector('[data-handoff-group="task"]') as HTMLElement;
      return task.querySelector("[data-handoff-row]") as HTMLElement;
    };
    fireEvent.click(within(card()).getByRole("button", { name: "展开全部 ▾" }));
    expect(card().querySelector("[data-handoff-place]")).toBeNull();
    for (const word of ["青绫纸", "段", "插"]) expect((card().querySelector("[data-handoff-head]") as HTMLElement).textContent, word).not.toContain(word);
    for (const root of [card()]) {
      const cell = firstCell(root);
      expect(cell.getAttribute("data-handoff-row")).toBe("place");
      expect(cell.querySelector("dt")?.textContent).toBe("写在哪");
      expect(cell.querySelector("[data-handoff-where]")?.textContent).toBe("青绫纸 · 插在第 2 段之后");
      expect(cell.querySelector("[data-handoff-opening]")?.textContent).toBe("第 2 段开头：「信是用旧年的青绫纸封的。」");
    }
    fireEvent.click(openButton());
    const header = dialog().querySelector("header") as HTMLElement;
    for (const word of ["青绫纸", "段", "插"]) expect(header.textContent, word).not.toContain(word);
    const cell = firstCell(dialog());
    expect(cell.getAttribute("data-handoff-row")).toBe("place");
    expect(cell.querySelector("[data-handoff-where]")?.textContent).toBe("青绫纸 · 插在第 2 段之后");
    expect(cell.querySelector("[data-handoff-opening]")?.textContent).toBe("第 2 段开头：「信是用旧年的青绫纸封的。」");
  });

  it("写法说人话：插在最前、换掉几段、新的一章；不要「在第 2 段后插入 ·」那种拼接", () => {
    for (const [shape, place, opening] of [
      [{ after_paragraph: 0, head: "" }, "青绫纸 · 插在这一章最前面", null],
      [{ action: "replace_range", after_paragraph: null, from_paragraph: 2, to_paragraph: 4, head: "[2] 信是用旧年的青绫纸封的。" }, "青绫纸 · 换掉第 2–4 段", "第 2 段开头：「信是用旧年的青绫纸封的。」"],
      [{ action: "replace_range", after_paragraph: null, from_paragraph: 3, to_paragraph: 3 }, "青绫纸 · 换掉第 3 段", "第 3 段开头：「信是用旧年的青绫纸封的。」"],
      [{ action: "new_chapter", chapter_id: null, after_paragraph: null, title: "拆信", head: null }, "新的一章《拆信》 · 到卷外 · 排在最前", null],
    ] as const) {
      const { view } = mount({ ...PENDING, id: `h-${place}`, handoff: { ...SHEET, ...shape } as Handoff["handoff"] });
      expect(card().querySelector("[data-handoff-place]")?.textContent, place).toBe(place);
      fireEvent.click(openButton());
      const cell = dialog().querySelector('[data-handoff-row="place"]') as HTMLElement;
      expect(cell.querySelector("[data-handoff-where]")?.textContent, place).toBe(place);
      expect(cell.querySelector("[data-handoff-opening]")?.textContent ?? null, place).toBe(opening);
      view.unmount();
    }
  });

  it("没放进提议列表那一块：标题「写好了，还没放进提议列表」，原因另起一行（后端给的那一句），小字说怎么办；对话框里组名「写好的内容（还没放进提议列表）」；有它时「开始撰写」退成浅色「重新撰写」", () => {
    mount({ ...PENDING, unrecordedProse: "写好的一段。", lastError: { message: "那一处锁着（『青绫纸』）。" } });
    const block = card().querySelector("[data-handoff-unrecorded]") as HTMLElement;
    expect(block.querySelector("[data-handoff-unrecorded-line]")?.textContent).toBe("写好了，还没放进提议列表");
    expect(block.querySelector("[data-handoff-unrecorded-reason]")?.textContent).toBe("那一处锁着（『青绫纸』）。");
    expect(block.querySelector("[data-handoff-unrecorded-hint]")?.textContent).toBe("先解开锁，或者跟 AI 说换个地方，再点「加入提议列表」；也可以复制下来自己贴。");
    expect(within(card()).queryByRole("button", { name: "开始撰写" })).toBeNull();
    const rewrite = within(card()).getByRole("button", { name: "重新撰写" });
    expect(rewrite.getAttribute("title")).toBe("交给正文模型重写一遍");
    expect(rewrite.className).toBe(within(card()).getByRole("button", { name: "修改" }).className.replace(" inline-flex items-center gap-1", ""));
    fireEvent.click(openButton());
    expect(dialog().querySelector('[data-handoff-group="unrecorded"] [data-handoff-group-title]')?.textContent).toBe("写好的内容（还没放进提议列表）");
  });

  it("屏幕上扫不到「批准，开始写」「不要了」「看写好的那一条」「在第 2 段后插入」「没能加入提议列表」「改」那颗按钮（几种状态、收起展开、对话框都扫）", () => {
    const shapes: Handoff[] = [
      { ...PENDING, id: "h-p" },
      { ...PENDING, id: "h-u", unrecordedProse: "写好的一段。", lastError: { message: "只读锁定中，加不进提议列表。" } },
      { ...PENDING, id: "h-w", status: "written", proposalItemId: "i-9" },
      { ...PENDING, id: "h-d", status: "discarded" },
      { ...PENDING, id: "h-r", status: "writing" },
    ];
    const seen: string[] = [];
    for (const shape of shapes) {
      const { view } = mount(shape);
      seen.push(document.body.textContent ?? "");
      // 已舍弃的收成一行、没有「展开全部」：点卡身也切。
      fireEvent.click(within(card()).queryByRole("button", { name: /展开全部 ▾|收起 ▴/ }) ?? card());
      seen.push(document.body.textContent ?? "");
      fireEvent.click(openButton());
      seen.push(document.body.textContent ?? "");
      expect(within(dialog()).queryByRole("button", { name: "改" }), shape.id).toBeNull();
      fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));
      view.unmount();
    }
    for (const old of ["批准，开始写", "不要了", "看写好的那一条", "在第 2 段后插入", "没能加入提议列表", "批准，重新写"]) {
      for (const text of seen) expect(text, old).not.toContain(old);
    }
  });
});

const DISCARDED: Handoff = { ...PENDING, status: "discarded" };
/** 收成一行的那一行、行上那一颗「撤回」。 */
const row = () => card().querySelector("[data-handoff-collapsed]") as HTMLElement;
const tokens = (element: Element, drop: string) => element.className.split(/\s+/).filter((one) => one !== drop).sort();

describe("撤回（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」；单子 order-handoff-undo-discard B 段）", () => {
  it("已舍弃那一行行尾「撤回」：字按钮，同「查看正文」那一档；悬停「撤回放弃，回到待批准」；后面照旧是放大图标；只读锁定时照样点得了", () => {
    const written = mount({ ...PENDING, id: "h-r-written", status: "written", proposalItemId: "i-9" });
    const reveal = within(card()).getByRole("button", { name: "查看正文" });
    const revealTokens = tokens(reveal, "mt-1.5");
    written.view.unmount();

    mount({ ...DISCARDED, id: "h-r-row" }, null, { globalLock: true });
    const restore = within(row()).getByRole("button", { name: "撤回" });
    expect(restore.getAttribute("title")).toBe("撤回放弃，回到待批准");
    expect(tokens(restore, "shrink-0")).toEqual(revealTokens);
    expect(restore).toBeEnabled();
    // 从左到右「撤回」「复制」「放大」（CONTROL 10-29，单子 order-fe-copy-everywhere 开工那一段）：后两颗装在一摞里（`data-handoff-tools`）。
    expect(row().children).toHaveLength(3);
    expect(restore.previousElementSibling?.hasAttribute("data-handoff-collapsed-line")).toBe(true);
    const tools = restore.nextElementSibling as HTMLElement;
    expect([...tools.children].map((one) => one.getAttribute("aria-label"))).toEqual(["复制这张交接单", "放大看交接单"]);
    // 点它不切展开（是按钮）。
    expect(card().hasAttribute("data-expanded")).toBe(false);
  });

  it("点「撤回」调的是上层给的那一个；上层换上待批准的那一份：卡回到待批准的样子（抬头、写在哪、要完成什么、开始撰写 / 修改 / 舍弃），焦点交给抬头的放大图标", async () => {
    const { onRestore } = mountWithParent({ ...DISCARDED, id: "h-r-back" }, { ...PENDING, id: "h-r-back" });
    const restore = within(row()).getByRole("button", { name: "撤回" });
    restore.focus();
    await act(async () => fireEvent.click(restore));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(card().getAttribute("data-handoff-status")).toBe("pending");
    expect(card().getAttribute("data-handoff-version")).toBe("2");
    expect(card().querySelector("[data-handoff-collapsed]")).toBeNull();
    expect(card().querySelector("[data-handoff-status-label]")?.textContent).toBe("待批准");
    expect(card().querySelector("[data-handoff-place]")?.textContent).toBe("青绫纸 · 插在第 2 段之后");
    expect(card().querySelector("[data-handoff-goal]")).not.toBeNull();
    for (const name of ["开始撰写", "修改", "舍弃"]) expect(within(card()).getByRole("button", { name }), name).toBeEnabled();
    expect(within(card()).queryByRole("button", { name: "撤回" })).toBeNull();
    expect(document.activeElement).toBe(openButton());
  });

  it("撤回中那一颗点不了；撤不回：那一句写在那一行下面，卡照旧是已舍弃那一行", async () => {
    let answer: (result: HandoffRestore) => void = () => undefined;
    const { onRestore } = mount({ ...DISCARDED, id: "h-r-refused" }, null, {
      onRestore: () => new Promise<HandoffRestore>((resolve) => (answer = resolve)),
    });
    const restore = within(row()).getByRole("button", { name: "撤回" });
    fireEvent.click(restore);
    expect(restore).toBeDisabled();
    fireEvent.click(restore);
    expect(onRestore).toHaveBeenCalledTimes(1);
    await act(async () => answer({ kind: "refused", message: "连不上后端，没撤回。", current: null }));
    expect(card().getAttribute("data-handoff-status")).toBe("discarded");
    expect(row()).not.toBeNull();
    expect(within(card()).getByRole("status").textContent).toBe("连不上后端，没撤回。");
    expect(restore).toBeEnabled();
  });

  it("展开以后也有「撤回」（同「查看正文」那一处）；已舍弃的不画还没放进提议列表那一块（展开、对话框里都不画），撤回以后那一块跟着回来", async () => {
    const prose = { unrecordedProse: "写好的一段。", lastError: { message: "那一处锁着（『青绫纸』）。" } };
    mountWithParent({ ...DISCARDED, id: "h-r-prose", ...prose }, { ...PENDING, id: "h-r-prose", ...prose });
    fireEvent.click(card());
    expect(card().hasAttribute("data-expanded")).toBe(true);
    expect(card().querySelector("[data-handoff-unrecorded]")).toBeNull();
    expect(within(card()).queryByRole("button", { name: "加入提议列表" })).toBeNull();
    const restore = within(card()).getByRole("button", { name: "撤回" });
    expect(restore.getAttribute("title")).toBe("撤回放弃，回到待批准");
    expect(restore.className.split(/\s+/)).toContain("mt-1.5");
    fireEvent.click(openButton());
    expect(dialog().querySelector('[data-handoff-group="unrecorded"]')).toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: "关闭交接单" }));

    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "撤回" })));
    expect(card().getAttribute("data-handoff-status")).toBe("pending");
    expect(card().querySelector("[data-handoff-unrecorded-reason]")?.textContent).toBe("那一处锁着（『青绫纸』）。");
    expect(within(card()).getByRole("button", { name: "加入提议列表" })).toBeEnabled();
    expect(within(card()).getByRole("button", { name: "重新撰写" })).toBeEnabled();
    // 展开着撤回的：照旧展开（写好的内容全文）。
    expect(card().querySelector("[data-handoff-unrecorded-prose]")?.getAttribute("data-open")).toBe("true");
  });

  it("对话框里已舍弃那一张：底栏只有「撤回」（悬停同卡上）；点了框不关、焦点在框上，底栏换成开始撰写 / 修改 / 舍弃，能开始撰写", async () => {
    const { onApprove, onRestore } = mountWithParent({ ...DISCARDED, id: "h-r-dialog" }, { ...PENDING, id: "h-r-dialog" });
    fireEvent.click(openButton());
    const actions = () => [...dialog().querySelectorAll("[data-handoff-dialog-actions] button")].map((button) => button.textContent);
    expect(actions()).toEqual(["撤回"]);
    const restore = within(dialog()).getByRole("button", { name: "撤回" });
    expect(restore.getAttribute("title")).toBe("撤回放弃，回到待批准");
    restore.focus();
    await act(async () => fireEvent.click(restore));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(dialog().getAttribute("data-handoff-status")).toBe("pending");
    expect(document.activeElement).toBe(dialog());
    expect(actions()).toEqual(["开始撰写", "修改", "舍弃"]);
    expect(card().getAttribute("data-handoff-status")).toBe("pending");
    fireEvent.click(within(dialog()).getByRole("button", { name: "开始撰写" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("复制整张交接单（作者 10-28「所有交接单……都要添加一个复制全部的icon」；单子 order-fe-copy-everywhere 第 2 条）", () => {
  const WHOLE = [
    "交接单（第 2 版）",
    "写在哪：青绫纸 · 插在第 2 段之后",
    "要完成什么：沈砚拆信之前先看封口\n收在他没拆",
    "字数：约 300 字",
    "视点：沈砚",
    "出场的人：沈砚、伍长",
    "不许写的：",
    "· 不写信里写了什么",
    "· 不让伍长看见信",
    "· 不提北衙的人名",
    "要照应的前文：",
    "· 青绫纸 · 第 1–2 段",
    "· 青绫纸 · 第 5 段",
    "要保持一致的细节：",
    "· 信封是青绫纸",
    "· 灯笼在伍长手上",
    "思路：先写手上的动作\n再写他想起北衙内库",
    "拿不准的：",
    "· 领纸的簿子前文没写过",
  ].join("\n");

  const copiedBy = async (button: HTMLElement): Promise<string> => {
    vi.mocked(copyText).mockClear();
    await act(async () => fireEvent.click(button));
    expect(copyText).toHaveBeenCalledTimes(1);
    return vi.mocked(copyText).mock.calls[0][0];
  };

  it("卡上表头右侧、放大图标旁边：第一行「交接单（第 N 版）」，下面照四组的先后一格一行，一条一条的前面「· 」；点它不展开卡", async () => {
    mount({ ...PENDING, id: "h-copy-card" });
    const copy = within(card()).getByRole("button", { name: "复制这张交接单" });
    expect(copy.closest("[data-handoff-head]")).not.toBeNull();
    expect(copy.nextElementSibling).toBe(openButton());
    expect(await copiedBy(copy)).toBe(WHOLE);
    expect(card().hasAttribute("data-expanded")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("对话框表头右侧（「×」左边）也有，复制的是同一份", async () => {
    mount({ ...PENDING, id: "h-copy-dialog" });
    fireEvent.click(openButton());
    const tools = dialog().querySelector("[data-handoff-dialog-tools]") as HTMLElement;
    expect([...tools.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["复制这张交接单", "关闭交接单"]);
    expect(await copiedBy(within(tools).getByRole("button", { name: "复制这张交接单" }))).toBe(WHOLE);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("空格子不出：没填视点、出场的人、不许写的、拿不准的，那几行一行都没有", async () => {
    mount({
      ...PENDING,
      id: "h-copy-empty",
      version: 5,
      handoff: { ...SHEET, viewpoint: null, characters: [], avoid: [], notes: { ...SHEET.notes, open_questions: [] } },
    });
    const text = await copiedBy(within(card()).getByRole("button", { name: "复制这张交接单" }));
    expect(text.split("\n")[0]).toBe("交接单（第 5 版）");
    for (const gone of ["视点：", "出场的人：", "不许写的：", "拿不准的："]) expect(text, gone).not.toContain(gone);
    expect(text).toContain("要照应的前文：\n· 青绫纸 · 第 1–2 段");
  });
});

describe("一打开焦点在「×」上（CONTROL 10-29，单子 order-fe-copy-everywhere-fix1 第 2 条）", () => {
  /** 表头多了「复制」、排在「×」前面：焦点给框里第一个能按的，一打开回车就是复制。Tab 的先后照旧（「复制」在「×」前面）。 */
  it("放大图标开、卡上「修改」开、已舍弃那一张开：焦点都在「×」上，不在「复制」上；Tab 先后照旧", () => {
    for (const [handoff, open] of [
      [{ ...PENDING, id: "h-focus-view" }, () => fireEvent.click(openButton())],
      [{ ...PENDING, id: "h-focus-edit" }, () => fireEvent.click(within(card()).getByRole("button", { name: "修改" }))],
      [{ ...PENDING, id: "h-focus-discarded", status: "discarded" as const }, () => fireEvent.click(openButton())],
    ] as const) {
      const { view } = mount(handoff);
      open();
      const close = within(dialog()).getByRole("button", { name: "关闭交接单" });
      expect(document.activeElement, handoff.id).toBe(close);
      const header = [...(dialog().querySelector("header") as HTMLElement).querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
      expect(header, handoff.id).toEqual(["复制这张交接单", "关闭交接单"]);
      view.unmount();
    }
  });
});
