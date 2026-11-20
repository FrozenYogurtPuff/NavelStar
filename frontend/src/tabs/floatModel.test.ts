import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { floatFormOf, navOfCard, placeOfCard } from "./floatTabs";
import {
  closeFloating,
  collabBackHome,
  enterThread,
  floatInTab,
  floatOutTab,
  focusedTab,
  focusFloat,
  focusSide,
  homeBecameThread,
  labelThread,
  moveTabTo,
  openPlace,
  parseTabs,
  placeInAt,
  threadGone,
  type Tab,
  type TabsState,
} from "./tabModel";

/**
 * 第三期：拖标签、变浮窗（作者 11-16「全部都做、设置不做；正文用现有章卡；点在浮窗里列表栏不跟」，`worker-out/tabs-fe/design-3.md`）——模型那一半：排序、跨组、
 * 整页进出浮窗、卡落进标签栏、浮窗里的整页算不算「同一个页面只有一份」、刚操作的是浮窗、浮窗里的协作照样改、读存。界面那一半在 e2e `tabs-drag.spec.ts`。
 */

const write = (id: string, chapter: string): Tab => ({ id, kind: "write", target: chapter });
const history: Tab = { id: "t5", kind: "history", target: null };
const home = (id: string): Tab => ({ id, kind: "collab", target: `home:${id}` });

function state(left: Tab[], right: Tab[], extra: Partial<TabsState> = {}): TabsState {
  return {
    left: { tabs: left, active: left[0]?.id ?? null, minimized: false },
    right: { tabs: right, active: right[0]?.id ?? null, minimized: false },
    focus: "left",
    seq: 10,
    ...extra,
  };
}

const ids = (s: TabsState, side: "left" | "right") => s[side].tabs.map((tab) => tab.id);

describe("拖标签：本组排序、跨组", () => {
  const s = state([write("t1", "c1"), write("t2", "c2"), write("t3", "c3")], [home("t4"), history]);

  it("本组里拖：插到指的位置（不算它自己那一排里数），成为当前标签", () => {
    const next = moveTabTo(s, "left", "t1", "left", 2);
    expect(ids(next, "left")).toEqual(["t2", "t3", "t1"]);
    expect(next.left.active).toBe("t1");
    expect(moveTabTo(s, "left", "t3", "left", 0).left.tabs.map((tab) => tab.id)).toEqual(["t3", "t1", "t2"]);
  });

  it("拖到另一组：插到那一组指的位置、成为那一组的当前标签、那一组是刚操作的；原来那一组落到旁边那个", () => {
    const next = moveTabTo({ ...s, left: { ...s.left, active: "t2" } }, "left", "t2", "right", 1);
    expect(ids(next, "left")).toEqual(["t1", "t3"]);
    expect(next.left.active).toBe("t3");
    expect(ids(next, "right")).toEqual(["t4", "t2", "t5"]);
    expect(next.right.active).toBe("t2");
    expect(next.focus).toBe("right");
  });

  it("越界的位置夹到两头；不在那一组的标签原样交回", () => {
    expect(ids(moveTabTo(s, "left", "t1", "right", 99), "right")).toEqual(["t4", "t5", "t1"]);
    expect(moveTabTo(s, "left", "t9", "right", 0)).toBe(s);
  });
});

describe("整页进出浮窗", () => {
  const s = state([write("t1", "c1"), history], [home("t4")]);

  it("拖到中间：同一个 id 挪进浮窗、刚操作的换成它；组里落到旁边那个", () => {
    const next = floatOutTab({ ...s, left: { ...s.left, active: "t5" } }, "left", "t5");
    expect(ids(next, "left")).toEqual(["t1"]);
    expect(next.left.active).toBe("t1");
    expect(next.floating).toEqual([history]);
    expect(next.floatFocus).toBe("t5");
    expect(focusedTab(next)).toEqual(history);
  });

  it("拖回标签栏：同一个 id 回到那一组指的位置、成为当前标签，浮窗里没了、刚操作的是那一组", () => {
    const out = floatOutTab(s, "left", "t5");
    const back = floatInTab(out, "t5", "right", 0);
    expect(ids(back, "right")).toEqual(["t5", "t4"]);
    expect(back.right.active).toBe("t5");
    expect(back.floating).toEqual([]);
    expect(back.floatFocus).toBeNull();
    expect(back.focus).toBe("right");
  });

  it("要开的那一页只开在浮窗里（openPlace，不经手的那几条）：切过去 = 刚操作的换成它，组里不另开（~~同一个页面只有一份~~，作者 11-19 多开；点出来的弹小列表，`TabsProvider`）", () => {
    const out = floatOutTab(s, "left", "t5");
    const unfocused = focusSide(out, "left");
    expect(unfocused.floatFocus).toBeNull();
    const again = openPlace(unfocused, { kind: "history", target: null });
    expect(again.floatFocus).toBe("t5");
    expect(ids(again, "left")).toEqual(["t1"]);
    expect(again.seq).toBe(unfocused.seq);
  });

  it("点一组里的标签、点组里、还原：刚操作的换回那一组；关掉浮窗那一页：它是刚操作的就换回组", () => {
    const out = floatOutTab(s, "left", "t5");
    expect(focusSide(out, "left").floatFocus).toBeNull();
    expect(focusFloat(focusSide(out, "left"), "t5").floatFocus).toBe("t5");
    const closed = closeFloating(out, "t5");
    expect(closed.floating).toEqual([]);
    expect(closed.floatFocus).toBeNull();
    expect(focusedTab(closed)?.id).toBe("t1");
  });
});

describe("浮窗里的卡落进标签栏", () => {
  const s = state([write("t1", "c1")], [home("t4")]);

  it("没开着：新开一个插在指的位置", () => {
    const next = placeInAt(s, { kind: "write", target: "c3" }, "left", 0);
    expect(next.left.tabs[0]).toEqual({ id: "t10", kind: "write", target: "c3" });
    expect(next.left.active).toBe("t10");
    expect(next.seq).toBe(11);
  });

  it("已经开着（组里）：照样新开一个插在指的位置，原来那个不动（多开，作者 11-19；~~挪那一个过来，不开第二份~~）", () => {
    const next = placeInAt(s, { kind: "write", target: "c1" }, "right", 1);
    expect(ids(next, "left")).toEqual(["t1"]);
    expect(ids(next, "right")).toEqual(["t4", "t10"]);
    expect(next.right.tabs[1]).toEqual({ id: "t10", kind: "write", target: "c1" });
    expect(next.right.active).toBe("t10");
    expect(next.focus).toBe("right");
    expect(next.seq).toBe(11);
  });
});

describe("浮窗里的协作照样改（主页点一条、‹ 列表、主页发一句、记标题、对话删了）", () => {
  const s = floatOutTab(state([write("t1", "c1")], [home("t4"), home("t6")]), "right", "t6");

  it("主页点一条：浮窗里那个主页就地变成那条对话；‹ 列表变回主页；删了那条也变回主页", () => {
    const entered = enterThread(s, "t6", "th-a", "第一句");
    expect(entered.floating).toEqual([{ id: "t6", kind: "collab", target: "thread:th-a", label: "第一句" }]);
    expect(collabBackHome(entered, "t6").floating?.[0].target).toBe("home:t6");
    expect(threadGone(entered, "th-a").floating?.[0].target).toBe("home:t6");
    expect(labelThread(entered, "th-a", "改过").floating?.[0].label).toBe("改过");
  });

  it("主页上发一句：浮窗里那个主页就地变成那一条（浮窗里不补主页）", () => {
    const next = homeBecameThread(s, "t6", "th-b");
    expect(next.floating?.[0].target).toBe("thread:th-b");
    expect(ids(next, "right")).toEqual(["t4"]);
  });

  it("那条对话在别处开着：切过去，浮窗里那个主页不动", () => {
    const opened = openPlace(s, { kind: "collab", target: "thread:th-c" }, "left");
    const next = enterThread(opened, "t6", "th-c");
    expect(next.floating?.[0].target).toBe("home:t6");
  });
});

describe("读存", () => {
  it("浮窗里的整页一起读回来；和组里同一个 id 的跳过、同一个页面（另一个 id）照样读回来（多开）；开书刚操作的是一组", () => {
    const raw = {
      left: { tabs: [{ id: "t1", kind: "write", target: "c1" }], active: "t1", minimized: false },
      right: { tabs: [{ id: "t2", kind: "collab", target: "home:t2" }], active: "t2", minimized: false },
      focus: "left",
      seq: 3,
      floating: [
        { id: "t5", kind: "history", target: null },
        { id: "t1", kind: "tree", target: null },
        { id: "t7", kind: "write", target: "c1" },
      ],
      floatFocus: "t5",
    };
    const read = parseTabs(raw, () => true)!;
    expect(read.floating).toEqual([
      { id: "t5", kind: "history", target: null },
      { id: "t7", kind: "write", target: "c1" },
    ]);
    expect(read.floatFocus).toBeNull();
    expect(read.seq).toBe(8);
    // 书里没了的跳过。
    expect(parseTabs(raw, (place) => place.kind !== "history")!.floating).toEqual([{ id: "t7", kind: "write", target: "c1" }]);
    // 老记录没有这两格。
    const legacy = parseTabs({ left: raw.left, right: raw.right, focus: "left", seq: 3 }, () => true)!;
    expect(legacy.floating).toEqual([]);
  });
});

describe("标签 ⇄ 浮窗的换算", () => {
  it("拖成浮窗：正文那一章、一张设定卡 / 一条关系、一份参考资料是卡；总览和别的页是整页；设置、调试、没章的正文不行", () => {
    expect(floatFormOf({ kind: "write", target: "c2" })).toEqual({ kind: "card", card: { kind: "chapter", id: "c2" } });
    expect(floatFormOf({ kind: "setting", target: "concept:k1" })).toEqual({ kind: "card", card: { kind: "concept", id: "k1" } });
    expect(floatFormOf({ kind: "setting", target: "relation:rel1" })).toEqual({ kind: "card", card: { kind: "relation", id: "rel1" } });
    expect(floatFormOf({ kind: "material", target: "m1" })).toEqual({ kind: "card", card: { kind: "material", id: "m1" } });
    for (const kind of ["tree", "volumes", "timeline", "chronology", "history", "collab"] as const) expect(floatFormOf({ kind, target: null })).toEqual({ kind: "page" });
    expect(floatFormOf({ kind: "setting", target: null })).toEqual({ kind: "page" });
    expect(floatFormOf({ kind: "settings", target: null })).toEqual({ kind: "none" });
    // 调试页（合调试页时补的：第三期从没有它的 main 起，这里原来漏了它、整条函数编不过）：同设置，拖不成浮窗。
    expect(floatFormOf({ kind: "debug", target: null })).toEqual({ kind: "none" });
    expect(floatFormOf({ kind: "write", target: null })).toEqual({ kind: "none" });
  });

  it("卡拖回标签栏：章 / 设定卡 / 关系 / 参考资料 / 章纲 / 卷 / 故事线 / 计划节点 / 时间点 / 节拍各落到那一页；笔记、写作守则不行", () => {
    const beat = work.chapters.flatMap((chapter) => chapter.beats.map((one) => ({ chapter: chapter.id, id: one.id })))[0];
    expect(placeOfCard({ kind: "chapter", id: "c2" }, work)).toEqual({ kind: "write", target: "c2" });
    expect(placeOfCard({ kind: "concept", id: "k1" }, work)).toEqual({ kind: "setting", target: "concept:k1" });
    expect(placeOfCard({ kind: "relation", id: "rel1" }, work)).toEqual({ kind: "setting", target: "relation:rel1" });
    expect(placeOfCard({ kind: "material", id: "m1" }, work)).toEqual({ kind: "material", target: "m1" });
    expect(placeOfCard({ kind: "chapterOutline", id: "c1" }, work)).toEqual({ kind: "volumes", target: null });
    expect(placeOfCard({ kind: "volume", id: "v1" }, work)).toEqual({ kind: "volumes", target: null });
    expect(placeOfCard({ kind: "line", id: "l1" }, work)).toEqual({ kind: "tree", target: null });
    expect(placeOfCard({ kind: "planNode", id: "n1" }, work)).toEqual({ kind: "tree", target: null });
    expect(placeOfCard({ kind: "timeNode", id: "t1" }, work)).toEqual({ kind: "timeline", target: null });
    expect(placeOfCard({ kind: "beat", id: beat.id }, work)).toEqual({ kind: "write", target: beat.chapter });
    expect(placeOfCard({ kind: "beat", id: "不在了" }, work)).toBeNull();
    expect(placeOfCard({ kind: "note", id: "n" }, work)).toBeNull();
    expect(placeOfCard({ kind: "writingRule", id: "r" }, work)).toBeNull();
    expect(navOfCard({ kind: "line", id: "l1" })).toEqual({ lineId: "l1" });
    expect(navOfCard({ kind: "timeNode", id: "t1" })).toEqual({ timelineNodeOverride: "t1" });
  });
});
