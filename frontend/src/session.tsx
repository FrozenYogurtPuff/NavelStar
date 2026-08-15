import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { work } from "./fixture";
import {
  alignBeatRangesToParagraphs,
  remapBeatRangesAfterTextChange,
} from "./manuscript";
import { chapterOf, effectiveTime } from "./model";
import type {
  Beat,
  BeatRangeUpdate,
  BeatTextRange,
  ContextItem,
  PlanPane,
  Surface,
  WorldPane,
} from "./types";

export type Session = {
  surface: Surface;
  chapterId: string;
  beatId: string | null;
  paragraph: number | null;
  planPane: PlanPane;
  lineId: string;
  nodeId: string | null;
  worldPane: WorldPane;
  conceptId: string;
  materialId: string;
  worldTimeId: string | null;
  timeOverride: string | null;
  context: ContextItem[];
  candidateId: string;
  historyOpen: boolean;
  searchOpen: boolean;
  compose: string;
  drafts: Record<string, string>;
  beatsByChapter: Record<string, Beat[]>;
  beatRanges: Record<string, BeatTextRange | null>;
  beatColors: Record<string, string>;
  beatTailFollowing: Record<string, boolean>;
  setSurface: (surface: Surface) => void;
  setChapterId: (id: string) => void;
  setBeatId: (id: string | null) => void;
  setParagraph: (index: number | null) => void;
  setPlanPane: (pane: PlanPane) => void;
  setLineId: (id: string) => void;
  setNodeId: (id: string | null) => void;
  setWorldPane: (pane: WorldPane) => void;
  setConceptId: (id: string) => void;
  setMaterialId: (id: string) => void;
  setWorldTimeId: (id: string | null) => void;
  setTimeOverride: (id: string | null) => void;
  toggleContext: (id: string) => void;
  setCandidateId: (id: string) => void;
  setHistoryOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setCompose: (text: string) => void;
  setDraftText: (chapterId: string, text: string) => void;
  setBeatRanges: (updates: readonly BeatRangeUpdate[]) => void;
  addBeat: (chapterId: string, title: string) => string | null;
  renameBeat: (chapterId: string, beatId: string, title: string) => void;
  setBeatColor: (beatId: string, color: string) => void;
  setBeatTailFollowing: (beatId: string, following: boolean) => void;
};

const SessionContext = createContext<Session | null>(null);

const DEFAULT_BEAT_COLORS = [
  "#5b8def",
  "#3cb371",
  "#d49a18",
  "#d4679a",
  "#8a7ce6",
  "#2aa8a0",
  "#e07a4c",
  "#6b9e3a",
] as const;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [surface, setSurface] = useState<Surface>("write");
  const [chapterId, setChapterId] = useState("c3");
  const [beatId, setBeatId] = useState<string | null>(null);
  const [paragraph, setParagraph] = useState<number | null>(1);
  const [planPane, setPlanPane] = useState<PlanPane>("tree");
  const [lineId, setLineId] = useState("l1");
  const [nodeId, setNodeId] = useState<string | null>("n3");
  const [worldPane, setWorldPane] = useState<WorldPane>("setting");
  const [conceptId, setConceptId] = useState("k1");
  const [materialId, setMaterialId] = useState("m2");
  const [worldTimeId, setWorldTimeId] = useState<string | null>("t3");
  const [timeOverride, setTimeOverride] = useState<string | null>(null);
  const [context, setContext] = useState(work.context);
  const [candidateId, setCandidateId] = useState("v1");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [compose, setCompose] = useState(
    "这一段只写他认得纸，不要写成回忆杀。",
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef<Record<string, string>>({});
  const [beatsByChapter, setBeatsByChapter] = useState<Record<string, Beat[]>>(
    () =>
      Object.fromEntries(
        work.chapters.map((chapter) => [
          chapter.id,
          chapter.beats.map((beat) => ({ ...beat })),
        ]),
      ),
  );
  const beatsByChapterRef = useRef(beatsByChapter);
  const [beatColors, setBeatColors] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      work.chapters.flatMap((chapter) =>
        chapter.beats.map((beat, index) => [
          beat.id,
          DEFAULT_BEAT_COLORS[index % DEFAULT_BEAT_COLORS.length],
        ]),
      ),
    ),
  );
  const [beatTailFollowing, setBeatTailFollowingState] = useState<
    Record<string, boolean>
  >(() =>
    Object.fromEntries(
      work.chapters.flatMap((chapter) =>
        chapter.beats.map((beat, index) => [
          beat.id,
          index === chapter.beats.length - 1,
        ]),
      ),
    ),
  );
  const beatTailFollowingRef = useRef(beatTailFollowing);
  const beatIdSequenceRef = useRef(
    work.chapters.reduce((count, chapter) => count + chapter.beats.length, 0),
  );
  const [beatRanges, setBeatRangesState] = useState<
    Record<string, BeatTextRange | null>
  >(() =>
    Object.fromEntries(
      work.chapters.flatMap((chapter) => {
        const aligned = alignBeatRangesToParagraphs(
          chapter.text,
          chapter.beats,
        );
        const lastBeat = chapter.beats.at(-1);
        if (lastBeat !== undefined) {
          const previousBeat = chapter.beats.at(-2);
          const start =
            aligned[lastBeat.id]?.start ??
            (previousBeat === undefined
              ? 0
              : (aligned[previousBeat.id]?.end ?? chapter.text.length));
          aligned[lastBeat.id] =
            chapter.text.length > start
              ? { start, end: chapter.text.length }
              : null;
        }
        return Object.entries(aligned);
      }),
    ),
  );

  const beatRangesRef = useRef(beatRanges);
  beatsByChapterRef.current = beatsByChapter;
  beatTailFollowingRef.current = beatTailFollowing;
  beatRangesRef.current = beatRanges;

  const value = useMemo<Session>(
    () => ({
      surface,
      chapterId,
      beatId,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      context,
      candidateId,
      historyOpen,
      searchOpen,
      compose,
      drafts,
      beatsByChapter,
      beatRanges,
      beatColors,
      beatTailFollowing,
      setSurface,
      setChapterId,
      setBeatId,
      setParagraph,
      setPlanPane,
      setLineId,
      setNodeId,
      setWorldPane,
      setConceptId,
      setMaterialId,
      setWorldTimeId,
      setTimeOverride,
      toggleContext: (id) =>
        setContext((items) =>
          items.map((item) =>
            item.id === id ? { ...item, included: !item.included } : item,
          ),
        ),
      setCandidateId,
      setHistoryOpen,
      setSearchOpen,
      setCompose,
      setDraftText: (targetChapterId, text) => {
        const chapter = work.chapters.find(
          (item) => item.id === targetChapterId,
        );
        const previousText =
          draftsRef.current[targetChapterId] ?? chapter?.text ?? "";
        draftsRef.current = {
          ...draftsRef.current,
          [targetChapterId]: text,
        };
        setDrafts(draftsRef.current);
        if (chapter !== undefined) {
          const beats = beatsByChapterRef.current[targetChapterId] ?? [];
          setBeatRangesState((current) => {
            const remapped = remapBeatRangesAfterTextChange(
              previousText,
              text,
              beats,
              current,
            );
            const lastBeat = beats.at(-1);
            if (lastBeat !== undefined) {
              if (beatTailFollowingRef.current[lastBeat.id]) {
                const previousBeat = beats.at(-2);
                if (previousBeat !== undefined && text.startsWith(previousText)) {
                  const previousRange = current[previousBeat.id];
                  if (previousRange !== null && previousRange !== undefined) {
                    remapped[previousBeat.id] = {
                      start: Math.min(previousRange.start, text.length),
                      end: Math.min(previousRange.end, text.length),
                    };
                  }
                }
                const start =
                  remapped[lastBeat.id]?.start ??
                  (previousBeat === undefined
                    ? 0
                    : (remapped[previousBeat.id]?.end ?? text.length));
                remapped[lastBeat.id] =
                  text.length > start ? { start, end: text.length } : null;
              } else if (text.startsWith(previousText)) {
                const previousRange = current[lastBeat.id];
                if (previousRange !== null && previousRange !== undefined) {
                  remapped[lastBeat.id] = {
                    start: Math.min(previousRange.start, text.length),
                    end: Math.min(previousRange.end, text.length),
                  };
                }
              }
            }
            return { ...current, ...remapped };
          });
        }
      },
      setBeatRanges: (updates) =>
        setBeatRangesState((current) => ({
          ...current,
          ...Object.fromEntries(
            updates.map((update) => [
              update.beatId,
              update.range !== null &&
              update.range.end > update.range.start
                ? update.range
                : null,
            ]),
          ),
        })),
      addBeat: (targetChapterId, rawTitle) => {
        const title = rawTitle.trim();
        if (title === "") return null;
        const chapter = work.chapters.find(
          (item) => item.id === targetChapterId,
        );
        if (chapter === undefined) return null;
        const currentBeats = beatsByChapterRef.current[targetChapterId] ?? [];
        const previousLast = currentBeats.at(-1);
        const currentText = draftsRef.current[targetChapterId] ?? chapter.text;
        const previousLastRange =
          previousLast === undefined
            ? null
            : beatRangesRef.current[previousLast.id];
        const anchor = previousLastRange?.end ?? currentText.length;
        const id = `b${++beatIdSequenceRef.current}`;
        const nextBeat: Beat = {
          id,
          title,
          start: anchor,
          end: anchor,
        };
        const nextBeats = [...currentBeats, nextBeat];
        beatsByChapterRef.current = {
          ...beatsByChapterRef.current,
          [targetChapterId]: nextBeats,
        };
        setBeatsByChapter(beatsByChapterRef.current);
        setBeatRangesState((current) => ({
          ...current,
          [id]:
            currentText.length > anchor
              ? { start: anchor, end: currentText.length }
              : null,
        }));
        setBeatColors((current) => ({
          ...current,
          [id]: DEFAULT_BEAT_COLORS[
            currentBeats.length % DEFAULT_BEAT_COLORS.length
          ],
        }));
        setBeatTailFollowingState((current) => {
          const next = {
            ...current,
            ...(previousLast === undefined ? {} : { [previousLast.id]: false }),
            [id]: true,
          };
          beatTailFollowingRef.current = next;
          return next;
        });
        return id;
      },
      renameBeat: (targetChapterId, targetBeatId, rawTitle) => {
        const title = rawTitle.trim();
        if (title === "") return;
        const currentBeats = beatsByChapterRef.current[targetChapterId] ?? [];
        const nextBeats = currentBeats.map((beat) =>
          beat.id === targetBeatId ? { ...beat, title } : beat,
        );
        beatsByChapterRef.current = {
          ...beatsByChapterRef.current,
          [targetChapterId]: nextBeats,
        };
        setBeatsByChapter(beatsByChapterRef.current);
      },
      setBeatColor: (targetBeatId, color) =>
        setBeatColors((current) => ({ ...current, [targetBeatId]: color })),
      setBeatTailFollowing: (targetBeatId, following) =>
        setBeatTailFollowingState((current) => {
          const next = { ...current, [targetBeatId]: following };
          beatTailFollowingRef.current = next;
          return next;
        }),
    }),
    [
      surface,
      chapterId,
      beatId,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      context,
      candidateId,
      historyOpen,
      searchOpen,
      compose,
      drafts,
      beatsByChapter,
      beatRanges,
      beatColors,
      beatTailFollowing,
    ],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): Session {
  const value = useContext(SessionContext);
  if (!value) throw new Error("session missing");
  return value;
}

export function useChapter() {
  const session = useSession();
  const fixtureChapter = chapterOf(work, session.chapterId);
  const chapter = {
    ...fixtureChapter,
    beats: session.beatsByChapter[fixtureChapter.id] ?? fixtureChapter.beats,
  };
  const derived = effectiveTime(work, chapter);
  const time =
    session.timeOverride === null
      ? derived
      : {
          id: session.timeOverride || null,
          title:
            work.timePoints.find((point) => point.id === session.timeOverride)
              ?.title ?? "基线",
          source: "本轮覆盖",
        };
  return {
    session,
    chapter,
    text: session.drafts[chapter.id] ?? chapter.text,
    derived,
    time,
  };
}
