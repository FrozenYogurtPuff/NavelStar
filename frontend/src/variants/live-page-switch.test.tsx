import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Surface } from "../types";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 生成中作者自己换页，算接手本轮（CONTROL 10-13 问「你自己换了页，live 还会把你拽回提议那一页。要不要把自己换页也算接手？」，作者答
 * 「算」）。状态机那一下（`navigated`）在 `liveMode.test.ts`；这里问**会话认哪几下算换页**（`session.tsx` 的 `authorTurn`）：
 *
 * - 算：顶部导航换到另一页、分页签换到另一格、页面里点了跨页跳转（时间轴详情里那几颗），会话露出去的 `openWritingAt` / `openOutlineAt` /
 *   `revealCard` / `askAgainAt` 换到别的页；
 * - 不算：点的就是当前这一页 / 这一格、live 自己落点换的页。
 *
 * 真组件树、真会话；提议从会话的口子送进去（同 `live-follow.test.tsx` 后一组：`noteRoundStart`、`noteProposalArrived` + `noteProposalLocated`），
 * 换页一律从屏幕上点。「接手了」认两样：胶囊上「轮播中」收掉（`liveCarousel`：生成中、队列不空时只差 `manual`），下一条到了不把人拽过去。
 */

let current: Session | null = null;

function Probe() {
  current = useSession();
  return null;
}

function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

function mount(initialSurface: Surface = "write") {
  current = null;
  render(
    <SessionProvider work={work} initialSurface={initialSurface}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
}

function item(overrides: Partial<ChangeItemView> & { id: string }): ChangeItemView {
  return {
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: `g-${overrides.id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 落到故事计划「时间轴」那一格、选中 t3（青绫抵司）。 */
const renameT3 = item({
  id: "p1",
  kind: "time.point.rename",
  target: { id: "t3" },
  payload: { title: "青绫入司" },
  base: { exists: true, title: "青绫抵司", description: "北衙旧纸出现在他手里。界限被第一次试探。" },
});
/** 同一格、另一刻：t1（入司夜）。 */
const renameT1 = item({
  id: "p2",
  position: 1,
  kind: "time.point.rename",
  target: { id: "t1" },
  payload: { title: "初雪那夜" },
  base: { exists: true, title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" },
});
/** 落到故事计划「故事线」那一格（另一格）。 */
const moveNode = item({
  id: "p3",
  position: 2,
  kind: "plan.node.move",
  target: { id: "n6" },
  payload: { after_id: "n1" },
  base: { exists: true, parent_id: null, after_id: "n3" },
});
/** 落到世界观「设定卡」那一格、选中 k1（沈砚，`t3` 那一版）。同 `live-structure.test.tsx` 那一条。 */
const describeK1 = item({
  id: "p4",
  kind: "card.description",
  target: { kind: "concept", id: "k1" },
  payload: { description: "巡夜司夜官，肩上带伤。" },
  base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "巡夜司夜官，已受伤。" },
});

function targetOf(one: ChangeItemView): LiveTarget {
  const located = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(located)) throw new Error(`夹具坏了：定位不住（${located.unlocatable}）`);
  return located;
}

/** 这一轮流过来一条、面板读到了。 */
function arrive(one: ChangeItemView, rank: number) {
  const target = targetOf(one);
  act(() => {
    session().noteProposalArrived(one.id);
    session().noteProposalLocated(one.id, target, null, rank, 1);
  });
}

const here = () => {
  const now = session();
  return now.surface === "plan" ? `plan:${now.planPane}` : now.surface === "world" ? `world:${now.worldPane}` : now.surface;
};
const showing = () => session().liveTarget?.itemId ?? null;

/** 顶部导航那一颗（「创作」「故事计划」「世界观」）：顶栏是页面上第一个 `header`（浮窗卡那几层各有自己的抬头）。 */
const topNav = (name: string) => {
  const bar = document.querySelector("header");
  if (bar === null) throw new Error("顶栏不在");
  return within(bar).getByRole("button", { name });
};
/** 当前这一页下面那一排分页签（`aria-label="版图"`）。 */
const paneTab = (name: string) => within(screen.getByRole("navigation", { name: "版图" })).getByRole("button", { name });

/** 一轮开了，第一条流过来：live 自己落到时间轴、选中 t3，「轮播中」。作者人在创作页上发的话。 */
function firstLanded() {
  mount("write");
  act(() => session().noteRoundStart());
  arrive(renameT3, 0);
  expect(here()).toBe("plan:timeline");
  expect(session().timeNodeId).toBe("t3");
  expect(showing()).toBe("p1");
  // live 自己落点换的页不算接手：变异「`landAt` 也置 `manual`」时这里就是 false。
  expect(session().liveCarousel).toBe(true);
}

/** 同 `firstLanded`，第一条落在世界观「设定卡」那一格（k1）。 */
function worldLanded() {
  mount("write");
  act(() => session().noteRoundStart());
  arrive(describeK1, 0);
  expect(here()).toBe("world:setting");
  expect(session().conceptId).toBe("k1");
  expect(session().liveCarousel).toBe(true);
}

describe("作者自己换页：算接手本轮", () => {
  it("顶部导航点到创作页：「轮播中」收掉，光标、协作历史一格不动；第二条到了不拽回去、计数涨到 2；这一轮生成完仍停在创作页", () => {
    firstLanded();
    const reveal = session().liveReveal;
    const follow = session().liveFollow;

    fireEvent.click(topNav("创作"));
    expect(here()).toBe("write");
    // 变异「顶部导航不置 `manual`」：这里还是 true。
    expect(session().liveCarousel).toBe(false);
    // 只置 `manual`：光标还停在第一条上，没有再「跳过去」一次（`liveReveal`），协作历史不跟着滚（`liveFollow`）。
    expect(showing()).toBe("p1");
    expect(session().liveReveal).toBe(reveal);
    expect(session().liveFollow).toBe(follow);

    arrive(moveNode, 1);
    expect(here()).toBe("write");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
    expect(session().liveCarousel).toBe(false);

    act(() => session().noteRoundEnd());
    expect(here()).toBe("write");
    expect(showing()).toBe("p1");
  });

  it("对照：同一份流不换页，第二条把人带到故事线那一格；生成完跳回第一条（时间轴）", () => {
    firstLanded();
    arrive(moveNode, 1);
    expect(here()).toBe("plan:tree");
    expect(showing()).toBe("p3");
    expect(session().liveCarousel).toBe(true);

    act(() => session().noteRoundEnd());
    expect(here()).toBe("plan:timeline");
    expect(showing()).toBe("p1");
  });

  it("点的是当前这一页的导航：不算，照旧轮播、照旧带过去", () => {
    firstLanded();
    fireEvent.click(topNav("故事计划"));
    expect(here()).toBe("plan:timeline");
    // 变异「点当前这一页也算」：这里是 false，下面那一条也就不带过去了。
    expect(session().liveCarousel).toBe(true);
    arrive(moveNode, 1);
    expect(here()).toBe("plan:tree");
    expect(showing()).toBe("p3");
  });

  it("故事计划里的分页签：时间轴 → 故事线，算；第二条（同在时间轴、另一刻）到了也不拽回时间轴", () => {
    firstLanded();
    fireEvent.click(paneTab("故事线"));
    expect(here()).toBe("plan:tree");
    // 变异「分页签不置 `manual`」：这里还是 true，下面第二条把人拽回时间轴。
    expect(session().liveCarousel).toBe(false);
    arrive(renameT1, 1);
    expect(here()).toBe("plan:tree");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
    act(() => session().noteRoundEnd());
    expect(here()).toBe("plan:tree");
  });

  it("点的是当前这一格的分页签：不算，第二条照旧带到 t1", () => {
    firstLanded();
    fireEvent.click(paneTab("时间轴"));
    expect(session().liveCarousel).toBe(true);
    arrive(renameT1, 1);
    expect(here()).toBe("plan:timeline");
    expect(session().timeNodeId).toBe("t1");
    expect(showing()).toBe("p2");
  });

  it("页面里的跨页跳转：时间轴详情里点「此刻发生的计划节点」那一个，跳到故事线，算", () => {
    firstLanded();
    fireEvent.click(screen.getByRole("button", { name: /青绫私信/ }));
    expect(here()).toBe("plan:tree");
    expect(session().nodeId).toBe("n3");
    expect(session().liveCarousel).toBe(false);
    arrive(renameT1, 1);
    expect(here()).toBe("plan:tree");
  });

  it("页面里的跨页跳转：时间轴详情里点一张关系卡，跳到世界观页，算；生成完也不拽回", () => {
    firstLanded();
    fireEvent.click(screen.getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }));
    expect(here()).toBe("world:setting");
    expect(session().liveCarousel).toBe(false);
    arrive(renameT1, 1);
    expect(here()).toBe("world:setting");
    act(() => session().noteRoundEnd());
    expect(here()).toBe("world:setting");
  });
});

/*
  会话露出去的另几个换页口子（`openWritingAt` / `openOutlineAt` / `revealCard` / `askAgainAt`）：界面上的调用处全是作者点的（时序图、大纲、
  卷与章那一拍、搜索、浮窗卡「在主界面打开」、卡上「让 agent 按新原文重出」），这里直接调，问换到别的页算、落在当前这一页不算。
*/
describe("会话的另几个换页口子", () => {
  it("`openWritingAt`：从时间轴去正文，算", () => {
    firstLanded();
    act(() => session().openWritingAt({ chapterId: "c1", beatId: null }));
    expect(here()).toBe("write");
    expect(session().liveCarousel).toBe(false);
    arrive(moveNode, 1);
    expect(here()).toBe("write");
  });

  it("`openOutlineAt`：从时间轴去大纲那一格，算", () => {
    firstLanded();
    act(() => session().openOutlineAt({ scope: "chapter", id: "c1" }));
    expect(here()).toBe("plan:volumes");
    expect(session().liveCarousel).toBe(false);
  });

  it("`revealCard`：浮窗卡「在主界面打开」去世界观页，算；落在当前这一格（时间轴那一刻）的不算", () => {
    firstLanded();
    act(() => session().revealCard({ kind: "timeNode", id: "t3" }));
    expect(here()).toBe("plan:timeline");
    expect(session().liveCarousel).toBe(true);
    act(() => session().revealCard({ kind: "concept", id: "k1" }));
    expect(here()).toBe("world:setting");
    expect(session().liveCarousel).toBe(false);
  });

  /*
    同一大页里换到另一格也是换页（分页签那一条的同一个口径）：`revealCard` 问的是落点那一格（`session.tsx` 的 `turnOf`），不只是哪一页。
    变异「`turnOf` 里 plan / world 两支丢掉那一格、只剩 `surface`」时，两条各红各的：比出来还是同一页同一格，不送 `navigated`。
  */
  it("`revealCard`：在故事计划「时间轴」那一格，打开一个计划节点去「故事线」那一格，算", () => {
    firstLanded();
    act(() => session().revealCard({ kind: "planNode", id: "n3" }));
    expect(here()).toBe("plan:tree");
    expect(session().nodeId).toBe("n3");
    expect(session().liveCarousel).toBe(false);
    arrive(renameT1, 1);
    expect(here()).toBe("plan:tree");
  });

  it("`revealCard`：在世界观「设定卡」那一格，打开一份参考资料去「参考资料」那一格，算", () => {
    worldLanded();
    act(() => session().revealCard({ kind: "material", id: "m1" }));
    expect(here()).toBe("world:material");
    expect(session().materialId).toBe("m1");
    expect(session().liveCarousel).toBe(false);
  });

  it("`askAgainAt`：被带回创作页的对话，算", () => {
    firstLanded();
    act(() =>
      session().askAgainAt({ threadId: "nowhere", text: "换一种写法", derivedFromItemId: null, direction: null, quote: null }),
    );
    expect(here()).toBe("write");
    expect(session().liveCarousel).toBe(false);
  });
});
