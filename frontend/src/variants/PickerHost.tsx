import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { SKILL_PICKERS, skillPickerRows, type ForcedSkill } from "../agent/forcedSkills";
import { fetchSkills, type SkillSummary } from "../api/skills";
import {
  chapterPickerRows,
  conceptPickerRows,
  defaultMoments,
  momentPickerRows,
  pointFromRowId,
  rowIdFromPoint,
  timePickerRows,
  type InsertTarget,
  type PickerRow,
} from "../pickers";
import { pointRank } from "../model";
import { useSession } from "../session";
import { externalSkillsEmptyIn, type SkillKind } from "../settings/panel";
import type { NarrativePoint, Tensed, Work } from "../types";
import { TreePicker } from "./TreePicker";

/**
 * The pickers are opened from several different surfaces, so the request
 * travels through context rather than being threaded down as props.
 */
export type PickerRequest =
  | {
      kind: "chapter";
      title: string;
      current: NarrativePoint | null;
      /**
       * Rows that are shown but cannot be taken, and why — see `TreePicker`'s
       * `unavailable`, which is where the dimming actually lives. Passed as row
       * ids, so a caller that adds by chapter blocks the chapter's beat rows
       * too: those name the same chapter and would otherwise click to nothing.
       */
      unavailable?: { ids: ReadonlySet<string>; reason: string };
      onPick: (point: NarrativePoint) => void;
    }
  | {
      kind: "time";
      title: string;
      current: string | null;
      /**
       * What the unbound value means here. A start with no moment is 初始,
       * earlier than everything; an end with no moment is 结束, later than
       * everything. Same null, opposite ends of the story.
       */
      unbound?: "initial" | "forever";
      onPick: (timePointId: string | null) => void;
    }
  | {
      kind: "concept";
      title: string;
      current: string | null;
      /** Usually the card you are standing on: nothing relates to itself. */
      exclude?: string[];
      onPick: (conceptId: string) => void;
    }
  | {
      /**
       * Which versions of one card to take. Foreshadowing, a callback and a
       * turning point are not three kinds of thing here — they are a future
       * moment, a past moment, and two moments, chosen in this one dialog.
       */
      kind: "moments";
      title: string;
      /** The card being taken. Its snapshots are what fills the bullets in. */
      card: Tensed;
      /** Current story time: drives 「← 此刻」 and the defaults. */
      now: string | null;
      /**
       * What is already taken. Omit when adding a card for the first time —
       * the picker then opens on `defaultMoments`, which is also where 重置默认
       * goes back to. `null` is 初始.
       */
      current?: readonly (string | null)[];
      /** Story order, so the list and the sent text can follow it as given. */
      onPick: (timePointIds: (string | null)[]) => void;
    }
  | {
      /**
       * 一把现成的行：上下文面板「＋ 添加…」那几把（计划节点、卷纲章纲、参考资料、设定与关系，09-30 起还有节拍 / 故事线 / 时间点 /
       * 笔记），行由调用方算好交来。
       *
       * ~~那几把从前直接画在面板里~~：`TreePicker` 是 `absolute inset-0` 的一层，画在右栏里就只盖得住右栏——520px 的框左边被栏裁掉
       * 一截、右边伸出屏幕（09-30 真浏览器里量的：框的左边在 x=1086，右栏从 1124 起，标题只剩「加计划节点」）。挪到这里，同
       * 「＋ 添加正文」那一把一样盖在整个页面上。
       *
       * 浮窗目录里笔记 / 文件夹的「移到…」也是这一把（一棵文件夹树，`noteMovePickerRows`）。
       */
      kind: "rows";
      title: string;
      placeholder: string;
      rows: PickerRow[];
      unavailable?: { ids: ReadonlySet<string>; reason: string };
      /** 亮着的那一行（「移到…」：它现在在的那一层）。不给就一行都不亮（「＋ 添加…」那几把）。 */
      selectedId?: string | null;
      onPick: (id: string) => void;
    }
  | {
      /**
       * 「＋ 添加内置技能」「＋ 添加外部技能」那两把（作者 10-10 23:5x：「选技能部分也弹出一个全局modal」；10-11 分成内置 / 外部两颗，
       * `source`）。同「＋ 添加…」那几把是一个 `TreePicker`，差在
       * 行不由调用方算好交来：**每次打开现读一遍 `GET /skills`**——作者刚在设置里开关过、刚往文件夹里放了一个，这一下就是新的。所以
       * 框先开（抬头、搜索框都在），读回来之前说「正在读技能…」。
       *
       * 点一项就带上、框关上（同那几把）；已经带上的、点满 3 项时其余的，在原位灰掉、各说各的理由（`skillPickerRows`）。
       */
      kind: "skills";
      /** 哪一类：内置框只列内置的，外部框只列作者文件夹里的（`pickableSkills`）。 */
      source: SkillKind;
      /** 已经带上的那几项（两类都有）：哪几行点不动、满没满，按它算。 */
      picked: readonly ForcedSkill[];
      onPick: (skill: ForcedSkill) => void;
    };

type MomentRequest = Extract<PickerRequest, { kind: "moments" }>;

const PickerContext = createContext<(request: PickerRequest) => void>(() => {});

export function usePicker() {
  return useContext(PickerContext);
}

export function PickerHost({ children }: { children: ReactNode }) {
  const session = useSession();
  const currentWork = session.planWork;
  const [request, setRequest] = useState<PickerRequest | null>(null);

  const close = () => setRequest(null);

  return (
    <PickerContext.Provider value={setRequest}>
      {children}

      {request?.kind === "chapter" && (
        <TreePicker
          title={request.title}
          placeholder="搜索章节或节拍…"
          rows={chapterPickerRows(currentWork)}
          unavailable={request.unavailable}
          selectedId={request.current ? rowIdFromPoint(request.current) : null}
          onPick={(id) => {
            request.onPick(pointFromRowId(id));
            close();
          }}
          onClose={close}
        />
      )}

      {request?.kind === "rows" && (
        <TreePicker
          title={request.title}
          placeholder={request.placeholder}
          rows={request.rows}
          unavailable={request.unavailable}
          selectedId={request.selectedId ?? null}
          onPick={(id) => {
            // 先关、再交出去：交出去的那一头可能接着开下一把（设定与关系 → 取哪几刻的版本），后关的话会把那一把一起关掉。
            close();
            request.onPick(id);
          }}
          onClose={close}
        />
      )}

      {request?.kind === "skills" && (
        // 关上就卸掉：下一次打开是一个新的组件，现读一遍。
        <SkillPicker request={request} onClose={close} />
      )}

      {request?.kind === "concept" && (
        <TreePicker
          title={request.title}
          placeholder="搜索设定…"
          rows={conceptPickerRows(currentWork, request.exclude ?? [])}
          selectedId={request.current}
          onPick={(id) => {
            request.onPick(id);
            close();
          }}
          onClose={close}
        />
      )}

      {request?.kind === "moments" && (
        // Keyed nothing: unmounting on close is what resets the draft, so a
        // second card never opens on the first card's selection.
        <MomentPicker
          currentWork={currentWork}
          request={request}
          onClose={close}
        />
      )}

      {request?.kind === "time" && (
        <TreePicker
          title={request.title}
          placeholder="搜索时间点…"
          rows={timePickerRows(currentWork)}
          selectedId={request.current}
          onPick={(id) => {
            request.onPick(id);
            close();
          }}
          onClose={close}
          insert={{
            draftPlaceholder: "新时间点",
            onInsert: (target, title) => {
              // 画着影子的时候不许从选择器里凭空造一个时刻出来（L6）。判据同别处：
              // `session.liveLocked`，全仓一个。**闸在这里，不在 `createMoment` 里面**
              // ——那个函数要回一个 id，中途退出只能编一个假的。
              if (session.writeLocked) return;
              request.onPick(createMoment(session, target, title));
              close();
            },
          }}
          leading={
            // 初始 is a synthetic value rather than a node in the tree, so it
            // gets its own fixed row above the list.
            <button
              type="button"
              aria-label={`选择 ${request.unbound === "forever" ? "结束" : "初始"}`}
              onClick={() => {
                request.onPick(null);
                close();
              }}
              className={`flex w-full items-center gap-2 border-b border-(color:--c-eee5da) px-5 py-2.5 text-left transition ${
                request.current === null ? "bg-(color:--c-fff4dc)" : "hover:bg-(color:--c-f5f1eb)"
              }`}
            >
              <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-(color:--c-a79b8d)" />
              <span className="text-[14px] font-medium text-(color:--c-4f4842)">
                {request.unbound === "forever" ? "结束" : "初始"}
              </span>
              <span className="text-[12px] text-(color:--c-a0958a)">
                {request.unbound === "forever"
                  ? "不绑定时间点，晚于全部时间点"
                  : "不绑定时间点，早于全部时间点"}
              </span>
            </button>
          }
        />
      )}
    </PickerContext.Provider>
  );
}

/**
 * Both time pickers create a moment the same way, through the writes the
 * session already exposes: the title arrives separately because
 * `insertTimeNode` names every new moment 「新时间点」 and the author has just
 * typed something better.
 */
function createMoment(
  session: ReturnType<typeof useSession>,
  target: InsertTarget,
  title: string,
): string {
  const id = session.insertTimeNode("point", target.parentId, target.position);
  session.updateTimeNode(id, { title });
  return id;
}

/**
 * The multi-select version of the time picker.
 *
 * It holds the draft selection itself rather than committing on every click:
 * choosing two moments is one decision, and a list that rewrote itself between
 * the two clicks would show the author a state they never asked for. 确定
 * commits, Esc and the backdrop discard.
 */
function MomentPicker({
  currentWork,
  request,
  onClose,
}: {
  currentWork: Work;
  request: MomentRequest;
  onClose: () => void;
}) {
  const session = useSession();
  const fallback = useMemo(
    () => defaultMoments(currentWork, request.card, request.now),
    [currentWork, request.card, request.now],
  );
  const [taken, setTaken] = useState<Set<string | null>>(
    () => new Set(request.current ?? fallback.selected),
  );

  const toggle = (id: string | null) =>
    setTaken((held) => {
      const next = new Set(held);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const commit = () => {
    request.onPick(
      [...taken].sort(
        (a, b) => pointRank(currentWork, a) - pointRank(currentWork, b),
      ),
    );
    onClose();
  };

  const initialTaken = taken.has(null);

  return (
    <TreePicker
      title={request.title}
      placeholder="搜索时间点…"
      rows={momentPickerRows(currentWork, request.card, request.now)}
      // 初始 never enters the row list — it is not a node in the tree — so the
      // set handed down holds only real moments.
      selectedIds={new Set([...taken].filter((id): id is string => id !== null))}
      onToggle={toggle}
      onClose={onClose}
      insert={{
        draftPlaceholder: "新时间点",
        onInsert: (target, title) => {
          // 同上一处那道闸（L6）。
          if (session.writeLocked) return;
          // Taken, not committed. Closing here would throw away every other
          // moment the author had picked — the single-select shape can close
          // on creation only because there is nothing else to lose.
          const id = createMoment(session, target, title);
          setTaken((held) => new Set(held).add(id));
        },
      }}
      leading={
        <button
          type="button"
          role="checkbox"
          aria-checked={initialTaken}
          aria-label={`选择 初始${
            request.card.description.trim() !== "" ? " · 更新" : ""
          }`}
          onClick={() => toggle(null)}
          className={`flex w-full items-center gap-2 border-b border-(color:--c-eee5da) px-5 py-2.5 text-left transition ${
            initialTaken ? "bg-(color:--c-fff4dc)" : "hover:bg-(color:--c-f5f1eb)"
          }`}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full border ${
              request.card.description.trim() !== ""
                ? "border-(color:--c-8b5716) bg-(color:--c-b87819)"
                : "border-(color:--c-c2b6a9)"
            }`}
          />
          <span className="text-[14px] font-medium text-(color:--c-4f4842)">初始</span>
          {request.now === null && (
            <span className="text-[12px] text-(color:--c-9a5a00)">← 此刻</span>
          )}
          <span className="flex-1 text-[12px] text-(color:--c-a0958a)">
            不绑定时间点，早于全部时间点
          </span>
          {initialTaken && (
            <span className="text-[12px] text-(color:--c-8b5716)">✓ 已选</span>
          )}
        </button>
      }
      footer={
        <div className="flex flex-col gap-1.5 px-2 py-0.5">
          <div className="flex items-center gap-3 text-[12px] text-(color:--c-a0958a)">
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-(color:--c-b87819)" />
              这一刻这张卡有自己的版本
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full border border-(color:--c-c2b6a9)" />
              沿用前一版
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 text-[12px] leading-4 text-(color:--c-9a5a00)">
              {fallback.changingNow && "⚠ 这张卡此刻正在改变，已替你选上前后两版"}
            </span>
            <button
              type="button"
              onClick={() => setTaken(new Set(fallback.selected))}
              className="shrink-0 rounded-md px-2.5 py-1.5 text-[13px] text-(color:--c-756b62) transition hover:bg-(color:--c-f5f1eb)"
            >
              重置默认
            </button>
            <button
              type="button"
              disabled={taken.size === 0}
              onClick={commit}
              className={`shrink-0 rounded-md px-3 py-1.5 text-[13px] transition ${
                taken.size === 0
                  ? "cursor-default bg-(color:--c-f0ece6) text-(color:--c-c2b6a9)"
                  : "bg-(color:--c-b87819) text-white hover:bg-(color:--c-a06713)"
              }`}
            >
              确定
            </button>
          </div>
        </div>
      }
    />
  );
}

type SkillListing =
  | { state: "loading" }
  | { state: "ready"; skills: readonly SkillSummary[]; root: string }
  | { state: "failed"; detail: string };

/**
 * 「添加内置技能」「添加外部技能」那两把（`kind: "skills"`，`source` 分两类）。打开时现读一遍 `GET /skills`；读回来之前框里说「正在读
 * 技能…」，没读到说为什么，一项能带的都没有也说为什么（几句都落在列表那一格，`TreePicker` 的 `empty`，不是「没有符合的条目。」）。
 * 外部那一类**一项都没有**（不是都关着）时说怎么加，带上技能文件夹那条完整路径（`externalSkillsEmptyIn`，作者 10-11 要的那一格）。
 *
 * ~~`ForcedSkillsRow` 里的下拉~~（摊开着就现读、点一项勾一项、开着不关）：作者 10-10 23:5x 要的是「也弹出一个全局modal」，和
 * 「＋ 添加计划节点」那几把同一种——点一项就带上、框关上，要再带一项再点一次按钮。
 */
function SkillPicker({ request, onClose }: { request: Extract<PickerRequest, { kind: "skills" }>; onClose: () => void }) {
  const [listing, setListing] = useState<SkillListing>({ state: "loading" });

  useEffect(() => {
    // 读回来时框已经关了（卸掉了）：不再往一个没人看的组件里写。
    let alive = true;
    void fetchSkills().then((result) => {
      if (!alive) return;
      setListing(
        result.ok
          ? { state: "ready", skills: result.list.skills, root: result.list.root }
          : { state: "failed", detail: result.failure.detail },
      );
    });
    return () => {
      alive = false;
    };
  }, []);

  const words = SKILL_PICKERS[request.source];
  const rows = listing.state === "ready" ? skillPickerRows(listing.skills, request.picked, request.source) : [];
  const empty =
    listing.state === "loading"
      ? "正在读技能…"
      : listing.state === "failed"
        ? `没能读到技能：${listing.detail}`
        : request.source === "file" && !listing.skills.some((skill) => skill.source === "file")
          ? externalSkillsEmptyIn(listing.root)
          : "没有能带上的技能：技能都关着，或者还没有。";

  return (
    <TreePicker
      title={words.title}
      placeholder={words.placeholder}
      rows={rows}
      empty={empty}
      selectedId={null}
      onPick={(id) => {
        const skill = listing.state === "ready" ? listing.skills.find((one) => one.id === id) : undefined;
        // 先关、再交出去（同 `kind: "rows"` 那一把）。
        onClose();
        if (skill !== undefined) request.onPick({ id: skill.id, name: skill.name });
      }}
      onClose={onClose}
    />
  );
}
