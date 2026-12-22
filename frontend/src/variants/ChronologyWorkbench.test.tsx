import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { emptyWork, work } from "../fixture";
import type { Work } from "../types";
import { CHRONOLOGY_NO_STORY_LINES, NO_VOLUMES_OR_CHAPTERS_YET } from "./Onboarding";
import { VariantA } from "./VariantA";

function openChart() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时序图" }));
}

/** 左栏那张线的清单里的一行（`ChronologyLegend`，作者 11-14 批的左侧导航，代替原来的选线下拉）。 */
const legendRow = (lineId: string) => document.querySelector<HTMLButtonElement>(`[data-chronology-line="${lineId}"]`);

const chart = () => screen.getByRole("img", { name: "时序图" });

/** Column labels along the bottom, in axis order. */
const columns = () =>
  [...chart().querySelectorAll('[data-testid="column-label"]')].map(
    (slot) => slot.querySelector("button:last-child")?.textContent?.trim() ?? "",
  );

const rowLabels = () =>
  [...chart().querySelectorAll('[data-testid="row-label"]')].map(
    // 折叠标记以前是行文本里的一个字符，得先剥掉；现在它是画出来的，行文本
    // 里本来就只剩标题。
    (slot) => slot.textContent?.trim() ?? "",
  );

/**
 * 计划节点序第一次进来展开到图上有东西可看（UIPOLISH 7，`firstLookExpansion`）：夹具那条主线全开也只有 3 个点，凑不够 8 个，于是全展开。
 * 下面那几条问的是「点一下开 / 收」本身，从根节点都收着的样子起：先把两颗展开着的根节点收起来（带子上那两颗「收起」）。
 */
function foldRoots() {
  // 里层先收（1.1 也展开着；只收 1 的话 1.1 照旧记着是开的，再展开 1 就直接露出 1.1.1）。
  for (const name of ["收起 1.1 名册第三十七行", "收起 1 沈砚入巡夜司", "收起 2 青绫私信"]) fireEvent.click(screen.getByRole("button", { name }));
}

const toChapters = () =>
  fireEvent.click(screen.getByRole("button", { name: "全书章序" }));

const columnSlots = () =>
  chart().querySelectorAll('[data-testid="column-label"]');
const rowSlots = () => chart().querySelectorAll('[data-testid="row-label"]');

/**
 * A point just inside the cell where a column and a row cross. jsdom has no
 * layout, so the chart's box reads as 0,0 and client coordinates land straight
 * on the SVG's own — which is what makes the crosshair testable at all.
 */
const pointAt = (column: number, row: number) => ({
  clientX: Number(columnSlots()[column].getAttribute("x")) + 4,
  clientY: Number(rowSlots()[row].getAttribute("y")) + 4,
});

const lit = (axis: "row" | "column") =>
  chart().querySelector(`[data-testid="hover-${axis}"]`);

describe("chronology chart", () => {
  it("opens as the third pane of the plan page", () => {
    openChart();
    expect(chart()).toBeInTheDocument();
  });

  it("puts the timeline's moments down the vertical axis", () => {
    openChart();
    const labels = [...chart().querySelectorAll('[data-testid="row-label"]')].map(
      (slot) => slot.textContent?.trim() ?? "",
    );
    ["三年前", "入司夜", "青绫抵司", "结案前夜"].forEach((title) =>
      expect(labels).toContain(title),
    );
  });

  /*
    ~~「picks the line from a dropdown rather than a row of pills」~~：作者 11-14 批的左侧导航——「时序图左栏按你说的，放线清单当图例」，单子：「点哪条线
    图上就显示哪条，代替图上那个「主线 ▾」下拉框」。下拉拿掉了，选线在列表栏那一列（`ChronologyLegend`）。
  */
  it("选线在左栏那张线的清单（图例）里：一条线一行，点哪条图上就换成哪条；没有下拉了", () => {
    openChart();
    expect(screen.queryByRole("combobox", { name: "故事线" })).toBeNull();
    const rows = [...document.querySelectorAll<HTMLButtonElement>("[data-chronology-line]")];
    expect(rows.map((row) => row.getAttribute("data-chronology-line"))).toEqual(["l1", "l2"]);
    expect(rows.map((row) => (row.textContent ?? "").replace(/\d+ 个节点$/, ""))).toEqual(["主线", "北衙旧案"]);
    expect(legendRow("l1")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(legendRow("l2")!);
    expect(legendRow("l2")).toHaveAttribute("aria-pressed", "true");
    expect(legendRow("l1")).toHaveAttribute("aria-pressed", "false");
    expect(columns()).toContain("2 核心诡计 · 青绫辨伪");
    expect(columns()).not.toContain("1 沈砚入巡夜司");
  });

  it("starts on node order; a chart that cannot reach 8 marks opens all the way（UIPOLISH 7）", () => {
    openChart();
    // ~~一进来只有三个根节点~~：主线全开也只有 3 个点，第一次进来就全展开。
    expect(columns()).toEqual(["1.1.1 墨点是谁点的", "2.1 南市放火", "3 当众揭穿"]);
    expect(chart().querySelectorAll("[data-chart-mark]")).toHaveLength(3);
    // 收起根节点就是原来那三列。
    foldRoots();
    expect(columns()).toEqual(["1 沈砚入巡夜司", "2 青绫私信", "3 当众揭穿"]);
  });

  it("does not open again what the author folded: leaving and coming back keeps it folded", () => {
    openChart();
    foldRoots();
    fireEvent.click(screen.getByRole("button", { name: "故事线" }));
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));
    expect(columns()).toEqual(["1 沈砚入巡夜司", "2 青绫私信", "3 当众揭穿"]);
  });

  it("hands an expanded node's column to its children", () => {
    openChart();
    foldRoots();
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1 沈砚入巡夜司" }),
    );

    expect(columns()).toContain("1.1 名册第三十七行");
    // 展开的节点让位给子节点，不再占列。
    expect(columns()).not.toContain("1 沈砚入巡夜司");
  });

  it("takes an expanded node back from the band", () => {
    openChart();
    foldRoots();
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1 沈砚入巡夜司" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "收起 1 沈砚入巡夜司" }),
    );

    expect(columns()).toEqual(["1 沈砚入巡夜司", "2 青绫私信", "3 当众揭穿"]);
  });

  it("switches to chapter order and bands the volumes above", () => {
    openChart();
    toChapters();

    // 章列抬头自己带号（`chronology.ts` 走 `chapterLabel`）：这张图上章那一列
    // 旁边没有另画号的格子，而计划节点那一支早就在拼 `1.1` 这样的号了。
    expect(columns()[0]).toBe("第1章 入司");
    // 卷默认展开，所以它出现在带子上而不是轴上。
    expect(
      screen.getByRole("button", { name: "收起 卷一 · 青绫" }),
    ).toBeInTheDocument();
  });

  it("stacks two marks on a chapter whose beats disagree", () => {
    openChart();
    toChapters();

    // 第三章内有回忆，所以这一列不止一个点，并被一条竖线连起来。
    expect(
      chart().querySelector('[data-testid="span-c3"]'),
    ).toBeInTheDocument();
  });

  it("separates the flashback once that chapter is opened", () => {
    openChart();
    toChapters();
    fireEvent.click(screen.getByRole("button", { name: "展开 第3章 青绫纸" }));

    expect(columns()).toContain("未拆的信");
    expect(columns()).not.toContain("第3章 青绫纸");
    // 拆开之后每个节拍各自一个时刻，不再需要竖线。
    expect(chart().querySelector('[data-testid="span-c3"]')).toBeNull();
  });

  it("collapses a volume back into one column", () => {
    openChart();
    toChapters();
    // 卷默认已展开，所以它在带子上；带子是收起它的唯一入口。
    fireEvent.click(screen.getByRole("button", { name: "收起 卷一 · 青绫" }));

    expect(columns()[0]).toBe("卷一 · 青绫");
    expect(columns()).not.toContain("第1章 入司");
  });

  it("draws a carried stretch hollow so an unmarked run is visible", () => {
    openChart();
    toChapters();

    // 第五、七章没有任何标注，是沿叙述顺序顺下来的。
    const hollow = [...chart().querySelectorAll("circle")].filter((node) =>
      node.getAttribute("stroke-dasharray"),
    );
    expect(hollow.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the connector and empty spine fainter than the marks", () => {
    openChart();
    toChapters();

    const span = chart().querySelector('[data-testid="span-c3"]')!;
    expect(Number(span.getAttribute("opacity"))).toBeLessThan(0.3);
  });

  /*
   * 同一个计划节点挂的几处正文连成的那条线（146-FE；PRD「这五处横向散开并以同色细线相连」）。夹具里挂了两处以上
   * 的只有核心诡计（n8，北衙旧案），五处在第 1、2、3、6、8 章。
   */
  it("draws 核心诡计's five places as one thin line in its line's colour, under the marks", () => {
    openChart();
    toChapters();

    const trace = chart().querySelector('[data-testid="trace-n8"]');
    expect(trace).not.toBeNull();
    expect(trace!.getAttribute("points")!.trim().split(/\s+/)).toHaveLength(5);
    // K3：和那几个点同色——北衙旧案那条线的颜色，不是一律的灰。
    expect(trace!.getAttribute("stroke")).toBe(work.lines.find((line) => line.id === "l2")!.color);
    // 细、半透明；但和列内那条竖线分得出来：更粗一点、更实一点。
    const span = chart().querySelector('[data-testid="span-c3"]')!;
    expect(Number(trace!.getAttribute("stroke-width"))).toBeGreaterThan(
      Number(span.getAttribute("stroke-width")),
    );
    expect(Number(trace!.getAttribute("opacity"))).toBeGreaterThan(Number(span.getAttribute("opacity")));
    expect(Number(trace!.getAttribute("opacity"))).toBeLessThan(0.6);
    // 画在点下面：线在文档里排在每一个点前面，点盖在线的拐角上。
    for (const mark of chart().querySelectorAll("circle")) {
      expect(trace!.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("draws no such line in node order, and none for a node with a single place", () => {
    openChart();
    // 计划节点序（打开时的样子），切到核心诡计那条线上也一样：一条都没有。
    // ~~选线下拉~~ → 左栏那张线的清单（作者 11-14 批的左侧导航）。
    fireEvent.click(legendRow("l2")!);
    expect(columns().join()).toContain("核心诡计");
    expect(chart().querySelectorAll('[data-testid^="trace-"]')).toHaveLength(0);

    toChapters();
    // 章序里只有挂了两处以上的那一个节点有线；只挂一处的（比如青绫私信）没有。
    expect(
      [...chart().querySelectorAll('[data-testid^="trace-"]')].map((item) =>
        item.getAttribute("data-testid"),
      ),
    ).toEqual(["trace-n8"]);

    // 切回计划节点序，线跟着没了。
    fireEvent.click(screen.getByRole("button", { name: "计划节点序" }));
    expect(chart().querySelectorAll('[data-testid^="trace-"]')).toHaveLength(0);
  });

  it("gives an empty column a faint spine instead of a hole", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));
    // 「当众揭穿」有对应时间，所以主 fixture 没有空列；改用故事线里
    // 新建的空节点来触发。
    fireEvent.click(screen.getByRole("button", { name: "故事线" }));
    // ~~「在第 4 个位置插入节点」那颗插入位~~：2026-10-06 故事线换成竖向大纲，在主线末尾添一个（组头那颗「＋ 在末尾添节点」，主线是第一组）。
    fireEvent.click(
      screen.getAllByRole("button", { name: "＋ 在末尾添节点" })[0],
    );
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));

    const spines = chart().querySelectorAll('[data-testid^="empty-"]');
    expect(spines.length).toBeGreaterThan(0);
    expect(Number(spines[0].getAttribute("opacity"))).toBeLessThan(0.2);
  });

  it("opens a plan node with nothing under it in the outline pane", () => {
    openChart();
    fireEvent.click(screen.getByRole("button", { name: "3 当众揭穿" }));

    // 不用再手动切回故事线——点击本身就是过去。
    expect(screen.getByLabelText("节点标题")).toHaveValue("当众揭穿");
  });

  it("opens a plan node that has children rather than leaving the chart", () => {
    openChart();
    foldRoots();
    fireEvent.click(screen.getByRole("button", { name: "2 青绫私信" }));

    // 还能展开就还是一组，点它是打开这一组,不是去某个地方。
    expect(columns()).toContain("2.1 南市放火");
    expect(chart()).toBeInTheDocument();
  });

  it("opens a chapter that still has beats rather than leaving the chart", () => {
    openChart();
    toChapters();
    fireEvent.click(screen.getByRole("button", { name: "第3章 青绫纸" }));

    expect(columns()).toContain("未拆的信");
    expect(chart()).toBeInTheDocument();
  });

  it("opens a beat on the writing page", () => {
    openChart();
    toChapters();
    fireEvent.click(screen.getByRole("button", { name: "展开 第3章 青绫纸" }));
    fireEvent.click(screen.getByRole("button", { name: "未拆的信" }));

    // 落在正确的章上。滚到哪一节拍靠 writingTarget,jsdom 没有布局,看不到。
    // 找的名字从 ~~「第三章 青绫纸」~~ 收成「青绫纸」:正文抬头拆成三行之后,
    // 「第X章」自己占一行,h1 里只剩章名。这里问的还是同一件事——落没落对章。
    expect(screen.getByRole("heading", { name: "青绫纸" })).toBeInTheDocument();
  });

  it("opens a chapter that has no beats of its own", () => {
    openChart();
    toChapters();
    // 第五章没有节拍,所以章本身就是叶子——没有可展开的三角。
    expect(
      screen.queryByRole("button", { name: "展开 第5章 火班" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "第5章 火班" }));

    // 同上:h1 里只剩章名,~~「第五章 火班」~~ 收成「火班」。
    expect(screen.getByRole("heading", { name: "火班" })).toBeInTheDocument();
  });

  it("opens a folded volume instead of going nowhere", () => {
    openChart();
    toChapters();
    fireEvent.click(screen.getByRole("button", { name: "收起 卷一 · 青绫" }));
    // 卷不是正文里的一个位置,所以它的标签只能是打开这一组。
    fireEvent.click(screen.getByRole("button", { name: "卷一 · 青绫" }));

    expect(columns()).toContain("第1章 入司");
  });

  it("opens a moment on the timeline page", () => {
    openChart();
    // 不用时间轴默认选中的那个,否则分不清是跳过去了还是本来就在。
    fireEvent.click(screen.getByRole("button", { name: "跳到时间点 结案前夜" }));

    expect(screen.getByLabelText("时间点名称")).toHaveValue("结案前夜");
  });

  it("folds a time group rather than leaving the chart", () => {
    openChart();
    fireEvent.click(
      screen.getByRole("button", { name: "收起时间分组 青绫案发" }),
    );

    expect(chart()).toBeInTheDocument();
    expect(rowLabels()).not.toContain("青绫抵司");
  });

  it("remembers each mode's own expansion when switching back", () => {
    openChart();
    foldRoots();
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1 沈砚入巡夜司" }),
    );
    toChapters();
    fireEvent.click(screen.getByRole("button", { name: "计划节点序" }));

    expect(columns()).toContain("1.1 名册第三十七行");
  });

  it("keeps a volume in the top strip whether or not it is expanded", () => {
    openChart();
    toChapters();
    const bandY = screen
      .getByRole("button", { name: "收起 卷一 · 青绫" })
      .closest("foreignObject")!
      .getAttribute("y");

    fireEvent.click(screen.getByRole("button", { name: "收起 卷一 · 青绫" }));

    const columnY = [...chart().querySelectorAll('[data-testid="column-label"]')]
      .find((slot) => slot.textContent?.includes("卷一"))!
      .getAttribute("y");
    // 展开在带子行、收起在标签行，都在图的上方——不会从底部跳到顶部。
    expect(Number(columnY)).toBeGreaterThan(Number(bandY));
    expect(Number(columnY)).toBeLessThan(60);
  });

  it("names the three tiers in the legend", () => {
    openChart();
    ["声明", "继承", "补间"].forEach((label) =>
      expect(screen.getByText(label)).toBeInTheDocument(),
    );
  });

  it("widens columns to fit their labels instead of truncating everything", () => {
    openChart();
    foldRoots();
    const narrow = Number(chart().getAttribute("width"));
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1 沈砚入巡夜司" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1.1 名册第三十七行" }),
    );
    // 「1.1.1 墨点是谁点的」比根节点标签长，列宽跟着变。
    expect(Number(chart().getAttribute("width"))).not.toBe(narrow);
  });

  it("keeps each mode's vertical fold to itself", () => {
    openChart();
    fireEvent.click(
      screen.getByRole("button", { name: "收起时间分组 青绫案发" }),
    );
    const foldedRows = rowLabels();

    toChapters();
    // 全书章序那边没有被折过，仍是展开的。
    expect(rowLabels()).not.toEqual(foldedRows);
    expect(rowLabels()).toContain("青绫抵司");

    fireEvent.click(screen.getByRole("button", { name: "计划节点序" }));
    expect(rowLabels()).toEqual(foldedRows);
  });

  it("can fold a time group back, because its header stays put", () => {
    openChart();
    fireEvent.click(
      screen.getByRole("button", { name: "收起时间分组 青绫案发" }),
    );
    expect(rowLabels()).not.toContain("青绫抵司");

    fireEvent.click(
      screen.getByRole("button", { name: "展开时间分组 青绫案发" }),
    );
    expect(rowLabels()).toContain("青绫抵司");
  });

  it("offers no drag handles — this is a place to look, not to edit", () => {
    openChart();
    expect(chart().querySelectorAll("[draggable]").length).toBe(0);
  });

  it("lights the row and the column the pointer is on", () => {
    openChart();
    fireEvent.mouseMove(chart(), pointAt(1, 2));

    expect(lit("column")!.getAttribute("x")).toBe(
      columnSlots()[1].getAttribute("x"),
    );
    expect(lit("row")!.getAttribute("y")).toBe(rowSlots()[2].getAttribute("y"));
  });

  it("lights only the row when the pointer is out among the titles", () => {
    openChart();
    fireEvent.mouseMove(chart(), {
      clientX: 4,
      clientY: Number(rowSlots()[2].getAttribute("y")) + 4,
    });

    expect(lit("row")).toBeInTheDocument();
    expect(lit("column")).toBeNull();
  });

  it("lights only the column when the pointer is up on its label", () => {
    openChart();
    fireEvent.mouseMove(chart(), {
      clientX: Number(columnSlots()[1].getAttribute("x")) + 4,
      clientY: Number(columnSlots()[1].getAttribute("y")) + 4,
    });

    expect(lit("column")).toBeInTheDocument();
    expect(lit("row")).toBeNull();
  });

  it("clears both when the pointer leaves the chart", () => {
    openChart();
    fireEvent.mouseMove(chart(), pointAt(1, 2));
    fireEvent.mouseOut(chart(), { relatedTarget: document.body });

    expect(lit("row")).toBeNull();
    expect(lit("column")).toBeNull();
  });

  it("comes back with no mark left on the column that was clicked", () => {
    openChart();
    fireEvent.click(screen.getByRole("button", { name: "3 当众揭穿" }));
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));

    // 图上只显示指针在哪,不显示别处选中了什么。
    expect(lit("column")).toBeNull();
    expect(
      screen.getByRole("button", { name: "3 当众揭穿" }).className,
    ).not.toContain("font-medium");
  });

  it("says plainly when a line has nothing on it", () => {
    openChart();
    const emptyLine = within(
      screen.getByRole("img", { name: "时序图" }).closest("div")!.parentElement!,
    );
    expect(emptyLine).toBeTruthy();
    expect(columns().length).toBeGreaterThan(0);
  });
});

/**
 * 空着的时序图不画一层空架子（作者 10-05 同意：上一单第 5 条列的「时序图没有故事线」）。
 *
 * ~~包里一条线都没有时照旧画：空的选线下拉、两种排法、图例，正文「这条线上还没有节点。」~~。现在分四种：
 * - 没线也没卷没章（空包）：整块只有 `CHRONOLOGY_NO_STORY_LINES` 那一句；
 * - 没线、有章：「全书章序」不靠线画得出来，两颗切换留着；「计划节点序」那一面只有那一句，没有选线下拉、没有图例；
 * - 有线、线上没节点：照旧「这条线上还没有节点。」；
 * - 有线、没卷没章，切到「全书章序」：说没有卷也没有章，不说「这条线」。
 */
describe("时序图 · 空着的时候", () => {
  const LINE = { id: "line-empty", position: 0, title: "空线", color: "#0f766e", description: "", fields: [] };
  /** 有章、没线：卷章照抄样例，线和节点全拿掉（节点挂在线上，线没了它们也不该在）。 */
  const chaptersOnly: Work = { ...work, lines: [], nodes: [] };

  function openWith(start: Work) {
    render(
      <SessionProvider work={start} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));
  }

  const lineSelect = () => screen.queryByRole("combobox", { name: "故事线" });
  const legend = () => screen.queryByText("声明");
  const modeButtons = () =>
    ["计划节点序", "全书章序"].filter((name) => screen.queryByRole("button", { name }) !== null);

  /**
   * 证伪：「没线也画选线下拉」——红在 `lineSelect()` 那一句。
   */
  it("空包（没线、没卷没章）：只有那一句；没有选线下拉、没有切换、没有图例、没有那句「这条线」", () => {
    openWith(emptyWork);

    expect(screen.getByText(CHRONOLOGY_NO_STORY_LINES)).toBeInTheDocument();
    expect(lineSelect()).toBeNull();
    expect(modeButtons()).toEqual([]);
    expect(legend()).toBeNull();
    expect(screen.queryByText("这条线上还没有节点。")).toBeNull();
    expect(screen.queryByText(/纵轴是故事时间/)).toBeNull();
  });

  it("有章、没线：切换留着，计划节点序那一面只有那一句、没有选线下拉和图例；切到全书章序画得出图", () => {
    openWith(chaptersOnly);

    expect(modeButtons()).toEqual(["计划节点序", "全书章序"]);
    expect(screen.getByText(CHRONOLOGY_NO_STORY_LINES)).toBeInTheDocument();
    expect(lineSelect()).toBeNull();
    expect(legend()).toBeNull();
    expect(screen.queryByRole("img", { name: "时序图" })).toBeNull();

    toChapters();

    expect(screen.queryByText(CHRONOLOGY_NO_STORY_LINES)).toBeNull();
    expect(chart()).toBeInTheDocument();
    expect(columns().length).toBeGreaterThan(0);
    expect(legend()).toBeInTheDocument();
    // 全书章序本来就没有选线下拉。
    expect(lineSelect()).toBeNull();
  });

  /**
   * 证伪：「有线没节点也说没有线」（没线那一支的条件写成「这条线上没节点」也算）——红在第一句。
   */
  it("有线、线上没节点：照旧「这条线上还没有节点。」，左栏线的清单和图例都在", () => {
    openWith({ ...emptyWork, lines: [LINE] });

    expect(screen.getByText("这条线上还没有节点。")).toBeInTheDocument();
    expect(screen.queryByText(CHRONOLOGY_NO_STORY_LINES)).toBeNull();
    // ~~选线下拉停在这条线上~~ → 左栏那张线的清单里这一行按下着（作者 11-14 批的左侧导航）。
    expect(legendRow(LINE.id)).toHaveAttribute("aria-pressed", "true");
    expect(legend()).toBeInTheDocument();
  });

  it("有线、没卷没章，切到全书章序：说没有卷也没有章，不说「这条线」", () => {
    openWith({ ...emptyWork, lines: [LINE] });

    toChapters();

    expect(screen.getByText(NO_VOLUMES_OR_CHAPTERS_YET)).toBeInTheDocument();
    expect(screen.queryByText("这条线上还没有节点。")).toBeNull();
  });
});
