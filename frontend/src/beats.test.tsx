import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { defaultBeatColor } from "./manuscript";
import { SessionProvider, useSession, type Session } from "./session";
import { isUlid } from "./ids";
import type { Beat } from "./types";

const chapterText = () => work.chapters.find((item) => item.id === "c3")!.text;

/**
 * Beats used to keep their colour, tail-following flag and range in three
 * Records beside the session. They live on the beat now; these hold the
 * behaviour that move steady.
 */
function open(): { session: () => Session; beats: () => Beat[] } {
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

  it("hands tail-following to a newly added beat and anchors it at the end", () => {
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
      tailFollowing: true,
    });
    // The one that was following stops.
    expect(next.at(-2)).toMatchObject({ id: previousLast.id, tailFollowing: false });
    // The previous beat already ran to the end of the chapter, so there is no
    // text left for the new one — an unplaced beat, not a zero-width one.
    expect(previousLast.range?.end).toBe(chapterText().length);
    expect(next.at(-1)?.range).toBeNull();

    // It takes the text the author writes next.
    const longer = `${chapterText()}\n\n还没写的一段。`;
    act(() => {
      session().setDraftText("c3", longer);
    });
    expect(beats().at(-1)?.range).toEqual({
      start: previousLast.range!.end,
      end: longer.length,
    });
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
