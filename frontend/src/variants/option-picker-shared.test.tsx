import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { stubPlanServer } from "../outline/planServer.testkit";
import { OutlineWorkbench } from "../outline/OutlineWorkbench";
import { SessionProvider, useSession, type Session } from "../session";
import type { FieldDef, Work } from "../types";
import { stubCardServer } from "./cardServer.testkit";
import { OptionPicker } from "./OptionPicker";
import { VariantA } from "./VariantA";

/*
  「所有用到字段值的地方都走同一个组件，不许各写一份」（CONTROL 10-21 的单子）：只比画出来的样子拦不住逐字抄一份。这里把真组件包成
  `vi.fn`（模块探针），问计划节点详情、设定卡那两处各调没调它、调的是哪一格；选项少的那一格两处都不调（照旧按钮 / 下拉）。
*/
vi.mock("./OptionPicker", async (importOriginal) => {
  const real = await importOriginal<typeof import("./OptionPicker")>();
  return { ...real, OptionPicker: vi.fn(real.OptionPicker) };
});

const many = Array.from({ length: 13 }, (_, at) => ({ id: `o-${at}`, label: `${Math.floor(at / 4) + 1}.${(at % 4) + 1} 第${at + 1}张` }));
const LONG: FieldDef = { id: "f-long", name: "期待卡", type: "single", options: many };
const SHORT: FieldDef = { id: "f-short", name: "阶段", type: "single", options: [{ id: "s1", label: "埋" }, { id: "s2", label: "加码" }, { id: "s3", label: "兑现" }] };

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

/** 每一次调到它时那一格是哪一格、长什么样（`look`）。 */
const calls = () => vi.mocked(OptionPicker).mock.calls.map(([props]) => [props.field.id, props.look]);

afterEach(() => {
  current = null;
  vi.mocked(OptionPicker).mockClear();
  vi.unstubAllGlobals();
});

describe("节点详情、设定卡两处走的是同一个能搜的下拉框", () => {
  it("计划节点详情：选项多的那一格调它（look=node），选项少的那一格照旧一排按钮", () => {
    const book: Work = { ...work, lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [LONG, SHORT] } : line)) };
    stubPlanServer(book);
    render(
      <SessionProvider work={book} initialSurface="plan">
        <Probe />
        <OutlineWorkbench />
      </SessionProvider>,
    );
    act(() => session().setNodeId("n1"));
    expect(new Set(calls().map((one) => one.join(":")))).toEqual(new Set(["f-long:node"]));
    const details = screen.getByRole("complementary", { name: "节点详情" });
    expect(within(within(details).getByRole("group", { name: "字段 阶段" })).getAllByRole("radio").map((one) => one.textContent)).toEqual(["埋", "加码", "兑现", "未填"]);
  });

  it("设定卡：选项多的那一格调它（look=card），选项少的那一格照旧原生下拉", () => {
    const book: Work = {
      ...work,
      cardCategories: work.cardCategories.map((one) => (one.name === "人物" ? { ...one, fields: [LONG, SHORT] } : one)),
    };
    stubCardServer(book);
    render(
      <SessionProvider work={book} initialSurface="world">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    act(() => {
      session().setConceptId("k1");
      session().setSettingView("concept");
    });
    expect(new Set(calls().map((one) => one.join(":")))).toEqual(new Set(["f-long:card"]));
    const main = document.querySelector<HTMLElement>("[data-world-main]")!;
    expect(within(main).getByRole("combobox", { name: "阶段" }).tagName).toBe("SELECT");
  });
});
