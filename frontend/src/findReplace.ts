/**
 * 章内查找替换的算术。**只管当前这一章**，一个字都不知道别的章存在。
 *
 * 全书那一路是另一件事，走 `GET /search`（`SearchLayer`）：那一头是后端的一次全量
 * 扫描，回来的是「哪一章哪一处」，点过去是一次跳转；这一头是作者眼前这一章的字符
 * 偏移，改完直接落回同一块正文。两件事共用一个词（「搜索」）但没有共用的中间结果，
 * 合成一个只会让两边都得先问「你现在是哪一种」。
 */

/** 一处命中在当前这一章正文里的字符区间，左闭右开。 */
export type ChapterMatch = { start: number; end: number };

/**
 * 一处替换：把 `[start, end)` 这一段换成 `text`。
 *
 * 它比「替换后的整章正文」多带的那一点信息，正是节拍范围要用的东西——见
 * `manuscript.ts` 的 `shiftBeatRangesAcrossEdits`。只交出新正文的话，接收方就只能
 * 去猜作者改了哪里，而猜法（求公共前后缀）在散点替换上是错的。
 */
export type TextEdit = { start: number; end: number; text: string };

/**
 * `needle` 在 `at` 这个位置上对不对得上。
 *
 * **逐字比，不把整章折成小写再 `indexOf`。** `toLowerCase()` 不保长度（'İ' 折出来
 * 是两个字符），在折过的串上拿到的下标回到原文里就错位了，而这里交出去的下标要拿
 * 去切正文、去算节拍范围。只有要忽略大小写且词里有大小写区别时才走这里。
 */
function matchesAt(
  text: string,
  needle: string,
  at: number,
): boolean {
  for (let index = 0; index < needle.length; index += 1) {
    const here = text[at + index];
    const wanted = needle[index];
    if (here === wanted) continue;
    if (here === undefined) return false;
    if (here.toLowerCase() !== wanted.toLowerCase()) return false;
  }
  return true;
}

/**
 * 这一章里的每一处命中，从前往后、互不重叠。
 *
 * **一次前向扫描，扫的自始至终是同一份原文。** 找一处替一处再从头找的写法会在自己
 * 的输出里再命中——「老鸦」换成「老鸦儿」时，换出来的那个「老鸦」又对得上，轻则数目
 * 不对，重则停不下来。这里连「替换」两个字都不出现，就是为了让那种写法没有地方长。
 *
 * 不重叠是「aa」找「aa a a」这类情形的规矩：命中一处就跳过整处，不从它中间接着找。
 * 纯子串，不认正则——作者要找的是他写下的那些字，不是一套元字符。
 */
export function findMatchesInChapter(
  text: string,
  needle: string,
  caseSensitive: boolean,
): ChapterMatch[] {
  if (needle === "") return [];
  const found: ChapterMatch[] = [];
  // 中文、标点等没有大小写之分，直接在原文找，保留 UTF-16 偏移和不重叠的规则。
  const literal = caseSensitive || !/\p{Cased}/u.test(needle);
  let at = 0;
  while (at + needle.length <= text.length) {
    if (literal) {
      at = text.indexOf(needle, at);
      if (at === -1) break;
    } else if (!matchesAt(text, needle, at)) {
      at += 1;
      continue;
    }
    found.push({ start: at, end: at + needle.length });
    at += needle.length;
  }
  return found;
}

/**
 * 把一组替换一次性拼成新正文。`edits` 要按位置升序且互不重叠——上面那次扫描交出来
 * 的就是这个样子。
 */
export function applyTextEdits(
  text: string,
  edits: readonly TextEdit[],
): string {
  let out = "";
  let cut = 0;
  for (const edit of edits) {
    out += text.slice(cut, edit.start) + edit.text;
    cut = edit.end;
  }
  return out + text.slice(cut);
}

/**
 * 「全部替换」的结果：新正文，加上每一处替换落在**原文**上的位置。
 *
 * 两样一起交出去，是因为调用方要拿它们做两件事：把新正文发一次（**只发一次**），
 * 和把节拍范围按累计位移挪准。少了 `edits`，第二件事就只剩下猜。
 */
export function replaceEveryMatch(
  text: string,
  matches: readonly ChapterMatch[],
  replacement: string,
): { text: string; edits: readonly TextEdit[] } {
  const edits = matches.map(
    (match) => ({ start: match.start, end: match.end, text: replacement }),
  );
  return { text: applyTextEdits(text, edits), edits };
}
