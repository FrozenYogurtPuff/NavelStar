import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveColorVars } from "../colorVars.testkit";
import type { ModeChange, ModeChoice, RoundMode } from "../api/aiMode";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import { CollabRound, type RoundLookups } from "./CollabRound";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { ModeMenu } from "./ModeMenu";
import { mergeModeChanges, modeChangesBeforeRounds } from "./modeChanges";
import type { Round } from "./rounds";

/*
  三个模式（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第十一节；单子 order-fe-ai-modes）的界面那几样：

  - 协作框左下角那个下拉（`ModeMenu`）：第一层三项、「允许修改」的两个子选项、收起时四种字、直接点「允许修改」沿用上一次那一种、子菜单点得开也按得开；
  - 气泡上那一档（第 4 条）：四种取值加 `null`；
  - 换档那一行插在哪两轮之间（第 5 条）。

  **字一律写死**（不从 `MODE_LABEL` 读）：常量写错了，照常量读的断言跟着一起错、照样绿。会话那一格（乐观换、写坏放回去）在 `ai-mode.test.tsx`；全自动模式
  停了回到原来那一档在 `auto-mode.test.tsx`；交接单「谁批的」在 `handoffThread.test.tsx`；走真后端的在 e2e `ai-modes.spec.ts`。
*/

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// 下拉
// ---------------------------------------------------------------------------

function menu(value: ModeChoice, props: Partial<Parameters<typeof ModeMenu>[0]> = {}) {
  const onChoose = vi.fn<(choice: ModeChoice) => void>();
  render(<ModeMenu value={value} editMode="review" onChoose={onChoose} {...props} />);
  return onChoose;
}

const trigger = () => screen.getByRole("button", { name: /^AI 模式：/ });
const popover = () => screen.getByRole("menu", { name: "AI 模式" });
const submenu = () => screen.queryByRole("menu", { name: "允许修改" });
const row = (which: "readonly" | "edit" | "auto") => popover().querySelector<HTMLElement>(`[data-mode-item="${which}"]`) as HTMLElement;
const sub = (which: "review" | "continuous") => document.querySelector<HTMLElement>(`[data-mode-sub="${which}"]`) as HTMLElement;

describe("左下角那个下拉", () => {
  it.each([
    ["readonly", "只读锁定"],
    ["review", "允许修改·复核"],
    ["continuous", "允许修改·连贯"],
    ["auto", "全自动模式"],
  ] as const)("收起时按钮上的字：%s 是「%s」", (value, label) => {
    menu(value);
    expect(trigger().querySelector("[data-mode-label]")?.textContent).toBe(label);
    expect(trigger()).toHaveAccessibleName(`AI 模式：${label}`);
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("点开：第一层三项、每项下面一行小字，停在哪一档那一项是选中的；子菜单先收着", () => {
    menu("continuous");
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    const items = within(popover()).getAllByRole("menuitemradio");
    expect(items.map((item) => item.getAttribute("data-mode-item"))).toEqual(["readonly", "edit", "auto"]);
    expect(row("readonly").textContent).toBe("只读锁定AI 只能阅读、讨论，不能发起修改");
    expect(row("edit").textContent).toBe("允许修改AI 可以阅读、讨论并发起修改");
    expect(row("auto").textContent).toBe("全自动模式设置目标，AI 自主决策撰写小说");
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(submenu()).toBeNull();
  });

  it("「允许修改」那一行的小字固定一句，不跟上一次选的那一种变（作者 10-27）；直接点照旧换到上一次那一种", () => {
    const onChoose = menu("readonly", { editMode: "continuous" });
    fireEvent.click(trigger());
    expect(row("edit").textContent).toBe("允许修改AI 可以阅读、讨论并发起修改");
    fireEvent.click(within(row("edit")).getByText("允许修改"));
    expect(onChoose.mock.calls).toEqual([["continuous"]]);
  });

  it("点 › 展开子菜单：两项「正文需复核」「连贯修改」各带一行小字，不选；再点一下还开着（只开不收）", () => {
    const onChoose = menu("review");
    fireEvent.click(trigger());
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    expect(onChoose).not.toHaveBeenCalled();
    const opened = submenu();
    expect(opened).not.toBeNull();
    const subs = within(opened as HTMLElement).getAllByRole("menuitemradio");
    expect(subs.map((item) => item.textContent)).toEqual([
      "正文需复核AI 提供交接单，经你审核通过后修改正文",
      "连贯修改AI 提供交接单，无需批准即可发起修改正文提议",
    ]);
    expect(subs.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(row("edit")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    expect(submenu()).not.toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("鼠标挪到 › 上再点（触屏点一下也是这个次序）：指上去那一下展开，紧跟着的点击不把它收回去", () => {
    const onChoose = menu("review");
    fireEvent.click(trigger());
    const toggle = row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement;
    fireEvent.pointerEnter(row("edit"));
    expect(submenu()).not.toBeNull();
    fireEvent.click(toggle);
    expect(submenu()).not.toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("子菜单里点「连贯修改」：选的是 continuous，整个收起", () => {
    const onChoose = menu("readonly");
    fireEvent.click(trigger());
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    fireEvent.click(sub("continuous"));
    expect(onChoose.mock.calls).toEqual([["continuous"]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("指到「允许修改」上也展开子菜单；指到别的项收起", () => {
    menu("review");
    fireEvent.click(trigger());
    fireEvent.pointerEnter(row("edit"));
    expect(submenu()).not.toBeNull();
    fireEvent.pointerEnter(row("auto"));
    expect(submenu()).toBeNull();
  });

  it.each([
    ["review", "review"],
    ["continuous", "continuous"],
  ] as const)("直接点「允许修改」（不点 ›）：换到上一次选的那一种（editMode = %s → 选 %s）", (editMode, chosen) => {
    const onChoose = menu("readonly", { editMode });
    fireEvent.click(trigger());
    fireEvent.click(within(row("edit")).getByText("允许修改"));
    expect(onChoose.mock.calls).toEqual([[chosen]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("点「只读锁定」「全自动模式」各选各的", () => {
    const onChoose = menu("review");
    fireEvent.click(trigger());
    fireEvent.click(row("readonly"));
    fireEvent.click(trigger());
    fireEvent.click(row("auto"));
    expect(onChoose.mock.calls).toEqual([["readonly"], ["auto"]]);
  });

  it("键盘：↑ 打开、焦点落在现在那一档；↑ ↓ 走一层；在「允许修改」上按 → 展开子菜单、焦点进去；↓ 换一项、Enter 选；焦点回到按钮", () => {
    const onChoose = menu("review");
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "ArrowUp" });
    expect(popover()).toBeInTheDocument();
    expect(row("edit")).toHaveFocus();
    fireEvent.keyDown(row("edit"), { key: "ArrowDown" });
    expect(row("auto")).toHaveFocus();
    fireEvent.keyDown(row("auto"), { key: "ArrowDown" });
    expect(row("readonly")).toHaveFocus();
    fireEvent.keyDown(row("readonly"), { key: "ArrowDown" });
    expect(row("edit")).toHaveFocus();
    expect(submenu()).toBeNull();
    fireEvent.keyDown(row("edit"), { key: "ArrowRight" });
    expect(submenu()).not.toBeNull();
    expect(sub("review")).toHaveFocus();
    fireEvent.keyDown(sub("review"), { key: "ArrowDown" });
    expect(sub("continuous")).toHaveFocus();
    fireEvent.keyDown(sub("continuous"), { key: "Enter" });
    expect(onChoose.mock.calls).toEqual([["continuous"]]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("键盘：子菜单里按 ← 退回「允许修改」那一行；Esc 先收子菜单、再收整个，什么都不选", () => {
    const onChoose = menu("continuous");
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    fireEvent.keyDown(row("edit"), { key: "ArrowRight" });
    // 正停在连贯修改：展开时焦点落在它上面。
    expect(sub("continuous")).toHaveFocus();
    fireEvent.keyDown(sub("continuous"), { key: "ArrowLeft" });
    expect(submenu()).toBeNull();
    expect(row("edit")).toHaveFocus();
    fireEvent.keyDown(row("edit"), { key: "ArrowRight" });
    expect(submenu()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(submenu()).toBeNull();
    expect(popover()).toBeInTheDocument();
    expect(row("edit")).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("键盘：在「允许修改」那一行按 Enter 是直接点它（沿用上一次那一种）", () => {
    const onChoose = menu("readonly", { editMode: "continuous" });
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    expect(row("readonly")).toHaveFocus();
    fireEvent.keyDown(row("readonly"), { key: "ArrowDown" });
    fireEvent.keyDown(row("edit"), { key: "Enter" });
    expect(onChoose.mock.calls).toEqual([["continuous"]]);
  });

  it("点到外面收起来，什么都不选", () => {
    const onChoose = menu("review");
    fireEvent.click(trigger());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("全自动模式在跑：按钮灰着，悬停说怎么停；点不开", () => {
    menu("auto", { disabled: true, disabledTitle: "全自动模式进行中，可点击右下角的停止按钮停止。" });
    expect(trigger()).toBeDisabled();
    expect(trigger()).toHaveAttribute("title", "全自动模式进行中，可点击右下角的停止按钮停止。");
    fireEvent.click(trigger());
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

/*
  样子（作者 10-27：「没有质感，不要加边框，而且不同模式请使用不同 icon」「> 的弯曲程度和字体太小了，改变icon」；单子 order-fe-mode-menu-polish）。
  图标按 `data-icon` 认、写死名字；边框按类名认（`border*` / `ring*` / `outline*`，带不带 `hover:` 这类前缀都算）。只有键盘焦点那一圈
  （`focus-visible:` 打头）不算：那是给键盘的人看焦点在哪，平时不画；`outline-none` 是把浏览器那一圈蓝框拿掉，也不算。
*/
const iconOf = (scope: Element) => scope.querySelector("svg[data-icon]")?.getAttribute("data-icon") ?? null;
const borderClasses = (element: Element) =>
  [...element.classList].filter((name) => {
    const variants = name.split(":").slice(0, -1);
    const base = name.split(":").at(-1)?.replace(/^!/, "") ?? "";
    if (variants.includes("focus-visible") || base === "outline-none") return false;
    return /^(?:border|ring|outline)(?:-|$)/.test(base);
  });

describe("下拉的样子", () => {
  it.each([
    ["readonly", "lock"],
    ["review", "pen-review"],
    ["continuous", "pen-continuous"],
    ["auto", "sparkle"],
  ] as const)("收起时 %s 的图标是 %s", (value, icon) => {
    menu(value);
    expect(iconOf(trigger())).toBe(icon);
  });

  it("四档收起时的图标两两不一样；菜单里五样（只读锁定、允许修改、正文需复核、连贯修改、全自动模式）也两两不一样", () => {
    const collapsed = (["readonly", "review", "continuous", "auto"] as const).map((value) => {
      const view = render(<ModeMenu value={value} editMode="review" onChoose={() => {}} />);
      const found = iconOf(view.container.querySelector("[data-mode-trigger]") as Element);
      view.unmount();
      return found;
    });
    expect(new Set(collapsed).size).toBe(4);

    menu("review");
    fireEvent.click(trigger());
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    const inMenu = [iconOf(row("readonly")), iconOf(row("edit")), iconOf(sub("review")), iconOf(sub("continuous")), iconOf(row("auto"))];
    expect(inMenu).toEqual(["lock", "pen", "pen-review", "pen-continuous", "sparkle"]);
    expect(new Set(inMenu).size).toBe(5);
  });

  it.each(["readonly", "review", "continuous", "auto"] as const)("%s：收起的按钮不画边框；展开的菜单、子菜单也不画边框", (value) => {
    menu(value);
    expect(borderClasses(trigger())).toEqual([]);
    fireEvent.click(trigger());
    expect(borderClasses(popover())).toEqual([]);
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    expect(borderClasses(submenu() as HTMLElement)).toEqual([]);
  });

  it("「允许修改」那一行右边是画的箭头（svg），不是打出来的 `›`；整个菜单里没有那个字符", () => {
    menu("review");
    fireEvent.click(trigger());
    const toggle = row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement;
    expect(toggle.querySelector("svg")).not.toBeNull();
    expect(toggle.textContent).toBe("");
    expect(popover().textContent).not.toContain("›");
  });

  it.each([
    ["readonly", "readonly"],
    ["auto", "auto"],
  ] as const)("现在这一档打对勾：停在 %s，只有那一行有", (value, item) => {
    menu(value);
    fireEvent.click(trigger());
    const checks = [...popover().querySelectorAll("[data-mode-check]")];
    expect(checks).toHaveLength(1);
    expect(checks[0].closest("[data-mode-item]")?.getAttribute("data-mode-item")).toBe(item);
  });

  it("停在连贯修改：第一层「允许修改」那一行右边是箭头不打对勾，对勾打在子菜单里「连贯修改」那一项", () => {
    menu("continuous", { editMode: "continuous" });
    fireEvent.click(trigger());
    expect(row("edit").querySelector("[data-mode-check]")).toBeNull();
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    expect(sub("continuous").querySelector("[data-mode-check]")).not.toBeNull();
    expect(sub("review").querySelector("[data-mode-check]")).toBeNull();
  });

  /*
    作者 10-27 改：「正文需复核，是笔右下角一个黄点；连贯修改是笔右下角一个绿点」——同一支墨色笔，靠点分；第一层「允许修改」是不带点的笔。
    点的颜色按 `fill` 认（真浏览器里算出来的那一份在 e2e `ai-modes.spec.ts`）。
  */
  // ~~`getAttribute("fill")`~~：颜色收成了调色板（主题第 1 段），点的颜色写在 `style.fill` 上（`var(--c-…)`），换回默认主题下的值再比。
  const dotFill = (scope: Element) => {
    const fill = scope.querySelector<SVGElement>("[data-mode-dot]")?.style.fill;
    return fill === undefined || fill === "" ? null : resolveColorVars(fill);
  };

  it("两档同一支笔、靠右下角的点分：复核暖黄、连贯绿；第一层「允许修改」那支笔没有点；收起的按钮上也是这两个点", () => {
    menu("review");
    expect(dotFill(trigger())).toBe("#e2a81f");
    fireEvent.click(trigger());
    expect(row("edit").querySelector("[data-mode-dot]")).toBeNull();
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    expect(dotFill(sub("review"))).toBe("#e2a81f");
    expect(dotFill(sub("continuous"))).toBe("#3f9a6b");
    // 笔是同一支：去掉点以后两个图标的笔画一模一样，也和第一层那支一样。
    const strokes = (scope: Element) => [...scope.querySelectorAll("svg[data-icon] path")].map((path) => path.getAttribute("d"));
    expect(strokes(sub("review"))).toEqual(strokes(row("edit")));
    expect(strokes(sub("continuous"))).toEqual(strokes(row("edit")));
    const view = render(<ModeMenu value="continuous" editMode="continuous" onChoose={() => {}} />);
    expect(dotFill(view.container.querySelector("[data-mode-trigger]") as Element)).toBe("#3f9a6b");
  });

  it.each([
    ["review", "text-(color:--c-e2a81f)"],
    ["continuous", "text-(color:--c-3f9a6b)"],
  ] as const)("停在 %s：子菜单里那一项名字墨色加粗，对勾跟点的颜色（%s）", (value, check) => {
    menu(value, { editMode: value });
    fireEvent.click(trigger());
    fireEvent.click(row("edit").querySelector("[data-mode-sub-toggle]") as HTMLElement);
    const name = sub(value).querySelector("[data-mode-name]") as HTMLElement;
    expect(name.classList).toContain("font-semibold");
    expect(name.classList).toContain("text-(color:--c-4a4540)");
    expect(sub(value).querySelector("[data-mode-check]")?.classList).toContain(check);
  });

  it("只读锁定时按钮一直铺淡琥珀底；别的几档平时不铺底", () => {
    menu("readonly");
    expect(trigger().classList).toContain("bg-(color:--c-fbf1df)");
    for (const value of ["review", "continuous", "auto"] as const) {
      const view = render(<ModeMenu value={value} editMode="review" onChoose={() => {}} />);
      const button = view.container.querySelector("[data-mode-trigger]") as HTMLElement;
      expect([...button.classList].filter((name) => name.startsWith("bg-"))).toEqual([]);
      view.unmount();
    }
  });

  it("全自动模式跑着：四角星慢慢闪；没跑时不闪", () => {
    const view = render(<ModeMenu value="auto" editMode="review" onChoose={() => {}} />);
    expect(view.container.querySelector("[data-mode-trigger] .motion-safe\\:animate-pulse")).toBeNull();
    view.unmount();
    menu("auto", { disabled: true, disabledTitle: "全自动模式进行中，可点击右下角的停止按钮停止。" });
    const glyph = trigger().querySelector("svg[data-icon='sparkle']")?.parentElement as HTMLElement;
    expect(glyph.classList).toContain("motion-safe:animate-pulse");
  });
});

// ---------------------------------------------------------------------------
// 气泡上那一档
// ---------------------------------------------------------------------------

const LOOKUPS: RoundLookups = {
  lookupChapterName: () => null,
  lookupTimePointTitle: () => null,
  lookupCardLabel: () => null,
  lookupBeatTitle: () => null,
  lookupPlanNodeDescendantCount: () => null,
};

function storedRound(mode: RoundMode | null): Round {
  return {
    id: "r1",
    question: "这一章和前面对得上吗？",
    contextText: null,
    segments: [{ kind: "text", text: "对得上。" }],
    tools: [],
    answer: "对得上。",
    answerUnavailable: false,
    running: false,
    createdAt: null,
    focus: null,
    source: "stored",
    mode,
  };
}

const head = () => document.querySelector("[data-round-head]") as HTMLElement;

describe("气泡上那一档", () => {
  it.each([
    ["readonly", "第 2 轮 · 只读锁定"],
    ["review", "第 2 轮 · 允许修改·复核"],
    ["continuous", "第 2 轮 · 允许修改·连贯"],
  ] as const)("%s：抬头那一行后面跟一格「%s」，同那一行一样大、一样淡", (mode, text) => {
    render(<CollabRound round={storedRound(mode)} ordinal={2} nowTimeId={null} lookups={LOOKUPS} />);
    expect(head().querySelector(`[data-round-mode="${mode}"]`)).not.toBeNull();
    expect(head().textContent).toBe(text);
  });

  it("auto：照旧「AI 自动 · 第 N 步」，抬头上不另标", () => {
    render(<CollabRound round={storedRound("auto")} ordinal={2} nowTimeId={null} lookups={LOOKUPS} auto={{ step: 3, line: null }} />);
    expect(head().querySelector("[data-round-mode]")).toBeNull();
    expect(head().textContent).toBe("第 2 轮");
    expect(document.querySelector("[data-auto-head]")?.textContent).toBe("AI 自动 · 第 3 步");
  });

  it("auto、那一轮没带步数（`round.auto` 认不出）：抬头上也不标「全自动模式」，同那一轮气泡上的一样不另起一种说法", () => {
    render(<CollabRound round={storedRound("auto")} ordinal={2} nowTimeId={null} lookups={LOOKUPS} />);
    expect(head().querySelector("[data-round-mode]")).toBeNull();
    expect(head().textContent).toBe("第 2 轮");
  });

  it("null（旧轮、老后端）：什么都不标", () => {
    render(<CollabRound round={storedRound(null)} ordinal={2} nowTimeId={null} lookups={LOOKUPS} />);
    expect(head().querySelector("[data-round-mode]")).toBeNull();
    expect(head().textContent).toBe("第 2 轮");
  });
});

// ---------------------------------------------------------------------------
// 换档那一行
// ---------------------------------------------------------------------------

const T = (minute: number, suffix = "+00:00") => `2026-10-27T10:${String(minute).padStart(2, "0")}:00${suffix}`;
const change = (at: string, from: ModeChange["from"], to: ModeChange["to"]): ModeChange => ({ at, from, to });
const rounds = (...minutes: (number | null)[]) => minutes.map((minute) => ({ createdAt: minute === null ? null : T(minute) }));

describe("换档那一行插在哪", () => {
  it("落在两轮之间的画在后一轮前面；正好在后一轮那一刻的算后一轮之前（前闭后开）；第一轮之前、最后一轮之后的不画", () => {
    const placed = modeChangesBeforeRounds(rounds(0, 5, 10), [
      change(T(0), "review", "continuous"),
      change(T(2), "continuous", "readonly"),
      change(T(5), "readonly", "review"),
      change(T(7), "review", "continuous"),
      change(T(10), "continuous", "review"),
      change("2026-10-27T09:59:00+00:00", "readonly", "review"),
      change(T(11), "review", "readonly"),
    ]);
    expect([...placed.keys()]).toEqual([1, 2]);
    expect(placed.get(1)?.map((one) => `${one.from}>${one.to}`)).toEqual(["review>continuous", "continuous>readonly"]);
    expect(placed.get(2)?.map((one) => `${one.from}>${one.to}`)).toEqual(["readonly>review", "review>continuous"]);
  });

  it("哪一轮的时刻不知道：那一轮两边都不插，不编一个位置", () => {
    const placed = modeChangesBeforeRounds(rounds(0, null, 10), [change(T(2), "review", "continuous"), change(T(7), "continuous", "review")]);
    expect(placed.size).toBe(0);
  });

  it("两份并起来：同一刻同一对档算一次（比的是时刻，不是那串字），按时刻排", () => {
    const merged = mergeModeChanges(
      [change(T(7), "continuous", "review"), change(T(2), "review", "continuous")],
      [change("2026-10-27T10:02:00.000Z", "review", "continuous"), change(T(4), "continuous", "readonly")],
    );
    expect(merged.map((one) => `${one.from}>${one.to}`)).toEqual(["review>continuous", "continuous>readonly", "continuous>review"]);
  });
});

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const THREAD = threadIdForFocus(FOCUS);

const MODEL_SETTINGS = {
  models: [{ qualified: "p1:chat-big", profileId: "p1", providerName: "桩", model: "chat-big" }],
  model: "p1:chat-big",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: null,
  profiles: [
    {
      id: "p1", name: "桩", baseUrl: "http://127.0.0.1:9/v1", apiKey: { configured: false, hint: null },
      enabledModels: ["chat-big"], availableModels: ["chat-big"], keyless: true, enabled: true, protocol: "openai",
    },
  ],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 库里那条对话：三轮（10:00、10:05、10:10），带两次换档（10:02 复核 → 连贯、10:07 连贯 → 复核）。 */
function stubThread(modeChanges: ModeChange[]) {
  const said = (id: string, minute: number, mode: RoundMode) => ({
    id,
    userMessage: `第 ${id} 句`,
    contextText: "",
    segments: [{ kind: "text", text: `回 ${id}` }],
    assistantText: `回 ${id}`,
    createdAt: T(minute),
    mode,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.endsWith("/handoffs")) return json(200, []);
      if (url.includes("/agent/threads/")) {
        return json(200, {
          threadId: THREAD,
          focus: FOCUS,
          rounds: [said("r1", 0, "review"), said("r2", 5, "continuous"), said("r3", 10, "review")],
          modeChanges,
        });
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
}

function renderThread(props: Partial<Parameters<typeof CollabThread>[0]> = {}) {
  return render(
    <CollabThread
      focus={FOCUS}
      threadId={THREAD}
      contextText=""
      includeRecap
      nowTimeId={null}
      lookupChapterName={() => null}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => undefined}
      {...props}
    />,
  );
}

/** 屏幕上从上到下：每一轮记成 `round:<下标>`，每一行换档记成 `change:<from>><to>`。 */
const order = () =>
  [...document.querySelectorAll("[data-round-index], [data-mode-change]")].map((node) =>
    node.hasAttribute("data-mode-change") ? `change:${node.getAttribute("data-mode-change")}` : `round:${node.getAttribute("data-round-index")}`,
  );

describe("换档那一行画在对话里", () => {
  it("库里那条对话带的两次换档：各画在它落进的那两轮之间，字是「从「A」换到「B」」", async () => {
    stubThread([change(T(2), "review", "continuous"), change(T(7), "continuous", "review")]);
    renderThread();
    await waitFor(() => expect(document.querySelectorAll("[data-round-index]")).toHaveLength(3));
    expect(order()).toEqual(["round:0", "change:review>continuous", "round:1", "change:continuous>review", "round:2"]);
    expect([...document.querySelectorAll("[data-mode-change]")].map((node) => node.textContent)).toEqual([
      "从「允许修改·复核」换到「允许修改·连贯」",
      "从「允许修改·连贯」换到「允许修改·复核」",
    ]);
  });

  it("本次会话里刚换的（会话那一份）和库里那一份是同一次：只画一行；会话里另有一次落在第 1、2 轮之间的也画上", async () => {
    stubThread([change(T(7), "continuous", "review")]);
    renderThread({
      modeChanges: [change("2026-10-27T10:07:00.000Z", "continuous", "review"), change(T(3), "review", "readonly")],
    });
    await waitFor(() => expect(document.querySelectorAll("[data-round-index]")).toHaveLength(3));
    await act(async () => {});
    expect(order()).toEqual(["round:0", "change:review>readonly", "round:1", "change:continuous>review", "round:2"]);
  });

  it("每一轮抬头上照存下的那一档标", async () => {
    stubThread([]);
    renderThread();
    await waitFor(() => expect(document.querySelectorAll("[data-round-index]")).toHaveLength(3));
    expect([...document.querySelectorAll("[data-round-mode]")].map((node) => node.textContent)).toEqual([
      "允许修改·复核",
      "允许修改·连贯",
      "允许修改·复核",
    ]);
  });
});
