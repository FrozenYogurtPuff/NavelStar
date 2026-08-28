import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConcept,
  createRelation,
  deleteCardSnapshot,
  deleteConcept,
  deleteRelation,
  patchCardExistence,
  patchConcept,
  patchRelation,
  putCardText,
} from "./writes";

/**
 * 卡片写入的**传输层**测试——只管一件事：一次调用发出去的是不是那一个请求，
 * 回来的东西有没有被如实报告。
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
      type: "关联",
      directed: false,
      description: "",
    });

    expect(sent(spy).url).toBe("/api/relations");
    expect(sent(spy).method).toBe("POST");
    expect(sent(spy).body).toMatchObject({ aId: "k1", bId: "k2" });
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

    expect(sent(spy, 0)).toMatchObject({
      url: "/api/cards/concept/k1/text",
      method: "PUT",
      body: { timePointId: null, text: "初始那一版" },
    });
    expect(sent(spy, 1)).toMatchObject({
      url: "/api/cards/relation/r1/text",
      body: { timePointId: "t3", text: "t3 那一版" },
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

    expect(sent(spy)).toMatchObject({ url: "/api/concepts/k1", method: "DELETE" });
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
      type: "关联",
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
