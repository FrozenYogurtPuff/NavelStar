import type { DiffPart } from "../../diff";

/**
 * 改动卡上原文和改后怎么摆：逐字交错，还是上下对照（BRIEF「D · 改动卡太碎就改成上下对照」）。
 *
 * 作者 2026-09-14：「如果 diff 混乱到一定程度，字数交错太多，看不明白，就改回到上下比对显示：原文、
 * 修改后。」他给的反例是「~~北衙与南~~两衙~~心照~~之间谁都不~~宣~~提的~~界限~~那条线」——删掉的字和
 * 新字一个挨一个地挤在一起，读的人得在脑子里把两句话拆开再拼回去。
 *
 * 判据是一个纯函数，吃 `diffChars(原文, 改后)` 的结果，吐「逐字」或「对照」。放在原型的共享层；将来
 * 做进正式界面时挪进 `frontend/src/diff.ts`（这一次不动它）。
 *
 * - **改动处**：连续的非「same」片段算一处（相邻的删 + 增是同一处）。
 * - **夹缝**：第一处和最后一处改动之间，那些保留下来的「same」片段（两头的不算：它们不夹着什么）。
 *
 * 纯追加、纯删除（整个 diff 只有增、或只有删）一律逐字（CONTROL 2026-09-14 定、同日修正）。交错是删和增
 * 挤在一起才有的：只有一种颜色时，逐字显示就是「改后的句子 + 几块绿」或「原句 + 几块红」，照着读下去就是
 * 一句话。其余的满足任一条就改成上下对照，否则保持逐字：
 *
 * 1. 改动处 ≥ `STACK_MIN_HUNKS`，且夹缝平均不到 `STACK_MAX_AVG_GAP` 个字；
 * 2. 改动的字数（删 + 增）超过原文与改后总字数的 `STACK_CHANGED_RATIO`——一处改动里既有删又有增的（整句
 *    换掉）也照样按这一条判；
 * 3. 改动处 ≥ `STACK_HUNKS_ALWAYS`。
 *
 * 被推翻的第一版：「改动处 ≥ 2 才看判据二」。它挡住了 fixture 里三段大段续写（`chapter:c1` 那一条、长
 * 脉络第 1、11 轮，因「新增的字比原文多」被翻成对照），却也把整句换掉——一处改动、跟原句一个字都对不上
 * ——挡在了逐字：一长串删除线紧挨一长串新字，读的人得自己找旧句在哪结束、新句从哪开始。该挡的是「只有
 * 一种颜色」，不是「只有一处」。
 *
 * 字数按码点数（`[...text].length`），和 `diffChars` 拆字的口径一样。
 */
export type DiffLayout = "inline" | "stacked";

/**
 * 判据一：至少这么多处改动。两处改动交错，读的人还能一眼对上；三处起，眼睛得在删和增之间来回跳。
 * 作者那个反例是 4 处。
 */
export const STACK_MIN_HUNKS = 3;

/**
 * 判据一：夹缝平均不到这么多字。夹缝就是两处改动之间留下来的原字，它是读的人拼句子时的「锚」；
 * 锚短到三个字以内（反例里是「衙」「谁都不」「的」，平均 1.7），就锚不住了。四个字以上的夹缝已经是
 * 一个能自己读的词组，交错着也看得懂。
 */
export const STACK_MAX_AVG_GAP = 4;

/**
 * 判据二：改动的字数超过总字数的这个比例。过半就是「改掉的比留下的多」，逐字显示里删除线和新字占了
 * 大半，保留下来的那点字撑不起一句话。
 */
export const STACK_CHANGED_RATIO = 0.5;

/**
 * 判据三：改动处到这么多，不管夹缝多宽都对照。六处改动的逐字显示，就算每处都隔得开，也已经是满屏
 * 的红绿斑点，读的人找不到哪句是哪句。
 */
export const STACK_HUNKS_ALWAYS = 6;

/** `diffChars` 结果的形状：判据要的几个数。单独导出，测试用它说明「只有哪一条成立」。 */
export type DiffShape = {
  /** 改动处的个数。 */
  readonly hunks: number;
  /** 夹缝各自的字数，按先后。 */
  readonly gaps: readonly number[];
  /** 删掉的字数。 */
  readonly removed: number;
  /** 新增的字数。 */
  readonly added: number;
  /** 改动的字数：删 + 增。 */
  readonly changed: number;
  /** 原文与改后的总字数：保留的字两边各算一次，再加上改动的。 */
  readonly total: number;
};

const length = (text: string) => [...text].length;

export function diffShape(parts: readonly DiffPart[]): DiffShape {
  let hunks = 0;
  let removed = 0;
  let added = 0;
  let same = 0;
  let inHunk = false;
  /** 上一处改动之后攒下的保留字数；再遇到一处改动才算夹缝，走到头就扔掉。 */
  let pendingGap: number | null = null;
  const gaps: number[] = [];
  for (const part of parts) {
    const size = length(part.text);
    if (part.kind === "same") {
      same += size;
      if (inHunk) {
        pendingGap = size;
        inHunk = false;
      } else if (pendingGap !== null) {
        pendingGap += size;
      }
      continue;
    }
    if (part.kind === "removed") removed += size;
    else added += size;
    if (!inHunk) {
      if (pendingGap !== null) {
        gaps.push(pendingGap);
        pendingGap = null;
      }
      hunks += 1;
      inHunk = true;
    }
  }
  const changed = removed + added;
  return { hunks, gaps, removed, added, changed, total: 2 * same + changed };
}

export function diffLayout(parts: readonly DiffPart[]): DiffLayout {
  const { hunks, gaps, removed, added, changed, total } = diffShape(parts);
  // 纯追加、纯删除，以及一处都没改的：只有一种颜色（或没有颜色），一律逐字。
  if (removed === 0 || added === 0) return "inline";
  const averageGap =
    gaps.length === 0 ? Number.POSITIVE_INFINITY : gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (hunks >= STACK_MIN_HUNKS && averageGap < STACK_MAX_AVG_GAP) return "stacked";
  if (changed > total * STACK_CHANGED_RATIO) return "stacked";
  if (hunks >= STACK_HUNKS_ALWAYS) return "stacked";
  return "inline";
}
