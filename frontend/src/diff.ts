export type DiffPart = { text: string; kind: "same" | "added" | "removed" };

/**
 * A character-level diff, so an author can see what actually changed between
 * two versions of a card rather than reading both and comparing in their head.
 *
 * Characters rather than words because the text is Chinese: there are no
 * spaces to split on, and a whole-sentence diff would mark every revised
 * sentence as wholly new, which is the same as showing no diff at all.
 *
 * Plain LCS over a dynamic-programming table. Descriptions are a paragraph or
 * two, so the quadratic table is small; anything longer is capped rather than
 * left to grind, since a diff nobody can read is not worth a stall.
 */
const TOO_LONG = 4000;

export function diffChars(before: string, after: string): DiffPart[] {
  if (before === after) {
    return before ? [{ text: before, kind: "same" }] : [];
  }
  if (before.length * after.length > TOO_LONG * TOO_LONG) {
    return [
      { text: before, kind: "removed" },
      { text: after, kind: "added" },
    ];
  }

  const a = [...before];
  const b = [...after];
  // table[i][j] = length of the longest common run of a[i:] and b[j:]
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const parts: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    const last = parts[parts.length - 1];
    // Runs are merged as they are produced: a diff of single characters is
    // unreadable, and merging afterwards would mean walking the list twice.
    if (last && last.kind === kind) last.text += text;
    else parts.push({ text, kind });
  };

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(a[i], "same");
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      push(a[i], "removed");
      i += 1;
    } else {
      push(b[j], "added");
      j += 1;
    }
  }
  while (i < a.length) push(a[i++], "removed");
  while (j < b.length) push(b[j++], "added");

  return parts;
}

/**
 * 一段 diff 在屏幕上的长相。**这是全仓唯一一处写着这两串颜色的地方。**
 *
 * 「加了什么、删了什么」在同一个应用里只该有一种长相：作者在版本对照里学会的那
 * 两种底色，到了变更清单里必须还是那两种，否则他得在两处各学一遍，而且没有任何
 * 东西会提醒改色的人还有另一处。这件事以前是靠三份手抄维持的
 * （`VersionDiff.tsx` 一份、`ChangeListPanel.tsx` 一份、测试里又一份），只改其中
 * 一份全量测试一条都不红。
 *
 * 放在 `diff.ts` 而不是 `ui.tsx`：`kind` 这个联合就定义在上面几行。哪天多出第四
 * 种 kind，这个 `switch` 会当场逼着人回答「它长什么样」，而不是让它悄悄落成
 * `same` 的空串。
 *
 * 只管**一小段**自己的长相，不管外面那个 `<p>`：版本对照是 16px/leading-8 的正
 * 文，清单那边是 15px/leading-7 的一小块，字号本来就该各是各的。
 */
export function markClass(kind: DiffPart["kind"], faint = false): string {
  /*
    `faint`：**已经应用了**的那一处（作者 2026-09-23：「显示背景更淡的 diff，表示已被应用」）。
    同一种红绿、底色压到三成左右，字也淡一档——和影子那一族的浅（`liveShadowUi` 的
    `FAINT_TONE`，`/30`、`/40`）同一个浅法，两处看着是一回事。
  */
  switch (kind) {
    case "added":
      return faint
        ? "rounded bg-[#dff0e2]/40 text-[#2f6b41]/70"
        : "rounded bg-[#dff0e2] text-[#2f6b41]";
    case "removed":
      return faint
        ? "rounded bg-[#f6e0e0]/40 text-[#9c4c4c]/60 line-through"
        : "rounded bg-[#f6e0e0] text-[#9c4c4c] line-through";
    case "same":
      return "";
  }
}

// ---------------------------------------------------------------------------
// 逐字还是上下对照
// ---------------------------------------------------------------------------

/**
 * 改动卡上原文和改后怎么摆：逐字交错，还是上下对照。
 *
 * 作者 2026-09-14：「如果 diff 混乱到一定程度，字数交错太多，看不明白，就改回到上下比对显示：原文、
 * 修改后。」他给的反例是「~~北衙与南~~两衙~~心照~~之间谁都不~~宣~~提的~~界限~~那条线」——删掉的字和
 * 新字一个挨一个地挤在一起，读的人得在脑子里把两句话拆开再拼回去。
 *
 * 判据是一个纯函数，吃 `diffChars(原文, 改后)` 的结果，吐「逐字」或「对照」。它先在协作侧栏原型 D 上调好
 * （作者在原型上看过），协作栏换成 D 的那一单把它搬到这里。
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
 * 被推翻的第一版：「改动处 ≥ 2 才看判据二」。它挡住了原型样例里三段大段续写（因「新增的字比原文多」被翻成
 * 对照），却也把整句换掉——一处改动、跟原句一个字都对不上——挡在了逐字：一长串删除线紧挨一长串新字，读的人
 * 得自己找旧句在哪结束、新句从哪开始。该挡的是「只有一种颜色」，不是「只有一处」。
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

const codePoints = (text: string) => [...text].length;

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
    const size = codePoints(part.text);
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

// ---------------------------------------------------------------------------
// 长改动
// ---------------------------------------------------------------------------

/**
 * 长改动怎么显示（作者 2026-09-14 批准）。
 *
 * 作者问：「改正文如果修改了 500 多字呢，怎么显示？」原来的卡不折叠，500 多字的重写在 316px 里原文、
 * 修改后各排 30 行上下，一张卡将近两屏。
 *
 * 一张改动卡要么是**长改动**（`isLongChange`：改动超过 `LONG_CHANGED_CHARS` 字，或排出来超过
 * `LONG_LINES` 行），要么不是：
 *
 * - **不是**：整张原样显示，什么都不加。
 * - **是**：限高——原文、修改后（逐字模式就是那一段）各露前 `CLAMP_SHOW_LINES` 行、末尾渐隐；顶上一行
 *   字数摘要（`longChangeSummary`）；主按钮「在正文里看」和「展开全文」；逐字模式里没改的长段收成
 *   「…未改 N 字…」（`foldUnchanged`），点一下原地展开。
 *
 * ~~第一版分三档：超过 10 行只限高，超过 12 行才给「在正文里看」。~~ CONTROL 2026-09-14：「约 10 行」「约
 * 12 行」是写岔了，本意是一条线。中间那一档去掉，只留 12 行和 200 字两个界线。
 *
 * 「排出来几行」要在屏幕上量（同一段在不同宽度下行数不同），由改动卡量好了传进来；这里只管判。
 * 字数按码点数，和 `diffChars` 拆字的口径一样。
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

/** 句读：卡片两行窗口从它后面起（`alignPeekLead`）。 */
const PEEK_BREAKS = new Set(["。", "！", "？", "；", "\n"]);
/** 句读后面紧跟的收尾引号算在前一句里（「……。」之后才是下一句）。 */
const PEEK_CLOSERS = new Set(["」", "』", "”", "’", "）"]);
/** 窗口不从这几个字起：「…，可三年前」读着像少了半句（没有句读可对时，起点跳过它们）。 */
const PEEK_SOFT = new Set(["，", "、", "：", ",", " "]);

/**
 * 卡片两行预览：开头那段没改的超过这么多字才收成「…」（fe-peek）。~~同 `foldUnchanged` 的口子（留 12、藏得下 20，即 32 字）~~——
 * 那是摊开之后的口子；收着的卡只有两行，侧栏拖到最窄时一行约 14 个字，开头没改的 29 个字就把改动挤到了第三行（真浏览器截图里
 * 看到的）。开头不超过 20 个字，改动从第 21 个字以内起，最窄时也落在第二行里。
 */
export const PEEK_FOLD_AFTER = 20;

/**
 * 卡片两行预览只折开头那一段没改的（fe-peek）：超过 `PEEK_FOLD_AFTER` 个字就收成「…」，靠改动那一边留 `FOLD_CONTEXT` 个字
 * （起点再由 `alignPeekLead` 对到句首）。其余各段原样——「逐字」那一支再交给 `foldUnchanged` 折中间几截，「上下对照」那一支只摆改完
 * 之后那一段、中间几截照摆（折成「…」就把那一段切碎了）。
 */
export function foldPeekLead(parts: readonly DiffPart[]): DiffPiece[] {
  const [first, ...rest] = parts;
  if (first === undefined || first.kind !== "same" || rest.length === 0) return [...parts];
  const chars = [...first.text];
  if (chars.length <= PEEK_FOLD_AFTER) return [...parts];
  const hidden = chars.length - FOLD_CONTEXT;
  return [
    { kind: "folded", text: chars.slice(0, hidden).join(""), chars: hidden },
    { kind: "same", text: chars.slice(hidden).join("") },
    ...rest,
  ];
}

/**
 * 卡片两行预览的窗口起点（B 方案，fe-peek，给作者看的样品）：开头收成「…」之后留下的那几个字里有句读，就从最后一个句读后面起——
 * 窗口从改动所在的那一句开头起，~~从句子中间某个字起~~（「…夜司的规矩他都背熟了。他没声张」→「…他没声张」）。
 *
 * 为什么是「那一句」不是「那一行」：卡上的行是排出来的（侧栏宽窄不同，一行十几到二十几个字），在这里量不到；句读在字里，量得到。
 * 留下的那几个字最多 `FOLD_CONTEXT` 个，所以改动一定落在两行里；没有句读就照留那几个字（改动前是一整句长句，从句中起总比看不见强）。
 * 开头没折（改动本来就在前两行里）原样不动。
 */
export function alignPeekLead(pieces: readonly DiffPiece[]): DiffPiece[] {
  const [head, kept, ...rest] = pieces;
  if (head?.kind !== "folded" || kept === undefined || kept.kind !== "same") return [...pieces];
  const chars = [...kept.text];
  let start = 0;
  chars.forEach((char, index) => {
    if (PEEK_BREAKS.has(char)) start = index + 1;
  });
  while (start < chars.length && PEEK_CLOSERS.has(chars[start] ?? "")) start += 1;
  while (start < chars.length && PEEK_SOFT.has(chars[start] ?? "")) start += 1;
  if (start === 0) return [...pieces];
  const moved = chars.slice(0, start).join("");
  const stays = chars.slice(start).join("");
  return [
    { kind: "folded", text: head.text + moved, chars: head.chars + start },
    ...(stays === "" ? [] : [{ kind: "same" as const, text: stays }]),
    ...rest,
  ];
}

/**
 * 长改动的卡顶上那一行：「改动 523 字 · 原文 480 字 → 修改后 610 字」；新建的没有原文，只说新增多少。
 *
 * 不叫 `changeSummary`：变更清单那一格里已经有一个（`agent/ChangeListPanel.tsx`，那一句是「删 N 字 · 增
 * M 字」），两个同名的函数说的是两件事。
 */
export function longChangeSummary(before: string | null, after: string, changed: number): string {
  if (before === null) return `新增 ${codePoints(after)} 字`;
  return `改动 ${changed} 字 · 原文 ${codePoints(before)} 字 → 修改后 ${codePoints(after)} 字`;
}
