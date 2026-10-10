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

  it("字段上下挪、删，选项上下挪、删：每一下当场交；到头的那颗按不动", () => {
    const { commits } = mount([SIDE, REALM, TITLE]);
    expect(screen.getByRole("button", { name: "上移字段「阵营」" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移字段「称号」" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "下移字段「阵营」" }));
    expect(commits.at(-1)!.map((field) => field.id)).toEqual(["f-realm", "f-side", "f-title"]);
    fireEvent.click(screen.getByRole("button", { name: "上移字段「称号」" }));
    expect(commits.at(-1)!.map((field) => field.id)).toEqual(["f-realm", "f-title", "f-side"]);
    fireEvent.click(screen.getByRole("button", { name: "删掉字段「境界」" }));
    expect(commits.at(-1)!.map((field) => field.id)).toEqual(["f-title", "f-side"]);

    const side = group("字段「阵营」");
    expect(within(side).getByRole("button", { name: "上移选项「正派」" })).toBeDisabled();
    fireEvent.click(within(side).getByRole("button", { name: "下移选项「正派」" }));
    expect(commits.at(-1)!.find((field) => field.id === "f-side")!.options.map((option) => option.id)).toEqual(["o-evil", "o-good"]);
    fireEvent.click(within(side).getByRole("button", { name: "删掉选项「反派」" }));
    expect(commits.at(-1)!.find((field) => field.id === "f-side")!.options).toEqual([{ id: "o-good", label: "正派" }]);
    expect(commits).toHaveLength(5);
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
