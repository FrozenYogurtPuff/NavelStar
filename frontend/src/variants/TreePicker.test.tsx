import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { work } from "../fixture";
import { VariantA } from "./VariantA";

function openChapterPicker() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
  fireEvent.click(screen.getByRole("button", { name: "选择对应正文位置" }));
  return screen.getByRole("dialog");
}

function openTimePicker() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
  return screen.getByRole("dialog");
}

const rows = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "");

describe("chapter picker", () => {
  it("shows 卷 → 章 → 节拍 rather than one flat list", () => {
    const dialog = openChapterPicker();
    const labels = rows(dialog).join("|");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).toContain("第三章 青绫纸");
    expect(labels).toContain("未拆的信");
  });

  it("groups by volume without letting one be chosen", () => {
    const dialog = openChapterPicker();
    // 卷不是一个叙述位置，所以没有「选择」这个动作。
    expect(
      within(dialog).queryByRole("button", { name: "选择 卷一 · 青绫" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "选择 第三章 青绫纸" }),
    ).toBeInTheDocument();
  });

  it("folds a chapter's beats away", () => {
    const dialog = openChapterPicker();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "展开 第三章 青绫纸" }),
    );
    expect(
      within(dialog).queryByRole("button", { name: "选择 未拆的信" }),
    ).toBeNull();
  });

  it("keeps a hit's ancestors so it is clear where the hit lives", () => {
    const dialog = openChapterPicker();
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "火光" },
    });

    const labels = rows(dialog).join("|");
    expect(labels).toContain("南市火光");
    // 没有祖先，「南市火光」会变成一行孤儿，看不出它在第三章里。
    expect(labels).toContain("第三章 青绫纸");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).not.toContain("第一章 入司");
  });

  it("says so when a search matches nothing", () => {
    const dialog = openChapterPicker();
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "没有这一章" },
    });
    expect(within(dialog).getByText("没有符合的条目。")).toBeInTheDocument();
  });

  it("hands the picked position back and closes", () => {
    openChapterPicker();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 未拆的信",
      }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toHaveTextContent("未拆的信");
  });

  it("closes on Esc without picking anything", () => {
    openChapterPicker();
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toHaveTextContent("选择章节或节拍");
  });
});

describe("timeline picker", () => {
  it("keeps the timeline's folders instead of flattening them", () => {
    const dialog = openTimePicker();
    const labels = rows(dialog).join("|");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).toContain("青绫案发");
    expect(labels).toContain("青绫抵司");
  });

  it("groups by folder without letting one be chosen", () => {
    const dialog = openTimePicker();
    // 文件夹是一段时间，不是一个时刻。
    expect(
      within(dialog).queryByRole("button", { name: "选择 青绫案发" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("offers 初始 above the tree, since it is not a node in it", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 初始" }),
    ).toBeInTheDocument();
  });

  it("shows how many references a moment has", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }),
    ).toHaveTextContent("2节点 · 3快照");
  });

  it("highlights the value the field already holds", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }).className,
    ).toContain("ring-[#e0c58a]");
  });

  it("offers to create a moment after the current one", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: /在「青绫抵司」之后新建时间点/ }),
    ).toBeInTheDocument();
  });

  it("closes when the backdrop is clicked", () => {
    const dialog = openTimePicker();
    fireEvent.click(dialog.parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
