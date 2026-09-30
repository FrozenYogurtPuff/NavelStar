import type { PickerRow } from "./pickers";
import type { Note, NoteFolder } from "./types";

/**
 * 笔记文件夹（作者 09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动文件进行
 * 组织」）的几样纯规矩：同一层怎么排、一棵子树里有哪些、能不能挪进去、删之前那句确认怎么说。画在 `variants/FloatSidebar.tsx`，写在
 * `session.tsx`（新建、改名、挪、删），目录怎么挂在 `cardDirectory.ts`。
 *
 * 文件夹**不是卡**：目录里它是一种行（能折、能摊、能往里拖），点它不开标签页。没有位置——作者不手排先后（照 Apple Notes，CONTROL 定）：
 * 同一层**文件夹在前、按名字；笔记在后、按最后修改时间**，拖动只改「在哪个文件夹里」。
 */

/** 新建出来的文件夹叫什么（建好那一行直接进改名，这几个字全选着）。 */
export const NEW_NOTE_FOLDER_TITLE = "新建文件夹";

/** 名字是空的文件夹在屏幕上叫什么（同后端给「删除文件夹前」那一份存档点起名时的兜底）。 */
export const UNNAMED_NOTE_FOLDER = "未命名文件夹";

export function noteFolderTitle(folder: Pick<NoteFolder, "title">): string {
  return folder.title.trim() === "" ? UNNAMED_NOTE_FOLDER : folder.title;
}

/* ———————————————————————————— 同一层怎么排（照 `contracts/note-folder-order-cases.json`） ———————————————————————————— */

/** 逐码位比。**不是** JS 自带的 `<`：那个比的是 UTF-16 单元，码位在 U+FFFF 以上的字（😀）会排到 U+FFFF 以下的（ｚ）前面去。 */
function byCodePoint(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const x = left.next();
    const y = right.next();
    if (x.done === true) return y.done === true ? 0 : -1;
    if (y.done === true) return 1;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

/** 名字的一段：文字（原样，已转小写），或一串 ASCII 数字（去掉前导零之后的长度 + 那几位）。 */
type TitlePart = string | { readonly width: number; readonly digits: string };

/**
 * 名字切成「文字 / 一串 ASCII 数字」交替的几段——第 0、2、4… 段是文字，第 1、3… 段是数字，两头的文字段可以是空串。和后端
 * `backend/storage.py` 的 `note_folder_sort_key`（`re.split(r"([0-9]+)", title.lower())`）是同一种切法：同一个下标上两边永远是同一种段。
 */
function titleParts(title: string): TitlePart[] {
  return title
    .toLowerCase()
    .split(/([0-9]+)/)
    .map((part, index) => {
      if (index % 2 === 0) return part;
      const digits = part.replace(/^0+/, "");
      return { width: digits.length, digits };
    });
}

function comparePart(a: TitlePart, b: TitlePart): number {
  if (typeof a === "string" || typeof b === "string") {
    return typeof a === "string" && typeof b === "string" ? byCodePoint(a, b) : 0;
  }
  // 数值比：去掉前导零之后短的小，一样长的逐位比——多长都不溢出（不转成数）。
  return a.width !== b.width ? (a.width < b.width ? -1 : 1) : byCodePoint(a.digits, b.digits);
}

/**
 * 两个名字谁在前（合同的 1–3 步）：先转小写；切段逐段比，文字按码位、数字按数值；这样比不出先后（只差大小写、只差前导零），再按原来的
 * 名字逐码位比。中文因此按码位（常用字大致是部首—笔画那套次序），**不是拼音**；中文数字、全角数字不认——合同里记着的已知限制。
 */
export function compareNoteFolderTitles(a: string, b: string): number {
  const left = titleParts(a);
  const right = titleParts(b);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const order = comparePart(left[index], right[index]);
    if (order !== 0) return order;
  }
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return byCodePoint(a, b);
}

/** 同一层两个文件夹谁在前：名字（`compareNoteFolderTitles`），名字一模一样的按 id（ULID，就是建的先后；合同第 4 步）。 */
export function compareNoteFolders(a: NoteFolder, b: NoteFolder): number {
  return compareNoteFolderTitles(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * 整串文件夹排成 `GET /work` 的那个样子：先上层后下层（前序，父在子前），同一层照 `compareNoteFolders`。新建、改名、挪完都过它一遍，
 * 本地那一份和下次重读回来的一个样（不等重读）。
 *
 * 上一层不在、绕成圈的（数据坏了）排到最后、一个不丢——同后端 `_preorder`。
 */
export function orderNoteFolders(folders: readonly NoteFolder[]): NoteFolder[] {
  const sorted = [...folders].sort(compareNoteFolders);
  const children = new Map<string | null, NoteFolder[]>();
  for (const folder of sorted) {
    const siblings = children.get(folder.parentId);
    if (siblings === undefined) children.set(folder.parentId, [folder]);
    else siblings.push(folder);
  }
  const ordered: NoteFolder[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null) => {
    for (const folder of children.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      ordered.push(folder);
      walk(folder.id);
    }
  };
  walk(null);
  for (const folder of sorted) if (!seen.has(folder.id)) ordered.push(folder);
  return ordered;
}

/* ———————————————————————————— 子树、挪、删 ———————————————————————————— */

/** 这个文件夹连同它下面每一层的文件夹（id）。它自己不在就是空的。绕成圈也走得完。 */
export function noteFolderSubtree(folders: readonly NoteFolder[], folderId: string): Set<string> {
  const inside = new Set<string>();
  if (!folders.some((folder) => folder.id === folderId)) return inside;
  const pending = [folderId];
  while (pending.length > 0) {
    const at = pending.pop()!;
    if (inside.has(at)) continue;
    inside.add(at);
    for (const folder of folders) if (folder.parentId === at) pending.push(folder.id);
  }
  return inside;
}

/**
 * 能不能把这个文件夹挪到 `parentId` 底下（`null` = 最外层）。**挪不进它自己，也挪不进它下面的文件夹**——那样它就挂在自己身上，
 * 整棵子树从目录里掉出去（后端同样 422）。拖动时的「这一行亮不亮、松手算不算」和 `session.moveNoteFolder` 问的都是这一个函数。
 */
export function canMoveNoteFolder(folders: readonly NoteFolder[], folderId: string, parentId: string | null): boolean {
  if (!folders.some((folder) => folder.id === folderId)) return false;
  if (parentId === null) return true;
  if (!folders.some((folder) => folder.id === parentId)) return false;
  return !noteFolderSubtree(folders, folderId).has(parentId);
}

/** 从最外层一路到这个文件夹（含它自己）；它不在是空的。「里面有当前开着的那张笔记时自动摊开到它」用它。 */
export function noteFolderChain(folders: readonly NoteFolder[], folderId: string | null): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let at = folderId;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const folder = folders.find((one) => one.id === at);
    if (folder === undefined) break;
    chain.unshift(folder.id);
    at = folder.parentId;
  }
  return chain;
}

/** 删一个文件夹会一起带走的：它下面每一层的笔记、它下面每一层的文件夹（不算它自己）。 */
export type NoteFolderContents = { readonly notes: number; readonly folders: number };

export function noteFolderContents(
  folders: readonly NoteFolder[],
  notes: readonly Pick<Note, "folderId">[],
  folderId: string,
): NoteFolderContents {
  const inside = noteFolderSubtree(folders, folderId);
  return {
    notes: notes.filter((note) => note.folderId !== null && inside.has(note.folderId)).length,
    folders: Math.max(0, inside.size - 1),
  };
}

/**
 * 删文件夹之前那一句（CONTROL 定的原话）。里面有东西：说清几条笔记、几个文件夹（是 0 的那一样不说），再说删之前会自动存一份——
 * 后端真的会存（`before-delete`，「删除文件夹「X」前」），作者删错了去「历史版本」里找得回来。空的就一句「删除空文件夹「X」？」——
 * 后端也不存（空文件夹没什么可找回的）。
 */
export function deleteNoteFolderPrompt(title: string, contents: NoteFolderContents): string {
  if (contents.notes === 0 && contents.folders === 0) return `删除空文件夹「${title}」？`;
  const inside = [
    contents.notes > 0 ? `${contents.notes} 条笔记` : null,
    contents.folders > 0 ? `${contents.folders} 个文件夹` : null,
  ].filter((part): part is string => part !== null);
  return `删除文件夹「${title}」？里面的 ${inside.join("、")}会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。`;
}

/* ———————————————————————————— 「移到…」 ———————————————————————————— */

/** 「移到…」选择框最上面那一行（= 最外层）的 id。文件夹的 id 是 ULID，撞不上。 */
export const NOTE_MOVE_TOP_ID = "note-move:top";

export const NOTE_MOVE_TOP_LABEL = "笔记（最外层）";

/** 挪的那一样现在所在的那一层，行右边这么标；选它等于不动（`session.moveNote` / `moveNoteFolder` 同一处不发请求）。 */
export const NOTE_MOVE_HERE = "现在在这里";

/** 挪文件夹时它自己、它下面的文件夹那几行为什么灰（挪不进去——同 `canMoveNoteFolder`）。 */
export const NOTE_MOVE_ITSELF = "就是它";
export const NOTE_MOVE_INSIDE = "在它里面";

/** 选择框里选中的那一行 → 挪进哪个文件夹（`null` = 最外层）。 */
export function noteMoveTarget(rowId: string): string | null {
  return rowId === NOTE_MOVE_TOP_ID ? null : rowId;
}

/**
 * 目录里笔记 / 文件夹「移到…」（触控板不好拖、键盘挪不了，照 Apple Notes 右键菜单里那一项）的选择框里那几行：最上面一行「笔记（最外层）」，
 * 底下一棵文件夹树（先上层后下层、同一层照 `orderNoteFolders`，缩进一层一格）。行 id 就是文件夹 id（最外层是 `NOTE_MOVE_TOP_ID`）。
 *
 * - `at`：挪的那一样现在在哪（`null` = 最外层）。那一行标「现在在这里」，照样能选——选了等于不动。
 * - 挪的是文件夹：**它自己、它下面每一层的文件夹灰掉**（`unavailable`，点不动、说得出为什么）——判法和拖动、`session.moveNoteFolder`
 *   问的是同一个 `canMoveNoteFolder`。不拿掉：树的样子照旧，作者看得见它在哪。
 * - 上一层不在、绕成圈的文件夹（数据坏了）挂到最外层，一个不丢（同目录 `cardDirectory.ts`）。
 */
export function noteMovePickerRows(
  folders: readonly NoteFolder[],
  moving: { readonly kind: "note" | "folder"; readonly id: string },
  at: string | null,
): PickerRow[] {
  const ordered = orderNoteFolders(folders);
  const parentOf = new Map(ordered.map((folder) => [folder.id, folder.parentId]));
  const loopsBack = (folderId: string): boolean => {
    const seen = new Set<string>();
    let above = parentOf.get(folderId) ?? null;
    while (above !== null && !seen.has(above)) {
      if (above === folderId) return true;
      seen.add(above);
      above = parentOf.get(above) ?? null;
    }
    return false;
  };
  const children = new Map<string | null, NoteFolder[]>();
  for (const folder of ordered) {
    const hangs = folder.parentId !== null && parentOf.has(folder.parentId) && !loopsBack(folder.id) ? folder.parentId : null;
    const siblings = children.get(hangs);
    if (siblings === undefined) children.set(hangs, [folder]);
    else siblings.push(folder);
  }

  const reason = (folderId: string): string | undefined => {
    if (moving.kind !== "folder") return undefined;
    if (folderId === moving.id) return NOTE_MOVE_ITSELF;
    return canMoveNoteFolder(folders, moving.id, folderId) ? undefined : NOTE_MOVE_INSIDE;
  };

  const rows: PickerRow[] = [
    { id: NOTE_MOVE_TOP_ID, label: NOTE_MOVE_TOP_LABEL, depth: 0, selectable: true, hint: at === null ? NOTE_MOVE_HERE : "", expandable: false },
  ];
  const seen = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of children.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      const blocked = reason(folder.id);
      rows.push({
        id: folder.id,
        label: noteFolderTitle(folder),
        depth,
        selectable: true,
        hint: folder.id === at ? NOTE_MOVE_HERE : "",
        expandable: (children.get(folder.id) ?? []).length > 0,
        ...(blocked === undefined ? {} : { unavailable: blocked }),
      });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 1);
  return rows;
}
