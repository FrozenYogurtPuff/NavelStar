import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { cardsBook } from "../cardTemplates.testkit";
import type { LiveLayer } from "../liveShadow";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { orderNoteFolders } from "../noteFolders";
import type { Note, Work } from "../types";
import { FloatSidebar, LIVE_GHOST } from "./FloatSidebar";
import { workTextOf } from "./VariantAWrite";

/*
  live 下浮窗目录里笔记那一组的画法（G 单）：AI 提议的笔记 / 笔记文件夹那几类，照主界面列表那一套画——新添、挪来的绿影，要删、挪走的
  红影（名字划掉、行尾一句话），改正文那一行「改动」，文件夹改名画逐字。绿影那一行点不开。没在 live 时一个记号都没有。
*/

const note = (id: string, body: string, updatedAt: string, folderId: string | null): Note => ({
  id,
  body,
  createdAt: "2026-09-01T08:00:00Z",
  updatedAt,
  folderId,
});

const book: Work = {
  ...cardsBook,
  noteFolders: orderNoteFolders([
    { id: "fa", title: "人物", parentId: null },
    { id: "fb", title: "配角", parentId: "fa" },
    { id: "fc", title: "灵感", parentId: null },
  ]),
  notes: [note("na", "青绫纸的来路\n北衙库房", "2026-09-29T08:00:00Z", null), note("nb", "程录事\n知道多少", "2026-09-28T08:00:00Z", "fa")],
};

function proposal(kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return {
    id: `i-${kind}`,
    versionRootId: `i-${kind}`,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target,
    payload,
    rationale: "",
    base,
    variantGroup: `g-${kind}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const PROPOSALS = {
  add: proposal("note.add", { noteId: "n9" }, { noteId: "n9", body: "南市火情\n夜禁", folderId: "fc" }, { exists: false, noteId: "n9" }),
  edit: proposal(
    "note.edit",
    { noteId: "na" },
    { noteId: "na", before: { body: "青绫纸的来路\n北衙库房" }, after: { body: "青绫纸的来路\n南衙库房" } },
    { noteId: "na", before: { body: "青绫纸的来路\n北衙库房" } },
  ),
  move: proposal("note.move", { noteId: "na" }, { noteId: "na", folderId: "fc" }, { exists: true, noteId: "na", folderId: null }),
  remove: proposal(
    "note.remove",
    { noteId: "nb" },
    {},
    { exists: true, noteId: "nb", body: "程录事\n知道多少", folderId: "fa", createdAt: "x", updatedAt: "y" },
  ),
  folderAdd: proposal("note.folder.add", { folderId: "f9" }, { folderId: "f9", title: "地名", parentId: "fa" }, { exists: false, folderId: "f9" }),
  folderRename: proposal(
    "note.folder.rename",
    { folderId: "fc" },
    { folderId: "fc", before: { title: "灵感" }, after: { title: "闲笔" } },
    { folderId: "fc", before: { title: "灵感" } },
  ),
  folderMove: proposal("note.folder.move", { folderId: "fb" }, { folderId: "fb", parentId: "fc" }, { exists: true, folderId: "fb", parentId: "fa" }),
};

function layers(...items: ChangeItemView[]): LiveLayer[] {
  const work = workTextOf(book, {});
  return items.map((item, at) => {
    const target = liveTargetOf(item, work);
    if (isUnlocatable(target)) throw new Error(`${item.kind} 定位不住：${target.unlocatable}`);
    // 最后那一条是正看着的，前面的是本轮走过的（浅）。
    return { target, faint: at < items.length - 1 };
  });
}

function mount(live: LiveLayer[] | undefined, onOpen = vi.fn()) {
  const view = render(
    <FloatSidebar work={book} current={null} overlay={false} onOpen={onOpen} liveLayers={live} notes={undefined} />,
  );
  const row = (id: string) => view.container.querySelector<HTMLElement>(`button[data-row-id="${id}"]`);
  const ghosts = () => [...view.container.querySelectorAll<HTMLElement>('button[data-live-row="added"]')];
  /** 笔记那一组画出来的行，按先后：「行 id 是不是绿影 · 名字」。 */
  const noteRows = () =>
    [...view.container.querySelectorAll<HTMLElement>("button[data-row-id]")]
      .filter((one) => /^(note:|folder:note:)/.test(one.dataset.rowId ?? ""))
      .map((one) => `${one.dataset.rowId!.includes(LIVE_GHOST) ? "+" : ""}${(one.getAttribute("aria-label") ?? one.textContent ?? "").replace(/^选择 /, "").replace(/(提议新增|挪到这里|要删掉|挪走|改动)$/, "")}`);
  return { view, row, ghosts, noteRows, onOpen };
}

describe("浮窗目录 · live 下笔记那一组", () => {
  it("落点：笔记不在哪一页上，落到浮窗、摊开到那一层；改正文那一类另开那张笔记", () => {
    expect(layers(PROPOSALS.edit)[0].target.place).toEqual({ page: "notes", noteId: "na", folderId: null });
    expect(layers(PROPOSALS.move)[0].target.place).toEqual({ page: "notes", noteId: null, folderId: "fc" });
    expect(layers(PROPOSALS.remove)[0].target.place).toEqual({ page: "notes", noteId: null, folderId: "fa" });
    expect(layers(PROPOSALS.folderRename)[0].target.place).toEqual({ page: "notes", noteId: null, folderId: null });
  });

  it("没在 live：一个记号都没有，目录和从前一样", () => {
    const { view } = mount(undefined);
    expect(view.container.querySelector("[data-live-row]")).toBeNull();
    expect(view.container.querySelector("[data-live-tag]")).toBeNull();
  });

  it("删笔记：那一行照旧画着、罩红、名字划掉、行尾「要删掉」；它所在的那一层自己摊开", () => {
    const { row } = mount(layers(PROPOSALS.remove));
    const one = row("note:nb")!;
    expect(one).not.toBeNull();
    expect(one.dataset.liveRow).toBe("removed");
    expect(one.querySelector("[data-live-tag]")?.textContent).toBe("要删掉");
    expect(one.querySelector(".line-through")?.textContent).toBe("程录事");
  });

  it("挪笔记：原处那一行「挪走」，要去的那一层多一行绿影「挪到这里」——看得出从哪到哪；绿影点不开", () => {
    const { row, ghosts, noteRows, onOpen } = mount(layers(PROPOSALS.move));
    expect(row("note:na")!.dataset.liveRow).toBe("removed");
    expect(row("note:na")!.querySelector("[data-live-tag]")?.textContent).toBe("挪走");
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0].querySelector("[data-live-tag]")?.textContent).toBe("挪到这里");
    // 绿影落在「灵感」底下（文件夹那一行紧后面），原处那一行还在最外层；摊开的只有画着影子的那几层（「人物」照旧折着）。
    expect(noteRows()).toEqual(["人物", "灵感", "+青绫纸的来路", "青绫纸的来路"]);
    fireEvent.click(ghosts()[0]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("新建笔记：要放进的那一层多一行绿影，名字是正文第一行；新建文件夹：绿影按名字排在同一层里", () => {
    const added = mount(layers(PROPOSALS.add));
    expect(added.noteRows()).toEqual(["人物", "灵感", "+南市火情", "青绫纸的来路"]);
    expect(added.ghosts()[0].querySelector("[data-live-tag]")?.textContent).toBe("提议新增");
    added.view.unmount();

    const folder = mount(layers(PROPOSALS.folderAdd));
    // 「地名」（地 U+5730）排在「配角」（配 U+914D）前面，同 `GET /work` 的排法。
    expect(folder.noteRows()).toEqual(["人物", "+地名", "配角", "程录事", "灵感", "青绫纸的来路"]);
  });

  it("改正文：那一行「改动」（正文的 diff 画在它的卡上）；文件夹改名：名字那一格画逐字", () => {
    const edited = mount(layers(PROPOSALS.edit));
    expect(edited.row("note:na")!.dataset.liveRow).toBe("changed");
    expect(edited.row("note:na")!.querySelector("[data-live-tag]")?.textContent).toBe("改动");
    edited.view.unmount();

    const renamed = mount(layers(PROPOSALS.folderRename));
    const one = renamed.row("folder:note:fc")!;
    expect(one.dataset.liveRow).toBe("changed");
    expect([...one.querySelectorAll('[data-diff="removed"]')].map((x) => x.textContent).join("")).toBe("灵感");
    expect([...one.querySelectorAll('[data-diff="added"]')].map((x) => x.textContent).join("")).toBe("闲笔");
  });

  it("几条叠着：走过的那几处画浅（`data-live-faint`），正看着的那一条不浅", () => {
    const { row, ghosts } = mount(layers(PROPOSALS.remove, PROPOSALS.folderMove));
    expect(row("note:nb")!.hasAttribute("data-live-faint")).toBe(true);
    expect(row("folder:note:fb")!.dataset.liveRow).toBe("removed");
    expect(row("folder:note:fb")!.hasAttribute("data-live-faint")).toBe(false);
    expect(ghosts().map((one) => one.textContent)).toEqual(["配角挪到这里"]);
  });
});
