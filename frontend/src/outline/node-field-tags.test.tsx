import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { droppedNodeValues, mergeNodeValues, nodeFieldTags } from "../fieldTemplates";
import type { FieldDef } from "../types";
import { NodeFieldTags } from "./NodeFieldTags";

// `LiveHit`（点一下跳到那一条提议）要会话；这里只看小标签画成什么样，换成一层壳。
vi.mock("../variants/liveShadowUi", () => ({
  LiveHit: ({ children, className }: { children: ReactNode; className?: string }) => <span className={className}>{children}</span>,
}));

/**
 * 计划节点的字段值（C2 B 步）：节点那一组值怎么改、怎么跟着模板清，大纲那一行的小标签怎么画。
 *
 * 作者看过的样子是 `└ 超市里的九条怜  [↘] [铺垫]`：单选 / 多选的值一个选项一枚小标签，任意值一枚淡色短签（长了截断、悬停看全）。
 */
const FIELDS: FieldDef[] = [
  { id: "dir", name: "方向", type: "single", options: [{ id: "up", label: "↗ 上行" }, { id: "down", label: "↘ 下行" }] },
  { id: "role", name: "作用", type: "single", options: [{ id: "setup", label: "铺垫" }, { id: "twist", label: "转折" }] },
  { id: "card", name: "期待卡", type: "text", options: [] },
  { id: "tags", name: "标签", type: "multi", options: [{ id: "a", label: "甲" }, { id: "b", label: "乙" }] },
];

describe("节点那一组值", () => {
  it("只改给了的几格，空值清掉那一格，别的（连不在模板里、留着不显示的）原样", () => {
    const current = { dir: "down", card: "3.10 对症之药", hidden: "别的线上的值" };
    expect(mergeNodeValues(current, { dir: "up", card: "", tags: [] })).toEqual({ dir: "up", hidden: "别的线上的值" });
    expect(current).toEqual({ dir: "down", card: "3.10 对症之药", hidden: "别的线上的值" });
  });

  it("模板删了字段：那一格没了；删了选项：单选那一格没了、多选去掉那一项，去空了也没了", () => {
    const after: FieldDef[] = [
      { ...FIELDS[0], options: [FIELDS[0].options[0]] },
      FIELDS[2],
      { ...FIELDS[3], options: [FIELDS[3].options[0]] },
    ];
    expect(droppedNodeValues({ dir: "down", role: "setup", card: "x", tags: ["a", "b"] }, FIELDS, after)).toEqual({ card: "x", tags: ["a"] });
    expect(droppedNodeValues({ dir: "up", tags: ["b"] }, FIELDS, after)).toEqual({ dir: "up" });
  });

  it("小标签按模板次序：单选 / 多选是选项签（选项文字原样），任意值是一枚文字签；没填的不画", () => {
    expect(nodeFieldTags(FIELDS, { tags: ["b", "a"], card: "3.10 对症之药", dir: "down" })).toEqual([
      { fieldId: "dir", name: "方向", kind: "option", text: "↘ 下行" },
      { fieldId: "card", name: "期待卡", kind: "text", text: "3.10 对症之药" },
      { fieldId: "tags", name: "标签", kind: "option", text: "乙" },
      { fieldId: "tags", name: "标签", kind: "option", text: "甲" },
    ]);
  });
});

describe("大纲那一行的字段小标签", () => {
  const tags = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>("[data-node-field-tag]")].map((one) => [one.dataset.nodeFieldTag, one.textContent, one.dataset.diff ?? ""]);

  it("单选画成选项签，任意值画成淡色短签、悬停看全", () => {
    const { container } = render(<NodeFieldTags fields={FIELDS} values={{ dir: "down", role: "setup", card: "3.10 对症之药，一段很长很长的期待" }} />);
    expect(tags(container)).toEqual([
      ["option", "↘ 下行", ""],
      ["option", "铺垫", ""],
      ["text", "3.10 对症之药，一段很长很长的期待", ""],
    ]);
    const text = container.querySelector<HTMLElement>('[data-node-field-tag="text"]')!;
    expect(text.title).toBe("期待卡：3.10 对症之药，一段很长很长的期待");
    expect(text.className).toContain("truncate");
    // 选项签不截断（选项文字短，截了就认不出是哪一个）。
    expect(container.querySelector<HTMLElement>('[data-node-field-tag="option"]')!.className).not.toContain("truncate");
  });

  it("线没有模板、或一格都没填：整块不画", () => {
    expect(render(<NodeFieldTags fields={[]} values={{ dir: "down" }} />).container.innerHTML).toBe("");
    expect(render(<NodeFieldTags fields={FIELDS} values={{}} />).container.innerHTML).toBe("");
  });

  it("live：改到的那几格旧的划掉、新的绿，一枚一枚的；没改到的照常画", () => {
    const { container } = render(
      <NodeFieldTags
        fields={FIELDS}
        values={{ dir: "down", role: "setup", tags: ["a"] }}
        change={{ before: { dir: "down", role: "setup", tags: ["a"] }, after: { dir: "up", tags: ["a", "b"] }, faint: false }}
      />,
    );
    expect(tags(container)).toEqual([
      ["option", "↘ 下行", "removed"],
      ["option", "↗ 上行", "added"],
      ["option", "铺垫", ""],
      // 多选里两边都有的那一项没动，照常画；多出来的那一项是新的。
      ["option", "甲", ""],
      ["option", "乙", "added"],
    ]);
  });

  it("live：清掉一格只有旧的划掉，原来没填只有新的", () => {
    const { container } = render(
      <NodeFieldTags
        fields={FIELDS}
        values={{ dir: "down" }}
        change={{ before: { dir: "down" }, after: { dir: null, card: "新期待" }, faint: false }}
      />,
    );
    expect(tags(container)).toEqual([
      ["option", "↘ 下行", "removed"],
      ["text", "新期待", "added"],
    ]);
  });
});
