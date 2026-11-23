import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { relationLabel } from "../model";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";
import { resetSharedSelections } from "./listSelection";
import { railButton, railLabel } from "./railTestKit";

/**
 * 设定卡、参考资料多选删除（BATCHDELETE 第 4 步 4b，作者 11-21「正文、故事线、大纲、设定卡、参考资料等都要支持批量删除」；单子 `orders/order-batch-delete-4.md`）。
 *
 * 钉作者那一下的全程：开「多选」→ 勾几张（Shift 一段、概念卡和关系卡混着勾）→「删除 N 项」→ **一个**框（连带几张关系卡是后端影响面那一份）→ 一次
 * `POST /deletions` → 一笔（设定卡记进设定页那一行、资料记进底下那一行）→ 撤回一下整批回来（`POST /deletions/{batchId}/restore`、整份重读）。
 *
 * 假后端记状态：删掉的从 `GET /work` 里拿掉（概念卡连着两端的关系卡一起），撤回放回来——「回来了」是重读出来的。
 */

type Call = { url: string; method: string; body: unknown };
type Item = { kind: string; id: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** 后端说连带删掉几张关系卡。故意和本地能数出来的不一样（样书里一共才两张）：框里、那一句里印的得是这一份。 */
const CASCADE = 7;

function stubServer(options: { restoreFails?: boolean } = {}) {
  const calls: Call[] = [];
  let gone = new Set<string>();
  let revision = work.revision;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      calls.push({ url, method, body });
      if (method === "GET" && url === "/api/work")
        return json({
          ...work,
          revision,
          concepts: work.concepts.filter((one) => !gone.has(one.id)),
          relations: work.relations.filter((one) => !gone.has(one.id) && !gone.has(one.aId) && !gone.has(one.bId)),
          materials: work.materials.filter((one) => !gone.has(one.id)),
        });
      if (method === "GET" && url.endsWith("/ai-mode")) return json({ mode: "manual" });
      if (method === "GET" && url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      if (method === "POST" && url === "/api/deletions/impact") {
        const items = (body as { items: Item[] }).items;
        const kinds = [...new Set(items.map((item) => item.kind))];
        return json({
          sections: kinds.map((kind) => ({ kind, count: items.filter((item) => item.kind === kind).length, impact: kind === "concept" ? { relations: CASCADE } : {} })),
          missing: [],
        });
      }
      if (method === "POST" && url === "/api/deletions") {
        const items = (body as { items: Item[] }).items;
        gone = new Set([...gone, ...items.map((item) => item.id)]);
        revision += 1;
        const deleted: Record<string, string[]> = {};
        for (const item of items) deleted[item.kind] = [...(deleted[item.kind] ?? []), item.id];
        return json({ revision, batchId: "batch-1", deleted, cleared: {}, skipped: [] });
      }
      if (method === "POST" && url === "/api/deletions/batch-1/restore") {
        if (options.restoreFails === true)
          return json({ error: "already_modified", detail: "另一头的卡已经变了。", item: { kind: "concept", id: "k4", title: "北衙" } }, 409);
        gone = new Set();
        revision += 1;
        return json({ revision, batchId: "batch-1", restored: [] });
      }
      throw new Error(`world-batch-delete.test: 没有预料到的请求 ${method} ${url}`);
    }),
  );
  return calls;
}

function openWorld(page: "设定卡" | "参考资料") {
  render(
    <SessionProvider work={work}>
      <VariantA />
      {/* 底下那一行在 `App` 里同 `VariantA` 并排挂着，这里照摆。 */}
      <DeleteUndoBar />
    </SessionProvider>,
  );
  fireEvent.click(railButton(railLabel(page)));
}

/** 左栏那一列（搜索框、多选、清单都在里面）。 */
const rail = (): HTMLElement => {
  const list = document.querySelector("[data-world-list]");
  const column = list?.closest("aside") ?? list?.parentElement?.parentElement;
  if (!(column instanceof HTMLElement)) throw new Error("左栏那一列没找到");
  return column;
};
const box = (name: string) => within(rail()).getByRole("checkbox", { name: `选中「${name}」` }) as HTMLInputElement;
const of = (calls: Call[], method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
const cardShown = (id: string) => document.querySelector(`[data-setting-row="${id}"]`) !== null;
const materialShown = (id: string) => document.querySelector(`[data-material-row="${id}"]`) !== null;
const cardUndo = () => document.querySelector<HTMLElement>("[data-card-undo]");
const REL1 = relationLabel(work, work.relations.find((one) => one.id === "rel1")!);

afterEach(() => {
  resetDeleteUndo();
  resetSharedSelections();
  vi.restoreAllMocks();
});

describe("设定卡 · 多选删除", () => {
  it("Shift 勾一段概念卡、再勾一张关系卡：一个框两段（连带几张是后端那一份）；一次批量删除；一笔记进设定页那一行，撤回一下整批回来", async () => {
    const calls = stubServer();
    const confirm = vi.spyOn(window, "confirm");
    openWorld("设定卡");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    // 按标题排：北衙、程录事、青绫纸、沈砚、巡夜司。
    fireEvent.click(box("北衙"));
    fireEvent.click(box("青绫纸"), { shiftKey: true });
    fireEvent.click(box(REL1));
    expect(["北衙", "程录事", "青绫纸", REL1].map((name) => box(name).checked)).toEqual([true, true, true, true]);
    expect(box("沈砚").checked).toBe(false);

    fireEvent.click(within(rail()).getByRole("button", { name: "删除 4 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除设定卡" });
    const said = dialog.textContent ?? "";
    expect(said).toContain("删除这 4 项？");
    expect(said).toContain("概念卡（3）");
    expect(said).toContain("「北衙」、「程录事」、「青绫纸」");
    expect(said).toContain(`${CASCADE} 张关系卡会跟着删掉`);
    expect(said).toContain("关系卡（1）");
    expect(said).toContain(`「${REL1}」`);
    expect(of(calls, "POST", "/api/deletions/impact")).toHaveLength(1);
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "concept", id: "k4" },
        { kind: "concept", id: "k5" },
        { kind: "concept", id: "k3" },
        { kind: "relation", id: "rel1" },
      ],
    });
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(cardShown("k4")).toBe(false));
    expect(cardShown("k5")).toBe(false);
    expect(cardShown("k3")).toBe(false);
    expect(cardShown("rel1")).toBe(false);
    expect(cardShown("k1")).toBe(true);
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(1);
    // 一个框、一次批量：没有逐张的 DELETE、系统确认框。
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(rail()).queryByRole("checkbox", { name: /^选中/ })).toBeNull();

    // 一笔进设定页那一行（同删一张概念卡），不进底下那一行。
    const line = cardUndo();
    if (line === null) throw new Error("设定页那一行没出来");
    expect(line.textContent).toContain(`已删除 3 张概念卡、1 张关系卡（连同 ${CASCADE} 张关系卡）。`);
    expect(document.querySelector("[data-delete-undo]")?.textContent ?? "").not.toContain("已删除");
    fireEvent.click(within(line).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(cardShown("k4")).toBe(true));
    expect(cardShown("k5")).toBe(true);
    expect(cardShown("k3")).toBe(true);
    expect(cardShown("rel1")).toBe(true);
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
    expect(cardUndo()?.textContent).toContain(`已撤回删除 3 张概念卡、1 张关系卡（连同 ${CASCADE} 张关系卡）。`);
  });

  it("⌘Z 撤的是这一批（设定页那一张登记表，同删一张概念卡）", async () => {
    const calls = stubServer();
    openWorld("设定卡");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("北衙"));
    fireEvent.click(box("程录事"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除设定卡" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(cardShown("k4")).toBe(false));
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(() => expect(cardShown("k4")).toBe(true));
    expect(cardShown("k5")).toBe(true);
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
  });

  it("按取消：一个都不删、一个写请求都不发，勾选留着", async () => {
    const calls = stubServer();
    openWorld("设定卡");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("北衙"));
    fireEvent.click(box(REL1));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除设定卡" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.filter((call) => call.method !== "GET" && call.url !== "/api/deletions/impact" && !call.url.startsWith("/api/agent/"))).toHaveLength(0);
    expect(cardShown("k4")).toBe(true);
    expect(box("北衙").checked).toBe(true);
    expect(box(REL1).checked).toBe(true);
    expect(cardUndo()).toBeNull();
  });

  it("「全选」只管搜索筛出来的那几张，再点全不选；筛掉的一张都不勾", () => {
    stubServer();
    openWorld("设定卡");
    fireEvent.change(within(rail()).getByLabelText("搜索设定与参考资料"), { target: { value: "程录事" } });
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    const shown = within(rail()).getAllByRole("checkbox", { name: /^选中/ }) as HTMLInputElement[];
    expect(shown.length).toBeGreaterThan(0);
    fireEvent.click(within(rail()).getByRole("button", { name: "全选" }));
    expect(shown.every((one) => one.checked)).toBe(true);
    expect(within(rail()).getByRole("button", { name: `删除 ${shown.length} 项` })).toBeEnabled();
    fireEvent.change(within(rail()).getByLabelText("搜索设定与参考资料"), { target: { value: "" } });
    expect(box("北衙").checked).toBe(false);
    expect(box("巡夜司").checked).toBe(false);
    fireEvent.change(within(rail()).getByLabelText("搜索设定与参考资料"), { target: { value: "程录事" } });
    fireEvent.click(within(rail()).getByRole("button", { name: "全选" }));
    expect((within(rail()).getAllByRole("checkbox", { name: /^选中/ }) as HTMLInputElement[]).some((one) => one.checked)).toBe(false);
  });

  it("勾了几张、点开其中一张看一眼：勾选还在；换到参考资料再回来：清空；「分类」那一段没有多选", async () => {
    stubServer();
    openWorld("设定卡");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("北衙"));
    fireEvent.click(box("程录事"));
    fireEvent.click(document.querySelector('[data-setting-row="k5"]') as HTMLElement);
    expect(box("北衙").checked).toBe(true);
    expect(box("程录事").checked).toBe(true);
    fireEvent.click(railButton(railLabel("参考资料")));
    await act(async () => {
      await new Promise((settle) => window.setTimeout(settle, 0));
    });
    fireEvent.click(railButton(railLabel("设定卡")));
    expect(within(rail()).getByRole("button", { name: "多选" })).toHaveAttribute("aria-pressed", "false");
    expect(within(rail()).queryByRole("checkbox", { name: /^选中/ })).toBeNull();
    fireEvent.click(within(rail()).getByRole("tab", { name: "分类" }));
    expect(within(rail()).queryByRole("button", { name: "多选" })).toBeNull();
  });

  it("删到正开着的那一张：落到还在的第一张（同单删一张概念卡）", async () => {
    stubServer();
    openWorld("设定卡");
    fireEvent.click(document.querySelector('[data-setting-row="k1"]') as HTMLElement);
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("沈砚"));
    fireEvent.click(box("巡夜司"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除设定卡" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(cardShown("k1")).toBe(false));
    // 书里的先后：沈砚、巡夜司、青绫纸……删掉前两张，开着的是青绫纸。
    await waitFor(() => expect(document.querySelector('[data-setting-row="k3"]')?.className).toContain("shadow-sm"));
  });

  it("撤回拿不回：整批一个字不写，那一句带上是哪一张、为什么", async () => {
    stubServer({ restoreFails: true });
    openWorld("设定卡");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("北衙"));
    fireEvent.click(box("程录事"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除设定卡" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(cardShown("k4")).toBe(false));
    const line = cardUndo();
    if (line === null) throw new Error("设定页那一行没出来");
    await act(async () => {
      fireEvent.click(within(line).getByRole("button", { name: "撤回删除" }));
    });
    await waitFor(() => expect(cardUndo()?.textContent).toContain("撤回删除失败（「北衙」）：另一头的卡已经变了。"));
    expect(cardShown("k4")).toBe(false);
  });
});

describe("参考资料 · 多选删除", () => {
  it("勾两份 → 一个框 → 一次批量删除 → 底下一笔「已删除 2 份资料」→ 撤回一下整批回来", async () => {
    const calls = stubServer();
    const confirm = vi.spyOn(window, "confirm");
    openWorld("参考资料");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("唐代巡夜职掌摘录"));
    fireEvent.click(box("青绫与笺纸笔记"), { shiftKey: true });
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除参考资料" });
    const said = dialog.textContent ?? "";
    expect(said).toContain("删除这 2 份资料？");
    expect(said).toContain("「唐代巡夜职掌摘录」、「青绫与笺纸笔记」");
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "material", id: "m1" },
        { kind: "material", id: "m2" },
      ],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(materialShown("m1")).toBe(false));
    expect(materialShown("m2")).toBe(false);
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();

    const bar = screen.getByText("已删除 2 份资料").closest("[data-delete-undo]");
    if (!(bar instanceof HTMLElement)) throw new Error("底下那一行没出来");
    fireEvent.click(within(bar).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(materialShown("m1")).toBe(true));
    expect(materialShown("m2")).toBe(true);
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
    expect(screen.getByText("已撤回删除 2 份资料。")).toBeInTheDocument();
  });

  it("按取消：一份都不删，勾选留着", async () => {
    const calls = stubServer();
    openWorld("参考资料");
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("唐代巡夜职掌摘录"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除参考资料" })).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);
    expect(materialShown("m1")).toBe(true);
    expect(box("唐代巡夜职掌摘录").checked).toBe(true);
  });
});
