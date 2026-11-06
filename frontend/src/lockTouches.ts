import { cardVersions, lockKey, ORIGIN_VERSION } from "./locks";
import { manuscriptParagraphRanges } from "./manuscript";
import type { CardCategory, LockKind, Work } from "./types";

/**
 * 锁定（作者 10-21）的 AI 那一侧在前端的一份：一条提议会动到哪几样、动到的此刻锁没锁、锁着回哪一句。后端 `backend/locks.py` 的 `LockTree`、
 * `LockState`、`PROPOSAL_TOUCHES`、`proposal_lock_message` / `item_lock_message` 照搬过来（单子：「提议的目标怎么认（正文碰到锁着节拍那一截
 * 也算），用后端那一单同一套口径，写成前端一个函数，和后端对拍」）。两边各算一遍同一份对拍用例 `contracts/proposal-locks-golden.json`：
 * 哪一边改了口径、另一边没跟上，那一边就红。有效锁另有 `locks.ts` 的 `effectiveLocks`，`LockState.effective` 和它一样（测试钉着）。
 *
 * 每一类提议会动到哪几样、为什么，写在后端那张表的注释里，这里不再抄一遍。搬的时候要留神的几处：
 * - 作品按后端的路数读：缺的格子、不是对象的行照后端 `.get()` 那样当没有；id 照 Python 的 `str()` 转（`null` 是 `"None"`）。
 * - 正文的位置一律按 UTF-16 量（后端 `_utf16_len`），JS 字符串本来就是；分段用 `manuscriptParagraphRanges`，和后端 `_paragraph_spans`
 *   是同一个正则、同一种编号。
 * - 排先后：position（不是整数算 0），同一个 position 再按 id 比码点（Python 比字符串按码点，JS 的 `<` 按 UTF-16 码元）。
 * - 名字去首尾空白按 Python `str.strip()` 认的那一套空白（和 JS `trim()` 差 U+001C–U+001F、U+0085、U+FEFF 这几个）。
 */

/** 能锁的一样：同 `LockRef`，`versionKey` 只有卡的某一版有（这里建出来的都带上，别的种类是 `null`）。 */
export type LockTarget = { kind: LockKind; id: string; versionKey?: string | null };

/** 怎么动到它：`edit` 改它、`into` 往它里面加（或挪进去）、`version` 给这张卡加它还没有的一版、`inside` 这一条会连带动到它。同后端 `LockState.message` 的 `how`。 */
export type LockHow = "edit" | "into" | "version" | "inside";

export type LockTreeWork = Pick<
  Work,
  "volumes" | "chapters" | "lines" | "nodes" | "timeNodes" | "concepts" | "relations" | "materials"
>;

/** `LockState` 读的那一份：层级那几格、显式锁；改分类那三类另要分类清单（`cardCategories`），没给就按「找不到那一类」算（同后端）。 */
export type LockStateWork = LockTreeWork &
  Pick<Work, "locks"> & { cardCategories?: readonly Pick<CardCategory, "id" | "kind" | "name">[] };

type Row = Record<string, unknown>;
type Touch = [LockTarget, LockHow];
type Toucher = (state: LockState, target: Row, payload: Row) => Touch[];
type Where = "target" | "payload";
type SortKey = (number | string)[];

// ---------------------------------------------------------------------------
// 照 Python 的读法读作品
// ---------------------------------------------------------------------------

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 同后端 `_items`：`work[key]` 里是对象的那几行。 */
function rows(work: unknown, key: string): Row[] {
  const value = isRow(work) ? work[key] : undefined;
  return Array.isArray(value) ? value.filter(isRow) : [];
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 后端 `.get(key)` 读出来的值：缺的键和 `null` 都是 None。比相等时用。 */
function got(row: Row, key: string): unknown {
  const value = row[key];
  return value === undefined ? null : value;
}

function has(row: Row, key: string): boolean {
  return Object.hasOwn(row, key);
}

/** Python 的 `str()`：None 是 `"None"`、布尔是 `"True"` / `"False"`，别的同 `String()`。 */
function pyStr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

/** 后端 `_s`：非空的字符串，别的是 null。 */
function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** 后端 `_int`：整数，布尔不算。 */
function int(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/** 后端裸写的 `isinstance(value, int)`（`_position`、节拍的 range）：布尔也算整数。 */
function intLike(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  return int(value);
}

const PY_SPACE: ReadonlySet<string> = (() => {
  const codes = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680];
  for (let code = 0x2000; code <= 0x200a; code += 1) codes.push(code);
  codes.push(0x2028, 0x2029, 0x202f, 0x205f, 0x3000);
  return new Set(codes.map((code) => String.fromCharCode(code)));
})();

/** Python `str.strip()`：去掉 `str.isspace()` 认的首尾空白。 */
function pyStrip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && PY_SPACE.has(value[start])) start += 1;
  while (end > start && PY_SPACE.has(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

/** 后端 `str(title or "").strip()`。 */
function titleText(title: unknown): string {
  return pyStrip(title ? pyStr(title) : "");
}

/** 后端 `_quoted`：`卷「卷一」`，没名字是 `未命名的卷`。 */
function quoted(word: string, title: unknown): string {
  const value = titleText(title);
  return value ? `${word}「${value}」` : `未命名的${word}`;
}

/** 按码点比（Python 比字符串的比法）。 */
function compareText(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i) as number;
    const y = b.codePointAt(j) as number;
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return i < a.length ? 1 : j < b.length ? -1 : 0;
}

function compareKeys(a: SortKey, b: SortKey): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    const order = typeof x === "number" && typeof y === "number" ? Math.sign(x - y) : compareText(String(x), String(y));
    if (order !== 0) return order;
  }
  return Math.sign(a.length - b.length);
}

/** Python 的 `sorted(…, key=…)`：稳定排序。 */
function sortedBy<T>(list: readonly T[], key: (item: T) => SortKey): T[] {
  return list
    .map((item) => ({ item, key: key(item) }))
    .sort((x, y) => compareKeys(x.key, y.key))
    .map(({ item }) => item);
}

/** 后端 `_position`：`(position, id)`，position 不是整数算 0，没有 id 算空串。 */
function byPosition(row: Row): SortKey {
  return [intLike(row.position) ?? 0, row.id === undefined ? "" : pyStr(row.id)];
}

function lockTarget(kind: LockKind, id: string, versionKey: string | null = null): LockTarget {
  return { kind, id, versionKey };
}

// ---------------------------------------------------------------------------
// 层级
// ---------------------------------------------------------------------------

/**
 * 作品里能锁的每一样、它的上一级和下一级、叫什么（报错里说的名字，对作者说的那种）。同后端 `LockTree`：卷 → 章 → 节拍；故事线 → 计划节点 →
 * 子节点；分组 → 时间点；设定卡 / 关系卡 → 它的每一版；参考资料单独一层。登记的先后、子项的先后都同后端（「头一样」是哪一样看它）。
 */
export class LockTree {
  /** 键都是 `locks.ts` 的 `lockKey`。 */
  readonly parent: ReadonlyMap<string, LockTarget>;
  readonly children: ReadonlyMap<string, readonly LockTarget[]>;
  /** 每一样叫什么，先后是登记的先后（同后端 `LockTree.names`）。 */
  readonly names: ReadonlyMap<string, string>;
  /** 每张卡有哪几版（卡 id → 版本键）：设定卡在前、关系卡在后，各按作品里的先后（删时间点连带的那几版按这个先后报）。 */
  readonly cardVersions: ReadonlyMap<string, readonly string[]>;

  constructor(work: LockTreeWork) {
    const parent = new Map<string, LockTarget>();
    const children = new Map<string, LockTarget[]>();
    const names = new Map<string, string>();
    const versionsOf = new Map<string, string[]>();
    const links: [LockTarget, LockTarget | null][] = [];

    const add = (ref: LockTarget, up: LockTarget | null, name: string) => {
      const key = lockKey(ref);
      names.set(key, name);
      if (!children.has(key)) children.set(key, []);
      links.push([ref, up]);
    };

    const volumes = sortedBy(rows(work, "volumes"), byPosition);
    const volumeIds = new Set(volumes.map((volume) => pyStr(volume.id)));
    for (const volume of volumes) add(lockTarget("volume", pyStr(volume.id)), null, quoted("卷", volume.title));
    const volumeRank = new Map(volumes.map((volume, index) => [pyStr(volume.id), index] as const));

    // 同后端 `list_chapters` 的目录先后：有卷的按卷序、卷里的章序，没卷的（卷 id 对不上的也算）排在最后。
    const narrative = (chapter: Row): SortKey => {
      const rank = volumeRank.get(pyStr(chapter.volumeId));
      return rank === undefined ? [1, 0, ...byPosition(chapter)] : [0, rank, ...byPosition(chapter)];
    };
    sortedBy(rows(work, "chapters"), narrative).forEach((chapter, index) => {
      const number = index + 1;
      const chapterRef = lockTarget("chapter", pyStr(chapter.id));
      const title = titleText(chapter.title);
      const volumeId = pyStr(chapter.volumeId);
      add(
        chapterRef,
        volumeIds.has(volumeId) ? lockTarget("volume", volumeId) : null,
        title ? `第${number}章「${title}」` : `第${number}章`,
      );
      for (const beat of sortedBy(listOf(chapter.beats).filter(isRow), byPosition)) {
        add(lockTarget("beat", pyStr(beat.id)), chapterRef, quoted("节拍", beat.title));
      }
    });

    const lines = sortedBy(rows(work, "lines"), byPosition);
    const lineIds = new Set(lines.map((line) => pyStr(line.id)));
    for (const line of lines) add(lockTarget("story_line", pyStr(line.id)), null, quoted("故事线", line.title));
    const nodes = sortedBy(rows(work, "nodes"), byPosition);
    const nodeIds = new Set(nodes.map((node) => pyStr(node.id)));
    for (const node of nodes) {
      const parentId = pyStr(node.parentId);
      const lineId = pyStr(node.lineId);
      const up = nodeIds.has(parentId)
        ? lockTarget("plan_node", parentId)
        : lineIds.has(lineId)
          ? lockTarget("story_line", lineId)
          : null;
      add(lockTarget("plan_node", pyStr(node.id)), up, quoted("计划节点", node.title));
    }

    const timeNodes = sortedBy(rows(work, "timeNodes"), byPosition);
    const timeIds = new Set(timeNodes.map((node) => pyStr(node.id)));
    const timeNames = new Map(timeNodes.map((node) => [pyStr(node.id), titleText(node.title)] as const));
    for (const node of timeNodes) {
      const parentId = pyStr(node.parentId);
      add(
        lockTarget("time_point", pyStr(node.id)),
        timeIds.has(parentId) ? lockTarget("time_point", parentId) : null,
        quoted(node.kind === "folder" ? "分组" : "时间点", node.title),
      );
    }

    const concepts = rows(work, "concepts");
    const conceptTitles = new Map(concepts.map((card) => [pyStr(card.id), titleText(card.title) || "未命名"] as const));
    const cards = [
      ...concepts.map((card) => ["设定卡", card] as const),
      ...rows(work, "relations").map((card) => ["关系卡", card] as const),
    ];
    for (const [word, card] of cards) {
      const cardId = pyStr(card.id);
      const cardRef = lockTarget("card", cardId);
      const name =
        word === "设定卡"
          ? quoted(word, card.title)
          : `${word}「${[card.aId, card.bId].map((end) => conceptTitles.get(pyStr(end)) ?? "未命名").join("—")}」`;
      add(cardRef, null, name);
      const versions = cardVersions(card as Parameters<typeof cardVersions>[0]);
      versionsOf.set(cardId, versions);
      for (const version of versions) {
        const when = version === ORIGIN_VERSION ? "最初那一版" : `「${timeNames.get(version) || version}」那一版`;
        add(lockTarget("card_version", cardId, version), cardRef, `${name}${when}`);
      }
    }

    for (const material of sortedBy(rows(work, "materials"), byPosition)) {
      add(lockTarget("material", pyStr(material.id)), null, quoted("参考资料", material.title));
    }

    for (const [ref, up] of links) {
      if (up === null || !names.has(lockKey(up))) continue;
      parent.set(lockKey(ref), up);
      children.get(lockKey(up))?.push(ref);
    }

    this.parent = parent;
    this.children = children;
    this.names = names;
    this.cardVersions = versionsOf;
  }

  has(ref: LockTarget): boolean {
    return this.names.has(lockKey(ref));
  }

  /** 报错里说的名字（同后端 `LockTree.names`），层级里没有这一样就退回它的 id。 */
  name(ref: LockTarget): string {
    return this.names.get(lockKey(ref)) ?? ref.id;
  }

  /** 从上一级往上，一直到最上面那一级。 */
  ancestors(ref: LockTarget): LockTarget[] {
    const out: LockTarget[] = [];
    const seen = new Set([lockKey(ref)]);
    let current = this.parent.get(lockKey(ref));
    while (current !== undefined && !seen.has(lockKey(current))) {
      out.push(current);
      seen.add(lockKey(current));
      current = this.parent.get(lockKey(current));
    }
    return out;
  }

  /** 它底下的每一样（不含它自己），先上后下。 */
  descendants(ref: LockTarget): LockTarget[] {
    const out: LockTarget[] = [];
    const seen = new Set([lockKey(ref)]);
    const stack = [...(this.children.get(lockKey(ref)) ?? [])].reverse();
    while (stack.length > 0) {
      const current = stack.pop() as LockTarget;
      const key = lockKey(current);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(current);
      stack.push(...[...(this.children.get(key) ?? [])].reverse());
    }
    return out;
  }

  subtree(ref: LockTarget): LockTarget[] {
    return [ref, ...this.descendants(ref)];
  }
}

// ---------------------------------------------------------------------------
// 此刻的锁
// ---------------------------------------------------------------------------

/** 同后端 `locks_of`：作品里的显式锁（kind、id 是字符串的那几行，空的 versionKey 当没有）。 */
function locksOf(work: unknown): LockTarget[] {
  const out: LockTarget[] = [];
  for (const row of listOf(isRow(work) ? work.locks : undefined)) {
    if (!isRow(row) || typeof row.kind !== "string" || typeof row.id !== "string") continue;
    out.push(lockTarget(row.kind as LockKind, row.id, text(row.versionKey)));
  }
  return out;
}

const VERBS: Record<LockHow, string> = {
  edit: "不能改",
  into: "不能往里面加、也不能把东西挪进来",
  version: "不能给它加新的一版",
  inside: "这一条会连带动到它，不能这样改",
};

/** 一份作品此刻的锁：层级、显式锁、有效锁，加上报错那一句。同后端 `LockState`。 */
export class LockState {
  readonly work: LockStateWork;
  readonly tree: LockTree;
  /** 显式锁的 `lockKey`。 */
  readonly explicit: ReadonlySet<string>;
  /** 有效锁的 `lockKey`：显式锁本身，加上它底下的每一样（和 `locks.ts` 的 `effectiveLocks` 一样）。 */
  readonly effective: ReadonlySet<string>;

  constructor(work: LockStateWork) {
    this.work = work;
    this.tree = new LockTree(work);
    const explicit = locksOf(work);
    this.explicit = new Set(explicit.map((ref) => lockKey(ref)));
    const effective = new Set<string>();
    for (const ref of explicit) {
      effective.add(lockKey(ref));
      for (const below of this.tree.descendants(ref)) effective.add(lockKey(below));
    }
    this.effective = effective;
  }

  locked(ref: LockTarget): boolean {
    return this.effective.has(lockKey(ref));
  }

  /** 锁着它的那一把显式锁：它自己的，或者最近一个有显式锁的祖先。没锁是 null。 */
  cause(ref: LockTarget): LockTarget | null {
    if (this.explicit.has(lockKey(ref))) return ref;
    return this.tree.ancestors(ref).find((up) => this.explicit.has(lockKey(up))) ?? null;
  }

  name(ref: LockTarget): string {
    return this.tree.name(ref);
  }

  /** AI 想动 `ref` 时后端回的那一句，一字不差。 */
  message(ref: LockTarget, how: LockHow): string {
    const cause = this.cause(ref);
    const verb = VERBS[how] ?? VERBS.edit;
    if (cause === null || lockKey(cause) === lockKey(ref)) {
      return `『${this.name(ref)}』已经由作者锁定（定版），只能读，${verb}；别再对它提议。`;
    }
    return `『${this.name(ref)}』在作者锁定（定版）的『${this.name(cause)}』里，只能读，${verb}；别再对它提议。`;
  }
}

// ---------------------------------------------------------------------------
// 每一类提议会动到哪几样（后端 `PROPOSAL_TOUCHES` 和它的几个帮手）
// ---------------------------------------------------------------------------

function source(where: Where, target: Row, payload: Row): Row {
  return where === "target" ? target : payload;
}

function inside(state: LockState, ref: LockTarget): Touch[] {
  return state.tree.descendants(ref).map((below): Touch => [below, "inside"]);
}

/** 后端 `_one`：target（或 payload）里 `keys` 头一个有值的那一格指的那一样。 */
function one(kind: LockKind, keys: string | readonly string[], how: LockHow = "edit", where: Where = "target"): Toucher {
  const list = typeof keys === "string" ? [keys] : keys;
  return (_state, target, payload) => {
    const from = source(where, target, payload);
    for (const key of list) {
      const value = text(from[key]);
      if (value !== null) return [[lockTarget(kind, value), how]];
    }
    return [];
  };
}

/** 后端 `_whole`：删掉 / 拆开那一样，它自己，加它底下的每一样。 */
function whole(kind: LockKind, key: string): Toucher {
  return (state, target) => {
    const value = text(target[key]);
    if (value === null) return [];
    const ref = lockTarget(kind, value);
    return [[ref, "edit"], ...inside(state, ref)];
  };
}

function all(...touchers: Toucher[]): Toucher {
  return (state, target, payload) => touchers.flatMap((toucher) => toucher(state, target, payload));
}

const none: Toucher = () => [];

/** 后端 `_many`：合并那几样，每一样连它底下的。 */
function many(kind: LockKind, key: string): Toucher {
  return (state, target) => {
    const out: Touch[] = [];
    for (const value of listOf(target[key])) {
      const id = text(value);
      if (id === null) continue;
      const ref = lockTarget(kind, id);
      out.push([ref, "edit"], ...inside(state, ref));
    }
    return out;
  };
}

/**
 * 锚点在这一章里的每一处（UTF-16 起点）：从前往后找、找到一处跳过它整段再找（不重叠），同判定那一层 `changeList.ts` 的 `countOccurrences`——卡上
 * 列出来让作者指的那几处就是这几处，第几处对得上。
 */
export function anchorHits(chapterText: string, anchor: string): number[] {
  const hits: number[] = [];
  if (anchor === "") return hits;
  for (let at = chapterText.indexOf(anchor); at !== -1; at = chapterText.indexOf(anchor, at + anchor.length)) hits.push(at);
  return hits;
}

/**
 * 锚点不止一处时每一处各改到哪一截（EXP-BATCH4 P4）。说段号的、锚点恰好一处的、没有锚点的回 `null`（照 `textSpans`）。
 * ~~锚点不唯一就退回「末段 + 章末」量~~：那一支本来是给不带锚点的插入用的（后端 `locks.py` 那一段自己的注释），锁着的节拍里那一处照样「就用这一处」写进去。
 */
export function anchorChoices(chapterText: string, target: Row): [number, number][][] | null {
  // 说段号的照段号量（同 `textSpans` 的先后：插在第几段后面、替换 / 删掉第几到第几段）。
  let start = int(target.replace_from);
  let end = int(target.replace_to);
  if (start === null) {
    start = int(target.delete_from);
    end = int(target.delete_to);
  }
  if (int(target.after_paragraph) !== null || (start !== null && end !== null)) return null;
  const anchor = target.anchor;
  if (typeof anchor !== "string" || anchor === "") return null;
  const hits = anchorHits(chapterText, anchor);
  return hits.length > 1 ? hits.map((at): [number, number][] => [[at, at + anchor.length]]) : null;
}

/**
 * 后端 `_text_spans`：一条正文提议改到哪几截（UTF-16）。挨着的也算：插在两段之间的，前后两段都算碰到。
 *
 * `occurrence`：锚点不止一处时作者指的第几处（卡上「就用这一处」，EXP-BATCH4 P4）——量的就是那一处。不给、或者锚点恰好一处，照原样。
 */
export function textSpans(chapterText: string, target: Row, occurrence?: number): [number, number][] {
  const spans = manuscriptParagraphRanges(chapterText).map((range): [number, number] => [range.from, range.to]);
  const count = spans.length;
  const after = int(target.after_paragraph);
  let start = int(target.replace_from);
  let end = int(target.replace_to);
  if (start === null) {
    start = int(target.delete_from);
    end = int(target.delete_to);
  }
  if (after !== null) {
    return [after, after + 1].filter((number) => number >= 1 && number <= count).map((number) => spans[number - 1]);
  }
  if (start !== null && end !== null) {
    const out: [number, number][] = [];
    for (let number = Math.max(start, 1); number <= Math.min(end, count); number += 1) out.push(spans[number - 1]);
    return out;
  }
  const anchor = target.anchor;
  if (typeof anchor === "string" && anchor) {
    const hits = anchorHits(chapterText, anchor);
    const at = hits.length === 1 ? hits[0] : occurrence === undefined ? undefined : hits[occurrence];
    if (at !== undefined) return [[at, at + anchor.length]];
  }
  // 没有锚（或锚对不上唯一一处）、没有段号的，落在章末：最后一段，和停在章末的那一点。
  const tail = chapterText.length;
  return [...spans.slice(-1), [tail, tail]];
}

/** 后端 `_text_touches`：章锁着就挡；只锁了节拍的，改动范围碰到任一锁着的节拍管的那一截就挡，不碰放行。 */
const textTouches: Toucher = (state, target) => {
  const chapterId = text(target.chapter_id);
  if (chapterId === null) return [];
  const chapter = rows(state.work, "chapters").find((item) => item.id === chapterId);
  if (chapter === undefined) return textTouchesAt(state, chapterId, []);
  const chapterText = pyStr(chapter.text || "");
  /*
    锚点不止一处（EXP-BATCH4 P4）：每一处各量一遍。**有一处没锁，整张卡就不算锁着**（作者还能指那一处，「就用这一处」那一颗各自量：`occurrenceLock`）；
    每一处都锁着才算，报第一处碰到的那一样（同锚点唯一时锁着那样）。
  */
  const choices = anchorChoices(chapterText, target);
  if (choices !== null) {
    const each = choices.map((spans) => textTouchesAt(state, chapterId, spans));
    return each.find((touches) => touches.every(([ref]) => !state.locked(ref))) ?? each[0];
  }
  return textTouchesAt(state, chapterId, textSpans(chapterText, target));
};

/**
 * 锚点不止一处的那张卡上，作者指的第 `occurrence` 处锁没锁（EXP-BATCH4 P4：「就用这一处」那一颗、采纳兜底那一道都量它）。回法同 `itemLock`。
 * 不是正文那两类、锚点不是不止一处：照 `itemLock`。
 */
export function occurrenceLock(
  state: LockState,
  item: { kind: string; target: unknown; payload: unknown },
  occurrence: number,
): { ref: LockTarget; how: LockHow; message: string } | null {
  const target = isRow(item.target) ? item.target : {};
  const chapterId = text(target.chapter_id);
  const kind = pyStr(item.kind);
  if (state.explicit.size === 0) return null;
  if ((kind !== "text.replace" && kind !== "text.insert") || chapterId === null) return itemLock(state, item);
  const chapter = rows(state.work, "chapters").find((one) => one.id === chapterId);
  const chapterText = chapter === undefined ? "" : pyStr(chapter.text || "");
  if (anchorChoices(chapterText, target) === null) return itemLock(state, item);
  return textLockAt(state, chapterId, textSpans(chapterText, target, occurrence));
}

/**
 * 段号链上的一块（`planChain.ts` 的 `needs`）锁没锁：那几截已经换算回书里的位置（`chainLock.ts`）。回法同 `proposalLock`。
 * ~~拿 `itemLock` 对着此刻的书量~~：前面几块还没采纳时，这一块的段号是叠着它们数的，对着书量会量到别的段上（单子 order-fe-chain-lock-grey）。
 */
export function textLockAt(
  state: LockState,
  chapterId: string,
  spans: readonly (readonly [number, number])[],
): { ref: LockTarget; how: LockHow; message: string } | null {
  if (state.explicit.size === 0) return null;
  for (const [ref, how] of textTouchesAt(state, chapterId, spans)) {
    if (state.locked(ref)) return { ref, how, message: state.message(ref, how) };
  }
  return null;
}

/** `_text_touches` 的后半截：碰到的那几截（书里的 UTF-16 位置）已经量好时，动到哪几样——这一章，加上碰到的那几拍。 */
function textTouchesAt(state: LockState, chapterId: string, spans: readonly (readonly [number, number])[]): Touch[] {
  const out: Touch[] = [[lockTarget("chapter", chapterId), "edit"]];
  const chapter = rows(state.work, "chapters").find((item) => item.id === chapterId);
  if (chapter === undefined) return out;
  for (const beat of listOf(chapter.beats)) {
    const range = isRow(beat) ? beat.range : undefined;
    if (!isRow(beat) || !isRow(range)) continue;
    const low = intLike(range.start);
    const high = intLike(range.end);
    if (low === null || high === null) continue;
    const touched = spans.some(
      ([begin, stop]) => (low < stop && high > begin) || (begin === stop && low <= begin && begin <= high),
    );
    if (touched) out.push([lockTarget("beat", pyStr(beat.id)), "edit"]);
  }
  return out;
}

/** 后端 `_plan_parent`：计划节点的上一级，给了上级节点就是它，没给就是那条线（payload 里连线都没给的老记法，从节点自己往上找它在的那条线）。 */
function planParent(lineKey: string, parentKey: string, where: Where, how: LockHow): Toucher {
  return (state, target, payload) => {
    const from = source(where, target, payload);
    const parentId = text(from[parentKey]);
    const lineId = text(from[lineKey]);
    if (parentId !== null) return [[lockTarget("plan_node", parentId), how]];
    if (lineId === null && where === "payload") {
      const seen = new Set<string>();
      let current = state.tree.parent.get(lockKey(lockTarget("plan_node", pyStr(target.id))));
      while (current !== undefined && current.kind === "plan_node" && !seen.has(lockKey(current))) {
        seen.add(lockKey(current));
        current = state.tree.parent.get(lockKey(current));
      }
      return current === undefined || current.kind === "plan_node" ? [] : [[current, how]];
    }
    return lineId === null ? [] : [[lockTarget("story_line", lineId), how]];
  };
}

/** 后端 `_line_nodes`：换节点模板，线上每一个节点都可能被动到。 */
const lineNodes: Toucher = (state, target, payload) => {
  if (!has(payload, "fields")) return [];
  const lineId = text(target.id);
  return lineId === null ? [] : inside(state, lockTarget("story_line", lineId));
};

function timeParentInto(key: string, where: Where = "target"): Toucher {
  return (_state, target, payload) => {
    const value = text(source(where, target, payload)[key]);
    return value === null ? [] : [[lockTarget("time_point", value), "into"]];
  };
}

/** 后端 `_text_refs`：计划节点的对应正文（节点的 `textRefs`）。 */
function textRefs(node: Row): Row[] {
  return listOf(node.textRefs).filter(isRow);
}

/** 后端 `_ref_chapters`：一段对应正文起止两头落在哪一章（不是对象的那一头算没有）。 */
function refChapters(ref: Row): (string | null)[] {
  return [ref.from, ref.to].map((end) => (isRow(end) ? text(end.chapterId) : null));
}

/**
 * 后端 `_time_removal`：删一个时间点或分组，它和它底下的每一样；底下每一刻上卡的那几版跟着删；卡的登场 / 退场、章的时间点、计划节点的时间点、
 * 计划节点每一段对应正文的时间点，指着这几刻的那一格跟着清掉。先后同后端：它自己、底下各级、各刻上的版本（按刻、再按卡）、卡、章、计划节点。
 */
const timeRemoval: Toucher = (state, target) => {
  const timeId = text(target.id);
  if (timeId === null) return [];
  const root = lockTarget("time_point", timeId);
  const moments = state.tree.subtree(root).map((ref) => ref.id);
  const gone = new Set(moments);
  const hits = (value: unknown): boolean => {
    const id = text(value);
    return id !== null && gone.has(id);
  };
  const out: Touch[] = [[root, "edit"], ...inside(state, root)];
  for (const moment of moments) {
    for (const [cardId, versions] of state.tree.cardVersions) {
      if (versions.includes(moment)) out.push([lockTarget("card_version", cardId, moment), "inside"]);
    }
  }
  for (const card of [...rows(state.work, "concepts"), ...rows(state.work, "relations")]) {
    if (hits(card.existsFrom) || hits(card.existsUntil)) out.push([lockTarget("card", pyStr(card.id)), "inside"]);
  }
  for (const chapter of rows(state.work, "chapters")) {
    if (hits(chapter.timePointId)) out.push([lockTarget("chapter", pyStr(chapter.id)), "inside"]);
  }
  for (const node of rows(state.work, "nodes")) {
    if (hits(node.timePointId) || textRefs(node).some((ref) => hits(ref.timePointId))) {
      out.push([lockTarget("plan_node", pyStr(node.id)), "inside"]);
    }
  }
  return out;
};

/** 后端 `_chapter_refs`：删一章，计划节点上起止落在这一章的对应正文跟着删，那几个节点都被动到（拆章、并章改指对应正文，不算）。 */
const chapterRefs: Toucher = (state, target) => {
  const chapterId = text(target.chapterId);
  if (chapterId === null) return [];
  return rows(state.work, "nodes")
    .filter((node) => textRefs(node).some((ref) => refChapters(ref).includes(chapterId)))
    .map((node): Touch => [lockTarget("plan_node", pyStr(node.id)), "inside"]);
};

/** 后端 `_folder_children`：解散分组，分组里的那几样挪到上一级去。 */
const folderChildren: Toucher = (state, target) => {
  const folderId = text(target.folderId);
  if (folderId === null) return [];
  const below = state.tree.children.get(lockKey(lockTarget("time_point", folderId))) ?? [];
  return below.map((child): Touch => [child, "edit"]);
};

/** 后端 `_card_version`：卡的某一版，`at` 是时间点 id，空就是最初那一版。卡还没有这一版的（采纳时新加一版），按卡问（`version`）。 */
function cardVersion(atKey: string, where: Where): Toucher {
  return (state, target, payload) => {
    const cardId = text(target.id);
    if (cardId === null) return [];
    const at = text(source(where, target, payload)[atKey]);
    const version = lockTarget("card_version", cardId, at ?? ORIGIN_VERSION);
    const card = lockTarget("card", cardId);
    if (!state.tree.has(version) && state.tree.has(card)) return [[card, "version"]];
    return [[version, "edit"]];
  };
}

/** 后端 `_card_fields`：改卡的名字、别名、关系两端、方向、值是整张卡那一层；换分类会搬、会藏各版的字段值，每一版都算。 */
const cardFields: Toucher = (state, target, payload) => {
  const cardId = text(target.id);
  if (cardId === null) return [];
  const card = lockTarget("card", cardId);
  return has(payload, "cardType") ? [[card, "edit"], ...inside(state, card)] : [[card, "edit"]];
};

/** 后端 `_card_removal`：删概念卡，它的每一版，连着挂在它身上的关系卡（外键级联删掉）。 */
const cardRemoval: Toucher = (state, target) => {
  const cardId = text(target.id);
  if (cardId === null) return [];
  const card = lockTarget("card", cardId);
  const out: Touch[] = [[card, "edit"], ...inside(state, card)];
  for (const relation of rows(state.work, "relations")) {
    if (got(relation, "aId") === cardId || got(relation, "bId") === cardId) {
      out.push(...state.tree.subtree(lockTarget("card", pyStr(relation.id))).map((ref): Touch => [ref, "inside"]));
    }
  }
  return out;
};

/** 后端 `_category_cards`：分类按名字记在卡上，改名、删掉那一类，那一类的每一张卡都跟着变；换字段表各版的字段值也跟着变。 */
function categoryCards(withVersions: boolean, onlyFields = false): Toucher {
  return (state, target, payload) => {
    if (onlyFields && !has(payload, "fields")) return [];
    const category = rows(state.work, "cardCategories").find((row) => got(row, "id") === got(target, "id"));
    if (category === undefined) return [];
    const name = got(category, "name");
    const out: Touch[] = [];
    for (const card of rows(state.work, category.kind === "concept" ? "concepts" : "relations")) {
      if (got(card, "type") !== name) continue;
      const ref = lockTarget("card", pyStr(card.id));
      out.push([ref, "inside"]);
      if (withVersions) out.push(...inside(state, ref));
    }
    return out;
  };
}

/** 69 类提议各会动到哪几样，一行对一行同后端 `PROPOSAL_TOUCHES`（先后也同）。 */
const PROPOSAL_TOUCHES: Readonly<Record<string, Toucher>> = {
  "text.replace": textTouches,
  "text.insert": textTouches,
  "chapter.outline": one("chapter", "chapter_id"),
  "chapter.rename": one("chapter", "chapterId"),
  "chapter.move": all(one("chapter", "chapterId"), one("volume", "volumeId", "into", "payload")),
  "chapter.remove": all(whole("chapter", "chapterId"), chapterRefs),
  "chapter.split": whole("chapter", "chapterId"),
  "chapter.merge": many("chapter", "chapterIds"),
  "chapter.add": one("volume", "volumeId", "into"),
  "volume.outline": one("volume", "volume_id"),
  "volume.rename": one("volume", "volumeId"),
  "volume.move": one("volume", "volumeId"),
  "volume.remove": whole("volume", "volumeId"),
  "volume.add": none,
  "beat.range": one("beat", "beatId"),
  "beat.fields": one("beat", "beatId"),
  "beat.move": one("beat", "beatId"),
  "beat.remove": one("beat", "beatId"),
  "beat.split": one("beat", "beatId"),
  "beat.merge": many("beat", "beatIds"),
  "beat.add": one("chapter", "chapterId", "into"),
  "story_line.rename": one("story_line", "id"),
  "story_line.move": one("story_line", "id"),
  "story_line.remove": whole("story_line", "id"),
  "story_line.settings": all(one("story_line", "id"), lineNodes),
  "story_line.add": none,
  "plan.node.body": one("plan_node", ["id", "node_id"]),
  "plan.node.fields": one("plan_node", "id"),
  "plan.node.move": all(one("plan_node", "id"), planParent("line_id", "parent_id", "payload", "into")),
  "plan.node.remove": whole("plan_node", "id"),
  "plan.node.add": planParent("line_id", "parent_id", "target", "into"),
  "plan.node.ref.add": one("plan_node", "node_id"),
  "plan.node.ref.update": one("plan_node", "node_id"),
  "plan.node.ref.remove": one("plan_node", "node_id"),
  "time.point.rename": one("time_point", "id"),
  "time.point.move": all(one("time_point", "id"), timeParentInto("parent_id", "payload")),
  "time.point.remove": timeRemoval,
  "time.point.add": timeParentInto("parent_id"),
  "time.folder.add": timeParentInto("parentId"),
  "time.folder.dissolve": all(one("time_point", "folderId"), folderChildren),
  "card.description": cardVersion("at", "target"),
  "card.field_values": cardVersion("at", "payload"),
  "card.existence": one("card", "id"),
  "card.fields": cardFields,
  "card.remove": cardRemoval,
  "relation.remove": whole("card", "id"),
  "card.add": none,
  "relation.add": none,
  "material.edit": one("material", "materialId"),
  "material.move": one("material", "materialId"),
  "material.remove": one("material", "materialId"),
  "material.add": none,
  "card_category.rename": categoryCards(false),
  "card_category.remove": categoryCards(false),
  "card_category.settings": categoryCards(true, true),
  "card_category.add": none,
  "card_category.move": none,
  "writing.rule.add": none,
  "writing.rule.edit": none,
  "writing.rule.remove": none,
  "note.add": none,
  "note.edit": none,
  "note.move": none,
  "note.remove": none,
  "note.folder.add": none,
  "note.folder.rename": none,
  "note.folder.move": none,
  "note.folder.remove": none,
  "work.title": none,
};

/** 前端这一份表登记了哪几类（给对拍测试比后端那张表用）。 */
export const PROPOSAL_TOUCH_KINDS: readonly string[] = Object.keys(PROPOSAL_TOUCHES);

/** 这一条提议动到的、此刻锁着的头一样（同后端 proposal_lock_message 的先后），没有是 null。不认识的 kind 按动不到算。 */
export function proposalLock(
  state: LockState,
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
): { ref: LockTarget; how: LockHow; message: string } | null {
  const toucher = Object.hasOwn(PROPOSAL_TOUCHES, kind) ? PROPOSAL_TOUCHES[kind] : undefined;
  if (toucher === undefined || state.explicit.size === 0) return null;
  for (const [ref, how] of toucher(state, target, payload)) {
    if (state.locked(ref)) return { ref, how, message: state.message(ref, how) };
  }
  return null;
}

/** 同上，收清单上记下的一条（ChangeItemView 那种 {kind, target, payload}）。同后端 `item_lock_message`：target / payload 不是对象就当空的。 */
export function itemLock(
  state: LockState,
  item: { kind: string; target: unknown; payload: unknown },
): { ref: LockTarget; how: LockHow; message: string } | null {
  return proposalLock(state, pyStr(item.kind), isRow(item.target) ? item.target : {}, isRow(item.payload) ? item.payload : {});
}

const STATES = new WeakMap<object, LockState>();

/** 有锁的书才建 LockState：work.locks 空就回 null（同后端「一把锁都没有不读作品」）；同一个 work 对象只建一次（WeakMap 记住）。 */
export function lockStateOf(work: LockStateWork): LockState | null {
  if (!work.locks || work.locks.length === 0) return null;
  let state = STATES.get(work);
  if (state === undefined) {
    state = new LockState(work);
    STATES.set(work, state);
  }
  return state;
}
