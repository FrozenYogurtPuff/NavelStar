import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberProposals } from "../agent/proposalEdits";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { planNodesAnchoredAtBeat } from "../model";
import { SessionProvider, useSession, type Session } from "../session";
import type { LockRef, PlanNode, TextRef, Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 章树里节拍那一行的删除按钮（作者 10-25：「侧边栏节拍hover上去显示删除按钮」，单子 order-fe-beat-delete-button）。
 *
 * - 样子、出现法照章那一行那颗 ×：平时 `opacity-0`，指到这一行（`group/beat`）或 Tab 停上去（`focus-visible`）才显。jsdom 不算悬停，这里断类名和
 *   章那一颗逐个对上；悬停时量出来的透明度、和字数 / 锁两两不相交在 `e2e/beat-delete.spec.ts` 里。
 * - 点了先问一句（`window.confirm`），那几句逐字比：有计划节点的对应正文端点落在这一拍上时多一句「N 条……」，没有就不说（不印 0）。
 * - 确认 → 删（`DELETE /beats/{id}?tombstone=1`，作者自己删也带墓碑，删完底下能「撤回删除」/ ⌘Z，单 31 第一步；~~作者自己删不带墓碑~~），树上没了、正文一字不动；取消 → 一笔都不发。
 * - 改名那一阵（显示 ✓）没有这一颗；锁着的那一拍照样能删。
 *
 * 挂的是真组合（`VariantA` + 会话），网络换成桩：删节拍那一笔真的经会话的写入链出去，判据落在那一笔请求和会话里的作品上。
 */

type Call = { method: string; url: string };

/** `holdSplit`：拆节拍那一趟后端采纳（`POST /change-items/adopt`）攥在桩手里不回——那一章在请求路上冻着（问「会话当场拒了」）。 */
function stub(options: { holdSplit?: boolean } = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (options.holdSplit === true && method === "POST" && url.endsWith("/change-items/adopt")) return new Promise<Response>(() => {});
      const deleted = /\/beats\/([^/?]+)/.exec(url);
      if (method === "DELETE" && deleted !== null) return json({ revision: 2, deleted: [decodeURIComponent(deleted[1])] });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json({ detail: "Not Found" }, 404);
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/change-sets")) return json([]);
      return json({ revision: 1 });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(book: Work = work): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const structure = () => screen.getAllByRole("complementary")[0];
const beatRow = (id: string) => structure().querySelector<HTMLElement>(`[data-beat-row="${id}"]`);
const deleteButton = (title: string) => within(structure()).queryByRole("button", { name: `删除节拍「${title}」` });
const c3Beats = (session: () => Session) => session().planWork.chapters.find((one) => one.id === "c3")?.beats.map((one) => one.id) ?? [];
const c3Text = (session: () => Session) => session().planWork.chapters.find((one) => one.id === "c3")?.text ?? "";
const deletes = (calls: readonly Call[]) => calls.filter((call) => call.method === "DELETE").map((call) => new URL(call.url, "http://x").pathname + new URL(call.url, "http://x").search);

describe("章树里节拍那一行的 ×（作者 10-25）", () => {
  it("平时看不见，指到这一行或 Tab 停上去才显；样子同章那一行那颗（同一个记号、同尺寸、同颜色、同悬停红）", () => {
    stub();
    open();
    const beat = deleteButton("雨停");
    expect(beat, "节拍那一行没有 ×").not.toBeNull();
    const chapter = within(structure()).getByRole("button", { name: "删除「第3章 青绫纸」" });
    const classes = (node: Element) => node.className.split(/\s+/);
    // 出现法：平时透明，这一行（`group/beat`）指到、或者键盘停上去才实。
    expect(classes(beat!)).toEqual(expect.arrayContaining(["opacity-0", "group-hover/beat:opacity-100", "focus-visible:opacity-100", "focus-visible:bg-white"]));
    expect(classes(beatRow("b4")!)).toContain("group/beat");
    // 样子：同章那一颗——尺寸、字号、颜色、悬停红，记号是同一个。
    for (const token of ["h-4", "w-4", "text-[13px]", "text-(color:--c-8d8277)", "hover:bg-white", "hover:text-(color:--c-a66060)"]) {
      expect(classes(chapter), `章那一颗没有 ${token}，这一条的对照失效`).toContain(token);
      expect(classes(beat!)).toContain(token);
    }
    expect(beat!.innerHTML).toBe(chapter.innerHTML);
    // 不是灰的、Tab 停得上去。
    expect(beat).toBeEnabled();
    expect(beat!.tabIndex).toBe(0);
  });

  it("点了先问：有计划节点的对应正文指着它（未拆的信）多一句「1 条……」；取消就一笔不发、那一拍还在", async () => {
    const calls = stub();
    const session = open();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(deleteButton("未拆的信")!);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toBe(
      ["删除节拍「未拆的信」？", "", "这一段正文不会删，只是不再分成这一拍。", "1 条计划安排的对应正文指着它，删掉以后会找不到这一拍。"].join("\n"),
    );
    // 放空一拍：写入链是异步出门的，同步数到的 0 只是还没来得及。
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(deletes(calls)).toEqual([]);
    expect(c3Beats(session)).toEqual(["b4", "b5", "b6"]);
    expect(beatRow("b5")).not.toBeNull();
  });

  it("没有对应正文指着它（雨停）：不说那一句（不印 0）；确认就删——DELETE /beats/b4 带墓碑（单 31 第一步），树上没了、正文一字不动", async () => {
    const calls = stub();
    const session = open();
    const text = c3Text(session);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(deleteButton("雨停")!);
    expect(confirm.mock.calls[0][0]).toBe(["删除节拍「雨停」？", "", "这一段正文不会删，只是不再分成这一拍。"].join("\n"));
    expect(c3Beats(session)).toEqual(["b5", "b6"]);
    expect(beatRow("b4")).toBeNull();
    await waitFor(() => expect(deletes(calls)).toEqual(["/api/beats/b4?tombstone=1"]));
    expect(c3Text(session)).toBe(text);
    expect(session().writeError).toBeNull();
  });

  it("改名那一阵（显示 ✓）这一行没有 ×，别的几行照旧有", () => {
    stub();
    open();
    fireEvent.click(beatRow("b4")!);
    expect(within(beatRow("b4")!).getByRole("button", { name: "确认节拍「雨停」名称" })).toBeInTheDocument();
    expect(deleteButton("雨停")).toBeNull();
    expect(deleteButton("未拆的信")).not.toBeNull();
    expect(deleteButton("南市火光")).not.toBeNull();
  });

  it("对应正文的终点落在这一拍（起点不在）也算；一个节点几处都落在这一拍只算一个——确认框里「2 条」", () => {
    stub();
    const ref = (id: string, from: string, to: string): TextRef => ({
      id,
      position: 0,
      from: { chapterId: "c3", beatId: from },
      to: { chapterId: "c3", beatId: to },
      timePointId: null,
    });
    const node = (id: string, textRefs: TextRef[]): PlanNode => ({ ...work.nodes[0], id, title: id, textRefs });
    // 南市火光（b6）：一个节点只有终点在它（起点在雨停），一个节点两处起点终点都在它。夹具里原来没有节点指着它。
    const book: Work = {
      ...work,
      nodes: [...work.nodes, node("n-end", [ref("r-end", "b4", "b6")]), node("n-both", [ref("r-both-1", "b6", "b6"), ref("r-both-2", "b6", "b6")])],
    };
    expect(planNodesAnchoredAtBeat(work, "b6")).toEqual([]);
    expect(planNodesAnchoredAtBeat(book, "b6").map((one) => one.id)).toEqual(["n-end", "n-both"]);
    open(book);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(deleteButton("南市火光")!);
    expect(confirm.mock.calls[0][0]).toBe(
      ["删除节拍「南市火光」？", "", "这一段正文不会删，只是不再分成这一拍。", "2 条计划安排的对应正文指着它，删掉以后会找不到这一拍。"].join("\n"),
    );
  });

  it("会话当场拒了（这一章正在拆节拍、冻着）：写入失败那条横条说「节拍「X」没有删：<为什么>」，一笔不发、那一拍还在、不给「重试保存」", async () => {
    const calls = stub({ holdSplit: true });
    const session = open();
    // 拆雨停那一趟后端采纳在路上：第 3 章冻着（order-adopt-b6 后拆节拍提议走 adoptRemote）。
    const splitItem: ChangeItemView = {
      id: "beat-split-1",
      versionRootId: "beat-split-1",
      versionNumber: 1,
      setId: "s1",
      position: 0,
      kind: "beat.split",
      target: { beatId: "b4" },
      payload: { beatId: "b4", newBeatId: "b4-tail", offset: 10, newTitle: "雨停（后）" },
      rationale: "r",
      base: {},
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    };
    rememberProposals("chapter:c3", [splitItem]);
    act(() => {
      void session().adoptRemote(session().openRemoteRun(), splitItem.id, { outcome: "ready" }, ["c3"], [splitItem.id]);
    });
    await waitFor(() => expect(session().frozenChapters.c3).toBe("正在拆这个节拍…"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(deleteButton("未拆的信")!);

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("节拍「未拆的信」没有删：这一章里正在拆节拍");
    expect(session().writeError).toBe("节拍「未拆的信」没有删：这一章里正在拆节拍");
    expect(within(banner).queryByRole("button", { name: "重试保存" })).toBeNull();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(deletes(calls)).toEqual([]);
    expect(c3Beats(session)).toContain("b5");
  });

  it("锁着的那一拍照样能删：× 不灰、问过就删（锁只管 AI）", async () => {
    const calls = stub();
    const lock: LockRef = { kind: "beat", id: "b6", versionKey: null };
    const session = open({ ...work, locks: [lock] });
    expect(beatRow("b6")!.querySelector('[data-lock-target="beat:b6"]')).toHaveAttribute("data-lock", "own");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(deleteButton("南市火光")).toBeEnabled();
    fireEvent.click(deleteButton("南市火光")!);
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(deletes(calls)).toEqual(["/api/beats/b6?tombstone=1"]));
    expect(c3Beats(session)).toEqual(["b4", "b5"]);
  });
});
