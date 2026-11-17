import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { searchWork, type Fetched, type SearchResults } from "../api/writes";
import {
  CARD_FAMILIES,
  FULLTEXT_KINDS,
  folderRowId,
  groupRowId,
  hitsByCard,
  kindsOfFamilies,
  directoryRows,
  rowCard,
  rowFolder,
} from "../cardDirectory";
import { cardGlyph, cardTitle, cardTypeLabel, refKey, type CardKind, type CardRef } from "../cardTemplates";
import {
  canMoveNoteFolder,
  deleteNoteFolderPrompt,
  noteFolderChain,
  noteFolderContents,
  noteFolderSubtree,
  noteFolderTitle,
  noteMovePickerRows,
  noteMoveTarget,
  NOTE_MOVE_TOP_ID,
  orderNoteFolders,
} from "../noteFolders";
import { liveFieldsOf, liveShadowOf, liveValueMarkOf, type LiveFaint, type LiveLayer, type LiveRowMark } from "../liveShadow";
import { noteTitle } from "../model";
import type { PickerRow } from "../pickers";
import { SEARCH_TRUNCATED_NOTICE, searchFailureMessage } from "../search";
import type { Note, NoteFolder, Work } from "../types";
import { Glyph } from "../ui";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import {
  FolderRenameRow,
  MenuButton,
  useNoteDrag,
  type DragItem,
  type DropSpot,
  type MenuChoice,
} from "./NoteFolderControls";
import { liveLockLead } from "../liveMode";
import { useLiveLock } from "../session";
import { usePicker } from "./PickerHost";
import { liveAddedClass, liveAddedWord, LiveCharDiff, liveMarkClass, liveMarkLabel } from "./liveShadowUi";
import { TreeList, useTreeListState, type TreeLiveLook } from "./TreeList";

/**
 * 浮窗的目录侧栏（设计 `docs/float-cards-design.md` §3，单子 F2）：搜索框 + 类型筛选 +「连正文一起搜」开关 + 十二类各一组的目录树，
 * 开着「连正文一起搜」时下面单列一段「正文命中」。目录的行从模板表来（`cardDirectory.ts`），画它的是和模态选择器同一份列表体（`TreeList`）。
 * 笔记那一组在最上面，底下一条淡分割线再接书里的那些组（作者 09-29）；筛选、搜索把哪一边整个拿掉了就没有线。
 *
 * - **点一行 = 在当前标签页打开；⌘ / Ctrl 点、中键点 = 后台新标签页**（设计 §4）。这里只把事件交上去，怎么开在 `FloatWindows`。
 * - **按标题搜**是前端现搜：即时、一个请求都不发、保留祖先（`TreeList` 那一套），设定 / 关系卡连别名一起认。
 * - **连正文一起搜**要问后端（`GET /search`）：防抖、空词不发、只认最后一次回来的（同 `SearchLayer` 那一道闸，否则改了词之后旧词的结果
 *   后回来会盖掉新的）。字段级的命中按卡合并，一张卡一行。
 * - 一打开，各组都**折着**，只摊开当前这张卡所在的那一组：大书一摊开就是几千行，侧栏只有 200px。在搜的时候折叠不算数（`TreeList`）。
 *
 * ## 「笔记」那一组能整理（作者 09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动
 * 文件进行组织」）
 *
 * - 组头那颗「＋ 新建」点开一个小下拉：**新建笔记 / 新建文件夹**，建在最外层；每个文件夹行悬停时右边出一颗「＋」，同一个下拉，建在这个
 *   文件夹里（CONTROL 定：不然建完每次都得拖进去），旁边一颗「···」：改名 / 移到… / 删除。新建笔记照 N2：当前标签页打开、光标落进
 *   正文；新建文件夹：那一行直接进改名，「新建文件夹」全选着，回车定名、Esc 取消（= 保留默认名）。
 * - 每张笔记那一行悬停时右边也出一颗「···」（样子、位置同文件夹行那颗）：移到… / 删除。删除交给卡片那一格（`onRemove`，同卡上「删除」
 *   那一颗：页面上的确认框，删法照笔记模板的 `remove`）。
 * - 文件夹行默认折着（后来才出现的也折着）；当前开着的那张笔记在哪个文件夹里，就摊开到它。点文件夹行 = 折 / 展，不开标签页。
 * - **拖**（`useNoteDrag`）：笔记、文件夹都能拖；拖到一个文件夹行上 = 放进去（那一行亮一圈），悬停 `HOVER_EXPAND_MS` 折着的文件夹自己摊开；
 *   拖到「笔记」组头、最外层那几张笔记上、笔记这一组底下的空白 = 挪回最外层（组头亮）；拖到一张文件夹里的笔记上 = 放进它所在的那个文件夹。
 *   **文件夹拖不进它自己、也拖不进它下面的文件夹**，原地不动的也不算——这些地方不亮、松手什么都不做。拖完照排序落位（不手排先后）。
 * - **「移到…」**（不用拖的挪法——触控板不好拖、键盘挪不了；照 Apple Notes 右键菜单里那一项）：弹选择框（`PickerHost` 那一把「现成的
 *   行」，`noteMovePickerRows`）——最上面「笔记（最外层）」，底下一棵文件夹树；挪文件夹时它自己和它下面的灰掉（同一个
 *   `canMoveNoteFolder`）；它现在在的那一层标「现在在这里」、选了等于不动（不发请求）。选中 → 和拖动**同一条写入路**（`moveNote` /
 *   `moveFolder`，接的是 `session.moveNote` / `moveNoteFolder`），落位照排序规则；挪的是当前开着的那张，照旧摊开到它。
 * - 删文件夹先弹确认，说清里面几条笔记、几个文件夹会一起删掉（`deleteNoteFolderPrompt`）；开着那些笔记的标签页照 F1 变占位。
 * - live 正画着 diff（`locked`）：新建、改名、挪（拖 / 移到…）、删一律灰掉 / 不起。
 */

/** 拖着一样东西停在一个折着的文件夹上这么久，它自己摊开（同 Finder / Apple Notes 的「弹簧文件夹」）。 */
export const HOVER_EXPAND_MS = 600;

/**
 * live 锁着时那几颗按钮的提示。~~「live mode 正在正文上画改动，先不能整理笔记」~~（作者 10-29 文案自查，CONTROL 定）：开头分预览提议 / 查看历史修改
 * （`liveLockLead`）。
 */
const lockedTip = (recalled: boolean) => `${liveLockLead(recalled)}，先不能整理笔记`;

/**
 * 「笔记」那一组能做的几样（`FloatWindows` 给，接的是 session 上的写入函数；新建笔记还要在当前标签页打开、光标落进正文）。不给就只能看、
 * 只能打开——没有「＋ 新建」、没有文件夹行上的按钮、拖不动。
 */
export type NoteTreeActions = {
  /** 新建一张笔记（`folderId` 那个文件夹里，`null` = 最外层）→ 当前标签页打开、光标落进正文。 */
  readonly createNote: (folderId: string | null) => void;
  /** 新建一个文件夹，同一拍交回 id（那一行当场进改名）。 */
  readonly createFolder: (parentId: string | null) => string;
  readonly renameFolder: (id: string, title: string) => void;
  readonly moveNote: (id: string, folderId: string | null) => void;
  readonly moveFolder: (id: string, parentId: string | null) => void;
  readonly deleteFolder: (id: string) => void;
};

/** 侧栏多宽（设计 §3：约 200px）。 */
export const FLOAT_SIDEBAR_WIDTH_PX = 200;

/**
 * 窄窗口里侧栏盖在卡片上（抽屉）时多宽：设计宽度，但右边至少给卡片留 20px（看得出底下还有东西、点得到）。CSS 长度，`100%` 是侧栏挂着的
 * 那一格（侧栏和卡片那一格共同的那个 `relative` 框）的宽。~~`width: 200` + `max-w-[calc(100%-20px)]`~~：同一个宽，拆成一串是为了下面那件事。
 *
 * **卡片那一格按同一串裁掉左边被盖住的那一块**（`FloatCard` 的 `FloatPanel`，作者 09-30：浮窗半透明时侧栏底下的正文不许透上来）。
 * 那一格占满这个框（侧栏是 `absolute`，不占位），所以它自己的 `100%` 和这里的 `100%` 是同一个宽。宽度怎么算只在这里改。
 */
export const FLOAT_SIDEBAR_OVERLAY_WIDTH = `min(${FLOAT_SIDEBAR_WIDTH_PX}px, calc(100% - 20px))`;

/** 「连正文一起搜」敲完字停多久才发（同语义搜索那一条）。 */
export const FULLTEXT_DEBOUNCE_MS = 250;

/** 目录里卡片清单最矮多高：两行（一行 26px，加上下留白）。窗口再矮，目录整列滚，不把清单挤没（`TreeList` 的 `minListHeight`）。 */
const LIST_MIN_HEIGHT = 60;

/**
 * live 绿影那几行（新添 / 挪来的笔记、文件夹，G 单）在目录里的 id 前缀：它们不是书里真的一条——点不开、拖不动、没有按钮（同主界面上的
 * 绿影：作者要改它得先采纳那一条提议）。
 */
export const LIVE_GHOST = "live-ghost~";

/** 绿影笔记排在那一层最前（它就是最新的那一张；笔记按最后修改时间倒序，`noteTemplate.all`）。 */
const GHOST_TIME = "9999-12-31T23:59:59.999Z";

/**
 * 笔记那一组在 live 下画成什么样（G 单）。**照主界面列表那一套**（`liveShadow.ts` 算、`liveShadowUi.tsx` 的颜色和话）：
 *
 * - 新添 / 挪来的：那一层里多一行绿影（「提议新增」「挪到这里」）；挪走 / 要删的：原来那一行照旧画着，罩红、名字划掉（「挪走」「要删掉」）
 *   ——挪的就这样「看得出从哪到哪」；
 * - 改正文的那一张：那一行标「改动」，正文的 diff 画在它的卡上（`FloatCard` 的 `EditableField`）；文件夹改名：名字那一格画逐字 diff。
 *
 * 一层都没画（没在 live、或者画的都不是笔记）回 `null`，目录和从前一个字节不差。
 */
type NoteLive = {
  readonly ghostNotes: readonly Note[];
  readonly ghostFolders: readonly NoteFolder[];
  /** 按目录的行 id。 */
  readonly looks: ReadonlyMap<string, TreeLiveLook>;
  /** 要摊开的那几层（绿影落进的、红影所在的、改动的那一行所在的；`null` = 最外层）。 */
  readonly reveal: readonly (string | null)[];
};

/** `recalled`：正在查看历史修改，小标签照 `liveMarkLabel` / `liveAddedWord` 换说法（CONTROL 10-30）。 */
function noteLiveOf(work: Work, layers: readonly LiveLayer[], recalled: boolean): NoteLive | null {
  if (layers.length === 0) return null;
  const nameOf = (id: string): string | undefined => {
    const note = work.notes.find((one) => one.id === id);
    if (note !== undefined) return noteTitle(note.body);
    const folder = work.noteFolders.find((one) => one.id === id);
    return folder === undefined ? undefined : noteFolderTitle(folder);
  };
  const looks = new Map<string, TreeLiveLook>();
  const ghostNotes: Note[] = [];
  const ghostFolders: NoteFolder[] = [];
  const reveal: (string | null)[] = [];
  const removed = (mark: LiveRowMark & LiveFaint, label: string): TreeLiveLook => ({
    of: "removed",
    className: liveMarkClass(mark),
    label: <span className="line-through decoration-(color:--c-b98686)">{label}</span>,
    tag: liveMarkLabel(mark, recalled),
    faint: mark.faint,
  });
  const added = (moved: boolean, faint: boolean): TreeLiveLook => ({
    of: "added",
    className: `${liveAddedClass(faint)} text-(color:--c-2f6b41)`,
    tag: moved ? "挪到这里" : liveAddedWord(recalled),
    faint,
  });
  const levels: (string | null)[] = [null, ...work.noteFolders.map((folder) => folder.id)];
  for (const level of levels) {
    const notes = liveShadowOf(layers, { in: "notes", folderId: level }, nameOf);
    notes.ghosts.forEach((ghost, at) => {
      const id = `${LIVE_GHOST}${level ?? ""}:${at}`;
      ghostNotes.push({ id, body: ghost.title, folderId: level, createdAt: GHOST_TIME, updatedAt: GHOST_TIME });
      looks.set(`note:${id}`, added(ghost.moved, ghost.faint));
      reveal.push(level);
    });
    const folders = liveShadowOf(layers, { in: "noteFolders", parentId: level }, nameOf);
    folders.ghosts.forEach((ghost, at) => {
      const id = `${LIVE_GHOST}${level ?? ""}:${at}`;
      ghostFolders.push({ id, parentId: level, title: ghost.title });
      looks.set(folderRowId("note", id), added(ghost.moved, ghost.faint));
      reveal.push(level);
    });
  }
  // 红影、改动：按记录 id 认（`liveShadowOf` 的 `rows` 不分组，取哪一组的都一样）。
  const rows = liveShadowOf(layers, { in: "notes", folderId: null }, nameOf).rows;
  for (const note of work.notes) {
    const mark = rows[note.id] ?? liveValueMarkOf(layers, note.id);
    if (mark === undefined) continue;
    const title = noteTitle(note.body);
    looks.set(
      `note:${note.id}`,
      mark.of === "removed"
        ? removed(mark, title)
        : { of: "changed", className: liveMarkClass(mark), tag: "改动", faint: mark.faint },
    );
    reveal.push(note.folderId);
  }
  for (const folder of work.noteFolders) {
    const title = noteFolderTitle(folder);
    const mark = rows[folder.id];
    if (mark?.of === "removed") {
      looks.set(folderRowId("note", folder.id), removed(mark, title));
      reveal.push(folder.parentId);
      continue;
    }
    const renamed = liveFieldsOf(layers, folder.id).find((one) => one.key === "title");
    if (renamed === undefined) continue;
    looks.set(folderRowId("note", folder.id), {
      of: "changed",
      className: liveMarkClass({ of: "changed", fields: [renamed], faint: renamed.faint }),
      label: <LiveCharDiff before={renamed.before} after={renamed.after} oneLine />,
      faint: renamed.faint,
    });
    reveal.push(folder.parentId);
  }
  if (looks.size === 0) return null;
  return { ghostNotes, ghostFolders, looks, reveal };
}

/** 「连正文一起搜」那一段的抬头：只覆盖后端搜得到的那几类。 */
export const FULLTEXT_COVERAGE = `只搜${FULLTEXT_KINDS.map(cardTypeLabel).join("、")}`;

export function FloatSidebar({
  work,
  current,
  overlay,
  onOpen,
  notes,
  onRemove,
  locked = false,
  liveLayers,
}: {
  work: Work;
  /** 当前标签页开着的那张卡：目录里那一行亮着。 */
  current: CardRef | null;
  /** 窄窗口里盖在内容上（抽屉）；宽窗口里贴在左边挤内容。 */
  overlay: boolean;
  onOpen: (card: CardRef, event: ReactMouseEvent) => void;
  /** 「笔记」那一组的新建 / 改名 / 挪 / 删。不给就没有这些。 */
  notes?: NoteTreeActions;
  /** 笔记行「···」→ 删除：交给卡片那一格弹确认、删（同卡上「删除」那一颗）。不给就没有这一项。 */
  onRemove?: (card: CardRef) => void;
  /** live 正画着 diff（`session.liveLocked`）：新建、改名、删、拖都不行（新建出来那一张也写不进字）。 */
  locked?: boolean;
  /** live 正画着的那几层（`session.liveLayers`）：笔记那一组照它画绿影、红影、改动（G 单，`noteLiveOf`）。不给就不画。 */
  liveLayers?: readonly LiveLayer[];
}) {
  /** 锁着时那几颗的提示开头：预览提议，还是查看历史修改（`useLiveLock`）。 */
  const liveLock = useLiveLock();
  const [families, setFamilies] = useState<ReadonlySet<string>>(new Set());
  const [fulltext, setFulltext] = useState(false);
  const kinds = useMemo(() => kindsOfFamilies(families), [families]);
  const live = useMemo(
    () => (liveLayers === undefined ? null : noteLiveOf(work, liveLayers, liveLock.recalled)),
    [work, liveLayers, liveLock.recalled],
  );
  // 绿影那几行当成书里的笔记 / 文件夹排进目录（排法、缩进同真的那几行），只是行 id 带着 `LIVE_GHOST`，别的地方一律认得出它不是真的。
  const rows = useMemo(() => {
    if (live === null) return directoryRows(work, kinds);
    const shown: Work = {
      ...work,
      notes: [...live.ghostNotes, ...work.notes],
      // 同一层按名字排（`orderNoteFolders`，同 `GET /work`）：绿影那一个落在它采纳之后会在的位置上。
      noteFolders: orderNoteFolders([...work.noteFolders, ...live.ghostFolders]),
    };
    return directoryRows(shown, kinds);
  }, [work, kinds, live]);
  /** 当前开着的那张笔记在哪一串文件夹里（从外到里）；不是笔记、在最外层都是空的。 */
  const currentNoteFolder =
    current?.kind === "note" ? (work.notes.find((note) => note.id === current.id)?.folderId ?? null) : null;
  const state = useTreeListState(rows, {
    initiallyCollapsed: () => {
      const open = new Set(noteFolderChain(work.noteFolders, currentNoteFolder));
      return [
        ...kindsOfFamilies(new Set())
          .filter((kind) => kind !== current?.kind)
          .map(groupRowId),
        // 文件夹默认折着；当前开着的那张笔记在的那几层除外。
        ...work.noteFolders.filter((folder) => !open.has(folder.id)).map((folder) => folderRowId("note", folder.id)),
      ];
    },
  });
  const query = state.query.trim();
  const scrollRef = useRef<HTMLDivElement>(null);
  /** 正在改名的那个文件夹。 */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** 正在问「删不删」的那个文件夹。 */
  const [confirming, setConfirming] = useState<string | null>(null);

  // 后来才出现的文件夹（这里新建的、别的窗口建的、重读回来的）也默认折着——折叠记的是「折着的那几行」，没记过的行是摊开的。
  const seenFolders = useRef<Set<string> | null>(null);
  if (seenFolders.current === null) seenFolders.current = new Set(work.noteFolders.map((folder) => folder.id));
  useEffect(() => {
    const seen = seenFolders.current!;
    const fresh = work.noteFolders.filter((folder) => !seen.has(folder.id));
    if (fresh.length === 0) return;
    for (const folder of fresh) seen.add(folder.id);
    state.collapse(fresh.map((folder) => folderRowId("note", folder.id)));
    // 只跟着文件夹那一串走：`state` 每画一次都是新的一个对象（里面的函数是稳的）。
  }, [work.noteFolders]);

  /** 摊开到这个文件夹（连「笔记」组头）：新建在里面的、当前开着的那张要看得见。 */
  const revealFolder = (folderId: string | null) =>
    state.expand([
      groupRowId("note"),
      ...noteFolderChain(work.noteFolders, folderId).map((id) => folderRowId("note", id)),
    ]);

  // 当前开着的那张笔记在某个文件夹里：摊开到它（换了一张、或者它被拖进了别的文件夹，都再摊一次；作者自己折起来之后不跟他抢）。
  const currentNoteId = current?.kind === "note" ? current.id : null;
  useEffect(() => {
    if (currentNoteId === null || currentNoteFolder === null) return;
    revealFolder(currentNoteFolder);
    // 只跟着「哪一张、在哪」走：`revealFolder` 每画一次都是新的。
  }, [currentNoteId, currentNoteFolder]);

  // live 画着笔记的改动：摊开到画着的那几层（连「笔记」组头），不然绿影 / 红影折在里面看不见。换一条再摊一次；作者自己折起来之后不跟他抢。
  const liveReveal = live === null ? "" : live.reveal.map((one) => one ?? "").join("|");
  useEffect(() => {
    if (live === null) return;
    for (const folderId of new Set(live.reveal)) revealFolder(folderId);
    // 只跟着「摊哪几层」走：`revealFolder` 每画一次都是新的。
  }, [liveReveal]);

  // 改名 / 确认着的那个文件夹没了（删了、还原了）：收起。live 锁上了：也收起（改名不存，保留原来的名字）。
  useEffect(() => {
    const exists = (id: string | null) => id !== null && work.noteFolders.some((folder) => folder.id === id);
    if (renaming !== null && (locked || !exists(renaming))) setRenaming(null);
    if (confirming !== null && (locked || !exists(confirming))) setConfirming(null);
  }, [work.noteFolders, renaming, confirming, locked]);

  /* —— 拖 —— */

  /** 按下去的那一行能不能拖：笔记、文件夹能拖（文件夹连它下面的一起走，那几行都画淡）。 */
  const pick = (rowId: string): DragItem | null => {
    const card = rowCard(rowId);
    if (card?.kind === "note") {
      return work.notes.some((note) => note.id === card.id) ? { kind: "note", id: card.id, carried: new Set([rowId]) } : null;
    }
    const folder = rowFolder(rowId);
    if (folder?.kind !== "note" || !work.noteFolders.some((one) => one.id === folder.id)) return null;
    const inside = noteFolderSubtree(work.noteFolders, folder.id);
    return {
      kind: "folder",
      id: folder.id,
      carried: new Set([
        ...[...inside].map((id) => folderRowId("note", id)),
        ...work.notes.filter((note) => note.folderId !== null && inside.has(note.folderId)).map((note) => `note:${note.id}`),
      ]),
    };
  };

  /** 最后画出来的那一组是不是「笔记」：是的话列表底下的空白也算这一组的最外层。 */
  const noteGroupIsLast = () => state.visible.filter((row) => row.depth === 0).at(-1)?.id === groupRowId("note");

  /** 指针底下是哪儿 → 放进哪个文件夹（`null` = 最外层）；放不了是 `null`。 */
  const spotAt = (target: Element, item: DragItem): DropSpot | null => {
    const list = scrollRef.current;
    if (list === null || !list.contains(target)) return null;
    let folderId: string | null | undefined;
    const row = target.closest<HTMLElement>("[data-row-id]");
    if (row !== null) {
      const rowId = row.dataset.rowId!;
      const folder = rowFolder(rowId);
      const card = rowCard(rowId);
      if (folder?.kind === "note") folderId = folder.id;
      else if (rowId === groupRowId("note")) folderId = null;
      // 拖到一张笔记上：放进它所在的那一层（最外层那几张 = 挪回最外层）。
      else if (card?.kind === "note") folderId = work.notes.find((note) => note.id === card.id)?.folderId;
    } else if (target.closest("[data-row-divider]") !== null) {
      // 笔记这一组底下那条分割线：这一组的末尾，最外层。
      folderId = null;
    } else if (noteGroupIsLast()) {
      folderId = null;
    }
    if (folderId === undefined) return null;
    if (item.kind === "note") {
      const note = work.notes.find((one) => one.id === item.id);
      if (note === undefined || note.folderId === folderId) return null;
      if (folderId !== null && !work.noteFolders.some((one) => one.id === folderId)) return null;
    } else {
      const folder = work.noteFolders.find((one) => one.id === item.id);
      if (folder === undefined || folder.parentId === folderId) return null;
      // 挪不进它自己、也挪不进它下面的文件夹（同 `session.moveNoteFolder` 问的那一个函数）。
      if (!canMoveNoteFolder(work.noteFolders, item.id, folderId)) return null;
    }
    return { folderId, rowId: folderId === null ? groupRowId("note") : folderRowId("note", folderId) };
  };

  /** 拖着停在哪一行上：折着的文件夹停够 `HOVER_EXPAND_MS` 就摊开（拖着的那个文件夹自己和它里面的不算）。 */
  const hoverTimer = useRef<{ rowId: string; timer: number } | null>(null);
  const hovering = useRef<DragItem | null>(null);
  const onHover = (rowId: string | null) => {
    if (hoverTimer.current?.rowId === rowId) return;
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current.timer);
    hoverTimer.current = null;
    const folder = rowId === null ? null : rowFolder(rowId);
    if (rowId === null || folder?.kind !== "note" || !state.collapsed.has(rowId)) return;
    if (hovering.current?.carried.has(rowId) === true) return;
    hoverTimer.current = { rowId, timer: window.setTimeout(() => state.expand([rowId]), HOVER_EXPAND_MS) };
  };
  useEffect(() => () => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current.timer);
  }, []);

  const { drag, onPointerDown, onClickCapture } = useNoteDrag({
    enabled: notes !== undefined && !locked,
    pick: (rowId) => {
      const item = pick(rowId);
      hovering.current = item;
      return item;
    },
    spotAt,
    onDrop: (item, spot) => {
      if (notes === undefined) return;
      if (item.kind === "note") notes.moveNote(item.id, spot.folderId);
      else notes.moveFolder(item.id, spot.folderId);
    },
    onHover,
    scroller: scrollRef,
  });

  const dragMark = (row: PickerRow): "target" | "source" | null => {
    if (drag === null) return null;
    if (drag.spot?.rowId === row.id) return "target";
    return drag.item.carried.has(row.id) ? "source" : null;
  };

  /* —— 新建、改名、删 —— */

  const newChoices = (actions: NoteTreeActions, folderId: string | null): MenuChoice[] => [
    {
      key: "note",
      label: "新建笔记",
      glyph: "note",
      onSelect: () => {
        // 那一组 / 那个文件夹折着就摊开：新建的那一行要看得见（窄窗口里抽屉随即收起，看不看得见无所谓）。
        revealFolder(folderId);
        actions.createNote(folderId);
      },
    },
    {
      key: "folder",
      label: "新建文件夹",
      glyph: "folder",
      onSelect: () => {
        revealFolder(folderId);
        // 在搜的时候新的那一行多半搜不到：清掉搜索词，改名那一格才看得见。
        state.setQuery("");
        setRenaming(actions.createFolder(folderId));
      },
    },
  ];

  /* —— 移到… —— */

  const openPicker = usePicker();
  /** 选择框开着的时候 live 锁上了、给的写入函数换了、树变了：选中那一刻认最新的。 */
  const latest = useRef({ notes, locked, work });
  latest.current = { notes, locked, work };

  /**
   * 键盘从「···」走进「移到…」、选完：那一行要是跟着挪走了（挪进了折着的文件夹），那颗「···」也没了，选择框还不回焦点，焦点掉到
   * `<body>`——下一个 Tab 从页首重来。落到挪过去的那一行上；它没画出来（折着），落到它挪进的那一层那一行。焦点没掉（指针点的：选择框
   * 还给了正文；那一行还在：还给了「···」）就不管。只认真挪成了的那一次（挪没成，树不变）。
   */
  const landing = useRef<{ readonly item: { readonly kind: "note" | "folder"; readonly id: string }; readonly to: string | null } | null>(
    null,
  );
  useEffect(() => {
    const land = landing.current;
    if (land === null) return;
    landing.current = null;
    const now = document.activeElement;
    if (now !== null && now !== document.body) return;
    const moved =
      land.item.kind === "note"
        ? work.notes.find((one) => one.id === land.item.id)?.folderId
        : work.noteFolders.find((one) => one.id === land.item.id)?.parentId;
    if (moved !== land.to) return;
    const itemRow = land.item.kind === "note" ? `note:${land.item.id}` : folderRowId("note", land.item.id);
    const toRow = land.to === null ? groupRowId("note") : folderRowId("note", land.to);
    for (const rowId of [itemRow, toRow]) {
      const found = scrollRef.current?.querySelector<HTMLElement>(`button[data-row-id="${rowId}"]`);
      if (found === null || found === undefined) continue;
      found.focus({ preventScroll: true });
      return;
    }
  });

  /** 「移到…」：弹选择框；选中了走和拖动同一条写入路（`moveNote` / `moveFolder`）。选「现在在这里」那一层，那两个函数自己不发请求。 */
  const moveTo = (item: { readonly kind: "note" | "folder"; readonly id: string }, name: string) => {
    const at =
      item.kind === "note"
        ? work.notes.find((one) => one.id === item.id)?.folderId
        : work.noteFolders.find((one) => one.id === item.id)?.parentId;
    if (at === undefined) return;
    openPicker({
      kind: "rows",
      title: `把${item.kind === "note" ? "笔记" : "文件夹"}「${name}」移到…`,
      placeholder: "搜文件夹…",
      rows: noteMovePickerRows(work.noteFolders, item, at),
      selectedId: at ?? NOTE_MOVE_TOP_ID,
      onPick: (rowId) => {
        const { notes: actions, locked: lockedNow } = latest.current;
        if (actions === undefined || lockedNow) return;
        const to = noteMoveTarget(rowId);
        if (to !== at) landing.current = { item, to };
        if (item.kind === "note") actions.moveNote(item.id, to);
        else actions.moveFolder(item.id, to);
      },
    });
  };

  /** 行右边那几颗小按钮（文件夹行的「＋」「···」、笔记行的「···」）共用的样子；灰掉时看得出是灰的。 */
  const rowButton =
    "grid h-5 w-5 place-items-center rounded text-[12px] text-(color:--c-8d8277) enabled:hover:bg-(color:--c-efe8df) enabled:hover:text-(color:--c-5c554e) disabled:text-(color:--c-d8cfc4)";

  /** 文件夹行、笔记行上那颗「···」：悬停（或键盘停在上面）才出来。拖着东西经过的时候不出，由包它的那一格管（下面两处）。 */
  const moreButton = (name: string, tip: string, choices: MenuChoice[]) => (
    <MenuButton
      reveal
      label={`「${name}」的更多操作`}
      title={locked ? lockedTip(liveLock.recalled) : tip}
      disabled={locked}
      choices={choices}
      boundary={scrollRef}
      className={rowButton}
    >
      <Glyph name="moreDots" className="text-[12px]" />
    </MenuButton>
  );

  const rowAction = (row: PickerRow) => {
    // 绿影那几行不是书里的一条：没有按钮。
    if (notes === undefined || row.id.includes(LIVE_GHOST)) return null;
    const card = rowCard(row.id);
    if (card?.kind === "note") {
      if (!work.notes.some((one) => one.id === card.id)) return null;
      const name = row.label;
      return (
        // 同文件夹行：拖着东西经过的时候不出。
        <span data-note-actions={card.id} className={`flex shrink-0 items-center ${drag !== null ? "invisible" : ""}`}>
          {moreButton(name, onRemove === undefined ? "移到…" : "移到…、删除", [
            { key: "move", label: "移到…", onSelect: () => moveTo({ kind: "note", id: card.id }, name) },
            ...(onRemove === undefined
              ? []
              : [{ key: "delete", label: "删除", danger: true, onSelect: () => onRemove(card) } satisfies MenuChoice]),
          ])}
        </span>
      );
    }
    if (row.id === groupRowId("note")) {
      return (
        <MenuButton
          label="新建"
          title={locked ? lockedTip(liveLock.recalled) : "新建笔记或文件夹"}
          disabled={locked}
          choices={newChoices(notes, null)}
          boundary={scrollRef}
          className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] text-(color:--c-9a5a00) enabled:hover:bg-(color:--c-f5f1eb) disabled:text-(color:--c-d8cfc4)"
        >
          ＋ 新建
        </MenuButton>
      );
    }
    const folder = rowFolder(row.id);
    if (folder?.kind !== "note") return null;
    const name = row.label;
    return (
      // 拖着东西经过的时候不出这两颗（指针停在哪一行，哪一行就悬停着）：那时候只该看得见哪一行亮。
      <span data-folder-actions={folder.id} className={`flex shrink-0 items-center ${drag !== null ? "invisible" : ""}`}>
        <MenuButton
          reveal
          label={`在「${name}」里新建`}
          title={locked ? lockedTip(liveLock.recalled) : `在「${name}」里新建笔记或文件夹`}
          disabled={locked}
          choices={newChoices(notes, folder.id)}
          boundary={scrollRef}
          className={rowButton}
        >
          ＋
        </MenuButton>
        {moreButton(name, "改名、移到…、删除", [
          { key: "rename", label: "改名", onSelect: () => setRenaming(folder.id) },
          { key: "move", label: "移到…", onSelect: () => moveTo({ kind: "folder", id: folder.id }, name) },
          { key: "delete", label: "删除", danger: true, onSelect: () => setConfirming(folder.id) },
        ])}
      </span>
    );
  };

  const replaceRow = (row: PickerRow, paddingLeft: number) => {
    if (notes === undefined || renaming === null || row.id !== folderRowId("note", renaming)) return null;
    const folder = work.noteFolders.find((one) => one.id === renaming);
    if (folder === undefined) return null;
    return (
      <FolderRenameRow
        key={`rename:${folder.id}`}
        rowId={row.id}
        paddingLeft={paddingLeft}
        expandable={row.expandable}
        open={!state.collapsed.has(row.id)}
        initial={folder.title}
        boundary={scrollRef}
        onCommit={(title) => {
          setRenaming(null);
          // 空的（或只有空格）当没改：保留原来的名字（新建的就是「新建文件夹」）。
          const next = title.trim();
          if (next !== "" && next !== folder.title) notes.renameFolder(folder.id, next);
        }}
        onCancel={() => setRenaming(null)}
      />
    );
  };

  const confirmingFolder = confirming === null ? undefined : work.noteFolders.find((one) => one.id === confirming);

  const [found, setFound] = useState<{ query: string; result: Fetched<SearchResults> } | null>(null);
  useEffect(() => {
    if (!fulltext || query === "") {
      setFound(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void searchWork(query).then((result) => {
        if (live) setFound({ query, result });
      });
    }, FULLTEXT_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [fulltext, query]);

  const toggleFamily = (family: string) =>
    setFamilies((held) => {
      const next = new Set(held);
      if (next.has(family)) next.delete(family);
      else next.add(family);
      return next;
    });

  const chip = (label: string, pressed: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`rounded-md px-1.5 py-0.5 text-[11px] leading-4 transition ${
        pressed ? "bg-(color:--c-172c2a) text-white" : "bg-(color:--c-f0ece6) text-(color:--c-8d8277) hover:text-(color:--c-4d4742)"
      }`}
    >
      {label}
    </button>
  );

  const leading = (
    <div className="shrink-0 border-b border-(color:--c-eee5da) px-2 py-1.5">
      <div role="group" aria-label="按类型筛选" data-float-filter="" className="flex flex-wrap gap-1">
        {chip("全部", families.size === 0, () => setFamilies(new Set()))}
        {CARD_FAMILIES.map((family) => chip(family, families.has(family), () => toggleFamily(family)))}
      </div>
      <button
        type="button"
        aria-pressed={fulltext}
        data-float-fulltext=""
        onClick={() => setFulltext((was) => !was)}
        className={`mt-1.5 flex items-center gap-1 text-[11px] ${fulltext ? "text-(color:--c-9a5a00)" : "text-(color:--c-a0958a) hover:text-(color:--c-5c554e)"}`}
      >
        <span
          aria-hidden="true"
          className={`grid h-3 w-3 place-items-center rounded-sm border text-[9px] leading-none ${
            fulltext ? "border-(color:--c-9a5a00) bg-(color:--c-9a5a00) text-white" : "border-(color:--c-c2b6a9)"
          }`}
        >
          {fulltext ? "✓" : ""}
        </span>
        连正文一起搜
      </button>
    </div>
  );

  const after =
    fulltext && query !== "" ? (
      <FulltextHits work={work} query={query} found={found} kinds={kinds} current={current} onOpen={onOpen} />
    ) : null;

  return (
    <nav
      aria-label="目录"
      data-float-sidebar={overlay ? "overlay" : "push"}
      /*
        侧栏的底色、分隔线、投影算背景，跟着滑条走（`--float-shell`）；里面的字算文字，衰减一半（`--float-text`，包在下面那一格上）。这一格
        自己不挂 opacity，不然里面的字要乘上它（`floatOpacities`）。
      */
      style={{
        width: overlay ? FLOAT_SIDEBAR_OVERLAY_WIDTH : FLOAT_SIDEBAR_WIDTH_PX,
        backgroundColor: "color-mix(in srgb, var(--c-faf7f3) calc(var(--float-shell, 1) * 100%), transparent)",
        borderRightColor: "color-mix(in srgb, var(--c-e8e0d6) calc(var(--float-shell, 1) * 100%), transparent)",
        boxShadow: overlay
          ? "6px 0 18px color-mix(in srgb, var(--c-r73-58-43-0_16) calc(var(--float-shell, 1) * 100%), transparent)"
          : undefined,
      }}
      className={`flex min-h-0 shrink-0 flex-col border-r ${
        overlay ? "absolute bottom-0 left-0 top-0 z-10" : ""
      }`}
    >
      {/*
        `overflow-y-auto`：窗口矮的时候（缺省大小的浮窗卡片区只有 90px）搜索框 + 筛选三排小签就占满了，从前外面这一层不滚——最后一排小签
        压在透明度滑条那一行底下、清单挤成 0 高（作者 10-10「浮窗现在最后一行显示不全」，C3 浮窗那一单量到、CONTROL 定修）。现在清单
        最矮留两行（`LIST_MIN_HEIGHT`），装不下就这一列整列滚；窗口够高时它不溢出，和原来一样只有清单自己滚。
      */}
      <div
        data-float-sidebar-text=""
        style={{ opacity: "var(--float-text, 1)" }}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        onPointerDown={onPointerDown}
        onClickCapture={onClickCapture}
      >
      <TreeList
        state={state}
        searchLabel="目录搜索"
        placeholder="搜卡名、别名…"
        compact
        leading={leading}
        after={after}
        multi={false}
        isSelected={(id) => current !== null && id === refKey(current)}
        blockedReason={() => null}
        rowAction={rowAction}
        replaceRow={replaceRow}
        dragMark={dragMark}
        liveLook={live === null ? undefined : (row) => live.looks.get(row.id) ?? null}
        scrollRef={scrollRef}
        minListHeight={LIST_MIN_HEIGHT}
        onChoose={(id, event) => {
          const card = rowCard(id);
          // 绿影那一行点不开（它还不在书里）。
          if (card !== null && !id.includes(LIVE_GHOST)) onOpen(card, event);
        }}
        onAuxChoose={(id, event) => {
          const card = rowCard(id);
          if (card !== null && !id.includes(LIVE_GHOST) && event.button === 1) onOpen(card, event);
        }}
      />
      </div>
      {notes !== undefined && confirmingFolder !== undefined && (
        <ConfirmDeleteDialog
          title="删除文件夹"
          message={deleteNoteFolderPrompt(
            noteFolderTitle(confirmingFolder),
            noteFolderContents(work.noteFolders, work.notes, confirmingFolder.id),
          )}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            notes.deleteFolder(confirmingFolder.id);
          }}
        />
      )}
    </nav>
  );
}

function FulltextHits({
  work,
  query,
  found,
  kinds,
  current,
  onOpen,
}: {
  work: Work;
  query: string;
  found: { query: string; result: Fetched<SearchResults> } | null;
  kinds: readonly CardKind[];
  current: CardRef | null;
  onOpen: (card: CardRef, event: ReactMouseEvent) => void;
}) {
  // 回来的还是上一个词的（防抖期间、请求在路上）：当还在搜。
  const settled = found !== null && found.query === query ? found.result : null;
  const hits =
    settled !== null && settled.ok
      ? hitsByCard(work, settled.value.hits).filter((one) => kinds.includes(one.card.kind))
      : [];
  return (
    <section aria-label="正文命中" data-float-fulltext-hits="" className="mt-2 border-t border-(color:--c-eee5da) px-1 pt-1.5">
      <h3 className="px-1 text-[11px] font-medium text-(color:--c-8d8277)">正文命中</h3>
      <p className="px-1 pb-1 text-[11px] leading-4 text-(color:--c-b0a498)">{FULLTEXT_COVERAGE}</p>
      {settled === null ? (
        <p className="px-1 py-1 text-[12px] text-(color:--c-a0958a)">搜着…</p>
      ) : !settled.ok ? (
        <p className="px-1 py-1 text-[12px] text-(color:--c-a4685c)">{searchFailureMessage(settled.failure)}</p>
      ) : hits.length === 0 ? (
        <p className="px-1 py-1 text-[12px] text-(color:--c-a0958a)">正文里没搜到「{query}」。</p>
      ) : (
        <>
          {hits.map((hit) => (
            <button
              key={refKey(hit.card)}
              type="button"
              data-float-hit={refKey(hit.card)}
              aria-current={current !== null && refKey(current) === refKey(hit.card) ? "true" : undefined}
              onClick={(event) => onOpen(hit.card, event)}
              onAuxClick={(event) => {
                if (event.button === 1) onOpen(hit.card, event);
              }}
              title={`${cardTypeLabel(hit.card.kind)} · ${cardTitle(work, hit.card) ?? ""}`}
              className="block w-full rounded-md px-1.5 py-1 text-left hover:bg-(color:--c-f0ebe4)"
            >
              <span className="flex items-center gap-1 text-[12px] text-(color:--c-4d4742)">
                <Glyph name={cardGlyph(hit.card.kind)} className="shrink-0 text-[11px] text-(color:--c-a0958a)" />
                <span className="min-w-0 flex-1 truncate">{cardTitle(work, hit.card)}</span>
                <span className="shrink-0 tabular-nums text-[11px] text-(color:--c-b0a498)">{hit.count} 处</span>
              </span>
              <span className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-(color:--c-958a80)">{hit.excerpt}</span>
            </button>
          ))}
          {settled.value.truncated && <p className="px-1 py-1 text-[11px] text-(color:--c-b0a498)">{SEARCH_TRUNCATED_NOTICE}</p>}
        </>
      )}
    </section>
  );
}
