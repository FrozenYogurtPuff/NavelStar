import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { needsAuthorOf } from "../agent/needsAuthor";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { liveNextPending } from "../liveMode";
import { beatStructureNow } from "../manuscriptStructure";
import { SessionProvider, useSession, type Session } from "../session";
import { manuscriptOf, plannedBeatSplit } from "../structureSplit.testkit";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * AI 照作者的话采纳之前的提议（第 6 批收官 order-adopt-b6）：
 * 全部 69 类（含拆节拍 `beat.split`）均已由后端 `decide_proposals` 直接采纳，过渡等待桥（`session.noteAiDecision` / `/decisions/{call}` / `reportUntilHeard`）已删净。
 * 这里守留下的产品行为：
 * - **AI 后端采纳接书（`landAiAdoptions`）不拽光标**：预览开着停在第 2 处时，后端采纳完接书，live 光标原地不动（`liveNextPending` 不调），那一格换成已采纳；
 * - **对照：作者自己在卡上按「应用」**（同样走后端 `/change-items/adopt`）：光标自动跳到下一处（`liveNextPending` 被调）；
 * - **卡没画出来 / 预览没开时接书**：不拽开预览，节拍已落盘到会话里，且前端不另发 `/beats/.../split` 或 `/change-items/adopt`；
 * - **原文已变判定（`needsAuthorOf`）**：给替身简报用的 `needsAuthorOf` 照常识别。
 */

vi.mock("../liveMode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../liveMode")>();
  return { ...actual, liveNextPending: vi.fn(actual.liveNextPending) };
});

afterEach(restoreScrollProbe);

const THREAD = "chapter:c3";

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const b5 = (() => {
  const found = work.chapters.find((item) => item.id === "c3")?.beats.find((beat) => beat.id === "b5")?.range;
  if (found === undefined || found === null) throw new Error("fixture broken: 第 3 章没有安放好的 b5");
  return found;
})();
const SPLIT_OFFSET = b5.start + 10;
const B5_SPLIT_BEFORE = (() => {
  const found = beatStructureNow(manuscriptOf(work), "c3", ["b5"]);
  if (found === null) throw new Error("fixture broken: 现算不出 b5 的结构");
  return found;
})();
const B5_SPLIT_AFTER = plannedBeatSplit(B5_SPLIT_BEFORE, "b5", SPLIT_OFFSET, "b5b", "拆出后半");

function beatSplitItem(id: string, setId: string, over: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    ...rewrite(id, setId, "", ""),
    kind: "beat.split",
    target: { beatId: "b5" },
    payload: {
      beatId: "b5",
      newBeatId: "b5b",
      offset: SPLIT_OFFSET,
      newTitle: "拆出后半",
      preview: { before: B5_SPLIT_BEFORE, after: B5_SPLIT_AFTER },
    },
    base: B5_SPLIT_BEFORE,
    ...over,
  };
}

function five(): ChangeItemView[] {
  const anchors: [string, string][] = [
    ["雨落到第三更才停", "雨下到三更才歇"],
    ["被潮气浸透一角", "被雨气浸透了半边"],
    ["浆色也对不上", "浆色怎么也仿不出来"],
    ["南市方向有火光", "南边坊里有火光"],
    ["远处隐约的铜铃声", "远处隐隐的铜铃"],
  ];
  return anchors.map(([anchor, text], index) => {
    if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
    return index === 1 ? beatSplitItem("b", "s2") : rewrite("abcde"[index], `s${index + 1}`, anchor, text);
  });
}

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: THREAD,
    roundId: `r${index + 1}`,
    createdAt: `2026-10-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { method: string; url: string; body: Record<string, unknown> | null };

function stub(items: ChangeItemView[]) {
  const sets = setsOf(items);
  const calls: Call[] = [];
  const backend = textBackend(items, work);
  const applyBeatSplit = (target: ChangeItemView) => {
    const ch = backend.book.chapters.find((one) => one.id === "c3");
    if (ch !== undefined && !ch.beats.some((one) => one.id === "b5b")) {
      ch.beats = B5_SPLIT_AFTER.beats.map((row) => ({
        id: row.id,
        position: row.position,
        title: row.title,
        range: row.rangeStart !== null && row.rangeEnd !== null ? { start: row.rangeStart, end: row.rangeEnd } : null,
        color: row.color,
        tailFollowing: row.tailFollowing,
      }));
    }
    target.status = "adopted";
    target.application = {
      kind: "beatSplit",
      beatId: "b5",
      newBeatId: "b5b",
      offset: SPLIT_OFFSET,
      newTitle: "拆出后半",
      before: B5_SPLIT_BEFORE,
      after: B5_SPLIT_AFTER,
    } as ChangeItemView["application"];
    return backend.bump();
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (method === "POST" && url.endsWith("/change-items/adopt") && raw !== null) {
        const body = JSON.parse(raw) as { itemIds?: string[] };
        const id = body.itemIds?.[0];
        const target = items.find((entry) => entry.id === id);
        if (target?.kind === "beat.split") {
          const rev = applyBeatSplit(target);
          return json({
            revision: rev,
            historyVersionId: "h1",
            stoppedAt: null,
            results: [{ itemId: target.id, outcome: "adopted", code: null, why: null, item: target }],
          });
        }
      }
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
  return { calls, applyBeatSplit };
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => screen.queryByRole("group", { name: "审阅提议导航" })?.querySelector("[data-live-count]")?.textContent ?? null;
const tone = () => document.querySelector("[data-live-tone]")?.getAttribute("data-live-tone") ?? null;
const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));

function card(itemId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
}

async function listed(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
}

async function enter(n: number) {
  await listed(n);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

describe("AI 后端采纳（decide_proposals，全部 69 类收官）：会话接书不拽光标", () => {
  it("预览开着、光标停在拆节拍那一条上：后端采纳完经 landAiAdoptions 接书，光标原地不动、那一格换成已采纳；afterDecision 没走（模块探针）", async () => {
    const items = five();
    const { calls, applyBeatSplit } = stub(items);
    const session = open();
    await enter(5);
    await step("2/5");
    vi.mocked(liveNextPending).mockClear();
    applyBeatSplit(items[1]);
    act(() => session().landAiAdoptions(["b"]));
    await waitFor(() => expect(session().planWork.chapters.find((c) => c.id === "c3")?.beats.some((b) => b.id === "b5b")).toBe(true));
    await tick();
    expect(position()).toBe("2/5");
    expect(tone()).toBe("adopted");
    expect(vi.mocked(liveNextPending)).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/beats/b5/split"))).toBe(false);
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/change-items/adopt"))).toBe(false);
  });

  it("对照：同一处作者自己在卡上按「应用」（走后端 POST /change-items/adopt）——探针被调、光标跳到下一条（这只探针咬得住）", async () => {
    const items = five();
    const { calls } = stub(items);
    open();
    await enter(5);
    await step("2/5");
    vi.mocked(liveNextPending).mockClear();
    const found = card("b");
    if (found === null) throw new Error("对话里没有 b 那张卡");
    await waitFor(() => expect(within(found).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(found).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("3/5"));
    expect(vi.mocked(liveNextPending)).toHaveBeenCalled();
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/change-items/adopt"))).toBe(true);
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/beats/b5/split"))).toBe(false);
  });

  it("预览没开时 AI 后端采纳拆节拍：接书落地新节拍、不拽开预览，原文已变判定（needsAuthorOf）照常工作", async () => {
    const items = five();
    const { applyBeatSplit } = stub(items);
    const session = open();
    await listed(5);
    applyBeatSplit(items[1]);
    act(() => session().landAiAdoptions(["b"]));
    await waitFor(() => expect(session().planWork.chapters.find((c) => c.id === "c3")?.beats.some((b) => b.id === "b5b")).toBe(true));
    expect(position()).toBeNull();
    const rangeDrift: ChangeItemView = {
      ...rewrite("r", "s3", "", ""),
      kind: "beat.range",
      target: { beatId: "b5" },
      payload: { beatId: "b5", rangeStart: b5.start, rangeEnd: b5.end - 20 },
      base: { chapterId: "c3", rangeStart: b5.start - 10, rangeEnd: b5.end },
    };
    expect(needsAuthorOf(rangeDrift, workTextOf(work, {}), undefined)).toBe("已经变过 · 范围");
  });
});
