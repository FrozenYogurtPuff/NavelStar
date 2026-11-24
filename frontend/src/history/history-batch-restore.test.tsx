import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { resetSharedSelections } from "../variants/listSelection";
import { railButton, railLabel } from "../variants/railTestKit";
import { DeleteUndoBar } from "./DeleteUndoBar";
import { resetDeleteUndo } from "./deleteUndo";

/**
 * 历史页里一批删除那一条「撤回」（BATCHDELETE 4b，CONTROL 11-24）。~~照单个删除调 `POST /tombstones/{头一块}/restore`~~：后端回 409 `in_batch`（「这条删除是一批删除里的一项，
 * 请整批撤回。」），一样都拿不回——4a 进 main 以后作者在章树上多选删的那一批，底下那一行 5 秒收起以后就只剩这一条路。
 *
 * 钉：
 * - 作者多选删的一批（时间线上 `kind: "batch"`、带 `batchId`）：按钮写「撤回这一批」、旁边说回来的是哪些；点了走 `POST /deletions/{batchId}/restore`、不碰
 *   `/tombstones/…`；成了整份重读、说「已撤回删除 2 章。」；底下那一行挂着的同一笔放下；拿不回带上是哪一样。
 * - 「全部应用」一起采纳删的（墓碑上没有批号，时间线上一条一条、`batchId` 是 `null`）：照旧单个「撤回删除」，同提议卡上那一颗。
 *
 * 假后端记状态：删掉的章从 `GET /work` 里拿掉，整批拿回放回来；时间线照删了哪几章现给那一条。
 */

type Call = { url: string; method: string; body: unknown };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const AT = "2026-11-24T04:00:00Z";

function stubServer(options: { restoreFails?: boolean; adopted?: boolean; carried?: readonly unknown[] } = {}) {
  const calls: Call[] = [];
  let gone = new Set<string>();
  let restoredAt: string | null = null;
  let revision = work.revision;
  const batchEntry = () => ({
    type: "deletion",
    at: AT,
    tombstoneId: "stone-1",
    kind: "batch",
    title: `${gone.size || 2} 章`,
    // 后端现在的形状（单 order-batch-own-vs-carried）：自己删的在 `deleted`，`carried` 只放连带的；~~两章放在 `carried` 头上~~。
    deleted: [{ kind: "chapter", count: 2, names: ["青绫纸", "南市"] }],
    carried: options.carried ?? [{ kind: "beat", count: 3, names: ["抵司", "火起", "雨停"] }],
    by: "author",
    proposal: null,
    restorable: restoredAt === null,
    why: restoredAt === null ? null : "这一批删除已撤回。",
    restoredAt,
    dependsOn: [],
    batchId: "batch-1",
  });
  const adoptedEntry = {
    type: "deletion",
    at: AT,
    tombstoneId: "stone-9",
    kind: "chapterRemove",
    title: "对质",
    carried: [],
    by: "proposal",
    proposal: { itemId: "item-9", threadId: "chapter:c6", threadTitle: "第 1 轮：请改这几处" },
    restorable: true,
    why: null,
    restoredAt: null,
    dependsOn: [],
    batchId: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      calls.push({ url, method, body });
      const path = new URL(url, "http://test").pathname;
      if (method === "GET" && path === "/api/work") return json({ ...work, revision, chapters: work.chapters.filter((one) => !gone.has(one.id)) });
      if (method === "GET" && path.endsWith("/ai-mode")) return json({ mode: "manual" });
      if (method === "GET" && path.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      if (method === "GET" && path === "/api/history") return json([]);
      if (method === "GET" && path === "/api/history/current") return json({ counts: [], plus: 0, minus: 0, chapterIds: [], baseId: null, status: "first" });
      if (method === "GET" && path === "/api/history/timeline")
        return json({ entries: [...(options.adopted === true ? [adoptedEntry] : []), ...(gone.size > 0 || restoredAt !== null ? [batchEntry()] : [])], nextBefore: null });
      if (method === "POST" && path === "/api/deletions/impact") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        return json({ sections: [{ kind: "chapter", count: items.length, impact: { textRefs: 1, planNodes: 1, beats: 1, threads: 0 } }], missing: [] });
      }
      if (method === "POST" && path === "/api/deletions") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        gone = new Set(items.map((item) => item.id));
        revision += 1;
        return json({ revision, batchId: "batch-1", deleted: { chapter: items.map((item) => item.id) }, cleared: {}, skipped: [] });
      }
      if (method === "POST" && path === "/api/deletions/batch-1/restore") {
        if (options.restoreFails === true)
          return json({ error: "already_modified", detail: "它前后的章已经变了。", item: { kind: "chapter", id: "c4", title: "第4章 南市" } }, 409);
        gone = new Set();
        restoredAt = AT;
        revision += 1;
        return json({ revision, batchId: "batch-1", restored: [] });
      }
      if (method === "POST" && /^\/api\/tombstones\/[^/]+\/restore$/.test(path))
        return json({ error: "in_batch", detail: "这条删除是一批删除里的一项，请整批撤回。", batchId: "batch-1" }, 409);
      throw new Error(`history-batch-restore.test: 没有预料到的请求 ${method} ${url}`);
    }),
  );
  return calls;
}

function openApp() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <DeleteUndoBar />
    </SessionProvider>,
  );
}

const tree = () => screen.getAllByRole("complementary")[0];
const box = (name: string) => within(tree()).getByRole("checkbox", { name: `选中「${name}」` });
const of = (calls: Call[], method: string, path: string) => calls.filter((call) => call.method === method && new URL(call.url, "http://test").pathname === path);
const chapterShown = (id: string) => document.querySelector(`[data-tree-row="${id}"]`) !== null;
const undoBar = () => document.querySelector<HTMLElement>("[data-delete-undo]");

/** 章树上勾第 3、4 章 → 删 → 底下那一行一笔。 */
async function deleteTwoChapters() {
  fireEvent.click(within(tree()).getByRole("button", { name: "多选" }));
  fireEvent.click(box("第3章 青绫纸"));
  fireEvent.click(box("第4章 南市"));
  fireEvent.click(within(tree()).getByRole("button", { name: "删除 2 项" }));
  fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除章" })).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(chapterShown("c3")).toBe(false));
  expect(undoBar()?.textContent).toContain("已删除 2 章");
}

async function openDeletion(tombstoneId: string): Promise<HTMLElement> {
  fireEvent.click(railButton(railLabel("历史")));
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-deletion-id="${tombstoneId}"]`);
    if (found === null) throw new Error("时间线上没有那一条删除");
    return found;
  });
  fireEvent.click(row);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-deletion-detail="${tombstoneId}"]`);
    if (found === null) throw new Error("详情没打开");
    return found;
  });
}

afterEach(() => {
  resetDeleteUndo();
  resetSharedSelections();
  vi.restoreAllMocks();
});

describe("历史页 · 一批删除那一条撤回", () => {
  it("章树多选删的一批：按钮「撤回这一批」、旁边说回来的是哪些；点了整批拿回（不走单个那一路）、两章都回来；底下那一行这一笔放下", async () => {
    const calls = stubServer();
    openApp();
    await deleteTwoChapters();
    const detail = await openDeletion("stone-1");
    expect(within(detail).getByRole("heading", { name: "2 章" })).toBeInTheDocument();
    const button = within(detail).getByRole("button", { name: "撤回这一批" });
    expect(detail.querySelector("[data-deletion-batch-hint]")?.textContent).toBe("这一批删的 2 章一起回来");
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(of(calls, "POST", "/api/deletions/batch-1/restore")).toHaveLength(1));
    expect(calls.filter((call) => call.url.includes("/tombstones/"))).toHaveLength(0);
    expect(await screen.findByText("已撤回删除 2 章。")).toBeInTheDocument();
    // 回来了：整份重读出来的（假后端放回了那两章）。
    await waitFor(() => expect(of(calls, "GET", "/api/work").length).toBeGreaterThanOrEqual(2));
    // 历史那一条跟着变「已撤回删除」（重读时间线）；底下那一行不再挂「撤回删除」——再点会撞上「已撤回」。
    await waitFor(() => expect(document.querySelector('[data-deletion-detail="stone-1"] [data-deletion-restored]')).not.toBeNull());
    expect(undoBar()?.querySelector("button")?.textContent ?? "").not.toContain("撤回删除");
    fireEvent.click(railButton(railLabel("正文")));
    await waitFor(() => expect(chapterShown("c3")).toBe(true));
    expect(chapterShown("c4")).toBe(true);
  });

  it("详情两行（单 order-batch-own-vs-carried）：「删除：2 章（…）」在上、「连带删除：3 个节拍（…）」在下；连带那一行里没有那两章", async () => {
    stubServer();
    openApp();
    await deleteTwoChapters();
    const detail = await openDeletion("stone-1");
    const lines = [...detail.querySelectorAll("[data-deletion-deleted], [data-deletion-carried]")];
    expect(lines.map((line) => line.textContent)).toEqual(["删除：2 章（青绫纸、南市）", "连带删除：3 个节拍（抵司、火起、雨停）"]);
    expect(lines.map((line) => line.hasAttribute("data-deletion-deleted"))).toEqual([true, false]);
  });

  it("只删、没有连带：只印「删除：2 章（…）」那一行，没有「连带删除」", async () => {
    stubServer({ carried: [] });
    openApp();
    await deleteTwoChapters();
    const detail = await openDeletion("stone-1");
    expect(detail.querySelector("[data-deletion-deleted]")?.textContent).toBe("删除：2 章（青绫纸、南市）");
    expect(detail.querySelector("[data-deletion-carried]")).toBeNull();
    expect(detail.textContent).not.toContain("连带删除");
  });

  it("拿不回：整批一个字不写，那一句带上是哪一样、为什么；底下那一行那一笔不动", async () => {
    stubServer({ restoreFails: true });
    openApp();
    await deleteTwoChapters();
    const detail = await openDeletion("stone-1");
    await act(async () => {
      fireEvent.click(within(detail).getByRole("button", { name: "撤回这一批" }));
    });
    expect(await screen.findByText("撤回删除失败（「第4章 南市」）：它前后的章已经变了。")).toBeInTheDocument();
    expect(undoBar()?.textContent ?? "").toContain("撤回删除");
  });

  it("「全部应用」一起采纳删的（墓碑上没有批号、`batchId` 是 null）：照旧单个「撤回删除」，同提议卡上那一颗，没有「这一批」那一句", async () => {
    stubServer({ adopted: true });
    openApp();
    const detail = await openDeletion("stone-9");
    expect(within(detail).getByRole("button", { name: "撤回删除" })).toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "撤回这一批" })).toBeNull();
    expect(detail.textContent).toContain("与提议卡上的「撤回」相同");
    expect(detail.querySelector("[data-deletion-batch-hint]")).toBeNull();
  });
});
