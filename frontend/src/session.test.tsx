import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyWork, work } from "./fixture";
import { SessionProvider, useSession, type Session, type WriteRefusal } from "./session";
import type {
  PlanPane,
  SettingView,
  Surface,
  Tensed,
  TextRef,
  WorldPane,
  Work,
} from "./types";
import { VariantA } from "./variants/VariantA";
import { planSiblings, timeSiblings } from "./model";
import {
  beatStructureNow,
  chapterStructureNow,
  type BeatStructure,
  type ChapterStructure,
} from "./manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  SA_TEXT,
  SB_TEXT,
  splitBook,
} from "./structureSplit.testkit";
import { withoutBase } from "./test-fixtures/withoutBase";

function TimeNodeCount() {
  const session = useSession();
  return <div data-testid="time-nodes">{session.planWork.timeNodes.length}</div>;
}

function FirstBeatRange() {
  const session = useSession();
  const beat = session.beatsByChapter["c3"]?.[0];
  return (
    <div data-testid="first-beat-range">
      {beat?.range === null || beat?.range === undefined
        ? "none"
        : `${beat.range.start}-${beat.range.end}`}
    </div>
  );
}

function Title() {
  const session = useSession();
  return <div>作品：{session.planWork.title}</div>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SessionProvider · reading the work at startup", () => {
  it("shows the book once the service answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ...work, title: "磁盘上的那一版" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    expect(screen.getByText("正在打开作品…")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("作品：磁盘上的那一版")).toBeInTheDocument(),
    );
  });

  it("says what to do when nothing is listening, instead of going blank", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("无法连接本机服务")).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.queryByText(/^作品：/)).not.toBeInTheDocument();
  });

  it("names a package that is too new rather than half-reading it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "unsupported_schema",
            detail: "package schema version 99 is newer than supported version 1",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("这个包比本程序新")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(
        "package schema version 99 is newer than supported version 1",
      ),
    ).toBeInTheDocument();
  });

  it("reads the service even with ?fixture=stress in the address bar", async () => {
    // The runtime bypass is gone: scale comes from a seeded package now
    // (`python3 -m backend.seed <path> --stress`), not from a query string
    // that let the app render a work it had never read.
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ...work, title: "磁盘上的那一版" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    window.history.replaceState({}, "", "/?fixture=stress");
    try {
      render(
        <SessionProvider>
          <TimeNodeCount />
        </SessionProvider>,
      );
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByTestId("time-nodes").textContent).toBe(
          String(work.timeNodes.length),
        ),
      );
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("keeps stored beat ranges exactly as served", async () => {
    // The backend stores ranges already aligned to paragraphs, so the read
    // path must not align them again (parent design 1.3). A range that would
    // not survive a second pass proves the pass is gone.
    const chapters = work.chapters.map((chapter) =>
      chapter.id === "c3"
        ? {
            ...chapter,
            beats: chapter.beats.map((beat, index) =>
              index === 0 ? { ...beat, range: { start: 3, end: 9 } } : beat,
            ),
          }
        : chapter,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ...work, chapters }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(
      <SessionProvider>
        <FirstBeatRange />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("first-beat-range").textContent).toBe("3-9"),
    );
  });

  it("does not read anything when a work is handed in directly", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(
      <SessionProvider work={work}>
        <Title />
      </SessionProvider>,
    );
    expect(screen.getByText(`作品：${work.title}`)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 设定卡与关系卡：来自包，不再来自种子
// ---------------------------------------------------------------------------

/**
 * 卡片曾经绕开读取路径：`withDeferredCards()` 把种子里的那几张贴到刚读回来的
 * 作品上，因为当时后端还没有卡片表。表在了，函数删了，这一节盯着它别以别的
 * 形式回来——尤其是「包里没有卡就借种子的」这种看起来体贴的写法。
 *
 * 这一节只管**读**：服务给什么就读什么、包里没有就是没有、时态原样穿过边界。
 * 「改了之后刷新还在不在」是写入那件事，在下一节——它一度是「不在」（写入按
 * 住的那一波有意的中间状态），现在是「在」。
 */

/** 把这一份作品摆到 `GET /work` 后面，像本机服务真的在那儿一样。 */
function serve(served: Work) {
  const spy = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(served), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

/**
 * 走读取路径挂载一次——相当于打开一次页面，再挂一次就相当于刷新。
 *
 * 交出去的是取 session 的函数而不是 session 本身：每次渲染都是新的一个，拿住
 * 快照就只能读到写之前的世界。
 */
async function opened() {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  const view = render(
    <SessionProvider>
      <Capture />
    </SessionProvider>,
  );
  await waitFor(() => expect(seen.current).not.toBeNull());
  return {
    session: () => {
      if (seen.current === null) throw new Error("session missing");
      return seen.current;
    },
    view,
  };
}

/** 种子里那张同名卡长什么样，取一次给下面几条对照用。 */
const seedConcept = work.concepts[0];

describe("SessionProvider · 设定卡与关系卡来自包", () => {
  it("takes 设定卡与关系卡 from the package, like every other section", async () => {
    serve({
      ...work,
      concepts: [
        { ...seedConcept, id: "k1", title: "包里的设定", description: "包里那一份" },
      ],
      relations: [],
    });
    const { session } = await opened();

    expect(session().planWork.concepts.map((card) => card.id)).toEqual(["k1"]);
    expect(session().planWork.concepts[0].title).toBe("包里的设定");
    // 种子那几张一张都不该混进来。
    expect(session().planWork.concepts).toHaveLength(1);
    expect(session().planWork.relations).toEqual([]);
  });

  it("leaves 设定 empty when the package holds no cards, instead of borrowing the seed's", async () => {
    // 这条是删掉 `withDeferredCards()` 真正买到的东西：空包以前会显示别人的五
    // 张卡，而作者手上那个包里一张也没有。
    serve({ ...work, concepts: [], relations: [] });
    const { session } = await opened();

    expect(session().planWork.concepts).toEqual([]);
    expect(session().planWork.relations).toEqual([]);
    expect(session().conceptId).toBeNull();
    expect(session().relationId).toBeNull();
  });

  it("keeps each card's own tense instead of one already-projected answer", async () => {
    // 后端给的是原始时态数据：初始描述、各时刻的版本、登场退场。投影是前端
    // `project()` 的事——取数时就投影掉的话，把版本轴拨到别的时刻就没东西可用了。
    serve({
      ...work,
      concepts: [
        {
          ...seedConcept,
          id: "k1",
          description: "初始那一版",
          snapshots: { t1: "青绫抵司那一版", t3: "结案前夜那一版" },
          existsFrom: "t1",
          existsUntil: "t3",
        },
      ],
      relations: [],
    });
    const { session } = await opened();

    const card = session().planWork.concepts[0];
    expect(card.description).toBe("初始那一版");
    expect(card.snapshots).toEqual({
      t1: "青绫抵司那一版",
      t3: "结案前夜那一版",
    });
    expect(card.existsFrom).toBe("t1");
    expect(card.existsUntil).toBe("t3");
  });

});

// ---------------------------------------------------------------------------
// 改一段设定描述，刷新页面，改动还在
// ---------------------------------------------------------------------------

/**
 * **本任务 PRD 的主验收条。**
 *
 * 上一波这里钉的是相反那一句：读得到、刷新还在、改了不会存——那是写入按住时
 * 有意的中间状态。写入接上之后它必须反过来，所以那条测试没有留着并存，它被这
 * 一节取代了：两条同时在，其中一条一定是在描述一个已经不存在的世界。
 */

/** 一个会记事的假包：写入真的落到它身上，`GET /work` 回它当下的样子。 */
function packageServer(initial: Work) {
  let held: Work = JSON.parse(JSON.stringify(initial)) as Work;
  let revision = initial.revision;

  const applyText = (
    kind: string,
    id: string,
    body: { timePointId: string | null; text: string },
  ) => {
    const rewrite = <T extends Tensed>(card: T): T =>
      body.timePointId === null
        ? { ...card, description: body.text }
        : {
            ...card,
            snapshots: { ...card.snapshots, [body.timePointId]: body.text },
          };
    held =
      kind === "concept"
        ? {
            ...held,
            concepts: held.concepts.map((card) =>
              card.id === id ? rewrite(card) : card,
            ),
          }
        : {
            ...held,
            relations: held.relations.map((card) =>
              card.id === id ? rewrite(card) : card,
            ),
          };
  };

  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    if (method === "GET") return json(held);

    const text = /\/cards\/(concept|relation)\/([^/]+)\/text$/.exec(url);
    if (method === "PUT" && text !== null) {
      revision += 1;
      applyText(
        text[1],
        decodeURIComponent(text[2]),
        withoutBase(JSON.parse(String(init?.body))) as {
          timePointId: string | null;
          text: string;
        },
      );
      return json({ revision });
    }
    throw new Error(`假包没有预料到 ${method} ${url}`);
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

/** 把链上排着的写入推完。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

describe("SessionProvider · 改了设定描述，刷新之后还在", () => {
  const onePackage = (description: string): Work => ({
    ...work,
    concepts: [{ ...seedConcept, id: "k1", description }],
    relations: [],
  });

  it("puts an edited description into the package, so a refresh reads it back", async () => {
    const fetchSpy = packageServer(onePackage("包里那一份"));

    const first = await opened();
    expect(first.session().planWork.concepts[0].description).toBe("包里那一份");

    act(() => {
      first.session().writeCardText("concept", "k1", null, "改过的那一份");
    });
    // 失焦即提交——不指望防抖那个定时器替作者兜底。
    act(() => first.session().flushCardWrites());
    await settleWrites();

    // 刷新：卸载再挂载，读的是那个假包自己现在的样子。
    first.view.unmount();
    const second = await opened();

    expect(second.session().planWork.concepts[0].description).toBe("改过的那一份");
    // 确实是走出去了一次写，不是本地状态碰巧活了下来。
    const methods = fetchSpy.mock.calls.map(([, init]) => init?.method);
    expect(methods).toContain("PUT");
  });

  it("writes a moment's own version at that moment, not over 初始", async () => {
    const fetchSpy = packageServer(onePackage("初始那一版"));

    const first = await opened();
    act(() => {
      first.session().writeCardText("concept", "k1", "t3", "t3 那一版");
    });
    act(() => first.session().flushCardWrites());
    await settleWrites();

    first.view.unmount();
    const second = await opened();
    const card = second.session().planWork.concepts[0];

    expect(card.description).toBe("初始那一版");
    expect(card.snapshots.t3).toBe("t3 那一版");
    const put = fetchSpy.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(withoutBase(JSON.parse(String(put?.[1]?.body)))).toEqual({
      timePointId: "t3",
      text: "t3 那一版",
    });
  });

  it("coalesces a burst of typing into one request", async () => {
    // 一次敲键一个请求，作者写一句话就是几十次写入。
    const fetchSpy = packageServer(onePackage("原来那份"));
    const first = await opened();

    act(() => {
      for (const text of ["青", "青绫", "青绫纸"]) {
        first.session().writeCardText("concept", "k1", null, text);
      }
    });
    act(() => first.session().flushCardWrites());
    await settleWrites();

    const puts = fetchSpy.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(String(puts[0][1]?.body)).text).toBe("青绫纸");
  });

  it("puts the package's own version back when the write does not land", async () => {
    // 回滚只有槽会做，变更函数里一行回滚代码都没有——这条测的是那件事的结果。走的是采纳那一路（`"rollback"`，EXP-BATCH2 单 4 · M2）：作者自己打的
    // 设定描述存不上留在屏幕上（D-3），~~不传就回滚~~。
    packageServer(onePackage("包里那一份"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET").toUpperCase() === "GET") {
          return new Response(JSON.stringify(onePackage("包里那一份")), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new TypeError("Failed to fetch");
      }),
    );

    const held = await opened();
    act(() => {
      held.session().writeCardText("concept", "k1", null, "没存住的那份", "rollback");
    });
    expect(held.session().planWork.concepts[0].description).toBe("没存住的那份");

    act(() => held.session().flushCardWrites());
    await settleWrites();

    expect(held.session().planWork.concepts[0].description).toBe("包里那一份");
    expect(held.session().writeError).toContain("无法连接本机服务");
  });
});

// ---------------------------------------------------------------------------
// 初始选中
// ---------------------------------------------------------------------------

/** Renders the work and hands the session back out to read or drive. */
function held(work: Work, initialSurface: Surface = "write", withPages = false) {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  const view = render(
    <SessionProvider work={work} initialSurface={initialSurface}>
      <Capture />
      {withPages ? <VariantA /> : null}
    </SessionProvider>,
  );
  if (seen.current === null) throw new Error("session missing");
  return { session: seen.current, view };
}

describe("SessionProvider · 初始选中", () => {
  it("opens on the first chapter of the work it read, not on a remembered id", () => {
    // 这里有个约定：初始选中是从加载到的作品推导出来的。以前它是一批 fixture
    // 年代写死的 id（"c3" "l1" "n3" …），也就是对一个还没读过的包的猜测；
    // 换一个包，每一个猜测都是错的。
    const { session } = held(work);
    expect(session.chapterId).toBe(work.chapters[0].id);
    expect(session.conceptId).toBe(work.concepts[0].id);
    expect(session.materialId).toBe(work.materials[0].id);
    expect(session.relationId).toBe(work.relations[0].id);
    expect(session.lineId).toBe(work.lines[0].id);
    // 第一条线的第一个根节点。
    expect(session.nodeId).toBe("n1");
  });
});

// ---------------------------------------------------------------------------
// 一个还没有卷章的包
// ---------------------------------------------------------------------------

describe("SessionProvider · 一个还没有卷章的包", () => {
  it("has nothing selected, rather than an id the package does not hold", () => {
    const { session } = held(emptyWork);
    expect(session.chapterId).toBeNull();
    // 线也一样。这一条以前是 `""`——一个后端 `_validate_id` 直接拒的值，也就是
    // 「没有选中」和「没有 id 可写」共用同一个拼法，`POST /plan-nodes` 拿它换回
    // 一个 404。
    expect(session.lineId).toBeNull();
    expect(session.nodeId).toBeNull();
    expect(session.conceptId).toBeNull();
    expect(session.materialId).toBeNull();
    expect(session.relationId).toBeNull();
    // 没有光标就没有此刻，答案是初始。
    expect(session.nowTimeId).toBeNull();
  });

  it("says the work has no chapters yet instead of going blank", () => {
    expect(() =>
      render(
        <SessionProvider work={emptyWork} initialSurface="write">
          <VariantA />
        </SessionProvider>,
      ),
    ).not.toThrow();
    expect(screen.getByText("这个作品还没有任何卷章")).toBeInTheDocument();
    // 这一句在 AC7 里从一句话扩写成了开工引导的开头，所以按子串匹配。这条测试管
    // 的是「空包不白屏」，引导里有几件事是 `VariantAWrite.test.tsx` 的判据。
    expect(screen.getByText(/还没有卷章。/)).toBeInTheDocument();
  });

  it("renders every pane of every page", () => {
    // 「没有选中」要在每一页都渲染得出来，而不是一个需要处处防御的意外。这条
    // 将来还会被打破——留一条测试比留一个结论有用。
    for (const surface of ["write", "plan", "world"] as Surface[]) {
      const { session, view } = held(emptyWork, surface, true);
      const drive = (change: () => void) =>
        expect(() => act(change)).not.toThrow();

      for (const pane of ["tree", "chronology", "timeline"] as PlanPane[]) {
        drive(() => session.setPlanPane(pane));
      }
      for (const pane of ["setting", "material"] as WorldPane[]) {
        for (const setting of ["concept", "relation", "now"] as SettingView[]) {
          drive(() => {
            session.setWorldPane(pane);
            session.setSettingView(setting);
          });
        }
      }
      view.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 卡片的写入真的发出去了
// ---------------------------------------------------------------------------

/**
 * 变更函数照旧先改本地状态，再把「怎么发、成功后已确认状态变成什么」交给那条
 * 共用的写入链。这一节盯的是**交出去的那一半**：发的是哪个端点、身上带了什么、
 * 顺序对不对。
 *
 * 链本身的机制（排队、epoch、防抖、回滚、状态、措辞）在
 * `api/writeQueue.test.ts`，不在这里重来一遍——那是一份实现，也该只有一处测。
 */

/** 记下每一次请求，并按需决定服务端怎么答。 */
function recorder(answer?: (url: string, method: string) => unknown) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    return new Response(JSON.stringify(answer?.(url, method) ?? { revision: 1 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

type Sent = { url: string; method: string; body: unknown };

const traffic = (spy: ReturnType<typeof recorder>): Sent[] =>
  spy.mock.calls.map(([input, init]) => ({
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
  }));

/** 和 `held` 一样，但交出去的是取 session 的函数——写入之后要读新的那个。 */
function liveHeld(source: Work) {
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

describe("SessionProvider · 卡片的写入真的发出去了", () => {
  it("creates a concept under the id the front end minted, in the same tick", async () => {
    // 前端发号（决策台账：ULID），所以 `insertConcept` 同步就能返回 id——
    // 界面拿它去选中那张新卡，不等服务端。
    const spy = recorder();
    const session = liveHeld(work);
    let id = "";
    act(() => {
      id = session().insertConcept();
    });
    expect(id).not.toBe("");
    await settleWrites();

    const post = traffic(spy).find((call) => call.method === "POST");
    expect(post?.url).toBe("/api/concepts");
    expect(post?.body).toEqual({
      id,
      title: "新设定",
      // 未分类（作者 10-06：分类可以空着）。~~`type: "概念"`~~：那个缺省会被后端当成一个分类自动加进清单。
      type: "",
      description: "",
    });
  });

  it("patches only the fields the author changed", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    act(() => session().updateConcept("k1", { title: "沈砚（改）" }));
    await settleWrites();

    const patch = traffic(spy).find((call) => call.method === "PATCH");
    expect(patch?.url).toBe("/api/concepts/k1");
    expect(patch?.body).toEqual({ title: "沈砚（改）" });
  });

  it("creates a relation with both ends", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    let id = "";
    act(() => {
      id = session().insertRelation("k2", "k3");
    });
    await settleWrites();

    const post = traffic(spy).find((call) => call.url === "/api/relations");
    expect(post?.body).toMatchObject({ id, aId: "k2", bId: "k3" });
  });

  it("drops one moment's version at its own route", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    act(() => session().clearCardVersion("concept", "k1", "t3"));
    await settleWrites();

    expect(traffic(spy)).toContainEqual({
      url: "/api/cards/concept/k1/snapshots/t3",
      method: "DELETE",
      body: undefined,
    });
  });

  it("sends one existence end as one key", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    act(() => session().setCardExistence("relation", "rel1", { existsUntil: "t5" }));
    await settleWrites();

    const patch = traffic(spy).find((call) =>
      call.url.endsWith("/existence"),
    );
    expect(patch?.url).toBe("/api/cards/relation/rel1/existence");
    expect(patch?.body).toEqual({ existsUntil: "t5" });
  });

  it("sends the pending text before the delete, not after it", async () => {
    // 先删后写那一笔回来是 404——顺序不对，不是内容不对。这条测的是
    // `deleteConcept` 开头那次 flush。
    const spy = recorder((url, method) =>
      method === "DELETE" ? { revision: 2, deleted: ["k1", "rel1", "rel2"] } : { revision: 1 },
    );
    const session = liveHeld(work);
    act(() => session().writeCardText("concept", "k1", null, "还没发出去的那句"));
    act(() => session().deleteConcept("k1"));
    await settleWrites();

    const methods = traffic(spy).map((call) => call.method);
    expect(methods.indexOf("PUT")).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf("PUT")).toBeLessThan(methods.indexOf("DELETE"));
  });

  it("takes the relations with the concept, and reconciles against the server's list", async () => {
    const spy = recorder((url, method) =>
      method === "DELETE" ? { revision: 2, deleted: ["k1", "rel1", "rel2"] } : { revision: 1 },
    );
    const session = liveHeld(work);
    act(() => session().deleteConcept("k1"));
    await settleWrites();

    expect(traffic(spy).some((call) => call.url === "/api/concepts/k1")).toBe(true);
    // 两边算的是同一批，卡片就该留在删掉的状态。
    expect(session().planWork.concepts.some((card) => card.id === "k1")).toBe(false);
    expect(session().planWork.relations).toHaveLength(0);
    expect(session().writeError).toBeNull();
  });

  it("refuses to accept a cascade the two ends disagree about", async () => {
    // 服务端说它只删了概念，前端连着两条关系一起清了。两边对「谁该跟着走」的
    // 理解已经分家——悄悄吞掉就等于让磁盘和屏幕从此各说各话。
    recorder((url, method) =>
      method === "DELETE" ? { revision: 2, deleted: ["k1"] } : { revision: 1 },
    );
    const session = liveHeld(work);
    act(() => session().deleteConcept("k1"));
    await settleWrites();

    // 先问「有没有报」再问「报的是什么」：只写后一句的话，一个 null 会让断言
    // 红在 chai 的参数类型上，而不是红在「它没报」这件事上。
    expect(session().writeError).not.toBeNull();
    expect(session().writeError).toContain("服务端删掉的是 k1");
    // 回滚把它们放回来了。
    expect(session().planWork.concepts.some((card) => card.id === "k1")).toBe(true);
    expect(session().planWork.relations).toHaveLength(work.relations.length);
  });
});

// ---------------------------------------------------------------------------
// 纲目的写入
// ---------------------------------------------------------------------------

/**
 * 卷纲 / 章纲交出去的那一半。
 *
 * 这一节钉的不只是「发到哪个端点」，还有一条**不许发生的事**：写一段章纲不许把
 * 本地 `chapter.version` 加一。`version` 是正文的版本，后端的 `save_outline`
 * 故意不碰那一列；本地自己推一格，包里和屏幕上从此各说各话，而且没有任何一处会
 * 报错——下一次正文写入拿着一个凭空多出来的版本号出门。
 */
describe("SessionProvider · 纲目的写入", () => {
  const chapterOf = (session: () => Session, id: string) => {
    const found = session().planWork.chapters.find((item) => item.id === id);
    if (found === undefined) throw new Error(`包里没有 ${id} 这一章`);
    return found;
  };

  it("puts 章纲 at its own route and does not bump the chapter's version", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    const before = chapterOf(session, "c1").version;

    act(() => session().setOutlineText("chapter", "c1", "改过的章纲"));
    // 合并器要么等 300 毫秒静止、要么等失焦。这里用失焦那一半，测的才是一次
    // 确定发生过的写入，不是一个定时器。
    act(() => session().flushOutlineWrites());
    await settleWrites();

    const put = traffic(spy).find((call) => call.url.endsWith("/outline"));
    expect(put?.method).toBe("PUT");
    expect(put?.url).toBe("/api/chapters/c1/outline");
    expect(put?.body).toEqual({ text: "改过的章纲" });

    // 字进了本地，版本号一格没动。
    expect(chapterOf(session, "c1").outline).toBe("改过的章纲");
    expect(chapterOf(session, "c1").version).toBe(before);
    // 也没有借正文那一槽的路把纲目捎出去。
    expect(traffic(spy).some((call) => call.url === "/api/chapters/c1/text")).toBe(
      false,
    );
  });

  it("puts 卷纲 at the volume's own route", async () => {
    const spy = recorder();
    const session = liveHeld(work);

    act(() => session().setOutlineText("volume", "v2", "卷二要收在南衙认账。"));
    act(() => session().flushOutlineWrites());
    await settleWrites();

    const put = traffic(spy).find((call) => call.url.endsWith("/outline"));
    expect(put?.method).toBe("PUT");
    expect(put?.url).toBe("/api/volumes/v2/outline");
    expect(put?.body).toEqual({ text: "卷二要收在南衙认账。" });
    expect(
      session().planWork.volumes.find((item) => item.id === "v2")?.outline,
    ).toBe("卷二要收在南衙认账。");
  });

  it("merges consecutive edits on one outline into a single PUT", async () => {
    // 打字是连续的，一次落库不该是一个字一趟。同一段上的连续编辑合成一次。
    const spy = recorder();
    const session = liveHeld(work);

    act(() => session().setOutlineText("chapter", "c1", "第一版"));
    act(() => session().setOutlineText("chapter", "c1", "第二版"));
    act(() => session().flushOutlineWrites());
    await settleWrites();

    const puts = traffic(spy).filter((call) => call.url.endsWith("/outline"));
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ text: "第二版" });
  });
});

// ---------------------------------------------------------------------------
// 改一章的名字
// ---------------------------------------------------------------------------

/**
 * 作者 2026-09-09 实测：「并且标题部分可以点击修改。」
 *
 * 界面那一半（点 h1 变成输入框、Enter 落定、Esc 收回）在 `VariantAWrite.test.tsx`；
 * 这一节问的是交出去的那一半：**发到哪条路由、带什么、本地跟着改了什么没改什么**。
 *
 * 三件事各自对应下面一条：
 *
 *  1. 路由是章自己那一条，body 里只有 `title`；改完侧栏和抬头读的那份 `planWork`
 *     当场就是新名字（两处读的都是它，见 `chapterHeading`）。
 *  2. **不许推 `chapter.version`。** 理由和章纲那一条一模一样：后端 `update_chapter`
 *     只 `UPDATE chapter SET title = ?` 加一次 `_bump_revision`，从不碰 `version`
 *     那一列（对照 `save_chapter_text` 的 `SET text = ?, version = version + 1`）。
 *     本地自己推一格，包里和屏幕上从此各说各话，而且没有一处会报错——下一次正文
 *     写入拿着一个凭空多出来的版本号出门。
 *  3. 空标题**前端先挡一次**：一个请求都不发，名字也不动。后端 `update_chapter`
 *     里有同一道（`title.strip() == ""` → `PackageError`），两道都要——服务端那道
 *     是底线，前端这道是不让作者眼睁睁看着标题变成空白再被弹回来。
 */
describe("SessionProvider · 改一章的名字", () => {
  const chapterOf = (session: () => Session, id: string) => {
    const found = session().planWork.chapters.find((item) => item.id === id);
    if (found === undefined) throw new Error(`包里没有 ${id} 这一章`);
    return found;
  };
  const patches = (spy: ReturnType<typeof recorder>) =>
    traffic(spy).filter((call) => call.method === "PATCH");

  it("patches the chapter at its own route and does not bump its version", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    const before = chapterOf(session, "c1").version;

    act(() => session().renameChapter("c1", "入司那一天"));

    // 屏幕上当场就是新名字——侧栏那一行和正文抬头读的是同一份 `planWork`。
    expect(chapterOf(session, "c1").title).toBe("入司那一天");
    await waitFor(() => expect(patches(spy)).toHaveLength(1));
    expect(patches(spy)[0].url).toBe("/api/chapters/c1");
    expect(patches(spy)[0].body).toEqual({ title: "入司那一天" });
    // 名字是名字，版本是正文的版本。
    expect(chapterOf(session, "c1").version).toBe(before);
  });

  it("空标题一个请求都不发，名字也不动", async () => {
    const spy = recorder();
    const session = liveHeld(work);
    const before = chapterOf(session, "c1").title;

    // 全是空白和整个空串是同一件事：`trim` 之后什么都不剩。
    act(() => session().renameChapter("c1", "   "));
    act(() => session().renameChapter("c1", ""));
    // 第二种来法：敲的是「第三章」，`normalizeChapterTitle` 剥完什么都不剩。
    //
    // **这一种后端不报错。** 它 `strip()` 之后非空，过得了 `manuscript.py:331-332`
    // 那一关，落在下面那一支（`:333-335`）：不写库、不推 revision、回 200，有
    // `test_patch_chapter_title_keeps_original_when_normalization_is_blank` 钉着。
    // 所以前端 `renameChapter` 里那一道是这一路上**唯一**的一道——它没了，本地 state
    // 先被乐观改成空名、`PATCH` 拿回一个 200、屏幕上这一章的名字就空着，而库里还是
    // 旧名，没有任何一处会说这件事。
    //
    // `8cee6a8` 之后剥号规则从「只认章」加宽到「章回节话篇部集」七种，「空」的第二
    // 种来法的入口跟着从一种写法变成七种，走的还是上面说的同一支。唯一的那一道就在
    // 这里，所以七种一种都不能漏——漏掉哪一种，哪一种就会在屏幕上变成空名。
    for (const bare of [
      "第三章",
      "第三回",
      "第三节",
      "第三话",
      "第三篇",
      "第三部",
      "第三集",
    ]) {
      act(() => session().renameChapter("c1", bare));
      // 逐个断言，不是只看最后一个：红的时候要看得出是哪一种漏了。
      expect(chapterOf(session, "c1").title).toBe(before);
    }
    await settleWrites();
    await waitFor(() => expect(patches(spy)).toEqual([]));

    expect(chapterOf(session, "c1").title).toBe(before);
  });

  it("「第三节课」不是光杆号：照常改名，照常发一次 PATCH", async () => {
    // 上面那一条只证明「该挡的挡住了」。光有那一半，把 `CHAPTER_NUMBER_PREFIX` 整个
    // 换成「凡是第开头一律剥空」也是全绿的——作者敲什么章名都会被静默吃掉，而没有
    // 一条测试会红。所以这里补反向的一半：单位后面**紧跟着字**的（「第三节课」
    // 「第一部分」「第三章程」）是完整的章名，不是号。
    //
    // 挡着这一支的是正则末尾那道**词内边界**（否定预查）。把那道预查删掉，这一条会
    // 红在名字上（剥成空 → 走了上面那一支 → 名字不动、一个 `PATCH` 都没有）。
    //
    // 这一条要单独一个 `it`：上面那条断言 `patches(spy)` 恒等于 `[]`，这条恰恰要发
    // 得出一次 `PATCH`，塞在一起两条会互相打架。
    const spy = recorder();
    const session = liveHeld(work);

    act(() => session().renameChapter("c1", "第三节课"));

    expect(chapterOf(session, "c1").title).toBe("第三节课");
    await waitFor(() => expect(patches(spy)).toHaveLength(1));
    expect(patches(spy)[0].url).toBe("/api/chapters/c1");
    expect(patches(spy)[0].body).toEqual({ title: "第三节课" });
  });

  it("改名走合并器：一串按键是一次 PATCH，最后那个名字赢", async () => {
    // 同 `renameBeat`（`manuscript.test.tsx`）：一个字一次 PATCH 是三十次写入。
    const spy = recorder();
    const session = liveHeld(work);

    for (const title of ["入", "入司", "入司那一天"]) {
      act(() => session().renameChapter("c1", title));
    }

    await waitFor(() => expect(patches(spy)).toHaveLength(1));
    expect(patches(spy)[0].body).toEqual({ title: "入司那一天" });
  });
});

/**
 * 撤回（BU-F 第 3 步）：三类删除可要墓碑、删除三类的复原接到写入链上并放回作品。
 */
describe("SessionProvider · 撤回：墓碑与复原", () => {
  /** 按请求给回包：`status` 不是 200 的就是失败。 */
  function stub(answer: (url: string, method: string) => { status: number; body: unknown }) {
    const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const { status, body } = answer(url, method);
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  it("删关系要墓碑：URL 带 ?tombstone=1，对账过了之后 onTombstone 拿到墓碑 id；不要就一样都没有", async () => {
    const relationId = work.relations[0].id;
    const spy = stub((url, method) =>
      method === "DELETE"
        ? { status: 200, body: { revision: 2, deleted: [relationId], tombstoneId: "stone-r" } }
        : { status: 200, body: { revision: 2 } },
    );
    const session = liveHeld(work);
    const got: (string | null)[] = [];
    act(() => session().deleteRelation(relationId, { tombstone: true, onTombstone: (id) => got.push(id) }));
    await waitFor(() => expect(got).toEqual(["stone-r"]));
    expect(traffic(spy).find((call) => call.method === "DELETE")?.url).toBe(
      `/api/relations/${relationId}?tombstone=1`,
    );
  });

  it("删关系不要墓碑：URL 没有 ?tombstone；给了回调也不叫——回包里就算有 tombstoneId 也不交出去", async () => {
    const relationId = work.relations[0].id;
    const spy = stub(() => ({
      status: 200,
      body: { revision: 2, deleted: [relationId], tombstoneId: "不该交出去" },
    }));
    const session = liveHeld(work);
    const got: (string | null)[] = [];
    act(() => session().deleteRelation(relationId, { onTombstone: (id) => got.push(id) }));
    await waitFor(() => expect(traffic(spy).some((call) => call.method === "DELETE")).toBe(true));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(traffic(spy).find((call) => call.method === "DELETE")?.url).toBe(`/api/relations/${relationId}`);
    expect(got).toEqual([]);
  });

  const lineId = work.lines[0].id;
  const chapterId = work.chapters[0].id;
  const conceptId = work.concepts[0].id;
  const restored = {
    timeNodes: [{ id: "tz", parentId: null, position: 1, kind: "point", title: "复原的时刻", description: "" }],
    planNodes: [
      { id: "nz", lineId, parentId: null, position: 0, title: "复原的节点", body: "", textRefs: [], timePointId: "tz" },
    ],
    // 删概念卡那一组（E 单）：这一条复原的不是概念卡，空着（回包里这一组总在）。
    concepts: [],
    relations: [],
    snapshots: [{ cardId: conceptId, cardKind: "concept", timePointId: "tz", text: "复原的版本" }],
    timeLinks: [{ kind: "chapter", id: chapterId, timePointId: "tz" }],
    existence: [{ cardKind: "concept", id: conceptId, fields: { existsUntil: "tz" } }],
    chapters: [],
    beats: [],
    textRefs: [],
  };

  /** ~~九~~十组都空着的复原回包（E 单补了 `concepts`）；删章 / 删节拍那几条只填自己那几组。 */
  const nothingRestored = {
    timeNodes: [],
    planNodes: [],
    concepts: [],
    relations: [],
    chapters: [],
    beats: [],
    textRefs: [],
    snapshots: [],
    timeLinks: [],
    existence: [],
  };

  it("删章 · 撤回：整章连节拍、引用原样放回；引用位置逐行等于删前", async () => {
    /*
     * 5174 上：采纳一条「删掉青绫纸」再点「撤回」，侧栏里「青绫纸」回到卷一第 3 个，三个节拍原样在，计划页那几处
     * 「对应正文」回到原来那一处——「第 N 处」一个都没变。
     *
     * 一来一回走真的会话：先 `deleteChapter` 带墓碑删掉（本地压实、对账），再 `restoreRemoved` 放回，最后拿**删前**
     * 那一份逐格比。`n8` 上五处引用的号故意不连续（[0,1,2,4,5]：作者早先删过号 3 那一处，删一处不重编）；青绫纸
     * 带走的是号 2 那一处，放回时要是整组重编，后面两处会变成 3、4——删前不是这样。
     */
    const source: Work = {
      ...work,
      nodes: work.nodes.map((node) =>
        node.id !== "n8"
          ? node
          : {
              ...node,
              textRefs: node.textRefs.map((ref) =>
                ref.position >= 3 ? { ...ref, position: ref.position + 1 } : ref,
              ),
            },
      ),
    };
    const doomed = source.chapters.find((chapter) => chapter.id === "c3");
    if (doomed === undefined) throw new Error("fixture broken: 没有 c3");
    const touches = (ref: TextRef) => ref.from.chapterId === "c3" || ref.to.chapterId === "c3";
    const taken = source.nodes.flatMap((node) =>
      node.textRefs.filter(touches).map((ref) => ({ nodeId: node.id, ...ref })),
    );
    // 夹具里确实有东西跟着走，否则「原样放回」什么都没证明。
    expect([doomed.beats.length, taken.length]).toEqual([3, 3]);

    const spy = stub((url, method) => {
      if (method === "DELETE") {
        const cleared = { textRefs: taken.map((ref) => ref.id), beats: doomed.beats.map((beat) => beat.id) };
        return { status: 200, body: { revision: 3, deleted: ["c3"], cleared, tombstoneId: "stone-c3" } };
      }
      if (url.endsWith("/delete-impact")) {
        return { status: 200, body: { textRefs: 3, planNodes: 3, beats: 3, threads: 0 } };
      }
      if (url.endsWith("/restore-removed")) {
        // 后端 `restore` 回的那一份：章是 `_load_chapters` 读回来的整行（含节拍），节拍另列一组带 `chapterId`，
        // 引用带 `nodeId`、号原样。
        const rows = {
          ...nothingRestored,
          chapters: [doomed],
          beats: doomed.beats.map((beat) => ({ chapterId: "c3", ...beat })),
          textRefs: taken,
        };
        return { status: 200, body: { revision: 4, restored: rows } };
      }
      return { status: 200, body: { revision: 3 } };
    });
    const session = liveHeld(source);
    const shape = () => {
      const plan = session().planWork;
      return {
        // 数组先后也在里面：全书先后与侧栏按 `work.chapters` 的数组先后画。
        chapters: plan.chapters.map((one) => ({
          id: one.id,
          volumeId: one.volumeId,
          position: one.position,
          title: one.title,
          text: one.text,
          outline: one.outline,
          timePointId: one.timePointId,
          beats: one.beats,
        })),
        refs: plan.nodes.map((node) => [node.id, node.textRefs]),
      };
    };
    const before = shape();

    const stones: (string | null)[] = [];
    let queued: boolean | WriteRefusal = false;
    await act(async () => {
      queued = await session().deleteChapter("c3", () => true, {
        tombstone: true,
        onTombstone: (id) => stones.push(id),
      });
    });
    expect(queued).toBe(true);
    await waitFor(() => expect(stones).toEqual(["stone-c3"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(traffic(spy).find((call) => call.method === "DELETE")?.url).toBe("/api/chapters/c3?tombstone=1");
    // 真的删掉过：不然下面那句「等于删前」什么都没证明。
    expect(shape()).not.toEqual(before);

    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(shape()).toEqual(before);
    expect(session().saveStatus).not.toBe("error");
  });

  it("删章 · 撤回：复原之后屏幕上的正文、章纲、时刻钉就是复原回包里那一份", async () => {
    /*
     * 5174 上：在「青绫纸」末尾补一句、写一段章纲，等顶栏「已保存」，采纳一条「删掉青绫纸」再点「撤回」——回来的那一章
     * 正文、章纲、钉的时刻是包里那一份，不是删之前这个窗口手上压着的那一份。
     *
     * 回包故意和本地压着的那一份**三样都不一样**（同一个包在另一个窗口里、删之前又改过这一章）：两份一样的话，本地
     * 那层草稿 / 章纲覆盖盖不盖在回包上面，屏幕上看起来都对，这条测试就红不出来。
     */
    const doomed = work.chapters.find((chapter) => chapter.id === "c3");
    if (doomed === undefined) throw new Error("fixture broken: 没有 c3");
    const touches = (ref: TextRef) => ref.from.chapterId === "c3" || ref.to.chapterId === "c3";
    const taken = work.nodes.flatMap((node) => node.textRefs.filter(touches).map((ref) => ref.id));
    const sentText = `${doomed.text}\n\n作者删章之前补的一句。`;
    const sentOutline = "作者删章之前写的章纲。";
    const back = {
      ...doomed,
      text: "另一个窗口存进包里的正文。",
      outline: "另一个窗口存进包里的章纲。",
      timePointId: "t2",
      beats: [],
    };
    // 回包说了算的三样，删前本地手上都不是这个值——否则下面那句「等于回包」什么都没证明。
    expect([sentText, sentOutline, doomed.timePointId]).not.toContain(back.text);
    expect([sentOutline, doomed.outline]).not.toContain(back.outline);
    expect(doomed.timePointId).not.toBe(back.timePointId);

    const spy = stub((url, method) => {
      // 落地之后那一次「不相干的写失败」：给 c1 改名，服务端回 500，链整片回滚。
      if (method === "PATCH" && url === "/api/chapters/c1") {
        return { status: 500, body: { error: "http_500", detail: "boom" } };
      }
      if (method === "DELETE") {
        const cleared = { textRefs: taken, beats: doomed.beats.map((beat) => beat.id) };
        return { status: 200, body: { revision: 5, deleted: ["c3"], cleared, tombstoneId: "stone-c3" } };
      }
      if (url.endsWith("/delete-impact")) {
        return { status: 200, body: { textRefs: taken.length, planNodes: 1, beats: doomed.beats.length, threads: 0 } };
      }
      if (url.endsWith("/restore-removed")) {
        return { status: 200, body: { revision: 6, restored: { ...nothingRestored, chapters: [back] } } };
      }
      return { status: 200, body: { revision: 4 } };
    });
    const session = liveHeld(work);
    const screen = () => {
      const chapter = session().planWork.chapters.find((one) => one.id === "c3");
      return {
        text: session().drafts["c3"] ?? chapter?.text,
        outline: chapter?.outline,
        timePointId: chapter?.timePointId,
      };
    };

    // 删章之前那一笔正文、那一段章纲都**已经发出去**、落定了。
    act(() => session().setDraftText("c3", sentText));
    act(() => session().setOutlineText("chapter", "c3", sentOutline));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const sent = traffic(spy);
    // 正文那一笔连同整组范围（BEATUNDO，`beatRanges`）：这里只认正文那一格。
    expect((sent.find((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text")?.body as { text?: string } | undefined)?.text).toBe(sentText);
    expect(sent.some((call) => call.method === "PUT" && call.url === "/api/chapters/c3/outline")).toBe(true);
    expect(screen()).toEqual({ text: sentText, outline: sentOutline, timePointId: doomed.timePointId });

    await act(async () => {
      await session().deleteChapter("c3", () => true, { tombstone: true });
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(false);

    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(screen()).toEqual({ text: back.text, outline: back.outline, timePointId: back.timePointId });
    // 往返期间没人在这一章上打字：不记进「屏幕上留着作者那一份」。
    expect(session().heldDrafts).toEqual({});

    /*
     * 写入链里这一章的已存值也换成了回包那一份：之后一次不相干的写失败整片回滚，章纲、钉照已存值放回——放回的
     * 仍是回包那一份；正文那一槽拿屏幕和已存值对账，对得上，不会把这一章的正文再发一遍。
     */
    const sentBefore = traffic(spy).length;
    act(() => session().renameChapter("c1", "改个名字"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(screen()).toEqual({ text: back.text, outline: back.outline, timePointId: back.timePointId });
    expect(
      traffic(spy)
        .slice(sentBefore)
        .filter((call) => call.url.startsWith("/api/chapters/c3")),
    ).toEqual([]);
  });

  it("删章 · 撤回：往返期间在这一章上敲的字还在，不被复原落地清掉", async () => {
    /*
     * 5174 上**今天够不着**：删掉的那一章不在侧栏、没有正文可打。钉的是整章落地那一步（`landChapterRows`）的底线——
     * 请求发出去之后作者在这一章上又打的字不许静默丢。拆章 / 合章那几条路上这一章一直在，作者真能在往返期间打字，
     * 走的是同一个函数。
     *
     * 做法：复原请求发出去之后先压着回包不放，这时在这一章上打一句，再放回包。
     */
    const doomed = work.chapters.find((chapter) => chapter.id === "c3");
    if (doomed === undefined) throw new Error("fixture broken: 没有 c3");
    const withoutC3: Work = {
      ...work,
      chapters: work.chapters
        .filter((chapter) => chapter.id !== "c3")
        .map((chapter) =>
          chapter.volumeId === doomed.volumeId && chapter.position > doomed.position
            ? { ...chapter, position: chapter.position - 1 }
            : chapter,
        ),
      nodes: work.nodes.map((node) => ({
        ...node,
        textRefs: node.textRefs.filter((ref) => ref.from.chapterId !== "c3" && ref.to.chapterId !== "c3"),
      })),
    };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/restore-removed")
        ? (await gate, { revision: 6, restored: { ...nothingRestored, chapters: [{ ...doomed, beats: [] }] } })
        : { revision: 4 };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", spy);
    const session = liveHeld(withoutC3);

    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(traffic(spy).some((call) => call.url.endsWith("/restore-removed"))).toBe(true));
    const typed = "复原回包还没回来的时候打的一句。";
    act(() => session().setDraftText("c3", typed));
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(outcomes).toEqual(["restored"]));

    expect(session().drafts["c3"]).toBe(typed);
    expect(session().heldDrafts).toEqual({ c3: true });
    // 章本身照样落回来了：回包那一份在章表里，只是屏幕上盖着作者那一份。
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.text).toBe(doomed.text);
  });

  it("删章 · 采纳时作者在确认框上按取消：回 false，一个 DELETE 都不发，本地一格不动", async () => {
    const spy = stub((url) =>
      url.endsWith("/delete-impact")
        ? { status: 200, body: { textRefs: 3, planNodes: 3, beats: 3, threads: 0 } }
        : { status: 200, body: { revision: 3 } },
    );
    const session = liveHeld(work);
    const before = session().planWork.chapters;
    let queued: boolean | WriteRefusal = true;
    await act(async () => {
      queued = await session().deleteChapter("c3", () => false, { tombstone: true });
    });
    expect(queued).toBe(false);
    expect(traffic(spy).some((call) => call.method === "DELETE")).toBe(false);
    expect(session().planWork.chapters).toEqual(before);
  });

  it("删节拍 · 撤回：放回原位置与范围", async () => {
    // 5174 上：采纳一条「删掉未拆的信」再点「撤回」，「青绫纸」节拍栏回到「雨停 / 未拆的信 / 南市火光」，
    // 「未拆的信」的标记照旧压着第二段。
    const doomed = work.chapters.find((chapter) => chapter.id === "c3")?.beats.find((beat) => beat.id === "b5");
    if (doomed === undefined) throw new Error("fixture broken: 没有 c3/b5");
    const spy = stub((url, method) => {
      if (method === "DELETE") return { status: 200, body: { revision: 3, deleted: ["b5"], tombstoneId: "stone-b5" } };
      if (url.endsWith("/restore-removed")) {
        const rows = { ...nothingRestored, beats: [{ chapterId: "c3", ...doomed }] };
        return { status: 200, body: { revision: 4, restored: rows } };
      }
      return { status: 200, body: { revision: 3 } };
    });
    const session = liveHeld(work);
    const beatsOf = () => session().planWork.chapters.find((chapter) => chapter.id === "c3")?.beats;
    const before = beatsOf();

    const stones: (string | null)[] = [];
    act(() => session().deleteBeat("b5", { tombstone: true, onTombstone: (id) => stones.push(id) }));
    await waitFor(() => expect(stones).toEqual(["stone-b5"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(traffic(spy).find((call) => call.method === "DELETE")?.url).toBe("/api/beats/b5?tombstone=1");
    // 删的时候同章压实：南市火光从 2 号挪到 1 号。
    expect(beatsOf()?.map((beat) => [beat.id, beat.position])).toEqual([
      ["b4", 0],
      ["b6", 1],
    ]);

    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(beatsOf()).toEqual(before);
  });

  it("复原成功：放回作品，根按原位置插回、那一组兄弟从 0 连续编号（时刻、计划两边）；引用、版本、登场都回来", async () => {
    const spy = stub((url) =>
      url.endsWith("/restore-removed")
        ? { status: 200, body: { revision: 9, restored } }
        : { status: 200, body: { revision: 9 } },
    );
    // 那张概念卡的登场先设成一个真的时刻：复原只写回退场那一端，登场这一端不许被顺手清成 null。
    const pointId = work.timeNodes.find((node) => node.kind === "point")?.id;
    if (pointId === undefined) throw new Error("fixture broken: 时间轴上没有时刻");
    const source: Work = {
      ...work,
      concepts: work.concepts.map((card) => (card.id === conceptId ? { ...card, existsFrom: pointId } : card)),
    };
    const session = liveHeld(source);
    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(traffic(spy).find((call) => call.url.endsWith("/restore-removed"))).toMatchObject({
      url: "/api/change-items/i1/restore-removed",
      method: "POST",
    });

    const planWork = session().planWork;
    const timeRoots = timeSiblings(planWork.timeNodes, null);
    const expectedTime = timeSiblings(work.timeNodes, null).map((node) => node.id);
    expectedTime.splice(1, 0, "tz");
    expect(timeRoots.map((node) => node.id)).toEqual(expectedTime);
    expect(timeRoots.map((node) => node.position)).toEqual(expectedTime.map((_, index) => index));

    const planRoots = planSiblings(planWork.nodes, lineId, null);
    const expectedPlan = ["nz", ...planSiblings(work.nodes, lineId, null).map((node) => node.id)];
    expect(planRoots.map((node) => node.id)).toEqual(expectedPlan);
    expect(planRoots.map((node) => node.position)).toEqual(expectedPlan.map((_, index) => index));

    expect(planWork.chapters.find((chapter) => chapter.id === chapterId)?.timePointId).toBe("tz");
    const concept = planWork.concepts.find((card) => card.id === conceptId);
    expect(concept?.snapshots.tz).toBe("复原的版本");
    expect(concept?.existsUntil).toBe("tz");
    expect(concept?.existsFrom).toBe(pointId);
    expect(session().saveStatus).not.toBe("error");
  });

  it("复原回 409 already_modified：说「modified」，作品一处不动，也不算保存失败", async () => {
    stub((url) =>
      url.endsWith("/restore-removed")
        ? { status: 409, body: { error: "already_modified", detail: ["sibling order changed"] } }
        : { status: 200, body: { revision: 1 } },
    );
    const session = liveHeld(work);
    const before = session().planWork;
    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["modified"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().planWork.timeNodes).toEqual(before.timeNodes);
    expect(session().planWork.nodes).toEqual(before.nodes);
    expect(session().writeError).toBeNull();
  });

  it("复原别的失败（500）：照写入链的规矩挂失败，不说复原了", async () => {
    stub((url) =>
      url.endsWith("/restore-removed")
        ? { status: 500, body: { error: "boom", detail: "坏了" } }
        : { status: 200, body: { revision: 1 } },
    );
    const session = liveHeld(work);
    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i1", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(outcomes).toEqual([]);
  });
});

/**
 * 往返期间把**冻结挡住的每一个入口**都按一遍（`session.tsx` 里 `isFrozen` / `beatFrozen` 挡的那十一条：正文、章纲、
 * 节拍九条），交回按完之后本地那一章的样子。
 *
 * 先后有讲究：去掉冻结时每一条都会真的生效，所以挪顺序、改范围这些排在加节拍之前（拿的是一份完整的 id 组），删节拍排在
 * 最后（前面几条要的节拍还在）。
 */
function pokeFrozenChapter(session: () => Session, chapterId: string) {
  const chapter = () => session().planWork.chapters.find((one) => one.id === chapterId);
  const text = chapter()?.text ?? "";
  const beats = session().beatsByChapter[chapterId] ?? [];
  const [first] = beats;
  if (first === undefined) throw new Error(`fixture broken: ${chapterId} 没有节拍`);
  const last = beats[beats.length - 1];
  act(() => session().setDraftText(chapterId, `${text}往返期间打的字`));
  act(() => session().setOutlineText("chapter", chapterId, "往返期间写的章纲"));
  act(() => session().renameBeat(chapterId, first.id, "往返期间改的名"));
  act(() => session().setBeatColor(first.id, "#000000"));
  act(() => session().setBeatTailFollowing(first.id, !first.tailFollowing));
  act(() => session().setBeatRange(first.id, null));
  act(() => session().setBeatRanges([{ beatId: last.id, range: null }]));
  act(() => session().reorderBeats(chapterId, beats.map((beat) => beat.id).reverse()));
  let beatAdded: string | null = "not called";
  act(() => {
    beatAdded = session().addBeat(chapterId, "往返期间加的节拍");
  });
  act(() =>
    session().insertBeat({
      chapterId,
      id: "01KFROZENINSERT0000000000A",
      position: 0,
      title: "往返期间插的节拍",
      range: null,
      color: "#64748b",
      tailFollowing: false,
    }),
  );
  act(() => session().deleteBeat(last.id));
  return {
    frozen: { ...session().frozenChapters },
    draft: session().drafts[chapterId],
    outline: chapter()?.outline,
    beats: session().beatsByChapter[chapterId],
    beatAdded,
  };
}

/**
 * 拆章 / 拆节拍（提议卡 S7）：先冲正文保存再拆、往返期间冻结、回包落地、撤回落地。
 */
describe("SessionProvider · 拆章 / 拆节拍", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureOf(book, "sA");
  const chapterAfter = plannedChapterSplit(chapterBefore, 11, "sN", "火起");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sB", ["bB1"]) as BeatStructure;
  const beatAfter = plannedBeatSplit(beatBefore, "bB1", 5, "bBn", "二段");
  const LEFT = SA_TEXT.slice(0, 11);
  const RIGHT = SA_TEXT.slice(11);

  type Answer = { status: number; body: unknown };
  /**
   * 拆分 / 复原结构回什么由参数定；`gate` 给了就压住拆分那一条的回包，直到测试放行（「请求在路上」那一段）；
   * `restoreGate` 同理压住复原结构那一条（撤回往返期间那一段）。复原删除那一条也接着（造钉的覆盖用）。其余一律
   * `{revision}`。
   */
  function structureStub(answers: {
    split?: Answer;
    beatSplit?: Answer;
    restore?: Answer;
    restoreRemoved?: Answer;
    gate?: Promise<void>;
    restoreGate?: Promise<void>;
  }) {
    const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let answer: Answer = { status: 200, body: { revision: 4 } };
      if (method === "POST" && url.endsWith("/chapters/sA/split") && answers.split !== undefined) {
        if (answers.gate !== undefined) await answers.gate;
        answer = answers.split;
      } else if (method === "POST" && url.endsWith("/beats/bB1/split") && answers.beatSplit !== undefined) {
        if (answers.gate !== undefined) await answers.gate;
        answer = answers.beatSplit;
      } else if (url.endsWith("/restore-structure") && answers.restore !== undefined) {
        if (answers.restoreGate !== undefined) await answers.restoreGate;
        answer = answers.restore;
      } else if (url.endsWith("/restore-removed") && answers.restoreRemoved !== undefined) {
        answer = answers.restoreRemoved;
      }
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  /** 卷 `vs` 那一组（数组先后）、各章的正文 / 章纲 / 钉 / 节拍，和 `n1` 上的引用——「落地之后长什么样」。 */
  const shapeOf = (session: () => Session) => {
    const plan = session().planWork;
    return {
      chapters: plan.chapters
        .filter((one) => one.volumeId === "vs")
        .map((one) => ({
          id: one.id,
          position: one.position,
          title: one.title,
          text: session().drafts[one.id] ?? one.text,
          outline: one.outline,
          timePointId: one.timePointId,
          beats: [...one.beats].sort((a, b) => a.position - b.position),
        })),
      refs: plan.nodes.find((node) => node.id === "n1")?.textRefs,
    };
  };

  const textPuts = (spy: ReturnType<typeof structureStub>, chapterId: string) =>
    traffic(spy).filter((call) => call.method === "PUT" && call.url === `/api/chapters/${chapterId}/text`);

  it("拆章 · 采纳：先冲正文保存，再走 POST /chapters/{id}/split，请求体逐字段对", async () => {
    // 5174 上：在「雨夜」末尾补一个字、马上点「应用」拆章——网络面板里先是那一笔正文 PUT，再是拆章 POST。
    // 顺序反过来，拆的是没有那个字的旧正文，那个字随后整章存回前半截。
    const spy = structureStub({ split: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } } });
    const session = liveHeld(book);
    act(() => session().setDraftText("sA", `${SA_TEXT}补`));
    let queued: boolean | WriteRefusal = false;
    act(() => {
      queued = session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, () => {});
    });
    expect(queued).toBe(true);
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const calls = traffic(spy);
    const textAt = calls.findIndex((call) => call.method === "PUT" && call.url === "/api/chapters/sA/text");
    const splitAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/chapters/sA/split");
    expect(textAt, "正文那一笔没发").toBeGreaterThan(-1);
    expect(splitAt, "拆章没发").toBeGreaterThan(-1);
    expect(textAt).toBeLessThan(splitAt);
    // 正文那一笔连同整组范围（BEATUNDO，`beatRanges`）：这里只认正文那一格。
    expect((calls[textAt].body as { text?: string }).text).toBe(`${SA_TEXT}补`);
    expect(calls[splitAt].body).toEqual({ newChapterId: "sN", offset: 11, newTitle: "火起" });
    // 本地已经没有这一章：什么都不发，~~回 false~~ 交回「没写」和为什么（fe-frozen2：`false` 在面板上是「作者取消」，卡上一句不说）。
    expect(session().splitChapter("nope", { newChapterId: "x", offset: 1, newTitle: "x" }, () => {})).toEqual({
      why: "这一章已经不在了",
      wait: false,
    });
  });

  it("拆章 · 采纳后落地：新章出现在原章后面、节拍分到两章、引用挂对；钉的覆盖换成回包那一份", async () => {
    /*
     * 5174 上：拆完之后侧栏「拆章卷」是 雨夜 / 火起 / 两段 / 空章；雨夜节拍栏剩「雨」「信」，火起里是「火」；计划页那两处
     * 指着「火」的对应正文跟着指到火起；两章钉的时刻都是包里那一个。
     *
     * 钉的覆盖：先让「雨夜」在本地有一笔钉的改动（撤回一次删时刻，把它钉到「结案前夜」`t5`）。回包里两章钉的是 `t4`
     * ——故意和本地那一笔不一样（包在别处改过），不一样才看得出落地之后读的是哪一份。
     */
    const withPin = (structure: ChapterStructure): ChapterStructure => ({
      ...structure,
      chapters: structure.chapters.map((row) => ({ ...row, timePointId: "t4" })),
    });
    const landed: unknown[] = [];
    structureStub({
      split: { status: 200, body: { revision: 5, before: withPin(chapterBefore), after: withPin(chapterAfter) } },
      restoreRemoved: {
        status: 200,
        body: {
          revision: 3,
          restored: {
            timeNodes: [],
            planNodes: [],
            concepts: [],
            relations: [],
            chapters: [],
            beats: [],
            textRefs: [],
            snapshots: [],
            timeLinks: [{ kind: "chapter", id: "sA", timePointId: "t5" }],
            existence: [],
          },
        },
      },
    });
    const session = liveHeld(book);
    const outcomes: string[] = [];
    act(() => session().restoreRemoved("i0", (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(session().planWork.chapters.find((one) => one.id === "sA")?.timePointId).toBe("t5");

    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, (change) => landed.push(change));
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(landed[0]).toEqual({ revision: 5, before: withPin(chapterBefore), after: withPin(chapterAfter) });

    const shape = shapeOf(session);
    const beat = (id: string) => book.chapters.flatMap((one) => one.beats).find((one) => one.id === id);
    expect(shape.chapters).toEqual([
      { id: "sA", position: 0, title: "雨夜", text: LEFT, outline: "", timePointId: "t4", beats: [beat("bA1"), beat("bA2")] },
      {
        id: "sN",
        position: 1,
        title: "火起",
        text: RIGHT,
        outline: "",
        timePointId: "t4",
        beats: [{ ...beat("bA3"), position: 0, range: { start: 0, end: 3 } }],
      },
      { id: "sB", position: 2, title: "两段", text: book.chapters.find((one) => one.id === "sB")?.text, outline: "", timePointId: null, beats: book.chapters.find((one) => one.id === "sB")?.beats },
      { id: "sC", position: 3, title: "空章", text: "", outline: "", timePointId: null, beats: [] },
    ]);
    const refs = Object.fromEntries((shape.refs ?? []).map((ref) => [ref.id, [ref.from, ref.to]]));
    expect(refs["rs1"]).toEqual([{ chapterId: "sB", beatId: null }, { chapterId: "sN", beatId: "bA3" }]);
    expect(refs["rs2"]).toEqual([{ chapterId: "sA", beatId: "bA1" }, { chapterId: "sN", beatId: "bA3" }]);
    expect(refs["rs3"]).toEqual([{ chapterId: "sB", beatId: "bB1" }, { chapterId: "sB", beatId: "bB1" }]);
    // 字数前端自己按正文数（「雨夜。信到了。」7 个字、「火起。」3 个字）。
    const counted = Object.fromEntries(session().planWork.chapters.map((one) => [one.id, one.wordCount]));
    expect([counted["sA"], counted["sN"]]).toEqual([7, 3]);
    expect(session().frozenChapters).toEqual({});
  });

  it("拆章 · 往返期间这一章冻结：打字不收、看得到提示；落地之后再打字，存进去的是拆完的前半截", async () => {
    /*
     * 5174 上：点「应用」拆「雨夜」，服务端回话之前在正文里打字——打不进去，抬头一行「正在拆这一章…」；回话之后提示
     * 消失，再打字，包里「雨夜」存的是拆完剩下的那半截加上新打的字，**不是整章旧正文**（那样后半截在「火起」里又有
     * 一份）。
     *
     * 往返期间看到的东西先记下来、最后再断：去掉冻结时要先红在「整章旧正文被存回前半截」那一句上，不是先红在提示上。
     */
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = structureStub({
      split: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } },
      gate,
    });
    const session = liveHeld(book);
    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, () => {});
    });
    await waitFor(() =>
      expect(traffic(spy).some((call) => call.method === "POST" && call.url === "/api/chapters/sA/split")).toBe(true),
    );
    const typedMidway = `${SA_TEXT}往返期间打的字`;
    act(() => session().setDraftText("sA", typedMidway));
    act(() => session().setOutlineText("chapter", "sA", "往返期间写的章纲"));
    let beatAdded: string | null = "not called";
    act(() => {
      beatAdded = session().addBeat("sA", "往返期间加的节拍");
    });
    const midway = {
      frozen: { ...session().frozenChapters },
      draft: session().drafts["sA"],
      outline: session().planWork.chapters.find((one) => one.id === "sA")?.outline,
      beatAdded,
    };
    // 合并器里压着的那一笔（去掉冻结时才会有）到点发出去：多等过一轮防抖再放行。
    await act(async () => {
      await new Promise((done) => setTimeout(done, 350));
    });
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    act(() => session().setDraftText("sA", `${LEFT}新字`));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));

    // 整章旧正文一次都没有被存回「雨夜」：包里「雨夜」存过的每一份都不含后半截。
    const puts = textPuts(spy, "sA").map((call) => (call.body as { text: string }).text);
    expect(puts.filter((text) => text.includes(RIGHT)), "整章旧正文被存回了拆完的前半截").toEqual([]);
    expect(puts.at(-1)).toBe(`${LEFT}新字`);
    // 往返期间：提示在、字没收、章纲没收、节拍没加。
    expect(midway).toEqual({ frozen: { sA: "正在拆这一章…" }, draft: undefined, outline: "", beatAdded: null });
    // 落定之后解冻。
    expect(session().frozenChapters).toEqual({});
  });

  it("拆章 · 撤回：走 restore-structure，restored 落地后等于采纳前；新章没了", async () => {
    // 5174 上：采纳「拆章」再点「撤回」，侧栏「拆章卷」回到 雨夜 / 两段 / 空章，雨夜的正文、三个节拍、两处引用原样。
    const spy = structureStub({
      split: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } },
      restore: { status: 200, body: { revision: 6, restored: chapterBefore } },
    });
    const session = liveHeld(book);
    const before = shapeOf(session);
    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, () => {});
    });
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === "sN")).toBe(true));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(shapeOf(session)).not.toEqual(before);

    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", chapterAfter, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    expect(traffic(spy).find((call) => call.url.endsWith("/restore-structure"))).toMatchObject({
      url: "/api/change-items/i1/restore-structure",
      method: "POST",
      body: undefined,
    });
    expect(shapeOf(session)).toEqual(before);
    expect(session().planWork.chapters.some((one) => one.id === "sN")).toBe(false);
    expect(session().frozenChapters).toEqual({});
  });

  it("拆章 · 撤回回 409 already_modified：说「modified」，作品一处不动，解冻", async () => {
    structureStub({
      split: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } },
      restore: { status: 409, body: { error: "already_modified", detail: ["chapter structure changed"] } },
    });
    const session = liveHeld(book);
    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, () => {});
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const adopted = shapeOf(session);
    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", chapterAfter, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["modified"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(shapeOf(session)).toEqual(adopted);
    expect(session().frozenChapters).toEqual({});
  });

  it("拆章 · 回包缺一组：不落地，挂保存失败，解冻", async () => {
    // 5174 上：后端回包少了 textRefs，顶栏「未保存」，侧栏「拆章卷」还是三章，「雨夜」照样能打字。
    const { textRefs: _dropped, ...broken } = chapterAfter;
    structureStub({ split: { status: 200, body: { revision: 5, before: chapterBefore, after: broken } } });
    const session = liveHeld(book);
    const before = shapeOf(session);
    const landed: unknown[] = [];
    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, (change) => landed.push(change));
    });
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(landed).toEqual([]);
    expect(shapeOf(session)).toEqual(before);
    expect(session().frozenChapters).toEqual({});
  });

  it("拆节拍 · 采纳：先冲正文保存，再走 POST /beats/{id}/split；落地后节拍分成两个、引用挂对；撤回落地后等于采纳前", async () => {
    // 5174 上：拆「两段一起」，节拍栏变成「两段一起」「二段」，第二段那一处对应正文跟着指到「二段」；撤回之后回到一个。
    const spy = structureStub({
      beatSplit: { status: 200, body: { revision: 5, before: beatBefore, after: beatAfter } },
      restore: { status: 200, body: { revision: 6, restored: beatBefore } },
    });
    const session = liveHeld(book);
    const before = shapeOf(session);
    const sBText = book.chapters.find((one) => one.id === "sB")?.text ?? "";
    act(() => session().setDraftText("sB", `${sBText}补`));
    const landed: unknown[] = [];
    act(() => {
      session().splitBeat("bB1", { newBeatId: "bBn", offset: 5, newTitle: "二段" }, (change) => landed.push(change));
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const calls = traffic(spy);
    const textAt = calls.findIndex((call) => call.method === "PUT" && call.url === "/api/chapters/sB/text");
    const splitAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/beats/bB1/split");
    expect([textAt > -1, splitAt > -1, textAt < splitAt]).toEqual([true, true, true]);
    expect(calls[splitAt].body).toEqual({ newBeatId: "bBn", offset: 5, newTitle: "二段" });

    const sB = session().planWork.chapters.find((one) => one.id === "sB");
    expect(sB?.beats.map((one) => [one.id, one.position, one.range, one.tailFollowing])).toEqual([
      ["bB1", 0, { start: 0, end: 5 }, false],
      ["bBn", 1, { start: 5, end: 8 }, true],
    ]);
    const rs3 = shapeOf(session).refs?.find((ref) => ref.id === "rs3");
    expect([rs3?.from, rs3?.to]).toEqual([{ chapterId: "sB", beatId: "bB1" }, { chapterId: "sB", beatId: "bBn" }]);

    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", beatAfter, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    const restored = shapeOf(session);
    // 正文那一笔是作者自己打的，撤回拆节拍不动正文；节拍、引用回到采纳前。
    expect({ ...restored, chapters: restored.chapters.map((one) => ({ ...one, text: undefined })) }).toEqual({
      ...before,
      chapters: before.chapters.map((one) => ({ ...one, text: undefined })),
    });
    expect(session().frozenChapters).toEqual({});
  });

  it("拆章 · 撤回往返期间这一章冻结：打字不收、看得到「正在撤回…」；落地之后再打字，存进去的是复原回包那一份加上新字", async () => {
    /*
     * 5174 上：采纳「拆章」之后点「撤回」，服务端回话之前在「雨夜」（此刻是拆完的前半截）里打字——打不进去，抬头一行
     * 「正在撤回…」；回话之后「雨夜」回到整章，再打字，包里「雨夜」存的是整章加新字，**不是拆完的前半截**（那样后半截
     * 「火起。」就没了）。
     *
     * 撤回拆章同样是整章覆盖正文：往返期间打的那一笔排在复原后面发出去，把复原回来的整章冲回前半截。先断存出去的正文，
     * 往返期间看到的东西记下来最后再断。
     */
    let release: () => void = () => {};
    const restoreGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = structureStub({
      split: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } },
      restore: { status: 200, body: { revision: 6, restored: chapterBefore } },
      restoreGate,
    });
    const session = liveHeld(book);
    act(() => {
      session().splitChapter("sA", { newChapterId: "sN", offset: 11, newTitle: "火起" }, () => {});
    });
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === "sN")).toBe(true));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));

    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", chapterAfter, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(traffic(spy).some((call) => call.url.endsWith("/restore-structure"))).toBe(true));
    act(() => session().setDraftText("sA", `${LEFT}往返期间打的字`));
    act(() => session().setDraftText("sN", `${RIGHT}往返期间打的字`));
    act(() => session().setOutlineText("chapter", "sA", "往返期间写的章纲"));
    let beatAdded: string | null = "not called";
    act(() => {
      beatAdded = session().addBeat("sA", "往返期间加的节拍");
    });
    const midway = {
      frozen: { ...session().frozenChapters },
      drafts: { sA: session().drafts["sA"], sN: session().drafts["sN"] },
      outline: session().planWork.chapters.find((one) => one.id === "sA")?.outline,
      beatAdded,
    };
    // 合并器里压着的那一笔（去掉冻结时才会有）到点发出去：多等过一轮防抖再放行。
    await act(async () => {
      await new Promise((done) => setTimeout(done, 350));
    });
    await act(async () => {
      release();
      await restoreGate;
    });
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const screenAfterLanding = session().drafts["sA"] ?? session().planWork.chapters.find((one) => one.id === "sA")?.text;
    act(() => session().setDraftText("sA", `${SA_TEXT}新字`));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));

    // 包里「雨夜」存过的每一份都是整章开头：没有一份是拆完的前半截。
    const puts = textPuts(spy, "sA").map((call) => (call.body as { text: string }).text);
    expect(
      puts.filter((text) => !text.startsWith(SA_TEXT)),
      "撤回往返期间打的字，把拆完的前半截存回了复原的那一章",
    ).toEqual([]);
    expect(puts.at(-1)).toBe(`${SA_TEXT}新字`);
    expect(screenAfterLanding).toBe(SA_TEXT);
    // 往返期间：两章都冻着、提示在、字没收、章纲没收、节拍没加。
    expect(midway).toEqual({
      frozen: { sA: "正在撤回…", sN: "正在撤回…" },
      drafts: { sA: undefined, sN: undefined },
      outline: "",
      beatAdded: null,
    });
    expect(session().frozenChapters).toEqual({});
  });

  it("拆节拍 · 往返期间所在章冻结：正文、章纲、节拍九条改动一个都不收、一笔都不存出去；看得到「正在拆这个节拍…」", async () => {
    /*
     * 5174 上：点「应用」拆「两段一起」，服务端回话之前在「两段」里打字、改章纲、改节拍名 / 颜色 / 范围、挪节拍、加节拍、
     * 删节拍——全都不响应，抬头一行「正在拆这个节拍…」；回话之后节拍栏是拆完那一份，网络面板里除了拆节拍那一条没有别的写。
     *
     * 不冻的话：往返期间改的节拍在本地先变了，落地时整组被回包覆盖，屏幕上看不出；可那几笔照样排在拆分后面发出去——
     * 改名改到拆完的那一个上、删节拍删掉拆完的那一个。所以先断「存出去了什么」。
     */
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = structureStub({
      beatSplit: { status: 200, body: { revision: 5, before: beatBefore, after: beatAfter } },
      gate,
    });
    const session = liveHeld(book);
    const beatsBefore = session().beatsByChapter["sB"];
    const landed: unknown[] = [];
    act(() => {
      session().splitBeat("bB1", { newBeatId: "bBn", offset: 5, newTitle: "二段" }, (change) => landed.push(change));
    });
    await waitFor(() =>
      expect(traffic(spy).some((call) => call.method === "POST" && call.url === "/api/beats/bB1/split")).toBe(true),
    );
    const midway = pokeFrozenChapter(session, "sB");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 350));
    });
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));

    const calls = traffic(spy);
    const splitAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/beats/bB1/split");
    expect(
      calls
        .slice(splitAt + 1)
        .filter((call) => call.method !== "GET")
        .map((call) => `${call.method} ${call.url}`),
      "往返期间改的正文 / 章纲 / 节拍被存出去了",
    ).toEqual([]);
    expect(midway).toEqual({
      frozen: { sB: "正在拆这个节拍…" },
      draft: undefined,
      outline: "",
      beats: beatsBefore,
      beatAdded: null,
    });
    expect(session().saveStatus).toBe("saved");
    expect(session().frozenChapters).toEqual({});
  });
});

/**
 * 合并章 / 合并节拍（提议卡 S8）：先冲正文保存再合、往返期间**参与的几章全部**冻结、回包落地、撤回把被并掉的插回来。
 */
describe("SessionProvider · 合并章 / 合并节拍", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]) as ChapterStructure;
  const chapterAfter = plannedChapterMerge(chapterBefore, ["sA", "sB"], "sA");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2", "bA3"]) as BeatStructure;
  const beatAfter = plannedBeatMerge(beatBefore, ["bA2", "bA3"], "bA2");
  const MERGE_CHAPTERS = { chapterIds: ["sA", "sB"], keepChapterId: "sA" };
  const MERGE_BEATS = { beatIds: ["bA2", "bA3"], keepBeatId: "bA2" };

  type Answer = { status: number; body: unknown };
  /** 合并 / 复原结构回什么由参数定；`gate` 给了就压住合并那一条的回包，直到测试放行。其余一律 `{revision}`。 */
  function mergeStub(answers: { chapters?: Answer; beats?: Answer; restore?: Answer; gate?: Promise<void> }) {
    const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let answer: Answer = { status: 200, body: { revision: 4 } };
      if (method === "POST" && url.endsWith("/chapters/merge") && answers.chapters !== undefined) {
        if (answers.gate !== undefined) await answers.gate;
        answer = answers.chapters;
      } else if (method === "POST" && url.endsWith("/beats/merge") && answers.beats !== undefined) {
        if (answers.gate !== undefined) await answers.gate;
        answer = answers.beats;
      } else if (url.endsWith("/restore-structure") && answers.restore !== undefined) {
        answer = answers.restore;
      }
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  /** 卷 `vs` 那一组（数组先后）、各章屏幕上的正文 / 章纲 / 钉 / 版本 / 节拍，和 `n1` 上的引用。 */
  const shapeOf = (session: () => Session) => {
    const plan = session().planWork;
    return {
      chapters: plan.chapters
        .filter((one) => one.volumeId === "vs")
        .map((one) => ({
          id: one.id,
          position: one.position,
          title: one.title,
          text: session().drafts[one.id] ?? one.text,
          outline: one.outline,
          timePointId: one.timePointId,
          version: one.version,
          beats: [...one.beats].sort((a, b) => a.position - b.position),
        })),
      refs: plan.nodes.find((node) => node.id === "n1")?.textRefs,
    };
  };
  const beatOf = (id: string) => book.chapters.flatMap((one) => one.beats).find((one) => one.id === id);

  it("合并章 · 采纳：先冲正文保存，再走 POST /chapters/merge，请求体逐字段对（顺序也断）", async () => {
    // 5174 上：在「两段」末尾补一个字、马上点「应用」合并——网络面板里先是那一笔正文 PUT，再是合并 POST。顺序反过来，
    // 合进「雨夜」的是没有那个字的旧正文，那个字随「两段」一起删掉。
    const spy = mergeStub({ chapters: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } } });
    const session = liveHeld(book);
    act(() => session().setDraftText("sB", `${SB_TEXT}补`));
    let queued: boolean | WriteRefusal = false;
    act(() => {
      queued = session().mergeChapters({ chapterIds: ["sA", "sB"], keepChapterId: "sA" }, () => {});
    });
    expect(queued).toBe(true);
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const calls = traffic(spy);
    const textAt = calls.findIndex((call) => call.method === "PUT" && call.url === "/api/chapters/sB/text");
    const mergeAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/chapters/merge");
    expect(textAt, "正文那一笔没发").toBeGreaterThan(-1);
    expect(mergeAt, "合并没发").toBeGreaterThan(-1);
    expect(textAt).toBeLessThan(mergeAt);
    expect((calls[textAt].body as { text?: string }).text).toBe(`${SB_TEXT}补`);
    // 两格恰好这两个键；`chapterIds` 的先后原样（后端按它拼正文、判相邻，采纳绑定比有序全等）。
    expect(calls[mergeAt].body).toEqual({ chapterIds: ["sA", "sB"], keepChapterId: "sA" });
    expect(Object.keys(calls[mergeAt].body as object).sort()).toEqual(["chapterIds", "keepChapterId"]);
    // 参与的章本地有一章已经不在：什么都不发，~~回 false~~ 交回「没写」和为什么（同上）。
    const before = traffic(spy).length;
    expect(session().mergeChapters({ chapterIds: ["sA", "nope"], keepChapterId: "sA" }, () => {})).toEqual({
      why: "要合并的那几章里有一章已经不在了",
      wait: false,
    });
    expect(traffic(spy)).toHaveLength(before);
  });

  it("合并章 · 往返期间保留章和被并掉的章都打不进字；落地后正在读被并掉那一章的，落到保留章上", async () => {
    /*
     * 5174 上：正读着「两段」，点「应用」合并雨夜和两段，服务端回话之前——在「两段」里打字打不进去，切到「雨夜」打字同样
     * 打不进去，两章抬头都是「正在合并这几章…」；回话之后「两段」没了，创作页停在「雨夜」上，提示消失。
     *
     * 只冻留下的那一章不够：在「两段」里打的字，落地之后那一章没了，字静默丢掉。
     */
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = mergeStub({
      chapters: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } },
      gate,
    });
    const session = liveHeld(book);
    act(() => session().setChapterId("sB"));
    expect(session().chapterId).toBe("sB");
    act(() => {
      session().mergeChapters(MERGE_CHAPTERS, () => {});
    });
    await waitFor(() =>
      expect(traffic(spy).some((call) => call.method === "POST" && call.url === "/api/chapters/merge")).toBe(true),
    );
    act(() => session().setDraftText("sB", `${SB_TEXT}往返期间`));
    act(() => session().setDraftText("sA", `${SA_TEXT}往返期间`));
    act(() => session().setOutlineText("chapter", "sB", "往返期间写的章纲"));
    let beatAdded: string | null = "not called";
    act(() => {
      beatAdded = session().addBeat("sB", "往返期间加的节拍");
    });
    const midway = {
      frozen: { ...session().frozenChapters },
      drafts: { sA: session().drafts["sA"], sB: session().drafts["sB"] },
      outline: session().planWork.chapters.find((one) => one.id === "sB")?.outline,
      beatAdded,
    };
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));

    expect(midway).toEqual({
      frozen: { sA: "正在合并这几章…", sB: "正在合并这几章…" },
      drafts: { sA: undefined, sB: undefined },
      outline: "",
      beatAdded: null,
    });
    expect(session().planWork.chapters.some((one) => one.id === "sB")).toBe(false);
    expect(session().chapterId).toBe("sA");
    expect(session().frozenChapters).toEqual({});
    // 往返期间一个正文 PUT 都没出门。
    expect(traffic(spy).filter((call) => call.method === "PUT" && call.url.endsWith("/text"))).toEqual([]);
  });

  it("合并章 · 采纳后落地：被并掉的章没了、节拍都挂到保留章、引用两端改指保留章", async () => {
    // 5174 上：合并之后侧栏「拆章卷」是 雨夜 / 空章；雨夜的正文是两章接起来的，节拍栏「雨」「信」「火」「两段一起」；计划页
    // 原来指着「两段」的两处对应正文改指雨夜。
    const landed: unknown[] = [];
    mergeStub({ chapters: { status: 200, body: { revision: 5, before: chapterBefore, after: chapterAfter } } });
    const session = liveHeld(book);
    act(() => {
      session().mergeChapters(MERGE_CHAPTERS, (change) => landed.push(change));
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(landed[0]).toEqual({ revision: 5, before: chapterBefore, after: chapterAfter });

    const shape = shapeOf(session);
    const shift = SA_TEXT.length;
    const bB1 = beatOf("bB1");
    if (bB1?.range == null) throw new Error("fixture broken");
    expect(shape.chapters).toEqual([
      {
        id: "sA",
        position: 0,
        title: "雨夜",
        text: SA_TEXT + SB_TEXT,
        outline: "",
        timePointId: "t3",
        // version 照旧：本地那个号（夹具里是 3），后端不回传。
        version: 3,
        beats: [
          beatOf("bA1"),
          beatOf("bA2"),
          beatOf("bA3"),
          { ...bB1, position: 3, range: { start: bB1.range.start + shift, end: bB1.range.end + shift } },
        ],
      },
      { id: "sC", position: 1, title: "空章", text: "", outline: "", timePointId: null, version: 3, beats: [] },
    ]);
    const refs = Object.fromEntries((shape.refs ?? []).map((ref) => [ref.id, [ref.from, ref.to]]));
    expect(refs["rs1"]).toEqual([{ chapterId: "sA", beatId: null }, { chapterId: "sA", beatId: "bA3" }]);
    expect(refs["rs2"]).toEqual([{ chapterId: "sA", beatId: "bA1" }, { chapterId: "sA", beatId: "bA3" }]);
    expect(refs["rs3"]).toEqual([{ chapterId: "sA", beatId: "bB1" }, { chapterId: "sA", beatId: "bB1" }]);
    expect(session().beatsByChapter["sB"]).toBeUndefined();
    const counted = session().planWork.chapters.find((one) => one.id === "sA")?.wordCount;
    expect(counted).toBe(16);
  });

  it("合并章 · 撤回：restored 落地后被并掉的章插回来（version 0）且等于采纳前；合并前留在它上面的本地正文 / 章纲，撤回之后屏幕上是回包那一份", async () => {
    /*
     * 5174 上：在「两段」里打几个字、改一句章纲，然后采纳「合并章」再点「撤回」：侧栏「拆章卷」回到 雨夜 / 两段 / 空章，
     * 「两段」的正文和章纲是**复原回包里那一份**，不是合并之前屏幕上留着的那一份。
     *
     * 回包里「两段」的正文 / 章纲故意和本地那一笔不一样（包在别处改过），不一样才看得出撤回之后屏幕上读的是哪一份。
     * 合并之后「两段」那一章没了，但它的正文草稿、章纲覆盖还挂在会话里——撤回插回来之后不清掉，屏幕上就是那份旧草稿。
     */
    const packaged = (structure: ChapterStructure): ChapterStructure => ({
      ...structure,
      chapters: structure.chapters.map((row) =>
        row.id === "sB" ? { ...row, text: `${SB_TEXT}（包里）`, outline: "包里的章纲" } : row,
      ),
    });
    const before = packaged(chapterBefore);
    const after = plannedChapterMerge(before, ["sA", "sB"], "sA");
    const spy = mergeStub({
      chapters: { status: 200, body: { revision: 5, before, after } },
      restore: { status: 200, body: { revision: 6, restored: before } },
    });
    const session = liveHeld(book);
    const original = shapeOf(session);
    act(() => session().setDraftText("sB", `${SB_TEXT}本地打的`));
    act(() => session().setOutlineText("chapter", "sB", "本地的章纲"));
    act(() => {
      session().mergeChapters(MERGE_CHAPTERS, () => {});
    });
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === "sB")).toBe(false));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    // 前提：合并落地之后「两段」的正文草稿还挂着（它不在 `after.chapters` 里，落地没碰它）。不在的话，下面那句断言就测不出
    // 什么。章纲覆盖此刻读不到（那一章不在 `planWork` 里）；撤回之后 `planWork` 的章纲先读覆盖值，所以最后那句断言里
    // `outline` 那一格就是它的守卫。
    expect(session().drafts["sB"]).toBe(`${SB_TEXT}本地打的`);

    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", after, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(traffic(spy).find((call) => call.url.endsWith("/restore-structure"))).toMatchObject({
      url: "/api/change-items/i1/restore-structure",
      method: "POST",
      body: undefined,
    });
    // 等于采纳前，除了「两段」：正文、章纲是回包那一份，version 是 0（后端 `INSERT … version 0`）。
    expect(shapeOf(session)).toEqual({
      ...original,
      chapters: original.chapters.map((one) =>
        one.id === "sB" ? { ...one, text: `${SB_TEXT}（包里）`, outline: "包里的章纲", version: 0 } : one,
      ),
    });
    expect(session().drafts["sB"]).toBeUndefined();
    expect(session().frozenChapters).toEqual({});
  });

  it("合并节拍 · 采纳：先冲正文保存，再走 POST /beats/merge；落地后并成一个、引用改指；撤回落地后等于采纳前", async () => {
    // 5174 上：合并「信」「火」，节拍栏剩「雨」「信」，「信」盖住第二、三段；两处指着「火」的对应正文改指「信」；撤回之后回到三个。
    const spy = mergeStub({
      beats: { status: 200, body: { revision: 5, before: beatBefore, after: beatAfter } },
      restore: { status: 200, body: { revision: 6, restored: beatBefore } },
    });
    const session = liveHeld(book);
    const original = shapeOf(session);
    act(() => session().setDraftText("sA", `${SA_TEXT}补`));
    const landed: unknown[] = [];
    act(() => {
      session().mergeBeats(MERGE_BEATS, (change) => landed.push(change));
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const calls = traffic(spy);
    const textAt = calls.findIndex((call) => call.method === "PUT" && call.url === "/api/chapters/sA/text");
    const mergeAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/beats/merge");
    expect([textAt > -1, mergeAt > -1, textAt < mergeAt]).toEqual([true, true, true]);
    expect(calls[mergeAt].body).toEqual({ beatIds: ["bA2", "bA3"], keepBeatId: "bA2" });

    const sA = session().planWork.chapters.find((one) => one.id === "sA");
    expect(sA?.beats.map((one) => [one.id, one.position, one.range, one.tailFollowing])).toEqual([
      ["bA1", 0, { start: 0, end: 3 }, false],
      ["bA2", 1, { start: 5, end: 14 }, false],
    ]);
    const refs = Object.fromEntries((shapeOf(session).refs ?? []).map((ref) => [ref.id, ref.to]));
    expect([refs["rs1"], refs["rs2"]]).toEqual([
      { chapterId: "sA", beatId: "bA2" },
      { chapterId: "sA", beatId: "bA2" },
    ]);

    const outcomes: string[] = [];
    act(() => session().restoreStructure("i1", beatAfter, (outcome) => outcomes.push(outcome)));
    await waitFor(() => expect(outcomes).toEqual(["restored"]));
    const restored = shapeOf(session);
    // 正文那一笔是作者自己打的，撤回合并节拍不动正文；节拍、引用回到采纳前。
    expect({ ...restored, chapters: restored.chapters.map((one) => ({ ...one, text: undefined })) }).toEqual({
      ...original,
      chapters: original.chapters.map((one) => ({ ...one, text: undefined })),
    });
    expect(session().frozenChapters).toEqual({});
  });

  it("合并节拍 · 往返期间所在章冻结：正文、章纲、节拍九条改动一个都不收、一笔都不存出去；看得到「正在合并这几个节拍…」", async () => {
    /*
     * 5174 上：点「应用」合并「信」「火」，服务端回话之前在「雨夜」里打字、改章纲、改节拍、挪节拍、加节拍、删节拍——全都不
     * 响应，抬头一行「正在合并这几个节拍…」；回话之后节拍栏是合完那一份，网络面板里除了合并那一条没有别的写。
     *
     * 理由同拆节拍那一条：往返期间的节拍改动落地时被整组覆盖、屏幕上看不出，却照样排在合并后面发出去（删掉的恰是合完的
     * 那一个、范围改到合完的那一个上）。先断「存出去了什么」。
     */
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = mergeStub({ beats: { status: 200, body: { revision: 5, before: beatBefore, after: beatAfter } }, gate });
    const session = liveHeld(book);
    const beatsBefore = session().beatsByChapter["sA"];
    const landed: unknown[] = [];
    act(() => {
      session().mergeBeats(MERGE_BEATS, (change) => landed.push(change));
    });
    await waitFor(() =>
      expect(traffic(spy).some((call) => call.method === "POST" && call.url === "/api/beats/merge")).toBe(true),
    );
    const midway = pokeFrozenChapter(session, "sA");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 350));
    });
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(landed).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));

    const calls = traffic(spy);
    const mergeAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/beats/merge");
    expect(
      calls
        .slice(mergeAt + 1)
        .filter((call) => call.method !== "GET")
        .map((call) => `${call.method} ${call.url}`),
      "往返期间改的正文 / 章纲 / 节拍被存出去了",
    ).toEqual([]);
    expect(midway).toEqual({
      frozen: { sA: "正在合并这几个节拍…" },
      draft: undefined,
      outline: "",
      beats: beatsBefore,
      beatAdded: null,
    });
    expect(session().saveStatus).toBe("saved");
    expect(session().frozenChapters).toEqual({});
  });
});
