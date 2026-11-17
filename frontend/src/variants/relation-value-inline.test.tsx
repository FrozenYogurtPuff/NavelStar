import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import type { LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { stubCardServer } from "./cardServer.testkit";
import { VariantA } from "./VariantA";

/**
 * 关系卡抬头：「值」那一格删了，改成点箭头上的字就地改（作者 10-07：「删掉绿色框的部分，改为在黄色框中的部分可以点击文本修改；在无文本
 * 的时候黄色框中有淡色的 placeholder 提示这里还没有值」；order-fe-relation-value-inline）。写入落在 `cardServer.testkit.ts` 那份假后端上，
 * 每条既问屏幕也问「书里变成了什么」。
 *
 * 样例书：rel1「沈砚 →怀疑→ 程录事」，rel2「沈砚 →隶属→ 巡夜司」。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function openRelation(id = "rel1", book: Work = work) {
  current = null;
  const server = stubCardServer(book);
  render(
    <SessionProvider work={book} initialSurface="world">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  act(() => {
    session().setRelationId(id);
    session().setSettingView("relation");
  });
  return server;
}

async function settle() {
  await act(async () => {
    current?.flushCardWrites();
    for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const main = () => within(document.querySelector<HTMLElement>("[data-world-main]")!);
const valueButton = () => main().getByRole("button", { name: /^关系的值：/ });
const valueField = () => main().getByRole("textbox", { name: "关系的值" });
/** 抬头那张图箭头上那一格现在写着什么（按钮或输入框里的字）。 */
const onArrow = () => document.querySelector("[data-world-main] h2 [data-relation-arrow] [data-relation-value]")?.textContent;
/** 发到这条关系上的那几笔（只看 `PATCH /relations/{id}`）。 */
const patches = (server: ReturnType<typeof stubCardServer>, id = "rel1") =>
  server.log.filter((one) => one.method === "PATCH" && one.path === `/relations/${id}`).map((one) => one.body);

function edit(text: string) {
  fireEvent.click(valueButton());
  fireEvent.change(valueField(), { target: { value: text } });
}

describe("关系卡抬头 · 值在箭头上就地改", () => {
  it("抬头那一行没有「值」那一格了：分类、方向照旧", () => {
    openRelation();
    expect(main().queryByLabelText("值")).toBeNull();
    expect(main().queryByText("值", { exact: true })).toBeNull();
    expect(main().getByLabelText("分类")).toBeInTheDocument();
    expect(main().getByLabelText("关系方向")).toBeInTheDocument();
  });

  it("平时：箭头上那个字就是一颗按钮，读屏名字「关系的值：怀疑，点击修改」", () => {
    openRelation();
    expect(valueButton()).toHaveAccessibleName("关系的值：怀疑，点击修改");
    expect(valueButton().tagName).toBe("BUTTON");
    expect(onArrow()).toBe("怀疑");
  });

  it("点它 → 原地换成输入框、光标在末尾 → 改字回车 → 发一笔 value，箭头上是新字，焦点回到那颗按钮", async () => {
    const server = openRelation();
    fireEvent.click(valueButton());
    const field = valueField() as HTMLInputElement;
    expect(field).toHaveFocus();
    expect(field.value).toBe("怀疑");
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 2]);
    fireEvent.change(field, { target: { value: "猜忌" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(patches(server)).toEqual([{ value: "猜忌" }]);
    expect(server.relation("rel1")?.value).toBe("猜忌");
    expect(onArrow()).toBe("猜忌");
    expect(valueButton()).toHaveFocus();
    expect(valueButton()).toHaveAccessibleName("关系的值：猜忌，点击修改");
  });

  /** 证伪：Esc 也写了——红在「一笔不发」那一句。 */
  it("Esc：放弃，回到原来的字，一笔不发", async () => {
    const server = openRelation();
    edit("猜忌");
    fireEvent.keyDown(valueField(), { key: "Escape" });
    await settle();
    expect(main().queryByRole("textbox", { name: "关系的值" })).toBeNull();
    expect(onArrow()).toBe("怀疑");
    expect(patches(server)).toEqual([]);
    expect(server.relation("rel1")?.value).toBe("怀疑");
    expect(valueButton()).toHaveFocus();
  });

  /** 证伪：失焦不写——红在这一条。 */
  it("失焦：定下来，发一笔", async () => {
    const server = openRelation();
    edit("提防");
    fireEvent.blur(valueField());
    await settle();
    expect(patches(server)).toEqual([{ value: "提防" }]);
    expect(onArrow()).toBe("提防");
  });

  it("没改（回车、失焦都一样）就不发；首尾空白去掉，去掉之后和原来一样也不发", async () => {
    const server = openRelation();
    fireEvent.click(valueButton());
    fireEvent.keyDown(valueField(), { key: "Enter" });
    edit("  怀疑 ");
    fireEvent.blur(valueField());
    await settle();
    expect(patches(server)).toEqual([]);
    edit(" 猜忌  ");
    fireEvent.keyDown(valueField(), { key: "Enter" });
    await settle();
    expect(patches(server)).toEqual([{ value: "猜忌" }]);
  });

  it("回车之后输入框换回按钮，那一下失焦不再算一次：只发一笔", async () => {
    const server = openRelation();
    edit("猜忌");
    const field = valueField();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    await settle();
    expect(patches(server)).toEqual([{ value: "猜忌" }]);
  });

  /** 证伪：值空时不显示提示——红在「还没有值」那几句。 */
  it("值空着：箭头上一行淡字「还没有值」（读屏「关系的值：还没有值，点击填写」），点它就能填；输入框空着时同样是那行淡字", async () => {
    const blank: Work = { ...work, relations: work.relations.map((one) => (one.id === "rel1" ? { ...one, value: "" } : one)) };
    const server = openRelation("rel1", blank);
    expect(valueButton()).toHaveAccessibleName("关系的值：还没有值，点击填写");
    expect(onArrow()).toBe("还没有值");
    expect(valueButton()).toHaveAttribute("data-relation-value-empty");
    // 淡：颜色和有值时不是同一个（有值是琥珀色那一个）。
    expect(valueButton().className).toContain("text-(color:--c-c5b8a8)");
    expect(valueButton().className).not.toContain("text-(color:--c-9a5a00)");
    fireEvent.click(valueButton());
    expect(valueField()).toHaveAttribute("placeholder", "还没有值");
    expect(valueField()).toHaveValue("");
    fireEvent.change(valueField(), { target: { value: "怀疑" } });
    fireEvent.keyDown(valueField(), { key: "Enter" });
    await settle();
    expect(patches(server)).toEqual([{ value: "怀疑" }]);
    expect(onArrow()).toBe("怀疑");
  });

  it("清空回车：写成空串，箭头上回到「还没有值」", async () => {
    const server = openRelation();
    edit("");
    fireEvent.keyDown(valueField(), { key: "Enter" });
    await settle();
    expect(patches(server)).toEqual([{ value: "" }]);
    expect(onArrow()).toBe("还没有值");
  });

  it("只有抬头那一处能点：卡片那一列那一行、概念卡上关系那一段的箭头照旧只显示", () => {
    openRelation();
    const listRow = document.querySelector('[data-world-list] [data-setting-row="rel1"]');
    expect(listRow?.querySelector("[data-relation-value]")?.tagName).toBe("SPAN");
    act(() => {
      session().setConceptId("k1");
      session().setSettingView("concept");
    });
    expect(main().queryByRole("button", { name: /^关系的值：/ })).toBeNull();
  });

  /**
   * 中文输入法拼字时的回车是选字、Esc 是撤掉拼了一半的字，都不是给这一格的（`ime.ts` 那一段）。坏了的话，打「猜忌」拼到一半回车选字，
   * 半截拼音就存成了关系的值。证伪：删掉 `RelationValueInline` 里输入法那一句——红在「拼字中回车：不发、还在编辑」那一句。
   */
  it("输入法拼字中（isComposing）回车是选字：不发、还在编辑；拼完再回车，发一笔", async () => {
    const server = openRelation();
    fireEvent.click(valueButton());
    const field = valueField();
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: "cai" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    await settle();
    expect(patches(server)).toEqual([]);
    expect(valueField()).toHaveFocus();
    expect(valueField()).toHaveValue("cai");

    fireEvent.change(field, { target: { value: "猜忌" } });
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(patches(server)).toEqual([{ value: "猜忌" }]);
    expect(onArrow()).toBe("猜忌");
  });

  it("输入法拼字中（isComposing）按 Esc 是撤掉拼了一半的字：不放弃、还在编辑；拼完再按 Esc 才放弃，一笔不发", async () => {
    const server = openRelation();
    fireEvent.click(valueButton());
    const field = valueField();
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: "ti" } });
    fireEvent.keyDown(field, { key: "Escape", isComposing: true });
    expect(valueField()).toHaveFocus();
    expect(valueField()).toHaveValue("ti");

    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: "Escape" });
    await settle();
    expect(main().queryByRole("textbox", { name: "关系的值" })).toBeNull();
    expect(onArrow()).toBe("怀疑");
    expect(patches(server)).toEqual([]);
  });

  it("锁着（画着 live 的影子）：照旧一行字，点不进；live 改值时画逐字 diff、也点不进", () => {
    openRelation();
    const changed: LiveTarget = {
      itemId: "live-rel1",
      kind: "card.fields",
      place: { page: "world", worldPane: "setting", settingView: "relation", conceptId: null, relationId: "rel1" },
      paint: {
        of: "fields",
        subject: "rel1",
        before: { value: { label: "值", value: "怀疑" } },
        after: { value: { label: "值", value: "猜忌" } },
        from: null,
        to: null,
      },
      drifted: false,
    };
    act(() => session().toggleChangePreview(changed));
    expect(main().queryByRole("button", { name: /^关系的值：/ })).toBeNull();
    expect(main().queryByRole("textbox", { name: "关系的值" })).toBeNull();
    const onCard = document.querySelector("[data-world-main] h2 [data-relation-arrow] [data-relation-value]");
    expect(onCard?.querySelector('[data-diff="added"]')?.textContent).toBe("猜忌");
    expect(onCard?.querySelector('[data-diff="removed"]')?.textContent).toBe("怀疑");
    act(() => session().liveExit());
    expect(valueButton()).toHaveAccessibleName("关系的值：怀疑，点击修改");
  });
});
