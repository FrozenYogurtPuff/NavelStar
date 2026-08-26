import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";
import type { PlanPane, SettingView, Surface, WorldPane, Work } from "./types";
import { VariantA } from "./variants/VariantA";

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
      expect(screen.getByText("连不上本机服务")).toBeInTheDocument(),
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
 * 本轮**只接读**。写还在 `wire-the-writes` 那条线上，为的是乐观更新与回滚只
 * 存在一份：真写出两份，「失败回滚」这种只在异常路径上跑的分支，必然有一份长
 * 期没人验。所以此刻「改一段描述、刷新」的正确答案是**改动没了、包里那份回
 * 来了**——这是有意的中间状态，最后一条测试把它钉住，而不是把它当缺陷绕过。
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

  it("reads the package's description back after a refresh — this wave reads cards, it does not write them", async () => {
    const fetchSpy = serve({
      ...work,
      concepts: [{ ...seedConcept, id: "k1", description: "包里那一份" }],
      relations: [],
    });

    const first = await opened();
    expect(first.session().planWork.concepts[0].description).toBe("包里那一份");

    act(() => {
      first.session().writeCardText("concept", "k1", null, "改过的那一份");
    });
    // 屏幕上确实变了——写还是本地的。
    expect(first.session().planWork.concepts[0].description).toBe("改过的那一份");

    // 刷新：卸载再挂载。服务没收到任何写，给回来的还是它自己那一份。
    first.view.unmount();
    const second = await opened();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.every(([, init]) => init?.method === undefined)).toBe(
      true,
    );
    expect(second.session().planWork.concepts[0].description).toBe("包里那一份");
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

/**
 * 空作品包——作者新建的第一个包就长这样。
 *
 * 它曾经会让界面当场白屏：写死的 "c3" 在这里查不到，展开一个 undefined 就崩。
 * 「没有选中」现在是各页都渲染得出来的合法状态。
 */
const emptyWork: Work = {
  title: "还没起名",
  packageName: "untitled",
  revision: 1,
  volumes: [],
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  materials: [],
  revisions: [],
  context: [],
  candidates: [],
  analysis: [],
  thread: [],
};

describe("SessionProvider · 一个还没有卷章的包", () => {
  it("has nothing selected, rather than an id the package does not hold", () => {
    const { session } = held(emptyWork);
    expect(session.chapterId).toBeNull();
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
    expect(screen.getByText("还没有卷章。")).toBeInTheDocument();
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
