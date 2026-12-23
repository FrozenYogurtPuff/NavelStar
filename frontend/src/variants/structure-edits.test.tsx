import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { shiftedOrder } from "./RowMenu";
import { VariantA } from "./VariantA";

/**
 * 卷名、卷的顺序、故事线名能直接改（通读清单 12-22 第 13 条，单子 UIPOLISH 1）。~~`renameVolume` / `reorderVolumes` / `renameStoryLine` 只有采纳 AI 提议会调用~~。
 *
 * - 卷：创作页章树、大纲页的卷头右键「重命名」「上移」「下移」；重命名原地改，回车存、Esc 退回。
 * - 故事线：左栏那一行右键「重命名」，正页段头的线名双击原地改。
 * - 做完底下那一行「撤销」反着写回去。画着 AI 影子时拦下那一支在 e2e（`structure-edits.spec.ts`：要真进审阅）。
 *
 * 问的是会话里那一份（`Probe`）：书里变成了什么，再看屏幕。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

afterEach(() => {
  current = null;
  resetDeleteUndo();
});

function open(surface: "write" | "plan" = "write") {
  render(
    <SessionProvider work={work} initialSurface={surface}>
      <Probe />
      <VariantA />
      {/* 底下那一行在 `App` 里同 `VariantA` 并排挂着，这里照摆。 */}
      <DeleteUndoBar />
    </SessionProvider>,
  );
}

const structure = () => screen.getAllByRole("complementary")[0];
const volumeRow = (title: string) => {
  const row = within(structure()).getByText(title).closest<HTMLElement>("[data-tree-row]");
  if (row === null) throw new Error(`卷「${title}」那一行不在树上`);
  return row;
};
const menu = () => screen.getByRole("menu");
const item = (label: string) => within(menu()).getByRole("menuitem", { name: label });
const volumeTitles = () => session().planWork.volumes.map((one) => one.title);
const undoBar = () => document.querySelector<HTMLElement>("[data-delete-undo]");

async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

describe("卷头右键 · 创作页章树", () => {
  it("右键卷那一行：菜单是「重命名」「上移」「下移」；第一卷的「上移」灰着", () => {
    open();
    fireEvent.contextMenu(volumeRow("卷一 · 青绫"));
    expect(within(menu()).getAllByRole("menuitem").map((one) => one.textContent)).toEqual(["重命名", "上移", "下移"]);
    expect(item("上移")).toBeDisabled();
    expect(item("上移")).toHaveAttribute("title", "已经是第一卷");
    expect(item("下移")).toBeEnabled();
  });

  it("重命名：原地变成输入框、全选原名；回车存进书里，底下那一行能撤销", async () => {
    open();
    fireEvent.contextMenu(volumeRow("卷一 · 青绫"));
    fireEvent.click(item("重命名"));
    const field = within(structure()).getByRole("textbox", { name: "卷名" });
    expect(field).toHaveValue("卷一 · 青绫");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "卷一 · 青绫纸" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(volumeTitles()[0]).toBe("卷一 · 青绫纸");
    expect(within(structure()).queryByRole("textbox", { name: "卷名" })).toBeNull();
    expect(within(structure()).getByText("卷一 · 青绫纸")).toBeInTheDocument();
    // 撤销：反着写回去。
    await waitFor(() => expect(undoBar()).not.toBeNull());
    expect(undoBar()).toHaveTextContent("已将「卷一 · 青绫」重命名为「卷一 · 青绫纸」");
    fireEvent.click(within(undoBar()!).getByRole("button", { name: "撤销" }));
    await settle();
    expect(volumeTitles()[0]).toBe("卷一 · 青绫");
    expect(undoBar()).toHaveTextContent("已撤销重命名，卷名回到「卷一 · 青绫」。");
  });

  it("重命名：Esc 退回，书里一个字没动", async () => {
    open();
    fireEvent.contextMenu(volumeRow("卷二 · 未名"));
    fireEvent.click(item("重命名"));
    const field = within(structure()).getByRole("textbox", { name: "卷名" });
    fireEvent.change(field, { target: { value: "卷二 · 南市" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await settle();
    expect(volumeTitles()).toEqual(["卷一 · 青绫", "卷二 · 未名"]);
    expect(within(structure()).queryByRole("textbox", { name: "卷名" })).toBeNull();
    expect(undoBar()).toBeNull();
  });

  it("下移：两卷换位置；撤销换回来", async () => {
    open();
    fireEvent.contextMenu(volumeRow("卷一 · 青绫"));
    fireEvent.click(item("下移"));
    await settle();
    expect(volumeTitles()).toEqual(["卷二 · 未名", "卷一 · 青绫"]);
    await waitFor(() => expect(undoBar()).toHaveTextContent("已下移「卷一 · 青绫」"));
    fireEvent.click(within(undoBar()!).getByRole("button", { name: "撤销" }));
    await settle();
    expect(volumeTitles()).toEqual(["卷一 · 青绫", "卷二 · 未名"]);
  });

  it("最后一卷「下移」灰着，「上移」把它挪到最前", async () => {
    open();
    fireEvent.contextMenu(volumeRow("卷二 · 未名"));
    expect(item("下移")).toBeDisabled();
    expect(item("下移")).toHaveAttribute("title", "已经是最后一卷");
    fireEvent.click(item("上移"));
    await settle();
    expect(volumeTitles()).toEqual(["卷二 · 未名", "卷一 · 青绫"]);
  });
});

describe("shiftedOrder", () => {
  it("往前 / 往后换一格；到头到尾挪不动", () => {
    expect(shiftedOrder(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(shiftedOrder(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(shiftedOrder(["a", "b", "c"], "a", -1)).toBeNull();
    expect(shiftedOrder(["a", "b", "c"], "c", 1)).toBeNull();
    expect(shiftedOrder(["a", "b", "c"], "x", 1)).toBeNull();
  });
});

describe("卷头右键 · 大纲页", () => {
  it("卷头右键「重命名」：原地改、回车存", async () => {
    open("plan");
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    const heading = document.querySelector<HTMLElement>('[data-volume-heading="v2"]')!;
    fireEvent.contextMenu(heading);
    fireEvent.click(item("重命名"));
    const field = within(heading).getByRole("textbox", { name: "卷名" });
    expect(field).toHaveValue("卷二 · 未名");
    fireEvent.change(field, { target: { value: "卷二 · 南市" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(volumeTitles()[1]).toBe("卷二 · 南市");
  });

  it("卷头右键「上移」：卷的先后换了", async () => {
    open("plan");
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    fireEvent.contextMenu(document.querySelector<HTMLElement>('[data-volume-heading="v2"]')!);
    fireEvent.click(item("上移"));
    await settle();
    expect(volumeTitles()).toEqual(["卷二 · 未名", "卷一 · 青绫"]);
  });
});

describe("故事线改名", () => {
  const lineTitle = (id: string) => session().planWork.lines.find((one) => one.id === id)?.title;

  it("正页段头的线名双击：原地改、回车存；撤销改回去", async () => {
    open("plan");
    const before = lineTitle("l1")!;
    const name = document.querySelector<HTMLElement>('[data-line-name="l1"]')!;
    fireEvent.doubleClick(name);
    const field = screen.getByRole("textbox", { name: "故事线名" });
    expect(field).toHaveValue(before);
    fireEvent.change(field, { target: { value: `${before}（改）` } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(lineTitle("l1")).toBe(`${before}（改）`);
    await waitFor(() => expect(undoBar()).not.toBeNull());
    fireEvent.click(within(undoBar()!).getByRole("button", { name: "撤销" }));
    await settle();
    expect(lineTitle("l1")).toBe(before);
  });

  it("左栏那一行右键「重命名」：那一行原地变成输入框；Esc 退回", async () => {
    open("plan");
    const before = lineTitle("l2")!;
    const row = document.querySelector<HTMLElement>('[data-rail-line-actions="l2"]')!.parentElement!;
    fireEvent.contextMenu(row);
    fireEvent.click(item("重命名"));
    const field = within(row).getByRole("textbox", { name: "故事线名" });
    fireEvent.change(field, { target: { value: "别的名字" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await settle();
    expect(lineTitle("l2")).toBe(before);
    expect(within(row).queryByRole("textbox", { name: "故事线名" })).toBeNull();
  });

  it("空名存不下：回车不落", async () => {
    open("plan");
    const before = lineTitle("l1")!;
    fireEvent.doubleClick(document.querySelector<HTMLElement>('[data-line-name="l1"]')!);
    const field = screen.getByRole("textbox", { name: "故事线名" });
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(lineTitle("l1")).toBe(before);
  });
});

/**
 * 大纲页 ⌘Z 一次只撤最近的那一步（单子 UIPOLISH 返修 1）：大纲自己那一叠（节点标题）和底下那一行（线名）领的是同一个号，谁近撤谁。
 * ~~两边各撤一下~~：作者看到线名回来了，前面改的一个节点也悄悄没了。两种先后各走一遍；一遍从页面上按（window 那一路），一遍在大纲的标题框里按（大纲自己接的那一路）。
 */
describe("大纲页 ⌘Z · 只撤最近那一步", () => {
  const lineTitle = (id: string) => session().planWork.lines.find((one) => one.id === id)?.title;
  const nodeTitle = (id: string) => session().planWork.nodes.find((one) => one.id === id)?.title;
  const firstRoot = () => session().planWork.nodes.find((one) => one.lineId === "l1" && one.parentId === null && one.position === 0)!;
  /** 那个节点自己那一行的标题框（各条线都从「1」数起，按读屏名认会认到好几个）。 */
  const titleBox = () => {
    const box = document.querySelector<HTMLTextAreaElement>(`[data-outline-row="${firstRoot().id}"] textarea[aria-label$=" 标题"]`);
    if (box === null) throw new Error("那个节点的标题框不在");
    return box;
  };
  const undoKey = (target: Element | Window) => fireEvent.keyDown(target, { key: "z", metaKey: true });

  async function editNode(next: string) {
    const box = titleBox();
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: next } });
    fireEvent.blur(box);
    await settle();
  }
  async function renameLine(next: string) {
    fireEvent.doubleClick(document.querySelector<HTMLElement>('[data-line-name="l1"]')!);
    const field = screen.getByRole("textbox", { name: "故事线名" });
    fireEvent.change(field, { target: { value: next } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
  }

  it("改节点标题 → 改线名 → ⌘Z：只有线名回来；再 ⌘Z：节点标题回来", async () => {
    open("plan");
    const node = firstRoot();
    const [nodeBefore, lineBefore] = [node.title, lineTitle("l1")!];
    await editNode(`${nodeBefore}（新）`);
    await renameLine(`${lineBefore}（新）`);
    expect(nodeTitle(node.id)).toBe(`${nodeBefore}（新）`);

    (document.activeElement as HTMLElement | null)?.blur();
    undoKey(window);
    await settle();
    expect(lineTitle("l1")).toBe(lineBefore);
    expect(nodeTitle(node.id)).toBe(`${nodeBefore}（新）`);

    undoKey(window);
    await settle();
    expect(nodeTitle(node.id)).toBe(nodeBefore);
    expect(lineTitle("l1")).toBe(lineBefore);
  });

  it("改线名 → 改节点标题 → 在标题框里 ⌘Z：只有节点标题回来；再 ⌘Z：线名回来", async () => {
    open("plan");
    const node = firstRoot();
    const [nodeBefore, lineBefore] = [node.title, lineTitle("l1")!];
    await renameLine(`${lineBefore}（新）`);
    await editNode(`${nodeBefore}（新）`);

    undoKey(titleBox());
    await settle();
    expect(nodeTitle(node.id)).toBe(nodeBefore);
    expect(lineTitle("l1")).toBe(`${lineBefore}（新）`);

    undoKey(titleBox());
    await settle();
    expect(lineTitle("l1")).toBe(lineBefore);
    expect(nodeTitle(node.id)).toBe(nodeBefore);
  });

  it("焦点停在大纲那一行上（不在打字的框里）按 ⌘Z：只撤一步，不是大纲和底下那一行各撤一下", async () => {
    open("plan");
    const node = firstRoot();
    const [nodeBefore, lineBefore] = [node.title, lineTitle("l1")!];
    await editNode(`${nodeBefore}（新）`);
    await renameLine(`${lineBefore}（新）`);
    const row = document.querySelector<HTMLElement>(`[data-outline-row="${node.id}"]`)!;
    row.focus();
    undoKey(row);
    await settle();
    expect(lineTitle("l1")).toBe(lineBefore);
    expect(nodeTitle(node.id), "一下撤了两步：节点标题也回去了").toBe(`${nodeBefore}（新）`);
  });

  it("大纲那一叠里两步、最近的也在大纲：焦点在行上按 ⌘Z 只撤最后那一步（不被 window 那一路再撤一次）", async () => {
    open("plan");
    const node = firstRoot();
    const before = node.title;
    await editNode(`${before}（一）`);
    await editNode(`${before}（二）`);
    const row = document.querySelector<HTMLElement>(`[data-outline-row="${node.id}"]`)!;
    row.focus();
    undoKey(row);
    await settle();
    expect(nodeTitle(node.id), "一下撤了两步").toBe(`${before}（一）`);
  });
});
