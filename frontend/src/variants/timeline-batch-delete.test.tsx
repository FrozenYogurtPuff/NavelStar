import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "./VariantA";
import { resetSharedSelections } from "./listSelection";

/**
 * 时间轴左栏的多选删除（BATCHDELETE 第 4 步 4d，CONTROL 定「时间轴也接、『全部删除』改走批量变一笔撤回」；PLAN 8.2 补的时间轴那一条）。共用件（`listSelection.tsx`，4a）
 * 照正文那一套：勾几行（Shift 一段）→「删除 N 项」→ 一个框（数是后端影响面）→ 一次 `POST /deletions` → 底下那一行一笔整批撤回。这里问时间轴自己交的那几样：能勾的是
 * 画着的那几行（时间点、文件夹）、筛着时只为连上子孙才摆出来的文件夹勾不了、删掉正选中的那一个选中清空。「全部删除」那一条在 `TimelineWorkbench.test.tsx`。
 *
 * 夹具：入司之前（三年前）、卷一 · 青绫（入司夜、名册被点、青绫案发（青绫抵司、南市火后、结案前夜））、卷二 · 未名。
 */

type Call = { url: string; method: string; body: unknown };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** 后端影响面时间点那一段：故意和本地数得出来的不一样，框里印的得是这一份。 */
const IMPACT = { isGroup: 0, points: 0, folders: 0, planNodes: 2, textRefs: 1, chapters: 0, snapshots: 3, valueCards: 0, values: 0, bounds: 0 };

function stubServer() {
  const fallback = globalThis.fetch;
  const calls: Call[] = [];
  let gone = new Set<string>();
  let revision = work.revision;
  const subtree = (id: string): string[] => [id, ...work.timeNodes.filter((one) => one.parentId === id).flatMap((one) => subtree(one.id))];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      calls.push({ url, method, body });
      if (method === "GET" && url === "/api/work") return json({ ...work, revision, timeNodes: work.timeNodes.filter((one) => !gone.has(one.id)) });
      if (method === "POST" && url === "/api/deletions/impact") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        return json({ sections: [{ kind: "timePoint", count: items.length, impact: IMPACT }], missing: [] });
      }
      if (method === "POST" && url === "/api/deletions") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        gone = new Set([...gone, ...items.flatMap((item) => subtree(item.id))]);
        revision += 1;
        return json({ revision, batchId: "batch-1", deleted: { timePoint: [...gone] }, cleared: {}, skipped: [] });
      }
      if (method === "POST" && url === "/api/deletions/batch-1/restore") {
        gone = new Set();
        revision += 1;
        return json({ revision, batchId: "batch-1", restored: [] });
      }
      return fallback(input, init);
    }),
  );
  return calls;
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}

function openTimeline() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <Probe />
      <VariantA />
      <DeleteUndoBar />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
}

const rail = () => screen.getAllByRole("complementary").find((one) => within(one).queryByRole("heading", { name: "时间轴" }) !== null)!;
const box = (title: string) => within(rail()).getByRole("checkbox", { name: `选中「${title}」` }) as HTMLInputElement;
const multi = () => within(rail()).getByRole("button", { name: "多选" });
const of = (calls: Call[], method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
const rowShown = (id: string) => rail().querySelector(`[data-row-id="${id}"]`) !== null;

afterEach(() => {
  resetDeleteUndo();
  resetSharedSelections();
  vi.restoreAllMocks();
});

describe("时间轴左栏 · 多选删除", () => {
  it("勾入司夜、Shift 点名册被点：两个都勾上；一个框（数是后端那一份）；删除一次批量删除；底下一笔，撤回一下整批回来", async () => {
    const calls = stubServer();
    const confirm = vi.spyOn(window, "confirm");
    openTimeline();
    fireEvent.click(multi());
    fireEvent.click(box("入司夜"));
    fireEvent.click(box("名册被点"), { shiftKey: true });
    expect(["三年前", "入司夜", "名册被点", "青绫抵司"].map((title) => box(title).checked)).toEqual([false, true, true, false]);

    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除时间点" });
    expect(dialog).toHaveTextContent("删除这 2 个时间点？");
    expect(dialog).toHaveTextContent("「入司夜」、「名册被点」");
    // 六句照后端影响面印（BATCHDELETE 第 3 步合进 main 以后的 `batchDeleteMessage`），不是这一份书数出来的。
    expect(dialog).toHaveTextContent(`${IMPACT.planNodes} 个计划节点的对应时间会被清空`);
    expect(dialog).toHaveTextContent(`${IMPACT.textRefs} 处对应正文的对应时间会被清空`);
    expect(dialog).toHaveTextContent(`${IMPACT.snapshots} 张设定/关系卡在这几刻的快照会被删除`);
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "timePoint", id: "t1" },
        { kind: "timePoint", id: "t2" },
      ],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(rowShown("t1")).toBe(false));
    expect(rowShown("t2")).toBe(false);
    expect(rowShown("t3")).toBe(true);
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(within(rail()).queryAllByRole("checkbox", { name: /^选中「/ })).toHaveLength(0);

    const bar = screen.getByText("已删除 2 个时间点").closest("[data-delete-undo]");
    if (!(bar instanceof HTMLElement)) throw new Error("底下那一行没出来");
    fireEvent.click(within(bar).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(rowShown("t1")).toBe(true));
    expect(rowShown("t2")).toBe(true);
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
  });

  it("勾文件夹那一行 = 连内容删：框里写文件夹和里面几个时间点", async () => {
    stubServer();
    openTimeline();
    fireEvent.click(multi());
    fireEvent.click(box("青绫案发"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除时间点" });
    expect(dialog).toHaveTextContent("文件夹「青绫案发」（里面 3 个时间点）");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(rowShown("sf3")).toBe(false));
    expect(rowShown("t3")).toBe(false);
    expect(rowShown("t2")).toBe(true);
  });

  it("筛着的时候：只为连上对得上的子孙才摆出来的文件夹勾不了，「全选」只勾筛出来的那一个时间点", () => {
    stubServer();
    openTimeline();
    fireEvent.click(multi());
    fireEvent.change(within(rail()).getByLabelText("筛选时间点"), { target: { value: "南市" } });
    expect(box("卷一 · 青绫").disabled).toBe(true);
    expect(box("青绫案发").disabled).toBe(true);
    fireEvent.click(within(rail()).getByRole("button", { name: "全选" }));
    expect(box("南市火后").checked).toBe(true);
    expect(box("青绫案发").checked).toBe(false);
    expect(within(rail()).getByRole("button", { name: "删除 1 项" })).toBeEnabled();
  });

  it("按取消：一个都不删、一个写请求都不发，勾选留着", async () => {
    const calls = stubServer();
    openTimeline();
    fireEvent.click(multi());
    fireEvent.click(box("三年前"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除时间点" })).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);
    expect(box("三年前").checked).toBe(true);
  });

  it("删掉的那几棵里有正选中的：选中清空（同单个删）；删的是别的，选中不动", async () => {
    stubServer();
    openTimeline();
    const t1 = rail().querySelector<HTMLButtonElement>('[data-row-id="t1"] button');
    if (t1 === null) throw new Error("入司夜那一行没画出来");
    fireEvent.click(t1);
    expect(current?.timeNodeId).toBe("t1");
    fireEvent.click(multi());
    fireEvent.click(box("三年前"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除时间点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(rowShown("t0")).toBe(false));
    expect(current?.timeNodeId).toBe("t1");

    fireEvent.click(multi());
    fireEvent.click(box("卷一 · 青绫"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除时间点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(rowShown("t1")).toBe(false));
    expect(current?.timeNodeId).toBeNull();
  });
});
