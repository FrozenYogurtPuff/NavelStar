import { diffText } from "./diff";

/**
 * 正文从外面被改了（撤销 / 重做、全自动模式采纳、拆合落定、历史还原……）时，编辑区里的光标、组到一半的字怎么跟过去。纯文本那一层的换算，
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
 * 看不见的那几个字符（BOM、零宽空格、零宽连接符……）：认空白行时和空白一样算。同后端 `text_metrics.INVISIBLE`。
 */
const INVISIBLE = "﻿​‌‍⁠";
/** 一个字算不算空白：同后端 `text_metrics.is_blank_char`（Python 的 `isspace()` 加上看不见的那几个；JS 的 `\s` 少 U+001C–001F、U+0085，补上）。 */
const BLANK_CHAR = new RegExp(`[\\s\\u001c-\\u001f\\u0085${INVISIBLE}]`, "u");
/** 有字的行行首、行尾去掉的那几样：空格、制表符、全角空格、看不见的字符（同后端 `txt_import._body`）。 */
const LEADING = new RegExp(`^[ \\t\\u3000${INVISIBLE}]+`, "u");
const TRAILING = new RegExp(`[ \\t\\u3000${INVISIBLE}]+$`, "u");

/** 整行只有空白和看不见的字符：算空行（同后端 `text_metrics.is_blank_line`）。 */
export function isBlankLine(line: string): boolean {
  for (const char of line) if (!BLANK_CHAR.test(char)) return false;
  return true;
}

/**
 * 粘贴进正文的那一串（作者 11-19 选「两处都去掉」，单子 order-1119-layout-text B 第 7 条）：先同 `plainText` 换行规整，再**同导入一个口径**（后端
 * `txt_import._body`，64edb96）——整行空白的（空格、制表符、全角空格、不换行空格、看不见的字符）一律去掉，有字的行去掉行首行尾的空格、制表符、全角空格
 * 和看不见的字符，每段一行。段与段之间要空行，勾「段落间显示空行」（只是显示，不往正文里加字）。
 *
 * - 只粘一行（里面没有换行）：原样插——那是一段话里的一截，前后的空格可能就是要的（英文词之间）；粘的是几个空格也照插。
 * - 粘的有换行、可全是空白：什么都不插（返回空串）。
 * - **头一截、末一截看粘完以后的那一行**（`around`，`lineAround` 取）：头一截接在光标前那半行后面，末一截接着光标后那半行，合起来是空行才去掉，
 *   去掉时连着它那个换行一起去。粘完以后屏幕上不多出空行，分段照粘进来的样子：
 *   - 段末粘「\n贴一\n贴二」：开头那个换行是「另起一段」（合起来那一行是上一段，不空），照留——~~头尾的换行一律去掉~~：「贴一」粘进了上一段，
 *     节拍交界上贴的两段归错了节拍（`beat-edge.spec.ts`「同处一次贴两段」，门槛 fc37e1b 红出来的）；
 *   - 一段中间粘「甲\n乙\n」：末尾那个换行让后半段另起一段（合起来那一行是后半段，不空），照留；
 *   - 段末粘「甲\n乙\n」、段首粘「\n甲」：那一截合起来是空行，去掉。
 *   不知道光标在哪（`around` 不给）时当两头都是行头行尾：头尾的换行跟着空行一起去掉（同导入：`"甲\n乙\n"` 是两行）。
 * - 行首行尾的空白只削真的行头行尾：头一截前面接着光标前的字时，它前面的空格是一行中间的，不削；末一截后面同理。
 *
 * 编辑区的 ⌘V（`PlainTextManuscript` 的 `onPaste`，走 `execCommand("insertText")`，浏览器撤销栈里是一笔）和工具栏「粘贴」（`VariantAWrite` 的
 * `pasteAtCaret`，一笔草稿）都走这里。拖放进来的不走（照旧 `plainText`）。
 */
export type PasteAround = { before: string; after: string };

export function pastedText(raw: string, around: PasteAround = { before: "", after: "" }): string {
  const text = plainText(raw);
  if (!text.includes("\n")) return text;
  const lines = text.split("\n");
  if (lines.every(isBlankLine)) return "";
  const last = lines.length - 1;
  const atLineStart = isBlankLine(around.before);
  const atLineEnd = isBlankLine(around.after);
  const kept: string[] = [];
  lines.forEach((line, index) => {
    const whole = index === 0 ? around.before + line : index === last ? line + around.after : line;
    if (isBlankLine(whole)) return;
    let trimmed = line;
    if (index > 0 || atLineStart) trimmed = trimmed.replace(LEADING, "");
    if (index < last || atLineEnd) trimmed = trimmed.replace(TRAILING, "");
    kept.push(trimmed);
  });
  return kept.join("\n");
}

/** 选区 `[from, to)` 所在那一行里，选区前那半行、选区后那半行（给 `pastedText` 认头一截、末一截粘完以后是不是空行）。 */
export function lineAround(text: string, from: number, to: number): PasteAround {
  const start = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  const end = text.indexOf("\n", to);
  return { before: text.slice(start, from), after: text.slice(to, end < 0 ? text.length : end) };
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
 * 作者在编辑区里改的那一下**改在哪儿**（EXP-BATCH16 单 36 · R14）：改完以后光标停在 `caret`（打字、回车、粘贴、组完字上屏，光标都停在新字后面；
 * 退格 / 删除停在删掉的那一处），旧版里 `[start, end)` 换成了 `text`——**改动结束在光标上**。
 *
 * ~~只拿两版字剥公共头尾（`textChangeSpan`）~~：「第二段A。」末尾回车和「第三段B。」段首回车，改完的字一模一样，剥出来都是「在第三段段首插了一个
 * 换行」——分不出是哪一种，节拍交界上的那一句就归错了节拍（exp 复现）。光标分得出：前一种停在新空行上，后一种停在「第三段B。」开头。
 *
 * 光标后面那一截字必须原样是旧版的结尾（不是的话光标不在改动末尾：拖放、浏览器自己改了别处……），否则回 `null`，调用方退回剥公共头尾那条路。
 * 一模一样也回 `null`。
 */
export function editEndingAt(before: string, after: string, caret: number): { start: number; end: number; text: string } | null {
  if (before === after || caret < 0 || caret > after.length) return null;
  const tail = after.length - caret;
  if (tail > before.length || before.slice(before.length - tail) !== after.slice(caret)) return null;
  const limit = Math.min(caret, before.length - tail);
  let start = 0;
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  return { start, end: before.length - tail, text: after.slice(start, caret) };
}

/**
 * 外面那一次改字**改了哪几处**（单子 order-fe-editor-r 第二条）：旧版里 `[beforeStart, beforeEnd)` 换成新版里 `[afterStart, afterEnd)`，按先后排、互不
 * 重叠，两处之间的字两版一样。一模一样是空的。
 *
 * ~~整章前后两版剥公共头尾，当成一处~~（`textChangeSpan`）：一次改了两处（全自动替身一步采纳的那一条改写只动了第一段和第三段里的名字），中间那一截
 * 没动的字也算进「被改的那一段」，光标、组到一半的字停在那一截里的，一律被挪到后一处新字的末尾（exp 11-04 R2：「第二段：天色|已晚」→「第三段：
 * 李四|出门」）。
 *
 * 几处是逐字 diff 切出来的：`diff.ts` 的 `diffText`（先按段对齐、只在改过的那几段里逐字比，整章几千字也不慢；改得太碎、太长的那一块它自己整块给，
 * 这里就是一处），不另写一份。
 */
export type TextChangePlace = { beforeStart: number; beforeEnd: number; afterStart: number; afterEnd: number };

export function textChangePlaces(before: string, after: string): TextChangePlace[] {
  const places: TextChangePlace[] = [];
  if (before === after) return places;
  let inBefore = 0;
  let inAfter = 0;
  let open: TextChangePlace | null = null;
  for (const part of diffText(before, after)) {
    if (part.kind === "same") {
      if (open !== null) places.push(open);
      open = null;
      inBefore += part.text.length;
      inAfter += part.text.length;
      continue;
    }
    open ??= { beforeStart: inBefore, beforeEnd: inBefore, afterStart: inAfter, afterEnd: inAfter };
    if (part.kind === "removed") {
      inBefore += part.text.length;
      open.beforeEnd = inBefore;
    } else {
      inAfter += part.text.length;
      open.afterEnd = inAfter;
    }
  }
  if (open !== null) places.push(open);
  return places;
}

/** 剥公共头尾出来的那一段（`textChangeSpan`）当成一处。 */
export function placeOfSpan(span: TextChangeSpan): TextChangePlace {
  return { beforeStart: span.start, beforeEnd: span.beforeEnd, afterStart: span.start, afterEnd: span.afterEnd };
}

/**
 * 旧版里的一个偏移换到新版里（单子 order-fe-editor-b2 第一条），**按每一处分别跟过去**（order-fe-editor-r 第二条）：
 *
 * - 改动在它后面（含正好从它这里开始的插入）：那一处不管它；
 * - 改动在它前面：跟着挪那一处的长度差（前面几处的差都在 `afterEnd − beforeEnd` 里）；
 * - 它落在某一处被改的字里面：放到那一处新字的末尾。
 *
 * `inside` 说的是第三种（选区换算时用：一头落进被改的那一处就收成单个光标）。光标（`PlainTextManuscript` 的 `applyOutsideText`）和组字合并
 * （`mergeTyping`）走这同一个。
 */
export function mapThroughChanges(offset: number, places: readonly TextChangePlace[]): { at: number; inside: boolean } {
  let shift = 0;
  for (const place of places) {
    if (offset <= place.beforeStart) break;
    if (offset < place.beforeEnd) return { at: place.afterEnd, inside: true };
    shift = place.afterEnd - place.beforeEnd;
  }
  return { at: offset + shift, inside: false };
}

/**
 * 外面改了字（`before` → `after`）以后，编辑区里原来的选区换到新版里（`PlainTextManuscript` 的 `applyOutsideText`，`"map"` 那一种）：两头各自按每一处
 * 跟过去（`textChangePlaces` + `mapThroughChanges`）；一头落进被改的字就收成一个光标，放在后一头换到的地方。
 */
export function mapSelection(
  before: string,
  after: string,
  selection: { anchor: number; focus: number },
): { anchor: number; focus: number } {
  const places = textChangePlaces(before, after);
  const start = mapThroughChanges(selection.anchor, places);
  const end = mapThroughChanges(selection.focus, places);
  if (start.inside || end.inside) return { anchor: end.at, focus: end.at };
  return { anchor: start.at, focus: end.at };
}

/**
 * 组字（输入法）那一阵里外面改了这一章（单子第二条）：组字期间编辑区不重铺（重铺会把组字所在的节点删掉，Chromium 丢掉这次组字、不发
 * `compositionend`），等组完了在这里合：作者这一次组进来的字（`base` → `typed`）照样落在外面改完的那一版（`outside`）上。
 *
 * 作者那一笔是一处（组字只在一个地方）；外面那一次按每一处分别算（`textChangePlaces`），换算同光标那一路（`mapThroughChanges`）。作者换掉的那一截
 * （组字前选着一段）要是碰到了外面改的某一处，那一截不再删（它已经不是作者选中时的样子了），组进来的字插在碰到的最后那一处新字的末尾。交回合完的
 * 字，和组进来那几个字后面那一处（光标放那儿）。
 */
export function mergeTyping(base: string, typed: string, outside: string): { text: string; caret: number } {
  const mine = textChangeSpan(base, typed);
  if (mine === null) return { text: outside, caret: -1 };
  const inserted = typed.slice(mine.start, mine.afterEnd);
  const theirs = textChangePlaces(base, outside);
  if (theirs.length === 0) return { text: typed, caret: mine.afterEnd };
  const touched = theirs.filter((place) => mine.start < place.beforeEnd && mine.beforeEnd > place.beforeStart);
  if (touched.length > 0) {
    const at = touched[touched.length - 1].afterEnd;
    return { text: outside.slice(0, at) + inserted + outside.slice(at), caret: at + inserted.length };
  }
  const from = mapThroughChanges(mine.start, theirs);
  const to = mapThroughChanges(mine.beforeEnd, theirs);
  return { text: outside.slice(0, from.at) + inserted + outside.slice(to.at), caret: from.at + inserted.length };
}
