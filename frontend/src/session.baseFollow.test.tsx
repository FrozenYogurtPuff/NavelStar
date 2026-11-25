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
