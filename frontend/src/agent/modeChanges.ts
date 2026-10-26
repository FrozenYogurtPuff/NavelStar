import type { ModeChange } from "../api/aiMode";

/**
 * 换档那一行（三个模式，作者 10-26：「换档那一刻在对话里留一行『从 A 换到 B』」；单子 order-fe-ai-modes 第 5 条）插在哪两轮之间。
 *
 * 两份并起来：库里读回来的那条对话自己带的 `modeChanges`（后端只带这条对话第一轮到最后一轮之间的），和本次会话里刚换的那几次（`session.modeChanges`，
 * 换了以后还没再说过话，库里那一份里没有它）。同一刻、同一对档的算一次（两份里都有时，比的是时刻本身，不是那串字）。
 *
 * 插的规矩同后端：落在第 i−1 轮和第 i 轮的 `createdAt` 之间的那几次，画在第 i 轮前面；第一轮之前、最后一轮之后的不画（最后一轮之后换的，等下一轮
 * 发出去了才有它的位置——那时它就落在两轮之间了）。哪一轮的时刻不知道（`null`）、认不出，那两轮之间什么都不插：不编一个位置。
 */

const instant = (at: string | null): number | null => {
  if (at === null) return null;
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : time;
};

/** 两份并起来、去重、按时刻排。 */
export function mergeModeChanges(...lists: readonly (readonly ModeChange[])[]): ModeChange[] {
  const seen = new Set<string>();
  const merged: { change: ModeChange; time: number }[] = [];
  for (const list of lists) {
    for (const change of list) {
      const time = instant(change.at);
      if (time === null) continue;
      const key = `${time}|${change.from}|${change.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ change, time });
    }
  }
  return merged.sort((a, b) => a.time - b.time).map((one) => one.change);
}

/** 第 i 轮（屏幕上的下标）前面插哪几行。键只会是 1 起；没有要插的就没有那个键。 */
export function modeChangesBeforeRounds(
  rounds: readonly { readonly createdAt: string | null }[],
  changes: readonly ModeChange[],
): ReadonlyMap<number, readonly ModeChange[]> {
  const placed = new Map<number, ModeChange[]>();
  for (const change of changes) {
    const time = instant(change.at);
    if (time === null) continue;
    for (let index = 1; index < rounds.length; index += 1) {
      const before = instant(rounds[index - 1].createdAt);
      const after = instant(rounds[index].createdAt);
      if (before === null || after === null) continue;
      if (time >= before && time < after) {
        placed.set(index, [...(placed.get(index) ?? []), change]);
        break;
      }
    }
  }
  return placed;
}
