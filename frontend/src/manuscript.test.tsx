import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { UNNAMED_CHAPTER } from "./model";
import { SessionProvider, useSession, type Session } from "./session";
import type { BeatTextRange } from "./types";
import { VariantA } from "./variants/VariantA";
import { PlainTextManuscript } from "./PlainTextManuscript";
import { selectManuscriptRange } from "./test-setup";
import { withoutBase } from "./test-fixtures/withoutBase";

/**
 * 正文与节拍这一片接上写入之后的行为。
 *
 * 这里问的**不是**「本地状态对不对」——那是 `beats.test.tsx` 的事，它一行没改。
 * 这里问的是四件在本地状态上完全看不出来的事：
 *
 *  1. 发出去的**顺序**对不对（正文必须先于范围落库）；
 *  2. 一次拖拽发了**几次**请求；
 *  3. 失败之后作者的字**还在不在**；
 *  4. 结构性变更失败之后屏幕**有没有撒谎**。
 *
 * 所以桩不是「一律回 200」。下面那个假包把 `backend/manuscript.py` 的三条校验
 * 照抄了一遍——范围要落在**已存**正文里、一章的范围要整组给齐、组内不许重叠。
 * 一个一律点头的桩会让「先发正文」这条测试永远绿，无论代码把顺序写成什么样：
 * 那种测试**不可能变红**，也就什么都没守住（`docs/spec/guides/can-this-check-fail.md`）。
 */

type Call = { url: string; method: string; body: Record<string, unknown> | null };
type Range = BeatTextRange | null;
type RangeUpdate = { beatId: string; range: Range };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 后端把 `PackageError` 回成 422 + `invalid_package`，核过真服务。 */
const refused = (detail: string) =>
  json(422, { error: "invalid_package", detail });

/** 越界的那句话与 `_validate_range` 抛的是同一句。 */
function outside(range: Range, textLength: number): string | null {
  if (range === null || range === undefined) return null;
  return range.start < 0 || range.end <= range.start || range.end > textLength
    ? "beat range is outside chapter text"
    : null;
}

function overlapping(updates: readonly RangeUpdate[]): boolean {
  const placed = updates
    .map((item) => item.range)
    .filter((range): range is BeatTextRange => range !== null)
    .sort((a, b) => a.start - b.start);
  return placed.some(
    (range, index) => index > 0 && range.start < placed[index - 1].end,
  );
}

/**
 * 一个记着「包里现在存的是什么」的假服务。
 *
 * 它只知道正文与节拍范围这两样，因为只有这两样之间有顺序依赖——别的写入一律
 * 点头。`fail` 让一条测试挑一种请求让它失败，不挑就全按上面的规则判。
 */
function stubPackage(fail: (call: Call) => Response | null = () => null): Call[] {
  const calls: Call[] = [];
  const texts = new Map(work.chapters.map((item) => [item.id, item.text]));
  const beats = new Map<string, { chapterId: string; range: Range }>();
  work.chapters.forEach((chapter) =>
    chapter.beats.forEach((beat) =>
      beats.set(beat.id, { chapterId: chapter.id, range: beat.range }),
    ),
  );
  let revision = 0;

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
      const forced = fail(call);
      if (forced !== null) return forced;
      revision += 1;
      const accepted = json(200, { revision });

      /** 整组范围按 `limit` 那么长的正文核（同后端 `_validate_ranges`：恰好这一章那几个节拍、不越界、不重叠）；核得过回 `null`。 */
      const rangesRefusal = (chapterId: string, updates: readonly RangeUpdate[], limit: number): string | null => {
        const own = [...beats.entries()]
          .filter(([, held]) => held.chapterId === chapterId)
          .map(([id]) => id)
          .sort();
        const asked = updates.map((item) => item.beatId).sort();
        if (own.join() !== asked.join()) return "beat ranges must contain exactly the chapter beats";
        for (const item of updates) {
          const bad = outside(item.range, limit);
          if (bad !== null) return bad;
        }
        return overlapping(updates) ? "beat ranges must not overlap" : null;
      };

      const stored = /\/api\/chapters\/([^/?]+)\/text$/.exec(call.url);
      if (stored !== null && call.method === "PUT") {
        const chapterId = stored[1];
        const text = String(call.body?.text ?? "");
        /*
          正文连同整组范围（BEATUNDO，合同 `contracts/text-with-ranges.json`）：按**新正文**核，核不过整笔不写（422 `invalid_beat_ranges`），
          核得过正文、范围一起换。不带（或 null）照旧只写正文。
        */
        const withRanges = call.body?.beatRanges;
        if (Array.isArray(withRanges)) {
          const bad = rangesRefusal(chapterId, withRanges as RangeUpdate[], text.length);
          if (bad !== null) return json(422, { error: "invalid_beat_ranges", detail: bad });
          (withRanges as RangeUpdate[]).forEach((item) => beats.set(item.beatId, { chapterId, range: item.range }));
        }
        texts.set(chapterId, text);
        return accepted;
      }

      const group = /\/api\/chapters\/([^/?]+)\/beat-ranges$/.exec(call.url);
      if (group !== null && call.method === "PUT") {
        const chapterId = group[1];
        const updates = (call.body?.ranges ?? []) as RangeUpdate[];
        const bad = rangesRefusal(chapterId, updates, (texts.get(chapterId) ?? "").length);
        if (bad !== null) return refused(bad);
        updates.forEach((item) =>
          beats.set(item.beatId, { chapterId, range: item.range }),
        );
        return accepted;
      }

      const created = /\/api\/chapters\/([^/?]+)\/beats$/.exec(call.url);
      if (created !== null && call.method === "POST") {
        const chapterId = created[1];
        const range = (call.body?.range ?? null) as Range;
        const bad = outside(range, (texts.get(chapterId) ?? "").length);
        if (bad !== null) return refused(bad);
        beats.set(String(call.body?.id), { chapterId, range });
        return accepted;
      }

      return accepted;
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

const chapter3 = work.chapters.find((item) => item.id === "c3")!;
const beatsOf = (session: () => Session) => session().beatsByChapter["c3"] ?? [];
const textOf = (session: () => Session) =>
  session().drafts["c3"] ?? chapter3.text;
const urls = (calls: Call[]) => calls.map((call) => call.url);
const of = (calls: Call[], suffix: string) =>
  calls.filter((call) => call.url.endsWith(suffix));

/**
 * 真的**往包里写**的那些请求。
 *
 * 侧边栏从三格页签改成折叠段落之后，几段一进来就都是摊开的，于是创作页一挂载
 * 「协作」和「正在参考」就各自去拉自己那份东西：`GET /api/settings/model`、这条
 * 脉络的历史，外加 `probeModel` 那次空体 `POST /api/agent/chat`（`transport.ts`：
 * 一次不落库的探测）。`GET /api/change-sets` 也还在：2026-09-09 撤掉的是右栏
 * 「变更清单」那一格，清单面板本身跟着提议卡长在「协作」身体里，一挂上来照样去拉。
 *
 * 那些跟这一节要问的事是两回事——这一节问的自始至终是「作者敲的字有没有落进包里、
 * 什么时候落」，注释里写的也一直是「一个**写**请求都没有」。所以这里把口径写明：
 * 非 GET，且不是对话那条通道。章正文、节拍范围、新建节拍三种写入一条都不会被它
 * 滤掉——真发了一次，这些断言照样红。
 */
const written = (calls: Call[]) =>
  calls.filter(
    (call) => call.method !== "GET" && !call.url.startsWith("/api/agent/"),
  );

/**
 * 把最后一个节拍缩短，让它后面留一段没人认领的正文。
 *
 * 新建的节拍落在「上一个节拍的结尾」到「正文末尾」那一段上；上一个正跑到章末时
 * 它一个字都分不到，`range` 是 `null`，也就接不了「跟着文末长」这一棒。要测交棒
 * 就得先腾出这一段来。
 */
async function leaveRoomAfterTheLastBeat(
  session: () => Session,
  calls: Call[],
) {
  const last = chapter3.beats.at(-1)!;
  act(() =>
    session().setBeatRanges([
      { beatId: last.id, range: { start: last.range!.start, end: last.range!.start + 40 } },
    ]),
  );
  await waitFor(() => expect(of(calls, "/beat-ranges")).toHaveLength(1));
  await waitFor(() => expect(session().saveStatus).toBe("saved"));
}

/** 创作页，光标停在第三章，外加一个能读到 `Session` 的探针。 */
function openWriteSurface(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  goToChapter3();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

/**
 * 树里那一行「第三章 青绫纸」。
 *
 * 认的是章名**那一个节点**：整行的可访问名里还有纲目预览（第一章的章纲就写着「青
 * 绫纸」）和右边那颗「去故事计划改…的章纲」的箭头。限定在左边那棵树里：同一章也可
 * 能正躺在右边的「关联正文」里。
 */
function goToChapter3() {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名「青绫纸」不在一颗按钮里");
  fireEvent.click(row);
}

const editorBox = () => screen.getByRole("textbox", { name: "章节正文" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("正文 · 从真正的编辑器打进去", () => {
  /**
   * 上面那些测试驱的是 `Session` 的变更函数。这一条驱的是**作者手里那个框**：
   * 创作页、第三章、往 contentEditable 里敲字，看请求有没有出去。
   *
   * 它守的是「界面接到 `setDraftText` 上了」这一件事——一整条通路上唯一一段
   * 上面那些测试碰不到、而且断掉之后每一条都还是绿的地方。
   */
  it("在创作页敲字，正文与范围就进了包", async () => {
    const calls = stubPackage();
    render(
      <SessionProvider work={work} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    goToChapter3();

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const typed = `${chapter3.text}\n\n落款那一行还没写。`;
    editor.textContent = typed;
    fireEvent.input(editor);

    // 正文连同整组范围一笔（BEATUNDO，合同 `contracts/text-with-ranges.json`）。~~先正文、后 beat-ranges 两笔~~：两笔中间后端是新正文配旧范围。
    await waitFor(() => expect(urls(written(calls))).toEqual(["/api/chapters/c3/text"]));
    expect(written(calls)[0].body?.text).toBe(typed);
    // 末尾跟随的那个节拍一路长到了新正文的末尾，和正文同一笔落库。
    const sent = written(calls)[0].body?.beatRanges as RangeUpdate[];
    expect(sent.at(-1)?.range?.end).toBe(typed.length);
  });

  /**
   * **离开正文框是一次提交，不是「等计时器想起来」**（规格 2.4）。
   *
   * 这一条把 300ms 那个计时器**冻住**再断言：只泵微任务、一格时间都不推进。
   * 用 `waitFor` 等就分不出「失焦发的」和「防抖自然到点发的」——那样的测试对
   * 「根本没接失焦」这件事是全绿的。
   */
  it("离开正文框就立刻发，不等那 300ms", async () => {
    vi.useFakeTimers();
    try {
      const calls = stubPackage();
      render(
        <SessionProvider work={work} initialSurface="write">
          <VariantA />
        </SessionProvider>,
      );
      goToChapter3();
      const editor = screen.getByRole("textbox", { name: "章节正文" });
      const typed = `${chapter3.text}\n\n写完就走的一句。`;
      editor.textContent = typed;
      fireEvent.input(editor);
      // 还压在防抖里。
      expect(written(calls)).toHaveLength(0);

      fireEvent.blur(editor);
      // 一格时间都不推进，只把微任务放完。
      for (let round = 0; round < 8; round += 1) await act(async () => {});

      // 正文连同整组范围一笔（BEATUNDO）。
      expect(urls(written(calls))).toEqual(["/api/chapters/c3/text"]);
      expect(written(calls)[0].body?.text).toBe(typed);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * **输入法还在组合的时候，什么都不该发生。**
   *
   * 拼音、注音、假名这些输入法在上屏之前，会把候选串一路写进 contentEditable，
   * 每敲一个字母发一次 `input`。那串东西不是作者写下的字。把它当成正文，两件
   * 事会当场出错：节拍范围跟着它一路重算（标记在屏幕上跳），以及——更要紧的
   * ——防抖只有 300 毫秒，组合中一停顿，`ni hv` 这样的半成品就**落进包里**了。
   *
   * 所以这一条把计时器推过整个防抖窗口再断言：不是「还没来得及发」，是**过了
   * 该发的时候也没发**。
   *
   * 标记那一项：屏幕上的节拍标记是从范围算出来的，范围在下面断言了；光标旁那
   * 个标记走的是 `syncSelection`，与这两件事守在同一处，而 jsdom 造不出真的
   * 光标几何（`getClientRects` 全是零），所以这里**不写**一条它永远不会红的
   * 断言去装作测过了。
   */
  it("输入法组合期间不重算、不写盘", async () => {
    vi.useFakeTimers();
    try {
      const calls = stubPackage();
      const session = openWriteSurface();
      const editor = editorBox();
      const before = JSON.stringify(session().beatsByChapter["c3"]);

      fireEvent.compositionStart(editor);
      editor.textContent = `${chapter3.text}ni hv`;
      fireEvent.input(editor);
      // 推过整个防抖窗口——该发的时候到了。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });

      // ① 范围没被那串候选字重算。
      expect(JSON.stringify(session().beatsByChapter["c3"])).toBe(before);
      // ② 一个写请求都没有：半成品没有落进包里。
      expect(written(calls)).toEqual([]);
      // 草稿本身也没被污染——顶栏据此判断「有没有没存的东西」。
      expect(session().drafts["c3"]).toBeUndefined();

      // 上屏之后照常进行。
      const committed = `${chapter3.text}你好`;
      editor.textContent = committed;
      fireEvent.compositionEnd(editor);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });

      expect(urls(written(calls))).toEqual(["/api/chapters/c3/text"]);
      expect(written(calls)[0].body?.text).toBe(committed);
      expect(session().drafts["c3"]).toBe(committed);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("正文 · 打的字进得了包", () => {
  /*
    ~~「一次停顿只发两次：先正文，后整组范围」~~（BEATUNDO，CONTROL 11-11 定 A）：两笔中间那几十毫秒后端是新正文配旧范围（e2e beat-edge:194 满负载下读在中间，
    trace `worker-out/beatundo/net.txt`）。现在一笔：`PUT …/text` 带 `beatRanges`（这一章全部节拍），后端同一个事务写。
  */
  it("一次停顿只发一笔：正文连同整组范围（beatRanges，这一章全部节拍）", async () => {
    const calls = stubPackage();
    const session = open();
    const longer = `${chapter3.text}\n\n雨又落回瓦上。`;
    act(() => session().setDraftText("c3", longer));

    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await waitFor(() => expect(urls(calls)).toEqual(["/api/chapters/c3/text"]));
    expect(calls[0].body?.text).toBe(longer);
    expect((calls[0].body?.beatRanges as RangeUpdate[]).map((item) => item.beatId).sort()).toEqual(chapter3.beats.map((beat) => beat.id).sort());
    expect(session().writeError).toBeNull();
  });

  /**
   * **这一条守的是「一个 job」，不是「碰巧的排队顺序」。**
   *
   * 合并器按 key 的插入顺序出队。作者「先拖节拍再打字」时，出队顺序就和依赖
   * 顺序反了——把正文与范围拆成两条独立的 patch，这里发出去的第一个请求就会是
   * 范围，而范围引用的是刚打出来的那段还没落库的字，假包会当场按
   * `_validate_range` 判它越界。
   */
  it("先拖节拍再打字，还是一笔：正文连同拖过的范围", async () => {
    const calls = stubPackage();
    const session = open();
    const last = chapter3.beats.at(-1)!;
    const longer = `${chapter3.text}还有一句。`;

    act(() =>
      session().setBeatRanges([
        { beatId: last.id, range: { start: last.range!.start, end: chapter3.text.length } },
      ]),
    );
    act(() => session().setDraftText("c3", longer));

    await waitFor(() => expect(calls.length).toBe(1));
    expect(urls(calls)).toEqual(["/api/chapters/c3/text"]);
    // 范围一路长到了新正文的末尾，和正文同一笔、按新正文核，所以没有被判越界。
    const sent = calls[0].body?.beatRanges as RangeUpdate[];
    expect(sent.find((item) => item.beatId === last.id)?.range?.end).toBe(
      longer.length,
    );
    expect(session().writeError).toBeNull();
  });

  it("切到另一章时立刻把压着的正文发出去，不等防抖", async () => {
    const calls = stubPackage();
    const session = open();
    const longer = `${chapter3.text}\n\n临走前补的一句。`;
    act(() => session().setDraftText("c3", longer));
    // 还压在防抖里：这一刻一个请求都还没发。
    expect(calls).toHaveLength(0);

    await act(async () => {
      session().setChapterId("c4");
    });
    expect(urls(calls)).toEqual(["/api/chapters/c3/text"]);
    expect(calls[0].body?.text).toBe(longer);
  });

  /**
   * **这一章是这一场会话里新建出来的，包里本来没有。**
   *
   * 正文那一槽的已确认值是载入时从 `work.chapters` 铺出来的，`createChapter` 只
   * 写卷章那一槽、不给正文这一槽留位置。于是新建章的第一次正文写入回来时，
   * `confirm` 手上那一格是 `undefined`——读它的 `.text` / `.ranges` 就地抛。
   *
   * 抛在哪很要命：它抛在写入链 `submit` 的 `then` 里，而那里只有 `try/finally`。
   * 链自此永久 rejected，**后面每一笔写入都排在一个不会兑现的承诺后面**——作者
   * 接着敲的每一个字，请求一个都不再发出去，顶栏停在「保存中」不动。第一轮的字
   * 进了包，第二轮开始的全部丢失，而屏幕上什么都看不出来。
   *
   * ## 这一条为什么这么断言
   *
   * **只断言「没抛异常」是守不住的。** 把 `submit` 那里补一个吞掉异常的 `catch`，
   * 「不抛」当场成立，可 `confirm` 照旧抛、照旧一格都没推进——那是这个 bug 最坏
   * 的形态：链活着、请求发着，而写入链手里那份「包里现在是什么」永远停在建章
   * 之前。所以这里问两件**只有真修好了才同时成立**的事：
   *
   * 1. 第二轮**真的发出了 PUT**，而且带的是第二轮的字（链没死）；
   * 2. `revision` 走到了服务端给的最新那一号（`confirm` 真的跑完了——它在
   *    `handleSuccess` 里排在 `onRevision` 前面，抛在那儿这一号就永远不来）。
   *
   * 只有第 1 条，吞异常那种改法是绿的；只有第 2 条，链死掉那种改法……也是红的，
   * 但红得说不清是哪一头断的。两条一起，两种形态各被一条钉住。
   */
  it("新建的章连打两轮字，第二轮照样发得出去，也照样被认下来", async () => {
    const calls = stubPackage();
    const session = open();

    let created = "";
    act(() => {
      created = session().createChapter(UNNAMED_CHAPTER, null);
    });
    await waitFor(() => expect(of(calls, "/api/chapters")).toHaveLength(1));

    const textOfChapter = () => of(calls, `/api/chapters/${created}/text`);

    // ① 第一轮。这一轮在坏掉的代码里也是发得出去的——字进了包，然后 confirm 抛。
    const first = "他推开门，海风把桌上的纸吹得翻了个身。";
    act(() => session().setDraftText(created, first));
    await waitFor(() => expect(textOfChapter()).toHaveLength(1));
    expect(textOfChapter()[0].body).toEqual({ text: first });

    // ② 第二轮。链要是在第一轮死了，这一句永远等不到。
    const second = `${first}后来他把门关上了，风就停在窗外。`;
    act(() => session().setDraftText(created, second));
    await waitFor(() => expect(textOfChapter()).toHaveLength(2));
    expect(textOfChapter()[1].body).toEqual({ text: second });

    // ③ 三笔全被认下来了：建章 1、第一轮 2、第二轮 3——假包每点一次头就 +1。
    // `confirm` 抛在 `onRevision` 之前，所以这一号是「那一格真的推进了」的回执。
    await waitFor(() => expect(session().planWork.revision).toBe(3));
    expect(session().writeError).toBeNull();
    expect(session().saveStatus).toBe("saved");
  });
});

/**
 * 章号归系统管：号是**它排第几**算出来的，章名里不许自己带号（作者 2026-09-10
 * 的裁决）。剥这一下 `session` 的每个建章 / 改名口子上都要做一遍——改名那条已经
 * 有测试守着，建章这条没有。
 *
 * **照实说：今天这条到不了。** UI 的调用点（`VariantAWrite.tsx` 的 `createUnnamedChapterIn`）递的是写死
 * 的「未命名」（~~「新的一章」~~ 2026-10-05 起不再用），剥不剥都一样。所以这一条是**防御性的**，钉的是接口的约定而不是
 * 正在漏的洞：`createChapter` 是 session 对外的一个口子，下一个调用点——从 txt
 * 抬头建章、从大纲一次建一叠——递进来的就会是带号的字符串了。
 *
 * 约定没有守卫就只是注释：把 `session.tsx` 里那句 `normalizeChapterTitle(rawTitle)`
 * 换回 `rawTitle.trim()`，2026-09-10 全量 76 files / 2177 tests 一条都不红。
 *
 * 两处都断：本地那一章（作者屏幕上立刻看见的）和发出去的 POST（跨到后端的那份）。
 * 只断本地，剥在发送那一步被绕过去不会有人喊；只断请求，乐观更新那一格漏了也不会。
 */
describe("新建章 · 标题里的号在进系统之前就剥掉", () => {
  it("递「第三章 青绫纸」进去，建出来的那一章叫「青绫纸」", async () => {
    const calls = stubPackage();
    const session = open();

    let created = "";
    act(() => {
      created = session().createChapter("第三章 青绫纸", null);
    });

    const made = session().planWork.chapters.find((one) => one.id === created);
    expect(made?.title).toBe("青绫纸");

    await waitFor(() => expect(of(calls, "/api/chapters")).toHaveLength(1));
    expect(of(calls, "/api/chapters")[0].body).toMatchObject({
      id: created,
      title: "青绫纸",
    });
  });
});

describe("节拍范围 · 拖动是一次写入，不是一帧一次", () => {
  /**
   * `onBeatRangesDraft` 与 `onBeatRangesCommit` 调的是同一个 `setBeatRanges`，
   * 函数自己分不出草稿和落定——**去掉防抖，这一条就变成 21 次请求**。
   */
  it("整场拖拽只发一次请求，最后那一帧赢", async () => {
    const calls = stubPackage();
    const session = open();
    const first = chapter3.beats[0];
    const second = chapter3.beats[1];
    for (let boundary = 10; boundary <= 30; boundary += 1) {
      act(() =>
        session().setBeatRanges([
          { beatId: first.id, range: { start: 0, end: boundary } },
          { beatId: second.id, range: { start: boundary, end: second.range!.end } },
        ]),
      );
    }

    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(urls(calls)).toEqual(["/api/chapters/c3/beat-ranges"]);
    const sent = calls[0].body?.ranges as RangeUpdate[];
    expect(sent.find((item) => item.beatId === first.id)?.range).toEqual({
      start: 0,
      end: 30,
    });
  });

  it("发的是整章的范围，没动过的那些也一起给", async () => {
    const calls = stubPackage();
    const session = open();
    const first = chapter3.beats[0];
    act(() =>
      session().setBeatRanges([
        { beatId: first.id, range: { start: 0, end: 12 } },
        { beatId: chapter3.beats[1].id, range: { start: 12, end: 96 } },
      ]),
    );

    await waitFor(() => expect(calls.length).toBe(1));
    const sent = calls[0].body?.ranges as RangeUpdate[];
    // 假包与后端一样，拿到的不是整章就拒收——所以「只发动过的那几个」在这里是红的。
    expect(sent.map((item) => item.beatId).sort()).toEqual(
      chapter3.beats.map((beat) => beat.id).sort(),
    );
    expect(session().writeError).toBeNull();
  });

  it("清空一个范围发的是 null，不是把它从这一组里漏掉", async () => {
    const calls = stubPackage();
    const session = open();
    act(() =>
      session().setBeatRanges([{ beatId: chapter3.beats[0].id, range: null }]),
    );

    await waitFor(() => expect(calls.length).toBe(1));
    const sent = calls[0].body?.ranges as RangeUpdate[];
    expect(sent).toHaveLength(chapter3.beats.length);
    expect(sent.find((item) => item.beatId === chapter3.beats[0].id)?.range).toBeNull();
    expect(beatsOf(session)[0].range).toBeNull();
  });
});

describe("节拍 · 结构性变更", () => {
  /**
   * 新节拍的 `range.end` 是**当前草稿**的长度，而服务端拿**已存的**正文校验它。
   * 拿掉 `addBeat` 开头那一句 `queue.flush()`，`POST` 就排在正文前面发出去，
   * 假包会按 `_validate_range` 判它越界——新节拍被撤回，横条亮起来。
   */
  it("新建之前先把正文落库，否则新节拍会被判越界", async () => {
    const calls = stubPackage();
    const session = open();
    // 末尾跟随的那个节拍会一路长到正文末尾，新节拍就分不到范围了。先把它关掉，
    // 新节拍才会带着「从上一段之后到当前草稿末尾」这一段进来——那正是要越界的那段。
    act(() => session().setBeatTailFollowing("b6", false));
    const longer = `${chapter3.text}\n\n刚写完还没停手的一段。`;
    act(() => session().setDraftText("c3", longer));
    let id: string | null = null;
    act(() => {
      id = session().addBeat("c3", "新节拍");
    });

    await waitFor(() => expect(of(calls, "/c3/beats").length).toBe(1));
    expect(urls(calls)).toEqual([
      "/api/beats/b6",
      // 正文连同整组范围一笔（BEATUNDO）。
      "/api/chapters/c3/text",
      "/api/chapters/c3/beats",
    ]);
    const posted = of(calls, "/c3/beats")[0];
    expect(posted.body?.id).toBe(id);
    // 新节拍要到的位置比**载入时**那份正文长——正文没先落库，这里就是 422。
    expect((posted.body?.range as Range)?.end).toBe(longer.length);
    expect(longer.length).toBeGreaterThan(chapter3.text.length);
    await waitFor(() => expect(session().writeError).toBeNull());
    expect(beatsOf(session).at(-1)?.id).toBe(id);
  });

  it("建节拍与交棒各发各的：新的跟随末尾，旧的不再跟随", async () => {
    const calls = stubPackage();
    const session = open();
    const previous = chapter3.beats.at(-1)!;
    await leaveRoomAfterTheLastBeat(session, calls);
    act(() => {
      session().addBeat("c3", "南市之后");
    });

    await waitFor(() => expect(of(calls, `/beats/${previous.id}`).length).toBe(1));
    const posted = of(calls, "/c3/beats")[0];
    // 分到了一段正文，所以它接得住这一棒。
    expect(posted.body?.range).not.toBeNull();
    expect(posted.body?.tailFollowing).toBe(true);
    const handover = of(calls, `/beats/${previous.id}`)[0];
    expect(handover.method).toBe("PATCH");
    // 只带自己那一个字段：写入模型是 extra="forbid"。
    expect(handover.body).toEqual({ tailFollowing: false });
  });

  /**
   * 反过来的那一半：上一个节拍正跑到章末，新建的那个一个字都分不到。它接不了
   * 「跟着文末长」这一棒——**所以这一棒不交**，一个 PATCH 都不该发出去。
   */
  it("新节拍分不到正文时，这一棒不交，也不发交棒请求", async () => {
    const calls = stubPackage();
    const session = open();
    const previous = chapter3.beats.at(-1)!;
    act(() => {
      session().addBeat("c3", "还没写的一节");
    });

    await waitFor(() => expect(of(calls, "/c3/beats")).toHaveLength(1));
    expect(of(calls, "/c3/beats")[0].body?.range).toBeNull();
    expect(of(calls, "/c3/beats")[0].body?.tailFollowing).toBe(false);
    expect(of(calls, `/beats/${previous.id}`)).toHaveLength(0);
    // 旗子留在原处，作者接着写的字才有人认领。
    expect(
      beatsOf(session).find((beat) => beat.id === previous.id)?.tailFollowing,
    ).toBe(true);
  });

  /**
   * 结构性变更**一律回滚**（规格 5.1）：半个节拍比没有更糟。`"keep"` 只给
   * `setDraftText` 与 `setBeatRanges` 两处，这一条守的就是那条边界的另一侧。
   */
  it("新建没成，节拍不留在屏幕上", async () => {
    const calls = stubPackage((call) =>
      call.method === "POST" && call.url.endsWith("/beats")
        ? json(409, { error: "duplicate_id", detail: "id already exists" })
        : null,
    );
    const session = open();
    const before = beatsOf(session).length;
    act(() => {
      session().addBeat("c3", "存不进去的节拍");
    });
    expect(beatsOf(session)).toHaveLength(before + 1);

    await waitFor(() => expect(of(calls, "/beats").length).toBe(1));
    await waitFor(() => expect(beatsOf(session)).toHaveLength(before));
    expect(session().writeError).toContain("已经还原");
    expect(session().writeError).toContain("这是程序的 bug");
    expect(session().writeError).not.toContain("id already exists");
    expect(session().saveStatus).toBe("error");
  });

  /**
   * **新建成功、交棒失败，是「看起来失败了其实存了」。**
   *
   * 两个 HTTP 请求没有共同的服务端事务。把它们写成一个 job、只在两步都成的时候
   * 推进已确认值，第二步失败就会把**服务端已经建好**的那个节拍从屏幕上撤掉——包
   * 里有、屏幕上没有，重新载入它自己冒出来。所以两次提交各推进各的：谁成了，谁
   * 就进已确认值。
   */
  it("新建成功、交棒没成时，屏幕上留着的是包里真有的那一份", async () => {
    const previous = chapter3.beats.at(-1)!;
    const calls = stubPackage((call) =>
      call.method === "PATCH" && call.url.endsWith(`/beats/${previous.id}`)
        ? json(503, { error: "backend_unreachable", detail: "" })
        : null,
    );
    const session = open();
    await leaveRoomAfterTheLastBeat(session, calls);
    let id: string | null = null;
    act(() => {
      id = session().addBeat("c3", "南市之后");
    });

    await waitFor(() => expect(session().saveStatus).toBe("error"));
    // POST 成功了，包里就有这个节拍——屏幕上也必须有。
    expect(beatsOf(session).map((beat) => beat.id)).toContain(id);
    // 退回去的只有交棒那一下：旧的那个仍然跟着末尾，和包里一样。
    expect(
      beatsOf(session).find((beat) => beat.id === previous.id)?.tailFollowing,
    ).toBe(true);
    // 不需要补偿删除——已确认值已经把新节拍算进去了。
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    // 新节拍已经在包里，而正文那一槽记的整组范围还是三个——回滚后的对账会把整组
    // 重发一次，把它补齐。
    await waitFor(() => expect(of(calls, "/beat-ranges")).toHaveLength(2));
    const group = of(calls, "/beat-ranges")[1].body?.ranges as RangeUpdate[];
    expect(group.map((item) => item.beatId)).toContain(id);
  });

  it("改名走合并器：一串按键是一次 PATCH，最后那个名字赢", async () => {
    const calls = stubPackage();
    const session = open();
    for (const title of ["未", "未拆", "未拆的信件"]) {
      act(() => session().renameBeat("c3", "b5", title));
    }

    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].url).toBe("/api/beats/b5");
    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].body).toEqual({ title: "未拆的信件" });
  });

  it("换色与末尾跟随立刻发，各自只带自己那个字段", async () => {
    const calls = stubPackage();
    const session = open();
    act(() => session().setBeatColor("b5", "#123456"));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].url).toBe("/api/beats/b5");
    expect(calls[0].body).toEqual({ color: "#123456" });

    act(() => session().setBeatTailFollowing("b4", true));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].body).toEqual({ tailFollowing: true });
  });

  /**
   * 改名是**结构性变更**，判据在规格 5.1：只有「本地状态本身就是作者亲手打进去
   * 的那份劳动」才配 `"keep"`，而一个改到一半的标题不是。没有这一条，给
   * `renameBeat` 错标一个 `failureMode: "keep"` 也全绿。
   */
  // EXP-BATCH2 单 4 · M2（作者 11-03 定 D-3）：节拍名是作者打的字，存不上留在屏幕上、等重试（~~改名没成就把名字改回来~~）。
  // 存不上用的是一次被拒（422）：~~404「no such beat」~~——EXP-BATCH7 单 25 · R5 起，打字那一笔回「找不到」是另一件事（那一拍不在书里了：扔掉、字摆出来，
  // `session.landRemote.test.tsx` 的 R5 那一组），不再是「字留着等重发」。
  it("改名没成：名字留在屏幕上，横条说字还在、没存进去", async () => {
    const calls = stubPackage((call) =>
      call.method === "PATCH" && call.url.endsWith("/beats/b5")
        ? json(422, { error: "invalid_request", detail: "title too long" })
        : null,
    );
    const session = open();
    const before = beatsOf(session)[1].title;
    act(() => session().renameBeat("c3", "b5", "改不进去的名字"));
    expect(beatsOf(session)[1].title).toBe("改不进去的名字");

    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(session().writeError).toContain("服务拒绝了这次写入。"));
    expect(session().writeError).not.toContain("title too long");
    expect(beatsOf(session)[1].title).toBe("改不进去的名字");
    expect(beatsOf(session)[1].title).not.toBe(before);
    expect(session().writeError).toContain("你写的字还在");
    expect(session().writeError).not.toContain("已经还原");
  });

  it("换色没成就换回来", async () => {
    const calls = stubPackage((call) =>
      call.url.endsWith("/beats/b5")
        ? json(404, { error: "not_found", detail: "no such beat" })
        : null,
    );
    const session = open();
    const before = beatsOf(session)[1].color;
    act(() => session().setBeatColor("b5", "#123456"));

    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(beatsOf(session)[1].color).toBe(before));
    expect(session().writeError).toContain("包里已经没有这个对象了");
    expect(session().writeError).not.toContain("no such beat");
  });
});

describe("正文 · 写不进去的时候", () => {
  /**
   * **决策 A2，用户 2026-08-26 批准。** 回滚存在的意义是不让屏幕撒谎；一个一直
   * 挂着「未保存」的顶栏同样不撒谎，而且不销毁作者的劳动。把 `failureMode`
   * 改回默认回滚，这一条立刻变红。
   */
  it("断开后端打字：字留在屏幕上，顶栏说未保存", async () => {
    const calls = stubPackage(() =>
      json(503, { error: "backend_unreachable", detail: "" }),
    );
    const session = open();
    const longer = `${chapter3.text}\n\n后端没起来的时候写的一段。`;
    act(() => session().setDraftText("c3", longer));

    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(textOf(session)).toBe(longer);
    expect(session().writeError).toContain("你写的字还在，没有丢");
    expect(session().writeError).toContain("无法连接本机服务");
    /**
     * **正文没存住就一步也不许往下走。** 范围是拿**已存的**正文长度校验的；
     * 正文失败之后还发范围，服务端拿的就是上一版正文——只看文本、错误句与顶栏
     * 状态的断言，对「失败了还照发」这种写法是全绿的。
     */
    expect(of(calls, "/beat-ranges")).toHaveLength(0);
  });

  /**
   * **F1：`keep` 的保护要在 job 还没轮到发送时就成立。**
   *
   * `writeQueue` 的 `keepFailed` 只有等 keep job **自己发过并失败**才置上。作者
   * 打完字、300ms 还没到就点了一下换色，换色立刻发、立刻失败，回滚就会把还压在
   * 合并器里的正文 job 删掉，再把正文放回已确认值——`keep` 的承诺在这个窗口里
   * 是不成立的。
   */
  it("正文还压在防抖里时别人失败了：字还在，而且照样会发出去", async () => {
    const calls = stubPackage((call) =>
      call.method === "PATCH" && call.url.endsWith("/beats/b5")
        ? json(503, { error: "backend_unreachable", detail: "" })
        : null,
    );
    const session = open();
    const longer = `${chapter3.text}\n\n防抖期间写下的一句。`;
    act(() => {
      session().setDraftText("c3", longer);
      session().setBeatColor("b5", "#123456");
    });

    await waitFor(() => expect(session().saveStatus).toBe("error"));
    // 一、字没有被别人的失败抹掉。
    expect(textOf(session)).toBe(longer);
    // 二、也没有停在「屏幕上有、包里没有、再没人会发它」那个状态。
    await waitFor(() => expect(of(calls, "/c3/text")).toHaveLength(1));
    // 正文连同整组范围一笔（BEATUNDO）：~~另发一笔 beat-ranges~~。
    expect(of(calls, "/c3/text")[0].body?.text).toBe(longer);
    expect(of(calls, "/c3/text")[0].body?.beatRanges).toHaveLength(chapter3.beats.length);
    expect(of(calls, "/beat-ranges")).toHaveLength(0);
  });

  it("范围还压在防抖里时别人失败了：范围还在，而且照样会发出去", async () => {
    const calls = stubPackage((call) =>
      call.method === "PATCH" && call.url.endsWith("/beats/b5")
        ? json(503, { error: "backend_unreachable", detail: "" })
        : null,
    );
    const session = open();
    const dragged = { start: 0, end: 12 };
    act(() => {
      session().setBeatRanges([{ beatId: "b4", range: dragged }]);
      session().setBeatColor("b5", "#123456");
    });

    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(beatsOf(session)[0].range).toEqual(dragged);
    await waitFor(() => expect(of(calls, "/beat-ranges")).toHaveLength(1));
    const sent = of(calls, "/beat-ranges")[0].body?.ranges as RangeUpdate[];
    expect(sent.find((item) => item.beatId === "b4")?.range).toEqual(dragged);
    // 正文一个字没变，重排出来的那一次就不该顺手把整章正文再写一遍。
    expect(of(calls, "/c3/text")).toHaveLength(0);
  });

  /**
   * **F2：`null` 是一个合法的范围，不是「没找到」。**
   *
   * 清空已经成功落库了，磁盘上是 `null`；一次毫不相干的结构失败把屏幕上的范围
   * 变回旧值，屏幕就开始撒谎，而下一次整组写还会把旧值重新写回磁盘。
   */
  it("已经存进去的「清空范围」，不会被后来的结构失败变回旧范围", async () => {
    let colorFails = false;
    const calls = stubPackage((call) =>
      colorFails && call.method === "PATCH" && call.url.endsWith("/beats/b5")
        ? json(503, { error: "backend_unreachable", detail: "" })
        : null,
    );
    const session = open();
    act(() => session().setBeatRanges([{ beatId: "b4", range: null }]));
    await waitFor(() => expect(of(calls, "/beat-ranges")).toHaveLength(1));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(beatsOf(session)[0].range).toBeNull();

    colorFails = true;
    act(() => session().setBeatColor("b5", "#123456"));
    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(beatsOf(session)[0].range).toBeNull();
    // 已经和包里一致了，就不该再排一次多余的重写。
    expect(of(calls, "/beat-ranges")).toHaveLength(1);
  });

  it("留下的那份字会在下一次写入时自己补进去", async () => {
    let down = true;
    const calls = stubPackage(() =>
      down ? json(503, { error: "backend_unreachable", detail: "" }) : null,
    );
    const session = open();
    act(() => session().setDraftText("c3", `${chapter3.text}\n\n第一段。`));
    await waitFor(() => expect(session().saveStatus).toBe("error"));

    down = false;
    const finished = `${chapter3.text}\n\n第一段。第二段。`;
    act(() => session().setDraftText("c3", finished));

    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
    expect(of(calls, "/c3/text").at(-1)?.body?.text).toBe(finished);
    expect(textOf(session)).toBe(finished);
  });

  /**
   * 规格 5.2 第 2 条：**持有 keep 失败的槽，不参与别人触发的回滚。** 否则一次
   * 毫不相干的资料写入失败，会顺手把作者刚敲的正文一起抹掉——那正是 A2 要防的
   * 那件事，只是从另一个门进来。
   */
  it("别的片写入没成，也不会把作者留在屏幕上的字抹掉", async () => {
    stubPackage(() => json(503, { error: "backend_unreachable", detail: "" }));
    const session = open();
    const longer = `${chapter3.text}\n\n和资料无关的一段。`;
    act(() => session().setDraftText("c3", longer));
    await waitFor(() => expect(session().saveStatus).toBe("error"));

    // 资料那一片自己失败一次，触发一次回滚。
    act(() => {
      session().insertMaterial();
    });
    await waitFor(() =>
      expect(session().planWork.materials).toHaveLength(work.materials.length),
    );
    expect(textOf(session)).toBe(longer);
  });

  /**
   * 横条上那一句得说清**是哪一章**没存住——连号一起说。
   *
   * 两头都会坏：`subjectOf`（`api/writeQueue.ts`）碰上空 subject 会把那一截整个
   * 省掉，只剩「正文还没存进包里」，作者连丢的是哪一章都不知道；而只写章名的话，
   * 同名的章分不开——样例书里 c2 与 b2 都叫「名册」。所以这一句走 `chapterLabel`。
   *
   * 变异：`session.tsx` 的 `describe.subject` 换回 `chapter.title` → 这一条红
   * （拿到的是「正文「青绫纸」」，号没了）。
   */
  it("横条上写着是哪一章没存住：「正文「第3章 青绫纸」」", async () => {
    stubPackage(() => json(503, { error: "backend_unreachable", detail: "" }));
    const session = open();
    act(() =>
      session().setDraftText("c3", `${chapter3.text}\n\n没存住的一段。`),
    );

    await waitFor(() => expect(session().saveStatus).toBe("error"));
    expect(session().writeError).toContain("正文「第3章 青绫纸」");
  });
});

/**
 * 光标旁那一半的组合守卫——`syncSelection` 里那一行。
 *
 * 上面那条组合测试驱的是 `onInput`（重算与写盘）。这一条驱的是另一半：组合中
 * **每敲一个字母都会发一次 `keyUp`**，而 `onKeyUp` 直接接的就是 `syncSelection`。
 * 不守住它，光标旁的标记与选区面板会跟着候选串一路跑。
 *
 * 这里直接渲染 `PlainTextManuscript` 而不是整个创作页：守卫在这个组件里，
 * `onSelectionChange` 是它唯一把「我动了光标」说出口的地方。
 */
/**
 * **补上 jsdom 缺的那点几何，否则这条测试问不出任何事。**
 *
 * jsdom 的 `Range` 没有 `getClientRects`，`syncSelection` 一进去就抛——装了
 * 守卫和没装守卫，从外面看都是「什么都没发生」。**不是断言写松了，是被观测的
 * 行为压根没发生。** 那样的负向断言不可能变红，也就什么都没守住
 * （`docs/spec/guides/can-this-check-fail.md`）。补上之后那条路才真的通，
 * 下面第一步的正向对照才立得住——去掉这两行，那一步当场塌。
 */
function withCaretGeometry(run: () => void) {
  const proto = Range.prototype as unknown as {
    getClientRects?: () => DOMRect[];
    getBoundingClientRect?: () => DOMRect;
  };
  const heldRects = proto.getClientRects;
  const heldBox = proto.getBoundingClientRect;
  proto.getClientRects = () => [];
  proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 18);
  try {
    run();
  } finally {
    proto.getClientRects = heldRects;
    proto.getBoundingClientRect = heldBox;
  }
}

function placeCaret(editor: HTMLElement, offset: number) {
  const range = selectManuscriptRange(editor, offset, offset);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

const NO_BANDS: never[] = [];

describe("正文编辑器 · 组合期间不动光标旁的东西", () => {
  it("组合中的每一次按键都不报光标，上屏之后才报", () => {
    withCaretGeometry(() => {
      const seen = vi.fn();
      render(
        <PlainTextManuscript
          chapterKey="c1"
          chapterTitle="第一章"
          text={"第一段。\n\n第二段。"}
          resetSelectionToken={0}
          beatBands={NO_BANDS}
          onTextChange={() => undefined}
          onSelectionChange={seen}
        />,
      );
      const editor = screen.getByRole("textbox", { name: "章节正文" });

      // 正向对照：不在组合中，一次 keyUp 就报出一个光标位置。没有这一步，
      // 下面那句 `not.toHaveBeenCalled()` 可能只是因为这条路根本不通。
      placeCaret(editor, 2);
      seen.mockClear();
      fireEvent.keyUp(editor);
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen.mock.calls[0][0]).toMatchObject({ from: 2, to: 2 });

      // 组合期间：同样的按键，一次都不报。
      seen.mockClear();
      fireEvent.compositionStart(editor);
      placeCaret(editor, 4);
      fireEvent.keyUp(editor);
      fireEvent.keyUp(editor);
      expect(seen).not.toHaveBeenCalled();

      // 上屏那一下把该做的一次做完。
      fireEvent.compositionEnd(editor);
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen.mock.calls[0][0]).toMatchObject({ from: 4, to: 4 });
    });
  });
});

/**
 * ~~打字期间那颗协作 ✦ 彻底不出现。~~
 *
 * ~~作者报的是：写着写着它就贴在光标边上跟着跑。旧实现里 `syncSelection` 一律~~
 * ~~`setMarkerVisible(!hasTextRange)`，而打字每敲一个字都会经 `onInput` 与~~
 * ~~`onKeyUp` 走两趟 `syncSelection`，于是它一直被重新放出来；那 3 秒淡出的~~
 * ~~`useEffect` 又把 `focus` 写进了依赖，光标一动定时器就重排，连续写的时候~~
 * ~~根本走不到 3 秒。~~
 *
 * ~~判据只有一条：**这一次光标移动是不是打字造成的**。不是「距上一次输入过了~~
 * ~~多久」——那是个新的时间阈值，写字的人停顿够久就又会被戳一下。下面第 2 条~~
 * ~~里那句 `advanceTimersByTime(60_000)` 就是钉这一点的：光坐着等，标记不许回来。~~
 *
 * ~~原来那 3 秒淡出是既有行为，原样留着（第 6 条）；`markerHovered` 与 `panelOpen`~~
 * ~~两个豁免一个字没动（第 7 条）。~~
 *
 * 作者 2026-09-12：「取消正文中点击、或选择文本时的小圆点按钮和弹出对话框。」那颗 ✦ 和它开的卡
 * 一起撤了。原来这一族那七条（刻意放置 / 打字推着走 / 方向键 / 鼠标 / 输入法 / 3 秒淡出 / 悬停
 * 豁免）问的那样东西不存在了，一起删掉——不是改绿，是它们守的东西没了。
 *
 * 留下的是反过来那一问：点一个位置、选中一段，正文这一格里**一颗按钮都不长出来**，连藏着的
 * （`aria-hidden`，从前那颗 ✦ 淡出时就是这样挂着的）也没有；选区照旧报上去——报上去的那一份
 * 就是底栏引用条要读的东西。
 */
describe("正文编辑器 · 点一下、选一段，正文上不长东西", () => {
  const TEXT = "第一段。\n\n第二段。";

  function renderEditor(seen: (selection: unknown) => void) {
    render(
      <PlainTextManuscript
        chapterKey="c1"
        chapterTitle="第一章"
        text={TEXT}
        resetSelectionToken={0}
        beatBands={NO_BANDS}
        onTextChange={() => undefined}
        onSelectionChange={seen}
      />,
    );
    return screen.getByRole("textbox", { name: "章节正文" });
  }

  /** 这一格里所有的按钮，连 `aria-hidden` 的一起。没有节拍色带、不在节拍模式，本该一颗都没有。 */
  const anyButton = () => screen.queryAllByRole("button", { hidden: true });

  it("点一个位置：光标报上去，正文上没有 ✦，也没有卡", () => {
    withCaretGeometry(() => {
      const seen = vi.fn();
      const editor = renderEditor(seen);

      fireEvent.pointerDown(editor);
      placeCaret(editor, 2);
      fireEvent.mouseUp(editor);

      // 正向对照：这条路是通的，光标确实报上去了。没有这一句，下面两句空列表可能只是
      // 因为什么都没发生。
      expect(seen).toHaveBeenLastCalledWith({ from: 2, to: 2, text: "", paragraphIndex: 0 });
      expect(anyButton()).toEqual([]);
      expect(screen.queryByLabelText("焦点协作")).toBeNull();
    });
  });

  it("选中一段：选区报上去，正文上没有 ✦，也没有卡", () => {
    withCaretGeometry(() => {
      const seen = vi.fn();
      const editor = renderEditor(seen);
      const range = selectManuscriptRange(editor, 6, 9);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      fireEvent.mouseUp(editor);

      expect(seen).toHaveBeenLastCalledWith({ from: 6, to: 9, text: "第二段", paragraphIndex: 1 });
      expect(anyButton()).toEqual([]);
      expect(screen.queryByLabelText("焦点协作")).toBeNull();
    });
  });
});

/**
 * 段落之间那道空隙（作者 2026-09-20：「现在行间距与段落间距的间距相同，看不出哪一行是
 * 换行，哪一行是 line wrap。」）。
 *
 * **为什么判据是「读计算样式比」而不是量像素**：jsdom 没有排版，两行字到底隔多远这里量
 * 不出来（真浏览器里量到的是段内 43px、跨段 57px，数记在收尾里）。能在这里守住的是那条
 * 关系本身——占位撑出来的高度必须**大于**一行的行盒高，多出来的那一截就是段间距。写死
 * 「57px」的话，谁把行高从 2.15 改成别的，这一条照绿，而屏幕上段落又看不出来了。
 */
describe("正文 · 段与段之间的空隙", () => {
  const THREE = "第一段。\n第二段。\n第三段。";

  function renderText(text: string) {
    render(
      <PlainTextManuscript
        chapterKey="c1"
        chapterTitle="第一章"
        text={text}
        resetSelectionToken={0}
        beatBands={NO_BANDS}
        onTextChange={() => undefined}
      />,
    );
    return screen.getByRole("textbox", { name: "章节正文" });
  }

  const gaps = (editor: HTMLElement) =>
    [...editor.querySelectorAll("[data-paragraph-gap]")] as HTMLElement[];

  it("初次铺文时各段已有间距，无需再扫描一遍占位", () => {
    const scan = vi.spyOn(HTMLElement.prototype, "querySelectorAll");
    try {
      const editor = renderText(THREE);
      expect(scan).not.toHaveBeenCalledWith("[data-paragraph-gap]");
      const spacers = gaps(editor);
      expect(scan).toHaveBeenCalledWith("[data-paragraph-gap]");
      expect(spacers).toHaveLength(2);
      expect(spacers[0].style.height).not.toBe("");
      expect(spacers[1].style.height).toBe(spacers[0].style.height);
    } finally {
      scan.mockRestore();
    }
  });

  it("段间距比行间距大 —— 占位撑出来的高度高过一行的行盒", () => {
    const editor = renderText(THREE);
    const spacer = gaps(editor)[0];
    expect(spacer).toBeDefined();

    // 一行有多高：字号 × 行高，两个都写在编辑器的行内样式上，所以 jsdom 读得到。
    const style = getComputedStyle(editor);
    const lineBox =
      Number.parseFloat(style.fontSize) * Number.parseFloat(style.lineHeight);
    expect(lineBox).toBeGreaterThan(0);

    const spacerHeight = Number.parseFloat(getComputedStyle(spacer).height);

    expect(spacerHeight).toBeGreaterThan(lineBox);
  });

  it("一个 `\\n` 一道，末尾不多一道", () => {
    const editor = renderText(THREE);
    // 两个换行 → 两道空隙。最后一段后面没有换行，也就不该有第三道。
    expect(gaps(editor)).toHaveLength(2);
    // 文字一个字都没多、没少：取字的三条路里 jsdom 认的那一条。
    expect(editor.textContent).toBe(THREE);
  });

  it("同一章里继续输入不遍历整章段距占位，撤销找回的旧占位仍跟随当前排版", () => {
    const show = (text: string) => (
      <PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={text}
        resetSelectionToken={0} beatBands={NO_BANDS} onTextChange={() => undefined} />
    );
    const { rerender } = render(show(THREE));
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const spacer = gaps(editor)[0];
    const height = spacer.style.height;
    const scan = vi.spyOn(editor, "querySelectorAll");
    try {
      editor.lastChild!.textContent += "新";
      fireEvent.input(editor, { inputType: "insertText" });
      rerender(show(THREE + "新"));
      expect(scan).not.toHaveBeenCalledWith("[data-paragraph-gap]");
      expect(spacer.isConnected).toBe(true);
      spacer.style.height = "1px";
      fireEvent.input(editor, { inputType: "historyUndo" });
      expect(spacer.style.height).toBe(height);
    } finally {
      scan.mockRestore();
    }
  });

  it("本来就有空行的地方不补 —— 空行自己已经占掉一整行", () => {
    const editor = renderText("第一段。\n\n第二段。");
    expect(gaps(editor)).toHaveLength(0);
    expect(editor.textContent).toBe("第一段。\n\n第二段。");
  });

  it("读屏器不该念出这个空元素", () => {
    const editor = renderText(THREE);
    expect(gaps(editor)[0]).toHaveAttribute("aria-hidden", "true");
  });
});
