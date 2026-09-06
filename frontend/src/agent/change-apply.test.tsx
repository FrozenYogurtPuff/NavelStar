import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { assess, type TimePointNow, type WorkText } from "../changeList";
import { work } from "../fixture";
import { afterIdOf, positionAfter } from "../model";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 采纳一条**结构族**提议之后，作品上到底发生了什么。
 *
 * `changeList.test.ts` 问的是判定层交出来的那个 `apply` 长什么样，
 * `ChangeListPanel.test.tsx` 问的是面板把它交给了谁——两处喂的都是自己写的口子，
 * **`VariantAWrite` 的 `applyToWork` 里那五条新路由接错了、或者压根没接，两边一条都
 * 不会红**。这一份从 `VariantA` 这一头进来，跑的是真的 `SessionProvider`，断的是
 * **真的发出去的那条 HTTP**。
 *
 * 为什么断到线上而不是数「`session.relocateTimeNode` 被调了几次」：它的第三个实参是
 * **槽号**，而槽号是这一层用 `positionAfter` 从「排在谁后面」换算出来的。参数调换、
 * 换算漏掉、整条路由删成 `return`——三种都没有类型错误，只会让作品上被改的是别的东西，
 * 或者什么都不发生。那条 `PUT /time-nodes/{id}/location` 里的 `orderedSiblingIds` 是
 * 唯一说得清「它到底落在第几个」的东西。
 *
 * 顺带钉住「一条都不许绕过 `session.*` 直接调 `writes.ts`」（规格 §6.7）：那串
 * `orderedSiblingIds` 是 `session.relocateTimeNode` 从本地那棵树算出来的，绕过去的话
 * 这一层根本拿不到它。
 */

type Wire = { url: string; method: string; body: string | null };

/**
 * 删一条时刻，服务端会回哪一份级联账。
 *
 * **不能回一份空的**：`deleteTimeNode` 拿它和自己数出来的那一份逐组对（`cascadeMismatch`），
 * 对不上就整笔回滚、屏幕上多一条和这几条测试无关的横条。所以这里照服务端的规则数一遍
 * ——夹具里每一条时刻都被计划节点或对应正文引用着，挑一条「没人引用的」来删是挑不出来的。
 */
function cascadeFor(rootId: string): Record<string, unknown> {
  const doomed = new Set<string>();
  const gather = (id: string) => {
    doomed.add(id);
    work.timeNodes.filter((node) => node.parentId === id).forEach((node) => gather(node.id));
  };
  gather(rootId);
  const hit = (at: string | null): boolean => at !== null && doomed.has(at);
  const touched = (card: {
    snapshots: Record<string, string>;
    existsFrom: string | null;
    existsUntil: string | null;
  }): boolean =>
    Object.keys(card.snapshots).some((at) => doomed.has(at)) ||
    hit(card.existsFrom) ||
    hit(card.existsUntil);
  return {
    revision: 1,
    deleted: [...doomed],
    cleared: {
      planNodes: work.nodes.filter((node) => hit(node.timePointId)).map((node) => node.id),
      textRefs: work.nodes.flatMap((node) =>
        node.textRefs.filter((ref) => hit(ref.timePointId)).map((ref) => ref.id),
      ),
      chapters: work.chapters.filter((one) => hit(one.timePointId)).map((one) => one.id),
      // 服务端把两张卡表并成一列，键是 `kind:id`。
      cards: [
        ...work.concepts.filter(touched).map((card) => `concept:${card.id}`),
        ...work.relations.filter(touched).map((card) => `relation:${card.id}`),
      ],
    },
  };
}

/**
 * 「变更清单」那一格要的四条（照 `margin-panel.test.tsx` 的形状），外加**每一条请求
 * 都记进 `wire`**——五条结构路由发出去的那几笔就在里头。
 */
function stubChangeList(items: ChangeItemView[]): Wire[] {
  const wire: Wire[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      wire.push({ url, method, body });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/agent/threads/")) return json({ rounds: [] });
      // 收窄登场区间那道门在 PATCH 之前先问一次（`ExistenceHost`）。回 0 = 没有
      // 版本会落到区间外 = 不弹框直接写，这几条测试问的还是「哪条路由发出去了」。
      // 那道门自己的行为（弹框、取消、算不出来）在 `card-existence-gate.test.tsx`。
      if (url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      if (url.includes("/history")) {
        return json({
          id: "h1",
          createdAt: "2026-09-06T00:00:00Z",
          label: "应用变更前",
          packageTitle: "某本书",
          source: "before-apply",
        });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(entry.id));
        if (target !== undefined) target.status = JSON.parse(body ?? "{}")["status"];
        return json(target);
      }
      if (url.includes("/items")) return json(items);
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId") ?? "";
        return json([
          {
            id: "s1",
            threadId: asked,
            roundId: "r1",
            createdAt: "2026-09-06T00:00:00Z",
            status: "pending",
          },
        ]);
      }
      if (method === "DELETE") {
        const which = url.split("/time-nodes/")[1] ?? "";
        return json(cascadeFor(which));
      }
      return json({ revision: 1 });
    }),
  );
  return wire;
}

/**
 * 章那一行。认的是章名**那一个节点**：松筛整行的可访问名会连纲目预览（一段纲目里
 * 可以出现别的章的名字）和右边那颗「去故事计划改…的章纲」的箭头一起捞到。
 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

/**
 * 挂起来，站到第三章。「变更清单」那一段一进来就是摊开的。
 *
 * 原来这里最后还点一下「变更清单」把那一格切出来。侧边栏改成折叠段落之后段落默认
 * 全摊开，那一下变成**收起**，会把要看的清单卸掉。
 */
function openChangeList(items: ChangeItemView[]): Wire[] {
  const wire = stubChangeList(items);
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  goToChapter("青绫纸");
  return wire;
}

/** 挂起来、点「应用」、让写入链跑起来。回的是这一路上真的发出去的每一条请求。 */
async function adoptOne(item: ChangeItemView): Promise<Wire[]> {
  const wire = openChangeList([item]);
  fireEvent.click(await screen.findByRole("button", { name: "应用" }));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  return wire;
}

/** 一条结构族提议。五条路由各自只改它承重的那几个键。 */
function structuralItem(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "time.point.rename",
    target: {},
    payload: {},
    rationale: "第三章末尾这一处该动一下。",
    base: { exists: true },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 那一条请求的 body，解析好。发都没发出去就抛——「没发」和「发了但不对」要分得开。 */
async function sentBody(
  wire: Wire[],
  method: string,
  path: string,
): Promise<Record<string, unknown>> {
  await waitFor(() =>
    expect(
      wire.some((one) => one.method === method && one.url.includes(path)),
      `${method} ${path} 没有发出去`,
    ).toBe(true),
  );
  const hit = wire.find((one) => one.method === method && one.url.includes(path));
  if (hit === undefined || hit.body === null) throw new Error(`${method} ${path} 没有 body`);
  return JSON.parse(hit.body) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("采纳 · 结构族五条路由各自落到哪条 session.* 上", () => {
  it("hands a rename to session.updateTimeNode —— PATCH 那一条只带标题", async () => {
    // `t1` 现在叫「入司夜」，`base` 照着它给，所以这一条是 `ready` 而不是「已经变过」。
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "初雪那夜" },
        base: { exists: true, id: "t1", title: "入司夜" },
      }),
    );

    const sent = await sentBody(wire, "PATCH", "/time-nodes/t1");
    // 只有提议提到的那个字段。多带一个 `description: ""` 就是拿一条只改标题的提议
    // 把作者写的描述清掉。
    expect(sent).toEqual({ title: "初雪那夜" });
    // 改名不许走成移动：那条路是 `PUT /time-nodes/{id}/location`，两条端点分开正是
    // 为了「换了爹但没给兄弟顺序」落不了库。
    expect(wire.some((one) => one.url.includes("/location"))).toBe(false);
  });

  it("hands a move to session.relocateTimeNode —— 新的兄弟顺序说出它落在第几个", async () => {
    // `t3` 现在在 `sf3` 的最前（`after_id` 是 `null`）。提议把它挪到 `sf2` 底下、
    // 排在 `t2` 后面：`sf2` 原本是 [t1, t2, sf3]，`t2` 之后是 2 号槽。
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.move",
        target: { id: "t3" },
        payload: { parent_id: "sf2", after_id: "t2" },
        base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
      }),
    );

    const sent = await sentBody(wire, "PUT", "/time-nodes/t3/location");
    expect(sent["parentId"]).toBe("sf2");
    // 这一行就是判据：把 `positionAfter` 算出来的槽号和 `apply.parentId` 调个个儿、
    // 或者把换算整个漏掉，`t3` 就不会出现在 `t2` 和 `sf3` 之间。
    expect(sent["orderedSiblingIds"]).toEqual(["t1", "t2", "t3", "sf3"]);
  });

  it("hands a removal to session.deleteTimeNode —— DELETE 到那一条自己身上", async () => {
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.remove",
        target: { id: "t4" },
        payload: {},
        base: { exists: true, id: "t4", title: "南市火后" },
      }),
    );

    await waitFor(() =>
      expect(
        wire.some((one) => one.method === "DELETE" && one.url.includes("/time-nodes/t4")),
        "DELETE /time-nodes/t4 没有发出去",
      ).toBe(true),
    );
    // 删一条时刻不是「把它的标题清空」：那会在树上留下一条没有名字的时刻。
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/time-nodes/t4"))).toBe(
      false,
    );
    // 级联那一份账对上了，所以没有回滚横条——这一条真的落下去了。
    expect(screen.queryByText(/服务端清空的是|服务端是/)).toBeNull();
  });

  it("hands a card's 在场区间 to session.setCardExistence —— PATCH 到 existence 那条路上", async () => {
    // `k1` 现在两头都不设限，提议只收「起于」那一头。**只该出现给了的那一个键**：
    // 另一头一起发出去，就是拿一条只说了半句的提议把「一直在」也改掉。
    const wire = await adoptOne(
      structuralItem({
        kind: "card.existence",
        target: { kind: "concept", id: "k1" },
        payload: { exists_from: "t3" },
        base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
      }),
    );

    const sent = await sentBody(wire, "PATCH", "/cards/concept/k1/existence");
    expect(sent).toEqual({ existsFrom: "t3" });
    // 在场区间不是描述：走错端点的话作者那段正文会被这一条盖掉。
    expect(wire.some((one) => one.url.includes("/cards/concept/k1/text"))).toBe(false);
  });

  it("hands an add to session.insertTimeNode, 然后把标题写到它给回的那个 id 上", async () => {
    // `sf4` 是空文件夹，`after_id` 为 `null` 就是排在这一层最前 —— 0 号槽。
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.add",
        target: { parent_id: "sf4", after_id: null },
        payload: { title: "卷二第一刻", description: "卷二从这里起头。" },
        base: { exists: true, siblings: [] },
      }),
    );

    const created = await sentBody(wire, "POST", "/time-nodes");
    expect(created["parentId"]).toBe("sf4");
    expect(created["position"]).toBe(0);
    expect(created["kind"]).toBe("point");
    const newId = created["id"];
    expect(typeof newId).toBe("string");

    // 新建那一笔发出去的标题是 `session.insertTimeNode` 自己的默认名。提议的标题靠
    // **紧跟着的那一笔 PATCH** 落到同一个 id 上；少了它，作品里会多出一条叫「新时间点」
    // 的空时刻，而屏幕上这一条已经记成采纳了。
    const patched = await sentBody(wire, "PATCH", `/time-nodes/${String(newId)}`);
    expect(patched).toEqual({ title: "卷二第一刻", description: "卷二从这里起头。" });
  });
});

describe("采纳 · 落点已经不在了的那一支", () => {
  /**
   * `ChangeListTab` 那个 `useMemo` 里 `timePoint` 的同一份查法：不按 kind 挑（文件夹
   * 也是一条时刻），`afterId` 由 `model.ts` 的 `afterIdOf` 换算。
   *
   * 这里重写一遍是为了拿一个纯的 `WorkText` 去问判定层；**接线本身有没有接对不靠它
   * 说话**，那是上面五条从 `VariantA` 进来的测试的事。
   */
  function timePointNow(id: string): TimePointNow | undefined {
    const node = work.timeNodes.find((item) => item.id === id);
    if (node === undefined) return undefined;
    return {
      id: node.id,
      title: node.title,
      description: node.description,
      parentId: node.parentId,
      afterId: afterIdOf(work.timeNodes, node.id),
    };
  }

  const workText: WorkText = {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: timePointNow,
    cardExistence: () => undefined,
  };

  function addAt(parentId: string | null, afterId: string | null): ChangeItemView {
    return structuralItem({
      kind: "time.point.add",
      target: { parent_id: parentId, after_id: afterId },
      payload: { title: "新的一刻" },
      base: { exists: true, siblings: [] },
    });
  }

  /** 落点的九种样子：三种落得下，六种落不下。 */
  const LANDINGS: [string | null, string | null][] = [
    [null, null],
    ["sf4", null],
    ["sf2", "t2"],
    [null, "t404"],
    ["sf404", null],
    ["sf404", "t1"],
    ["sf2", "t404"],
    ["sf2", "t3"],
    ["sf3", "t1"],
  ];

  it("判定说 ready，这一层就一定算得出槽号", () => {
    // **这条不变量就是那个静默失败被堵上的地方。** 落点不在了要怎么办，两条路里选的是
    // 「这一条压根就不该是 `ready`」（见 `VariantAWrite` 的 `slotFor` 那段注释），
    // 而那条路成不成立全压在这一条上：判定那一层的 `landingExists` 和采纳那一层的
    // `positionAfter` 问的必须是同一个谓词。一旦不是，采纳按钮就会在一个算不出槽号的
    // 落点上亮起来——作者点下去，屏幕上一个字都不变。
    //
    // 把 `landingExists` 那道门从 `assessTimePointAdd` 里删掉，这一条就红。
    const placeable: string[] = [];
    for (const [parentId, afterId] of LANDINGS) {
      const verdict = assess(addAt(parentId, afterId), workText);
      const slot = positionAfter(work.timeNodes, parentId, afterId);
      const where = `上级 ${parentId ?? "顶层"}、排在 ${afterId ?? "最前"} 后面`;
      if (verdict.outcome === "ready") {
        expect(slot, `${where}：判成 ready 却算不出槽号`).not.toBeNull();
        placeable.push(where);
      } else {
        expect(verdict.outcome, `${where}：落点不在，只该判「目标已经找不到」`).toBe("missing");
      }
    }
    // 防这一条退化成永远成立：两边都得真的有人。九种全判成 missing 时它也会绿。
    expect(placeable).toHaveLength(3);
    expect(LANDINGS.length - placeable.length).toBe(6);
  });

  it("says 目标已经找不到 and lights no 应用 button when 它要排在后面的那一刻已经不在", async () => {
    // 「让 `after_id` 指一个已经不在的时刻，点采纳」的那一支。作者该看见的是一句话，
    // 不是一个按下去什么都不发生的按钮。
    const wire = openChangeList([addAt(null, "t404")]);

    expect(await screen.findByText("目标已经找不到")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "仍然应用" })).toBeNull();
    // 「放弃」还在——这一条仍然是作者处理得掉的，只是不能照原样落下去。
    expect(screen.getByRole("button", { name: "放弃" })).toBeInTheDocument();

    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.method === "POST" && one.url.includes("/time-nodes"))).toBe(
      false,
    );
  });

  it("says the same for a move whose 落点 时刻 sits in another layer", async () => {
    // `t1` 在 `sf2` 底下，不在 `sf3` 底下。「排在 `t1` 后面」根本不是 `sf3` 这一层的
    // 一个位置——`positionAfter` 也正是在这一种上回 `null`。
    const wire = openChangeList([
      structuralItem({
        kind: "time.point.move",
        target: { id: "t5" },
        payload: { parent_id: "sf3", after_id: "t1" },
        base: { exists: true, id: "t5", parent_id: "sf3", after_id: "t4" },
      }),
    ]);

    expect(await screen.findByText("目标已经找不到")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.url.includes("/location"))).toBe(false);
  });
});
