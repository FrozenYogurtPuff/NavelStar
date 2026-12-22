import type { PageMemory } from "../pageMemory";
import type { Tab } from "./tabModel";

/**
 * 重开书、刷新以后回到上次写的地方（单子 FINDWRITE 第 3 节，作者 12-22 清单 14 后半：「重开书或刷新，回到章首」）。
 *
 * **不另起一套。** 停在哪一章，标签页那一份记录本来就记着（`TabsProvider` 的 `Stored`：每个正文标签指着哪一章，重开时照着摆）；滚到哪、光标在哪，
 * 本来就记在每个标签自己那一份页记忆里（`pageMemory.tsx`：`write:manuscript:<章>` 那一层的 `scrollTop`、`write:caret`），切标签时照它摆回去
 * （`useRestorePageScroll("write")`、`PlainTextManuscript` 的 `restoreCaret`）。这里只是把正文标签的那两格**也落到本机浏览器**，重开时先塞回那个标签的页记忆，
 * 摆回去还是原来那两处在摆。各标签各记各的（键是标签 id，同标签记录里的 id）。
 *
 * ~~刷新整页不记（`pageMemory.tsx` 头上：单子「刷新整页记不记得照现在的规矩，不新加」）~~：作者 12-22 清单 14 要记。只记正文标签这两格，别的页的记忆照旧不过刷新。
 *
 * - 落在 localStorage，按书分开（`navelstar.writeSpots.v1:<包名>`，同标签记录、浮窗布局的分法）；不进书、不发请求、不算写入。
 * - 那一章没了：标签记录读回来时那个标签就跳过了（`placeExists`），这一格跟着没用上，落到现在的默认位置。记下的那一章和标签指着的对不上（标签换过章）也不用。
 */
export const WRITE_SPOTS_PREFIX = "navelstar.writeSpots.v1:";

export type WriteSpot = {
  chapterId: string;
  /** 正文那一层滚到哪（`write:manuscript:<章>` 的 `scrollTop`）。 */
  top: number;
  /** 光标 / 选区（`write:caret`），没记过是 `null`。 */
  caret: { from: number; to: number } | null;
};

export type WriteSpots = Record<string, WriteSpot>;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const isOffset = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

function parseSpot(value: unknown): WriteSpot | null {
  if (typeof value !== "object" || value === null) return null;
  const spot = value as Partial<WriteSpot>;
  if (typeof spot.chapterId !== "string" || typeof spot.top !== "number" || !Number.isFinite(spot.top) || spot.top < 0) return null;
  const caret = spot.caret;
  const okCaret = caret === null || (typeof caret === "object" && caret !== undefined && isOffset(caret.from) && isOffset(caret.to));
  if (!okCaret) return null;
  return { chapterId: spot.chapterId, top: spot.top, caret: caret === null ? null : { from: caret.from, to: caret.to } };
}

/** 读这本书记下的那一份；没有、读不懂是空的（读不懂的那一条单独跳过，别的照用）。 */
export function loadWriteSpots(packageName: string): WriteSpots {
  try {
    const raw = storage()?.getItem(`${WRITE_SPOTS_PREFIX}${packageName}`);
    if (raw === null || raw === undefined) return {};
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const spots: WriteSpots = {};
    for (const [id, item] of Object.entries(value)) {
      const spot = parseSpot(item);
      if (spot !== null) spots[id] = spot;
    }
    return spots;
  } catch {
    return {};
  }
}

/** 写这本书那一份；和上一次写的一样就不写。交回这一次写下（或原样没写）的那一串。 */
export function saveWriteSpots(packageName: string, spots: WriteSpots, last: string | null): string {
  const text = JSON.stringify(spots);
  if (text === last) return text;
  try {
    storage()?.setItem(`${WRITE_SPOTS_PREFIX}${packageName}`, text);
  } catch {
    // 存不进去（隐私模式、满了）：这一次不记，下回开书落到章首。
  }
  return text;
}

/** 一个正文标签此刻停在哪：它那一份页记忆里的那两格。不是正文标签、没指着哪一章是 `null`。 */
export function spotOf(tab: Tab, memory: PageMemory): WriteSpot | null {
  if (tab.kind !== "write" || tab.target === null) return null;
  const chapterId = tab.target;
  const held = memory.values.get("write:caret") as { chapterId?: unknown; from?: unknown; to?: unknown } | undefined;
  const caret = held !== undefined && held.chapterId === chapterId && isOffset(held.from) && isOffset(held.to) ? { from: held.from, to: held.to } : null;
  return { chapterId, top: memory.scrolls.get(`write:manuscript:${chapterId}`) ?? 0, caret };
}

/**
 * 现在开着的这几个正文标签各停在哪：有页记忆的照页记忆（这一回里挪过），没有的（这一回还没打开过那一页）留着读回来的那一份。关掉的不留。
 */
export function collectWriteSpots(tabs: readonly Tab[], memories: ReadonlyMap<string, PageMemory>, loaded: WriteSpots): WriteSpots {
  const spots: WriteSpots = {};
  for (const tab of tabs) {
    if (tab.kind !== "write" || tab.target === null) continue;
    const memory = memories.get(tab.id);
    const spot = memory === undefined ? loaded[tab.id] : spotOf(tab, memory);
    if (spot !== undefined && spot !== null && spot.chapterId === tab.target) spots[tab.id] = spot;
  }
  return spots;
}

/** 重开书那一下：读回来的那一格塞进这个标签的页记忆（还是那一章才塞）。之后摆回去照切标签那一套。 */
export function seedWriteSpot(tab: Tab, spot: WriteSpot | undefined, memory: PageMemory): void {
  if (spot === undefined || tab.kind !== "write" || tab.target !== spot.chapterId) return;
  if (spot.top > 0) memory.scrolls.set(`write:manuscript:${spot.chapterId}`, spot.top);
  if (spot.caret === null) return;
  memory.values.set("write:caret", { chapterId: spot.chapterId, from: spot.caret.from, to: spot.caret.to });
  // 记号：这一格是重开书塞回来的（正文那一页挂上那一刻会话还停在第一章，要等摆到这一章再放光标，`WriteSurface` 的 `caretToRestore`）。
  memory.values.set("write:reopened-caret", true);
}
