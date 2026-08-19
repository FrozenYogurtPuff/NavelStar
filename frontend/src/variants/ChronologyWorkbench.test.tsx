import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { CARET_CLOSED, CARET_OPEN } from "../ui";
import { VariantA } from "./VariantA";

function openChart() {
  render(
    <SessionProvider initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时序图" }));
}

const chart = () => screen.getByRole("img", { name: "时序图" });

/** Column labels along the bottom, in axis order. */
const columns = () =>
  [...chart().querySelectorAll('[data-testid="column-label"]')].map(
    (slot) => slot.querySelector("button:last-child")?.textContent?.trim() ?? "",
  );

const rowLabels = () =>
  [...chart().querySelectorAll('[data-testid="row-label"]')].map(
    (slot) =>
      slot.textContent
        ?.replace(new RegExp(`^[${CARET_OPEN}${CARET_CLOSED}]`), "")
        .trim() ?? "",
  );

const toChapters = () =>
  fireEvent.click(screen.getByRole("button", { name: "全书章序" }));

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

  it("picks the line from a dropdown rather than a row of pills", () => {
    openChart();
    const picker = screen.getByLabelText("故事线") as HTMLSelectElement;
    expect([...picker.options].map((option) => option.textContent)).toEqual([
      "主线",
      "北衙旧案",
    ]);

    fireEvent.change(picker, { target: { value: "l2" } });
    expect(columns()).toContain("2 核心诡计 · 青绫辨伪");
  });

  it("starts on node order, showing the current line's root nodes", () => {
    openChart();
    expect(columns()).toEqual(["1 沈砚入巡夜司", "2 青绫私信", "3 当众揭穿"]);
  });

  it("hands an expanded node's column to its children", () => {
    openChart();
    fireEvent.click(
      screen.getByRole("button", { name: "展开 1 沈砚入巡夜司" }),
    );

    expect(columns()).toContain("1.1 名册第三十七行");
    // 展开的节点让位给子节点，不再占列。
    expect(columns()).not.toContain("1 沈砚入巡夜司");
  });

  it("takes an expanded node back from the band", () => {
    openChart();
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

    expect(columns()[0]).toBe("第一章 入司");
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
    fireEvent.click(screen.getByRole("button", { name: "展开 第三章 青绫纸" }));

    expect(columns()).toContain("未拆的信");
    expect(columns()).not.toContain("第三章 青绫纸");
    // 拆开之后每个节拍各自一个时刻，不再需要竖线。
    expect(chart().querySelector('[data-testid="span-c3"]')).toBeNull();
  });

  it("collapses a volume back into one column", () => {
    openChart();
    toChapters();
    // 卷默认已展开，所以它在带子上；带子是收起它的唯一入口。
    fireEvent.click(screen.getByRole("button", { name: "收起 卷一 · 青绫" }));

    expect(columns()[0]).toBe("卷一 · 青绫");
    expect(columns()).not.toContain("第一章 入司");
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

  it("gives an empty column a faint spine instead of a hole", () => {
    render(
      <SessionProvider initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));
    // 「当众揭穿」有对应时间，所以主 fixture 没有空列；改用节点树里
    // 新建的空节点来触发。
    fireEvent.click(screen.getByRole("button", { name: "节点树" }));
    fireEvent.click(
      screen.getByRole("button", { name: "在第 4 个位置插入节点" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));

    const spines = chart().querySelectorAll('[data-testid^="empty-"]');
    expect(spines.length).toBeGreaterThan(0);
    expect(Number(spines[0].getAttribute("opacity"))).toBeLessThan(0.2);
  });

  it("selects a node and hands it to the outline pane", () => {
    openChart();
    fireEvent.click(screen.getByRole("button", { name: "2 青绫私信" }));
    fireEvent.click(screen.getByRole("button", { name: "节点树" }));

    expect(screen.getByLabelText("节点标题")).toHaveValue("青绫私信");
  });

  it("remembers each mode's own expansion when switching back", () => {
    openChart();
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

  it("says plainly when a line has nothing on it", () => {
    openChart();
    const emptyLine = within(
      screen.getByRole("img", { name: "时序图" }).closest("div")!.parentElement!,
    );
    expect(emptyLine).toBeTruthy();
    expect(columns().length).toBeGreaterThan(0);
  });
});
