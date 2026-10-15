import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditableLiveDiff } from "./EditableLiveDiff";
import { textOf } from "./diffEditing";
import type { TextCellEdit } from "./proposalCellEdit";

/**
 * 一格能直接改的 diff（作者 10-15 第 4 条）。jsdom 不会替人打字，这里照浏览器打字时做的那件事做：改那一块里的文字节点、落光标、发一次 `input`——
 * 读回来、交给 `save` 的那一份字对不对、删掉的那几截有没有混进去、撤销一处是不是只动那一处。真浏览器里的手感在 `e2e/inline-edit-proposal.spec.ts`。
 */

function edit(save: (next: string) => void, ai: string): TextCellEdit {
  return { itemId: "i1", path: ["description"], key: "i1:description", ai, state: null, save };
}

/** 照浏览器那样打几个字：在 `node` 末尾接上 `typed`，光标落在后面，发 `input`。 */
function typeInto(host: HTMLElement, node: Text, typed: string) {
  node.nodeValue = `${node.nodeValue ?? ""}${typed}`;
  const range = document.createRange();
  range.setStart(node, node.nodeValue.length);
  range.collapse(true);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.input(host);
}

const hostOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-diff-edit]")!;

describe("在 diff 上直接改", () => {
  it("能改的那一块：删掉的那几截挂着「不算字、落不进光标」，读回来的是「改后」那一份", () => {
    const { container } = render(<EditableLiveDiff before="春天来了，花开了。" after="夏天来了，花谢了。" oneLine={false} edit={edit(vi.fn(), "夏天来了，花谢了。")} />);
    const host = hostOf(container);
    expect(host.getAttribute("contenteditable")).toBe("true");
    for (const removed of host.querySelectorAll('[data-diff="removed"]')) {
      expect(removed.getAttribute("contenteditable")).toBe("false");
      expect(removed.hasAttribute("data-edit-skip")).toBe(true);
    }
    expect(textOf(host)).toBe("夏天来了，花谢了。");
  });

  it("打几个字：交给 `save` 的是改后那一份加上新字（不带删掉的字），屏幕上新字原位标绿", () => {
    const save = vi.fn();
    const { container } = render(<EditableLiveDiff before="春天来了，花开了。" after="夏天来了，花谢了。" oneLine={false} edit={edit(save, "夏天来了，花谢了。")} />);
    const host = hostOf(container);
    const added = host.querySelectorAll<HTMLElement>('[data-diff="added"]')[1];
    act(() => typeInto(host, added.firstChild as Text, "尽"));
    expect(save).toHaveBeenLastCalledWith("夏天来了，花谢尽了。");
    const now = hostOf(container);
    expect(Array.from(now.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent)).toEqual(["夏", "谢尽"]);
  });

  it("悬停一处出「撤销这一处」：点了那一处回到书里的字，前后两处原样", () => {
    const save = vi.fn();
    const before = "春天来了，花开了，鸟叫了。";
    const after = "夏天来了，花谢了，鸟飞了。";
    const { container } = render(<EditableLiveDiff before={before} after={after} oneLine={false} edit={edit(save, after)} />);
    const middle = hostOf(container).querySelector<HTMLElement>('[data-hunk="1"]')!;
    fireEvent.mouseOver(middle);
    fireEvent.click(screen.getByRole("button", { name: "撤销这一处" }));
    expect(save).toHaveBeenLastCalledWith("夏天来了，花开了，鸟飞了。");
    // 那一处没了，另两处还在。
    expect(Array.from(hostOf(container).querySelectorAll('[data-diff="added"]')).map((one) => one.textContent)).toEqual(["夏", "飞"]);
  });

  it("一行的格子：回车不收（不往名字里塞换行）", () => {
    const save = vi.fn();
    const { container } = render(<EditableLiveDiff before="沈砚" after="沈砚之" oneLine edit={edit(save, "沈砚之")} />);
    fireEvent.keyDown(hostOf(container), { key: "Enter" });
    expect(save).not.toHaveBeenCalled();
  });

  it("存不上：那一格底下说一句人话", () => {
    const failed: TextCellEdit = { ...edit(vi.fn(), "夏"), state: { of: "failed", failure: "没存上：「description」这一格不能是空的" } };
    render(<EditableLiveDiff before="春" after="夏" oneLine edit={failed} />);
    expect(screen.getByRole("alert").textContent).toBe("没存上：「description」这一格不能是空的");
  });
});
