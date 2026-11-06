import { useSyncExternalStore } from "react";
import { resetChangeItemPayload, setChangeItemPayload, type ChangeItemView, type WriteFailure } from "../api/writes";
import { normalizeChapterTitle } from "../model";
import { wroteChangeList } from "./changeListReads";

/**
 * 作者在 diff 上直接改提议（作者 10-15 第 4 条）：改的是哪一条、存没存上。**模块级的一份**，几处共用：
 *
 * - 主界面上画 diff 的那几格（正文预览、详情框、设定卡描述……）在那里改字，它们手上只有 live 落点（`LiveTarget`），没有条目本身——条目在各张
 *   提议卡的面板里（`ChangeListPanel` 读回来的那一份）。所以面板每读回来一批就登记到这里（`rememberProposals`），主界面按条目 id 找。
 * - 改了**自动存**（防抖 `EDIT_SAVE_DELAY_MS` 之后发 `PATCH …/payload`），不另设保存按钮。存的时候整份和 AI 原稿一模一样就改调
 *   `POST …/payload/reset`（后端不自动判，改回原样照样记「改过」；逐处撤销撤到最后一处也走这里，让它干净）。
 * - 存上了叫一声 `onSaved`（调用方给：会话的 `noteChangeDecision`，挂着的几张卡听到就重读——卡上的 diff、live 的落点跟着换成改过的那一份）。
 * - 存不上留一句人话（`failure`），那一格看得出来，别静默丢；作者接着改会再存一次。
 * - 卡上「应用」在这一条还有字没存上时按不下去（`useUnsavedProposalEdits`）：采纳写书用的是条目现在那一份，没存上的字不在里面。存上了、清单还没
 *   读到那一份之前也按不下去（`landing`，CONTROL 10-20 返修）：采纳拿的是清单里那一条。
 */

/** 停手多久存一次。打字时每一下都发是白发；太长了作者刷新会丢最后几个字（刷新前 `pagehide` 那一下照样补发，见 `flushOnLeave`）。 */
export const EDIT_SAVE_DELAY_MS = 600;

/** 改的字还没存上时，「应用」（卡上、胶囊上）和胶囊上「一次同意」按不下去，悬停说的那一句。 */
export const STILL_SAVING_TITLE = "改的字还在存，存好再应用";

type Known = { readonly item: ChangeItemView; readonly threadId: string };

/** 各张卡读回来的条目（只认最后一次报的那一份）。 */
const known = new Map<string, Known>();

export type EditState =
  /** 改了、还在等停手。 */
  | { readonly of: "waiting" }
  /** 正发着那一趟。 */
  | { readonly of: "saving" }
  /** 没存上：那一句人话。作者接着改会再存。 */
  | { readonly of: "failed"; readonly failure: string };

type Save = {
  draft: Record<string, unknown>;
  state: EditState;
  timer: ReturnType<typeof setTimeout> | null;
  onSaved: () => void;
  /** 正在路上的那一趟（`flushProposalEdit` 等它）。 */
  flight: Promise<boolean> | null;
};

const saves = new Map<string, Save>();

/**
 * **存上了、清单还没读到的那几条**（CONTROL 10-20 返修：改了提议、存上了马上点「应用」，书里写的是 AI 原稿）。
 *
 * 采纳拿的是卡片清单里那一条（`ChangeListPanel` 的 `adopt(item, apply)`：卡上、胶囊、✓✓、多选 ✓、AI 照作者的话采纳都是它）——那一条要等
 * `onSaved` → 重读清单 → 渲染之后才是新的。~~PATCH 一回来就算存好、「应用」当场放开~~：在「存上了」和「清单换成新的」之间点下去，写进书的
 * 是旧的那一份（10-16 起就有的窗口，CONTROL 门槛里 `inline-edit-proposal` 兜底那一遍碰巧踩中）。所以存上之后这一条照旧算「还没存好」
 * （`useUnsavedProposalEdits`），直到登记进来的清单（`rememberProposals`）里它的 payload 就是存上的那一份。恢复 AI 原稿那一趟同一个规矩
 * （`holdUntilListed`，在路上那一会儿也算）。
 *
 * - `saved`：最后存上的那一份（回包里的）；`undefined` = 那一趟还在路上（恢复原稿），回来之前登记进来什么都不放开。
 * - `older`：比它旧的那几份——存之前清单里那一份，和清单还没读到时先存上的那几趟（连着改、连着存）。登记进来的清单是其中一份：还是旧的
 *   （那一趟读得比这一笔早），接着等；哪一份都不是：别处改过了，以清单为准、放开（不然那一条永远按不下去）。
 */
type Landing = { readonly saved: unknown; readonly older: readonly unknown[] };
const landing = new Map<string, Landing>();

/** 这一条又写了一趟：此前记着的（存之前清单里那一份、先前存上的那几趟）都成了旧的。 */
function olderOf(itemId: string, previous: unknown): unknown[] {
  const was = landing.get(itemId);
  if (was === undefined) return [previous];
  return was.saved === undefined ? [...was.older] : [...was.older, was.saved];
}

const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 面板读回来一批：登记（同一条以最后报的为准）。存上了、清单还没读到的那一条（`landing`）：读到的还是存之前那一份就不登记（存上的那一份比它新，
 * 主界面上那一格不跳回旧字），读到存上的那一份就放开「应用」。
 */
export function rememberProposals(threadId: string, items: readonly ChangeItemView[]): void {
  let changed = false;
  for (const item of items) {
    const waiting = landing.get(item.id);
    if (waiting !== undefined) {
      if (waiting.saved === undefined) continue;
      const caughtUp = samePayload(item.payload, waiting.saved);
      if (!caughtUp && waiting.older.some((one) => samePayload(item.payload, one))) continue;
      landing.delete(item.id);
      changed = true;
    }
    const held = known.get(item.id);
    if (held?.item === item && held.threadId === threadId) continue;
    known.set(item.id, { item, threadId });
    changed = true;
  }
  if (changed) notify();
}

/**
 * 写这一条的 payload 那一趟（存、恢复原稿）从这一刻起到清单读到写上去的那一份，「应用」不放开（`landing`）。交回写完时叫的那一下：
 * 写上了给回包里的条目（同时登记，主界面那一格当场换成它），没写上给 `null`（放开，照旧以清单为准）。
 */
export function holdUntilListed(item: ChangeItemView): (saved: ChangeItemView | null) => void {
  const threadId = known.get(item.id)?.threadId;
  const was = landing.get(item.id);
  const older = olderOf(item.id, item.payload);
  landing.set(item.id, { saved: undefined, older });
  notify();
  return (saved) => {
    if (saved === null) {
      // 没写上：回到这一趟之前的样子（先前存上、清单还没读到的那一份照旧等着）。
      if (was === undefined) landing.delete(item.id);
      else landing.set(item.id, was);
    } else {
      landing.set(item.id, { saved: saved.payload, older });
      if (threadId !== undefined) known.set(item.id, { item: saved, threadId });
    }
    notify();
  };
}

/** 登记着的这一条（没有是 `null`）。 */
export function proposalOf(itemId: string): ChangeItemView | null {
  return known.get(itemId)?.item ?? null;
}

/** 同上，订阅着（面板重读回来、存上了，跟着换）。 */
export function useProposal(itemId: string | null): ChangeItemView | null {
  return useSyncExternalStore(
    subscribe,
    () => (itemId === null ? null : proposalOf(itemId)),
    () => null,
  );
}

/** AI 原稿那一份：改过的是 `originalPayload`，没改过就是现在这一份。10-11「改一改」改过、没存原稿的老条目是 `null`（说不出 AI 原稿）。 */
export function aiPayloadOf(item: ChangeItemView): Record<string, unknown> | null {
  if (item.originalPayload !== undefined && item.originalPayload !== null) return item.originalPayload as Record<string, unknown>;
  return item.editedByAuthor ? null : (item.payload as Record<string, unknown>);
}

/** 两份 payload 一字不差（键序不论）。 */
export function samePayload(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((one, at) => samePayload(one, right[at]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && samePayload(a[key], b[key]));
}

/** 存不上时那一句（后端 `not_pending` / `bad_payload` 的 detail 本来就是人话，照摆；连不上另说一句）。 */
function failureSentence(failure: WriteFailure): string {
  if (failure.kind === "unreachable") return "没连上后端，改的字还没存上";
  return failure.detail !== "" ? `没存上：${failure.detail}` : "没存上";
}

/**
 * 改了这一条：`next` 是改完之后的整份 payload（只换了作者改的那一格）。停手 `EDIT_SAVE_DELAY_MS` 之后存。
 */
export function editProposal(itemId: string, next: Record<string, unknown>, onSaved: () => void): void {
  if (!known.has(itemId)) return;
  const held = saves.get(itemId);
  if (held?.timer) clearTimeout(held.timer);
  const save: Save = held ?? { draft: next, state: { of: "waiting" }, timer: null, onSaved, flight: null };
  save.draft = next;
  save.onSaved = onSaved;
  if (save.state.of !== "saving") save.state = { of: "waiting" };
  save.timer = setTimeout(() => void run(itemId), EDIT_SAVE_DELAY_MS);
  saves.set(itemId, save);
  notify();
}

/** payload 里 `path` 那一格（一层一层往下取）；不在、不是文字是 `null`。 */
export function textAt(payload: unknown, path: readonly string[]): string | null {
  let value: unknown = payload;
  for (const key of path) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === "string" ? value : null;
}

/** 换掉 `path` 那一格、别的原样（一层一层抄）。 */
function withTextAt(payload: Record<string, unknown>, path: readonly string[], text: string): Record<string, unknown> {
  const [head, ...rest] = path;
  if (head === undefined) return payload;
  if (rest.length === 0) return { ...payload, [head]: text };
  const inner = payload[head];
  return { ...payload, [head]: withTextAt(typeof inner === "object" && inner !== null ? (inner as Record<string, unknown>) : {}, rest, text) };
}

/**
 * 改这一条 payload 里 `path` 那一格（主界面上一格一格改）。**在还没存上的那一份上接着改**：同一条提议的两格（资料的标题和正文）先后改，
 * 后改的那一格不能拿后台那一份旧的覆盖掉前一格刚改、还没存的字。
 */
export function editProposalText(itemId: string, path: readonly string[], text: string, onSaved: () => void): void {
  const held = known.get(itemId);
  if (held === undefined) return;
  const base = saves.get(itemId)?.draft ?? (held.item.payload as Record<string, unknown>);
  editProposal(itemId, withTextAt(base, path, storedText(held.item.kind, path, text)), onSaved);
}

/**
 * 采纳时写书会规整的那几格（10-16 逐类核过）：（哪一格，怎么规整）。**和后端 `change_set.py` 的 `PAYLOAD_NORMALIZED_TEXT` 一字不差**（pytest
 * `test_normalized_text_tables_match_on_both_sides` 比两边）——后端拒没规整的，这里存之前先规整，作者打到一个尾巴空格停手时不再冒「没存上」。
 *
 * 为什么要规整：采纳时写名字那一步会规整（章名 `renameChapter` 过 `normalizeChapterTitle`；节拍名、分类名、书名写之前 `trim()`；卷名、守则正文
 * 后端存的时候 `strip()`），payload 里的要是没规整，书里写的就和采纳记录对不上，撤回判它「被改过了」、撤不回。别的格写书时原样写，不在这里。
 */
export const NORMALIZED_TEXT: Readonly<Record<string, readonly [path: string, how: "trim" | "chapterTitle"]>> = {
  "beat.fields": ["after.title", "trim"],
  "card_category.add": ["name", "trim"],
  "card_category.rename": ["name", "trim"],
  "chapter.rename": ["title", "chapterTitle"],
  "volume.add": ["title", "trim"],
  "volume.rename": ["title", "trim"],
  "work.title": ["title", "trim"],
  "writing.rule.add": ["text", "trim"],
  "writing.rule.edit": ["after.text", "trim"],
};

/** 两种规整，各用采纳那一侧的那一个：章名是 `renameChapter` 用的 `normalizeChapterTitle`（后端 `normalize_chapter_title` 的对照），别的是 `trim()`。 */
const NORMALIZE: Record<"trim" | "chapterTitle", (text: string) => string> = {
  trim: (text) => text.trim(),
  chapterTitle: normalizeChapterTitle,
};

/**
 * 存进去的那一份：这一格要是采纳时会被规整的，存规整后的；别的原样。**只管存的那一份**，作者手上那一格里打的字不动（光标不跳、尾巴的空格不被吃掉，
 * 编辑框拿着自己那一份字，存上了也不跟着变）。规整后是空的照样存过去，后端说「不能是空的」（`PAYLOAD_REQUIRED_TEXT`），同从前。
 */
export function storedText(kind: string, path: readonly string[], text: string): string {
  const rule = NORMALIZED_TEXT[kind];
  return rule !== undefined && rule[0] === path.join(".") ? NORMALIZE[rule[1]](text) : text;
}

/** 这一条此刻要存（或刚存上）的那一份 payload：有没存的就是它，没有就是后台那一份。 */
export function currentPayloadOf(itemId: string): Record<string, unknown> | null {
  const draft = saves.get(itemId)?.draft;
  if (draft !== undefined) return draft;
  const item = proposalOf(itemId);
  return item === null ? null : (item.payload as Record<string, unknown>);
}

/** 现在就存（不等停手），等它回来；没有要存的回 `true`。采纳之前、离开页面之前用。 */
export async function flushProposalEdit(itemId: string): Promise<boolean> {
  const save = saves.get(itemId);
  if (save === undefined) return true;
  if (save.flight !== null) await save.flight;
  if (!saves.has(itemId)) return true;
  return run(itemId);
}

/** 不要这一份没存的了（卡上点了「恢复 AI 原稿」：那一下以后台那一份为准）。 */
export function dropProposalEdit(itemId: string): void {
  const save = saves.get(itemId);
  if (save === undefined) return;
  if (save.timer) clearTimeout(save.timer);
  saves.delete(itemId);
  notify();
}

async function run(itemId: string, leaving = false): Promise<boolean> {
  const save = saves.get(itemId);
  const held = known.get(itemId);
  if (save === undefined || held === undefined) return true;
  if (save.timer) {
    clearTimeout(save.timer);
    save.timer = null;
  }
  const draft = save.draft;
  const item = held.item;
  const ai = aiPayloadOf(item);
  // 整份和 AI 原稿一模一样：改过的就恢复原稿（干净），没改过就什么都不用存。
  const back = ai !== null && samePayload(draft, ai);
  if (back && !item.editedByAuthor) {
    saves.delete(itemId);
    notify();
    return true;
  }
  save.state = { of: "saving" };
  notify();
  const flight = (async () => {
    // 关页那一下补发的（`flushOnLeave`）带 keepalive：页面没了请求照样发完（EXP-BATCH2 单 4 · L4；~~不带，页面一关就掐了~~）。
    // 平常那一趟照旧两个参数（停手才存那一趟不需要 keepalive，keepalive 的请求体还有 64 KB 的上限）。
    const keep = { keepalive: true };
    const result = back
      ? await (leaving ? resetChangeItemPayload(itemId, keep) : resetChangeItemPayload(itemId))
      : await (leaving ? setChangeItemPayload(itemId, draft, keep) : setChangeItemPayload(itemId, draft));
    const now = saves.get(itemId);
    if (!result.ok) {
      if (now !== undefined) now.state = { of: "failed", failure: failureSentence(result.failure) };
      notify();
      return false;
    }
    known.set(itemId, { item: result.value, threadId: held.threadId });
    // 存上了，可清单（采纳拿的那一条）还是存之前的：读到这一份之前「应用」照旧按不下去（`landing`）。
    landing.set(itemId, { saved: result.value.payload, older: olderOf(itemId, item.payload) });
    // 手上那份清单、在路上那一趟都看不见这一笔：谁也别再搭（`changeListReads.ts`），听到 `onSaved` 重读的那几张卡读的是这一笔之后的。
    wroteChangeList(held.threadId);
    // 发出去之后作者又改了：那一份接着等它自己那一趟。
    if (now !== undefined && now.draft === draft) saves.delete(itemId);
    else if (now !== undefined) now.state = { of: "waiting" };
    notify();
    save.onSaved();
    return true;
  })();
  save.flight = flight;
  const ok = await flight;
  const after = saves.get(itemId);
  if (after !== undefined) after.flight = null;
  return ok;
}

/** 这一条存到哪了（没有要存的是 `null`）。 */
export function editStateOf(itemId: string): EditState | null {
  return saves.get(itemId)?.state ?? null;
}

export function useEditState(itemId: string | null): EditState | null {
  return useSyncExternalStore(
    subscribe,
    () => (itemId === null ? null : editStateOf(itemId)),
    () => null,
  );
}

/**
 * 这条对话里此刻有字没存好的那几条（等停手、正在存、存失败、存上了但清单还没读到那一份都算，`landing`）：卡上「应用」按不下去。
 */
let unsavedCache: { version: number; ids: ReadonlySet<string> } = { version: -1, ids: new Set() };
function unsavedIds(): ReadonlySet<string> {
  if (unsavedCache.version !== version) unsavedCache = { version, ids: new Set([...saves.keys(), ...landing.keys()]) };
  return unsavedCache.ids;
}

export function useUnsavedProposalEdits(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, unsavedIds, unsavedIds);
}

/** 同上，不订阅（测试、一次性读）。 */
export const unsavedProposalEdits = unsavedIds;

/** 离开页面（刷新、关窗）之前把没存的那几笔补发出去：停手还没到就刷新，最后几个字不丢。 */
export function flushOnLeave(): void {
  for (const itemId of [...saves.keys()]) void run(itemId, true);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushOnLeave);

/** 测试之间清空（模块级的状态活得比一条测试长）。 */
export function forgetProposalEdits(): void {
  for (const save of saves.values()) if (save.timer) clearTimeout(save.timer);
  saves.clear();
  landing.clear();
  known.clear();
  notify();
}
