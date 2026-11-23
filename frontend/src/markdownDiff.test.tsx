import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { markdownBlocks } from "./agent/markdown";
import { alignUnits, diffMarkdownBlocks, diffTableRows, MarkdownBlockDiff } from "./markdownDiff";

const TABLE = (rows: readonly string[]) => ["| 时期 | 用途 | 备注 |", "|---|---|---|", ...rows].join("\n");
const ROWS = ["| 前朝 | 宫中誊录 | 浆色偏青<br>只供内府 |", "| 本朝 | 北衙档案 | 民间仿制增多 |", "| 近年 | 市面少见 | 价高 |"];
const DOC = (table: string) => `## 青绫纸\n\n纸出内府，浆色偏青。\n\n${table}\n\n- 沈砚认得\n- 程录事不认得`;

const ofs = (before: string, after: string) => diffMarkdownBlocks(before, after).map((op) => `${op.of}:${(op.of === "removed" ? op.before : op.after).kind}`);

describe("按块对齐（纯的）", () => {
  it("一字不差的块对上；整块加上、整块删掉各成一块", () => {
    const before = "## 甲\n\n第一段。\n\n第二段。";
    expect(ofs(before, "## 甲\n\n第一段。\n\n新加的一段，和别的不像。\n\n第二段。")).toEqual(["same:heading", "same:para", "added:para", "same:para"]);
    expect(ofs(before, "## 甲\n\n第二段。")).toEqual(["same:heading", "removed:para", "same:para"]);
  });

  it("同一段改了几个字：配成「改了」，不是一删一加", () => {
    expect(ofs("纸出内府，浆色偏青。\n\n## 乙", "纸出内府，浆色偏蓝。\n\n## 乙")).toEqual(["changed:para", "same:heading"]);
  });

  it("整段重写（像不到四成）：一删一加", () => {
    expect(ofs("纸出内府，浆色偏青。\n\n## 乙", "北衙失火那年冬天。\n\n## 乙")).toEqual(["removed:para", "added:para", "same:heading"]);
  });

  it("表格按行对齐：中间插一行、改一格，后面那几行照样对上", () => {
    const was = markdownBlocks(TABLE(ROWS))[0];
    const now = markdownBlocks(TABLE([ROWS[0], "| 乱世 | 散佚 | 无 |", ROWS[1].replace("北衙档案", "北衙誊档"), ROWS[2]]))[0];
    if (was.kind !== "table" || now.kind !== "table") throw new Error("不是表格");
    expect(diffTableRows(was, now).map((op) => op.of)).toEqual(["same", "added", "changed", "same"]);
  });

  it("alignUnits：认不上的删掉摆在它后面那一个前面", () => {
    const ops = alignUnits(["a", "x", "b"], ["a", "b"], (one) => one, () => false);
    expect(ops.map((op) => op.of)).toEqual(["same", "removed", "same"]);
  });

  it("列表加一项：别的项对上，序号变了也照样对上", () => {
    expect(ofs("1. 早交代动机\n2. 浆色对上", "1. 先收节奏\n2. 早交代动机\n3. 浆色对上")).toEqual(["changed:list"]);
  });
});

describe("按块比画出来", () => {
  it("表格改了一格：那一行标「改了」、只有那一格标字，别的行、别的格原样", () => {
    const after = DOC(TABLE([ROWS[0], ROWS[1].replace("北衙档案", "北衙文书"), ROWS[2]]));
    const { container } = render(<MarkdownBlockDiff before={DOC(TABLE(ROWS))} after={after} />);
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows.map((row) => row.getAttribute("data-md-row"))).toEqual(["same", "changed", "same"]);
    const changed = [...rows[1].querySelectorAll("td")];
    expect(changed.map((cell) => cell.getAttribute("data-md-cell"))).toEqual([null, "changed", null]);
    expect([...changed[1].querySelectorAll("[data-diff]")].map((one) => `${one.getAttribute("data-diff")}:${one.textContent}`)).toEqual([
      "removed:档案",
      "added:文书",
    ]);
    // 别的块原样画：标题、段落、列表都没有增删记号。
    expect(container.querySelectorAll('[data-md-diff="same"]').length).toBe(3);
    expect(container.querySelector("h4")?.textContent).toBe("青绫纸");
  });

  it("表格格子里的 `<br>` 画成换行；格子外面的 `<br>` 照原样是字", () => {
    const after = DOC(TABLE(ROWS)).replace("纸出内府，浆色偏青。", "纸出内府<br>浆色偏青。");
    const { container } = render(<MarkdownBlockDiff before={DOC(TABLE(ROWS))} after={after} />);
    expect(container.querySelector("tbody tr td:nth-child(3) br")).not.toBeNull();
    expect(container.querySelector('[data-md-diff="changed"]')?.textContent).toContain("<br>");
  });

  it("整块加上的标绿、整块删掉的标红划掉（挂 `diff-added` / `diff-removed`，三档看法按它藏）", () => {
    const { container } = render(<MarkdownBlockDiff before={"## 甲\n\n旧的一段，后来删了。\n\n## 乙"} after={"## 甲\n\n## 乙\n\n> 新加的一句引用"} />);
    const removed = container.querySelector('[data-md-diff="removed"]');
    const added = container.querySelector('[data-md-diff="added"]');
    expect(removed?.className).toContain("diff-removed");
    expect(removed?.className).toContain("line-through");
    expect(added?.className).toContain("diff-added");
    expect(added?.querySelector("blockquote")?.textContent).toBe("新加的一句引用");
  });

  it("段落里改了几个字：逐字标在画出来的字上（星号不进对比）", () => {
    const { container } = render(<MarkdownBlockDiff before={"## 甲\n\n纸出**内府**，浆色偏青。"} after={"## 甲\n\n纸出**内府**，浆色偏蓝。"} />);
    const marks = [...container.querySelectorAll('[data-md-diff="changed"] [data-diff]')].map((one) => `${one.getAttribute("data-diff")}:${one.textContent}`);
    expect(marks).toEqual(["removed:青", "added:蓝"]);
    expect(container.textContent).not.toContain("**");
  });

  it("只改了记号（`##` → `###`）：画出来的字一样，就比原文，看得见记号的增删", () => {
    const { container } = render(<MarkdownBlockDiff before={"## 甲\n\n一段。\n\n## 乙"} after={"### 甲\n\n一段。\n\n## 乙"} />);
    const changed = container.querySelector('[data-md-diff="changed"]');
    expect(changed?.querySelector("h5")).not.toBeNull();
    expect([...(changed?.querySelectorAll("[data-diff]") ?? [])].map((one) => `${one.getAttribute("data-diff")}:${one.textContent}`)).toEqual(["added:#"]);
  });

  it("列表加了一项：那一项整行标绿，别的项原样", () => {
    const { container } = render(<MarkdownBlockDiff before={"## 甲\n\n- 早交代动机\n- 浆色对上"} after={"## 甲\n\n- 早交代动机\n- 先收节奏\n- 浆色对上"} />);
    const rows = [...container.querySelectorAll("[data-md-list-row]")];
    expect(rows.map((row) => `${row.getAttribute("data-md-list-row")}:${row.textContent}`)).toEqual(["same:•早交代动机", "added:•先收节奏", "same:•浆色对上"]);
    expect(rows[1].className).toContain("diff-added");
  });
});
