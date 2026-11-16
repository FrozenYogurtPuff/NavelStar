import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, openProposalPopup } from "../test-setup";
import type { Surface } from "../types";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";
import { railButton, railLabel } from "./railTestKit";

/**
 * ~~生成中作者自己换页，算接手本轮（CONTROL 10-13 问「你自己换了页，live 还会把你拽回提议那一页。要不要把自己换页也算接手？」，作者答
 * 「算」）。状态机那一下（`navigated`）在 `liveMode.test.ts`；这里问**会话认哪几下算换页**（`session.tsx` 的 `authorTurn`）……「接手了」认两样：
 * 胶囊上「轮播中」收掉（`liveCarousel`），下一条到了不把人拽过去~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」
 * live 本来就不拽人了，「换页算不算接手」没有东西可拦：`navigated`、`authorTurn`、`liveCarousel` 一起拿掉了。
 *
 * 这里问剩下的那件事：**作者自己换了页之后，live 不把他拽回去**——第二条流进来只排队、胶囊上只换总数，生成完也不跳；屏幕只跟着作者自己的
 * 动作走（胶囊上的「下一处」）。唯一自己动的一下照 CONTROL 10-15 第 1 条：光标没停在待处理的上（前面的都处理完了）时，新流进来的第一条
 * 亮起来、把人带过去。状态机那一层的判据在 `liveMode.test.ts`「不自动跳（作者 2026-10-15）」。
 *
 * 真组件树、真会话；提议从会话的口子送进去（同 `live-follow.test.tsx` 后一组：`noteProposalArrived` + `noteProposalLocated`），换页一律从屏幕上点。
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
    versionRootId: overrides.id,
    versionNumber: 1,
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

/**
 * 换页那一颗：~~顶部导航（顶栏是页面上第一个 `header`）~~ → 最左边图标栏里那一项（作者 11-14 批的左侧导航；「创作」→ 正文）。
 */
const topNav = (name: string) => railButton(railLabel(name));
/** 分页签那一项：~~当前这一页下面那一排（`aria-label="版图"`）~~ → 也在图标栏里。 */
const paneTab = (name: string) => railButton(name);
/** 顶栏上那一段胶囊条里的一颗（`LiveBar`，作者 10-14 挪到顶上）。 */
const capsuleButton = (name: string) => {
  // AI 顺势进的预览弹出栏收着（第二期 2c，`liveEnteredBy`）：胶囊条在那一栏最上面一格，先展开（作者也是这样点的）。
  openProposalPopup();
  return within(screen.getByRole("group", { name: "live mode 导航" })).getByRole("button", { name });
};

/** 一轮里第一条流过来：live 自己落到时间轴、选中 t3。作者人在创作页上发的话。~~「轮播中」~~（10-15 拿掉了）。 */
function firstLanded() {
  mount("write");
  // ~~`noteRoundStart()`~~：一轮开始那一下 10-15 随轮播拿掉了。
  arrive(renameT3, 0);
  expect(here()).toBe("plan:timeline");
  expect(session().timeNodeId).toBe("t3");
  expect(showing()).toBe("p1");
}

/** 同 `firstLanded`，第一条落在世界观「设定卡」那一格（k1）。 */
function worldLanded() {
  mount("write");
  arrive(describeK1, 0);
  expect(here()).toBe("world:setting");
  expect(session().conceptId).toBe("k1");
  expect(showing()).toBe("p4");
}

describe("作者自己换了页：live 不把他拽回去（作者 2026-10-15）", () => {
  /*
    ~~「顶部导航点到创作页：「轮播中」收掉，光标、协作历史一格不动；第二条到了不拽回去、计数涨到 2；这一轮生成完仍停在创作页」~~——判据里
    「「轮播中」收掉」那一半没了（作者 10-15 轮播拿掉了），剩下的照旧，第一条改落在世界观（CONTROL 派单那一个场面）。
  */
  it("第一条落在世界观后作者换到创作页：第二条流进来不把他拽回去、计数只换总数，生成完也不跳", () => {
    worldLanded();
    const reveal = session().liveReveal;
    const follow = session().liveFollow;

    fireEvent.click(topNav("创作"));
    expect(here()).toBe("write");
    // 换页只换页：光标还停在第一条上，没有再「跳过去」一次（`liveReveal`），协作历史不跟着滚（`liveFollow`）。
    expect(showing()).toBe("p4");
    expect(session().liveReveal).toBe(reveal);
    expect(session().liveFollow).toBe(follow);

    arrive(renameT3, 1);
    // 变异点：`proposed` 照旧把光标挪到新到的那一条（~~`advance`~~）——这里是 plan:timeline、亮着 p1，`liveReveal` 也换了一个号。
    expect(here()).toBe("write");
    expect(showing()).toBe("p4");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
    expect(session().liveReveal).toBe(reveal);

    act(() => session().noteRoundEnd());
    // 变异点：一轮结束跳回第一条待处理的（~~`roundEnd`~~，作者 10-11 那一句）——第一条在世界观，这里是 world:setting。
    expect(here()).toBe("write");
    expect(showing()).toBe("p4");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
  });

  it("故事计划里的分页签：时间轴 → 故事线；第二条（同在时间轴、另一刻）到了也不拽回时间轴、不改选中的那一刻", () => {
    firstLanded();
    fireEvent.click(paneTab("故事线"));
    expect(here()).toBe("plan:tree");
    // ~~变异「分页签不置 `manual`」：这里还是 true~~（`liveCarousel`、`manual` 10-15 拿掉了）。

    arrive(renameT1, 1);
    // 变异点：`proposed` 照旧把光标挪到新到的那一条（~~`advance`~~）——这里是 plan:timeline、选中 t1。
    expect(here()).toBe("plan:tree");
    expect(session().timeNodeId).toBe("t3");
    expect(showing()).toBe("p1");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
    act(() => session().noteRoundEnd());
    expect(here()).toBe("plan:tree");
  });

  /*
    ~~「对照：同一份流不换页，第二条把人带到故事线那一格；生成完跳回第一条（时间轴）」~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，
    永远停留在第一条。」同一份流，结论反过来：不换页第二条也不带过去；作者按「下一处」才过去，过去之后生成完也不跳回来。
  */
  it("对照：不换页，第二条到了也不带过去；作者按「下一处」才到故事线那一格，生成完不跳回时间轴", () => {
    firstLanded();
    arrive(moveNode, 1);
    // 变异点：`proposed` 照旧把光标挪到新到的那一条（~~`advance`~~）——这里是 plan:tree、亮着 p3。
    expect(here()).toBe("plan:timeline");
    expect(showing()).toBe("p1");
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });

    fireEvent.click(capsuleButton("下一处"));
    expect(here()).toBe("plan:tree");
    expect(showing()).toBe("p3");

    act(() => session().noteRoundEnd());
    // 变异点：一轮结束跳回第一条待处理的（~~`roundEnd`~~）——这里是 plan:timeline、亮着 p1。
    expect(here()).toBe("plan:tree");
    expect(showing()).toBe("p3");
  });

  it("对照：前面那一条已经处理掉、作者换到创作页：新流进来的第一条照旧亮起来、把人带过去（CONTROL 10-15 第 1 条）", () => {
    /*
      光标停在已应用的那一条上，不在待处理的上——这时候新流进来的第一条该亮（`lightFirst`），哪怕作者已经换了页。上面三条问的「不拽人」只管
      光标停在待处理的上那一种；把这一条也一起拦掉（只要作者换过页就一律不亮），作者把这一轮处理完、再问一句，新提的就再也不自己出来了。
    */
    firstLanded();
    act(() => session().noteProposalSettled("p1", "adopted", null, 0, 2));
    fireEvent.click(topNav("创作"));
    expect(here()).toBe("write");

    arrive(moveNode, 1);
    // 变异点：`lightFirst` 只看「有没有光标」、不看光标那一条还待不待处理——这里还在创作页、停在已应用的 1/2。
    expect(here()).toBe("plan:tree");
    expect(showing()).toBe("p3");
    expect(session().liveNav).toMatchObject({ at: 2, total: 2 });
  });
});

/*
  ~~下面这几条问的都是「哪几下算作者接手」（`authorTurn` / `turnOf` 认哪几个换页口子、点当前这一页算不算），作者 2026-10-15：「live mode不自动跳转，
  只要用户不点击，永远停留在第一条。」~~——live 不看作者在哪一页（不拽人走的是状态机 `lightFirst`，跟换页无关），`navigated`、`authorTurn`、`turnOf`
  连同各个口子上那一问一起拿掉了，这几条没有对象：

  - ~~「点的是当前这一页的导航：不算，照旧轮播、照旧带过去」~~、~~「点的是当前这一格的分页签：不算，第二条照旧带到 t1」~~：「不算」的那一边
    今天也不带过去，同「对照：不换页」那一条；
  - ~~「页面里的跨页跳转：时间轴详情里点「此刻发生的计划节点」那一个，跳到故事线，算」~~、~~「页面里的跨页跳转：时间轴详情里点一张关系卡，
    跳到世界观页，算；生成完也不拽回」~~：换页从哪一颗点进去不再要紧，同第一条；
  - ~~「会话的另几个换页口子」那一组（6 条）~~：`openWritingAt`、`openOutlineAt`、`revealCard`（落在当前这一格的不算、去另一页 / 另一格的算，3 条）、
    `askAgainAt` 换到别的页算不算接手——各个口子不再问 `authorTurn`（`session.tsx` 那几个 setter 回到只换页）。
*/
