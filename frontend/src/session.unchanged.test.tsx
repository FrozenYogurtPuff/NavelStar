import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { versionAt } from "./model";
import { SessionProvider, useSession, type Session } from "./session";
import type { Work } from "./types";

/*
 * 「改一格 / 换位置 / 排顺序 / 换开关」那几种立刻发的写，用现值再调一次一个请求都不发，换一个值照发（NOWRITE 返工 2，CONTROL 12-25）。
 * 表里每一行对得上报告 `fe-report-2.md` 第 2 节那张表的「不发」那一类：写入链那一道（`SlotWriteJob.unlessUnchanged` / `QueueWriteJob.unchanged`）、
 * 打字那一路的 `noChange`、按下那一刻和屏幕比的那几处，各在这里有一行。「现值」都从会话此刻那一份现算（不抄死在表里：夹具改了也还是「原样再调一次」）。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = "2026-11-25T00:00:00Z";
const source: Work = {
  ...work,
  notes: [{ id: "note1", body: "旧笔记", createdAt: NOW, updatedAt: NOW, folderId: null }],
  noteFolders: [
    { id: "folder1", parentId: null, title: "旧文件夹" },
    { id: "folder2", parentId: null, title: "另一个" },
  ],
  writingRules: [{ id: "rule1", text: "少用比喻", enabled: true, createdAt: NOW, updatedAt: NOW, sourceChangeItemId: null, scope: [] }],
  lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [{ id: "L1", name: "备注", type: "text" as const, options: [] }] } : line)),
  cardCategories: (work.cardCategories ?? []).map((one, at) =>
    at === 0 ? { ...one, fields: [{ id: "F1", name: "备注", type: "text" as const, options: [] }], template: "模板", description: "说明" } : one,
  ),
};

type Sent = { url: string; method: string };
function backend() {
  const spy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const body = url === "/api/card-categories" ? { cardCategories: source.cardCategories } : { revision: 2 };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}
const writesOf = (spy: ReturnType<typeof backend>): Sent[] =>
  spy.mock.calls
    .map(([input, init]) => ({ url: String(input), method: (init?.method ?? "GET").toUpperCase() }))
    .filter((one) => one.method !== "GET");

function live() {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={source}>
      <Capture />
    </SessionProvider>,
  );
  return () => {
    if (seen.current === null) throw new Error("session missing");
    return seen.current;
  };
}

/** 把写入链跑完（合并器里的推出去、链上的等落定）。 */
async function settle(session: () => Session) {
  await act(async () => {
    await (session().settleWrites() ?? Promise.resolve(true));
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
}

const ids = <T extends { id: string }>(rows: readonly T[]): string[] => rows.map((one) => one.id);
const byPosition = <T extends { position: number }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => a.position - b.position);
const swapFirstTwo = (order: readonly string[]): string[] => [order[1], order[0], ...order.slice(2)];

type Row = {
  /** 会话上的那个函数（报告那张表的「函数」一格）。 */
  fn: string;
  /** 发哪条接口（认请求的 url 片段）。 */
  url: RegExp;
  same: (s: Session) => void;
  changed: (s: Session) => void;
};

const plan = (s: Session) => s.planWork;
const siblingsOf = (s: Session, nodeId: string) => {
  const node = plan(s).nodes.find((one) => one.id === nodeId)!;
  return byPosition(plan(s).nodes.filter((one) => one.lineId === node.lineId && one.parentId === node.parentId));
};
const timeSiblingsOf = (s: Session, nodeId: string) => {
  const node = plan(s).timeNodes.find((one) => one.id === nodeId)!;
  return byPosition(plan(s).timeNodes.filter((one) => one.parentId === node.parentId));
};
const chaptersIn = (s: Session, volumeId: string | null) =>
  plan(s).chapters.filter((one) => one.volumeId === volumeId).map((one) => one.id);
const beatsOf = (s: Session, chapterId: string) => plan(s).chapters.find((one) => one.id === chapterId)!.beats;
const firstBeat = (s: Session) => {
  const chapter = plan(s).chapters.find((one) => one.beats.length >= 2)!;
  return { chapter, beat: chapter.beats[0] };
};
const concept = (s: Session) => plan(s).concepts[0];
const relation = (s: Session) => plan(s).relations[0];
const category = (s: Session) => (plan(s).cardCategories ?? [])[0];

const rows: Row[] = [
  {
    fn: "updateConcept（换分类）",
    url: /\/concepts\//,
    same: (s) => s.updateConcept(concept(s).id, { type: concept(s).type }),
    changed: (s) => s.updateConcept(concept(s).id, { type: `${concept(s).type}乙` }),
  },
  {
    fn: "updateRelation（值）",
    url: /\/relations\//,
    same: (s) => s.updateRelation(relation(s).id, { value: relation(s).value }),
    changed: (s) => s.updateRelation(relation(s).id, { value: `${relation(s).value}乙` }),
  },
  {
    fn: "updateRelation（方向）",
    url: /\/relations\//,
    same: (s) => s.updateRelation(relation(s).id, { directed: relation(s).directed }),
    changed: (s) => s.updateRelation(relation(s).id, { directed: !relation(s).directed }),
  },
  {
    fn: "renameStoryLine",
    url: /\/story-lines\//,
    same: (s) => void s.renameStoryLine("l1", plan(s).lines.find((one) => one.id === "l1")!.title),
    changed: (s) => void s.renameStoryLine("l1", "改过的线名"),
  },
  {
    fn: "reorderStoryLines",
    url: /\/story-lines/,
    same: (s) => s.reorderStoryLines(ids(byPosition(plan(s).lines))),
    changed: (s) => s.reorderStoryLines(swapFirstTwo(ids(byPosition(plan(s).lines)))),
  },
  {
    fn: "setStoryLineFields",
    url: /\/story-lines\//,
    same: (s) => void s.setStoryLineFields("l1", plan(s).lines.find((one) => one.id === "l1")!.fields),
    changed: (s) => void s.setStoryLineFields("l1", [{ id: "L1", name: "备注改", type: "text", options: [] }]),
  },
  {
    fn: "renameVolume",
    url: /\/volumes\//,
    same: (s) => void s.renameVolume("v1", plan(s).volumes.find((one) => one.id === "v1")!.title),
    changed: (s) => void s.renameVolume("v1", "改过的卷名"),
  },
  {
    fn: "reorderVolumes",
    url: /\/volumes/,
    same: (s) => s.reorderVolumes(ids(byPosition(plan(s).volumes))),
    changed: (s) => s.reorderVolumes(swapFirstTwo(ids(byPosition(plan(s).volumes)))),
  },
  {
    fn: "setChapterStatuses",
    url: /\/chapters\/status/,
    same: (s) => void s.setChapterStatuses(new Map([["c1", plan(s).chapters.find((one) => one.id === "c1")!.status]])),
    changed: (s) => void s.setChapterStatuses(new Map([["c1", plan(s).chapters.find((one) => one.id === "c1")!.status === "final" ? "draft" : "final"]])),
  },
  {
    fn: "relocateChapter",
    url: /\/chapters\/c1\/location/,
    same: (s) => void s.relocateChapter("c1", "v1", chaptersIn(s, "v1")),
    changed: (s) => void s.relocateChapter("c1", "v1", swapFirstTwo(chaptersIn(s, "v1"))),
  },
  {
    fn: "reorderPlanNode",
    url: /node-order/,
    same: (s) => void s.reorderPlanNode("n1", siblingsOf(s, "n1").findIndex((one) => one.id === "n1")),
    changed: (s) => void s.reorderPlanNode("n1", siblingsOf(s, "n1").length - 1),
  },
  {
    fn: "movePlanNode",
    url: /\/plan-nodes\/n3\/move/,
    same: (s) => {
      const siblings = siblingsOf(s, "n3");
      const at = siblings.findIndex((one) => one.id === "n3");
      void s.movePlanNode("n3", { lineId: "l1", parentId: null, afterId: at === 0 ? null : siblings[at - 1].id });
    },
    changed: (s) => void s.movePlanNode("n3", { lineId: "l1", parentId: "n1", afterId: null }),
  },
  {
    fn: "reorderMaterials",
    url: /\/materials/,
    same: (s) => s.reorderMaterials(ids(byPosition(plan(s).materials))),
    changed: (s) => s.reorderMaterials(swapFirstTwo(ids(byPosition(plan(s).materials)))),
  },
  {
    fn: "setCardExistence",
    url: /\/existence/,
    same: (s) => s.setCardExistence("concept", concept(s).id, { existsFrom: concept(s).existsFrom }),
    changed: (s) => s.setCardExistence("concept", concept(s).id, { existsFrom: plan(s).timeNodes.find((one) => one.kind !== "folder")!.id }),
  },
  {
    fn: "relocateTimeNode",
    url: /\/time-nodes\/t2\/location/,
    same: (s) => void s.relocateTimeNode("t2", "sf2", timeSiblingsOf(s, "t2").findIndex((one) => one.id === "t2")),
    changed: (s) => void s.relocateTimeNode("t2", "sf2", 0),
  },
  {
    fn: "reorderBeats",
    url: /\/beats\/order/,
    same: (s) => {
      const { chapter } = firstBeat(s);
      void s.reorderBeats(chapter.id, ids(beatsOf(s, chapter.id)));
    },
    changed: (s) => {
      const { chapter } = firstBeat(s);
      void s.reorderBeats(chapter.id, swapFirstTwo(ids(beatsOf(s, chapter.id))));
    },
  },
  {
    fn: "setBeatColor（writeBeatPatch）",
    url: /\/beats\//,
    same: (s) => s.setBeatColor(firstBeat(s).beat.id, firstBeat(s).beat.color),
    changed: (s) => s.setBeatColor(firstBeat(s).beat.id, firstBeat(s).beat.color === "#123456" ? "#654321" : "#123456"),
  },
  {
    fn: "setBeatTailFollowing（writeBeatPatch）",
    url: /\/beats\//,
    same: (s) => s.setBeatTailFollowing(firstBeat(s).beat.id, firstBeat(s).beat.tailFollowing === true),
    changed: (s) => s.setBeatTailFollowing(firstBeat(s).beat.id, firstBeat(s).beat.tailFollowing !== true),
  },
  {
    fn: "setCardCategoryFields",
    url: /\/card-categories\//,
    same: (s) => void s.setCardCategoryFields(category(s).id, category(s).fields),
    changed: (s) => void s.setCardCategoryFields(category(s).id, [{ id: "F1", name: "备注改", type: "text", options: [] }]),
  },
  {
    fn: "setCardCategoryTemplate（打字那一路，noChange）",
    url: /\/card-categories\//,
    same: (s) => void s.setCardCategoryTemplate(category(s).id, category(s).template),
    changed: (s) => void s.setCardCategoryTemplate(category(s).id, `${category(s).template}改`),
  },
  {
    fn: "setCardCategoryDescription（打字那一路，noChange）",
    url: /\/card-categories\//,
    same: (s) => void s.setCardCategoryDescription(category(s).id, category(s).description),
    changed: (s) => void s.setCardCategoryDescription(category(s).id, `${category(s).description}改`),
  },
  {
    fn: "writeCardText（那一刻没有自己的版本：和那一刻生效的那一份比，noChange）",
    url: /\/cards\/relation\/rel1\/text/,
    same: (s) => {
      const card = plan(s).relations.find((one) => one.id === "rel1")!;
      expect("t4" in card.snapshots, "夹具：rel1 在 t4 没有自己那一版").toBe(false);
      s.writeCardText("relation", "rel1", "t4", versionAt(plan(s), card, "t4").text);
    },
    changed: (s) => s.writeCardText("relation", "rel1", "t4", "t4 那一刻改过的描述"),
  },
  {
    fn: "moveNote（按下那一刻和屏幕比，原来就有）",
    url: /\/notes\/note1/,
    same: (s) => s.moveNote("note1", null),
    changed: (s) => s.moveNote("note1", "folder1"),
  },
  {
    fn: "moveNoteFolder（按下那一刻和屏幕比，原来就有）",
    url: /\/note-folders\/folder2/,
    same: (s) => s.moveNoteFolder("folder2", null),
    changed: (s) => s.moveNoteFolder("folder2", "folder1"),
  },
];

describe("现值再调一次不发、换一个值照发", () => {
  it.each(rows.map((row) => [row.fn, row] as const))("%s", async (_name, row) => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    act(() => row.same(session()));
    await settle(session);
    expect(writesOf(spy), "现值再调一次").toEqual([]);
    act(() => row.changed(session()));
    await settle(session);
    const sent = writesOf(spy);
    expect(sent.length, "换一个值").toBeGreaterThan(0);
    expect(sent.some((one) => row.url.test(one.url)), `换一个值发的是 ${JSON.stringify(sent)}`).toBe(true);
  });
});

/*
 * 设定卡名字走合并器（NOWRITE 返工 3，CONTROL 12-25）：~~每打一下立刻发一笔~~。同别名那一格：停手再发、存不上字留着等重试；换分类那一半照旧立刻发。
 */
describe("设定卡名字走合并器", () => {
  const first = (s: Session) => s.planWork.concepts[0];
  const titleWrites = (spy: ReturnType<typeof backend>) =>
    spy.mock.calls
      .filter(([input, init]) => /\/concepts\//.test(String(input)) && (init?.method ?? "GET").toUpperCase() === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)) as { title?: string; type?: string; base?: unknown });

  it("连打三个字只发一笔，发的是最后那一版", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    const was = first(session()).title;
    for (const tail of ["甲", "甲乙", "甲乙丙"]) act(() => session().updateConcept(first(session()).id, { title: `${was}${tail}` }));
    expect(titleWrites(spy)).toEqual([]);
    await settle(session);
    expect(titleWrites(spy).map((one) => one.title)).toEqual([`${was}甲乙丙`]);
  });

  it("打一个字再删掉：0 笔", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    const was = first(session()).title;
    act(() => session().updateConcept(first(session()).id, { title: `${was}啊` }));
    act(() => session().updateConcept(first(session()).id, { title: was }));
    await settle(session);
    expect(writesOf(spy)).toEqual([]);
  });

  it("清空再接着打：不报错、并成一笔", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    act(() => session().updateConcept(first(session()).id, { title: "" }));
    act(() => session().updateConcept(first(session()).id, { title: "新名" }));
    await settle(session);
    expect(titleWrites(spy).map((one) => one.title)).toEqual(["新名"]);
    expect(session().saveStatus).toBe("saved");
  });

  it("存不上：屏幕上的字还在；重试照发那一版", async () => {
    let fail = true;
    const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (fail && method === "PATCH" && /\/concepts\//.test(url)) return new Response(JSON.stringify({ error: "unreachable" }), { status: 503, headers: { "Content-Type": "application/json" } });
      const body = url === "/api/card-categories" ? { cardCategories: source.cardCategories } : { revision: 2 };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", spy);
    const session = live();
    await settle(session);
    const id = first(session()).id;
    act(() => session().updateConcept(id, { title: "存不上的名字" }));
    await settle(session);
    expect(session().planWork.concepts.find((one) => one.id === id)?.title).toBe("存不上的名字");
    expect(session().saveStatus).toBe("error");
    fail = false;
    spy.mockClear();
    act(() => session().retryWrite?.());
    await settle(session);
    const sent = spy.mock.calls.filter(([input, init]) => /\/concepts\//.test(String(input)) && (init?.method ?? "GET").toUpperCase() === "PATCH");
    expect(sent.map(([, init]) => (JSON.parse(String(init?.body)) as { title: string }).title)).toEqual(["存不上的名字"]);
    expect(session().planWork.concepts.find((one) => one.id === id)?.title).toBe("存不上的名字");
  });

  it("改名后立刻删卡：先发改名、再发删除", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    const id = first(session()).id;
    act(() => session().updateConcept(id, { title: "改了名就删" }));
    act(() => session().deleteConcept(id));
    await settle(session);
    const order = writesOf(spy).filter((one) => one.url.includes(`/concepts/${id}`)).map((one) => one.method);
    expect(order).toEqual(["PATCH", "DELETE"]);
  });

  it("改名后立刻发聊天（发之前 settleWrites）：改名那一笔在 settle 兑现之前已经发出去", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    const id = first(session()).id;
    act(() => session().updateConcept(id, { title: "改名再发聊天" }));
    let settled: boolean | null = null;
    await act(async () => {
      settled = await (session().settleWrites() ?? Promise.resolve(true));
    });
    expect(settled).toBe(true);
    expect(titleWrites(spy).map((one) => one.title)).toEqual(["改名再发聊天"]);
  });

  it("改名再换分类：先发改名、再发换分类，各带各的底稿格子", async () => {
    const spy = backend();
    const session = live();
    await settle(session);
    spy.mockClear();
    const card = first(session());
    act(() => session().updateConcept(card.id, { title: "新名字" }));
    act(() => session().updateConcept(card.id, { type: `${card.type}乙` }));
    await settle(session);
    const sent = titleWrites(spy);
    expect(sent.map((one) => Object.keys(one).filter((key) => key !== "base").join(","))).toEqual(["title", "type"]);
  });
});
