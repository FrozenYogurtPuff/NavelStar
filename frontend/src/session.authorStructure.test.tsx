import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chaptersInBookOrder, mergeTargets } from "./chapterSplit";
import { chapterStructureNow, type ChapterStructure } from "./manuscriptStructure";
import { SessionProvider, useSession, type AuthorStructureResult, type AuthorUndoOutcome, type Session } from "./session";
import { chapterStructureOf, manuscriptOf, plannedChapterMerge, plannedChapterSplit, SA_TEXT, splitBook } from "./structureSplit.testkit";
import type { Work } from "./types";

/*
 * 作者自己拆章、合章、撤回一步（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」）——会话那一层（`splitChapterHere` / `mergeChapterWith`（~~`mergeWithNextChapter`~~，作者 11-12 重做）/
 * `undoAuthorStructure`）。书是 `structureSplit.testkit.ts` 那一本：卷「拆章卷」（vs）里雨夜 sA（三拍）、两段 sB、空章 sC。
 * 后端照请求体现算拆完 / 合完的结构回（新章 id 是会话这一头铸的）。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

type Answer = { status: number; body: unknown };
type Sent = { url: string; method: string; body: unknown };

/** 记下每一次请求；`answer` 给出就照它答（可以是要等的），没给的一律 200 `{revision: 1}`。 */
function backend(answer: (url: string, method: string, body: unknown) => Answer | undefined) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const given = answer(url, method, body) ?? { status: 200, body: { revision: 1 } };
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

const book = splitBook();
/** 雨夜那一章正文后面补了一个字（作者打了、还没存）时，后端那一份拆之前的结构。 */
const withText = (text: string): ChapterStructure => {
  const before = chapterStructureOf(book, "sA");
  return { ...before, chapters: before.chapters.map((row) => (row.id === "sA" ? { ...row, text } : row)) };
};
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** 拆章照请求体现算：`before` 是给的那一份，`after` 照拆点、新章 id、新章名拆。 */
const splitAnswer = (before: ChapterStructure) => (url: string, method: string, body: unknown): Answer | undefined => {
  if (method !== "POST" || url !== "/api/chapters/sA/split") return undefined;
  const { newChapterId, offset, newTitle } = body as { newChapterId: string; offset: number; newTitle: string };
  return { status: 200, body: { revision: 5, before, after: plannedChapterSplit(before, offset, newChapterId, newTitle) } };
};
const mergeBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]) as ChapterStructure;
const mergeAnswer = (url: string, method: string): Answer | undefined =>
  method === "POST" && url === "/api/chapters/merge"
    ? { status: 200, body: { revision: 6, before: mergeBefore, after: plannedChapterMerge(mergeBefore, ["sA", "sB"], "sA") } }
    : undefined;

async function split(session: () => Session, offset: number, title: string, expectText: string): Promise<AuthorStructureResult> {
  let result: AuthorStructureResult | null = null;
  await act(async () => {
    result = await session().splitChapterHere("sA", offset, title, expectText);
  });
  if (result === null) throw new Error("splitChapterHere 没交回");
  return result;
}

async function undo(session: () => Session): Promise<AuthorUndoOutcome> {
  let result: AuthorUndoOutcome | null = null;
  await act(async () => {
    result = await session().undoAuthorStructure();
  });
  if (result === null) throw new Error("undoAuthorStructure 没交回");
  return result;
}

const titles = (session: () => Session) =>
  session()
    .planWork.chapters.filter((one) => one.volumeId === "vs")
    .sort((a, b) => a.position - b.position)
    .map((one) => one.title);

describe("作者拆章（splitChapterHere）", () => {
  it("屏幕上还有没存的字：先等它存好（PUT 在前、split 在后），再从拆点拆；新章 id 这一头铸；拆成了记成 authorStructureStep", async () => {
    const typed = `${SA_TEXT}补`;
    const spy = backend(splitAnswer(withText(typed)));
    const session = live(book);
    act(() => session().setDraftText("sA", typed));
    const result = await split(session, 11, "火起", typed);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const calls = traffic(spy);
    const textAt = calls.findIndex((call) => call.method === "PUT" && call.url === "/api/chapters/sA/text");
    const splitAt = calls.findIndex((call) => call.method === "POST" && call.url === "/api/chapters/sA/split");
    expect(textAt, "没存的字那一笔没发").toBeGreaterThan(-1);
    expect(textAt).toBeLessThan(splitAt);
    expect((calls[textAt].body as { text?: string }).text).toBe(typed);
    const body = calls[splitAt].body as { newChapterId: string; offset: number; newTitle: string; newBeatId: string };
    // 每次都带一个新铸的 newBeatId（be 82a1bbd：拆点落在节拍中间时用它拆出「{名}（续）」）。
    expect(body).toEqual({ newChapterId: expect.stringMatching(ULID), offset: 11, newTitle: "火起", newBeatId: expect.stringMatching(ULID) });
    expect(body.newBeatId).not.toBe(body.newChapterId);
    expect(titles(session)).toEqual(["雨夜", "火起", "两段", "空章"]);
    expect(session().authorStructureStep?.kind).toBe("chapterSplit");
  });

  it("没存上（后端忙）就不拆：交回为什么，一笔 split 都不发、什么都不记", async () => {
    const spy = backend((url, method) =>
      method === "PUT" && url === "/api/chapters/sA/text" ? { status: 503, body: { error: "write_busy", detail: "busy" } } : undefined,
    );
    const session = live(book);
    const typed = `${SA_TEXT}补`;
    act(() => session().setDraftText("sA", typed));
    const result = await split(session, 11, "火起", typed);
    expect(result).toEqual({ ok: false, why: expect.stringContaining("还有改动没存上") });
    expect(traffic(spy).some((call) => call.url.endsWith("/split"))).toBe(false);
    expect(session().authorStructureStep).toBeNull();
  });

  it("算拆点以后正文又变了（屏幕上不是那一份了）：不拆，说拆点对不上了", async () => {
    const spy = backend(splitAnswer(withText(SA_TEXT)));
    const session = live(book);
    const result = await split(session, 11, "火起", `${SA_TEXT}算拆点时那一份`);
    expect(result).toEqual({ ok: false, why: expect.stringContaining("拆点对不上了") });
    expect(traffic(spy).some((call) => call.url.endsWith("/split"))).toBe(false);
  });
});

describe("作者合章（mergeChapterWith；作者 11-12 重做，~~mergeWithNextChapter~~）", () => {
  it("与下一章合并：同一卷里留这一章、下一章接在后面：chapterIds 两章按先后、keepChapterId 是这一章；合成了记成 authorStructureStep", async () => {
    const spy = backend(mergeAnswer);
    const session = live(book);
    let result: AuthorStructureResult | null = null;
    await act(async () => {
      result = await session().mergeChapterWith("sA", "next");
    });
    expect((result as AuthorStructureResult | null)?.ok).toBe(true);
    const merge = traffic(spy).find((call) => call.method === "POST" && call.url === "/api/chapters/merge");
    expect(merge?.body).toEqual({ chapterIds: ["sA", "sB"], keepChapterId: "sA" });
    expect(titles(session)).toEqual(["雨夜", "空章"]);
    expect(session().authorStructureStep?.kind).toBe("chapterMerge");
  });

  it("与上一章合并：留前面那一章（上一章），这一章接在它后面：chapterIds [上一章, 这一章]、keepChapterId 是上一章", async () => {
    const spy = backend(mergeAnswer);
    const session = live(book);
    await act(async () => {
      await session().mergeChapterWith("sB", "previous");
    });
    const merge = traffic(spy).find((call) => call.method === "POST" && call.url === "/api/chapters/merge");
    expect(merge?.body).toEqual({ chapterIds: ["sA", "sB"], keepChapterId: "sA" });
    expect(session().authorStructureStep?.kind).toBe("chapterMerge");
  });

  it("卷里第一章「与上一章合并」（上一章在另一卷）：不发，交回为什么", async () => {
    const spy = backend(() => undefined);
    const session = live(book);
    let result: AuthorStructureResult | null = null;
    await act(async () => {
      result = await session().mergeChapterWith("sA", "previous");
    });
    // 「拆章卷」排在样例书那几卷后面：sA 的上一章是前一卷最后一章，在另一卷。
    expect(result).toEqual({ ok: false, why: "上一章在另一卷，不能合并。" });
    expect(traffic(spy).some((call) => call.url.endsWith("/chapters/merge"))).toBe(false);
  });

  it("卷里最后一章「与下一章合并」：不发，交回为什么（全书顺序里的下一章不在这一卷，或者没有下一章）", async () => {
    const spy = backend(() => undefined);
    const session = live(book);
    let result: AuthorStructureResult | null = null;
    await act(async () => {
      result = await session().mergeChapterWith("sC", "next");
    });
    const expected = mergeTargets(chaptersInBookOrder(book), "sC").next;
    expect(expected.ok).toBe(false);
    expect(result).toEqual({ ok: false, why: expected.ok ? "" : expected.why });
    expect(traffic(spy).some((call) => call.url.endsWith("/chapters/merge"))).toBe(false);
  });
});

describe("撤回一步（undoAuthorStructure）", () => {
  const undoAnswer = (status: number, body: unknown) => (url: string, method: string): Answer | undefined =>
    method === "POST" && url === "/api/chapters/structure-undo" ? { status, body } : undefined;

  it("撤回拆章：/chapters/structure-undo 带那一下回包的 before / after（不带 revision）、kind chapterSplit；回包落地，新章没了；这一步收掉", async () => {
    const before = withText(SA_TEXT);
    const spy = backend((url, method, body) => splitAnswer(before)(url, method, body) ?? undoAnswer(200, { revision: 7, restored: before })(url, method));
    const session = live(book);
    const done = await split(session, 11, "火起", SA_TEXT);
    if (!done.ok) throw new Error(done.why);
    const outcome = await undo(session);
    expect(outcome).toMatchObject({ ok: true, outcome: "restored" });
    const sent = traffic(spy).find((call) => call.url === "/api/chapters/structure-undo");
    expect(sent?.body).toEqual({ kind: "chapterSplit", before: done.change.before, after: done.change.after });
    expect(titles(session)).toEqual(["雨夜", "两段", "空章"]);
    expect(session().authorStructureStep).toBeNull();
  });

  it("撤回合章：kind chapterMerge，带那一下的 before / after；两章回来", async () => {
    const spy = backend((url, method) => mergeAnswer(url, method) ?? undoAnswer(200, { revision: 8, restored: mergeBefore })(url, method));
    const session = live(book);
    await act(async () => {
      await session().mergeChapterWith("sA", "next");
    });
    const step = session().authorStructureStep;
    if (step === null) throw new Error("没记下合章那一步");
    const outcome = await undo(session);
    expect(outcome).toMatchObject({ ok: true, outcome: "restored" });
    expect(traffic(spy).find((call) => call.url === "/api/chapters/structure-undo")?.body).toEqual({
      kind: "chapterMerge",
      before: step.change.before,
      after: step.change.after,
    });
    expect(titles(session)).toEqual(["雨夜", "两段", "空章"]);
  });

  it("书在那之后被动过（409 already_modified）：不算保存失败、一笔不落地，交回 modified，这一步收掉", async () => {
    const before = withText(SA_TEXT);
    backend(
      (url, method, body) =>
        splitAnswer(before)(url, method, body) ??
        undoAnswer(409, { error: "already_modified", detail: ["chapter structure changed"] })(url, method),
    );
    const session = live(book);
    const done = await split(session, 11, "火起", SA_TEXT);
    if (!done.ok) throw new Error(done.why);
    const outcome = await undo(session);
    expect(outcome).toMatchObject({ ok: true, outcome: "modified" });
    expect(titles(session)).toEqual(["雨夜", "火起", "两段", "空章"]);
    expect(session().authorStructureStep).toBeNull();
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
  });
});

describe("拆分内容并入下一章（moveTailToNextChapter，作者 11-12，be 82a1bbd）", () => {
  it("全书最后一章：不发，交回为什么（同后端 409 那一句）", async () => {
    const spy = backend(() => undefined);
    const session = live(book);
    const last = chaptersInBookOrder(book).at(-1)!;
    let result: AuthorStructureResult | null = null;
    await act(async () => {
      result = await session().moveTailToNextChapter(last.id, 1, last.text);
    });
    expect(result).toEqual({ ok: false, why: "已是全书最后一章，没有下一章。" });
    expect(traffic(spy).some((call) => call.url.endsWith("/split-into-next"))).toBe(false);
    expect(session().authorStructureStep).toBeNull();
  });
});
