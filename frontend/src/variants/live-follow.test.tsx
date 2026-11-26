import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 胶囊换条时，协作历史跟着滚到那张卡（作者 2026-10-11）：
 *
 * 「livemode胶囊上点击采纳，跳转到下一条的时候，下方协作历史也应该移动到下一条所在的位置。同一个卡片存在多版的时候，在胶囊上切换版本时，
 * 下方协作历史也应该移动到切换条所在的位置。」
 *
 * 走的是主界面点一处 diff 回侧栏那同一条路（`revealProposedItem`：找卡、滚过去、闪一下）。jsdom 不排版，「卡进了视野」量不出来（那一句在
 * e2e `live-follow.spec.ts` 里真量），这里问的是**定位的是哪一张卡**：`revealProposedItem` 每定位一次就在那张卡上闪一次（Web Animations，
 * jsdom 没有，桩一个按卡记下来）。变异「拿掉跟着滚那一句」（会话不记 `liveFollow`、或协作格那一层不照它定位）时，前两组红。
 *
 * 哪几路算、哪几路不算是 CONTROL 定的（单子第 3 条）：胶囊 ✓ ✕ / 卡上「应用」「放弃」之后跳下一条、切「第 N 版」、‹ › / 拖动条 / live 面板点
 * 一行~~、生成完跳回第一条~~都跟；作者在协作历史里点卡进来、~~生成中自动轮播~~生成中新到的第一条亮起来不跟。~~生成完跳回第一条~~、~~生成中
 * 自动轮播~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」这两下没了：生成中后到的只排队、生成完不跳。
 */

const flashed: string[] = [];

beforeEach(() => {
  flashed.length = 0;
  // 闪一下（`flashRing`）走 `element.animate`，按卡记：`data-proposed-item-id` 就是 `revealProposedItem` 认卡的那个记号。
  Object.defineProperty(Element.prototype, "animate", {
    value: function (this: Element) {
      const itemId = this.getAttribute("data-proposed-item-id");
      if (itemId !== null) flashed.push(itemId);
    },
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

/** 第 3 章里的一处改写（同 `live-deck.test.tsx` 那一份夹具）。 */
function rewrite(id: string, setId: string, position: number, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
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

/** 两轮共三条待处理：第 1 轮 `a`、`b`，第 2 轮 `c`。 */
function threeInTwoRounds(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", "s2", 0, "南市方向有火光", "南边坊里有火光"),
  ];
}

/** `a` 和照着它重新抽出来的 `a2`（第 2 轮，同一处的第 2 版），另有 `c`（第 3 轮）。 */
function twoVersions(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    { ...rewrite("a2", "s2", 0, "被潮气浸透一角", "被雨水泡透了一角"), derivedFromItemId: "a" },
    rewrite("c", "s3", 0, "南市方向有火光", "南边坊里有火光"),
  ];
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
  { id: "s3", threadId: "chapter:c3", roundId: "r3", createdAt: "2026-09-06T00:00:00Z", status: "pending" },
];

/** 后端那一侧的桩：清单、对话、历史点、改状态（同 `live-deck.test.tsx`，状态真记下来）。 */
function stub(items: ChangeItemView[]) {
  let revision = 0;
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}/`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as ChangeItemView["application"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS.filter((set) => items.some((entry) => entry.setId === set.id)));
      return json({ revision: backend.bump() });
    }),
  );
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

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const panel = () => screen.getByRole("region", { name: "提议列表" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const pendingHeads = () => getCardJumps(sidebar(), "第3章 青绫纸");
const card = (itemId: string) => sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"]`);

/** 放一帧过去：定位那一步下一帧还要再校一次（`CollabDock` 的 `locateItem`），那一次要算在它自己那一下里。 */
async function nextFrame() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

/**
 * 等清单读回来、卡都画出来、面板报给会话，再从 live 面板「进入」，停在第 1 处、✓ 按得下去。`pending` 是面板上「待处理 N 条」（同一处的
 * 两版各算一条），`places` 是进去之后的处数。
 */
async function enter(pending: number, places = pending) {
  await waitFor(() => expect(screen.getByText(`${pending} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${places}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
  await nextFrame();
}

/** 从这一刻起数：清掉之前那几次（进入那一下也定位过）。 */
function since(): string[] {
  flashed.length = 0;
  return flashed;
}

describe("胶囊换条，协作历史跟着滚到那张卡", () => {
  it("胶囊 ✓ 之后跳到下一条：协作历史里定位到的是下一条那张卡（不是刚应用的那一张）", async () => {
    stub(threeInTwoRounds());
    open();
    await enter(3);
    const seen = since();

    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    // 变异「拿掉跟着滚那一句」：一次都不定位，这里是空的。
    await waitFor(() => expect(seen).toContain("b"));
    expect(seen.filter((itemId) => itemId !== "b")).toEqual([]);
    expect(card("b")).not.toBeNull();
  });

  it("胶囊上切「第 1 版」：协作历史定位到第 1 版那张卡", async () => {
    stub(twoVersions());
    open();
    // 两版并成一处（作者眼里是同一处）：面板上待处理 3 条，进去之后两处。
    await enter(3, 2);
    // 「版本 ‹ 2/2 ›」（10-28 起左右翻，~~「版 1 2」一版一颗~~）。
    const versions = within(capsule()).getByRole("group", { name: "这一处的几个版本" });
    const seen = since();

    // 进来时画的是哪一版不在这里问：翻向此刻没在画的那一版，协作历史就该去那一版的卡。
    const other = within(versions)
      .getAllByRole("button")
      .find((button) => !(button as HTMLButtonElement).disabled);
    if (other === undefined) throw new Error("「版本」那一格里两颗都按不下去");
    const want = other.getAttribute("aria-label") === "看第 1 版" ? "a" : "a2";
    fireEvent.click(other);

    await waitFor(() => expect(seen).toContain(want));
    expect(seen.filter((itemId) => itemId !== want)).toEqual([]);
    expect(card(want)).not.toBeNull();
  });

  it("卡上「应用」、胶囊 ✕ 之后跳到下一条：同样跟过去", async () => {
    stub(threeInTwoRounds());
    open();
    await enter(3);

    let seen = since();
    const first = card("a");
    if (first === null) throw new Error("第 1 张卡没画出来");
    fireEvent.click(within(first).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(seen).toContain("b"));
    await nextFrame();
    expect(seen.filter((itemId) => itemId !== "b")).toEqual([]);

    seen = since();
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(position()).toBe("3/3"));
    await waitFor(() => expect(seen).toContain("c"));
    expect(seen.filter((itemId) => itemId !== "c")).toEqual([]);
  });

  it("‹ › 和 live 面板上点一行：跟到光标那一条", async () => {
    stub(threeInTwoRounds());
    open();
    await enter(3);

    let seen = since();
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    expect(position()).toBe("2/3");
    await waitFor(() => expect(seen).toContain("b"));
    await nextFrame();
    expect(seen.filter((itemId) => itemId !== "b")).toEqual([]);

    seen = since();
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(seen).toContain("a"));
    await nextFrame();

    seen = since();
    const row = panel().querySelector<HTMLElement>('[data-live-queue-row="c"]');
    if (row === null) throw new Error("队列里没有第 3 处那一行");
    fireEvent.click(row);
    await waitFor(() => expect(position()).toBe("3/3"));
    await waitFor(() => expect(seen).toContain("c"));
    expect(seen.filter((itemId) => itemId !== "c")).toEqual([]);
  });

  it("按到头没处可去：不定位", async () => {
    stub(threeInTwoRounds());
    open();
    await enter(3);
    const seen = since();

    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(position()).toBe("1/3");
    expect(seen).toEqual([]);
  });

  it("作者在协作历史里点卡进来：卡就在他眼前，不再定位、不闪", async () => {
    stub(threeInTwoRounds());
    open();
    await waitFor(() => expect(pendingHeads()).toHaveLength(3));
    await act(async () => undefined);
    const seen = since();

    fireEvent.click(pendingHeads()[1]);
    await waitFor(() => expect(position()).toBe("2/3"));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(seen).toEqual([]);
  });
});

/*
  会话那一层的几路：直接从会话那几个口子进去（同 `live-stream.test.tsx`），问 `liveFollow` 记没记、记的是哪一条。生成中新到的那一条亮起来
  那一下（~~生成中自动轮播~~，作者 10-15 拿掉了）从 DOM 上造太绕（要一轮真在流），在这里问。
*/
describe("会话：哪几路请协作历史跟过去（`liveFollow`）", () => {
  let current: Session | null = null;
  function Probe() {
    current = useSession();
    return null;
  }
  const session = () => {
    if (current === null) throw new Error("还没挂上");
    return current;
  };
  const mount = () => {
    current = null;
    render(
      <SessionProvider work={work} initialSurface="plan">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    enterLiveThread();
  };
  const rename = (id: string, chapterId: string, title: string): ChangeItemView => ({
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.rename",
    target: { chapterId },
    payload: { chapterId, title },
    rationale: "因为",
    base: { title: "旧名" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  });
  const targetOf = (one: ChangeItemView): LiveTarget => {
    const located = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
    if (isUnlocatable(located)) throw new Error(`夹具坏了：定位不住（${located.unlocatable}）`);
    return located;
  };
  const arrive = (one: ChangeItemView, rank: number) => {
    const target = targetOf(one);
    act(() => {
      session().noteProposalArrived(one.id);
      session().noteProposalLocated(one.id, target, null, rank, 1);
    });
  };
  const showing = () => session().liveTarget?.itemId ?? null;

  /*
    ~~「生成中自动轮播：光标跟着新到的跳，协作历史不跟（对话正贴着底往下长）；生成完跳回第一条：跟」~~——作者 2026-10-15：「live mode不自动跳转，
    只要用户不点击，永远停留在第一条。」没有轮播、生成完也不跳；剩下的只有光标空着时新到的第一条亮起来那一下，它照旧不跟。
  */
  it("生成中新到的第一条亮起来：协作历史不跟（对话正贴着底往下长）；后到的只排队、生成完不跳，都不记", () => {
    mount();
    arrive(rename("i1", "c1", "名册一"), 0);
    expect(showing()).toBe("i1");
    // 变异「新到的那一下（`fireReadyProposals` 里的 `proposed`）也走 `runLiveFollowing`」：光标从没有到 i1，这里有一次请求。
    expect(session().liveFollow).toBeNull();
    arrive(rename("i2", "c2", "名册二"), 1);
    expect(showing()).toBe("i1");
    expect(session().liveFollow).toBeNull();

    // 作者自己走到第二条（跟），这一轮再生成完：光标不动，也不再记一次。
    act(() => session().liveStep(1));
    const stepped = session().liveFollow;
    expect(stepped).toMatchObject({ itemId: "i2" });
    act(() => session().noteRoundEnd());
    // 变异「一轮结束跳回第一条待处理的、跟过去」（~~生成完跳回第一条：跟~~，作者 10-11 那一句）：这里是 i1、记的是另一次请求。
    expect(showing()).toBe("i2");
    expect(session().liveFollow).toBe(stepped);
  });

  it("拖动条（`liveJump`）、‹ ›（`liveStep`）：每换一条记一次，同一条走开再回来也再记一次", () => {
    mount();
    // ~~`noteRoundStart()`~~：一轮开始那一下 10-15 随轮播拿掉了。
    arrive(rename("i1", "c1", "名册一"), 0);
    arrive(rename("i2", "c2", "名册二"), 1);
    arrive(rename("i3", "c3", "名册三"), 2);
    act(() => session().noteRoundEnd());

    act(() => session().liveJump(2));
    const jumped = session().liveFollow;
    expect(jumped).toMatchObject({ itemId: "i3" });
    act(() => session().liveStep(-2));
    expect(session().liveFollow).toMatchObject({ itemId: "i1" });
    act(() => session().liveStep(2));
    expect(session().liveFollow).toMatchObject({ itemId: "i3" });
    // 同一条，另一次请求：协作格那一层认 `requestId` 变没变，不认 itemId。
    expect(session().liveFollow?.requestId).not.toBe(jumped?.requestId);
  });

  it("点卡进来（`toggleChangePreview`，作者在协作历史里点的）：不记", () => {
    mount();
    // ~~`noteRoundStart()`~~（10-15 拿掉了，同上一条）。
    const one = rename("i1", "c1", "名册一");
    const two = rename("i2", "c2", "名册二");
    arrive(one, 0);
    arrive(two, 1);
    act(() => session().noteRoundEnd());
    const before = session().liveFollow;

    act(() => session().toggleChangePreview(targetOf(two)));
    expect(showing()).toBe("i2");
    expect(session().liveFollow).toBe(before);
  });
});
