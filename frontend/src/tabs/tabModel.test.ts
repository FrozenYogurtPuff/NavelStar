import { describe, expect, it } from "vitest";
import {
  activateTab,
  closeOthers,
  closeRight,
  closeTab,
  defaultTabs,
  findPlace,
  fixedGroup,
  focusedTab,
  focusSide,
  minimizeGroup,
  openPlace,
  openSideFor,
  parseTabs,
  restoreGroup,
  swapGroups,
  type TabPlace,
  type TabsState,
} from "./tabModel";

/** 两组标签页的模型（作者 11-15 批，单子 order-tabs 第 1–2 节；`tabModel.ts`）。 */
const chapter = (id: string): TabPlace => ({ kind: "write", target: id });
const ids = (state: TabsState, side: "left" | "right") => state[side].tabs.map((tab) => `${tab.kind}:${tab.target ?? ""}`);

describe("tabModel：同一个页面只有一份、开在刚操作的那一组", () => {
  it("新书：左组一个正文、右组一个协作，刚操作的是左组", () => {
    const state = defaultTabs("c1");
    expect(ids(state, "left")).toEqual(["write:c1"]);
    expect(ids(state, "right")).toEqual(["collab:"]);
    expect(state.focus).toBe("left");
    expect(focusedTab(state)).toMatchObject({ kind: "write", target: "c1" });
  });

  it("开一章新的：放在当前标签右边、切过去；同一章再开一次只是切过去，不开第二份", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"));
    state = openPlace(state, chapter("c2"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c3", "write:c2"]);
    expect(focusedTab(state)?.target).toBe("c2");
    state = openPlace(state, chapter("c3"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c3", "write:c2"]);
    expect(focusedTab(state)?.target).toBe("c3");
    // 当前是 c3：再开一章，插在 c3 右边。
    state = openPlace(state, chapter("c4"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c3", "write:c4", "write:c2"]);
  });

  it("在另一组开着：那个标签挪到刚操作的那一组、放在当前标签右边、切过去；原来那一组落到它旁边那一个", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"), "right");
    expect(ids(state, "right")).toEqual(["collab:", "write:c3"]);
    state = activateTab(state, "left", "t0");
    state = openPlace(state, chapter("c3"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c3"]);
    expect(ids(state, "right")).toEqual(["collab:"]);
    expect(state.right.active).toBe("t1");
    expect(state.focus).toBe("left");
    expect(findPlace(state, chapter("c3"))?.side).toBe("left");
  });

  it("整书视图每种一份；设定卡按每张卡、每条关系分开", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, { kind: "tree", target: null });
    state = openPlace(state, { kind: "tree", target: null });
    state = openPlace(state, { kind: "setting", target: "concept:k1" });
    state = openPlace(state, { kind: "setting", target: "relation:rel1" });
    state = openPlace(state, { kind: "setting", target: "concept:k1" });
    expect(ids(state, "left")).toEqual(["write:c1", "tree:", "setting:concept:k1", "setting:relation:rel1"]);
  });
});

describe("tabModel：关、最小化、互换", () => {
  const four = () => {
    let state = defaultTabs("c1");
    for (const id of ["c2", "c3", "c4"]) state = openPlace(state, chapter(id));
    return state;
  };

  it("关当前标签落到右边那个，最右边那个关掉落到左边那个；关别的不换当前", () => {
    let state = four();
    state = activateTab(state, "left", state.left.tabs[1].id);
    state = closeTab(state, "left", state.left.tabs[1].id);
    expect(focusedTab(state)?.target).toBe("c3");
    state = activateTab(state, "left", state.left.tabs[2].id);
    state = closeTab(state, "left", state.left.tabs[2].id);
    expect(focusedTab(state)?.target).toBe("c3");
    state = closeTab(state, "left", state.left.tabs[0].id);
    expect(ids(state, "left")).toEqual(["write:c3"]);
    state = closeTab(state, "left", state.left.tabs[0].id);
    expect(state.left).toMatchObject({ tabs: [], active: null });
  });

  it("关闭其他 / 关闭右侧", () => {
    const state = four();
    const second = state.left.tabs[1].id;
    expect(ids(closeOthers(state, "left", second), "left")).toEqual(["write:c2"]);
    expect(closeOthers(state, "left", second).left.active).toBe(second);
    const right = closeRight(state, "left", second);
    expect(ids(right, "left")).toEqual(["write:c1", "write:c2"]);
    // 当前那个（c4）被关掉了：切到点的那一个。
    expect(right.left.active).toBe(second);
  });

  it("最小化一组：刚操作的换成另一组；另一组那颗不起作用（两组不能同时最小化）；还原 / 点竖条里的标签回原样", () => {
    let state = four();
    state = minimizeGroup(state, "left");
    expect(state.left.minimized).toBe(true);
    expect(state.focus).toBe("right");
    expect(minimizeGroup(state, "right")).toBe(state);
    // 最小化着的那一组不会因为点 / 打字变成刚操作的（只有还原、点竖条里的标签）。
    expect(focusSide(state, "left")).toBe(state);
    const restored = restoreGroup(state, "left");
    expect(restored.left).toMatchObject({ minimized: false, active: state.left.active });
    expect(restored.focus).toBe("left");
    const picked = restoreGroup(state, "left", state.left.tabs[0].id);
    expect(picked.left.active).toBe(state.left.tabs[0].id);
    // 往最小化着的那一组开东西也会把它还原。
    expect(openPlace(state, chapter("c9"), "left").left.minimized).toBe(false);
  });

  it("左右互换：两组整组对换，刚操作的那一组跟着内容走", () => {
    const state = defaultTabs("c1");
    const swapped = swapGroups(state);
    expect(ids(swapped, "left")).toEqual(["collab:"]);
    expect(ids(swapped, "right")).toEqual(["write:c1"]);
    expect(swapped.focus).toBe("right");
    expect(focusedTab(swapped)).toMatchObject({ kind: "write" });
  });
});

describe("tabModel：读回存着的那一份", () => {
  it("书里没有了的章跳过、当前没了落到第一个、重复的只留一个、形状不对整份不要", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"));
    state = openPlace(state, chapter("gone"));
    const raw = JSON.parse(JSON.stringify(state)) as TabsState;
    raw.left.tabs.push({ id: "t9", kind: "write", target: "c3" });
    const back = parseTabs(raw, (place) => place.target !== "gone")!;
    expect(ids(back, "left")).toEqual(["write:c1", "write:c3"]);
    expect(back.left.active).toBe(back.left.tabs[0].id);
    expect(back.seq).toBeGreaterThanOrEqual(state.seq);
    expect(parseTabs({ left: "x" }, () => true)).toBeNull();
    expect(parseTabs(null, () => true)).toBeNull();
  });

  it("两组都最小化着就都还原；刚操作的那一组最小化着就换成另一组", () => {
    const state = defaultTabs("c1");
    const raw = { ...state, left: { ...state.left, minimized: true }, right: { ...state.right, minimized: true } };
    const back = parseTabs(raw, () => true)!;
    expect([back.left.minimized, back.right.minimized]).toEqual([false, false]);
    const one = parseTabs({ ...state, left: { ...state.left, minimized: true } }, () => true)!;
    expect(one.focus).toBe("right");
  });
});

describe("tabModel：两组谁定宽（协作窄、页面宽）", () => {
  it("新书（左正文、右协作）：右组定宽、宽是协作那一格；互换以后协作在左：左组定宽、还是协作那一格的宽", () => {
    const state = defaultTabs("c1");
    expect(fixedGroup(state)).toEqual({ side: "right", width: "collab" });
    expect(fixedGroup(swapGroups(state))).toEqual({ side: "left", width: "collab" });
  });

  it("两组当前都是页面：右组定宽、宽是右组放页面那一个（正文放进 400 宽一定糊）；有一组最小化：谁都不定宽", () => {
    let state = openPlace(defaultTabs("c1"), chapter("c3"), "right");
    expect(fixedGroup(state)).toEqual({ side: "right", width: "page" });
    // 右组切回协作那个标签：又是协作那一格的宽。
    state = activateTab(state, "right", "t1");
    expect(fixedGroup(state)).toEqual({ side: "right", width: "collab" });
    expect(fixedGroup(minimizeGroup(state, "left"))).toBeNull();
    expect(fixedGroup(minimizeGroup(state, "right"))).toBeNull();
  });
});

describe("tabModel：开在哪一组", () => {
  it("刚操作的那一组当前是协作：开在另一组（不盖掉对话）；另一组最小化着就还在这一组；要开的是协作本身就在刚操作的那一组", () => {
    let state = activateTab(defaultTabs("c1"), "right", "t1");
    expect(state.focus).toBe("right");
    expect(openSideFor(state, chapter("c3"))).toBe("left");
    expect(openSideFor(state, { kind: "collab", target: null })).toBe("right");
    state = minimizeGroup(state, "left");
    expect(openSideFor(state, chapter("c3"))).toBe("right");
    // 刚操作的那一组当前是一页：就开在这一组。
    expect(openSideFor(defaultTabs("c1"), chapter("c3"))).toBe("left");
  });
});
