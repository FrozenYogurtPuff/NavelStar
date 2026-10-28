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

/** 后来那几版各是哪一轮出的：那一轮是第几轮、作者说了什么、AI 说了什么（版本 1 那一轮的话已经在气泡里，不收）。 */
export type VersionVoice = { readonly ordinal: number; readonly said: string; readonly reply: string; readonly running: boolean };

/** 从这条对话的几轮里认出后来那几版是哪一轮出的（`ToolTrace.proposedItem` 是提议那一刻的快照，第几版那两格在里面）。 */
export function versionVoices(rounds: readonly Round[]): ReadonlyMap<string, VersionVoice> {
  const voices = new Map<string, VersionVoice>();
  rounds.forEach((round, index) => {
    for (const tool of round.tools) {
      const made = tool.proposedItem;
      if (made === null || !isLaterVersion(made)) continue;
      voices.set(made.id, { ordinal: index + 1, said: saidOf(round.question), reply: round.answer.trim(), running: round.running });
    }
  });
  return voices;
}

/**
 * 继续抽卡那一轮能不能在对话里折成一行（单子第 5 条）：这一轮提的每一条都是某一家后来的那几版（至少一条）。还提了别的改动的那一轮照旧整轮画，
 * 只有那几版的卡换成一行「版本 N 已经收进第 M 轮那张卡」（`VersionStub`）。在跑的那一轮不折（还不知道会出什么）。交回这一轮出的那几版。
 */
export function foldedVersions(round: Round): readonly ChangeItemView[] | null {
  if (round.running) return null;
  const made = round.tools.flatMap((tool) => (tool.proposedItem === null ? [] : [tool.proposedItem]));
  if (made.length === 0 || !made.every(isLaterVersion)) return null;
  return made;
}
