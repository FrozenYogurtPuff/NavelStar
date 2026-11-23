import { describe, expect, it } from "vitest";
import { markdownBlocks } from "./agent/markdown";
import { looksLikeMarkdown, markdownSignals } from "./markdownDetect";

/** 作者问的那一类（模型写的资料：GFM 表格，格子里换行写字面的 `<br>`）。字是照转述造的，不是书里那一条。 */
const MODEL_TABLE = [
  "## 青绫纸的来历",
  "",
  "| 时期 | 用途 | 备注 |",
  "|---|---|---|",
  "| 前朝 | 宫中誊录 | 浆色偏青<br>只供内府 |",
  "| 本朝 | 北衙档案 | 民间仿制增多 |",
].join("\n");

describe("认不认成 Markdown：认的", () => {
  it("一张表格单独就算（格子里写 `<br>` 的那种也是）", () => {
    expect(looksLikeMarkdown("| 甲 | 乙 |\n|---|---|\n| 一 | 二 |")).toBe(true);
    expect(looksLikeMarkdown(MODEL_TABLE)).toBe(true);
  });

  it("一段收了尾的围栏代码单独就算", () => {
    expect(looksLikeMarkdown("说明如下：\n\n```\n第一行\n第二行\n```")).toBe(true);
  });

  it("两个小标题", () => {
    expect(looksLikeMarkdown("## 背景\n\n北衙设于城东。\n\n## 人物\n\n沈砚，录事。")).toBe(true);
  });

  it("一个小标题 + 一份两项的列表", () => {
    expect(looksLikeMarkdown("# 人物\n\n- 沈砚：录事\n- 程录事：上司")).toBe(true);
  });

  it("两份各两项的列表", () => {
    expect(looksLikeMarkdown("要点：\n\n1. 早交代动机\n2. 浆色对上\n\n另外：\n\n- 收一收节奏\n- 删掉重复")).toBe(true);
  });

  it("引用 + 小标题", () => {
    expect(looksLikeMarkdown("### 出处\n\n> 青绫纸，出自内府。")).toBe(true);
  });
});

describe("认不认成 Markdown：不认的（中文正文里常见的样子）", () => {
  it("只有行内的星号、下划线、链接：不算", () => {
    expect(looksLikeMarkdown("他说：**不要**走。她笑了笑，把*那封信*折好。")).toBe(false);
    expect(looksLikeMarkdown("三*四*五，她数着台阶。time_point_id 不是人名。")).toBe(false);
    expect(looksLikeMarkdown("见[北衙志](https://example.com)第三卷。")).toBe(false);
  });

  it("一句「- 」开头的对白：不算（下一行接着的字是续行，还是一项）", () => {
    const text = "- 你来了？\n她没回头，只把灯往里推了推。\n\n雨下了一夜。";
    expect(markdownSignals(markdownBlocks(text)).score).toBe(0);
    expect(looksLikeMarkdown(text)).toBe(false);
  });

  it("两句「- 」开头的对白挨着：只有 1 分，不算", () => {
    const text = "- 走吗？\n- 走。\n\n两人出了门。";
    expect(markdownSignals(markdownBlocks(text))).toMatchObject({ strong: 0, score: 1 });
    expect(looksLikeMarkdown(text)).toBe(false);
  });

  it("一句「# 」开头的话：不算；井号后面没空格（话题标签）根本不是标题", () => {
    expect(looksLikeMarkdown("# 这一句是作者自己的记号\n\n沈砚推门进去，屋里没有人。")).toBe(false);
    expect(looksLikeMarkdown("#今天也下雨\n#青绫纸\n他把纸摊开。")).toBe(false);
  });

  it("「1. 」开头的一句：不算", () => {
    expect(looksLikeMarkdown("1. 那年冬天，北衙失火。\n火是从档房烧起来的。")).toBe(false);
  });

  it("分节线（`***`、`---`）不算", () => {
    expect(looksLikeMarkdown("第一节的字。\n\n***\n\n第二节的字。\n\n---\n\n第三节。")).toBe(false);
  });

  it("一句话里有竖线、没有分隔行：不是表格", () => {
    expect(looksLikeMarkdown("甲 | 乙 | 丙，三人站成一排。\n下一行没有分隔线。")).toBe(false);
  });

  it("没收尾的 ``` 不算（半截的围栏）", () => {
    expect(looksLikeMarkdown("```\n他写到这里就停了")).toBe(false);
  });

  it("一段引用单独不算", () => {
    expect(looksLikeMarkdown("> 山川异域，风月同天。\n\n她把这一句抄在扉页上。")).toBe(false);
  });

  it("空的、只有空白的：不算", () => {
    expect(looksLikeMarkdown("")).toBe(false);
    expect(looksLikeMarkdown("  \n\n ")).toBe(false);
  });
});
