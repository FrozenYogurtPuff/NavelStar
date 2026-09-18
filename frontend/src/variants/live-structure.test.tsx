import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { beatStructureNow, chapterStructureNow } from "../manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
} from "../structureSplit.testkit";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * Live mode · L4：章那六类在**章树和大纲页上**画出来，期间那一片写不动。
 *
 * ## 从哪儿驱动
 *
 * 作者点侧栏一条提议 → `ChangePreview.toggle(target)` → `session.toggleChangePreview`。
 * 这里从 `session` 那一头进去，**中间那一段谁都没有替身**：落点是真的
 * `liveTargetOf`（L2）、算影子是真的 `liveShadow.ts`、屏幕是真的 `VariantA`。
 * 「面板把哪一份递上来」由 `ChangeListPanel.test.tsx` 自己钉（它断的是递上去那一份
 * 套回整章就是改完的样子），两头合起来才是一条完整的路。
 *
 * `workTextOf` 是屏幕上那一份——**不是另抄一份夹具**：抄的那一份和屏幕上这一份迟早
 * 不一样，那时测试是绿的、屏幕上是错的。
 */

afterEach(restoreScrollProbe);

/** 会话的把手：真组件树里的那一个，不是替身。 */
let current: Session | null = null;

function Probe() {
  current = useSession();
  return null;
}

function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

function open(initialSurface: "write" | "plan" = "write") {
  current = null;
  render(
    <SessionProvider work={work} initialSurface={initialSurface}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

/** 写入排在队列里发，断言之前把队列跑完。同 `volume-entry.test.tsx`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 一条提议 → L2 的落点，走屏幕上那一份 `WorkText`。 */
function targetOf(one: ChangeItemView): LiveTarget {
  const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  return target;
}

/** 点侧栏那一条：把 L2 那份落点交给会话，和面板做的是同一件事。 */
function pick(one: ChangeItemView) {
  const target = targetOf(one);
  act(() => session().toggleChangePreview(target));
}

const structure = () => screen.getAllByRole("complementary")[0];

/**
 * 章那一行，**按章 id 找**。
 *
 * 不按章名找：改名那一档屏幕上的名字被逐字 diff 拆成了好几个 span，按名字找会落到
 * 别的东西上（卷名「卷一 · 青绫」也含着「青绫」）。树上每一章那一块本来就挂着
 * `data-tree-row`，认它。
 */
function chapterRow(id: string): HTMLElement {
  const holder = structure().querySelector<HTMLElement>(`[data-tree-row="${id}"]`);
  if (holder === null) throw new Error(`章 ${id} 那一块不在树上`);
  const row = holder.querySelector<HTMLElement>(":scope > div");
  if (row === null) throw new Error(`章 ${id} 那一行不在树上`);
  return row;
}

/** 树上**真实**那几行，按屏幕上的顺序。绿影没有 `data-tree-row`，不算在内。 */
function treeRows(): string[] {
  return Array.from(structure().querySelectorAll<HTMLElement>("[data-tree-row]"))
    .map((one) => one.dataset.treeRow)
    .filter((one): one is string => one !== undefined && one.startsWith("c"));
}

const ghosts = (root: HTMLElement = structure()) =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-live-ghost]")).map(
    (one) => one.dataset.liveGhost,
  );

/* ==========================================================================
 * 各类提议
 * ========================================================================== */

const renameItem = item({
  id: "r1",
  kind: "chapter.rename",
  target: { chapterId: "c3" },
  payload: { chapterId: "c3", title: "青绫" },
  base: { title: "青绫纸" },
});

const addItem = item({
  id: "a1",
  kind: "chapter.add",
  target: { volumeId: "v2", afterId: "c7" },
  payload: {
    chapterId: "c9",
    volumeId: "v2",
    afterId: "c7",
    title: "过渡",
    text: "夜里没有人说话。",
    outline: "把南市那条线收一收。",
  },
});

const removeItem = item({
  id: "d1",
  kind: "chapter.remove",
  target: { chapterId: "c4" },
  payload: { chapterId: "c4" },
  base: { title: "南市", volumeId: "v1" },
});

const moveItem = item({
  id: "m1",
  kind: "chapter.move",
  target: { chapterId: "c3" },
  payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
  base: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
});

/**
 * 拆 / 合那两类的前后结构**现算**（判定层要求 `base` 和书里现在那一份一模一样，
 * 差一格就是 `drifted`、连采纳都不给）。
 */
function splitChapterItem(): ChangeItemView {
  const before = chapterStructureOf(work, "c3");
  const after = plannedChapterSplit(before, 28, "c3b", "后半");
  return item({
    id: "s1",
    kind: "chapter.split",
    target: { chapterId: "c3" },
    payload: {
      chapterId: "c3",
      newChapterId: "c3b",
      offset: 28,
      newTitle: "后半",
      preview: { before, after },
    },
    base: before,
  });
}

function mergeChapterItem(): ChangeItemView {
  const before = chapterStructureNow(manuscriptOf(work), ["c4", "c5"]);
  if (before === null) throw new Error("夹具坏了：现算不出 c4、c5 的结构");
  const after = plannedChapterMerge(before, ["c4", "c5"], "c4");
  return item({
    id: "mg1",
    kind: "chapter.merge",
    target: { chapterIds: ["c4", "c5"] },
    payload: { chapterIds: ["c4", "c5"], keepChapterId: "c4", preview: { before, after } },
    base: before,
  });
}

/* ==========================================================================
 * 章树上画出来
 * ========================================================================== */

describe("章树上的影子", () => {
  it("改名：那一行上逐字 diff，真实的章名一个字没改", async () => {
    open();
    pick(renameItem);
    await settleWrites();

    const row = chapterRow("c3");
    expect(row.dataset.liveMark).toBe("changed");
    // 「纸」画成删除、别的字原样——`diff.ts` 那套红绿。
    expect(within(row).getByText("纸").className).toContain("line-through");
    // 真实那一份没动：作品树上这一章还叫「青绫纸」。
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.title).toBe("青绫纸");
  });

  it("新添：落点后面一行绿影，真实的章数一章没多", async () => {
    open();
    const before = session().planWork.chapters.length;
    pick(addItem);
    await settleWrites();

    expect(ghosts()).toEqual(["过渡"]);
    expect(session().planWork.chapters).toHaveLength(before);
  });

  it("删除：原行红影，那一行还在树上", async () => {
    open();
    pick(removeItem);
    await settleWrites();

    const row = chapterRow("c4");
    expect(row.dataset.liveMark).toBe("removed");
    expect(within(row).getByText("要删掉")).toBeInTheDocument();
    expect(session().planWork.chapters.some((one) => one.id === "c4")).toBe(true);
  });

  it("挪动：原位置红影 + 新位置绿影，真实顺序一格没动", async () => {
    open();
    const order = session().planWork.chapters.map((one) => one.id);
    pick(moveItem);
    await settleWrites();

    const was = chapterRow("c3");
    expect(was.dataset.liveMark).toBe("removed");
    /*
      一次挪动要读成一次挪动。真浏览器里看过一版把它说成「要删掉」+「提议新增」——
      作者读到的是「删一章再建一章」，而提议里那一章一直是同一条记录。
    */
    expect(within(was).getByText("挪走")).toBeInTheDocument();
    expect(ghosts()).toEqual(["青绫纸"]);
    expect(screen.getByText("挪到这里")).toBeInTheDocument();
    /*
      真实顺序一格没动，**两头都要看**：
      - `planWork` 上那一串 id（作品这一侧）；
      - 树上真实那几行的顺序（屏幕这一侧）。只看前一半的话，把候选当成一行真的塞进
        渲染那一串里，作品没变、屏幕上却多出一行，而断言全绿。绿影不算真行：它挂的是
        `data-live-ghost`，没有 `data-tree-row`。
    */
    expect(session().planWork.chapters.map((one) => one.id)).toEqual(order);
    expect(treeRows()).toEqual(order);
  });

  it("拆：被拆的那一行标出来，切出来的新行在它后面画绿影", async () => {
    open();
    const before = session().planWork.chapters.length;
    pick(splitChapterItem());
    await settleWrites();

    expect(chapterRow("c3").dataset.liveMark).toBe("focus");
    expect(ghosts()).toEqual(["后半"]);
    // 真的没拆：章数没变。
    expect(session().planWork.chapters).toHaveLength(before);
  });

  it("合：被并掉的那一行红影并说去了哪儿，留下的那一行标出来", async () => {
    open();
    pick(mergeChapterItem());
    await settleWrites();

    expect(chapterRow("c4").dataset.liveMark).toBe("focus");
    const gone = chapterRow("c5");
    expect(gone.dataset.liveMark).toBe("removed");
    expect(within(gone).getByText(/并进/)).toBeInTheDocument();
    expect(ghosts()).toEqual([]);
    // 两章都还在。
    expect(session().planWork.chapters.some((one) => one.id === "c5")).toBe(true);
  });

  it("挪动那一行绿影落在卷二里，不落在卷一", async () => {
    open();
    pick(moveItem);
    await settleWrites();

    const ghost = structure().querySelector<HTMLElement>("[data-live-ghost]");
    if (ghost === null) throw new Error("绿影没画出来");
    // 绿影紧跟在 c7「旧档重启」那一行后面：`afterId` 说的就是它。
    const before = ghost.previousElementSibling?.textContent ?? "";
    expect(before).toContain("旧档重启");
  });
});

/* ==========================================================================
 * 节拍那六类（章树里那一截）
 * ========================================================================== */

describe("节拍行上的影子", () => {
  /** 节拍行只在当前那一章底下画，所以先站到 c3 上。 */
  function openAtC3() {
    open();
    act(() => session().setChapterId("c3"));
  }

  /** 一拍那一行。同 `chapterRow`：按 id 找，不按名字。 */
  function beatRow(id: string): HTMLElement {
    const row = structure().querySelector<HTMLElement>(`[data-live-mark][data-beat-row="${id}"]`);
    if (row === null) throw new Error(`节拍 ${id} 那一行上没有记号`);
    return row;
  }

  const beatsOf = (chapterId: string) =>
    session().planWork.chapters.find((one) => one.id === chapterId)?.beats ?? [];

  it("新添：落点后面一行绿影，真实的拍数没多", () => {
    openAtC3();
    const before = beatsOf("c3").length;
    pick(
      item({
        id: "ba1",
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: {
          beatId: "b9",
          chapterId: "c3",
          afterId: "b5",
          title: "火光",
          rangeStart: 96,
          rangeEnd: 220,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
    );

    expect(ghosts()).toEqual(["火光"]);
    expect(beatsOf("c3")).toHaveLength(before);
  });

  it("删除：原行红影，那一拍还在", () => {
    openAtC3();
    pick(
      item({
        id: "br1",
        kind: "beat.remove",
        target: { beatId: "b5" },
        payload: { beatId: "b5" },
        base: { chapterId: "c3", title: "未拆的信" },
      }),
    );

    expect(beatRow("b5").dataset.liveMark).toBe("removed");
    expect(beatsOf("c3").some((one) => one.id === "b5")).toBe(true);
  });

  it("挪动：原位置红影 + 新位置绿影，真实顺序一格没动", () => {
    openAtC3();
    const order = beatsOf("c3").map((one) => one.id);
    pick(
      item({
        id: "bm1",
        kind: "beat.move",
        target: { beatId: "b4" },
        payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
        base: { chapterId: "c3", siblings: order },
      }),
    );

    expect(beatRow("b4").dataset.liveMark).toBe("removed");
    expect(ghosts()).toEqual(["雨停"]);
    expect(beatsOf("c3").map((one) => one.id)).toEqual(order);
  });

  it("改范围：那一行上逐字 diff，真实范围没动", () => {
    openAtC3();
    const was = beatsOf("c3").find((one) => one.id === "b5")?.range;
    pick(
      item({
        id: "brg1",
        kind: "beat.range",
        target: { beatId: "b5" },
        payload: { beatId: "b5", rangeStart: 96, rangeEnd: 220 },
        base: { chapterId: "c3", rangeStart: 28, rangeEnd: 96 },
      }),
    );

    expect(beatRow("b5").dataset.liveMark).toBe("changed");
    expect(beatsOf("c3").find((one) => one.id === "b5")?.range).toEqual(was);
  });

  it("拆：被拆的那一拍标出来，切出来的新拍在它后面画绿影", () => {
    openAtC3();
    const before = beatStructureNow(manuscriptOf(work), "c3", ["b4"]);
    if (before === null) throw new Error("夹具坏了：现算不出 c3 的节拍结构");
    const after = plannedBeatSplit(before, "b4", 12, "b4b", "后半拍");
    const count = beatsOf("c3").length;
    pick(
      item({
        id: "bs1",
        kind: "beat.split",
        target: { beatId: "b4" },
        payload: {
          beatId: "b4",
          newBeatId: "b4b",
          offset: 12,
          newTitle: "后半拍",
          preview: { before, after },
        },
        base: before,
      }),
    );

    expect(beatRow("b4").dataset.liveMark).toBe("focus");
    expect(ghosts()).toEqual(["后半拍"]);
    expect(beatsOf("c3")).toHaveLength(count);
  });

  it("合：被并掉的那一拍红影，留下的那一拍标出来", () => {
    openAtC3();
    const before = beatStructureNow(manuscriptOf(work), "c3", ["b4", "b5"]);
    if (before === null) throw new Error("夹具坏了：现算不出 c3 的节拍结构");
    const after = plannedBeatMerge(before, ["b4", "b5"], "b4");
    pick(
      item({
        id: "bmg1",
        kind: "beat.merge",
        target: { beatIds: ["b4", "b5"] },
        payload: { beatIds: ["b4", "b5"], keepBeatId: "b4", preview: { before, after } },
        base: before,
      }),
    );

    expect(beatRow("b4").dataset.liveMark).toBe("focus");
    expect(beatRow("b5").dataset.liveMark).toBe("removed");
    expect(ghosts()).toEqual([]);
    expect(beatsOf("c3").some((one) => one.id === "b5")).toBe(true);
  });

  it("熄掉之后 live 自己选的那一拍跟着收回去——不然当场弹出节拍模式盖住屏幕", () => {
    openAtC3();
    const one = item({
      id: "br3",
      kind: "beat.remove",
      target: { beatId: "b5" },
      payload: { beatId: "b5" },
      base: { chapterId: "c3", title: "未拆的信" },
    });
    pick(one);
    expect(session().beatId).toBe("b5");

    // 再点一下就是熄掉。
    pick(one);
    expect(session().liveLocked).toBe(false);
    expect(session().beatId).toBeNull();
    // 节拍模式没有趁机弹出来（它是 `selectedBeat !== null` 才开的那一套）。
    expect(structure().innerHTML).not.toContain("opacity-35");
  });

  it("作者自己选的那一拍不归 live 收", () => {
    openAtC3();
    act(() => session().setBeatId("b4"));
    const one = item({
      id: "br4",
      kind: "chapter.rename",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", title: "青绫" },
      base: { title: "青绫纸" },
    });
    // 改章名那一类的落点不指名节拍（`beatId` 为 null），所以 live 没选过任何一拍。
    pick(one);
    pick(one);
    expect(session().beatId).toBe("b4");
  });

  it("选中那一拍之后正文那一半也让位：不摆可拖的把手、不摆「正在调整节拍」", () => {
    openAtC3();
    pick(
      item({
        id: "brg2",
        kind: "beat.range",
        target: { beatId: "b5" },
        payload: { beatId: "b5", rangeStart: 96, rangeEnd: 220 },
        base: { chapterId: "c3", rangeStart: 28, rangeEnd: 96 },
      }),
    );

    // 那一拍是选中的（落点选的），但正文那一半的节拍模式没有跟着开——作者此刻看的是
    // 一份还没采纳的提议，拖了也写不出去，摆一屏可拖的把手只是个能动却没用的东西。
    expect(session().beatId).toBe("b5");
    expect(screen.queryByText(/正在调整节拍/)).toBeNull();
  });

  it("选中那一拍之后节拍模式让位，树没被淡掉——不然影子等于没画", () => {
    openAtC3();
    pick(
      item({
        id: "br2",
        kind: "beat.remove",
        target: { beatId: "b5" },
        payload: { beatId: "b5" },
        base: { chapterId: "c3", title: "未拆的信" },
      }),
    );

    // 落点把那一拍选中了（`LivePlace.beatId`）……
    expect(session().beatId).toBe("b5");
    // ……但树上那一片没有被 `pointer-events-none opacity-35` 盖住。
    expect(structure().innerHTML).not.toContain("opacity-35");
  });
});

/* ==========================================================================
 * 大纲页那一份
 * ========================================================================== */

describe("大纲页", () => {
  /**
   * 章那几类**自动跳的只有创作页那一处**（prd「范围细则」），所以点开之后作者人在
   * 创作页；大纲页是「第二个落点」，意思是他自己走回去时，那几行画的是同一份影子。
   * 这两条就是这么走的：先点开，再走过去。
   */
  function goToOutline() {
    act(() => {
      session().setSurface("plan");
      session().setPlanPane("volumes");
    });
  }

  it("删除：章行上画同一份红影", async () => {
    open();
    pick(removeItem);
    await settleWrites();
    goToOutline();

    const row = document.querySelector<HTMLElement>('[data-outline-row="c4"] [data-live-mark]');
    expect(row?.dataset.liveMark).toBe("removed");
  });

  it("新添：章行之间画同一行绿影", async () => {
    open();
    pick(addItem);
    await settleWrites();
    goToOutline();

    // 整页找一遍：这一页上只该有大纲那一份（创作页那棵树这会儿没挂着）。
    expect(ghosts(document.body)).toEqual(["过渡"]);
  });

  it("大纲页不是第二个跳转落点：点开章那几类，人被带到创作页", async () => {
    open("plan");
    act(() => session().setPlanPane("volumes"));
    pick(addItem);
    await settleWrites();

    expect(session().surface).toBe("write");
  });
});

/* ==========================================================================
 * 落点
 * ========================================================================== */

describe("跳到哪", () => {
  it("改名：切到创作页、切到那一章", async () => {
    open("plan");
    pick(renameItem);
    await settleWrites();

    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c3");
  });

  it("新添一章：不动作者当前停的那一章（那一章还不存在）", async () => {
    open();
    act(() => session().setChapterId("c2"));
    pick(addItem);
    await settleWrites();

    expect(session().chapterId).toBe("c2");
  });
});

/* ==========================================================================
 * 定位不住
 * ========================================================================== */

describe("定位不住", () => {
  it("不跳、不画，理由摆在卡上", async () => {
    open();
    act(() => session().setChapterId("c2"));
    const gone = item({
      id: "g1",
      kind: "chapter.rename",
      target: { chapterId: "没有这一章" },
      payload: { chapterId: "没有这一章", title: "夜巡" },
      base: { title: "入司" },
    });
    const verdict = liveTargetOf(gone, workTextOf(session().planWork, session().drafts));
    if (!isUnlocatable(verdict)) throw new Error("这一条该定位不住");
    // L2 给的是这一句，卡上摆的也是这一句（`ChangeListPanel` 的 `offScreenWhy`）。
    expect(verdict.unlocatable).toBe("这一条要改的东西已经不在书里了");

    // 定位不住的条目主界面上没有落点可跳：会话那一头连队列都不排（`liveMode` 的
    // `picked` 收到 `target: null` 只记一笔），屏幕上一个影子都没有。
    expect(ghosts()).toEqual([]);
    expect(session().chapterId).toBe("c2");
    expect(session().liveLocked).toBe(false);
  });
});

/* ==========================================================================
 * 锁：画着影子的时候这一片一笔都写不出去
 * ========================================================================== */

describe("锁", () => {
  /** 这一轮往外发过的写请求。一笔都不该有。 */
  function writes() {
    return vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => ({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
      }))
      .filter((one) => one.method !== "GET");
  }

  it("画着影子时锁上了", async () => {
    open();
    expect(session().liveLocked).toBe(false);
    pick(renameItem);
    await settleWrites();
    expect(session().liveLocked).toBe(true);
  });

  it("新建章：按下去一笔没写出去，章数没变", async () => {
    open();
    pick(renameItem);
    await settleWrites();
    const before = session().planWork.chapters.length;
    vi.mocked(globalThis.fetch).mockClear();

    const field = within(structure()).getByRole("textbox", {
      name: "在「卷一 · 青绫」末尾添加章",
    });
    fireEvent.change(field, { target: { value: "偷偷加一章" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(session().planWork.chapters).toHaveLength(before);
  });

  it("新建卷：按下去连窗都不开，一笔没写出去", async () => {
    open();
    pick(renameItem);
    await settleWrites();
    const before = session().planWork.volumes.length;
    vi.mocked(globalThis.fetch).mockClear();

    fireEvent.click(within(structure()).getByRole("button", { name: "+ 新增卷" }));
    await settleWrites();

    expect(screen.queryByRole("dialog", { name: "新增卷" })).toBeNull();
    expect(writes()).toEqual([]);
    expect(session().planWork.volumes).toHaveLength(before);
  });

  it("删章：按下去一笔没写出去，那一章还在", async () => {
    open();
    pick(renameItem);
    await settleWrites();
    vi.mocked(globalThis.fetch).mockClear();

    const row = chapterRow("c4");
    fireEvent.click(within(row).getByRole("button", { name: /删除/ }));
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(session().planWork.chapters.some((one) => one.id === "c4")).toBe(true);
  });

  it("加节拍：按下去一笔没写出去", async () => {
    open();
    act(() => session().setChapterId("c3"));
    pick(renameItem);
    await settleWrites();
    const before = session().planWork.chapters.find((one) => one.id === "c3")?.beats.length;
    vi.mocked(globalThis.fetch).mockClear();

    const field = within(structure()).getByRole("textbox", { name: "添加节奏" });
    fireEvent.change(field, { target: { value: "偷偷加一拍" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.beats).toHaveLength(
      before ?? -1,
    );
  });

  it("改节拍名：敲完回车一笔没写出去，名字没变", async () => {
    open();
    act(() => session().setChapterId("c3"));
    pick(renameItem);
    await settleWrites();
    vi.mocked(globalThis.fetch).mockClear();

    fireEvent.click(within(structure()).getByText("雨停"));
    const field = within(structure()).getByRole("textbox", { name: /节拍「雨停」名称/ });
    fireEvent.change(field, { target: { value: "改掉了" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.find((one) => one.id === "b4")?.title,
    ).toBe("雨停");
  });

  it("改节拍颜色：按下去一笔没写出去，颜色没变", async () => {
    open();
    act(() => session().setChapterId("c3"));
    pick(renameItem);
    await settleWrites();
    const before = session()
      .planWork.chapters.find((one) => one.id === "c3")
      ?.beats.find((one) => one.id === "b4")?.color;
    vi.mocked(globalThis.fetch).mockClear();

    fireEvent.click(within(structure()).getByRole("button", { name: "更改节拍「雨停」颜色" }));
    fireEvent.click(within(structure()).getByRole("button", { name: "使用颜色 #3cb371" }));
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.find((one) => one.id === "b4")?.color,
    ).toBe(before);
  });

  it("退出之后这几处又写得动了——锁是跟着影子走的，不是关掉就关掉", async () => {
    open();
    pick(renameItem);
    await settleWrites();
    act(() => session().liveExit());
    await settleWrites();
    expect(session().liveLocked).toBe(false);

    const before = session().planWork.chapters.length;
    const field = within(structure()).getByRole("textbox", {
      name: "在「卷一 · 青绫」末尾添加章",
    });
    fireEvent.change(field, { target: { value: "退出之后加的" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();

    expect(session().planWork.chapters).toHaveLength(before + 1);
  });
});
