import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { FIELD_TEMPLATE_PRESETS } from "../fieldTemplates";
import type { FieldDef } from "../types";
import { FieldTemplateEditor } from "./FieldTemplateEditor";

/**
 * 共用的字段编辑组件（C2，`FieldTemplateEditor`）自己的判据：分类设置、故事线设置（B 步）都用它，这里不挂会话、不认识分类，只问
 * 「交出去的是哪一份、什么时候交」。分类那一侧存不存、删有值的格子先确认，在 `card-category-fields.test.tsx`。
 */

const SIDE: FieldDef = {
  id: "f-side",
  name: "阵营",
  type: "single",
  options: [
    { id: "o-good", label: "正派" },
    { id: "o-evil", label: "反派" },
  ],
};
const REALM: FieldDef = { id: "f-realm", name: "境界", type: "text", options: [] };
const TITLE: FieldDef = { id: "f-title", name: "称号", type: "text", options: [] };

/** 照真用法摆：字段表在外面（`useState`），`onChange` 写回去，`onCommit` 记下来。 */
function mount(initial: FieldDef[], extra: { saved?: string[]; presets?: typeof FIELD_TEMPLATE_PRESETS; readOnly?: boolean } = {}) {
  let minted = 0;
  const newId = vi.fn(() => `new-${++minted}`);
  const commits: FieldDef[][] = [];
  const onCommit = (next: FieldDef[]) => {
    commits.push(next);
  };
  function Harness() {
    const [fields, setFields] = useState(initial);
    return (
      <FieldTemplateEditor
        fields={fields}
        onChange={setFields}
        onCommit={onCommit}
        newId={newId}
        savedIds={new Set(extra.saved ?? [])}
        presets={extra.presets}
        readOnly={extra.readOnly}
      />
    );
  }
  render(<Harness />);
  return { commits, newId };
}

const group = (name: string) => screen.getByRole("group", { name });
/** 交出去的那一份，只看形状（名字、类型、选项文字），id 另问。 */
const shape = (fields: readonly FieldDef[]) =>
  fields.map((field) => ({ name: field.name, type: field.type, options: field.options.map((option) => option.label) }));

describe("FieldTemplateEditor · 加字段、打字什么时候交", () => {
  it("加字段：新字段缺省任意值、名字框拿到焦点；当场交一笔（空名字的那一份，存不存是外面的事）", () => {
    const { commits } = mount([]);
    expect(screen.getByText("还没有字段。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "＋ 加字段" }));
    expect(commits).toEqual([[{ id: "new-1", name: "", type: "text", options: [] }]]);
    const row = group("第 1 个字段");
    expect(document.activeElement).toBe(within(row).getByLabelText("字段名"));
    expect(within(row).getByRole("combobox", { name: "第 1 个字段的类型" })).toHaveValue("text");
  });

  it("名字是打字：每一下不交；焦点挪到同一块里的类型框也不交（不然存下的是任意值、类型当场锁死）；挑了类型当场交，带着打好的名字", () => {
    const { commits } = mount([]);
    fireEvent.click(screen.getByRole("button", { name: "＋ 加字段" }));
    const name = within(group("第 1 个字段")).getByLabelText("字段名");
    fireEvent.change(name, { target: { value: "阵" } });
    fireEvent.change(name, { target: { value: "阵营" } });
    expect(commits).toHaveLength(1);
    const kind = screen.getByRole("combobox", { name: "字段「阵营」的类型" });
    fireEvent.blur(name, { relatedTarget: kind });
    expect(commits).toHaveLength(1);
    fireEvent.change(kind, { target: { value: "single" } });
    expect(commits).toHaveLength(2);
    expect(shape(commits[1])).toEqual([{ name: "阵营", type: "single", options: [] }]);
  });

  it("焦点离开这个字段那一块（或者回车）：打过的字交一笔；没打字的失焦不交", () => {
    const { commits } = mount([REALM, TITLE]);
    const name = within(group("字段「境界」")).getByLabelText("字段名");
    fireEvent.blur(name);
    expect(commits).toEqual([]);
    fireEvent.change(name, { target: { value: "修为" } });
    fireEvent.blur(name, { relatedTarget: within(group("字段「称号」")).getByLabelText("字段名") });
    expect(commits.map(shape)).toEqual([
      [
        { name: "修为", type: "text", options: [] },
        { name: "称号", type: "text", options: [] },
      ],
    ]);
    const other = within(group("字段「称号」")).getByLabelText("字段名");
    fireEvent.change(other, { target: { value: "名号" } });
    fireEvent.keyDown(other, { key: "Enter" });
    expect(commits).toHaveLength(2);
    expect(commits[1].map((field) => field.name)).toEqual(["修为", "名号"]);
    // 交过之后再失焦不重交。
    fireEvent.blur(other);
    expect(commits).toHaveLength(2);
  });

  it("单选的选项：加一个（焦点进新那一格）、打字离开才交；id 都是铸的新 id，值按它存", () => {
    const { commits } = mount([{ id: "f-side", name: "阵营", type: "single", options: [] }]);
    fireEvent.click(screen.getByRole("button", { name: "给字段「阵营」加选项" }));
    expect(commits).toHaveLength(1);
    const option = within(group("字段「阵营」")).getByLabelText("选项文字");
    expect(document.activeElement).toBe(option);
    fireEvent.change(option, { target: { value: "正派" } });
    expect(commits).toHaveLength(1);
    fireEvent.blur(option);
    expect(commits).toHaveLength(2);
    expect(commits[1]).toEqual([{ id: "f-side", name: "阵营", type: "single", options: [{ id: "new-1", label: "正派" }] }]);
  });
});

describe("FieldTemplateEditor · 改类型、挪、删", () => {
  it("已经存下的字段：类型只摆字样、改不了，旁边一句「类型不能改，删掉再加一个」；没存过的照样能挑", () => {
    const fresh: FieldDef = { id: "f-new", name: "标签", type: "multi", options: [] };
    mount([SIDE, fresh], { saved: ["f-side"] });
    const saved = group("字段「阵营」");
    expect(within(saved).queryByRole("combobox")).toBeNull();
    expect(saved.querySelector("[data-field-type]")?.textContent).toBe("单选");
    expect(within(saved).getByText("类型不能改，删掉再加一个")).toBeInTheDocument();
    const open = group("字段「标签」");
    expect(within(open).getByRole("combobox", { name: "字段「标签」的类型" })).toHaveValue("multi");
    expect(within(open).queryByText("类型不能改，删掉再加一个")).toBeNull();
  });

  it("没存过的字段换类型：换成任意值选项清空、单选多选之间选项留着；当场交", () => {
    const fresh: FieldDef = { id: "f-new", name: "标签", type: "single", options: [{ id: "o1", label: "甲" }] };
    const { commits } = mount([fresh]);
    const kind = screen.getByRole("combobox", { name: "字段「标签」的类型" });
    fireEvent.change(kind, { target: { value: "multi" } });
    fireEvent.change(kind, { target: { value: "text" } });
    expect(commits.map(shape)).toEqual([
      [{ name: "标签", type: "multi", options: ["甲"] }],
      [{ name: "标签", type: "text", options: [] }],
    ]);
  });

  it("删字段、删选项：每一下当场交", () => {
    const { commits } = mount([SIDE, REALM, TITLE]);
    fireEvent.click(screen.getByRole("button", { name: "删掉字段「境界」" }));
    expect(commits.at(-1)!.map((field) => field.id)).toEqual(["f-side", "f-title"]);
    fireEvent.click(within(group("字段「阵营」")).getByRole("button", { name: "删掉选项「反派」" }));
    expect(commits.at(-1)!.find((field) => field.id === "f-side")!.options).toEqual([{ id: "o-good", label: "正派" }]);
    expect(commits).toHaveLength(2);
  });
});

/* ==========================================================================
 * 先后：六点手柄（单子 fe-deferred-batch 第 5 条，照分类列表 `card-categories.test.tsx` 那一套；~~↑ ↓ 两颗按钮~~）
 * ========================================================================== */

/*
  jsdom 不排版：拖动要的位置在这里按 DOM 顺序摆出来（同 `card-categories.test.tsx` 的 `stubCategoryLayout`）。字段那一层顶在 100、
  每个字段一块 60 高；一个字段的选项那一层顶在那一块顶上往下 36，每个选项一行 24 高。别的元素一律 0。
*/
const FIELDS_TOP = 100;
const FIELD_H = 60;
const OPTION_H = 24;
const GRIP_X = 10;
function stubEditorLayout() {
  const box = (top: number, height: number) =>
    ({ left: 0, top, right: 400, bottom: top + height, width: 400, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const fieldTop = (row: Element) => {
    const rows = [...document.querySelectorAll("[data-field-row]")];
    return FIELDS_TOP + rows.indexOf(row) * FIELD_H;
  };
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches("[data-field-template-editor] > ul")) return box(FIELDS_TOP, FIELD_H * 3);
    if (this.hasAttribute("data-field-row")) return box(fieldTop(this), FIELD_H);
    const field = this.closest("[data-field-row]");
    if (field === null) return box(0, 0);
    const optionsTop = fieldTop(field) + 36;
    if (this.matches("ul")) return box(optionsTop, OPTION_H * 3);
    if (this.hasAttribute("data-option-row")) {
      const rows = [...field.querySelectorAll("[data-option-row]")];
      return box(optionsTop + rows.indexOf(this) * OPTION_H, OPTION_H);
    }
    return box(0, 0);
  });
}
const fieldMid = (index: number) => FIELDS_TOP + index * FIELD_H + FIELD_H / 2;
const optionMid = (fieldIndex: number, index: number) => FIELDS_TOP + fieldIndex * FIELD_H + 36 + index * OPTION_H + OPTION_H / 2;
const grip = (word: string) => screen.getByRole("button", { name: `拖动调整${word}的位置` });
function dragGrip(word: string, fromY: number, toY: number) {
  fireEvent.pointerDown(grip(word), { button: 0, clientX: GRIP_X, clientY: fromY });
  fireEvent.pointerMove(window, { clientX: GRIP_X, clientY: toY });
  fireEvent.pointerUp(window, { clientX: GRIP_X, clientY: toY });
}
const ids = (fields: readonly FieldDef[]) => fields.map((field) => field.id);
const optionIds = (fields: readonly FieldDef[], id: string) => fields.find((field) => field.id === id)!.options.map((option) => option.id);

describe("FieldTemplateEditor · 先后：六点手柄", () => {
  it("没有 ↑ ↓ 了；每个字段、每个选项左边一个六点手柄（平时不实、指到这一块 / 焦点在这一块才实），× 还在", () => {
    mount([SIDE, REALM]);
    expect(screen.queryAllByRole("button", { name: /^(上移|下移)/ })).toEqual([]);
    expect(document.querySelector("[data-field-template-editor]")?.textContent).not.toMatch(/[↑↓]/);
    const field = grip("字段「阵营」");
    expect(field.querySelectorAll("svg circle")).toHaveLength(6);
    expect(field.className).toMatch(/(^| )opacity-0( |$)/);
    expect(field.className).toContain("group-hover/field:opacity-100");
    expect(field.className).toContain("!cursor-grab");
    const option = grip("选项「正派」");
    expect(option.querySelectorAll("svg circle")).toHaveLength(6);
    expect(option.className).toContain("group-hover/option:opacity-100");
    expect(document.querySelectorAll("[data-field-handle]")).toHaveLength(2);
    expect(document.querySelectorAll("[data-option-handle]")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "删掉字段「阵营」" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删掉选项「正派」" })).toBeInTheDocument();
  });

  it("键盘：聚焦字段的手柄按 ↓ / ↑ 和下一个 / 上一个对调，当场交；焦点还在同一个手柄上；到头了不交", () => {
    const { commits } = mount([SIDE, REALM, TITLE]);
    grip("字段「阵营」").focus();
    fireEvent.keyDown(grip("字段「阵营」"), { key: "ArrowDown" });
    expect(ids(commits.at(-1)!)).toEqual(["f-realm", "f-side", "f-title"]);
    expect(document.activeElement).toBe(grip("字段「阵营」"));
    fireEvent.keyDown(grip("字段「称号」"), { key: "ArrowUp" });
    expect(ids(commits.at(-1)!)).toEqual(["f-realm", "f-title", "f-side"]);
    expect(document.activeElement).toBe(grip("字段「称号」"));
    fireEvent.keyDown(grip("字段「境界」"), { key: "ArrowUp" });
    fireEvent.keyDown(grip("字段「阵营」"), { key: "ArrowDown" });
    expect(commits).toHaveLength(2);
  });

  it("键盘：聚焦选项的手柄按 ↓ / ↑，只在这个字段的选项里换；到头了不交", () => {
    const { commits } = mount([SIDE, REALM]);
    fireEvent.keyDown(grip("选项「正派」"), { key: "ArrowDown" });
    expect(optionIds(commits.at(-1)!, "f-side")).toEqual(["o-evil", "o-good"]);
    expect(ids(commits.at(-1)!)).toEqual(["f-side", "f-realm"]);
    expect(document.activeElement).toBe(grip("选项「正派」"));
    fireEvent.keyDown(grip("选项「正派」"), { key: "ArrowUp" });
    expect(optionIds(commits.at(-1)!, "f-side")).toEqual(["o-good", "o-evil"]);
    fireEvent.keyDown(grip("选项「正派」"), { key: "ArrowUp" });
    expect(commits).toHaveLength(2);
  });

  it("拖字段：按住「称号」的手柄拖到最上面——拖着的时候那一块压淡、一条插入线；松手当场交整份新次序", () => {
    const { commits } = mount([SIDE, REALM, TITLE]);
    stubEditorLayout();
    fireEvent.pointerDown(grip("字段「称号」"), { button: 0, clientX: GRIP_X, clientY: fieldMid(2) });
    fireEvent.pointerMove(window, { clientX: GRIP_X, clientY: fieldMid(0) - 10 });
    const line = document.querySelector<HTMLElement>("[data-field-template-editor] > ul > [data-drop-line]");
    expect(line).not.toBeNull();
    expect(line?.style.top).toBe(`${-1}px`);
    expect(document.querySelector("[data-dragging]")?.getAttribute("data-field-row")).toBe("f-title");
    expect(document.querySelector("[data-dragging]")?.className).toContain("opacity-40");
    expect(commits).toEqual([]);
    fireEvent.pointerUp(window, { clientX: GRIP_X, clientY: fieldMid(0) - 10 });
    expect(commits.map(ids)).toEqual([["f-title", "f-side", "f-realm"]]);
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    expect(document.querySelector("[data-dragging]")).toBeNull();
  });

  it("拖选项：只在这个字段的选项里落；拖到组外停在组的头 / 尾", () => {
    const { commits } = mount([SIDE, REALM]);
    stubEditorLayout();
    // 「正派」往下拖，指针拖出了选项那一组（到「境界」那一块上）：落在这一组的尾巴上。
    dragGrip("选项「正派」", optionMid(0, 0), fieldMid(1) + 20);
    expect(optionIds(commits.at(-1)!, "f-side")).toEqual(["o-evil", "o-good"]);
    expect(ids(commits.at(-1)!)).toEqual(["f-side", "f-realm"]);
  });

  it("没过起步那几像素就松手、落回原位、按 Esc：都不交", () => {
    const { commits } = mount([SIDE, REALM, TITLE]);
    stubEditorLayout();
    dragGrip("字段「境界」", fieldMid(1), fieldMid(1) + 2);
    dragGrip("字段「境界」", fieldMid(1), fieldMid(1) + 12);
    fireEvent.pointerDown(grip("字段「境界」"), { button: 0, clientX: GRIP_X, clientY: fieldMid(1) });
    fireEvent.pointerMove(window, { clientX: GRIP_X, clientY: fieldMid(0) - 10 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { clientX: GRIP_X, clientY: fieldMid(0) - 10 });
    expect(commits).toEqual([]);
  });

  it("只读（画着影子的时候）：拖不起来、↑ / ↓ 不挪", () => {
    const { commits } = mount([SIDE, REALM], { readOnly: true });
    stubEditorLayout();
    expect(grip("字段「阵营」")).toHaveAttribute("aria-disabled", "true");
    expect(grip("字段「阵营」").className).toContain("!cursor-default");
    dragGrip("字段「境界」", fieldMid(1), fieldMid(0) - 10);
    fireEvent.keyDown(grip("字段「阵营」"), { key: "ArrowDown" });
    fireEvent.keyDown(grip("选项「正派」"), { key: "ArrowDown" });
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    expect(commits).toEqual([]);
  });
});

describe("FieldTemplateEditor · 不合规矩就地说", () => {
  it("没名字、重名、空选项、选项重复：说的就是 `templateProblem` 那一句；合规矩了那一句收起来", () => {
    mount([SIDE, REALM]);
    expect(document.querySelector("[data-template-problem]")).toBeNull();
    const realm = within(group("字段「境界」")).getByLabelText("字段名");
    fireEvent.change(realm, { target: { value: " 阵营 " } });
    expect(document.querySelector("[data-template-problem]")?.textContent).toBe("有两个字段都叫「阵营」。");
    fireEvent.change(realm, { target: { value: "" } });
    expect(document.querySelector("[data-template-problem]")?.textContent).toBe("第 2 个字段还没有名字。");
    fireEvent.change(realm, { target: { value: "境界" } });
    const evil = within(group("字段「阵营」")).getAllByLabelText("选项文字")[1];
    fireEvent.change(evil, { target: { value: "正派" } });
    expect(document.querySelector("[data-template-problem]")?.textContent).toBe("「阵营」里有两个选项都是「正派」。");
    fireEvent.change(evil, { target: { value: "  " } });
    expect(document.querySelector("[data-template-problem]")?.textContent).toBe("「阵营」有一个选项是空的。");
    fireEvent.change(evil, { target: { value: "反派" } });
    expect(document.querySelector("[data-template-problem]")).toBeNull();
  });
});

describe("FieldTemplateEditor · 套用预设", () => {
  it("不给 presets 就没有「套用预设」（设定卡分类不给）", () => {
    mount([SIDE]);
    expect(screen.queryByRole("combobox", { name: "套用预设" })).toBeNull();
  });

  it("选一套：照预设铸一份**整份换掉**——字段名、类型、选项文字逐字，每个字段、每个选项都是新铸的 id；再套一套又是一批新 id", () => {
    const { commits, newId } = mount([SIDE, REALM], { presets: FIELD_TEMPLATE_PRESETS });
    const picker = screen.getByRole("combobox", { name: "套用预设" });
    fireEvent.change(picker, { target: { value: "情绪折线" } });
    expect(commits).toHaveLength(1);
    const first = commits[0];
    expect(shape(first)).toEqual(FIELD_TEMPLATE_PRESETS[0].fields.map((field) => ({ ...field })));
    const firstIds = first.flatMap((field) => [field.id, ...field.options.map((option) => option.id)]);
    // 一个字段、一个选项一个 id，全是这一下铸的（原来的 f-side / o-good 一个都不留）。
    expect(firstIds).toHaveLength(newId.mock.calls.length);
    expect(new Set(firstIds).size).toBe(firstIds.length);
    expect(firstIds.every((id) => id.startsWith("new-"))).toBe(true);
    // 屏幕上换成了预设那两格；下拉回到「套用预设…」。
    expect(screen.queryByRole("group", { name: "字段「阵营」" })).toBeNull();
    expect(within(group("字段「作用」")).getAllByLabelText("选项文字").map((input) => (input as HTMLInputElement).value)).toEqual(
      FIELD_TEMPLATE_PRESETS[0].fields[1].options,
    );
    expect(picker).toHaveValue("");

    fireEvent.change(picker, { target: { value: "期待账" } });
    const second = commits[1];
    expect(shape(second)).toEqual(FIELD_TEMPLATE_PRESETS[1].fields.map((field) => ({ ...field })));
    const secondIds = second.flatMap((field) => [field.id, ...field.options.map((option) => option.id)]);
    expect(secondIds.some((id) => firstIds.includes(id))).toBe(false);
  });
});

describe("FieldTemplateEditor · 锁着", () => {
  it("readOnly：照样摆出来，名字框只读，按钮、类型框都按不动，一笔不交", () => {
    const fresh: FieldDef = { id: "f-new", name: "标签", type: "single", options: [] };
    const { commits } = mount([SIDE, fresh], { saved: ["f-side"], readOnly: true, presets: FIELD_TEMPLATE_PRESETS });
    expect(within(group("字段「阵营」")).getByLabelText("字段名")).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "＋ 加字段" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删掉字段「阵营」" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "字段「标签」的类型" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "套用预设" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "＋ 加字段" }));
    const name = within(group("字段「阵营」")).getByLabelText("字段名");
    fireEvent.change(name, { target: { value: "立场" } });
    fireEvent.blur(name);
    expect(commits).toEqual([]);
    expect(name).toHaveValue("阵营");
    expect(screen.getAllByLabelText("字段名")).toHaveLength(2);
  });
});
