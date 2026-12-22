import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { resetSharedSelections } from "../variants/listSelection";
import { VariantA } from "../variants/VariantA";
import { workTextOf } from "../variants/VariantAWrite";
import { OutlineWorkbench } from "./OutlineWorkbench";
import { landingAfterBatch, outlineBatchPrompt } from "./outlineBatch";
import { stubPlanServer } from "./planServer.testkit";

/**
 * 故事线中间大纲树的多选删除（BATCHDELETE 第 4 步 4c，作者 11-21「故事线……都要支持批量删除」；单子 `orders/order-batch-delete-4.md`，PLAN 8.2 故事线那一行）。
 * 勾选、Shift、全选、框、删除走共用件（`variants/listSelection.tsx`，4a）；这里问大纲这一页自己的：框里的数是后端影响面「计划节点」那一段（子树并集），
 * 撤回进大纲撤回栈、一步回整批（⌘Z），重做同一批再删，删完焦点落点，搜着时「全选」只管搜出来的，画着影子时灰着。
 *
 * 夹具 `l1` 主线：1 沈砚入巡夜司（1.1 名册第三十七行、1.1.1 墨点是谁点的）、2 青绫私信（2.1 南市放火，带一处对应正文）、3 当众揭穿。假后端 `planServer.testkit.ts`
 * 认 `POST /deletions/impact`、`POST /deletions`、`POST /deletions/{batchId}/restore`（同 `batch_delete.py` 的口径）。
 */

const ORIGINAL = ["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "3:当众揭穿"];
const ID: Record<string, string> = Object.fromEntries(work.nodes.map((node) => [node.title, node.id]));
/** 夹具里这几个节点连子树一共几处对应正文（框里那一行该是几，照夹具数，不手抄）。 */
function refsUnder(...titles: string[]): number {
  const ids = new Set(titles.map((title) => ID[title]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of work.nodes) if (node.parentId !== null && ids.has(node.parentId) && !ids.has(node.id)) (ids.add(node.id), (grew = true));
  }
  return work.nodes.filter((node) => ids.has(node.id)).reduce((sum, node) => sum + node.textRefs.length, 0);
}

function openOutline() {
  const server = stubPlanServer(work);
  render(
    <SessionProvider work={work} initialSurface="plan">
      <OutlineWorkbench />
    </SessionProvider>,
  );
  return { server };
}

const tree = () => screen.getByRole("tree", { name: "故事线大纲" });
const toolbar = () => screen.getByRole("toolbar", { name: "大纲编辑" });
const multi = () => within(toolbar()).getByRole("button", { name: "多选" });
const box = (title: string) => screen.getByRole("checkbox", { name: `选中「${title}」` }) as HTMLInputElement;
const deleteButton = (count: number) => screen.getByRole("button", { name: `删除 ${count} 项` });
const lineRegion = () => within(tree()).getByRole("region", { name: "主线" });
const titles = () =>
  (within(lineRegion()).queryAllByRole("textbox", { name: / 标题$/ }) as HTMLTextAreaElement[]).map(
    (field) => `${field.getAttribute("aria-label")!.replace(" 标题", "")}:${field.value}`,
  );
const sentTo = (server: ReturnType<typeof stubPlanServer>, path: string) => server.log.filter((sent) => sent.method === "POST" && sent.path === path);

afterEach(() => {
  resetSharedSelections();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("故事线大纲树 · 多选删除", () => {
  it("勾 1、3：一个框，数是后端影响面（两个子节点、两棵子树里的对应正文）；删除一次批量删除、两棵子树都没了；⌘Z 一步整批回来，⇧⌘Z 同一批再删", async () => {
    const { server } = openOutline();
    fireEvent.click(multi());
    fireEvent.click(box("沈砚入巡夜司"));
    fireEvent.click(box("当众揭穿"));
    fireEvent.click(deleteButton(2));

    const dialog = await screen.findByRole("alertdialog", { name: "删除节点" });
    const said = dialog.textContent ?? "";
    expect(said).toContain("删除这 2 个节点？");
    expect(said).toContain("「沈砚入巡夜司」、「当众揭穿」");
    expect(said).toContain("2 个子节点会一起删掉");
    expect(said).toContain(`${refsUnder("沈砚入巡夜司", "当众揭穿")} 处对应正文会消失`);
    expect(sentTo(server, "/deletions/impact").map((sent) => sent.body)).toEqual([
      { items: [{ kind: "planNode", id: ID["沈砚入巡夜司"] }, { kind: "planNode", id: ID["当众揭穿"] }] },
    ]);
    expect(sentTo(server, "/deletions")).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(titles()).toEqual(["1:青绫私信", "1.1:南市放火"]));
    expect(sentTo(server, "/deletions")).toHaveLength(1);
    // 一个框、一次批量：没有逐个的 DELETE。
    expect(server.log.filter((sent) => sent.method === "DELETE")).toHaveLength(0);
    // 树先跟上、那一句随后说（同一趟里晚一拍）：等到说了为止。下面「已撤回删除」同。
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已删除 2 个计划节点。按 Ctrl+Z 撤回删除。"));
    // 删完多选关掉；撤回不进底下那一行（大纲的删除一直是 ⌘Z 撤）。
    expect(screen.queryByRole("checkbox", { name: /^选中「/ })).toBeNull();
    expect(document.querySelector("[data-delete-undo]")).toBeNull();

    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    await waitFor(() => expect(titles()).toEqual(ORIGINAL));
    expect(sentTo(server, "/deletions/batch-1/restore")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已撤回删除 2 个计划节点。"));
    // 一步回整批：再按一次 ⌘Z 撤的是它前面那一步（这里没有了），不是批里的第二个。
    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("没有可以撤回的了。");

    fireEvent.keyDown(tree(), { key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => expect(titles()).toEqual(["1:青绫私信", "1.1:南市放火"]));
    expect(sentTo(server, "/deletions")).toHaveLength(2);
    // 重做以后再撤：照新的那一批拿回。
    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    await waitFor(() => expect(titles()).toEqual(ORIGINAL));
    expect(sentTo(server, "/deletions/batch-2/restore")).toHaveLength(1);
  });

  it("勾一项不选中那一行（详情栏那一个不跟着换）", () => {
    openOutline();
    fireEvent.click(multi());
    const row = () => tree().querySelector(`[role="treeitem"][data-node-id="${ID["当众揭穿"]}"]`);
    fireEvent.mouseDown(box("当众揭穿"));
    fireEvent.click(box("当众揭穿"));
    expect(box("当众揭穿").checked).toBe(true);
    expect(row()?.getAttribute("aria-selected")).toBe("false");
  });

  it("按取消：一个都不删、一个写请求都不发，勾选留着", async () => {
    const { server } = openOutline();
    fireEvent.click(multi());
    fireEvent.click(box("青绫私信"));
    fireEvent.click(deleteButton(1));
    const dialog = await screen.findByRole("alertdialog", { name: "删除节点" });
    expect(dialog.textContent).toContain("1 个子节点会一起删掉");
    expect(dialog.textContent).toContain(`${refsUnder("青绫私信")} 处对应正文会消失`);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sentTo(server, "/deletions")).toHaveLength(0);
    expect(titles()).toEqual(ORIGINAL);
    expect(box("青绫私信").checked).toBe(true);
  });

  it("Shift 点勾上一段（照摊开的先后，子节点那几行也在里头）；搜着时「全选」只勾搜出来的那几行", () => {
    openOutline();
    fireEvent.click(multi());
    fireEvent.click(box("名册第三十七行"));
    fireEvent.click(box("南市放火"), { shiftKey: true });
    expect(["沈砚入巡夜司", "名册第三十七行", "墨点是谁点的", "青绫私信", "南市放火", "当众揭穿"].map((title) => box(title).checked)).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(deleteButton(4)).toBeEnabled();

    // 清空，搜「南市」：摆出来的是命中的那一行和它的上级（上级没命中，不算筛出来的）。
    fireEvent.click(within(toolbar()).getByRole("button", { name: "多选" }));
    fireEvent.click(multi());
    fireEvent.change(within(toolbar()).getByRole("searchbox", { name: "搜索标题和摘要" }), { target: { value: "南市" } });
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(box("南市放火").checked).toBe(true);
    expect(box("青绫私信").checked).toBe(false);
    expect(deleteButton(1)).toBeEnabled();
  });

  it("删之前那几步撤回照样在：改一个标题、再多选删一批 → ⌘Z 先整批回来、再 ⌘Z 改名撤回（删一批重读一次书，撤回栈不跟着作废）", async () => {
    openOutline();
    const field = within(lineRegion()).getByRole("textbox", { name: "3 标题" }) as HTMLTextAreaElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "当众揭穿（改）" } });
    fireEvent.blur(field);
    await waitFor(() => expect(titles()).toContain("3:当众揭穿（改）"));
    fireEvent.click(multi());
    fireEvent.click(box("沈砚入巡夜司"));
    fireEvent.click(deleteButton(1));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(titles()).toEqual(["1:青绫私信", "1.1:南市放火", "2:当众揭穿（改）"]));
    // 删成了那一步要等批号回来才记进撤回栈，说「已删除……按 ⌘Z 撤回」就是记好了。
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已删除 1 个计划节点"));

    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    await waitFor(() => expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "3:当众揭穿（改）"]));
    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    await waitFor(() => expect(titles()).toEqual(ORIGINAL));
  });

  /*
    整批拿回来那一下，树先画回来、撤回栈随后才摆回去的话，作者看着节点回来了紧跟着再按 ⌘Z 就落空（说「没有可以撤回的了」）——门槛上偶发红过一次（12-23）。
    这里不等别的：树一画回来（DOM 一变）当场按第二下。变异点：重读之后才记下要摆回去的那一叠；摆回去放在 `useEffect` 里。
  */
  it("整批拿回来、树刚画回来的那一刻紧跟着再按 ⌘Z：撤的是前面那一步，不落空", async () => {
    openOutline();
    const field = within(lineRegion()).getByRole("textbox", { name: "3 标题" }) as HTMLTextAreaElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "当众揭穿（改）" } });
    fireEvent.blur(field);
    await waitFor(() => expect(titles()).toContain("3:当众揭穿（改）"));
    fireEvent.click(multi());
    fireEvent.click(box("沈砚入巡夜司"));
    fireEvent.click(deleteButton(1));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已删除 1 个计划节点"));

    let pressed = 0;
    const watch = new MutationObserver(() => {
      if (pressed > 0 || !titles().includes("1:沈砚入巡夜司")) return;
      pressed += 1;
      fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    });
    watch.observe(document.body, { childList: true, subtree: true });
    fireEvent.keyDown(tree(), { key: "z", metaKey: true });
    await waitFor(() => expect(pressed).toBe(1));
    watch.disconnect();
    await waitFor(() => expect(titles()).toEqual(ORIGINAL));
  });

  it("删完焦点落到批里最前那一行的上一个还在的节点（同退格删的落点）", async () => {
    openOutline();
    fireEvent.click(multi());
    fireEvent.click(box("青绫私信"));
    fireEvent.click(box("当众揭穿"));
    fireEvent.click(deleteButton(2));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的"]));
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("1.1.1 标题"));
  });
});

describe("outlineBatch · 纯算", () => {
  it("落点：批里最前那一行往上第一个还在的；上面都没了往下找；全没了是 null", () => {
    expect(landingAfterBatch(["a", "b", "c", "d"], new Set(["c", "d"]))).toBe("b");
    expect(landingAfterBatch(["a", "b", "c", "d"], new Set(["a", "b"]))).toBe("c");
    expect(landingAfterBatch(["a", "b"], new Set(["a", "b"]))).toBeNull();
  });

  it("框：影响面没读回来时明说没能算出来、一个数都不印；名字多了列前五个「等 N 个」；批里有已经不在的说一声", () => {
    const nodes = work.nodes.slice(0, 7);
    const unknown = outlineBatchPrompt(nodes.slice(0, 2), null).message;
    expect(unknown).toContain("会一起删掉几个子节点、少掉几处对应正文，这次没能算出来");
    expect(unknown).not.toMatch(/ \d+ (个子节点|处对应正文)/);
    expect(outlineBatchPrompt(nodes, { sections: [], missing: [] }).message).toContain(` 等 ${nodes.length} 个`);
    expect(
      outlineBatchPrompt(nodes.slice(0, 1), { sections: [{ kind: "planNode", count: 1, impact: { children: 0, textRefs: 0 } }], missing: [{ kind: "planNode", id: "gone" }] })
        .message,
    ).toContain("其中 1 项已经不在了，上面的数不算它们。");
  });
});

/* 画着影子时（live 正看着一条大纲提议）：「多选」灰着、悬停说为什么（同单个删除的闸）。从真会话、真 `VariantA` 进去，落点是真的 `liveTargetOf`（同 `OutlineLive.test.tsx`）。 */
describe("故事线大纲树 · 画着影子时", () => {
  let current: Session | null = null;
  function Probe() {
    current = useSession();
    return null;
  }

  it("「多选」灰着，悬停说为什么", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    const move: ChangeItemView = {
      id: "pm2",
      versionRootId: "pm2",
      versionNumber: 1,
      setId: "s1",
      position: 0,
      kind: "plan.node.move",
      target: { id: "n3" },
      payload: { after_id: "n6" },
      rationale: "因为",
      base: { exists: true, parent_id: null, after_id: "n1" },
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    };
    const target = liveTargetOf(move, workTextOf(current!.planWork, current!.drafts));
    if (isUnlocatable(target)) throw new Error("夹具坏了：定位不住");
    act(() => current!.toggleChangePreview(target));
    const toggle = multi();
    expect(toggle).toBeDisabled();
    expect(toggle.closest("[data-select-toggle]")?.getAttribute("title") ?? "").not.toBe("");
  });
});
