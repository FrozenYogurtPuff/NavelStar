import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown, markdownPlainText } from "./markdown";

/** 屏幕上读得到的字，**去掉一切空白**。比的是「字还在不在」，不是排版。 */
function visible(container: HTMLElement): string {
  return (container.textContent ?? "").replace(/\s+/g, "");
}

function draw(text: string): HTMLElement {
  return render(<Markdown text={text} />).container;
}

/**
 * 标记字符：认得出来时被吃掉的就是这几样（外加空白）。两边都去掉它们再比，比的就只剩「字」。
 * 两边去掉的是同一份，所以正文里本来就有的 `-` `:` 之类也是两边一起去，不会冤枉谁。
 */
const MARKS = /[\s#*|~`\\>:\-[\]()]/g;

/** 原文去掉标记：行首的列表记号（连同有序的序号和任务方框）、`<br>`，再去掉标记字符。 */
function bareSource(source: string): string {
  return source
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, ""))
    .join("\n")
    .replace(/<br\s*\/?>/gi, "")
    .replace(MARKS, "");
}

/** 屏幕上的字去掉标记字符。 */
function bareShown(container: HTMLElement): string {
  return (container.textContent ?? "").replace(MARKS, "");
}

/**
 * 照协作记录里真实回答的结构造的一段（字是编的）：`###` 下面 `####` 小标题，`*` 列表套
 * `  *` 子列表（还有第三层），有序列表从 3 数起、下面套无序的，一张 6 列对齐、格子里有
 * 粗体的表——格子里有 `<br>`、`\|`，有一行少两格、一行多一格；收尾 `**` 前面是中文标点，
 * 再加删除线、转义、粗斜体、粗体里套斜体、任务列表。
 */
const ANSWER = [
  "### 方案比较",
  "",
  "先说结论：两条路都走得通，**「回声」**的那一条更省事，**“灯影”**也行。",
  "",
  "#### 第一种：从渡口写起",
  "",
  "* **方案A**：让守灯人先在渡口听见钟声。",
  "  * *理由*：开场就有声音，读者先被拉住。",
  "  * *代价*：渡口那一场要另写~~两页~~三页。",
  "* **方案B**：从值班簿写起。",
  "  * *理由*：簿子上的字迹能埋下后面的线索。",
  "    * 第三层：字迹里有一处涂改。",
  "",
  "#### 第二种：从回信写起",
  "",
  "3. **先写回信**：信里只提一句「旧港」。",
  "   * 理由：信是倒叙的入口。",
  "4. **再补渡口**：把钟声挪到第二章。",
  "",
  "| 方案 | 起点 | 节奏 | 篇幅 | 风险 | 备注 |",
  "| :--- | :---: | ---: | --- | :--- | :--- |",
  "| **A** | 渡口 | 快 | 约两千字 | **钟声**太早 | 可以<br>再议 |",
  "| **B** | 灯塔 | 慢 | 约三千字 | 线索太散 | 用 \\| 分开的两条 |",
  "| C | 回信 | 中 | 约一千字 |",
  "| D | 旧港 | 中 | 不定 | 无 | 无 | 多出来的一格 |",
  "",
  "##### 五级：备忘",
  "",
  "- [x] 已经定了开场",
  "- [ ] 还没定结尾",
  "",
  "> 这几条都只是方向。",
  "",
  "最后：`read_setting_card` 里的 time_point_id 不动，\\*星号\\* 照原样，***粗斜*** 和 **粗里 *套斜* 的**。",
].join("\n");

/**
 * 这一份最要紧的一条判据在最上面：**认不出来的写法，一个字都不许吞。**
 *
 * 手写的子集渲染器早晚会撞见没想到的写法。撞见的那一天它可以少画一点样式，但不
 * 许让那一段从屏幕上消失——丢掉的那一段作者永远不会知道自己没读到，而 agent 说
 * 的话正是他要拿来改稿的东西。
 */
describe("markdown · 认不出来的写法原样逐字显示", () => {
  it("脚注、html 标签、半截星号，一个字符都不少", () => {
    // 三种这一轮**不认识**的写法掺在一起。它们全都没有对应的分支，所以整段都是
    // 走兜底那一条路出来的——兜底一旦 return null，这条断言立刻塌。
    // ~~表格~~ 也曾在这里（「这一轮不认识」）；2026-10-02 起认了，挪去下面那一组。
    const source = [
      "这里有个脚注[^1]，还有 <b>一个标签</b>，以及半截 **加粗。",
      "",
      "[^1]: 这一条是脚注正文。",
    ].join("\n");

    const container = draw(source);

    // 认不出来的写法里**没有任何标记该被吃掉**，所以两边直接相等：源文去掉空白，
    // 等于屏幕上的字去掉空白。少一个字符、或者哪一段整个不见，都撞这一句。
    expect(visible(container)).toBe(source.replace(/\s+/g, ""));
  });

  it("认得出来的和认不出来的挤在同一段里，认不出来的那半截照旧逐字出来", () => {
    // `**已改**` 是认得的，`**没收口` 不是。同一段里两者相邻时，配对失败的那一对
    // 星号必须原样留着——按「见到 `**` 就开始加粗」写的解析器会把后半段整个吃掉。
    const container = draw("第一章 **已改**，第二章 **没收口");

    expect(screen.getByText("已改").tagName).toBe("STRONG");
    expect(visible(container)).toBe("第一章已改，第二章**没收口");
  });

  it("`_` 不当斜体：工具名和 id 里的下划线不许被吃掉半截", () => {
    // `read_setting_card`、`time_point_id` 这种名字在 agent 的话里到处都是。认
    // `_` 做斜体，「read」和「card」之间那一截就会变成斜体、两个下划线双双消失，
    // 而作者看到的是一个**他复制不回去的**工具名。
    const container = draw("我调了 read_setting_card，参数是 time_point_id。");

    expect(visible(container)).toBe("我调了read_setting_card，参数是time_point_id。");
    expect(container.querySelector("em")).toBeNull();
  });

  it("挨着空白的星号不是标记：乘号原样留着", () => {
    // `3 * 4 * 5` 里的两颗星是乘号。不看空白的话中间那一截成了斜体、两颗星双双消失。
    const container = draw("面积是 3 * 4 * 5，再乘 ** 2 ** 也一样。");

    expect(container.querySelector("em")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
    expect(visible(container)).toBe("面积是3*4*5，再乘**2**也一样。");
  });

  it("`<br>` 以外的 html 标签照旧原样显示", () => {
    const container = draw("这里 <b>粗</b>、<i>斜</i>、<span>块</span> 都不认。");

    expect(container.querySelector("b, i, span")).toBeNull();
    expect(visible(container)).toBe("这里<b>粗</b>、<i>斜</i>、<span>块</span>都不认。");
  });

  it("七个井号不是标题，原样显示", () => {
    const container = draw("####### 不是标题");

    expect(container.querySelector("h4, h5, h6")).toBeNull();
    expect(visible(container)).toBe("#######不是标题");
  });

  it("围栏代码块里的标记是代码的一部分，不再解释一遍", () => {
    const container = draw(["```json", '{"a": "**不是加粗**"}', "```"].join("\n"));

    expect(container.querySelector("strong")).toBeNull();
    expect(visible(container)).toBe('json{"a":"**不是加粗**"}');
  });

  it("围栏只开不收，后面的字照样出得来", () => {
    // 流式吐字的时候半截围栏是常态：收尾那三个点还没到，整段就先画出来了。这一
    // 刻把后面的字全吞掉，作者看到的是一片空白。
    const container = draw(["前面一句。", "```", "still coming"].join("\n"));

    expect(visible(container)).toBe("前面一句。stillcoming");
  });
});

/**
 * 「一个字都不许吞」扩到这一轮新认的语法：表格、嵌套列表、`####`、删除线、转义、`<br>`、
 * 多出来的格子……认得出来的只吃标记。比法：两边都去掉标记字符，剩下的字逐字一致。
 */
describe("markdown · 新认的语法也只吃标记", () => {
  it("一段像真回答的：标题、套三层的列表、6 列表格、删除线、转义、`<br>`，去掉标记后逐字一致", () => {
    const container = draw(ANSWER);

    // 先确认这一段真的走的是「认出来」那条路，不是整段原样显示混过去的。
    expect(container.querySelector("table")).not.toBeNull();
    expect(container.querySelector("ul ul ul")).not.toBeNull();
    expect(container.querySelector("h6")).not.toBeNull();
    // 少一个字、哪一格没画出来、多出来的那一格被扔掉，都撞这一句。
    expect(bareShown(container)).toBe(bareSource(ANSWER));
  });

  it("多出来的格子不丢：照样各占一格", () => {
    const source = [
      "| 甲 | 乙 |",
      "| --- | --- |",
      "| 一 | 二 | 三 | 四 |",
    ].join("\n");

    const container = draw(source);

    const row = container.querySelectorAll("tbody tr")[0];
    expect(Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent)).toEqual([
      "一",
      "二",
      "三",
      "四",
    ]);
    // 表头补空格子，列对得齐。
    expect(Array.from(container.querySelectorAll("th")).map((cell) => cell.textContent)).toEqual([
      "甲",
      "乙",
      "",
      "",
    ]);
    expect(bareShown(container)).toBe(bareSource(source));
  });
});

describe("markdown · 认得出来的那几种", () => {
  it("六级标题各自成一个标题元素，井号不留在屏幕上", () => {
    const container = draw(
      ["# 一级", "## 二级", "### 三级", "#### 四级", "##### 五级", "###### 六级"].join("\n"),
    );

    // 标签分法见 `HEADING_TAG`：`#` `##` 合用 h4，`###` 是 h5，`####` 往下是 h6。
    expect(screen.getByText("一级").tagName).toBe("H4");
    expect(screen.getByText("二级").tagName).toBe("H4");
    expect(screen.getByText("三级").tagName).toBe("H5");
    expect(screen.getByText("四级").tagName).toBe("H6");
    expect(screen.getByText("五级").tagName).toBe("H6");
    expect(screen.getByText("六级").tagName).toBe("H6");
    expect(visible(container)).toBe("一级二级三级四级五级六级");
  });

  it("1–4 级各是一档样子；5、6 级和 4 级同一档", () => {
    draw(["# 一级", "## 二级", "### 三级", "#### 四级", "##### 五级", "###### 六级"].join("\n"));

    const looks = ["一级", "二级", "三级", "四级"].map((text) => screen.getByText(text).className);
    expect(new Set(looks).size).toBe(4);
    expect(screen.getByText("五级").className).toBe(looks[3]);
    expect(screen.getByText("六级").className).toBe(looks[3]);
  });

  it("`###` 下面的 `####` 小标题认得出来", () => {
    const container = draw(ANSWER);

    expect(screen.getByText("方案比较").tagName).toBe("H5");
    expect(screen.getByText("第一种：从渡口写起").tagName).toBe("H6");
    expect(screen.getByText("第二种：从回信写起").tagName).toBe("H6");
    expect(screen.getByText("五级：备忘").tagName).toBe("H6");
    expect(container.textContent).not.toContain("#");
  });

  it("粗体、斜体、行内代码各画各的，标记字符全吃掉", () => {
    const container = draw("这里 **重** 和 *轻* 还有 `code`。");

    expect(screen.getByText("重").tagName).toBe("STRONG");
    expect(screen.getByText("轻").tagName).toBe("EM");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(visible(container)).toBe("这里重和轻还有code。");
  });

  it("收尾的 `**` 前面是中文标点、后面紧跟汉字，照样是粗体", () => {
    // 通用解析器按「侧翼」规则认粗体，这种写法它认不出来，星号原样露着——这就是这一份
    // 仍旧手写的理由（见文件头）。中文回答里到处是 `**「…」**的`。
    const container = draw("**「回声」**的那一条，**“灯影”**也行，**旧港。**然后。");

    expect(screen.getByText("「回声」").tagName).toBe("STRONG");
    expect(screen.getByText("“灯影”").tagName).toBe("STRONG");
    expect(screen.getByText("旧港。").tagName).toBe("STRONG");
    expect(container.textContent).not.toContain("*");
  });

  it("删除线、粗斜体、粗体里套斜体", () => {
    const container = draw("写~~两页~~三页；***又粗又斜***；**粗里 *套斜* 的**。");

    expect(screen.getByText("两页").tagName).toBe("DEL");
    const both = screen.getByText("又粗又斜");
    expect(both.tagName).toBe("EM");
    expect(both.parentElement?.tagName).toBe("STRONG");
    const nested = screen.getByText("套斜");
    expect(nested.tagName).toBe("EM");
    expect(nested.parentElement?.tagName).toBe("STRONG");
    expect(visible(container)).toBe("写两页三页；又粗又斜；粗里套斜的。");
  });

  it("反斜杠转义：显示字符本身，去掉反斜杠，也不当标记", () => {
    const container = draw("\\*不是斜体\\*、\\# 不是标题、a\\_b、\\`不是代码\\`、竖线 \\|、C:\\Users 原样。");

    expect(container.querySelector("em, code")).toBeNull();
    expect(container.textContent).toBe("*不是斜体*、# 不是标题、a_b、`不是代码`、竖线 |、C:\\Users 原样。");
  });

  it("行首转义的井号不是标题", () => {
    const container = draw("\\#### 原样");

    expect(container.querySelector("h4, h5, h6")).toBeNull();
    expect(container.textContent).toBe("#### 原样");
  });

  it("`<br>` `<br/>` `<br />` 都是换行", () => {
    const container = draw("一<br>二<br/>三<br />四");

    expect(container.querySelectorAll("br")).toHaveLength(3);
    expect(visible(container)).toBe("一二三四");
  });

  it("行内代码里的星号是代码，不是加粗", () => {
    // 顺序是承重的：代码要先于粗体试。反过来的话 `` `**x**` `` 里的星号会被当成
    // 标记吃掉，而它是 agent 要给作者看的那段代码的一部分。
    draw("写成 `**x**` 就行。");

    expect(screen.getByText("**x**").tagName).toBe("CODE");
  });

  it("无序列表和有序列表各出各的元素", () => {
    const container = draw(["- 甲", "- 乙", "", "1. 丙", "2. 丁"].join("\n"));

    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(screen.getByText("甲").closest("li")).not.toBeNull();
    expect(screen.getByText("丁").closest("li")).not.toBeNull();
  });

  it("有序列表从原文的序号数起", () => {
    // 原文写 3、画出来是 1，是吞信息：作者对着「第 3 条」回话，屏幕上却找不到第 3 条。
    const container = draw(["3. 丙", "4. 丁"].join("\n"));

    expect(container.querySelector("ol")?.getAttribute("start")).toBe("3");
  });

  it("一段话紧接着一个列表，列表不会被吞进那段话里", () => {
    // 段落往下吞行的时候要看着块头停。不停的话这几行会连成一段，`-` 就成了正文
    // 里的横杠——字一个没丢，但摆错了地方，而摆错和丢在作者眼里差不多。
    const container = draw(["我看了三处：", "- 第一处", "- 第二处"].join("\n"));

    expect(screen.getByText("我看了三处：").tagName).toBe("P");
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });

  it("引用块连着的几行并成一块，`>` 不留在屏幕上", () => {
    const container = draw(["> 原文是这样：", "> 浆色也对不上。", "", "所以我改了。"].join("\n"));

    expect(container.querySelectorAll("blockquote")).toHaveLength(1);
    expect(visible(container)).toBe("原文是这样：浆色也对不上。所以我改了。");
  });

  it("水平线画成一条线——这是唯一一处整行都是标记", () => {
    const container = draw(["上半。", "", "---", "", "下半。"].join("\n"));

    expect(container.querySelectorAll("hr")).toHaveLength(1);
    expect(visible(container)).toBe("上半。下半。");
  });

  it("链接不可点，但文字和 url 都留在屏幕上", () => {
    // 这一轮不做成可点的。但**吞掉 url 就是丢信息**：一条点不开的链接至少还能让
    // 作者自己复制出来，一条只剩文字的链接是死的。
    const container = draw("见 [第三章](navelstar://chapter/c3) 那一段。");

    expect(container.querySelector("a")).toBeNull();
    expect(visible(container)).toBe("见第三章navelstar://chapter/c3那一段。");
  });
});

describe("markdown · 嵌套列表", () => {
  it("`*` 下面缩进两格的 `*` 套在上一项里，再缩进两格是第三层", () => {
    const container = draw(ANSWER);

    const first = screen.getByText("方案A").closest("li")!;
    // 子列表挂在「方案A」那一项里面，不是和它并排。
    const children = first.querySelectorAll(":scope > ul > li");
    expect(children).toHaveLength(2);
    expect(within(children[0] as HTMLElement).getByText("理由").tagName).toBe("EM");
    // 第三层挂在「方案B」的「理由」里。
    const third = screen.getByText("第三层：字迹里有一处涂改。").closest("li")!;
    expect(third.parentElement?.closest("li")?.textContent).toContain("簿子上的字迹");
    expect(container.querySelectorAll("ul ul ul > li")).toHaveLength(1);
    // 最外层只有两项：A、B。拍平的话是七项。
    expect(screen.getByText("方案A").closest("ul")!.querySelectorAll(":scope > li")).toHaveLength(2);
  });

  it("有序里套无序：`3.` 下面三个空格的 `*` 挂在那一项里，序号从 3 数", () => {
    draw(ANSWER);

    const ol = screen.getByText("先写回信").closest("ol")!;
    expect(ol.getAttribute("start")).toBe("3");
    expect(ol.querySelectorAll(":scope > li")).toHaveLength(2);
    const inner = screen.getByText("理由：信是倒叙的入口。");
    expect(inner.closest("ul")?.closest("li")?.textContent).toContain("先写回信");
  });

  it("无序里套有序", () => {
    const container = draw(["- 甲", "  1. 第一步", "  2. 第二步", "- 乙"].join("\n"));

    expect(container.querySelectorAll("ul > li > ol > li")).toHaveLength(2);
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
  });

  it("tab 也算一层缩进", () => {
    const container = draw(["- 甲", "\t- 甲一", "\t\t- 甲一一", "- 乙"].join("\n"));

    expect(container.querySelectorAll("ul ul > li")).toHaveLength(2);
    expect(container.querySelectorAll("ul ul ul > li")).toHaveLength(1);
  });

  it("只缩进一个空格不算嵌套（2 个起算）", () => {
    const container = draw(["- 甲", " - 乙"].join("\n"));

    expect(container.querySelectorAll("ul ul")).toHaveLength(0);
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
  });

  it("列表项下一行没有记号、也不是别的块的开头，是这一项的续行", () => {
    const container = draw(["- 第一项", "接着写的一行", "- 第二项"].join("\n"));

    const items = container.querySelectorAll("ul > li");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toBe("第一项\n接着写的一行");
    expect(container.querySelector("p")).toBeNull();
  });

  it("项与项之间空一行、下面套着子项，仍是同一份列表", () => {
    const container = draw(
      ["1. 方案甲", "", "   * 理由一", "", "2. 方案乙", "", "   补一段。", "", "后面的话。"].join("\n"),
    );

    expect(container.querySelectorAll("ol")).toHaveLength(1);
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(container.querySelectorAll("ol > li > ul > li")).toHaveLength(1);
    // 缩进够得着的那一段是第二项的另一段；顶格那一段是列表后面的正文。
    expect(screen.getByText("补一段。").closest("li")?.textContent).toContain("方案乙");
    expect(screen.getByText("后面的话。").tagName).toBe("P");
  });

  it("任务列表画成不能点的方框 / 打勾，方框记号不留在屏幕上", () => {
    const container = draw(["- [x] 已经定了开场", "- [ ] 还没定结尾"].join("\n"));

    const boxes = Array.from(container.querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(visible(container)).toBe("已经定了开场还没定结尾");
  });
});

describe("markdown · 表格", () => {
  it("表头 + 分隔行 + 数据行画成一张表，分隔行的对齐照着画", () => {
    draw(ANSWER);

    const table = screen.getByRole("table");
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.map((cell) => cell.textContent)).toEqual(["方案", "起点", "节奏", "篇幅", "风险", "备注", ""]);
    // `:---` 左、`:---:` 中、`---:` 右、`---` 不写（默认靠左）。
    expect(heads.slice(0, 4).map((cell) => cell.style.textAlign)).toEqual(["left", "center", "right", ""]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    // 数据行的格子跟着那一列的对齐走。
    expect((within(rows[0]).getAllByRole("cell")[2] as HTMLElement).style.textAlign).toBe("right");
  });

  it("格子里照常认行内标记；`<br>` 换行；`\\|` 是格子里的竖线", () => {
    draw(ANSWER);

    const table = screen.getByRole("table");
    expect(within(table).getByText("A").tagName).toBe("STRONG");
    expect(within(table).getByText("钟声").tagName).toBe("STRONG");
    const note = within(table).getByText(/可以/).closest("td")!;
    expect(note.querySelectorAll("br")).toHaveLength(1);
    expect(within(table).getByText("用 | 分开的两条").closest("td")).not.toBeNull();
  });

  it("少的补空格子，多的另起一列——一格都不丢", () => {
    draw(ANSWER);

    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    const cells = rows.map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
    expect(cells[2]).toEqual(["C", "回信", "中", "约一千字", "", "", ""]);
    expect(cells[3]).toEqual(["D", "旧港", "中", "不定", "无", "无", "多出来的一格"]);
  });

  it("首尾的 `|` 可有可无", () => {
    const container = draw(["甲 | 乙", "--- | ---", "一 | 二"].join("\n"));

    expect(Array.from(container.querySelectorAll("td")).map((cell) => cell.textContent)).toEqual(["一", "二"]);
  });

  it("紧跟在一句话后面的表格也认（中间不空行）", () => {
    const container = draw(["对比如下：", "| 甲 | 乙 |", "| - | - |", "| 一 | 二 |"].join("\n"));

    expect(screen.getByText("对比如下：").tagName).toBe("P");
    expect(container.querySelectorAll("td")).toHaveLength(2);
  });

  it("分隔行和表头列数对不上，不是表格，按原文显示", () => {
    const source = ["| 甲 | 乙 |", "| --- |", "| 一 | 二 |"].join("\n");

    const container = draw(source);

    expect(container.querySelector("table")).toBeNull();
    expect(visible(container)).toBe(source.replace(/\s+/g, ""));
  });

  it("表格在自己的容器里横着滚", () => {
    draw(ANSWER);

    // 真宽度只有浏览器量得出来（`e2e/collab-markdown.spec.ts`）；这里只钉住那一层在。
    expect(screen.getByRole("table").parentElement?.className).toContain("overflow-x-auto");
  });
});

/*
  画出来以后的纯文字（AI 回答底下那颗「复制」，单子 order-fe-copy-everywhere 第 4 条）：同一份解析、同一套行内规矩——画出来吃掉的标记这里也吃掉，
  画出来照原样显示的这里也照原样留着。
*/
describe("markdownPlainText", () => {
  it("块与块之间空一行；标题、引用、段落只留字；代码块照原样；水平线没有字", () => {
    expect(markdownPlainText("# 标题\n正文一行\n续一行\n\n> 引一句\n\n---\n\n```py\nprint(1)\n```")).toBe(
      "标题\n\n正文一行\n续一行\n\n引一句\n\nprint(1)",
    );
  });

  it("行内：粗体、斜体、删除线、行内代码、链接（文字 + 网址）、<br>、转义；挨着空白的星号、半截的照原样", () => {
    expect(markdownPlainText("**粗**、*斜*、~~删~~、`code`、[看这里](https://a.b)、甲<br>乙、\\*不是斜体\\*、3 * 4 * 5、**半截")).toBe(
      "粗、斜、删、code、看这里 https://a.b、甲\n乙、*不是斜体*、3 * 4 * 5、**半截",
    );
  });

  it("列表：有序照原文起的号、无序「• 」、任务「☐ / ☑ 」、套一层缩进两格", () => {
    expect(markdownPlainText("3. 三\n4. 四\n  - 套着的\n- [x] 做完了\n- [ ] 没做")).toBe("3. 三\n4. 四\n  • 套着的\n\n☑ 做完了\n☐ 没做");
  });

  it("表格：一行一行，格与格之间一个制表符，格子里的标记吃掉", () => {
    expect(markdownPlainText("| 名 | 值 |\n| --- | :-: |\n| **沈砚** | 7 |\n| a\\|b | 8 |")).toBe("名\t值\n沈砚\t7\na|b\t8");
  });
});
