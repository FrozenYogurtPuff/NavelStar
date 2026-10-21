import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FieldDef, FieldValue } from "../types";
import { OPTION_PICKER_THRESHOLD, OptionPicker, optionMatches, usesOptionPicker } from "./OptionPicker";

/**
 * 选项多的单选 / 多选那个能搜的下拉框（`OptionPicker`，作者 10-21：「前端把选项多的单选、多选改成能搜的下拉框，这对所有字段都生效」）。
 * 这里直接挂它，问它自己的规矩；节点详情、设定卡两处用的是不是它，在 `option-picker-shared.test.tsx` 用模块探针问；真浏览器在
 * `e2e/long-options.spec.ts`。
 */

const LABELS = [
  "1.1 短期目标",
  "1.2 长期目标",
  "1.3 风光成就",
  "1.4 再惹麻烦",
  "1.5 冲突必爆",
  "1.6 计划进度",
  "2.1 解之以级",
  "2.6 天然克制",
  "3.1 珍稀资源",
  "4.2 AI 拉扯",
  "5.1 情感推进",
  "6.1 新地图",
  "7.1 身份揭秘",
  "8.1 反差萌",
];
const options = LABELS.map((label, at) => ({ id: `o${at}`, label }));
const single: FieldDef = { id: "f-card", name: "期待卡", type: "single", options };
const multi: FieldDef = { id: "f-story", name: "故事卡", type: "multi", options };
const idOf = (label: string) => options.find((one) => one.label === label)?.id ?? "";

function Harness({ field, initial, locked = false, onChange }: { field: FieldDef; initial: FieldValue; locked?: boolean; onChange?: (next: FieldValue) => void }) {
  const [value, setValue] = useState<FieldValue>(initial);
  return (
    <OptionPicker
      field={field}
      value={value}
      locked={locked}
      label={field.name}
      look="node"
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

const trigger = () => screen.getByRole("button", { name: "期待卡" });
const search = () => screen.getByRole("combobox", { name: /的选项$/ });
const listbox = () => screen.getByRole("listbox");
const shownOptions = () => within(listbox()).queryAllByRole("option").map((one) => one.textContent?.replace("✓", "") ?? "");

describe("门槛：选项多过 12 个才换成能搜的下拉框", () => {
  it("单选 / 多选：12 个照旧，13 个换；任意值多少都不换", () => {
    expect(OPTION_PICKER_THRESHOLD).toBe(12);
    const withOptions = (count: number, type: FieldDef["type"]): FieldDef => ({ ...single, type, options: options.slice(0, count) });
    expect(usesOptionPicker(withOptions(12, "single"))).toBe(false);
    expect(usesOptionPicker(withOptions(13, "single"))).toBe(true);
    expect(usesOptionPicker(withOptions(12, "multi"))).toBe(false);
    expect(usesOptionPicker(withOptions(13, "multi"))).toBe(true);
    expect(usesOptionPicker({ ...single, type: "text", options: [] })).toBe(false);
  });

  it("按选项文字的任意一截认，不只开头；不分大小写；空串全认", () => {
    expect(optionMatches("1.5 冲突必爆", "冲突")).toBe(true);
    expect(optionMatches("1.5 冲突必爆", "必爆")).toBe(true);
    expect(optionMatches("1.5 冲突必爆", "1.5")).toBe(true);
    expect(optionMatches("4.2 AI 拉扯", "ai")).toBe(true);
    expect(optionMatches("1.5 冲突必爆", "爆冲")).toBe(false);
    expect(optionMatches("1.5 冲突必爆", "  ")).toBe(true);
  });
});

describe("单选", () => {
  it("没选写「未填」；点开打「冲突」（中间一截）只剩对得上的；回车选中，列表关、焦点回到那颗按钮", () => {
    const changed = vi.fn();
    render(<Harness field={single} initial={null} onChange={changed} />);
    expect(trigger()).toHaveTextContent("未填");
    fireEvent.click(trigger());
    expect(search()).toHaveFocus();
    // 头一拍就不是藏着的：真浏览器不给 `visibility: hidden` 里的元素焦点（jsdom 给），藏着那一拍打的字落不进去（e2e 量到过）。
    expect(document.querySelector<HTMLElement>("[data-option-list]")?.style.visibility).not.toBe("hidden");
    // 没打字：最上面一项「未填」，后面全部选项。
    expect(shownOptions()).toEqual(["未填", ...LABELS]);
    fireEvent.change(search(), { target: { value: "冲突" } });
    expect(shownOptions()).toEqual(["1.5 冲突必爆"]);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(changed).toHaveBeenCalledWith(idOf("1.5 冲突必爆"));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger()).toHaveTextContent("1.5 冲突必爆");
    expect(trigger()).toHaveFocus();
  });

  it("编号也能搜；↑↓ 挪「当前那一项」，回车选它；Esc 关、不改", () => {
    const changed = vi.fn();
    render(<Harness field={single} initial={null} onChange={changed} />);
    fireEvent.click(trigger());
    fireEvent.change(search(), { target: { value: "1." } });
    expect(shownOptions()).toEqual(LABELS.filter((label) => label.includes("1.")));
    const active = () => document.getElementById(search().getAttribute("aria-activedescendant") ?? "")?.textContent;
    expect(active()).toBe("1.1 短期目标");
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(active()).toBe("1.3 风光成就");
    fireEvent.keyDown(search(), { key: "ArrowUp" });
    expect(active()).toBe("1.2 长期目标");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(trigger()).toHaveFocus();
    fireEvent.click(trigger());
    fireEvent.change(search(), { target: { value: "1." } });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(changed).toHaveBeenLastCalledWith(idOf("1.2 长期目标"));
  });

  it("选着一个时打开：当前那一项落在它上面（打着勾）；点「未填」清掉；点外面关", () => {
    const changed = vi.fn();
    render(<Harness field={single} initial={idOf("2.6 天然克制")} onChange={changed} />);
    fireEvent.click(trigger());
    const chosen = within(listbox()).getByRole("option", { name: "2.6 天然克制" });
    expect(chosen).toHaveAttribute("aria-selected", "true");
    expect(search().getAttribute("aria-activedescendant")).toBe(chosen.id);
    fireEvent.mouseDown(within(listbox()).getByRole("option", { name: "未填" }));
    expect(changed).toHaveBeenCalledWith(null);
    expect(trigger()).toHaveTextContent("未填");
    fireEvent.click(trigger());
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("没有对得上的：说一句，回车什么都不选", () => {
    const changed = vi.fn();
    render(<Harness field={single} initial={null} onChange={changed} />);
    fireEvent.click(trigger());
    fireEvent.change(search(), { target: { value: "不存在的卡" } });
    expect(within(listbox()).queryAllByRole("option")).toEqual([]);
    expect(listbox()).toHaveTextContent("没有对得上的选项");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(changed).not.toHaveBeenCalled();
  });

  it("只读（live 锁着）：照样显示当前那个，点不开", () => {
    render(<Harness field={single} initial={idOf("1.5 冲突必爆")} locked />);
    expect(trigger()).toHaveTextContent("1.5 冲突必爆");
    expect(trigger()).toBeDisabled();
    fireEvent.click(trigger());
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("多选", () => {
  const add = () => screen.getByRole("button", { name: "给「故事卡」添加" });
  const chips = () => [...document.querySelectorAll<HTMLElement>("[data-picked-option]")].map((one) => one.dataset.pickedOption);

  it("已选的摆成小签；「＋ 添加」点开能搜的列表，选过的打勾、再点取消，列表不关；按选项表的先后交出去", () => {
    const changed = vi.fn();
    render(<Harness field={multi} initial={[idOf("2.6 天然克制")]} onChange={changed} />);
    expect(chips()).toEqual(["2.6 天然克制"]);
    fireEvent.click(add());
    expect(listbox()).toHaveAttribute("aria-multiselectable", "true");
    // 多选没有「未填」那一项。
    expect(shownOptions()).toEqual(LABELS);
    fireEvent.change(search(), { target: { value: "冲突" } });
    fireEvent.mouseDown(within(listbox()).getByRole("option", { name: /冲突必爆/ }));
    expect(changed).toHaveBeenLastCalledWith([idOf("1.5 冲突必爆"), idOf("2.6 天然克制")]);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(within(listbox()).getByRole("option", { name: /冲突必爆/ })).toHaveAttribute("aria-selected", "true");
    expect(chips()).toEqual(["1.5 冲突必爆", "2.6 天然克制"]);
    // 再点一次：取消。
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(changed).toHaveBeenLastCalledWith([idOf("2.6 天然克制")]);
    expect(chips()).toEqual(["2.6 天然克制"]);
  });

  it("小签上的 × 去掉那一项", () => {
    const changed = vi.fn();
    render(<Harness field={multi} initial={[idOf("1.5 冲突必爆"), idOf("2.6 天然克制")]} onChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "去掉「1.5 冲突必爆」" }));
    expect(changed).toHaveBeenCalledWith([idOf("2.6 天然克制")]);
    expect(chips()).toEqual(["2.6 天然克制"]);
  });

  it("只读：小签照样摆，没有 ×、没有「＋ 添加」", () => {
    render(<Harness field={multi} initial={[idOf("1.5 冲突必爆")]} locked />);
    expect(chips()).toEqual(["1.5 冲突必爆"]);
    expect(screen.queryByRole("button", { name: "去掉「1.5 冲突必爆」" })).toBeNull();
    expect(screen.queryByRole("button", { name: "给「故事卡」添加" })).toBeNull();
  });
});
