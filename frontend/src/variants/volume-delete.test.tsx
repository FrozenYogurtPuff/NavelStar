import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { buildNarrativeOrder, dissolveVolumeIn, volumeBuckets } from "../model";
import { SessionProvider, useSession, type Session } from "../session";
import type { Chapter, Volume, Work } from "../types";
import { VariantA } from "./VariantA";
import dissolveCasesRaw from "../../../contracts/volume-dissolve-cases.json?raw";

/**
 * 删卷 —— 创作页左栏结构树上卷那一行的 ×（作者 2026-09-30：「参考侧边栏删除章节的方式，添加删除卷。鼠标hover到卷上的时候，↗
 * 旁边也出现一个 x，点击后可以删除卷。默认卷中的内容保持章节数字不变，也就是说如果前面有卷就自动合并到前面卷，否则合并到后面的
 * 卷中。」）。
 *
 * 三样要守：章并进哪一卷、排在哪儿（规则和后端共用 `contracts/volume-dissolve-cases.json`）；**全书章序一格不变**（号是它在全书里
 * 排第几，序列不变就是号一个没变）；确认框说清并进哪一卷、卷纲跟着没了，取消就一个请求都不发。
 *
 * 这个文件自己桩 `fetch`（同 `chapter-delete.test.tsx`）：记下每一笔写，`DELETE /volumes` 可以造成失败，好看回滚。
 */

type Call = { url: string; method: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stubServer(options: { deleteFails?: boolean } = {}): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });
      if (method === "GET") {
        if (url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
        throw new Error(`volume-delete.test: 没有预料到的读请求 ${method} ${url}。`);
      }
      if (method === "DELETE" && url.includes("/volumes/") && options.deleteFails === true) {
        return json({ error: "constraint_violated", detail: "write violates a data constraint" }, 422);
      }
      revision += 1;
      return json({ revision });
    }),
  );
  return calls;
}

let live: Session | null = null;
function Probe() {
  live = useSession();
  return null;
}
const session = () => {
  if (live === null) throw new Error("会话还没挂上");
  return live;
};

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

/** 创作页左栏那棵结构树。 */
const structureTree = () => screen.getAllByRole("complementary")[0];
const deleteButton = (title: string) => screen.getByRole("button", { name: `删除「${title}」` });
const asked = () => vi.mocked(window.confirm);
const promptSaid = () => String(asked().mock.calls[0][0]);
const dot = () => screen.getByTestId("save-status").textContent ?? "";
const settled = () => waitFor(() => expect(dot()).not.toContain("保存中"));
const deletionsSent = (calls: Call[]) => calls.filter((call) => call.method === "DELETE").map((call) => call.url);
const writeErrorText = () => screen.queryByRole("alert")?.textContent ?? null;

/** 全书按顺序数下来的章 id（号就是它在这一串里排第几）。 */
function bookOrder(source: Work): string[] {
  const { chapterOrder } = buildNarrativeOrder(source);
  return [...chapterOrder.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/** 树上每一卷（含「未分卷」）那一行底下挂着哪几章，按屏幕上的先后，每一章带着它的号。 */
function treeGroups(): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const bucket of volumeBuckets(session().planWork)) {
    groups[bucket.title] = bucket.chapters.map((chapter) => {
      // 那一行的主按钮里：号那一格（`tabular-nums`）和章名那一格（第一个 `truncate`，纲目预览排在它后面）。
      const main = structureTree().querySelector(`[data-tree-row="${chapter.id}"] button`);
      const number = main?.querySelector(".tabular-nums")?.textContent ?? "";
      const name = main?.querySelector(".truncate")?.textContent ?? "";
      return `${number} ${name}`;
    });
  }
  return groups;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  live = null;
});

// ---------------------------------------------------------------------------
// 规则：和后端同一张用例表
// ---------------------------------------------------------------------------

type DissolveCase = {
  name: string;
  volumes: string[];
  chapters: [string, string | null][];
  delete: string;
  into: string | null;
  expected: [string, string | null][];
};

const dissolveCases = (JSON.parse(dissolveCasesRaw) as { cases: DissolveCase[] }).cases;

/** 用例里的一组卷、章，拼成一本能过 `buildNarrativeOrder` 的书。章的其余几格借样例书第一章的。 */
function workOf(one: DissolveCase): Work {
  const template = work.chapters[0];
  const seats = new Map<string | null, number>();
  const chapters: Chapter[] = one.chapters.map(([id, volumeId]) => {
    const position = seats.get(volumeId) ?? 0;
    seats.set(volumeId, position + 1);
    return { ...template, id, volumeId, position, title: id, beats: [] };
  });
  const volumes: Volume[] = one.volumes.map((id, position) => ({ id, position, title: id, outline: "" }));
  return { ...work, volumes, chapters };
}

describe("删卷 · 章并进哪一卷（contracts/volume-dissolve-cases.json）", () => {
  it.each(dissolveCases.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    const source = workOf(one);
    const result = dissolveVolumeIn(source.volumes, source.chapters, one.delete);
    if (result === null) throw new Error("卷不在");
    const after = { ...source, volumes: result.volumes, chapters: result.chapters };

    expect(result.into).toBe(one.into);
    // 全书章序一格不变。
    expect(bookOrder(after)).toEqual(bookOrder(source));
    const byId = new Map(result.chapters.map((chapter) => [chapter.id, chapter] as const));
    expect(bookOrder(after).map((id) => [id, byId.get(id)!.volumeId])).toEqual(one.expected);
    // 卷内序号就是卷内先后，数组里的先后也照它排（侧栏那几个桶按数组取）。
    for (const bucket of volumeBuckets(after)) {
      expect(bucket.chapters.map((chapter) => chapter.position)).toEqual(bucket.chapters.map((_, index) => index));
    }
    expect(result.volumes.map((volume) => [volume.id, volume.position])).toEqual(
      one.volumes.filter((id) => id !== one.delete).map((id, position) => [id, position]),
    );
  });

  it("卷已经不在了回 null，一章都不碰", () => {
    expect(dissolveVolumeIn(work.volumes, work.chapters, "gone")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 侧栏上那颗 ×
// ---------------------------------------------------------------------------

describe("创作 · 删一卷", () => {
  it("卷那一行指上去 ↗ 旁边多一颗 ×：样子、出现法照章那一行，排在 ↗ 左边", () => {
    stubServer();
    openWrite();
    const cross = deleteButton("卷二 · 未名");
    const jump = screen.getByRole("button", { name: "去故事计划改「卷二 · 未名」的卷纲" });
    const chapterCross = deleteButton("第3章 青绫纸");

    // 同一个样子、同一个出现法：平时透明，指到这一行才实；键盘走到时自带白底。
    expect(cross.className).toBe(chapterCross.className);
    expect(cross.className).toContain("opacity-0");
    expect(cross.className).toContain("group-hover:opacity-100");
    // 指到的是卷那一行：`group` 挂在它身上，× 在它里面。
    const row = structureTree().querySelector('[data-tree-row="v2"]')!;
    expect(row.className.split(" ")).toContain("group");
    expect(row.contains(cross)).toBe(true);
    // ↗ 照旧常显（作者 09-12），× 在它左边。
    expect(jump.className).not.toContain("opacity-0");
    expect(cross.compareDocumentPosition(jump) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 「未分卷」那一组不是一个卷，没有这颗按钮（样例书没有未分卷的章，这里只数真卷）。
    expect(screen.getAllByRole("button", { name: /^删除「卷/ })).toHaveLength(2);
  });

  it("点头之后卷二那一行没了，两章并进卷一末尾，号一个没变", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();
    const before = bookOrder(session().planWork);
    expect(treeGroups()["卷二 · 未名"]).toEqual(["7 旧档重启", "8 认纸"]);

    fireEvent.click(deleteButton("卷二 · 未名"));
    await settled();

    expect(promptSaid()).toBe(
      ["删除「卷二 · 未名」？", "", "里面的 2 章会并进「卷一 · 青绫」（章的序号不变）。", "这一卷的卷纲会一起删掉。"].join("\n"),
    );
    expect(deletionsSent(calls)).toEqual(["/api/volumes/v2?merge=1&tombstone=1"]);
    expect(writeErrorText()).toBeNull();
    expect(within(structureTree()).queryByText("卷二 · 未名")).toBeNull();
    expect(session().planWork.volumes.map((volume) => volume.id)).toEqual(["v1"]);
    expect(bookOrder(session().planWork)).toEqual(before);
    const v1 = treeGroups()["卷一 · 青绫"];
    expect(v1.slice(-2)).toEqual(["7 旧档重启", "8 认纸"]);
    expect(v1).toHaveLength(8);
  });

  it("按了取消，一个 DELETE 都没发出去，卷二还在", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite();

    fireEvent.click(deleteButton("卷二 · 未名"));
    await settled();

    expect(asked()).toHaveBeenCalledTimes(1);
    expect(deletionsSent(calls)).toEqual([]);
    expect(deleteButton("卷二 · 未名")).toBeInTheDocument();
    expect(session().planWork.chapters.filter((chapter) => chapter.volumeId === "v2").map((one) => one.id)).toEqual([
      "c7",
      "c8",
    ]);
  });

  it("删第一卷：章接到后一卷开头，号照旧从 1 数起", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();
    const before = bookOrder(session().planWork);

    fireEvent.click(deleteButton("卷一 · 青绫"));
    await settled();

    expect(promptSaid()).toContain("里面的 6 章会并进「卷二 · 未名」（章的序号不变）。");
    expect(deletionsSent(calls)).toEqual(["/api/volumes/v1?merge=1&tombstone=1"]);
    expect(bookOrder(session().planWork)).toEqual(before);
    const v2 = treeGroups()["卷二 · 未名"];
    expect(v2[0]).toBe("1 入司");
    expect(v2.slice(-2)).toEqual(["7 旧档重启", "8 认纸"]);
  });

  it("书里只剩这一卷：章进「未分卷」、排在未分卷原有那几章前面", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const oneVolume: Work = {
      ...work,
      volumes: work.volumes.filter((volume) => volume.id === "v1"),
      chapters: work.chapters.map((chapter) =>
        chapter.volumeId === "v2" ? { ...chapter, volumeId: null, position: chapter.position } : chapter,
      ),
    };
    openWrite(oneVolume);
    const before = bookOrder(session().planWork);
    expect(treeGroups()["未分卷"]).toEqual(["7 旧档重启", "8 认纸"]);

    fireEvent.click(deleteButton("卷一 · 青绫"));
    await settled();

    expect(promptSaid()).toContain("里面的 6 章会并进未分卷（章的序号不变）。");
    expect(bookOrder(session().planWork)).toEqual(before);
    const loose = treeGroups()["未分卷"];
    expect(loose[0]).toBe("1 入司");
    expect(loose.slice(-2)).toEqual(["7 旧档重启", "8 认纸"]);
    expect(session().planWork.volumes).toEqual([]);
  });

  it("空卷：框里说这一卷里没有章", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite({ ...work, volumes: [...work.volumes, { id: "v3", position: 2, title: "卷三 · 空", outline: "" }] });

    fireEvent.click(deleteButton("卷三 · 空"));

    expect(promptSaid()).toBe(["删除「卷三 · 空」？", "", "这一卷里没有章。", "这一卷的卷纲会一起删掉。"].join("\n"));
  });

  it("服务端没删成：卷和那两章都回原位，横条说了", async () => {
    stubServer({ deleteFails: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();

    fireEvent.click(deleteButton("卷二 · 未名"));
    await settled();

    expect(writeErrorText()).toContain("卷二 · 未名");
    expect(deleteButton("卷二 · 未名")).toBeInTheDocument();
    expect(session().planWork.volumes.map((volume) => volume.id)).toEqual(["v1", "v2"]);
    expect(
      session()
        .planWork.chapters.filter((chapter) => chapter.volumeId === "v2")
        .map((chapter) => [chapter.id, chapter.position]),
    ).toEqual([
      ["c7", 0],
      ["c8", 1],
    ]);
    expect(treeGroups()["卷二 · 未名"]).toEqual(["7 旧档重启", "8 认纸"]);
  });
});
