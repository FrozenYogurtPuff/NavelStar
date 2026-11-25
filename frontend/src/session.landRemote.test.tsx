import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TIME_POINT_GONE } from "./api/writeQueue";
import { work } from "./fixture";
import { SessionProvider, UNSETTLED_BEFORE_REMOTE, useSession, type Session } from "./session";
import type { Work } from "./types";

/*
 * 后端写了书以后把新的那一份接进来（会话的 `landRemoteWork`，采纳搬到后端第 1 批，设计 4.1 第 4 步）：已确认值换成读回来的那一份；屏幕上那一份
 * 三方合并——后端动过的那几格清覆盖层、往返途中作者又改过的那几格留着、别的格一格不碰；后端删掉的章 / 节拍上作者没存的字留在屏幕上（10.2）、指着
 * 它们的保存不再发出去。走的是产品那一条：`openRemoteRun` → `closeRemoteRun`（卡上「应用」名单里的类、一起采纳都从这里收）。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

type Answer = { status: number; body: unknown };
type Sent = { url: string; method: string; body: unknown };

/** 记下每一次请求；`answer` 给出就照它答（可以是要等的），没给的一律 200 `{revision: 1}`。 */
function backend(answer: (url: string, method: string) => Answer | undefined | Promise<Answer | undefined>) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const given = (await answer(url, method)) ?? { status: 200, body: { revision: 1 } };
    return new Response(JSON.stringify(given.body), { status: given.status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

const traffic = (spy: ReturnType<typeof backend>): Sent[] =>
  spy.mock.calls.map(([input, init]) => ({
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  }));

function live(source: Work) {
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

const C3 = work.chapters.find((chapter) => chapter.id === "c3");
if (C3 === undefined) throw new Error("fixture broken: 没有 c3");
const doomed = C3;

/** 后端删掉 c3 之后的那一份书（同 `delete_chapter`：节拍跟着删，两端碰到它的对应正文删掉，同一卷后面的章往前挪一个号）。 */
const withoutC3: Work = {
  ...work,
  revision: work.revision + 1,
  chapters: work.chapters
    .filter((chapter) => chapter.id !== "c3")
    .map((chapter) =>
      chapter.volumeId === doomed.volumeId && chapter.position > doomed.position ? { ...chapter, position: chapter.position - 1 } : chapter,
    ),
  nodes: work.nodes.map((node) => ({
    ...node,
    textRefs: node.textRefs.filter((ref) => ref.from.chapterId !== "c3" && ref.to.chapterId !== "c3"),
  })),
};

const workAnswer = (remote: Work) => (url: string, method: string): Answer | undefined =>
  method === "GET" && url === "/api/work" ? { status: 200, body: remote } : undefined;

/** 当作后端写成了一条，收这一趟（接书、放开冻住的章）。 */
async function land(session: () => Session) {
  const run = session().openRemoteRun();
  run.adopted = 1;
  let landed = false;
  await act(async () => {
    landed = await session().closeRemoteRun(run);
  });
  return landed;
}

describe("接书（landRemoteWork）：已确认值换成读回来的那一份，屏幕上三方合并", () => {
  it("后端删掉的章：章树里没了，节拍、两端碰到它的对应正文一起没了；之后一次不相干的写失败回滚，那一章不回来", async () => {
    const spy = backend((url, method) => {
      if (method === "PATCH" && url === "/api/chapters/c1") return { status: 500, body: { error: "http_500", detail: "boom" } };
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(true);

    expect(await land(session)).toBe(true);
    const ids = () => session().planWork.chapters.map((one) => one.id);
    expect(ids()).not.toContain("c3");
    expect(session().planWork.chapters.flatMap((one) => one.beats.map((beat) => beat.id))).not.toContain("b5");
    expect(session().planWork.nodes.flatMap((node) => node.textRefs).some((ref) => ref.from.chapterId === "c3" || ref.to.chapterId === "c3")).toBe(false);
    expect(session().planWork.revision).toBe(withoutC3.revision);

    // 已确认值也是读回来那一份：不相干的那一笔失败、整片回滚，放回的是删掉之后那一份。
    act(() => session().renameChapter("c1", "改个名字"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(ids()).not.toContain("c3");
    expect(traffic(spy).filter((call) => call.url.startsWith("/api/chapters/c3"))).toEqual([]);
  });

  it("别的格不碰：作者在别的章里还没存的字留在屏幕上，接完照样发出去", async () => {
    const spy = backend(workAnswer(withoutC3));
    const session = live(work);
    const typed = "沈砚入司的那个晚上没有月亮。作者在第一章刚补的一句。";
    act(() => {
      session().setDraftText("c1", typed);
    });

    await land(session);
    expect(session().drafts["c1"]).toBe(typed);
    expect(session().heldDrafts).toEqual({});
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect((traffic(spy).find((call) => call.method === "PUT" && call.url === "/api/chapters/c1/text")?.body as { text?: string } | undefined)?.text).toBe(typed);
  });

  it("后端动过、作者往返途中没动过的那一章：正文换成后端那一份，草稿那一层清掉", async () => {
    const c2 = work.chapters.find((one) => one.id === "c2");
    if (c2 === undefined) throw new Error("fixture broken");
    // revision 比作者那一笔存上时回的大：后端是在那一笔之后写的（BASECHECK F3：读回来的比写入链见过的旧就再读，不换上去）。
    const remote: Work = { ...work, revision: 100, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, text: "后端写进去的第二章。" } : one)) };
    const spy = backend(workAnswer(remote));
    const session = live(work);
    // 这一趟之前打的字已经存进去了（落定），这一趟里没再动它。
    act(() => {
      session().setDraftText("c2", `${c2.text}作者早先补的一句。`);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));

    await land(session);
    expect(session().drafts["c2"]).toBeUndefined();
    expect(session().planWork.chapters.find((one) => one.id === "c2")?.text).toBe("后端写进去的第二章。");
    expect(session().heldDrafts).toEqual({});
    expect(traffic(spy).filter((call) => call.method === "GET" && call.url === "/api/work")).toHaveLength(1);
  });

  it("往返途中作者又在那一章上打过字、还没存：草稿留着，不被接书清掉；那一笔带接书之前那一份当底稿去（BASECHECK，后端才拦得住）", async () => {
    const c2 = work.chapters.find((one) => one.id === "c2");
    if (c2 === undefined) throw new Error("fixture broken");
    const remote: Work = { ...work, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, text: "后端写进去的第二章。" } : one)) };
    const spy = backend(workAnswer(remote));
    const session = live(work);
    const run = session().openRemoteRun();
    run.adopted = 1;
    const typed = "这一趟发出去以后作者在第二章打的字。";
    act(() => {
      session().setDraftText("c2", typed);
    });
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    expect(session().drafts["c2"]).toBe(typed);
    // ~~记进 heldDrafts「屏幕上是你打的那一份；再打字，存进去的就是屏幕上这一份」~~：再存进去就把后端刚写的整章盖掉。现在那一笔钉住接书之前那一份当底稿，
    // 后端那一份已经不是它 → 409 base_changed、交给作者选（`session.baseCheck.test.tsx`、e2e base-check.spec.ts）。
    expect(session().heldDrafts).toEqual({});
    act(() => session().flushAllWrites());
    await waitFor(() => expect(traffic(spy).some((call) => call.method === "PUT" && call.url === "/api/chapters/c2/text")).toBe(true));
    const put = traffic(spy).find((call) => call.method === "PUT" && call.url === "/api/chapters/c2/text");
    expect((put?.body as { base?: { text?: string } } | undefined)?.base?.text).toBe(c2.text);
  });
});

describe("10.2：后端删掉的章 / 节拍上作者没存的字，不许丢", () => {
  it("章：删的那一刻屏幕上那一份留在 heldRemoved（连同包里那一份）；指着它的那一笔保存不再发出去", async () => {
    const spy = backend(workAnswer(withoutC3));
    const session = live(work);
    const typed = `${doomed.text}作者在第三章刚打、还没存的一句。`;
    act(() => {
      session().setDraftText("c3", typed);
    });

    await land(session);
    expect(session().heldRemoved).toEqual([
      expect.objectContaining({ of: "chapter", id: "c3", text: typed, saved: doomed.text, outline: null, by: "author" }),
    ]);
    expect(session().drafts["c3"]).toBeUndefined();

    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(traffic(spy).filter((call) => call.url.startsWith("/api/chapters/c3"))).toEqual([]);
    expect(session().saveStatus).not.toBe("error");
    expect(session().writeError).toBeNull();

    act(() => session().dismissHeldRemoved("c3"));
    expect(session().heldRemoved).toEqual([]);
  });

  it("章：在路上的那一笔回 404——认得出是刚被删掉的，不出失败横条、不重试", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = backend(async (url, method) => {
      if (method === "PUT" && url === "/api/chapters/c3/text") {
        await gate;
        return { status: 404, body: { error: "not_found", detail: "no such chapter" } };
      }
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    const typed = `${doomed.text}那一笔还在路上。`;
    act(() => {
      session().setDraftText("c3", typed);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(traffic(spy).some((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text")).toBe(true));

    await land(session);
    expect(session().heldRemoved).toEqual([expect.objectContaining({ of: "chapter", id: "c3", text: typed })]);
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
    expect(traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text")).toHaveLength(1);
  });

  it("章：那一笔的 404 先于接书回来——等那一次接书认出来，同样不出横条、不重试", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answered404 = false;
    const spy = backend(async (url, method) => {
      if (method === "PUT" && url === "/api/chapters/c3/text") {
        await gate;
        answered404 = true;
        return { status: 404, body: { error: "not_found", detail: "no such chapter" } };
      }
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    act(() => {
      session().setDraftText("c3", `${doomed.text}先回来的那一笔。`);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(traffic(spy).some((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text")).toBe(true));
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(answered404).toBe(true));
    await land(session);
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
    expect(traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text")).toHaveLength(1);
  });

  it("节拍：删掉的节拍上改了没存的名字留在 heldRemoved；那一笔改名不再发出去", async () => {
    const remote: Work = {
      ...work,
      chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, beats: one.beats.filter((beat) => beat.id !== "b5") } : one)),
    };
    const spy = backend(workAnswer(remote));
    const session = live(work);
    act(() => session().renameBeat("c3", "b5", "改了还没存的拍名"));

    await land(session);
    expect(session().heldRemoved).toEqual([
      expect.objectContaining({ of: "beat", id: "b5", title: "改了还没存的拍名", saved: "未拆的信" }),
    ]);
    expect(session().planWork.chapters.find((one) => one.id === "c3")?.beats.map((beat) => beat.id)).not.toContain("b5");
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(traffic(spy).filter((call) => call.url === "/api/beats/b5")).toEqual([]);
    expect(session().writeError).toBeNull();
  });

  it("没改过的那一章 / 那一拍被删掉：什么都不留（没有要拿走的字）", async () => {
    backend(workAnswer(withoutC3));
    const session = live(work);
    await land(session);
    expect(session().heldRemoved).toEqual([]);
  });
});

describe("卡上「应用」名单里的那几类（adoptRemote）", () => {
  const adopted = (itemId: string) => ({
    results: [{ itemId, outcome: "adopted", code: null, why: null, item: null }],
    stoppedAt: null,
    revision: withoutC3.revision,
    historyVersionId: "h1",
  });

  it("有改动没存上：不发，交回「刚才的改动还没存进包里」", async () => {
    const spy = backend((url, method) => {
      if (method === "PUT" && url === "/api/chapters/c1/text") return { status: 500, body: { error: "http_500", detail: "boom" } };
      if (url === "/api/change-items/adopt") return { status: 200, body: adopted("i1") };
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    act(() => {
      session().setDraftText("c1", "没存上的一句。");
    });
    const run = session().openRemoteRun();
    let end: Awaited<ReturnType<Session["adoptRemote"]>> | null = null;
    await act(async () => {
      end = await session().adoptRemote(run, "i1", { outcome: "ready" }, ["c3"], ["i1"]);
    });
    expect(end).toEqual({ sent: false, refusal: { why: UNSETTLED_BEFORE_REMOTE, wait: true } });
    expect(traffic(spy).some((call) => call.url === "/api/change-items/adopt")).toBe(false);
    await act(async () => {
      await session().closeRemoteRun(run);
    });
  });

  it("先落定、冻住碰到的那几章再发（带 seen、batch）；往返途中那一章打不进字；收的时候接书、放开", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = backend(async (url, method) => {
      if (url === "/api/change-items/adopt") {
        await gate;
        return { status: 200, body: adopted("i1") };
      }
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    const run = session().openRemoteRun();
    let sending: Promise<unknown> = Promise.resolve();
    act(() => {
      sending = session().adoptRemote(run, "i1", { outcome: "drifted" }, ["c3"], ["i1", "i2"]);
    });
    await waitFor(() => expect(traffic(spy).some((call) => call.url === "/api/change-items/adopt")).toBe(true));
    expect(traffic(spy).find((call) => call.url === "/api/change-items/adopt")?.body).toEqual({
      itemIds: ["i1"],
      seen: { i1: { outcome: "drifted" } },
      batch: ["i1", "i2"],
    });
    expect(session().frozenChapters["c3"]).toBeDefined();
    let refused: unknown = null;
    act(() => {
      refused = session().setDraftText("c3", "往返途中打的字。");
    });
    expect(refused).toEqual(expect.objectContaining({ wait: true }));
    expect(session().drafts["c3"]).toBeUndefined();

    await act(async () => {
      release();
      await sending;
    });
    expect(run.adopted).toBe(1);
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    expect(session().frozenChapters).toEqual({});
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(false);
  });

  it("后端一条都没写成：不读书，照样放开冻住的章", async () => {
    const spy = backend((url, method) =>
      url === "/api/change-items/adopt"
        ? {
            status: 200,
            body: { results: [{ itemId: "i1", outcome: "refused", code: "not_pending", why: "已经有结论了", item: null }], stoppedAt: 0, revision: 1, historyVersionId: null },
          }
        : workAnswer(withoutC3)(url, method),
    );
    const session = live(work);
    const run = session().openRemoteRun();
    await act(async () => {
      await session().adoptRemote(run, "i1", { outcome: "ready" }, ["c3"], null);
    });
    expect(traffic(spy).find((call) => call.url === "/api/change-items/adopt")?.body).toEqual({ itemIds: ["i1"], seen: { i1: { outcome: "ready" } } });
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    expect(traffic(spy).some((call) => call.url === "/api/work")).toBe(false);
    expect(session().frozenChapters).toEqual({});
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(true);
  });

  /*
    作者自己点「应用」回包丢了（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop 第 3 条；合同 `contracts/auto-stop.json` 的 `authorApplyLost`）：请求发出去了、
    后端可能已经写了书，回包没到（连不上、换网）——`adoptRemote` 回 `sent: false`、不是被拒。~~只看 `run.adopted`~~：那一章删了、屏幕上还在，接着写保存回
    404，等满宽限期挂失败横条。
  */
  it("发出去了、回包丢了（连不上）：交回没回话那一句（不是被拒），收这一趟时照样接一次书——后端已经删了的那一章屏幕上跟着没了", async () => {
    const spy = backend((url, method) => {
      if (url === "/api/change-items/adopt") throw new TypeError("Failed to fetch");
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    const run = session().openRemoteRun();
    let end: Awaited<ReturnType<Session["adoptRemote"]>> | null = null;
    await act(async () => {
      end = await session().adoptRemote(run, "i1", { outcome: "ready" }, ["c3"], null);
    });
    expect(end).toEqual({ sent: false, failure: expect.any(String) as unknown });
    expect(run.adopted).toBe(0);
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    expect(traffic(spy).filter((call) => call.method === "GET" && call.url === "/api/work")).toHaveLength(1);
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(false);
    expect(session().frozenChapters).toEqual({});
  });

  it("被拒（有改动没存上，根本没发出去）不算回包丢了：收的时候不读书", async () => {
    const spy = backend((url, method) => {
      if (method === "PUT" && url === "/api/chapters/c1/text") return { status: 500, body: { error: "http_500", detail: "boom" } };
      return workAnswer(withoutC3)(url, method);
    });
    const session = live(work);
    act(() => {
      session().setDraftText("c1", "没存上的一句。");
    });
    const run = session().openRemoteRun();
    await act(async () => {
      await session().adoptRemote(run, "i1", { outcome: "ready" }, ["c3"], null);
    });
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    expect(traffic(spy).some((call) => call.url === "/api/change-items/adopt")).toBe(false);
    expect(traffic(spy).some((call) => call.url === "/api/work")).toBe(false);
  });
});

/*
 * 收整组 id 的那几笔写（be 探针表：拿着过时的整组发过去——多了后端刚删掉的那一行——一律 422、书不动）。第 1 批 AI 删掉一行时撞得上的两种：
 * - 正文那一笔带的「整章范围」（`PUT /chapters/{id}/text` 的 `beatRanges`，要这一章的全部节拍；BEATUNDO 起和正文一笔，~~正文之后另发 `PUT …/beat-ranges`~~）：
 *   带着旧那一组回 422 `invalid_beat_ranges` 时先只存正文（字落下）、再单发范围，被拒照 `keep` 留在合并器里重发；
 * - 挪动那几种（这里是计划节点的先后，`PUT /story-lines/{id}/node-order`）：失败照写入链的规矩整片回滚。
 * 接书之后的下一笔已经是新的那一组；在路上那一笔各是什么样子，钉在下面（报告里写了为什么）。
 */
describe("整组那几笔：接书之后的下一笔是新的那一组；在路上那一笔回 422 时什么样", () => {
  const withoutB5: Work = {
    ...work,
    chapters: work.chapters.map((one) =>
      one.id === "c3" ? { ...one, beats: one.beats.filter((beat) => beat.id !== "b5").map((beat, position) => ({ ...beat, position })) } : one,
    ),
  };
  const rangeIds = (call: Sent) => ((call.body as { ranges: { beatId: string }[] }).ranges ?? []).map((one) => one.beatId);
  const rangeCalls = (spy: ReturnType<typeof backend>) =>
    traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c3/beat-ranges");
  /** 存正文那一笔带的整组范围（BEATUNDO）：哪几个节拍；没带是 `null`（只存正文那一笔）。 */
  const textRangeIds = (call: Sent): string[] | null => {
    const ranges = (call.body as { beatRanges?: { beatId: string }[] | null }).beatRanges;
    return Array.isArray(ranges) ? ranges.map((one) => one.beatId) : null;
  };
  const textCalls = (spy: ReturnType<typeof backend>) =>
    traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c3/text");

  it("整章范围：后端删了 b5、接完书，作者在这一章再打字——那一组里已经没有 b5", async () => {
    const spy = backend(workAnswer(withoutB5));
    const session = live(work);
    await land(session);
    act(() => {
      session().setDraftText("c3", `${doomed.text}接书之后打的一句。`);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    // 和正文同一笔（BEATUNDO）：那一笔带的整组里已经没有 b5；不另发 beat-ranges。
    expect(textCalls(spy).map(textRangeIds)).toEqual([["b4", "b6"]]);
    expect(rangeCalls(spy)).toEqual([]);
  });

  it("正文连同整章范围在路上（还带着 b5）时后端删了 b5：那一笔回 422（整笔没写）→ 先只存正文，字落下；接完书重发的已经是新的那一组、存上了，横条收掉", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = true;
    // 同后端（合同 `contracts/text-with-ranges.json`）：存正文带的整组不是恰好这一章那几个节拍 → 422 `invalid_beat_ranges`；单发范围那条同一个核法 → 422 `invalid_package`。
    const carriesB5 = (url: string) => {
      const last = traffic(spy).filter((call) => call.method === "PUT" && call.url === url).at(-1);
      if (last === undefined) return false;
      return url.endsWith("/text") ? (textRangeIds(last) ?? []).includes("b5") : rangeIds(last).includes("b5");
    };
    const spy = backend(async (url, method) => {
      if (method === "PUT" && url === "/api/chapters/c3/text") {
        if (held) {
          held = false;
          await gate;
        }
        return carriesB5(url)
          ? { status: 422, body: { error: "invalid_beat_ranges", detail: "beat ranges must contain exactly the chapter beats" } }
          : { status: 200, body: { revision: 3 } };
      }
      if (method === "PUT" && url === "/api/chapters/c3/beat-ranges") {
        return carriesB5(url)
          ? { status: 422, body: { error: "invalid_package", detail: "beat ranges must contain exactly the chapter beats" } }
          : { status: 200, body: { revision: 4 } };
      }
      return workAnswer(withoutB5)(url, method);
    });
    const session = live(work);
    const typed = `${doomed.text}那一笔还在路上。`;
    act(() => {
      session().setDraftText("c3", typed);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(textCalls(spy)).toHaveLength(1));

    await land(session);
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
    const texts = textCalls(spy);
    // 在路上那一笔带着旧那一组；被拒之后紧跟着只存正文的一笔（字先落下）；最后存上的那一笔带的是新那一组。
    expect(textRangeIds(texts[0])).toEqual(["b4", "b5", "b6"]);
    expect(textRangeIds(texts[1])).toBeNull();
    expect(textRangeIds(texts.at(-1) as Sent)).toEqual(["b4", "b6"]);
    // 作者打的字每一趟都带着。
    expect(texts.every((call) => (call.body as { text: string }).text === typed)).toBe(true);
    expect(session().drafts["c3"]).toBe(typed);
  });

  /** 第一条线根上那一组（n1、n3、n6）；后端删掉 n6 之后那一本。 */
  const withoutN6: Work = { ...work, nodes: work.nodes.filter((one) => one.id !== "n6") };
  const orderCalls = (spy: ReturnType<typeof backend>) =>
    traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/story-lines/l1/node-order");

  it("整组挪动：后端删了 n6、接完书，作者再挪——那一组里已经没有 n6", async () => {
    const spy = backend(workAnswer(withoutN6));
    const session = live(work);
    await land(session);
    act(() => {
      session().reorderPlanNode("n3", 0);
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(orderCalls(spy).map((call) => call.body)).toEqual([{ parentId: null, nodeIds: ["n3", "n1"] }]);
  });

  it("整组挪动在路上（还带着 n6）时后端删了 n6：那一笔回 422，照写入链的规矩整片回滚、挂横条、不重试——作者那一次挪动没了，屏幕上是包里那一份", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = backend(async (url, method) => {
      if (method === "PUT" && url === "/api/story-lines/l1/node-order") {
        await gate;
        return { status: 422, body: { error: "invalid_request", detail: "node order must list every sibling exactly once" } };
      }
      return workAnswer(withoutN6)(url, method);
    });
    const session = live(work);
    act(() => {
      session().reorderPlanNode("n3", 0);
    });
    await waitFor(() => expect(orderCalls(spy)).toHaveLength(1));
    await land(session);
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(session().writeError).toContain("服务拒绝了这次写入");
    const roots = () =>
      session()
        .planWork.nodes.filter((one) => one.lineId === "l1" && one.parentId === null)
        .sort((a, b) => a.position - b.position)
        .map((one) => one.id);
    expect(roots()).toEqual(["n1", "n3"]);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(orderCalls(spy)).toHaveLength(1);
  });
});

describe("AI / 替身让后端采纳成了的那几条：接书之前先记成已采纳（adoptedAhead）", () => {
  /*
    接书和清单重读之间那一刻，卡还读成待处理、对着新书找不到它删掉的东西，闪一下「失败」（11-02 量过，main 上没有）。所以先记、再接：接书那一笔
    （`GET /work`）还按在路上时它就得已经在 `adoptedAhead` 里。面板怎么叠在 `adopt-remote.test.tsx`。
  */
  function heldWork(remote: Work) {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = backend(async (url, method) => {
      if (method !== "GET" || url !== "/api/work") return undefined;
      await gate;
      return { status: 200, body: remote };
    });
    return { spy, release: () => release() };
  }
  const reading = (spy: ReturnType<typeof backend>) => traffic(spy).some((call) => call.method === "GET" && call.url === "/api/work");
  const hasC3 = (session: () => Session) => session().planWork.chapters.some((one) => one.id === "c3");

  it("AI（landAiAdoptions）：接书那一笔还在路上时已经记成已采纳；接完照旧在；撤回（undoRemote）就拿掉", async () => {
    const { spy, release } = heldWork(withoutC3);
    const session = live(work);
    expect([...session().adoptedAhead]).toEqual([]);

    act(() => session().landAiAdoptions(["i1"]));
    await waitFor(() => expect(reading(spy)).toBe(true));
    expect([...session().adoptedAhead]).toEqual(["i1"]);
    expect(hasC3(session)).toBe(true);

    await act(async () => {
      release();
    });
    await waitFor(() => expect(hasC3(session)).toBe(false));
    expect([...session().adoptedAhead]).toEqual(["i1"]);

    await act(async () => {
      await session().undoRemote("i1", []);
    });
    expect([...session().adoptedAhead]).toEqual([]);
  });

  it("替身（decideForAuto）：回包里 result.adopted 的那几条接书之前记进来，没成的不记", async () => {
    const { spy, release } = heldWork(withoutC3);
    const session = live(work);

    let tally: Promise<unknown> = Promise.resolve();
    act(() => {
      tally = session().decideForAuto(
        [
          { itemId: "i1", decision: "adopt", result: { adopted: true, why: null } },
          { itemId: "i2", decision: "adopt", result: { adopted: false, why: "这一章已经不在了。" } },
        ],
        () => false,
      );
    });
    await waitFor(() => expect(reading(spy)).toBe(true));
    expect([...session().adoptedAhead]).toEqual(["i1"]);
    expect(hasC3(session)).toBe(true);

    await act(async () => {
      release();
      await tally;
    });
    expect(hasC3(session)).toBe(false);
    expect([...session().adoptedAhead]).toEqual(["i1"]);
  });
});

/**
 * R5（EXP-BATCH7 单 25，单 4 M2 带来的回归）：打字的格子（计划节点、设定卡、关系、时间点……）指着的东西被后端删了，那一笔回 404。~~放回合并器等重发~~：
 * 横条收不掉、关页一直问、导出 / 导入 / 还原 / 切书全被拦。现在写入链扔掉它（`writeQueue.ts` 的 `handleGone`），字进 `heldGone`（外壳上那一块，能复制走），
 * `settleWrites` 没东西可等。四类走的是同一条路（合并器里 keep 那一种回 `not_found`），各打一条；再加一条真那一路：AI 在后端删了、接书拿掉了那一项，
 * 压在防抖里的那一笔冲出去回 404。
 */
describe("R5（单 25）：打字的格子指着的东西被后端删了——那一笔回 404 就扔掉，字摆出来", () => {
  const notFound = { status: 404, body: { error: "not_found", detail: "gone" } };
  /** 关页那一下浏览器问不问：发一次 `beforeunload`，看会话那一层拦没拦（`preventDefault`）。 */
  const leavingAsks = (): boolean => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const cases: { name: string; method: string; path: string; edit: (session: Session) => void; scope: string; text: string }[] = [
    { name: "计划节点摘要", method: "PATCH", path: "/api/plan-nodes/n3", edit: (s) => s.updateNode("n3", { body: "补的一句。" }), scope: "计划树", text: "补的一句。" },
    {
      name: "设定卡正文",
      method: "PUT",
      path: "/api/cards/concept/k1/text",
      edit: (s) => s.writeCardText("concept", "k1", null, "沈砚补的一句。"),
      scope: "设定卡",
      text: "沈砚补的一句。",
    },
    {
      name: "关系卡正文",
      method: "PUT",
      path: "/api/cards/relation/rel1/text",
      edit: (s) => s.writeCardText("relation", "rel1", null, "两人之间补的一句。"),
      scope: "关系卡",
      text: "两人之间补的一句。",
    },
    { name: "时间点名字", method: "PATCH", path: "/api/time-nodes/t1", edit: (s) => s.updateTimeNode("t1", { title: "入司那一夜" }), scope: "时间轴", text: "入司那一夜" },
  ];

  for (const one of cases) {
    it(`${one.name}：那一笔回 404——扔掉、不再发，字进 heldGone，横条说一次，settleWrites 没东西可等、顶栏「已保存」；那一块在时关页问，「知道了」收了以后不问`, async () => {
      const spy = backend((url, method) => (method === one.method && url === one.path ? notFound : undefined));
      const session = live(work);
      act(() => one.edit(session()));
      act(() => session().flushAllWrites());
      await waitFor(() => expect(session().heldGone).toHaveLength(1));
      const [held] = session().heldGone;
      expect(held.label.startsWith(`${one.scope}「`), held.label).toBe(true);
      expect(held.text).toBe(one.text);
      expect(session().writeError).toContain("已经不在书里了");
      expect(session().settleWrites()).toBeNull();
      // 顶栏那颗点回到「已保存」；那一块还在时关页问一声，「知道了」以后不问（作者 11-06 定 B）。
      await waitFor(() => expect(session().saveStatus).toBe("saved"));
      expect(leavingAsks()).toBe(true);
      // 失焦再冲一次：合并器里没有它了，一笔都不再发。
      act(() => session().flushAllWrites());
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });
      expect(traffic(spy).filter((call) => call.url === one.path)).toHaveLength(1);
      act(() => session().dismissHeldGone(held.key));
      expect(session().heldGone).toEqual([]);
      expect(leavingAsks()).toBe(false);
    });
  }

  it("真那一路：AI 在后端删了作者正在打字的那个节点、接书拿掉了它，压在防抖里的那一笔冲出去回 404——字摆出来，settleWrites 没东西可等", async () => {
    const withoutN3: Work = {
      ...work,
      revision: work.revision + 1,
      nodes: work.nodes.filter((node) => node.id !== "n3" && node.parentId !== "n3"),
    };
    backend((url, method) => (method === "PATCH" && url === "/api/plan-nodes/n3" ? notFound : workAnswer(withoutN3)(url, method)));
    const session = live(work);
    act(() => session().updateNode("n3", { body: "AI 删之前补的一句。" }));
    expect(await land(session)).toBe(true);
    expect(session().planWork.nodes.some((node) => node.id === "n3")).toBe(false);
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().heldGone.map((one) => one.text)).toEqual(["AI 删之前补的一句。"]));
    expect(session().settleWrites()).toBeNull();
  });

  it("连不上照旧：不扔、不进 heldGone，字留着等重发", async () => {
    backend((url, method) => (method === "PATCH" && url === "/api/plan-nodes/n3" ? { status: 503, body: { error: "write_busy", detail: "busy" } } : undefined));
    const session = live(work);
    act(() => session().updateNode("n3", { body: "忙的时候补的。" }));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(session().heldGone).toEqual([]);
    expect(session().writeError).toContain("正忙着存别的东西");
    expect(session().writeError).not.toContain("已经不在书里了");
  });
});

/**
 * R6（EXP-BATCH8 单 26，单 25 没盖到的一种）：设定卡 / 关系卡在某一刻的描述正打着字，那个**时间点**（不是卡）被 AI 在后端删了。那一笔回 404
 * `TIME_POINT_GONE`（be `order-be-card-time-gone`；~~422 `constraint_violated`~~：走通用失败、放回合并器，横条收不掉、关页一直问、导出被拦，横条上漏一句
 * 「card time reference must name a time point」）。现在同单 25 那一条：扔掉、字进 `heldGone`，横条和那一块说的是那个时间点（名字是写那一笔时记下的）。
 * 设定卡、关系卡走同一条（`writeCardText` → 合并器里 keep 那一种），各打一条；采纳 / 撤回改描述（`"rollback"`，`VariantAWrite.tsx` 的 `apply.to === "card"`）照旧回滚。
 */
describe("R6（单 26）：卡在某一刻的描述打着字，那个时间点被后端删了——那一笔回 404 就扔掉，横条说是时间点不在了", () => {
  const timeGone = { status: 404, body: { error: TIME_POINT_GONE, detail: "card time reference must name an existing time point" } };
  const leavingAsks = (): boolean => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const cases = [
    { name: "设定卡", kind: "concept", id: "k1", scope: "设定卡", text: "已认出青绫纸。作者补的一句。" },
    { name: "关系卡", kind: "relation", id: "rel1", scope: "关系卡", text: "开始怀疑名册。作者补的一句。" },
  ] as const;

  for (const one of cases) {
    it(`${one.name}「青绫抵司」那一刻的描述：回 404 时间点不在——扔掉、不再发，字进 heldGone（带那一刻），横条说「「青绫抵司」这个时间点已经不在书里了」、没有后端那句英文；settleWrites 没东西可等；「知道了」以后关页不问`, async () => {
      const path = `/api/cards/${one.kind}/${one.id}/text`;
      const spy = backend((url, method) => (method === "PUT" && url === path ? timeGone : undefined));
      const session = live(work);
      act(() => session().writeCardText(one.kind, one.id, "t3", one.text));
      act(() => session().flushAllWrites());
      await waitFor(() => expect(session().heldGone).toHaveLength(1));
      const [held] = session().heldGone;
      expect(held.label.startsWith(`${one.scope}「`), held.label).toBe(true);
      expect(held.text).toBe(one.text);
      expect(held.moment).toEqual({ name: "青绫抵司", cell: "描述" });
      expect(session().writeError).toBe(
        `${held.label}在「青绫抵司」那一刻的描述没地方存了：「青绫抵司」这个时间点已经不在书里了（可能刚被 AI 或在别处删掉），最后打的那几个字存不进去，不再重试。字留在下面，可以复制走。`,
      );
      // 横条上没有「重试保存」（~~重试又 422~~）。
      expect(session().retryWrite).toBeNull();
      expect(session().settleWrites()).toBeNull();
      await waitFor(() => expect(session().saveStatus).toBe("saved"));
      act(() => session().flushAllWrites());
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });
      expect(traffic(spy).filter((call) => call.url === path)).toHaveLength(1);
      expect(leavingAsks()).toBe(true);
      act(() => session().dismissHeldGone(held.key));
      expect(leavingAsks()).toBe(false);
    });
  }

  it("真那一路：AI 删了时间点、接书拿掉了它，压在防抖里的那一笔冲出去回 404——横条照样说得出「青绫抵司」（写那一笔时记下的），字摆出来", async () => {
    const withoutT3: Work = { ...work, revision: work.revision + 1, timeNodes: work.timeNodes.filter((node) => node.id !== "t3") };
    backend((url, method) => (method === "PUT" && url === "/api/cards/concept/k1/text" ? timeGone : workAnswer(withoutT3)(url, method)));
    const session = live(work);
    act(() => session().writeCardText("concept", "k1", "t3", "AI 删之前补的一句。"));
    expect(await land(session)).toBe(true);
    expect(session().planWork.timeNodes.some((node) => node.id === "t3")).toBe(false);
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().heldGone.map((one) => one.text)).toEqual(["AI 删之前补的一句。"]));
    expect(session().writeError).toContain("「青绫抵司」这个时间点已经不在书里了");
    expect(session().settleWrites()).toBeNull();
  });

  it("采纳 / 撤回改描述那一种（rollback）回 404 时间点不在：照旧回滚——那一刻的描述放回原来那一份、不进 heldGone；横条说已还原、没有后端那句英文", async () => {
    backend((url, method) => (method === "PUT" && url === "/api/cards/concept/k1/text" ? timeGone : undefined));
    const session = live(work);
    const before = work.concepts.find((card) => card.id === "k1")?.snapshots.t3;
    const t3Of = () => session().planWork.concepts.find((card) => card.id === "k1")?.snapshots.t3;
    act(() => session().writeCardText("concept", "k1", "t3", "提议里写的那一刻的描述。", "rollback"));
    expect(t3Of()).toBe("提议里写的那一刻的描述。");
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(t3Of()).toBe(before);
    expect(session().heldGone).toEqual([]);
    expect(session().writeError).toContain("刚才的改动已经还原");
    expect(session().writeError).toContain("要写的那个时间点已经不在书里了");
    expect(session().writeError).not.toContain("card time reference");
  });

  it("时间点还在、只是忙：照旧不扔、不进 heldGone，字留着等重发", async () => {
    backend((url, method) => (method === "PUT" && url === "/api/cards/concept/k1/text" ? { status: 503, body: { error: "write_busy", detail: "busy" } } : undefined));
    const session = live(work);
    act(() => session().writeCardText("concept", "k1", "t3", "忙的时候补的。"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(session().heldGone).toEqual([]);
    expect(session().writeError).toContain("正忙着存别的东西");
    expect(session().writeError).not.toContain("这个时间点已经不在书里了");
  });
});

/*
  撤回名单里的一条，回包丢了（单 23 报告「留下的」第 2 条，单子 order-fe-small-leftovers 第 1 条）：`POST /change-items/{id}/undo` 发出去了、后端可能已经撤回了
  （删章那一条撤回 = 那一章放回书里），回包没到。~~直接交回那一句~~：放回来的那一章屏幕上要等下一次接书或刷新。同「应用」回包丢了那一套，照样接一次书。
*/
describe("撤回名单里的一条（undoRemote）：回包丢了", () => {
  /** 后端撤回了删 c3 那一条以后的那一份书：c3 回来了。 */
  const c3Back: Work = { ...work, revision: withoutC3.revision + 1 };

  it("发出去了、回包丢了（连不上）：交回没回话那一句（不是被拒），照样接一次书——后端已经放回来的那一章屏幕上跟着回来", async () => {
    const spy = backend((url, method) => {
      if (url === "/api/change-items/i1/undo") throw new TypeError("Failed to fetch");
      return workAnswer(c3Back)(url, method);
    });
    const session = live(withoutC3);
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(false);
    let end: Awaited<ReturnType<Session["undoRemote"]>> | null = null;
    await act(async () => {
      end = await session().undoRemote("i1", ["c1"]);
    });
    expect(end).toEqual({ sent: false, failure: expect.any(String) as unknown });
    expect(traffic(spy).filter((call) => call.method === "POST" && call.url === "/api/change-items/i1/undo")).toHaveLength(1);
    expect(traffic(spy).filter((call) => call.method === "GET" && call.url === "/api/work")).toHaveLength(1);
    expect(session().planWork.chapters.some((one) => one.id === "c3")).toBe(true);
    expect(session().frozenChapters).toEqual({});
  });

  it("被拒（有改动没存上，根本没发出去）不算回包丢了：不读书", async () => {
    const spy = backend((url, method) => {
      if (method === "PUT" && url === "/api/chapters/c1/text") return { status: 500, body: { error: "http_500", detail: "boom" } };
      return workAnswer(c3Back)(url, method);
    });
    const session = live(withoutC3);
    act(() => {
      session().setDraftText("c1", "没存上的一句。");
    });
    let end: Awaited<ReturnType<Session["undoRemote"]>> | null = null;
    await act(async () => {
      end = await session().undoRemote("i1", ["c1"]);
    });
    expect(end).toEqual({ sent: false, refusal: { why: UNSETTLED_BEFORE_REMOTE, wait: true } });
    expect(traffic(spy).some((call) => call.url === "/api/change-items/i1/undo")).toBe(false);
    expect(traffic(spy).some((call) => call.url === "/api/work")).toBe(false);
  });
});
