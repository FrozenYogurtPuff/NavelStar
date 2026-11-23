import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { LiveMarkdownDiff, MarkdownTextField } from "./MarkdownField";

/** 模型写的那一类资料（GFM 表格、格子里字面的 `<br>`），照转述造的。 */
const MD = ["## 青绫纸", "", "| 时期 | 用途 |", "|---|---|", "| 前朝 | 宫中誊录<br>只供内府 |", "", "- 沈砚认得", "- 程录事不认得"].join("\n");
const PLAIN = "沈砚推门进去，屋里没有人。\n\n- 你来了？\n她没回头。";

/** 同那三处：受控的输入框，改一个字调一次 `write`（session 的写入）。 */
function Field({ initial, editable = true, write = () => {} }: { initial: string; editable?: boolean; write?: (text: string) => void }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <MarkdownTextField
        text={text}
        label="参考资料正文"
        editable={editable}
        boxClassName="h-64"
        renderEditor={({ autoFocus, onLeave }) => (
          <textarea
            aria-label="参考资料正文"
            autoFocus={autoFocus}
            readOnly={!editable}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              write(event.target.value);
            }}
            onBlur={onLeave}
          />
        )}
      />
      <button type="button">别处</button>
    </>
  );
}

describe("三处长字段：认出是 Markdown 就画出来，编辑换回输入框", () => {
  it("认不出的照现在一样是输入框", () => {
    render(<Field initial={PLAIN} />);
    expect(screen.getByRole("textbox", { name: "参考资料正文" })).toHaveValue(PLAIN);
    expect(screen.queryByRole("button", { name: "编辑参考资料正文" })).toBeNull();
  });

  it("认出是 Markdown：画出来（标题、表格、格子里的换行、列表），没有输入框", () => {
    const { container } = render(<Field initial={MD} />);
    expect(screen.queryByRole("textbox", { name: "参考资料正文" })).toBeNull();
    const shown = screen.getByRole("document", { name: "参考资料正文" });
    expect(shown.querySelector("h4")?.textContent).toBe("青绫纸");
    expect(shown.querySelector("table td br")).not.toBeNull();
    expect([...shown.querySelectorAll("li")].map((one) => one.textContent)).toEqual(["沈砚认得", "程录事不认得"]);
    expect(container.textContent).not.toContain("|---|");
  });

  it("格子外面的 `<br>` 照原样是字（原始 HTML 不画），只有表格格子里的才换行", () => {
    const text = "## 甲\n\n第一行<br>还是同一段\n\n| 时期 | 用途 |\n|---|---|\n| 前朝 | 誊录<br>内府 |";
    render(<Field initial={text} />);
    const shown = screen.getByRole("document", { name: "参考资料正文" });
    expect(shown.querySelector("p")?.textContent).toBe("第一行<br>还是同一段");
    expect(shown.querySelectorAll("br")).toHaveLength(1);
    expect(shown.querySelector("td br")).not.toBeNull();
  });

  it("点「编辑」换回输入框、拿到光标，里面是原文一字不差；离开输入框再画回去", () => {
    render(<Field initial={MD} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑参考资料正文" }));
    const box = screen.getByRole("textbox", { name: "参考资料正文" });
    expect(box).toHaveValue(MD);
    expect(box).toHaveFocus();
    act(() => box.blur());
    expect(screen.queryByRole("textbox", { name: "参考资料正文" })).toBeNull();
    expect(screen.getByRole("document", { name: "参考资料正文" })).toBeInTheDocument();
  });

  it("点在画出来的那一块上也换回输入框（原来点进输入框就是在改）", () => {
    render(<Field initial={MD} />);
    fireEvent.click(screen.getByRole("document", { name: "参考资料正文" }));
    expect(screen.getByRole("textbox", { name: "参考资料正文" })).toHaveValue(MD);
  });

  it("存的是原文：在输入框里改一个字，写下去的是整段原文（记号、`<br>` 都在）", () => {
    const write = vi.fn();
    render(<Field initial={MD} write={write} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑参考资料正文" }));
    fireEvent.change(screen.getByRole("textbox", { name: "参考资料正文" }), { target: { value: MD.replace("宫中誊录", "宫中抄录") } });
    expect(write).toHaveBeenLastCalledWith(MD.replace("宫中誊录", "宫中抄录"));
    act(() => screen.getByRole("textbox", { name: "参考资料正文" }).blur());
    expect(screen.getByRole("document", { name: "参考资料正文" }).querySelector("table")?.textContent).toContain("宫中抄录");
  });

  it("改不动的时候（live 锁着、沿用别的时间点那一版）不给「编辑」，点了也不换", () => {
    render(<Field initial={MD} editable={false} />);
    expect(screen.queryByRole("button", { name: "编辑参考资料正文" })).toBeNull();
    fireEvent.click(screen.getByRole("document", { name: "参考资料正文" }));
    expect(screen.queryByRole("textbox", { name: "参考资料正文" })).toBeNull();
  });
});

describe("live 里原地那一份对比", () => {
  it("两边都是 Markdown：按块比", () => {
    const { container } = render(<LiveMarkdownDiff before={MD} after={MD.replace("宫中誊录", "宫中抄录")} label="参考资料正文" />);
    expect(container.querySelector("[data-md-diff-root]")).not.toBeNull();
    expect(container.querySelector('tr[data-md-row="changed"] [data-md-cell="changed"]')).not.toBeNull();
  });

  it("有一边不是 Markdown：照现在的逐字对照", () => {
    const { container } = render(<LiveMarkdownDiff before={PLAIN} after={MD} label="参考资料正文" />);
    expect(container.querySelector("[data-md-diff-root]")).toBeNull();
    expect(container.querySelector('[data-diff="added"]')).not.toBeNull();
  });
});
