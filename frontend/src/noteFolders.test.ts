import { describe, expect, it } from "vitest";
import orderCasesRaw from "../../contracts/note-folder-order-cases.json?raw";
import {
  canMoveNoteFolder,
  compareNoteFolderTitles,
  deleteNoteFolderPrompt,
  noteFolderChain,
  noteFolderContents,
  noteFolderSubtree,
  noteFolderTitle,
  noteMovePickerRows,
  noteMoveTarget,
  NOTE_MOVE_TOP_ID,
  orderNoteFolders,
} from "./noteFolders";
import type { NoteFolder } from "./types";

/**
 * 笔记文件夹的纯规矩（`noteFolders.ts`）。同一层按名字怎么排**只照两端共用的那一份合同测**（`contracts/note-folder-order-cases.json`，
 * 后端 `test_folder_name_order_matches_the_shared_contract` 读的是同一个文件）：前端自己另排一套（按 UTF-16 单元、按拼音、数字按字符），
 * 本地排出来的和下次重读回来的就对不上，这里红。
 */

type OrderCase = { name: string; titles: string[]; expected: string[] };
const ORDER_CASES = (JSON.parse(orderCasesRaw) as { cases: OrderCase[] }).cases;

const folder = (id: string, title: string, parentId: string | null = null): NoteFolder => ({ id, title, parentId });

describe("同一层按名字排：逐组照合同", () => {
  it("合同里至少有那几种边角（数字按数值、按码位不按 UTF-16、不按拼音、前导零、空名字）", () => {
    expect(ORDER_CASES.length).toBeGreaterThanOrEqual(10);
  });

  for (const one of ORDER_CASES) {
    it(`${one.name}：${one.titles.join(" / ")} → ${one.expected.join(" / ")}`, () => {
      // 两条路都问：比较函数本身，和整串排成 `GET /work` 那个样子（都在最外层，id 故意和名字的先后反着来，id 这一步不能替名字做主）。
      expect([...one.titles].sort(compareNoteFolderTitles)).toEqual(one.expected);
      const folders = one.titles.map((title, index) => folder(`f${9 - index}`, title));
      expect(orderNoteFolders(folders).map((one) => one.title)).toEqual(one.expected);
    });
  }

  it("名字一模一样的按 id（建的先后）；只差大小写的不算一样（合同第 3 步先于第 4 步）", () => {
    expect(orderNoteFolders([folder("b", "人物"), folder("a", "人物")]).map((one) => one.id)).toEqual(["a", "b"]);
    expect(orderNoteFolders([folder("a", "alpha"), folder("b", "Alpha")]).map((one) => one.id)).toEqual(["b", "a"]);
  });
});

describe("整串排成 `GET /work` 的样子：先上层后下层，同一层按名字", () => {
  it("子文件夹紧跟在它的上一层后面，同一层各自按名字；乱序进来也排得回去", () => {
    const folders = [
      folder("c", "乙", "a"),
      folder("d", "第10卷"),
      folder("a", "甲"),
      folder("e", "丙", "a"),
      folder("f", "丁", "c"),
      folder("b", "第2卷"),
    ];
    // 最外层：甲（U+7532）< 第（U+7B2C），第2卷 < 第10卷（数值）；甲里：丙（U+4E19）< 乙（U+4E59），乙里是丁。
    expect(orderNoteFolders(folders).map((one) => one.id)).toEqual(["a", "e", "c", "f", "b", "d"]);
  });

  it("上一层不在的排到最后、一个不丢（同后端 `_preorder`）", () => {
    const folders = [folder("x", "孤", "gone"), folder("a", "甲")];
    expect(orderNoteFolders(folders).map((one) => one.id)).toEqual(["a", "x"]);
  });
});

describe("子树、能不能挪、从外到里那一串", () => {
  const tree = [
    folder("a", "甲"),
    folder("b", "乙", "a"),
    folder("c", "丙", "b"),
    folder("d", "丁"),
  ];

  it("子树是它自己连同下面每一层；不在就是空的", () => {
    expect([...noteFolderSubtree(tree, "a")].sort()).toEqual(["a", "b", "c"]);
    expect([...noteFolderSubtree(tree, "c")]).toEqual(["c"]);
    expect(noteFolderSubtree(tree, "zz").size).toBe(0);
  });

  it("挪不进它自己、也挪不进它下面任何一层；挪到别处、挪回最外层都行；目标不在的不行", () => {
    expect(canMoveNoteFolder(tree, "a", "a")).toBe(false);
    expect(canMoveNoteFolder(tree, "a", "b")).toBe(false);
    expect(canMoveNoteFolder(tree, "a", "c")).toBe(false);
    expect(canMoveNoteFolder(tree, "a", "d")).toBe(true);
    expect(canMoveNoteFolder(tree, "c", "a")).toBe(true);
    expect(canMoveNoteFolder(tree, "b", null)).toBe(true);
    expect(canMoveNoteFolder(tree, "b", "gone")).toBe(false);
  });

  it("从最外层一路到它（摊开用）；绕成圈也停得下来", () => {
    expect(noteFolderChain(tree, "c")).toEqual(["a", "b", "c"]);
    expect(noteFolderChain(tree, null)).toEqual([]);
    expect(noteFolderChain([folder("p", "p", "q"), folder("q", "q", "p")], "p")).toEqual(["q", "p"]);
  });
});

describe("删之前那一句：数目对、0 的那一样不说、空文件夹一句话", () => {
  const tree = [folder("a", "甲"), folder("b", "乙", "a"), folder("c", "丙", "b"), folder("d", "丁")];
  const notes = [{ folderId: "a" }, { folderId: "c" }, { folderId: "c" }, { folderId: "d" }, { folderId: null }];

  it("数的是下面每一层：笔记 3 条（甲里 1、丙里 2），文件夹 2 个（乙、丙；不算它自己）", () => {
    expect(noteFolderContents(tree, notes, "a")).toEqual({ notes: 3, folders: 2 });
    expect(noteFolderContents(tree, notes, "d")).toEqual({ notes: 1, folders: 0 });
    expect(noteFolderContents([...tree, folder("e", "戊")], notes, "e")).toEqual({ notes: 0, folders: 0 });
  });

  it("原话", () => {
    expect(deleteNoteFolderPrompt("甲", { notes: 3, folders: 2 })).toBe(
      "删除文件夹「甲」？里面的 3 条笔记、2 个文件夹会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。",
    );
    expect(deleteNoteFolderPrompt("丁", { notes: 1, folders: 0 })).toBe(
      "删除文件夹「丁」？里面的 1 条笔记会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。",
    );
    expect(deleteNoteFolderPrompt("乙", { notes: 0, folders: 1 })).toBe(
      "删除文件夹「乙」？里面的 1 个文件夹会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。",
    );
    expect(deleteNoteFolderPrompt("戊", { notes: 0, folders: 0 })).toBe("删除空文件夹「戊」？");
  });

  it("名字是空的叫「未命名文件夹」", () => {
    expect(noteFolderTitle({ title: "  " })).toBe("未命名文件夹");
    expect(noteFolderTitle({ title: "人物" })).toBe("人物");
  });
});

describe("「移到…」选择框的几行：最外层在最上面、一棵文件夹树、现在那一层标出来、挪文件夹时它自己和它下面的灰掉", () => {
  // 人物 › 配角 › 龙套；灵感；名字排：人物 < 灵感（码位）。
  const tree = [
    folder("fd", "龙套", "fb"),
    folder("fc", "灵感"),
    folder("fb", "配角", "fa"),
    folder("fa", "人物"),
  ];
  const shape = (rows: ReturnType<typeof noteMovePickerRows>) =>
    rows.map((row) => [row.id, row.label, row.depth, row.expandable, row.hint, row.unavailable ?? null]);

  it("挪笔记：谁都能选；它在的那一层标「现在在这里」；先上层后下层、同一层按名字，最外层那一行在最上面、缩进 0，文件夹从 1 起", () => {
    expect(shape(noteMovePickerRows(tree, { kind: "note", id: "n1" }, "fb"))).toEqual([
      [NOTE_MOVE_TOP_ID, "笔记（最外层）", 0, false, "", null],
      ["fa", "人物", 1, true, "", null],
      ["fb", "配角", 2, true, "现在在这里", null],
      ["fd", "龙套", 3, false, "", null],
      ["fc", "灵感", 1, false, "", null],
    ]);
    expect(noteMovePickerRows(tree, { kind: "note", id: "n1" }, null)[0].hint).toBe("现在在这里");
    expect(noteMovePickerRows(tree, { kind: "note", id: "n1" }, null).every((row) => row.selectable)).toBe(true);
  });

  it("挪文件夹「配角」：它自己「就是它」、它下面的「龙套」「在它里面」；它的上一层「人物」标「现在在这里」、能选；和 canMoveNoteFolder 一行一行对得上", () => {
    const rows = noteMovePickerRows(tree, { kind: "folder", id: "fb" }, "fa");
    expect(shape(rows)).toEqual([
      [NOTE_MOVE_TOP_ID, "笔记（最外层）", 0, false, "", null],
      ["fa", "人物", 1, true, "现在在这里", null],
      ["fb", "配角", 2, true, "", "就是它"],
      ["fd", "龙套", 3, false, "", "在它里面"],
      ["fc", "灵感", 1, false, "", null],
    ]);
    for (const row of rows) {
      expect(row.unavailable === undefined, row.id).toBe(canMoveNoteFolder(tree, "fb", noteMoveTarget(row.id)));
    }
  });

  it("最外层那一行 → null，别的 → 文件夹 id", () => {
    expect(noteMoveTarget(NOTE_MOVE_TOP_ID)).toBeNull();
    expect(noteMoveTarget("fa")).toBe("fa");
  });

  it("坏数据一个不丢：上一层不在的、绕成圈的挂到最外层（同目录）；空名字叫「未命名文件夹」", () => {
    const broken = [
      folder("fa", "人物"),
      folder("fx", "孤儿", "gone"),
      folder("fy", "圈一", "fz"),
      folder("fz", "圈二", "fy"),
      folder("fw", "  "),
    ];
    const rows = noteMovePickerRows(broken, { kind: "note", id: "n1" }, null);
    expect(rows.map((row) => row.id).sort()).toEqual([NOTE_MOVE_TOP_ID, "fa", "fw", "fx", "fy", "fz"].sort());
    expect(rows.filter((row) => row.id !== NOTE_MOVE_TOP_ID).map((row) => [row.id, row.depth])).toEqual(
      expect.arrayContaining([
        ["fx", 1],
        ["fy", 1],
        ["fz", 1],
      ]),
    );
    expect(rows.find((row) => row.id === "fw")!.label).toBe("未命名文件夹");
  });
});
