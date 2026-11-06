import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compareHistory,
  createBeat,
  createConcept,
  createHistoryVersion,
  deleteHistoryVersion,
  fetchHistoryChange,
  fetchHistoryCurrent,
  renameHistoryVersion,
  createNote,
  createNoteFolder,
  createPlanNode,
  createRelation,
  createTextRef,
  createTimeNode,
  deleteBeat,
  deleteCardSnapshot,
  deleteChapter,
  deleteConcept,
  deleteNoteFolder,
  deletePlanNode,
  deleteRelation,
  deleteTextRef,
  deleteTimeNode,
  dissolveTimeNode,
  getTombstone,
  listChangeItems,
  listHistoryVersions,
  listChangeSets,
  restoreRemovedChange,
  mergeBeats,
  mergeChapters,
  restoreStructureChange,
  splitBeat,
  splitChapter,
  revertChangeItem,
  rejectVersions,
  isChangeItemView,
  patchBeat,
  patchCardExistence,
  patchChapter,
  patchConcept,
  patchNoteFolder,
  patchPlanNode,
  patchRelation,
  patchTextRef,
  patchTimeNode,
  putCardText,
  relocateNote,
  relocateNoteFolder,
  relocateTimeNode,
  reorderPlanNodes,
  saveChapterText,
  setChangeItemPayload,
  setChangeItemStatus,
} from "./writes";
import { beatStructureNow, chapterStructureNow } from "../manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  splitBook,
} from "../structureSplit.testkit";

/**
 * 写入的**传输层**测试——只管一件事：一次调用发出去的是不是那一个请求，
 * 回来的东西有没有被如实报告。
 *
 * 请求体一律断言**完整键集合**（`toEqual`，不是 `toMatchObject`）。后端写入模型
 * 是 `extra="forbid"`：多一个键是 422，不是被忽略；少一个必填键同样是 422。部分
 * 匹配对这两种错法都是绿的——发空对象也「不含 textRefs」，注入 `parentId` 也照样
 * 「包含 title」。断言完整键集合才是这一层唯一守得住的东西。
 *
 * 乐观更新、失败回滚、在飞请求的 epoch 守卫、confirm 只在成功后跑——这些一概
 * 不在这里，也不在被测的那个文件里。它们归 `wire-the-writes` 的那份规格，全项
 * 目只有一份实现（任务 design 1.7）。把机制的测试写到这一层，就等于承认机制有
 * 第二份。
 */

/** 记下这次请求的全部可观察面，供断言逐项核对。 */
function capture(status: number, body: unknown) {
  const spy = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

/** 这一次 fetch 的 url / method / 解析回来的请求体。 */
function sent(spy: ReturnType<typeof capture>, call = 0) {
  const [url, init] = spy.mock.calls[call];
  return {
    url: String(url),
    method: init?.method,
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    contentType: (init?.headers as Record<string, string> | undefined)?.[
      "Content-Type"
    ],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("卡片写入 · 发出去的是哪一个请求", () => {
  it("posts a concept to /concepts with the body it was handed", async () => {
    const spy = capture(200, { revision: 7 });
    const result = await createConcept({
      id: "k9",
      title: "新设定",
      type: "概念",
      description: "",
    });

    expect(sent(spy)).toEqual({
      url: "/api/concepts",
      method: "POST",
      body: { id: "k9", title: "新设定", type: "概念", description: "" },
      contentType: "application/json",
    });
    expect(result).toEqual({ ok: true, revision: 7 });
  });

  it("patches only the named fields, so extra=\"forbid\" has nothing to reject", async () => {
    // 后端模型是 extra="forbid"：多带一个键是 422，不是被忽略。所以补丁必须原样
    // 过去，一个键都不多。
    const spy = capture(200, { revision: 8 });
    await patchConcept("k1", { title: "改过的名字" });

    expect(sent(spy).body).toEqual({ title: "改过的名字" });
    expect(sent(spy).url).toBe("/api/concepts/k1");
    expect(sent(spy).method).toBe("PATCH");
  });

  it("posts a relation to /relations", async () => {
    const spy = capture(200, { revision: 3 });
    await createRelation({
      id: "r9",
      aId: "k1",
      bId: "k2",
      type: "人物关系",
      value: "关联",
      directed: false,
      description: "",
    });

    expect(sent(spy)).toEqual({
      url: "/api/relations",
      method: "POST",
      body: {
        id: "r9",
        aId: "k1",
        bId: "k2",
        type: "人物关系",
        value: "关联",
        directed: false,
        description: "",
      },
      contentType: "application/json",
    });
  });

  it("patches a relation at its own id", async () => {
    const spy = capture(200, { revision: 4 });
    await patchRelation("r1", { directed: true });

    expect(sent(spy).url).toBe("/api/relations/r1");
    expect(sent(spy).method).toBe("PATCH");
    expect(sent(spy).body).toEqual({ directed: true });
  });

  it("writes 初始 as timePointId null and a version as the moment's own id", async () => {
    // null 就是「初始」，和模型里的拼法一样，两端不需要一张翻译表。
    const spy = capture(200, { revision: 5 });
    await putCardText("concept", "k1", { timePointId: null, text: "初始那一版" });
    await putCardText("relation", "r1", { timePointId: "t3", text: "t3 那一版" });

    expect(sent(spy, 0)).toEqual({
      url: "/api/cards/concept/k1/text",
      method: "PUT",
      body: { timePointId: null, text: "初始那一版" },
      contentType: "application/json",
    });
    expect(sent(spy, 1)).toEqual({
      url: "/api/cards/relation/r1/text",
      method: "PUT",
      body: { timePointId: "t3", text: "t3 那一版" },
      contentType: "application/json",
    });
  });

  it("drops one moment's version at its own route, with no body", async () => {
    const spy = capture(200, { revision: 6 });
    await deleteCardSnapshot("concept", "k1", "t3");

    expect(sent(spy)).toEqual({
      url: "/api/cards/concept/k1/snapshots/t3",
      method: "DELETE",
      body: undefined,
      contentType: undefined,
    });
  });

  it("sends one existence end as one key, because absent and null differ", async () => {
    // 缺键=这一端不动，显式 null=清空这一端。JSON.stringify 会丢掉 undefined，
    // 所以只点名一端的补丁就该只有一个键走出去。
    const spy = capture(200, { revision: 9 });
    await patchCardExistence("concept", "k1", { existsUntil: null });

    expect(sent(spy).body).toEqual({ existsUntil: null });
    expect(Object.keys(sent(spy).body)).toEqual(["existsUntil"]);
    expect(sent(spy).url).toBe("/api/cards/concept/k1/existence");
  });

  it("escapes ids rather than pasting them into the path", async () => {
    const spy = capture(200, { revision: 1 });
    await patchConcept("k/1 ?x", {});

    expect(sent(spy).url).toBe("/api/concepts/k%2F1%20%3Fx");
  });
});

describe("卡片写入 · 删除要拿回连带删掉的那一份账", () => {
  it("hands back the server's deleted list, not just the revision", async () => {
    // 概念会带走挂在它身上的关系，服务端一个事务里清干净。调用方乐观地清了同一
    // 批，`deleted` 是拿来对账的——不是拿来应用的。
    const spy = capture(200, { revision: 12, deleted: ["k1", "rel1", "rel2"] });
    const result = await deleteConcept("k1");

    expect(sent(spy)).toEqual({
      url: "/api/concepts/k1",
      method: "DELETE",
      body: undefined,
      contentType: undefined,
    });
    expect(result).toEqual({
      ok: true,
      revision: 12,
      deleted: ["k1", "rel1", "rel2"],
    });
  });

  it("deletes a relation the same way, alone", async () => {
    capture(200, { revision: 13, deleted: ["rel1"] });
    const result = await deleteRelation("rel1");

    expect(result).toEqual({ ok: true, revision: 13, deleted: ["rel1"] });
  });

  it("refuses a 200 that has no deleted list instead of reporting success", async () => {
    // 没有这份清单就没有东西可对账。报成功等于宣称一次从没做过的核对通过了。
    capture(200, { revision: 14 });
    const result = await deleteConcept("k1");

    expect(result).toEqual({
      ok: false,
      failure: {
        kind: "invalid_response",
        detail: "删除响应里没有 revision 与 deleted。",
      },
    });
  });

  it("refuses a deleted list that is not all strings", async () => {
    capture(200, { revision: 15, deleted: ["k1", 7] });
    const result = await deleteConcept("k1");

    expect(result.ok).toBe(false);
  });
});

describe("卡片写入 · 失败是怎么命名的", () => {
  it("carries the backend's own error slug and detail through", async () => {
    capture(409, { error: "card_constraint", detail: "关系两端必须是不同的概念" });
    const result = await createRelation({
      id: "r9",
      aId: "k1",
      bId: "k1",
      type: "人物关系",
      value: "关联",
      directed: false,
      description: "",
    });

    expect(result).toEqual({
      ok: false,
      failure: { kind: "card_constraint", detail: "关系两端必须是不同的概念" },
    });
  });

  it("calls 503 unreachable, because that is the dev proxy saying nothing is listening", async () => {
    capture(503, { error: "backend_unreachable", detail: "connect ECONNREFUSED" });
    const result = await patchConcept("k1", { title: "x" });

    expect(result).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
  });

  // EXP-BATCH2 单 4 · L4：后端说「忙」（拿不到库的写锁）要说忙；~~502–504 一律「连不上」~~。反代那一句、什么都没答的 502 / 504 照旧是连不上。
  it("keeps the backend's 503 write_busy as busy, not unreachable; 502 / 504 and the proxy's 503 stay unreachable", async () => {
    capture(503, { error: "write_busy", detail: "package is busy; retry the request" });
    expect(await patchConcept("k1", { title: "x" })).toEqual({
      ok: false,
      failure: { kind: "write_busy", detail: "package is busy; retry the request" },
    });
    for (const status of [502, 504]) {
      capture(status, {});
      expect(await patchConcept("k1", { title: "x" }), String(status)).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
      capture(status, { error: "bad_gateway" });
      expect(await patchConcept("k1", { title: "x" }), `${status} with a slug`).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
    }
  });

  it("calls a thrown fetch unreachable too, with the reason attached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const result = await deleteConcept("k1");

    expect(result).toEqual({
      ok: false,
      failure: { kind: "unreachable", detail: "Failed to fetch" },
    });
  });

  it("refuses a 200 with no revision on the ordinary writes as well", async () => {
    capture(200, { ok: true });
    const result = await putCardText("concept", "k1", {
      timePointId: null,
      text: "x",
    });

    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "invalid_response" },
    });
  });
});

describe("章 · 改名发出去的是哪一个请求", () => {
  /**
   * 改一章的名字。作者 2026-09-09 实测的后半句：「并且标题部分可以点击修改。」
   *
   * 路由是**章自己那一条**（`PATCH /chapters/{id}`），和删一章同一个地址、同一个
   * 层级——`ChapterPatch` 今天只有 `title` 一个字段，body 断言的是完整键集合：后端
   * 写入模型是 `extra="forbid"`，多带一个键是 422 而不是被忽略。
   */
  it("patches a chapter at its own route, carrying nothing but the title", async () => {
    const spy = capture(200, { revision: 31 });
    const result = await patchChapter("c3", { title: "青绫纸" });

    expect(sent(spy)).toEqual({
      url: "/api/chapters/c3",
      method: "PATCH",
      body: { title: "青绫纸" },
      contentType: "application/json",
    });
    expect(result).toEqual({ ok: true, revision: 31 });
  });
});

describe("正文与节拍 · 发出去的是哪一个请求", () => {
  it("puts the whole chapter text at the chapter's own route", async () => {
    const spy = capture(200, { revision: 21 });
    const result = await saveChapterText("c3", { text: "第一段。\n\n第二段。" });

    expect(sent(spy)).toEqual({
      url: "/api/chapters/c3/text",
      method: "PUT",
      body: { text: "第一段。\n\n第二段。" },
      contentType: "application/json",
    });
    expect(result).toEqual({ ok: true, revision: 21 });
  });

  it("posts a beat under its chapter, with the id the client generated", async () => {
    const spy = capture(200, { revision: 22 });
    await createBeat("c3", {
      id: "b9",
      position: 2,
      title: "新节拍",
      range: null,
      color: "#64748b",
      tailFollowing: false,
    });

    expect(sent(spy)).toEqual({
      url: "/api/chapters/c3/beats",
      method: "POST",
      body: {
        id: "b9",
        position: 2,
        title: "新节拍",
        range: null,
        color: "#64748b",
        tailFollowing: false,
      },
      contentType: "application/json",
    });
  });

  it("patches a beat at its own id, not nested under the chapter", async () => {
    // 契约只嵌一层，且只在父级用来标识子集合时才嵌。改一个已有节拍不需要章。
    const spy = capture(200, { revision: 23 });
    await patchBeat("b1", { range: { start: 0, end: 40 } });

    expect(sent(spy)).toEqual({
      url: "/api/beats/b1",
      method: "PATCH",
      body: { range: { start: 0, end: 40 } },
      contentType: "application/json",
    });
  });

  it("sends a beat that could not be placed as an explicit null range", async () => {
    // range 的 null 是真状态：作者取了名字但还没写。它必须走出去，不能被当成
    // 「这一项不改」丢掉。
    const spy = capture(200, { revision: 24 });
    await patchBeat("b1", { range: null });

    expect(sent(spy)).toEqual({
      url: "/api/beats/b1",
      method: "PATCH",
      body: { range: null },
      contentType: "application/json",
    });
  });
});

describe("故事计划 · 发出去的是哪一个请求", () => {
  it("posts a plan node to the flat collection, body as handed", async () => {
    const spy = capture(200, { revision: 31 });
    await createPlanNode({
      id: "n9",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "新节点",
      body: "",
      timePointId: null,
      fieldValues: {},
    });

    // 逐项写全：`textRefs` 不在里面是这条断言的一部分，但「其余字段一个不少」
    // 同样是——只断言 textRefs 不存在的话，发一个空对象也能过。
    expect(sent(spy)).toEqual({
      url: "/api/plan-nodes",
      method: "POST",
      body: {
        id: "n9",
        lineId: "l1",
        parentId: null,
        position: 0,
        title: "新节点",
        body: "",
        timePointId: null,
        fieldValues: {},
      },
      contentType: "application/json",
    });
  });

  it("patches a plan node at its own id", async () => {
    const spy = capture(200, { revision: 32 });
    await patchPlanNode("n1", { timePointId: null });

    expect(sent(spy)).toEqual({
      url: "/api/plan-nodes/n1",
      method: "PATCH",
      body: { timePointId: null },
      contentType: "application/json",
    });
  });

  it("hands back the whole subtree a deleted node took with it", async () => {
    const spy = capture(200, { revision: 33, deleted: ["n1", "n2", "n3"] });
    const result = await deletePlanNode("n1");

    expect(sent(spy)).toEqual({
      url: "/api/plan-nodes/n1",
      method: "DELETE",
      body: undefined,
      contentType: undefined,
    });
    expect(result).toEqual({ ok: true, revision: 33, deleted: ["n1", "n2", "n3"] });
  });

  it("reorders by sending one parent's complete order, root included", async () => {
    // 根层节点的 parentId 是 null，进不了路径——所以重排挂在线上，parentId 走
    // body，一条路由同时覆盖根层与非根层。
    const spy = capture(200, { revision: 34 });
    await reorderPlanNodes("l1", { parentId: null, nodeIds: ["n2", "n1", "n3"] });

    expect(sent(spy)).toEqual({
      url: "/api/story-lines/l1/node-order",
      method: "PUT",
      body: { parentId: null, nodeIds: ["n2", "n1", "n3"] },
      contentType: "application/json",
    });
  });

  it("posts a 对应正文 under its node, then addresses it by its own id", async () => {
    const spy = capture(200, { revision: 35 });
    await createTextRef("n1", {
      id: "x9",
      position: 0,
      from: { chapterId: "c1", beatId: null },
      to: { chapterId: "c1", beatId: null },
      timePointId: null,
    });
    await patchTextRef("x9", { timePointId: "t3" });
    await deleteTextRef("x9");

    expect(sent(spy, 0)).toEqual({
      url: "/api/plan-nodes/n1/text-refs",
      method: "POST",
      body: {
        id: "x9",
        position: 0,
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c1", beatId: null },
        timePointId: null,
      },
      contentType: "application/json",
    });
    expect(sent(spy, 1)).toEqual({
      url: "/api/text-refs/x9",
      method: "PATCH",
      body: { timePointId: "t3" },
      contentType: "application/json",
    });
    expect(sent(spy, 2)).toEqual({
      url: "/api/text-refs/x9",
      method: "DELETE",
      body: undefined,
      contentType: undefined,
    });
  });
});

describe("时间轴 · 发出去的是哪一个请求", () => {
  it("posts a time node to the flat collection", async () => {
    const spy = capture(200, { revision: 41 });
    await createTimeNode({
      id: "t9",
      parentId: null,
      position: 1,
      kind: "point",
      title: "新时间点",
      description: "",
    });

    expect(sent(spy)).toEqual({
      url: "/api/time-nodes",
      method: "POST",
      body: {
        id: "t9",
        parentId: null,
        position: 1,
        kind: "point",
        title: "新时间点",
        description: "",
      },
      contentType: "application/json",
    });
  });

  it("patches title and description only — moving is a different route", async () => {
    // 契约硬要求之一：PATCH 不许改 parentId / position。移动跨父级，需要「目标
    // 父级 + 该父级下的完整新顺序」一起给，那是 location 的事。
    const spy = capture(200, { revision: 42 });
    await patchTimeNode("t1", { title: "改过的名字" });

    // 完整键集合，不是部分匹配：body 里多出 parentId / position 必须当场红，
    // 而 toMatchObject 对嵌套对象的多余键是视而不见的。
    expect(sent(spy)).toEqual({
      url: "/api/time-nodes/t1",
      method: "PATCH",
      body: { title: "改过的名字" },
      contentType: "application/json",
    });
  });

  it("moves a node by naming the new parent and that parent's whole order", async () => {
    const spy = capture(200, { revision: 43 });
    await relocateTimeNode("t3", {
      parentId: "t1",
      orderedSiblingIds: ["t2", "t3"],
    });

    expect(sent(spy)).toEqual({
      url: "/api/time-nodes/t3/location",
      method: "PUT",
      body: { parentId: "t1", orderedSiblingIds: ["t2", "t3"] },
      contentType: "application/json",
    });
  });

  it("dissolves through its own route, not a flag on delete", async () => {
    // 解散与删除是两个独立路由，不许合并成带 flag 的一个（08-14 PRD:154）：
    // 解散只拆分组，里面的时间点原位升到上一层，快照与引用一律不碰——所以它
    // 也没有 deleted，只回 revision。
    const spy = capture(200, { revision: 44 });
    const result = await dissolveTimeNode("t1");

    expect(sent(spy)).toEqual({
      url: "/api/time-nodes/t1/dissolve",
      method: "POST",
      body: undefined,
      contentType: undefined,
    });
    expect(result).toEqual({ ok: true, revision: 44 });
  });
});

describe("时间轴 · 删除还要拿回被清空的那一份账", () => {
  const cleared = {
    planNodes: ["n1"],
    textRefs: ["x1", "x2"],
    chapters: ["c3"],
    cards: ["concept:k1"],
  };

  it("carries deleted and cleared through as two separate accounts", async () => {
    // deleted 是被删掉的时间点；cleared 是留下来、只把引用清空的那些行。前端
    // 乐观地做了同样的清除，两份都是拿来对账的。
    const spy = capture(200, { revision: 51, deleted: ["t1", "t2"], cleared });
    const result = await deleteTimeNode("t1");

    expect(sent(spy)).toEqual({
      url: "/api/time-nodes/t1",
      method: "DELETE",
      body: undefined,
      contentType: undefined,
    });
    expect(result).toEqual({
      ok: true,
      revision: 51,
      deleted: ["t1", "t2"],
      cleared,
    });
  });

  it("refuses a 200 that has deleted but no cleared, and says which is missing", async () => {
    // 少了 cleared 就没有东西可对账，和少了 deleted 一样，不能报成功——而措辞要
    // 点名少的是哪一份，两种缺法背后是两回事。
    capture(200, { revision: 52, deleted: ["t1"] });
    const result = await deleteTimeNode("t1");

    expect(result).toEqual({
      ok: false,
      failure: {
        kind: "invalid_response",
        detail: "删除响应里没有级联清空的那份账 cleared。",
      },
    });
  });

  it("refuses a cleared that is missing one of its groups", async () => {
    capture(200, {
      revision: 53,
      deleted: ["t1"],
      cleared: { planNodes: [], textRefs: [], chapters: [] },
    });
    const result = await deleteTimeNode("t1");

    expect(result.ok).toBe(false);
  });

  it("still accepts the deletes that do not cascade that far, with no cleared", async () => {
    // 反过来的那一半：要求所有删除都带 cleared，会把计划树和卡片一起弄坏。
    capture(200, { revision: 54, deleted: ["n1"] });
    const result = await deletePlanNode("n1");

    expect(result).toEqual({ ok: true, revision: 54, deleted: ["n1"] });
  });
});

describe("历史点 · 名字归谁起", () => {
  const version = {
    id: "h1",
    createdAt: "2026-09-04T00:00:00Z",
    label: "应用变更前",
    packageTitle: "某本书",
    source: "before-apply",
  };

  it("sends the author's own label with source manual", async () => {
    const spy = capture(200, { ...version, label: "手起的名字", source: "manual" });
    await createHistoryVersion("手起的名字");

    expect(sent(spy)).toEqual({
      url: "/api/history",
      method: "POST",
      body: { label: "手起的名字", source: "manual" },
      contentType: "application/json",
    });
  });

  it("应用 / 撤回之前那一份带上这一次动的是哪几条：只给 id，名字归后端；一条都没有就连键都不出现", async () => {
    const spy = capture(200, version);
    await createHistoryVersion(null, "before-apply", ["i1", "i2", "i3"]);
    expect(sent(spy).body).toEqual({ source: "before-apply", itemIds: ["i1", "i2", "i3"] });

    const empty = capture(200, version);
    await createHistoryVersion(null, "before-revert", []);
    expect(sent(empty).body).toEqual({ source: "before-revert" });
  });

  it("omits the label key entirely for an automatic before-apply point", async () => {
    // 后端对 `before-*` 拒收 label：文案由它单点决定。前端补一个「应用变更前」
    // 上去，同一句话就有了第二个来源，而且这次请求会直接 422。
    const spy = capture(200, version);
    await createHistoryVersion(null, "before-apply");

    expect(sent(spy).body).toEqual({ source: "before-apply" });
    expect("label" in sent(spy).body).toBe(false);
  });
});

describe("变更清单 · 发出去的是哪一个请求", () => {
  /** 后端合同里 `ChangeItemView` 的完整字段，测试里改哪个字段就覆盖哪个。 */
  function changeItem(overrides: Record<string, unknown> = {}) {
    return {
      id: "i1",
      setId: "s1",
      position: 1,
      kind: "text.replace",
      target: { chapter_id: "c1", anchor: "锚" },
      payload: { text: "新的一段" },
      rationale: "因为",
      base: { exists: true, chapter_id: "c1", text: "整章" },
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
      ...overrides,
      // 第几版（be 514bda6 起每一条都带，必填）：没给就是自己一家的版本 1，根跟着最后那个 id。
      versionRootId: overrides.versionRootId ?? overrides.id ?? "i1",
      versionNumber: overrides.versionNumber ?? 1,
    };
  }

  it("lists a thread's change sets, with the thread id in the query", async () => {
    const spy = capture(200, [
      {
        id: "s1",
        threadId: "t1",
        roundId: "r1",
        createdAt: "2026-09-04T00:00:00Z",
        status: "pending",
      },
    ]);
    const result = await listChangeSets("t1");

    expect(sent(spy)).toEqual({
      url: "/api/change-sets?threadId=t1",
      method: "GET",
      body: undefined,
      contentType: undefined,
    });
    expect(result).toMatchObject({ ok: true });
  });

  it("lists one set's items at the set's own route", async () => {
    const spy = capture(200, [changeItem()]);
    const result = await listChangeItems("s 1");

    expect(sent(spy).url).toBe("/api/change-sets/s%201/items");
    expect(sent(spy).method).toBe("GET");
    expect(result).toEqual({ ok: true, value: [changeItem()] });
  });

  it("patches a status with only the status key", async () => {
    const spy = capture(200, changeItem({ status: "adopted" }));
    await setChangeItemStatus("i1", "adopted");

    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/status",
      method: "PATCH",
      body: { status: "adopted" },
      contentType: "application/json",
    });
  });

  it("patches a payload with only the payload key", async () => {
    const spy = capture(200, changeItem({ editedByAuthor: true }));
    await setChangeItemPayload("i1", { text: "作者改过的" });

    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/payload",
      method: "PATCH",
      body: { payload: { text: "作者改过的" } },
      contentType: "application/json",
    });
  });

  it("refuses a 200 whose item is missing a field the panel reads", async () => {
    // 形状不对当成成功往下传，面板就会拿一份自己没看懂的东西去渲染。
    const { base: _base, ...withoutBase } = changeItem();
    capture(200, [withoutBase]);
    const result = await listChangeItems("s1");

    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "invalid_response" },
    });
  });

  it("carries the backend's 404 through when the item is gone", async () => {
    capture(404, { error: "not_found", detail: "条目不存在" });
    const result = await setChangeItemStatus("gone", "adopted");

    expect(result).toEqual({
      ok: false,
      failure: { kind: "not_found", detail: "条目不存在" },
    });
  });

  it("一整份清单里有一条已撤回的，照样读得回（CHANGE_STATUSES 认 reverted）", async () => {
    capture(200, [changeItem(), changeItem({ id: "i2", status: "reverted" })]);
    const result = await listChangeItems("s1");

    expect(result).toMatchObject({ ok: true });
  });
});

/**
 * 撤回那几条（BU-F，后端合同 design §4.4）。同文件抬头的口径：请求体断完整键集合，回包形状不对就不当成功。
 */
describe("撤回 · 发出去的是哪一个请求", () => {
  function changeItem(overrides: Record<string, unknown> = {}) {
    return {
      id: "i1",
      setId: "s1",
      position: 1,
      kind: "text.replace",
      target: { chapter_id: "c1", anchor: "锚" },
      payload: { text: "新的一段" },
      rationale: "因为",
      base: { exists: true, chapter_id: "c1", text: "整章" },
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "adopted",
      ...overrides,
      versionRootId: overrides.versionRootId ?? overrides.id ?? "i1",
      versionNumber: overrides.versionNumber ?? 1,
    };
  }

  it("「舍弃全部」：POST /change-items/{id}/reject-versions，回拒了几条、哪几条；形状不对照说", async () => {
    const spy = capture(200, { count: 2, items: [changeItem({ status: "rejected" }), changeItem({ id: "i2", versionRootId: "i1", versionNumber: 2, status: "rejected" })] });
    const answered = await rejectVersions("i2");
    expect(answered).toMatchObject({ ok: true, value: { count: 2 } });
    expect(answered.ok && answered.value.items.map((one) => [one.id, one.versionNumber])).toEqual([
      ["i1", 1],
      ["i2", 2],
    ]);
    expect(sent(spy)).toEqual({ url: "/api/change-items/i2/reject-versions", method: "POST", body: undefined, contentType: undefined });
    capture(200, { count: 1, items: [{ id: "i1" }] });
    expect((await rejectVersions("i1")).ok).toBe(false);
  });

  it("清单里的一条不带第几版那两格（`versionRootId` / `versionNumber`）就认不出（be 514bda6 起必填）", () => {
    const { versionRootId: _root, ...noRoot } = changeItem();
    const { versionNumber: _number, ...noNumber } = changeItem();
    expect(isChangeItemView(changeItem())).toBe(true);
    expect(isChangeItemView(noRoot)).toBe(false);
    expect(isChangeItemView(noNumber)).toBe(false);
    expect(isChangeItemView({ ...changeItem(), versionNumber: "2" })).toBe(false);
  });

  it("采纳带上采纳记录：body 是 status + application 两个键", async () => {
    const application = { kind: "node", nodeId: "n1", before: "旧", after: "新" };
    const spy = capture(200, changeItem({ application }));
    await setChangeItemStatus("i1", "adopted", { application });

    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/status",
      method: "PATCH",
      body: { status: "adopted", application },
      contentType: "application/json",
    });
  });

  it("放弃带上作者写的那句为什么：body 是 status + outcomeNote", async () => {
    const spy = capture(200, changeItem({ status: "rejected", outcomeNote: "太直白了" }));
    await setChangeItemStatus("i1", "rejected", { outcomeNote: "太直白了" });

    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/status",
      method: "PATCH",
      body: { status: "rejected", outcomeNote: "太直白了" },
      contentType: "application/json",
    });
  });

  it("三件事一起给，三件一起出去——少一件不会报错，只是那一格没存上", async () => {
    /*
      这一条守的是**拼 body 的那几行**。上一版那里是一个三元（有没有 `application`
      二选一），再加一格就成了四选一，而漏掉的那一格不会报错：请求发得出去、回包也是
      好的，只有库里那一格是空的。
    */
    const application = { kind: "node", nodeId: "n1", before: "旧", after: "新" };
    const spy = capture(200, changeItem({ application, outcomeNote: "写在这里" }));
    await setChangeItemStatus("i1", "adopted", { application, outcomeNote: "写在这里" });

    expect(sent(spy).body).toEqual({ status: "adopted", application, outcomeNote: "写在这里" });
  });

  it("没写理由就整格不带，不是带一个空串", async () => {
    /*
      后端「不带那一格时原来那句不会被清掉」——而空串是一次**真的写入**，会把之前写过的
      那句话抹掉。所以断言写成 `toEqual({status})`（多一个键就红），不写成
      「`outcomeNote` 是空的」：后者在带了空串时照样绿，而那正是要防的那一种。
    */
    const spy = capture(200, changeItem({ status: "rejected" }));
    await setChangeItemStatus("i1", "rejected", {});

    expect(sent(spy).body).toEqual({ status: "rejected" });
  });

  it("时刻删除要墓碑：URL 带 ?tombstone=1，回包的 tombstoneId 交回；对账那两份照旧", async () => {
    const cleared = { planNodes: [], textRefs: [], chapters: [], cards: [] };
    const spy = capture(200, { revision: 61, deleted: ["t1"], cleared, tombstoneId: "stone" });
    const result = await deleteTimeNode("t1", { tombstone: true });

    expect(sent(spy).url).toBe("/api/time-nodes/t1?tombstone=1");
    expect(sent(spy).method).toBe("DELETE");
    expect(result).toEqual({ ok: true, revision: 61, deleted: ["t1"], cleared, tombstoneId: "stone" });
  });

  it("计划节点、关系删除要墓碑，同样交回；要了但回包没有，是 null——删除照样算落了地", async () => {
    const plan = capture(200, { revision: 62, deleted: ["n1"], tombstoneId: "stone-n" });
    expect(await deletePlanNode("n1", { tombstone: true })).toEqual({
      ok: true,
      revision: 62,
      deleted: ["n1"],
      tombstoneId: "stone-n",
    });
    expect(sent(plan).url).toBe("/api/plan-nodes/n1?tombstone=1");

    const relation = capture(200, { revision: 63, deleted: ["rel1"] });
    expect(await deleteRelation("rel1", { tombstone: true })).toEqual({
      ok: true,
      revision: 63,
      deleted: ["rel1"],
      tombstoneId: null,
    });
    expect(sent(relation).url).toBe("/api/relations/rel1?tombstone=1");
  });

  it("删概念卡要墓碑（E 单）：URL 带 ?tombstone=1，墓碑 id 交回，`deleted` 连着外键连带删掉的关系卡；没要就同从前，一个键都不多", async () => {
    const tombstoned = capture(200, { revision: 64, deleted: ["k1", "rel1", "rel2"], tombstoneId: "stone-k" });
    expect(await deleteConcept("k1", { tombstone: true })).toEqual({
      ok: true,
      revision: 64,
      deleted: ["k1", "rel1", "rel2"],
      tombstoneId: "stone-k",
    });
    expect(sent(tombstoned)).toMatchObject({ url: "/api/concepts/k1?tombstone=1", method: "DELETE" });

    const plain = capture(200, { revision: 65, deleted: ["k1"], tombstoneId: null });
    expect(await deleteConcept("k1")).toEqual({ ok: true, revision: 65, deleted: ["k1"] });
    expect(sent(plain).url).toBe("/api/concepts/k1");
  });

  it("删章、删节拍要墓碑（提议卡 S6）：URL 带 ?tombstone=1，墓碑 id 交回；删章那本 cleared 账照旧要", async () => {
    // 5174 上：采纳一条「删章」「删节拍」之后，卡上「撤回」靠的就是这个 id。
    const cleared = { textRefs: ["r1"], beats: ["b1", "b2"] };
    const chapter = capture(200, { revision: 65, deleted: ["c 1"], cleared, tombstoneId: "stone-c" });
    expect(await deleteChapter("c 1", { tombstone: true })).toEqual({
      ok: true,
      revision: 65,
      deleted: ["c 1"],
      cleared,
      tombstoneId: "stone-c",
    });
    expect(sent(chapter)).toMatchObject({ url: "/api/chapters/c%201?tombstone=1", method: "DELETE" });

    const beat = capture(200, { revision: 66, deleted: ["b1"], tombstoneId: "stone-b" });
    expect(await deleteBeat("b1", { tombstone: true })).toEqual({
      ok: true,
      revision: 66,
      deleted: ["b1"],
      tombstoneId: "stone-b",
    });
    expect(sent(beat)).toMatchObject({ url: "/api/beats/b1?tombstone=1", method: "DELETE" });

    // 不要墓碑（作者自己删章、撤回「新添一章 / 新添节拍」）：URL 上没有，结果上也没有这个键。
    const plain = capture(200, { revision: 67, deleted: ["b1"], tombstoneId: "不该被读" });
    const result = await deleteBeat("b1");
    expect(sent(plain).url).toBe("/api/beats/b1");
    expect(result).toEqual({ ok: true, revision: 67, deleted: ["b1"] });
  });

  it("不要墓碑时 URL 与结果一字不差：没有 ?tombstone，结果上没有 tombstoneId 这个键", async () => {
    const spy = capture(200, { revision: 64, deleted: ["n1"], tombstoneId: "不该被读" });
    const result = await deletePlanNode("n1");

    expect(sent(spy).url).toBe("/api/plan-nodes/n1");
    expect(result).toEqual({ ok: true, revision: 64, deleted: ["n1"] });
    expect("tombstoneId" in result).toBe(false);
  });

  it("墓碑：GET /tombstones/{id}；形状不对不当成功", async () => {
    const stone = { id: "s 1", kind: "timePointRemove", targetId: "t1", createdAt: "2026-09-15T00:00:00Z", payload: { v: 1 } };
    const spy = capture(200, stone);
    expect(await getTombstone("s 1")).toEqual({ ok: true, value: stone });
    expect(sent(spy)).toEqual({ url: "/api/tombstones/s%201", method: "GET", body: undefined, contentType: undefined });

    capture(200, { ...stone, payload: "不是对象" });
    expect(await getTombstone("s 1")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
  });

  it("记账：POST /change-items/{id}/revert；409 的错误码原样交回", async () => {
    // 后端回的是撤回之后那一条：回到 `pending`、`revertedAt` 记着撤回过（作者 2026-09-23「撤销后可以再应用」）。
    const spy = capture(200, changeItem({ status: "pending", revertedAt: "2026-09-23T00:00:00Z" }));
    expect(await revertChangeItem("i1")).toMatchObject({
      ok: true,
      value: { status: "pending", revertedAt: "2026-09-23T00:00:00Z" },
    });
    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/revert",
      method: "POST",
      body: undefined,
      contentType: undefined,
    });

    capture(409, { error: "already_reverted", detail: "already_reverted" });
    expect(await revertChangeItem("i1")).toEqual({
      ok: false,
      failure: { kind: "already_reverted", detail: "already_reverted" },
    });
  });

  const restored = {
    timeNodes: [{ id: "t2", parentId: null, position: 1, kind: "point", title: "二", description: "" }],
    planNodes: [
      { id: "n1", lineId: "l1", parentId: null, position: 0, title: "节点", body: "", textRefs: [], timePointId: "t2" },
    ],
    // 删概念卡那一组（E 单）：整张卡照 `_load_cards` 读回来的那一份。
    concepts: [
      {
        id: "k1",
        title: "沈砚",
        type: "人物",
        description: "巡夜司夜官。",
        aliases: ["老沈"],
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
        fieldValues: {},
      },
    ],
    relations: [
      {
        id: "rel1",
        aId: "k1",
        bId: "k2",
        type: "认识",
        directed: false,
        description: "",
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
      },
    ],
    snapshots: [{ cardId: "k1", cardKind: "concept", timePointId: "t2", text: "那一刻" }],
    timeLinks: [{ kind: "chapter", id: "c1", timePointId: "t2" }],
    existence: [{ cardKind: "concept", id: "k2", fields: { existsUntil: "t2" } }],
    // 删章 / 删节拍那三组（提议卡 S6）。形状照后端 `restore` 用 `_load_chapters` 读回来的那一份。
    chapters: [
      {
        id: "c2",
        volumeId: "v1",
        position: 1,
        title: "名册",
        outline: "",
        wordCount: 3,
        version: 2,
        timePointId: null,
        beats: [{ id: "b20", position: 0, title: "点名", range: { start: 0, end: 3 }, color: "#64748b", tailFollowing: true }],
        text: "旧档。",
      },
    ],
    beats: [
      { chapterId: "c2", id: "b20", position: 0, title: "点名", range: { start: 0, end: 3 }, color: "#64748b", tailFollowing: true },
    ],
    textRefs: [
      {
        id: "r2",
        nodeId: "n1",
        position: 2,
        from: { chapterId: "c2", beatId: "b20" },
        to: { chapterId: "c7", beatId: null },
        timePointId: null,
      },
    ],
  };

  it("复原：POST …/restore-removed；~~九~~十组都在才算读得回（E 单补了 `concepts`）", async () => {
    const spy = capture(200, { revision: 70, restored });
    expect(await restoreRemovedChange("i1")).toEqual({ ok: true, value: { revision: 70, restored } });
    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/restore-removed",
      method: "POST",
      body: undefined,
      contentType: undefined,
    });
  });

  it("复原：少一组就是回包坏了，不当成空（~~九~~十组必填）", async () => {
    for (const group of Object.keys(restored)) {
      const { [group]: _dropped, ...rest } = restored as Record<string, unknown>;
      capture(200, { revision: 71, restored: rest });
      expect(await restoreRemovedChange("i1"), group).toMatchObject({
        ok: false,
        failure: { kind: "invalid_response" },
      });
    }
    // 概念卡那一行少了落回去要读的那几格（别名不是一串字、没有名字）：同样读不回来。
    for (const broken of [{ ...restored.concepts[0], aliases: "老沈" }, { ...restored.concepts[0], title: undefined }]) {
      capture(200, { revision: 72, restored: { ...restored, concepts: [broken] } });
      expect(await restoreRemovedChange("i1")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
    }
  });

  it("删章 · 复原回包缺章就不落地（三组各缺一次）", async () => {
    // 5174 上：撤回一条「删章」时回包少了一组，横条说保存失败，侧栏里那一章**不会**缺胳膊少腿地回来
    // （会话层只在读得回时才放回作品，`session.restoreRemoved`）。
    for (const group of ["chapters", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = restored as Record<string, unknown>;
      capture(200, { revision: 73, restored: rest });
      expect([group, await restoreRemovedChange("i1")]).toMatchObject([
        group,
        { ok: false, failure: { kind: "invalid_response" } },
      ]);
    }
    // 组在、行坏了也一样：章少了卷内位置、节拍少了所属章、引用少了所属节点——那一格正是落回去要读的。
    const [chapter] = restored.chapters;
    const [beat] = restored.beats;
    const [ref] = restored.textRefs;
    const broken: [string, Record<string, unknown>][] = [
      ["chapters", { ...restored, chapters: [{ ...chapter, position: undefined }] }],
      ["chapters.beats", { ...restored, chapters: [{ ...chapter, beats: [{ ...chapter.beats[0], range: { start: 0 } }] }] }],
      ["beats", { ...restored, beats: [{ ...beat, chapterId: undefined }] }],
      ["textRefs", { ...restored, textRefs: [{ ...ref, nodeId: undefined }] }],
      ["textRefs.to", { ...restored, textRefs: [{ ...ref, to: { beatId: null } }] }],
    ];
    for (const [where, body] of broken) {
      capture(200, { revision: 74, restored: body });
      expect([where, await restoreRemovedChange("i1")]).toMatchObject([
        where,
        { ok: false, failure: { kind: "invalid_response" } },
      ]);
    }
  });

  it("复原：existence 的 fields 只认 existsFrom / existsUntil，认出列名（snake）就是合同回退了", async () => {
    capture(200, {
      revision: 72,
      restored: { ...restored, existence: [{ cardKind: "concept", id: "k2", fields: { exists_until: "t2" } }] },
    });
    expect(await restoreRemovedChange("i1")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
  });

  it("复原：409 already_modified 的错误码交回（detail 是原因表，调用方只认 kind）", async () => {
    capture(409, { error: "already_modified", detail: ["sibling order changed"] });
    const result = await restoreRemovedChange("i1");

    expect(result).toMatchObject({ ok: false, failure: { kind: "already_modified" } });
  });

  it("撤回之前那一份历史点：source 是 before-revert、不带 label；回包里的 before-revert 读得回", async () => {
    const version = {
      id: "v1",
      createdAt: "2026-09-15T00:00:00Z",
      label: "撤回变更前",
      packageTitle: "某本书",
      source: "before-revert",
    };
    const spy = capture(200, version);
    const result = await createHistoryVersion(null, "before-revert");

    expect(sent(spy).body).toEqual({ source: "before-revert" });
    expect(result).toEqual({ ok: true, value: version });
  });

  it("删文件夹之前那一份（before-delete，2026-09-29）：列表里有它，整张列表照样读得回——漏认一种 source，列表整张读不回来", async () => {
    // 2026-09-30（H1）起每一行多一格摘要，少了它整张不算成功（下面「历史版本 · 改了什么」那一组）。
    const summary = { status: "first", baseId: null, counts: [], plus: 0, minus: 0, chapterIds: [] };
    const versions = [
      {
        id: "v2",
        createdAt: "2026-09-29T10:00:00Z",
        label: "删除文件夹「人物」前",
        packageTitle: "某本书",
        source: "before-delete",
        summary: { ...summary, status: "ok", baseId: "v1" },
      },
      { id: "v1", createdAt: "2026-09-29T09:00:00Z", label: "当天第一次改动前", packageTitle: "某本书", source: "session", summary },
    ];
    capture(200, versions);
    expect(await listHistoryVersions()).toEqual({ ok: true, value: versions });
  });
});

/**
 * 「历史版本 · 改了什么」那几条（后端 H1）：回包逐格验，照 `isHistoryVersion` 那一套——**少一格不算成功**，认不出的类 / 格 /
 * 状态也不算。每一条都拿一份对的回包先证明认得出，再删掉 / 改坏一格证明认得出「不对」。
 */
describe("历史版本 · 改了什么（H1 那六条）", () => {
  const summary = {
    status: "ok",
    baseId: "v1",
    counts: [{ kind: "chapter", added: 0, deleted: 0, changed: 1 }],
    plus: 12,
    minus: 3,
    chapterIds: ["c3"],
  };
  const row = {
    id: "v2",
    createdAt: "2026-09-30T01:20:00Z",
    label: "开工那一版",
    packageTitle: "某本书",
    source: "manual",
    summary,
  };

  it("列表：每一行的摘要逐格验，少一格、认不出的状态或类都不算成功", async () => {
    capture(200, [row]);
    expect(await listHistoryVersions()).toEqual({ ok: true, value: [row] });

    const { chapterIds: _dropped, ...noChapterIds } = summary;
    for (const broken of [
      { ...row, summary: noChapterIds },
      { ...row, summary: { ...summary, status: "stale" } },
      { ...row, summary: { ...summary, counts: [{ kind: "sticker", added: 0, deleted: 0, changed: 1 }] } },
      { ...row, summary: { ...summary, plus: "12" } },
      (({ summary: _gone, ...plain }) => plain)(row),
    ]) {
      capture(200, [broken]);
      expect(await listHistoryVersions()).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
    }
  });

  it("「当前」：GET /history/current，latestId / identical / summary 三格都要在", async () => {
    const current = { latestId: "v2", identical: false, summary };
    const spy = capture(200, current);
    expect(await fetchHistoryCurrent()).toEqual({ ok: true, value: current });
    expect(sent(spy)).toMatchObject({ url: "/api/history/current", method: "GET" });

    capture(200, { latestId: "v2", summary });
    expect(await fetchHistoryCurrent()).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
  });

  it("两份对照：from / to 走查询参数（current 原样），清单里每一条逐格验", async () => {
    const change = { kind: "chapter", id: "c3", name: "青绫纸", number: 3, change: "changed", fields: ["text"], plus: 12, minus: 3 };
    const comparison = { from: "current", to: "v2", changes: [change], counts: summary.counts, plus: 12, minus: 3, chapterIds: ["c3"] };
    const spy = capture(200, comparison);
    expect(await compareHistory("current", "v2")).toEqual({ ok: true, value: comparison });
    const url = new URL(sent(spy).url, "http://test");
    expect(url.pathname).toBe("/api/history/compare");
    expect([url.searchParams.get("from"), url.searchParams.get("to")]).toEqual(["current", "v2"]);

    for (const broken of [
      { ...comparison, changes: [{ ...change, fields: ["color", "mood"] }] },
      { ...comparison, changes: [{ ...change, change: "moved" }] },
      (({ chapterIds: _gone, ...plain }) => plain)(comparison),
    ]) {
      capture(200, broken);
      expect(await compareHistory("current", "v2")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
    }
  });

  it("一条的前后：from / to / kind / id 走查询参数；每一格、每一边的值都逐格验（是 null 不是没有这个键）", async () => {
    // ~~`forms`~~（称谓那一样，作者 10-06 删了，后端不再发）。
    const value = { text: "青绫", ref: null, flag: null, items: null, number: null, range: null, spans: null };
    const field = {
      field: "text",
      timePointId: null,
      timePointName: null,
      changed: true,
      long: true,
      before: value,
      after: { ...value, text: "青绫纸" },
      diff: [
        { text: "青绫", kind: "same" },
        { text: "纸", kind: "added" },
      ],
      plus: 1,
      minus: 0,
    };
    const detail = { from: "v1", to: "v2", kind: "chapter", id: "c3", name: "青绫纸", number: 3, change: "changed", fields: [field] };
    const spy = capture(200, detail);
    expect(await fetchHistoryChange("v1", "v2", "chapter", "c3")).toEqual({ ok: true, value: detail });
    const url = new URL(sent(spy).url, "http://test");
    expect(url.pathname).toBe("/api/history/compare/entry");
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: "v1", to: "v2", kind: "chapter", id: "c3" });

    // 缺一个键（是 `null` 不是没有这个键）：拿掉最后那一格 `spans`。
    const { spans: _gone, ...noSpans } = value;
    for (const broken of [
      { ...detail, fields: [{ ...field, before: noSpans }] },
      { ...detail, fields: [{ ...field, diff: [{ text: "纸", kind: "moved" }] }] },
      { ...detail, change: "renamed" },
    ]) {
      capture(200, broken);
      expect(await fetchHistoryChange("v1", "v2", "chapter", "c3")).toMatchObject({
        ok: false,
        failure: { kind: "invalid_response" },
      });
    }
  });

  it("改名：PATCH /history/{id}，body 只有 label；回的是改过名的那一行（五格）", async () => {
    const renamed = { id: "v2", createdAt: "2026-09-30T01:20:00Z", label: "定稿前", packageTitle: "某本书", source: "manual" };
    const spy = capture(200, renamed);
    expect(await renameHistoryVersion("v2", "定稿前")).toEqual({ ok: true, value: renamed });
    expect(sent(spy)).toMatchObject({ url: "/api/history/v2", method: "PATCH", body: { label: "定稿前" } });

    capture(422, { error: "constraint_violated", detail: "only manually saved history versions can be renamed or deleted" });
    expect(await renameHistoryVersion("a1", "x")).toMatchObject({ ok: false, failure: { kind: "constraint_violated" } });
  });

  it("删除：DELETE /history/{id}；回包说删的不是这一份，也不算成功", async () => {
    const spy = capture(200, { deleted: "v2" });
    expect(await deleteHistoryVersion("v2")).toEqual({ ok: true, value: { deleted: "v2" } });
    expect(sent(spy)).toMatchObject({ url: "/api/history/v2", method: "DELETE" });

    capture(200, { deleted: "v9" });
    expect(await deleteHistoryVersion("v2")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
  });
});

describe("拆章 / 拆节拍 · 三条写入口（提议卡 S7）", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureOf(book, "sA");
  const chapterAfter = plannedChapterSplit(chapterBefore, 11, "sN", "火起");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sB", ["bB1"]);
  if (beatBefore === null) throw new Error("fixture broken");
  const beatAfter = plannedBeatSplit(beatBefore, "bB1", 5, "bBn", "二段");

  it("拆章、拆节拍：POST …/split，请求体恰好意图三格，回包原样交回", async () => {
    // 5174 上：采纳一条「拆章」，网络面板里是一条 `POST /api/chapters/sA/split`，body 三个键。
    const chapter = capture(200, { revision: 80, before: chapterBefore, after: chapterAfter });
    expect(await splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" })).toEqual({
      ok: true,
      value: { revision: 80, before: chapterBefore, after: chapterAfter },
    });
    expect(sent(chapter)).toEqual({
      url: "/api/chapters/sA/split",
      method: "POST",
      body: { newChapterId: "sN", offset: 11, newTitle: "火起" },
      contentType: "application/json",
    });

    const beat = capture(200, { revision: 81, before: beatBefore, after: beatAfter });
    expect(await splitBeat("bB1", { newBeatId: "bBn", offset: 5, newTitle: "二段" })).toEqual({
      ok: true,
      value: { revision: 81, before: beatBefore, after: beatAfter },
    });
    expect(sent(beat)).toEqual({
      url: "/api/beats/bB1/split",
      method: "POST",
      body: { newBeatId: "bBn", offset: 5, newTitle: "二段" },
      contentType: "application/json",
    });
  });

  it("复原结构：POST …/restore-structure，没有请求体；两种结构都认，409 原样交给调用方", async () => {
    const spy = capture(200, { revision: 82, restored: chapterBefore });
    expect(await restoreStructureChange("i1")).toEqual({ ok: true, value: { revision: 82, restored: chapterBefore } });
    expect(sent(spy)).toEqual({
      url: "/api/change-items/i1/restore-structure",
      method: "POST",
      body: undefined,
      contentType: undefined,
    });
    capture(200, { revision: 83, restored: beatBefore });
    expect(await restoreStructureChange("i1")).toEqual({ ok: true, value: { revision: 83, restored: beatBefore } });
    capture(409, { error: "already_modified", detail: ["chapter structure changed"] });
    expect(await restoreStructureChange("i1")).toMatchObject({ ok: false, failure: { kind: "already_modified" } });
  });

  it("回包验型：拆分回包、复原结构回包各缺一组、行里多 / 少一个键 → 不落地", async () => {
    // 5174 上：后端回包少一组或行里多一格，拆章那一下挂横条说保存失败，侧栏上不会落下一份缺胳膊少腿的结构
    // （会话那一层只在读得回时才落地，`session.splitChapter` / `restoreStructure`）。
    const bad = async (label: string, body: unknown, call: () => Promise<{ ok: boolean }>) => {
      capture(200, body);
      expect([label, await call()]).toMatchObject([label, { ok: false, failure: { kind: "invalid_response" } }]);
    };
    const splitCall = () => splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" });
    const beatCall = () => splitBeat("bB1", { newBeatId: "bBn", offset: 5, newTitle: "二段" });
    const restoreCall = () => restoreStructureChange("i1");
    // 结构缺一组。
    for (const group of ["volumeId", "siblings", "chapters", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = chapterAfter as Record<string, unknown>;
      await bad(`拆章 after 缺 ${group}`, { revision: 1, before: chapterBefore, after: rest }, splitCall);
      await bad(`复原 restored 缺 ${group}`, { revision: 1, restored: rest }, restoreCall);
    }
    for (const group of ["chapterId", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = beatAfter as Record<string, unknown>;
      await bad(`拆节拍 after 缺 ${group}`, { revision: 1, before: beatBefore, after: rest }, beatCall);
    }
    // 回包本身缺一格（`before`）或多一格。
    await bad("拆章缺 before", { revision: 1, after: chapterAfter }, splitCall);
    await bad("拆章多一格", { revision: 1, before: chapterBefore, after: chapterAfter, extra: true }, splitCall);
    // 行里多一个键 / 少一个键：章、节拍、引用各一次。
    const [chapterRow] = chapterAfter.chapters;
    const [beatRow] = chapterAfter.beats;
    const [refRow] = chapterAfter.textRefs;
    const { outline: _outline, ...chapterFewer } = chapterRow;
    const { color: _color, ...beatFewer } = beatRow;
    const { nodeId: _nodeId, ...refFewer } = refRow;
    const rows: [string, Record<string, unknown>][] = [
      ["章多 wordCount", { ...chapterAfter, chapters: [{ ...chapterRow, wordCount: 7 }, chapterAfter.chapters[1]] }],
      ["章少 outline", { ...chapterAfter, chapters: [chapterFewer, chapterAfter.chapters[1]] }],
      ["节拍多 range", { ...chapterAfter, beats: [{ ...beatRow, range: null }, ...chapterAfter.beats.slice(1)] }],
      ["节拍少 color", { ...chapterAfter, beats: [beatFewer, ...chapterAfter.beats.slice(1)] }],
      ["引用多 from", { ...chapterAfter, textRefs: [{ ...refRow, from: {} }, ...chapterAfter.textRefs.slice(1)] }],
      ["引用少 nodeId", { ...chapterAfter, textRefs: [refFewer, ...chapterAfter.textRefs.slice(1)] }],
    ];
    for (const [label, after] of rows) {
      await bad(`拆章 ${label}`, { revision: 1, before: chapterBefore, after }, splitCall);
      await bad(`复原 ${label}`, { revision: 1, restored: after }, restoreCall);
    }
  });
});

describe("合并章 / 合并节拍 · 两条写入口（提议卡 S8）", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]);
  const beatBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2", "bA3"]);
  if (chapterBefore === null || beatBefore === null) throw new Error("fixture broken");
  const chapterAfter = plannedChapterMerge(chapterBefore, ["sA", "sB"], "sA");
  const beatAfter = plannedBeatMerge(beatBefore, ["bA2", "bA3"], "bA2");

  it("合并章、合并节拍：POST /chapters/merge、POST /beats/merge，请求体恰好意图两格（先后原样），回包原样交回", async () => {
    // 5174 上：采纳一条「合并章」，网络面板里是一条 `POST /api/chapters/merge`，body 两个键，chapterIds 的先后是提议里那一份。
    const chapter = capture(200, { revision: 90, before: chapterBefore, after: chapterAfter });
    expect(await mergeChapters({ chapterIds: ["sA", "sB"], keepChapterId: "sA" })).toEqual({
      ok: true,
      value: { revision: 90, before: chapterBefore, after: chapterAfter },
    });
    expect(sent(chapter)).toEqual({
      url: "/api/chapters/merge",
      method: "POST",
      body: { chapterIds: ["sA", "sB"], keepChapterId: "sA" },
      contentType: "application/json",
    });

    const beat = capture(200, { revision: 91, before: beatBefore, after: beatAfter });
    expect(await mergeBeats({ beatIds: ["bA2", "bA3"], keepBeatId: "bA2" })).toEqual({
      ok: true,
      value: { revision: 91, before: beatBefore, after: beatAfter },
    });
    expect(sent(beat)).toEqual({
      url: "/api/beats/merge",
      method: "POST",
      body: { beatIds: ["bA2", "bA3"], keepBeatId: "bA2" },
      contentType: "application/json",
    });
  });

  it("回包验型：合并两条回包缺一组、行里多 / 少一个键、两份结构换成另一种 → 不落地", async () => {
    // 5174 上：后端回包少一组或行里多一格，合并那一下挂横条说保存失败，侧栏上不会落下一份缺胳膊少腿的结构。
    const bad = async (label: string, body: unknown, call: () => Promise<{ ok: boolean }>) => {
      capture(200, body);
      expect([label, await call()]).toMatchObject([label, { ok: false, failure: { kind: "invalid_response" } }]);
    };
    const chapterCall = () => mergeChapters({ chapterIds: ["sA", "sB"], keepChapterId: "sA" });
    const beatCall = () => mergeBeats({ beatIds: ["bA2", "bA3"], keepBeatId: "bA2" });
    for (const group of ["volumeId", "siblings", "chapters", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = chapterAfter as Record<string, unknown>;
      await bad(`合并章 after 缺 ${group}`, { revision: 1, before: chapterBefore, after: rest }, chapterCall);
    }
    for (const group of ["chapterId", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = beatAfter as Record<string, unknown>;
      await bad(`合并节拍 after 缺 ${group}`, { revision: 1, before: beatBefore, after: rest }, beatCall);
    }
    await bad("合并章缺 before", { revision: 1, after: chapterAfter }, chapterCall);
    await bad("合并节拍多一格", { revision: 1, before: beatBefore, after: beatAfter, extra: true }, beatCall);
    // 章回包里是节拍结构 / 节拍回包里是章结构。
    await bad("合并章回包是节拍结构", { revision: 1, before: beatBefore, after: beatAfter }, chapterCall);
    await bad("合并节拍回包是章结构", { revision: 1, before: chapterBefore, after: chapterAfter }, beatCall);
    // 行里多一个键 / 少一个键：章、节拍、引用各一次。
    const [chapterRow] = chapterAfter.chapters;
    const [beatRow, ...restBeats] = beatAfter.beats;
    const [refRow, ...restRefs] = beatAfter.textRefs;
    const { text: _text, ...chapterFewer } = chapterRow;
    const { tailFollowing: _tail, ...beatFewer } = beatRow;
    const { timePointId: _time, ...refFewer } = refRow;
    await bad("章多 version", { revision: 1, before: chapterBefore, after: { ...chapterAfter, chapters: [{ ...chapterRow, version: 1 }] } }, chapterCall);
    await bad("章少 text", { revision: 1, before: chapterBefore, after: { ...chapterAfter, chapters: [chapterFewer] } }, chapterCall);
    await bad("节拍多 range", { revision: 1, before: beatBefore, after: { ...beatAfter, beats: [{ ...beatRow, range: null }, ...restBeats] } }, beatCall);
    await bad("节拍少 tailFollowing", { revision: 1, before: beatBefore, after: { ...beatAfter, beats: [beatFewer, ...restBeats] } }, beatCall);
    await bad("引用多 to", { revision: 1, before: beatBefore, after: { ...beatAfter, textRefs: [{ ...refRow, to: {} }, ...restRefs] } }, beatCall);
    await bad("引用少 timePointId", { revision: 1, before: beatBefore, after: { ...beatAfter, textRefs: [refFewer, ...restRefs] } }, beatCall);
  });
});

describe("笔记文件夹 · 发出去的是哪一个请求", () => {
  it("最外层新建的笔记只发 id 和正文（和文件夹来之前一个键都不多）；建在文件夹里的多带 folderId", async () => {
    const spy = capture(200, { revision: 51 });
    await createNote({ id: "nt9", body: "", createdAt: "", updatedAt: "", folderId: null });
    await createNote({ id: "nt8", body: "", createdAt: "", updatedAt: "", folderId: "f1" });
    expect(sent(spy, 0)).toEqual({ url: "/api/notes", method: "POST", body: { id: "nt9", body: "" }, contentType: "application/json" });
    expect(sent(spy, 1)).toEqual({
      url: "/api/notes",
      method: "POST",
      body: { id: "nt8", body: "", folderId: "f1" },
      contentType: "application/json",
    });
  });

  it("挪笔记走它自己的 …/location，folderId 必带（挪回最外层是 null，不是不带）", async () => {
    const spy = capture(200, { revision: 52 });
    const result = await relocateNote("nt1", "f1");
    await relocateNote("nt1", null);
    expect(sent(spy, 0)).toEqual({ url: "/api/notes/nt1/location", method: "PUT", body: { folderId: "f1" }, contentType: "application/json" });
    expect(sent(spy, 1)).toEqual({ url: "/api/notes/nt1/location", method: "PUT", body: { folderId: null }, contentType: "application/json" });
    expect(result).toEqual({ ok: true, revision: 52 });
  });

  it("建文件夹：id、名字、parentId（最外层是 null）；改名只发名字；挪文件夹 parentId 必带", async () => {
    const spy = capture(200, { revision: 53 });
    await createNoteFolder({ id: "f9", title: "新建文件夹", parentId: null });
    await createNoteFolder({ id: "f8", title: "乙", parentId: "f9" });
    await patchNoteFolder("f9", { title: "甲" });
    await relocateNoteFolder("f8", null);
    expect(sent(spy, 0)).toEqual({
      url: "/api/note-folders",
      method: "POST",
      body: { id: "f9", title: "新建文件夹", parentId: null },
      contentType: "application/json",
    });
    expect(sent(spy, 1).body).toEqual({ id: "f8", title: "乙", parentId: "f9" });
    expect(sent(spy, 2)).toEqual({ url: "/api/note-folders/f9", method: "PATCH", body: { title: "甲" }, contentType: "application/json" });
    expect(sent(spy, 3)).toEqual({
      url: "/api/note-folders/f8/location",
      method: "PUT",
      body: { parentId: null },
      contentType: "application/json",
    });
  });

  it("删文件夹拿回两份账和删之前那一份存档点；少了哪一份账都不算成功", async () => {
    const answer = { revision: 54, deleted: ["f9", "f8"], deletedNotes: ["nt8"], beforeDeleteId: "v1" };
    const spy = capture(200, answer);
    expect(await deleteNoteFolder("f9")).toEqual({ ok: true, ...answer });
    expect(sent(spy)).toEqual({ url: "/api/note-folders/f9", method: "DELETE", body: undefined, contentType: undefined });

    capture(200, { revision: 55, deleted: ["f7"], deletedNotes: [], beforeDeleteId: null });
    expect(await deleteNoteFolder("f7")).toEqual({ ok: true, revision: 55, deleted: ["f7"], deletedNotes: [], beforeDeleteId: null });

    capture(200, { revision: 56, deleted: ["f7"], beforeDeleteId: null });
    expect(await deleteNoteFolder("f7")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
    capture(200, { revision: 57, deletedNotes: [], beforeDeleteId: null });
    expect(await deleteNoteFolder("f7")).toMatchObject({ ok: false, failure: { kind: "invalid_response" } });
  });
});
