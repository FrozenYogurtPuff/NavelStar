import type { ChangeItemView } from "../api/writes";
import type { Round } from "./rounds";

/**
 * 继续抽卡出来的几版（作者 10-28：「新版本与旧版本是并行的，而不是替代关系，改名叫版本1、版本2，取消新/旧的说法」；单子
 * order-fe-reroll-version-deck）。**哪几条是同一家的几个版本只认后端那两格**（be 514bda6：`versionRootId` 是这一家最早那一版的 id，
 * `versionNumber` 1 起），~~前端顺着 `derivedFromItemId` 两头连着自己认亲~~。
 *
 * 这一份只管纯的那几样：一家有哪几版、这一条是不是后来那几版、哪一轮出的哪一版、那一轮作者说了什么。卡组怎么画在 `VersionDeck.tsx`。
 */

/**
 * 这一条是哪一家的（那一家版本 1 的 id）。**版本 1 的根就是它自己**：后端那两格总是一致的（版本 1 ⇔ 根是自己），号是 1 而根指着别的那种对不上的
 * 形状（测试里「底稿 + 改几格」拼出来的那种）照它自己一家算，不跟着那个根认亲。
 */
export const rootOf = (item: Pick<ChangeItemView, "id" | "versionRootId" | "versionNumber">): string =>
  item.versionNumber > 1 ? item.versionRootId : item.id;

/** 同一家的几版，按第几版排（同一个号不会有两条；万一有，按 id 定个先后，免得每次重读换位置）。 */
export function familyOf(items: readonly ChangeItemView[], item: ChangeItemView): ChangeItemView[] {
  const root = rootOf(item);
  return items
    .filter((one) => rootOf(one) === root)
    .sort((a, b) => a.versionNumber - b.versionNumber || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 后来那几版（版本 2 起）。 */
export const isLaterVersion = (item: Pick<ChangeItemView, "versionNumber">): boolean => item.versionNumber > 1;

/** 同一家几版里当宿主画整张卡组的那一版：最新一版（作者 2026-11-29 定，不再倒吸回版本 1）。 */
export const hostOf = (family: readonly ChangeItemView[]): ChangeItemView | undefined =>
  family.length === 0 ? undefined : family[family.length - 1];

/**
 * 旧书里存着的理由「重新抽卡后自动拒绝」（10-15 那时候继续抽卡会自动拒掉前一版）是存下的字，不改库；卡上画这一句时照现在的叫法说（作者 10-28：
 * 「重新抽卡-> 继续抽卡」）。别的理由原样。
 */
export function outcomeNoteShown(note: string): string {
  return note === "重新抽卡后自动拒绝" ? "继续抽卡后自动拒绝" : note;
}

/** 批量继续抽卡发出去那一句前面带的「（批量继续抽卡 i/n）」（~~批量重新抽卡~~，旧书里那样写）：「你说」那一行不带它。 */
const BATCH_PREFIX = /^（批量(?:继续|重新)抽卡 \d+\/\d+）/;

/** 作者在那一轮说的那一句（继续抽卡那个框里写的；没写就是替作者说的那一句），去掉批量那一截、收成一行。 */
export function saidOf(question: string): string {
  return question.replace(BATCH_PREFIX, "").replace(/\s+/g, " ").trim();
}

/** 每一版各是哪一轮出的：那一轮是第几轮、作者说了什么、AI 说了什么（卡组画在最新一版所在轮，翻回包括版本 1 在内的更早版本时都要展示对应轮的上下文）。 */
export type VersionVoice = { readonly ordinal: number; readonly said: string; readonly reply: string; readonly running: boolean };

/** 从这条对话的几轮里认出所有提议版本（含版本 1）各是哪一轮出的（`ToolTrace.proposedItem` 是提议那一刻的快照，第几版那两格在里面）。 */
export function versionVoices(rounds: readonly Round[]): ReadonlyMap<string, VersionVoice> {
  const voices = new Map<string, VersionVoice>();
  rounds.forEach((round, index) => {
    for (const tool of round.tools) {
      const made = tool.proposedItem;
      if (made === null) continue;
      voices.set(made.id, { ordinal: index + 1, said: saidOf(round.question), reply: round.answer.trim(), running: round.running });
    }
  });
  return voices;
}

/**
 * 这条对话所有轮次里，每个版本家族此刻当宿主画卡组的那一版 id（即各家族在场版本中 `versionNumber` 最大、同号按 id 排最后的最新一版）。
 * 与 `familyOf(items, one)` 取 `family[family.length - 1]` 严格一致；删掉最新一版所在轮后，剩余最新一版自动成为新宿主。
 */
export function latestHostIds(rounds: readonly Round[]): ReadonlySet<string> {
  const byRoot = new Map<string, ChangeItemView>();
  for (const round of rounds) {
    for (const tool of round.tools) {
      const made = tool.proposedItem;
      if (made === null) continue;
      const root = rootOf(made);
      const prev = byRoot.get(root);
      if (
        prev === undefined ||
        made.versionNumber > prev.versionNumber ||
        (made.versionNumber === prev.versionNumber && made.id > prev.id)
      ) {
        byRoot.set(root, made);
      }
    }
  }
  return new Set([...byRoot.values()].map((one) => one.id));
}

/**
 * 继续抽卡那一轮能不能在对话里折成一行（作者 2026-11-29 新规：卡组画在最新一版所在轮）：
 * 这一轮不在跑、出了至少一条提议，且**每一条都是 `isLaterVersion` 且都不是其家族此刻的最新宿主（即已有更新版本宿主在后面轮次）**时才折成一行。
 * 含任意一家当前最新宿主的轮次绝不折叠（2 版场景的第 2 轮、3 版场景的第 3 轮都展开当宿主）。交回这一轮出的那几版。
 */
export function foldedVersions(round: Round, hostIds: ReadonlySet<string>): readonly ChangeItemView[] | null {
  if (round.running) return null;
  const made = round.tools.flatMap((tool) => (tool.proposedItem === null ? [] : [tool.proposedItem]));
  if (made.length === 0 || !made.every((one) => isLaterVersion(one) && !hostIds.has(one.id))) return null;
  return made;
}
