import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { fetchWork, type WorkLoadFailure } from "./api/client";
import { work as sampleWork } from "./fixture";
import { ulid } from "./ids";
import { stressWork } from "./stressFixture";
import { WorkLoading, WorkUnavailable } from "./WorkGate";
import {
  defaultBeatColor,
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
  removeNodeSubtree,
  removeTimeSubtree,
  timeSubtreeIds,
} from "./model";
import type {
  Beat,
  BeatRangeUpdate,
  BeatTextRange,
  Concept,
  ContextItem,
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
  worldTimeId: string | null;
  timeOverride: string | null;
  context: ContextItem[];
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
  /**
   * Beats as they stand right now, per chapter. Range, colour and
   * tail-following used to live in three Records beside this one only because
   * `Beat` could not hold them; it can, so they are on the beat.
   */
  beatsByChapter: Record<string, Beat[]>;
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
  toggleContext: (id: string) => void;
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

/**
 * `manuscript.ts` still speaks in raw offsets. A beat with no range has none;
 * the zeroes are never read, because every beat handed over also has an entry
 * in the ranges record beside it, and that entry wins.
 */
function beatOffsets(
  beats: readonly Beat[],
): { id: string; start: number; end: number }[] {
  return beats.map((beat) => ({
    id: beat.id,
    start: beat.range?.start ?? 0,
    end: beat.range?.end ?? 0,
  }));
}

function rangesOf(
  beats: readonly Beat[],
): Record<string, BeatTextRange | null> {
  return Object.fromEntries(beats.map((beat) => [beat.id, beat.range]));
}

type SessionProviderProps = {
  children: ReactNode;
  initialSurface?: Surface;
  /**
   * Seeds the plan tree with something other than the loaded work. The sample
   * book is coherent and should stay that way, so states it deliberately does
   * not contain — chiefly contradictory time marks — are set up here instead.
   */
  initialNodes?: readonly PlanNode[];
  /**
   * Renders against this work instead of reading one. Tests hand in the sample
   * book here so they stay synchronous; the app never passes it.
   */
  work?: Work;
};

/**
 * Stage 0 of the move onto a real package (parent design 3.4): the work is
 * read once at startup, and every mutation below stays pure in-memory state.
 * Nothing here writes back yet — that is the next wave.
 */
export function SessionProvider({ work, ...rest }: SessionProviderProps) {
  if (work !== undefined) return <SessionState {...rest} work={work} />;
  return <LoadedSessionProvider {...rest} />;
}

/**
 * `?fixture=stress` swaps in a few hundred moments so the timeline can be
 * exercised at scale. A development bypass, and deliberately a bypass: it
 * short-circuits the read entirely rather than standing in the middle of it,
 * so nothing on the normal path has to know it exists. Child 5 replaces it
 * with a seeded package.
 */
function stressBypassWork(): Work | null {
  if (typeof location === "undefined") return null;
  return new URLSearchParams(location.search).get("fixture") === "stress"
    ? stressWork
    : null;
}

/**
 * Temporary, and child 5 removes it (parent design 1.4, 3.4 stage 2).
 * `revisions` / `context` / `candidates` / `analysis` / `thread` have no
 * tables: the panels behind them are still mock-ups, so the backend returns []
 * for all five. Until child 5 decides where they come from they keep coming
 * from the sample seed, which is where they came from before this change.
 */
function withMockedPanels(loaded: Work): Work {
  return {
    ...loaded,
    revisions: sampleWork.revisions,
    context: sampleWork.context,
    candidates: sampleWork.candidates,
    analysis: sampleWork.analysis,
    thread: sampleWork.thread,
  };
}

/**
 * Also temporary, and for a different reason than `withMockedPanels`.
 * `concepts` and `relations` belong to `08-15`, whose backend is deferred
 * until this tree reaches main (parent design 4.3), so `GET /work` returns []
 * for both. Handing over the sample cards keeps 世界 · 设定 populated in the
 * meantime; when `08-15` lands its own tables this function goes away, and
 * the world surface below already renders correctly without it.
 */
function withDeferredCards(loaded: Work): Work {
  return {
    ...loaded,
    concepts: sampleWork.concepts,
    relations: sampleWork.relations,
  };
}

type WorkLoad =
  | { status: "loading" }
  | { status: "ready"; work: Work }
  | { status: "failed"; failure: WorkLoadFailure };

function LoadedSessionProvider({
  children,
  ...rest
}: Omit<SessionProviderProps, "work">) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<WorkLoad>(() => {
    const bypass = stressBypassWork();
    return bypass === null
      ? { status: "loading" }
      : { status: "ready", work: bypass };
  });

  useEffect(() => {
    if (stressBypassWork() !== null) return;
    const controller = new AbortController();
    let live = true;
    setLoad({ status: "loading" });
    void fetchWork(controller.signal).then((result) => {
      if (!live) return;
      setLoad(
        result.ok
          ? { status: "ready", work: withDeferredCards(withMockedPanels(result.work)) }
          : { status: "failed", failure: result.failure },
      );
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [attempt]);

  if (load.status === "loading") return <WorkLoading />;
  if (load.status === "failed") {
    return (
      <WorkUnavailable
        failure={load.failure}
        onRetry={() => setAttempt((count) => count + 1)}
      />
    );
  }
  return (
    <SessionState {...rest} work={load.work}>
      {children}
    </SessionState>
  );
}

function SessionState({
  children,
  initialSurface = "write",
  initialNodes,
  work,
}: Omit<SessionProviderProps, "work"> & { work: Work }) {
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
  // Overrides only for chapters the author has re-pinned; anything absent
  // falls through to the fixture value.
  const [chapterTimePoints, setChapterTimePoints] = useState<
    Record<string, string | null>
  >({});
  const [planFocusId, setPlanFocusId] = useState<string | null>(null);
  const [timeNodeId, setTimeNodeId] = useState<string | null>("t3");
  const draftsRef = useRef<Record<string, string>>({});
  /**
   * Beats arrive already placed. The backend stores paragraph-aligned ranges
   * and the sample seed runs that conversion where it is written, so the read
   * path must not align again (parent design 1.3) — doing so would apply a
   * fixture-era pass to data that has already had it.
   */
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

  nodesRef.current = nodes;
  timeNodesRef.current = timeNodes;
  beatsByChapterRef.current = beatsByChapter;

  const setBeats = (targetChapterId: string, next: Beat[]) => {
    beatsByChapterRef.current = {
      ...beatsByChapterRef.current,
      [targetChapterId]: next,
    };
    setBeatsByChapter(beatsByChapterRef.current);
  };

  /** Beat ids are unique across the work, so a change keyed by id alone can
   *  still find the chapter that holds it. */
  const patchBeat = (targetBeatId: string, patch: (beat: Beat) => Beat) => {
    const found = Object.entries(beatsByChapterRef.current).find(([, beats]) =>
      beats.some((beat) => beat.id === targetBeatId),
    );
    if (found === undefined) return;
    const [holderId, beats] = found;
    setBeats(
      holderId,
      beats.map((beat) => (beat.id === targetBeatId ? patch(beat) : beat)),
    );
  };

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

  const setPlanNodes = (next: PlanNode[]) => {
    nodesRef.current = next;
    setNodesState(next);
  };

  const insertPlanNode = (
    targetLineId: string,
    parentId: string | null,
    position: number,
  ): string => {
    const id = ulid();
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
    const id = ulid();
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? {
              ...node,
              textRefs: [
                ...node.textRefs,
                // 「第 N / M 处」 counts these, so the new one goes last.
                { ...span, id, position: node.textRefs.length, timePointId: null },
              ],
            }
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
    const id = ulid();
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
    const id = ulid();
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
    const id = ulid();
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
    if (worldTimeId && doomed.has(worldTimeId)) setWorldTimeId(null);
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
      context,
      candidateId,
      historyOpen,
      searchOpen,
      compose,
      drafts,
      planWork,
      nowTimeId,
      planFocusId,
      beatsByChapter,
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
        const beats = beatsByChapterRef.current[targetChapterId] ?? [];
        if (chapter !== undefined && beats.length > 0) {
          const current = rangesOf(beats);
          const remapped = remapBeatRangesAfterTextChange(
            previousText,
            text,
            beatOffsets(beats),
            current,
          );
          const lastBeat = beats.at(-1);
          if (lastBeat !== undefined) {
            if (lastBeat.tailFollowing) {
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
          const merged = { ...current, ...remapped };
          setBeats(
            targetChapterId,
            beats.map((beat) => ({ ...beat, range: merged[beat.id] ?? null })),
          );
        }
      },
      setBeatRanges: (updates) => {
        if (updates.length === 0) return;
        const wanted = new Map<string, BeatTextRange | null>(
          updates.map((update) => [
            update.beatId,
            update.range !== null && update.range.end > update.range.start
              ? update.range
              : null,
          ]),
        );
        const next = { ...beatsByChapterRef.current };
        let touched = false;
        Object.entries(next).forEach(([holderId, beats]) => {
          if (!beats.some((beat) => wanted.has(beat.id))) return;
          touched = true;
          next[holderId] = beats.map((beat) =>
            wanted.has(beat.id)
              ? { ...beat, range: wanted.get(beat.id) ?? null }
              : beat,
          );
        });
        if (!touched) return;
        beatsByChapterRef.current = next;
        setBeatsByChapter(next);
      },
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
        const anchor = previousLast?.range?.end ?? currentText.length;
        const id = ulid();
        const nextBeat: Beat = {
          id,
          position: currentBeats.length,
          title,
          range:
            currentText.length > anchor
              ? { start: anchor, end: currentText.length }
              : null,
          color: defaultBeatColor(currentBeats.length),
          // The new beat takes over growing with the text.
          tailFollowing: true,
        };
        setBeats(targetChapterId, [
          ...currentBeats.map((beat) =>
            beat.id === previousLast?.id
              ? { ...beat, tailFollowing: false }
              : beat,
          ),
          nextBeat,
        ]);
        return id;
      },
      renameBeat: (targetChapterId, targetBeatId, rawTitle) => {
        const title = rawTitle.trim();
        if (title === "") return;
        const currentBeats = beatsByChapterRef.current[targetChapterId] ?? [];
        setBeats(
          targetChapterId,
          currentBeats.map((beat) =>
            beat.id === targetBeatId ? { ...beat, title } : beat,
          ),
        );
      },
      setBeatColor: (targetBeatId, color) =>
        patchBeat(targetBeatId, (beat) => ({ ...beat, color })),
      setBeatTailFollowing: (targetBeatId, following) =>
        patchBeat(targetBeatId, (beat) => ({
          ...beat,
          tailFollowing: following,
        })),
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
      context,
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
