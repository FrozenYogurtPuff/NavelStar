import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

/** 屏幕上读得到的字，**去掉一切空白**。比的是「字还在不在」，不是排版。 */
function visible(container: HTMLElement): string {
  return (container.textContent ?? "").replace(/\s+/g, "");
}

function draw(text: string): HTMLElement {
  return render(<Markdown text={text} />).container;
}

/**
 * 这一份最要紧的一条判据在最上面：**认不出来的写法，一个字都不许吞。**
 *
 * 手写的子集渲染器早晚会撞见没想到的写法。撞见的那一天它可以少画一点样式，但不
 * 许让那一段从屏幕上消失——丢掉的那一段作者永远不会知道自己没读到，而 agent 说
 * 的话正是他要拿来改稿的东西。
 */
describe("markdown · 认不出来的写法原样逐字显示", () => {
  it("表格、脚注、html 标签、半截星号，一个字符都不少", () => {
    // 四种这一轮**不认识**的写法掺在一起。它们全都没有对应的分支，所以整段都是
    // 走兜底那一条路出来的——兜底一旦 return null，这条断言立刻塌。
    const source = [
      "| 章 | 状态 |",
      "| --- | ---- |",
      "| 第一章 | 已改 |",
      "",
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

describe("markdown · 认得出来的那几种", () => {
  it("三级标题各自成一个标题元素，井号不留在屏幕上", () => {
    const container = draw(["# 一级", "## 二级", "### 三级"].join("\n"));

    expect(screen.getByText("一级").tagName).toBe("H4");
    expect(screen.getByText("二级").tagName).toBe("H5");
    expect(screen.getByText("三级").tagName).toBe("H6");
    expect(visible(container)).toBe("一级二级三级");
  });

  it("粗体、斜体、行内代码各画各的，标记字符全吃掉", () => {
    const container = draw("这里 **重** 和 *轻* 还有 `code`。");

    expect(screen.getByText("重").tagName).toBe("STRONG");
    expect(screen.getByText("轻").tagName).toBe("EM");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(visible(container)).toBe("这里重和轻还有code。");
  });

  it("行内代码里的星号是代码，不是加粗", () => {
    // 顺序是承重的：代码要先于粗体试。反过来的话 `` `**x**` `` 里的星号会被当成
    // 标记吃掉，而它是 agent 要给作者看的那段代码的一部分。
    const container = draw("写成 `**x**` 就行。");

    expect(screen.getByText("**x**").tagName).toBe("CODE");
  });

  it("无序列表和有序列表各出各的元素", () => {
    const container = draw(["- 甲", "- 乙", "", "1. 丙", "2. 丁"].join("\n"));

    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(screen.getByText("甲").tagName).toBe("LI");
    expect(screen.getByText("丁").tagName).toBe("LI");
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
