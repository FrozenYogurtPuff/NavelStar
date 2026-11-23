import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SelectBar, SelectBox, SelectToggle, useListSelection } from "./listSelection";

/**
 * 五页多选删除的共用件（BATCHDELETE 第 4 步，`listSelection.tsx`）：勾、Shift 区间、全选只管筛出来的、勾一组 = 勾这一组全部、关掉 / Esc 清空。
 * 各页（章树……）另有自己那一份测试，这里只钉共用件本身。
 */

const FOUR = ["a", "b", "c", "d"];
const TWO = ["a", "b"];

function Harness({ order, onDelete = () => {}, blocked = null }: { order: readonly string[]; onDelete?: () => void; blocked?: string | null }) {
  const selection = useListSelection(order);
  return (
    <>
      <SelectToggle selection={selection} blocked={blocked} />
      <SelectBar selection={selection} blocked={blocked} busy={false} note={null} onDelete={onDelete} />
      {selection.on && (
        <>
          <SelectBox label="选中「卷一」里的全部章" state={selection.stateOf(TWO)} onPick={(checked, shift) => selection.pick(TWO, checked, shift)} />
          {order.map((id) => (
            <SelectBox key={id} label={`选中「${id}」`} state={selection.stateOf([id])} onPick={(checked, shift) => selection.pick([id], checked, shift)} />
          ))}
        </>
      )}
      <output data-testid="picked">{[...selection.picked].sort().join(",")}</output>
      <input aria-label="正文" />
    </>
  );
}

const picked = () => screen.getByTestId("picked").textContent;
const box = (id: string) => screen.getByRole("checkbox", { name: `选中「${id}」` });
const toggle = () => screen.getByRole("button", { name: "多选" });
const deleteButton = () => screen.getByRole("button", { name: /^删除/ });

describe("多选：勾、Shift 区间、全选、清空", () => {
  it("开了「多选」才有勾；勾两项，「删除 2 项」按得下去、点了交给页面", () => {
    const onDelete = vi.fn();
    render(<Harness order={FOUR} onDelete={onDelete} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(box("a"));
    fireEvent.click(box("c"));
    expect(picked()).toBe("a,c");
    expect(deleteButton()).toHaveTextContent("删除 2 项");
    fireEvent.click(deleteButton());
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("一项没勾：「删除」灰着，悬停说先勾", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    expect(deleteButton()).toBeDisabled();
    expect(deleteButton().parentElement).toHaveAttribute("title", "先勾上要删除的几项");
  });

  it("Shift + 点勾：从上一次点的那一格到这一格整段勾上；再 Shift 点一格取消，从上一次那一格到它整段取消", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("a"));
    fireEvent.click(box("d"), { shiftKey: true });
    expect(picked()).toBe("a,b,c,d");
    // 上一次点的是 d：Shift 点 b（勾着的）取消 b–d，a 留着。
    fireEvent.click(box("b"), { shiftKey: true });
    expect(picked()).toBe("a");
  });

  it("不按 Shift 只管点的那一格", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("a"));
    fireEvent.click(box("d"));
    expect(picked()).toBe("a,d");
  });

  it("勾一组 = 勾这一组全部；勾了其中一项那一组是半勾，点下去全勾上", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    const group = screen.getByRole("checkbox", { name: "选中「卷一」里的全部章" }) as HTMLInputElement;
    fireEvent.click(box("b"));
    expect(group.indeterminate).toBe(true);
    expect(group.checked).toBe(false);
    fireEvent.click(group);
    expect(picked()).toBe("a,b");
    expect(group.checked).toBe(true);
    fireEvent.click(group);
    expect(picked()).toBe("");
  });

  it("「全选」只管眼前这几行（筛过的），再点是全不选；筛掉的那一项不算进「删除 N 项」", () => {
    const { rerender } = render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("d"));
    rerender(<Harness order={TWO} />);
    expect(picked()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(picked()).toBe("a,b");
    expect(deleteButton()).toHaveTextContent("删除 2 项");
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(picked()).toBe("");
  });

  it("关掉「多选」：勾选清空，再开是空的", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("a"));
    fireEvent.click(toggle());
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(toggle());
    expect(picked()).toBe("");
  });

  it("Esc：关掉多选、清空；焦点在打字的框里时让给那个框", () => {
    render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("a"));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "正文" }), { key: "Escape" });
    expect(picked()).toBe("a");
    fireEvent.keyDown(box("a"), { key: "Escape" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(picked()).toBe("");
  });

  it("按不下去的时候（画着影子）：「多选」灰着、悬停说为什么；开着时「删除」也灰着", () => {
    const { rerender } = render(<Harness order={FOUR} />);
    fireEvent.click(toggle());
    fireEvent.click(box("a"));
    rerender(<Harness order={FOUR} blocked="正在预览 AI 的修改，不能删除" />);
    expect(deleteButton()).toBeDisabled();
    expect(deleteButton().parentElement).toHaveAttribute("title", "正在预览 AI 的修改，不能删除");
    // 开着时照样能关。
    fireEvent.click(toggle());
    expect(toggle()).toBeDisabled();
    expect(toggle().parentElement).toHaveAttribute("title", "正在预览 AI 的修改，不能删除");
  });
});
