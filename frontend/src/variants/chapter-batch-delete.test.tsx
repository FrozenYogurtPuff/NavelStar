import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";
import { resetSharedSelections } from "./listSelection";
import { railButton, railLabel } from "./railTestKit";

/**
 * 正文章树多选删除（BATCHDELETE 第 4 步 4a，作者 11-21「正文、故事线、大纲、设定卡、参考资料等都要支持批量删除」；单子 `orders/order-batch-delete-4.md`）。
 *
 * 钉的是作者那一下的全程：开「多选」→ 勾几章（Shift 一段、勾卷 = 勾全卷）→「删除 N 项」→ **一个**框（数是后端影响面那一份）→ 一次 `POST /deletions` →
 * 底下那一行**一笔**「已删除 3 章 · 撤回删除」→ 撤回一下整批回来（`POST /deletions/{batchId}/restore`、整份重读）。按取消一个请求都不发。
 *
 * 假后端记状态：删掉的章从 `GET /work` 里拿掉，撤回放回来——「回来了」是重读出来的，不是屏幕上没动过。
 */

type Call = { url: string; method: string; body: unknown };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** 后端影响面那几个数。故意和本地能数出来的不一样：框里印的得是这一份。 */
const IMPACT = { textRefs: 11, planNodes: 7, beats: 5, threads: 2 };

function stubServer(options: { impact?: typeof IMPACT; restoreFails?: boolean } = {}) {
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
      if (method === "GET" && url === "/api/work") return json({ ...work, revision, chapters: work.chapters.filter((one) => !gone.has(one.id)) });
      if (method === "GET" && url.endsWith("/ai-mode")) return json({ mode: "manual" });
      if (method === "GET" && url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      if (method === "POST" && url === "/api/deletions/impact") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        return json({ sections: [{ kind: "chapter", count: items.length, impact: options.impact ?? IMPACT }], missing: [] });
      }
      if (method === "POST" && url === "/api/deletions") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        gone = new Set([...gone, ...items.map((item) => item.id)]);
        revision += 1;
        return json({ revision, batchId: "batch-1", deleted: { chapter: items.map((item) => item.id) }, cleared: {}, skipped: [] });
      }
      if (method === "POST" && url === "/api/deletions/batch-1/restore") {
        if (options.restoreFails === true)
          return json({ error: "already_modified", detail: "它前后的章已经变了。", item: { kind: "chapter", id: "c4", title: "第4章 南市" } }, 409);
        gone = new Set();
        revision += 1;
        return json({ revision, batchId: "batch-1", restored: [] });
      }
      throw new Error(`chapter-batch-delete.test: 没有预料到的请求 ${method} ${url}`);
    }),
  );
  return calls;
}

function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      {/* 底下那一行在 `App` 里同 `VariantA` 并排挂着，这里照摆。 */}
      <DeleteUndoBar />
    </SessionProvider>,
  );
  enterLiveThread();
}

const tree = () => screen.getAllByRole("complementary")[0];
const box = (name: string) => within(tree()).getByRole("checkbox", { name: `选中「${name}」` });
const of = (calls: Call[], method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
/** 章树上还有没有这一章那一行（认 `data-tree-row` 上的章 id：章名在竖条、纲目预览里也出现，按字找会找到两处）。 */
const ID_OF: Record<string, string> = Object.fromEntries(work.chapters.map((one) => [one.title, one.id]));
const chapterShown = (title: string) => tree().querySelector(`[data-tree-row="${ID_OF[title]}"]`) !== null;

afterEach(() => {
  resetDeleteUndo();
  resetSharedSelections();
  vi.restoreAllMocks();
});

describe("正文章树 · 多选删除", () => {
  it("勾一章、Shift 点到第五章：第 3–5 章勾上；一个框，数是后端那一份；点删除一次批量删除；底下一笔，撤回一下整批回来", async () => {
    const calls = stubServer();
    const confirm = vi.spyOn(window, "confirm");
    openWrite();
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第5章 火班"), { shiftKey: true });
    expect(["第3章 青绫纸", "第4章 南市", "第5章 火班"].map((name) => (box(name) as HTMLInputElement).checked)).toEqual([true, true, true]);
    expect((box("第2章 名册") as HTMLInputElement).checked).toBe(false);
    expect((box("第6章 对质") as HTMLInputElement).checked).toBe(false);

    fireEvent.click(within(tree()).getByRole("button", { name: "删除 3 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除章" });
    const said = dialog.textContent ?? "";
    expect(said).toContain("删除这 3 章？");
    expect(said).toContain("「第3章 青绫纸」、「第4章 南市」、「第5章 火班」");
    // 四个数都是后端影响面那一份（`IMPACT`，故意和样书本地数得出来的不一样）。
    expect(said).toContain("11 处对应正文会消失");
    expect(said).toContain("7 条计划安排会少掉它们的对应处");
    expect(said).toContain("5 个节拍会跟着删掉");
    expect(said).toContain("2 条协作脉络会失去它钉着的章");
    expect(of(calls, "POST", "/api/deletions/impact")).toHaveLength(1);
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "chapter", id: "c3" },
        { kind: "chapter", id: "c4" },
        { kind: "chapter", id: "c5" },
      ],
    });
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(chapterShown("青绫纸")).toBe(false));
    expect(chapterShown("南市")).toBe(false);
    expect(chapterShown("火班")).toBe(false);
    expect(chapterShown("名册")).toBe(true);
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(1);
    // 一个框、一次批量：没有逐章的预检、逐章的 DELETE、系统确认框。
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(calls.filter((call) => call.url.endsWith("/delete-impact"))).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 删完多选关掉。
    expect(within(tree()).queryByRole("checkbox")).toBeNull();

    const bar = screen.getByText("已删除 3 章").closest("[data-delete-undo]");
    if (!(bar instanceof HTMLElement)) throw new Error("底下那一行没出来");
    fireEvent.click(within(bar).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(chapterShown("青绫纸")).toBe(true));
    expect(chapterShown("南市")).toBe(true);
    expect(chapterShown("火班")).toBe(true);
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
    expect(screen.getByText("已撤回删除 3 章。")).toBeInTheDocument();
  });

  it("按取消：一个都不删、一个写请求都不发，勾选留着", async () => {
    const calls = stubServer();
    openWrite();
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第4章 南市"));
    fireEvent.click(within(tree()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除章" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);
    // 协作栏自己那几下（`/api/agent/…`，打开对话就发）不算；书上的写一下都没有。
    expect(calls.filter((call) => call.method !== "GET" && call.url !== "/api/deletions/impact" && !call.url.startsWith("/api/agent/"))).toHaveLength(0);
    expect(chapterShown("青绫纸")).toBe(true);
    expect((box("第3章 青绫纸") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/^已删除/)).toBeNull();
  });

  it("勾了几章、点开其中一章看一眼：勾选还在；换到别的页再回来：清空", async () => {
    stubServer();
    openWrite();
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第4章 南市"));
    fireEvent.click(tree().querySelector('[data-tree-row="c4"] [data-chapter-row] > button') as HTMLElement);
    expect((box("第3章 青绫纸") as HTMLInputElement).checked).toBe(true);
    expect((box("第4章 南市") as HTMLInputElement).checked).toBe(true);
    expect(within(tree()).getByRole("button", { name: "删除 2 项" })).toBeEnabled();
    fireEvent.click(railButton(railLabel("时间轴")));
    await act(async () => {
      await new Promise((settle) => window.setTimeout(settle, 0));
    });
    fireEvent.click(railButton(railLabel("正文")));
    expect(within(tree()).getByRole("button", { name: "多选" })).toHaveAttribute("aria-pressed", "false");
    expect(within(tree()).queryByRole("checkbox")).toBeNull();
  });

  it("勾卷那一行 = 勾这一卷里全部章（卷本身不删）", async () => {
    const calls = stubServer();
    openWrite();
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(within(tree()).getByRole("checkbox", { name: "选中「卷二 · 未名」里的全部章" }));
    expect((box("第7章 旧档重启") as HTMLInputElement).checked).toBe(true);
    expect((box("第8章 认纸") as HTMLInputElement).checked).toBe(true);
    expect((box("第6章 对质") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(tree()).getByRole("button", { name: "删除 2 项" }));
    await screen.findByRole("alertdialog", { name: "删除章" });
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "chapter", id: "c7" },
        { kind: "chapter", id: "c8" },
      ],
    });
  });

  it("删到正打开的那一章：落到它后面第一章还在的（同单删一章）", async () => {
    stubServer();
    openWrite();
    fireEvent.click(tree().querySelector('[data-tree-row="c3"] [data-chapter-row] > button') as HTMLElement);
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第4章 南市"));
    fireEvent.click(within(tree()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除章" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(chapterShown("青绫纸")).toBe(false));
    // 第 5 章「火班」删完是第 3 章：正打开的是它。
    await waitFor(() => expect(tree().querySelector('[data-tree-row="c5"] [data-chapter-row] > button[aria-expanded]')).not.toBeNull());
  });

  it("撤回拿不回：整批一个字不写，那一句带上是哪一章、为什么", async () => {
    stubServer({ restoreFails: true });
    openWrite();
    fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第4章 南市"));
    fireEvent.click(within(tree()).getByRole("button", { name: "删除 2 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除章" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(chapterShown("青绫纸")).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "撤回删除" }));
    });
    expect(await screen.findByText("撤回删除失败（「第4章 南市」）：它前后的章已经变了。")).toBeInTheDocument();
    expect(chapterShown("青绫纸")).toBe(false);
  });
});
