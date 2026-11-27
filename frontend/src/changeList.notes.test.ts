import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  cardTitle,
  NOTE_FOLDER_ADD_NOT_EMPTY,
  NOTE_FOLDER_GONE,
  NOTE_FOLDER_LOOP,
  NOTE_FOLDER_NOT_EMPTY,
  parseApplication,
  settledShow,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type ChangeVerdict,
  type UndoWork,
  type WorkText,
} from "./changeList";
import type { Note, NoteFolder } from "./types";
import applicationsRaw from "../../contracts/change-applications.json?raw";
import { backendRecordOf, legacyDeleteRecordOf } from "./test-fixtures/backendRecord";

/*
  笔记、笔记文件夹那 8 类（G 单，作者 10-15「建议做的全做」）：判定、卡面（名字照查得到的写、不印 id）、采纳记录（键集合照合同）、撤回。
  后端那一半（`propose_note`、采纳绑定）在 `backend/tests/test_propose_note.py`。
*/

const applicationContract = JSON.parse(applicationsRaw) as {
  kinds: Record<string, { fields: string[]; proposalKind: string | null }>;
};

const note = (id: string, body: string, folderId: string | null, at = "2026-10-01T00:00:00.000Z"): Note => ({
  id,
  body,
  folderId,
  createdAt: "2026-09-30T00:00:00.000Z",
  updatedAt: at,
});
const folder = (id: string, title: string, parentId: string | null): NoteFolder => ({ id, title, parentId });

/** 书里那几样：「旧稿」底下一层「第一卷」；「空的」里什么都没有。 */
const NOTES: readonly Note[] = [
  note("n1", "青绫纸的来历\n纸背有墨点。", "f1", "2026-10-03T00:00:00.000Z"),
  note("n2", "火班名单", null, "2026-10-02T00:00:00.000Z"),
  note("n3", "第一卷提纲", "f2", "2026-10-01T00:00:00.000Z"),
];
const FOLDERS: readonly NoteFolder[] = [folder("f1", "旧稿", null), folder("f2", "第一卷", "f1"), folder("f3", "空的", null)];

function work(notes: readonly Note[] = NOTES, folders: readonly NoteFolder[] = FOLDERS): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    note: (id) => {
      const one = notes.find((x) => x.id === id);
      return one === undefined
        ? undefined
        : { body: one.body, folderId: one.folderId, createdAt: one.createdAt, updatedAt: one.updatedAt };
    },
    noteFolder: (id) => {
      const one = folders.find((x) => x.id === id);
      return one === undefined
        ? undefined
        : {
            title: one.title,
            parentId: one.parentId,
            notes: notes.filter((x) => x.folderId === id).length,
            folders: folders.filter((x) => x.parentId === id).length,
          };
    },
  };
}

function undoWork(notes: readonly Note[] = NOTES, folders: readonly NoteFolder[] = FOLDERS): UndoWork {
  return {
    chapterTexts: {},
    chapters: [],
    timeNodes: [],
    lines: [],
    nodes: [],
    concepts: [],
    relations: [],
    volumes: [],
    materials: [],
    writingRules: [],
    notes,
    noteFolders: folders,
  };
}

function item(kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target,
    payload,
    rationale: "因为",
    base,
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 后端 `propose_note` 记下的那 8 种形状（`agent_tools.py`，同 `design.md`）。 */
const ITEMS = {
  add: (folderId: string | null = "f1") =>
    item("note.add", { noteId: "n9" }, { noteId: "n9", body: "南市火情\n夜禁三刻落锁。", folderId }, { exists: false, noteId: "n9" }),
  edit: (was = "火班名单") =>
    item(
      "note.edit",
      { noteId: "n2" },
      { noteId: "n2", before: { body: was }, after: { body: "火班名单\n甲班：沈砚" } },
      { noteId: "n2", before: { body: was } },
    ),
  move: (to: string | null = null, was: string | null = "f1") =>
    item("note.move", { noteId: "n1" }, { noteId: "n1", folderId: to }, { exists: true, noteId: "n1", folderId: was }),
  remove: (body = "青绫纸的来历\n纸背有墨点。") =>
    item(
      "note.remove",
      { noteId: "n1" },
      {},
      {
        exists: true,
        noteId: "n1",
        body,
        folderId: "f1",
        createdAt: "2026-09-30T00:00:00.000Z",
        updatedAt: "2026-10-03T00:00:00.000Z",
      },
    ),
  folderAdd: (parentId: string | null = "f1") =>
    item("note.folder.add", { folderId: "f9" }, { folderId: "f9", title: "人物小传", parentId }, { exists: false, folderId: "f9" }),
  folderRename: (was = "旧稿") =>
    item(
      "note.folder.rename",
      { folderId: "f1" },
      { folderId: "f1", before: { title: was }, after: { title: "旧稿（废）" } },
      { folderId: "f1", before: { title: was } },
    ),
  folderMove: (to: string | null = "f3", was: string | null = "f1") =>
    item("note.folder.move", { folderId: "f2" }, { folderId: "f2", parentId: to }, { exists: true, folderId: "f2", parentId: was }),
  folderRemove: (id = "f3", title = "空的") =>
    item("note.folder.remove", { folderId: id }, {}, { exists: true, folderId: id, title, parentId: null }),
};

/** 卡上摆出来的每一格的值（键是判定层那张表的键，值是给作者看的字）。 */
function shown(verdict: ChangeVerdict): { before: Record<string, string | null>; after: Record<string, string | null> } {
  if (verdict.outcome === "unrecognised" || verdict.outcome === "ambiguous") throw new Error(verdict.outcome);
  const detail = verdict.detail;
  if (detail.of !== "structural") throw new Error(detail.of);
  const flat = (fields: typeof detail.after) => Object.fromEntries(Object.entries(fields).map(([key, view]) => [key, view.value]));
  return { before: "before" in detail && detail.before !== undefined ? flat(detail.before) : {}, after: flat(detail.after) };
}

/** 卡上那几格的字里不许出现任何一个 id（作者 10-15「删除一切莫名其妙出现的编号」）。 */
function noIds(verdict: ChangeVerdict) {
  const { before, after } = shown(verdict);
  const words = [...Object.values(before), ...Object.values(after)].join(" ");
  for (const id of ["n1", "n2", "n9", "f1", "f2", "f3", "f9"]) expect([id, words.includes(id)]).toEqual([id, false]);
}

describe("笔记那 8 类 · 判定与卡面", () => {
  it("新建笔记：正文、放进哪个文件夹（写名字）；放在最外层写「最外层」；采纳交出 noteAdd，id 用后端铸的那个", () => {
    const verdict = assess(ITEMS.add(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict).after).toEqual({ body: "南市火情\n夜禁三刻落锁。", folderId: "旧稿" });
    noIds(verdict);
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "noteAdd", noteId: "n9", folderId: "f1", body: "南市火情\n夜禁三刻落锁。" });
    expect(shown(assess(ITEMS.add(null), work())).after.folderId).toBe("最外层");
  });

  it("新建笔记放进的文件夹已经不在了：目标已经找不到（不当成最外层放行），卡上不印那个 id", () => {
    const verdict = assess(ITEMS.add("gone"), work());
    expect(verdict.outcome).toBe("missing");
    expect(shown(verdict).after.folderId).toBe("书里没有的一个文件夹");
  });

  it("改正文：画逐字对照（文本那一形），漂移比的是提议那一刻的正文", () => {
    const ready = assess(ITEMS.edit(), work());
    expect(ready.outcome).toBe("ready");
    expect(ready.outcome === "ready" && ready.detail).toEqual({ of: "text", current: "火班名单", proposed: "火班名单\n甲班：沈砚" });
    expect(ready.outcome === "ready" && ready.apply).toEqual({ to: "noteEdit", noteId: "n2", body: "火班名单\n甲班：沈砚" });

    const drifted = assess(ITEMS.edit("火班名单（旧）"), work());
    expect(drifted.outcome).toBe("drifted");
    expect(drifted.outcome === "drifted" && drifted.changedField).toBe("正文");

    expect(assess(ITEMS.edit(), work(NOTES.filter((one) => one.id !== "n2"))).outcome).toBe("missing");
  });

  it("挪笔记：所在文件夹「旧稿 → 最外层」；要去的文件夹不在 → 找不到；作者在提议之后挪过它 → 已经变过", () => {
    const verdict = assess(ITEMS.move(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { folderId: "旧稿" }, after: { folderId: "最外层" } });
    noIds(verdict);
    expect(assess(ITEMS.move("gone"), work()).outcome).toBe("missing");
    const moved = assess(ITEMS.move(null, "f3"), work());
    expect(moved.outcome).toBe("drifted");
  });

  it("删笔记：「笔记 青绫纸的来历 → 删除」；删掉了 → 找不到；作者后来改过正文：照样能删，卡上说一句", () => {
    const verdict = assess(ITEMS.remove(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { noteId: "青绫纸的来历" }, after: { noteId: "删除" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "noteRemove", noteId: "n1" });
    expect(assess(ITEMS.remove(), work(NOTES.filter((one) => one.id !== "n1"))).outcome).toBe("missing");
    const edited = assess(ITEMS.remove("青绫纸的来历"), work());
    expect(edited.outcome).toBe("drifted");
    expect(edited.outcome === "drifted" && edited.apply).toEqual({ to: "noteRemove", noteId: "n1" });
  });

  it("新建文件夹 / 改名 / 挪：名字照查得到的写，不印 id", () => {
    const add = assess(ITEMS.folderAdd(), work());
    expect(shown(add).after).toEqual({ title: "人物小传", parentId: "旧稿" });
    expect(add.outcome === "ready" && add.apply).toEqual({ to: "noteFolderAdd", folderId: "f9", title: "人物小传", parentId: "f1" });
    expect(assess(ITEMS.folderAdd("gone"), work()).outcome).toBe("missing");

    const rename = assess(ITEMS.folderRename(), work());
    expect(shown(rename)).toEqual({ before: { title: "旧稿" }, after: { title: "旧稿（废）" } });
    expect(assess(ITEMS.folderRename("别的名字"), work()).outcome).toBe("drifted");

    const move = assess(ITEMS.folderMove(), work());
    expect(shown(move)).toEqual({ before: { parentId: "旧稿" }, after: { parentId: "空的" } });
    expect(move.outcome === "ready" && move.apply).toEqual({ to: "noteFolderMove", folderId: "f2", parentId: "f3" });
    noIds(move);
    expect(assess(ITEMS.folderMove("gone"), work()).outcome).toBe("missing");
  });

  it("删文件夹只对空文件夹开放：作者后来往里放了东西 → 不给采纳，说清里面有几条笔记、几个子文件夹", () => {
    const empty = assess(ITEMS.folderRemove(), work());
    expect(empty.outcome).toBe("ready");
    expect(shown(empty)).toEqual({ before: { folderId: "空的" }, after: { folderId: "删除" } });

    const full = assess(ITEMS.folderRemove("f1", "旧稿"), work());
    expect(full.outcome).toBe("drifted");
    expect(full.outcome === "drifted" && full.apply).toBeNull();
    expect(full.outcome === "drifted" && full.why).toBe(NOTE_FOLDER_NOT_EMPTY(1, 1));
    expect(NOTE_FOLDER_NOT_EMPTY(1, 1)).toBe("这个文件夹里现在有 1 条笔记、1 个子文件夹，只能删空文件夹；先把里面的挪走或删掉，再来采纳");
    expect(NOTE_FOLDER_NOT_EMPTY(0, 2)).toBe("这个文件夹里现在有 2 个子文件夹，只能删空文件夹；先把里面的挪走或删掉，再来采纳");
  });

  it("卡的抬头：类名 + 名字（笔记的名字是正文第一行；删、改取提议那一刻的）", () => {
    expect(cardTitle(ITEMS.add(), work())).toBe("笔记新增：南市火情");
    expect(cardTitle(ITEMS.edit(), work())).toBe("笔记修改：火班名单");
    expect(cardTitle(ITEMS.move(), work())).toBe("笔记移动：青绫纸的来历");
    expect(cardTitle(ITEMS.remove(), work([]))).toBe("笔记删除：青绫纸的来历");
    expect(cardTitle(ITEMS.folderAdd(), work())).toBe("笔记文件夹新增：人物小传");
    expect(cardTitle(ITEMS.folderRename(), work())).toBe("笔记文件夹改名：旧稿 → 旧稿（废）");
    expect(cardTitle(ITEMS.folderMove(), work())).toBe("笔记文件夹移动：第一卷");
    expect(cardTitle(ITEMS.folderRemove(), work([], []))).toBe("笔记文件夹删除：空的");
  });

  it("早先写下的 WorkText 没有笔记那两格：一律判「目标已经找不到」，不当成「都在」放行", () => {
    const bare = { ...work() };
    delete bare.note;
    delete bare.noteFolder;
    expect(assess(ITEMS.edit(), bare).outcome).toBe("missing");
    expect(assess(ITEMS.add(), bare).outcome).toBe("missing");
    expect(assess(ITEMS.add(null), bare).outcome).toBe("ready");
  });
});

const RECEIPT: ApplyReceipt = {} as ApplyReceipt;

/** 采纳那一刻的记录：按下采纳时的作品 → 写完之后的作品。 */
function recordOf(apply: ChangeApply, before: UndoWork = undoWork(), after: UndoWork = undoWork()): Application {
  // 第 3–5 批的记录前端不拼了：拿后端抄本 / 老形状抄本（`test-fixtures/backendRecord.ts`）。
  const one = applicationOf(apply, before, after, RECEIPT) ?? backendRecordOf(apply, before, after, RECEIPT) ?? legacyDeleteRecordOf(apply, before);
  if (one === null) throw new Error(`没记下：${apply.to}`);
  return one;
}

function adopted(kind: string, application: Application): ChangeItemView {
  return { ...item(kind, {}, {}, {}), status: "adopted", application: application as ChangeItemView["application"] };
}

describe("笔记那 8 类 · 采纳记录", () => {
  const cases: [string, ChangeApply][] = [
    ["noteEdit", { to: "noteEdit", noteId: "n2", body: "火班名单\n甲班：沈砚" }],
    ["noteMove", { to: "noteMove", noteId: "n1", folderId: null }],
    ["noteRemove", { to: "noteRemove", noteId: "n1" }],
    ["noteFolderRename", { to: "noteFolderRename", folderId: "f1", title: "旧稿（废）" }],
    ["noteFolderMove", { to: "noteFolderMove", folderId: "f2", parentId: "f3" }],
    ["noteFolderRemove", { to: "noteFolderRemove", folderId: "f3" }],
  ];

  it.each(cases)("%s：键集合恰好是合同那一张、读得回来", (kind, apply) => {
    const one = recordOf(apply);
    expect(Object.keys(one).sort()).toEqual([...applicationContract.kinds[kind].fields].sort());
    expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
  });

  it("noteAdd / noteFolderAdd：记录由后端拼（键集合照合同、读得回来，前端不再拼）", () => {
    expect(applicationOf({ to: "noteAdd", noteId: "n9", folderId: "f1", body: "南市火情" }, undoWork(), undoWork(), RECEIPT)).toBeNull();
    expect(applicationOf({ to: "noteFolderAdd", folderId: "f9", title: "人物小传", parentId: null }, undoWork(), undoWork(), RECEIPT)).toBeNull();
    for (const one of [
      { kind: "noteAdd", noteId: "n9", folderId: "f1", body: "南市火情" } as Application,
      { kind: "noteFolderAdd", folderId: "f9", title: "人物小传", parentId: null } as Application,
    ]) {
      expect(Object.keys(one).sort()).toEqual([...applicationContract.kinds[one.kind].fields].sort());
      expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
    }
  });

  it("读不懂的形状读成 `null`（撤回那一格就说「已经修改，无法撤回」，不猜）", () => {
    expect(parseApplication({ kind: "noteAdd", noteId: "n9", folderId: null, body: "  " })).toBeNull();
    expect(parseApplication({ kind: "noteAdd", noteId: "n9", folderId: null, body: "x", extra: 1 })).toBeNull();
    expect(parseApplication({ kind: "noteMove", noteId: "n1", before: { folderId: "f1", x: 1 }, after: { folderId: null } })).toBeNull();
    // 改正文的记录少了那个时间：撤回放不回原来那一格，读成 `null`（撤不回），不猜成「现在」。
    expect(parseApplication({ kind: "noteEdit", noteId: "n2", before: { body: "a" }, after: { body: "b" } })).toBeNull();
    expect(parseApplication({ kind: "noteRemove", noteId: "n1", body: "x", folderId: null, createdAt: "t" })).toBeNull();
    expect(parseApplication({ kind: "noteFolderAdd", folderId: "f9", title: "", parentId: null })).toBeNull();
  });

  it("删笔记的记录连两个时间一起记（撤回要原样放回去）；改、挪记的「前」是按下采纳那一刻的", () => {
    expect(recordOf({ to: "noteRemove", noteId: "n1" })).toEqual({
      kind: "noteRemove",
      noteId: "n1",
      body: "青绫纸的来历\n纸背有墨点。",
      folderId: "f1",
      createdAt: "2026-09-30T00:00:00.000Z",
      updatedAt: "2026-10-03T00:00:00.000Z",
    });
    expect(recordOf({ to: "noteMove", noteId: "n1", folderId: null })).toEqual({
      kind: "noteMove",
      noteId: "n1",
      before: { folderId: "f1" },
      after: { folderId: null },
    });
    expect(recordOf({ to: "noteFolderMove", folderId: "f2", parentId: "f3" })).toEqual({
      kind: "noteFolderMove",
      folderId: "f2",
      before: { parentId: "f1" },
      after: { parentId: "f3" },
    });
  });

  it("按下采纳时目标已经不在：记不下来（`null`），不编一份", () => {
    expect(applicationOf({ to: "noteEdit", noteId: "gone", body: "x" }, undoWork(), undoWork(), RECEIPT)).toBeNull();
    expect(applicationOf({ to: "noteFolderRemove", folderId: "gone" }, undoWork(), undoWork(), RECEIPT)).toBeNull();
  });

  it("已采纳的卡照记录画：删笔记画「青绫纸的来历 → 删除」，挪画「旧稿 → 最外层」，改正文画逐字", () => {
    const removed = settledShow(adopted("note.remove", recordOf({ to: "noteRemove", noteId: "n1" })), work([]));
    expect(removed).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { noteId: { label: "笔记", value: "青绫纸的来历" } },
        after: { noteId: { label: "笔记", value: "删除" } },
      },
    });
    const moved = settledShow(adopted("note.move", recordOf({ to: "noteMove", noteId: "n1", folderId: null })), work());
    expect(moved?.of === "detail" && moved.detail.of === "structural" && moved.detail.before.folderId.value).toBe("旧稿");
    expect(moved?.of === "detail" && moved.detail.of === "structural" && moved.detail.after.folderId.value).toBe("最外层");
    const edited = settledShow(adopted("note.edit", recordOf({ to: "noteEdit", noteId: "n2", body: "火班名单\n甲班" })), work());
    expect(edited).toEqual({ of: "detail", detail: { of: "text", current: "火班名单", proposed: "火班名单\n甲班" } });
  });
});

describe("笔记那 8 类 · 撤回", () => {
  const undo = (kind: string, apply: ChangeApply, now: UndoWork, before: UndoWork = undoWork()) =>
    assessUndo(adopted(kind, recordOf(apply, before)), now);

  it("撤回删笔记：照记录原样放回去，连两个时间（列表按最后修改时间排，少了它就跑到最上面）", () => {
    const now = undoWork(NOTES.filter((one) => one.id !== "n1"));
    expect(undo("note.remove", { to: "noteRemove", noteId: "n1" }, now)).toEqual({
      outcome: "revertible",
      apply: {
        to: "noteRestore",
        noteId: "n1",
        body: "青绫纸的来历\n纸背有墨点。",
        folderId: "f1",
        createdAt: "2026-09-30T00:00:00.000Z",
        updatedAt: "2026-10-03T00:00:00.000Z",
      },
    });
    // 那一张又有了（同 id）：撤不回；原来那个文件夹也删了：说为什么。
    expect(undo("note.remove", { to: "noteRemove", noteId: "n1" }, undoWork()).outcome).toBe("modified");
    const homeless = undoWork(
      NOTES.filter((one) => one.id !== "n1"),
      FOLDERS.filter((one) => one.id !== "f1"),
    );
    expect(undo("note.remove", { to: "noteRemove", noteId: "n1" }, homeless)).toEqual({ outcome: "modified", why: NOTE_FOLDER_GONE });
  });

  it("撤回新建笔记 = 删掉它；作者接手改过一个字就撤不回", () => {
    const noteAdded = adopted("note.add", { kind: "noteAdd", noteId: "n9", folderId: "f1", body: "南市火情" });
    const added = [note("n9", "南市火情", "f1"), ...NOTES];
    expect(assessUndo(noteAdded, undoWork(added))).toEqual({
      outcome: "revertible",
      apply: { to: "noteRemove", noteId: "n9" },
    });
    const touched = [note("n9", "南市火情！", "f1"), ...NOTES];
    expect(assessUndo(noteAdded, undoWork(touched)).outcome).toBe("modified");
  });

  it("撤回改正文 / 挪笔记：现在还是写进去的那一份才撤；原来那个文件夹没了说为什么", () => {
    const edited = NOTES.map((one) => (one.id === "n2" ? { ...one, body: "火班名单\n甲班" } : one));
    // 连最后修改时间（按下采纳那一刻的）一起写回去：笔记按它排，回到列表里原来那一格。
    expect(undo("note.edit", { to: "noteEdit", noteId: "n2", body: "火班名单\n甲班" }, undoWork(edited))).toEqual({
      outcome: "revertible",
      apply: { to: "noteEdit", noteId: "n2", body: "火班名单", updatedAt: "2026-10-02T00:00:00.000Z" },
    });
    expect(undo("note.edit", { to: "noteEdit", noteId: "n2", body: "火班名单\n甲班" }, undoWork()).outcome).toBe("modified");

    const moved = NOTES.map((one) => (one.id === "n1" ? { ...one, folderId: null } : one));
    expect(undo("note.move", { to: "noteMove", noteId: "n1", folderId: null }, undoWork(moved))).toEqual({
      outcome: "revertible",
      apply: { to: "noteMove", noteId: "n1", folderId: "f1" },
    });
    expect(
      undo("note.move", { to: "noteMove", noteId: "n1", folderId: null }, undoWork(moved, FOLDERS.filter((one) => one.id !== "f1"))),
    ).toEqual({ outcome: "modified", why: NOTE_FOLDER_GONE });
  });

  it("撤回新建文件夹：只删空的（删文件夹连里面的一起删，不能顺手删掉作者后来放进去的）", () => {
    const folders = [...FOLDERS, folder("f9", "人物小传", null)];
    const folderAdded = adopted("note.folder.add", { kind: "noteFolderAdd", folderId: "f9", title: "人物小传", parentId: null });
    expect(assessUndo(folderAdded, undoWork(NOTES, folders))).toEqual({
      outcome: "revertible",
      apply: { to: "noteFolderRemove", folderId: "f9" },
    });
    const filled = [...NOTES, note("n8", "沈砚", "f9")];
    expect(assessUndo(folderAdded, undoWork(filled, folders))).toEqual({ outcome: "modified", why: NOTE_FOLDER_ADD_NOT_EMPTY(1, 0) });
  });

  it("撤回文件夹改名 / 挪 / 删：同 id、同名字、同上级建回来；挪回去会套圈就说出来", () => {
    const renamed = FOLDERS.map((one) => (one.id === "f1" ? { ...one, title: "旧稿（废）" } : one));
    expect(undo("note.folder.rename", { to: "noteFolderRename", folderId: "f1", title: "旧稿（废）" }, undoWork(NOTES, renamed))).toEqual({
      outcome: "revertible",
      apply: { to: "noteFolderRename", folderId: "f1", title: "旧稿" },
    });

    const moved = FOLDERS.map((one) => (one.id === "f2" ? { ...one, parentId: "f3" } : one));
    const apply: ChangeApply = { to: "noteFolderMove", folderId: "f2", parentId: "f3" };
    expect(undo("note.folder.move", apply, undoWork(NOTES, moved))).toEqual({
      outcome: "revertible",
      apply: { to: "noteFolderMove", folderId: "f2", parentId: "f1" },
    });
    // 作者后来把「旧稿」挪进了「第一卷」底下：把「第一卷」挪回「旧稿」就套成圈了。
    const looped = moved.map((one) => (one.id === "f1" ? { ...one, parentId: "f2" } : one));
    expect(undo("note.folder.move", apply, undoWork(NOTES, looped))).toEqual({ outcome: "modified", why: NOTE_FOLDER_LOOP });

    const removed = FOLDERS.filter((one) => one.id !== "f3");
    expect(undo("note.folder.remove", { to: "noteFolderRemove", folderId: "f3" }, undoWork(NOTES, removed))).toEqual({
      outcome: "revertible",
      apply: { to: "noteFolderAdd", folderId: "f3", title: "空的", parentId: null },
    });
  });

  it("撤回那一层手上没有笔记那两张表：一律撤不回，不当成「一条都没有」（那样删掉的笔记会被判成能放回去）", () => {
    const bare = undoWork(NOTES.filter((one) => one.id !== "n1"));
    delete bare.notes;
    delete bare.noteFolders;
    expect(undo("note.remove", { to: "noteRemove", noteId: "n1" }, bare)).toEqual({ outcome: "modified" });
  });
});
