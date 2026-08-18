import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

function openTimeline() {
  render(
    <SessionProvider initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
}

const rowNames = () =>
  screen
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "")
    .filter((text) => text.startsWith("▾") || text.startsWith("▸"));

describe("timeline page", () => {
  it("opens instead of leaving the toggle inert", () => {
    openTimeline();
    expect(screen.getByLabelText("筛选时间点")).toBeInTheDocument();
  });

  it("reads story order straight down the tree", () => {
    openTimeline();
    const list = screen.getByLabelText("筛选时间点").closest("aside")!;
    const labels = within(list)
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    const at = (title: string) =>
      labels.findIndex((label) => label.includes(title));
    expect(at("三年前")).toBeLessThan(at("入司夜"));
    expect(at("入司夜")).toBeLessThan(at("青绫抵司"));
    expect(at("青绫抵司")).toBeLessThan(at("结案前夜"));
  });

  it("keeps an empty folder visible so there is something to drag into", () => {
    openTimeline();
    expect(rowNames()).toContain("▾卷二 · 未名");
  });

  it("folds a folder away and back", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫案发/ }));
    expect(screen.queryByRole("button", { name: /南市火后/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /青绫案发/ }));
    expect(screen.getByRole("button", { name: /南市火后/ })).toBeInTheDocument();
  });

  it("filters by title without breaking the tree apart", () => {
    openTimeline();
    fireEvent.change(screen.getByLabelText("筛选时间点"), {
      target: { value: "火后" },
    });
    expect(screen.getByRole("button", { name: /南市火后/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /入司夜/ })).toBeNull();
    // 祖先文件夹要留着，否则命中项会变成孤儿行。
    expect(rowNames()).toContain("▾青绫案发");
  });

  it("says so plainly when a filter matches nothing", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    expect(screen.getByText("没有符合的时间点。")).toBeInTheDocument();
  });

  it("creates an empty folder that can then be renamed", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));

    const title = screen.getByLabelText("文件夹名称");
    expect(title).toHaveValue("新文件夹");
    fireEvent.change(title, { target: { value: "卷三" } });
    expect(rowNames()).toContain("▾卷三");
  });

  it("shows what is happening at a moment and what changes there", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));

    expect(screen.getByText("此刻发生的计划节点")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /青绫私信/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /沈砚 → 程录事/ })).toBeInTheDocument();
  });

  it("names the line on a node number, since each line numbers from one", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));

    // 两条线都有自己的 2，只写数字会撞车。
    expect(screen.getByText("主线 · 2")).toBeInTheDocument();
    expect(screen.getByText("北衙旧案 · 2")).toBeInTheDocument();
  });

  it("carries the node's own words so the list reads on its own", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));

    expect(
      screen.getByText("信只露纸，不露字。沈砚因纸识人。"),
    ).toBeInTheDocument();
  });

  it("shows what a card said before against what it says now", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));

    expect(screen.getByText(/− 巡夜司夜官。三年前曾在北衙抄档/)).toBeInTheDocument();
    expect(screen.getByText(/＋ 巡夜司夜官。已认出青绫纸/)).toBeInTheDocument();
  });

  it("says a card had not appeared rather than inventing a previous version", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));

    // 这张关系卡的存在区间就从此刻开始，此前没有任何版本可言。
    expect(screen.getByText("− 此前尚未出现")).toBeInTheDocument();
  });

  it("dissolves a folder without disturbing what was inside", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫案发/ }));
    fireEvent.click(screen.getByRole("button", { name: "解散分组" }));

    expect(rowNames()).not.toContain("▾青绫案发");
    ["青绫抵司", "南市火后", "结案前夜"].forEach((title) => {
      expect(screen.getByRole("button", { name: new RegExp(title) })).toBeInTheDocument();
    });
  });

  it("spells out the damage before deleting a moment", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    const prompt = confirm.mock.calls[0][0] as string;
    expect(prompt).toContain("个计划节点");
    expect(prompt).toContain("处对应正文");
    expect(prompt).toContain("个章节钉住");
    expect(prompt).toContain("张设定/关系卡");
    // 取消就什么都不做。
    expect(screen.getByRole("button", { name: /青绫抵司/ })).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("clears the references a deleted moment leaves behind", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(screen.queryByRole("button", { name: /青绫抵司/ })).toBeNull();
    // 计划页的对应时间下拉里也不该再有它。
    fireEvent.click(screen.getByRole("button", { name: "节点树" }));
    const options = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).not.toContain("青绫抵司");
    confirm.mockRestore();
  });
});
