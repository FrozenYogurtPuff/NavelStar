/**
 * 正文从外面被改了一处（撤销 / 重做、全自动模式采纳、拆合落定、历史还原……）时，编辑区里的光标、组到一半的字怎么跟过去。纯文本那一层的换算，
 * DOM 那一层在 `PlainTextManuscript`。
 */

/**
 * 粘贴、拖放进来的那一串（`text/plain`）：`\r\n`、`\r` 一律换成 `\n`（单子 order-fe-editor-b2 第四条）。编辑区的 ⌘V / 拖放走
 * `execCommand("insertText")`，Chromium 自己也会把 `\r` 当换行插；工具栏「粘贴」（`VariantAWrite` 的 `pasteAtCaret`）是把剪贴板里的字直接拼进这一章，
 * 不经浏览器——剪贴板里的 `\r` 原样留得住（11-03 无头 Chromium 量的），不换就原样存进书里。
 */
export function plainText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

/**
 * 两版字之间改了哪一段：前后相同的部分剥掉以后，旧版里 `[start, beforeEnd)` 换成了新版里 `[start, afterEnd)`。一模一样是 `null`。
 *
 * 剥的是最长的公共头、公共尾（尾不和头重叠）。同一串字连着出现几次时（「第一句。第一句。」里再插一个「第一句。」），认到的那一处可能不是真改的那一处，
 * 但光标换算过去落在的还是同一串字的后面——作者看到的位置一样。
 */
export type TextChangeSpan = { start: number; beforeEnd: number; afterEnd: number };

export function textChangeSpan(before: string, after: string): TextChangeSpan | null {
  if (before === after) return null;
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let tail = 0;
  while (
    tail < limit - start &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail += 1;
  }
  return { start, beforeEnd: before.length - tail, afterEnd: after.length - tail };
}

/**
 * 旧版里的一个偏移换到新版里（单子 order-fe-editor-b2 第一条）：
 *
 * - 改动在它后面（含正好从它这里开始的插入）：不动；
 * - 改动在它前面：跟着挪改动的长度差；
 * - 它落在被改的那一段里面：放到那一段新字的末尾。
 *
 * `inside` 说的是第三种（选区换算时用：一头落进被改的那一段就收成单个光标）。
 */
export function mapThroughChange(offset: number, span: TextChangeSpan): { at: number; inside: boolean } {
  if (offset <= span.start) return { at: offset, inside: false };
  if (offset >= span.beforeEnd) return { at: offset + (span.afterEnd - span.beforeEnd), inside: false };
  return { at: span.afterEnd, inside: true };
}

/**
 * 组字（输入法）那一阵里外面改了这一章（单子第二条）：组字期间编辑区不重铺（重铺会把组字所在的节点删掉，Chromium 丢掉这次组字、不发
 * `compositionend`），等组完了在这里合：作者这一次组进来的字（`base` → `typed`）照样落在外面改完的那一版（`outside`）上。
 *
 * 作者那一笔换算过去的规矩同 `mapThroughChange`；他换掉的那一截（组字前选着一段）要是碰到了外面改的那一段，那一截不再删（它已经不是作者
 * 选中时的样子了），组进来的字插在外面那一段新字的末尾。交回合完的字，和组进来那几个字后面那一处（光标放那儿）。
 */
export function mergeTyping(base: string, typed: string, outside: string): { text: string; caret: number } {
  const mine = textChangeSpan(base, typed);
  if (mine === null) return { text: outside, caret: -1 };
  const inserted = typed.slice(mine.start, mine.afterEnd);
  const theirs = textChangeSpan(base, outside);
  if (theirs === null) return { text: typed, caret: mine.afterEnd };
  const from = mapThroughChange(mine.start, theirs);
  const to = mapThroughChange(mine.beforeEnd, theirs);
  const overlaps = from.inside || to.inside || (mine.start < theirs.beforeEnd && mine.beforeEnd > theirs.start);
  if (overlaps) {
    const at = theirs.afterEnd;
    return { text: outside.slice(0, at) + inserted + outside.slice(at), caret: at + inserted.length };
  }
  return { text: outside.slice(0, from.at) + inserted + outside.slice(to.at), caret: from.at + inserted.length };
}
