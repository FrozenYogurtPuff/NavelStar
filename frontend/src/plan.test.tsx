import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { isUlid } from "./ids";
import { SessionProvider, useSession, type Session } from "./session";
import { withoutBase } from "./test-fixtures/withoutBase";

/**
 * 故事计划树接上写入之后的行为。
 *
 * 这里问的**不是**「本地那棵树对不对」——那是 `model.test.ts` 与
 * `variants/VariantA.test.tsx` 的事，它们一行没改。这里问的是四件在本地状态上
 * 完全看不出来的事：
 *
 *  1. 发出去的**请求体**是什么形状（多一个键就是 422，而屏幕上看不出来）；
 *  2. 一次作者动作发了**几次**请求，发的是整组还是一个；
 *  3. 同步返回的 id 还是不是同步的；
 *  4. 失败之后屏幕**有没有撒谎**。
 *
 * 所以桩不是「一律回 200」。下面那个假包把 `backend/plan.py` 的几条校验照抄了
 * 一遍——写入模型 `extra="forbid"`、id 必须是 ULID、插入点必须落在兄弟组的范围
 * 里、重排必须给整组兄弟各一次。一个一律点头的桩会让「body 里没有 textRefs」
 * 这条永远绿，无论代码把什么塞进请求：那种测试**不可能变红**，也就什么都没守住
 * （`.trellis/spec/guides/can-this-check-fail.md`）。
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

type SeedNode = { lineId: string; parentId: string | null; position: number };

/** 写入模型是 `extra="forbid"`：多一个键就是 422，少一个必填也是。 */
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
 * 一个记着「包里现在有哪些节点、哪些对应正文、各在什么位置」的假服务。
 *
 * `fail` 让一条测试挑一种请求让它失败；不挑就按上面那几条规则判。`answer` 让
 * 一条测试改写某个成功响应的**内容**（对账那几条要的就是这个）。
 */
function stubPackage(options: {
  fail?: (call: Call) => Response | null;
  answer?: (call: Call, body: Record<string, unknown>) => unknown;
} = {}): Call[] {
  const calls: Call[] = [];
  const nodes = new Map<string, SeedNode>(
    work.nodes.map((node) => [
      node.id,
      { lineId: node.lineId, parentId: node.parentId, position: node.position },
    ]),
  );
  const refs = new Map<string, { nodeId: string; position: number }>(
    work.nodes.flatMap((node) =>
      node.textRefs.map(
        (ref) => [ref.id, { nodeId: node.id, position: ref.position }] as const,
      ),
    ),
  );
  const lines = new Set(work.lines.map((line) => line.id));
  let revision = 0;

  const siblingsOf = (lineId: string, parentId: string | null) =>
    [...nodes.entries()]
      .filter(
        ([, held]) => held.lineId === lineId && held.parentId === parentId,
      )
      .sort((a, b) => a[1].position - b[1].position)
      .map(([id]) => id);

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
      const forced = options.fail?.(call) ?? null;
      if (forced !== null) return forced;

      /**
       * 删线的预检。**这一支要摆在 `revision += 1` 前面**：它是一次读，读不许把包
       * 的版本号往前推。回包只含按种子现算的两级真实级联；节拍与协作脉络没有通到
       * 故事线的路径，所以模型里根本没有这两项。
       */
      const impact = /\/api\/story-lines\/([^/?]+)\/delete-impact$/.exec(
        call.url,
      );
      if (impact !== null && call.method === "GET") {
        const lineId = decodeURIComponent(impact[1]);
        if (!lines.has(lineId)) return missing("no such story line");
        const own = [...nodes.entries()]
          .filter(([, held]) => held.lineId === lineId)
          .map(([nodeId]) => nodeId);
        return json(200, {
          planNodes: own.length,
          textRefs: [...refs.values()].filter((item) =>
            own.includes(item.nodeId),
          ).length,
        });
      }

      revision += 1;
      const accept = (extra: Record<string, unknown> = {}) => {
        const body = { revision, ...extra };
        return json(200, options.answer?.(call, body) ?? body);
      };

      const addedRef = /\/api\/plan-nodes\/([^/?]+)\/text-refs$/.exec(call.url);
      if (addedRef !== null && call.method === "POST") {
        const nodeId = decodeURIComponent(addedRef[1]);
        if (!nodes.has(nodeId)) return missing("no such plan node");
        const stray = extras(call.body, [
          "id",
          "position",
          "from",
          "to",
          "timePointId",
        ]);
        if (stray !== null) return stray;
        const id = String(call.body?.id);
        if (!isUlid(id)) return refused("id must be a ULID");
        const held = [...refs.values()].filter(
          (item) => item.nodeId === nodeId,
        ).length;
        const position = Number(call.body?.position);
        if (!(position >= 0 && position <= held))
          return refused("position is outside the sibling insertion range");
        refs.set(id, { nodeId, position });
        return accept();
      }

      const node = /\/api\/plan-nodes\/([^/?]+)$/.exec(call.url);
      if (node !== null && call.method === "PATCH") {
        const id = decodeURIComponent(node[1]);
        if (!nodes.has(id)) return missing("no such plan node");
        const stray = extras(call.body, ["title", "body", "timePointId", "fieldValues"]);
        if (stray !== null) return stray;
        return accept();
      }
      if (node !== null && call.method === "DELETE") {
        const id = decodeURIComponent(node[1]);
        const held = nodes.get(id);
        if (held === undefined) return missing("no such plan node");
        const doomed = subtreeOf(id);
        const cleared = [...refs.entries()]
          .filter(([, item]) => doomed.includes(item.nodeId))
          .map(([refId]) => refId);
        doomed.forEach((gone) => nodes.delete(gone));
        cleared.forEach((gone) => refs.delete(gone));
        siblingsOf(held.lineId, held.parentId).forEach((siblingId, index) => {
          const sibling = nodes.get(siblingId);
          if (sibling !== undefined) sibling.position = index;
        });
        return accept({ deleted: [...doomed, ...cleared] });
      }

      if (call.url === "/api/plan-nodes" && call.method === "POST") {
        const stray = extras(call.body, [
          "id",
          "lineId",
          "parentId",
          "position",
          "title",
          "body",
          "timePointId",
          // 字段值（C2 B 步，`PlanNodeCreate.fieldValues`）。
          "fieldValues",
        ]);
        if (stray !== null) return stray;
        const id = String(call.body?.id);
        if (!isUlid(id)) return refused("id must be a ULID");
        if (nodes.has(id)) return json(409, {
          error: "duplicate_id",
          detail: "id already exists",
        });
        const lineId = String(call.body?.lineId);
        const parentId = (call.body?.parentId ?? null) as string | null;
        if (parentId !== null && !nodes.has(parentId))
          return missing("no such parent node");
        const siblings = siblingsOf(lineId, parentId);
        const position = Number(call.body?.position);
        if (!(position >= 0 && position <= siblings.length))
          return refused("position is outside the sibling insertion range");
        siblings.splice(position, 0, id);
        nodes.set(id, { lineId, parentId, position });
        siblings.forEach((siblingId, index) => {
          const sibling = nodes.get(siblingId);
          if (sibling !== undefined) sibling.position = index;
        });
        return accept();
      }

      const order = /\/api\/story-lines\/([^/?]+)\/node-order$/.exec(call.url);
      if (order !== null && call.method === "PUT") {
        const stray = extras(call.body, ["parentId", "nodeIds"]);
        if (stray !== null) return stray;
        const lineId = decodeURIComponent(order[1]);
        const parentId = (call.body?.parentId ?? null) as string | null;
        const asked = (call.body?.nodeIds ?? []) as string[];
        const own = siblingsOf(lineId, parentId);
        // `_set_order`：整组兄弟各一次，多一个少一个都不行。
        if (
          new Set(asked).size !== asked.length ||
          [...asked].sort().join() !== [...own].sort().join()
        )
          return refused("order must contain every sibling exactly once");
        asked.forEach((nodeId, index) => {
          const held = nodes.get(nodeId);
          if (held !== undefined) held.position = index;
        });
        return accept();
      }

      /**
       * 删一条线。回的 `deleted` 是**线 + 整批节点 + 整批对应正文**，照
       * `delete_story_line` 那三段列出来的顺序：这一份不真的算一遍，「对账对不上」
       * 就造不出来，那两条对账测试也就永远绿。
       */
      const line = /\/api\/story-lines\/([^/?]+)$/.exec(call.url);
      if (line !== null && call.method === "DELETE") {
        const lineId = decodeURIComponent(line[1]);
        if (!lines.has(lineId)) return missing("no such story line");
        const doomed = [...nodes.entries()]
          .filter(([, held]) => held.lineId === lineId)
          .map(([nodeId]) => nodeId);
        const cleared = [...refs.entries()]
          .filter(([, item]) => doomed.includes(item.nodeId))
          .map(([refId]) => refId);
        lines.delete(lineId);
        doomed.forEach((gone) => nodes.delete(gone));
        cleared.forEach((gone) => refs.delete(gone));
        return accept({ deleted: [lineId, ...doomed, ...cleared] });
      }

      const ref = /\/api\/text-refs\/([^/?]+)$/.exec(call.url);
      if (ref !== null && call.method === "PATCH") {
        const id = decodeURIComponent(ref[1]);
        if (!refs.has(id)) return missing("no such text reference");
        const stray = extras(call.body, ["from", "to", "timePointId"]);
        if (stray !== null) return stray;
        return accept();
      }
      if (ref !== null && call.method === "DELETE") {
        const id = decodeURIComponent(ref[1]);
        if (!refs.has(id)) return missing("no such text reference");
        refs.delete(id);
        return accept({ deleted: [id] });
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

const nodesOf = (session: () => Session) => session().planWork.nodes;
const nodeOf = (session: () => Session, id: string) =>
  nodesOf(session).find((node) => node.id === id);
const idsOf = (session: () => Session, lineId: string, parentId: string | null) =>
  nodesOf(session)
    .filter((node) => node.lineId === lineId && node.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((node) => node.id);
const of = (calls: Call[], method: string) =>
  calls.filter((call) => call.method === method);

/**
 * 只泵微任务，**不推进计时器**——分得出「立刻发的」和「防抖到点发的」。
 *
 * 凭什么：`act(async () => {})` 只是把当前的微任务队列跑干净，它不碰
 * `setTimeout`；这里用的是真计时器，八轮微任务加起来花掉的真实时间是个位数
 * 毫秒，够不到 `WRITE_DELAY` 的 300ms。所以「`settle()` 之后还没发出去」说的是
 * 「它确实还压在防抖里」，不是「它已经被这个辅助函数顺手发掉了」。
 *
 * 这个前提本身也被守着，见「`settle()` 只泵微任务」那一条——评审点名说这是
 * 全文件里唯一一个「自己没被反向验证过」的辅助（`review-w3-plan-tree.md`
 * 「未覆盖」第 1 条）。它要是哪天真推进了计时器，那一条会红。
 */
const settle = async () => {
  for (let round = 0; round < 8; round += 1) await act(async () => {});
};

/** 一个可以中途翻脸的假包：`refuse()` 之后每一次写入都失败。 */
function flakyPackage(): { calls: Call[]; refuse: () => void } {
  let refusing = false;
  const calls = stubPackage({ fail: () => (refusing ? refused("nope") : null) });
  return {
    calls,
    refuse: () => {
      refusing = true;
    },
  };
}

/**
 * 一次与被测那一片**毫不相干**的写入，注定失败——用来触发别人的回滚。
 *
 * 挑的是 l2 根层的新建：它和 l1 的兄弟顺序、和 n8 的对应正文都没有关系，所以
 * 「前一次的成果还在不在」问的确实是已确认值，不是这一次写入自己的副作用。
 */
const failElsewhere = async (session: () => Session, calls: Call[]) => {
  const before = calls.length;
  act(() => {
    session().insertPlanNode("l2", null, 2);
  });
  await waitFor(() => expect(calls.length).toBeGreaterThan(before));
  await waitFor(() => expect(session().writeError).not.toBeNull());
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("计划树 · 新建一个节点", () => {
  it("请求体只带这个端点写的那八个键，textRefs 不在里面", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => {
      session().insertPlanNode("l1", null, 1);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));

    const [created] = of(calls, "POST");
    expect(created.url).toBe("/api/plan-nodes");
    /**
     * **断的是键集合本身，不是「回了 200」。** 写入模型 `extra="forbid"` 只在
     * 真服务上才把多余的键判成 422；断言 200 的测试在假服务上永远绿，而多带一个
     * `textRefs` 正是这条线最容易犯的错（契约里为它单写了一条）。
     */
    expect(Object.keys(created.body ?? {}).sort()).toEqual([
      "body",
      // 字段值（C2 B 步）：新节点一格都没填，照样发一个空表（后端 `PlanNodeCreate` 的这一格这一端必填）。
      "fieldValues",
      "id",
      "lineId",
      "parentId",
      "position",
      "timePointId",
      "title",
    ]);
    expect(created.body).toMatchObject({
      lineId: "l1",
      parentId: null,
      position: 1,
      title: "新节点",
      body: "",
      timePointId: null,
    });
  });

  it("id 在同一个 tick 里就交出来，不等服务端", () => {
    // 永不落地的响应：任何一处 await 都会把返回值变成 Promise 或空字符串。
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const session = open();
    let id = "";
    act(() => {
      id = session().insertPlanNode("l1", null, 0);
    });

    expect(isUlid(id)).toBe(true);
    expect(nodeOf(session, id)).toBeDefined();
    expect(session().nodeId).toBe(id);
  });

  // ~~「ensureChildAndDrill 建完当场下钻，一个请求都没回来也一样」~~：那颗「建子节点并下钻」随横向卡片 2026-10-06 取消了；大纲里建出来
  // 当场能打字（不等回包）在 `outline/OutlineWorkbench.test.tsx`。

  it("只发一次建节点，不补一次「插入后重新编号」的重排", async () => {
    const calls = stubPackage();
    const session = open();
    // 插在最前面：后面两个兄弟的 position 都要往后挪一格。
    act(() => {
      session().insertPlanNode("l1", null, 0);
    });
    await settle();

    // 服务端 `_insert_at` 自己把同级兄弟顺次挪开了，前端 `insertNodeAt` 做同一
    // 件事——再补一次 `PUT node-order` 是把同一件事说两遍。
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/plan-nodes",
    ]);
    expect(idsOf(session, "l1", null).slice(1)).toEqual(["n1", "n3", "n6"]);
  });

  it("插入点越界时发的是夹过之后的位置，不是调用方给的那个数", async () => {
    const calls = stubPackage();
    const session = open();
    // l1 根层只有三个节点，99 落在范围外；本地 `insertNodeAt` 夹到末尾，
    // 服务端 `_insert_at` 对同一个范围是**拒绝**——原样转发就是 422。
    act(() => {
      session().insertPlanNode("l1", null, 99);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));

    expect(of(calls, "POST")[0].body?.position).toBe(3);
    expect(session().writeError).toBeNull();
  });
});

describe("计划树 · 重排", () => {
  it("发的是整组兄弟的完整顺序，不是被挪动的那一个", async () => {
    const calls = stubPackage();
    const session = open();
    // n1 n3 n6 → 把 n6 拖到最前面。
    act(() => session().reorderPlanNode("n6", 0));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));

    const [reordered] = of(calls, "PUT");
    expect(reordered.url).toBe("/api/story-lines/l1/node-order");
    expect(Object.keys(reordered.body ?? {}).sort()).toEqual([
      "nodeIds",
      "parentId",
    ]);
    expect(reordered.body).toEqual({
      parentId: null,
      nodeIds: ["n6", "n1", "n3"],
    });
    expect(idsOf(session, "l1", null)).toEqual(["n6", "n1", "n3"]);
    expect(session().writeError).toBeNull();
  });

  it("子层的重排把 parentId 一起给出去，路由只认故事线", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => {
      session().insertPlanNode("l1", "n3", 1);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    const added = idsOf(session, "l1", "n3")[1];

    act(() => session().reorderPlanNode(added, 0));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    expect(of(calls, "PUT")[0].body).toEqual({
      parentId: "n3",
      nodeIds: [added, "n4"],
    });
  });
});

describe("计划树 · 删除一整棵子树", () => {
  it("拿服务端的 deleted 与本地清掉的那一份对账，对应正文也算在里面", async () => {
    const calls = stubPackage();
    const session = open();
    // n3「青绫私信」带一个子节点 n4，两个节点各有一处对应正文。
    act(() => session().deletePlanNode("n3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();

    expect(of(calls, "DELETE")[0].url).toBe("/api/plan-nodes/n3");
    expect(nodeOf(session, "n3")).toBeUndefined();
    expect(nodeOf(session, "n4")).toBeUndefined();
    expect(session().writeError).toBeNull();
  });

  it("服务端只删了根、没带走子树时报错并把整棵子树放回来", async () => {
    const calls = stubPackage({
      // 少了 n4 与两处对应正文——两边对「这棵子树到哪为止」的理解分家了。
      answer: (call, body) =>
        call.method === "DELETE" ? { ...body, deleted: ["n3"] } : body,
    });
    const session = open();
    act(() => session().deletePlanNode("n3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(nodeOf(session, "n3")).toBeDefined();
    expect(nodeOf(session, "n4")).toBeDefined();
    expect(session().writeError).toContain("没能从包里删掉");
    // 服务端自己那句话要跟在人话后面：作者分得清「真的分家了」和「随便报了个错」。
    expect(session().writeError).toContain("ref-n4-1");
    expect(session().saveStatus).toBe("error");
  });

  it("删之前先把压在这棵子树上的编辑发出去，PATCH 排在 DELETE 前面", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateNode("n4", { title: "南市那把火" }));
    // 一格时间都不推进：这一笔还压在防抖里。
    expect(calls).toHaveLength(0);

    act(() => session().deletePlanNode("n3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "PATCH /api/plan-nodes/n4",
      "DELETE /api/plan-nodes/n3",
    ]);
  });
});

/**
 * 删一条故事线（作者 2026-09-09：「故事线支持删除」）。
 *
 * 四步和删章、删子树是同一套，这里盯的是**只有在写入这一侧才看得见**的三件事：
 * 对账那份清单里到底有什么、`flush` 有没有排在 `DELETE` 前面、以及作者说不删的时候
 * 是不是真的一个字节都没写。左栏那颗 × 长在哪、确认框里念哪几个数，是界面的事，在
 * `variants/story-lines.test.tsx`。
 *
 * 用的是 l2「北衙旧案」：它底下两个根节点（n5、n8），身上一共六处对应正文——**级联
 * 的两级都不是 0**，所以「清单里少了一级」这件事造得出来。拿只有一个节点、零处对应
 * 的线来测，漏掉一整级也照样绿。
 */
describe("计划树 · 删一条故事线", () => {
  const lineIdsOf = (session: () => Session) =>
    session().planWork.lines.map((line) => line.id);

  /** 这一条线上真正挂着的那两级，按种子数——和 session 该算出来的是同一份。 */
  const doomedOf = (lineId: string) => {
    const own = work.nodes.filter((node) => node.lineId === lineId);
    return {
      nodes: own.map((node) => node.id),
      refs: own.flatMap((node) => node.textRefs.map((ref) => ref.id)),
    };
  };

  it("点头之后线和它底下的节点一起没了，DELETE 只发一条", async () => {
    const calls = stubPackage();
    const session = open();
    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(of(calls, "DELETE").map((call) => call.url)).toEqual([
      "/api/story-lines/l2",
    ]);
    expect(lineIdsOf(session)).toEqual(["l1"]);
    expect(nodeOf(session, "n5")).toBeUndefined();
    expect(nodeOf(session, "n8")).toBeUndefined();
    // l1 底下一个节点都不许跟着走。
    expect(idsOf(session, "l1", null)).toEqual(["n1", "n3", "n6"]);
    expect(session().writeError).toBeNull();
  });

  /**
   * 对账那份清单**必须把对应正文算进去**。
   *
   * 服务端这一次只报了「线 + 两个节点」，六处对应正文一个没提——这正是「级联在服务
   * 端半路停下」的样子。清单里只放线自己那个 id，这一条不可能红：`["l2"]` 和
   * `["l2"]` 永远对得上，往后后端漏删多少级都看不出来。
   */
  it("服务端漏报了跟着走的那六处对应正文，报错并把整条线放回来", async () => {
    const gone = doomedOf("l2");
    const calls = stubPackage({
      answer: (call, body) =>
        call.method === "DELETE"
          ? { ...body, deleted: ["l2", ...gone.nodes] }
          : body,
    });
    const session = open();
    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();

    expect(of(calls, "DELETE")).toHaveLength(1);
    expect(lineIdsOf(session)).toEqual(["l1", "l2"]);
    expect(nodeOf(session, "n5")).toBeDefined();
    expect(nodeOf(session, "n8")).toBeDefined();
    // 服务端与这一端各自的那份清单都要报出来，作者才分得清是哪一级分的家。
    expect(session().writeError).toContain("ref-n8-1");
    expect(session().saveStatus).toBe("error");
  });

  /**
   * 反过来一次：服务端把**别人家的**节点也算进了这一刀。清单只比长度、或者干脆
   * 「以服务端为准」，这一条同样看不出来。
   */
  it("服务端多删了一条不属于这条线的东西，照样报错", async () => {
    const gone = doomedOf("l2");
    stubPackage({
      answer: (call, body) =>
        call.method === "DELETE"
          ? { ...body, deleted: ["l2", ...gone.nodes, ...gone.refs, "n1"] }
          : body,
    });
    const session = open();
    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await waitFor(() => expect(session().writeError).not.toBeNull());
    await settle();

    expect(lineIdsOf(session)).toEqual(["l1", "l2"]);
    expect(session().writeError).toContain("n1");
  });

  it("删之前先把压在这条线上的编辑发出去，PATCH 排在 DELETE 前面", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateNode("n5", { title: "北衙那批纸" }));
    // 一格时间都不推进：这一笔还压在防抖里。
    expect(calls).toHaveLength(0);

    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(
      calls
        .filter((call) => call.method !== "GET")
        .map((call) => `${call.method} ${call.url}`),
    ).toEqual(["PATCH /api/plan-nodes/n5", "DELETE /api/story-lines/l2"]);
  });

  /**
   * 取消之后**一个字节都不许写**。「屏幕上这条线还在」在「答了否」和「照删了、只是
   * 回滚又把它放回来」这两种情况下长得一模一样，所以这里问的是有没有写请求出去——
   * 同删章那一条。预检那一次 GET 是要发的：不先拿到数，就没有可给作者的数。
   */
  it("作者说不删，读了预检、一个写请求都没发", async () => {
    const calls = stubPackage();
    const session = open();
    await act(async () => {
      await session().deleteStoryLine("l2", () => false);
    });
    await settle();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/story-lines/l2/delete-impact",
    ]);
    expect(lineIdsOf(session)).toEqual(["l1", "l2"]);
    expect(nodeOf(session, "n8")).toBeDefined();
  });

  /** 预检读不回来，`ask` 收到的是 `null`——不许当成一组 0 递给界面。 */
  it("预检读失败时递给界面的是 null，不是四个 0", async () => {
    stubPackage({
      fail: (call) =>
        call.url.endsWith("/delete-impact")
          ? new Response("boom", { status: 500 })
          : null,
    });
    const session = open();
    const seen: (unknown | null)[] = [];
    await act(async () => {
      await session().deleteStoryLine("l2", (impact) => {
        seen.push(impact);
        return false;
      });
    });

    expect(seen).toEqual([null]);
  });

  /** 数是后端给的，不是这一端自己数的——递到界面手上的就是回包的两个真数。 */
  it("拿到的两个真数就是后端数出来的那两个", async () => {
    stubPackage();
    const session = open();
    const gone = doomedOf("l2");
    let seen: unknown = "没问过";
    await act(async () => {
      await session().deleteStoryLine("l2", (impact) => {
        seen = impact;
        return false;
      });
    });

    expect(seen).toEqual({
      planNodes: gone.nodes.length,
      textRefs: gone.refs.length,
    });
  });

  /**
   * **删的正是作者正在排的那条线：三个指针一起动。**
   *
   * 只挪 `lineId`、把 `planFocusId` 留在原地，屏幕上看到的是「线换了」——直到
   * `activeLineId` 那一句（`focusNode?.lineId ?? session.lineId`）把它拽回被删掉的
   * 那条线上。所以这里三样都要看：落在哪条线、焦点清没清、选中的是不是接任那条线
   * 根层的第一个。
   */
  it("删的是正在排的那条线，落到接任的那条上，焦点与选中一起跟过去", async () => {
    stubPackage();
    const session = open();
    act(() => {
      session().setLineId("l2");
      session().setPlanFocus("n5");
      session().setNodeId("n5");
    });

    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(session().lineId).toBe("l1");
    expect(session().planFocusId).toBeNull();
    expect(session().nodeId).toBe("n1");
  });

  /** 一条都不剩的时候没有接任的线，三样都退回 null——不许指着一条已经没有的线。 */
  it("最后一条线删完，三样都退回 null", async () => {
    stubPackage();
    const session = open();
    await act(async () => {
      await session().deleteStoryLine("l1", () => true);
    });
    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(session().planWork.lines).toEqual([]);
    expect(session().lineId).toBeNull();
    expect(session().planFocusId).toBeNull();
    expect(session().nodeId).toBeNull();
  });

  /**
   * **光标不在这条线上，但焦点落在它底下**——时间页与创作页那几处跳转只调
   * `setPlanFocus` + `setNodeId`，不碰 `lineId`，所以这个组合是真会出现的
   * （`TimelineWorkbench.tsx:799`、`VariantAWrite.tsx:2313`）。
   *
   * 留着那个指向已删节点的 `planFocusId`，`activeLineId` 会顺着它跳回刚被删掉的线，
   * 屏幕上是一条不存在的线的根层——一次看不见的复活。
   */
  it("焦点落在被删的那条线底下时清掉，正在排的那条线不跟着跳", async () => {
    stubPackage();
    const session = open();
    act(() => {
      session().setPlanFocus("n5");
      session().setNodeId("n5");
    });
    expect(session().lineId).toBe("l1");

    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(session().lineId).toBe("l1");
    expect(session().planFocusId).toBeNull();
    expect(session().nodeId).toBeNull();
  });

  /** 删的是别人家的线，作者手上正开着的那一格一动不动。 */
  it("删别的线不动正在排的这一条的焦点与选中", async () => {
    stubPackage();
    const session = open();
    act(() => {
      session().setPlanFocus("n1");
      session().setNodeId("n2");
    });

    await act(async () => {
      await session().deleteStoryLine("l2", () => true);
    });
    await settle();

    expect(session().lineId).toBe("l1");
    expect(session().planFocusId).toBe("n1");
    expect(session().nodeId).toBe("n2");
  });
});

describe("计划树 · 改标题与正文", () => {
  it("一串连打只发一次 PATCH，body 里只有这个端点写的键", async () => {
    const calls = stubPackage();
    const session = open();
    for (const title of ["青", "青绫", "青绫私信改"]) {
      act(() => session().updateNode("n3", { title }));
    }
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));

    expect(of(calls, "PATCH")[0].url).toBe("/api/plan-nodes/n3");
    expect(of(calls, "PATCH")[0].body).toEqual({ title: "青绫私信改" });
  });

  // ~~同一个节点的标题与对应时间合成一次请求~~（EXP-BATCH2 单 4 · M2）：标题是作者打的字（D-3：存不上留在屏幕上），换时间点是改属性（存不上退回去），
  // 两种存不上的处置不一样，并成一笔的话失败那一下要么把打的字一起退掉、要么把换的时间点留在屏幕上。各发一笔，各管各的字段。
  it("同一个节点的标题与对应时间各发一笔：标题那一笔只带标题、时间那一笔只带时间", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateNode("n6", { title: "揭穿" }));
    act(() => session().updateNode("n6", { timePointId: null }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(2));

    expect(of(calls, "PATCH").map((call) => call.body)).toEqual([{ title: "揭穿" }, { timePointId: null }]);
  });

  it("换时间点没存住就退回去——改属性不是打的字", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "PATCH" ? refused("nope") : null),
    });
    const session = open();
    const before = nodeOf(session, "n3")?.timePointId;
    act(() => session().updateNode("n3", { timePointId: null }));
    expect(nodeOf(session, "n3")?.timePointId).toBeNull();
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await waitFor(() => expect(nodeOf(session, "n3")?.timePointId).toBe(before));
    expect(session().writeError).toContain("刚才的改动已经还原");
  });

  // EXP-BATCH2 单 4 · M2（作者 11-03 定 D-3）：节点标题是作者打的字，存不上留在屏幕上、等重试（~~改名没存住就把名字放回去——标题是结构对象的属性~~）。
  it("改名没存住：名字留在屏幕上，横条说字还在", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "PATCH" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().updateNode("n3", { title: "改坏了" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(nodeOf(session, "n3")?.title).toBe("改坏了");
    expect(session().writeError).toContain("你写的字还在");
    expect(session().writeError).not.toContain("已经还原");
  });
});

describe("计划树 · 对应正文", () => {
  it("新建一处：同步返回 id，body 只有那五个键", async () => {
    const calls = stubPackage();
    const session = open();
    let refId = "";
    act(() => {
      refId = session().addTextRef("n6", {
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c1", beatId: null },
      });
    });
    expect(isUlid(refId)).toBe(true);
    expect(nodeOf(session, "n6")?.textRefs.map((ref) => ref.id)).toEqual([refId]);
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));

    const [created] = of(calls, "POST");
    expect(created.url).toBe("/api/plan-nodes/n6/text-refs");
    expect(Object.keys(created.body ?? {}).sort()).toEqual([
      "from",
      "id",
      "position",
      "timePointId",
      "to",
    ]);
    expect(created.body).toMatchObject({ position: 0, timePointId: null });
  });

  it("新建一处排在最后，位置就是「现在有几处」", async () => {
    const calls = stubPackage();
    const session = open();
    // n8 已经有五处。
    act(() => {
      session().addTextRef("n8", {
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c1", beatId: null },
      });
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    expect(of(calls, "POST")[0].body?.position).toBe(5);
    expect(session().writeError).toBeNull();
  });

  it("改一处的对应时间走合并器，body 只有这个端点写的键", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateTextRef("n8", "ref-n8-2", { timePointId: "t3" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));

    expect(of(calls, "PATCH")[0].url).toBe("/api/text-refs/ref-n8-2");
    expect(of(calls, "PATCH")[0].body).toEqual({ timePointId: "t3" });
  });

  it("删一处也对账，服务端删错了就报错并放回来", async () => {
    const calls = stubPackage({
      answer: (call, body) =>
        call.method === "DELETE" ? { ...body, deleted: ["ref-n8-1"] } : body,
    });
    const session = open();
    act(() => session().removeTextRef("n8", "ref-n8-2"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(
      nodeOf(session, "n8")?.textRefs.map((ref) => ref.id),
    ).toContain("ref-n8-2");
    expect(session().writeError).toContain("ref-n8-1");
  });

  it("删一处成功时不报错，剩下的几处留在原地", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().removeTextRef("n8", "ref-n8-2"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();

    expect(of(calls, "DELETE")[0].url).toBe("/api/text-refs/ref-n8-2");
    expect(nodeOf(session, "n8")?.textRefs.map((ref) => ref.id)).toEqual([
      "ref-n8-1",
      "ref-n8-3",
      "ref-n8-4",
      "ref-n8-5",
    ]);
    expect(session().writeError).toBeNull();
  });
});

describe("计划树 · 失败之后屏幕不许撒谎", () => {
  it("后端不收这个新节点，它就从树上撤掉，横条说清哪一样、什么状态、为什么", async () => {
    const calls = stubPackage({
      fail: (call) =>
        call.method === "POST" ? refused("position is outside the sibling insertion range") : null,
    });
    const session = open();
    let id = "";
    act(() => {
      id = session().insertPlanNode("l1", null, 1);
    });
    // 乐观更新先发生：撤掉是失败之后的事，不是「没建成」。
    expect(nodeOf(session, id)).toBeDefined();
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(nodeOf(session, id)).toBeUndefined();
    expect(idsOf(session, "l1", null)).toEqual(["n1", "n3", "n6"]);
    expect(session().writeError).toBe(
      "计划树「新节点」没能建进包里，刚才的改动已经还原。原因：服务拒绝了这次写入。",
    );
    expect(session().saveStatus).toBe("error");
  });

  /**
   * PRD（`08-25-wire-the-writes:71`）：「断开后端时新建节点：节点消失、**选中回到原处**、横条说明原因」。
   * 上面那条问了前后两半；中间这一半——建的时候选中跳到了新节点上，节点撤掉之后选中得回到建之前那一个，
   * 不能停在一个已经不存在的 id 上——144-FE 用这一条量出来是红的（选中停在撤掉的那个 ULID 上）。
   */
  it("新建没存住：选中回到建之前那一个，不停在已经撤掉的节点上", async () => {
    stubPackage({
      fail: (call) => (call.method === "POST" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().setNodeId("n3"));
    let id = "";
    act(() => {
      id = session().insertPlanNode("l1", null, 1);
    });
    expect(session().nodeId).toBe(id);
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(nodeOf(session, id)).toBeUndefined();
    expect(session().nodeId).toBe("n3");
  });

  it("什么都没选的时候新建没存住：回到什么都没选", async () => {
    stubPackage({
      fail: (call) => (call.method === "POST" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().setNodeId(null));
    act(() => {
      session().insertPlanNode("l1", null, 1);
    });
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(session().nodeId).toBeNull();
  });

  it("重排没存住，兄弟顺序整组回到原样", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "PUT" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().reorderPlanNode("n6", 0));
    expect(idsOf(session, "l1", null)).toEqual(["n6", "n1", "n3"]);
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(idsOf(session, "l1", null)).toEqual(["n1", "n3", "n6"]);
    expect(session().writeError).toContain("的新位置没能存进包里");
  });

  it("删除没存住，整棵子树连同它的对应正文一起回来", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "DELETE" ? refused("nope") : null),
    });
    const session = open();
    act(() => session().deletePlanNode("n1"));
    expect(nodeOf(session, "n7")).toBeUndefined();
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    // n1 -> n2 -> n7 三层都要回来，n7 身上那一处对应正文也要回来。
    expect(idsOf(session, "l1", null)).toEqual(["n1", "n3", "n6"]);
    expect(nodeOf(session, "n7")?.textRefs.map((ref) => ref.id)).toEqual([
      "ref-n7-1",
    ]);
  });

  it("后端不认这处对应正文，它就从节点上撤掉", async () => {
    const calls = stubPackage({
      fail: (call) => (call.method === "POST" ? refused("no such beat") : null),
    });
    const session = open();
    let refId = "";
    act(() => {
      refId = session().addTextRef("n6", {
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c1", beatId: null },
      });
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(session().writeError).not.toBeNull());

    expect(nodeOf(session, "n6")?.textRefs).toEqual([]);
    expect(refId).not.toBe("");
    expect(session().writeError).toContain("对应正文「当众揭穿」");
  });
});

/**
 * 每一次成功都要把**已确认值**往前推一格。
 *
 * 这一组只问一件事，而这件事没有别的问法：`confirm` 推不动已确认值的伤害
 * **从来不落在做这件事的那次写入上**——那一次是成功的，屏幕上一切正常——而落在
 * **下一次毫不相干的失败**上：回滚把整片放回一个还停在上一步的已确认值，作者这
 * 一场会话里已经落库的东西被一起抹掉。
 *
 * 所以每一条只看单次写入的测试都是绿的。评审实测过：七个 `confirm` 逐个换成
 * `(held) => held`，707 条里**六个全绿**，只有新建那一条红（`review-w3-plan-tree.md`
 * F1）。这正是 `can-this-check-fail.md` 第 4 例、也是本树 `coordinator-decisions.md`
 * #16/#17 那个真回归的形状。
 *
 * 形状一律是：**先成功一次 → 让一次不相干的写入失败 → 断言前一次的成果还在。**
 */
describe("计划树 · 已确认值跟着每一次成功往前走", () => {
  it("建过的节点，不因为下一次不相干的失败被抹掉", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    let first = "";
    act(() => {
      first = session().insertPlanNode("l1", null, 3);
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(idsOf(session, "l1", null)).toEqual(["n1", "n3", "n6", first]);
  });

  it("重排过的兄弟顺序，不因为下一次不相干的失败被打回去", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().reorderPlanNode("n6", 0));
    await waitFor(() => expect(of(calls, "PUT")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(idsOf(session, "l1", null)).toEqual(["n6", "n1", "n3"]);
  });

  it("删掉的子树，不因为下一次不相干的失败活回来", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().deletePlanNode("n3"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(nodeOf(session, "n3")).toBeUndefined();
    expect(nodeOf(session, "n4")).toBeUndefined();
    expect(idsOf(session, "l1", null)).toEqual(["n1", "n6"]);
  });

  it("改过的标题，不因为下一次不相干的失败退回旧名字", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().updateNode("n3", { title: "青绫私信 · 改过" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(nodeOf(session, "n3")?.title).toBe("青绫私信 · 改过");
  });

  it("新加的那一处对应正文，不因为下一次不相干的失败消失", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    let refId = "";
    act(() => {
      refId = session().addTextRef("n6", {
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c1", beatId: null },
      });
    });
    await waitFor(() => expect(of(calls, "POST")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(nodeOf(session, "n6")?.textRefs.map((ref) => ref.id)).toEqual([refId]);
  });

  it("改过的那一处对应时间，不因为下一次不相干的失败退回去", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().updateTextRef("n8", "ref-n8-2", { timePointId: "t3" }));
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(
      nodeOf(session, "n8")?.textRefs.find((ref) => ref.id === "ref-n8-2")
        ?.timePointId,
    ).toBe("t3");
  });

  it("删掉的那一处对应正文，不因为下一次不相干的失败活回来", async () => {
    const { calls, refuse } = flakyPackage();
    const session = open();
    act(() => session().removeTextRef("n8", "ref-n8-2"));
    await waitFor(() => expect(of(calls, "DELETE")).toHaveLength(1));
    await settle();
    expect(session().writeError).toBeNull();

    refuse();
    await failElsewhere(session, calls);

    expect(nodeOf(session, "n8")?.textRefs.map((ref) => ref.id)).toEqual([
      "ref-n8-1",
      "ref-n8-3",
      "ref-n8-4",
      "ref-n8-5",
    ]);
  });
});

/**
 * 守着这个文件自己的辅助函数。
 *
 * `settle()` 的用处全在「它不推进计时器」这一句上：那几条「一格时间都不推进」
 * 的断言，前提都是它。这个前提要是哪天不成立了（换成假计时器再 `advanceTimers`、
 * 或者循环里加了 `await new Promise(r => setTimeout(r, 400))`），那几条会从
 * 「守着立刻发」悄悄退化成「守着最后总会发」——**照样全绿**。
 */
describe("plan.test.tsx 自己的辅助", () => {
  it("settle() 只泵微任务：还压在防抖里的编辑不会因为它被发出去", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().updateNode("n3", { title: "还没停手" }));

    await settle();
    expect(calls).toHaveLength(0);

    // 而且这一笔确实是活的——300ms 到了它自己会走，所以上面那句 0 说的是
    // 「还压着」，不是「这条写入路径根本是死的」。
    await waitFor(() => expect(of(calls, "PATCH")).toHaveLength(1));
    expect(of(calls, "PATCH")[0].body).toEqual({ title: "还没停手" });
  });
});
