import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";
import { resetSharedSelections } from "./listSelection";

/**
 * 大纲页左边章列表的多选删除（BATCHDELETE 第 4 步 4c，作者 11-21「大纲……都要支持批量删除」「要，大纲左边也能勾选删」；PLAN 8.2 大纲那一行「同正文」）。
 * 共用件（`listSelection.tsx`，4a）照正文章树那一套：勾几章（Shift 一段、勾卷 = 勾这一卷筛出来的全部章）→「删除 N 项」→ 一个框（数是后端影响面）→ 一次 `POST /deletions`
 * → 底下那一行一笔整批撤回。这里问大纲这一页自己交的那几样：能勾的是筛出来的那几章（「全选」只管它们）、卷那一行的勾管哪几章、章纲旁边没有单个删除。
 *
 * 假后端记状态：删掉的章从 `GET /work` 里拿掉，撤回放回来（同 `chapter-batch-delete.test.tsx`）。
 */

type Call = { url: string; method: string; body: unknown };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** 后端影响面那几个数，故意和本地数得出来的不一样：框里印的得是这一份。 */
const IMPACT = { textRefs: 9, planNodes: 4, beats: 6, threads: 1 };

function stubServer() {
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
      if (method === "POST" && url === "/api/deletions/impact") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        return json({ sections: [{ kind: "chapter", count: items.length, impact: IMPACT }], missing: [] });
      }
      if (method === "POST" && url === "/api/deletions") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        gone = new Set([...gone, ...items.map((item) => item.id)]);
        revision += 1;
        return json({ revision, batchId: "batch-1", deleted: { chapter: items.map((item) => item.id) }, cleared: {}, skipped: [] });
      }
      if (method === "POST" && url === "/api/deletions/batch-1/restore") {
        gone = new Set();
        revision += 1;
        return json({ revision, batchId: "batch-1", restored: [] });
      }
      return json({ error: "not_stubbed", detail: `${method} ${url}` }, 404);
    }),
  );
  return calls;
}

function openOutlinePage() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
      <DeleteUndoBar />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "大纲" }));
}

const rail = () => screen.getByRole("complementary", { name: "卷与章" });
const box = (name: string) => within(rail()).getByRole("checkbox", { name: `选中「${name}」` }) as HTMLInputElement;
const of = (calls: Call[], method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
const chapterButton = (name: string) => within(rail()).queryByRole("button", { name });

afterEach(() => {
  resetDeleteUndo();
  resetSharedSelections();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("大纲页左边章列表 · 多选删除", () => {
  it("勾一章、Shift 点到第五章：第 3–5 章勾上；一个框，数是后端那一份；删除一次批量删除；底下一笔，撤回一下整批回来", async () => {
    const calls = stubServer();
    openOutlinePage();
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第3章 青绫纸"));
    fireEvent.click(box("第5章 火班"), { shiftKey: true });
    expect(["第2章 名册", "第3章 青绫纸", "第4章 南市", "第5章 火班", "第6章 对质"].map((name) => box(name).checked)).toEqual([false, true, true, true, false]);

    fireEvent.click(within(rail()).getByRole("button", { name: "删除 3 项" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除章" });
    const said = dialog.textContent ?? "";
    expect(said).toContain("删除这 3 章？");
    // 整个框照后端影响面印（BATCHDELETE 第 3 步合进 main 以后的 `batchDeleteMessage`）：四个数都是假后端那一份，不是这一份书数出来的。
    expect(said).toContain(`${IMPACT.textRefs} 处对应正文会消失`);
    expect(said).toContain(`${IMPACT.planNodes} 条计划安排会少掉它们的对应处`);
    expect(said).toContain(`${IMPACT.beats} 个节拍会跟着删掉`);
    expect(said).toContain(`${IMPACT.threads} 条协作脉络会失去它钉着的章`);
    expect(of(calls, "POST", "/api/deletions/impact")[0].body).toEqual({
      items: [
        { kind: "chapter", id: "c3" },
        { kind: "chapter", id: "c4" },
        { kind: "chapter", id: "c5" },
      ],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(chapterButton("第3章 青绫纸")).toBeNull());
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    // 删完多选关掉（「显示全部节拍」那一个勾不算）。
    expect(within(rail()).queryAllByRole("checkbox", { name: /^选中「/ })).toHaveLength(0);

    const bar = screen.getByText("已删除 3 章").closest("[data-delete-undo]");
    if (!(bar instanceof HTMLElement)) throw new Error("底下那一行没出来");
    fireEvent.click(within(bar).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(chapterButton("第3章 青绫纸")).not.toBeNull());
    expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1);
  });

  it("勾卷那一行 = 勾这一卷里筛出来的全部章（卷本身不删）；筛着的时候「全选」只勾筛出来的那几章", () => {
    stubServer();
    openOutlinePage();
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    const volume = work.volumes[0];
    const inVolume = work.chapters.filter((one) => one.volumeId === volume.id);
    fireEvent.click(within(rail()).getByRole("checkbox", { name: `选中「${volume.title}」里的全部章` }));
    expect(within(rail()).getByRole("button", { name: `删除 ${inVolume.length} 项` })).toBeEnabled();

    // 关掉再开（清空），筛「南」：只剩第 4 章南市；「全选」只勾它。
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.change(within(rail()).getByLabelText("筛选章节"), { target: { value: "南市" } });
    fireEvent.click(within(rail()).getByRole("button", { name: "全选" }));
    expect(box("第4章 南市").checked).toBe(true);
    expect(within(rail()).getByRole("button", { name: "删除 1 项" })).toBeEnabled();
  });

  it("按取消：一个都不删、一个写请求都不发，勾选留着", async () => {
    const calls = stubServer();
    openOutlinePage();
    fireEvent.click(within(rail()).getByRole("button", { name: "多选" }));
    fireEvent.click(box("第2章 名册"));
    fireEvent.click(within(rail()).getByRole("button", { name: "删除 1 项" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除章" })).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(of(calls, "POST", "/api/deletions")).toHaveLength(0);
    expect(box("第2章 名册").checked).toBe(true);
  });
});
