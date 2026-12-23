import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 侧栏收着时那一条竖条里各页交的条目（作者 11-21，单子 order-sidebar-strip 第 3 步 + 第 5 步的设置，PLAN 第 1.2 / 1.4 / 1.5 / 1.9 节）：故事线、时间轴、
 * 时序图、设置。接在真的工作台上（图标栏点开那一页、收起侧栏），问：
 * - 条目对：图标、那一个字、悬停 / 读屏的全名、当前那一条、分隔线画在哪；
 * - 点了同点那一行（展开回去，那一行是选中的那一行）；
 * - 分段照着、文字筛选不照（收起前框里留着字，竖条不少几条）。
 * 历史、调试两页那几条在 `history/HistoryPanel.test.tsx`、`debug/DebugPage.test.tsx`；真浏览器那几条在 e2e `sidebar-strip.spec.ts`。
 */

const railButton = (key: string) => document.querySelector<HTMLElement>(`[data-icon-rail] [data-rail-item="${key}"]`)!;
const strip = () => document.querySelector<HTMLElement>("[data-list-strip]");
const listColumn = () => document.querySelector<HTMLElement>("[data-list-column]")!;
const chips = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
const keys = () => chips().map((one) => one.dataset.stripItem);
/** 那一颗下面那一个字（图标有的是字形，`textContent` 会连着它）。 */
const markOf = (one: Element) => one.lastElementChild?.textContent ?? "";
const marks = () => chips().map(markOf);
const titles = () => chips().map((one) => one.title);
const current = () => chips().filter((one) => one.getAttribute("aria-current") === "true").map((one) => one.title);
const chip = (title: string) => {
  const found = chips().find((one) => one.title === title);
  if (found === undefined) throw new Error(`竖条里没有「${title}」：${titles().join("、")}`);
  return found;
};
/** 条目和细线的先后：细线写「—」，条目写那一个字。 */
const sequence = () =>
  [...strip()!.querySelectorAll("[data-strip-item], [data-strip-break]")].map((one) => (one.hasAttribute("data-strip-break") ? "—" : markOf(one)));
/** 那一颗画的是什么：图标（`data-icon`；文件夹那一枚没有记号，认它的路径）、圆点（`dot:` + 颜色）。 */
function iconOf(one: HTMLElement): string {
  const dot = one.querySelector<HTMLElement>("[data-strip-dot]");
  if (dot !== null) return `dot:${dot.style.backgroundColor}`;
  const svg = one.querySelector("svg");
  const named = svg?.getAttribute("data-icon");
  if (named !== null && named !== undefined) return named;
  if (svg?.querySelector("path")?.getAttribute("d")?.startsWith("M1.9 4.4") === true) return "folder";
  return one.firstElementChild?.textContent ?? "";
}

function open() {
  window.localStorage.clear();
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}
/** 图标栏点那一页（在正在操作的那一组新开一份，列表栏跟它）。 */
const go = (key: string) => fireEvent.click(railButton(key));
function collapse() {
  fireEvent.click(within(document.querySelector<HTMLElement>("[data-book-title-row]")!).getByRole("button", { name: "收起侧栏" }));
  expect(strip()).not.toBeNull();
}
function expand() {
  act(() => {
    fireEvent.click(within(strip()!).getByRole("button", { name: "展开侧栏" }));
  });
  expect(strip()).toBeNull();
}

afterEach(() => window.localStorage.clear());

describe("故事线", () => {
  it("「全部」一条（故事线图标、字「全」）+ 一道线 + 每条线一条（线色圆点、线名头一个字）；当前是「全部」；筛选框里的字不照；点一条线同点那一行，再点「全部」回去", () => {
    open();
    go("tree");
    fireEvent.change(within(listColumn()).getByLabelText("筛选故事线"), { target: { value: "北衙" } });
    expect(within(listColumn()).queryByRole("button", { name: /^主线/ })).toBeNull();
    collapse();
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：故事线");
    expect(marks()).toEqual(["全", "主", "北"]);
    expect(titles()).toEqual(["全部", "主线", "北衙旧案"]);
    expect(sequence()).toEqual(["全", "—", "主", "北"]);
    expect(chips().map(iconOf)).toEqual(["rail-lines", "dot:rgb(180, 83, 9)", "dot:rgb(15, 118, 110)"]);
    expect(current()).toEqual(["全部"]);

    fireEvent.click(chip("北衙旧案"));
    expect(current()).toEqual(["北衙旧案"]);
    expand();
    // 展开回去：框里的字还在，「北衙旧案」那一行亮着、「全部」不亮。
    expect(within(listColumn()).getByLabelText("筛选故事线")).toHaveValue("北衙");
    expect(within(listColumn()).getByRole("button", { name: /^北衙旧案/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(listColumn()).getByRole("button", { name: /^全部/ })).toHaveAttribute("aria-pressed", "false");

    collapse();
    fireEvent.click(chip("全部"));
    expect(current()).toEqual(["全部"]);
    expand();
    expect(within(listColumn()).getByRole("button", { name: /^全部/ })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("时间轴", () => {
  const rowIds = () => [...listColumn().querySelectorAll<HTMLElement>("[data-row-id]")].map((one) => one.dataset.rowId);
  const segment = (label: string) => fireEvent.click(within(listColumn()).getByRole("button", { name: label }));

  it("文件夹、时间点各一条（文件夹图标 / 时间轴图标，名字头一个字），不缩进、悬停带路径；最外一层每个文件夹前一道线；和展开时（框里没字）那几行一样", () => {
    open();
    go("timeline");
    const expanded = rowIds();
    collapse();
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：时间轴");
    expect(keys()).toEqual(expanded);
    expect(keys()).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "t3", "t4", "t5", "sf4"]);
    expect(marks()).toEqual(["入", "三", "卷", "入", "名", "青", "青", "南", "结", "卷"]);
    expect(chips().map(iconOf)).toEqual(["folder", "rail-timeline", "folder", "rail-timeline", "rail-timeline", "folder", "rail-timeline", "rail-timeline", "rail-timeline", "folder"]);
    expect(chip("卷一 · 青绫 / 青绫案发 / 青绫抵司").dataset.stripItem).toBe("t3");
    expect(chip("入司之前 / 三年前").dataset.stripItem).toBe("t0");
    // 细线：最外一层的文件夹前面（第一条前面不画）。
    expect(sequence()).toEqual(["入", "三", "—", "卷", "入", "名", "青", "青", "南", "结", "—", "卷"]);
  });

  it("分段照着、筛选框不照：每一档收起后竖条 = 那一档框里没字时展开的那几行；框里有字收起，竖条照样是全量", () => {
    open();
    go("timeline");
    for (const label of ["有节点", "有快照", "无引用", "全部"]) {
      segment(label);
      const expanded = rowIds();
      fireEvent.change(within(listColumn()).getByLabelText("筛选时间点"), { target: { value: "青绫" } });
      expect(rowIds()).not.toEqual(expanded);
      collapse();
      expect(keys(), `「${label}」那一档`).toEqual(expanded);
      expand();
      expect(within(listColumn()).getByLabelText("筛选时间点")).toHaveValue("青绫");
      fireEvent.change(within(listColumn()).getByLabelText("筛选时间点"), { target: { value: "" } });
    }
  });

  it("点一个时间点：选中它（当前那一条、展开回去那一行选中）；点一个文件夹：收 / 开它并选中，收着时它里面的不进竖条，同展开时", () => {
    open();
    go("timeline");
    collapse();
    fireEvent.click(chip("卷一 · 青绫 / 名册被点"));
    expect(current()).toEqual(["卷一 · 青绫 / 名册被点"]);
    fireEvent.click(chip("卷一 · 青绫 / 青绫案发"));
    expect(current()).toEqual(["卷一 · 青绫 / 青绫案发"]);
    expect(keys()).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "sf4"]);
    expand();
    expect(rowIds()).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "sf4"]);
    expect(listColumn().querySelector('[data-row-id="sf3"] button')).toHaveClass("bg-(color:--c-fffdf9)");
    collapse();
    fireEvent.click(chip("卷一 · 青绫 / 青绫案发"));
    expect(keys()).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "t3", "t4", "t5", "sf4"]);
  });
});

describe("时序图", () => {
  it("每条线一条（线色圆点、线名头一个字），没有分隔线；当前是选中的线；「筛选故事线」不照；点了同点那一行", () => {
    open();
    go("chronology");
    fireEvent.change(within(listColumn()).getByLabelText("筛选故事线"), { target: { value: "主" } });
    expect(listColumn().querySelector('[data-chronology-line="l2"]')).toBeNull();
    collapse();
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：时序图");
    expect(sequence()).toEqual(["主", "北"]);
    expect(titles()).toEqual(["主线", "北衙旧案"]);
    expect(chips().map(iconOf)).toEqual(["dot:rgb(180, 83, 9)", "dot:rgb(15, 118, 110)"]);
    expect(current()).toEqual(["主线"]);
    fireEvent.click(chip("北衙旧案"));
    expect(current()).toEqual(["北衙旧案"]);
    expand();
    fireEvent.change(within(listColumn()).getByLabelText("筛选故事线"), { target: { value: "" } });
    expect(listColumn().querySelector('[data-chronology-line="l2"]')).toHaveAttribute("aria-pressed", "true");
    expect(listColumn().querySelector('[data-chronology-line="l1"]')).toHaveAttribute("aria-pressed", "false");
  });
});

describe("设置", () => {
  it("每一类一条（那一类的图标、类名头一个字），「本书」「通用」之间一道线；当前是开着的那一类；搜索框不照；点了同点那一行", () => {
    open();
    go("settings");
    fireEvent.change(within(listColumn()).getByLabelText("搜索设置"), { target: { value: "外观" } });
    expect(listColumn().querySelector('[data-settings-category="model"]')).toBeNull();
    collapse();
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：设置");
    // 「在 AI 工具里连接」那一类竖条上是「连」（`SettingsCategory.mark`，头一个字「在」看不出是什么）。
    // 「关于」排在通用那一组最后（EXP-BATCH46 第 2 条）。
    // 「快捷键」（FINDWRITE 第 6 节）排在「作品文件夹」后面、「开发者」前面。
    // 「用量」（EXPORTUSE 第 2 节）排在「作品文件夹」后面、「快捷键」前面。
    expect(sequence()).toEqual(["写", "—", "外", "正", "模", "连", "技", "智", "作", "用", "快", "开", "关"]);
    // 「在 AI 工具里连接」紧跟「模型」（MCP 第一步 1b）。
    expect(titles()).toEqual(["写作守则", "外观", "正文排版", "模型", "在 AI 工具里连接", "技能", "智能体人设", "作品文件夹", "用量", "快捷键", "开发者", "关于"]);
    expect(iconOf(chip("外观"))).toBe("palette");
    expect(iconOf(chip("模型"))).toBe("sparkle");
    expect(iconOf(chip("开发者"))).toBe("rail-debug");
    expect(current()).toEqual(["模型"]);
    fireEvent.click(chip("外观"));
    expect(current()).toEqual(["外观"]);
    expect(screen.getByRole("heading", { level: 1, name: "外观" })).toBeInTheDocument();
    expand();
    expect(listColumn().querySelector('[data-settings-category="appearance"]')).toHaveAttribute("aria-current", "page");
  });
});
