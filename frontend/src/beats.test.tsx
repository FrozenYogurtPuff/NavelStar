import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { defaultBeatColor } from "./manuscript";
import { SessionProvider, useSession, type Session } from "./session";
import { isUlid } from "./ids";
import type { Beat, Work } from "./types";

const chapterText = () => work.chapters.find((item) => item.id === "c3")!.text;

/**
 * Beats used to keep their colour, tail-following flag and range in three
 * Records beside the session. They live on the beat now; these hold the
 * behaviour that move steady.
 */
function open(seed: Work = work): { session: () => Session; beats: () => Beat[] } {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={seed}>
      <Probe />
    </SessionProvider>,
  );
  const session = () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
  return { session, beats: () => session().beatsByChapter["c3"] ?? [] };
}

describe("beats carry their own placement", () => {
  it("seeds every beat with a colour, a tail flag and a placed range", () => {
    const { beats } = open();
    expect(beats().map((beat) => beat.color)).toEqual([
      defaultBeatColor(0),
      defaultBeatColor(1),
      defaultBeatColor(2),
    ]);
    expect(beats().map((beat) => beat.tailFollowing)).toEqual([
      false,
      false,
      true,
    ]);
    // The last beat runs to the end of the chapter.
    const last = beats().at(-1);
    expect(last?.range?.end).toBe(chapterText().length);
  });

  /**
   * 「跟着文末长」预设了这个节拍已经有一个起点。上一个节拍正跑到章末时，新建的
   * 那个一个字都分不到——`range` 是 `null`，它接不了这一棒，所以**这一棒不交**：
   * 上一个继续跟着长。交出去的话，旧的不再跟、新的又不能跟，作者接着写的字谁都
   * 不认领，而屏幕上还会给那个从没安放过的节拍蹦出一个标记来。
   */
  it("keeps tail-following on the placed beat when the new one has nowhere to sit", () => {
    const { session, beats } = open();
    const previousLast = beats().at(-1)!;
    let id = "";
    act(() => {
      id = session().addBeat("c3", " 新节拍 ") ?? "";
    });
    expect(isUlid(id)).toBe(true);
    const next = beats();
    expect(next).toHaveLength(4);
    expect(next.at(-1)).toMatchObject({
      id,
      title: "新节拍",
      position: 3,
      color: defaultBeatColor(3),
      tailFollowing: false,
    });
    // The previous beat already ran to the end of the chapter, so there is no
    // text left for the new one — an unplaced beat, not a zero-width one.
    expect(previousLast.range?.end).toBe(chapterText().length);
    expect(next.at(-1)?.range).toBeNull();
    // The one that was following keeps following: nothing else can.
    expect(next.at(-2)).toMatchObject({ id: previousLast.id, tailFollowing: true });

    // 作者接着写的字延长的是那个安放好的节拍；没安放的那个一动不动。
    const longer = `${chapterText()}\n\n还没写的一段。`;
    act(() => {
      session().setDraftText("c3", longer);
    });
    expect(beats().at(-2)?.range).toEqual({
      start: previousLast.range!.start,
      end: longer.length,
    });
    expect(beats().at(-1)?.range).toBeNull();
  });

  /**
   * 包里存着的 `tailFollowing` 是**后端给的**——它可能来自这次修复之前存下的包：
   * 一个 `range` 为 `null` 却打着「跟着文末长」旗子的节拍。载入这样一份数据，
   * 它也不许因为作者打字而自己长出位置来。
   *
   * 这一条守的是 `setDraftText` 里那个判据本身。上面两条守的是「谁拿到这面旗」
   * （`fixture` 与 `addBeat`），换过来它们都盖不住这一处：旗子发对了，这个分支
   * 就走不到。
   */
  it("does not place an unplaced beat even when the package says it follows the tail", () => {
    const chapterOne = work.chapters.find((item) => item.id === "c1")!;
    const seeded: Work = {
      ...work,
      chapters: work.chapters.map((chapter) =>
        chapter.id !== "c1"
          ? chapter
          : {
              ...chapter,
              beats: chapter.beats.map((beat) =>
                beat.id === "b2"
                  ? // 「名册」无处可指，包里却说它跟着文末长。
                    { ...beat, range: null, tailFollowing: true }
                  : // 「夜试」故意不跑到章末，后面留一段没人认领的正文——
                    // 那正是旧代码会拿来给「名册」当起点的那一段。
                    {
                      ...beat,
                      range: { start: 0, end: 8 },
                      tailFollowing: false,
                    },
              ),
            },
      ),
    };
    const { session } = open(seeded);
    const held = () => session().beatsByChapter["c1"] ?? [];
    expect(held().at(-1)).toMatchObject({ id: "b2", range: null, tailFollowing: true });

    act(() => {
      session().setDraftText("c1", `${chapterOne.text}又添了一句。`);
    });
    // 没有起点的东西谈不上跟随，所以它还是没有位置。
    expect(held().at(-1)?.range).toBeNull();
  });

  /**
   * **A 的回归测试。** 一个 `range` 为 `null` 的节拍不因为别人打字而获得范围。
   * 这一条用的是第一章：种子给「名册」的范围整个落在正文之外，所以它载入时就是
   * `null`——正是用户截图里的那个节拍。
   */
  it("never places a beat the author has not placed", () => {
    const { session } = open();
    const chapterOne = work.chapters.find((item) => item.id === "c1")!;
    const held = () => session().beatsByChapter["c1"] ?? [];
    // 「名册」载入时无处可指，而「夜试」已经安放好、跟着文末长。
    expect(held().at(-1)).toMatchObject({ id: "b2", range: null });
    expect(held().at(-2)).toMatchObject({ id: "b1", tailFollowing: true });

    const longer = `${chapterOne.text}又添了一句。`;
    act(() => {
      session().setDraftText("c1", longer);
    });
    // 长的是安放好的那个；没安放的那个仍然没有位置。
    expect(held().at(-2)?.range).toEqual({ start: 0, end: longer.length });
    expect(held().at(-1)?.range).toBeNull();
  });

  it("refuses a blank title without touching anything", () => {
    const { session, beats } = open();
    let id: string | null = "x";
    act(() => {
      id = session().addBeat("c3", "   ");
    });
    expect(id).toBeNull();
    expect(beats()).toHaveLength(3);
  });

  it("renames, recolours and re-flags in place", () => {
    const { session, beats } = open();
    act(() => {
      session().renameBeat("c3", "b5", "改名了");
      session().setBeatColor("b5", "#123456");
      session().setBeatTailFollowing("b4", true);
    });
    expect(beats()[1]).toMatchObject({
      id: "b5",
      title: "改名了",
      color: "#123456",
    });
    expect(beats()[0].tailFollowing).toBe(true);
    // Untouched neighbours keep what they had.
    expect(beats()[2].color).toBe(defaultBeatColor(2));
  });

  it("treats an empty range as no range at all", () => {
    const { session, beats } = open();
    act(() => {
      session().setBeatRanges([{ beatId: "b4", range: { start: 5, end: 5 } }]);
    });
    expect(beats()[0].range).toBeNull();

    act(() => {
      session().setBeatRanges([{ beatId: "b4", range: { start: 0, end: 12 } }]);
    });
    expect(beats()[0].range).toEqual({ start: 0, end: 12 });
  });

  it("grows the tail-following beat as the author keeps typing", () => {
    const { session, beats } = open();
    const longer = `${chapterText()}\n\n新的一段落在这里。`;
    act(() => {
      session().setDraftText("c3", longer);
    });
    expect(beats().at(-1)?.range?.end).toBe(longer.length);
    expect(beats().at(-1)?.tailFollowing).toBe(true);
  });
});
