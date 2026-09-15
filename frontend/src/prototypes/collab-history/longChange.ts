import type { DiffPart } from "../../diff";

/**
 * 长改动怎么显示（BRIEF「D · 长改动怎么显示」，作者 2026-09-14 批准）。
 *
 * 作者问：「改正文如果修改了 500 多字呢，怎么显示？」原来的卡不折叠，500 多字的重写在 316px 里原文、
 * 修改后各排 30 行上下，一张卡将近两屏。
 *
 * 一张改动卡要么是**长改动**（`isLongChange`：改动超过 `LONG_CHANGED_CHARS` 字，或排出来超过
 * `LONG_LINES` 行），要么不是：
 *
 * - **不是**：整张原样显示，什么都不加。
 * - **是**：限高——原文、修改后（逐字模式就是那一段）各露前 `CLAMP_SHOW_LINES` 行、末尾渐隐；顶上一行
 *   字数摘要（`changeSummary`）；主按钮「在正文里看」（长文到正文区全宽对照着看完，再回来采纳 / 拒绝）
 *   和「展开全文」；逐字模式里没改的长段收成「…未改 N 字…」（`foldUnchanged`），点一下原地展开。
 *
 * ~~第一版分三档：超过 10 行只限高，超过 12 行才给「在正文里看」。~~ CONTROL 2026-09-14：BRIEF 里
 * 「约 10 行」「约 12 行」是写岔了，本意是一条线。中间那一档去掉，只留 12 行和 200 字两个界线。
 *
 * 「排出来几行」要在屏幕上量（同一段在 316px 和 420px 下行数不同），由改动卡量好了传进来；这里只管判。
 * 字数按码点数（`[...text].length`），和 `diffChars` 拆字的口径一样。
 */

/** 长改动：改动的字数（删 + 增）超过这么多。 */
export const LONG_CHANGED_CHARS = 200;

/** 长改动：卡里的正文全部摊开排出来超过这么多行。 */
export const LONG_LINES = 12;

/** 长改动收起来时，每一段（原文、修改后；逐字模式就是那一段）露几行。 */
export const CLAMP_SHOW_LINES = 4;

/** 逐字模式里，每处改动前后各留几个没改的字当上下文。 */
export const FOLD_CONTEXT = 12;

/** 没改的一段，留完上下文之后还藏得下这么多字，才收起来——只省几个字的「…未改 5 字…」比原文还碍眼。 */
export const FOLD_MIN_HIDDEN = 20;

export function isLongChange({ changed, lines }: { changed: number; lines: number }): boolean {
  return changed > LONG_CHANGED_CHARS || lines > LONG_LINES;
}

/** 收起来的一段没改的字：`text` 是藏起来的原字，点开就原样放回去。 */
export type FoldedPart = { readonly kind: "folded"; readonly text: string; readonly chars: number };
export type DiffPiece = DiffPart | FoldedPart;

const length = (text: string) => [...text].length;

/**
 * 逐字模式只留改动附近：没改的一段，靠着改动的那一边留 `FOLD_CONTEXT` 个字，其余收成一块。夹在两处改动
 * 中间的两边都留；开头那段只留末尾（它后面才是改动），结尾那段只留开头。一处都没改的，原样。
 *
 * 收起来的原字都在 `FoldedPart.text` 里，拼回去和原来一字不差。
 */
export function foldUnchanged(parts: readonly DiffPart[]): DiffPiece[] {
  if (parts.every((part) => part.kind === "same")) return [...parts];
  const pieces: DiffPiece[] = [];
  parts.forEach((part, index) => {
    if (part.kind !== "same") {
      pieces.push(part);
      return;
    }
    const chars = [...part.text];
    const keepHead = index === 0 ? 0 : FOLD_CONTEXT;
    const keepTail = index === parts.length - 1 ? 0 : FOLD_CONTEXT;
    const hidden = chars.length - keepHead - keepTail;
    if (hidden < FOLD_MIN_HIDDEN) {
      pieces.push(part);
      return;
    }
    if (keepHead > 0) pieces.push({ kind: "same", text: chars.slice(0, keepHead).join("") });
    pieces.push({ kind: "folded", text: chars.slice(keepHead, chars.length - keepTail).join(""), chars: hidden });
    if (keepTail > 0) pieces.push({ kind: "same", text: chars.slice(chars.length - keepTail).join("") });
  });
  return pieces;
}

/** 长改动的卡顶上那一行：「改动 523 字 · 原文 480 字 → 修改后 610 字」；新建的没有原文，只说新增多少。 */
export function changeSummary(before: string | null, after: string, changed: number): string {
  if (before === null) return `新增 ${length(after)} 字`;
  return `改动 ${changed} 字 · 原文 ${length(before)} 字 → 修改后 ${length(after)} 字`;
}
