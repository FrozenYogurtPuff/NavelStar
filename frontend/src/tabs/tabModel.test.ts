import { describe, expect, it } from "vitest";
import {
  activateTab,
  activeTab,
  closeOthers,
  closeRight,
  closeTab,
  collabBackHome,
  collabTarget,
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
  parseTabs,
  restoreGroup,
  swapGroups,
  swapWidthPatch,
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

  it("在另一组开着：那个标签挪到刚操作的那一组、放在当前标签右边、切过去；原来那一组落到它旁边那一个", () => {
    let state = defaultTabs("c1");
    state = openPlace(state, chapter("c3"), "right");
    expect(ids(state, "right")).toEqual(["collab:home:t1", "write:c3"]);
    state = activateTab(state, "left", "t0");
    state = openPlace(state, chapter("c3"));
    expect(ids(state, "left")).toEqual(["write:c1", "write:c3"]);
    expect(ids(state, "right")).toEqual(["collab:home:t1"]);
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
    expect(ids(swapped, "left")).toEqual(["collab:home:t1"]);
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

  it("协作主页可以开任意多个；图标栏「协作」：这一组有主页就切过去，没有就新开一个", () => {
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

  it("主页里点一条：这个标签变成那条对话（带标题）；那条在别处开着就挪过来、切过去，这个主页不动；「‹ 列表」变回主页", () => {
    let state = defaultTabs("c1");
    state = enterThread(state, "t1", "th-a", "这一章开头会不会太慢？");
    expect(state.right.tabs).toEqual([{ id: "t1", kind: "collab", target: "thread:th-a", label: "这一章开头会不会太慢？" }]);
    // 右组再开一个主页，从它里面点同一条：那一条已经开着（同一组就是切过去，不挪），主页留着。
    state = openPlace(state, nextCollabPlace(state, "home"), "right");
    const home = focusedTab(state)!.id;
    state = enterThread(state, home, "th-a");
    expect(ids(state, "right")).toEqual(["collab:thread:th-a", `collab:home:${home}`]);
    expect(focusedTab(state)?.target).toBe("thread:th-a");
    // 那一条在另一组开着：挪到这个主页右边。
    state = openPlace(state, threadPlace("th-c"), "left");
    state = enterThread(state, home, "th-c");
    expect(ids(state, "left")).toEqual(["write:c1"]);
    expect(ids(state, "right")).toEqual(["collab:thread:th-a", `collab:home:${home}`, "collab:thread:th-c"]);
    // 「‹ 列表」：变回主页（同一个标签）。
    state = collabBackHome(state, "t1");
    expect(ids(state, "right")).toEqual(["collab:home:t1", `collab:home:${home}`, "collab:thread:th-c"]);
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
