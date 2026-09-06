import type { ReactNode } from "react";

/**
 * 协作记录里 agent 那几段字的 markdown。**手写的一个小子集，不引依赖。**
 *
 * 作者原话：「协作对话记录中应支持渲染 markdown」。为侧栏一个气泡拉一整套
 * parser + sanitizer 不划算；而且**直接建 React 节点等于根本没有注入面**——走
 * `dangerouslySetInnerHTML` + DOMPurify 那条路，多出来的那层守卫要一直守下去，
 * 守的却是我们自找的洞。子集是可枚举的，所以是可测的。
 *
 * # 这一份的全部承诺，只有一条
 *
 * **认得出来的标记，只吃掉标记本身那几个字符；认不出来的，一个字符都不动。**
 *
 * 表格、脚注、html 标签、半截 `**`、setext 标题、缩进代码块……凡是这里没写进
 * 语法表的，一律当普通文字逐字显示。**宁可当纯文本，也不许静默丢掉那一段**——
 * 丢掉的那一段作者永远不会知道自己没读到。`markdown.test.tsx` 里那条「一个字都
 * 不许吞」就是钉这一句的。
 *
 * # 语法表
 *
 * 块级：`#`~`###` 标题、围栏代码块、无序列表（`-` `*` `+`）、有序列表
 * （`1.` `1)`）、引用块（`>`）、水平线（`---` `***` `___`）、段落。
 * 行内：粗体 `**`、斜体 `*`、行内代码、链接。
 *
 * **表格这一轮不做**（作者的话里没有，铺开来是另一件事）。
 *
 * **`_` 不做斜体。** `read_setting_card`、`time_point_id` 这种名字在 agent 的话
 * 里到处都是，认 `_` 就会把工具名吃掉半截——正好是这一份最不许发生的那件事。不认
 * 它 = 原样显示，那是这一份的兜底方向。
 *
 * **链接不做成可点的**（这一轮），但**文字和 url 都要显示出来**：吞掉 url 就是丢
 * 信息，而侧栏里一条点不开的链接至少还能让作者自己复制。
 *
 * # 两处不适用
 *
 * - **作者自己那句 `round.question` 不渲染。** 他打进去什么，回看的时候就该看到
 *   什么——那是他的输入，不是我们的输出。
 * - 工具名、摘要句那些**是我们自己写的字**，不是 agent 的自由文本，不过这一遍。
 *
 * # 唯一一处「整行都是标记」
 *
 * 水平线。`---` 那一行渲染出来是一条线，字面上一个字符都不剩——它本来就没有内容。
 * 有序列表的序号同理由 `<ol>` 自己数，源文里写 `3.` 画出来是「1.」。除这两处外，
 * 吃掉的只有标记字符本身。
 */

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "code"; lang: string; lines: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "rule" }
  | { kind: "para"; lines: string[] };

const FENCE = /^\s*```(.*)$/;
const FENCE_END = /^\s*```\s*$/;
const HEADING = /^(#{1,3})\s+(.*)$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE = /^\s*>/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

/**
 * 这一行是不是某个块的开头。
 *
 * 段落往下吞行的时候要看着它停：不看的话「一段话紧接着一个列表」会被整个吞成一段，
 * 列表那几行的 `-` 就成了正文里的横杠——**字没丢，但摆错了地方**。
 */
function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    BULLET.test(line) ||
    NUMBERED.test(line)
  );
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
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", lang: fence[1].trim(), lines: body });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3,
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

    if (BULLET.test(line)) {
      const items: string[] = [];
      for (let m = BULLET.exec(lines[i]); m !== null; m = BULLET.exec(lines[i] ?? "")) {
        items.push(m[1]);
        i += 1;
        if (i >= lines.length) break;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    if (NUMBERED.test(line)) {
      const items: string[] = [];
      for (let m = NUMBERED.exec(lines[i]); m !== null; m = NUMBERED.exec(lines[i] ?? "")) {
        items.push(m[1]);
        i += 1;
        if (i >= lines.length) break;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    const body: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines[i])) {
      body.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: "para", lines: body });
  }
  return blocks;
}

const CODE_INLINE = /^`([^`\n]+)`/;
const LINK = /^\[([^\]\n]*)\]\(([^)\s]*)\)/;
const STRONG = /^\*\*([^*\n]+)\*\*/;
const EM = /^\*([^*\n]+)\*/;

/**
 * 一段文字里的行内标记。
 *
 * 顺序是承重的：**先代码**（`` `**x**` `` 里的星号是代码的一部分，不是粗体），
 * 再链接，再粗体，最后斜体（`**` 必须先于 `*` 试，否则粗体会被拆成两个空斜体）。
 *
 * 每一步只在**完整配对**时才吃字符；配不上就把当前这一个字符原样推进缓冲区往下
 * 走。所以「半截 `**`」自动就是逐字显示——不是特判出来的，是这套走法的结果。
 */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buffer = "";
  let i = 0;
  let key = 0;
  const flush = () => {
    if (buffer !== "") {
      out.push(buffer);
      buffer = "";
    }
  };
  while (i < text.length) {
    const rest = text.slice(i);

    const code = CODE_INLINE.exec(rest);
    if (code !== null) {
      flush();
      out.push(
        <code
          key={key++}
          className="rounded bg-[#f2ede6] px-1 font-mono text-[0.92em] text-[#75695f]"
        >
          {code[1]}
        </code>,
      );
      i += code[0].length;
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
          <span className="break-all text-[0.92em] text-[#a0958a]">{link[2]}</span>
        </span>,
      );
      i += link[0].length;
      continue;
    }

    const strong = STRONG.exec(rest);
    if (strong !== null) {
      flush();
      out.push(
        <strong key={key++} className="font-medium text-[#3f4844]">
          {inline(strong[1])}
        </strong>,
      );
      i += strong[0].length;
      continue;
    }

    const em = EM.exec(rest);
    if (em !== null) {
      flush();
      out.push(
        <em key={key++} className="italic">
          {inline(em[1])}
        </em>,
      );
      i += em[0].length;
      continue;
    }

    buffer += text[i];
    i += 1;
  }
  flush();
  return out;
}

/** 标题一律落在 `h4`~`h6`：面板自己那几个标题在 `h4` 上，agent 的字不该压过它们。 */
const HEADING_TAG = { 1: "h4", 2: "h5", 3: "h6" } as const;
const HEADING_CLASS = {
  1: "mt-2 text-[1.08em] font-medium text-[#3f4844]",
  2: "mt-2 text-[1.04em] font-medium text-[#3f4844]",
  3: "mt-2 font-medium text-[#3f4844]",
} as const;

function renderBlock(block: Block, key: number): ReactNode {
  if (block.kind === "heading") {
    const Tag = HEADING_TAG[block.level];
    return (
      <Tag key={key} className={HEADING_CLASS[block.level]}>
        {inline(block.text)}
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
          <div className="text-[0.9em] text-[#a0958a]">{block.lang}</div>
        )}
        <pre className="overflow-x-auto rounded-lg bg-[#f2ede6] p-2 font-mono text-[0.92em] leading-5 text-[#75695f]">
          {block.lines.join("\n")}
        </pre>
      </div>
    );
  }
  if (block.kind === "quote") {
    return (
      <blockquote
        key={key}
        className="mt-1.5 whitespace-pre-wrap border-l-2 border-[#ded5ca] pl-2 text-[#a0958a]"
      >
        {inline(block.lines.join("\n"))}
      </blockquote>
    );
  }
  if (block.kind === "list") {
    const items = block.items.map((one, index) => (
      <li key={index} className="whitespace-pre-wrap">
        {inline(one)}
      </li>
    ));
    return block.ordered ? (
      <ol key={key} className="mt-1.5 list-decimal space-y-0.5 pl-5">
        {items}
      </ol>
    ) : (
      <ul key={key} className="mt-1.5 list-disc space-y-0.5 pl-5">
        {items}
      </ul>
    );
  }
  if (block.kind === "rule") {
    return <hr key={key} className="my-2 border-t border-[#ece5dc]" />;
  }
  return (
    <p key={key} className="mt-1 whitespace-pre-wrap">
      {inline(block.lines.join("\n"))}
    </p>
  );
}

/**
 * 把一段 markdown 画成 React 节点。
 *
 * 字号和颜色**由外面那一层给**：同一份渲染器要同时用在回答正文（13px，深）和思考
 * 正文（12px，浅）上，两处只差一个容器 class。所以这里只管粗细、边框、间距。
 */
export function Markdown({ text }: { text: string }) {
  return <>{parse(text).map((block, index) => renderBlock(block, index))}</>;
}
