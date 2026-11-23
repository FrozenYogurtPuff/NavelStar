import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { assess } from "../changeList";
import { beatStructureNow, chapterStructureNow } from "../manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
} from "../structureSplit.testkit";
import type { Tensed } from "../types";
import { PickerHost, usePicker } from "./PickerHost";
import { restoreScrollProbe } from "./scrollProbe";
import { outlineLocked } from "../outline/OutlineWorkbench";
import { VariantA } from "./VariantA";
import { typingLockNote, workTextOf } from "./VariantAWrite";
import { OUTLINE_LOCK_NOTE } from "./VolumesWorkbench";
import { railButton } from "./railTestKit";
import { openConversationTab } from "./conversationTab.testkit";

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

function open(initialSurface: "write" | "plan" | "world" = "write") {
  current = null;
  render(
    <SessionProvider work={work} initialSurface={initialSurface}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  // 右组新开一个对话标签：live 只跟看得见的对话标签（作者 11-16「回到主页就收掉」，`conversationTab.testkit.ts`）。
  openConversationTab();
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
    versionRootId: "i1",
    versionNumber: 1,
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

/** 预览那一格外面管行数的那一层（`line-clamp-*` / `truncate`）。中间隔着 `LiveHit` 那一层壳，不按父节点认。 */
const clampOf = (preview: Element | null) =>
  preview?.parentElement?.closest('[class*="line-clamp-"], .truncate') ?? null;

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

  /**
   * 改章纲（整格 value）：章那一行底下那一行章纲预览画那一整段的 diff（CONTROL 10-05：预览行要画，同资料那一行的「何时参考」）。
   * 改法是最常见的那种——末尾另起一行写一句：预览只露一行，从头摆的话看得见的只有上一行行末一枚「↵」，所以窗口从加上的那句起，
   * 前面收成「…」。
   */
  it("改章纲：那一行的章纲预览画 diff，看得见的是加上的那句", async () => {
    open();
    pick(
      item({
        id: "co1",
        kind: "chapter.outline",
        target: { chapter_id: "c1" },
        payload: { outline: "沈砚入巡夜司，第一次摸到青绫纸。\n夜试那晚，名册上少了一行。" },
        base: { exists: true, chapter_id: "c1", outline: "沈砚入巡夜司，第一次摸到青绫纸。" },
      }),
    );
    await settleWrites();
    // 章纲那几类落在大纲页；章树那一行是作者走回创作页时看到的。
    act(() => session().setSurface("write"));
    const preview = chapterRow("c1").querySelector<HTMLElement>("[data-live-preview]");
    expect(preview, "章那一行的章纲预览没画 diff").not.toBeNull();
    const added = Array.from(preview!.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent).join("");
    expect(added).toContain("夜试那晚，名册上少了一行。");
    expect(preview!.textContent).toBe("…夜试那晚，名册上少了一行。");
    // 行数照旧一行；换行算数（diff 那一层 pre-wrap）。不带 `block`：它会顶掉 `line-clamp-1` 的 `display`，行数限制在真浏览器里失效。
    expect(clampOf(preview)).toHaveClass("line-clamp-1");
    expect(clampOf(preview)).not.toHaveClass("block");
    expect(preview).toHaveClass("whitespace-pre-wrap");
    // 真实那一份没动。
    expect(session().planWork.chapters.find((one) => one.id === "c1")?.outline).toBe("沈砚入巡夜司，第一次摸到青绫纸。");
  });

  it("改章纲：别的章那一行的预览照原样", async () => {
    open();
    pick(
      item({
        id: "co2",
        kind: "chapter.outline",
        target: { chapter_id: "c3" },
        payload: { outline: "沈砚认出了青绫纸。" },
        base: { exists: true, chapter_id: "c3", outline: "" },
      }),
    );
    await settleWrites();
    act(() => session().setSurface("write"));
    // c3 原来没写章纲：预览那一行本来不画，画 diff 时整句是绿的。
    expect(chapterRow("c3").querySelector('[data-live-preview] [data-diff="added"]')?.textContent).toBe("沈砚认出了青绫纸。");
    expect(chapterRow("c1").querySelector("[data-live-preview]")).toBeNull();
    expect(within(chapterRow("c1")).getByText("沈砚入巡夜司，第一次摸到青绫纸。")).toHaveClass("truncate");
  });

  /**
   * 改得碎（作者 10-06「交错程度较高」）：一行的预览只摆改后、加上的字标绿，删掉的一个字都不摆——同协作栏卡上收着的两行（`fead9a8`）。
   * 一行里先摆一整段红，改后那一段就被 `line-clamp-1` 剪没了。
   */
  it("改章纲改得碎：那一行的预览只摆改后，没有删除线", async () => {
    open();
    pick(
      item({
        id: "co3",
        kind: "chapter.outline",
        target: { chapter_id: "c1" },
        payload: { outline: "沈砚进北衙，头回见着青绫信。" },
        base: { exists: true, chapter_id: "c1", outline: "沈砚入巡夜司，第一次摸到青绫纸。" },
      }),
    );
    await settleWrites();
    act(() => session().setSurface("write"));
    const preview = chapterRow("c1").querySelector<HTMLElement>("[data-live-preview]");
    expect(preview, "章那一行的章纲预览没画 diff").not.toBeNull();
    expect(preview!.textContent).toBe("沈砚进北衙，头回见着青绫信。");
    expect(preview!.querySelectorAll('[data-diff="removed"]')).toHaveLength(0);
    expect(Array.from(preview!.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent)).toEqual([
      "进北衙",
      "头回见着",
      "信",
    ]);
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

  it("挪动没定范围的那一拍：原位置红影 + 新位置绿影，真实顺序一格没动", () => {
    // 第 1 章：夜试 [0,647)、名册（没定范围）。把名册挪到最前。
    open();
    act(() => session().setChapterId("c1"));
    const order = beatsOf("c1").map((one) => one.id);
    expect(beatsOf("c1").find((one) => one.id === "b2")?.range).toBeNull();
    pick(
      item({
        id: "bm1",
        kind: "beat.move",
        target: { beatId: "b2" },
        payload: { beatId: "b2", chapterId: "c1", afterId: null },
        base: { chapterId: "c1", siblings: order },
      }),
    );

    expect(beatRow("b2").dataset.liveMark).toBe("removed");
    expect(ghosts()).toEqual(["名册"]);
    expect(beatsOf("c1").map((one) => one.id)).toEqual(order);
  });

  it("挪动有范围的那一拍（调度员 09-27）：树上没有挪动影子，只标出那一行；真实顺序一格没动", () => {
    openAtC3();
    const order = beatsOf("c3").map((one) => one.id);
    pick(
      item({
        id: "bm2",
        kind: "beat.move",
        target: { beatId: "b4" },
        payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
        base: { chapterId: "c3", siblings: order },
      }),
    );

    expect(beatRow("b4").dataset.liveMark).toBe("focus");
    expect(ghosts()).toEqual([]);
    expect(structure().querySelectorAll('[data-live-mark="removed"]')).toHaveLength(0);
    expect(beatsOf("c3").map((one) => one.id)).toEqual(order);
  });

  it("改范围：那一行只靠底色和「改动」说「被动了」、不画范围那一格；真实范围没动", () => {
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
    /*
      ~~那一行上另起一行「范围从「…」到「…」」~~（作者 10-05 的规矩：行上只画它平时显示的那几格）。节拍那一行显示的是节拍名和字数，
      范围平时显示在正文里（节拍色带），改范围那一条的前后画在色带上（`liveBandsOf`，`liveShadow.test.ts` 守着）。
    */
    expect(beatRow("b5").textContent).not.toContain("范围");
    expect(beatRow("b5").querySelector("[data-diff]")).toBeNull();
    // 改的格一格都不在这一行上：底色之外补一句「改动」（`liveChangedLabel`，同资料、设定卡那一行）。
    expect(within(beatRow("b5")).getByText("改动")).toBeInTheDocument();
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

/*
  作者 2026-09-27：「节拍的 live mode 切换时，正文部分跳转到 beat 所在的开头，并且也要显示现在节拍的那个行上小字标题，也是在 diff 的
  背景色和颜色里。」

  jsdom 不排版：量字位置那一路（`Range` 的矩形）在这一组里桩成「每一处都在滚动区顶上往下 500px、高 20px」，好让标签画得出来、滚动
  算得出一个数。对准的是正文里哪一处，读滚动区上的 `data-live-anchor-at`。
*/
describe("正文里节拍那一行小字标题 · 画 diff、切过去滚到开头", () => {
  const rect = { top: 500, bottom: 520, left: 60, right: 160, width: 100, height: 20, x: 60, y: 500 } as DOMRect;
  let restore: (() => void) | null = null;
  function layout() {
    const proto = Range.prototype as unknown as Record<string, unknown>;
    const held = { box: proto.getBoundingClientRect, rects: proto.getClientRects };
    proto.getBoundingClientRect = () => rect;
    proto.getClientRects = () => [rect];
    restore = () => {
      proto.getBoundingClientRect = held.box;
      proto.getClientRects = held.rects;
    };
  }
  afterEach(() => {
    restore?.();
    restore = null;
  });

  function openAtC3() {
    open();
    act(() => session().setChapterId("c3"));
    layout();
  }
  const scroller = () => document.querySelector<HTMLElement>("[data-live-anchor-at]");
  /** 书里那一拍的标签（按名字认那颗按钮）。 */
  const realLabel = (title: string) => screen.getByRole("button", { name: `调整节拍「${title}」的正文范围` });

  it("新添一拍：新范围开头另画一行绿标签（正文 diff 的新增色）；正文滚到新范围开头", async () => {
    openAtC3();
    pick(
      item({
        id: "ba1",
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: { beatId: "b9", chapterId: "c3", afterId: "b5", title: "火光", rangeStart: 96, rangeEnd: 220, color: "#64748b", tailFollowing: false },
        base: {},
      }),
    );
    await waitFor(() => expect(document.querySelector('[data-live-beat-label="added"]')).not.toBeNull());
    const ghost = document.querySelector<HTMLElement>('[data-live-beat-label="added"]') as HTMLElement;
    expect(ghost.dataset.liveBeatLabelAt).toBe("96");
    expect(ghost.textContent).toBe("火光");
    expect(ghost.lastElementChild?.className).toContain("bg-(color:--c-dff0e2)");
    // 滚到新范围开头：那一处在滚动区顶上往下 500，摆到往下 72 的地方。
    await waitFor(() => expect(scroller()?.dataset.liveAnchorAt).toBe("96"));
    expect(scroller()?.scrollTop).toBe(500 - 72);
  });

  it("删除一拍：书里那一行标签画删除（红底删除线）；正文滚到它的开头", async () => {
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
    await waitFor(() => expect(realLabel("未拆的信")).toHaveAttribute("data-live-beat-label", "removed"));
    const title = realLabel("未拆的信").lastElementChild as HTMLElement;
    expect(title.className).toContain("line-through");
    expect(title.className).toContain("bg-(color:--c-f6e0e0)");
    // 别的拍不画。
    expect(realLabel("雨停")).not.toHaveAttribute("data-live-beat-label");
    const b5 = session().planWork.chapters.find((one) => one.id === "c3")?.beats.find((one) => one.id === "b5");
    await waitFor(() => expect(scroller()?.dataset.liveAnchorAt).toBe(String(b5?.range?.start)));
  });

  it("改范围挪了起点：书里那一行（旧位置）淡红，新起点另画一行绿的；滚到新起点", async () => {
    openAtC3();
    pick(
      item({
        id: "bg1",
        kind: "beat.range",
        target: { beatId: "b5" },
        payload: { beatId: "b5", rangeStart: 96, rangeEnd: 150 },
        base: { chapterId: "c3", rangeStart: 28, rangeEnd: 96 },
      }),
    );
    await waitFor(() => expect(realLabel("未拆的信")).toHaveAttribute("data-live-beat-label", "movedFrom"));
    expect((realLabel("未拆的信").lastElementChild as HTMLElement).className).toContain("bg-(color:--c-f6e0e0)/40");
    const ghost = document.querySelector<HTMLElement>('[data-live-beat-label="added"]');
    expect(ghost?.dataset.liveBeatLabelAt).toBe("96");
    expect(ghost?.textContent).toBe("未拆的信");
    await waitFor(() => expect(scroller()?.dataset.liveAnchorAt).toBe("96"));
  });
});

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

    // ~~先在框里敲名字再回车~~——「＋ 添加章」2026-10-04 起点一下就建。
    fireEvent.click(within(structure()).getByRole("button", { name: "在「卷一 · 青绫」末尾添加章" }));
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(session().planWork.chapters).toHaveLength(before);
    // 也没有哪一行进章名编辑：一章都没建，没有可改的。
    expect(within(structure()).queryByRole("textbox", { name: /^第\d+章章名$/ })).toBeNull();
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

    /*
      **`confirm` 必须桩成 `true`。** 删章走的是带影响预览的那条路：先问后端这一刀会
      带走多少东西，再摆确认框。jsdom 里 `confirm` 默认回 `undefined`，那一支进不去
      ——不桩的话「没写出去」在锁着和没锁着时一模一样，把那道闸拆掉照样绿（试过）。
      桩完之后判据是**确认框弹没弹**：闸在 `deleteChapter` 之前，锁着时连问都不该问。
    */
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const row = chapterRow("c4");
    fireEvent.click(within(row).getByRole("button", { name: /删除/ }));
    await settleWrites();

    expect(confirm).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(session().planWork.chapters.some((one) => one.id === "c4")).toBe(true);
    confirm.mockRestore();
  });

  it("删节拍（作者 10-25 章树里节拍那一行的 ×）：按下去不问、一笔没写出去，那一拍还在", async () => {
    open();
    // 先站到第 3 章：节拍只画在正在写的那一章底下。
    const row = within(structure()).getByText("青绫纸").closest("button");
    if (row === null) throw new Error("章名不在一颗按钮里");
    fireEvent.click(row);
    pick(renameItem);
    await settleWrites();
    expect(session().liveLocked).toBe(true);
    vi.mocked(globalThis.fetch).mockClear();
    const beatsOf = () => session().planWork.chapters.find((one) => one.id === "c3")?.beats.map((one) => one.id);
    const before = beatsOf();

    // `confirm` 桩成 `true`（理由同上一条删章）：闸在问之前，画着影子时连问都不该问。
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(within(structure()).getByRole("button", { name: "删除节拍「雨停」" }));
    await settleWrites();

    expect(confirm).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(beatsOf()).toEqual(before);
    expect(before).toContain("b4");
    confirm.mockRestore();
  });

  it("拖章：「·」不给抓手光标，按下拖动拖不起来，一笔没写出去", async () => {
    // 作者 09-30 的拖章「live mode / 冻结时不给拖」。拖不起来 = 没有跟手的那一行、没有插入线；闸在按下那一刻（`canDrag`）。
    open();
    pick(renameItem);
    await settleWrites();
    vi.mocked(globalThis.fetch).mockClear();

    const handle = structure().querySelector<HTMLElement>('[data-chapter-block="c4"] [data-drag-handle]')!;
    expect(handle.className).not.toContain("cursor-grab");
    fireEvent.pointerDown(handle, { pointerId: 5, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 40, clientY: 200 });
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 5, clientX: 40, clientY: 200 });
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(session().planWork.chapters.find((one) => one.id === "c4")?.position).toBe(3);
  });

  it("删卷：按下去连问都不问，一笔没写出去，那一卷和它的章都还在", async () => {
    // 同上一条（作者 09-30 的删卷「同删章」）：`confirm` 桩成 `true`，判据是确认框弹没弹——闸在 `dissolveVolume` 之前。
    open();
    pick(renameItem);
    await settleWrites();
    vi.mocked(globalThis.fetch).mockClear();

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(within(structure()).getByRole("button", { name: "删除「卷二 · 未名」" }));
    await settleWrites();

    expect(confirm).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(session().planWork.volumes.some((one) => one.id === "v2")).toBe(true);
    expect(session().planWork.chapters.filter((one) => one.volumeId === "v2").map((one) => one.id)).toEqual(["c7", "c8"]);
    confirm.mockRestore();
  });

  it("自定义节拍颜色那一格：改了也不落", async () => {
    // 预置色板那几颗和这一格是**两个入口**（`VariantAWrite.tsx` 两处 `treeLocked`）。
    // 上一条只点得到色板，这一格的闸拆掉它照样绿。
    open();
    act(() => session().setChapterId("c3"));
    pick(renameItem);
    await settleWrites();
    const before = session()
      .planWork.chapters.find((one) => one.id === "c3")
      ?.beats.find((one) => one.id === "b4")?.color;
    vi.mocked(globalThis.fetch).mockClear();

    fireEvent.click(within(structure()).getByRole("button", { name: "更改节拍「雨停」颜色" }));
    fireEvent.change(within(structure()).getByLabelText("自定义节拍颜色"), {
      target: { value: "#123456" },
    });
    await settleWrites();

    expect(writes()).toEqual([]);
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.find((one) => one.id === "b4")?.color,
    ).toBe(before);
  });

  it("撤销 / 重做：按下去正文一个字都不回退", async () => {
    /*
      **这一条钉不住那道闸，只是一张回归网。** 把 `VariantAWrite.tsx:4677` 那一句
      `if (session.liveLocked) return;` 拆掉，它照样绿——这套桩里 `useDraftHistory`
      那一摞回退不出东西来（快照按提交时序进栈，测试里刚敲的那一笔还没进栈）。
      要判得了得把历史那一摞的时序也造出来，这一单没做；清单里那一行写的是「未覆盖」。
    */
    open();
    act(() => session().setChapterId("c3"));
    await settleWrites();
    /*
      **得在正文里真敲一笔**，撤销那一摞快照才有东西可回退：从会话那一头
      `setDraftText` 进去不进这一摞，那时候撤销本来就是空操作——把那道闸拆掉也绿。
    */
    const editor = screen.getByLabelText("章节正文");
    editor.textContent = "作者刚敲的这一句。";
    fireEvent.input(editor);
    await settleWrites();
    const typed = session().drafts["c3"];
    expect(typed).toBe("作者刚敲的这一句。");

    pick(renameItem);
    await settleWrites();
    fireEvent.keyDown(document, { key: "z", ctrlKey: true });
    await settleWrites();
    expect(session().drafts["c3"]).toBe(typed);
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
    expect(session().liveActive).toBe(false);
    // ~~`expect(session().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15），会话上没有这一格了。

    const before = session().planWork.chapters.length;
    // ~~先在框里敲名字再回车~~——「＋ 添加章」2026-10-04 起点一下就建。
    fireEvent.click(within(structure()).getByRole("button", { name: "在「卷一 · 青绫」末尾添加章" }));
    await settleWrites();

    expect(session().planWork.chapters).toHaveLength(before + 1);
  });
});

/* ==========================================================================
 * 预览打字会让它作废的那几类时正文先不能打字（作者 11-01，单子 order-fe-preview-lock）
 * ========================================================================== */

/**
 * 拆 / 合节拍、改节拍范围、新添节拍那几条。第 3 章 303 个字，会话里三拍按段对齐、铺满整章：雨停 b4 [0, 37)、未拆的信 b5 [39, 103)、
 * 南市火光 b6 [105, 303)（跟着正文长）。改范围挑落得下的（不压别的拍），打字之前是能直接应用的那一档；新添的那几条先把 b6 的范围清掉
 * （`clearB6`，同作者在正文里拿掉一拍的范围）腾出后半章。
 */
function beatSplitItem(): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(work), "c3", ["b4"]);
  if (before === null) throw new Error("夹具坏了：现算不出 c3 的节拍结构");
  const after = plannedBeatSplit(before, "b4", 12, "b4b", "后半拍");
  return item({
    id: "bs1",
    kind: "beat.split",
    target: { beatId: "b4" },
    payload: { beatId: "b4", newBeatId: "b4b", offset: 12, newTitle: "后半拍", preview: { before, after } },
    base: before,
  });
}

function beatMergeItem(): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(work), "c3", ["b4", "b5"]);
  if (before === null) throw new Error("夹具坏了：现算不出 c3 的节拍结构");
  const after = plannedBeatMerge(before, ["b4", "b5"], "b4");
  return item({
    id: "bmg1",
    kind: "beat.merge",
    target: { beatIds: ["b4", "b5"] },
    payload: { beatIds: ["b4", "b5"], keepBeatId: "b4", preview: { before, after } },
    base: before,
  });
}

const beatRangeItem = item({
  id: "brg1",
  kind: "beat.range",
  target: { beatId: "b5" },
  payload: { beatId: "b5", rangeStart: 39, rangeEnd: 80 },
  base: { chapterId: "c3", rangeStart: 39, rangeEnd: 103 },
});

/** 新添一拍：缺省紧挨着未拆的信（b5 止于 103）；`range` 给 `null` 是没定范围的那一种。要先 `clearB6`，不然压在 b6 上。 */
function beatAddItem(range: readonly [number, number] | null = [103, 140]): ChangeItemView {
  return item({
    id: range === null ? "ba0" : `ba${range[0]}`,
    kind: "beat.add",
    target: { chapterId: "c3", afterId: "b5" },
    payload: {
      beatId: "b9",
      chapterId: "c3",
      afterId: "b5",
      title: "纸背",
      rangeStart: range?.[0] ?? null,
      rangeEnd: range?.[1] ?? null,
      color: "#64748b",
      tailFollowing: false,
    },
    base: {},
  });
}

/** 把南市火光（b6）的范围清掉，后半章空出来给新添的那一拍。 */
function clearB6() {
  act(() => session().setBeatRanges([{ beatId: "b6", range: null }]));
}

describe("预览拆章 / 合章 / 节拍范围这几类时正文先不能打字（作者 11-01）", () => {
  const editor = () => screen.getByLabelText("章节正文");
  const writable = () => editor().getAttribute("contenteditable") === "true";
  const toolbar = () => screen.queryByRole("toolbar", { name: "正文编辑" });
  const findBar = () => screen.queryByRole("search", { name: "章内查找" });
  /** 正文上方那一行状态里说为什么的那一句（粗字「预览提议」后面那一句）。 */
  const note = (kind: string) => screen.queryByText(typingLockNote(kind));

  async function at(chapterId: string) {
    act(() => session().setChapterId(chapterId));
    await settleWrites();
  }

  it("拆章：这一章正文只读，按钮条、开着的查找条都不画，状态行说为什么；退出 live 就回来", async () => {
    open();
    await at("c3");
    fireEvent.click(within(toolbar()!).getByRole("button", { name: "章内查找" }));
    expect(findBar()).not.toBeNull();
    expect(writable()).toBe(true);

    pick(splitChapterItem());
    await settleWrites();

    expect(session().typingLock).toEqual({ kind: "chapter.split", chapterIds: ["c3"], outlineChapterIds: ["c3"] });
    expect(writable()).toBe(false);
    expect(editor()).toHaveAttribute("aria-readonly", "true");
    expect(toolbar()).toBeNull();
    expect(findBar()).toBeNull();
    const row = note("chapter.split");
    expect(row).not.toBeNull();
    expect(row?.parentElement).toHaveTextContent("预览提议这一条要拆这一章，打字会让它作废，预览时先不能打字。点「退出审阅」就能接着写。");

    act(() => session().liveExit());
    await settleWrites();
    expect(session().typingLock).toBeNull();
    expect(writable()).toBe(true);
    expect(toolbar()).not.toBeNull();
    expect(findBar()).not.toBeNull();
    expect(note("chapter.split")).toBeNull();
  });

  it("合章：参与的两章都锁，别的章照常能写", async () => {
    open();
    await at("c4");
    pick(mergeChapterItem());
    await settleWrites();
    expect(session().typingLock).toEqual({ kind: "chapter.merge", chapterIds: ["c4", "c5"], outlineChapterIds: ["c4", "c5"] });
    expect(writable()).toBe(false);
    expect(note("chapter.merge")).not.toBeNull();

    await at("c5");
    expect(writable()).toBe(false);

    await at("c3");
    // 还在预览这一条（不是换章把它熄了才能写）。
    expect(session().typingLock).not.toBeNull();
    expect(writable()).toBe(true);
    expect(toolbar()).not.toBeNull();
    expect(note("chapter.merge")).toBeNull();
  });

  it("节拍那几类：锁那一拍所在的那一章；没定范围的新添节拍不锁", async () => {
    for (const [one, kind] of [
      [beatRangeItem, "beat.range"],
      [beatSplitItem(), "beat.split"],
      [beatMergeItem(), "beat.merge"],
      [beatAddItem(), "beat.add"],
    ] as const) {
      open();
      await at("c3");
      if (kind === "beat.add") clearB6();
      pick(one);
      await settleWrites();
      // 节拍那几类比的结构不带章纲：章纲不锁（EXP-BATCH4 P7）。
      expect(session().typingLock, kind).toEqual({ kind, chapterIds: ["c3"], outlineChapterIds: [] });
      expect(writable(), kind).toBe(false);
      expect(note(kind), kind).not.toBeNull();
      cleanup();
    }

    open();
    await at("c3");
    clearB6();
    pick(beatAddItem(null));
    await settleWrites();
    expect(session().liveLocked).toBe(true);
    expect(session().typingLock).toBeNull();
    expect(writable()).toBe(true);
  });

  it("反面 · 改章名、挪章、删章预览时照样能写：作品别处锁着，正文不锁", async () => {
    for (const one of [renameItem, moveItem]) {
      open();
      await at("c3");
      pick(one);
      await settleWrites();
      expect(session().liveLocked, one.kind).toBe(true);
      expect(session().typingLock, one.kind).toBeNull();
      expect(writable(), one.kind).toBe(true);
      expect(toolbar(), one.kind).not.toBeNull();
      cleanup();
    }
    open();
    await at("c4");
    pick(removeItem);
    await settleWrites();
    expect(session().liveLocked).toBe(true);
    expect(writable()).toBe(true);
  });

  /*
    EXP-BATCH4 P7：拆 / 合章比的整份结构里有章纲（合章预览带着合出来的章纲）。~~在大纲页改章纲照样让预览作废~~（变「原文已变」、连「应用」都没有）→
    预览时它动到的那几章的章纲也只读，说为什么；别的章照常。
  */
  it("P7 · 合章预览时大纲页那两章的章纲只读、说为什么，打字一笔不写、卡照旧能应用；别的章章纲照常能改", async () => {
    open();
    await at("c4");
    pick(mergeChapterItem());
    await settleWrites();
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    const box = (label: string) => screen.getByRole("textbox", { name: `章纲 · ${label}` }) as HTMLTextAreaElement;
    const c5 = box("第5章 火班");
    expect(c5).toHaveAttribute("readonly");
    const before = session().planWork.chapters.find((one) => one.id === "c5")?.outline;
    fireEvent.change(c5, { target: { value: `${before ?? ""}又补一句` } });
    await settleWrites();
    expect(session().planWork.chapters.find((one) => one.id === "c5")?.outline).toBe(before);
    expect(screen.getAllByText(OUTLINE_LOCK_NOTE("chapter.merge")).length).toBeGreaterThan(0);
    // 卡照旧能应用（判定那一层对着屏幕上那一份书）。
    expect(assess(mergeChapterItem(), workTextOf(session().planWork, session().drafts)).outcome).toBe("ready");
    // 别的章（第 3 章）照常能改。
    const c3 = box("第3章 青绫纸");
    expect(c3).not.toHaveAttribute("readonly");
    fireEvent.change(c3, { target: { value: "第三章的章纲改一改" } });
    await settleWrites();
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.outline).toBe("第三章的章纲改一改");
  });

  it("翻到别的提议就解：从拆章翻到改章名，同一章能写了", async () => {
    open();
    await at("c3");
    pick(splitChapterItem());
    await settleWrites();
    expect(writable()).toBe(false);

    pick(renameItem);
    await settleWrites();
    expect(session().typingLock).toBeNull();
    expect(writable()).toBe(true);
  });
});

/**
 * 第 3 条那张表左边那一格（「预览时在这一章正文打字，卡上还有没有『应用』」）**是量出来的，不是读出来的**：从会话那一头打一个字
 * （`setDraftText`，正文 `onTextChange` 调的就是它，节拍范围跟着挪也在它里面），再拿屏幕上那一份去判。打在这一章的最前面：后面每一拍都跟着挪。
 *
 * 「应用」= `ready`；「覆盖应用」= `drifted` 还给采纳；「没有」= 一颗采纳的钮都没有（`ChangeListPanel` 那几支）。
 */
describe("第 3 条那张表：预览时在它动到的那一章最前面打一个字，卡上还剩什么", () => {
  const button = (one: ChangeItemView): "应用" | "覆盖应用" | "没有" => {
    const verdict = assess(one, workTextOf(session().planWork, session().drafts));
    if (verdict.outcome === "ready") return "应用";
    if (verdict.outcome === "drifted" && verdict.apply !== null) return "覆盖应用";
    return "没有";
  };

  const rows: readonly [string, () => ChangeItemView, string, "应用" | "覆盖应用" | "没有", (() => void)?][] = [
    ["拆章", splitChapterItem, "c3", "没有"],
    ["合章（打在第一章）", mergeChapterItem, "c4", "没有"],
    ["合章（打在第二章）", mergeChapterItem, "c5", "没有"],
    ["拆节拍", beatSplitItem, "c3", "没有"],
    ["合节拍", beatMergeItem, "c3", "没有"],
    ["改节拍范围", () => beatRangeItem, "c3", "覆盖应用"],
    ["新添带范围的节拍（紧挨着前一拍：挪过来的那一拍压上去）", () => beatAddItem(), "c3", "覆盖应用", clearB6],
    ["新添没定范围的节拍", () => beatAddItem(null), "c3", "应用", clearB6],
    ["改章名", () => renameItem, "c3", "应用"],
    ["挪章", () => moveItem, "c3", "应用"],
    ["删章", () => removeItem, "c4", "应用"],
    ["新添一章", () => addItem, "c7", "应用"],
    [
      "挪节拍",
      () => item({ id: "bm2", kind: "beat.move", target: { beatId: "b4" }, payload: { beatId: "b4", chapterId: "c3", afterId: "b5" }, base: { chapterId: "c3", siblings: ["b4", "b5"] } }),
      "c3",
      "应用",
    ],
    [
      "删节拍",
      () => item({ id: "br1", kind: "beat.remove", target: { beatId: "b5" }, payload: { beatId: "b5" }, base: { chapterId: "c3", title: "未拆的信" } }),
      "c3",
      "应用",
    ],
    [
      "改节拍那一格（名字）",
      () => item({ id: "bf1", kind: "beat.fields", target: { beatId: "b4" }, payload: { beatId: "b4", after: { title: "雨歇" } }, base: { before: { title: "雨停" } } }),
      "c3",
      "应用",
    ],
  ];

  for (const [name, make, chapterId, left, prep] of rows) {
    it(`${name}：${left}`, async () => {
      open();
      prep?.();
      await settleWrites();
      const one = make();
      expect(button(one), "打字之前该是能直接应用的").toBe("应用");

      const text = session().drafts[chapterId] ?? session().planWork.chapters.find((chapter) => chapter.id === chapterId)?.text;
      if (text === undefined) throw new Error(`夹具里没有 ${chapterId}`);
      act(() => {
        session().setDraftText(chapterId, `字${text}`);
      });
      await settleWrites();

      expect(button(one)).toBe(left);
    });
  }

  it("新添带范围的节拍（不挨着别的拍）：「应用」还在，可那两个数对着的已经不是提议那一段字——更糟，所以照锁", async () => {
    open();
    clearB6();
    await settleWrites();
    const one = beatAddItem([150, 180]);
    const text = session().planWork.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
    expect(button(one)).toBe("应用");

    act(() => {
      session().setDraftText("c3", `字${text}`);
    });
    await settleWrites();

    expect(button(one)).toBe("应用");
    const now = session().drafts["c3"] ?? "";
    expect(now.slice(150, 180)).not.toBe(text.slice(150, 180));
    expect(now.slice(151, 181)).toBe(text.slice(150, 180));
  });
});

/* ==========================================================================
 * L5：故事计划页的节点树
 * ========================================================================== */

/**
 * 计划节点那四类在**故事线大纲上**画出来（2026-10-06 起；~~左栏那棵树和中间那条链上~~），期间这一页写不动。
 *
 * 夹具里 `l1` 顶层是 [n1 沈砚入巡夜司, n3 青绫私信, n6 当众揭穿]，`n1` 底下挂 `n2`、
 * `n3` 底下挂 `n4`；`l2` 顶层是 [n5, n8]。
 */
/** 故事线大纲里这个节点那一行（2026-10-06 起故事线就是大纲，`outline/OutlineWorkbench.tsx`；~~左栏节点树那一行、链上那张卡~~）。 */
const outlineRow = (id: string) => document.querySelector<HTMLElement>(`[role="tree"] [data-outline-row="${id}"]`);

describe("故事计划页 · 节点树上的影子", () => {
  const MINTED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

  const addItem = () =>
    item({
      id: "pa1",
      kind: "plan.node.add",
      target: { line_id: "l1", parent_id: null, after_id: "n1" },
      payload: { id: MINTED, title: "新节点", body: "正文" },
      base: { siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
    });

  const moveItem = () =>
    item({
      id: "pm1",
      kind: "plan.node.move",
      target: { id: "n6" },
      payload: { after_id: "n1" },
      base: { exists: true, parent_id: null, after_id: "n3" },
    });

  const removeItem = () =>
    item({
      id: "pr1",
      kind: "plan.node.remove",
      target: { id: "n3" },
      payload: {},
      base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
    });

  /** 真实那几个节点，按 id。影子一个都不该进来。 */
  const realNodes = () => session().planWork.nodes.map((one) => one.id);

  const ghosts = (title: string) =>
    Array.from(document.querySelectorAll(`[data-live-ghost="${title}"]`));

  it("落点把人带到计划页那棵树上，选中的是提议说的那个节点", () => {
    open("write");
    pick(moveItem());
    expect(session().surface).toBe("plan");
    expect(session().planPane).toBe("tree");
    expect(session().lineId).toBe("l1");
    expect(session().nodeId).toBe("n6");
    // `n6` 是顶层的，中间那条链该停在根层。
    expect(session().planFocusId).toBeNull();
  });

  /**
   * 改计划节点正文（`plan.node.body`，整格 value）：画在**节点详情的正文那一框里**（作者 10-05 那条规矩：每一格的 diff 画在它平时显示
   * 的地方）。~~从前哪儿都没画~~——落点把人带到这个节点，正文框里还是原样（10-05 自查）。节点那一行（一行）、链上那张卡（三行）的
   * 正文预览也是这一格平时显示的地方，同样画（CONTROL 10-05）——~~那两处不多一个字~~（10-05 第一版，CONTROL 定了要画）。
   */
  it("改正文：节点详情的正文那一框画 diff、打不进字；diff 只在正文框和两处正文预览里", () => {
    open("plan");
    pick(
      item({
        id: "nb9",
        kind: "plan.node.body",
        target: { id: "n1" },
        payload: { description: "以夜试入职。\n不提北衙旧事，先查青绫纸。" },
        base: { exists: true, body: "以夜试入职，不提北衙旧事。" },
      }),
    );
    expect(session().nodeId).toBe("n1");
    const body = document.querySelector("[data-live-node-body]") as HTMLElement;
    expect(body, "节点详情的正文那一框没画 diff").not.toBeNull();
    expect(body).toHaveClass("whitespace-pre-wrap");
    const added = Array.from(body.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent).join("");
    expect(added).toContain("先查青绫纸");
    expect(body.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    // 那一框换成了只读的红绿：详情栏里没有能打字的「摘要」框（~~`queryByLabelText("节点正文")`~~：那个名字 2026-10-06 起不在屏幕上了，
    // 照旧问它的话这一句恒真）。
    expect(within(screen.getByRole("complementary", { name: "节点详情" })).queryByRole("textbox", { name: "摘要" })).toBeNull();
    // 整页上带增删的字只在那一框和两处正文预览里：名字、别的节点一处都没有。
    for (const one of Array.from(document.querySelectorAll("[data-diff]"))) {
      expect(
        one.closest("[data-live-node-body], [data-live-preview]"),
        `「${one.textContent}」画到了正文框和预览外面`,
      ).not.toBeNull();
    }
  });

  /** 大纲那一行的摘要预览（~~节点那一行（左栏那棵树）、链上那张卡（中间那一条）的正文预览：各一处~~，2026-10-06 换成大纲）。 */
  const nodeBody = () =>
    item({
      id: "nb8",
      kind: "plan.node.body",
      target: { id: "n1" },
      /*
        ~~「以夜试入职，先查青绫纸。」~~：作者 2026-10-14 起按半句切，「不提北衙旧事。」→「先查青绫纸。」那半句整个换掉、判成碎，先红后绿；只露一行
        的预览里先红后绿那一截只留改后，红字就不在那一行里了。下面那一条问的是「那一行有红有绿」，换成按半句仍逐字的改法。
      */
      payload: { description: "以夜试入职，不提旧事，先查青绫纸。" },
      base: { exists: true, body: "以夜试入职，不提北衙旧事。" },
    });

  /** 这一处正文预览里带增删的字。 */
  const marked = (preview: Element | null | undefined, kind: "added" | "removed") =>
    Array.from(preview?.querySelectorAll(`[data-diff="${kind}"]`) ?? [])
      .map((one) => one.textContent)
      .join("");

  it("改正文（摘要）：大纲那一行的摘要预览画 diff，行数照旧一行；真实那一份没动", () => {
    open("plan");
    pick(nodeBody());
    const previews = Array.from(document.querySelectorAll('[role="tree"] [data-live-preview]'));
    expect(previews, "大纲那一行的摘要预览没画 diff").toHaveLength(1);
    expect(previews[0].closest("[data-outline-row]")?.getAttribute("data-outline-row")).toBe("n1");
    expect(marked(previews[0], "added")).toContain("先查青绫纸");
    // ~~`toContain("不提北衙旧事")`~~：换了改法（见 `nodeBody` 上那一段），删的是「北衙」。
    expect(marked(previews[0], "removed")).toContain("北衙");
    expect(clampOf(previews[0])).toHaveClass("line-clamp-1");
    // 摘要那一格这一行显示着、红绿自己就是那句话，不再多一句「改动」。
    expect(outlineRow("n1")?.querySelector("[data-live-label]")).toBeNull();
    expect(session().planWork.nodes.find((one) => one.id === "n1")?.body).toBe("以夜试入职，不提北衙旧事。");
  });

  /**
   * 改摘要改得碎（作者 10-06「交错程度较高」）：大纲走的是共用那一层（详情那一框 `LiveCharDiff`、那一行 `LiveValuePreview`），自然按段排
   * ——那一框原文（红、删除线）一整块在上、改后（绿）一整块在下；那一行只露一行，只摆改后、加上的字标绿，删掉的一个字都不摆。
   */
  it("改摘要改得碎：详情那一框原文在上、改后在下；大纲那一行的摘要预览只摆改后", () => {
    open("plan");
    pick(
      item({
        id: "nb7",
        kind: "plan.node.body",
        target: { id: "n1" },
        /*
          ~~「以夜考进司，不说北衙往事。」~~：作者 2026-10-14 起按半句切，两个半句各只改一两处、各自逐字，不再碎。这一条问的是「改得碎」那一种
          怎么画，换成两个半句都碎的。
        */
        payload: { description: "夜里考进司，闭口不说往事。" },
        base: { exists: true, body: "以夜试入职，不提北衙旧事。" },
      }),
    );
    const body = document.querySelector("[data-live-node-body]") as HTMLElement;
    expect(body, "摘要那一框没画 diff").not.toBeNull();
    const before = within(body).getByRole("group", { name: "原文" });
    const after = within(body).getByRole("group", { name: "改后" });
    expect(before.textContent).toBe("以夜试入职，不提北衙旧事。");
    expect(after.textContent).toBe("夜里考进司，闭口不说往事。");
    expect(before).toHaveClass("line-through");
    expect(after).not.toHaveClass("line-through");

    const preview = document.querySelector('[role="tree"] [data-live-preview]');
    expect(preview?.textContent).toBe("夜里考进司，闭口不说往事。");
    expect(marked(preview, "removed")).toBe("");
    expect(marked(preview, "added")).toBe("里考进司闭口说往");
  });

  /*
    ~~「改正文：链上那张卡的正文预览画 diff，行数照旧三行」~~：横向卡片 2026-10-06 随故事线换成大纲取消了，正文（摘要）预览只剩大纲
    那一行（上一条）。
  */

  it("新添：落点后面画绿影，真实的节点一个没多", () => {
    open("plan");
    const before = realNodes();
    pick(addItem());
    // ~~左栏那棵树一张、中间那条链一张~~：只有大纲这一处（2026-10-06）。
    expect(ghosts("新节点")).toHaveLength(1);
    expect(realNodes()).toEqual(before);
  });

  it("挪动：原位置挂「将挪到 …」（作者 10-07；~~「挪走」~~），新位置一张绿影，真实顺序一格没动", () => {
    open("plan");
    const before = realNodes();
    pick(moveItem());
    expect(screen.getAllByText("将挪到 沈砚入巡夜司 后面").length).toBeGreaterThan(0);
    expect(ghosts("当众揭穿").length).toBeGreaterThan(0);
    expect(realNodes()).toEqual(before);
  });

  it("删除：原行说「要删掉」，那一行还在树上，真实的节点一个没少", () => {
    open("plan");
    const before = realNodes();
    pick(removeItem());
    expect(screen.getAllByText("要删掉").length).toBeGreaterThan(0);
    // 真实那一行照旧画在原地（prd：真实数据不随显示改变），只是罩了一层红。
    expect(screen.getAllByText("青绫私信").length).toBeGreaterThan(0);
    expect(realNodes()).toEqual(before);
  });

  it("绿影不落到另一根脉络上", () => {
    open("plan");
    pick(addItem());
    // `l2` 顶层的 `parentId` 同样是 `null`；认组只认 `parentId` 的话它那一栏也会多一行。
    const rail = screen.getAllByRole("complementary")[0];
    const inLine2 = Array.from(rail.querySelectorAll('[data-live-ghost="新节点"]')).filter((one) =>
      one.closest("section")?.textContent?.includes("北衙旧案"),
    );
    expect(inLine2).toEqual([]);
  });
});

describe("故事计划页 · 画着影子的时候写不出去", () => {
  const removeItem = () =>
    item({
      id: "pr1",
      kind: "plan.node.remove",
      target: { id: "n3" },
      payload: {},
      base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
    });

  /*
    ~~「插入位：点了一笔没写出去」~~：插入位随横向卡片 2026-10-06 取消了。大纲里新建是「＋ 节点」和标题里的回车，这两处各问一遍。
  */
  it("新建：「＋ 节点」和标题里回车都一笔没写出去，说一句为什么", async () => {
    open("plan");
    const before = session().planWork.nodes.length;
    pick(removeItem());
    fireEvent.click(within(screen.getByRole("toolbar", { name: "大纲编辑" })).getByRole("button", { name: /节点/ }));
    const title = within(screen.getByRole("tree", { name: "故事线大纲" })).getByDisplayValue("当众揭穿");
    fireEvent.keyDown(title, { key: "Enter" });
    await settleWrites();
    expect(session().planWork.nodes.length).toBe(before);
    expect(screen.getByRole("status")).toHaveTextContent(outlineLocked(false));
  });

  it("删节点：工具栏、详情栏那两颗「删除」都一笔没写出去，连确认框都不弹", async () => {
    open("plan");
    const before = session().planWork.nodes.length;
    pick(removeItem());
    // 落点选中的就是 n3（有子节点）：没锁着的话这一下会弹「连同 1 个子节点」那个确认框。
    expect(session().nodeId).toBe("n3");
    fireEvent.click(within(screen.getByRole("toolbar", { name: "大纲编辑" })).getByRole("button", { name: "删除" }));
    fireEvent.click(within(screen.getByRole("complementary", { name: "节点详情" })).getByRole("button", { name: "删除" }));
    await settleWrites();
    // 闸在处理器开头，不是「按钮灰了」：确认框一次都不该弹出来。
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(session().planWork.nodes.length).toBe(before);
  });

  it("节点标题与摘要（详情栏、大纲那一行）：敲进去一个字都不落", async () => {
    open("plan");
    pick(removeItem());
    const details = screen.getByRole("complementary", { name: "节点详情" });
    const title = within(details).getByLabelText("节点标题") as HTMLInputElement;
    // ~~「节点正文」~~：详情栏那一框 2026-10-06 起叫「摘要」。
    const body = within(details).getByRole("textbox", { name: "摘要" }) as HTMLTextAreaElement;
    const wasTitle = title.value;
    const wasBody = body.value;
    expect(title).toHaveAttribute("readonly");
    expect(body).toHaveAttribute("readonly");
    fireEvent.change(title, { target: { value: "改掉的标题" } });
    fireEvent.change(body, { target: { value: "改掉的正文" } });
    const row = within(screen.getByRole("tree", { name: "故事线大纲" })).getByDisplayValue("当众揭穿");
    expect(row).toHaveAttribute("readonly");
    fireEvent.change(row, { target: { value: "改掉的大纲标题" } });
    await settleWrites();
    const node = session().planWork.nodes.find((one) => one.title === wasTitle);
    expect(node?.title).toBe(wasTitle);
    expect(node?.body).toBe(wasBody);
    expect(session().planWork.nodes.find((one) => one.id === "n6")?.title).toBe("当众揭穿");
  });

  it("删故事线：点了连预检和确认框都不走", async () => {
    /*
      **判据不是「线还在」**：这一刀先去后端问一次影响面再摆确认框，测试环境里那一次
      请求本来就不会成功，于是「点了线还在」在锁着和没锁着的时候一模一样——那样的断言
      钉不住任何东西（拆掉这道闸它照样绿，试过）。能分出两者的是**确认框弹没弹**：
      没锁着时预检失败也会拿 `null` 去问一句，锁着时连问都不该问。
    */
    open("plan");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick(removeItem());
    fireEvent.click(screen.getAllByLabelText(/^删除故事线「/)[0]);
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  /*
    BATCHDELETE 第 1 步的行尾 ×：大纲节点那一颗画着影子时照样在（占位不变，live 亮着 / 退出时抬头那一条带上的东西对得上）、按不下去、点了不弹框；故事线
    左栏那一颗不画（左栏叠着画的，不占位）。
  */
  it("节点那一行的 ×：照样在、按不下去，点了不弹「删除节点」；左栏每条线不画 ×", async () => {
    open("plan");
    pick(removeItem());
    const tree = screen.getByRole("tree", { name: "故事线大纲" });
    const removes = within(tree).getAllByRole("button", { name: /^删除「/ });
    expect(removes.length).toBeGreaterThan(0);
    removes.forEach((button) => expect(button).toBeDisabled());
    fireEvent.click(removes[0]);
    await settleWrites();
    expect(screen.queryByRole("alertdialog", { name: "删除节点" })).toBeNull();
    expect(within(screen.getByRole("complementary", { name: "故事线" })).queryAllByRole("button", { name: /^删除「/ })).toEqual([]);
  });
});

/* ==========================================================================
 * L6：时间轴
 * ========================================================================== */

/**
 * 时刻那四类在**时间轴那一格**画出来，期间那一片写不动。
 *
 * 夹具里：`sf1`（入司之前）→ t0；`sf2`（卷一 · 青绫）→ t1 入司夜、t2 名册被点、
 * `sf3`（青绫案发）→ t3 青绫抵司、t4 南市火后、t5 结案前夜；`sf4` 空文件夹。
 */
describe("时间轴上的影子", () => {
  const renameItem = () =>
    item({
      id: "tpr1",
      kind: "time.point.rename",
      target: { id: "t1" },
      payload: { title: "初雪那夜" },
      base: {
        exists: true,
        title: "入司夜",
        description: "沈砚第一次值夜。世界按旧例运转。",
      },
    });

  const moveItem = () =>
    item({
      id: "tpm1",
      kind: "time.point.move",
      target: { id: "t1" },
      payload: { parent_id: "sf3", after_id: "t3" },
      base: { exists: true, parent_id: "sf2", after_id: null },
    });

  const removeItem = () =>
    item({
      id: "tpd1",
      kind: "time.point.remove",
      target: { id: "t2" },
      payload: {},
      base: { exists: true, title: "名册被点" },
    });

  const addItem = () =>
    item({
      id: "tpa1",
      kind: "time.point.add",
      target: { parent_id: "sf3", after_id: "t3" },
      payload: { title: "初雪那夜" },
      base: { siblings: [{ id: "t3", title: "青绫抵司" }] },
    });

  /**
   * 真实那棵时间树的形状，逐格。**不只比条数**：挪一条和改一个名都不改条数，
   * 只数个数的话候选悄悄写进真实树也看不出来。
   *
   * **`description` 那一格非带不可**：详情页那个 textarea 改的就是它，漏掉的话
   * 「敲进去一个字都不落」那一条对它那道闸完全不敏感——拆掉照样绿（CONTROL
   * 2026-09-18 抽查同一类问题抓到的，这里连着改过来）。
   */
  const realTree = () =>
    session()
      .planWork.timeNodes.map(
        (one) =>
          `${one.id}/${one.parentId ?? "-"}/${one.position}/${one.title}/${one.description}`,
      )
      .sort();

  const ghosts = (title: string) =>
    Array.from(document.querySelectorAll(`[data-live-ghost="${title}"]`));

  it("落点把人带到时间轴那一格，选中的是提议说的那一条", () => {
    open("write");
    pick(moveItem());
    expect(session().surface).toBe("plan");
    expect(session().planPane).toBe("timeline");
    expect(session().timeNodeId).toBe("t1");
  });

  it("改名：那一行上逐字 diff，真实的标题一个字没改", () => {
    open("plan");
    const before = realTree();
    pick(renameItem());
    // 逐字 diff 把名字拆成好几段，所以「初雪那夜」这四个字会出现在那一行上。
    expect(screen.getAllByText(/初雪/).length).toBeGreaterThan(0);
    expect(realTree()).toEqual(before);
  });

  /**
   * 改时间点的名字和描述（`time.point.rename`）：名字两处都画（左边那一行、详情的名字框），描述只画在详情的描述框里（作者 10-05 的
   * 规矩：每一格的 diff 画在它平时显示的地方）。~~描述从前被 `LiveFields` 搬进左边那一行~~，详情那一框还是原样（10-05 自查）。
   */
  it("改名字和描述：左边那一行只有名字的 diff、没有描述里的字；详情的名字框、描述框各画 diff，打不进字", () => {
    open("plan");
    pick(
      item({
        id: "tpr2",
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "初雪那夜", description: "沈砚第一次值夜。\n雪落了一夜。" },
        base: { exists: true, title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" },
      }),
    );
    const row = document.querySelector<HTMLElement>('[data-row-id="t1"]') as HTMLElement;
    expect(row, "t1 那一行不在").not.toBeNull();
    expect(Array.from(row.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent).join("")).toContain("初雪");
    for (const words of ["雪落了一夜", "旧例运转", "描述"]) expect(row.textContent).not.toContain(words);
    // 名字那一格的红绿自己就说了「这一条被动了」，不再多一句「改动」。
    expect(row.textContent).not.toContain("改动");
    const title = document.querySelector("[data-live-time-title]");
    expect(title, "详情的名字框没画 diff").not.toBeNull();
    expect(Array.from(title?.querySelectorAll('[data-diff="added"]') ?? []).map((one) => one.textContent).join("")).toContain("初雪");
    const description = document.querySelector("[data-live-time-description]");
    expect(description, "详情的描述框没画 diff").not.toBeNull();
    expect(description).toHaveClass("whitespace-pre-wrap");
    expect(Array.from(description?.querySelectorAll('[data-diff="added"]') ?? []).map((one) => one.textContent).join("")).toContain("雪落了一夜");
    expect(description?.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(screen.queryByLabelText("时间点名称")).toBeNull();
    expect(screen.queryByLabelText("描述")).toBeNull();
  });

  it("只改描述：左边那一行有底色和「改动」，描述里的字一个都不在这一行", () => {
    open("plan");
    pick(
      item({
        id: "tpr3",
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "入司夜", description: "沈砚第一次值夜。\n雪落了一夜。" },
        base: { exists: true, title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" },
      }),
    );
    const row = document.querySelector<HTMLElement>('[data-row-id="t1"]') as HTMLElement;
    expect(row, "t1 那一行不在").not.toBeNull();
    expect(row.querySelector("button")?.className).toContain("bg-(color:--c-fdf7ec)");
    expect(within(row).getByText("改动")).toBeInTheDocument();
    expect(row.querySelector("[data-diff]")).toBeNull();
    expect(row.textContent).not.toContain("雪落了一夜");
  });

  it("新添：落点后面一行绿影，真实的时刻一条没多", () => {
    open("plan");
    const before = realTree();
    pick(addItem());
    expect(ghosts("初雪那夜").length).toBeGreaterThan(0);
    expect(realTree()).toEqual(before);
  });

  it("挪动：原位置说「挪走」，新那一层一行绿影，真实树一格没动", () => {
    open("plan");
    const before = realTree();
    pick(moveItem());
    expect(screen.getAllByText("挪走").length).toBeGreaterThan(0);
    // 绿影上是它现在的名字（书里那一份），不是从提议里抄的。
    expect(ghosts("入司夜").length).toBeGreaterThan(0);
    expect(realTree()).toEqual(before);
  });

  it("删除：原行说「要删掉」，那一行还在轴上，真实树一格没动", () => {
    open("plan");
    const before = realTree();
    pick(removeItem());
    expect(screen.getAllByText("要删掉").length).toBeGreaterThan(0);
    expect(screen.getAllByText("名册被点").length).toBeGreaterThan(0);
    expect(realTree()).toEqual(before);
  });

  /**
   * 连内容删一个文件夹（EXP-BATCH4 单 18 · P1）：里面一起删掉的每一行都罩红「要删掉」——两层里的都算（「卷一 · 青绫」直接放着入司夜、名册被点、
   * 青绫案发，青绫案发里又放着三个）。~~只标文件夹那一行~~：展开着的文件夹里那几行照常画，看着像只删一个空壳。旁边「入司之前」那一棵不标。
   */
  it("连内容删文件夹：里面的时间点、下级文件夹每一行都罩红「要删掉」，别的文件夹里的不标；真实树一格没动", () => {
    open("plan");
    const before = realTree();
    pick(
      item({
        id: "tpd2",
        kind: "time.point.remove",
        target: { id: "sf2" },
        payload: {},
        base: { exists: true, title: "卷一 · 青绫" },
      }),
    );
    // 文件夹那一行、时间点那一行都是 `data-row-id` 那一格里那颗行按钮挂记号。行没画出来（文件夹收着）就是 `undefined`，同样红。
    const mark = (id: string) => {
      const row = document.querySelector(`[data-row-id="${id}"]`);
      return row === null ? undefined : (row.querySelector("button[data-live-mark]")?.getAttribute("data-live-mark") ?? null);
    };
    for (const id of ["sf2", "t1", "t2", "sf3", "t3", "t4", "t5"]) expect(mark(id), `${id} 那一行`).toBe("removed");
    for (const id of ["sf1", "t0", "sf4"]) expect(mark(id), `${id} 那一行`).toBeNull();
    expect(realTree()).toEqual(before);
  });
});

describe("时间轴 · 画着影子的时候写不出去", () => {
  const removeItem = () =>
    item({
      id: "tpd1",
      kind: "time.point.remove",
      target: { id: "t2" },
      payload: {},
      base: { exists: true, title: "名册被点" },
    });

  /** 判据：真实那棵树逐格没动（含 `description`，理由同上面 `realTree`）。 */
  const shape = () =>
    session()
      .planWork.timeNodes.map(
        (one) =>
          `${one.id}/${one.parentId ?? "-"}/${one.position}/${one.title}/${one.description}`,
      )
      .sort();

  it("新建时间点 / 新建文件夹：点了一笔没写出去", async () => {
    open("plan");
    pick(removeItem());
    const before = shape();
    fireEvent.click(screen.getByRole("button", { name: /新建时间点/ }));
    fireEvent.click(screen.getByRole("button", { name: /新建文件夹/ }));
    await settleWrites();
    expect(shape()).toEqual(before);
  });

  it("详情页改标题与描述：敲进去一个字都不落", async () => {
    open("plan");
    pick(removeItem());
    const before = shape();
    const title = screen.getByLabelText("时间点名称") as HTMLInputElement;
    const description = screen.getByLabelText("描述") as HTMLTextAreaElement;
    fireEvent.change(title, { target: { value: "改掉的名字" } });
    fireEvent.change(description, { target: { value: "改掉的描述" } });
    await settleWrites();
    expect(shape()).toEqual(before);
  });

  it("详情页删除：点了连确认框都不弹", async () => {
    /*
      **判据是确认框弹没弹**，不是「那一条还在」：这一刀先摆一个确认框，测试里把
      `confirm` 桩成 `false` 的话，锁着和没锁着屏幕上都一样什么都没发生——那样的断言
      拆掉闸照样绿（上一单在「删故事线」上栽过一次）。闸在确认框之前，所以问它。
    */
    open("plan");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick(removeItem());
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("解散分组：点了一笔没写出去", async () => {
    open("plan");
    pick(removeItem());
    // 选中一个文件夹，详情页才摆得出「解散分组」。
    act(() => session().setTimeNodeId("sf3"));
    const before = shape();
    fireEvent.click(screen.getByRole("button", { name: "解散分组" }));
    await settleWrites();
    expect(shape()).toEqual(before);
  });

  it("连内容删除：点了连确认框都不弹", async () => {
    open("plan");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick(removeItem());
    act(() => session().setTimeNodeId("sf3"));
    fireEvent.click(screen.getByRole("button", { name: "连内容删除" }));
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});

/* ==========================================================================
 * L6 补：上一单标为「没造出判据」的两个闸
 * ========================================================================== */

/**
 * 「全部删除」无引用时刻，和任意时间选择器里的「新建时间点」。
 *
 * 这两个入口上一单加了闸却没写判据，按规矩标成了未覆盖。补的两条各自都跑过
 * 「把闸拆掉」确认变红。
 */
describe("时间轴 · 补两个闸", () => {
  const removeItem = () =>
    item({
      id: "tpd1",
      kind: "time.point.remove",
      target: { id: "t2" },
      payload: {},
      base: { exists: true, title: "名册被点" },
    });

  const shape = () =>
    session()
      .planWork.timeNodes.map(
        (one) =>
          `${one.id}/${one.parentId ?? "-"}/${one.position}/${one.title}/${one.description}`,
      )
      .sort();

  it("「全部删除」无引用时刻：点了一笔没写出去", async () => {
    open("plan");
    act(() => session().setPlanPane("timeline"));
    /*
      夹具里每一条时刻都有人引用，所以先**自己造一条没人引用的**——新插的那一条身上
      一个引用都没有，正是「无引用」那一档要收的。造它这一步在 live 亮起来之前做，
      那时没有闸。
    */
    await act(async () => {
      session().insertTimeNode("point", null, session().planWork.timeNodes.length);
    });
    await settleWrites();
    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    pick(removeItem());
    const before = shape();
    /*
      **`confirm` 必须桩成 `true`。** jsdom 里它默认回 `undefined`，那一支压根进不去
      ——不桩的话「点了树没动」在锁着和没锁着的时候一模一样，拆掉闸照样绿（试过）。
      桩成 `true` 之后两件事一起断：锁着时连问都不问，而且一条都没删。
    */
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "全部删除" }));
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    expect(shape()).toEqual(before);
    confirm.mockRestore();
  });

  it("时间选择器里的「新建时间点」：点了一笔没写出去", async () => {
    open("plan");
    /*
      选择器要在 live 亮起来**之前**打开——计划页那一栏自己也锁着（L5），锁上之后
      这条路本来就走不到。所以这道闸守的是**别处**打开的选择器（世界观页、章钉时刻
      那几处，L7 才上闸）：框开着，live 亮起来，框里那颗「＋」照样不许落笔。
    */
    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    fireEvent.click(await screen.findByRole("button", { name: "插入时间点" }));
    fireEvent.click(screen.getAllByRole("button", { name: /插入时间点$/ })[0]);
    const draft = screen.getByLabelText("新时间点名称");
    fireEvent.change(draft, { target: { value: "凭空多出来的一刻" } });

    pick(removeItem());
    const before = shape();
    fireEvent.click(screen.getByRole("button", { name: "确认创建" }));
    await settleWrites();
    expect(shape()).toEqual(before);
  });

  it("多选那一个选择器里的「新建时间点」：点了一笔没写出去", async () => {
    /*
      多选那一份（`MomentPicker`）在界面上只有一个入口——协作上下文卡的「取哪几刻的
      版本」，摆出它要先在上下文里放一张有时态的卡。这里照 `TreePicker.test.tsx` 那
      一份，从一个只会开它的小组件里打开，省掉那一整套铺陈；闸守的是同一件事。
    */
    current = null;
    const card: Tensed = {
      description: "初始描述",
      snapshots: { t1: "登场那一刻" },
      existsFrom: null,
      existsUntil: null,
    };
    function Opener() {
      const openPicker = usePicker();
      return (
        <button
          type="button"
          onClick={() =>
            openPicker({
              kind: "moments",
              title: "取哪几刻的版本",
              card,
              now: "t1",
              onPick: () => {},
            })
          }
        >
          开
        </button>
      );
    }
    render(
      <SessionProvider work={work}>
        <Probe />
        <PickerHost>
          <Opener />
        </PickerHost>
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "开" }));
    fireEvent.click(await screen.findByRole("button", { name: "插入时间点" }));
    fireEvent.click(screen.getAllByRole("button", { name: /插入时间点$/ })[0]);
    fireEvent.change(screen.getByLabelText("新时间点名称"), {
      target: { value: "凭空多出来的一刻" },
    });

    pick(removeItem());
    const before = shape();
    fireEvent.click(screen.getByRole("button", { name: "确认创建" }));
    await settleWrites();
    expect(shape()).toEqual(before);
  });
});

/* ==========================================================================
 * L7：世界观页（资料卡 + 关系卡）
 * ========================================================================== */

describe("正文抬头的章名", () => {
  /**
   * 章名平时显示在两处：侧栏章那一行、正文抬头。改名那一条两处都画（作者 10-05 的规矩：每一格的 diff 画在它平时显示的地方）。~~从前
   * 只有侧栏那一行画~~，抬头还是旧名（10-05 自查）。
   */
  it("改名：抬头那一行名字也画逐字 diff，和侧栏那一行同一份前后", () => {
    open("write");
    pick(renameItem);
    const heading = screen.getByRole("heading", { level: 1 });
    const title = heading.querySelector("[data-live-chapter-title]");
    expect(title, "抬头那一行名字没画 diff").not.toBeNull();
    expect(Array.from(title?.querySelectorAll('[data-diff="removed"]') ?? []).map((one) => one.textContent).join("")).toBe("纸");
    // 侧栏那一行同一份前后。
    expect(chapterRow("c3").querySelector('[data-diff="removed"]')?.textContent).toBe("纸");
    // 真实的名字一个字没改。
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.title).toBe("青绫纸");
  });

  it("改的是别的章：抬头这一章照旧是原名", () => {
    open("write");
    pick(
      item({
        id: "r2",
        kind: "chapter.rename",
        target: { chapterId: "c1" },
        payload: { chapterId: "c1", title: "入巡夜司" },
        base: { title: "入司" },
      }),
    );
    // 落点切到了 c1；手动切回 c3，抬头不该画 c1 那一条。
    act(() => session().setChapterId("c3"));
    expect(screen.getByRole("heading", { level: 1 }).querySelector("[data-live-chapter-title]")).toBeNull();
  });
});

describe("资料卡上的影子", () => {
  const editItem = () =>
    item({
      id: "me1",
      kind: "material.edit",
      target: { id: "m1" },
      payload: {
        materialId: "m1",
        before: { useWhen: "写值夜程序、报火旧例" },
        after: { useWhen: "写值夜程序、报火旧例与失火追责" },
      },
      base: { exists: true, before: { useWhen: "写值夜程序、报火旧例" } },
    });

  const addItem = () =>
    item({
      id: "ma1",
      kind: "material.add",
      target: {},
      payload: {
        materialId: "m9",
        title: "北衙内库出入册",
        body: "谁在哪一天领了纸。",
        useWhen: "追青绫纸来路时",
        afterId: "m1",
      },
    });

  /** 真实那几张资料卡，逐格。 */
  const realMaterials = () =>
    session()
      .planWork.materials.map((one) => `${one.id}/${one.title}/${one.useWhen}/${one.body}`)
      .sort();

  it("落点把人带到世界观页的资料那一格", () => {
    open("write");
    pick(editItem());
    expect(session().surface).toBe("world");
    expect(session().worldPane).toBe("material");
    expect(session().materialId).toBe("m1");
  });

  it("编辑：那一行上逐字 diff，真实那张卡一个字没改", () => {
    open("world");
    const before = realMaterials();
    pick(editItem());
    // 逐字 diff 把「写巡夜规矩时」和原来那一句拆成好几段，红绿都画在这一行上。
    expect(screen.getAllByText(/失火追责/).length).toBeGreaterThan(0);
    expect(realMaterials()).toEqual(before);
  });

  it("新增：落点后面一行绿影，真实的资料一张没多", () => {
    open("world");
    const before = realMaterials();
    pick(addItem());
    expect(document.querySelectorAll('[data-live-ghost="北衙内库出入册"]').length).toBeGreaterThan(
      0,
    );
    expect(realMaterials()).toEqual(before);
  });

  /**
   * 作者 2026-09-20：「现在live mode中，卡片的新增是有左侧是有显示新增了条目，但是
   * 点击条目后中间不显示新增出的卡片。」
   *
   * **先把他看见的那一幕原样钉下来**：左边那条绿影在（上一条已经证明了），点它之后
   * 中间那一栏要把这张**还没落库**的卡画出来。
   *
   * 判据分得开三种坏法，这是 CONTROL 点名要的：
   * - 点了没反应 → 中间还是原来那张（`m1` 的标题）；
   * - 点了但显示成空 → 中间一个标题框都没有；
   * - 点了但显示成别的卡 → 标题是别人的。
   * 所以断言直接问「中间那张卡的标题是不是提议里那个名字」，三种坏法各自落在不同的
   * 失败信息上。
   */
  it("点左边那条绿影：中间显示这张提议中的卡", () => {
    open("world");
    pick(addItem());

    const ghost = document.querySelector<HTMLElement>(
      '[data-live-ghost="北衙内库出入册"]',
    );
    expect(ghost, "左边那条绿影都不在，这一条问的不是作者报的那件事").not.toBeNull();

    fireEvent.click(ghost as HTMLElement);

    /*
      中间那一栏画的是**提议里那张卡**，内容来自提议而不是库里。
      三种坏法各落在不同的断言上：
      - 点了没反应 → 中间还是 `m1` 那张真卡（下面第一句：那张卡的输入框不该在）；
      - 显示成空 → 「提议新增」那块不在（第二句）；
      - 显示成别的卡 → 名字对不上（第三句）。
    */
    /*
      认 `[data-proposed-card]`，不按「提议新增」那四个字找：**绿影那一行上也有这四个
      字**（同一条提议在两处该长得像同一件事），裸找会撞上两个。
    */
    const middle = document.querySelector<HTMLElement>("[data-proposed-card]");
    expect(middle, "中间那一栏没有画出提议中的那张卡").not.toBeNull();
    expect(within(middle as HTMLElement).getByText("北衙内库出入册")).toBeInTheDocument();
    expect(within(middle as HTMLElement).getByText("追青绫纸来路时")).toBeInTheDocument();
    // 真卡那几个输入框让位了——这一刻中间不是 `m1`。
    expect(screen.queryByLabelText("参考资料标题")).toBeNull();
    // **只读**：提议中的卡上没有可写的口子（它还没进书里，写出去无处可落）。
    expect(
      (middle as HTMLElement).querySelectorAll("input, textarea"),
    ).toHaveLength(0);
    // 真实那几张资料一张没多——画出来不等于落库。
    expect(session().planWork.materials.some((one) => one.id === "m9")).toBe(false);
  });

  it("提议中的那张卡：正文、何时参考两框照样分段（带 pre-wrap）", () => {
    open("world");
    pick(
      item({
        id: "ma2",
        kind: "material.add",
        target: {},
        payload: {
          materialId: "m8",
          title: "火班旧例",
          body: "报火先报火班。\n火班到场再报巡夜司。\n夜禁不禁救火。",
          useWhen: "写报火程序时",
          afterId: "m1",
        },
      }),
    );
    fireEvent.click(document.querySelector('[data-live-ghost="火班旧例"]') as HTMLElement);
    const body = document.querySelector('[data-proposed-text="body"]') as HTMLElement;
    expect(body).toHaveClass("whitespace-pre-wrap");
    expect(body.textContent?.split("\n")).toHaveLength(3);
    expect(document.querySelector('[data-proposed-text="useWhen"]')).toHaveClass("whitespace-pre-wrap");
  });

  it("画着影子的时候资料那三格写不出去", async () => {
    open("world");
    pick(editItem());
    const before = realMaterials();
    fireEvent.change(screen.getByLabelText("参考资料标题"), { target: { value: "改掉的标题" } });
    fireEvent.change(screen.getByLabelText("参考资料正文"), { target: { value: "改掉的正文" } });
    await settleWrites();
    expect(realMaterials()).toEqual(before);
  });

  it("画着影子的时候「＋ 新建参考资料」点不出一张卡来", async () => {
    open("world");
    pick(editItem());
    const before = realMaterials();
    fireEvent.click(screen.getByRole("button", { name: /新建参考资料/ }));
    await settleWrites();
    expect(realMaterials()).toEqual(before);
  });
});

/**
 * 作者 2026-10-05（世界观 → 参考资料，live mode）：「左侧栏应该目前只显示标题与何时参考……所以在 live mode 的 diff中，左侧参考资料
 * 列表应该只显示标题与何时参考的diff。正文部分要显示正文的diff。并且不管是文本框（缩小）情况还是放大正文全屏情况，都应该有diff
 * 显示。」
 *
 * 一条同时改了标题、何时参考、正文的提议。~~**参考资料今天没有哪一类提议会改标题**（`material.edit` 只收正文和何时参考），所以从
 * 真的那一份落点（`liveTargetOf`）上补一格标题——画的那一层只认 `paint` 里有哪几格，不认是哪一类。~~ H 单（10-15）起 `material.edit`
 * 收标题，三格走真的判定层（`targetOf`）：补出来的那一格比真回包多一格，判定层哪天不交标题这一格，这里照样绿。
 */
describe("资料卡：每一格的 diff 画在它平时显示的地方", () => {
  const BODY = "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。";
  const NEW_BODY = "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。\n\n夜禁：鼓声绝，止行人。\n\n文官私第，非诏不得入。";
  const USE_WHEN = "写值夜程序、报火旧例";
  const NEW_USE_WHEN = "写值夜程序、报火旧例与失火追责";
  /** 三格：标题、何时参考、正文一起改（H 单起 `material.edit` 收标题；~~真的那两格之外补一格标题~~，理由见这一族抬头）。 */
  function threeFields(): LiveTarget {
    const before = { title: "唐代巡夜职掌摘录", body: BODY, useWhen: USE_WHEN };
    return targetOf(
      item({
        id: "me6",
        kind: "material.edit",
        target: { id: "m1" },
        payload: { materialId: "m1", before, after: { title: "唐代巡夜职掌辑录", body: NEW_BODY, useWhen: NEW_USE_WHEN } },
        base: { exists: true, before },
      }),
    );
  }
  const pickThree = () => act(() => session().toggleChangePreview(threeFields()));
  /** 左栏那一行（按资料 id 认）。 */
  const row = (id = "m1") => {
    const found = document.querySelector<HTMLElement>(`[data-material-row="${id}"]`);
    if (found === null) throw new Error(`资料 ${id} 那一行不在左栏`);
    return found;
  };
  /** 一块地方里增 / 删的那几段，按屏幕先后连起来。 */
  const marked = (root: Element, kind: "added" | "removed") =>
    Array.from(root.querySelectorAll(`[data-diff="${kind}"]`))
      .map((one) => one.textContent)
      .join("");

  /*
    ~~左栏那一行：标题、何时参考各自原位画 diff~~——作者 11-15（导航3）：参考资料每行压成一行，「何时参考」挪进鼠标停上去的提示（那一行的 `title`）。
    行上只剩名字那一格画 diff；何时参考的 diff 画在右边详情那一框里（规矩同 `LiveCell`：行上只画它平时显示的那几格）。
  */
  it("左栏那一行（一行）：名字原位画 diff；何时参考不在这一行（进了悬停提示），它的 diff 在详情里；正文里的字一个都不在这一行", () => {
    open("world");
    pickThree();
    const line = row();
    // 标题那一格：「摘」删、「辑」增，画在名字的位置上。
    // ~~`.font-medium`~~：作者 11-14 批的左侧导航换了这一行的样子（选中才加粗），认那一格自己的记号（同下面何时参考那一格）。
    const title = line.querySelector("[data-material-title-line]");
    expect(title, "名字那一格不在").not.toBeNull();
    expect(marked(title as Element, "removed")).toBe("摘");
    expect(marked(title as Element, "added")).toBe("辑");
    // 何时参考：~~还是那一行，换成它的逐字 diff~~——不在这一行上了（进了 `title`），逐字 diff 画在详情那一框里。
    expect(line.querySelector("[data-material-use-when-line]")).toBeNull();
    expect(line.getAttribute("title")).toMatch(/^何时参考：/);
    const detailUseWhen = document.querySelector("[data-live-material-use-when]");
    expect(detailUseWhen, "详情里何时参考那一框不在").not.toBeNull();
    expect(marked(detailUseWhen as Element, "added")).toBe("与失火追责");
    // 正文：改前、改后哪一截都不在这一行上（底色和「改动」标记照旧说「这一条被动了」）。
    for (const words of ["街使巡行", "金吾", "非诏不得入", "夜禁", "鼓声绝"]) {
      expect(line.textContent).not.toContain(words);
    }
    expect(line.className).toContain("bg-(color:--c-fdf7ec)");
    // 这一行显示的那一格（名字）画了红绿，不再多一句「改动」。
    expect(within(line).queryByText("改动")).toBeNull();
  });

  it("只改了正文：那一行有底色和「改动」，正文里的字一个都不在这一行", () => {
    open("world");
    pick(
      item({
        id: "me5",
        kind: "material.edit",
        target: { id: "m1" },
        payload: { materialId: "m1", before: { body: BODY }, after: { body: NEW_BODY } },
        base: { exists: true, before: { body: BODY } },
      }),
    );
    const line = row();
    expect(line.className).toContain("bg-(color:--c-fdf7ec)");
    // 同设定卡那一行：选中那一套的白底不叠上来。
    expect(line.className).not.toMatch(/(^|\s)bg-white(\s|$)/);
    expect(within(line).getByText("改动")).toBeInTheDocument();
    expect(line.querySelector("[data-diff]")).toBeNull();
    for (const words of ["夜禁", "鼓声绝"]) expect(line.textContent).not.toContain(words);
  });

  it("详情：何时参考那一框、正文那一框各画各的 diff，都打不进字", () => {
    open("world");
    pickThree();
    const useWhen = document.querySelector("[data-live-material-use-when]");
    expect(useWhen, "详情里何时参考那一框没画 diff").not.toBeNull();
    expect(marked(useWhen as Element, "added")).toBe("与失火追责");
    expect(useWhen?.textContent).not.toContain("夜禁");
    const body = document.querySelector("[data-live-material-body]");
    expect(body, "详情里正文那一框没画 diff").not.toBeNull();
    // 中间插一段、末一句另起一段：只加不删。逐字 diff 按「含哪几个字」问（两边都有的标点算没动）。
    expect(marked(body as Element, "removed")).toBe("");
    expect(marked(body as Element, "added")).toContain("夜禁");
    expect(marked(body as Element, "added")).toContain("鼓声绝");
    expect(body?.textContent).not.toContain("失火追责");
    // 标题那一格也换成了 diff。
    expect(marked(document.querySelector("[data-live-material-title]") as Element, "added")).toBe("辑");
    // 三格都没有可写的口子了（diff 期间锁着，要改得先采纳）。
    expect(screen.queryByLabelText("参考资料标题")).toBeNull();
    expect(screen.queryByLabelText("何时参考")).toBeNull();
    expect(screen.queryByLabelText("参考资料正文")).toBeNull();
  });

  it("放大全屏：正文照样画 diff，编辑器不在", () => {
    open("world");
    pickThree();
    fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
    const doc = screen.getByRole("region", { name: "参考资料正文文档" });
    const preview = within(doc).getByRole("article", { name: "正文预览" });
    expect(marked(preview, "added")).toContain("夜禁");
    expect(marked(preview, "added")).toContain("鼓声绝");
    expect(marked(preview, "removed")).toBe("");
    expect(within(doc).queryByRole("textbox")).toBeNull();
  });

  it("只改了何时参考：正文那一框照旧是文本框（没改的格不换）", () => {
    open("world");
    pick(
      item({
        id: "me4",
        kind: "material.edit",
        target: { id: "m1" },
        payload: { materialId: "m1", before: { useWhen: USE_WHEN }, after: { useWhen: NEW_USE_WHEN } },
        base: { exists: true, before: { useWhen: USE_WHEN } },
      }),
    );
    expect(document.querySelector("[data-live-material-use-when]")).not.toBeNull();
    expect(document.querySelector("[data-live-material-body]")).toBeNull();
    expect(screen.getByLabelText("参考资料正文")).toHaveAttribute("readonly");
  });

  /**
   * 作者 10-05 又一句：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里，可读性极差。」正文那一框分三段、加上的两处换行
   * 各有一枚绿「↵」；左栏何时参考那一行带着 pre-wrap（照旧一行，行内的换行算数）。jsdom 里认类名，计算样式在 e2e 里量。
   */
  it("换行：正文那一框分三段、加上的换行各有记号；何时参考那一框带 pre-wrap（~~左栏那一行~~：11-15 起进了悬停提示）", () => {
    open("world");
    pickThree();
    const body = document.querySelector("[data-live-material-body]") as HTMLElement;
    expect(body).toHaveClass("whitespace-pre-wrap");
    expect(body.querySelectorAll('[data-newline="added"]')).toHaveLength(4);
    const copy = body.cloneNode(true) as HTMLElement;
    for (const mark of copy.querySelectorAll("[data-newline]")) mark.remove();
    expect(copy.textContent?.split(/\n+/)).toEqual(["夜漏尽，街使巡行。火起则先告左右巡，再告金吾。", "夜禁：鼓声绝，止行人。", "文官私第，非诏不得入。"]);
    expect(document.querySelector("[data-live-material-use-when]")).toHaveClass("whitespace-pre-wrap");
    // ~~左栏何时参考那一行带 pre-wrap~~：作者 11-15 起那一行不在左栏上了（进了悬停提示），只剩详情那一框。
    expect(row().querySelector("[data-material-use-when-line]")).toBeNull();
    expect(document.querySelector("[data-live-material-title]")).toHaveClass("whitespace-pre-wrap");
  });

  it("侧栏那一条说的是另一份资料：正开着的这一份上一格都不换", () => {
    open("world");
    act(() => session().setMaterialId("m2"));
    pickThree();
    // 落点把人带回 m1；手动切到 m2 之后，m2 的详情上不该有 m1 的 diff。
    act(() => session().setMaterialId("m2"));
    expect(document.querySelector("[data-live-material-body]")).toBeNull();
    expect(document.querySelector("[data-live-material-use-when]")).toBeNull();
  });
});

describe("关系卡上的影子", () => {
  const addItem = () =>
    item({
      id: "ra1",
      kind: "relation.add",
      target: { a_id: "k1", b_id: "k2" },
      payload: { id: "rel9", type: "", value: "隶属", description: "受其旧例约束。", directed: true },
    });

  const removeItem = () =>
    item({
      id: "rr1",
      kind: "relation.remove",
      target: { id: "rel1" },
      payload: {},
      base: { exists: true, a_id: "k1", b_id: "k5", type: "怀疑" },
    });

  const realRelations = () =>
    session()
      .planWork.relations.map((one) => `${one.id}/${one.aId}/${one.bId}/${one.type}`)
      .sort();

  it("新建：绿影上写的是两端**现在**的名字，真实的关系一条没多", () => {
    open("world");
    const before = realRelations();
    pick(addItem());
    /*
      判定层那两格给的是 id（`a_id: "k1"`）。照抄上去屏幕上会是一行「k1 隶属 k2」，
      所以这一行的两端是去书里查的。
    */
    expect(
      document.querySelectorAll('[data-live-ghost="沈砚 —隶属→ 巡夜司"]').length,
    ).toBeGreaterThan(0);
    expect(realRelations()).toEqual(before);
  });

  it("删除：落点是关系那一栏，红影画在那张卡的抬头上，真实的关系一条没少", () => {
    open("world");
    const before = realRelations();
    pick(removeItem());
    // `relation.remove` 的落点是这一条关系自己那一栏（`settingView: "relation"`）。
    expect(session().settingView).toBe("relation");
    expect(session().relationId).toBe("rel1");
    expect(screen.getAllByText("要删掉").length).toBeGreaterThan(0);
    expect(realRelations()).toEqual(before);
  });

  it("删除：翻到两端任一张概念卡，关系那一段上也是同一份红影", () => {
    open("world");
    pick(removeItem());
    // 一条关系不归任何一端所有，两端的卡上都要看得见（`RelationSection` 抬头）。
    for (const cardId of ["k1", "k5"]) {
      act(() => {
        session().setSettingView("concept");
        session().setConceptId(cardId);
      });
      expect(screen.getAllByText("要删掉").length).toBeGreaterThan(0);
    }
  });

  it("画着影子的时候「＋ 新建关系」开不出选择器来", async () => {
    open("world");
    // 那颗按钮长在概念卡的关系那一段上，所以用落在概念卡的那一条（新建关系落 a 端）。
    pick(addItem());
    const before = realRelations();
    fireEvent.click(screen.getByRole("button", { name: /新建关系/ }));
    await settleWrites();
    // 闸在开框之前：框都不该出来，更不该多出一条关系。
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(realRelations()).toEqual(before);
  });

  it("画着影子的时候「删除条目」点了连确认框都不弹", async () => {
    /*
      判据是**确认框弹没弹**：这一刀先摆确认框，jsdom 里 `confirm` 默认回 `undefined`，
      不桩的话锁着和没锁着屏幕上一模一样（上一单在「删故事线」「全部删除」上各栽过
      一次）。桩成 `true` 之后两件一起断。
    */
    open("world");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    pick(removeItem());
    const before = realRelations();
    /*
      ~~右栏那颗「删除条目」~~ 2026-09-20 搬到了每一行自己身上（作者让增删移到最左
      那一列）。闸没变：判据仍然只有 `session.liveLocked` 一个，摆在确认框之前。
    */
    fireEvent.click(
      screen.getAllByRole("button", { name: /^删除 / })[0],
    );
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    expect(realRelations()).toEqual(before);
    confirm.mockRestore();
  });
});

/* ==========================================================================
 * L7：卡面版本、登场退场、写作守则
 * ========================================================================== */

describe("卡面上的影子", () => {
  /** 「沈砚」那张卡在 `t3` 那一刻有自己的一版（夹具 `concept:k1@t3`）。 */
  const describeItem = () =>
    item({
      id: "cd1",
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: "巡夜司夜官，肩上带伤。" },
      base: {
        exists: true,
        kind: "concept",
        id: "k1",
        at: "t3",
        description: "巡夜司夜官，已受伤。",
      },
    });

  const existenceItem = () =>
    item({
      id: "ce1",
      kind: "card.existence",
      target: { kind: "concept", id: "k1" },
      payload: { exists_from: "t2" },
      base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    });

  const realCards = () =>
    session()
      .planWork.concepts.map(
        (one) =>
          `${one.id}/${one.existsFrom ?? "-"}/${one.existsUntil ?? "-"}/${JSON.stringify(one.snapshots)}`,
      )
      .sort();

  it("改描述：落到**提议说的那一刻**，不是作者现在停的那一刻", () => {
    open("world");
    // 作者此刻停在别处；提议说的是 `t3` 那一版。
    act(() => session().setWorldTimeId("t1"));
    pick(describeItem());
    expect(session().surface).toBe("world");
    expect(session().conceptId).toBe("k1");
    expect(session().worldTimeId).toBe("t3");
  });

  it("改描述：候选那一块照样分段（带 pre-wrap），加上的换行有记号", () => {
    open("world");
    pick(
      item({
        id: "cd2",
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "巡夜司夜官。\n肩上带伤，三年前在北衙抄档。" },
        base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "巡夜司夜官，已受伤。" },
      }),
    );
    const block = document.querySelector("[data-live-card-text]") as HTMLElement;
    expect(block).toHaveClass("whitespace-pre-wrap");
    expect(block.querySelectorAll('[data-newline="added"]').length).toBeGreaterThan(0);
  });

  /*
    ~~改描述：候选另铺一块，真实那一块照旧画着作者的字~~——作者 10-15：「现在上面有diff细节，下面又有之前的原文，冗余了……删去下面的文本框。」
    diff 那一块画在文本框的位置上，文本框不画；作品里那一版照旧没动（提议的字照旧不进作品，合成一块作者会以为已经改了）。
  */
  it("改描述：diff 那一块画在文本框的位置上，文本框和说它那一版的那一行都不画；作品里那一版没动", () => {
    open("world");
    const before = realCards();
    pick(describeItem());
    const block = document.querySelector("[data-live-card-text]");
    expect(block).not.toBeNull();
    expect(block?.textContent).toContain("肩上带伤");
    expect(screen.queryByLabelText("描述")).toBeNull();
    // `t3` 是沈砚自己的一版：平时文本框下面是「更新 · 删除当前版本」、再下面「对照上一版」，说的都是文本框那一版。
    expect(screen.queryByRole("button", { name: "删除当前版本" })).toBeNull();
    expect(screen.queryByText(/^对照上一版/)).toBeNull();
    // 没改的照常：登场 / 退场两颗钮。
    expect(screen.getByLabelText("登场时间")).toBeInTheDocument();
    expect(screen.getByLabelText("退场时间")).toBeInTheDocument();
    expect(session().planWork.concepts.find((one) => one.id === "k1")?.snapshots["t3"]).not.toContain("肩上带伤");
    expect(realCards()).toEqual(before);
  });

  /*
    ~~改登场退场：那一行下面画前后~~——作者 10-15 起画在改了的那一头那颗钮的位置上，那颗钮不画；没改的那一头照常是钮。
  */
  it("改登场：登场那一头画前后（初始 划掉、名册被点 绿），那颗钮不画；退场那颗照常；作品没动，也不跳时间轴", () => {
    open("world");
    const before = realCards();
    pick(existenceItem());
    // 在场区间是一整条线，不是某一刻——落点是这张卡，不是时间轴（prd「范围细则」）。
    expect(session().surface).toBe("world");
    expect(session().worldPane).toBe("setting");
    const from = document.querySelector('[data-live-existence="existsFrom"]');
    expect(from?.querySelector('[data-diff="removed"]')?.textContent).toBe("初始");
    expect(from?.querySelector('[data-diff="added"]')?.textContent).toBe("名册被点");
    expect(screen.queryByLabelText("登场时间")).toBeNull();
    expect(screen.getByLabelText("退场时间")).toHaveTextContent("结束");
    expect(document.querySelector('[data-live-existence="existsUntil"]')).toBeNull();
    expect(document.querySelector("[data-live-card-other]")).toBeNull();
    expect(realCards()).toEqual(before);
  });

  /**
   * 设定卡列表那一行（CONTROL 10-05：「设定卡列表那一行补上『被动了』的底色……和资料那一行一致」）。描述、登场退场都不画在这一行上
   * （那几格在卡面上），行上就是底色加一句「改动」。
   */
  const settingRow = (id: string) => {
    const row = document.querySelector<HTMLElement>(`[data-setting-row="${id}"]`);
    if (row === null) throw new Error(`设定卡 ${id} 那一行不在列表上`);
    return row;
  };

  it("改描述：设定卡那一行有底色和「改动」，那一行上不多一个改的字", () => {
    open("world");
    pick(describeItem());
    const row = settingRow("k1");
    expect(row.dataset.liveMark).toBe("changed");
    expect(row.className).toContain("bg-(color:--c-fdf7ec)");
    // 落点选中的就是这一张：选中那一套的白底不许叠上来（样式表里它排在后面，真浏览器里会盖掉底色，e2e 量过）。
    expect(row.className).not.toMatch(/(^|\s)bg-white(\s|$)/);
    expect(within(row).getByText("改动")).toBeInTheDocument();
    expect(row.querySelector("[data-diff]")).toBeNull();
    expect(row.textContent).not.toContain("肩上带伤");
  });

  it("改登场退场：设定卡那一行有底色和「改动」", () => {
    open("world");
    pick(existenceItem());
    const row = settingRow("k1");
    expect(row.dataset.liveMark).toBe("changed");
    expect(row.className).toContain("bg-(color:--c-fdf7ec)");
    expect(within(row).getByText("改动")).toBeInTheDocument();
  });

  it("别的设定卡那一行照原样", () => {
    open("world");
    pick(describeItem());
    for (const row of Array.from(document.querySelectorAll<HTMLElement>("[data-setting-row]"))) {
      if (row.dataset.settingRow === "k1") continue;
      expect(row.dataset.liveMark, `${row.textContent} 那一行也挂了记号`).toBeUndefined();
      expect(row.textContent).not.toContain("改动");
    }
  });

  /*
    作者 10-15 起改了的那一格只画 diff、没有控件，所以每道闸**在没被这一条改到的时候试**：改描述那一条亮着时试登场 / 退场两颗钮（描述那一格
    没有文本框了），改登场那一条亮着时试文本框、「删除当前版本」和退场那颗钮。~~一条「改描述」里四样一起试~~。两条分开起：同一次 live 里先看过的
    那一条照旧浅浅画着（走过的那一层），它改的那一格也只画 diff。
  */
  it("画着影子的时候登场退场写不出去（改描述那一条亮着：描述只画 diff，两颗钮照常在、锁着）", async () => {
    open("world");
    act(() => session().setWorldTimeId("t3"));
    const before = realCards();
    pick(describeItem());
    expect(screen.queryByLabelText("描述")).toBeNull();
    /*
      **两颗都要点。** 头一版只点了「登场时间」，于是「退场时间」那道闸拆掉照样绿
      （CONTROL 2026-09-18 抽查同一类问题抓到的）。两颗开的都是时间选择器：闸在开框
      之前，框都不该出来。
    */
    fireEvent.click(screen.getByLabelText("登场时间"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByLabelText("退场时间"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await settleWrites();
    expect(realCards()).toEqual(before);
  });

  it("画着影子的时候描述、删当前版本、退场写不出去（改登场那一条亮着：这几样没被它改到，照常在、锁着）", async () => {
    open("world");
    act(() => session().setWorldTimeId("t3"));
    const before = realCards();
    pick(existenceItem());
    expect(screen.queryByLabelText("登场时间")).toBeNull();
    // `t3` 是沈砚自己的一版：文本框能写、「删除当前版本」在——锁着时都发不出去。
    fireEvent.change(screen.getByLabelText("描述"), { target: { value: "改掉的描述" } });
    fireEvent.click(screen.getByRole("button", { name: "删除当前版本" }));
    fireEvent.click(screen.getByLabelText("退场时间"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await settleWrites();
    expect(realCards()).toEqual(before);
  });
});

describe("写作守则", () => {
  const ruleItem = () =>
    item({
      id: "wr1",
      kind: "writing.rule.add",
      target: {},
      payload: { ruleId: "rule9", text: "别用比喻堆砌" },
    });

  const realRules = () =>
    session()
      .planWork.writingRules.map((one) => `${one.id}/${one.text}/${one.enabled}`)
      .sort();

  /** 设置页上「设置分类」那一列里亮着的是哪一类（`data-settings-category`）；不在设置页上是 `null`。 */
  const settingsOn = () =>
    document.querySelector("[data-settings-category][aria-current='page']")?.getAttribute("data-settings-category") ?? null;

  /*
    ~~打开设置框并落到「写作守则」那一栏~~——作者 11-15「设置也做成全局页面吧」：设置是图标栏里的一页。落点换成：**换到设置页、落在「写作守则」那一类，
    不弹框**；原来那一页（`surface`）不动，设置页是叠在它上面的那一页（`session.page`），离开设置页回到的还是它。
  */
  it("落点：换到设置页并落到「写作守则」那一类，不弹框；原来那一页不动", () => {
    open("world");
    pick(ruleItem());
    expect(session().surface).toBe("world");
    expect(session().page).toBe("settings");
    expect(session().settingsCategory).toBe("rules");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(settingsOn()).toBe("rules");
    expect(railButton("设置")).toHaveAttribute("aria-current", "page");
  });

  it("设置页叠在原来那一页上：从创作页点进来，离开设置页回到的是创作页", () => {
    /*
      **判据必须从别的页起步。** 从世界观页起步断言「还在世界观页」两头结论一样——
      插一句 `setSurface("world")` 进去照样绿（CONTROL 2026-09-18 拆出来的洞）。
      ~~prd 那句「设置框不算一个页面」~~：设置现在是一页（作者 11-15），问的换成「叠在原来那一页上、离开回到原来那一页」。
    */
    open("write");
    pick(ruleItem());
    expect(session().surface).toBe("write");
    expect(session().page).toBe("settings");
    act(() => session().closeSettings());
    expect(session().page).toBe("write");
  });

  /*
    跟着 live 走（CONTROL 10-15；~~框~~ 11-15 起是设置页）：下一处还在设置页里，留在设置页；不在，离开设置页、照常换页；退出 live，回到 ↗ 之前那一页。
  */
  it("跟着 live 走：换到一条不在设置页里的（改章名），离开设置页、照常落到那一处；再落回守则，又换到设置页", () => {
    open("world");
    pick(ruleItem());
    expect(session().page).toBe("settings");
    pick(renameItem);
    expect(session().settingsCategory).toBeNull();
    expect(session().page).not.toBe("settings");
    expect(document.querySelector("[data-settings-page]")).toBeNull();
    pick(ruleItem());
    expect(session().page).toBe("settings");
    expect(settingsOn()).toBe("rules");
  });

  it("退出 live：离开 live 换去的设置页，回到原来那一页", () => {
    open("plan");
    pick(ruleItem());
    expect(session().page).toBe("settings");
    act(() => session().liveExit());
    expect(session().settingsCategory).toBeNull();
    expect(document.querySelector("[data-settings-page]")).toBeNull();
    expect(session().page).toBe("plan");
    expect(session().surface).toBe("plan");
  });

  it("那一栏里把新守则画成绿影，真实的守则一条没多", () => {
    open("world");
    const before = realRules();
    pick(ruleItem());
    expect(document.querySelectorAll('[data-live-ghost="别用比喻堆砌"]').length).toBeGreaterThan(0);
    expect(realRules()).toEqual(before);
  });

  /*
    F 单（作者 10-15）：AI 改一条守则的正文 / 停用启用 / 删，落在这一栏那一条那一行上原地画。改的那一格只画 diff、原控件不画（作者 10-15，
    fe-card-diff-no-dup 那条规矩）。先自己加一条守则（live 亮起来之前），提议指着它。
  */
  const seedRule = async (text: string) => {
    let id = "";
    await act(async () => {
      id = session().insertWritingRule(text);
    });
    await settleWrites();
    return id;
  };
  const ruleRow = (id: string) => {
    const found = document.querySelector<HTMLElement>(`[data-rule-row="${id}"]`);
    if (found === null) throw new Error(`守则 ${id} 那一行不在`);
    return found;
  };
  const RULE_TEXT = "对话多一点，别大段描写心理。";
  const ruleEdit = (id: string, before: Record<string, unknown>, after: Record<string, unknown>) =>
    item({
      id: "wre1",
      kind: "writing.rule.edit",
      target: { ruleId: id },
      payload: { ruleId: id, before, after },
      base: { exists: true, text: RULE_TEXT, enabled: true },
    });

  it("F 单 · 改守则正文：那一条正文那一框换成逐字 diff、不是输入框；启用那颗勾照旧（没改的格不换）", async () => {
    open("world");
    const id = await seedRule(RULE_TEXT);
    pick(ruleEdit(id, { text: RULE_TEXT }, { text: "对话多一点，心理一句带过。" }));
    const row = ruleRow(id);
    expect(row).toHaveAttribute("data-live-mark", "changed");
    const text = row.querySelector("[data-live-rule-text]");
    expect(text, "正文那一框没画 diff").not.toBeNull();
    expect(text!.querySelectorAll('[data-diff="added"]').length).toBeGreaterThan(0);
    expect(text!.querySelectorAll('[data-diff="removed"]').length).toBeGreaterThan(0);
    expect(within(row).queryByRole("textbox")).toBeNull();
    expect(within(row).getByLabelText("启用第 1 条写作守则")).toBeInTheDocument();
    expect(within(row).queryByText("改动")).toBeNull();
  });

  it("F 单 · 停用：启用那颗勾换成整格「是 → 否」，正文那一框照旧", async () => {
    open("world");
    const id = await seedRule(RULE_TEXT);
    pick(ruleEdit(id, { enabled: true }, { enabled: false }));
    const row = ruleRow(id);
    const enabled = row.querySelector("[data-live-rule-enabled]");
    expect(enabled, "启用那一格没画前后").not.toBeNull();
    expect([...enabled!.querySelectorAll('[data-diff="removed"]')].map((one) => one.textContent)).toEqual(["是"]);
    expect([...enabled!.querySelectorAll('[data-diff="added"]')].map((one) => one.textContent)).toEqual(["否"]);
    expect(within(row).queryByLabelText("启用第 1 条写作守则")).toBeNull();
    expect(within(row).getByLabelText("第 1 条写作守则")).toBeInTheDocument();
  });

  it("F 单 · 删守则：那一行罩红、行尾「要删掉」，真实的守则一条没少", async () => {
    open("world");
    const id = await seedRule(RULE_TEXT);
    const before = realRules();
    pick(
      item({
        id: "wrr1",
        kind: "writing.rule.remove",
        target: { ruleId: id },
        payload: { ruleId: id },
        base: { exists: true, text: RULE_TEXT, enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null },
      }),
    );
    const row = ruleRow(id);
    expect(row).toHaveAttribute("data-live-mark", "removed");
    expect(within(row).getByText("要删掉")).toBeInTheDocument();
    expect(realRules()).toEqual(before);
  });

  it("画着影子的时候那一栏写不出去", async () => {
    open("world");
    // 先自己加一条，好有一行可以改（这一步在 live 亮起来之前做）。
    await act(async () => {
      session().insertWritingRule("先有的一条");
    });
    await settleWrites();
    pick(ruleItem());
    const before = realRules();
    fireEvent.change(screen.getByLabelText("第 1 条写作守则"), {
      target: { value: "改掉的守则" },
    });
    fireEvent.click(screen.getByLabelText("启用第 1 条写作守则"));
    fireEvent.click(screen.getByLabelText("删除第 1 条写作守则"));
    await settleWrites();
    expect(realRules()).toEqual(before);
  });
});

/* ==========================================================================
 * L7 返修：加了闸却没造出判据的那几处
 * ========================================================================== */

/**
 * CONTROL 2026-09-18 在游离检出里核出七个洞：五道闸、点卡那一档、落格的时刻那一格，
 * 拆掉之后全量 3411 条一条都不红。点卡那一档补在 `ChangeListPanel.test.tsx` 里
 * （那一支住在面板上），其余六条在这里。
 */
describe("世界观页 · 补齐没有判据的那几道闸", () => {
  const relationRemove = () =>
    item({
      id: "rr9",
      kind: "relation.remove",
      target: { id: "rel1" },
      payload: {},
      base: { exists: true, a_id: "k1", b_id: "k5", type: "怀疑" },
    });

  const materialEdit = () =>
    item({
      id: "me9",
      kind: "material.edit",
      target: { id: "m1" },
      payload: {
        materialId: "m1",
        before: { useWhen: "写值夜程序、报火旧例" },
        after: { useWhen: "写值夜程序、报火旧例与失火追责" },
      },
      base: { exists: true, before: { useWhen: "写值夜程序、报火旧例" } },
    });

  /** 关系逐格，**带 `directed`**：改方向不改别的格，只比 id / 两端 / 类型看不出来。 */
  const realRelations = () =>
    session()
      .planWork.relations.map(
        (one) => `${one.id}/${one.aId}/${one.bId}/${one.type}/${one.directed}`,
      )
      .sort();

  const realMaterials = () =>
    session()
      .planWork.materials.map((one) => `${one.id}/${one.title}/${one.useWhen}/${one.body}`)
      .sort();

  const realConcepts = () =>
    session()
      .planWork.concepts.map((one) => `${one.id}/${one.title}`)
      .sort();

  /** 「沈砚」那张卡的描述：落点是世界观页、设定卡 `k1`，画着影子。 */
  const conceptDescribe = () =>
    item({
      id: "cd9",
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: "巡夜司夜官，肩上带伤。" },
      base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "巡夜司夜官，已受伤。" },
    });

  /** 设定卡的抬头两格（类型、标题），逐张。 */
  const conceptHeads = () =>
    session()
      .planWork.concepts.map((one) => `${one.id}/${one.type}/${one.title}`)
      .sort();

  // ~~「设定类型」~~：作者 10-06 起那一格是「分类」（`CategoryField`，回车 / 失焦才定）。
  it("设定标题、分类：两格只读，敲进去一个字都不落、回车也定不下来（同关系那几格）", async () => {
    open("world");
    pick(conceptDescribe());
    expect(session().conceptId).toBe("k1");
    const before = conceptHeads();
    for (const label of ["设定标题", "分类"]) {
      expect(screen.getByLabelText(label)).toHaveAttribute("readonly");
      fireEvent.change(screen.getByLabelText(label), { target: { value: "改掉的" } });
      fireEvent.keyDown(screen.getByLabelText(label), { key: "Enter" });
      fireEvent.blur(screen.getByLabelText(label));
    }
    // 锁着的时候分类那一格也不摊开清单（挑一项就是一笔写入）。
    fireEvent.focus(screen.getByLabelText("分类"));
    expect(screen.queryByRole("listbox", { name: "分类清单" })).toBeNull();
    await settleWrites();
    expect(conceptHeads()).toEqual(before);
  });

  it("设定标题、分类：没锁的时候照常改", async () => {
    open("world");
    act(() => {
      session().setConceptId("k1");
      session().setSettingView("concept");
    });
    expect(session().liveLocked).toBe(false);
    expect(screen.getByLabelText("设定标题")).not.toHaveAttribute("readonly");
    fireEvent.change(screen.getByLabelText("设定标题"), { target: { value: "改掉的标题" } });
    fireEvent.change(screen.getByLabelText("分类"), { target: { value: "改掉的类型" } });
    fireEvent.keyDown(screen.getByLabelText("分类"), { key: "Enter" });
    await settleWrites();
    expect(conceptHeads()).toContain("k1/改掉的类型/改掉的标题");
  });

  // ~~「关系类型」~~：作者 10-06 分成分类、值两格。
  it("关系的分类、值：敲进去一个字都不落", async () => {
    open("world");
    pick(relationRemove());
    const before = realRelations();
    const values = () => session().planWork.relations.map((one) => `${one.id}/${one.value}`).sort();
    const valuesBefore = values();
    fireEvent.change(screen.getByLabelText("分类"), { target: { value: "敌对" } });
    fireEvent.keyDown(screen.getByLabelText("分类"), { key: "Enter" });
    // 值在箭头上就地改（作者 10-07；~~「值」那一格~~）：锁着的时候那一格只是一行字，没有按钮可点、进不了编辑。
    expect(screen.queryByRole("button", { name: /^关系的值/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "关系的值" })).toBeNull();
    await settleWrites();
    expect(realRelations()).toEqual(before);
    expect(values()).toEqual(valuesBefore);
  });

  it("关系方向：点了不翻面", async () => {
    open("world");
    pick(relationRemove());
    const before = realRelations();
    fireEvent.click(screen.getByLabelText("关系方向"));
    await settleWrites();
    expect(realRelations()).toEqual(before);
  });

  it("资料卡「何时参考」：敲进去一个字都不落", async () => {
    open("world");
    /*
      ~~`pick(materialEdit())`~~：那一条改的就是何时参考，10-05 起那一框整块换成了 diff（作者：「正文部分要显示正文的diff」，何时参考同理），
      这里就没有框可敲了。换一条只改正文的：何时参考那一框还在、照旧锁着——这一条要问的正是它。
    */
    pick(
      item({
        id: "me8",
        kind: "material.edit",
        target: { id: "m1" },
        payload: {
          materialId: "m1",
          before: { body: "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。" },
          after: { body: "夜漏尽，街使巡行。" },
        },
        base: { exists: true, before: { body: "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。" } },
      }),
    );
    const before = realMaterials();
    fireEvent.change(screen.getByLabelText("何时参考"), { target: { value: "改掉的提示" } });
    await settleWrites();
    expect(realMaterials()).toEqual(before);
  });

  it("「＋ 新建设定」：点不出一张卡来", async () => {
    open("world");
    pick(relationRemove());
    const before = realConcepts();
    fireEvent.click(screen.getByRole("button", { name: /新建设定/ }));
    await settleWrites();
    expect(realConcepts()).toEqual(before);
  });

  it("「删除资料」：点了连确认框都不弹", async () => {
    /*
      判据是**确认框弹没弹**：这一刀先摆确认框，jsdom 里 `confirm` 默认回 `undefined`，
      不桩的话锁着和没锁着屏幕上一模一样。桩成 `true` 之后两件一起断。
    */
    open("world");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    pick(materialEdit());
    const before = realMaterials();
    fireEvent.click(
      screen.getAllByRole("button", { name: /^删除 / })[0],
    );
    await settleWrites();
    expect(confirm).not.toHaveBeenCalled();
    expect(realMaterials()).toEqual(before);
    confirm.mockRestore();
  });
});

describe("世界观页 · 落格的那一刻", () => {
  it("提议说哪一刻就落哪一刻", () => {
    open("world");
    act(() => session().setWorldTimeId("t1"));
    pick(
      item({
        id: "cd9",
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "巡夜司夜官，肩上带伤。" },
        base: {
          exists: true,
          kind: "concept",
          id: "k1",
          at: "t3",
          description: "巡夜司夜官，已受伤。",
        },
      }),
    );
    expect(session().worldTimeId).toBe("t3");
  });

  it("侧栏那一条说的是另一张卡时，正开着的这一张上一块都不画", () => {
    /*
      两支「不落在列表上」的出口（`liveValueOf` / `liveFieldsOf`）**按 `subject` 认卡**。
      去掉那一比，作者正开着的那张卡上会出现另一张卡的描述对照，而两边都不报错
      （CONTROL 2026-09-18 拆掉它跑全量 3418 条一条没红）。
    */
    open("world");
    pick(
      item({
        id: "cd8",
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "巡夜司夜官，肩上带伤。" },
        base: {
          exists: true,
          kind: "concept",
          id: "k1",
          at: "t3",
          description: "巡夜司夜官，已受伤。",
        },
      }),
    );
    expect(document.querySelector("[data-live-card-text]")).not.toBeNull();
    // 作者自己翻到另一张卡：那一条说的不是它，什么都不该画。
    act(() => session().setConceptId("k2"));
    expect(document.querySelector("[data-live-card-text]")).toBeNull();
  });

  it("不指定时刻的那一条：作者原来停在哪一刻，还停在哪一刻", () => {
    /*
      **`undefined` 和 `null` 是两回事**（`LivePlace` 上那一段）：`undefined` 是「这一条
      不指定时刻，别动作者停的地方」，`null` 是「初始那一份」。写成 `?? null` 两者就
      合并了——作者停在 `t1` 上点一条「改登场退场」，屏幕当场跳回初始那一版，而那一条
      提议跟时刻毫无关系。
    */
    open("world");
    act(() => session().setWorldTimeId("t1"));
    pick(
      item({
        id: "ce9",
        kind: "card.existence",
        target: { kind: "concept", id: "k1" },
        payload: { exists_from: "t2" },
        base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
      }),
    );
    expect(session().worldTimeId).toBe("t1");
  });
});

/* ==========================================================================
 * L8：跨页的整本写入口
 * ========================================================================== */

/**
 * 导入包 / 还原历史 / TXT 导入 / 改书名——这四个换掉的是**整部作品**，而 live 手上那
 * 一条提议指着的是这一份里的某个 id。换完之后它指向何处说不准，而屏幕上还画着它的红绿。
 *
 * ~~前三个的闸放在**开框之前**，判据因此是「框出没出来」~~——作者 10-14 点数据迁移「毫无反应」（框不开、一个字不说，导出、翻历史这些
 * 只读的也一起挡了）。CONTROL 定：**框照开，只读的照常用，只有换掉 / 追加作品的那一步按不下去，旁边说为什么**。判据换成「框出得来、
 * 那一步灰着、跟着 live 走」；每个框里那一步（摘要、预览、列表都要真后端）在 e2e `live-locked-menu.spec.ts`。书名那一个判「真的名字
 * 变没变」。
 */
describe("画着影子的时候，整本那几个入口也写不出去", () => {
  const renameItem = () =>
    item({
      id: "l8",
      kind: "chapter.rename",
      target: { chapterId: "c1" },
      payload: { chapterId: "c1", title: "夜巡" },
      base: { title: "入司" },
    });

  const openMenu = () => fireEvent.click(railButton("更多"));

  // ~~「历史版本、作品包、TXT 导入：三个框一个都开不出来」~~：闸搬进框里了（见上面那段）。
  // ~~四个框~~：历史 11-15 起是图标栏里的一页（作者「不要modal了」），这里剩三个框，历史页照样进得去。
  it("作品包、TXT 导入、数据迁移：画着影子也三个框都开得出来；历史页照样进得去", () => {
    open("plan");
    pick(renameItem());
    /*
      **三颗按钮各点各的，名字写死。** 头一版这里用的是 `/导入/` 这种宽正则，结果
      「导入 TXT」那一颗从没被点到——拆掉它那道闸这条照样绿（试过）。按钮上的字就是
      `TRANSFER_TITLE`（「导出 / 导入作品包」）和 `TXT_IMPORT_ACTION`（~~「导入 TXT」~~ 09-29 加了 Word 之后是「导入 TXT / Word」）。
      框的名字和关框那一颗照各自的 `aria-label`；开一个关一个，不叠着。~~「历史版本…」~~：「更多」里不再有。
    */
    fireEvent.click(railButton("历史"));
    expect(session().page).toBe("history");
    expect(document.querySelector("[data-history-page]")).not.toBeNull();
    fireEvent.click(railButton("故事线"));
    expect(session().page).toBe("plan");
    for (const [name, title] of [
      ["导出 / 导入作品包…", "导出 / 导入作品包"],
      ["导入 TXT / Word", "导入 TXT / Word"],
      ["数据迁移…", "数据迁移"],
    ] as const) {
      openMenu();
      fireEvent.click(screen.getByRole("button", { name }));
      const box = screen.getByRole("dialog", { name: title });
      fireEvent.click(within(box).getByRole("button", { name: `关闭${title}` }));
      expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    }
    expect(session().liveLocked).toBe(true);
  });

  /**
   * 闸在按下那一刻判，不是开框时判一次就算（CONTROL 定）：框开着时 live 会变——下一条流进来亮了、作者在别处退出了。作品包那颗
   * 「导入并覆盖」选了文件就够得着（不用后端回摘要 / 预览 / 列表），拿它守：开着框把提议点亮、熄掉、再点亮，它跟着灰、亮、灰；
   * 问着「导入确认」的时候亮起来，确认框里那颗「导入」也跟着灰下去。
   */
  it("作品包框开着时提议点亮 / 熄掉：「导入并覆盖」和确认框里的「导入」跟着灰、亮，旁边说为什么", () => {
    open("plan");
    expect(session().liveLocked).toBe(false);
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: "导出 / 导入作品包…" }));
    const box = screen.getByRole("dialog", { name: "导出 / 导入作品包" });
    fireEvent.change(within(box).getByLabelText("要导入的作品包文件"), {
      target: { files: [new File(["PK"], "别的.zip", { type: "application/zip" })] },
    });
    const overwrite = within(box).getByRole("button", { name: "导入并覆盖" });
    const because = "正在审阅提议，先不能导入。退出审阅，或者把待处理的提议处理完。";
    expect(overwrite).toBeEnabled();
    expect(within(box).queryByText(because)).toBeNull();

    pick(renameItem());
    expect(session().liveLocked).toBe(true);
    expect(overwrite).toBeDisabled();
    expect(within(box).getByText(because)).toBeInTheDocument();

    pick(renameItem());
    expect(session().liveLocked).toBe(false);
    expect(overwrite).toBeEnabled();
    expect(within(box).queryByText(because)).toBeNull();

    fireEvent.click(overwrite);
    const confirm = screen.getByRole("dialog", { name: "导入确认" });
    const commit = within(confirm).getByRole("button", { name: "导入" });
    expect(commit).toBeEnabled();
    pick(renameItem());
    expect(commit).toBeDisabled();
    expect(within(confirm).getByText(because)).toBeInTheDocument();
  });

  it("改书名：敲进去也不落", async () => {
    open("plan");
    pick(renameItem());
    const was = session().planWork.title;
    const title = screen.queryByLabelText("作品名") ?? screen.queryByLabelText("给作品起名");
    if (title === null) throw new Error("夹具坏了：屏幕上没有作品名那一格");
    fireEvent.click(title);
    const box = screen.getByLabelText("作品名") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "改掉的书名" } });
    fireEvent.blur(box);
    await settleWrites();
    expect(session().planWork.title).toBe(was);
  });
});

/**
 * 书名（F 单，作者 10-15）：AI 提议改书名，live 落在顶栏那个书名上（任何页面都在，不换页），原地画逐字 diff；那颗能点开改名的按钮不画。
 */
describe("书名", () => {
  const titleItem = (from: string) =>
    item({ id: "wt1", kind: "work.title", target: {}, payload: { title: "青绫夜巡" }, base: { exists: true, title: from } });

  for (const page of ["plan", "world"] as const) {
    it(`改书名（从${page === "plan" ? "故事计划" : "世界观"}页起步）：顶栏那一格画逐字 diff、点不出输入框，人还停在原来那一页`, () => {
      open(page);
      const was = session().planWork.title;
      pick(titleItem(was));
      expect(session().surface).toBe(page);
      const title = document.querySelector("[data-live-work-title]");
      expect(title, "顶栏书名没画 diff").not.toBeNull();
      expect([...title!.querySelectorAll('[data-diff="added"]')].map((one) => one.textContent).join("")).not.toBe("");
      // 逐字 diff 把删的、加的字交错摆：拿掉删掉的那几段，剩下的是新书名；拿掉加上的那几段，剩下的是原来的。
      const without = (kind: "added" | "removed") => {
        const copy = title!.cloneNode(true) as Element;
        copy.querySelectorAll(`[data-diff="${kind}"]`).forEach((one) => one.remove());
        return copy.textContent;
      };
      expect(without("removed")).toBe("青绫夜巡");
      expect(without("added")).toBe(was);
      expect(screen.queryByLabelText("给作品起名")).toBeNull();
      expect(session().planWork.title).toBe(was);
    });
  }
});

/* ==========================================================================
 * L8b：别名那一段（~~/ 称谓两段~~，10-06 删了），以及「更新当前版本」
 * ========================================================================== */

/**
 * 账上唯一一处「该有闸而没有」：`TensedEditor` 的 `AliasSection`（~~/ `AddressFormSection`~~，称谓 10-06 删了）。
 *
 * 这一段的写**全部从那个 `write` 出去**（改一格、删一条、加一条都是「把整份数组换
 * 掉」），所以闸一道。这里逐个入口点一遍，判据是那张卡上那一栏**逐格没动**。
 */
// ~~「别名与称谓那两段」~~：称谓作者 10-06 删了（「称谓：称呼、备注、删、加」「称谓两端」两条随它删掉）。分类、值那几格的闸在 `card-categories.test.tsx`。
describe("世界观页 · 别名那一段", () => {
  const existenceItem = () =>
    item({
      id: "l8b",
      kind: "card.existence",
      target: { kind: "concept", id: "k1" },
      payload: { exists_from: "t2" },
      base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    });

  const cardOf = () => session().planWork.concepts.find((one) => one.id === "k1");
  const aliases = () => [...(cardOf()?.aliases ?? [])];

  /** 在 live 亮起来**之前**先建一条，后面才有得改、有得删。 */
  async function seedAlias() {
    fireEvent.click(screen.getByRole("button", { name: "＋ 别名" }));
    await settleWrites();
    const box = screen.getByLabelText("别名 1");
    fireEvent.change(box, { target: { value: "夜官" } });
    fireEvent.blur(box);
    await settleWrites();
  }

  it("别名：改、删、加，三个入口一笔都写不出去", async () => {
    open("world");
    await seedAlias();
    expect(aliases()).toEqual(["夜官"]);

    pick(existenceItem());
    const before = aliases();

    const box = screen.getByLabelText("别名 1");
    fireEvent.change(box, { target: { value: "改掉的别名" } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByLabelText("删除别名 1"));
    fireEvent.click(screen.getByRole("button", { name: "＋ 新增别名" }));
    await settleWrites();

    expect(aliases()).toEqual(before);
  });
});

describe("世界观页 · 「更新当前版本」那一颗", () => {
  /**
   * CONTROL 2026-09-18 抽查抓到的：账上这一行原来写「同上（同一条覆盖三处）」，可那条
   * 测试改了描述、点了登场时间、点了「删除当前版本」，**唯独没点这一颗**——拆掉
   * `TensedEditor.tsx:493` 那一句，83 条一条不红。
   *
   * 这一颗只在**沿用别处那一版**的时候出现（`inherited`）：k1 只有 `t3` 一版，停在
   * `t1` 上看到的就是沿用初始那一版。
   */
  it("点了不落一版下来", async () => {
    open("world");
    act(() => session().setWorldTimeId("t1"));
    const before = JSON.stringify(
      session().planWork.concepts.find((one) => one.id === "k1")?.snapshots ?? {},
    );
    pick(
      item({
        id: "l8b2",
        kind: "card.existence",
        target: { kind: "concept", id: "k1" },
        payload: { exists_from: "t2" },
        base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "更新当前版本" }));
    await settleWrites();
    expect(
      JSON.stringify(session().planWork.concepts.find((one) => one.id === "k1")?.snapshots ?? {}),
    ).toBe(before);
  });
});

/* ==========================================================================
 * L8b：账上「没造判据」那几处
 * ========================================================================== */

describe("故事计划页 · 补上没造判据的那几处", () => {
  const removeItem = () =>
    item({
      id: "l8b3",
      kind: "plan.node.remove",
      target: { id: "n3" },
      payload: {},
      base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
    });

  /** 节点逐格，**带上 `timePointId` 与对应正文的条数**：这几处改的正是它们。 */
  const nodesNow = () =>
    session()
      .planWork.nodes.map(
        (one) =>
          `${one.id}/${one.parentId ?? "-"}/${one.title}/${one.timePointId ?? "-"}/${one.textRefs.length}`,
      )
      .sort();

  /*
    ~~「下钻 / 建子节点：点了不多一个节点出来」~~：下钻那颗随横向卡片 2026-10-06 取消了。大纲里建子节点、换层级是键盘（Tab / Shift+Tab）和
    工具栏那几颗；这一条把它们逐个按一遍。
  */
  it("缩进、提级、上下移、退格（键盘和工具栏）：一个都不执行，节点逐格不变", async () => {
    open("plan");
    pick(removeItem());
    const before = nodesNow();
    const tree = screen.getByRole("tree", { name: "故事线大纲" });
    const title = within(tree).getByDisplayValue("当众揭穿") as HTMLTextAreaElement;
    act(() => title.focus());
    for (const key of [{ key: "Tab" }, { key: "Tab", shiftKey: true }, { key: "ArrowUp", altKey: true }, { key: "z", metaKey: true }]) {
      fireEvent.keyDown(title, key);
    }
    const toolbar = screen.getByRole("toolbar", { name: "大纲编辑" });
    for (const name of ["缩进", "提级", "上移", "下移"]) fireEvent.click(within(toolbar).getByRole("button", { name }));
    await settleWrites();
    expect(nodesNow()).toEqual(before);
    expect(screen.getByRole("status")).toHaveTextContent(outlineLocked(false));
  });

  it("对应时间：点了连选择器都开不出来", () => {
    // 闸在开框之前，判据是「框出没出来」。
    open("plan");
    pick(removeItem());
    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("对应正文：那一处删不掉", async () => {
    /*
      **只断「删不掉」。** 同一段里还有一颗「添加对应正文」，它藏在引用编辑器里——
      要点到得先开那个编辑器、再从章节选择器里挑一个起点。这一条没走那条链，所以
      它那道闸在账上标的是「未覆盖」，不在这条测试的名字里冒认。
    */
    open("plan");
    // `n1` 身上有一处对应正文（夹具 `ref-n1-1`）。
    act(() => session().setNodeId("n1"));
    pick(removeItem());
    const before = nodesNow();
    fireEvent.click(screen.getByLabelText("删除第 1 处对应正文"));
    await settleWrites();
    expect(nodesNow()).toEqual(before);
  });
});

describe("创作页 · 空包上那一颗「建第一章」", () => {
  /**
   * 一章都没有的包上，树里只剩这一颗按钮——**作者第一次打开软件时唯一的入口**。
   *
   * 用的是一条落在**设置**里的提议（写作守则）：它不换 `surface`，换成别的族会把人带到别处去。~~设置框不算一个页面，人还停在创作页上~~——
   * 设置 11-15 起是一页（作者），落到守则会换到设置页；作者点图标栏「正文」回来，影子照样画着（`liveLocked`），那一颗在屏幕上。
   */
  it("画着影子的时候按下去，一章都建不出来", async () => {
    current = null;
    render(
      <SessionProvider work={{ ...work, chapters: [], volumes: [] }} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    await settleWrites();
    expect(session().planWork.chapters).toHaveLength(0);

    pick(
      item({
        id: "l8b4",
        kind: "writing.rule.add",
        target: {},
        payload: { ruleId: "r-l8b", text: "别用比喻堆砌" },
      }),
    );
    expect(session().surface).toBe("write");
    expect(session().page).toBe("settings");
    fireEvent.click(railButton("正文"));
    expect(session().page).toBe("write");
    expect(session().liveLocked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "建第一章" }));
    await settleWrites();
    expect(session().planWork.chapters).toHaveLength(0);
  });
});

/* ==========================================================================
 * L8b：拖放那几处
 * ========================================================================== */

/**
 * jsdom 没有真的拖放，但**这两处要的只是 `drop` 那一下**：计划页的放下点从
 * `dataTransfer.getData("text/plain")` 里取被拖的那个 id，时间轴的三个放下点共用一个
 * `applyDrop`，被拖的是谁记在 `dragging` 那份 state 上（`dragStart` 设的）。
 * 两样都造得出来：一个假的 `dataTransfer`，加一次 `dragStart`。
 */
describe("拖放那几处", () => {
  const renameItem = () =>
    item({
      id: "l8b5",
      kind: "chapter.rename",
      target: { chapterId: "c1" },
      payload: { chapterId: "c1", title: "夜巡" },
      base: { title: "入司" },
    });

  const planRemove = () =>
    item({
      id: "l8b6",
      kind: "plan.node.remove",
      target: { id: "n3" },
      payload: {},
      base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
    });

  const timeRemove = () =>
    item({
      id: "l8b7",
      kind: "time.point.remove",
      target: { id: "t2" },
      payload: {},
      base: { exists: true, title: "名册被点" },
    });

  /** 被拖的是谁，从这里取（计划页那几个放下点读的就是它）。 */
  const carrying = (nodeId: string) => ({
    dataTransfer: { getData: () => nodeId, dropEffect: "move", effectAllowed: "move" },
  });

  /*
    ~~放下点那一格（`InsertSlot`）的 `onDrop`~~：横向卡片 2026-10-06 取消了，大纲的拖动是按住圆点（pointer 事件 + 窗口上的监听，不是 HTML
    拖放）。闸在起拖那一下（`startDrag`）：按下去就说一句，拖不起来——判据是「拖没拖起来」（被拖的那一行压淡），不是「松手之后顺序没动」：
    松手那一下还有第二道闸（`finishDrag` 开头），只问结果的话拆掉起拖那一道照样绿。
  */
  it("大纲的拖动：按住圆点挪出去，拖不起来（那一行不压淡、没有插入线），说一句；松手顺序一格没动", async () => {
    open("plan");
    pick(planRemove());
    const before = session()
      .planWork.nodes.map((one) => `${one.id}/${one.parentId ?? "-"}/${one.position}`)
      .sort();

    const handle = document.querySelector<HTMLElement>('[role="tree"] [data-drag-handle="n6"]');
    if (handle === null) throw new Error("夹具坏了：当众揭穿那一行的圆点不在大纲里");
    fireEvent.pointerDown(handle, { button: 0, clientX: 40, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 260 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 320 });
    expect(document.querySelector('[data-node-id="n6"]')).not.toHaveClass("opacity-35");
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(outlineLocked(false));
    fireEvent.pointerUp(window, { clientX: 40, clientY: 320 });
    await settleWrites();

    expect(
      session()
        .planWork.nodes.map((one) => `${one.id}/${one.parentId ?? "-"}/${one.position}`)
        .sort(),
    ).toEqual(before);
  });

  it("时间轴的行：放下去那棵树一格没动", async () => {
    open("plan");
    act(() => session().setPlanPane("timeline"));
    const shapeOf = () =>
      session()
        .planWork.timeNodes.map((one) => `${one.id}/${one.parentId ?? "-"}/${one.position}`)
        .sort();

    // 先起拖（`dragging` 记在 state 上），**在 live 亮起来之前**——闸守的是放下那一刻。
    const row = document.querySelector('[data-row-id="t2"]');
    if (row === null) throw new Error("夹具坏了：时间轴上没有 t2 那一行");
    /*
      `dragStart` 那一头会写 `effectAllowed`、`setData`，还会调 `setDragImage`
      （`pinGhostToRow`）。少喂一样它就在那儿抛出去，`setDragging` 压根不会跑——
      于是 `applyDrop` 开头 `if (!id) return` 提前掉头，拆掉闸也绿（试过）。
    */
    fireEvent.dragStart(within(row as HTMLElement).getByRole("button"), {
      dataTransfer: {
        effectAllowed: "move",
        setData: () => {},
        setDragImage: () => {},
      },
    });

    pick(timeRemove());
    const before = shapeOf();
    /*
      落点要挑一个**真的会挪**的。两个坑都踩过：
      - 放回自己身上 → `forbidden` 收的是被拖那一条的整棵子树（含它自己），直接掉头；
      - 放到同一层的前一行上 → jsdom 里没有 `DragEvent`，`clientY` 丢了，`rowHalf`
        一律判成「放在这一行后面」，而 `t2` 本来就排在 `t1` 后面——**挪完位置没变**。
      两种都是「拆掉闸也绿」。`t3` 在另一个文件夹（`sf3`）里，挪过去父级和序号都变。
    */
    const onto = document.querySelector('[data-row-id="t3"]');
    if (onto === null) throw new Error("夹具坏了：时间轴上没有 t3 那一行");
    fireEvent.drop(onto, carrying("t2"));
    await settleWrites();
    expect(shapeOf()).toEqual(before);
  });
});

/* ==========================================================================
 * L7x：主界面上点一处 diff → 回侧栏看那张卡
 * ========================================================================== */

/**
 * 主界面上画着的红绿点下去，协作栏里那张卡要被定位 + 闪一下（`revealProposedItem`）。
 *
 * **判据是「找卡那一下真的按 itemId 找了」**：屏幕上那张卡是协作栏自己画的，这套测试
 * 里没有真的协作轮次，所以卡不在屏幕上——`revealProposedItem` 会回 `null`。光断「点了
 * 不报错」什么都证明不了。所以这里在**协作格里放一张带锚点的假卡**，断它被滚过、闪过。
 */
describe("点主界面那一处 diff，回侧栏看那张卡", () => {
  const renameItem = () =>
    item({
      id: "i-hit",
      kind: "chapter.rename",
      target: { chapterId: "c1" },
      payload: { chapterId: "c1", title: "夜巡" },
      base: { title: "入司" },
    });

  const addItem = () =>
    item({
      id: "i-hit",
      kind: "chapter.add",
      target: { volumeId: "v1", afterId: "c1" },
      payload: {
        chapterId: "c-new",
        volumeId: "v1",
        afterId: "c1",
        title: "过渡",
        text: "",
        outline: "",
      },
    });

  /**
   * 往常驻的协作格里塞一张带 `data-proposed-item-id` 的卡。
   *
   * 真卡是协作栏按轮次画出来的，这套测试里没有轮次。锚点那一格才是 `revealProposedItem`
   * 认卡的依据（`CollabRound.tsx`），所以塞一张带锚点的就够——问的是「找没找到它」。
   */
  function plantCard(itemId: string): HTMLElement {
    /*
      **塞进 `paneHost`，不是塞进那个位置本身**：`revealProposedItem` 找卡的范围是常驻
      的那个协作格节点，它是被 `appendChild` 进这个位置里的第一个孩子。塞在旁边的话
      找不到——第一版就是这么绿着什么也没证明的。
    */
    const slot = document.querySelector('[data-collab-slot="pane"]')?.firstElementChild;
    if (slot === null || slot === undefined) throw new Error("夹具坏了：协作格不在屏幕上");
    const card = document.createElement("div");
    card.dataset.proposedItemId = itemId;
    card.textContent = "假卡";
    slot.appendChild(card);
    return card;
  }

  /** 闪一下走的是 Web Animations；jsdom 没有，桩一个记下来。 */
  function watchFlash(card: HTMLElement): { count: number } {
    const seen = { count: 0 };
    (card as unknown as { animate: () => void }).animate = () => {
      seen.count += 1;
    };
    return seen;
  }

  it("绿影那一行：点了，侧栏那张卡被定位并闪了一下", async () => {
    open();
    pick(addItem());
    await settleWrites();
    const flash = watchFlash(plantCard("i-hit"));

    const ghost = document.querySelector<HTMLElement>("[data-live-ghost]");
    if (ghost === null) throw new Error("绿影没画出来");
    fireEvent.click(ghost);
    expect(flash.count).toBeGreaterThan(0);
  });

  it("行上那句短话（红影 / 挪走）：点了也定位得到", async () => {
    open();
    pick(
      item({
        id: "i-hit",
        kind: "chapter.remove",
        target: { chapterId: "c4" },
        payload: { chapterId: "c4" },
        base: { title: "旧档重启", volumeId: "v2" },
      }),
    );
    await settleWrites();
    const flash = watchFlash(plantCard("i-hit"));

    fireEvent.click(screen.getAllByLabelText("在协作栏里看提议")[0]);
    expect(flash.count).toBeGreaterThan(0);
  });

  it("按 itemId 找卡，不按标题", async () => {
    /*
      **按标题找的下场**：同名的两条提议、或者作者刚把那一章改成同名，屏幕上就会跳到
      另一张卡去，而两边都不报错。这里那张假卡的锚点是 `i-hit`，卡上的字是「假卡」
      ——按标题（「夜巡」「过渡」）根本找不到它。
    */
    open();
    pick(addItem());
    await settleWrites();
    const card = plantCard("i-hit");
    const flash = watchFlash(card);
    expect(card.textContent).not.toContain("过渡");

    fireEvent.click(document.querySelector<HTMLElement>("[data-live-ghost]") as HTMLElement);
    expect(flash.count).toBeGreaterThan(0);
  });

  it("下一帧再定位一次：刚展开那一下版面还在变", async () => {
    /*
      **判据是「定位了两次」**，不是「定位过」。点下去那一刻协作栏可能刚从 FAB 展开、
      底栏刚占回高度、侧栏刚换了滚动位置——这一帧算出来的位置下一帧就不对了。
      去掉那一句 `requestAnimationFrame(...)`，「定位过」那几条照样绿（CONTROL
      2026-09-18 拆出来的）。

      闪一下走的是 Web Animations，每定位一次闪一次，所以数它的次数就是数定位的次数。
    */
    open();
    pick(addItem());
    await settleWrites();
    const flash = watchFlash(plantCard("i-hit"));

    fireEvent.click(document.querySelector<HTMLElement>("[data-live-ghost]") as HTMLElement);
    expect(flash.count).toBe(1);

    // 放一帧过去。**不是 `setTimeout` 估一个数**：等的就是下一帧本身。
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(flash.count).toBe(2);
  });

  it("协作栏收起成 FAB 时点一下：先展开，再定位", async () => {
    open();
    pick(renameItem());
    await settleWrites();
    // 收起来（底栏那条输入框收成一颗浮动按钮）。
    fireEvent.click(screen.getByLabelText("收起协作栏"));
    await waitFor(() => expect(screen.getByLabelText("展开协作栏")).toBeInTheDocument());

    const flash = watchFlash(plantCard("i-hit"));
    fireEvent.click(screen.getAllByLabelText("在协作栏里看提议")[0]);

    // 先展开：那颗 FAB 没了，底栏回来了。
    await waitFor(() => expect(screen.queryByLabelText("展开协作栏")).toBeNull());
    expect(flash.count).toBeGreaterThan(0);
  });
});

/* ==========================================================================
 * 设定卡那一族：绿影跟着当前那一档排序走
 * ========================================================================== */

/**
 * 作者 2026-09-20 要的是「界面和正常新增界面一样」；CONTROL 同日给的落点口径是
 * **「绿影摆在『这张卡采纳之后会出现的那个位置』——跟着当前那一档排序走」**。
 *
 * ~~摆在它那一分类那一组的末尾~~ 那一版的前提是错的：设定页有**三档排序**
 * （按标题 / 按分类 / 按登场时间，`SettingList` 的 `sortBy`），「那一分类那一组」只在
 * `type` 那一档存在，而作者缺省看到的是按标题排的一列。
 *
 * **做法是「和真实那一列跑同一个比较器」**，不是照排序再写一份摆放规则——两份规则迟早
 * 分岔，而分岔的样子正是作者采纳完发现卡跳到了别处。
 */
describe("设定卡的绿影 · 跟着当前那一档排序走", () => {
  /** 新建一张「令史」，分类「人物」，登场时间跟 `k5` 同一刻（`t3`）。 */
  const addConcept = (title: string, cardType = "人物", existsFrom: string | null = "t3") =>
    item({
      id: "kc1",
      kind: "card.add",
      target: { kind: "concept", id: "k9" },
      // **snake_case**，照后端 `propose_card` 的 `add` 那一支原样摆。
      payload: {
        id: "k9",
        title,
        type: cardType,
        description: "刚立起来的一张卡。",
        exists_from: existsFrom,
        exists_until: null,
      },
      base: {},
    });

  /** 左边那一列从上往下读到的名字：真卡片按行、绿影按它那一行。 */
  function listed(): string[] {
    const list = document.querySelector('[data-world-list=""]');
    if (list === null) throw new Error("左边那一列没画出来");
    // 行认 `data-setting-row`、名字认它的 `aria-label`（10-06 起行上还挂着分类小标签、关系那一行的值画在箭头上，按字取不准）。
    return [...list.querySelectorAll("[data-setting-row], [data-live-ghost]")]
      .map((one) => one.getAttribute("data-live-ghost") ?? one.getAttribute("aria-label") ?? "")
      .filter((text) => text.length > 0);
  }

  const sortTo = (label: string) =>
    fireEvent.click(screen.getByRole("button", { name: label }));

  it("按标题（缺省那一档）：绿影排在标题该排的位置上", () => {
    open("world");
    pick(addConcept("令史"));
    /*
      夹具那五张按 `zh`（**拼音**）排出来是：北衙 / 程录事 / 青绫纸 / 沈砚 / 巡夜司。
      「令史」（ling）落在「程录事」（cheng）和「青绫纸」（qing）之间——**断的是它落在
      哪两张之间，不是「它在列里」**：只问在不在的话，摆在固定位置那一版照样绿。

      名字是挑过的：头一版用「言官」（yan），它按拼音本来就排最后，和「摆在末尾」那一版
      分不开——那样这一条就是空转。
    */
    const rows = listed();
    expect(rows).toContain("令史");
    expect(rows.indexOf("令史")).toBeGreaterThan(rows.indexOf("程录事"));
    expect(rows.indexOf("令史")).toBeLessThan(rows.indexOf("青绫纸"));
  });

  it("换一档排序，绿影跟着换位置", () => {
    /*
      **这一条是这一组的命门**：同一条提议、同一份数据，只换了作者点的那一档，绿影的
      邻居就得变。摆在固定位置的那一版在这里当场红。
    */
    open("world");
    pick(addConcept("令史"));
    const byTitle = listed();

    sortTo("按登场时间");
    const byEntrance = listed();
    /*
      按登场时间：「令史」的 `existsFrom` 是 `t3`，和「程录事」同一刻；其余四张都是
      初始（`existsFrom` 为 `null`），排在前面。所以它落到**最后**，而按标题时它夹在
      「程录事」和「青绫纸」中间——两档的邻居不一样。
    */
    expect(byEntrance).not.toEqual(byTitle);
    /*
      ~~落到**最后**~~：10-06 起概念、关系合在一列，`t3` 那一刻还有一条关系（沈砚 →怀疑→ 程录事）。采纳之后新卡进的是概念那一列，排在关系
      前面，所以绿影紧跟在「程录事」后面、在那条关系前面。
    */
    expect(byEntrance.indexOf("令史")).toBe(byEntrance.indexOf("程录事") + 1);
    expect(byEntrance.indexOf("令史")).toBeLessThan(byEntrance.indexOf("沈砚 →怀疑→ 程录事"));
  });

  it("按登场时间：两头都不设限的新卡，排在初始那一档的末尾", () => {
    /*
      **这条边角不是我挑的偏好，是采纳之后真会发生的事**：新卡是 `push` 进 `concepts`
      的，而这一档用的 `Array.prototype.sort` 是稳定排序——同键时后进来的排在后面。
      `pointRank(work, null)` 把「不设限」算成比任何一刻都早，所以它和其余四张同一档。
    */
    open("world");
    pick(addConcept("令史", "人物", null));
    sortTo("按登场时间");
    const rows = listed();
    // 初始那一档是前四张（沈砚 / 巡夜司 / 青绫纸 / 北衙），「令史」排在它们后面、
    // 而且在 `t3` 那一刻的「程录事」前面。
    expect(rows.indexOf("令史")).toBeGreaterThan(rows.indexOf("北衙"));
    expect(rows.indexOf("令史")).toBeLessThan(rows.indexOf("程录事"));
  });

  it("按标题：标题和某张已有的卡一样，排在它后面", () => {
    // 同上一条的理由：稳定排序里后进来的排在后面，采纳之后也是这个位置。
    open("world");
    pick(addConcept("沈砚"));
    const rows = listed();
    const both = rows.filter((one) => one === "沈砚");
    expect(both).toHaveLength(2);
    /*
      两张都叫「沈砚」，光看名字分不出谁是谁——所以断的是**绿影那一行**排在真卡片那一行
      后面：绿影有 `data-live-ghost`，真卡片没有。
    */
    const list = document.querySelector('[data-world-list=""]');
    const nodes = [...(list?.querySelectorAll("button, [data-live-ghost]") ?? [])];
    const ghostAt = nodes.findIndex((one) => one.getAttribute("data-live-ghost") === "沈砚");
    const realAt = nodes.findIndex(
      (one) =>
        one.getAttribute("data-live-ghost") === null &&
        (one.textContent ?? "").includes("沈砚"),
    );
    expect(ghostAt).toBeGreaterThan(realAt);
  });

  it("按分类：落进它自己那一分类那一组", () => {
    open("world");
    pick(addConcept("令史", "势力"));
    sortTo("按分类");
    const group = screen.getByRole("group", { name: "势力 条目" });
    expect(within(group).getByText("令史")).toBeInTheDocument();
    // 不该跑到别的组里去。
    expect(
      within(screen.getByRole("group", { name: "人物 条目" })).queryByText("令史"),
    ).toBeNull();
  });

  it("点那条绿影：中间按**设定卡**那套版式画这张还没落库的卡", () => {
    open("world");
    pick(addConcept("令史"));
    const ghost = document.querySelector<HTMLElement>('[data-live-ghost="令史"]');
    expect(ghost, "左边那条绿影都不在，这一条问的不是那件事").not.toBeNull();

    const middle = document.querySelector<HTMLElement>("[data-proposed-card]");
    expect(middle, "中间那一栏没有画出提议中的那张卡").not.toBeNull();
    // **两族分得开**：这一张走的是设定卡那一族的版式。
    expect(middle?.getAttribute("data-proposed-family")).toBe("concept");
    expect(within(middle as HTMLElement).getByText("令史")).toBeInTheDocument();
    // 只读：一个可写的口子都没有（它还没进书里，写出去无处可落）。
    expect((middle as HTMLElement).querySelectorAll("input, textarea")).toHaveLength(0);
    // 真实那几张设定卡一张没多——画出来不等于落库。
    expect(session().planWork.concepts.some((one) => one.id === "k9")).toBe(false);
  });
});

/**
 * **有 live 记号的那一行，只带记号那一种底色**（10-05，be 的 live 收尾报告 §4 第 2 条，CONTROL 定的「都修」）。
 *
 * 两份底色写在一个元素上，谁赢看生成的样式表里谁在后面，不看类名的先后——记号那几色（`#fdf7ec`、`#f6e0e0`）排在 `white`、`#fff8e8`、
 * `#fffdf9`、`#fffaf0`、`#fff4dc` 前面（`vite build` 出来的 CSS 核过），叠写就是记号输。落点总是选中那一行，所以选中那一套一叠上来，
 * 真浏览器里那一行就是白的 / 黄的、只剩一圈边；节点那一行、链上卡、关系卡平时还带着一层常驻底色，选不选中都盖。jsdom 不算样式，这里
 * 守的是「类名里只剩记号那一种底色」；真浏览器量计算后的底色在 `e2e/line-clamp-and-live-rows.spec.ts`。设定卡、资料那两行 be 已经这样改了。
 */
describe("live 记号那一行只带记号那一种底色（选中 / 常驻那一层不叠上来）", () => {
  /** 一个元素身上不带变体前缀的底色类（`hover:bg-…` 那种只在悬停时才算，不算叠写）。 */
  const backgrounds = (element: Element | null | undefined) =>
    (element?.getAttribute("class") ?? "").split(/\s+/).filter((token) => token.startsWith("bg-"));

  const timeItem = (id: string, title: string, base: { title: string; description: string }) =>
    item({ id: `tm-${id}`, kind: "time.point.rename", target: { id }, payload: { title, description: base.description }, base: { exists: true, ...base } });

  const removeNode = () =>
    item({
      id: "pr-bg",
      kind: "plan.node.remove",
      target: { id: "n3" },
      payload: {},
      base: { exists: true, id: "n3", title: "青绫私信", descendants: 1, text_ref_count: 0 },
    });

  it("时间轴时间点那一行：落点选中它，底色只有改动那一档（不叠选中的白）", () => {
    open("plan");
    pick(timeItem("t1", "初雪那夜", { title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" }));
    // 前提：落点选中的就是这一行（不选中的话改之前也不叠白，问不出东西）。
    expect(session().timeNodeId).toBe("t1");
    const button = document.querySelector('[data-row-id="t1"] button');
    expect(backgrounds(button)).toEqual(["bg-(color:--c-fdf7ec)"]);
  });

  it("时间轴文件夹那一行：同上", () => {
    open("plan");
    pick(timeItem("sf3", "青绫案起", { title: "青绫案发", description: "界限被试探之后的三个时刻。" }));
    expect(session().timeNodeId).toBe("sf3");
    const button = document.querySelector('[data-row-id="sf3"] button');
    expect(backgrounds(button)).toEqual(["bg-(color:--c-fdf7ec)"]);
  });

  it("故事线大纲那一行：删的那一个只有删除那一档的红底（不叠选中的黄）；它的子节点跟着淡红", () => {
    open("plan");
    pick(removeNode());
    expect(session().nodeId).toBe("n3");
    // ~~节点树那一行、链上那张卡~~：2026-10-06 起只有大纲这一行。
    expect(backgrounds(outlineRow("n3"))).toEqual(["bg-(color:--c-f6e0e0)"]);
    // 连子树删：南市放火（n4）那一行淡红，比删的那一行浅一档；别的行不带。
    expect(backgrounds(outlineRow("n4"))).toEqual(["bg-(color:--c-f6e0e0)/45"]);
    expect(backgrounds(outlineRow("n6"))).toEqual([]);
  });

  it("关系卡（概念卡上关系那一段）：删的那一张只有删除那一档的红底（不叠白底）", () => {
    open("world");
    pick(
      item({
        id: "rr-bg",
        kind: "relation.remove",
        target: { id: "rel1" },
        payload: {},
        base: { exists: true, a_id: "k1", b_id: "k5", type: "怀疑" },
      }),
    );
    act(() => {
      session().setSettingView("concept");
      session().setConceptId("k1");
    });
    const card = screen.getByRole("button", { name: /^打开关系 怀疑/ });
    expect(backgrounds(card)).toEqual(["bg-(color:--c-f6e0e0)"]);
  });
});

/* ==========================================================================
 * 故事计划页 · 节点详情里的「对应正文」（`plan.node.ref.*`，作者 10-05）
 * ========================================================================== */

describe("故事计划页 · 节点详情里的对应正文", () => {
  const refItem = (kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown> = {}) =>
    item({ id: `${kind}-1`, kind, target, payload, base: { exists: true, ...base } });

  const block = () => {
    const found = document.querySelector<HTMLElement>("[data-text-refs]");
    if (found === null) throw new Error("节点详情里「对应正文」那一块不在");
    return found;
  };
  const refsOf = (nodeId: string) => session().planWork.nodes.find((one) => one.id === nodeId)?.textRefs.map((ref) => ref.id);

  /** 一块地方里去掉某一侧（加的 / 删的）那几截之后剩下的字：去掉加的就是改之前，去掉删的就是改之后。 */
  const without = (root: Element, side: "added" | "removed") => {
    const copy = root.cloneNode(true) as Element;
    copy.querySelectorAll(`[data-diff="${side}"], [data-newline]`).forEach((one) => one.remove());
    return copy.textContent ?? "";
  };

  it("加：落到计划页、选中那个节点；那一块里在最后画一行绿影，写的是那一段；真实的对应正文一段没多", () => {
    open("plan");
    pick(refItem("plan.node.ref.add", { node_id: "n1" }, {
      id: "ref-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: "t1",
    }));
    expect(session().surface).toBe("plan");
    expect(session().nodeId).toBe("n1");
    const ghosts = Array.from(block().querySelectorAll<HTMLElement>("[data-live-ghost]"));
    expect(ghosts.map((one) => one.dataset.liveGhost)).toEqual(["第3章 青绫纸"]);
    // 排在最后：绿影在 n1 那一段（第 1 处）后面。
    const row = block().querySelector('[data-text-ref="ref-n1-1"]');
    expect(row).not.toBeNull();
    expect(row!.compareDocumentPosition(ghosts[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(refsOf("n1")).toEqual(["ref-n1-1"]);
  });

  /*
    **加给一个一段都还没有的节点**（n6「当众揭穿」）：这时绿影排在最前（`afterId` 为 `null`），只有「这一组是哪个节点的」那一道
    闸挡着它不画到别的节点最前面。加给 n1 的话，绿影排在 n1 那一段后面，换到别的节点时那个位置本来就不在列表里——两道闸
    等价，只拆一道不会红（变异 F1 头一版就是这么没咬住的）。
  */
  it("加：绿影只画在那个节点的「对应正文」里——换到别的节点看，那一块里一行都没有", () => {
    open("plan");
    pick(refItem("plan.node.ref.add", { node_id: "n6" }, {
      id: "ref-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: null,
    }));
    expect(session().nodeId).toBe("n6");
    expect(block().querySelectorAll("[data-live-ghost]")).toHaveLength(1);
    act(() => session().setNodeId("n1"));
    expect(session().nodeId).toBe("n1");
    // 影子还开着（换选中不收 live）：不然下面那一句不管画在哪儿都是空的。
    expect(session().liveLayers.length).toBeGreaterThan(0);
    expect(block().querySelector("[data-live-ghost]")).toBeNull();
    expect(block().textContent).not.toContain("第3章 青绫纸");
  });

  it("删：那一行罩红、说「要删掉」，那一行照旧在；真实的对应正文一段没少", () => {
    open("plan");
    pick(refItem("plan.node.ref.remove", { node_id: "n8", ref_id: "ref-n8-3" }, {}, { node_id: "n8", ref_id: "ref-n8-3" }));
    expect(session().nodeId).toBe("n8");
    const row = block().querySelector<HTMLElement>('[data-text-ref="ref-n8-3"]');
    expect(row?.dataset.liveMark).toBe("removed");
    expect(row?.className).toContain("bg-(color:--c-f6e0e0)");
    expect(within(row!).getByText("要删掉")).toBeInTheDocument();
    // 别的那几段不带记号。
    expect(block().querySelectorAll("[data-live-mark]")).toHaveLength(1);
    expect(refsOf("n8")).toHaveLength(5);
  });

  it("改：那一行起止那一格原地画前 → 后的逐字 diff——去掉绿的是改之前那一段，去掉红的是改之后那一段", () => {
    open("plan");
    pick(refItem("plan.node.ref.update", { node_id: "n8", ref_id: "ref-n8-1" }, {
      from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1",
    }));
    const row = block().querySelector<HTMLElement>('[data-text-ref="ref-n8-1"]');
    expect(row?.dataset.liveMark).toBe("changed");
    expect(row!.querySelector('[data-diff="added"]')).not.toBeNull();
    expect(row!.querySelector('[data-diff="removed"]')).not.toBeNull();
    const diff = row!.querySelector("[data-diff]")!.parentElement!;
    expect(without(diff, "added")).toBe("第1章 入司 · 名册");
    expect(without(diff, "removed")).toBe("第1章 入司 – 第2章 名册");
    // 起止那一格就在这一行上，红绿自己说了「这一条被动了」，不再多一句「改动」。
    expect(row!.textContent).not.toContain("改动");
    // 真实那一段没动。
    expect(session().planWork.nodes.find((one) => one.id === "n8")?.textRefs[0].to).toEqual({ chapterId: "c1", beatId: "b2" });
  });

  it("改：节点只有一段、只换对应时间（这一行上不摆对应时间）→ 那一行底色 + 「改动」", () => {
    open("plan");
    pick(refItem("plan.node.ref.update", { node_id: "n1", ref_id: "ref-n1-1" }, {
      from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: "t1",
    }));
    const row = block().querySelector<HTMLElement>('[data-text-ref="ref-n1-1"]');
    expect(row?.dataset.liveMark).toBe("changed");
    expect(within(row!).getByText("改动")).toBeInTheDocument();
    expect(row!.querySelector("[data-diff]")).toBeNull();
  });

  /*
    ~~节点那一行（左栏那棵树）、链上那张卡（中间那一条）底下那一行小字：这个节点的几段对应正文拼成一行。它是「对应正文」那一格
    平时显示的地方，同正文预览那两处一样画（CONTROL 10-05：预览行要画）。改之前 = 现在那一行；改之后 = 采纳之后那一行会是的样子。~~
  */
  /*
    ~~左栏节点那一行、链上那张卡底下那一行小字~~（2026-10-06 换成大纲）：大纲那一行右边那枚「对应正文」小签。live 里它画「旧 → 新」
    （作者 10-06），改之前 = 现在那一串，改之后 = 采纳之后会是的那一串（口径同原来那一行小字，`outline/liveOutline.ts`）。
  */
  const refLines = () => {
    const lines = Array.from(document.querySelectorAll<HTMLElement>('[role="tree"] [data-live-refs-line]'));
    return { all: lines };
  };
  const rowIdOf = (line: HTMLElement) => line.closest("[data-outline-row]")?.getAttribute("data-outline-row") ?? null;
  /** 小签上某一侧：去掉加的（和中间那个箭头）是改之前，去掉删的是改之后。 */
  const sideOf = (line: Element, side: "before" | "after") => {
    const copy = line.cloneNode(true) as Element;
    copy.querySelectorAll(`[data-diff="${side === "before" ? "added" : "removed"}"], [data-arrow], [data-newline]`).forEach((one) => one.remove());
    return copy.textContent ?? "";
  };

  it("加：大纲那一行的对应正文小签画「旧 → 新」——改之后那一段接在最后，别的节点那一行不画", () => {
    open("plan");
    pick(refItem("plan.node.ref.add", { node_id: "n1" }, {
      id: "ref-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: null,
    }));
    const { all } = refLines();
    expect(all, "大纲那一行的对应正文没画「旧 → 新」").toHaveLength(1);
    for (const line of all) {
      expect(rowIdOf(line)).toBe("n1");
      expect(sideOf(line, "before")).toBe("第1章 入司");
      expect(sideOf(line, "after")).toBe("第1章 入司、第3章 青绫纸");
    }
  });

  it("删：那一段从小签上划掉，别的几段照旧", () => {
    open("plan");
    pick(refItem("plan.node.ref.remove", { node_id: "n8", ref_id: "ref-n8-3" }, {}, { node_id: "n8", ref_id: "ref-n8-3" }));
    const { all } = refLines();
    expect(all).toHaveLength(1);
    for (const line of all) {
      expect(rowIdOf(line)).toBe("n8");
      const before = sideOf(line, "before");
      expect(before).toContain("、第3章 青绫纸 – 第4章 南市、");
      expect(sideOf(line, "after")).toBe(before.replace("、第3章 青绫纸 – 第4章 南市", ""));
    }
  });

  it("删：删的是节点自己的最后一段 → 改之后那一串退回拆解来的那几段（子节点的），不是「尚未对应正文」", () => {
    open("plan");
    pick(refItem("plan.node.ref.remove", { node_id: "n1", ref_id: "ref-n1-1" }, {}, { node_id: "n1", ref_id: "ref-n1-1" }));
    const { all } = refLines();
    expect(all).toHaveLength(1);
    for (const line of all) {
      expect(sideOf(line, "before")).toBe("第1章 入司");
      expect(sideOf(line, "after")).toBe("第2章 名册");
    }
  });

  it("改：那一段在小签上换成改后的起止（前 → 后不颠倒）", () => {
    open("plan");
    pick(refItem("plan.node.ref.update", { node_id: "n8", ref_id: "ref-n8-1" }, {
      from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1",
    }));
    const { all } = refLines();
    expect(all).toHaveLength(1);
    for (const line of all) {
      expect(sideOf(line, "before").startsWith("第1章 入司 · 名册、")).toBe(true);
      expect(sideOf(line, "after").startsWith("第1章 入司 – 第2章 名册、")).toBe(true);
    }
  });

  it("改：只换对应时间（那枚小签上不摆时间）→ 小签不画", () => {
    open("plan");
    pick(refItem("plan.node.ref.update", { node_id: "n1", ref_id: "ref-n1-1" }, {
      from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: "t1",
    }));
    expect(refLines().all).toHaveLength(0);
  });
});

/**
 * 提议预览卡画字段值（C2，CONTROL 追加第 6 条）：提议新建设定卡那张预览卡（中间那一栏）、新建关系那一行绿影底下，照卡片上那一格画提议里的
 * 字段值（`CardFieldValues`，整格新的绿），字段名、选项文字照那个分类的模板翻。从真会话、真 `VariantA` 进去（那一格的 diff 要会话和协作栏）。
 */
describe("提议预览卡 · 字段值（C2）", () => {
  const SIDE = { id: "f-side", name: "阵营", type: "single" as const, options: [{ id: "o-good", label: "正派" }, { id: "o-bad", label: "反派" }] };
  const RANK = { id: "f-rank", name: "境界", type: "text" as const, options: [] };
  const TRUST = { id: "f-trust", name: "信任", type: "single" as const, options: [{ id: "o-hi", label: "高" }, { id: "o-lo", label: "低" }] };
  const book = {
    ...work,
    cardCategories: [
      ...work.cardCategories.map((one) => (one.name === "人物" ? { ...one, fields: [SIDE, RANK] } : one)),
      { id: "cat-tie", kind: "relation" as const, name: "师徒", template: "", position: 0, description: "", fields: [TRUST] },
    ],
  };
  const openBook = () => {
    current = null;
    render(
      <SessionProvider work={book} initialSurface="world">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
  };
  const rowsIn = (root: Element | null) =>
    Array.from(root?.querySelectorAll<HTMLElement>("[data-field-name]") ?? []).map((one) => [
      one.dataset.fieldName,
      one.querySelector('[data-diff="added"]')?.textContent ?? null,
    ]);

  it("新建设定卡带字段值：中间那张预览卡在描述下面一块「字段」，一格一行、照分类模板的先后（不是模型给的先后）、整格新的绿；只读", () => {
    openBook();
    pick(
      item({
        id: "kc1",
        kind: "card.add",
        target: { kind: "concept", id: "k9" },
        payload: { id: "k9", title: "令史", type: "人物", description: "", exists_from: null, exists_until: null, values: { "f-rank": "练气", "f-side": "o-bad" } },
        base: {},
      }),
    );
    const middle = document.querySelector<HTMLElement>("[data-proposed-card]");
    expect(middle).not.toBeNull();
    const fields = middle!.querySelector("[data-proposed-fields]");
    expect(rowsIn(fields)).toEqual([
      ["阵营", "反派"],
      ["境界", "练气"],
    ]);
    expect(middle!.querySelectorAll("input, textarea, select, [contenteditable]")).toHaveLength(0);
    // 不带字段值的提议：没有这一块。
    act(() => session().liveExit());
    pick(
      item({
        id: "kc2",
        kind: "card.add",
        target: { kind: "concept", id: "k9" },
        payload: { id: "k9", title: "令史", type: "人物", description: "", exists_from: null, exists_until: null },
        base: {},
      }),
    );
    expect(document.querySelector("[data-proposed-card] [data-proposed-fields]")).toBeNull();
  });

  it("新建关系带字段值：两端卡上那一行绿影底下，照卡片上那一格画（字段名、选项文字）", () => {
    openBook();
    pick(
      item({
        id: "ra1",
        kind: "relation.add",
        target: { a_id: "k1", b_id: "k2" },
        payload: { id: "rel9", type: "师徒", value: "传授", description: "", directed: true, values: { "f-trust": "o-hi" } },
      }),
    );
    const block = document.querySelector<HTMLElement>("[data-ghost-relation-fields]");
    expect(block).not.toBeNull();
    expect(rowsIn(block)).toEqual([["信任", "高"]]);
  });
});
