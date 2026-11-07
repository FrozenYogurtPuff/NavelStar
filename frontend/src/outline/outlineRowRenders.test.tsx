import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WRITE_DELAY } from "../api/writeQueue";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { OutlineWorkbench } from "./OutlineWorkbench";
import { stubPlanServer } from "./planServer.testkit";

/*
  大纲每一行画一次就调一次 `useFieldSizingFallback(titleRef, node.title, { width: true })`（`OutlineRowView` 的标题框）：包一层探针（真实现照跑），
  按标题记下每一次——记下来的就是这一拍画了哪几行。只记 `width: true` 那一种（别处的一行标题框 `OneLineTitle` 不带它）。
*/
const drawn = vi.hoisted(() => ({ titles: [] as string[] }));
vi.mock("../fieldSizingFallback", async (importOriginal) => {
  const real = await importOriginal<typeof import("../fieldSizingFallback")>();
  return {
    ...real,
    useFieldSizingFallback: (...args: Parameters<typeof real.useFieldSizingFallback>) => {
      if (args[2]?.width === true) drawn.titles.push(args[1]);
      real.useFieldSizingFallback(...args);
    },
  };
});

/**
 * 故事线大纲每打一个字**只重画那一行和它的上级**（EXP-BATCH4 单 20 · B3）。行是 `memo` 的、行对象按节点共享（`outlineModel.outlineView`），
 * 但行里只要还订阅着会话（~~`useLiveRecalled()`~~），作者每打一个字会话换一份，所有行照样全重画——真浏览器里 1,500 行打 5 个字，行那一层 2 秒。
 *
 * 种子里主线（l1）：1 沈砚入巡夜司（n1）> 1.1 名册第三十七行（n2）> 1.1.1 墨点是谁点的（n7）；2 青绫私信（n3）> 2.1 南市放火（n4）；3 当众揭穿（n6）。
 * 北衙旧案（l2）：1 北衙抄档旧事（n5）、2 核心诡计 · 青绫辨伪（n8）。在 1.1.1 上打字：画的只该是它、1.1、1。
 */
describe("故事线大纲打一个字只重画那一行和它的上级（EXP-BATCH4 单 20 · B3）", () => {
  it("在 1.1.1 的标题上打字：这一拍、写进去落定那一拍，画的都只有 1.1.1、1.1、1（~~每一行都重画~~）", async () => {
    stubPlanServer(work);
    render(
      <SessionProvider work={work} initialSurface="plan">
        <OutlineWorkbench />
      </SessionProvider>,
    );
    const outline = screen.getByRole("tree", { name: "故事线大纲" });
    const field = within(within(outline).getByRole("region", { name: "主线" })).getByRole("textbox", { name: "1.1.1 标题" }) as HTMLTextAreaElement;
    const rows = within(outline).getAllByRole("textbox", { name: / 标题$/ }).length;
    expect(rows).toBeGreaterThan(5);
    // 先点进去：选中那一行、光标落到那一行，这一下本来就要全画（选中的是哪一行变了）。量的是之后打字那几下。
    act(() => {
      field.focus();
    });
    fireEvent.click(field);
    const was = field.value;

    drawn.titles.length = 0;
    fireEvent.change(field, { target: { value: `${was}雨` } });
    expect(new Set(drawn.titles)).toEqual(new Set([`${was}雨`, "名册第三十七行", "沈砚入巡夜司"]));

    // 写进去、落定（合并器那一拍过去、回包回来）：落定那一下也不该把别的行重画一遍。
    drawn.titles.length = 0;
    await act(() => new Promise((resolve) => setTimeout(resolve, WRITE_DELAY + 50)));
    await act(async () => {
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    });
    expect(drawn.titles.filter((title) => ![`${was}雨`, "名册第三十七行", "沈砚入巡夜司"].includes(title))).toEqual([]);
  });
});
