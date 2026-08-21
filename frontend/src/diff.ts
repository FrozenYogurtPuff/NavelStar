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
