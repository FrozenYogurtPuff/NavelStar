import { describe, expect, it } from "vitest";
import type { SearchHit } from "./api/writes";
import {
  CARD_FAMILIES,
  FULLTEXT_KINDS,
  cardPickerRows,
  directoryRows,
  folderRowId,
  groupRowId,
  hitCard,
  hitsByCard,
  kindsOfFamilies,
  rowCard,
  rowFolder,
} from "./cardDirectory";
import { CARD_KINDS, cardsOfKind, refKey } from "./cardTemplates";
import { cardsBook } from "./cardTemplates.testkit";
import { orderNoteFolders } from "./noteFolders";
import type { PickerRow } from "./pickers";
import type { Note, NoteFolder, Work } from "./types";

/**
 * 浮窗侧栏的目录（`cardDirectory.ts`）：行全从模板表来。界面那一半（筛选、搜索、手势、抽屉）在 `variants/float-sidebar.test.tsx`。
 */

const rows = directoryRows(cardsBook);
const byId = (id: string, list: readonly PickerRow[] = rows) => {
  const found = list.find((row) => row.id === id);
  if (found === undefined) throw new Error(`目录里没有 ${id}`);
  return found;
};

/** `id` 那一行底下紧挨着的孩子（深一层、到下一个同层或更浅的行为止）。 */
function childrenOf(id: string, list: readonly PickerRow[] = rows): string[] {
  const index = list.findIndex((row) => row.id === id);
  const depth = list[index].depth;
  const out: string[] = [];
  for (let at = index + 1; at < list.length && list[at].depth > depth; at += 1) {
    if (list[at].depth === depth + 1) out.push(list[at].id);
  }
  return out;
}

describe("十二类都在目录里", () => {
  it("每一类一组（组头在第 0 层），书里每一张卡都有且只有一行能打开的，行 id 就是 refKey", () => {
    expect(CARD_KINDS).toHaveLength(12);
    for (const kind of CARD_KINDS) {
      const head = byId(groupRowId(kind));
      expect(head.depth, kind).toBe(0);
      expect(head.selectable).toBe(false);
      for (const card of cardsOfKind(cardsBook, kind)) {
        const matching = rows.filter((row) => row.id === refKey(card));
        expect(matching, refKey(card)).toHaveLength(1);
        expect(matching[0].selectable).toBe(true);
        expect(matching[0].depth).toBeGreaterThan(0);
        expect(rowCard(matching[0].id)).toEqual(card);
      }
    }
    const selectable = rows.filter((row) => row.selectable).length;
    expect(selectable).toBe(CARD_KINDS.reduce((sum, kind) => sum + cardsOfKind(cardsBook, kind).length, 0));
  });

  it("同一章两行：正文那一组里是 chapter:c1，章纲那一组里是 chapterOutline:c1", () => {
    expect(childrenOf(groupRowId("chapter"))).toContain("chapter>volume:v1");
    expect(childrenOf("chapter>volume:v1")).toContain("chapter:c1");
    expect(childrenOf("chapterOutline>volume:v1")).toContain("chapterOutline:c1");
  });

  it("组头、抬头、分格不是卡：rowCard 认不出", () => {
    expect(rowCard(groupRowId("chapter"))).toBeNull();
    expect(rowCard("beat>chapter:c3")).toBeNull();
    expect(rowCard("shelf:concept:人物")).toBeNull();
  });
});

describe("笔记那一组在最上面，和书里的组分两段；组名「正文」「卷纲」（作者 09-29）", () => {
  const groups = (list: readonly PickerRow[]) => list.filter((row) => row.depth === 0);

  it("组的先后：笔记第一，底下照 CARD_KINDS 的先后", () => {
    expect(groups(rows).map((row) => row.id)).toEqual([
      "group:note",
      "group:chapter",
      "group:chapterOutline",
      "group:volume",
      "group:beat",
      "group:line",
      "group:planNode",
      "group:timeNode",
      "group:concept",
      "group:relation",
      "group:material",
      "group:writingRule",
    ]);
  });

  it("组头带着它归哪一段（TreeList 在两段之间画线）：笔记一段，其余一段；组里的行不带", () => {
    expect(groups(rows).map((row) => [row.id, row.division])).toEqual([
      ["group:note", "top"],
      ...groups(rows)
        .slice(1)
        .map((row) => [row.id, "book"]),
    ]);
    expect(rows.filter((row) => row.depth > 0 && row.division !== undefined)).toEqual([]);
  });

  it("组名：装着卷 → 章的那一组叫「正文」，卷卡那一组叫「卷纲」，别的照卡的类型小签；组里的卷抬头照旧是卷名", () => {
    expect(groups(rows).map((row) => row.label)).toEqual([
      "笔记",
      "正文",
      "章纲",
      "卷纲",
      "节拍",
      "故事线",
      "计划节点",
      "时间轴",
      "设定卡",
      "关系卡",
      "参考资料",
      "写作守则",
    ]);
    expect(byId("chapter>volume:v1").label).toBe("卷一 · 青绫");
    expect(byId("beat>volume:v1").label).toBe("卷一 · 青绫");
  });

  it("筛掉笔记：书里那一段照旧、先后不变；只要笔记：只有那一组", () => {
    expect(groups(directoryRows(cardsBook, kindsOfFamilies(new Set(["正文"])))).map((row) => row.id)).toEqual([
      "group:chapter",
      "group:beat",
    ]);
    expect(groups(directoryRows(cardsBook, kindsOfFamilies(new Set(["笔记"])))).map((row) => row.id)).toEqual(["group:note"]);
    expect(groups(directoryRows(cardsBook, kindsOfFamilies(new Set(["正文", "笔记"])))).map((row) => row.id)).toEqual([
      "group:note",
      "group:chapter",
      "group:beat",
    ]);
  });
});

describe("按 parent() 挂：同一类挂在它底下，别的类画成抬头", () => {
  it("章：卷是抬头（不能打开），章挂在它底下；卷那一张自己在「卷纲」那一组里", () => {
    const head = byId("chapter>volume:v1");
    expect(head).toMatchObject({ selectable: false, expandable: true, label: "卷一 · 青绫", depth: 1 });
    expect(childrenOf("chapter>volume:v1")).toEqual([
      "chapter:c1",
      "chapter:c2",
      "chapter:c3",
      "chapter:c4",
      "chapter:c5",
      "chapter:c6",
    ]);
    expect(childrenOf(groupRowId("volume"))).toEqual(["volume:v1", "volume:v2"]);
  });

  it("节拍：抬头一路画到最外面（卷 → 章 → 节拍）", () => {
    expect(childrenOf(groupRowId("beat"))).toEqual(["beat>volume:v1"]);
    expect(childrenOf("beat>volume:v1")).toEqual(["beat>chapter:c1", "beat>chapter:c2", "beat>chapter:c3"]);
    expect(byId("beat>chapter:c3").label).toBe("第3章 青绫纸");
    expect(childrenOf("beat>chapter:c3")).toEqual(["beat:b4", "beat:b5", "beat:b6"]);
  });

  it("计划节点：线是抬头；上一层节点是能打开的一行，孩子挂在它底下（三层）", () => {
    expect(childrenOf(groupRowId("planNode"))).toEqual(["planNode>line:l1", "planNode>line:l2"]);
    expect(childrenOf("planNode>line:l1")).toEqual(["planNode:n1", "planNode:n3", "planNode:n6"]);
    expect(byId("planNode:n1")).toMatchObject({ selectable: true, expandable: true });
    expect(childrenOf("planNode:n1")).toEqual(["planNode:n2"]);
    expect(childrenOf("planNode:n2")).toEqual(["planNode:n7"]);
  });

  it("时间轴：文件夹本身是能打开的卡，时间点挂在它底下", () => {
    expect(childrenOf(groupRowId("timeNode"))).toEqual(["timeNode:sf1", "timeNode:sf2", "timeNode:sf4"]);
    expect(byId("timeNode:sf2").selectable).toBe(true);
    expect(childrenOf("timeNode:sf2")).toEqual(["timeNode:t1", "timeNode:t2", "timeNode:sf3"]);
    expect(childrenOf("timeNode:sf3")).toEqual(["timeNode:t3", "timeNode:t4", "timeNode:t5"]);
  });

  it("设定卡按类型分格；关系卡、资料、守则平铺", () => {
    expect(childrenOf(groupRowId("concept"))).toEqual([
      "shelf:concept:人物",
      "shelf:concept:势力",
      "shelf:concept:物件",
      "shelf:concept:地点",
    ]);
    expect(childrenOf("shelf:concept:人物")).toEqual(["concept:k1", "concept:k5"]);
    expect(childrenOf(groupRowId("relation"))).toEqual(["relation:rel1", "relation:rel2"]);
    expect(childrenOf(groupRowId("writingRule"))).toEqual(["writingRule:r1", "writingRule:r2"]);
  });

  it("名字是卡的标题（和标签页、链接小签同一个）；组头右边是这一组几张", () => {
    expect(byId("planNode:n2").label).toBe("名册第三十七行");
    expect(byId("relation:rel1").label).toBe("沈砚 →怀疑→ 程录事");
    expect(byId(groupRowId("chapter")).hint).toBe("8");
    expect(byId(groupRowId("beat")).hint).toBe("6");
  });

  it("设定 / 关系卡带着别名（搜得到）", () => {
    expect(byId("concept:k1").keywords).toEqual(["沈夜官"]);
    expect(byId("concept:k2").keywords).toBeUndefined();
  });

  it("上一层绕成圈（坏数据）：圈上的卡照样各出一行，一张都不丢", () => {
    const looped: Work = {
      ...cardsBook,
      nodes: cardsBook.nodes.map((node) =>
        node.id === "n1" ? { ...node, parentId: "n2" } : node.id === "n2" ? { ...node, parentId: "n1" } : node,
      ),
    };
    const loopedRows = directoryRows(looped);
    for (const node of looped.nodes) {
      expect(loopedRows.filter((row) => row.id === `planNode:${node.id}`), node.id).toHaveLength(1);
    }
  });
});

describe("笔记文件夹：一种行（不是卡），同一层文件夹在前按名字、笔记在后按最后修改时间（作者 09-29 / CONTROL 定）", () => {
  const note = (id: string, updatedAt: string, folderId: string | null): Note => ({
    id,
    body: `笔记 ${id}`,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt,
    folderId,
  });
  const folder = (id: string, title: string, parentId: string | null = null): NoteFolder => ({ id, title, parentId });
  // 文件夹照 session 手上那一份的排法（`orderNoteFolders`，同 `GET /work`）；乱序给进去。
  const book: Work = {
    ...cardsBook,
    noteFolders: orderNoteFolders([
      folder("c", "第10卷"),
      folder("b", "乙", "a"),
      folder("a", "甲"),
      folder("d", "第2卷"),
      folder("e", "丙", "a"),
    ]),
    notes: [
      ...cardsBook.notes,
      note("n3", "2026-09-27T00:00:00Z", "a"),
      note("n4", "2026-09-29T00:00:00Z", "a"),
      note("n5", "2026-09-25T00:00:00Z", "b"),
    ],
  };
  const list = directoryRows(book);

  it("最外层：文件夹在前（甲 < 第2卷 < 第10卷：按码位、数字按数值），笔记在后（按最后修改时间：nt1 09-28 在 nt2 09-21 前面）", () => {
    expect(childrenOf(groupRowId("note"), list)).toEqual([
      folderRowId("note", "a"),
      folderRowId("note", "d"),
      folderRowId("note", "c"),
      "note:nt1",
      "note:nt2",
    ]);
  });

  it("文件夹里一样：子文件夹在前（丙 < 乙），笔记在后按修改时间（n4 09-29 在 n3 09-27 前面）；再往里一层照样", () => {
    expect(childrenOf(folderRowId("note", "a"), list)).toEqual([
      folderRowId("note", "e"),
      folderRowId("note", "b"),
      "note:n4",
      "note:n3",
    ]);
    expect(childrenOf(folderRowId("note", "b"), list)).toEqual(["note:n5"]);
    expect(byId("note:n5", list).depth).toBe(3);
  });

  it("文件夹那一行：不能选（不是卡，rowCard 认不出）、带 folder、有东西才能折；名字是文件夹名；rowFolder 认得回来", () => {
    const row = byId(folderRowId("note", "a"), list);
    expect(row).toMatchObject({ label: "甲", selectable: false, folder: true, expandable: true, hint: "" });
    expect(byId(folderRowId("note", "e"), list)).toMatchObject({ expandable: false, folder: true });
    expect(rowCard(row.id)).toBeNull();
    expect(rowFolder(row.id)).toEqual({ kind: "note", id: "a" });
    expect(rowFolder("note:nt1")).toBeNull();
    expect(rowFolder(groupRowId("note"))).toBeNull();
    // 别的组、别的行不带 folder。
    expect(list.filter((one) => one.folder === true).every((one) => one.id.startsWith("folder:note:"))).toBe(true);
    // 组头数的是笔记（5 张），不算文件夹。
    expect(byId(groupRowId("note"), list).hint).toBe("5");
  });

  it("没名字的文件夹叫「未命名文件夹」", () => {
    const unnamed = directoryRows({ ...book, noteFolders: [folder("z", "  ")] });
    expect(byId(folderRowId("note", "z"), unnamed).label).toBe("未命名文件夹");
  });

  it("坏数据一个不丢：文件夹的上一层不在 / 两个文件夹绕成圈 / 笔记的文件夹不在，都挂在组头底下", () => {
    const broken = directoryRows({
      ...book,
      noteFolders: [folder("x", "孤", "gone"), folder("p", "圈一", "q"), folder("q", "圈二", "p")],
      notes: [note("n9", "2026-09-20T00:00:00Z", "gone")],
    });
    for (const id of [folderRowId("note", "x"), folderRowId("note", "p"), folderRowId("note", "q"), "note:n9"]) {
      expect(broken.filter((row) => row.id === id), id).toHaveLength(1);
    }
    expect(childrenOf(groupRowId("note"), broken)).toEqual(
      expect.arrayContaining([folderRowId("note", "x"), "note:n9"]),
    );
  });

  it("上下文「＋ 添加笔记」（cardPickerRows）就是这棵树往外挪一层：文件夹那几行只是分组（不能挑），笔记能挑", () => {
    const picker = cardPickerRows(book, "note");
    expect(picker.map((row) => [row.id, row.depth, row.selectable])).toEqual([
      [folderRowId("note", "a"), 0, false],
      [folderRowId("note", "e"), 1, false],
      [folderRowId("note", "b"), 1, false],
      ["note:n5", 2, true],
      ["note:n4", 1, true],
      ["note:n3", 1, true],
      [folderRowId("note", "d"), 0, false],
      [folderRowId("note", "c"), 0, false],
      ["note:nt1", 0, true],
      ["note:nt2", 0, true],
    ]);
  });
});

describe("类型筛选", () => {
  it("小签从模板表收出来，先后照目录里各组（笔记在最前）：笔记 / 正文 / 大纲 / 计划 / 时间轴 / 设定 / 关系 / 资料 / 守则", () => {
    expect(CARD_FAMILIES).toEqual(["笔记", "正文", "大纲", "计划", "时间轴", "设定", "关系", "资料", "守则"]);
  });

  it("一枚都不选 = 全部；选几枚就只出那几组", () => {
    expect(kindsOfFamilies(new Set())).toEqual([...CARD_KINDS]);
    expect(kindsOfFamilies(new Set(["正文"]))).toEqual(["chapter", "beat"]);
    expect(kindsOfFamilies(new Set(["大纲", "设定"]))).toEqual(["chapterOutline", "volume", "concept"]);
    const filtered = directoryRows(cardsBook, kindsOfFamilies(new Set(["计划"])));
    expect(filtered.filter((row) => row.depth === 0).map((row) => row.id)).toEqual([groupRowId("line"), groupRowId("planNode")]);
  });
});

describe("连正文一起搜：命中落到卡，一张卡一行", () => {
  const hit = (kind: SearchHit["kind"], id: string, field: string, count = 1): SearchHit => ({
    kind,
    id,
    title: "",
    field,
    timePointId: null,
    path: "",
    count,
    excerpt: `${kind}:${id}:${field}`,
    match: "",
  });

  it("章纲命中落到章纲那张卡，别的照同名的类", () => {
    expect(hitCard(hit("chapter", "c1", "outline"))).toEqual({ kind: "chapterOutline", id: "c1" });
    expect(hitCard(hit("chapter", "c1", "text"))).toEqual({ kind: "chapter", id: "c1" });
    expect(hitCard(hit("concept", "k1", "snapshot"))).toEqual({ kind: "concept", id: "k1" });
    // ~~["chapter", "chapterOutline", "volume", "planNode", "concept", "relation", "material"]~~：单子 SEARCHALL 后端补了四类（类名同卡的类名）。只剩节拍不在。
    expect(FULLTEXT_KINDS).toEqual([
      "chapter", "chapterOutline", "volume", "line", "planNode", "timeNode", "concept", "relation", "material", "writingRule", "note",
    ]);
    expect(hitCard(hit("note", "nt1", "body"))).toEqual({ kind: "note", id: "nt1" });
    expect(hitCard(hit("timeNode", "t3", "description"))).toEqual({ kind: "timeNode", id: "t3" });
  });

  it("同一张卡的几个字段合成一行（处数相加），先后照第一次命中；书里已经没有的卡不出", () => {
    const merged = hitsByCard(cardsBook, [
      hit("chapter", "c3", "title"),
      hit("planNode", "n3", "body", 2),
      hit("chapter", "c3", "text", 3),
      hit("chapter", "c3", "outline"),
      hit("material", "gone", "body"),
    ]);
    expect(merged.map((one) => [refKey(one.card), one.count, one.excerpt])).toEqual([
      ["chapter:c3", 4, "chapter:c3:title"],
      ["planNode:n3", 2, "planNode:n3:body"],
      ["chapterOutline:c3", 1, "chapter:c3:outline"],
    ]);
  });
});
