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

    每一串都带上它是哪一侧（`DIFF_SIDE`）：live 胶囊条上那颗「显示新版 + / 显示旧版 −」靠它藏掉另一侧、把这一侧的底色压淡（`diffView.css`）。
    悬停「撤销这一处」时指着的那一处深一档（作者 10-17），那两色也在 `diffView.css`（末尾那一节），同样按这两个记号认。
  */
  return kind === "same" ? "" : `${DIFF_SIDE[kind]} ${diffTint(kind, faint)}`;
}

/**
 * 同 `markClass` 的那两种颜色，**不带是哪一侧**：两版里都在、只是被动过的那一样（正文里节拍标签原地改了终点 / 次序，那一枚淡绿）用它——换看法时
 * 它不该被藏掉。别的一律用 `markClass`。
 */
export function diffTint(kind: DiffPart["kind"], faint = false): string {
  switch (kind) {
    case "added":
      return faint ? "rounded bg-(color:--c-dff0e2)/40 text-(color:--c-2f6b41)/70" : "rounded bg-(color:--c-dff0e2) text-(color:--c-2f6b41)";
    case "removed":
      return faint
        ? "rounded bg-(color:--c-f6e0e0)/40 text-(color:--c-9c4c4c)/60 line-through"
        : "rounded bg-(color:--c-f6e0e0) text-(color:--c-9c4c4c) line-through";
    case "same":
      return "";
  }
}

// ---------------------------------------------------------------------------
// 三种看法：显示对照 / 显示新版 + / 显示旧版 −
// ---------------------------------------------------------------------------

/**
 * diff 怎么看（作者 10-15 第 3 条：「所有 diff 界面，在 livemode 胶囊上都支持选择『显示新版+/显示旧版-/显示对照』，默认显示对照。选择显示新版时
 * 去掉所有红项，选择显示旧版时去掉所有绿项；本身增删的背景颜色保留但是变淡」）。
 *
 * - `compare` 显示对照：照旧红绿都画。
 * - `new` 显示新版：红的（删掉的、挪走前的原位、只属于旧版的那几样）都不画；绿的照旧画在原位，底色变淡。
 * - `old` 显示旧版：绿的（新加的、挪去的新位置、只属于新版的那几样）都不画；红的照旧画在原位，底色变淡、删除线去掉——读的就是旧版原文。
 *
 * **一个开关管全部**：开关在胶囊条上（`variants/DiffViewPicker.tsx`），存在界面偏好里（`appearance.ts` 的 `diffView`，同左栏宽）。只在 live 里
 * 生效：会话在 live 里时往 `<html>` 上挂 `data-diff-view`，藏哪一侧、压淡哪一侧全写在 `diffView.css` 一处，按下面这几个记号认。
 * **画红绿的每一处只管挂对记号**，不各自读这个开关——挂错 / 漏挂的那一处照旧画对照（报告里那张清单就是逐处核这一件）。
 */
export type DiffView = "compare" | "new" | "old";

/** 三档的字照作者的写（`label`）；胶囊条上那颗只摆一个记号（`glyph`），一眼看出是哪一档，点开才是三行字。 */
export const DIFF_VIEWS: readonly { id: DiffView; label: string; glyph: string }[] = [
  { id: "compare", label: "显示对照", glyph: "±" },
  { id: "new", label: "显示新版 +", glyph: "+" },
  { id: "old", label: "显示旧版 −", glyph: "−" },
];

/**
 * 一处改动是哪一侧。挂成类名（`markClass` 自己就带着头两个），`diffView.css` 按它藏 / 压淡：
 *
 * - `added`：新版那一侧、**带绿底**的（逐字的新字、绿影那一行、新添的那一块）。显示旧版不画；显示新版底色变淡。
 * - `removed`：旧版那一侧、**带红底**的（逐字的删字、罩红的那一行、连带删掉的那几行）。显示新版不画；显示旧版底色变淡、删除线去掉。
 * - `after`：新版那一侧、**不带红绿底**的（「旧值 → 新值」里的新值、「删除」两个字、新添的那一整块详情 / 卡的外框）。显示旧版不画。
 * - `before`：旧版那一侧、**不带红绿底**的（灰着划掉的旧值、挪走前留在原位压淡的那一行）。显示新版不画；显示旧版删除线去掉。
 * - `pair`：只在对照里才说得通的（「→」、原文与改后两块之间那道间距）。显示新版、显示旧版都不画。
 *
 * 底色只认 `added` / `removed` 两个：外框、整块详情不是绿底的，挂 `after` / `before`，压淡那一条碰不到它们。
 */
export const DIFF_SIDE = {
  added: "diff-added",
  removed: "diff-removed",
  after: "diff-after",
  before: "diff-before",
  pair: "diff-pair",
} as const;

/** 这一档下不画的那几个记号（选择器），`diffView.css` 和落点那一层（`landing.ts`：别落到藏起来的那一块上）共用这一份说法。 */
export function diffHiddenSelector(view: DiffView): string | null {
  switch (view) {
    case "compare":
      return null;
    case "new":
      return `.${DIFF_SIDE.removed}, .${DIFF_SIDE.before}, .${DIFF_SIDE.pair}`;
    case "old":
      return `.${DIFF_SIDE.added}, .${DIFF_SIDE.after}, .${DIFF_SIDE.pair}`;
  }
}

/** `<html>` 上那一格（`data-diff-view`）此刻是哪一档；没挂（不在 live 里、或者就是对照）是 `compare`。 */
export function diffViewOnPage(): DiffView {
  if (typeof document === "undefined") return "compare";
  const value = document.documentElement.dataset.diffView;
  return value === "new" || value === "old" ? value : "compare";
}

/** 这个元素在此刻这一档下是不是被藏着（它自己或外面哪一层挂着这一档不画的记号）。 */
export function diffHidden(element: Element): boolean {
  const selector = diffHiddenSelector(diffViewOnPage());
  return selector !== null && element.closest(selector) !== null;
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
// 按段：先对齐段、再逐字；一段一段判逐字还是上下对照
// ---------------------------------------------------------------------------

/**
 * live 预览里长字段（正文、章纲 / 卷纲、摘要、参考资料与设定卡的正文）的逐字 diff：**先按段对齐，再在对上的段里逐字比**。
 * 骨架同后端 `backend/text_diff.py` 的 `diff_text`（历史版本那份逐字对照）：按段切、先找一个字没动的段、只在对不上的那几段里逐字
 * 比，「看得出是同一段改过的」用的是同一个判法（`sameParagraph`）。
 *
 * 1. 按换行切成段，每一段带着它后面那个换行（接回去一字不差）；头尾一个字没动的段先剥掉。
 * 2. 中间那几段按段做一次 LCS：一个字没动的段对上，对不上的连成一块。
 * 3. 一块里一边是空的：整段加上 / 整段删掉。两边段数一样、一对一对都看得出是同一段改过的（`sameParagraph`）：一段对一段逐字比。
 *    否则整块连起来逐字比——拆一段、并一段，连起来比才是一个加上 / 删掉的换行。
 *
 * ~~第 3 步再按「看得出是同一段改过的」对一次齐，段数不一样也一段对一段~~（试过，没留）：拆一段时改后的后半段和原文那一段头尾
 * 一样、算「同一段」，前半段就成了整段新加、原文里同样的字整段删掉——一处换行画成了两大块红绿。代价是「插一段新段、紧挨着的那一段
 * 又改了一处」那种：整块逐字比，新段和那一段可能被常用字搅在一起，按段判时并成一截。
 *
 * 为什么不直接整篇 `diffChars`：它是整篇一张 LCS 表，两边乘积过 4000² 就整篇放弃，给的是「整篇删了、整篇加了」。作者那本书一章
 * 中位数将近六千字（2026-10-06 只读量的：377 章里 371 章超过 4000 字），改一个字，正文预览就是整章红删、整章绿增。先按段对齐，
 * 逐字只在改过的那几段里比，表小到可以忽略。
 *
 * 一段话（没有换行）的字段和 `diffChars` 给的一模一样：只有一段，整段逐字比。
 */
export function diffText(before: string, after: string): DiffPart[] {
  if (before === after) return before ? [{ text: before, kind: "same" }] : [];
  const a = splitParagraphs(before);
  const b = splitParagraphs(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
    tail += 1;
  }

  const parts: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    if (text === "") return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ text, kind });
  };
  push(a.slice(0, head).join(""), "same");
  for (const run of alignParagraphs(a.slice(head, a.length - tail), b.slice(head, b.length - tail))) {
    if (run.paired) push(run.removed[0], "same");
    else for (const part of diffChangedParagraphs(run.removed, run.added)) push(part.text, part.kind);
  }
  push(a.slice(a.length - tail).join(""), "same");
  return parts;
}

/** 按换行切开，每一段带着它后面那个换行；最后一段没有换行。空串一段都没有。 */
function splitParagraphs(text: string): string[] {
  if (text === "") return [];
  return text.split(/(?<=\n)/);
}

/** 段这一级的 LCS 表格超过这么多格就不对了，整块交给逐字比（`diffChars` 自己还有一道上限）。约两千段对两千段。 */
const PARAGRAPHS_TOO_MANY = 2000 * 2000;

/** 段对齐出来的一截：一个字没动的一段（`paired`，两边各是那一段），或者对不上的连成一块（两边各几段，可以一边是空的）。 */
type ParagraphRun = { readonly paired: boolean; readonly removed: readonly string[]; readonly added: readonly string[] };

/** 两串段做 LCS（一个字没动才算对上），对上的一段一截，夹在中间对不上的连成一截。表格太大就整块一截、不对。 */
function alignParagraphs(a: readonly string[], b: readonly string[]): ParagraphRun[] {
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0 || b.length === 0 || a.length * b.length > PARAGRAPHS_TOO_MANY) {
    return [{ paired: false, removed: a, added: b }];
  }
  const width = b.length + 1;
  // table[i * width + j] = a[i:] 与 b[j:] 最多对上几段
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const at = i * width + j;
      table[at] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[at + 1]);
    }
  }
  const runs: ParagraphRun[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    if (removed.length > 0 || added.length > 0) runs.push({ paired: false, removed, added });
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const at = i * width + j;
    if (a[i] === b[j]) {
      flush();
      runs.push({ paired: true, removed: [a[i]], added: [b[j]] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[at + 1]) {
      removed.push(a[i]);
      i += 1;
    } else {
      added.push(b[j]);
      j += 1;
    }
  }
  removed.push(...a.slice(i));
  added.push(...b.slice(j));
  flush();
  return runs;
}

/** 对不上的那一块（`diffText` 第 3 步）。规矩同后端 `_diff_changed_lines`。 */
function diffChangedParagraphs(removed: readonly string[], added: readonly string[]): DiffPart[] {
  if (added.length === 0) return [{ text: removed.join(""), kind: "removed" }];
  if (removed.length === 0) return [{ text: added.join(""), kind: "added" }];
  if (removed.length === added.length && removed.length > 1 && removed.every((one, at) => sameParagraph(one, added[at]))) {
    return removed.flatMap((one, at) => diffBracketed(one, added[at]));
  }
  return diffBracketed(removed.join(""), added.join(""));
}

/**
 * 一眼看得出是同一段改过的：头尾一样的占了一半以上，或者相邻两字的组合一半以上对得上（Dice 系数 ≥ 0.5）。同后端 `_same_paragraph`。
 */
function sameParagraph(a: string, b: string): boolean {
  if (a === b) return true;
  const x = [...a];
  const y = [...b];
  let prefix = 0;
  while (prefix < x.length && prefix < y.length && x[prefix] === y[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < x.length - prefix && suffix < y.length - prefix && x[x.length - 1 - suffix] === y[y.length - 1 - suffix]) {
    suffix += 1;
  }
  if (2 * (prefix + suffix) >= Math.max(x.length, y.length)) return true;
  const pairs = new Map<string, number>();
  for (let at = 0; at + 1 < x.length; at += 1) {
    const pair = x[at] + x[at + 1];
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let at = 0; at + 1 < y.length; at += 1) {
    const pair = y[at] + y[at + 1];
    const left = pairs.get(pair) ?? 0;
    if (left > 0) {
      shared += 1;
      pairs.set(pair, left - 1);
    }
  }
  return 4 * shared >= x.length - 1 + (y.length - 1);
}

/**
 * 一段的 diff 和它的摆法。
 *
 * ~~按段判~~（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」）**→ 按句判**
 * （作者 2026-10-07：「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）：一段很长、只有一句改得碎，整段先红后绿要读的人在
 * 两大段里自己找那一处；现在只有那一句（挨着的几句并成一块）先红后绿、就地在段落的文字流里，别的句逐字。**整段每一句都碎**（并成的
 * 那一块就是整段）时照旧整段原文在上、改后在下。纯追加、纯删除照旧逐字。
 */
export type DiffParagraph = {
  /** 这一段的逐字 diff。不含它后面那个没动的换行（`breakAfter`）；整段加上 / 整段删掉的那一段，它自己那个换行在这里面。 */
  readonly parts: readonly DiffPart[];
  /** `stacked`：整段先红后绿（每一句都碎）。别的都是 `inline`——段里碎的那几句（如果有）在 `runs` 里。 */
  readonly layout: DiffLayout;
  /**
   * 段里一截一截怎么摆，按先后：逐字的一串片段（`inline`），或者改得碎、挨着的那几句并成的一块（`stacked`：原文紧跟改后）。没有碎的
   * 句就是整段一截逐字（`parts` 原样）；整段都碎就是整段一截对照。
   */
  readonly runs: readonly DiffRun[];
  /** 后面跟着一个没动的换行：原文、改后都在这里换行。 */
  readonly breakAfter: boolean;
};

/** 段里的一截：`parts` 是这一截的逐字 diff；`layout` 是逐字摆，还是原文（红、删除线）紧跟改后（绿）。 */
export type DiffRun = { readonly layout: DiffLayout; readonly parts: readonly DiffPart[] };

/**
 * 把一份 diff 切成段，一段一段排。
 *
 * 段的界线有两种：
 * - **没动的换行**：原文、改后都在这里换行，两边的段是对得上的一对（`diffText` 先按段对齐过，改过的段就落在自己那一截里）；
 * - **整段加上 / 整段删掉的那一段的换行**：从段首起一个字都是加上的（或删掉的），到它自己那个换行为止，单独成一段——它和后面那一段
 *   没有对应关系，并在一起排，后面那一段会跟着它一起切句、对齐。
 *
 * 别处加上的、删掉的换行不切：拆一段、并一段的那一处，原文的一段和改后的两段是同一截。每一段怎么摆见 `paragraphOf`。
 */
export function diffParagraphs(parts: readonly DiffPart[]): DiffParagraph[] {
  const paragraphs: DiffParagraph[] = [];
  let current: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    if (text === "") return;
    const last = current[current.length - 1];
    if (last && last.kind === kind) current[current.length - 1] = { text: last.text + text, kind };
    else current.push({ text, kind });
  };
  const close = (breakAfter: boolean) => {
    paragraphs.push(paragraphOf(current, breakAfter));
    current = [];
  };
  for (const part of parts) {
    const lines = part.text.split("\n");
    lines.forEach((line, at) => {
      push(line, part.kind);
      if (at === lines.length - 1) return;
      if (part.kind === "same") {
        close(true);
        return;
      }
      push("\n", part.kind);
      // 从段首起一个字都是这一种颜色：整段加上 / 整段删掉的那一段到这里为止。
      if (current.length === 1) close(false);
    });
  }
  if (current.length > 0 || paragraphs.length === 0) close(false);
  return paragraphs;
}

/**
 * 一段怎么摆。**只有既删又增的段才切句、对齐**（没动的、纯加、纯删只有一种颜色，逐字就读得下去——同 `diffLayout` 那一条）：
 *
 * 1. 原文、改后各按句切（~~`splitSentences`~~ → 按半句切，`splitClauses`，作者 2026-10-14；下面说的「句」都是这一截），按句做一次 LCS（同段
 *    那一层，`alignParagraphs`）：一个字没动的句照原样；
 * 2. 对不上的那几句配成一对一对（`changedPairs`），**每一对单独用 `diffLayout` 判**——阈值一个不另起：碎的那一对先红后绿，
 *    不碎的逐字；纯加、纯删的句只有一种颜色，逐字；
 * 3. 挨着的几对都碎就并成一块：先整块原文、再整块改后，不红绿红绿地交替；
 * 4. 并成的那一块就是整段（每一句都碎）：整段对照，照按段判那时候的样子。一句都不碎：整段逐字，片段就是 `parts` 原样。
 */
function paragraphOf(parts: readonly DiffPart[], breakAfter: boolean): DiffParagraph {
  const whole = (layout: DiffLayout): DiffParagraph => ({ parts, layout, runs: [{ layout, parts }], breakAfter });
  if (!parts.some((part) => part.kind === "removed") || !parts.some((part) => part.kind === "added")) return whole("inline");
  const runs = sentenceRuns(sideOf(parts, "removed"), sideOf(parts, "added"));
  if (runs.length === 1 && runs[0].layout === "stacked") return whole("stacked");
  if (runs.every((run) => run.layout === "inline")) return whole("inline");
  return { parts, layout: "inline", runs, breakAfter };
}

/** 一段改过的话按句（半句，`splitClauses`）排出来的那几截（`paragraphOf` 第 1–3 步）：相邻同一种摆法的并成一截。每一对逐字比走 `diffBracketed`。 */
function sentenceRuns(before: string, after: string): DiffRun[] {
  const runs: DiffRun[] = [];
  const push = (layout: DiffLayout, parts: readonly DiffPart[]) => {
    const last = runs[runs.length - 1];
    if (last === undefined || last.layout !== layout) runs.push({ layout, parts });
    else runs[runs.length - 1] = { layout, parts: joinParts(last.parts, parts) };
  };
  for (const run of alignParagraphs(splitClauses(before), splitClauses(after))) {
    if (run.paired) {
      push("inline", [{ text: run.removed[0], kind: "same" }]);
      continue;
    }
    for (const [one, other] of changedPairs(run.removed, run.added)) {
      const parts = diffBracketed(one, other);
      push(diffLayout(parts), parts);
    }
  }
  return runs;
}

/** 两串片段接起来，接缝那两片同一种就并成一片。 */
function joinParts(head: readonly DiffPart[], tail: readonly DiffPart[]): DiffPart[] {
  const last = head[head.length - 1];
  const first = tail[0];
  if (last === undefined || first === undefined || last.kind !== first.kind) return [...head, ...tail];
  return [...head.slice(0, -1), { text: last.text + first.text, kind: last.kind }, ...tail.slice(1)];
}

/**
 * 对不上的那几句怎么配对（`paragraphOf` 第 2 步）：
 *
 * 1. 两边句数一样、一对一对都看得出是同一句改过的（`revisedPair`）：一句对一句，各自判——同段那一层的 `diffChangedParagraphs`。
 *    ~~先看整截连起来逐字比读不读得下去~~：挨着改碎那一句的一句只改了一两个字，整截连起来一比被它冲淡、判成逐字，碎的那一句也就
 *    先红后绿不了（`card-redesign.test.tsx`「长段里只那一句改碎」量出来的）；
 * 2. 整截连起来逐字比读得下去（`diffLayout` 判逐字）：整截一对——拆一句、并两句，连起来比才是改了一个标点。一边是空的（纯加、纯删）
 *    也落在这一条；
 * 3. 否则**按句配对**：一对句子的分数是两句共有的字数（逐字 LCS 的长度），挑总分最高的那一种配法，配不上的句就是整句新加 / 删掉
 *    （`alignSentences`）——紧挨着改碎那一句插进来的一句新句、删掉的一句旧句不并进那一块红绿里。~~按 `sameParagraph`（像不像）一句
 *    一句往下配~~：作者 09-14 那个反例的一对就不「像」，配错了。配出来的每一对也都得看得出是同一句改过的，不然这一截就是整截重写，
 *    整截一对：整段重写（两句改成一句）会被配成「删一句 + 一对只共有两三个字的」，删掉的那一句单独红在那一块外面，整段先红后绿成不了
 *    （`card-redesign.test.tsx`「整段重写」量出来的）。
 *
 * 一截里句子太多（两边句数乘起来过 `SENTENCE_PAIRS_TOO_MANY`）就不配了，整截一对：整段整段重写的那种，配出来也是一整块红绿。
 */
function changedPairs(removed: readonly string[], added: readonly string[]): (readonly [string, string])[] {
  const joined = [removed.join(""), added.join("")] as const;
  if (removed.length * added.length > SENTENCE_PAIRS_TOO_MANY) return [joined];
  if (removed.length === added.length && removed.every((one, at) => revisedPair(one, added[at]))) {
    return removed.map((one, at) => [one, added[at]] as const);
  }
  if (diffLayout(diffChars(...joined)) === "inline") return [joined];
  const pairs = alignSentences(removed, added);
  return pairs.every(([one, other]) => one === "" || other === "" || revisedPair(one, other)) ? pairs : [joined];
}

/**
 * 一对句子看得出是同一句改过的：共有的字（`commonChars`）不少于短的那一句的四成。作者 09-14 那个反例那一对共有 8 个字、短的那一句 15 个
 * 字（五成多）；「三年前曾在北衙抄档，对外从不提起。」→「闸前的第一条提议。」只共有「前」「提」「。」3 个字、短的 9 个字（三成）。
 */
function revisedPair(a: string, b: string): boolean {
  return 5 * commonChars(a, b) >= 2 * Math.min([...a].length, [...b].length);
}

/** 按句配对那一张表的格数上限（约二十句对二十句）：每一格要逐字比一对句子。 */
const SENTENCE_PAIRS_TOO_MANY = 400;

/** 两串句子配对：同 `alignParagraphs` 的 LCS，只是一对的分数不是「一字不差得 1」，是两句共有的字数。平手先配对。 */
function alignSentences(removed: readonly string[], added: readonly string[]): (readonly [string, string])[] {
  const width = added.length + 1;
  const common = removed.map((one) => added.map((other) => commonChars(one, other)));
  // best[i * width + j] = removed[i:] 与 added[j:] 配对能共有的最多字数
  const best = new Uint32Array((removed.length + 1) * width);
  for (let i = removed.length - 1; i >= 0; i -= 1) {
    for (let j = added.length - 1; j >= 0; j -= 1) {
      const at = i * width + j;
      best[at] = Math.max(best[(i + 1) * width + j + 1] + common[i][j], best[(i + 1) * width + j], best[at + 1]);
    }
  }
  const pairs: (readonly [string, string])[] = [];
  let i = 0;
  let j = 0;
  while (i < removed.length && j < added.length) {
    const at = i * width + j;
    if (best[at] === best[(i + 1) * width + j + 1] + common[i][j]) pairs.push([removed[i++], added[j++]]);
    else if (best[at] === best[(i + 1) * width + j]) pairs.push([removed[i++], ""]);
    else pairs.push(["", added[j++]]);
  }
  while (i < removed.length) pairs.push([removed[i++], ""]);
  while (j < added.length) pairs.push(["", added[j++]]);
  return pairs;
}

/** 两句共有几个字：逐字 LCS 的长度（按码点）。 */
function commonChars(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let previous = new Uint32Array(y.length + 1);
  let current = new Uint32Array(y.length + 1);
  for (let i = 1; i <= x.length; i += 1) {
    for (let j = 1; j <= y.length; j += 1) {
      current[j] = x[i - 1] === y[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    [previous, current] = [current, previous];
  }
  return previous[y.length];
}

/** 句末标点：连着的几个算一个（「……」「！？」）。半角的「!」「?」同 `PEEK_SENTENCE_ENDS`。 */
const SENTENCE_ENDS = new Set(["。", "！", "？", "…", "!", "?"]);
/**
 * 半句末的标点（作者 2026-10-14）：句末那几个，加上「，」「；」「：」和破折号「—」（「——」是两个「—」，同别的标点一样连着的算一个）。
 * **「、」不切**：它分的是并列的词（「有时盖印、有时画只狗」），比半句还细。
 */
const CLAUSE_ENDS = new Set([...SENTENCE_ENDS, "，", "；", "：", "—"]);
/** 紧跟在句末标点后面的收尾引号 / 括号，归前一句：「走。」那个「」」是「走。」这一句的，不是下一句的开头。 */
const SENTENCE_CLOSERS = new Set(["」", "』", "”", "’", "）", ")", "】", "〕", "〉", "》"]);
/**
 * 括号，开 → 收（作者 2026-10-14：「前面的几处应该是括号内删除即可，而不是前红后绿，应该是分割有误」）：**里面不切**，整个括号跟着它
 * 所在的那一截；比字的时候一整个括号也先当一个字对（`diffBracketed`）。
 *
 * 引号（“”‘’「」『』）不在这里：对白可能很长，里面照旧切，整段对白并成一截太粗。引号整个在括号里面的，跟着括号不切。
 */
const BRACKETS = new Map([
  ["（", "）"],
  ["(", ")"],
  ["【", "】"],
  ["《", "》"],
  ["〔", "〕"],
  ["〈", "〉"],
]);

/**
 * 每一个开括号配到的收括号在第几个字（按码点）；没配上是 -1。**配不上就当它不是括号**：只有开、没有收的那一个当普通字，不然它后面整段
 * 都切不开；没人要的收括号同样当普通字。
 *
 * 收括号往回找最近一个**同一种**的开括号，中间夹着的、没收的开括号都算没配上（「（甲【乙）」里那个「【」）。不跨段：换行把还开着的全
 * 清掉——一段里没收的括号不会到下一段才收。
 */
function matchBrackets(chars: readonly string[]): Int32Array {
  const closeAt = new Int32Array(chars.length).fill(-1);
  const open: number[] = [];
  chars.forEach((char, at) => {
    if (char === "\n") {
      open.length = 0;
      return;
    }
    if (BRACKETS.has(char)) {
      open.push(at);
      return;
    }
    for (let k = open.length - 1; k >= 0; k -= 1) {
      if (BRACKETS.get(chars[open[k]]) !== char) continue;
      closeAt[open[k]] = at;
      open.length = k;
      return;
    }
  });
  return closeAt;
}

/**
 * 按半句切开，每一截带着它的标点和收尾引号，接回去一字不差（作者 2026-10-14：「粒度缩小到一句话或半句话。可以用逗号、分号、句号、问号、
 * 叹号、破折号等进行分割」）。~~按句切（`splitSentences`，CONTROL 10-07 定的切法，只在「。！？…!?」后面切）~~：卷纲、章纲常是一长句用
 * 「；」「，」连下去，AI 把三句并成一句（中间改成分号）以后两边按句对不上，整截判成碎、先红后绿。
 *
 * - 在「。！？…!?」「，」「；」「：」「—」后面切，连着的几个算一个（「……」「——」「。”」那种照旧）；紧跟着的收尾引号 / 括号归前一截；
 * - **括号（`BRACKETS`）里面不切**：配上的一整个括号跟着它所在的那一截。括号里那一句是以句末标点收的（「（这是第二回。）」「（“……哦。”）」），
 *   括号收住就是这一截的末尾，同句末后面的收尾括号归前一句；
 * - 段尾没有标点的那一截也算一截；
 * - 换行自成一截（切的是改过的那一段，里面的换行只会是加上 / 删掉的那一个：拆一段、并一段）。
 *
 * 按码点走，不切坏生僻字。
 */
export function splitClauses(text: string): string[] {
  const clauses: string[] = [];
  const chars = [...text];
  const closeAt = matchBrackets(chars);
  let current = "";
  const close = () => {
    if (current !== "") clauses.push(current);
    current = "";
  };
  let at = 0;
  /** 这一截到这里收：后面连着的标点、紧跟的收尾引号 / 括号都归它。 */
  const end = () => {
    while (at < chars.length && CLAUSE_ENDS.has(chars[at])) current += chars[at++];
    while (at < chars.length && SENTENCE_CLOSERS.has(chars[at])) current += chars[at++];
    close();
  };
  while (at < chars.length) {
    const char = chars[at];
    const shut = closeAt[at];
    if (shut >= 0) {
      // 一整个括号跟着这一截，里面不切。
      current += chars.slice(at, shut + 1).join("");
      let last = shut - 1;
      while (last > at && SENTENCE_CLOSERS.has(chars[last])) last -= 1;
      at = shut + 1;
      if (SENTENCE_ENDS.has(chars[last])) end();
      continue;
    }
    at += 1;
    if (char === "\n") {
      close();
      clauses.push(char);
      continue;
    }
    current += char;
    if (CLAUSE_ENDS.has(char)) end();
  }
  close();
  return clauses;
}

/**
 * 逐字 diff，只是**一整个括号先当一个字**对齐（作者 2026-10-14 那张卷纲截图：「前面的几处应该是括号内删除即可，而不是前红后绿」）。
 *
 * 光按半句切还不够：括号那一截（「开会永远走题（“……像信，信是……哦。”），」对「开会永远走题，」）逐字比时，LCS 会拿括号**里面**那个逗号
 * 去对改后那个逗号，排出来是「~~（“……像信~~，~~信是……”），~~」——中间夹一个没动的逗号，括号被拆成两截删。先按「一个括号一个字」对：
 * 括号里的字不和括号外的字对上；对不上的那一块（两边都有）里面再逐字比——「（名字未定）」改成「（名字已定）」照旧只标「未 → 已」。
 *
 * 两边都没有配上的括号：就是 `diffChars`，一字不差。段那一层（`diffText` 的 `diffChangedParagraphs`）和句那一层（`sentenceRuns` 每一对）
 * 都走它：一句都不碎的段、纯删纯加的段，屏幕上画的就是段那一层的片段。
 */
function diffBracketed(before: string, after: string): DiffPart[] {
  const a = unitsOf(before);
  const b = unitsOf(after);
  if (a === null && b === null) return diffChars(before, after);
  const x = a ?? [...before];
  const y = b ?? [...after];
  if (x.length * y.length > TOO_LONG * TOO_LONG) return diffChars(before, after);
  const width = y.length + 1;
  // table[i * width + j] = x[i:] 与 y[j:] 最多对上几个单位
  const table = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i -= 1) {
    for (let j = y.length - 1; j >= 0; j -= 1) {
      const at = i * width + j;
      table[at] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[at + 1]);
    }
  }
  const parts: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    if (text === "") return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ text, kind });
  };
  let removed = "";
  let added = "";
  /** 对不上的那一块：两边都有就在里面逐字比，只有一边就整块删 / 加。 */
  const flush = () => {
    if (removed !== "" && added !== "") diffChars(removed, added).forEach((part) => push(part.text, part.kind));
    else {
      push(removed, "removed");
      push(added, "added");
    }
    removed = "";
    added = "";
  };
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      flush();
      push(x[i], "same");
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      removed += x[i++];
    } else {
      added += y[j++];
    }
  }
  removed += x.slice(i).join("");
  added += y.slice(j).join("");
  flush();
  return parts;
}

/** 按「一个字、或者配上的一整个括号」切开（`diffBracketed`）；一个配上的括号都没有是 `null`。 */
function unitsOf(text: string): string[] | null {
  const chars = [...text];
  const closeAt = matchBrackets(chars);
  if (!closeAt.some((shut) => shut >= 0)) return null;
  const units: string[] = [];
  let at = 0;
  while (at < chars.length) {
    const shut = closeAt[at];
    if (shut >= 0) {
      units.push(chars.slice(at, shut + 1).join(""));
      at = shut + 1;
    } else {
      units.push(chars[at++]);
    }
  }
  return units;
}

/** 上下对照那一段的哪一块：原文（红、删除线）或改后（绿）。 */
export type StackedSide = "before" | "after";

/**
 * 屏幕上排出来的一块字。逐字那几截照原样一段一块（`side` 为 `null`）；先红后绿的那一截拆成「原文」一整块（`removed`、
 * `side: "before"`）和紧跟着的「改后」一整块（`added`、`side: "after"`）。
 */
export type LaidPart = {
  readonly text: string;
  readonly kind: DiffPart["kind"];
  readonly side: StackedSide | null;
  /**
   * 先红后绿的这一块是整段（`true`：原文一整段在上、改后一整段在下，中间那道间距由画的那一头加）还是段里那几句（`false`：就地在
   * 文字流里，原句紧跟改后那一句，不另起一行）。逐字的片段是 `false`。
   */
  readonly block: boolean;
};

/**
 * 改动卡缺省（作者没手动选「逐字 / 对照」）那一档按段、按句排出来，**整个是不是上下对照**：改过的每一段都是整段先红后绿（每一句都碎）。
 * 是：卡上照旧整条原文在上、改后在下（「对照」那一档的样子），两行预览只摆改后，「显示方式」上亮「对照」；不是：按段、按句排（只有碎的那
 * 几句先红后绿），亮「逐字」。作者 10-07 那一单之前卡对整条改动判一次（`diffLayout(diffChars(原文, 改后))`），只有一句碎、几处挤在一起
 * 也整条翻成对照。
 */
export function cardLayout(paragraphs: readonly DiffParagraph[]): DiffLayout {
  const changed = paragraphs.filter((one) => one.parts.some((part) => part.kind !== "same"));
  return changed.length > 0 && changed.every((one) => one.layout === "stacked") ? "stacked" : "inline";
}

/** 一段的原文（没动的 + 删掉的）或改后（没动的 + 加上的）。 */
function sideOf(parts: readonly DiffPart[], keep: "removed" | "added"): string {
  return parts
    .filter((part) => part.kind === "same" || part.kind === keep)
    .map((part) => part.text)
    .join("");
}

/**
 * 按段排好的一串（画长字段 diff 的每一处都吃它：正文预览、全屏单编、窄框）。没动的换行补回段与段之间；相邻同类的逐字片段并成一块，
 * 没有对照的时候和从前逐字那一份一个样。
 */
export function laidParts(paragraphs: readonly DiffParagraph[]): LaidPart[] {
  const laid: LaidPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    if (text === "") return;
    const last = laid[laid.length - 1];
    if (last && last.side === null && last.kind === kind) laid[laid.length - 1] = { ...last, text: last.text + text };
    else laid.push({ text, kind, side: null, block: false });
  };
  for (const paragraph of paragraphs) {
    const block = paragraph.layout === "stacked";
    for (const run of paragraph.runs) {
      if (run.layout === "stacked") {
        laid.push({ text: sideOf(run.parts, "removed"), kind: "removed", side: "before", block });
        laid.push({ text: sideOf(run.parts, "added"), kind: "added", side: "after", block });
      } else {
        run.parts.forEach((part) => push(part.text, part.kind));
      }
    }
    if (paragraph.breakAfter) push("\n", "same");
  }
  return laid;
}

/**
 * 只露一两行的预览（列表那一行的章纲 / 摘要预览，`LiveValuePreview`）吃的那一串：先红后绿的那一截只留改后（没动的 + 加上的），
 * 同协作栏卡上收着的两行（`proposalFaces.tsx` 的 `peekOf`，`fead9a8`）——两行里先红一整截，改后那一截就被行数限制剪没了，作者看到的
 * 只有「这里要删」。逐字的照旧。
 *
 * `side: "before"`：diff 看法选了显示旧版（作者 10-15 第 3 条）时那一截改留**原句**（没动的 + 删掉的）——只留改后再藏掉绿的，剩下的
 * 既不是旧版也不是新版。逐字的那几截照旧两侧都在，另一侧由 `diffView.css` 藏。
 */
export function peekParts(paragraphs: readonly DiffParagraph[], side: "after" | "before" = "after"): DiffPart[] {
  const other: DiffPart["kind"] = side === "after" ? "removed" : "added";
  const parts: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    if (text === "") return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) parts[parts.length - 1] = { text: last.text + text, kind };
    else parts.push({ text, kind });
  };
  for (const paragraph of paragraphs) {
    for (const run of paragraph.runs) {
      for (const part of run.parts) {
        if (run.layout === "stacked" && part.kind === other) continue;
        push(part.text, part.kind);
      }
    }
    if (paragraph.breakAfter) push("\n", "same");
  }
  return parts;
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
export function foldUnchanged<T extends DiffPart>(parts: readonly T[]): (T | DiffPiece)[] {
  if (parts.every((part) => part.kind === "same")) return [...parts];
  // 改动那几片原样带过去（按段按句排出来的那一串里，先红后绿那两块的 `side` / `block` 跟着走）；收起来的、留下的没改的是新的片段。
  const pieces: (T | DiffPiece)[] = [];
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

/** 一句话在这几个字后面结束（「……」照这个算：两个「…」连着，后面那个之后才是下一句）。 */
const PEEK_SENTENCE_ENDS = new Set(["。", "！", "？", "…", "!", "?", "\n"]);
/** 句末后面紧跟的收尾引号 / 括号算在前一句里（「……。」之后才是下一句）。 */
const PEEK_CLOSERS = new Set(["」", "』", "”", "’", "）", ")"]);
/** 开引号：改动落在一段对白里，这段对白整段当一句，从它的开引号起（作者「从有 diff 的那一句开始显示」）。 */
const PEEK_OPENERS = new Set(["「", "『", "“", "‘", "（", "("]);
/** 一句太长时退到的地方：它后面起。 */
const PEEK_CLAUSE_ENDS = new Set(["，", "、", "；", "：", ",", ";", ":"]);

/**
 * 卡片两行预览：窗口起点离改动不能超过这么多字，开头没改的不超过这么多字也不折（fe-peek）。~~同 `foldUnchanged` 的口子（留 12、
 * 藏得下 20，即 32 字）~~——那是摊开之后的口子；收着的卡只有两行，侧栏拖到最窄时一行约 14 个字（真浏览器截图里量的），两行 28 个
 * 字；起点离改动 20 个字以内，改动从两行的第 21 个字以内起，最窄时也露得出来。
 */
export const PEEK_FOLD_AFTER = 20;

/**
 * 只露**一行**的预览（计划页左栏节点那一行的正文预览，`line-clamp-1`）：窗口起点离改动不超过这么多字。那一行一行约 13 个字（真浏览器
 * 量的）；按两行的口子留 20 个字的上文，改动整个落到第二行、被行数限制剪掉——10-05 那一行的 `block` 删掉、行数限制真生效之后才露出来
 * （改之前那一行根本没压住，摆了两三行）。留 4 个字，改动从第 5 个字以内起，删掉的和加上的在一行里都还露得出一截。
 */
export const PEEK_FOLD_AFTER_ONE_LINE = 4;

/**
 * 窗口从哪个字起（`chars` 是开头那一段没改的字，改动紧接在它后面）。作者 09-26：「选 B，但是从有 diff 的那一句开始显示，不要直接显示
 * 结尾啊」。~~只留改动前最多 12 个字，12 个字里有句读才从它后面起~~——句首离改动十几二十个字时，窗口从句子中间起。
 *
 * 由大到小，头一个离改动不超过 `PEEK_FOLD_AFTER` 个字的就是：
 *
 * 1. 改动所在那一句的句首：引号外面最后一个句末之后（紧跟的收尾引号算在前一句）；那一句是对白就从它的开引号起。
 * 2. 改动落在一段对白里（开引号还没合上）：从那个开引号起——对白里的几句当一整句（「南市方向有火光。按旧例……」改了后半句，
 *    窗口从「南市……」起，不从「按旧例」起、看着像直接跳到段尾）。
 * 3. 那一句 / 那段对白太长：退到改动之前最近的一个句末之后（对白里的那一句）。
 * 4. 还是太长：退到这一句里一个逗号 / 顿号 / 分号 / 冒号之后——离改动不超过 `PEEK_FOLD_AFTER` 个字的那几个里取**最靠前**的一个
 *    （~~最近的那一个~~：逗号正贴着改动时窗口只剩改动本身，一个字的上文都没有；取最靠前那个，同样保证改动在两行里，又尽量从这一句
 *    靠前的地方起）。
 * 5. 都没有：留改动前 `FOLD_CONTEXT` 个字（`budget` 比它小就留 `budget` 个）。
 *
 * `budget` 是那个「不超过」：卡片两行预览是 `PEEK_FOLD_AFTER`，只露一行的是 `PEEK_FOLD_AFTER_ONE_LINE`。
 */
function peekStart(chars: readonly string[], budget: number): number {
  const change = chars.length;
  const fits = (at: number) => change - at <= budget;
  const afterClosers = (at: number) => {
    let next = at;
    while (next < change && PEEK_CLOSERS.has(chars[next] ?? "")) next += 1;
    return next;
  };
  // 引号外面最后一个句末、还没合上的开引号（最外层那个）、改动之前最近的句末与分句。
  let outerEnd = 0;
  let depth = 0;
  let openAt = -1;
  let lastEnd = 0;
  const clauses: number[] = [];
  chars.forEach((char, index) => {
    if (PEEK_OPENERS.has(char)) {
      if (depth === 0) openAt = index;
      depth += 1;
    } else if (PEEK_CLOSERS.has(char)) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) openAt = -1;
    }
    if (PEEK_SENTENCE_ENDS.has(char)) {
      lastEnd = index + 1;
      if (depth === 0) outerEnd = index + 1;
    }
    if (PEEK_CLAUSE_ENDS.has(char)) clauses.push(index + 1);
  });
  const sentence = afterClosers(outerEnd);
  if (fits(sentence)) return sentence;
  if (openAt !== -1 && openAt >= sentence && fits(openAt)) return openAt;
  const inner = afterClosers(lastEnd);
  if (inner > sentence && fits(inner)) return inner;
  const clause = clauses.find((at) => at > Math.max(sentence, inner) && fits(at));
  if (clause !== undefined) return clause;
  return change - Math.min(FOLD_CONTEXT, budget);
}

/**
 * 卡片两行预览只折开头那一段没改的（fe-peek）：超过 `PEEK_FOLD_AFTER` 个字就把窗口起点（`peekStart`）之前的收成「…」。其余各段
 * 原样——「逐字」那一支再交给 `foldUnchanged` 折中间几截，「上下对照」那一支只摆改完之后那一段、中间几截照摆（折成「…」就把那一段
 * 切碎了）。开头不超过 `PEEK_FOLD_AFTER` 个字（改动本来就在前两行里）原样从开头摆。只露一行的预览传 `PEEK_FOLD_AFTER_ONE_LINE`。
 */
export function foldPeekLead(parts: readonly DiffPart[], budget: number = PEEK_FOLD_AFTER): DiffPiece[] {
  const [first, ...rest] = parts;
  if (first === undefined || first.kind !== "same" || rest.length === 0) return [...parts];
  const chars = [...first.text];
  if (chars.length <= budget) return [...parts];
  const start = peekStart(chars, budget);
  if (start <= 0) return [...parts];
  return [
    { kind: "folded", text: chars.slice(0, start).join(""), chars: start },
    ...(start < chars.length ? [{ kind: "same" as const, text: chars.slice(start).join("") }] : []),
    ...rest,
  ];
}

/**
 * 列表那一行**一两行的预览**那一格画 diff 时的窗口（章树那一行的章纲预览、计划节点那一行的正文（摘要）预览——~~链上那张卡~~ 2026-10-06 取消了，CONTROL 10-05）。
 *
 * 预览只露一两行，整段 diff 从开头摆的话，改动落在第三行以后就一个颜色都看不到。所以把**改动那一行之前**的都收成一块（改动那一行
 * 顶到第一行，`previewCut`），剩下的再照卡片两行预览的口子（`foldPeekLead`：一行太长就从改动所在那一句起）。收起来的那几块由渲染
 * 那一头画成一个「…」。行数限制照旧是外面那一层的事；只露一行的那一格传 `PEEK_FOLD_AFTER_ONE_LINE`（见它头上）。
 */
export function previewPieces(parts: readonly DiffPart[], budget: number = PEEK_FOLD_AFTER): DiffPiece[] {
  const cut = previewCut(parts);
  if (cut === 0) return foldPeekLead(parts, budget);
  const lead: string[] = [];
  const rest: DiffPart[] = [];
  let seen = 0;
  for (const part of parts) {
    const chars = [...part.text];
    const take = Math.min(chars.length, Math.max(0, cut - seen));
    lead.push(...chars.slice(0, take));
    if (take < chars.length) rest.push({ kind: part.kind, text: chars.slice(take).join("") });
    seen += chars.length;
  }
  return [{ kind: "folded", text: lead.join(""), chars: lead.length }, ...foldPeekLead(rest, budget)];
}

/**
 * 「改动那一行」从整串 diff 的第几个字起：第一处改动里**头一个不是换行的字**之前、最后一处真换行的后一格。
 *
 * 认的是看得见的字，不是改动的头一格：最常见的改法是在末尾另起一行写一句（加上的那一截是「↵ + 一句」），按头一格认的话窗口停在
 * 上一行，一行的预览里只露出行末一枚绿「↵」，加上的那句被行数限制压没了。那一枚「↵」收进「…」里，看得见的是加上的那句。
 * 改动里全是换行（只拆一段、只并一段）才按那个换行认。删掉的换行不另起一行（`markNewlines`），不算换行。
 */
function previewCut(parts: readonly DiffPart[]): number {
  const stream = parts.flatMap((part) => [...part.text].map((char) => ({ char, kind: part.kind })));
  const visible = stream.findIndex((one) => one.kind !== "same" && one.char !== "\n");
  const at = visible !== -1 ? visible : stream.findIndex((one) => one.kind !== "same");
  let cut = 0;
  stream.slice(0, Math.max(at, 0)).forEach((one, index) => {
    if (one.char === "\n" && one.kind !== "removed") cut = index + 1;
  });
  return cut;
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
