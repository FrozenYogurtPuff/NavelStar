import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { work } from "./fixture";
import { isUlid } from "./ids";
import { SessionProvider, useSession, type Session } from "./session";
import { withoutBase } from "./test-fixtures/withoutBase";

/**
 * 时间轴接上写入之后的行为。
 *
 * 这里问的**不是**「本地那棵时间树对不对」——那是 `model.test.ts` 与
 * `variants/TimelineWorkbench.test.tsx` 的事，它们一行没改。这里问的是四件在本地
 * 状态上完全看不出来的事：
 *
 *  1. 发出去的**请求体**是什么形状（`PATCH` 多带一个 `parentId` 就是 422，而屏幕
 *     上看不出来）；
 *  2. 一次作者动作走的是**哪条路由**（解散与删除是两条，不是带 flag 的一条）；
 *  3. 删一个时刻之后，服务端级联清掉的那份账与前端算的**对不对得上**；
 *  4. 失败之后屏幕**有没有撒谎**——尤其是那六样要一起回到删除前。
 *
 * 所以桩不是「一律回 200」。下面那个假包把 `backend/timeline.py` 的校验照抄了一
 * 遍——写入模型 `extra="forbid"`、id 必须是 ULID、父级必须是文件夹、移动要给目标
 * 父级下的整组兄弟各一次、解散只认文件夹。一个一律点头的桩会让「`PATCH` 里没有
 * `parentId`」这条永远绿，无论代码把什么塞进请求：那种测试**不可能变红**，也就什么
 * 都没守住（`.trellis/spec/guides/can-this-check-fail.md`）。
 */

type Call = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 后端把 `PackageError` 回成 422 + `invalid_package`，核过真服务。 */
const refused = (detail: string) =>
  json(422, { error: "invalid_package", detail });

const missing = (detail: string) => json(404, { error: "not_found", detail });

type SeedTimeNode = { parentId: string | null; position: number; kind: string };

/** 写入模型是 `extra="forbid"`：多一个键就是 422。 */
function extras(
  body: Record<string, unknown> | null,
  allowed: readonly string[],
): Response | null {
  const strays = Object.keys(body ?? {}).filter(
    (key) => !allowed.includes(key),
  );
  return strays.length === 0
    ? null
    : refused(`extra fields not permitted: ${strays.join(", ")}`);
}

/**
 * 服务端那份「被清空了引用的行」的账，按 `backend/timeline.py:277` 的四组算。
 *
 * 从**载入时的包**算，而不是从桩自己维护的一份可变状态算：这几张表在时间轴的测试
 * 里没有任何写入会动它们，多养一份可变状态只会多一处可能和真服务分家的地方。
 */
function clearedFor(doomed: readonly string[]) {
  const hit = (at: string | null | undefined) =>
    typeof at === "string" && doomed.includes(at);
  const tensed = [
    ...work.concepts.map((card) => ["concept", card] as const),
    ...work.relations.map((card) => ["relation", card] as const),
  ];
  return {
    planNodes: work.nodes
      .filter((node) => hit(node.timePointId))
      .map((node) => node.id)
      .sort(),
    textRefs: work.nodes
      .flatMap((node) => node.textRefs)
      .filter((ref) => hit(ref.timePointId))
      .map((ref) => ref.id)
      .sort(),
    chapters: work.chapters
      .filter((chapter) => hit(chapter.timePointId))
      .map((chapter) => chapter.id)
      .sort(),
    // 服务端把两张卡表并成一列，键是 `kind:id`（`backend/cards.py:364`）。
    cards: tensed
      .filter(
        ([, card]) =>
          Object.keys(card.snapshots).some((at) => doomed.includes(at)) ||
          hit(card.existsFrom) ||
          hit(card.existsUntil),
      )
      .map(([kind, card]) => `${kind}:${card.id}`)
      .sort(),
  };
}

/**
 * 一个记着「包里现在有哪些时刻、各在谁下面第几位」的假服务。
 *
 * `fail` 让一条测试挑一种请求让它失败；不挑就按 `backend/timeline.py` 那几条规则
 * 判。`answer` 让一条测试改写某个成功响应的**内容**（对账那几条要的就是这个）。
 */
function stubPackage(
  options: {
    fail?: (call: Call) => Response | null;
    answer?: (call: Call, body: Record<string, unknown>) => unknown;
    /** `GET /work` 回什么。只有还原那几条要用——不给就没人读，读了就是无意的。 */
    reload?: () => unknown;
  } = {},
): Call[] {
  const calls: Call[] = [];
  const nodes = new Map<string, SeedTimeNode>(
    work.timeNodes.map((node) => [
      node.id,
      { parentId: node.parentId, position: node.position, kind: node.kind },
    ]),
  );
  let revision = 0;

  const siblingsOf = (parentId: string | null) =>
    [...nodes.entries()]
      .filter(([, held]) => held.parentId === parentId)
      .sort((a, b) => a[1].position - b[1].position)
      .map(([id]) => id);

  const renumber = (parentId: string | null) => {
    siblingsOf(parentId).forEach((nodeId, index) => {
      const held = nodes.get(nodeId);
      if (held !== undefined) held.position = index;
    });
  };

  const subtreeOf = (nodeId: string): string[] => {
    const doomed: string[] = [];
    const walk = (id: string) => {
      if (doomed.includes(id)) return;
      doomed.push(id);
      [...nodes.entries()]
        .filter(([, held]) => held.parentId === id)
        .forEach(([child]) => walk(child));
    };
    walk(nodeId);
    return doomed;
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body:
          typeof init?.body === "string"
            ? (withoutBase(JSON.parse(init.body)) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      if (call.url === "/api/work" && call.method === "GET") {
        const loaded = options.reload?.();
        // 没给 reload 还去读，多半是无意的——说出来，别悄悄给它一个空作品
        // （同 `test-setup.ts` 对没预料到的读请求的处理）。
        if (loaded === undefined)
          throw new Error("timeline.test: 没有预料到的 GET /api/work");
        return json(200, loaded);
      }
      const forced = options.fail?.(call) ?? null;
      if (forced !== null) return forced;
      revision += 1;
      const accept = (extra: Record<string, unknown> = {}) => {
        const body = { revision, ...extra };
        return json(200, options.answer?.(call, body) ?? body);
      };

      if (call.url === "/api/time-nodes" && call.method === "POST") {
        const stray = extras(call.body, [
          "id",
          "parentId",
          "position",
          "kind",
          "title",
          "description",
        ]);
        if (stray !== null) return stray;
        const id = String(call.body?.id);
        if (!isUlid(id)) return refused("time node id must be a ULID");
        if (nodes.has(id))
          return json(409, {
            error: "duplicate_id",
            detail: "time node id already exists",
          });
        const kind = String(call.body?.kind);
        if (kind !== "point" && kind !== "folder")
          return refused("time node kind must be point or folder");
        const position = Number(call.body?.position);
        if (!(position >= 0))
          return refused("time node position must be non-negative");
        const parentId = (call.body?.parentId ?? null) as string | null;
        if (parentId !== null && nodes.get(parentId)?.kind !== "folder")
          return refused("time node parent must be a folder");
        const siblings = siblingsOf(parentId);
        siblings.splice(Math.min(position, siblings.length), 0, id);
        nodes.set(id, { parentId, position, kind });
        siblings.forEach((nodeId, index) => {
          const held = nodes.get(nodeId);
          if (held !== undefined) held.position = index;
        });
        return accept();
      }

      const located = /\/api\/time-nodes\/([^/?]+)\/location$/.exec(call.url);
      if (located !== null && call.method === "PUT") {
        const nodeId = decodeURIComponent(located[1]);
        if (!nodes.has(nodeId)) return missing("no such time node");
        const stray = extras(call.body, ["parentId", "orderedSiblingIds"]);
        if (stray !== null) return stray;
        const parentId = (call.body?.parentId ?? null) as string | null;
        const asked = (call.body?.orderedSiblingIds ?? []) as string[];
        if (new Set(asked).size !== asked.length)
          return refused("ordered sibling ids must be unique");
        if (parentId !== null && nodes.get(parentId)?.kind !== "folder")
          return refused("time node parent must be a folder");
        if (parentId !== null && subtreeOf(nodeId).includes(parentId))
          return refused("time node cannot be moved into its own subtree");
        // `relocate_time_node`：目标父级下的整组兄弟各一次，多一个少一个都不行。
        const expected = [
          ...siblingsOf(parentId).filter((id) => id !== nodeId),
          nodeId,
        ];
        if ([...asked].sort().join() !== [...expected].sort().join())
          return refused("ordered sibling ids must be the complete target sibling group");
        const oldParentId = nodes.get(nodeId)?.parentId ?? null;
        asked.forEach((id, index) => {
          const held = nodes.get(id);
          if (held !== undefined) {
            held.parentId = parentId;
            held.position = index;
          }
        });
        if (oldParentId !== parentId) renumber(oldParentId);
        return accept();
      }

      const dissolved = /\/api\/time-nodes\/([^/?]+)\/dissolve$/.exec(call.url);
      if (dissolved !== null && call.method === "POST") {
        const nodeId = decodeURIComponent(dissolved[1]);
        const held = nodes.get(nodeId);
        if (held === undefined) return missing("no such time node");
        if (held.kind !== "folder") return refused("only folders can be dissolved");
        const siblings = siblingsOf(held.parentId);
        const children = siblingsOf(nodeId);
        const at = siblings.indexOf(nodeId);
        const order = siblings.filter((id) => id !== nodeId);
        order.splice(at, 0, ...children);
        children.forEach((child) => {
          const row = nodes.get(child);
          if (row !== undefined) row.parentId = held.parentId;
        });
        nodes.delete(nodeId);
        order.forEach((id, index) => {
          const row = nodes.get(id);
          if (row !== undefined) row.position = index;
        });
        return accept();
      }

      const node = /\/api\/time-nodes\/([^/?]+)$/.exec(call.url);
      if (node !== null && call.method === "PATCH") {
        const nodeId = decodeURIComponent(node[1]);
        if (!nodes.has(nodeId)) return missing("no such time node");
        const stray = extras(call.body, ["title", "description"]);
        if (stray !== null) return stray;
        if (Object.keys(call.body ?? {}).length === 0)
          return refused("time node update is empty");
        return accept();
      }
      if (node !== null && call.method === "DELETE") {
        const nodeId = decodeURIComponent(node[1]);
        const held = nodes.get(nodeId);
        if (held === undefined) return missing("no such time node");
        const doomed = subtreeOf(nodeId);
        const cleared = clearedFor(doomed);
        doomed.forEach((gone) => nodes.delete(gone));
        renumber(held.parentId);
        return accept({ deleted: doomed, cleared });
      }

      return accept();
    }),
  );
  return calls;
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work}>
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const timeNodesOf = (session: () => Session) => session().planWork.timeNodes;
const timeNodeOf = (session: () => Session, id: string) =>
  timeNodesOf(session).find((node) => node.id === id);
const childIdsOf = (session: () => Session, parentId: string | null) =>
  timeNodesOf(session)
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((node) => node.id);
const planNodeOf = (session: () => Session, id: string) =>
  session().planWork.nodes.find((node) => node.id === id);
const chapterOf = (session: () => Session, id: string) =>
  session().planWork.chapters.find((chapter) => chapter.id === id);
const conceptOf = (session: () => Session, id: string) =>
  session().planWork.concepts.find((card) => card.id === id);
const relationOf = (session: () => Session, id: string) =>
  session().planWork.relations.find((card) => card.id === id);
const of = (calls: Call[], method: string) =>
  calls.filter((call) => call.method === method);
const timeCalls = (calls: Call[]) =>
  calls.filter((call) => call.url.startsWith("/api/time-nodes"));

/**
 * 只泵微任务，**不推进计时器**——分得出「立刻发的」和「防抖到点发的」。
 *
 * 同 `plan.test.tsx` 的同名辅助，凭据也一样：`act(async () => {})` 只把当前的微任务
 * 队列跑干净，不碰 `setTimeout`；这里用的是真计时器，八轮微任务加起来是个位数毫秒，
 * 够不到 `WRITE_DELAY` 的 300ms。这个前提本身也被守着，见文件末尾那一条。
 */
const settle = async () => {
  for (let round = 0; round < 8; round += 1) await act(async () => {});
};

/**
 * 一个可以中途翻脸的假包：`refuse()` 之后每一次写入都失败。
 *
 * `reload` 是 `GET /work` 的答案，只有还原那几条给——不给就没人读，读了就是无意的。
 */
function flakyPackage(reload?: () => unknown): {
  calls: Call[];
  refuse: () => void;
} {
  let refusing = false;
  const calls = stubPackage({
    fail: () => (refusing ? refused("nope") : null),
    reload,
  });
  return {
    calls,
    refuse: () => {
      refusing = true;
    },
  };
}

/**
 * 一次与时间轴**毫不相干**的写入，注定失败——用来触发别人的回滚。
 *
 * 挑的是新建一条资料：它和时间树、和计划节点、和卡片都没有关系，所以「前一次的
 * 成果还在不在」问的确实是时间轴那几个槽的已确认值，不是这一次写入自己的副作用。
 */
const failElsewhere = async (session: () => Session, calls: Call[]) => {
  const before = calls.length;
  act(() => {
    session().insertMaterial();
  });
  await waitFor(() => expect(calls.length).toBeGreaterThan(before));
  await waitFor(() => expect(session().writeError).not.toBeNull());
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("时间轴 · 新建一个时刻", () => {
  it("请求体只带这个端点写的那六个键", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => {
      session().insertTimeNode("point", "sf2", 1);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    const body = of(calls, "POST")[0].body ?? {};
    expect(Object.keys(body).sort()).toEqual([
      "description",
      "id",
      "kind",
      "parentId",
      "position",
      "title",
    ]);
    expect(body).toMatchObject({
      parentId: "sf2",
      position: 1,
      kind: "point",
      title: "新时间点",
      description: "",
    });
    expect(isUlid(String(body.id))).toBe(true);
    expect(session().writeError).toBeNull();
  });

  it("id 在同一个 tick 里就交出来，不等服务端", () => {
    const calls = stubPackage();
    const session = open();
    let id = "";
    act(() => {
      id = session().insertTimeNode("folder", null, 1);
    });
    // 一个请求都还没回来，屏幕上已经有这个文件夹了。
    expect(calls.every((call) => call.method === "POST")).toBe(true);
    expect(isUlid(id)).toBe(true);
    expect(timeNodeOf(session, id)?.title).toBe("新文件夹");
  });

  it("插入点越界时发的是夹过之后的位置，不是调用方给的那个数", async () => {
    const calls = stubPackage();
    const session = open();
    // sf1 下面只有 t0 一个，所以第 9 位夹到第 1 位。
    act(() => {
      session().insertTimeNode("point", "sf1", 9);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    expect(of(calls, "POST")[0].body?.position).toBe(1);
  });
});

describe("时间轴 · 改标题与描述", () => {
  it("一串连打只发一次 PATCH，body 里只有 title 与 description", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => {
      session().updateTimeNode("t3", { description: "青" });
      session().updateTimeNode("t3", { description: "青绫" });
      session().updateTimeNode("t3", { title: "青绫抵司 · 改" });
    });
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await settle();
    const patch = of(calls, "PATCH")[0];
    expect(patch.url).toBe("/api/time-nodes/t3");
    expect(patch.body).toEqual({
      description: "青绫",
      title: "青绫抵司 · 改",
    });
    expect(of(calls, "PATCH")).toHaveLength(1);
  });

  it("PATCH 里没有 parentId、也没有 position——移动只走 location", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateTimeNode("t1", { title: "入司夜 · 改" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    const body = of(calls, "PATCH")[0].body ?? {};
    expect(Object.keys(body)).not.toContain("parentId");
    expect(Object.keys(body)).not.toContain("position");
    expect(session().writeError).toBeNull();
  });
});

describe("时间轴 · 移动一个时刻", () => {
  it("给的是目标父级下的整组完整顺序，不是「挪到第 N 位」", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().relocateTimeNode("t0", "sf2", 1));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    const put = of(calls, "PUT")[0];
    expect(put.url).toBe("/api/time-nodes/t0/location");
    expect(put.body).toEqual({
      parentId: "sf2",
      orderedSiblingIds: ["t1", "t0", "t2", "sf3"],
    });
    expect(session().writeError).toBeNull();
  });

  it("挪到根层时 parentId 是 null，整组是根层的全部", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().relocateTimeNode("t0", null, 1));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    expect(of(calls, "PUT")[0].body).toEqual({
      parentId: null,
      orderedSiblingIds: ["sf1", "t0", "sf2", "sf4"],
    });
  });

  it("移动只发 location 一次，不顺手补一次 PATCH", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().relocateTimeNode("sf3", null, 0));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    await settle();
    expect(of(calls, "PATCH")).toHaveLength(0);
    expect(timeCalls(calls)).toHaveLength(1);
  });

  it("挪进自己的子树：屏幕不动，一个请求都不发", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().relocateTimeNode("sf2", "sf3", 0));
    await settle();
    expect(timeCalls(calls)).toHaveLength(0);
    expect(timeNodeOf(session, "sf2")?.parentId).toBeNull();
    expect(session().writeError).toBeNull();
  });
});

describe("时间轴 · 解散一个文件夹", () => {
  it("走 dissolve 这条路由，不是 DELETE", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().dissolveFolder("sf3"));
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    expect(of(calls, "POST")[0].url).toBe("/api/time-nodes/sf3/dissolve");
    expect(of(calls, "POST")[0].body).toBeNull();
    expect(of(calls, "DELETE")).toHaveLength(0);
    // 里面那三个时刻原位提上来，一个都没少。
    expect(childIdsOf(session, "sf2")).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  });

  it("解散只动分组：快照与引用一律不碰", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().dissolveFolder("sf3"));
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    // sf3 散开了，但它装着的 t3 / t4 / t5 一个都没被删——所以指向它们的东西
    // 全都还在。删除会清掉这些，解散不会，两条路由的分别就在这里。
    expect(planNodeOf(session, "n3")?.timePointId).toBe("t3");
    expect(chapterOf(session, "c3")?.timePointId).toBe("t3");
    expect(conceptOf(session, "k1")?.snapshots.t3).toBeDefined();
    expect(relationOf(session, "rel1")?.existsFrom).toBe("t3");
    expect(conceptOf(session, "k5")?.existsFrom).toBe("t3");
  });

  it("解散一个时间点是不成立的，屏幕不动也不发请求", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().dissolveFolder("t3"));
    await settle();
    expect(timeCalls(calls)).toHaveLength(0);
    expect(timeNodeOf(session, "t3")).toBeDefined();
  });
});

/** 删一个时刻本地要清六样，这里逐样点名，好让「少清一样」看得见。 */
const clearedSix = (session: () => Session) => ({
  timeNodes: ["sf3", "t3", "t4", "t5"].map((id) => timeNodeOf(session, id)),
  planNodeTime: planNodeOf(session, "n3")?.timePointId,
  textRefTime: planNodeOf(session, "n3")?.textRefs[0]?.timePointId,
  chapterPin: chapterOf(session, "c3")?.timePointId,
  snapshot: conceptOf(session, "k1")?.snapshots.t3,
  existence: relationOf(session, "rel1")?.existsFrom,
});

describe("时间轴 · 删掉一个时刻", () => {
  it("六样一起清掉，走的是 DELETE 不是 dissolve", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();
    expect(of(calls, "DELETE")[0].url).toBe("/api/time-nodes/sf3");
    expect(of(calls, "POST")).toHaveLength(0);
    expect(clearedSix(session)).toEqual({
      timeNodes: [undefined, undefined, undefined, undefined],
      planNodeTime: null,
      textRefTime: null,
      chapterPin: null,
      snapshot: undefined,
      existence: null,
    });
    expect(session().writeError).toBeNull();
  });

  /**
   * PRD（`08-25-wire-the-writes:78`）：删一个被引用的时间点，「卡片初始描述一字未动」。上面那条问的是六样
   * 都清掉了；初始描述不属于任何时刻，删谁都不该碰它——k1 在青绫抵司有一份快照，快照要没、初始那一份原样。
   */
  it("删掉一个时刻：那一刻的快照清掉，卡片的初始描述一字不动", async () => {
    const calls = stubPackage();
    const session = open();
    const initial = conceptOf(session, "k1")?.description;
    expect(initial).toBeTruthy();
    expect(conceptOf(session, "k1")?.snapshots.t3).toBeDefined();

    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();

    expect(conceptOf(session, "k1")?.snapshots.t3).toBeUndefined();
    expect(conceptOf(session, "k1")?.description).toBe(initial);
    expect(session().writeError).toBeNull();
  });

  it("删之前先把压在这棵子树上的编辑发出去，PATCH 排在 DELETE 前面", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateTimeNode("t3", { description: "还没停手" }));
    await settle();
    expect(of(calls, "PATCH")).toHaveLength(0);

    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    const methods = timeCalls(calls).map((call) => call.method);
    expect(methods).toEqual(["PATCH", "DELETE"]);
  });

  it("服务端删掉的时刻与本地清掉的对不上就报错，六样一起回到删除前", async () => {
    // 服务端只删了根、没带走子树——两边对「这棵子树到哪为止」的理解分了家。
    const calls = stubPackage({
      answer: (call, body) =>
        call.method === "DELETE" ? { ...body, deleted: ["sf3"] } : body,
    });
    const session = open();
    const before = clearedSix(session);
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();
    expect(session().writeError).toContain("t3");
    expect(clearedSix(session)).toEqual(before);
  });

  it("服务端清空的引用比前端多一个，报错而不是吞掉", async () => {
    const calls = stubPackage({
      answer: (call, body) =>
        call.method === "DELETE"
          ? {
              ...body,
              cleared: {
                ...(body.cleared as Record<string, string[]>),
                chapters: ["c3", "c7"],
              },
            }
          : body,
    });
    const session = open();
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();
    expect(session().writeError).toContain("章的钉住");
    expect(session().writeError).toContain("c7");
    expect(calls.length).toBeGreaterThan(0);
  });

  /**
   * **反方向也要红。** 只把服务端的 `cleared` 拿来「再清一次」，看得见的只有
   * 「服务端清得比前端多」；服务端清得**少**时那一遍照样是空操作，而包里那一行
   * 其实还留着一个指向已删时刻的引用——数据在磁盘上撒谎，屏幕上看不出来。
   */
  it("服务端清空的引用比前端少一个，同样报错", async () => {
    stubPackage({
      answer: (call, body) =>
        call.method === "DELETE"
          ? {
              ...body,
              cleared: {
                ...(body.cleared as Record<string, string[]>),
                cards: [],
              },
            }
          : body,
    });
    const session = open();
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();
    expect(session().writeError).toContain("卡片的快照与存在区间");
    expect(session().writeError).toContain("concept:k1");
  });

  it("两份账对得上就不报错，删掉的东西留在删掉的样子", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().deleteTimeNode("t4"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();
    expect(timeNodeOf(session, "t4")).toBeUndefined();
    expect(childIdsOf(session, "sf3")).toEqual(["t3", "t5"]);
  });
});

describe("时间轴 · 失败之后屏幕不许撒谎", () => {
  it("后端不收这个新时刻，它就从树上撤掉，横条说清哪一样、什么状态、为什么", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "POST" ? refused("nope") : null),
    });
    const session = open();
    let id = "";
    act(() => {
      id = session().insertTimeNode("point", "sf2", 1);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(timeNodeOf(session, id)).toBeUndefined());
    expect(childIdsOf(session, "sf2")).toEqual(["t1", "t2", "sf3"]);
    // 哪一样 · 什么状态 · 为什么，三件都要在这一句里。
    expect(session().writeError).toBe(
      "时间轴「新时间点」没能建进包里，刚才的改动已经还原。原因：服务拒绝了这次写入。",
    );
    expect(session().saveStatus).toBe("error");
  });

  // EXP-BATCH2 单 4 · M2（作者 11-03 定 D-3）：时刻标题是作者打的字，存不上留在屏幕上、等重试（~~改名没存住就把名字放回去~~）；采纳那一路（`"rollback"`）照旧放回去。
  it("改名没存住：名字留在屏幕上、横条说字还在；采纳那一路改的照旧放回去", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "PATCH" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().updateTimeNode("t1", { title: "入司夜 · 改" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());
    expect(timeNodeOf(session, "t1")?.title).toBe("入司夜 · 改");
    expect(session().writeError).toContain("你写的字还在");

    // 防抖到点时合并器里压着的那一笔（t1 的名字）也一起重发，所以不数 PATCH，等那一句。
    act(() => session().updateTimeNode("t0", { description: "采纳改的" }, "rollback"));
    await waitFor(() => expect(session().writeError).toContain("还原"));
    expect(timeNodeOf(session, "t0")?.description).not.toBe("采纳改的");
    expect(timeNodeOf(session, "t1")?.title).toBe("入司夜 · 改");
  });

  it("移动没存住，位置整组回到原样", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "PUT" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().relocateTimeNode("t0", "sf2", 1));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    await waitFor(() => expect(childIdsOf(session, "sf1")).toEqual(["t0"]));
    expect(childIdsOf(session, "sf2")).toEqual(["t1", "t2", "sf3"]);
  });

  it("解散没存住，文件夹连同它的分组一起回来", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "POST" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().dissolveFolder("sf3"));
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(timeNodeOf(session, "sf3")).toBeDefined());
    expect(childIdsOf(session, "sf3")).toEqual(["t3", "t4", "t5"]);
    expect(childIdsOf(session, "sf2")).toEqual(["t1", "t2", "sf3"]);
  });

  /**
   * **这一条是整个波次的那颗钉子。** 删除的乐观级联横跨四个槽、六样东西；
   * 回滚里少放回任意一样（比如卡片快照那一样），这条就该红。
   */
  it("删除没存住，六样一起回到删除前", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "DELETE" ? refused("nope") : null),
    });
    const session = open();
    const before = clearedSix(session);
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(timeNodeOf(session, "sf3")).toBeDefined());
    expect(clearedSix(session)).toEqual(before);
    expect(childIdsOf(session, "sf3")).toEqual(["t3", "t4", "t5"]);
    expect(session().writeError).toContain(
      "时间轴「青绫案发」没能从包里删掉，刚才的改动已经还原。",
    );
  });
});

/**
 * 每一个写入 job 的 `confirm` 各一条守卫。
 *
 * 形状是：**先成功一次 → 再让一次毫不相干的写入失败 → 断言前一次的成果还在。**
 * 问的是「这一次成功有没有真的推进已确认值」——没推进的话它在本地状态上完全看
 * 不出来，直到下一次别人的失败把这一片整个打回去
 * （`.trellis/spec/guides/can-this-check-fail.md` 第 4 例）。
 */
describe("时间轴 · 已确认值跟着每一次成功往前走", () => {
  it("建过的时刻，不因为下一次不相干的失败被抹掉", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    let id = "";
    act(() => {
      id = session().insertTimeNode("point", "sf2", 1);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(childIdsOf(session, "sf2")).toEqual(["t1", id, "t2", "sf3"]);
  });

  it("改过的标题，不因为下一次不相干的失败退回旧名字", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().updateTimeNode("t3", { title: "青绫抵司 · 改过" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(timeNodeOf(session, "t3")?.title).toBe("青绫抵司 · 改过");
  });

  /**
   * **挪的是 t1，不是 t0，这一条是刻意的。** t0 是 sf1 底下唯一一个，把它挪走腾
   * 空的那一组就是空的——「腾空那组也要跟着往前走」这句断言在空集上不可能失败，
   * 那种测试看着在守、实际什么都没守住
   * （`.trellis/spec/guides/can-this-check-fail.md`）。挪 t1 则留下 t2 与 sf3 要
   * 从 1、2 补成 0、1。
   */
  it("移动过的位置，不因为下一次不相干的失败被打回去", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().relocateTimeNode("t1", "sf1", 1));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(childIdsOf(session, "sf1")).toEqual(["t0", "t1"]);
    expect(childIdsOf(session, "sf2")).toEqual(["t2", "sf3"]);
    /**
     * 腾空的那一组也要跟着往前走：服务端换了 parent 时会把原来那组顺次补齐
     * （`_write_order(old_parent, old_order)`），已确认值不补就和包里分了家。
     * **看 position，不看顺序**——[t2, sf3] 在 1、2 上和在 0、1 上排出来是同一
     * 串，只有位置本身分得出这两种。
     */
    expect(["t2", "sf3"].map((id) => timeNodeOf(session, id)?.position)).toEqual([
      0, 1,
    ]);
  });

  it("解散过的文件夹，不因为下一次不相干的失败活回来", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().dissolveFolder("sf3"));
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(timeNodeOf(session, "sf3")).toBeUndefined();
    expect(childIdsOf(session, "sf2")).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  });

  it("删掉的那六样，不因为下一次不相干的失败一起活回来", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().deleteTimeNode("sf3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    // 四个槽各一样：时间树、计划节点与对应正文、章的钉住、卡片。少 commit 任何
    // 一个，这一条就红在那一行上。
    expect(clearedSix(session)).toEqual({
      timeNodes: [undefined, undefined, undefined, undefined],
      planNodeTime: null,
      textRefTime: null,
      chapterPin: null,
      snapshot: undefined,
      existence: null,
    });
  });
});

/**
 * 守着这个文件自己的辅助函数，同 `plan.test.tsx` 末尾那一条。
 *
 * `settle()` 的用处全在「它不推进计时器」这一句上：那几条「一格时间都不推进」的
 * 断言，前提都是它。这个前提要是哪天不成立了，那几条会从「守着立刻发」悄悄退化成
 * 「守着最后总会发」——**照样全绿**。
 */
describe("timeline.test.tsx 自己的辅助", () => {
  it("settle() 只泵微任务：还压在防抖里的编辑不会因为它被发出去", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateTimeNode("t3", { description: "还没停手" }));

    await settle();
    expect(calls).toHaveLength(0);

    // 而且这一笔确实是活的——300ms 到了它自己会走，所以上面那句 0 说的是
    // 「还压着」，不是「这条写入路径根本是死的」。
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    expect(of(calls, "PATCH")[0].body).toEqual({ description: "还没停手" });
  });
});

/**
 * 包被整个换掉之后：`reloadWork()`。
 *
 * 来源是全局历史版本的「还原」（`the-agent-proposes`）——它替换的是
 * `work.sqlite3` 本身。还原之后写入链手里的已确认状态属于**还原前的世界**，而回滚
 * 做的事就是「把本地状态放回已确认值」：下一次写入失败会把还原前的内容原样写回
 * 屏幕，静默覆盖作者刚还原出来的东西。
 *
 * 链那一头四件不变量各有一条守着（`api/writeQueue.test.ts` 的「包被整个换掉」）。
 * 这里守的是另一半：**`reloadWork` 有没有把七个槽的已确认值都换成新包的**。少
 * commit 哪一个，那一片下一次就会被打回旧世界。
 */
describe("时间轴 · 还原之后紧接一次写入失败", () => {
  /**
   * 还原出来的那个包。**七个槽各改一样**，一个不落——只改一片的话，「七个槽都要
   * commit」这句话就只有那一片被守着，其余六片漏掉哪一个都不会红。
   */
  const restoredWork = {
    ...work,
    revision: work.revision + 50,
    // 时间轴：换了个名字，而且少了一整个文件夹。
    timeNodes: work.timeNodes
      .filter((node) => node.id !== "sf4")
      .map((node) =>
        node.id === "t3" ? { ...node, title: "还原出来的青绫抵司" } : node,
      ),
    // 计划树。
    nodes: work.nodes.map((node) =>
      node.id === "n3" ? { ...node, title: "还原出来的 n3" } : node,
    ),
    chapters: work.chapters.map((chapter) => {
      // 正文槽：这一章的字换了。节拍槽：第一拍换了名字。章的钉住：c3 松开了。
      if (chapter.id === "c1")
        return {
          ...chapter,
          text: "还原出来的第一章。",
          beats: chapter.beats.map((beat, at) =>
            at === 0 ? { ...beat, title: "还原出来的第一拍" } : beat,
          ),
        };
      if (chapter.id === "c3") return { ...chapter, timePointId: null };
      return chapter;
    }),
    // 卡片。
    concepts: work.concepts.map((card) =>
      card.id === "k1" ? { ...card, description: "还原出来的沈砚" } : card,
    ),
    // 资料。
    materials: work.materials.map((item) =>
      item.id === "m1" ? { ...item, title: "还原出来的资料" } : item,
    ),
  };

  /** 七个槽各看一样，好让「漏掉哪一个」看得见是哪一个。 */
  const sevenSlots = (session: () => Session) => ({
    时间轴: [
      timeNodeOf(session, "t3")?.title,
      timeNodeOf(session, "sf4") === undefined,
    ],
    计划树: planNodeOf(session, "n3")?.title,
    节拍: session().beatsByChapter.c1?.[0]?.title,
    章的钉住: chapterOf(session, "c3")?.timePointId,
    卡片: conceptOf(session, "k1")?.description,
    资料: session().planWork.materials.find((item) => item.id === "m1")?.title,
  });

  const restored = {
    时间轴: ["还原出来的青绫抵司", true],
    计划树: "还原出来的 n3",
    节拍: "还原出来的第一拍",
    章的钉住: null,
    卡片: "还原出来的沈砚",
    资料: "还原出来的资料",
  };

  /** 把等在防抖里的立刻发出去——横条上〔重试保存〕与失焦走的是同一条。 */
  const flush = async (session: () => Session) => {
    await act(async () => {
      session().flushMaterialWrites();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  };

  it("回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去", async () => {
    const { calls, refuse } = flakyPackage(() => restoredWork);
    const session = open();

    // 还原之前两件事各留一样：一次改名**存住了**（已确认值就此停在还原前的世界），
    // 另一次还压在合并器里没发。两样都属于旧包。
    act(() => session().updateTimeNode("t3", { title: "还原前改的" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await settle();
    expect(timeNodeOf(session, "t3")?.title).toBe("还原前改的");
    expect(session().writeError).toBeNull();

    act(() =>
      session().updateTimeNode("t3", { description: "还原前压在防抖里的字" }),
    );
    await settle();
    expect(of(calls, "PATCH")).toHaveLength(1);

    // 还原。
    await act(async () => {
      await session().reloadWork();
    });
    expect(timeNodeOf(session, "t3")?.title).toBe("还原出来的青绫抵司");
    expect(timeNodeOf(session, "sf4")).toBeUndefined();
    expect(session().writeError).toBeNull();

    // 压着那一句属于旧包。还原之后再发出去，就是拿还原前的字写进**新包的磁盘**。
    await flush(session);
    expect(of(calls, "PATCH")).toHaveLength(1);

    // 还原之后紧接一次写入失败。
    refuse();
    await failElsewhere(session, calls);

    /**
     * **这一段是整条测试的全部。** 已确认值没跟着还原走的话，回滚会把还原前的
     * 那一片写回屏幕——而作者刚刚按的那一下叫「还原」。七个槽逐个点名，漏掉哪
     * 一个，红的就是那一行。
     */
    expect(sevenSlots(session)).toEqual(restored);
    /**
     * 第七个槽（正文）看的是**有没有多出一次写**：它的 `restore` 不放回正文，
     * 只记下「屏幕上和已确认值对不上的章」，然后由节拍那一槽重排一次正文 job。
     * 已确认的正文没跟着还原走的话，这里就会凭空冒出一次拿还原后的字去对还原前
     * 那一版的写。
     *
     * **要再 flush 一次才看得见**：重排出来的是个 patch，压在合并器里等防抖。
     * 不 flush 就断言，问的是「这一瞬间发出去了没有」，而答案永远是没有——那种
     * 断言不可能变红。
     */
    await flush(session);
    expect(calls.filter((call) => call.url.startsWith("/api/chapters"))).toEqual(
      [],
    );
  });

  it("还原把还原前那次失败的痕迹一并收起来", async () => {
    stubPackage({
      reload: () => restoredWork,
      fail: (call) => (call.method === "DELETE" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().deleteTimeNode("t4"));
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();
    expect(session().saveStatus).toBe("error");

    await act(async () => {
      await session().reloadWork();
    });

    // 新包是刚从磁盘读出来的，屏幕上每一个字都在包里。横条还挂着、顶栏还红着的
    // 话，作者看到的是一句讲已经不存在的那个包的话。
    expect(session().writeError).toBeNull();
    expect(session().saveStatus).toBe("idle");
  });

  it("读不回来就什么都不动，压在防抖里的那一笔照旧会发出去", async () => {
    /*
      「压在防抖里」这个前提要是真的，不能靠墙钟赌：~~真计时器下八轮微任务够不到 `WRITE_DELAY` 的 300ms~~——整门槛满负载（11-26 dc66af5 第三轮 verify，
      十个 worker、tests 合计 2212s）时一轮事件循环能被卡过 300ms，合并器到点先把那一笔发了，第一句前提就红（红在调 `reloadWork` 之前，跟读不回来那一段
      无关）。只把 setTimeout / clearTimeout 换成假的：防抖不到点就不发；`flush` 走 `flushMaterialWrites`、当场发，不经计时器；读回来那一下（桩，不用计时器）
      和读不回来以后排的那一次接书（F5，`landRemoteLater` 隔 1 秒）照旧——后者挂在假计时器上不会自己跑，这一条也不等它。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const calls = stubPackage({ reload: () => ({ nope: true }) });
    const session = open();
    act(() => session().updateTimeNode("t3", { title: "还原前改的" }));
    await settle();
    expect(of(calls, "PATCH")).toHaveLength(0);

    let answered: boolean | null = null;
    await act(async () => {
      answered = await session().reloadWork();
    });
    expect(answered).toBe(false);

    /**
     * 旧包仍然是此刻唯一说得清的那一份：屏幕没动，**压在合并器里那一笔也还在**。
     * 后半句才是这条的分量所在——读失败时顺手把链清一遍，屏幕上完全看不出来，
     * 而作者那句话就此永远不会落库。
     */
    expect(timeNodeOf(session, "t3")?.title).toBe("还原前改的");
    expect(timeNodeOf(session, "sf4")).toBeDefined();
    await flush(session);
    expect(of(calls, "PATCH")).toHaveLength(1);
    expect(of(calls, "PATCH")[0].body).toEqual({ title: "还原前改的" });
  });
});
