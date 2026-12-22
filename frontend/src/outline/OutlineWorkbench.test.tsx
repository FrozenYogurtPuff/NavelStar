import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WRITE_DELAY } from "../api/writeQueue";
import { emptyWork, work } from "../fixture";
import { COMPOSING } from "../ime.testkit";
import { SessionProvider, useSession, type Session } from "../session";
import type { PlanNode, Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { OutlineWorkbench } from "./OutlineWorkbench";
import { stubPlanServer } from "./planServer.testkit";

/**
 * 故事线大纲（正式版，作者 10-06）：每一下改的是书。测试问三件事——屏幕上变成了什么、书里变成了什么（`server.outline`，假后端照
 * 后端的规矩落盘，`planServer.testkit.ts`）、发了哪几笔（`server.log`）。乐观更新让屏幕先变，书没变的那种对不上，只看屏幕看不出来。
 *
 * 种子里主线（l1）：1 沈砚入巡夜司（n1）> 1.1 名册第三十七行（n2）> 1.1.1 墨点是谁点的（n7）；2 青绫私信（n3）> 2.1 南市放火（n4）；
 * 3 当众揭穿（n6）。北衙旧案（l2）：1 北衙抄档旧事（n5）、2 核心诡计 · 青绫辨伪（n8）。
 */

function openOutline(source: Work = work, initialNodes?: readonly PlanNode[]) {
  const server = stubPlanServer(initialNodes === undefined ? source : { ...source, nodes: [...initialNodes] });
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={source} initialSurface="plan" initialNodes={initialNodes}>
      <Capture />
      <OutlineWorkbench />
    </SessionProvider>,
  );
  return { server, session: () => seen.current! };
}

/** 写入链跑完：合并器攒字那一拍（`WRITE_DELAY`）过去，排着的请求都发出去、回来。 */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, WRITE_DELAY + 50)));
  await act(async () => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  });
}

const lineRegion = (name = "主线") => within(screen.getByRole("tree", { name: "故事线大纲" })).getByRole("region", { name });

const titleField = (number: string, line = "主线") =>
  within(lineRegion(line)).getByRole("textbox", { name: `${number} 标题` }) as HTMLTextAreaElement;

/** 屏幕上这条线从上到下：「编号:标题」。 */
const titles = (line = "主线") =>
  (within(lineRegion(line)).queryAllByRole("textbox", { name: / 标题$/ }) as HTMLTextAreaElement[]).map(
    (field) => `${field.getAttribute("aria-label")!.replace(" 标题", "")}:${field.value}`,
  );

const focusedLabel = () => document.activeElement?.getAttribute("aria-label") ?? null;

function placeCaret(field: HTMLTextAreaElement, caret: number) {
  act(() => field.focus());
  field.setSelectionRange(caret, caret);
}

function press(field: HTMLElement, key: string, init: Partial<KeyboardEventInit> & { keyCode?: number } = {}) {
  fireEvent.keyDown(field, { key, ...init });
}

const ORIGINAL = ["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "3:当众揭穿"];

/** 发出去的非 GET（去掉开页时协作栏那些）：「方法 路径」。 */
const writes = (server: ReturnType<typeof stubPlanServer>) =>
  server.log.filter((sent) => !sent.path.startsWith("/agent")).map((sent) => `${sent.method} ${sent.path}`);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("大纲 · 回车新建（真写入）", () => {
  it("在标题中间回车：下面建一个空标题的同级节点（POST，位置紧跟在后面），原标题不拆，光标跳过去", async () => {
    const { server } = openOutline();
    placeCaret(titleField("1.1"), 2);
    press(titleField("1.1"), "Enter");

    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "1.2:", "2:青绫私信", "2.1:南市放火", "3:当众揭穿"]);
    expect(focusedLabel()).toBe("1.2 标题");
    await settle();
    expect(server.log.find((sent) => sent.method === "POST" && sent.path === "/plan-nodes")?.body).toMatchObject({
      lineId: "l1",
      parentId: "n1",
      position: 1,
      title: "",
    });
    expect(server.outline("l1")).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "1.2:", "2:青绫私信", "2.1:南市放火", "3:当众揭穿"]);
  });

  it("连着打的字攒成一次 PATCH，书里是打完的那一串", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 4);
    press(titleField("3"), "Enter");
    fireEvent.change(titleField("4"), { target: { value: "夜" } });
    fireEvent.change(titleField("4"), { target: { value: "夜巡" } });
    await settle();

    expect(writes(server).filter((line) => line.startsWith("PATCH"))).toHaveLength(1);
    expect(server.outline("l1")).toContain("4:夜巡");
  });
});

describe("大纲 · Tab / Shift+Tab（挪节点接口）", () => {
  it("Tab：挪进上一个同级节点底下、排最后（move 带 afterId）；Shift+Tab：挪回原父节点后面", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Tab");
    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "2.2:当众揭穿"]);
    expect(focusedLabel()).toBe("2.2 标题");
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/plan-nodes/n6/move", body: { lineId: "l1", parentId: "n3", afterId: "n4" } });
    expect(server.outline("l1")).toEqual(titles());

    press(titleField("2.2"), "Tab", { shiftKey: true });
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/plan-nodes/n6/move", body: { lineId: "l1", parentId: null, afterId: "n3" } });
    expect(server.outline("l1")).toEqual(ORIGINAL);
    expect(titles()).toEqual(ORIGINAL);
  });

  it("Shift+Tab 带走自己的子树、留下后面的兄弟（书里也是）", async () => {
    const { server } = openOutline();
    placeCaret(titleField("1.1"), 0);
    press(titleField("1.1"), "Enter");
    fireEvent.change(titleField("1.2"), { target: { value: "留下的兄弟" } });
    press(titleField("1.1"), "Tab", { shiftKey: true });
    await settle();

    const expected = ["1:沈砚入巡夜司", "1.1:留下的兄弟", "2:名册第三十七行", "2.1:墨点是谁点的", "3:青绫私信", "3.1:南市放火", "4:当众揭穿"];
    expect(titles()).toEqual(expected);
    expect(server.outline("l1")).toEqual(expected);
  });

  it("第一个同级上 Tab、最外层 Shift+Tab：不动、说一句为什么、一个请求都不发", async () => {
    const { server } = openOutline();
    placeCaret(titleField("1"), 0);
    press(titleField("1"), "Tab");
    expect(screen.getByRole("status")).toHaveTextContent("上面没有同级节点");
    press(titleField("1"), "Tab", { shiftKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("已经在最外层");
    await settle();
    expect(writes(server)).toEqual([]);
    expect(titles()).toEqual(ORIGINAL);
  });

  it("Option+↑：同一组里换先后走 node-order，发整组新次序", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "ArrowUp", { altKey: true });
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "PUT", path: "/story-lines/l1/node-order", body: { parentId: null, nodeIds: ["n1", "n6", "n3"] } });
    expect(server.outline("l1").filter((line) => !line.includes("."))).toEqual(["1:沈砚入巡夜司", "2:当众揭穿", "3:青绫私信"]);
  });
});

describe("大纲 · 退格", () => {
  it("空标题、没子节点、没对应正文：删掉（DELETE 要墓碑），光标到上一个", async () => {
    const { server } = openOutline();
    placeCaret(titleField("2.1"), 0);
    press(titleField("2.1"), "Enter");
    await settle();
    placeCaret(titleField("2.2"), 0);
    press(titleField("2.2"), "Backspace");

    expect(titles()).toEqual(ORIGINAL);
    expect(focusedLabel()).toBe("2.1 标题");
    await settle();
    expect(server.log.at(-1)?.method).toBe("DELETE");
    expect(server.outline("l1")).toEqual(ORIGINAL);
  });

  it.each([
    ["还有子节点", "2", "下面还有子节点"],
    ["挂着对应正文", "2.1", "挂着对应正文"],
  ])("标题清空了但%s：不删、给一句提示、不发 DELETE", async (_name, number, said) => {
    const { server } = openOutline();
    fireEvent.change(titleField(number), { target: { value: "" } });
    placeCaret(titleField(number), 0);
    press(titleField(number), "Backspace");
    expect(titles()).toContain(`${number}:`);
    expect(screen.getByRole("status")).toHaveTextContent(said);
    await settle();
    expect(writes(server).some((line) => line.startsWith("DELETE"))).toBe(false);
  });
});

/**
 * 输入法选字时那一下回车 / Tab / 退格 / Shift+回车是给输入法的（`ime.ts`）。两种说法各按一遍：不动、**一个请求都不发**；再按一下
 * 不带标记的同一个键，会动——「没动」才不是这一下本来就不动。
 */
describe("大纲 · 输入法选字时按键不算", () => {
  it.each(COMPOSING)("回车（%s）：不新建，不发 POST", async (_name, flag) => {
    const { server } = openOutline();
    placeCaret(titleField("1.1"), 2);
    press(titleField("1.1"), "Enter", flag);
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(writes(server)).toEqual([]);

    press(titleField("1.1"), "Enter");
    expect(titles()).toContain("1.2:");
  });

  it.each(COMPOSING)("Tab / Shift+Tab（%s）：不改层级，不发 move", async (_name, flag) => {
    const { server } = openOutline();
    placeCaret(titleField("2"), 0);
    press(titleField("2"), "Tab", flag);
    placeCaret(titleField("1.1"), 0);
    press(titleField("1.1"), "Tab", { ...flag, shiftKey: true });
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(writes(server)).toEqual([]);

    press(titleField("2"), "Tab");
    expect(titles()).toContain("1.2:青绫私信");
  });

  it.each(COMPOSING)("退格（%s）：空节点也不删", async (_name, flag) => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    placeCaret(titleField("4"), 0);
    press(titleField("4"), "Backspace", flag);
    expect(titles()).toContain("4:");

    press(titleField("4"), "Backspace");
    expect(titles()).toEqual(ORIGINAL);
  });

  it.each(COMPOSING)("Shift+回车（%s）：不打开摘要", (_name, flag) => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter", { ...flag, shiftKey: true });
    expect(within(lineRegion()).queryByRole("textbox", { name: "3 摘要" })).toBeNull();

    press(titleField("3"), "Enter", { shiftKey: true });
    expect(within(lineRegion()).getByRole("textbox", { name: "3 摘要" })).toHaveFocus();
  });
});

describe("大纲 · 摘要", () => {
  it("Shift+回车写摘要（PATCH body），详情栏是同一份；详情栏改，大纲那一行跟着变", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter", { shiftKey: true });
    const summary = within(lineRegion()).getByRole("textbox", { name: "3 摘要" });
    fireEvent.change(summary, { target: { value: "大纲里写的" } });
    expect(screen.getByRole("textbox", { name: "摘要" })).toHaveValue("大纲里写的");
    await settle();
    expect(server.node("n6")?.body).toBe("大纲里写的");

    press(summary, "Escape");
    fireEvent.change(screen.getByRole("textbox", { name: "摘要" }), { target: { value: "详情栏里改的" } });
    expect(within(lineRegion()).getByText("详情栏里改的")).toBeInTheDocument();
    await settle();
    expect(server.node("n6")?.body).toBe("详情栏里改的");
  });
});

describe("大纲 · 撤回（发反向的真写入）", () => {
  it("工具栏上撤回 / 重做那两颗的图标是画的那一对（`data-icon`），不是字符 ↶ ↷；名字、悬停提示照旧", () => {
    openOutline();
    const bar = within(screen.getByRole("toolbar", { name: "大纲编辑" }));
    for (const [name, icon, title] of [
      // jsdom 不是苹果：印 Ctrl（FINDWRITE 第 6 节，键照这台电脑印）。
      ["撤回", "undo", "撤回（Ctrl+Z）"],
      ["重做", "redo", "重做（Ctrl+Shift+Z）"],
    ] as const) {
      const button = bar.getByRole("button", { name });
      expect(button.querySelector(`svg[data-icon="${icon}"]`), `${name}那一颗不是画的`).not.toBeNull();
      expect(button.textContent).not.toMatch(/[↶↷]/);
      expect(button).toHaveAttribute("title", title);
    }
  });

  it("撤新建 = 删掉它；重做 = 原 id 原位置再建", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    await settle();
    const created = server.log.find((sent) => sent.path === "/plan-nodes")!.body as { id: string };

    press(titleField("4"), "z", { metaKey: true });
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(server.outline("l1")).toEqual(ORIGINAL);
    expect(focusedLabel()).toBe("3 标题");

    press(titleField("3"), "z", { metaKey: true, shiftKey: true });
    await settle();
    expect(server.node(created.id)).toMatchObject({ parentId: null, position: 3, title: "" });
  });

  it("连着打的字一下撤回到打字之前（PATCH 回原来那一串）", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 4);
    fireEvent.change(titleField("3"), { target: { value: "当众揭穿，" } });
    fireEvent.change(titleField("3"), { target: { value: "当众揭穿，夜" } });
    await settle();
    press(titleField("3"), "z", { metaKey: true });
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(server.node("n6")?.title).toBe("当众揭穿");
  });

  it("撤缩进 = 挪回原来的位置（书里也回去）", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Tab");
    await settle();
    press(titleField("2.2"), "z", { metaKey: true });
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(server.outline("l1")).toEqual(ORIGINAL);
  });

  it("撤删除 = 照墓碑原样复原整棵子树连对应正文；重做 = 再删一次", async () => {
    const { server } = openOutline();
    placeCaret(titleField("2"), 0);
    fireEvent.click(toolbarDelete());
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
    await settle();
    expect(server.log.at(-1)).toMatchObject({ method: "DELETE", path: "/plan-nodes/n3" });
    expect(server.node("n4")).toBeUndefined();
    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);

    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/tombstones/tomb-1/restore", body: undefined });
    expect(titles()).toEqual(ORIGINAL);
    expect(server.outline("l1")).toEqual(ORIGINAL);
    // 子树、对应正文原样回来（id 一个不换）。
    expect(server.node("n4")?.textRefs.map((ref) => ref.id)).toEqual(["ref-n4-1"]);

    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true, shiftKey: true });
    await settle();
    expect(server.node("n3")).toBeUndefined();
  });

  /**
   * 后端复原不了原样（409 `already_modified`）：不算写失败（不出横幅、不回滚——本来就没有乐观的那一份），只说后端那句人话。这里是
   * 删掉之后上级被别处删了（不经过大纲的那一笔，不进大纲的撤回）。
   */
  it("撤删除时那一块已经被别处动过：说后端那句人话，书和屏幕都不动", async () => {
    const { server, session } = openOutline();
    placeCaret(titleField("2.1"), 0);
    fireEvent.click(toolbarDelete());
    const dialog = screen.queryByRole("alertdialog", { name: "删除节点" });
    if (dialog !== null) fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await settle();
    expect(server.node("n4")).toBeUndefined();

    act(() => {
      session().deletePlanNode("n3");
    });
    await settle();
    const before = titles();

    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/tombstones/tomb-1/restore", body: undefined });
    expect(screen.getByRole("status")).toHaveTextContent("撤回删除失败：原来的上级节点已被删除。");
    expect(titles()).toEqual(before);
    expect(server.node("n4")).toBeUndefined();
  });

  /**
   * 整本被换过（历史还原、导入之后重读——`reloadWork`）：之前那几步说的是换掉之前的那一本，撤回那一叠作废。不作废的话，⌘Z 会对着
   * 另一份书发反向写入（这里是删掉一个刚建的节点）。
   */
  it("整本重读之后撤回那一叠作废：⌘Z 一笔都不发", async () => {
    const { server, session } = openOutline();
    placeCaret(titleField("3"), 4);
    press(titleField("3"), "Enter");
    await settle();
    expect(writes(server)).toHaveLength(1);

    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });
    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(writes(server)).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("没有可以撤回的了。");
  });

  /**
   * ⌘Z 只撤作者自己在大纲上那一笔删除、只交那一笔拿到的墓碑。别处删的（别的页、AI 提议卡采纳——提议卡的墓碑归那张卡撤回）不进
   * 大纲的撤回：按 ⌘Z 一笔复原都不发。
   */
  it("别处删的节点（哪怕带了墓碑）不进大纲的撤回：⌘Z 一笔复原都不发", async () => {
    const { server, session } = openOutline();
    act(() => {
      session().deletePlanNode("n6", { tombstone: true });
    });
    await settle();
    expect(server.node("n6")).toBeUndefined();

    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(server.log.filter((sent) => sent.path.startsWith("/tombstones/"))).toEqual([]);
    expect(server.node("n6")).toBeUndefined();
  });
});

describe("大纲 · 写失败", () => {
  /** 那句人话是故事计划页顶上的保存状态画的（写入链的失败横条），所以经整页渲染。 */
  it("挪那一笔没存上：界面回到写之前，说一句人话；书里没动", async () => {
    const server = stubPlanServer(work);
    server.fail((sent) => sent.path.endsWith("/move"));
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Tab");
    expect(titles()).toContain("2.2:当众揭穿");
    await settle();

    expect(titles()).toEqual(ORIGINAL);
    expect(server.outline("l1")).toEqual(ORIGINAL);
    expect(screen.getByText(/「当众揭穿」的新位置没能存进包里，刚才的改动已经还原/)).toBeInTheDocument();
  });
});

describe("大纲 · 选中写回会话", () => {
  it("点进一个标题：会话的 nodeId 就是它（协作栏、详情栏读的是这一个）", () => {
    const { session } = openOutline();
    placeCaret(titleField("2.1"), 0);
    expect(session().nodeId).toBe("n4");
    expect(screen.getByRole("textbox", { name: "节点标题" })).toHaveValue("南市放火");
  });
});

/** 一个覆盖第三章（c3）的节点，挂一个时间点。从原来那棵节点树的测试搬来（`VariantA.test.tsx` 那一组）。 */
function covering(id: string, lineId: string, timePointId: string | null, chapterId = "c3"): PlanNode {
  return {
    id,
    lineId,
    parentId: null,
    position: 0,
    title: `节点 ${id}`,
    body: "",
    timePointId: null,
    fieldValues: {},
    textRefs: [{ id: `r-${id}`, position: 0, from: { chapterId, beatId: null }, to: { chapterId, beatId: null }, timePointId }],
  };
}

/** 光标停在第三章、大纲开着。 */
function openAtChapterThree(nodes: readonly PlanNode[]) {
  const opened = openOutline(work, nodes);
  act(() => opened.session().setChapterId("c3"));
  return opened;
}

/** 常驻那一道点亮的是哪几行（`aria-current` 是它说给读屏的那一份）。 */
const railed = () =>
  [...document.querySelectorAll<HTMLElement>('[data-outline-row][aria-current="true"]')].map((row) => row.textContent ?? "");

/**
 * 「我正写的这一段，对应哪个计划节点」——原来那棵节点树上那一道常驻高亮，搬到大纲上（作者 10-06 定的正式版）。判据照旧：只认唯一的
 * 那一个；两个节点覆盖了这一段、对它发生在什么时候各执一词时一行都不亮；没有节点覆盖就不亮、也不说话。
 */
describe("大纲 · 光标所在那一段对应的节点", () => {
  it("亮唯一覆盖这一段的那一个，而且只亮它（埋在第二层也亮，不用先摊开）", () => {
    const top = { ...covering("top", "l1", null, "c1"), title: "上层" };
    const deep = { ...covering("deep", "l1", "t3"), parentId: "top" };
    openAtChapterThree([top, deep]);
    expect(railed()).toHaveLength(1);
    expect(railed()[0]).toContain("1.1");
    expect(screen.getByDisplayValue("节点 deep").closest("[data-outline-row]")).toHaveAttribute("aria-current", "true");
  });

  it("竖线画在这一行上，不罩住它的整棵子树", () => {
    const top = covering("top", "l1", "t3");
    const kid = { ...covering("kid", "l1", "t1", "c1"), parentId: "top" };
    openAtChapterThree([top, kid]);
    const row = screen.getByDisplayValue("节点 top").closest("[data-outline-row]")!;
    expect(row.contains(screen.getByTestId("caret-rail"))).toBe(true);
    expect(row.contains(screen.getByDisplayValue("节点 kid"))).toBe(false);
  });

  it("高亮和选中同时在一行上，谁也不盖谁", () => {
    openAtChapterThree([covering("here", "l1", "t3")]);
    const inTree = within(screen.getByRole("tree", { name: "故事线大纲" }));
    placeCaret(inTree.getByDisplayValue("节点 here") as HTMLTextAreaElement, 0);
    const row = inTree.getByDisplayValue("节点 here").closest("[data-outline-row]")!;
    expect(row).toHaveAttribute("aria-current", "true");
    expect(row.closest('[role="treeitem"]')).toHaveAttribute("aria-selected", "true");
  });

  it("两个节点覆盖这一段、对时间各执一词：一行都不亮", () => {
    openAtChapterThree([covering("main", "l1", "t2"), covering("side", "l2", "t4"), covering("far", "l1", "t1", "c1")]);
    expect(railed()).toEqual([]);
  });

  it("没有节点覆盖这一段：不亮", () => {
    openAtChapterThree([covering("elsewhere", "l1", "t1", "c1")]);
    expect(railed()).toEqual([]);
  });
});

describe("故事计划页 · 「故事线」那一格", () => {
  it("就是大纲：没有横向「当前层」、没有旧节点树、没有「节点正文」；详情栏那一框叫「摘要」", () => {
    stubPlanServer(work);
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.queryByText("当前层")).toBeNull();
    expect(screen.queryByTestId("ancestor-layer")).toBeNull();
    expect(screen.getByRole("tree", { name: "故事线大纲" })).toBeInTheDocument();
    placeCaret(titleField("3"), 0);
    expect(screen.queryByRole("textbox", { name: "节点正文" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "摘要" })).toHaveValue("还没写到。放在结案前夜之后。");
  });

  it("一条故事线都没有：整块只有那一句，没有工具栏、没有详情栏，一个请求都不发", async () => {
    const { server } = openOutline(emptyWork);
    expect(screen.getByText(/还没有故事线/)).toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: "大纲编辑" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "节点详情" })).toBeNull();
    await settle();
    expect(writes(server)).toEqual([]);
  });
});

/*
  jsdom 不排版：拖动要的位置在这里按 DOM 顺序摆出来。每一行 30 高（行身 28），左缘按层级缩进 26；每条线那一块的上下沿是它头一行和
  末一行；大纲（滚动区）铺满。种子在「全部」视图里从上到下：主线 1、1.1、1.1.1、2、2.1、3（第 0–5 行），北衙旧案 1、2（第 6–7 行）。
*/
const ROW = 30;
const TOP = 100;
const LEFT = 40;
const HANDLE_X = LEFT + 25;
const rowMid = (index: number) => TOP + index * ROW + 14;

function stubLayout() {
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const rows = [...document.querySelectorAll("[data-outline-row]")];
    if (this.hasAttribute("data-outline-row")) {
      const depth = Number(this.closest('[role="treeitem"]')?.getAttribute("aria-level") ?? "1") - 1;
      return box(LEFT + depth * 26, TOP + rows.indexOf(this) * ROW, 500, 28);
    }
    if (this.hasAttribute("data-outline-body")) {
      const mine = rows.filter((row) => this.contains(row)).map((row) => rows.indexOf(row));
      if (mine.length === 0) return box(LEFT, TOP + rows.length * ROW + 40, 500, 30);
      return box(LEFT, TOP + Math.min(...mine) * ROW, 500, (Math.max(...mine) - Math.min(...mine)) * ROW + 28);
    }
    if (this.getAttribute("role") === "tree") return box(0, 0, 900, 2000);
    return box(0, 0, 0, 0);
  });
}

const handle = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-drag-handle="${id}"]`);
  if (found === null) throw new Error(`没有 ${id} 的拖动手柄`);
  return found;
};

function hold(id: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.pointerDown(handle(id), { button: 0, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y });
}

function drag(id: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  hold(id, from, to);
  fireEvent.pointerUp(window, { clientX: to.x, clientY: to.y });
}

const dropLabel = () => document.querySelector("[data-drop-label]")?.textContent ?? null;
const toolbarDelete = () => within(screen.getByRole("toolbar", { name: "大纲编辑" })).getByRole("button", { name: "删除" });

describe("大纲 · 拖动（真写入）", () => {
  it("同级移动：「3」拖到 1 那一棵和 2 之间 → 同一组换先后（node-order）", async () => {
    const { server } = openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X, y: 185 });
    expect(dropLabel()).toBe("和「沈砚入巡夜司」同级，排在它后面");
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: 185 });
    await settle();

    expect(server.log.at(-1)).toEqual({ method: "PUT", path: "/story-lines/l1/node-order", body: { parentId: null, nodeIds: ["n1", "n6", "n3"] } });
    expect(server.outline("l1")).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿", "3:青绫私信", "3.1:南市放火"]);
  });

  it("移动 + 缩进：同一个缝、往右两格 → 换上级（move，afterId 是 1.1.1）", async () => {
    const { server } = openOutline();
    stubLayout();
    drag("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X + 52, y: 185 });
    await settle();

    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/plan-nodes/n6/move", body: { lineId: "l1", parentId: "n2", afterId: "n7" } });
    expect(server.outline("l1")).toContain("1.1.2:当众揭穿");
  });

  it("移动 + 提级：「2.1」拖到最下面、往左一格 → 成最外层最后一个", async () => {
    const { server } = openOutline();
    stubLayout();
    drag("n4", { x: HANDLE_X + 26, y: rowMid(4) }, { x: HANDLE_X, y: 275 });
    await settle();

    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/plan-nodes/n4/move", body: { lineId: "l1", parentId: null, afterId: "n6" } });
    expect(server.outline("l1")).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "3:当众揭穿", "4:南市放火"]);
  });

  it("跨线：「2 青绫私信」带着 2.1 拖进北衙旧案 → move 带新线，子节点跟着换线", async () => {
    const { server } = openOutline();
    stubLayout();
    drag("n3", { x: HANDLE_X, y: rowMid(3) }, { x: HANDLE_X, y: rowMid(7) + 10 });
    await settle();

    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/plan-nodes/n3/move", body: { lineId: "l2", parentId: null, afterId: "n8" } });
    expect(server.node("n4")?.lineId).toBe("l2");
    expect(server.outline("l2")).toEqual(["1:北衙抄档旧事", "2:核心诡计 · 青绫辨伪", "3:青绫私信", "3.1:南市放火"]);
  });

  it("Esc 取消：插入线收起，松手什么都不动、一个请求都不发", async () => {
    const { server } = openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X, y: 185 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dropLabel()).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: 185 });
    await settle();
    expect(writes(server)).toEqual([]);
  });

  it("一次拖动一次撤回：⌘Z 挪回去（书里也回去）", async () => {
    const { server } = openOutline();
    stubLayout();
    drag("n4", { x: HANDLE_X + 26, y: rowMid(4) }, { x: HANDLE_X, y: 275 });
    await settle();
    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(titles()).toEqual(ORIGINAL);
    expect(server.outline("l1")).toEqual(ORIGINAL);
  });

  it("按下去没挪过起步那几像素：不算拖（不出插入线），只是选中", async () => {
    const { server, session } = openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X + 2, y: rowMid(5) + 1 });
    expect(dropLabel()).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X + 2, clientY: rowMid(5) + 1 });
    await settle();
    expect(writes(server)).toEqual([]);
    expect(session().nodeId).toBe("n6");
  });
});

describe("大纲 · 四颗展开收起", () => {
  const items = () => screen.queryAllByRole("treeitem").length;
  const button = (name: string) => screen.getByRole("button", { name });

  it("「全部」视图：收起全部只剩线名，展开一层一层一层摊开，收起一层一层一层收回；不发请求", async () => {
    const { server } = openOutline();
    expect(items()).toBe(8);
    fireEvent.click(button("收起全部"));
    expect(items()).toBe(0);
    fireEvent.click(button("展开一层"));
    expect(items()).toBe(5);
    fireEvent.click(button("展开一层"));
    expect(items()).toBe(7);
    fireEvent.click(button("展开一层"));
    expect(items()).toBe(8);
    expect(button("展开一层")).toBeDisabled();
    fireEvent.click(button("收起一层"));
    expect(items()).toBe(7);
    fireEvent.click(button("展开全部"));
    expect(items()).toBe(8);
    await settle();
    expect(writes(server)).toEqual([]);
  });
});

describe("大纲 · 删除", () => {
  const dialog = () => screen.queryByRole("alertdialog", { name: "删除节点" });

  it("非空节点先问：只说「连同 N 个子节点」；取消不发 DELETE；确认发 DELETE（要墓碑）", async () => {
    const { server } = openOutline();
    placeCaret(titleField("2"), 0);
    fireEvent.click(toolbarDelete());
    expect(dialog()).toHaveTextContent("删除「青绫私信」，连同 1 个子节点？");
    expect(dialog()?.textContent).not.toMatch(/对应正文|时间/);
    fireEvent.click(within(dialog()!).getByRole("button", { name: "取消" }));
    await settle();
    expect(writes(server)).toEqual([]);

    fireEvent.click(toolbarDelete());
    fireEvent.click(within(dialog()!).getByRole("button", { name: "删除" }));
    await settle();
    expect(writes(server)).toEqual(["DELETE /plan-nodes/n3"]);
    expect(server.outline("l1")).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
  });

  it("空节点不问，直接删", async () => {
    const { server } = openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    fireEvent.click(toolbarDelete());
    expect(dialog()).toBeNull();
    expect(titles()).toEqual(ORIGINAL);
    await settle();
    expect(server.outline("l1")).toEqual(ORIGINAL);
  });

  it("详情栏那颗「删除」走同一套确认", () => {
    openOutline();
    placeCaret(titleField("2"), 0);
    fireEvent.click(within(screen.getByRole("complementary", { name: "节点详情" })).getByRole("button", { name: "删除" }));
    expect(dialog()).toHaveTextContent("删除「青绫私信」，连同 1 个子节点？");
  });
});

/*
  BATCHDELETE 第 1 步：大纲里每个节点那一行行尾「× 🔒」（作者 11-15「统一成× 🔒↗ 吧」）。× 走工具栏红色「删除」那一条（`requestDelete`，经 `RowContext`
  递）：非空先问同一个框（「删除节点」）、删整棵子树、进大纲同一个撤回栈。
*/
describe("BATCHDELETE 第 1 步：节点那一行的 ×", () => {
  const rowRemove = (title: string) => within(screen.getByRole("tree", { name: "故事线大纲" })).getByRole("button", { name: `删除「${title}」` });

  it("不空的节点：同工具栏「删除」那一个框（连同几个子节点）；取消一个 DELETE 都不发", async () => {
    const { server } = openOutline();
    fireEvent.click(rowRemove("青绫私信"));
    const dialog = screen.getByRole("alertdialog", { name: "删除节点" });
    expect(dialog).toHaveTextContent("删除「青绫私信」，连同 1 个子节点？");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await settle();
    expect(server.log.filter((one) => one.method === "DELETE")).toEqual([]);
    expect(titles()).toEqual(ORIGINAL);
  });

  it("确认：删整棵子树；⌘Z 照墓碑复原（大纲同一个撤回栈）", async () => {
    const { server } = openOutline();
    fireEvent.click(rowRemove("青绫私信"));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
    await settle();
    expect(server.log.at(-1)).toMatchObject({ method: "DELETE", path: "/plan-nodes/n3" });
    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
    fireEvent.keyDown(screen.getByRole("tree", { name: "故事线大纲" }), { key: "z", metaKey: true });
    await settle();
    expect(server.log.at(-1)).toEqual({ method: "POST", path: "/tombstones/tomb-1/restore", body: undefined });
    expect(titles()).toEqual(ORIGINAL);
  });

  it("× 不套在别的按钮里，排在那一行的锁左边；不进 Tab 次序（同「＋ 摘要」）", () => {
    openOutline();
    const remove = rowRemove("青绫私信");
    expect(remove.parentElement?.closest("button")).toBeNull();
    expect(remove.getAttribute("tabindex")).toBe("-1");
    const row = remove.closest("[data-outline-row]");
    const lock = row?.querySelector('[data-lock-target="plan_node:n3"]');
    expect(lock).not.toBeNull();
    expect(remove.compareDocumentPosition(lock!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
