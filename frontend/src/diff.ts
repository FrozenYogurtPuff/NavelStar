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
export function markClass(kind: DiffPart["kind"]): string {
  switch (kind) {
    case "added":
      return "rounded bg-[#dff0e2] text-[#2f6b41]";
    case "removed":
      return "rounded bg-[#f6e0e0] text-[#9c4c4c] line-through";
    case "same":
      return "";
  }
}
