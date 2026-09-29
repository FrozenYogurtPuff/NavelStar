import { SEARCH_HIT_KINDS, type SearchHit } from "./api/writes";
import {
  CARD_KINDS,
  cardFamily,
  cardFolders,
  cardGroupLabel,
  cardKeywords,
  cardOnTopOfDirectory,
  cardParent,
  cardShelf,
  cardTitle,
  cardsOfKind,
  isFolderParent,
  refKey,
  type CardKind,
  type CardRef,
} from "./cardTemplates";
import type { PickerRow } from "./pickers";
import type { Work } from "./types";

/**
 * 浮窗侧栏的目录（设计 `docs/float-cards-design.md` §3，单子 F2）：**行全从模板表来**——哪几类、每组叫什么（`groupLabel`）、
 * 哪几组排最上面（`topOfDirectory`）、谁挂在谁底下（`parent`）、没有上一层的按什么分格（`shelf`）、除了名字还按什么搜（`keywords`）、
 * 筛选小签归哪一格（`family`）。这个文件里一类的名字都不出现：模板表里加一类，目录里就多一组。
 *
 * 画它用的是 `TreeList`（和模态选择器同一份列表体：搜索、折叠、保留祖先）。
 *
 * ## 一组里怎么挂
 *
 * 十二类各一组（组头在第 0 层，可折叠）。**笔记那一组排最上面**，底下一条淡分割线，再往下是书里的那些组，照 `CARD_KINDS` 的先后
 * （作者 09-29：「笔记移动到侧边栏的第一条，并且笔记和下面的内容有个简单的淡分割线」）。线画在哪由组头行带的 `division` 说、
 * `TreeList` 按**画出来的**行画：筛选、搜索把哪一段整个拿掉了，就没有线。
 *
 * 组里每张卡**只出一行**，行 id 就是 `refKey`（`chapter:c1` 和 `chapterOutline:c1` 是两行）。
 * 顺着 `parent` 往上找：
 *
 * - 上一层是这一类**自己的文件夹**（笔记文件夹，模板的 `folders`）：文件夹是一种行（`folder: true`，行 id `folder:<类>:<id>`），
 *   能折叠、**不能打开**（它不是卡）；一层层套在组头底下，卡挂进它所在的那一个。**同一层文件夹在前、卡在后**：文件夹照模板给的先后
 *   （同一层按名字），卡照 `all` 的先后（笔记：最后修改时间）。文件夹的上一层不在了、或绕成了圈，挂在组头底下，一个不丢；
 * - 上一层是**同一类**的卡（计划节点的上一层节点、时间轴的文件夹）：这一行挂在它底下，它自己也是一行能打开的卡；
 * - 上一层是**别的类**（章的卷、节拍的章、节点的线）：那一张在它自己那一组里已经有一行了，这里只画成一个**抬头**（灰字、能折叠、
 *   不能打开），告诉作者这张卡在哪；抬头一路画到最外面那一层（节拍：卷 → 章 → 节拍）；
 * - 没有上一层：模板有 `shelf` 就按它分格（设定卡按类型），没有就直接挂在组头底下。
 *
 * 同一类的上一层绕成了圈（数据坏了）：圈上的卡当没有上一层，照样出一行——目录里一张卡都不许丢。
 */

/** 组头那一行的 id。 */
export function groupRowId(kind: CardKind): string {
  return `group:${kind}`;
}

/** 文件夹那一行的 id（这一类自己的文件夹，笔记文件夹）。 */
export function folderRowId(kind: CardKind, folderId: string): string {
  return `folder:${kind}:${folderId}`;
}

/** 行 id 认回是哪一类的哪个文件夹；不是文件夹那一行是 `null`。 */
export function rowFolder(rowId: string): { kind: CardKind; id: string } | null {
  if (!rowId.startsWith("folder:")) return null;
  const rest = rowId.slice("folder:".length);
  const colon = rest.indexOf(":");
  if (colon < 0) return null;
  const kind = rest.slice(0, colon);
  if (!(CARD_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as CardKind, id: rest.slice(colon + 1) };
}

/** 行 id 认回是哪张卡；抬头、组头、分格、文件夹那几行不是卡，是 `null`。 */
export function rowCard(rowId: string): CardRef | null {
  const colon = rowId.indexOf(":");
  if (colon < 0 || rowId.includes(">")) return null;
  const kind = rowId.slice(0, colon);
  if (!(CARD_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as CardKind, id: rowId.slice(colon + 1) };
}

/** 目录里各组的先后：排最上面的那几类（笔记），再是书里的那些，各自照 `CARD_KINDS` 的先后。 */
const DIRECTORY_KINDS: readonly CardKind[] = [
  ...CARD_KINDS.filter(cardOnTopOfDirectory),
  ...CARD_KINDS.filter((kind) => !cardOnTopOfDirectory(kind)),
];

/** 目录分两段：最上面那一段和书里的。组头行带着它，`TreeList` 在画出来的两段之间画线（`PickerRow.division`）。 */
function divisionOf(kind: CardKind): string {
  return cardOnTopOfDirectory(kind) ? "top" : "book";
}

/**
 * 类型筛选那一排小签（「全部」之外的那几枚），照目录里各组的先后：笔记 / 正文 / 大纲 / 计划 / 时间轴 / 设定 / 关系 / 资料 / 守则。
 */
export const CARD_FAMILIES: readonly string[] = DIRECTORY_KINDS.map(cardFamily).filter(
  (family, index, all) => all.indexOf(family) === index,
);

/** 选中的那几枚小签管着哪几类。一枚都没选 = 全部。 */
export function kindsOfFamilies(families: ReadonlySet<string>): CardKind[] {
  if (families.size === 0) return [...CARD_KINDS];
  return CARD_KINDS.filter((kind) => families.has(cardFamily(kind)));
}

type Node = {
  readonly id: string;
  readonly label: string;
  readonly card: CardRef | null;
  readonly keywords?: readonly string[];
  /** 只有组头带（`divisionOf`）。 */
  readonly division?: string;
  /** 这一类自己的一个文件夹（不是卡，也不是抬头）。 */
  readonly folder?: true;
  readonly children: Node[];
};

function header(id: string, label: string): Node {
  return { id, label, card: null, children: [] };
}

/** 上一层那张卡：上一层是这一类自己的文件夹、或者没有上一层，都是 `null`。 */
function cardAbove(work: Work, card: CardRef): CardRef | null {
  const parent = cardParent(work, card);
  return parent === null || isFolderParent(parent) ? null : parent;
}

/** 这一类的一整组，挂成树。 */
function groupTree(work: Work, kind: CardKind): Node {
  const root: Node = { ...header(groupRowId(kind), cardGroupLabel(kind)), division: divisionOf(kind) };

  // 这一类自己的文件夹（笔记）：先把文件夹一层层挂好，卡再往里放——所以同一层文件夹在前、卡在后。
  const folders = cardFolders(work, kind);
  const folderNodes = new Map<string, Node>();
  const folderParents = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  for (const folder of folders) {
    folderNodes.set(folder.id, { id: folderRowId(kind, folder.id), label: folder.title, card: null, folder: true, children: [] });
  }
  /** 顺着上一层往上走会不会绕回它自己（数据坏了成了圈）。 */
  const loopsBack = (folderId: string): boolean => {
    const seen = new Set<string>();
    let at = folderParents.get(folderId) ?? null;
    while (at !== null && !seen.has(at)) {
      if (at === folderId) return true;
      seen.add(at);
      at = folderParents.get(at) ?? null;
    }
    return false;
  };
  for (const folder of folders) {
    const above = folder.parentId === null ? undefined : folderNodes.get(folder.parentId);
    (above !== undefined && !loopsBack(folder.id) ? above : root).children.push(folderNodes.get(folder.id)!);
  }

  const cards = cardsOfKind(work, kind);
  const nodes = new Map<string, Node>();
  for (const card of cards) {
    const keywords = cardKeywords(work, card);
    nodes.set(refKey(card), {
      id: refKey(card),
      label: cardTitle(work, card) ?? "",
      card,
      keywords: keywords.length > 0 ? keywords : undefined,
      children: [],
    });
  }

  /** 同一类的上一层；顺着往上走绕回自己（圈）就当没有。 */
  const sameKindParent = (card: CardRef): CardRef | null => {
    const parent = cardAbove(work, card);
    if (parent === null || parent.kind !== kind || !nodes.has(refKey(parent))) return null;
    const seen = new Set([refKey(card)]);
    let at: CardRef | null = parent;
    while (at !== null && at.kind === kind) {
      if (seen.has(refKey(at))) return null;
      seen.add(refKey(at));
      at = cardAbove(work, at);
    }
    return parent;
  };

  /** 别的类的上一层，由外到内（节拍：[卷, 章]）。 */
  const foreignChain = (card: CardRef): CardRef[] => {
    const chain: CardRef[] = [];
    const seen = new Set<string>();
    let at = cardAbove(work, card);
    while (at !== null && !seen.has(refKey(at))) {
      seen.add(refKey(at));
      chain.unshift(at);
      at = cardAbove(work, at);
    }
    return chain;
  };

  const headers = new Map<string, Node>();
  const underHeaders = (path: { id: string; label: string }[]): Node => {
    let at = root;
    for (const step of path) {
      let next = headers.get(step.id);
      if (next === undefined) {
        next = header(step.id, step.label);
        headers.set(step.id, next);
        at.children.push(next);
      }
      at = next;
    }
    return at;
  };

  for (const card of cards) {
    const node = nodes.get(refKey(card))!;
    const holder = cardParent(work, card);
    if (holder !== null && isFolderParent(holder)) {
      // 在这一类自己的一个文件夹里：挂进去（那个文件夹不在了——数据坏了——挂在组头底下）。
      (folderNodes.get(holder.folder) ?? root).children.push(node);
      continue;
    }
    const parent = sameKindParent(card);
    if (parent !== null) {
      nodes.get(refKey(parent))!.children.push(node);
      continue;
    }
    // 一路往上：同一类的上一层已经在上面那一支处理了，走到这里的是「没有同类上一层」——它的上一层要么是别的类，要么没有。
    const chain = cardAbove(work, card) === null ? [] : foreignChain(card);
    const path =
      chain.length > 0
        ? chain.map((one) => ({ id: `${kind}>${refKey(one)}`, label: cardTitle(work, one) ?? "已经不在了" }))
        : (() => {
            const shelf = cardShelf(work, card);
            return shelf === null ? [] : [{ id: `shelf:${kind}:${shelf}`, label: shelf }];
          })();
    underHeaders(path).children.push(node);
  }
  return root;
}

function flatten(node: Node, depth: number, out: PickerRow[]): void {
  const count = (one: Node): number => one.children.reduce((sum, child) => sum + (child.card === null ? count(child) : 1 + count(child)), 0);
  out.push({
    id: node.id,
    label: node.label,
    depth,
    selectable: node.card !== null,
    // 组头标一个数（这一组几张）；抬头、卡那几行右边不放字——侧栏只有 200px，名字要紧。
    hint: depth === 0 ? `${count(node)}` : "",
    expandable: node.children.length > 0,
    ...(node.keywords === undefined ? {} : { keywords: node.keywords }),
    ...(node.division === undefined ? {} : { division: node.division }),
    ...(node.folder === undefined ? {} : { folder: true }),
  });
  for (const child of node.children) flatten(child, depth + 1, out);
}

/** 目录的行：`kinds` 里那几类，每类一组，按目录里各组的先后（笔记在最上面）。 */
export function directoryRows(work: Work, kinds: readonly CardKind[] = CARD_KINDS): PickerRow[] {
  const out: PickerRow[] = [];
  for (const kind of DIRECTORY_KINDS) {
    if (!kinds.includes(kind)) continue;
    flatten(groupTree(work, kind), 0, out);
  }
  return out;
}

/**
 * 「＋ 添加」挑某一类卡时的行（上下文面板，作者 09-30）：**就是浮窗目录里那一组**——同一棵树、同样的名字和先后（节拍：卷 → 章 → 节拍；
 * 时间轴：文件夹 → 时间点，文件夹本身也能挑；笔记：文件夹 → 笔记，同一层文件夹在前、笔记按最后修改时间），去掉组头、整体往外挪一层。
 * 行 id 照旧是 `refKey`，挑中的那一行用 `rowCard` 认回是哪张卡。不另写一份树：目录里怎么挂的，这里就怎么挂。**笔记文件夹在这里只是
 * 分组**——它不是卡，那一行不能挑（`selectable: false`），挑的是它里面的笔记。
 */
export function cardPickerRows(work: Work, kind: CardKind): PickerRow[] {
  return directoryRows(work, [kind])
    .filter((row) => row.depth > 0)
    .map((row) => ({ ...row, depth: row.depth - 1 }));
}

/* ———————————————————————————— 连正文一起搜（`GET /search`） ———————————————————————————— */

/**
 * 一条命中落在哪张卡上。后端的六种和卡的类名同名，只有一处要分开：**章纲**（章的 `outline` 字段）是它自己那张卡
 * （`chapterOutline`），不是那一章（`search.ts` 的 `jumpToHit` 把章纲命中也送进正文，那是顺带发现里记过的旧账）。
 */
export function hitCard(hit: Pick<SearchHit, "kind" | "id" | "field">): CardRef {
  if (hit.kind === "chapter" && hit.field === "outline") return { kind: "chapterOutline", id: hit.id };
  return { kind: hit.kind, id: hit.id };
}

/** 「连正文一起搜」那一段搜得到哪几类卡（抬头上照这份说）。 */
export const FULLTEXT_KINDS: readonly CardKind[] = CARD_KINDS.filter(
  (kind) => kind === "chapterOutline" || (SEARCH_HIT_KINDS as readonly string[]).includes(kind),
);

export type CardHits = {
  readonly card: CardRef;
  /** 这张卡上一共命中几处（各字段相加）。 */
  readonly count: number;
  /** 第一条命中的那一截字（后端给的 `excerpt`）。 */
  readonly excerpt: string;
};

/**
 * 字段级的命中按卡合并：**一张卡一行**（同一章的章名、正文各中一次，是一行「2 处」）。先后照命中第一次出现的先后。
 * 书里已经没有的卡（搜索和删除撞在一起）不出。
 */
export function hitsByCard(work: Work, hits: readonly SearchHit[]): CardHits[] {
  const merged = new Map<string, { card: CardRef; count: number; excerpt: string }>();
  for (const hit of hits) {
    const card = hitCard(hit);
    if (cardTitle(work, card) === undefined) continue;
    const key = refKey(card);
    const held = merged.get(key);
    if (held === undefined) merged.set(key, { card, count: hit.count, excerpt: hit.excerpt });
    else held.count += hit.count;
  }
  return [...merged.values()];
}
