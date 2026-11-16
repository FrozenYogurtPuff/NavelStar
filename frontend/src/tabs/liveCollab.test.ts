import { describe, expect, it } from "vitest";
import type { Tab, TabsState } from "./tabModel";
import { liveCollabOf, visibleCollabOf } from "./TabsProvider";

/**
 * live 跟哪一个协作标签（`liveCollabOf`）和看得见的那个协作标签（`visibleCollabOf`）。作者 11-16「回到主页就收掉」（order-tabs2-fixups ②A）：协作主页不是哪一条对话，
 * 不跟；一组是主页、另一组是对话时跟那条对话，不管聚焦在哪一组。`collab` 那几下（主页里点一条、图标栏「协作」、新开标签开在哪一组）照旧认看得见的那个（主页也算）。
 * 真浏览器那两条在 e2e `dual-run.spec.ts`。
 */

const write: Tab = { id: "t1", kind: "write", target: "c1" };
const home = (id: string): Tab => ({ id, kind: "collab", target: `home:${id}` });
const thread = (id: string, threadId: string): Tab => ({ id, kind: "collab", target: `thread:${threadId}` });
const draft = (id: string): Tab => ({ id, kind: "collab", target: `draft:${id}` });

function state(left: Tab, right: Tab, focus: "left" | "right", minimized: { left?: boolean; right?: boolean } = {}): TabsState {
  return {
    left: { tabs: [left], active: left.id, minimized: minimized.left === true },
    right: { tabs: [right], active: right.id, minimized: minimized.right === true },
    focus,
    seq: 10,
  };
}

const liveId = (s: TabsState) => liveCollabOf(s)?.tab.id ?? null;
const visibleId = (s: TabsState) => visibleCollabOf(s)?.tab.id ?? null;

describe("live 跟哪一个协作标签", () => {
  it("只有一个协作主页看得见：不跟任何一条（回到主页就收掉）；看得见的那个照旧是它", () => {
    const s = state(write, home("t2"), "left");
    expect(liveId(s)).toBeNull();
    expect(visibleId(s)).toBe("t2");
  });

  it("一组是协作主页（聚焦）、另一组是对话：跟那条对话；看得见的那个是聚焦的那个主页", () => {
    const s = state(home("t3"), thread("t2", "th-a"), "left");
    expect(liveId(s)).toBe("t2");
    expect(visibleId(s)).toBe("t3");
    expect(liveId(state(thread("t2", "th-a"), home("t3"), "right"))).toBe("t2");
  });

  it("两组都是对话：跟聚焦的那一组；新对话（还没建）也算对话", () => {
    expect(liveId(state(thread("t2", "th-a"), thread("t3", "th-b"), "right"))).toBe("t3");
    expect(liveId(state(thread("t2", "th-a"), thread("t3", "th-b"), "left"))).toBe("t2");
    expect(liveId(state(draft("t2"), thread("t3", "th-b"), "left"))).toBe("t2");
  });

  it("两组都是主页、或对话那一组最小化了：不跟任何一条", () => {
    expect(liveId(state(home("t2"), home("t3"), "left"))).toBeNull();
    expect(liveId(state(home("t2"), thread("t3", "th-b"), "left", { right: true }))).toBeNull();
    expect(liveId(state(write, thread("t3", "th-b"), "left"))).toBe("t3");
  });
});
