import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { work as sampleWork } from "./fixture";
import { stressWork } from "./stressFixture";

/**
 * `?fixture=stress` swaps in a few hundred moments so the timeline can be
 * exercised at scale. Dev-only in effect — nothing in the UI links to it.
 */
const work: typeof sampleWork =
  typeof location !== "undefined" &&
  new URLSearchParams(location.search).get("fixture") === "stress"
    ? stressWork
    : sampleWork;
import {
  alignBeatRangesToParagraphs,
  remapBeatRangesAfterTextChange,
} from "./manuscript";
import {
  chapterOf,
  currentStoryTime,
  dissolveTimeFolder,
  insertNodeAt,
  insertTimeNodeAt,
  moveSiblingNode,
  moveTimeNode,
  nodeById,
  planNodeNumberLabel,
  removeNodeSubtree,
  removeTimeSubtree,
  tensedCardById,
  timeSubtreeIds,
} from "./model";
import { defaultMoments } from "./pickers";
import { buildCardEntry } from "./contextList";
import type {
  ContextEntry,
  ContextList,
  ContextSection,
} from "./contextList";
import type {
  Beat,
  BeatRangeUpdate,
  BeatTextRange,
  Concept,
  ContextAddition,
  ContextOverride,
  NarrativePoint,
  NarrativeSpan,
  PlanNode,
  PlanPane,
  Relation,
  SettingView,
  Surface,
  Tensed,
  TextRef,
  TimeNode,
  Work,
  WorldPane,
  WritingTarget,
} from "./types";

export type CardKind = "concept" | "relation";

export type Session = {
  surface: Surface;
  chapterId: string;
  beatId: string | null;
  writingTarget: WritingTarget | null;
  paragraph: number | null;
  planPane: PlanPane;
  lineId: string;
  nodeId: string | null;
  worldPane: WorldPane;
  settingView: SettingView;
  setSettingView: (view: SettingView) => void;
  relationId: string | null;
  setRelationId: (id: string | null) => void;
  conceptId: string;
  materialId: string;
  /**
   * Which moment the world page is reading at. Follows 此刻 until the author
   * dials the rail somewhere else — the page has its own viewing time, but its
   * default is wherever the manuscript is.
   */
  worldTimeId: string | null;
  timeOverride: string | null;
  /**
   * What the author changed about the 上下文清单, by entry id — and nothing
   * else. See `ContextOverride`: the list itself is rebuilt from the caret on
   * every render, so untouched entries keep following the manuscript forward.
   */
  contextOverrides: Record<string, ContextOverride>;
  /** 📌 — entries added by hand, in the order they were added. */
  contextAdditions: ContextAddition[];
  candidateId: string;
  historyOpen: boolean;
  searchOpen: boolean;
  compose: string;
  drafts: Record<string, string>;
  planWork: Work;
  /**
   * 此刻 — which story time applies where the author is writing. Derived from
   * the caret, not stored: the world page reads it so that opening a card
   * lands on the version the manuscript is actually using.
   */
  nowTimeId: string | null;
  planFocusId: string | null;
  beatsByChapter: Record<string, Beat[]>;
  beatRanges: Record<string, BeatTextRange | null>;
  beatColors: Record<string, string>;
  beatTailFollowing: Record<string, boolean>;
  setSurface: (surface: Surface) => void;
  setChapterId: (id: string) => void;
  setBeatId: (id: string | null) => void;
  openWritingAt: (point: NarrativePoint) => void;
  clearWritingTarget: () => void;
  setParagraph: (index: number | null) => void;
  setPlanPane: (pane: PlanPane) => void;
  setLineId: (id: string) => void;
  setNodeId: (id: string | null) => void;
  setWorldPane: (pane: WorldPane) => void;
  setConceptId: (id: string) => void;
  setMaterialId: (id: string) => void;
  setWorldTimeId: (id: string | null) => void;
  setTimeOverride: (id: string | null) => void;

  /** ☑ — tick or untick one entry, against whatever the default says. */
  setContextIncluded: (id: string, included: boolean) => void;
  /** The author's one line under an entry. Empty clears the override. */
  setContextNote: (id: string, note: string) => void;
  /** Which moments a card is taken at. */
  setContextMoments: (id: string, moments: (string | null)[]) => void;
  /** ⟲ — put one automatic entry's version choice back to the default. */
  clearContextMoments: (id: string) => void;
  /** ＋ 加入其他… — `seed` carries the picker's result and any prefilled note. */
  addContextEntry: (entry: ContextAddition, seed?: ContextOverride) => void;
  /** ✕ — drop a hand-added entry and everything written on it. */
  removeContextEntry: (id: string) => void;
  /** 重置 — back to the purely automatic list. */
  resetContext: () => void;

  setCandidateId: (id: string) => void;
  setHistoryOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setCompose: (text: string) => void;
  setPlanFocus: (id: string | null) => void;
  insertPlanNode: (lineId: string, parentId: string | null, position: number) => string;
  ensureChildAndDrill: (nodeId: string) => string;
  reorderPlanNode: (nodeId: string, targetSlot: number) => void;
  deletePlanNode: (nodeId: string) => void;
  updateNode: (nodeId: string, patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>) => void;
  addTextRef: (nodeId: string, span: NarrativeSpan) => string;
  updateTextRef: (nodeId: string, refId: string, patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>) => void;
  removeTextRef: (nodeId: string, refId: string) => void;
  setDraftText: (chapterId: string, text: string) => void;
  setBeatRanges: (updates: readonly BeatRangeUpdate[]) => void;
  addBeat: (chapterId: string, title: string) => string | null;
  renameBeat: (chapterId: string, beatId: string, title: string) => void;
  setBeatColor: (beatId: string, color: string) => void;
  setBeatTailFollowing: (beatId: string, following: boolean) => void;
  insertTimeNode: (kind: TimeNode["kind"], parentId: string | null, position: number) => string;
  updateTimeNode: (id: string, patch: Partial<Pick<TimeNode, "title" | "description">>) => void;
  relocateTimeNode: (id: string, targetParentId: string | null, targetPosition: number) => void;
  insertTimeNodeAfter: (afterId: string | null) => string;
  dissolveFolder: (id: string) => void;
  deleteTimeNode: (id: string) => void;

  /**
   * Concepts and relations share one set of writes. `project()` exists once in
   * the model for the same reason: two copies of a mechanism become two
   * mechanisms.
   */
  insertConcept: () => string;
  updateConcept: (id: string, patch: Partial<Pick<Concept, "title" | "type">>) => void;
  deleteConcept: (id: string) => void;
  insertRelation: (aId: string, bId: string) => string;
  updateRelation: (id: string, patch: Partial<Pick<Relation, "type" | "directed">>) => void;
  deleteRelation: (id: string) => void;
  /** Writes 初始 when `timeId` is null, otherwise that moment's own version. */
  writeCardText: (kind: CardKind, id: string, timeId: string | null, text: string) => void;
  /** Drops one moment's version so the card inherits the earlier one again. */
  clearCardVersion: (kind: CardKind, id: string, timeId: string) => void;
  setCardExistence: (
    kind: CardKind,
    id: string,
    patch: Partial<Pick<Tensed, "existsFrom" | "existsUntil">>,
  ) => void;

  timeNodeId: string | null;
  setTimeNodeId: (id: string | null) => void;
};

const SessionContext = createContext<Session | null>(null);

/** Drops a key rather than setting it to undefined — an override map with a
 * key in it is「改过」, whatever the value. */
function withoutKey<T>(held: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _dropped, ...rest } = held;
  return rest;
}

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

export function SessionProvider({
  children,
  initialSurface = "write",
  initialNodes,
}: {
  children: ReactNode;
  initialSurface?: Surface;
  /**
   * Seeds the plan tree with something other than the fixture. The fixture is
   * a coherent sample and should stay that way, so states it deliberately does
   * not contain — chiefly contradictory time marks — are set up here instead.
   */
  initialNodes?: readonly PlanNode[];
}) {
  const [surface, setSurface] = useState<Surface>(initialSurface);
  const [chapterId, setChapterId] = useState("c3");
  const [beatId, setBeatId] = useState<string | null>(null);
  const [writingTarget, setWritingTarget] = useState<WritingTarget | null>(null);
  const writingTargetSequenceRef = useRef(0);
  const [paragraph, setParagraph] = useState<number | null>(1);
  const [planPane, setPlanPane] = useState<PlanPane>("tree");
  const [lineId, setLineId] = useState("l1");
  const [nodeId, setNodeId] = useState<string | null>("n3");
  const [worldPane, setWorldPane] = useState<WorldPane>("setting");
  const [settingView, setSettingView] = useState<SettingView>("concept");
  const [relationId, setRelationId] = useState<string | null>("rel1");
  const [conceptId, setConceptId] = useState("k1");
  const [materialId, setMaterialId] = useState("m2");
  // `undefined` — still following 此刻 — is not the same as `null`, which is a
  // moment the author can genuinely be looking at (初始). Hence the third state
  // rather than seeding this with 此刻 once at mount and letting it go stale.
  const [worldTimeOverride, setWorldTimeOverride] = useState<
    string | null | undefined
  >(undefined);
  const [timeOverride, setTimeOverride] = useState<string | null>(null);
  const [contextOverrides, setContextOverrides] = useState<
    Record<string, ContextOverride>
  >({});
  const [contextAdditions, setContextAdditions] = useState<ContextAddition[]>(
    [],
  );
  const [candidateId, setCandidateId] = useState("v1");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [compose, setCompose] = useState(
    "这一段只写他认得纸，不要写成回忆杀。",
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [nodes, setNodesState] = useState<PlanNode[]>(() =>
    (initialNodes ?? work.nodes).map((node) => ({
      ...node,
      textRefs: node.textRefs.map((ref) => ({
        ...ref,
        from: { ...ref.from },
        to: { ...ref.to },
      })),
    })),
  );
  const nodesRef = useRef(nodes);
  const [timeNodes, setTimeNodesState] = useState<TimeNode[]>(() =>
    work.timeNodes.map((node) => ({ ...node })),
  );
  const timeNodesRef = useRef(timeNodes);
  const [concepts, setConceptsState] = useState<Concept[]>(() =>
    work.concepts.map((card) => ({ ...card, snapshots: { ...card.snapshots } })),
  );
  const conceptsRef = useRef(concepts);
  const [relations, setRelationsState] = useState<Relation[]>(() =>
    work.relations.map((card) => ({ ...card, snapshots: { ...card.snapshots } })),
  );
  const relationsRef = useRef(relations);
  const cardSequenceRef = useRef(work.concepts.length + work.relations.length);
  // Overrides only for chapters the author has re-pinned; anything absent
  // falls through to the fixture value.
  const [chapterTimePoints, setChapterTimePoints] = useState<
    Record<string, string | null>
  >({});
  const timeNodeSequenceRef = useRef(work.timeNodes.length);
  const [planFocusId, setPlanFocusId] = useState<string | null>(null);
  // The timeline page's own viewing time. Which row is selected *is* that
  // viewing time — a page holding both would be showing two moments at once —
  // so it carries the same three states as the world page: `undefined` follows
  // 此刻, `null` is nothing selected, a string is the row the author chose.
  const [timelineNodeOverride, setTimelineNodeOverride] = useState<
    string | null | undefined
  >(undefined);
  const planNodeSequenceRef = useRef(work.nodes.length);
  const textRefSequenceRef = useRef(
    work.nodes.reduce((count, node) => count + node.textRefs.length, 0),
  );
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
  nodesRef.current = nodes;
  timeNodesRef.current = timeNodes;
  beatsByChapterRef.current = beatsByChapter;
  beatTailFollowingRef.current = beatTailFollowing;
  beatRangesRef.current = beatRanges;

  const planWork = useMemo<Work>(
    () => ({
      ...work,
      nodes,
      timeNodes,
      concepts,
      relations,
      chapters: work.chapters.map((chapter) => ({
        ...chapter,
        beats: beatsByChapter[chapter.id] ?? chapter.beats,
        timePointId:
          chapter.id in chapterTimePoints
            ? chapterTimePoints[chapter.id]
            : chapter.timePointId,
      })),
    }),
    [nodes, timeNodes, concepts, relations, chapterTimePoints, beatsByChapter],
  );

  const nowTimeId = useMemo(
    () =>
      currentStoryTime(
        planWork,
        { chapterId, beatId },
        timeOverride === null ? undefined : timeOverride || null,
      ).id,
    [planWork, chapterId, beatId, timeOverride],
  );

  const worldTimeId =
    worldTimeOverride === undefined ? nowTimeId : worldTimeOverride;
  /**
   * Dialing the rail back onto 此刻 drops the override rather than pinning that
   * id: otherwise the world page would silently fall behind the next time the
   * caret moves, while the top bar still claimed it was in step.
   */
  const setWorldTimeId = (id: string | null) =>
    setWorldTimeOverride(id === nowTimeId ? undefined : id);

  const timeNodeId =
    timelineNodeOverride === undefined ? nowTimeId : timelineNodeOverride;
  /** Selecting 此刻's own row resumes following it, for the same reason. */
  const setTimeNodeId = (id: string | null) =>
    setTimelineNodeOverride(id === nowTimeId ? undefined : id);

  const setPlanNodes = (next: PlanNode[]) => {
    nodesRef.current = next;
    setNodesState(next);
  };

  const insertPlanNode = (
    targetLineId: string,
    parentId: string | null,
    position: number,
  ): string => {
    const id = `n${++planNodeSequenceRef.current}`;
    const nextNode: PlanNode = {
      id,
      lineId: targetLineId,
      parentId,
      position,
      title: "新节点",
      body: "",
      textRefs: [],
      timePointId: null,
    };
    setPlanNodes(insertNodeAt(nodesRef.current, nextNode, position));
    setNodeId(id);
    return id;
  };

  const ensureChildAndDrill = (targetNodeId: string): string => {
    const target = nodesRef.current.find((node) => node.id === targetNodeId);
    if (!target) return "";
    const childNodes = nodesRef.current
      .filter((node) => node.parentId === targetNodeId && node.lineId === target.lineId)
      .sort((a, b) => a.position - b.position);
    if (childNodes.length === 0) {
      const childId = insertPlanNode(target.lineId, targetNodeId, 0);
      setPlanFocusId(targetNodeId);
      return childId;
    }
    setPlanFocusId(targetNodeId);
    setNodeId(childNodes[0].id);
    return childNodes[0].id;
  };

  const deletePlanNode = (targetNodeId: string) => {
    const target = nodesRef.current.find((node) => node.id === targetNodeId);
    if (!target) return;
    const siblings = nodesRef.current
      .filter(
        (node) =>
          node.lineId === target.lineId && node.parentId === target.parentId,
      )
      .sort((a, b) => a.position - b.position);
    const targetIndex = siblings.findIndex((node) => node.id === targetNodeId);
    const fallback = siblings[targetIndex + 1] ?? siblings[targetIndex - 1];
    const result = removeNodeSubtree(nodesRef.current, targetNodeId);
    setPlanNodes(result.nodes);
    setNodeId((current) =>
      current !== null && result.removedIds.has(current)
        ? (fallback?.id ?? target.parentId)
        : current,
    );
    setPlanFocusId((current) => {
      if (current === null) return null;
      if (result.removedIds.has(current)) return target.parentId;
      if (result.nodes.some((node) => node.parentId === current)) return current;
      return result.nodes.find((node) => node.id === current)?.parentId ?? null;
    });
  };

  const updateNode = (
    targetNodeId: string,
    patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>,
  ) => {
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId ? { ...node, ...patch } : node,
      ),
    );
  };

  const addTextRef = (targetNodeId: string, span: NarrativeSpan): string => {
    const id = `ref-${targetNodeId}-${++textRefSequenceRef.current}`;
    const nextRef: TextRef = { ...span, id, timePointId: null };
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? { ...node, textRefs: [...node.textRefs, nextRef] }
          : node,
      ),
    );
    return id;
  };

  const updateTextRef = (
    targetNodeId: string,
    refId: string,
    patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>,
  ) => {
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? {
              ...node,
              textRefs: node.textRefs.map((ref) =>
                ref.id === refId ? { ...ref, ...patch } : ref,
              ),
            }
          : node,
      ),
    );
  };

  const removeTextRef = (targetNodeId: string, refId: string) => {
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? { ...node, textRefs: node.textRefs.filter((ref) => ref.id !== refId) }
          : node,
      ),
    );
  };

  const setTimeNodes = (next: TimeNode[]) => {
    timeNodesRef.current = next;
    setTimeNodesState(next);
  };

  const insertTimeNode = (
    kind: TimeNode["kind"],
    parentId: string | null,
    position: number,
  ) => {
    timeNodeSequenceRef.current += 1;
    const id = `${kind === "folder" ? "sf" : "t"}-new-${timeNodeSequenceRef.current}`;
    setTimeNodes(
      insertTimeNodeAt(
        timeNodesRef.current,
        {
          id,
          parentId,
          position,
          kind,
          title: kind === "folder" ? "新文件夹" : "新时间点",
          description: "",
        },
        position,
      ),
    );
    return id;
  };

  const updateTimeNode = (
    id: string,
    patch: Partial<Pick<TimeNode, "title" | "description">>,
  ) => {
    setTimeNodes(
      timeNodesRef.current.map((node) =>
        node.id === id ? { ...node, ...patch } : node,
      ),
    );
  };

  const relocateTimeNode = (
    id: string,
    targetParentId: string | null,
    targetPosition: number,
  ) => {
    setTimeNodes(
      moveTimeNode(timeNodesRef.current, id, targetParentId, targetPosition),
    );
  };

  /**
   * Creates a moment immediately after another, wherever that one sits in the
   * tree. Lets every time selector offer 「＋ 新建时间点」 without sending the
   * author to the timeline page and back.
   */
  const insertTimeNodeAfter = (afterId: string | null) => {
    const anchor = afterId
      ? timeNodesRef.current.find((node) => node.id === afterId)
      : undefined;
    return insertTimeNode(
      "point",
      anchor?.parentId ?? null,
      anchor ? anchor.position + 1 : timeNodesRef.current.filter((node) => node.parentId === null).length,
    );
  };

  const dissolveFolder = (id: string) => {
    setTimeNodes(dissolveTimeFolder(timeNodesRef.current, id));
  };

  /**
   * Deleting a moment also clears what pointed at it. Snapshots keyed on it are
   * left alone on purpose: the key can never be looked up again, `project()`
   * skips unresolvable keys, and setting cards are not editable yet — they get
   * cleaned when they become so.
   */
  const setConcepts = (next: Concept[]) => {
    conceptsRef.current = next;
    setConceptsState(next);
  };

  const setRelations = (next: Relation[]) => {
    relationsRef.current = next;
    setRelationsState(next);
  };

  const blankTensed = (): Tensed => ({
    description: "",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
  });

  const insertConcept = () => {
    cardSequenceRef.current += 1;
    const id = `k-new-${cardSequenceRef.current}`;
    setConcepts([
      ...conceptsRef.current,
      { ...blankTensed(), id, title: "新设定", type: "概念" },
    ]);
    return id;
  };

  const updateConcept = (
    id: string,
    patch: Partial<Pick<Concept, "title" | "type">>,
  ) => {
    setConcepts(
      conceptsRef.current.map((card) =>
        card.id === id ? { ...card, ...patch } : card,
      ),
    );
  };

  const deleteConcept = (id: string) => {
    setConcepts(conceptsRef.current.filter((card) => card.id !== id));
    // A relation with only one end left is not a relation. The confirm the
    // author sees says how many will go, so this is not a silent cascade.
    setRelations(
      relationsRef.current.filter(
        (card) => card.aId !== id && card.bId !== id,
      ),
    );
    if (conceptId === id) {
      setConceptId(conceptsRef.current.find((card) => card.id !== id)?.id ?? "");
    }
    if (
      relationId &&
      relationsRef.current.some(
        (card) => card.id === relationId && (card.aId === id || card.bId === id),
      )
    ) {
      setRelationId(null);
    }
  };

  const insertRelation = (aId: string, bId: string) => {
    cardSequenceRef.current += 1;
    const id = `rel-new-${cardSequenceRef.current}`;
    setRelations([
      ...relationsRef.current,
      { ...blankTensed(), id, aId, bId, type: "关联", directed: false },
    ]);
    return id;
  };

  const updateRelation = (
    id: string,
    patch: Partial<Pick<Relation, "type" | "directed">>,
  ) => {
    setRelations(
      relationsRef.current.map((card) =>
        card.id === id ? { ...card, ...patch } : card,
      ),
    );
  };

  const deleteRelation = (id: string) => {
    setRelations(relationsRef.current.filter((card) => card.id !== id));
    if (relationId === id) setRelationId(null);
  };

  /** One walk over whichever list holds this kind of card. */
  const patchCard = (
    kind: CardKind,
    id: string,
    change: (card: Concept | Relation) => Concept | Relation,
  ) => {
    if (kind === "concept") {
      setConcepts(
        conceptsRef.current.map((card) =>
          card.id === id ? (change(card) as Concept) : card,
        ),
      );
      return;
    }
    setRelations(
      relationsRef.current.map((card) =>
        card.id === id ? (change(card) as Relation) : card,
      ),
    );
  };

  const writeCardText = (
    kind: CardKind,
    id: string,
    timeId: string | null,
    text: string,
  ) =>
    patchCard(kind, id, (card) =>
      timeId === null
        ? { ...card, description: text }
        : { ...card, snapshots: { ...card.snapshots, [timeId]: text } },
    );

  const clearCardVersion = (kind: CardKind, id: string, timeId: string) =>
    patchCard(kind, id, (card) => {
      const snapshots = { ...card.snapshots };
      delete snapshots[timeId];
      return { ...card, snapshots };
    });

  const setCardExistence = (
    kind: CardKind,
    id: string,
    patch: Partial<Pick<Tensed, "existsFrom" | "existsUntil">>,
  ) => patchCard(kind, id, (card) => ({ ...card, ...patch }));

  const deleteTimeNode = (id: string) => {
    const doomed = timeSubtreeIds(timeNodesRef.current, id);
    setTimeNodes(removeTimeSubtree(timeNodesRef.current, id));
    setPlanNodes(
      nodesRef.current.map((node) => ({
        ...node,
        timePointId:
          node.timePointId && doomed.has(node.timePointId)
            ? null
            : node.timePointId,
        textRefs: node.textRefs.map((ref) => ({
          ...ref,
          timePointId:
            ref.timePointId && doomed.has(ref.timePointId)
              ? null
              : ref.timePointId,
        })),
      })),
    );
    setChapterTimePoints((current) => {
      const next = { ...current };
      work.chapters.forEach((chapter) => {
        const pinned =
          chapter.id in current ? current[chapter.id] : chapter.timePointId;
        if (pinned && doomed.has(pinned)) next[chapter.id] = null;
      });
      return next;
    });
    // Versions keyed on a deleted moment go with it, and so does an existence
    // range that pointed at one. 初始 is never touched.
    const forget = <T extends Tensed>(card: T): T => {
      const snapshots = Object.fromEntries(
        Object.entries(card.snapshots).filter(([at]) => !doomed.has(at)),
      );
      return {
        ...card,
        snapshots,
        existsFrom:
          card.existsFrom && doomed.has(card.existsFrom) ? null : card.existsFrom,
        existsUntil:
          card.existsUntil && doomed.has(card.existsUntil)
            ? null
            : card.existsUntil,
      };
    };
    setConcepts(conceptsRef.current.map(forget));
    setRelations(relationsRef.current.map(forget));
    if (timeOverride && doomed.has(timeOverride)) setTimeOverride(null);
    // Back to following 此刻, not to 初始: the moment the author was reading at
    // is gone, and 此刻 is the one answer that is still true.
    if (worldTimeOverride && doomed.has(worldTimeOverride))
      setWorldTimeOverride(undefined);
    if (timelineNodeOverride && doomed.has(timelineNodeOverride))
      setTimelineNodeOverride(undefined);
  };

  const value = useMemo<Session>(
    () => ({
      surface,
      chapterId,
      beatId,
      writingTarget,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      settingView,
      setSettingView,
      relationId,
      setRelationId,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      contextOverrides,
      contextAdditions,
      candidateId,
      historyOpen,
      searchOpen,
      compose,
      drafts,
      planWork,
      nowTimeId,
      planFocusId,
      beatsByChapter,
      beatRanges,
      beatColors,
      beatTailFollowing,
      setSurface,
      setChapterId,
      setBeatId,
      openWritingAt: (point) => {
        setChapterId(point.chapterId);
        setBeatId(null);
        setParagraph(null);
        setWritingTarget({
          ...point,
          requestId: ++writingTargetSequenceRef.current,
        });
        setSurface("write");
      },
      clearWritingTarget: () => setWritingTarget(null),
      setParagraph,
      setPlanPane,
      setLineId,
      setNodeId,
      setWorldPane,
      setConceptId,
      setMaterialId,
      setWorldTimeId,
      setTimeOverride,
      setContextIncluded: (id, included) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], included },
        })),
      setContextNote: (id, note) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], note },
        })),
      setContextMoments: (id, moments) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], moments },
        })),
      clearContextMoments: (id) =>
        setContextOverrides((held) => {
          const { moments: _dropped, ...rest } = held[id] ?? {};
          return Object.keys(rest).length === 0
            ? withoutKey(held, id)
            : { ...held, [id]: rest };
        }),
      addContextEntry: (entry, seed) => {
        setContextAdditions((held) =>
          held.some((item) => item.id === entry.id) ? held : [...held, entry],
        );
        if (seed !== undefined)
          setContextOverrides((held) => ({
            ...held,
            [entry.id]: { ...held[entry.id], ...seed },
          }));
      },
      removeContextEntry: (id) => {
        setContextAdditions((held) => held.filter((item) => item.id !== id));
        setContextOverrides((held) => withoutKey(held, id));
      },
      resetContext: () => {
        setContextOverrides({});
        setContextAdditions([]);
      },
      setCandidateId,
      setHistoryOpen,
      setSearchOpen,
      setCompose,
      setPlanFocus: setPlanFocusId,
      insertPlanNode,
      ensureChildAndDrill,
      reorderPlanNode: (targetNodeId, targetSlot) =>
        setPlanNodes(moveSiblingNode(nodesRef.current, targetNodeId, targetSlot)),
      deletePlanNode,
      updateNode,
      addTextRef,
      updateTextRef,
      removeTextRef,
      insertTimeNode,
      updateTimeNode,
      relocateTimeNode,
      insertTimeNodeAfter,
      dissolveFolder,
      deleteTimeNode,
      insertConcept,
      updateConcept,
      deleteConcept,
      insertRelation,
      updateRelation,
      deleteRelation,
      writeCardText,
      clearCardVersion,
      setCardExistence,
      timeNodeId,
      setTimeNodeId,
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
      writingTarget,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      settingView,
      relationId,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      contextOverrides,
      contextAdditions,
      candidateId,
      historyOpen,
      searchOpen,
      compose,
      drafts,
      planWork,
      nowTimeId,
      planFocusId,
      timeNodeId,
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
  const fixtureChapter = chapterOf(session.planWork, session.chapterId);
  const chapter = {
    ...fixtureChapter,
    beats: session.beatsByChapter[fixtureChapter.id] ?? fixtureChapter.beats,
  };
  // Position, not just chapter: a beat-level mark is how a flashback inside an
  // otherwise present-tense chapter resolves to its own earlier time.
  const at = { chapterId: chapter.id, beatId: session.beatId };
  const derived = currentStoryTime(session.planWork, at);
  // The session sentinel (null = no override, "" = 初始) is converted here so
  // it never reaches the model, where null legitimately means 初始.
  const time =
    session.timeOverride === null
      ? derived
      : currentStoryTime(session.planWork, at, session.timeOverride || null);
  return {
    session,
    chapter,
    text: session.drafts[chapter.id] ?? chapter.text,
    derived,
    time,
  };
}

// ---------------------------------------------------------------------------
// The 上下文清单, with the author's edits laid over it
// ---------------------------------------------------------------------------

/**
 * The default list plus the author's sparse edits — never a stored list.
 *
 * `buildContextList` is re-run from the caret and 此刻 on every render; this
 * merges in only the entries the author actually touched, by id. That is what
 * makes 「作者往后写，某张卡自己亮起来」 true: an entry nobody edited has no
 * override to hold it still, so it simply comes and goes with the position. A
 * stored snapshot would freeze the whole list into the world it was taken from.
 *
 * Hand-added entries are pinned and go last, after the automatic ones, because
 * the automatic half moves under the author's feet and the half he chose must
 * not. An id that is both added by hand and turned up automatically is listed
 * once, as the pinned one: he asked for it to stay.
 */
export function applyContextOverrides(
  base: ContextList,
  work: Work,
  nowId: string | null,
  overrides: Record<string, ContextOverride>,
  additions: readonly ContextAddition[],
): ContextList {
  const pinned = new Set(additions.map((entry) => entry.id));

  const sections = base.sections.map((section) => {
    const fromBase = new Set(section.entries.map((entry) => entry.id));
    const automatic = section.entries
      .filter((entry) => !pinned.has(entry.id))
      .map((entry) => overlay(work, nowId, entry, overrides[entry.id]));
    const manual = additions
      .filter((entry) => entry.section === section.id)
      .flatMap((entry) => {
        const built = manualEntry(work, nowId, entry, overrides[entry.id]);
        return built === null ? [] : [built];
      });

    const entries = [...automatic, ...manual];
    return {
      ...section,
      entries,
      hint: hintFor(section, entries),
      more: Math.max(
        0,
        section.more - manual.filter((entry) => !fromBase.has(entry.id)).length,
      ),
    };
  });

  return { ...base, sections };
}

/**
 * One automatic entry, as the author left it.
 *
 * A changed version choice goes back through `buildCardEntry` rather than being
 * patched here: 「先前（X）…… 此刻（Y）……」 is written in exactly one place, and
 * a second copy of that wording is the very problem this task exists to fix.
 */
function overlay(
  work: Work,
  nowId: string | null,
  entry: ContextEntry,
  override: ContextOverride | undefined,
): ContextEntry {
  if (override === undefined) return entry;
  const included = override.included ?? entry.included;
  const note = override.note ?? entry.note;
  if (override.moments === undefined || entry.detail.kind !== "card")
    return { ...entry, included, note };

  return (
    buildCardEntry(work, entry.detail.cardId, override.moments, nowId, {
      included,
      note,
      pinned: entry.pinned,
      reason: entry.reason,
    }) ?? { ...entry, included, note }
  );
}

/**
 * An entry the author added by hand, rebuilt from the model.
 *
 * Only the id was stored, so the entry follows later edits to the chapter, node
 * or card it points at — the same property the automatic half has.
 */
function manualEntry(
  work: Work,
  nowId: string | null,
  addition: ContextAddition,
  override: ContextOverride | undefined,
): ContextEntry | null {
  const target = addition.id.slice(addition.id.indexOf(":") + 1);
  const included = override?.included ?? true;
  const note = override?.note ?? "";
  const common = {
    section: addition.section,
    available: true,
    pinned: true,
    included,
    note,
    reason: "手动加入",
  } as const;

  switch (addition.section) {
    case "setting": {
      const found = tensedCardById(work, target);
      if (found === undefined) return null;
      return buildCardEntry(work, target, override?.moments ?? [], nowId, {
        included,
        note,
        pinned: true,
        reason: defaultMoments(work, found.card, nowId).changingNow
          ? "此刻正在改变"
          : "手动加入",
      });
    }
    case "plan": {
      const node = nodeById(work, target);
      if (node === undefined) return null;
      const label = `${planNodeNumberLabel(work, node.id)} ${node.title}`.trim();
      return {
        ...common,
        id: addition.id,
        title: label,
        sendTitle: label,
        badge: "",
        detail: { kind: "plan", nodeId: node.id, body: node.body },
      };
    }
    case "text": {
      const chapter = work.chapters.find((item) => item.id === target);
      if (chapter === undefined) return null;
      const words =
        chapter.wordCount > 0 ? chapter.wordCount : chapter.text.length;
      return {
        ...common,
        id: addition.id,
        title: chapter.title,
        sendTitle: chapter.title,
        badge: `${words} 字`,
        detail: {
          kind: "chapter",
          chapterId: chapter.id,
          words,
          text: chapter.text,
          current: false,
          beatTitle: null,
        },
      };
    }
    case "material": {
      const material = work.materials.find((item) => item.id === target);
      if (material === undefined) return null;
      return {
        ...common,
        id: addition.id,
        title: material.title,
        sendTitle: material.title,
        badge: "",
        detail: {
          kind: "material",
          materialId: material.id,
          useWhen: material.useWhen,
          body: material.body,
        },
      };
    }
  }
}

/** The count beside a heading, recomputed — unticking a chapter must move it. */
function hintFor(section: ContextSection, entries: ContextEntry[]): string {
  if (section.id === "selection") return "";
  if (section.id !== "text") return `${entries.length} 项`;
  const words = entries.reduce(
    (sum, entry) =>
      entry.included && entry.available && entry.detail.kind === "chapter"
        ? sum + entry.detail.words
        : sum,
    0,
  );
  return `约 ${words} 字`;
}
