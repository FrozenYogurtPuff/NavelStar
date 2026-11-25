import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";
import type { Work } from "./types";

/*
 * 页面自己改了书以后，写入链里那几格的已确认值跟不跟得上（BASECHECK 清点 `worker-out/base-check/inventory.md` 第四节 F1–F5）。
 * 跟不上的那一格：保存带的底稿就是旧的，作者正常打字也会弹「内容已过时」；在 BASECHECK 之前，它已经会让屏幕上的字和书对不上、下一笔把书改回去。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

type Answer = { status: number; body: unknown };
type Sent = { url: string; method: string; body: unknown };

/** 记下每一次请求；`answer` 给出就照它答，没给的一律 200 `{revision: 1}`。 */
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

const chapterOutline = (session: () => Session, id: string) => session().planWork.chapters.find((one) => one.id === id)?.outline;
const volumeOutline = (session: () => Session, id: string) => session().planWork.volumes.find((one) => one.id === id)?.outline;

describe("F1：整本重读（还原、拿回、全书替换、导入……）以后，章纲 / 卷纲那一层跟着换", () => {
  it("这一场改过的章纲、卷纲：重读以后是读回来的那一份；之后一笔不相干的写失败回滚，也不把旧的放回来", async () => {
    const volumeId = work.volumes[0]?.id;
    if (volumeId === undefined) throw new Error("fixture broken: 没有卷");
    const remote: Work = {
      ...work,
      revision: work.revision + 5,
      chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: "还原回来的章纲。" } : one)),
      volumes: work.volumes.map((one) => (one.id === volumeId ? { ...one, outline: "还原回来的卷纲。" } : one)),
    };
    let failRename = false;
    backend((url, method) => {
      if (method === "GET" && url === "/api/work") return { status: 200, body: remote };
      if (failRename && method === "PATCH" && url === "/api/chapters/c1") return { status: 500, body: { error: "http_500", detail: "boom" } };
      return undefined;
    });
    const session = live(work);
    act(() => {
      session().setOutlineText("chapter", "c2", "作者这一场改的章纲。");
      session().setOutlineText("volume", volumeId, "作者这一场改的卷纲。");
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(chapterOutline(session, "c2")).toBe("作者这一场改的章纲。");

    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });
    expect(chapterOutline(session, "c2")).toBe("还原回来的章纲。");
    expect(volumeOutline(session, volumeId)).toBe("还原回来的卷纲。");

    // 已确认值那一层也换了：不相干的一笔失败、整片回滚，放回去的是读回来的那一份，不是重读之前作者改的那一份。
    failRename = true;
    act(() => {
      session().renameChapter("c1", "改个名字");
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(chapterOutline(session, "c2")).toBe("还原回来的章纲。");
    expect(volumeOutline(session, volumeId)).toBe("还原回来的卷纲。");
  });

  it("重读以后再改章纲：发出去的是在读回来那一份上改的字", async () => {
    const remote: Work = { ...work, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: "替换以后的章纲。" } : one)) };
    const spy = backend((url, method) => (method === "GET" && url === "/api/work" ? { status: 200, body: remote } : undefined));
    const session = live(work);
    act(() => {
      session().setOutlineText("chapter", "c2", "替换之前作者改的。");
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    await act(async () => {
      await session().reloadWork();
    });
    // 作者在屏幕上看到的是读回来的那一份，接着它打字。
    act(() => {
      session().setOutlineText("chapter", "c2", `${chapterOutline(session, "c2") ?? ""}补一句。`);
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const puts = traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c2/outline");
    expect((puts.at(-1)?.body as { text?: string } | undefined)?.text).toBe("替换以后的章纲。补一句。");
  });
});

/** 当作后端写成了一条，收这一趟（接书、放开冻住的章）。同 `session.landRemote.test.tsx` 的 `land`。 */
async function land(session: () => Session) {
  const run = session().openRemoteRun();
  run.adopted = 1;
  let landed = false;
  await act(async () => {
    landed = await session().closeRemoteRun(run);
  });
  return landed;
}

/** 一道闸：`release` 之前 `gate` 一直不兑现。 */
function gated() {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

const nodeBody = (session: () => Session, id: string) => session().planWork.nodes.find((one) => one.id === id)?.body;

describe("F2：删章（等 delete-impact 回来那一会儿）里打的字，不许被当成已经存进包里", () => {
  it("等确认那一会儿改的节点正文：删章落定以后接一次书（后端那一份还是旧的），屏幕上还是作者打的那一份", async () => {
    const doomedId = "c3";
    const doomed = work.chapters.find((one) => one.id === doomedId);
    const typedNode = work.nodes[0];
    if (doomed === undefined || typedNode === undefined) throw new Error("fixture broken");
    const touches = (ref: { from: { chapterId: string }; to: { chapterId: string } }) =>
      ref.from.chapterId === doomedId || ref.to.chapterId === doomedId;
    // 后端删掉 c3 之后的那一份书：节点正文还是旧的（作者那一笔还在路上）。
    const remote: Work = {
      ...work,
      revision: work.revision + 2,
      chapters: work.chapters
        .filter((one) => one.id !== doomedId)
        .map((one) => (one.volumeId === doomed.volumeId && one.position > doomed.position ? { ...one, position: one.position - 1 } : one)),
      nodes: work.nodes.map((node) => ({ ...node, textRefs: node.textRefs.filter((ref) => !touches(ref)) })),
    };
    const impact = gated();
    const bodySave = gated();
    backend(async (url, method) => {
      if (method === "GET" && url === `/api/chapters/${doomedId}/delete-impact`) {
        await impact.gate;
        return { status: 200, body: { beats: doomed.beats.length, textRefs: 0, planNodes: 0 } };
      }
      if (method === "DELETE" && url.startsWith(`/api/chapters/${doomedId}`)) {
        return {
          status: 200,
          body: {
            revision: work.revision + 1,
            deleted: [doomedId],
            cleared: {
              textRefs: work.nodes.flatMap((node) => node.textRefs.filter(touches).map((ref) => ref.id)),
              beats: doomed.beats.map((beat) => beat.id),
            },
          },
        };
      }
      if (method === "PATCH" && url === `/api/plan-nodes/${typedNode.id}`) {
        await bodySave.gate;
        return { status: 200, body: { revision: work.revision + 3 } };
      }
      if (method === "GET" && url === "/api/work") return { status: 200, body: remote };
      return undefined;
    });
    const session = live(work);
    let deleting: Promise<unknown> = Promise.resolve();
    act(() => {
      deleting = session().deleteChapter(doomedId, () => true);
    });
    // 删章那一下在等 delete-impact：作者在计划树里接着打字（这一笔排在合并器里，还没进包）。
    const typed = `${typedNode.body}作者等删章确认时补的一句。`;
    act(() => session().updateNode(typedNode.id, { body: typed }));
    await act(async () => {
      impact.release();
      await deleting;
    });
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === doomedId)).toBe(false));
    // 正文那一笔发出去了、还在路上（回包压着）。
    act(() => session().flushAllWrites());
    await land(session);
    expect(nodeBody(session, typedNode.id)).toBe(typed);
    await act(async () => {
      bodySave.release();
      await bodySave.gate;
    });
  });
});

describe("F3：接书读回来的那一份比写入链还旧（读在一笔落库之前、回包在它后面到），不许换上去", () => {
  it("刚存上的章纲：读回来的那一份 revision 比写入链见过的小，就再读一次；屏幕上不翻回旧的", async () => {
    const typed = "作者刚存上的章纲。";
    const stale: Work = { ...work, revision: 40 };
    const fresh: Work = { ...work, revision: 51, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: typed } : one)) };
    let reads = 0;
    backend((url, method) => {
      if (method === "PUT" && url === "/api/chapters/c2/outline") return { status: 200, body: { revision: 50 } };
      if (method === "GET" && url === "/api/work") {
        reads += 1;
        return { status: 200, body: reads === 1 ? stale : fresh };
      }
      return undefined;
    });
    const session = live(work);
    act(() => {
      session().setOutlineText("chapter", "c2", typed);
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(await land(session)).toBe(true);
    expect(chapterOutline(session, "c2")).toBe(typed);
    expect(reads).toBe(2);
    expect(session().planWork.revision).toBe(51);
  });

  it("连读 3 次都还旧：这一次不接（屏幕、已确认值都不动），过一会儿再接一次", async () => {
    const typed = "作者刚存上的章纲。";
    const stale: Work = { ...work, revision: 40 };
    const fresh: Work = { ...work, revision: 51, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: typed } : one)) };
    let reads = 0;
    backend((url, method) => {
      if (method === "PUT" && url === "/api/chapters/c2/outline") return { status: 200, body: { revision: 50 } };
      if (method === "GET" && url === "/api/work") {
        reads += 1;
        return { status: 200, body: reads <= 3 ? stale : fresh };
      }
      return undefined;
    });
    const session = live(work);
    act(() => {
      session().setOutlineText("chapter", "c2", typed);
      session().flushAllWrites();
    });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(await land(session)).toBe(false);
    expect(chapterOutline(session, "c2")).toBe(typed);
    expect(reads).toBe(3);
    // 隔 1 秒再接一次（`LANDING_RETRY_DELAYS[0]`）：这一次读回来的是新的那一份，接上。
    await waitFor(() => expect(session().planWork.revision).toBe(51), { timeout: 3000 });
    expect(reads).toBe(4);
    expect(chapterOutline(session, "c2")).toBe(typed);
  });
});

describe("F5：后端多半已经写了、这一页没接上的那几个出口，过后要接上", () => {
  it("整本重读读不回来（撤回删除那几处不看返回值）：过一会儿接一次书，已确认值跟上", async () => {
    const remote: Work = { ...work, revision: work.revision + 3, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: "撤回删除放回来的章纲。" } : one)) };
    let reads = 0;
    backend((url, method) => {
      if (method === "GET" && url === "/api/work") {
        reads += 1;
        return reads === 1 ? { status: 503, body: { error: "backend_unreachable", detail: "down" } } : { status: 200, body: remote };
      }
      return undefined;
    });
    const session = live(work);
    await act(async () => {
      expect(await session().reloadWork()).toBe(false);
    });
    await waitFor(() => expect(session().planWork.revision).toBe(remote.revision), { timeout: 3000 });
    expect(chapterOutline(session, "c2")).toBe("撤回删除放回来的章纲。");
  });

  it("删时间点对账对不上（后端已经删了）：照旧回滚、说没存上，回滚以后接一次书，屏幕上是书里那一份", async () => {
    const doomed = work.timeNodes.find((one) => one.kind === "point" && !work.timeNodes.some((other) => other.parentId === one.id));
    if (doomed === undefined) throw new Error("fixture broken: 没有能删的时间点");
    const remote: Work = { ...work, revision: work.revision + 2, timeNodes: work.timeNodes.filter((one) => one.id !== doomed.id) };
    backend((url, method) => {
      if (method === "DELETE" && url.startsWith(`/api/time-nodes/${doomed.id}`)) {
        // 后端删了，可回包点名的跟这边数的对不上（对账在后端写完以后才做）。
        return { status: 200, body: { revision: work.revision + 1, deleted: [], cleared: { planNodes: [], textRefs: [], chapters: [], cards: [] } } };
      }
      if (method === "GET" && url === "/api/work") return { status: 200, body: remote };
      return undefined;
    });
    const session = live(work);
    act(() => {
      session().deleteTimeNode(doomed.id);
    });
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    await waitFor(() => expect(session().planWork.timeNodes.some((one) => one.id === doomed.id)).toBe(false));
    expect(session().planWork.revision).toBe(remote.revision);
  });
});
