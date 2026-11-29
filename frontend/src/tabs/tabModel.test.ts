import { describe, expect, it } from "vitest";
import {
  activateTab,
  activeTab,
  closeOthers,
  closeRight,
  closeTab,
  collabBackHome,
  collabTarget,
  copiesOf,
  openNewPlace,
  retargetTab,
  draftBecameThread,
  enterThread,
  homeBecameThread,
  labelThread,
  nextCollabPlace,
  openCollabHome,
  threadGone,
  threadPlace,
  defaultTabs,
  findPlace,
  fixedGroup,
  focusedTab,
  focusSide,
  minimizeGroup,
  openPlace,
  openSideFor,
  pairedGroups,
  parseTabs,
  restoreGroup,
  swapGroups,
  swapWidthPatch,
  type TabPlace,
  type TabsState,
} from "./tabModel";
import { DEFAULT_APPEARANCE, fitGroupWidth, pairedRange, RIGHT_RANGE } from "../appearance";

/** 两组标签页的模型（作者 11-15 批，单子 order-tabs 第 1–2 节；`tabModel.ts`）。 */
const chapter = (id: string): TabPlace => ({ kind: "write", target: id });
const ids = (state: TabsState, side: "left" | "right") => state[side].tabs.map((tab) => `${tab.kind}:${tab.target ?? ""}`);

describe("tabModel：开在刚操作的那一组；开着就切过去、不挪；同一个页面能开好几个（作者 11-19 多开，~~同一个页面只有一份~~）", () => {
  it("新书：左组一个正文、右组一个协作，刚操作的是左组", () => {
    const state = defaultTabs("c1");
    expect(ids(state, "left")).toEqual(["write:c1"]);
    expect(ids(state, "right")).toEqual(["collab:home:t1"]);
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

  it("在另一组开着：切到那一组的那一个、那一组变成刚操作的，不挪（~~挪到刚操作的那一组~~，作者 11-19「取消之前的移动策略」）", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"), "right");
    expect(ids(state, "right")).toEqual(["collab:home:t1", "write:c3"]);
    state = activateTab(state, "left", "t0");
    state = activateTab(state, "right", "t1");
    state = focusSide(state, "left");
    state = openPlace(state, chapter("c3"));
    expect(ids(state, "left")).toEqual(["write:c1"]);
    expect(ids(state, "right")).toEqual(["collab:home:t1", "write:c3"]);
    expect(state.right.active).toBe("t2");
    expect(state.focus).toBe("right");
    expect(findPlace(state, chapter("c3"))?.side).toBe("right");
  });

  it("openNewPlace：开着也照开一个（同一组、另一组都行），插在那一组当前标签右边、切过去；openPlace 有好几份时先认那一组眼前那个", () => {
    let state = defaultTabs("c1");
    state = openNewPlace(state, chapter("c1"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c1"]);
    expect(state.left.active).toBe("t2");
    state = openNewPlace(state, chapter("c1"), "right");
    expect(ids(state, "right")).toEqual(["collab:home:t1", "write:c1"]);
    expect(state.focus).toBe("right");
    expect(copiesOf(state, chapter("c1")).map((copy) => [copy.side, copy.tab.id])).toEqual([
      ["left", "t0"],
      ["left", "t2"],
      ["right", "t3"],
    ]);
    // 左组眼前是 t0：再开 c1 只是切回左组那一个眼前的（不换成 t2）。
    state = activateTab(state, "left", "t0");
    expect(openPlace(state, chapter("c1"), "left").left.active).toBe("t0");
    // 左组眼前是别的：认那一组里头一个。
    state = openNewPlace(state, chapter("c5"), "left");
    expect(openPlace(state, chapter("c1"), "left").left.active).toBe("t0");
    // 那一组没有：认另一组眼前那个。
    expect(focusedTab(openPlace(focusSide(state, "right"), chapter("c5"), "right"))?.id).toBe("t4");
  });

  it("整书视图、设定卡（每张卡、每条关系分开）一样：openPlace 开着就切过去，openNewPlace 照开第二份", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, { kind: "tree", target: null });
    state = openPlace(state, { kind: "tree", target: null });
    state = openPlace(state, { kind: "setting", target: "concept:k1" });
    state = openPlace(state, { kind: "setting", target: "relation:rel1" });
    state = openPlace(state, { kind: "setting", target: "concept:k1" });
    expect(ids(state, "left")).toEqual(["write:c1", "tree:", "setting:concept:k1", "setting:relation:rel1"]);
    state = openNewPlace(state, { kind: "tree", target: null });
    expect(ids(state, "left").filter((id) => id === "tree:")).toHaveLength(2);
  });

  it("协作的一条对话也能开两份（作者 11-20 定「能开两份，在答时另一边等着」；~~只许一份~~）：openNewPlace 照开；主页就地变成那一条也照变；openPlace（不经手的）切到开着的那一个、不挪", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace("th1"), "right");
    state = activateTab(state, "left", "t0");
    state = openNewPlace(state, threadPlace("th1"), "left");
    expect(ids(state, "left")).toEqual(["write:c1", "collab:thread:th1"]);
    expect(ids(state, "right")).toEqual(["collab:home:t1", "collab:thread:th1"]);
    expect(focusedTab(state)?.target).toBe("thread:th1");
    expect(state.focus).toBe("left");
    // 右组的主页就地变成同一条（「新建页面」那一路，`retargetTab`）：现在三份。
    state = retargetTab(state, "t1", threadPlace("th1"));
    expect(copiesOf(state, threadPlace("th1"))).toHaveLength(3);
    // 记标题、对话删了：每一份都改。
    state = labelThread(state, "th1", "雨夜来信");
    expect(copiesOf(state, threadPlace("th1")).map((copy) => copy.tab.label)).toEqual(["雨夜来信", "雨夜来信", "雨夜来信"]);
    state = threadGone(state, "th1");
    expect(copiesOf(state, threadPlace("th1"))).toHaveLength(0);
    expect([...state.left.tabs, ...state.right.tabs].filter((tab) => collabTarget(tab)?.kind === "home")).toHaveLength(3);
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
    expect(ids(swapped, "left")).toEqual(["collab:home:t1"]);
    expect(ids(swapped, "right")).toEqual(["write:c1"]);
    expect(swapped.focus).toBe("right");
    expect(focusedTab(swapped)).toMatchObject({ kind: "write" });
  });
});

describe("tabModel：读回存着的那一份", () => {
  it("书里没有了的章跳过、当前没了落到第一个、同一个页面开着好几个照样都读回来（多开，同一条对话也是）、同一个 id 只认头一次、形状不对整份不要", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"));
    state = openPlace(state, chapter("gone"));
    const raw = JSON.parse(JSON.stringify(state)) as TabsState;
    raw.left.tabs.push({ id: "t9", kind: "write", target: "c3" });
    raw.left.tabs.push({ id: "t9", kind: "write", target: "c4" });
    raw.right.tabs.push({ id: "t10", kind: "collab", target: "thread:th1" }, { id: "t11", kind: "collab", target: "thread:th1" });
    const back = parseTabs(raw, (place) => place.target !== "gone")!;
    expect(ids(back, "left")).toEqual(["write:c1", "write:c3", "write:c3"]);
    expect(ids(back, "right")).toEqual(["collab:home:t1", "collab:thread:th1", "collab:thread:th1"]);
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

/**
 * 两组放同一种时两组的上下限同一套（单子 order-1119-layout-text B 第 0 条，CONTROL 定「取较严的那个」）：RAILPOS 报的那一种——两组都是页面、右组拖到最宽 1008，
 * 左组只剩 192，互换后右组夹到 260、换回去回不到原样。改成两组各在同一个 [最窄, 最宽] 里，互换前摆得出来的摆法互换后也摆得出来。
 */
describe("tabModel：两组放同一种时上下限两边一样，互换两次回到原样", () => {
  const top = { ...DEFAULT_APPEARANCE, railPosition: "top" as const };
  const left = { ...DEFAULT_APPEARANCE, railPosition: "left" as const };
  const pages = openPlace(defaultTabs("c1"), chapter("c3"), "right");

  it("哪几种算「放同一种」：两组都是页面、两组都是协作算；一组协作一组页面不算（协作那一组带着自己的宽换过去）；有一组最小化不算", () => {
    expect(pairedGroups(pages)).toBe(true);
    expect(pairedGroups(openCollabHome(defaultTabs("c1")))).toBe(true);
    expect(pairedGroups(defaultTabs("c1"))).toBe(false);
    expect(pairedGroups(swapGroups(defaultTabs("c1")))).toBe(false);
    expect(pairedGroups(minimizeGroup(pages, "left"))).toBe(false);
  });

  it("最窄取两个最窄里大的、最宽取两个最宽里小的：1440、图标栏在上，侧栏开着 [260, 940]，侧栏收着 [432, 1008]；图标栏在左 [260, 872] / [364, 1008]", () => {
    // 侧栏开着：两组共 1440 − 240 = 1200。定宽那一组原来 [260, 1008]，另一组 [192, 940]。
    expect(pairedRange(1200, 1440, 240, 0)).toEqual({ min: 260, max: 940 });
    // 侧栏收着：两组共 1440（`rightMaxWidth` 照旧减着列表栏那 240，最宽还是 1008）。另一组 [432, 1180]。
    expect(pairedRange(1440, 1440, 240, 0)).toEqual({ min: 432, max: 1008 });
    expect(pairedRange(1132, 1440, 240, 68)).toEqual({ min: 260, max: 872 });
    expect(pairedRange(1372, 1440, 240, 68)).toEqual({ min: 364, max: 1008 });
    // 窄到两组连 260 都给不起：一人一半。
    expect(pairedRange(500, 740, 240, 0)).toEqual({ min: 250, max: 250 });
    expect(pairedRange(501, 741, 240, 0)).toEqual({ min: 250, max: 251 });
  });

  it("没量出两组多宽（0）照旧按右栏那一套夹；量出来了按两组同一套夹", () => {
    expect(fitGroupWidth(top, 9999, 1440)).toBe(1008);
    expect(fitGroupWidth(top, 100, 1440)).toBe(RIGHT_RANGE.min);
    expect(fitGroupWidth(top, 9999, 1440, 1200)).toBe(940);
    expect(fitGroupWidth(top, 100, 1440, 1440)).toBe(432);
    expect(fitGroupWidth(top, 700, 1440, 1200)).toBe(700);
  });

  it("RAILPOS 那一种：右组拖到最宽（现在停在 940，左组 260），互换后右组写成 260、画 260，换回去 940——两头都不夹", () => {
    for (const [look, space] of [
      [top, 1200],
      [top, 1440],
      [left, 1132],
      [left, 1372],
    ] as const) {
      const { min, max } = pairedRange(space, 1440, look.leftWidth, look === top ? 0 : 68);
      for (const wanted of [0, min, Math.round((min + max) / 2), max, 99999]) {
        const right = fitGroupWidth(look, wanted, 1440, space);
        const once = swapWidthPatch(pages, { left: space - right, right });
        expect(once).not.toBeNull();
        const drawn = fitGroupWidth(look, (once as { rightWidthSwapped: number }).rightWidthSwapped, 1440, space);
        // 互换后右组画的就是原来左组那个宽，左组就是原来右组那个宽。
        expect(drawn).toBe(space - right);
        const twice = swapWidthPatch(swapGroups(pages), { left: right, right: drawn });
        expect(fitGroupWidth(look, (twice as { rightWidthSwapped: number }).rightWidthSwapped, 1440, space)).toBe(right);
      }
    }
  });
});

describe("tabModel：互换时宽度跟着页面走（作者 11-19 单子 A 第 6 条）", () => {
  const measured = { left: 900, right: 500 };

  it("一组协作、一组页面：定宽的就是协作那一组，换过去宽度本来就跟着它——不写（写了会把按窗口夹过的数盖回存着的那个）", () => {
    const state = defaultTabs("c1");
    expect(swapWidthPatch(state, measured)).toBeNull();
    expect(swapWidthPatch(swapGroups(state), measured)).toBeNull();
  });

  it("两组都是页面：互换后右组定宽、里面换成了原来左组那一页——写成它互换前的宽（左 900 → 右 900，左组占剩下的就是 500）", () => {
    const state = openPlace(defaultTabs("c1"), chapter("c3"), "right");
    expect(fixedGroup(state)).toEqual({ side: "right", width: "page" });
    expect(swapWidthPatch(state, measured)).toEqual({ rightWidthSwapped: 900 });
    // 换回去：量到的是左 500、右 900，右组又写成 500。
    expect(swapWidthPatch(swapGroups(state), { left: 500, right: 900 })).toEqual({ rightWidthSwapped: 500 });
    // 小数四舍五入（量出来的宽可能带小数）。
    expect(swapWidthPatch(state, { left: 899.6, right: 500.4 })).toEqual({ rightWidthSwapped: 900 });
  });

  it("两组都是协作：右组定宽（协作那一个宽 `rightWidth`），换成原来左组那一条的宽", () => {
    const both = openCollabHome(defaultTabs("c1"));
    expect(activeTab(both.left)?.kind).toBe("collab");
    expect(fixedGroup(both)).toEqual({ side: "right", width: "collab" });
    expect(swapWidthPatch(both, measured)).toEqual({ rightWidth: 900 });
  });

  it("有一组最小化：谁都不定宽，不写", () => {
    expect(swapWidthPatch(minimizeGroup(defaultTabs("c1"), "right"), measured)).toBeNull();
  });

  it("勾选「交换区域时不修改布局宽度」（keepLayoutWidth = true）：页+页与协+协不写宽，页+协（左/右两向）按换完后定宽那一侧的原宽写入，最小化不写", () => {
    // 1. 页 + 协（默认：左正文 800、右协作 400）：换完协作到左组且左组定宽 → 写 rightWidth: 800（保持左 800 / 右 400）。
    const pageCollab = defaultTabs("c1");
    expect(swapWidthPatch(pageCollab, { left: 800, right: 400 }, true)).toEqual({ rightWidth: 800 });
    // 再换回去（左协作 800、右正文 400）：换完协作回右组且右组定宽 → 写 rightWidth: 400（保持左 800 / 右 400）。
    expect(swapWidthPatch(swapGroups(pageCollab), { left: 800, right: 400 }, true)).toEqual({ rightWidth: 400 });
    // 小数四舍五入。
    expect(swapWidthPatch(pageCollab, { left: 839.6, right: 556.4 }, true)).toEqual({ rightWidth: 840 });

    // 2. 页 + 页：换完仍是右组定宽（rightWidthSwapped）→ 不写宽，两边维持左 L / 右 R。
    const pages = openPlace(defaultTabs("c1"), chapter("c3"), "right");
    expect(swapWidthPatch(pages, { left: 840, right: 556 }, true)).toBeNull();
    expect(swapWidthPatch(swapGroups(pages), { left: 840, right: 556 }, true)).toBeNull();

    // 3. 协 + 协：换完仍是右组定宽（rightWidth）→ 不写宽，两边维持左 L / 右 R。
    const collabs = openCollabHome(defaultTabs("c1"));
    expect(swapWidthPatch(collabs, { left: 700, right: 500 }, true)).toBeNull();
    expect(swapWidthPatch(swapGroups(collabs), { left: 700, right: 500 }, true)).toBeNull();

    // 4. 任一组最小化：fixedGroup 为 null → 不写宽。
    expect(swapWidthPatch(minimizeGroup(pageCollab, "left"), { left: 44, right: 1156 }, true)).toBeNull();
    expect(swapWidthPatch(minimizeGroup(pageCollab, "right"), { left: 1156, right: 44 }, true)).toBeNull();
  });

  it("边界核查（keepLayoutWidth = true）：侧栏收起协作极窄 260 / 正文 1136（超 70% = 1008），或侧栏展开协作最宽 1008 / 正文 192（低过 260），经 fitGroupWidth 夹紧后合法且后续互换可逆", () => {
    const look = { ...DEFAULT_APPEARANCE, railPosition: "top" as const, leftWidth: 240 };
    const pageCollab = defaultTabs("c1");
    // 情况 A：1440 宽、侧栏收起（总宽 1396），右协作 260、左正文 1136 → 互换写入 1136，fitGroupWidth 夹到 1008（右正文 388，不溢出且非 0）。
    const patchA = swapWidthPatch(pageCollab, { left: 1136, right: 260 }, true) as { rightWidth: number };
    expect(patchA).toEqual({ rightWidth: 1136 });
    const leftAfterA = fitGroupWidth(look, patchA.rightWidth, 1440, 0);
    const rightAfterA = 1396 - leftAfterA;
    expect(leftAfterA).toBe(1008);
    expect(rightAfterA).toBe(388);
    // 夹入合法区间后继续互换完全可逆（左 1008 / 右 388 稳定不变）。
    const patchABack = swapWidthPatch(swapGroups(pageCollab), { left: leftAfterA, right: rightAfterA }, true) as { rightWidth: number };
    expect(fitGroupWidth(look, patchABack.rightWidth, 1440, 0)).toBe(388);

    // 情况 B：1440 宽、侧栏开着（总宽 1200），右协作 1008、左正文 192 → 互换写入 192，fitGroupWidth 夹到 260（右正文 940）。
    const patchB = swapWidthPatch(pageCollab, { left: 192, right: 1008 }, true) as { rightWidth: number };
    expect(patchB).toEqual({ rightWidth: 192 });
    const leftAfterB = fitGroupWidth(look, patchB.rightWidth, 1440, 0);
    const rightAfterB = 1200 - leftAfterB;
    expect(leftAfterB).toBe(260);
    expect(rightAfterB).toBe(940);
    const patchBBack = swapWidthPatch(swapGroups(pageCollab), { left: leftAfterB, right: rightAfterB }, true) as { rightWidth: number };
    expect(fitGroupWidth(look, patchBBack.rightWidth, 1440, 0)).toBe(940);
  });
});

describe("tabModel：开在哪一组", () => {
  it("刚操作的那一组当前是协作：开在另一组（不盖掉对话）；另一组最小化着就还在这一组；要开的是协作本身就在刚操作的那一组", () => {
    let state = activateTab(defaultTabs("c1"), "right", "t1");
    expect(state.focus).toBe("right");
    expect(openSideFor(state, chapter("c3"))).toBe("left");
    expect(openSideFor(state, { kind: "collab", target: "home:t9" })).toBe("right");
    state = minimizeGroup(state, "left");
    expect(openSideFor(state, chapter("c3"))).toBe("right");
    // 刚操作的那一组当前是一页：就开在这一组。
    expect(openSideFor(defaultTabs("c1"), chapter("c3"))).toBe("left");
  });
});

describe("tabModel：协作标签（第二期，单子 5.1）", () => {
  it("新书右组是一个协作主页；第一期存下的那个协作（target 是 null）读回来是主页", () => {
    expect(collabTarget(defaultTabs("c1").right.tabs[0])).toEqual({ kind: "home" });
    const raw = JSON.parse(JSON.stringify(defaultTabs("c1"))) as TabsState;
    (raw.right.tabs[0] as { target: string | null }).target = null;
    expect(ids(parseTabs(raw, () => true)!, "right")).toEqual(["collab:home:t1"]);
  });

  it("协作主页可以开任意多个；`openCollabHome`（~~图标栏「协作」~~：作者 11-20 起图标栏点了新开，11-21 起开着就切到最近用过的那一个协作标签——`TabsProvider.openOrSwitch`）：这一组有主页就切过去，没有就新开一个", () => {
    let state = defaultTabs("c1");
    // 左组（刚操作的）没有主页：新开一个。
    state = openCollabHome(state);
    expect(ids(state, "left")).toEqual(["write:c1", "collab:home:t2"]);
    expect(focusedTab(state)?.id).toBe("t2");
    // 再点一次：切过去，不再开。
    state = activateTab(state, "left", "t0");
    state = openCollabHome(state);
    expect(ids(state, "left")).toEqual(["write:c1", "collab:home:t2"]);
    // 再直接开一个主页：两个主页并存。
    state = openPlace(state, nextCollabPlace(state, "home"));
    expect(state.left.tabs.filter((tab) => collabTarget(tab)?.kind === "home")).toHaveLength(2);
  });

  it("主页里点一条：这个标签变成那条对话（带标题）；那条在别处开着就切过去（不挪，作者 11-19；~~挪过来~~），这个主页不动；「‹ 列表」变回主页", () => {
    let state = defaultTabs("c1");
    state = enterThread(state, "t1", "th-a", "这一章开头会不会太慢？");
    expect(state.right.tabs).toEqual([{ id: "t1", kind: "collab", target: "thread:th-a", label: "这一章开头会不会太慢？" }]);
    // 右组再开一个主页，从它里面点同一条：那一条已经开着（同一组就是切过去，不挪），主页留着。
    state = openPlace(state, nextCollabPlace(state, "home"), "right");
    const home = focusedTab(state)!.id;
    state = enterThread(state, home, "th-a");
    expect(ids(state, "right")).toEqual(["collab:thread:th-a", `collab:home:${home}`]);
    expect(focusedTab(state)?.target).toBe("thread:th-a");
    // 那一条在另一组开着：切到那一组的那一个，不挪（~~挪到这个主页右边~~）。
    state = openPlace(state, threadPlace("th-c"), "left");
    const other = focusedTab(state)!.id;
    state = activateTab(state, "right", home);
    state = enterThread(state, home, "th-c");
    expect(ids(state, "left")).toEqual(["write:c1", "collab:thread:th-c"]);
    expect(ids(state, "right")).toEqual(["collab:thread:th-a", `collab:home:${home}`]);
    expect(state.focus).toBe("left");
    expect(focusedTab(state)?.id).toBe(other);
    // 「‹ 列表」：变回主页（同一个标签）。
    state = collabBackHome(state, "t1");
    expect(ids(state, "right")).toEqual(["collab:home:t1", `collab:home:${home}`]);
  });

  it("新对话发出第一句建起来：那个标签改指那一条；改标题；删掉那一条：指着它的标签变回主页", () => {
    let state = openPlace(defaultTabs("c1"), nextCollabPlace(defaultTabs("c1"), "draft"), "right");
    const draft = focusedTab(state)!.id;
    expect(collabTarget(focusedTab(state)!)).toEqual({ kind: "draft" });
    state = draftBecameThread(state, draft, "th-b", "北衙三年前是什么样子");
    expect(focusedTab(state)).toMatchObject({ target: "thread:th-b", label: "北衙三年前是什么样子" });
    state = labelThread(state, "th-b", "北衙三年前是什么样子，帮我补一段");
    expect(focusedTab(state)?.label).toBe("北衙三年前是什么样子，帮我补一段");
    state = threadGone(state, "th-b");
    expect(collabTarget(focusedTab(state)!)).toEqual({ kind: "home" });
  });

  it("在主页上发一句、建起一条新对话：这个主页标签就地变成那一条（同一个 id）、切着，左边原位补一个新主页；不是主页的标签不动", () => {
    // 每个协作标签一份协作格（作者 11-16，单子 order-dual-run）：那一句在主页这个标签那一份上答，标签换了 id 就是另一份、这一份一看不见就卸了。
    let state = defaultTabs("c1");
    state = homeBecameThread(state, "t1", "th-n", "第一句");
    expect(state.right.tabs).toEqual([
      { id: "t2", kind: "collab", target: "home:t2" },
      { id: "t1", kind: "collab", target: "thread:th-n", label: "第一句" },
    ]);
    expect(state.right.active).toBe("t1");
    expect(state.focus).toBe("right");
    expect(state.seq).toBe(3);
    // 不是主页（对话 / 正文）：原样交回。
    expect(homeBecameThread(state, "t1", "th-x")).toBe(state);
    expect(homeBecameThread(state, "t0", "th-x")).toBe(state);
  });

  it("对话标签的标题存下来、读回来还在", () => {
    const state = enterThread(defaultTabs("c1"), "t1", "th-a", "第一轮问的");
    const back = parseTabs(JSON.parse(JSON.stringify(state)), () => true)!;
    expect(back.right.tabs[0]).toEqual({ id: "t1", kind: "collab", target: "thread:th-a", label: "第一轮问的" });
  });
});
