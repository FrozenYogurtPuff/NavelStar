import { memo, useMemo, type CSSProperties, type ReactNode } from "react";
import { mayHoldParagraphRef, ParagraphRefText } from "./paragraphLinks";

/**
 * 协作记录里 agent 那几段字的 markdown。**手写的一个子集，不引依赖。**
 *
 * 作者原话：「协作对话记录中应支持渲染 markdown」。为侧栏一个气泡拉一整套
 * parser + sanitizer 不划算；而且**直接建 React 节点等于根本没有注入面**——走
 * `dangerouslySetInnerHTML` + DOMPurify 那条路，多出来的那层守卫要一直守下去，
 * 守的却是我们自找的洞。子集是可枚举的，所以是可测的。
 *
 * **2026-10-02 补全时仍旧手写**（CONTROL 定）：通用的 CommonMark 解析器（micromark /
 * react-markdown 一类）按「左右侧翼」规则认粗体——收尾的 `**` 前面是标点、后面是汉字
 * 时它认不出来，`**「回声」**的` 就原样露着星号。中文回答里到处是这种写法；这里的
 * 粗体不看侧翼，只看「星号挨着的那一边不是空白」。
 *
 * # 这一份的全部承诺，只有一条
 *
 * **认得出来的标记，只吃掉标记本身那几个字符；认不出来的，一个字符都不动。**
 *
 * 脚注、html 标签（`<br>` 除外）、半截 `**`、setext 标题、缩进代码块……凡是这里没写进
 * 语法表的，一律当普通文字逐字显示。**宁可当纯文本，也不许静默丢掉那一段**——
 * 丢掉的那一段作者永远不会知道自己没读到。`markdown.test.tsx` 里那条「一个字都
 * 不许吞」就是钉这一句的。
 *
 * # 语法表
 *
 * 块级：
 * - `#`~`######` 标题。标签和样子见 `HEADING_TAG` / `HEADING_CLASS`。
 * - 围栏代码块、引用块（`>`）、水平线（`---` `***` `___`）、段落。
 * - 列表：无序（`-` `*` `+`）、有序（`1.` `1)`），**按缩进嵌套**，有序无序可以互相套；
 *   任务列表 `- [ ]` / `- [x]`。怎么判见 `parseList`。
 * - 表格（GFM）：表头行 + 分隔行 + 数据行。怎么判见 `tableStart`，格子数对不上怎么办
 *   见 `parseTable`。
 *
 * 行内：粗体 `**`、斜体 `*`、粗斜体 `***`（粗体里也能套斜体）、删除线 `~~`、行内代码、
 * 链接、`<br>`（`<br/>` `<br />` 同）、反斜杠转义（`\*` `\|` `\#` `\_` `` \` `` ……
 * CommonMark 那一圈 ASCII 标点：显示字符本身，反斜杠吃掉）。
 *
 * ~~**表格这一轮不做**（作者的话里没有，铺开来是另一件事）。~~ 作者 2026-10-02：
 * 「协作中markdown格式，支持渲染表格，支持四级小标题等」。CONTROL 查了三本书的协作记录，
 * 37 段回答里有一张 6 列、带对齐、格子里有粗体的表，`####` 29 处、缩进的子列表 238 行
 * ——原样显示字是没丢，但作者读到的是一堆竖线和井号。所以这一轮做了。
 *
 * **`_` 不做斜体。** `read_setting_card`、`time_point_id` 这种名字在 agent 的话
 * 里到处都是，认 `_` 就会把工具名吃掉半截——正好是这一份最不许发生的那件事。不认
 * 它 = 原样显示，那是这一份的兜底方向。
 *
 * **链接不做成可点的**（这一轮），但**文字和 url 都要显示出来**：吞掉 url 就是丢
 * 信息，而侧栏里一条点不开的链接至少还能让作者自己复制。
 *
 * **星号挨着空白的那一边不算标记**：`3 * 4 * 5` 里的星号是乘号，当成斜体吃掉就丢了字。
 * 开头那颗后面、收尾那颗前面不许是空白；别的（标点、汉字）一律不看。
 *
 * # 两处不适用
 *
 * - **作者自己那句 `round.question` 不渲染。** 他打进去什么，回看的时候就该看到
 *   什么——那是他的输入，不是我们的输出。
 * - 工具名、摘要句那些**是我们自己写的字**，不是 agent 的自由文本，不过这一遍；「过程」
 *   里那段送给 AI 的原文也不过。
 *
 * # 「整行都是标记」的两处
 *
 * 水平线。`---` 那一行渲染出来是一条线，字面上一个字符都不剩——它本来就没有内容。
 * 表格的分隔行同理：它说的是「这几列怎么对齐」，画出来就是对齐本身。
 * ~~有序列表的序号同理由 `<ol>` 自己数，源文里写 `3.` 画出来是「1.」。~~ 那是吞信息：
 * 原文从 3 数起，`<ol start>` 就从 3 数起（之后各项照 `<ol>` 往下数，同 CommonMark）。
 * 除这两处外，吃掉的只有标记字符本身。
 */

type Level = 1 | 2 | 3 | 4 | 5 | 6;
/** 表格一列怎么对齐。`null` 是分隔行里没写冒号（`---`），照默认靠左。 */
type Align = "left" | "center" | "right" | null;

type ListItem = {
  /** `- [ ]` 是 `false`，`- [x]` 是 `true`，普通的一项是 `null`。 */
  task: boolean | null;
  /** 这一项里按先后摆的几样：正文（含续行）和套在里面的列表。 */
  parts: ItemPart[];
};
type ItemPart = { kind: "text"; text: string } | { kind: "list"; list: ListBlock };
type ListBlock = { kind: "list"; ordered: boolean; start: number; items: ListItem[] };

type Block =
  | { kind: "heading"; level: Level; text: string }
  /** `closed`：收尾那道栅栏在不在（认不认 Markdown 只认合上的那种，`markdownDetect.ts`）。画法不看它。 */
  | { kind: "code"; lang: string; lines: string[]; closed: boolean }
  | { kind: "quote"; lines: string[] }
  | ListBlock
  | { kind: "table"; aligns: Align[]; head: string[]; rows: string[][] }
  | { kind: "rule" }
  | { kind: "para"; lines: string[] };

const FENCE = /^\s*```(.*)$/;
const FENCE_END = /^\s*```\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE = /^\s*>/;
/** 列表项：缩进、记号（`-` `*` `+` 或 `数字.` `数字)`）、正文。 */
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;
/** 分隔行的一格：`---` `:---` `:---:` `---:`。 */
const DELIMITER_CELL = /^(:?)-+(:?)$/;

/** 比上一层多缩进这么多列，就算套在它里面（单子：2 个空格起算）。 */
const NEST_STEP = 2;

/** 缩进有多少列。tab 跳到下一个 4 的倍数（CommonMark 的 tab stop），所以一个 tab 也够一层。 */
function indentOf(whitespace: string): number {
  let column = 0;
  for (const char of whitespace) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

type ItemLine = { indent: number; ordered: boolean; start: number; text: string };

function listItem(line: string): ItemLine | null {
  const match = LIST_ITEM.exec(line);
  if (match === null) return null;
  const ordered = /^\d/.test(match[2]);
  return {
    indent: indentOf(match[1]),
    ordered,
    start: ordered ? Number.parseInt(match[2], 10) : 1,
    text: match[3],
  };
}

/**
 * 按没转义的 `|` 把一行切成格子；一根没转义的 `|` 都没有就不是表格的一行（`null`）。
 *
 * 首尾那一根可有可无。`\|` 是格子里的竖线，不是分隔——切的时候反斜杠连同它后面那个字符
 * 一起跳过（所以 `\\|` 是一个反斜杠加一根分隔线），转义本身留给行内那一遍去吃。
 */
function splitRow(line: string): string[] | null {
  const text = line.trim();
  const cells: string[] = [];
  let cell = "";
  let pipes = 0;
  let lastPipe = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\" && i + 1 < text.length) {
      cell += text[i] + text[i + 1];
      i += 1;
      continue;
    }
    if (text[i] === "|") {
      cells.push(cell);
      cell = "";
      pipes += 1;
      lastPipe = i;
      continue;
    }
    cell += text[i];
  }
  if (pipes === 0) return null;
  cells.push(cell);
  if (text.startsWith("|")) cells.shift();
  if (lastPipe === text.length - 1) cells.pop();
  return cells.map((one) => one.trim());
}

/**
 * 第 `i` 行是不是一张表的表头：这一行有没转义的 `|`，下一行是分隔行，**两行格子数一样**。
 *
 * 列数对不上就不是表格（单子），两行都按原文显示——那时候分不清作者想要几列，猜错了比
 * 不画难看。
 */
function tableStart(lines: readonly string[], i: number): { head: string[]; aligns: Align[] } | null {
  if (i + 1 >= lines.length) return null;
  const head = splitRow(lines[i]);
  const delimiter = splitRow(lines[i + 1]);
  if (head === null || delimiter === null || head.length === 0) return null;
  if (delimiter.length !== head.length) return null;
  const aligns: Align[] = [];
  for (const cell of delimiter) {
    const match = DELIMITER_CELL.exec(cell);
    if (match === null) return null;
    const left = match[1] === ":";
    const right = match[2] === ":";
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return { head, aligns };
}

/** 除表格以外的块头。表格的数据行往下吞的时候看着它停（表格自己的表头不算：数据行里那一行只是又一行）。 */
function startsOtherBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line)
  );
}

/**
 * 第 `i` 行是不是某个块的开头。
 *
 * 段落往下吞行的时候要看着它停：不看的话「一段话紧接着一个列表」会被整个吞成一段，
 * 列表那几行的 `-` 就成了正文里的横杠——**字没丢，但摆错了地方**。表格要往下多看一行
 * （分隔行），所以这里拿的是整份行和下标。
 */
function startsBlock(lines: readonly string[], i: number): boolean {
  return startsOtherBlock(lines[i]) || tableStart(lines, i) !== null;
}

/**
 * 表格。数据行一直吞到空行、别的块头、或者一行里一根没转义的 `|` 都没有为止（GFM 会把那一行
 * 也算成一行表格；这里交回去当段落——一行没有竖线的字被塞进第一格，作者读着更别扭）。
 *
 * **格子数和表头对不上**：少的补空格子；**多出来的不丢，照样各占一格**——这张表画成最宽那一行
 * 那么多列，表头和短的行在后面补空格子。GFM 的规矩是多的直接扔掉，那正是这一份最不许的事；
 * 并进最后一格也行，但那样一格里会混着本该分开的两样东西，还得替它补回一根竖线。多出来的那几列
 * 没有对齐信息，靠左。
 */
function parseTable(
  lines: readonly string[],
  i: number,
  start: { head: string[]; aligns: Align[] },
): { block: Block; next: number } {
  const rows: string[][] = [];
  let j = i + 2;
  while (j < lines.length && lines[j].trim() !== "" && !startsOtherBlock(lines[j])) {
    const cells = splitRow(lines[j]);
    if (cells === null) break;
    rows.push(cells);
    j += 1;
  }
  const columns = Math.max(start.head.length, ...rows.map((row) => row.length));
  const pad = <T,>(cells: readonly T[], fill: T): T[] => [
    ...cells,
    ...Array.from({ length: columns - cells.length }, () => fill),
  ];
  return {
    block: {
      kind: "table",
      aligns: pad(start.aligns, null),
      head: pad(start.head, ""),
      rows: rows.map((row) => pad(row, "")),
    },
    next: j,
  };
}

function itemOf(text: string): ListItem {
  const task = TASK.exec(text);
  if (task !== null) {
    return { task: task[1] !== " ", parts: [{ kind: "text", text: task[2] ?? "" }] };
  }
  return { task: null, parts: [{ kind: "text", text }] };
}

function newList(line: ItemLine): ListBlock {
  return { kind: "list", ordered: line.ordered, start: line.start, items: [itemOf(line.text)] };
}

/** 往一项的正文后面接一行（续行）。正文后面已经套了列表的，另起一段正文。 */
function appendLine(item: ListItem, line: string, newParagraph: boolean) {
  const last = item.parts[item.parts.length - 1];
  if (!newParagraph && last?.kind === "text") {
    last.text = last.text === "" ? line : `${last.text}\n${line}`;
    return;
  }
  item.parts.push({ kind: "text", text: line });
}

/**
 * 一整份列表，连同套在里面的。
 *
 * **怎么判嵌套**：每一层记着它那几项的记号在第几列（`indent`，tab 按 tab stop 折成列）。下一项
 * 比当前这一层**多缩进 `NEST_STEP`（2）列或更多**，就套进当前这一层最后一项里（`-` 下面跟两个
 * 空格、`1.` 下面跟三个空格都常见，两种都够）；只多一列的仍算同一层。缩进回到哪一层就接在哪一层
 * 后面。比最外那一层还浅，这份列表到此为止。
 *
 * - 同一层里有序、无序换了，是另起一份列表（CommonMark 同）；套在里面的就在同一项里另起一份。
 * - 列表项下一行**没有列表记号、也不是别的块的开头**，是这一项的续行，接在最里面那一项后面。
 * - 空行不一定断开：下一行不空的要是还接得上（缩进不比最外层浅的列表项；或者缩进到了某一层
 *   正文那一列的字，是那一项的另一段），就接着走——回答里「每个方案之间空一行、下面套理由」
 *   很常见，空一行就断开的话子列表全被拍平到最外层。
 */
function parseList(lines: readonly string[], start: number): { block: ListBlock; next: number } {
  const first = listItem(lines[start]);
  if (first === null) throw new Error("parseList 只从列表项开始");
  const root = newList(first);
  const stack: { list: ListBlock; indent: number }[] = [{ list: root, indent: first.indent }];
  const top = () => stack[stack.length - 1];
  const lastItem = (list: ListBlock) => list.items[list.items.length - 1];

  let i = start + 1;
  let afterBlank = false;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === "") j += 1;
      if (j >= lines.length) break;
      const next = listItem(lines[j]);
      const fits =
        next !== null
          ? next.indent >= first.indent &&
            (next.indent >= first.indent + NEST_STEP || next.ordered === root.ordered)
          : !startsBlock(lines, j) && indentOf(/^[ \t]*/.exec(lines[j])![0]) >= first.indent + NEST_STEP;
      if (!fits) break;
      i = j;
      afterBlank = true;
      continue;
    }

    const item = listItem(line);
    if (item !== null) {
      if (item.indent < first.indent) break;
      while (stack.length > 1 && item.indent < top().indent) stack.pop();
      const frame = top();
      if (item.indent >= frame.indent + NEST_STEP) {
        const parent = lastItem(frame.list);
        const last = parent.parts[parent.parts.length - 1];
        if (last?.kind === "list" && last.list.ordered === item.ordered) {
          last.list.items.push(itemOf(item.text));
          stack.push({ list: last.list, indent: item.indent });
        } else {
          const list = newList(item);
          parent.parts.push({ kind: "list", list });
          stack.push({ list, indent: item.indent });
        }
      } else if (item.ordered === frame.list.ordered) {
        frame.list.items.push(itemOf(item.text));
      } else {
        if (stack.length === 1) break;
        stack.pop();
        const list = newList(item);
        lastItem(top().list).parts.push({ kind: "list", list });
        stack.push({ list, indent: item.indent });
      }
      afterBlank = false;
      i += 1;
      continue;
    }

    if (startsBlock(lines, i)) break;
    const text = line.trim();
    if (afterBlank) {
      // 空行之后的续行认缩进：接到缩进够得着的最里面那一层。
      const indent = indentOf(/^[ \t]*/.exec(line)![0]);
      while (stack.length > 1 && indent < top().indent + NEST_STEP) stack.pop();
      appendLine(lastItem(top().list), text, true);
    } else {
      appendLine(lastItem(top().list), text, false);
    }
    afterBlank = false;
    i += 1;
  }
  return { block: root, next: i };
}

function parse(source: string): Block[] {
  const lines = source.split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_END.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      // 没有收尾那道栅栏也照样成块：半截的围栏是 agent 写了一半，把它后面所有的
      // 字当代码显示，总比整段消失强。收尾在的时候把它吃掉。
      const closed = i < lines.length;
      if (closed) i += 1;
      blocks.push({ kind: "code", lang: fence[1].trim(), lines: body, closed });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      blocks.push({
        kind: "heading",
        level: heading[1].length as Level,
        text: heading[2],
      });
      i += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", lines: body });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const list = parseList(lines, i);
      blocks.push(list.block);
      i = list.next;
      continue;
    }

    const table = tableStart(lines, i);
    if (table !== null) {
      const parsed = parseTable(lines, i, table);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const body: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && (body.length === 0 || !startsBlock(lines, i))) {
      body.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: "para", lines: body });
  }
  return blocks;
}

const CODE_INLINE = /^`([^`\n]+)`/;
const LINK = /^\[([^\]\n]*)\]\(([^)\s]*)\)/;
const BREAK = /^<br\s*\/?>/i;
/** 反斜杠能转义的：CommonMark 那一圈 ASCII 标点。别的字前面的反斜杠原样留着（`C:\Users`）。 */
const ESCAPABLE = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

/** 找收尾时整段跳过的东西：转义（`\*` 不是标记）和行内代码（`` `**` `` 里的星号是代码）。 */
function skipOpaque(text: string, k: number): number | null {
  if (text[k] === "\\" && k + 1 < text.length && ESCAPABLE.includes(text[k + 1])) return k + 2;
  if (text[k] === "`") {
    const code = CODE_INLINE.exec(text.slice(k));
    if (code !== null) return k + code[0].length;
  }
  return null;
}

type Span = { inner: [number, number]; end: number };

/**
 * `i` 上的 `**` 收在哪。
 *
 * **不看左右侧翼**：收尾那对星号前面是标点、后面是汉字（`**「回声」**的`）照样收——见文件头。
 * 只要求开头那对后面、收尾那对前面不是空白，里面不空。不跨行。
 *
 * 收尾是 `***` 时看里面有没有落单的斜体还开着：开着就是「斜体收尾 + 粗体收尾」
 * （`**粗*斜***`、`***粗斜***`），没开着就是「粗体收尾 + 一颗字面的星」。
 *
 * 星号按「一串」看：开头那一串后面、收尾那一串前面挨着空白，整串都不算（`** 2 **`）。
 */
function strongSpan(text: string, i: number): Span | null {
  let lead = 0;
  while (text[i + lead] === "*") lead += 1;
  if (isSpace(text[i + lead])) return null;
  const open = i + 2;
  let singles = 0;
  let k = open;
  while (k < text.length && text[k] !== "\n") {
    const skipped = skipOpaque(text, k);
    if (skipped !== null) {
      k = skipped;
      continue;
    }
    if (text[k] !== "*") {
      k += 1;
      continue;
    }
    let run = 0;
    while (text[k + run] === "*") run += 1;
    if (run >= 2 && k > open && !isSpace(text[k - 1])) {
      const close = run >= 3 && singles % 2 === 1 ? k + 1 : k;
      return { inner: [open, close], end: close + 2 };
    }
    if (run === 1) singles += 1;
    k += run;
  }
  return null;
}

/**
 * `i` 上的单个 `*` 收在哪。里面整对的 `**…**` 跳过去（斜体里套粗体）。
 *
 * 斜体只从一串星的**最后一颗**开（前面几颗配粗体没配上，已经当字推出去了）：`**甲*` 是一颗字面的星
 * 加斜体的「甲」，不是把第二颗星包进斜体里。收尾同粗体：那一串前面挨着空白就整串跳过。
 */
function emSpan(text: string, i: number): Span | null {
  const open = i + 1;
  if (text[open] === "*" || isSpace(text[open])) return null;
  let k = open;
  while (k < text.length && text[k] !== "\n") {
    const skipped = skipOpaque(text, k);
    if (skipped !== null) {
      k = skipped;
      continue;
    }
    if (text[k] !== "*") {
      k += 1;
      continue;
    }
    if (text[k + 1] === "*") {
      const strong = strongSpan(text, k);
      if (strong !== null) {
        k = strong.end;
        continue;
      }
    }
    if (!isSpace(text[k - 1])) return { inner: [open, k], end: k + 1 };
    while (text[k] === "*") k += 1;
  }
  return null;
}

/** `i` 上的 `~~` 收在哪。规矩同粗体：挨着空白的那一边不算，不跨行。 */
function delSpan(text: string, i: number): Span | null {
  const open = i + 2;
  if (isSpace(text[open])) return null;
  let k = open;
  while (k < text.length && text[k] !== "\n") {
    const skipped = skipOpaque(text, k);
    if (skipped !== null) {
      k = skipped;
      continue;
    }
    if (text.startsWith("~~", k) && k > open && !isSpace(text[k - 1])) {
      return { inner: [open, k], end: k + 2 };
    }
    k += 1;
  }
  return null;
}

/**
 * 行内那一遍认哪几样（MDFIELDS，作者 11-22：参考资料 / 笔记 / 设定卡描述认出是 Markdown 就按 Markdown 画）。
 *
 * - `breaks`：认不认 `<br>`。协作回答哪里都认；那三格只在**表格格子里**认（模型在格子里换行只能这么写，格子外面要换行直接回车），
 *   别处的 `<br>` 照原样显示——那三格是作者的字，「原始 HTML 不画」（单子口径 2）。
 * - `refs`：普通字里的「第N章第a—b段」挂不挂成跳到正文的链接（`ParagraphRefText`）。只在协作回答里挂：那三格单子说的是「按 Markdown
 *   显示」，没说要链接，而且平时点那一格是要改字。
 */
type InlineMode = { readonly breaks: boolean; readonly refs: boolean };
const ANSWER: InlineMode = { breaks: true, refs: true };
const FIELD_TEXT: InlineMode = { breaks: false, refs: false };
const FIELD_CELL: InlineMode = { breaks: true, refs: false };

/**
 * 一段文字里的行内标记。
 *
 * 顺序是承重的：**先转义**（`\*` 后面那颗星不是标记），**再代码**（`` `**x**` `` 里的
 * 星号是代码的一部分，不是粗体），再 `<br>`、链接、删除线、粗体，最后斜体（`**` 必须先于
 * `*` 试，否则粗体会被拆成两个空斜体）。
 *
 * 每一步只在**完整配对**时才吃字符；配不上就把当前这一个字符原样推进缓冲区往下
 * 走。所以「半截 `**`」自动就是逐字显示——不是特判出来的，是这套走法的结果。
 */
function inline(text: string, mode: InlineMode = ANSWER): ReactNode[] {
  const out: ReactNode[] = [];
  let buffer = "";
  let i = 0;
  let key = 0;
  const flush = () => {
    if (buffer !== "") {
      /*
        普通字里的「第N章第a—b段」画成跳到正文的链接（作者 10-21 转来的使用意见第 7 条，`paragraphLinks.tsx`）：只在这一截字里有「第…章」「段」时才
        交过去，别的照旧原样出字；认不出、章不在书里、没挂 `ParagraphLinkHost` 的时候它也是原样出字——一个字符都不动，同这一份的承诺。行内代码、
        链接的网址不走这里，所以那里面的不认。
      */
      out.push(mode.refs && mayHoldParagraphRef(buffer) ? <ParagraphRefText key={key++} text={buffer} /> : buffer);
      buffer = "";
    }
  };
  while (i < text.length) {
    const rest = text.slice(i);

    if (text[i] === "\\" && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    const code = CODE_INLINE.exec(rest);
    if (code !== null) {
      flush();
      out.push(
        <code
          key={key++}
          className="rounded bg-(color:--c-f2ede6) px-1 font-mono text-[0.92em] text-(color:--c-75695f)"
        >
          {code[1]}
        </code>,
      );
      i += code[0].length;
      continue;
    }

    const lineBreak = mode.breaks ? BREAK.exec(rest) : null;
    if (lineBreak !== null) {
      flush();
      out.push(<br key={key++} />);
      i += lineBreak[0].length;
      continue;
    }

    const link = LINK.exec(rest);
    if (link !== null) {
      flush();
      // 不可点，但两半都在。空的方括号（`[](url)`）只剩 url，那也是原文的全部内容。
      out.push(
        <span key={key++}>
          {link[1]}
          {link[1] === "" ? "" : " "}
          <span className="break-all text-[0.92em] text-(color:--c-a0958a)">{link[2]}</span>
        </span>,
      );
      i += link[0].length;
      continue;
    }

    const del = rest.startsWith("~~") ? delSpan(text, i) : null;
    if (del !== null) {
      flush();
      out.push(<del key={key++}>{inline(text.slice(...del.inner), mode)}</del>);
      i = del.end;
      continue;
    }

    const strong = rest.startsWith("**") ? strongSpan(text, i) : null;
    if (strong !== null) {
      flush();
      out.push(
        <strong key={key++} className={STRONG_CLASS}>
          {inline(text.slice(...strong.inner), mode)}
        </strong>,
      );
      i = strong.end;
      continue;
    }

    const em = text[i] === "*" ? emSpan(text, i) : null;
    if (em !== null) {
      flush();
      out.push(
        <em key={key++} className="italic">
          {inline(text.slice(...em.inner), mode)}
        </em>,
      );
      i = em.end;
      continue;
    }

    buffer += text[i];
    i += 1;
  }
  flush();
  return out;
}

/**
 * 标题一律落在 `h4`~`h6`：面板自己那几个标题在 `h4` 上，agent 的字不该压过它们。
 *
 * 六级只有三个标签可用，按回答里**真用的那几级**分：`###` 下面套 `####` 是最常见的写法
 * （CONTROL 查的三本书里 `####` 29 处，都在 `###` 底下），让这两级落在不同的标签上——`#`、
 * `##` 合用 `h4`，`###` 是 `h5`，`####`~`######` 是 `h6`（HTML 没有 `h7`）。屏幕上的层次
 * 不靠标签，靠 `HEADING_CLASS`。
 */
const HEADING_TAG = { 1: "h4", 2: "h4", 3: "h5", 4: "h6", 5: "h6", 6: "h6" } as const;
/**
 * 每一级的样子。字号是外面那一层的 `em` 倍数（回答 13px、思考 12px 共用一份），**没有一级比正文小**：
 * 1–3 级一级小一档，4 级和正文一样大、靠字重分出来（半粗；~~正文里的粗体是 `font-medium`，比它细一档~~，正文里的粗体 12-09 起也是半粗，见 `STRONG_CLASS`，
 * 标题靠单独成行、上面留空和粗体分开）；
 * 5、6 级照单子和 4 级同一档。
 */
const HEADING_CLASS: Record<Level, string> = {
  1: "mt-3 text-[1.3em] font-semibold leading-snug text-(color:--c-3f4844)",
  2: "mt-3 text-[1.2em] font-semibold leading-snug text-(color:--c-3f4844)",
  3: "mt-2.5 text-[1.1em] font-semibold text-(color:--c-3f4844)",
  4: "mt-2 font-semibold text-(color:--c-3f4844)",
  5: "mt-2 font-semibold text-(color:--c-3f4844)",
  6: "mt-2 font-semibold text-(color:--c-3f4844)",
};

/**
 * 粗体（`**…**`）的样子：**半粗（600），字色跟着外面那一层走**（SHELFSEARCHBOLD 第 3 条，作者 12-09 批：「粗体看不清」）。
 *
 * ~~`font-medium text-(color:--c-3f4844)`~~——两样叠在一起看不出来：
 * - 字重给得太轻。中文字是自托管的 Noto Sans SC 可变字体（`main.tsx`），400 到 900 每一档都真画得出来；500 比正文的 400 笔画只粗一点点，
 *   13px 的中文里几乎看不出（英文字母还勉强，汉字笔画密，差一点就糊在一起）。字体栈里不缺这个字重，是给的那一档本来就轻。
 * - 字色比正文还淡。协作栏回答的字是 `#3f3934`，粗体另给了一档 `#3f4844`（偏青、亮一点）；深色主题里两样换算出来也是粗体那一档更暗。粗了一点、
 *   又淡了一点，抵掉了。
 *
 * 所以：字重给到 600（标题那几级同一档；同一段字里加粗要一眼看出来，标题靠单独成行和上面的空分出来），字色不另给——跟着外面那一层（回答、思考、
 * 设定卡格子、「关于」里的更新说明各有各的墨色，粗体照样比它所在那一段重，不会比它淡）。`collab-bold.spec.ts` 截图数字的像素量过修之前和修之后。
 */
const STRONG_CLASS = "font-semibold";

/** 套几层用什么点：最外层实心圆，往里空心圆、方块（同浏览器默认，只是这里每层都写明）。 */
const BULLET_STYLE = ["list-disc", "list-[circle]", "list-[square]"] as const;

function renderList(list: ListBlock, depth: number, key: number, field = false): ReactNode {
  const mode = field ? FIELD_TEXT : ANSWER;
  const items = list.items.map((item, index) => (
    <li
      key={index}
      className={`whitespace-pre-wrap ${item.task === null ? "" : "list-none"}`}
    >
      {item.task !== null && (
        // 不能点：这一份只负责把原文画出来，勾不勾是 agent 写下的，不是作者在这里改的。
        <input
          type="checkbox"
          checked={item.task}
          readOnly
          disabled
          className="mr-1.5 -ml-5 align-[-2px]"
        />
      )}
      {item.parts.map((part, at) =>
        part.kind === "list" ? (
          renderList(part.list, depth + 1, at, field)
        ) : at === 0 ? (
          <span key={at}>{inline(part.text, mode)}</span>
        ) : (
          <div key={at} className="mt-1">
            {inline(part.text, mode)}
          </div>
        ),
      )}
    </li>
  ));
  const spacing = depth === 0 ? "mt-1.5" : "mt-0.5";
  return list.ordered ? (
    <ol key={key} start={list.start} className={`${spacing} list-decimal space-y-0.5 pl-5`}>
      {items}
    </ol>
  ) : (
    <ul
      key={key}
      className={`${spacing} ${BULLET_STYLE[Math.min(depth, BULLET_STYLE.length - 1)]} space-y-0.5 pl-5`}
    >
      {items}
    </ul>
  );
}

const ALIGN_STYLE: Record<Exclude<Align, null>, CSSProperties> = {
  left: { textAlign: "left" },
  center: { textAlign: "center" },
  right: { textAlign: "right" },
};

/** 表格一格的框、格子里那一块的宽（至少 5 个字、最多 16 个字，见 `renderTable` 头上）。按块比那一份画表格也用它（`markdownDiff.tsx`）。 */
export const TABLE_CELL = "border border-(color:--c-cdbfb0) px-2 py-1 align-top";
export const TABLE_CELL_BODY = "min-w-[5em] max-w-[16em] break-words";
/**
 * 那三格里的表格（`MarkdownField`）：字号同回答里小一档，**行距跟着那一页走**（`leading-[1.6]`，不写死 20px）——资料正文是 19px，写死
 * `leading-5` 一行字挤得上下贴着。
 */
export const FIELD_TABLE = "border-collapse text-[0.92em] leading-[1.6]";
/** 引用块（同回答里那一份）。 */
export const QUOTE_CLASS = "mt-1.5 whitespace-pre-wrap border-l-2 border-(color:--c-ded5ca) pl-2 text-(color:--c-a0958a)";
const CODE_PRE = "overflow-x-auto rounded-lg bg-(color:--c-f2ede6) p-2 font-mono text-[0.92em] text-(color:--c-75695f)";
/** 那三格里的围栏代码：行距跟着那一页走（同 `FIELD_TABLE`）。 */
export const FIELD_CODE = `${CODE_PRE} leading-[1.6]`;
/** 那三格里的一段：段与段之间的空由外面那一层给（`MarkdownField` 的 `fieldBlockGap`），这里不另加。 */
const FIELD_PARA = "whitespace-pre-wrap";

/**
 * 表格。侧栏最窄 260px，6 列挤进去每格不到两个字——所以**表格在自己的容器里横着滚**，页面
 * 不滚：外面那一层 `overflow-x-auto` 就够。~~再加 `contain: inline-size` + `max-w-full`，
 * 免得宽表顺着 flex 的最小宽度把侧栏撑出窗口~~：量过不会撑——两样都拆掉，侧栏 316 / 260、
 * 换到中间 288 宽时页面和外面每一层照旧不横滚（`e2e/collab-markdown.spec.ts` 两条）。
 *
 * 每格至少 5 个字宽（不然 6 列在侧栏里挤成一格一两个字，也就不滚了）、最多 16 个字宽，再长的
 * 折行。字号小一档（同行内代码），表头一层底色。边框比引用块那条线深一档：浮窗半透明压在上面时
 * 还看得清（`.tmp/collab-markdown/3-…` 那张截图）。
 */
function renderTable(block: Extract<Block, { kind: "table" }>, key: number, field = false): ReactNode {
  const cell = TABLE_CELL;
  const body = (text: string) => (
    <div className={TABLE_CELL_BODY}>{inline(text.replace(/\\\|/g, "|"), field ? FIELD_CELL : ANSWER)}</div>
  );
  const align = (column: number) => {
    const one = block.aligns[column];
    return one === null ? undefined : ALIGN_STYLE[one];
  };
  return (
    <div key={key} className="mt-1.5 overflow-x-auto">
      <table className={field ? FIELD_TABLE : "border-collapse text-[0.92em] leading-5"}>
        <thead>
          <tr>
            {block.head.map((text, column) => (
              <th
                key={column}
                style={align(column)}
                className={`${cell} bg-(color:--c-f2ede6) text-left font-medium text-(color:--c-3f4844)`}
              >
                {body(text)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, at) => (
            <tr key={at}>
              {row.map((text, column) => (
                <td key={column} style={align(column)} className={`${cell} text-left`}>
                  {body(text)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderBlock(block: Block, key: number, field = false): ReactNode {
  const mode = field ? FIELD_TEXT : ANSWER;
  if (block.kind === "heading") {
    const Tag = HEADING_TAG[block.level];
    return (
      <Tag key={key} className={HEADING_CLASS[block.level]}>
        {inline(block.text, mode)}
      </Tag>
    );
  }
  if (block.kind === "code") {
    return (
      <div key={key} className="mt-1.5">
        {/*
          围栏后面那个语言标记也要留在屏幕上。吞掉它是丢信息，而且「这段是什么语言」
          恰好是围栏块唯一带的元信息。
        */}
        {block.lang !== "" && (
          <div className="text-[0.9em] text-(color:--c-a0958a)">{block.lang}</div>
        )}
        <pre className={field ? FIELD_CODE : `${CODE_PRE} leading-5`}>
          {block.lines.join("\n")}
        </pre>
      </div>
    );
  }
  if (block.kind === "quote") {
    return (
      <blockquote key={key} className={QUOTE_CLASS}>
        {inline(block.lines.join("\n"), mode)}
      </blockquote>
    );
  }
  if (block.kind === "list") return renderList(block, 0, key, field);
  if (block.kind === "table") return renderTable(block, key, field);
  if (block.kind === "rule") {
    return <hr key={key} className="my-2 border-t border-(color:--c-ece5dc)" />;
  }
  return (
    <p key={key} className={field ? FIELD_PARA : "mt-1 whitespace-pre-wrap"}>
      {inline(block.lines.join("\n"), mode)}
    </p>
  );
}

/**
 * 把一段 markdown 画成 React 节点。
 *
 * 字号和颜色**由外面那一层给**：同一份渲染器要同时用在回答正文（13px，深）和思考
 * 正文（12px，浅）上，两处只差一个容器 class。所以这里只管粗细、边框、间距。
 */
/**
 * **同一段字不重画、不重新解析**（EXP-BATCH2 单 5 · M4，exp W8）：协作记录那几轮跟着作者每打一个字重画，~~每一轮每次重新解析一遍~~——几十轮的对话
 * 每打一个字就是几十次解析。只吃 `text`，同一段字画出来一样。
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parse(text).map((block, index) => renderBlock(block, index)), [text]);
  return <>{blocks}</>;
});

/**
 * 一段 markdown **画出来以后**的纯文字（AI 回答底下那颗「复制」，单子 order-fe-copy-everywhere 第 4 条：「显示出来的文字，Markdown 渲染后的纯文本，段落之间
 * 空一行」）。走的是**同一份**解析（`parse`）和同一套行内规矩（`inlinePlain` 照 `inline` 的次序）：画出来吃掉的标记这里也吃掉，画出来照原样显示的
 * （半截 `**`、`_`、认不出的写法）这里也照原样留着——两边说的是同一件事，不会一边吞了字另一边没吞。
 *
 * - 块与块之间空一行；标题、段落、引用块只留字（`#`、`>` 吃掉）；代码块照原样一行一行；水平线没有字，不出。
 * - 列表一项一行：有序的照画出来的序号（「3. 」起），无序的「• 」，任务列表「☐ 」/「☑ 」；套一层缩进两格。
 * - 表格一行一行，格与格之间一个制表符（贴进表格软件里还是一格一格）。
 * - 链接同画出来的样子：文字、空格、网址。`<br>` 是换行。
 */
export function markdownPlainText(text: string): string {
  return parse(text)
    .map(blockPlain)
    .filter((block) => block !== "")
    .join("\n\n");
}

function blockPlain(block: Block): string {
  switch (block.kind) {
    case "heading":
      return inlinePlain(block.text);
    case "code":
      return block.lines.join("\n");
    case "quote":
      return inlinePlain(block.lines.join("\n"));
    case "list":
      return listPlain(block, 0).join("\n");
    case "table":
      return [block.head, ...block.rows].map((row) => row.map((cell) => inlinePlain(cell.replace(/\\\|/g, "|"))).join("\t")).join("\n");
    case "rule":
      return "";
    case "para":
      return inlinePlain(block.lines.join("\n"));
  }
}

function listPlain(list: ListBlock, depth: number): string[] {
  const pad = "  ".repeat(depth);
  return list.items.flatMap((item, index) => {
    const mark = item.task !== null ? (item.task ? "☑ " : "☐ ") : list.ordered ? `${list.start + index}. ` : "• ";
    return item.parts.flatMap((part, at) =>
      part.kind === "list" ? listPlain(part.list, depth + 1) : [`${pad}${at === 0 ? mark : "  "}${inlinePlain(part.text)}`],
    );
  });
}

/** 一段字里的行内标记吃掉以后剩下的字。次序、配对规矩同 `inline`（那里写了为什么是这个次序）。 */
function inlinePlain(text: string, breaks = true): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    if (text[i] === "\\" && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      out += text[i + 1];
      i += 2;
      continue;
    }
    const code = CODE_INLINE.exec(rest);
    if (code !== null) {
      out += code[1];
      i += code[0].length;
      continue;
    }
    const lineBreak = breaks ? BREAK.exec(rest) : null;
    if (lineBreak !== null) {
      out += "\n";
      i += lineBreak[0].length;
      continue;
    }
    const link = LINK.exec(rest);
    if (link !== null) {
      out += `${link[1]}${link[1] === "" ? "" : " "}${link[2]}`;
      i += link[0].length;
      continue;
    }
    const span =
      (rest.startsWith("~~") ? delSpan(text, i) : null) ??
      (rest.startsWith("**") ? strongSpan(text, i) : null) ??
      (text[i] === "*" ? emSpan(text, i) : null);
    if (span !== null) {
      out += inlinePlain(text.slice(...span.inner), breaks);
      i = span.end;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/* ==========================================================================
 * 参考资料正文 / 笔记正文 / 设定卡描述（MDFIELDS，作者 11-22）
 * ========================================================================== */

/** 解析出来的一块（认法 `markdownDetect.ts`、按块比 `markdownDiff.tsx` 拿它）。 */
export type MarkdownBlock = Block;
export type MarkdownListBlock = ListBlock;
export type MarkdownListItem = ListItem;
export type MarkdownLevel = Level;

/** 同 `Markdown` 画的那一份解析：认法、按块比和画法看到的是同一串块，认出一张表就画得出那一张表。 */
export function markdownBlocks(source: string): MarkdownBlock[] {
  return parse(source);
}

/** 标题那一级落在哪个标签、什么样子（同 `renderBlock`）：按块比那一份画改了字的标题用。 */
export function headingLook(level: Level): { tag: "h4" | "h5" | "h6"; className: string } {
  return { tag: HEADING_TAG[level], className: HEADING_CLASS[level] };
}

/**
 * 那三格里一截字画出来以后的纯文字（按块比在改了的那一块里逐字标，比的是这一份，不是带星号的原文）。`inCell`：表格格子里，`<br>` 算换行；
 * 别处的 `<br>` 照原样是字（同画法）。
 */
export function fieldInlinePlain(text: string, inCell: boolean): string {
  return inlinePlain(inCell ? text.replace(/\\\|/g, "|") : text, inCell);
}

/** 那三格里一截字的行内标记画出来（`inCell`：表格格子里，认 `<br>`）。按块比那一份画没改的列表项、表格格子用。 */
export function renderFieldInline(text: string, inCell: boolean): ReactNode[] {
  return inline(inCell ? text.replace(/\\\|/g, "|") : text, inCell ? FIELD_CELL : FIELD_TEXT);
}

/** 那三格里一块画成什么（同 `MarkdownField` 里那一块）：按块比那一份没改的块原样画。 */
export function renderFieldBlock(block: MarkdownBlock, key: number): ReactNode {
  return renderBlock(block, key, true);
}

/** 块与块之间空多少（那三格）：标题上面多空一点，同正文里另起一节。块里面自己那一层的上边距不要（`[&>*]:mt-0`），空只由这里给。 */
export function fieldBlockGap(block: MarkdownBlock, first: boolean): string {
  if (first) return "[&>*]:mt-0";
  return `${block.kind === "heading" ? "mt-[1em]" : "mt-[0.6em]"} [&>*]:mt-0`;
}

/**
 * 参考资料正文、笔记正文、设定卡描述认出是 Markdown 时那一格的样子（作者 11-22；单子 order-markdown-fields 口径 2）。
 *
 * - **同一份解析、同一套画法**（同 `Markdown`），只差两样（`InlineMode`）：`<br>` 只在表格格子里认，别处原样；不挂段落链接。
 * - 字号、行距、字体、颜色**由外面那一格给**（每一页原来那个框的样子），这里只管块的样子。
 * - 存的、发给 AI 的都是原文：这里只读 `text`，没有任何写入口。
 */
export const MarkdownField = memo(function MarkdownField({ text }: { text: string }) {
  const blocks = useMemo(
    () =>
      parse(text).map((block, index) => (
        <div key={index} data-md-block={block.kind} className={fieldBlockGap(block, index === 0)}>
          {renderBlock(block, index, true)}
        </div>
      )),
    [text],
  );
  return <>{blocks}</>;
});
