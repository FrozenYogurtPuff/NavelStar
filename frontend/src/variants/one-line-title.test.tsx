import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { OneLineTitle, oneLine } from "./OneLineTitle";

/**
 * 世界观页大标题那一格（`OneLineTitle`，作者 10-21：「世界观卡的标题应该显示全，修改」）：显示上折行，存的还是一行字。jsdom 不排版，折行、
 * 长高在 `e2e/world-card-title.spec.ts` 里量；这里问「一行字」那几条规矩。
 */

function Field({ initial = "沈砚", onBlur }: { initial?: string; onBlur?: () => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <OneLineTitle label="设定标题" value={value} onChange={setValue} onBlur={onBlur} />
      <output data-testid="stored">{JSON.stringify(value)}</output>
    </>
  );
}

const field = () => screen.getByRole("textbox", { name: "设定标题" }) as HTMLTextAreaElement;
const stored = () => JSON.parse(screen.getByTestId("stored").textContent ?? "null") as string;

describe("世界观卡的标题那一格：显示上折行，存的是一行字", () => {
  it("是一个一行起步、跟着字长高的框（`textarea` + `field-sizing: content`），不是单行 `input`", () => {
    render(<Field />);
    expect(field().tagName).toBe("TEXTAREA");
    expect(field()).toHaveAttribute("rows", "1");
    expect(field().className.split(/\s+/)).toEqual(expect.arrayContaining(["[field-sizing:content]", "overflow-hidden", "resize-none", "w-full"]));
  });

  it("回车不换行、失焦（外面挂的 onBlur 照常走）；输入法组字时的回车不算", () => {
    const blur = vi.fn();
    render(<Field onBlur={blur} />);
    field().focus();
    // 组字时的回车：上屏，不拦、不失焦。
    expect(fireEvent.keyDown(field(), { key: "Enter", isComposing: true })).toBe(true);
    expect(document.activeElement).toBe(field());
    expect(fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 })).toBe(true);
    expect(document.activeElement).toBe(field());
    // 平常的回车：拦下（不换行），失焦。
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
    expect(document.activeElement).not.toBe(field());
    expect(blur).toHaveBeenCalledTimes(1);
    expect(stored()).toBe("沈砚");
  });

  it("粘贴多行字：换行变成空格，接在光标那儿（浏览器不给 insertText 时自己拼）", () => {
    render(<Field initial="沈砚" />);
    field().focus();
    field().setSelectionRange(1, 1);
    const pasted = fireEvent.paste(field(), { clipboardData: { getData: () => "甲\n乙\r\n丙" } });
    expect(pasted).toBe(false);
    expect(stored()).toBe("沈甲 乙 丙砚");
  });

  it("粘贴一行字：照浏览器原样（不拦）", () => {
    render(<Field />);
    expect(fireEvent.paste(field(), { clipboardData: { getData: () => "一行字" } })).toBe(true);
  });

  it("别的路进来的换行（拖进来、改值）：存之前换成空格", () => {
    render(<Field />);
    fireEvent.change(field(), { target: { value: "甲\n乙" } });
    expect(stored()).toBe("甲 乙");
    expect(oneLine("a\r\nb\rc\nd")).toBe("a b c d");
  });
});
