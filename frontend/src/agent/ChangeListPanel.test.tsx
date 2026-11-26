import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { textHash } from "../adoptRemote";
import type { WriteStatus } from "../api/writeQueue";
import { adoptOnBackend, type ChangeItemView, type ChangeSetView } from "../api/writes";
import { sameSpotRuns, withoutEdits, type UndoApply, type UndoWork, type WorkText } from "../changeList";
import { markClass } from "../diff";
import { emptyWork, work as fixtureWork } from "../fixture";
import type { RemoteRun } from "../session";
import { textBackend, type TextBackend } from "../test-fixtures/textBackend";
import type { Concept, Work } from "../types";
import { VersionDiff } from "../variants/VersionDiff";
import {
  ChangeListPanel,
  NO_MODE,
  type ApplyEcho,
  type ChangeListPanelProps,
  type ChangePreview,
  type RemoteHands,
} from "./ChangeListPanel";
import { liveTargetOf, type LiveTarget } from "../liveTarget";
import { liveThenTargetOf } from "../liveThen";
import { discardWithoutNote, findCardJump, findCardJumps, getCardJump } from "../test-setup";
import type { LiveDeckHandle } from "./cardDecisions";

/**
 * **L2 那一层包成 `vi.fn`，真实现照跑。**
 *
 * 下面「点卡这条路走的是 L2」那一条要证的不是「递上去那一份碰巧对」——照着
 * `apply` 自己凑一份落点，正文那两类凑出来的结果一模一样。要问的是它到底走没走
 * `liveTargetOf`，只有模块探针答得了（只比输出拦不住逐字副本）。
 *
 * 包的是真实现，所以这个文件里别的断言一条都不受影响。
 */
vi.mock("../liveTarget", async (importOriginal) => {
  const real = await importOriginal<typeof import("../liveTarget")>();
  return { ...real, liveTargetOf: vi.fn(real.liveTargetOf) };
});
/** 已处理的卡 ↗ 交上去的那一份是不是 `liveThenTargetOf` 算的（作者 10-29，单子 order-fe-card-jump-diff）：同上，包真实现。 */
vi.mock("../liveThen", async (importOriginal) => {
  const real = await importOriginal<typeof import("../liveThen")>();
  return { ...real, liveThenTargetOf: vi.fn(real.liveThenTargetOf) };
});

/**
 * 面板那一半。判定本身在 `changeList.test.ts` 里测，这里问的是**说出来的对不对**、
 * **按下去之后真的发生了什么**：措辞、着色、三条出路、以及采纳的那条不变量。
 *
 * 两处不许在这里重测：判定的分支（那是纯函数的事），以及请求发的是哪一条
 * （`api/writes.test.ts` 已经钉死了 URL 和 body 的形状）。
 */

type Sent = { url: string; method: string; body: string | null };

/**
 * 最近一次 `stub` 给的清单。`mount` 不指定画哪一条时，照产品的样子**一条一个面板**（`ChangeListTab onlyItemId`，每次
 * `propose_*` 下面一张卡），按变更集、集内按 `position` 摆——要知道有哪几条，就从这里读。
 *
 * ~~不指定就是整格清单~~：整格那一路 CONTROL 2026-09-23 D 删了（产品里没有挂载点）。
 */
let stubbed: { items: ChangeItemView[]; sets: ChangeSetView[] } = { items: [], sets: [] };

function stub(
  items: ChangeItemView[],
  sets?: ChangeSetView[],
  options: {
    historyFails?: boolean;
    /** 墓碑 id → `GET /tombstones/{id}` 的回包。不在表里的是 404。 */
    tombstones?: Record<string, unknown>;
    /** 记账（`POST …/revert`）回 409。 */
    revertFails?: boolean;
    /**
     * 正文两类采纳 / 撤回搬到了后端（第 4 批，单子 order-adopt-b4）：给了就由这一份替身先答它那几条路由（`POST /change-items/adopt` 等，
     * `test-fixtures/textBackend.ts`），面板要配着 `mount` 的 `remote`（走后端那一趟的几只手，`remoteHands`）。不给照旧。
     */
    backend?: TextBackend;
  } = {},
): Sent[] {
  const sent: Sent[] = [];
  const list: ChangeSetView[] = sets ?? [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  ];
  stubbed = { items, sets: list };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      sent.push({
        url,
        method,
        body: init?.body === undefined || init.body === null ? null : String(init.body),
      });
      const answered = await options.backend?.answer(url, method, init?.body === undefined || init.body === null ? null : String(init.body));
      if (answered !== undefined && answered !== null) return answered;
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/history")) {
        if (options.historyFails === true) {
          return new Response(
            JSON.stringify({ error: "internal", detail: "历史库写不进去" }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        // 文案归后端：`before-apply` / `before-revert` 这两档它自己写 label（`history.py`）。回包照请求里的 source 回。
        const source = JSON.parse(String(init?.body ?? "{}"))["source"] ?? "before-apply";
        return json({
          id: "h1",
          createdAt: "2026-09-04T00:00:00Z",
          label: source === "before-revert" ? "撤回变更前" : "应用变更前",
          packageTitle: "某本书",
          source,
        });
      }
      if (url.includes("/tombstones/")) {
        const found = Object.entries(options.tombstones ?? {}).find(([key]) => url.endsWith(`/tombstones/${key}`));
        if (found === undefined) {
          return new Response(JSON.stringify({ error: "not_found", detail: "没有这张墓碑" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        return json(found[1]);
      }
      if (url.includes("/change-items/")) {
        // 真的记下来：条目的状态是**服务端的事实**，重读回来必须能看见它变了，
        // 否则「记上了没有」这件事在测试里根本无从分辨。
        const target = items.find((entry) => url.includes(entry.id));
        if (url.endsWith("/revert")) {
          if (options.revertFails === true) {
            return new Response(JSON.stringify({ error: "already_reverted", detail: "已经撤回过了" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            });
          }
          // 和真后端一样（`revert_status`，作者 2026-09-23「撤销后可以再应用」）：回到待处理、采纳记录清掉。
          if (target !== undefined) {
            target.status = "pending";
            target.application = null;
            target.revertedAt = "2026-09-23T00:00:00Z";
          }
          return json(target);
        }
        const patch = JSON.parse(String(init?.body ?? "{}"));
        if (target !== undefined && url.endsWith("/payload")) {
          // 后端就地改这一条（`change_set.py` 的 payload PATCH）：不新建条目、
          // 不动 `variantIndex`，只把「作者动过手」立起来。
          target.payload = patch["payload"];
          target.editedByAuthor = true;
        } else if (target !== undefined) {
          target.status = patch["status"];
          // 采纳记录后端原样存、原样带回（§4.4.2）。
          if (patch["application"] !== undefined) target.application = patch["application"];
          if (patch["status"] === "adopted") {
            // 后端采纳那一支就是这么做的（`change_set.py` 的那条 UPDATE）：同组里其余
            // 还没收口的条目当场被顶成 `superseded`。少了这一句，「预览着 A、采纳了同组
            // 的 B」在测试里根本发生不了——而那是作者迟早会撞见的一种收口，前端这边一次
            // 点击都没落在 A 身上。
            for (const other of items) {
              if (
                other.variantGroup === target.variantGroup &&
                other.id !== target.id &&
                other.status !== "adopted" &&
                other.status !== "rejected"
              ) {
                other.status = "superseded";
              }
            }
          }
        }
        return json(target);
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(entry.setId)));
      if (url.includes("/change-sets")) return json(list);
      return json({});
    }),
  );
  return sent;
}

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "锚点在这里" },
    payload: { text: "换成这一句" },
    rationale: "因为",
    base: { exists: true, chapter_id: "c1", text: "" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function work(overrides: Partial<WorkText> = {}): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    ...overrides,
  };
}

/** 同 `changeList.test.ts`：卡片文本按 `${kind}:${id}@${at ?? ""}` 喂，`@` 后空着的是初始那份。 */
function cardsAt(table: Record<string, string>): WorkText["cardTextAt"] {
  return (kind, id, at) => table[`${kind}:${id}@${at ?? ""}`];
}

/** 作者没停在任何时刻、时间轴上也没有别的东西可查——绝大多数测试的情形。 */
const NO_TIME: ChangeListPanelProps["timePoint"] = {
  now: null,
  cardOverrides: {},
  titleOf: () => null,
};

/**
 * 撤回判定那一侧的作品（`UndoWork`），默认是空的：绝大多数测试问的是待定那一档，不碰撤回。空着的时候采纳记录也算
 * 不出来（章正文查不到），状态 PATCH 于是照旧只有 `status` 一个键。
 */
const NO_UNDO_WORK: UndoWork = {
  chapterTexts: {},
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [],
  materials: [],
  writingRules: [],
};

type Harness = {
  applied: UndoApply[];
  /** 每一笔递下来的 `echo`，和 `applied` 一一对应。 */
  echoes: ApplyEcho[];
  /**
   * 递到门上、但被作者按了取消的那几笔（`applyToWork` 回 `false`）。
   *
   * 单独一格而不是记进 `applied`：`applied` 通篇的意思是**作品真的被改了**，
   * 取消掉的那一笔一个字都没写进去，混进同一格会让「作品没动」在测试里问不出来。
   */
  refused: UndoApply[];
  /** `settleWork` 被调了几次（推出去并等落定）。 */
  flushes: number;
  /**
   * 「使用新版重做」/「继续抽卡」（~~「在此基础上继续修改」~~）交出去的那几句话，连**基于哪一条**
   * 一起记（两处并成同一条路之后，`itemId` 是这条路上新多出来的那一格）。
   */
  asked: { itemId: string; text: string }[];
  /** 面板每递上来一次「点了这一条」就记一笔，含它交出去的那份整章文本。 */
  previewed: { itemId: string; target: LiveTarget }[];
  /** 已处理的卡 ↗ 每递上来一次（`ChangePreview.recall`）记一笔。 */
  recalled: Parameters<NonNullable<ChangePreview["recall"]>>[0][];
  /** 「在侧栏里滚到它」那条路（`onRevealItem`）被叫过的那几条。 */
  revealed: string[];
  /**
   * 此刻亮着的是哪一条。
   *
   * `aria-pressed` 问不到「熄掉」的那两条路：采纳之后那一行退成「已采纳」，重读之后
   * 那一行干脆不在了——两种情形下那颗按钮都没了，只剩这一份能作证。
   */
  lit: string | null;
};

/**
 * 预览那一头真正的主是 `WriteSurface`（正文得跟着换），面板只把「点了哪一条」
 * 递上去。这里的替身**真的会亮会灭**：换成一个只记一笔、`itemId` 永远是 `null`
 * 的假货，「点行内按钮不该点亮这一条」那条守卫就永远绿——它断的正是亮没亮。
 */
function usePreviewStub(seen: Harness): ChangePreview {
  const [itemId, setItemId] = useState<string | null>(null);
  /** 亮着的那一条是不是已处理的卡 ↗ 点亮的（同会话的 `liveRecalled`）。 */
  const [recalled, setRecalled] = useState(false);
  // 渲染时抄一份。`seen` 不是 React 状态，重复渲染抄的是同一个值。
  seen.lit = itemId;
  return {
    itemId,
    toggle: (target) => {
      seen.previewed.push({ itemId: target.itemId, target });
      setRecalled(false);
      setItemId((was) => (was === target.itemId ? null : target.itemId));
    },
    clear: () => setItemId(null),
    recall: (recall) => {
      seen.recalled.push(recall);
      setRecalled(itemId !== recall.itemId);
      setItemId((was) => (was === recall.itemId ? null : recall.itemId));
    },
    recalled: itemId !== null && recalled,
  };
}

/**
 * 挂一次面板。写作品的那三个口子由外面给，面板只说写什么（规格 §6.7）。
 *
 * `setSaveStatus` 就是替写入链走那几档，**连同落定那一下**：`settleWork` 交回的承诺挂着，走到 `saved` 兑现 `true`、
 * 走到 `error` 兑现 `false`——真的写入链（`writeQueue.settle`）也是链见底的那一刻兑现、档位跟着落回。面板只在按下那一刻
 * 读一次档位（`STRANDED` 那道闸），「写完了没有」认的是承诺。
 */
function mount(
  chapters: Record<string, string>,
  saveStatus: WriteStatus = "idle",
  options: {
    work?: Partial<WorkText>;
    timePoint?: ChangeListPanelProps["timePoint"];
    /**
     * 只画清单上这一条（页边协作里 `propose_*` 下面那张卡走的就是这一支）。不给就一条一个面板（见 `stubbed`）。
     */
    onlyItemId?: string;
    /** 这几条是「回复」里「同一处」那一行展开之后的几步（`ChangeListPanel` 的 `sameSpot`），递给其中每一条的面板。 */
    sameSpot?: readonly string[];
    /** 只画「同一处」那一行折着时摆的东西（`sameSpotOf`）。 */
    sameSpotOf?: readonly string[];
    /** 一张卡都不画，只替胶囊登记（`deckOnly`，`LiveDeckHost` 那一份兜底）。 */
    deckOnly?: boolean;
    /**
     * 收窄登场区间那道门上作者按了取消：`applyToWork` 回 `false`，**作品一个字
     * 没动**。这一支记的是 `seen.refused`，不是 `seen.applied`。
     */
    applyRefused?: boolean;
    /**
     * `applyToWork` 回了 `true`，链上、合并器里却什么都没有：`settleWork` 同步交回 `null`（比如改章名时那一章已经不在了，
     * `renameChapter` 找不到它直接 return）。
     */
    wroteNothing?: boolean;
    /** 作者做了决定且记上了（导航条的琥珀点靠它重读，B4 / D25）。 */
    onDecision?: () => void;
    /** 撤回判定那一侧的作品。不给就是 `NO_UNDO_WORK`。 */
    undoWork?: UndoWork;
    /** 接线层替身：写进作品之后要交回什么（`ApplyEcho`），由各条测试自己说。 */
    onApply?: (apply: UndoApply, echo: ApplyEcho) => void;
    /** 面板逐条往上报的落点 + 名次（L10）。「一份顺序两处共用」那一组要它。 */
    onLocated?: ChangeListPanelProps["onLocated"];
    /** 胶囊的批阅入口登记到哪（返修 R1 那一组要它）。 */
    liveDeck?: ChangeListPanelProps["liveDeck"];
    /** 接上「在侧栏里滚到它」那条路（`onRevealItem`，记进 `seen.revealed`）。不给 = 没接。 */
    reveal?: boolean;
    /** 名单里的类走后端那一趟的几只手（`remoteHands`，配着 `stub` 的 `backend`）。不给 = 一律走前端那条老路。 */
    remote?: RemoteHands;
    /** 有作者还没选的保存冲突（`ChangeListPanel` 的 `undecided`，单子 order-fix-1127-be 第 2 条）。挂上以后用 `setUndecided` 换。 */
    undecided?: boolean;
  } = {},
) {
  let undecided = options.undecided ?? false;
  const seen: Harness = {
    applied: [],
    echoes: [],
    refused: [],
    flushes: 0,
    asked: [],
    previewed: [],
    recalled: [],
    revealed: [],
    lit: null,
  };
  /*
    画哪几份面板：指定了哪一种画法就一份；没指定就照产品一条一个（按变更集、集内按 `position`），每份只画它那一条。
    挂的那一刻定下来：之后新提的条目在产品里是另一次 `propose_*`、另一张卡，不是这几份面板里多出一行。
  */
  /** 还没兑现的 `settleWork`。见 `setSaveStatus`。 */
  let waiting: ((wrote: boolean) => void)[] = [];
  const setOrder = new Map(stubbed.sets.map((set, index) => [set.id, index]));
  const cards =
    options.onlyItemId !== undefined
      ? [options.onlyItemId]
      : [...stubbed.items]
          .sort(
            (left, right) =>
              (setOrder.get(left.setId) ?? 0) - (setOrder.get(right.setId) ?? 0) ||
              left.position - right.position,
          )
          .map((one) => one.id);
  const modes: {
    key: string;
    onlyItemId?: string;
    sameSpot?: readonly string[];
    sameSpotOf?: readonly string[];
    deckOnly?: boolean;
  }[] =
    options.sameSpotOf !== undefined
      ? [{ key: "same-spot-summary", sameSpotOf: options.sameSpotOf }]
      : options.deckOnly === true
        ? [{ key: "deck", deckOnly: true }]
        : cards.map((itemId) => ({
            key: itemId,
            onlyItemId: itemId,
            sameSpot: options.sameSpot?.includes(itemId) === true ? options.sameSpot : undefined,
          }));
  // 预览是有状态的，得住在一个组件里：`rerender` 换档的时候亮着的那一条要留着。几张卡共用这一份（产品里是会话上那一份）。
  const Panel = ({ status, activity }: { status: WriteStatus; activity: number }) => {
    const preview = usePreviewStub(seen);
    /*
      照产品的接线（`ChangeListTab` 的 `activity` = 协作活动 + 做了决定的次数）：哪一张卡上做了决定，每一张都重读——同组
      另一版被顶掉、「同一处」里前一步被采纳，别的卡才看得见。
    */
    const [decisions, setDecisions] = useState(0);
    return (
      <>
        {modes.map((mode) => (
      <ChangeListPanel
        key={mode.key}
        threadId="t1"
        onlyItemId={mode.onlyItemId}
        sameSpot={mode.sameSpot}
        sameSpotOf={mode.sameSpotOf}
        deckOnly={mode.deckOnly}
        work={work({ chapters, ...options.work })}
        undoWork={options.undoWork ?? NO_UNDO_WORK}
        undecided={undecided}
        timePoint={options.timePoint ?? NO_TIME}
        applyToWork={async (apply, echo) => {
          if (options.applyRefused === true) {
            seen.refused.push(apply);
            return false;
          }
          // 记「写进作品的是什么」：章节正文那一种摘掉 `edits`（改在哪儿，EXP-BATCH17「单 36 补」给节拍范围用的；位置对不对在 `beatEdge.test.ts`、e2e `beat-edge`）。
          seen.applied.push(withoutEdits(apply) ?? apply);
          seen.echoes.push(echo);
          options.onApply?.(apply, echo);
          return true;
        }}
        settleWork={() => {
          seen.flushes += 1;
          if (options.wroteNothing === true) return null;
          return new Promise<boolean>((resolve) => waiting.push(resolve));
        }}
        saveStatus={status}
        onRefine={(itemId, text) => seen.asked.push({ itemId, text })}
        preview={preview}
        activity={activity + decisions}
        onDecision={() => {
          setDecisions((seen) => seen + 1);
          options.onDecision?.();
        }}
        onLocated={options.onLocated}
        liveDeck={options.liveDeck}
        onRevealItem={options.reveal === true ? (itemId) => seen.revealed.push(itemId) : undefined}
        remote={options.remote}
      />
        ))}
      </>
    );
  };
  // 两个都得记着：换档的时候不能把活动计数摔回 0，涨计数的时候也不能把档位摔回 idle。
  let status = saveStatus;
  let activity = 0;
  const draw = () => view.rerender(<Panel status={status} activity={activity} />);
  const view = render(<Panel status={status} activity={activity} />);
  return {
    ...view,
    seen,
    setSaveStatus: (next: WriteStatus) => {
      status = next;
      if (next === "saved" || next === "error") {
        const landed = waiting;
        waiting = [];
        for (const resolve of landed) resolve(next === "saved");
      }
      draw();
    },
    /**
     * 协作那一侧刚发生了一件「可能生出新条目」的事。
     *
     * **屏幕上没有任何东西对应这一下**——它不是一颗按钮，作者点不到它。测试只能从
     * props 这一头扳，所以这里扳的是 props。这一格证明的是「给了信号我会重读」；
     * 「线真的接上了」得去 `VariantAWrite.test.tsx` 那一层问，那边两格都真挂着。
     */
    bumpActivity: () => {
      activity += 1;
      draw();
    },
    /** 作者在保存冲突里选了（`false`）/ 又撞上一次（`true`）：产品里是 `session.conflicts` 变了、`VariantAWrite` 重画。 */
    setUndecided: (next: boolean) => {
      undecided = next;
      draw();
    },
  };
}

/**
 * 名单里的类走后端那一趟的几只手（采纳搬到后端，`RemoteHands`）：照会话那一份（`session.tsx` 的 `adoptRemote`）调真的 `adoptOnBackend`，请求落到 `stub`
 * 的 `backend` 替身上。面板这一层不接书（会话的事，`session.landRemote.test.tsx`）：写成了什么看 `backend.book`。只答采纳那一路，撤回不在这里问。
 */
function remoteHands(): RemoteHands {
  return {
    open: (batchId = null) => ({ since: { text: {}, outline: {} }, frozen: new Set(), adopted: 0, lost: false, batchId }) satisfies RemoteRun,
    adopt: async (run, itemId, seen, _chapters, batch) => {
      const answered = await adoptOnBackend([itemId], { [itemId]: seen }, batch, run.batchId);
      if (!answered.ok) {
        run.lost = true;
        return { sent: false, failure: answered.failure.detail };
      }
      if (answered.value.results.some((one) => one.outcome === "adopted")) run.adopted += 1;
      return { sent: true, response: answered.value };
    },
    close: async () => true,
    undo: async () => ({ sent: false, failure: "这一组用例不撤回" }),
    undoBatch: async () => ({ sent: false, failure: "这一组用例不撤批" }),
    gate: async () => true,
    gateMany: async () => true,
  };
}

/** 后端替身那一本书：夹具作品，几章正文换成给的（这几章不带节拍，替身写的时候不挪节拍）。 */
function bookWith(chapters: Record<string, string>): Work {
  return {
    ...fixtureWork,
    chapters: fixtureWork.chapters.map((one) => (one.id in chapters ? { ...one, text: chapters[one.id], beats: [] } : one)),
  };
}

/**
 * 一整行清单上屏幕写着的字。
 *
 * 能加载到正文上的那几族不再逐字上色（那份 diff 现在在正文上），侧边栏只留一行
 * 摘要——摘要把「增的那一串」引在一句话里，`getByText("庚辛壬")` 那种「整个文本
 * 节点等于这一串」的取法就取不到了。问的还是同一件事：**这一行说的是谁的提议**，
 * 只是得对着整行的文字问。
 */
function rowText(index = 0): string {
  return screen.getAllByRole("listitem")[index].textContent ?? "";
}

/**
 * 把卡上的「展开」都点开。作者 2026-09-23 那一版卡收着只摆理由、三个 badge、标题和修改的字段前两行；落点、字段逐行、逐字 / 对照、
 * 长改动的「展开全文」都在「展开」之后（`CardFrame`）。
 */
async function expandCards() {
  for (const button of await screen.findAllByRole("button", { name: "展开" })) fireEvent.click(button);
}

/**
 * 无痕窗口、或作者在浏览器里关掉了站点数据：`sessionStorage` **取用本身就抛**，
 * 不是回 null。回来的那个函数把它装回去。
 *
 * 不用 `vi.stubGlobal`：那个只能塞一个值进去，塞不出「读这个属性就炸」这件事，
 * 而炸在属性上和炸在 `getItem` 上是两条路——这里要的是前一条。
 */
function blockSessionStorage(): () => void {
  const had = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("站点数据被关掉了");
    },
  });
  return () => {
    if (had === undefined) {
      Reflect.deleteProperty(window, "sessionStorage");
    } else {
      Object.defineProperty(window, "sessionStorage", had);
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  // 打点的记忆住在 `sessionStorage` 里，而 `sessionStorage` 不跟着 unmount 走。
  // 不清，上一条测试记下的那个 set 会让下一条测试整条不打点。
  sessionStorage.clear();
});

describe("面板 · 着色复用现成那一套", () => {
  /**
   * 判据 7。同一个应用里「加了什么、删了什么」只该有一种长相——另调一套颜色，
   * 作者就得在两处各学一遍，而且没有任何东西会提醒改色的人还有另一处。
   *
   * 断的是**两处一致**，不是「等于某个写死的串」：把颜色抄进测试里，就等于把
   * 三份手抄变成四份，改色的人照样可以只改一侧而全绿——他只要顺手把测试里那份
   * 也改了，两侧分叉依然没人拦。所以同一份内容在这里渲染两遍，一遍走版本对照、
   * 一遍走面板，让两边的 mark 出现在同一条断言的两侧。
   *
   * 用的是**大纲正文**那一条（`plan.node.body`），不是章节里的一条。章节那一族现在
   * 能加载到正文上，侧边栏那一格因此退成了一行摘要，逐字的颜色搬到了正文——那一侧
   * 的同一个问题由 `PreviewManuscript.test.tsx` 接着问。面板这边还逐字上色的就剩下
   * 「正文上看不到的那些」，这条守卫跟着挪到它们身上。
   */
  const BEFORE = "开头改过甲乙丙结尾。";
  const AFTER = "开头改过丁戊己结尾。";

  /** 版本对照那一侧要有个时间点才画得出来；它没有更早的一版，比的就是 `description`。 */
  const POINT = {
    id: "p1",
    parentId: null,
    position: 0,
    kind: "point" as const,
    title: "某一刻",
    description: "",
  };

  it("和版本对照长成同一个样子——两边的「加了」「删了」类名相等", async () => {
    // 锚点与提议一个字都不重合，逐字 diff 才会把它们各归成一整串——
    // 否则 LCS 会在中间挑出共用的字，断言就成了在测 diff 的分块而不是颜色。
    stub([
      item({
        kind: "plan.node.body",
        target: { id: "n1" },
        payload: { description: AFTER },
        base: { exists: true, body: BEFORE },
      }),
    ]);
    mount({}, "idle", { work: { nodeBodies: { n1: BEFORE } } });

    // 先把面板这一侧取到手：下面那次 render 会往 document 上再挂一棵树，
    // 同样的两串字就各有两个了，`screen` 从那一刻起分不清是谁的。
    const panelRemoved = await screen.findByText("甲乙丙");
    const panelAdded = screen.getByText("丁戊己");

    const diff = render(
      <VersionDiff
        currentWork={{ ...emptyWork, timeNodes: [POINT] }}
        card={{ description: BEFORE, snapshots: { p1: AFTER }, existsFrom: null, existsUntil: null }}
        viewingId="p1"
      />,
    );
    const diffRemoved = within(diff.container).getByText("甲乙丙");
    const diffAdded = within(diff.container).getByText("丁戊己");

    expect(panelRemoved.className).toBe(diffRemoved.className);
    expect(panelAdded.className).toBe(diffAdded.className);

    // 上面两条只说「两边一样」。这两条挡的是「两边一起变成空」和「加删同色」——
    // 都能让上面全绿，而屏幕上什么也看不出来。
    expect(panelAdded.className).not.toBe("");
    expect(panelRemoved.className).not.toBe(panelAdded.className);
  });
});

describe("面板 · 点这一条就在正文上看", () => {
  /** 锚点那一段一个字没变 → `ready`，`apply` 是**整章改完**的那一份。 */
  const onChapter = () =>
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);

  /**
   * 屏幕上那一条的标题，也就是能按下去的那个点击目标：这一条动的那个东西的名字（夹具作品里查不到 `c1` 那一章，摆 id）。
   * ~~「类名：标题名」~~——作者 2026-09-23：类名由首行两个 badge 说，标题行只写名字。
   */
  const HEAD = "c1";
  const head = () => getCardJump(document.body, HEAD);

  it("hands the whole chapter up when the card's ↗ is clicked (~~the row~~: since 10-28 the card body only expands) — twice to turn it back off", async () => {
    // 作者的原话：「点击预览时，可以**加载到**正文和相关页面上，不仅仅停留在
    // 侧边栏」。面板这一侧要做的只有一件事：把「点了哪一条、拿哪一份去铺」递上去。
    // 正文归 `WriteSurface` 换——面板一条都不许绕过 `session.*` 自己去写作品。
    onChapter();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(head()).toHaveAttribute("aria-pressed", "false"));
    fireEvent.click(head());

    /*
      递上去的是 L2 那份落点：**这一章的哪一截换成什么**。套回整章就是改完之后那一份
      ——正文铺的是整章，这一条守的还是它，只是「整章」现在由会话那一头套（`LiveShot`
      抬头写了为什么不在这里先套好）。
    */
    expect(seen.previewed).toHaveLength(1);
    expect(seen.previewed[0].itemId).toBe("i1");
    const paint = seen.previewed[0].target.paint;
    if (paint.of !== "manuscript") throw new Error(`正文那一类该给 manuscript，给的是 ${paint.of}`);
    expect(paint.span.chapterId).toBe("c1");
    const was = "开头甲乙丙结尾。";
    expect(was.slice(0, paint.span.start) + paint.text + was.slice(paint.span.end)).toBe(
      "开头丁戊己结尾。",
    );
    expect(head()).toHaveAttribute("aria-pressed", "true");
    // 只是看看。作品一个字都没写进去。
    expect(seen.applied).toHaveLength(0);

    // 亮着的那一条上再点一次，面板照样递上去——「这是退出」由上面那一头认，
    // 面板不许自己把第二下吞掉。
    fireEvent.click(head());
    expect(seen.previewed).toHaveLength(2);
    expect(seen.previewed[1].itemId).toBe("i1");
    expect(head()).toHaveAttribute("aria-pressed", "false");
  });

  it("点卡头 ↗ 这条路（~~点卡~~，作者 10-28）走的是 L2，不是照着 `apply` 自己凑一份落点", async () => {
    // 「落点、画什么、定位不住」只该有一份说法。凑第二份的下场是：卡上说改这一处、
    // 主界面画到另一处，而两边都不报错。
    onChapter();
    mount({ c1: "开头甲乙丙结尾。" });
    await waitFor(() => expect(head()).toHaveAttribute("aria-pressed", "false"));

    expect(vi.mocked(liveTargetOf).mock.calls.length).toBeGreaterThan(0);
    // 递进去的是**整条 item**：`liveTargetOf` 要的就是它（`apply` 上没有 kind、没有
    // 锚点，凑不出落点）。
    expect(vi.mocked(liveTargetOf).mock.calls[0][0].id).toBe("i1");
  });

  it("世界观页那几类也点得动，递上去的落点就是那一页", async () => {
    /*
      **点得动那一档按 `place.page` 分**（`onScreen`）。L7 之前它只放创作页那一支，
      世界观页那几类点了什么都不会发生；放宽之后没人守——去掉那一支跑全量 3411 条
      一条都不红（CONTROL 2026-09-18 核出来的七个洞之一）。这一条守它。
    */
    stub([
      item({
        kind: "material.edit",
        target: { id: "m1" },
        payload: {
          materialId: "m1",
          before: { body: "夜漏尽，街使巡行。" },
          after: { body: "夜漏尽，街使巡行；火起先告左右巡。" },
        },
        base: { exists: true, before: { body: "夜漏尽，街使巡行。" } },
      }),
    ]);
    const { seen } = mount({}, "idle", {
      work: {
        material: (id) =>
          id === "m1"
            ? { id: "m1", title: "唐代巡夜职掌摘录", useWhen: "写值夜程序", body: "夜漏尽，街使巡行。", afterId: null }
            : undefined,
      },
    });

    const row = await findCardJump(document.body, "唐代巡夜职掌摘录");
    expect(row).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(row);
    expect(seen.previewed).toHaveLength(1);
    expect(seen.previewed[0].target.place.page).toBe("world");
  });

  it("用不上的那一条（改的那一章已经不在了）：卡上写「失败」、点不动，卡头没有 ↗", async () => {
    /*
      ~~「主界面上画不出来 · 这一条要改的东西已经不在书里了」摆在卡上~~——作者 2026-09-23：「这些描述太啰嗦抽象，直接删除。这种无法被
      利用的情况，应该直接让卡片变色……然后状态改为失败」。
    */
    stub([
      item({
        kind: "chapter.rename",
        target: { chapterId: "没有这一章" },
        payload: { chapterId: "没有这一章", title: "夜巡" },
        base: { title: "入司" },
      }),
    ]);
    const { seen } = mount({}, "idle", { reveal: true });

    const status = await screen.findByText("失败");
    expect(status).toHaveAttribute("data-status-badge", "failed");
    // 卡头没有 ↗（~~在侧栏里滚到它~~，作者 10-29 起 ↗ 一律跳到主界面看 diff，失败的那一条主界面上没地方落）。「在侧栏里滚到它」那条路是接着的。
    expect(document.querySelector("[data-card-jump]")).toBeNull();
    expect(screen.queryByText(/主界面上画不出来/)).toBeNull();
    // 标题不是一颗按钮（点不动），整张卡点下去也不往上递。
    expect(screen.queryByRole("button", { name: "入司 → 夜巡" })).toBeNull();
    fireEvent.click(screen.getByText("入司 → 夜巡"));
    expect(seen.previewed).toEqual([]);
  });

  /*
    已处理的卡 ↗（作者 10-29：「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？」「所以点击↗ 的时候应该跳转到当时的diff」）：
    ~~在侧栏里滚到它（`onRevealItem`）~~，交上去的是「查看历史修改」那一份（`liveThenTargetOf` 算的，模块探针问是不是它），会话那一头进 live。
  */
  it("已放弃的那一条：卡头 ↗「查看历史修改」交上去的是 `liveThenTargetOf` 那一份（它当初提的那一版），不走「在侧栏里滚到它」；再点一下熄掉", async () => {
    stub([
      item({
        status: "rejected",
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);
    const { seen } = mount({ c1: "开头甲乙丙结尾。" }, "idle", { reveal: true });
    const jump = await screen.findByRole("button", { name: "查看历史修改" });
    expect(jump).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(jump);

    expect(seen.recalled).toHaveLength(1);
    const [recall] = seen.recalled;
    expect(recall.itemId).toBe("i1");
    expect(recall.outcome).toBe("rejected");
    expect(vi.mocked(liveThenTargetOf).mock.results.some((one) => one.value === recall.then)).toBe(true);
    const paint = recall.then.target.paint;
    if (paint.of !== "manuscript" || recall.then.chapterText === null) throw new Error("正文那一类该给 manuscript");
    const base = recall.then.chapterText;
    expect(base).toBe("开头甲乙丙结尾。");
    expect(base.slice(0, paint.span.start) + paint.text + base.slice(paint.span.end)).toBe("开头丁戊己结尾。");
    expect(seen.revealed).toEqual([]);
    expect(seen.previewed).toEqual([]);
    await waitFor(() => expect(screen.getByRole("button", { name: "查看历史修改" })).toHaveAttribute("aria-pressed", "true"));

    fireEvent.click(screen.getByRole("button", { name: "查看历史修改" }));
    expect(seen.recalled).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "查看历史修改" })).toHaveAttribute("aria-pressed", "false"));
  });

  it("已采纳、那一章整个没了：画不出当时的改动，卡头不画 ↗（卡上展开就是全部）", async () => {
    stub([
      item({
        status: "adopted",
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        application: { kind: "chapter", chapterId: "c1", before: "甲乙丙", after: "丁戊己", contextBefore: "开头", contextAfter: "结尾。" },
      }),
    ]);
    mount({}, "idle", { reveal: true });
    expect(await screen.findByText("已采纳")).toBeInTheDocument();
    expect(document.querySelector("[data-card-jump]")).toBeNull();
  });

  it("does not light the row up when a button inside it is clicked", async () => {
    // ~~整行是点击目标~~（作者 10-28 起整行点下去是展开 / 收起，进预览是卡头 ↗），行里那几个按钮是另一码事。行里的按钮不 `stopPropagation`，
    // 作者按「放弃」的同一下会把这一条铺到正文上——铺的还是他刚扔掉的那一条。
    const sent = onChapter();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    discardWithoutNote(await screen.findByRole("button", { name: "放弃" }));

    expect(seen.previewed).toEqual([]);
    // 而这一下**确实按下去了**。少了这条，上面那句只是在说「什么也没发生」——
    // 把按钮整个删掉它也是绿的。
    await waitFor(() =>
      expect(sent.filter((one) => one.method === "PATCH").map((one) => one.body)).toEqual([
        '{"status":"rejected"}',
      ]),
    );
  });

  /*
   * ~~「侧栏只留一句摘要，逐字那一份只在正文上」~~（作者 2026-09-09：「侧边栏实际 diff 的部分仅显示修改的基本
   * 摘要」）——B3 推翻（D4）：作者 2026-09-14 批的原型 D 在侧栏卡上就画整段「前→后」，长改动另给「在正文里看」。
   */
  it("章节那一条在侧栏也画整段「前→后」：逐字着色，不再退成一句摘要（D4）", async () => {
    onChapter();
    mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(rowText()).toContain("丁戊己"));
    expect(rowText()).not.toContain("删 3 字");

    const row = screen.getAllByRole("listitem")[0];
    const coloured = [...row.querySelectorAll("span")]
      .filter((one) => one.className === markClass("added") || one.className === markClass("removed"))
      .map((one) => one.textContent);
    expect(coloured).toHaveLength(2);
    expect(coloured).toEqual(expect.arrayContaining(["甲乙丙", "丁戊己"]));
  });

  it("says so out loud when the two ends are the same, instead of leaving the line blank", async () => {
    // 提议和原文一模一样也是能发生的（agent 重出一版、作者自己先改成了那样）。
    // 摘要那一行这时算出来是「删 0 字、增 0 字」——两格都省掉就剩一行空白，作者
    // 看到的是「这一条什么也没说」，而不是「这一条没有实际改动」。
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "甲乙丙" },
      }),
    ]);
    mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(rowText()).toContain("没有实际改动"));
  });

  it("blows the preview out once adoption reaches a terminal", async () => {
    // 采纳成了，那份「改完之后的样子」就是正文本身——再铺一份逐字着色，等于拿它
    // 和它自己比，满屏绿字说的全是已经发生过的事。没成更糟：正文上留着一份**没有
    // 发生**的稿子。而这一行这时已经退成「已采纳」，行内那颗开关跟着没了，作者
    // 除了头顶那个「退出预览」再没有别的路。
    onChapter();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(head()).toHaveAttribute("aria-pressed", "false"));
    fireEvent.click(head());
    expect(seen.lit).toBe("i1");

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();

    await waitFor(() => expect(seen.lit).toBeNull());
  });

  it("blows the preview out when the row it lit is gone from the list", async () => {
    // 重读回来它不在了（agent 撤了这一版、换了一根脉络、同组被别的变体顶掉）。
    // 这条路不经过 `finish`，也不经过行上那颗开关——那一行本身已经没了。少了这一层，
    // 正文上会留着一份**已经不存在的提议**改出来的样子，侧边栏里再没有任何一行能
    // 让作者把它关掉。
    const items = [
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ];
    stub(items);
    const { seen, bumpActivity } = mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(head()).toHaveAttribute("aria-pressed", "false"));
    fireEvent.click(head());
    expect(seen.lit).toBe("i1");

    // 重读这一下从前是作者自己点「刷新」点出来的。那颗按钮没了（39-B），重读现在
    // 由协作那一侧的活动计数带出来——作者一个字都不用点。断的还是同一件事。
    items.length = 0;
    bumpActivity();

    // 「行没了」和「灯熄了」不是同一次提交里的事：熄灯是面板里那个 effect
    // （`preview.itemId` 从 `itemsBySet` 里找不着就 `clear()`），它要等清单那次
    // `setItemsBySet` 提交完、effect 冲刷时才跑，跑起来又是上一层的一次 setState，
    // `seen.lit` 还要再渲染一次才变。上一句在「listitem 已经是 0」那一刻就满足了，
    // 这一句要是同步断言，满负载时正好落在中间那一格上，读到的就是还没熄的 'i1'。
    //
    // 改成等，断的还是同一件事：亮着的那一条从清单上消失了就必须熄掉，只是允许它
    // 熄在下一次提交里，而不是硬要求跟 DOM 清空同一格——那一格作者根本看不见。
    await waitFor(() => expect(screen.queryAllByRole("listitem")).toHaveLength(0));
    await waitFor(() => expect(seen.lit).toBeNull());
  });

  /**
   * 同一处的两个候选。`variantGroup` 相同 ⇒ `foldChanges` 一条都不叠（同组有多个
   * 候选时它不替作者选，`changeList.ts` 里那条 `siblings > 1`），所以屏幕上确实是
   * **两行**，行内那几颗按钮各管各的。
   */
  const twoVariants = () => {
    const items = [
      item({
        id: "i1",
        position: 0,
        variantIndex: 1,
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
      item({
        id: "i2",
        position: 1,
        variantIndex: 2,
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "庚辛壬" },
      }),
    ];
    stub(items);
    // 回的是这一份本体：服务端那边发生了什么，测试就地改它。
    return items;
  };

  /** 屏幕上第 `index` 行里的那颗按钮。行是点击目标，行内按钮不冒泡。 */
  const inRow = (index: number, name: string) =>
    within(screen.getAllByRole("listitem")[index]).getByRole("button", { name });

  it("blows the preview out when the author gives that very row up", async () => {
    // 作者报的就是这一条：「变更清单条目点击放弃后，diff 预览不会自动退出」。
    // 放弃**不让条目消失**——它原地退成「已拒绝」（~~已放弃~~，`statusWords.ts` 那张表），所以
    // 「从清单上消失了才熄」这条判断永远够不着它，而 `discard` 又不经过 `finish`。
    // 正文上于是留着一份作者刚刚亲手扔掉的稿子，侧边栏里再没有一行能关掉它。
    twoVariants();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    const heads = await findCardJumps(document.body, HEAD);
    fireEvent.click(heads[0]);
    expect(seen.lit).toBe("i1");

    discardWithoutNote(inRow(0, "放弃"));

    // 「已拒绝」上了屏，说明那次 PATCH + 重读已经走完；这时候才谈得上灯该不该熄。
    expect(await screen.findByText("已拒绝")).toBeTruthy();
    await waitFor(() => expect(seen.lit).toBeNull());
  });

  it("leaves the lit row alone when a different row is given up", async () => {
    // 熄的只该是**被放弃的那一条**。作者预览着 X、顺手把 Y 扔了，X 那份不该跟着灭——
    // 一次「全熄了算了」能让上面那条守卫全绿，这条挡的就是那种修法。
    twoVariants();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    const heads = await findCardJumps(document.body, HEAD);
    fireEvent.click(heads[0]);
    expect(seen.lit).toBe("i1");

    discardWithoutNote(inRow(1, "放弃"));
    expect(await screen.findByText("已拒绝")).toBeTruthy();

    // 熄灯住在 effect 里，可能落在下一次提交上。多冲刷一次再断言，免得这条
    // 「没熄」是靠早看了一格换来的。
    await act(async () => {});
    expect(seen.lit).toBe("i1");
  });

  it("blows the preview out when a re-read brings the lit row back settled", async () => {
    // 收了口的条目**继续挂在清单上**（`SETTLED` 那张表），而收口这件事不一定是本机
    // 做的：同组另一条被采纳会把它顶成 `superseded`，过期会把它变成 `stale`——两种
    // 都可能是重读回来那一刻才第一次看见。
    //
    // 这条路上**没有 `finish`**（重读是被另一条的「放弃」带出来的），所以它问的确实
    // 是那道 effect 本身：亮着的那一条只要不再是 `pending`，就必须熄掉。下面那条
    // 「采纳同组的另一条」说的是作者眼里的同一件事，但它顺带经过 `finish`，那一头
    // 也会熄一次灯——两道闸门，单拆一道不算数。
    const items = twoVariants();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    const heads = await findCardJumps(document.body, HEAD);
    fireEvent.click(heads[0]);
    expect(seen.lit).toBe("i1");

    // 服务端那边 X 已经被顶掉了；作者这一侧还什么都不知道。
    items[0].status = "superseded";
    discardWithoutNote(inRow(1, "放弃"));

    expect(await screen.findByText("已作废")).toBeTruthy();
    await waitFor(() => expect(seen.lit).toBeNull());
  });

  it("blows the preview out when the sibling variant gets adopted instead", async () => {
    // 作者眼里的那一幕：同一处两个候选，他预览着 A、采纳了 B。A 是被**后端**顶掉的，
    // 前端这边一次点击都没落在 A 身上。
    //
    // **这条今天有两道闸门**：上面那道 effect，以及 `adopt` 走到终点时 `finish` 里
    // 那次无条件 `preview.clear()`。所以单把 effect 拆掉它照样绿——真正咬住
    // 「不是 `pending` 就得熄」的是上面那一条。这条留着，因为它是作者报的那个场景
    // 端到端的样子。
    twoVariants();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    const heads = await findCardJumps(document.body, HEAD);
    fireEvent.click(heads[0]);
    expect(seen.lit).toBe("i1");

    fireEvent.click(inRow(1, "应用"));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");

    expect(await screen.findByText("已作废")).toBeTruthy();
    await waitFor(() => expect(seen.lit).toBeNull());
  });
});

describe("面板 · 措辞只说到这一段", () => {
  it("never claims the whole chapter is untouched", async () => {
    // 裁决 §七。判定按自然段比，从来没算过整章——`ready` 只意味着「这一段可以
    // 照原样替换」。面板替它把话说满（「本章未改动」之类），就是拿一句应用无从
    // 知道的事去哄作者：同一章别处可能刚被改过。
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "第一段。\n第二段有锚点在这里，收尾。" },
      }),
    ]);
    const { container } = mount({
      c1: "第一段，作者又添了半句。\n第二段有锚点在这里，收尾。",
    });

    // ~~「这一段可以照原样替换」~~（判定句删了，作者 2026-09-23）；要守的是下面那两句：卡上不替判定把话说满。
    expect(await screen.findByText("待处理")).toBeTruthy();
    expect(container.textContent).not.toContain("本章");
    expect(container.textContent).not.toContain("整章");
  });
});

describe("面板 · 已变的那一档留着三条出路", () => {
  /** 同章别处被改过、锚点那一段也变了 → drifted。 */
  const drifted = () =>
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);

  it("offers all three ways out, not just apply-or-lose-it", async () => {
    // 判据 4。少掉「使用新版重做」，作者就只剩「照旧原文硬写进去」和
    // 「白丢一条提议」两条——那正是这一档要避免的二选一。
    drifted();
    mount({ c1: "开头改过甲乙丙结尾。" });

    expect(await screen.findByText("原文已变")).toBeTruthy();
    expect(screen.getByRole("button", { name: "覆盖应用" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "放弃" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "使用新版重做" })).toBeTruthy();
  });

  it("asks again by talking, and carries the new wording along", async () => {
    /*
      「重出」不新增端点、不自己造条目——再要一版只能由 agent 再调一次写工具。所以这条路
      走完，网络上不该多出任何一次写。

      **2026-09-18 起这颗按钮先开框**（P2，作者：「基于上一条提议修改，可以添加理由」），
      和「继续抽卡」（~~「在此基础上继续修改」~~，作者 10-11 改名）共用同一个框；不补话也能直接发出去，那一句自带原文的话
      自己就是一个完整的请求——不补的话发的就是它，不另补「继续抽卡」那一句默认话。
    */
    const sent = drifted();
    const { seen } = mount({ c1: "开头改过甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "使用新版重做" }));
    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));

    expect(seen.asked).toHaveLength(1);
    // 带上现在的那一段：不给新原文，agent 多半会照旧原文再提一遍一模一样的东西。
    expect(seen.asked[0].text).toContain("开头改过甲乙丙结尾。");
    expect(seen.asked[0].text).not.toContain("换一种写法");
    // 新那一版是这一条的下一版：带着「基于哪一条」出去，两版才互相跳得过去（L7）。
    expect(seen.asked[0].itemId).toBe("i1");
    expect(seen.applied).toHaveLength(0);
    expect(sent.every((one) => one.method === "GET")).toBe(true);
  });

  it("重出那一处也能补一句为什么：那句话接在自带原文那一句后面一起发", async () => {
    // 作者 09-18 的原话是「基于上一条提议修改，可以添加理由」。两句要在同一轮里一起到
    // agent 手上——分两轮发就是两次提问，第二次它已经照第一次改完了。
    drifted();
    const { seen } = mount({ c1: "开头改过甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "使用新版重做" }));
    fireEvent.change(screen.getByLabelText("继续抽卡"), {
      target: { value: "太直白了" },
    });
    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));

    expect(seen.asked).toHaveLength(1);
    expect(seen.asked[0].text).toContain("开头改过甲乙丙结尾。");
    expect(seen.asked[0].text.endsWith("太直白了")).toBe(true);
  });
});

describe("面板 · 清单不许撒谎", () => {
  /** 锚点那一段一个字没变 → 一致，屏幕上是「应用」。 */
  const ready = () =>
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);

  const patches = (sent: Sent[]) => sent.filter((one) => one.method === "PATCH");

  /** 让链走完一档、并把异步的尾巴放干净。 */
  const settle = async () => {
    await new Promise((done) => setTimeout(done, 0));
  };

  it("marks an item adopted only after the write has actually landed", async () => {
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    // 采纳先老实等历史点那一条答复回来（规格 §6.4），所以这里不是同步的。
    await waitFor(() =>
      expect(seen.applied).toEqual([
        { to: "chapter", chapterId: "c1", text: "开头丁戊己结尾。" },
      ]),
    );
    expect(seen.flushes).toBe(1);
    // 写还在半空中，这时候记 adopted 就是替它打包票。
    expect(patches(sent)).toHaveLength(0);

    setSaveStatus("saving");
    setSaveStatus("saved");

    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(patches(sent).map((one) => one.body)).toEqual(['{"status":"adopted"}']);
  });

  it("leaves the item pending when the write did not land", async () => {
    // 判据 5。`adopted ⟹ 真落盘` 这个方向必须永远成立：清单说「已采纳」而作品里
    // 没有那句话，作者就再也没有理由信这张清单了。反过来保守是可以的——顶多让他
    // 再点一次。
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("error");
    await settle();

    expect(seen.applied).toHaveLength(1); // 作品那一笔照发
    expect(patches(sent)).toHaveLength(0); // 状态一个字都没记
    expect(screen.queryByText("已采纳")).toBeNull();
    // 仍是 pending：出路还在，作者可以再点一次。卡上说清这一条落在哪儿（为什么没存上是横条那一句）。
    expect(await screen.findByText("这一条没有写进作品、也没有记成已采纳。")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "应用" })).toBeEnabled());
  });

  it("applyToWork 回了 true、链上却什么都没有：不当它落了盘，不记 adopted", async () => {
    // `settleWork` 交回 `null` 只能是这一笔什么都没往链上放（`ChangeListPanel` 的 `awaitWrite`）。当成落盘了，就是在
    // 作品一个字没动的时候记 `adopted`。
    const sent = ready();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" }, "idle", { wroteNothing: true });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("这一条没有写进作品、也没有记成已采纳。")).toBeTruthy();
    expect(seen.applied).toHaveLength(1);
    expect(seen.flushes).toBe(1);
    expect(patches(sent)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "应用" })).toBeEnabled();
  });

  it("applyToWork 自己抛了：不叫 finish 就卡死——现在当「没写」收场，卡上说一句、「应用」回来、不记 adopted", async () => {
    /*
      fe-frozen2 D。接线层算槽号的那几个函数（`slotFor`、`chapterOrderFor`……）落点找不到就抛；从前抛在 `void (async …)()` 里，
      `finish` 一次都不叫，卡一直 busy。真挂载点上撤回那一侧造得出真的抛（`change-apply.test.tsx`「fe-frozen2 D」）；采纳这一侧
      读的是点击那一刻的作品、真路径上抛不出来，这里让它抛。
    */
    const sent = ready();
    const { seen } = mount({ c1: "开头甲乙丙结尾。" }, "idle", {
      onApply: () => {
        throw new Error("落点已经不在了");
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("写进作品那一步出了意外，这一条没有写进作品、也没有记成已采纳。")).toBeTruthy();
    expect(seen.flushes).toBe(0);
    expect(patches(sent)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "应用" })).toBeEnabled();
  });

  it("will not ride a healed chain when the failure was already there", async () => {
    // 判据 12。按下去那一刻链上就挂着一次没收场的失败：这一笔的结果不可知。
    // 而 `writeQueue.handleSuccess` 会在下一笔成功时把 `failed` 清掉、接着报
    // `saved`——骑着那一档记 `adopted`，等于拿别人的成功给这一笔担保。
    // 所以这是**点击那一刻**的闸，不是等出来的结果。
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" }, "error");

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1)); // 作品那一笔照发
    expect(seen.flushes).toBe(1);

    // 链自愈了：别人的写入成功，`failed` 被清掉，整条链报 `saved`。
    setSaveStatus("saving");
    setSaveStatus("saved");
    await settle();

    expect(patches(sent)).toHaveLength(0);
    expect(screen.queryByText("已采纳")).toBeNull();
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
    // 也不许闷声不响：内容进去了、状态没记上，这件事得说给作者听
    //（`design.md §4.4` 的安全退化）。
    expect(
      screen.getByText("这一条已经写进作品了，但清单状态没记上；再点一次采纳会撞上「原文已变」。"),
    ).toBeTruthy();
  });
});

describe("面板 · 动手之前先留一个回得去的点", () => {
  /** 同一个 set 里两条都能应用的条目，锚点各在一处、互不重合。 */
  const pair = (options?: { historyFails?: boolean }) =>
    stub(
      [
        item({
          id: "i1",
          position: 0,
          target: { chapter_id: "c1", anchor: "甲乙丙" },
          payload: { text: "丁戊己" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
        item({
          id: "i2",
          position: 1,
          variantGroup: "g2",
          target: { chapter_id: "c1", anchor: "庚辛壬" },
          payload: { text: "癸子丑" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
      ],
      undefined,
      options ?? {},
    );

  const chapter = { c1: "开头甲乙丙中间庚辛壬结尾。" };
  const points = (sent: Sent[]) =>
    sent.filter((one) => one.method === "POST" && one.url.includes("/history"));

  it("saves a before-apply point first, and lets the backend name it", async () => {
    // 判据 8a。`08-25-history-versions/prd.md:17` 四个自动事件的第一条就是
    // 「应用变更集之前」，后端 `before_apply()` 从波 1 起就没人调过。
    const sent = pair();
    const { seen, setSaveStatus } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));

    const body = JSON.parse(String(points(sent)[0].body));
    // 只带这一次要应用的那一条的 id：名字（「应用变更前 · 第1章 正文」）由后端去协作记录里查、自己拼（CONTROL 2026-09-30）。
    expect(body).toEqual({ source: "before-apply", itemIds: ["i1"] });
    // 多带一个 label 就是把文案的第二个来源又造回来了（后端也会 422）。
    expect("label" in body).toBe(false);

    // 而且是**先**存点再动手：点没存下来就写进去，那扇门等于关着还说它开着。
    // （「存不下就不动手」那一半在下面第三条里，这里钉的是顺序。）
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(sent.findIndex((one) => one.url.includes("/history"))).toBeLessThan(
      sent.findIndex((one) => one.url.includes("/change-items/")),
    );
  });

  it("keeps one point per change set even across a remount", async () => {
    // 判据 8b。原文是「应用变更**集**之前」：逐条打点会让作者确认十条就多出十个
    // 几乎同时刻的点，正是 §5.2 那张表把「每次写入」判成不存的理由。
    //
    // 中间**特意重挂一次**：判据靠的必须是服务端回来的条目状态，不是组件里的一个
    // 布尔——布尔会跟着重挂回到 false，同一个 set 就又多一个点。
    const sent = pair();
    const first = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    first.setSaveStatus("saving");
    first.setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();
    first.unmount();

    const second = mount(chapter);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(second.seen.applied).toHaveLength(1));

    expect(points(sent)).toHaveLength(1);
  });

  it("does not touch the work at all when the point could not be saved", async () => {
    // 判据 8c。历史点是为「回得去」而存在的；存不下还照样动手，就是把作者唯一
    // 想回到的那一刻抹掉。所以到此为止：不写入、不 PATCH、条目留 pending。
    const sent = pair({ historyFails: true });
    const { seen } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));

    expect(seen.applied).toHaveLength(0);
    expect(seen.flushes).toBe(0);
    expect(sent.filter((one) => one.method === "PATCH")).toHaveLength(0);
    expect(screen.queryByText("已采纳")).toBeNull();
    expect(screen.getAllByRole("button", { name: "应用" })).toHaveLength(2);
    // 而且要**点名是历史点**：含混成一句「保存失败」，作者会去看正文有没有变。
    expect(
      screen.getByText(
        "采纳前要先存一个「应用变更前」的历史点，这一步没成功，所以这一条没有写进作品、也没有记成已采纳。可以再点一次。",
      ),
    ).toBeTruthy();
  });

  it("still points in a set whose only settled item was superseded from another set", async () => {
    // 「已打过点」的凭据只能是**本 set 内由采纳留下的**那一份。`superseded` 不是：
    // `change_set.py` 的 `_group` 按 `{thread_id, kind, target}` 算，**不含 set_id**
    // （docstring 自己写着 cross-change-set），而变更集是按轮建的。所以「使用新版重做」
    // 必然造出同 group、不同 set 的条目；采纳第一轮那条，会把第二轮
    // set 里的同组条目连带置成 `superseded`——那个 set 从来没有打过点。
    //
    // 这条钉的就是那个后果：作者的正文被改了，而他要回去的那一刻不存在。
    const sent = stub(
      [
        item({ id: "a", setId: "s1", variantGroup: "g1", status: "adopted" }),
        item({ id: "b", setId: "s2", variantGroup: "g1", status: "superseded" }),
        item({
          id: "c",
          setId: "s2",
          position: 1,
          variantGroup: "g2",
          target: { chapter_id: "c1", anchor: "庚辛壬" },
          payload: { text: "癸子丑" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
      ],
      [
        { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
        { id: "s2", threadId: "t1", roundId: "r2", createdAt: "2026-09-04T00:01:00Z", status: "pending" },
      ],
    );
    const { seen } = mount(chapter);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(points(sent)).toHaveLength(1);
  });

  it("still points after a discard — rejecting an item writes nothing, so nothing was pointed", async () => {
    // `rejected` 不算「已打过点」：否决一条不碰作品，也就不会有点。这一条把那个
    // 选择钉住——「简化成 `!== \"pending\"`」是下一个人非常自然会做的一次重构，
    // 做完就是：先放弃第一条、再应用第二条 → 第一次真正的写入前面没有点。
    const sent = pair();
    const { seen } = mount(chapter);

    discardWithoutNote((await screen.findAllByRole("button", { name: "放弃" }))[0]);
    expect(await screen.findByText("已拒绝")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(points(sent)).toHaveLength(1);
  });

  /** 让异步的尾巴落干净。同 `面板 · 清单不许撒谎` 里那个。 */
  const settle = async () => {
    await new Promise((done) => setTimeout(done, 0));
  };

  const patches = (sent: Sent[]) => sent.filter((one) => one.method === "PATCH");

  /*
   * 下面四条钉的是 `ensurePoint` 那两个凭据各自管什么，以及它俩一起管不到的那一块。
   *
   * 上面几条问的都是「该打的点打了没有」；这四条问的是反面——**不该再打的时候
   * 有没有忍住**，以及今天忍不住的是哪一种情形。
   */

  it("keeps one point when a failed adopt is retried inside the same mount", async () => {
    // 两个凭据里的**前一个**：`pointed.current` 那个 ref。
    //
    // 这里特意让第一次采纳写不进去——条目留 `pending`，后一个凭据
    //（「这个 set 里有没有 `adopted`」）从头到尾都是空的。所以这一条绿着，
    // 就只能是 ref 在起作用。
    const sent = pair();
    const { seen, setSaveStatus } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("error");
    await settle();

    // 状态一个字没记，条目还是 `pending`——后一个凭据确实不在场。
    expect(patches(sent)).toHaveLength(0);

    // 链好了，作者再点一次同一条。
    setSaveStatus("idle");
    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(seen.applied).toHaveLength(2));
    await settle();

    expect(points(sent)).toHaveLength(1);
  });

  it("does not point again in a set that already has an adopted item", async () => {
    // 两个凭据里的**后一个**：服务端回来的条目状态。
    //
    // 这是一次全新的挂载，`pointed.current` 是空的——所以这一条绿着，就只能是
    // 「这个 set 里已经有一条 `adopted`」在起作用。点是上一次采纳打下的，
    // 那次采纳发生在这次挂载之前（作者关掉页面又回来）。
    const sent = stub([
      item({ id: "a", setId: "s1", variantGroup: "g1", status: "adopted" }),
      item({
        id: "b",
        setId: "s1",
        position: 1,
        variantGroup: "g2",
        target: { chapter_id: "c1", anchor: "庚辛壬" },
        payload: { text: "癸子丑" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
      }),
    ]);
    const { seen } = mount(chapter);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    await settle();

    expect(points(sent)).toHaveLength(0);
  });

  /**
   * 采纳失败留在 `pending`、重挂、再采纳一次。这一段原来是一道封条（「今天就是
   * 打两个点」），**裁决下来了，翻面了。**
   *
   * 作者 2026-09-11 裁决，选项名叫**「记住，但正文变了就再存」**。原样留一句他挑的
   * 那两屏：
   *
   * ```
   * 历史
   *   ┌ 应用变更前   10:02   ← 第一次采纳（失败了）
   *   │  （重开面板，正文没动过）
   *   └ 应用变更前   10:02   ← 沿用同一个点，不新增
   *
   * 历史
   *   ┌ 应用变更前   10:02   ← 第一次采纳（失败了）
   *   ├ 应用变更前   10:09   ← 中间作者自己改过正文，所以新存一个
   * ```
   *
   * **作者没有选那个最省事的修法**（把 `pointed` 整个挪进 `sessionStorage`、只记
   * setId）：那样的话，作者在两次尝试之间改过正文，沿用的那个旧点就不再是「改之前的
   * 样子」。要的是**记忆 + 正文指纹**，两半都要——所以下面是三条，不是一条。
   */
  const remounted = async (options?: { second?: Record<string, string> }) => {
    const sent = pair();
    const first = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    await waitFor(() => expect(first.seen.applied).toHaveLength(1));
    // 链上报错：状态一个字没记，条目留在 `pending`——服务端那道凭据落空。
    first.setSaveStatus("saving");
    first.setSaveStatus("error");
    await settle();
    expect(patches(sent)).toHaveLength(0);
    first.unmount();

    // 重挂：`pointed` 那个 ref 跟着走了，第一道凭据也落空。
    const second = mount(options?.second ?? chapter);
    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(second.seen.applied).toHaveLength(1));
    await settle();
    return sent;
  };

  it("reuses the point across a remount when the text has not moved", async () => {
    // 甲。裁决的第一屏：前两道凭据都落空，第三道（记忆 + 指纹）接住了。
    expect(points(await remounted())).toHaveLength(1);
  });

  it("points again when the author edited the text between the two tries", async () => {
    // 乙。裁决的第二屏。重挂的时候作者手里那份正文已经不是打点那一刻那份了——
    // 旧点回不到「改之前的样子」，所以要一个新的。
    //
    // 添的是**另起一段**：锚点所在那一段一个字没动，两条照旧判 `ready`（`ready` 比的
    // 是段落，不是整章），所以这一条问的确实是指纹，不是「条目掉档了」。
    //
    // 只记 setId 不记指纹的话，这一条会是 1。
    const sent = await remounted({
      second: { c1: "开头甲乙丙中间庚辛壬结尾。\n作者自己又添了一段。" },
    });

    expect(points(sent)).toHaveLength(2);
  });

  it("points again when sessionStorage cannot even be reached", async () => {
    // 丙。无痕窗口、或作者在浏览器里关掉了站点数据：`sessionStorage` **取用本身
    // 就抛**，不是回 null。取不到记忆一律当作「没有记忆」，也就是照旧再打一个点。
    //
    // 兜成「就当打过了」就是把方向翻到不安全的一侧——那种浏览器里的作者从此一个
    // 回得去的点都没有。多打一个点只是历史列表里多一行。
    const restore = blockSessionStorage();
    try {
      expect(points(await remounted())).toHaveLength(2);
    } finally {
      restore();
    }
  });

  it("reuses the point for another item in the same set, not just for the same item again", async () => {
    /*
     * 丁。**记忆是按变更集记的，不是按条目记的。**
     *
     * 上面甲乙丙两次点的都是**同一条**条目，而 `item.id` 和 `item.setId` 在那里给出
     * 同一个答案——把 `ensurePoint` 里那两处 `item.setId` 一起换成 `item.id`，甲乙丙
     * 连同整个文件一条都不会红。这一条就是为那件事来的：第二次采纳换成**同一个 set
     * 里的另一条**。
     *
     * 走得到这里：`pair()` 那两条同属 `s1`。第一条采纳失败留 `pending`（服务端那道
     * 凭据整条 set 都落空），重挂（`pointed` 那道 ref 跟着走），再采纳第二条——三道
     * 凭据里前两道都不在场，答案只能由第三道给。正文一个字没动，按裁决**应该沿用**
     * 那个点：口径是「一个变更集一个点」，不是「一条条目一个点」。
     *
     * 下面两句 `applied[0]` 是这条测试的承重：它们证明前后点的**真是两条不同的条目**
     * （`i1` 改的是「甲乙丙」，`i2` 改的是「庚辛壬」）。少了它们，这一条会退化成又一遍
     * 甲，按条目记也照样绿。
     */
    const sent = pair();
    const first = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    await waitFor(() => expect(first.seen.applied).toHaveLength(1));
    expect(first.seen.applied[0]).toEqual({
      to: "chapter",
      chapterId: "c1",
      text: "开头丁戊己中间庚辛壬结尾。",
    });
    first.setSaveStatus("saving");
    first.setSaveStatus("error");
    await settle();
    expect(patches(sent)).toHaveLength(0);
    first.unmount();

    const second = mount(chapter);
    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[1]);
    await waitFor(() => expect(second.seen.applied).toHaveLength(1));
    await settle();
    expect(second.seen.applied[0]).toEqual({
      to: "chapter",
      chapterId: "c1",
      text: "开头甲乙丙中间癸子丑结尾。",
    });

    expect(points(sent)).toHaveLength(1);
  });

  it("does not remember a point the backend refused to save", async () => {
    // 记忆只许记**真的存下来了**的那一个。存不下还记，作者重开面板再试一次时这一层
    // 会答「打过了」——他手上一个回得去的点都没有，而屏幕上什么都不会说。
    const sent = pair({ historyFails: true });
    const first = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    expect(first.seen.applied).toHaveLength(0); // 存不下就不动手（裁决 2）
    await settle();
    first.unmount();

    const second = mount(chapter);
    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(2));
    await settle();

    expect(second.seen.applied).toHaveLength(0);
  });

  it("has already pointed by the time the 登场区间 gate asks, so cancelling there leaves the point behind", async () => {
    /*
     * 洞的第二半，也是明说在 `ensurePoint` 抬头里的那一段：点是在 `applyToWork`
     * **之前**打的，而收窄登场区间那道门是在 `applyToWork` **里面**才问作者的。
     * 作者在门上按取消——作品一个字没动、没发 PATCH、条目留 `pending`，历史里
     * 却已经多了一个 `before-apply` 点。
     *
     * 倒过来（先问后打点）要把门的判定提到这一层来，那就成了两处各写一遍收窄
     * 区间的后果。方向仍在安全的一侧：多一份存档，不是少一份。同样等作者裁决。
     */
    const sent = pair();
    const { seen } = mount(chapter, "idle", { applyRefused: true });

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(seen.refused).toHaveLength(1));
    await settle();

    expect(seen.applied).toHaveLength(0); // 作品一个字没写
    expect(seen.flushes).toBe(0); // 也没让链去发
    expect(patches(sent)).toHaveLength(0); // 状态没记
    expect(screen.getAllByRole("button", { name: "应用" })).toHaveLength(2); // 两条都还是 pending

    // 而点已经打过了。
    expect(points(sent)).toHaveLength(1);
  });
});

describe("面板 · 落点和落差都得说出来", () => {
  it("says where an insert will land", async () => {
    // 判据 10。`text.insert` 没有锚，`target` 里也没有第二个位置字段——落点是本章
    // 末尾这件事，只有面板能告诉作者。不说，他看见的就是一段不知道会掉在哪儿的字。
    stub([
      item({
        kind: "text.insert",
        target: { chapter_id: "c1" },
        payload: { text: "补一段结语。" },
        base: { exists: true, chapter_id: "c1", text: "开头。" },
      }),
    ]);
    mount({ c1: "开头。" });

    // 落点那句收在「展开」里（作者 2026-09-23：卡上只留理由、状态、修改的字段）。
    await expandCards();
    expect(await screen.findByText("将追加到本章末尾")).toBeTruthy();
  });

  it("does not promise a landing spot for an insert whose chapter is gone", async () => {
    // 落点那句话只在**真能落**的两档说（`ready` / `drifted`）。`assessTextInsert`
    // 还会回 `missing` 和 `unrecognised`：章不在了，或者 `chapter_id`/`text` 根本读
    // 不出来。那两档也照说，面板就会在「目标已经找不到」底下紧接着说「将追加到本章
    // 末尾」——两句话互相打架，作者只会信其中一句，而信哪一句都不对。
    stub([
      item({
        kind: "text.insert",
        target: { chapter_id: "c9" },
        payload: { text: "补一段结语。" },
        base: { exists: false, chapter_id: "c9" },
      }),
    ]);
    mount({ c1: "开头。" });

    expect(await screen.findByText("失败")).toBeTruthy();
    await expandCards();
    expect(screen.queryByText("将追加到本章末尾")).toBeNull();
  });

  /**
   * 一条改 `k1` 描述的提议。`at` 由每个测试自己说：不给就是改**初始**那一份，
   * 给了就是改那一刻自己的那一份（波 B 起 `base` 里多出来的那个字段）。
   *
   * `description` 也跟着 `at` 走——`base.description` 是「提议成形时那一刻的那一份」，
   * 喂成另一刻的文本，判定就成了 `drifted`，说的已经不是这个测试问的事了。
   */
  const card = (base: Record<string, unknown> = {}) =>
    stub([
      item({
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "concept", id: "k1", description: "初始描述。", ...base },
      }),
    ]);

  /** 卡在各刻的那几份。`@` 后空着的是初始那份。 */
  const CARD_TEXT = cardsAt({
    "concept:k1@": "初始描述。",
    "concept:k1@t3": "第三章那一刻的描述。",
  });

  /** 时间轴上认得的两刻。`t3` 是作者常停的那一刻，`t9` 是别的一刻。 */
  const TITLES: Record<string, string> = { t3: "第三章之后", t9: "第九章之后" };

  function standingAt(
    now: { id: string; title: string } | null,
    cardOverrides: Record<string, string> = {},
  ): ChangeListPanelProps["timePoint"] {
    return { now, cardOverrides, titleOf: (timeId) => TITLES[timeId] ?? null };
  }

  const T3 = { id: "t3", title: "第三章之后" };

  const NOTE =
    "这条改的是卡片的初始描述；你现在停在「第三章之后」，那一刻这张卡另有一份描述，屏幕上不会立刻变。";

  it("warns when the card reads differently at the moment the author is standing in", async () => {
    // 判据 11a。改的是**初始**那一列（`storage.py:135`），作者看的是这一刻的覆盖
    // （`card_snapshot`，`:150-156`）。采纳完屏幕上那句话一个字都不会变——不说，
    // 他会以为这一条根本没生效，然后再改一遍。
    card();
    mount({}, "idle", {
      work: { cardTextAt: CARD_TEXT },
      timePoint: standingAt(T3, { "concept:k1": "那一刻的描述。" }),
    });

    expect(await screen.findByText(NOTE)).toBeTruthy();
  });

  it("keeps quiet when this moment has no override of its own", async () => {
    // 判据 11b。无条件挂着就成了一句谁都不看的常驻噪音——真正有落差的那一次也就
    // 跟着被略过了。作者停在一个时间点上，但**这张卡**在那一刻没有覆盖。
    card();
    mount({}, "idle", {
      work: { cardTextAt: CARD_TEXT },
      timePoint: standingAt(T3, { "concept:k9": "别人的覆盖。" }),
    });

    expect(await screen.findByText("待处理")).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says nothing at all when the proposal writes to the very moment being viewed", async () => {
    // 判据 B8。这一条往 `t3` 写，作者也正停在 `t3`——**采纳完屏幕上当场就变**，
    // 没有任何落差可说。这时候还照出「改的是初始描述」那句，说的是一件根本没
    // 发生的事：作者会去找一份并不存在的差异，然后开始不信这句提醒。
    card({ at: "t3", description: "第三章那一刻的描述。" });
    mount({}, "idle", {
      work: { cardTextAt: CARD_TEXT },
      timePoint: standingAt(T3, { "concept:k1": "第三章那一刻的描述。" }),
    });

    expect(await screen.findByText("待处理")).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
    // 连另一句也不许出：这一档的正确答案是**一句都没有**，不是换一句说。
    expect(screen.queryByText(/屏幕上不会立刻变/)).toBeNull();
  });

  it("names both moments when the proposal writes to a different one than the author is viewing", async () => {
    // 写的是 `t9`，看的是 `t3`——两份互不相干的描述。只说「屏幕不会变」不够：
    // 作者得知道改的到底是哪一刻，否则他没法判断这一条该不该采纳。
    card({ at: "t9", description: "初始描述。" });
    mount({}, "idle", {
      work: { cardTextAt: cardsAt({ "concept:k1@t9": "初始描述。" }) },
      timePoint: standingAt(T3),
    });

    expect(
      await screen.findByText(
        "这条改的是「第九章之后」那一刻的描述；你现在看的是「第三章之后」那一刻的描述，屏幕上不会立刻变。",
      ),
    ).toBeTruthy();
  });

  it("does not print a bare id for a moment that is no longer on the timeline", async () => {
    // 那一刻已经被删了，`titleOf` 回 `null`。把 id 印出去就是一行看着正常、
    // 却指不到任何东西的字（`t7-gone` 对作者什么也不是）——同 `lookupTimePointTitle`
    // 那道守卫的理由。说清楚它没了，作者才知道该怎么办。
    card({ at: "t7-gone", description: "初始描述。" });
    mount({}, "idle", {
      work: { cardTextAt: cardsAt({ "concept:k1@t7-gone": "初始描述。" }) },
      timePoint: standingAt(null),
    });

    expect(
      await screen.findByText(
        "这条改的是一个已经不在时间轴上的时间点的描述；你现在看的是初始描述，屏幕上不会立刻变。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/t7-gone/)).toBeNull();
  });
});

/*
  ~~面板 · 改一改不产生新版本~~ / ~~面板 · 什么都没改就不要发那一条 PATCH~~：「改一改」作者 2026-10-11 从卡上撤了（和「在此基础上修改」合并成
  「继续抽卡」，只留让 AI 再出一版那一条）。后端 `PATCH …/payload` 留着，没有入口调它；撤的代码和这几条判据在 git 历史里。
  剩下要守的是**已经改过的那几条**：照旧带「作者已改」、照旧显示、应用时写进去的是改过的那一句（CONTROL 定）。
*/
describe("面板 · 作者改过的那几条（「改一改」撤了之后）", () => {
  function edited() {
    return item({
      base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
      target: { chapter_id: "c1", anchor: "甲乙丙" },
      payload: { text: "庚辛壬" },
      editedByAuthor: true,
    });
  }

  it("卡上照旧带「作者已改」、显示的是改过的那一句；没有「改一改」那颗按钮", async () => {
    stub([edited()]);
    mount({ c1: "开头甲乙丙结尾。" });

    expect(await screen.findByText("作者已改")).toBeTruthy();
    expect(rowText()).toContain("庚辛壬");
    expect(screen.queryByRole("button", { name: "改一改" })).toBeNull();
    expect(screen.queryByLabelText("改写这一条提议")).toBeNull();
  });

  /**
   * PRD（`08-25-change-list`）：「文本类条目就地编辑后采纳，进作品的是**编辑后**的文字」。入口撤了，库里改过的那几条还在：
   * 应用时盯着写进作品的那一串字。
   */
  it("改过的那一条应用：写进作品的是改过的那一句", async () => {
    stub([edited()]);
    const { seen } = mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    await waitFor(() =>
      expect(seen.applied).toEqual([
        { to: "chapter", chapterId: "c1", text: "开头庚辛壬结尾。" },
      ]),
    );
  });
});

describe("面板 · 把判定说出来", () => {
  it("lists every hit with its own context when the anchor is not unique", async () => {
    const twice = "第一段有锚点在这里，收尾。\n第二段又有锚点在这里，也收尾。";
    stub([item({ base: { exists: true, chapter_id: "c1", text: twice } })]);
    mount({ c1: twice });

    // ~~「目标不止一处」~~：判定句删了，按钮旁一句极短的，下面照旧列出各处让作者指（**不猜**，也不算失败）。
    expect(await screen.findByText("有 2 处一样，指一处")).toBeTruthy();
    expect(screen.getByText("待处理")).toBeTruthy();
    expect(screen.getAllByText("锚点在这里")).toHaveLength(2);
  });

  /**
   * PRD（`08-25-change-list`）：「找到 >1 处 → 列出各处位置**让作者选**，不猜」。上面那条只问到「列出来了」；
   * 这一条问「选了算数」：点第二处的「就用这一处」，换掉的就是第二处，第一处一个字不动。落点要是被算成
   * 「第一处」（猜），写进作品的那串字当场不一样。
   */
  it("点第二处的「就用这一处」：换掉的是第二处，第一处原样", async () => {
    const twice = "第一段有锚点在这里，收尾。\n第二段又有锚点在这里，也收尾。";
    const items = [item({ base: { exists: true, chapter_id: "c1", text: twice } })];
    // 正文两类第 4 批搬到了后端（单子 order-adopt-b4）：「就用这一处」交给后端那一趟，替身照真的那样判、写（`test-fixtures/textBackend.ts`）。
    const backend = textBackend(items, bookWith({ c1: twice }));
    const sent = stub(items, undefined, { backend });
    const { seen } = mount({ c1: twice }, "idle", { remote: remoteHands() });

    expect(await screen.findByText("有 2 处一样，指一处")).toBeTruthy();
    const picks = screen.getAllByRole("button", { name: "就用这一处" });
    expect(picks).toHaveLength(2);
    fireEvent.click(picks[1]);

    /*
      ~~面板交给接线层写进作品的那一份（`seen.applied`）~~：交给后端那一趟带上作者指的第几处（从 0 数）和按下那一刻那一章正文的指纹，后端照那一处写
      （第 4 批，单子 order-adopt-b4）。指的要是被算成「第一处」（猜），替身写进书里的那串字当场不一样。
    */
    const adopts = () => sent.filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    await waitFor(() => expect(adopts()).toHaveLength(1));
    expect(JSON.parse(String(adopts()[0].body))).toEqual({
      itemIds: ["i1"],
      seen: { i1: { outcome: "ambiguous", occurrence: 1, textHash: await textHash(twice) } },
      batch: ["i1"],
    });
    await waitFor(() =>
      expect(backend.book.chapters.find((one) => one.id === "c1")?.text).toBe("第一段有锚点在这里，收尾。\n第二段又有换成这一句，也收尾。"),
    );
    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(seen.applied).toEqual([]);
  });

  it("hands back the proposed wording when the target is gone", async () => {
    stub([item({ base: { exists: true, chapter_id: "c1", text: "从前有锚点在这里。" } })]);
    mount({ c1: "整段删掉了。" });

    // ~~「目标已经找不到」~~ → 卡上写「失败」（作者 2026-09-23），不摆应用 / 放弃。
    expect(await screen.findByText("失败")).toBeTruthy();
    // 提议内容照给——面板不替他指一个落点。
    expect(screen.getByText("换成这一句")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "放弃" })).toBeNull();
  });

  it("says so plainly instead of guessing at a kind it does not know", async () => {
    stub([item({ kind: "plan.node.move", target: { id: "n1" }, payload: {} })]);
    mount({});

    // ~~「这一条我暂时不认识」~~ → 「失败」：不认识也不猜。
    expect(await screen.findByText("失败")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
  });

  it("reads the items in the order the agent proposed them", async () => {
    // 后端不保证返回顺序；agent 提的顺序就是作者该读的顺序。
    stub([
      item({ id: "i2", position: 1, target: { chapter_id: "c1", anchor: "第二处" } }),
      item({ id: "i1", position: 0, target: { chapter_id: "c1", anchor: "第一处" } }),
    ]);
    mount({ c1: "只留第一处。" });

    await waitFor(() => expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1));
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain("原文已变"); // position 0，锚点还在
    expect(rows[1].textContent).toContain("失败"); // position 1，锚点没了
  });
});

describe("面板 · 同一处（「回复」里那一行折着时、展开里每一步）", () => {
  /*
    ~~「同一处只占一行」：整格清单里同一处合成一行（`MergedRow`）、默认折着、收起回位（D59）~~——整格那一路 CONTROL 2026-09-23 D
    删了，那一行搬到了「回复」里（`CollabRound` 的 `FoldedRow`）。那一层的几件事在真挂载点上问（`variants/same-spot.test.tsx`：
    合成一行、默认折着、两处不合、同一处赢过同类、收起回位）；这里留下的是面板这一层的事——折着时那一行的「最初 → 最后」
    （`sameSpotOf`），展开里每一步那张卡（`onlyItemId` + `sameSpot`），以及「合并的是显示，不是决定」（判据 7）。
  */

  /** 作者当前的作品。 */
  const CHAPTER = "开头甲乙丙结尾。";

  /**
   * 同一段被连着改两刀：A1 把「甲乙丙」换成「丁戊己」，A2 接着把「丁戊己」换成
   * 「庚辛壬」。
   *
   * 两条的 `base.text` 都是**提议时**那一版（`change_set.proposal_base` 的
   * docstring 写着 "at proposal time, never at adoption"），所以 A2 的 base 里根本
   * 没有「丁戊己」。产品里 AI 一轮提不出这个形状（`propose_text_change` 只收正文里有的原文）；作者会遇到它的那条路是
   * 「先采纳 A1 → AI 接着提 A2 → 又撤销 A1」。
   */
  const chainItems = () => [
    item({
      id: "a1",
      position: 0,
      variantGroup: "g1",
      target: { chapter_id: "c1", anchor: "甲乙丙" },
      payload: { text: "丁戊己" },
      rationale: "先换掉这一句",
      base: { exists: true, chapter_id: "c1", text: CHAPTER },
    }),
    item({
      id: "a2",
      position: 1,
      variantGroup: "g2",
      target: { chapter_id: "c1", anchor: "丁戊己" },
      payload: { text: "庚辛壬" },
      rationale: "再润一次",
      base: { exists: true, chapter_id: "c1", text: CHAPTER },
    }),
  ];
  const chain = () => stub(chainItems());
  const RUN = ["a1", "a2"] as const;

  it("叠加认得出这是一处：两刀同一处 → 一串；两处各一刀 → 没有", () => {
    // 「同一处」是叠出来的副产品，不是「同一章」「长得像」——两处互不相干的改动合成一行，作者就会以为中间那一段也被动过。
    expect(sameSpotRuns(chainItems(), work({ chapters: { c1: CHAPTER } }))).toEqual([["a1", "a2"]]);
    const apart = [
      item({
        id: "b1",
        position: 0,
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
      }),
      item({
        id: "b2",
        position: 1,
        variantGroup: "g2",
        target: { chapter_id: "c1", anchor: "庚辛壬" },
        payload: { text: "癸子丑" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
      }),
    ];
    expect(sameSpotRuns(apart, work({ chapters: { c1: "开头甲乙丙中间庚辛壬结尾。" } }))).toEqual([]);
  });

  it("折着时那一行：一个「前→后」，从作者现在那一句到两刀都落完之后；一颗批阅按钮都没有", async () => {
    // §4.3。作者眼里那是**一处**被改了，不是两条各改各的——摊成两行，他得自己在脑子里把它们叠起来才知道这一段最后长什么样。
    chain();
    mount({ c1: CHAPTER }, "idle", { sameSpotOf: [...RUN] });

    expect(await screen.findByText("这一处被连着改了 2 次")).toBeTruthy();
    // 收着只两行（同单张卡，作者 2026-09-23 P2）；三个字整个换掉是上下对照那种，两行里只有改完之后那一段。「展开」看前→后两头。
    expect(screen.queryByText("甲乙丙")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(screen.getByText("甲乙丙")).toBeTruthy();
    expect(screen.getByText("庚辛壬")).toBeTruthy();
    // 中间那一版不该出现在这一行上：它既不是作者现在有的，也不是他将会得到的。
    expect(screen.queryByText("丁戊己")).toBeNull();
    // §4.6：合并那一行自己不摆任何采纳按钮——那会造出一个「一次点掉两条」的新粒度。
    for (const name of ["应用", "覆盖应用", "放弃", "连同它依赖的那几条一起采纳"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("胶囊：折着（兜底登记）、展开（卡上登记）手里一样，和卡上那几颗按钮一致（第 1 步能应用；第 2 步的「应用」是连同依赖一起采纳）", async () => {
    /*
      返修 R1 查的第二件事。~~展开里的每一步（`place !== undefined`）一律不给胶囊「应用」~~——那一格照抄的是主界面预览的规矩；
      卡上的「应用」照判定摆，第 1 步 `ready` 就有。第 2 步单独判「找不到」，胶囊上的「应用」就是卡上那颗「连同它依赖的那几条
      一起采纳」（CONTROL 2026-09-23 C），~~没有~~。折着时卡没画出来，登记的是兜底那一份（`deckOnly`），它得按同一轮叠一遍才
      知道第 2 步接在谁后面，不然折着、展开手里不一样。
    */
    const decks = new Map<string, LiveDeckHandle>();
    const liveDeck = (handle: LiveDeckHandle) => {
      decks.set(handle.itemId, handle);
      return () => {
        if (decks.get(handle.itemId) === handle) decks.delete(handle.itemId);
      };
    };
    const hands = (itemId: string) => {
      const handle = decks.get(itemId);
      return handle === undefined
        ? null
        : {
            adopt: handle.adopt !== null,
            reject: handle.reject !== null,
            revise: handle.revise !== null,
            undo: handle.undo !== null,
          };
    };

    chain();
    const folded = mount({ c1: CHAPTER }, "idle", { deckOnly: true, liveDeck });
    await waitFor(() => expect(decks.size).toBe(2));
    const fromFallback = { a1: hands("a1"), a2: hands("a2") };
    expect(fromFallback).toEqual({
      a1: { adopt: true, reject: true, revise: true, undo: false },
      a2: { adopt: true, reject: true, revise: true, undo: false },
    });
    folded.unmount();
    expect(decks.size).toBe(0);

    chain();
    mount({ c1: CHAPTER }, "idle", { sameSpot: [...RUN], liveDeck });
    await waitFor(() => expect(decks.size).toBe(2));
    const rows = screen.getAllByRole("listitem");
    // 卡上：第 1 步有「应用」；第 2 步给的是「连同它依赖的那几条一起采纳」，没有单独的「应用」。
    expect(within(rows[0]).getByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(within(rows[1]).queryByRole("button", { name: "应用" })).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: "连同它依赖的那几条一起采纳" })).toBeInTheDocument();
    await act(async () => undefined);
    expect({ a1: hands("a1"), a2: hands("a2") }).toEqual(fromFallback);
  });

  it("feeds each expanded step the state the step before it left behind", async () => {
    // §4.4。展开里第二条的「前」是**上一步之后的中间态**（「丁戊己」），不是作者
    // 当前作品里的那一句。喂错了它就只剩一片「全是新增」——等于什么都没说。
    chain();
    mount({ c1: CHAPTER }, "idle", { sameSpot: [...RUN] });

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const rows = screen.getAllByRole("listitem");
    // 三个字整个换掉，判成上下对照的那种：卡上收着的两行只摆改完之后那一段（fead9a8），前→后两头要点「展开」看。
    for (const row of rows) fireEvent.click(within(row).getByRole("button", { name: "展开" }));
    expect(within(rows[0]).getByText("甲乙丙")).toBeTruthy();
    expect(within(rows[0]).getByText("丁戊己")).toBeTruthy();
    // 这一条就是判据：判定说「目标已经找不到」，那一档本来只给提议内容
    //（「庚辛壬」），「丁戊己」只可能来自上一步的中间态。
    expect(within(rows[1]).getByText("丁戊己")).toBeTruthy();
    expect(within(rows[1]).getByText("庚辛壬")).toBeTruthy();
  });

  it("says the later step is waiting its turn instead of calling it lost", async () => {
    // §4.7 的措辞。A2 的锚点是 A1 写出来的那句话，`assess` 照实回答 `missing`——
    // 但照 `headline` 那句「目标已经找不到」说出去，作者会以为这条提议烂了。
    chain();
    mount({ c1: CHAPTER }, "idle", { sameSpot: [...RUN] });

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const rows = screen.getAllByRole("listitem");
    // ~~「这一条是接着上面那一条改出来的：……」~~——作者 2026-09-23 嫌判定句啰嗦，只留一句极短的；也不算「失败」。
    expect(within(rows[1]).getByText("接在上一步后面")).toBeTruthy();
    expect(within(rows[1]).getByText("待处理")).toBeTruthy();
    expect(within(rows[1]).queryByText("失败")).toBeNull();
    // 第一条没有接在谁后面：照常能应用，没有那一句。
    expect(within(rows[0]).getByRole("button", { name: "应用" })).toBeTruthy();
    expect(within(rows[0]).queryByText("接在上一步后面")).toBeNull();
  });

  it("keeps every decision at the same grain it had before", async () => {
    // §4.6。合并的是显示，不是决定：展开里每一条还是那一条，出路一个不多一个不少。
    chain();
    mount({ c1: CHAPTER }, "idle", { sameSpot: [...RUN] });

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]).getByRole("button", { name: "应用" })).toBeTruthy();
    // ~~「改一改」~~：作者 2026-10-11 和「在此基础上修改」合并成「继续抽卡」。
    expect(within(rows[0]).getByRole("button", { name: "继续抽卡" })).toBeTruthy();
    expect(within(rows[0]).getByRole("button", { name: "放弃" })).toBeTruthy();
    expect(within(rows[1]).getByRole("button", { name: "放弃" })).toBeTruthy();
    // 两条都还在，各自的理由也都还在。
    expect(screen.getByText("先换掉这一句")).toBeTruthy();
    expect(screen.getByText("再润一次")).toBeTruthy();
  });

  it("adopting the first step writes only the first step", async () => {
    // **判据 7 —— 这一整轮的命门。** 采纳走的是 `assess(item, work).apply`，对着作者
    // 当前的作品算；合并出来的那份文本没有任何一条路能通到写入。
    // 从叠加结果里取「写什么」，这里写进去的就会是「开头庚辛壬结尾。」——作者只点了
    // 第一条，第二条的改动却被静默地一起写了下去。
    chain();
    const { seen } = mount({ c1: CHAPTER }, "idle", { sameSpot: [...RUN] });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    await waitFor(() =>
      expect(seen.applied).toEqual([
        { to: "chapter", chapterId: "c1", text: "开头丁戊己结尾。" },
      ]),
    );
    expect(JSON.stringify(seen.applied)).not.toContain("庚辛壬");
  });

  /**
   * 同一处被连着改两刀，**而且后一刀单独也落得下去**：A1 把「甲乙」换成「丁戊」，
   * A2 把紧挨着的「丙」换成「己」。两条的区间相邻，叠加算作一处；但「丙」在
   * 作者当前的作品里本来就有，所以 A2 自己那一档是 `ready`——作者可以只点它。
   * 这也是产品里真会遇到的那个形状（两条的原文都在正文里）。
   */
  const abutting = () =>
    stub([
      item({
        id: "d1",
        position: 0,
        variantGroup: "g1",
        target: { chapter_id: "c1", anchor: "甲乙" },
        payload: { text: "丁戊" },
        rationale: "先换掉前面这两个字",
        base: { exists: true, chapter_id: "c1", text: CHAPTER },
      }),
      item({
        id: "d2",
        position: 1,
        variantGroup: "g2",
        target: { chapter_id: "c1", anchor: "丙" },
        payload: { text: "己" },
        rationale: "顺手把后面这个字也换了",
        base: { exists: true, chapter_id: "c1", text: CHAPTER },
      }),
    ]);

  it("adopting only the second step writes the second step and nothing else", async () => {
    // **判据 7 —— 「合并的是显示，不是决定」被打破时的那一屏。**
    // `assess` 一旦改成对着合并视图算，A2 的 `apply` 就是从中间态「开头丁戊丙结尾。」
    // 上算出来的，写进作品的会是「开头丁戊己结尾。」：作者只点了 A2，A1 的改动跟着
    // 静默落了地。这一档不会自己红——作品当场看起来好好的，只有作者第二天发现里面
    // 多了一段他没采纳过的话。所以这条断言得盯着**写进去的那串字**。
    abutting();
    const { seen } = mount({ c1: CHAPTER }, "idle", { sameSpot: ["d1", "d2"] });

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const rows = screen.getAllByRole("listitem");
    // 作者在 A2 这一条上按下的那个「把它写进作品」的按钮。判定对着作者的作品算时
    // 它是「应用」；改成对着合并视图算，同一个动作会挪到「覆盖应用」那一档
    //（合并视图里这一段已经不是 `base.text` 那一版了，判定于是说「已变」）。
    // 两档都认，变异才没法靠换一句措辞从这条断言底下溜走。
    const adopt =
      within(rows[1]).queryByRole("button", { name: "应用" }) ??
      within(rows[1]).getByRole("button", { name: "覆盖应用" });
    fireEvent.click(adopt);

    await waitFor(() =>
      expect(seen.applied).toEqual([
        { to: "chapter", chapterId: "c1", text: "开头甲乙己结尾。" },
      ]),
    );
    expect(JSON.stringify(seen.applied)).not.toContain("丁戊");
  });

  /**
   * 挂**点下去的那一张卡**（第 2 步：`onlyItemId` + 它那一串），而且**把写下去的东西真的写回作品**。
   *
   * 上面那个 `mount` 的 `applyToWork` 只记一笔就完事，作者的作品从头到尾一个字没
   * 变——而 §4.7 那条链存在的全部理由就是「第二条的判定要对着第一条写完之后的作品
   * 算」。用那个 helper 去测这条链，等于先把要测的东西抹掉了。
   *
   * 写入链那两档仍然由测试自己扳（和 `mount` 同一套：走到 `saved` / `error` 就兑现 `settleWork` 交回的那一下）。
   * ~~面板认的是那一档的跳变，一步跨过去它就永远等不到~~：面板现在认的是落定那一下，不看跳变（fe-writeq）。
   */
  function Live({
    chapters,
    seen,
    saveStatus,
    settleWork,
  }: {
    chapters: Record<string, string>;
    seen: Harness;
    saveStatus: WriteStatus;
    settleWork: () => Promise<boolean>;
  }) {
    const [text, setText] = useState(chapters);
    const preview = usePreviewStub(seen);
    return (
      <ChangeListPanel
        threadId="t1"
        onlyItemId="a2"
        sameSpot={RUN}
        work={work({ chapters: text })}
        undoWork={NO_UNDO_WORK}
        timePoint={NO_TIME}
        applyToWork={async (apply) => {
          // 记「写进作品的是什么」：章节正文那一种摘掉 `edits`（改在哪儿，EXP-BATCH17「单 36 补」给节拍范围用的；位置对不对在 `beatEdge.test.ts`、e2e `beat-edge`）。
          seen.applied.push(withoutEdits(apply) ?? apply);
          if (apply.to === "chapter") {
            setText((prev) => ({ ...prev, [apply.chapterId]: apply.text }));
          }
          return true;
        }}
        settleWork={() => {
          seen.flushes += 1;
          return settleWork();
        }}
        saveStatus={saveStatus}
        onRefine={(itemId, said) => seen.asked.push({ itemId, text: said })}
        preview={preview}
        // 这一条链问的是「第二条对着第一条写完之后的作品算」，跟热刷新无关：
        // 这个数从头到尾不动，重读只会由链自己那几次 `reload` 带出来。
        activity={0}
      />
    );
  }

  function mountLive(chapters: Record<string, string>) {
    // `Live` 那一头没有「按取消」的支线，`refused` 从头到尾是空的。
    const seen: Harness = {
      applied: [],
      echoes: [],
      refused: [],
      flushes: 0,
      asked: [],
      previewed: [],
      recalled: [],
      revealed: [],
      lit: null,
    };
    let waiting: ((wrote: boolean) => void)[] = [];
    const settleWork = () => new Promise<boolean>((resolve) => waiting.push(resolve));
    const view = render(<Live chapters={chapters} seen={seen} saveStatus="idle" settleWork={settleWork} />);
    return {
      ...view,
      seen,
      setSaveStatus: (status: WriteStatus) => {
        if (status === "saved" || status === "error") {
          const landed = waiting;
          waiting = [];
          for (const resolve of landed) resolve(status === "saved");
        }
        view.rerender(<Live chapters={chapters} seen={seen} saveStatus={status} settleWork={settleWork} />);
      },
    };
  }

  /** 走完一步：链在等写入落地，测试替写入链扳那两档。 */
  const landed = async (live: ReturnType<typeof mountLive>) => {
    live.setSaveStatus("saving");
    live.setSaveStatus("saved");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  };

  const TOGETHER = "连同它依赖的那几条一起采纳";

  it("adopts the whole chain one item at a time, through the very same path", async () => {
    // §4.7。「一起采纳」按提议顺序逐条走**现有**的采纳通路，不新造一条批量写入的路
    //（写作品只能走 `session.*`，规格 §6.7）。
    const sent = chain();
    const live = mountLive({ c1: CHAPTER });

    fireEvent.click(await screen.findByRole("button", { name: TOGETHER }));

    await waitFor(() => expect(live.seen.applied).toHaveLength(1));
    await landed(live);
    await waitFor(() => expect(live.seen.applied).toHaveLength(2));
    await landed(live);

    // 两笔，按提议顺序，**第二笔是在第一笔的结果上算出来的**——它的判定用的是
    // 「开头丁戊己结尾。」，不是作者点下去那一刻的「开头甲乙丙结尾。」。
    expect(live.seen.applied).toEqual([
      { to: "chapter", chapterId: "c1", text: "开头丁戊己结尾。" },
      { to: "chapter", chapterId: "c1", text: "开头庚辛壬结尾。" },
    ]);
    // 状态各记各的，走的是同一条 PATCH，没有任何「一次记两条」的端点。
    expect(
      sent
        .filter((one) => one.method === "PATCH")
        .map((one) => `${one.url.split("/change-items/")[1]} ${one.body}`),
    ).toEqual(['a1/status {"status":"adopted"}', 'a2/status {"status":"adopted"}']);
    // 一个变更集只打一个点——「一起采纳」不是十条就十个点（`pointed` 那道门是承重的，见 `onlyItemId` 头上那一段）。
    expect(
      sent.filter((one) => one.method === "POST" && one.url.includes("/history")),
    ).toHaveLength(1);
    // 一路走完，不留「停在哪一步」那句话。
    expect(screen.queryByText(/^一起采纳停在第/)).toBeNull();
  });

  it("stops the chain where it broke instead of pushing on — and says where", async () => {
    // 中途一条不成就停下。硬走下去，第二条会落在一份「第一条没写成」的作品上——
    // 那正是它的锚点不存在的地方，结果不是写错就是白丢一条。
    const sent = chain();
    const live = mountLive({ c1: CHAPTER });

    fireEvent.click(await screen.findByRole("button", { name: TOGETHER }));

    await waitFor(() => expect(live.seen.applied).toHaveLength(1));
    live.setSaveStatus("saving");
    live.setSaveStatus("error");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(live.seen.applied).toHaveLength(1); // 第二条根本没动手
    expect(sent.filter((one) => one.method === "PATCH")).toHaveLength(0);
    expect(
      screen.getByText("一起采纳停在第 1 步：这一步没有写进作品、也没有记成已采纳。第 2 步没有写。"),
    ).toBeInTheDocument();
  });

  it("does not start the chain at all when the before-apply point could not be saved", async () => {
    // 第一条就没走成。历史点是为「回得去」而存在的，存不下还照样往下走，等于把那扇
    // 门关上了还告诉作者门开着——一次点两条只会把它关得更死。
    stub(chainItems(), undefined, { historyFails: true });
    const live = mountLive({ c1: CHAPTER });

    fireEvent.click(await screen.findByRole("button", { name: TOGETHER }));

    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(live.seen.applied).toHaveLength(0);
    expect(live.seen.flushes).toBe(0);
    // 第 1 步那句「历史点没存下来」记在这一份面板上，可这一份只画第 2 步那张卡——停下那句话得把事说出来。
    expect(await screen.findByText(/^一起采纳停在第 1 步：/)).toBeInTheDocument();
  });

  it("一起采纳走到一步 applyToWork 抛了：链停下说是哪一步、后面没写，不卡在等（fe-frozen2 D）", async () => {
    const sent = chain();
    mount({ c1: CHAPTER }, "idle", {
      sameSpot: [...RUN],
      onApply: () => {
        throw new Error("落点已经不在了");
      },
    });
    const rows = await waitFor(() => {
      const found = screen.getAllByRole("listitem");
      expect(found).toHaveLength(2);
      return found;
    });
    fireEvent.click(within(rows[1]).getByRole("button", { name: "连同它依赖的那几条一起采纳" }));
    expect(await screen.findByText("一起采纳停在第 1 步：写进作品那一步出了意外。第 2 步没有写。")).toBeTruthy();
    expect(sent.filter((one) => one.method === "PATCH")).toHaveLength(0);
    expect(within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: "应用" })).toBeEnabled();
  });
});

describe("面板 · 协作那边一有动静，它自己再读一遍", () => {
  it("re-reads when the collab side reports activity — the author touches nothing", async () => {
    // 作者原话：「变更清单应该是热刷新的，不要刷新按钮」。
    //
    // 这一格仍然**不轮询**——定时刷新会在作者读到一半时把列表换掉，那条理由一个字
    // 没变。换掉的是触发的时机：`activity` 只在协作那一侧真的可能刚生出新条目的时候
    // 涨（某次工具调用有了返回、一轮结束）。agent 不动，这一格一次都不重读。
    //
    // 这里喂的是 props，所以它证明的是「给了信号我会重读」。**「线真的接上了」不在
    // 这一层**：`VariantAWrite.test.tsx` 那边两格都真挂着，问的是同一件事的另一半。
    //
    // ~~agent 又提了一条，这一格重读之后多出一行~~：整格清单那一路删了（CONTROL 2026-09-23 D），这一格只画它那一条；新提的
    // 那一条在产品里是另一次 `propose_*`、「回复」里另一张卡。重读要让这一张看见的，是**它自己**在服务端变了——被同组另一版
    // 顶掉、过期、被别的窗口处理掉。
    const items = [
      item({
        id: "i1",
        position: 0,
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间癸子丑结尾。" },
      }),
    ];
    stub(items);
    const { bumpActivity } = mount({ c1: "开头甲乙丙中间癸子丑结尾。" });

    await waitFor(() => expect(rowText()).toContain("丁戊己"));
    expect(screen.getByRole("button", { name: "应用" })).toBeInTheDocument();

    // 服务端那边它已经被顶掉了。屏幕上这一张是上一次读回来的，它不会自己知道。
    items[0].status = "superseded";
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "应用" })).toBeInTheDocument();

    // 协作那一侧报了一件事。**作者一颗按钮都没点。**
    bumpActivity();

    expect(await screen.findByText("已作废")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
  });

  it("keeps no refresh button anywhere on the normal screen", async () => {
    // 作者要的是「不要刷新按钮」，不是「把刷新按钮换个名字」。所以断的不是某一颗
    // 按钮不在，是**这两个字整块屏幕上一个都没有**——换成「重新读取」「再读一遍」
    // 之类的同义词照样得从这条断言底下过。
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);
    const { container } = mount({ c1: "开头甲乙丙结尾。" });

    await waitFor(() => expect(rowText()).toContain("丁戊己"));
    expect(container.textContent ?? "").not.toContain("刷新");
    expect(container.textContent ?? "").not.toContain("再读一次");
  });

  it("hands the author a re-read when the list never came back", async () => {
    // 唯一还留着一颗按钮的那一档。清单读不出来的时候 `activity` 帮不上忙：agent
    // 那边可能根本没在跑，屏幕上除了一句「清单没读出来」什么都没有，作者手上就
    // **一条路都没有**，只能整页刷新。
    //
    // 这不是把刷新按钮挪了个地方——上一条断言了正常态一颗都没有。
    let failing = true;
    const items = [
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        const json = (value: unknown) =>
          new Response(JSON.stringify(value), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (url.includes("/change-sets") && failing) {
          return new Response(JSON.stringify({ error: "internal", detail: "清单库读不动" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/items")) return json(items);
        if (url.includes("/change-sets")) {
          return json([
            {
              id: "s1",
              threadId: "t1",
              roundId: "r1",
              createdAt: "2026-09-04T00:00:00Z",
              status: "pending",
            },
          ]);
        }
        return json({});
      }),
    );
    mount({ c1: "开头甲乙丙结尾。" });

    expect(await screen.findByText("清单没读出来")).toBeTruthy();

    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "再读一次" }));

    await waitFor(() => expect(rowText()).toContain("丁戊己"));
    expect(screen.queryByText("清单没读出来")).toBeNull();
  });
});

describe("面板 · 结构族摆出来的样子", () => {
  /**
   * 判定层摆对了字段、面板渲染错——在这一族之前，全绿。`FieldRows` / `Faces` /
   * `askAgainFields` 只有 `typecheck` 兜着，而类型对「摆了几行」「行里印的是 `t7`
   * 还是「入司夜」」一个字都不说。
   *
   * 所以这里断言的是**屏幕上真的出现了那几个字段的「前→后」**，不是快照：快照会把
   * 「印了 id」和「印了标题」一并录成对的，改坏了也只是要人重录一遍。
   */

  type Moment = {
    title: string;
    /** 不写：有下级的是分组，别的是时间点（只有分组能挂下级）。 */
    kind?: "point" | "folder";
    description?: string;
    parentId?: string | null;
    afterId?: string | null;
  };

  /** 时间轴按 id 喂。`parentId` / `afterId` 不写就是顶层 / 排在最前。 */
  function timeline(table: Record<string, Moment>): WorkText["timePoint"] {
    return (id) => {
      const row = table[id];
      if (row === undefined) return undefined;
      return {
        id,
        kind: row.kind ?? (Object.values(table).some((other) => other.parentId === id) ? "folder" : "point"),
        title: row.title,
        description: row.description ?? "",
        parentId: row.parentId ?? null,
        afterId: row.afterId ?? null,
      };
    };
  }

  /**
   * 一棵够用的时间轴：两层、每层都有兄弟，`sf4` 是还空着的卷二。
   *
   * **标题里一个 id 的字样都没有**——「屏幕上有没有裸 id」这个问题才问得出口。
   */
  const MOMENTS: Record<string, Moment> = {
    sf2: { title: "卷一 · 青绫" },
    t1: { title: "入司夜", description: "入司那一夜的旧描述", parentId: "sf2" },
    t2: { title: "名册被点", parentId: "sf2", afterId: "t1" },
    sf3: { title: "青绫案发", parentId: "sf2", afterId: "t2" },
    t3: { title: "青绫抵司", parentId: "sf3" },
    t4: { title: "南市火后", parentId: "sf3", afterId: "t3" },
    sf4: { title: "卷二 · 未名" },
  };

  const WORK: Partial<WorkText> = { timePoint: timeline(MOMENTS) };

  /** 那一条条目自己那一块的文字。「屏幕上没有裸 id」要问它，问整页会把页头也算进去。 */
  /*
    字段逐行（`FieldRows`）在卡的「展开」里（作者 2026-09-23：收着只两行）。下面几条问的都是逐行那一份，挂上之后先展开。
  */
  function itemBlock(label: string): string {
    const block = screen.getByText(label).closest("li");
    expect(block).not.toBeNull();
    return block?.textContent ?? "";
  }

  it("改名只摆真的变了的那一行——只改标题，就不出现「描述」「上级」「排在谁后面」", async () => {
    // §8.3。多摆一行就是在告诉作者「这一条也会动它」；描述那一行尤其要命——
    // 屏幕上会写着「描述：旧 → 旧」，看起来像这一条会把描述再写一遍。
    stub([
      item({
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "初雪那夜" },
        base: { exists: true, id: "t1", title: "入司夜", description: "入司那一夜的旧描述" },
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    expect(await screen.findByText("标题")).toBeTruthy();
    expect(screen.getByText("入司夜")).toBeTruthy();
    expect(screen.getByText("初雪那夜")).toBeTruthy();

    expect(screen.queryByText("描述")).toBeNull();
    expect(screen.queryByText("上级")).toBeNull();
    expect(screen.queryByText("排在谁后面")).toBeNull();
    expect(screen.queryByText("入司那一夜的旧描述")).toBeNull();

    // 结构族没有「那一个字符串」可以就地改（`PROPOSED_KEY`），从前就不摆「改一改」——摆出来开的会是个空编辑框，存下去写回的是
    // 半条提议。「改一改」作者 2026-10-11 整个撤了，这一句照旧成立。
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "改一改" })).toBeNull();
  });

  it("挪一条时刻：两行都摆出来，而且印的是时刻标题、不是 id", async () => {
    // 作者不认识 `t2`。这一条咬的不只是「标题出现了」，还有**一个裸 id 都没有**。
    stub([
      item({
        kind: "time.point.move",
        target: { id: "t3" },
        payload: { parent_id: "sf2", after_id: "t2" },
        base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    expect(await screen.findByText("上级")).toBeTruthy();
    expect(screen.getByText("青绫案发")).toBeTruthy(); // 前：sf3
    expect(screen.getByText("卷一 · 青绫")).toBeTruthy(); // 后：sf2
    expect(screen.getByText("排在谁后面")).toBeTruthy();
    expect(screen.getByText("（无）")).toBeTruthy(); // 前：本来排在最前
    expect(screen.getByText("名册被点")).toBeTruthy(); // 后：t2

    const block = itemBlock("上级");
    expect(block).not.toContain("sf2");
    expect(block).not.toContain("sf3");
    expect(block).not.toContain("t2");
  });

  it("删一条时刻：只剩「整条 → 删除」，标题那一行被它吞掉", async () => {
    // §8.4 规则 3 的前半句。同时摆「标题：甲 → 乙」和「整条：删除」是在说一件
    // 自相矛盾的事。
    stub([
      item({
        kind: "time.point.remove",
        target: { id: "t4" },
        payload: {},
        base: { exists: true, id: "t4", title: "南市火后" },
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    expect(await screen.findByText("整条")).toBeTruthy();
    expect(screen.getAllByText("南市火后").length).toBeGreaterThan(0);
    // 「删除」两处：首行的修改类型 badge，和逐行里那一格的值。要的是后面那一格。
    expect(screen.getAllByText("删除").filter((one) => !one.hasAttribute("data-act-badge"))).toHaveLength(1);
    expect(screen.queryByText("标题")).toBeNull();
  });

  /*
    改在场区间那一类（作者 10-15：「现在修改设定卡的在场退场时间时，预览卡片中无显示，需要添加对应显示」）自己一支卡面（`ExistenceRows`、
    `existenceEnds`）。~~「起于 / 止于」、空写「（无）」~~：字照全书别处的说法，「登场 / 退场」，空写「一开始就在」「一直在」。
  */
  const existence = (payload: Record<string, unknown>, before: { from: string | null; until: string | null }, status: ChangeItemView["status"] = "pending") =>
    item({
      kind: "card.existence",
      status,
      target: { kind: "concept", id: "k1" },
      payload,
      base: { exists: true, kind: "concept", id: "k1", exists_from: before.from, exists_until: before.until },
    });
  const existenceNow = (now: { from: string | null; until: string | null }) => ({
    ...WORK,
    cardExistence: () => ({ existsFrom: now.from, existsUntil: now.until }),
  });
  const face = () => document.querySelector<HTMLElement>("[data-existence-face]");
  const end = (side: "from" | "until") => face()?.querySelector<HTMLElement>(`[data-existence-end="${side}"]`) ?? null;

  it("卡片的在场区间：只动了登场，退场那一行就不出现；「一开始就在」划掉 → 青绫抵司", async () => {
    stub([existence({ exists_from: "t3" }, { from: null, until: null })]);
    mount({}, "idle", { work: existenceNow({ from: null, until: null }) });
    await expandCards();

    expect(await screen.findByText("登场")).toBeTruthy();
    expect(end("from")?.textContent).toBe("登场一开始就在→青绫抵司");
    expect(end("from")?.querySelector(".line-through")?.textContent).toBe("一开始就在");
    expect(end("until")).toBeNull();
    expect(screen.queryByText("退场")).toBeNull();
    expect(itemBlock("登场")).not.toContain("t3");
  });

  it("只改退场、改成一直在：「南市火后」划掉 → 一直在", async () => {
    stub([existence({ exists_until: null }, { from: null, until: "t4" })]);
    mount({}, "idle", { work: existenceNow({ from: null, until: "t4" }) });
    await expandCards();
    expect(await screen.findByText("退场")).toBeTruthy();
    expect(end("until")?.textContent).toBe("退场南市火后→一直在");
    expect(end("from")).toBeNull();
  });

  it("没改出东西（本来就一直在，又提一直在）：照样说它提了什么，标「（不变）」，不是一张空卡", async () => {
    stub([existence({ exists_until: null }, { from: null, until: null })]);
    mount({}, "idle", { work: existenceNow({ from: null, until: null }) });
    await expandCards();
    expect(await screen.findByText("退场")).toBeTruthy();
    expect(end("until")?.textContent).toBe("退场一直在（不变）");
  });

  it("收着的时候那两行也说得出改了什么", async () => {
    stub([existence({ exists_from: "t2", exists_until: null }, { from: null, until: "t4" })]);
    mount({}, "idle", { work: existenceNow({ from: null, until: "t4" }) });
    const peek = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-card-peek]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(peek.textContent).toBe("登场：一开始就在 名册被点 · 退场：南市火后 一直在");
  });

  it("时刻在书里查不到（id 长得像编号）：不印编号，说「书里没有的一个时间点」", async () => {
    stub([existence({ exists_from: "01M4XG9MBKXHPRZTNFA493F709" }, { from: null, until: null })]);
    mount({}, "idle", { work: existenceNow({ from: null, until: null }) });
    await expandCards();
    expect(await screen.findByText("登场")).toBeTruthy();
    expect(end("from")?.textContent).toBe("登场一开始就在→书里没有的一个时间点");
    expect(itemBlock("登场")).not.toContain("01M4XG9MBKXHPRZTNFA493F709");
  });

  /*
    已处理的那几条：画它当初提的那一笔（「前」是提议那一刻记下的 `base`）。~~拿现在的书重判~~：已采纳那一条现在的书已经就是改后那样，
    两头一样、一格都不剩——作者截图里那张只剩抬头和理由的卡就是这么来的。变异点：已处理那一支「前」取现在的书，这里红（「（不变）」）。
  */
  /*
    删概念卡（E 单，作者 10-15「建议做的全做」；CONTROL 定：卡上写明连带删几张关系卡、各是哪几张，正文里还有几处出场）自己一支卡面
    （`ConceptRemoveRows`、`conceptRemoveFace`）。名字照查得到的写，不印任何 id。
  */
  const conceptRemove = (status: ChangeItemView["status"] = "pending", extra: Record<string, unknown> = {}) =>
    item({
      kind: "card.remove",
      status,
      target: { kind: "concept", id: "k1" },
      payload: {},
      base: {
        exists: true,
        id: "k1",
        title: "沈砚",
        type: "人物",
        relations: [
          { id: "01M4XG9MBKXHPRZTNFA4900001", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: "怀疑", type: "" },
          { id: "01M4XG9MBKXHPRZTNFA4900002", aId: "k2", bId: "k1", aTitle: "巡夜司", bTitle: "沈砚", value: "", type: "" },
        ],
        mentions: 3,
        ...extra,
      },
    });
  /** 书里现在两端有沈砚的那几张关系卡同提议那一刻（`ties`），这一条是 ready（be 裁决：不一样就算已变）。 */
  const conceptBook = (ties: readonly string[] = ["01M4XG9MBKXHPRZTNFA4900001", "01M4XG9MBKXHPRZTNFA4900002"]) => ({
    ...WORK,
    concept: (id: string) => (id === "k1" ? { id, title: "沈砚", type: "人物" } : undefined),
    conceptRelations: (id: string) => (id === "k1" ? ties : []),
  });

  it("删概念卡：删的是「名字（分类）」；连带删掉 K 张关系卡逐张「甲 — 乙：值」（`data-cascade-relations`）；正文里还有 M 处出场（`data-mentions`）", async () => {
    stub([conceptRemove()]);
    mount({}, "idle", { work: conceptBook() });
    // 收着的那两行就说哪几张、出场几处，挂着同两个钩子（卡多半收着，作者点「应用」之前看见的就是这两行）。
    const peek = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-card-peek]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(peek.querySelector("[data-cascade-relations]")?.textContent).toBe("连带删掉 2 张关系卡：沈砚 — 程录事：怀疑；巡夜司 — 沈砚");
    expect(peek.querySelector("[data-mentions]")?.textContent).toBe("正文里还有 3 处出场（删卡不改正文）");
    await expandCards();
    const face = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-concept-remove-face]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(face.querySelector(".line-through")?.textContent).toBe("沈砚（人物）");
    const cascade = face.querySelector<HTMLElement>("[data-cascade-relations]");
    expect(cascade?.textContent).toContain("连带删掉 2 张关系卡");
    expect([...(cascade?.querySelectorAll("li") ?? [])].map((one) => one.textContent)).toEqual(["沈砚 — 程录事：怀疑", "巡夜司 — 沈砚"]);
    expect(face.querySelector("[data-mentions]")?.textContent).toBe("正文里还有 3 处出场（删卡不改正文）");
    // 不印任何 id（作者 10-15）：关系卡的 id 是 ULID，卡上一个都不出现。
    expect(face.closest("li")?.textContent).not.toMatch(/01M4XG9MBKXHPRZTNFA49/);
  });

  it("删概念卡：0 张关系卡、0 处出场那两行不写；收着的那两行也说得出删谁、连带几张", async () => {
    stub([conceptRemove("pending", { relations: [], mentions: 0 })]);
    mount({}, "idle", { work: conceptBook([]) });
    const peek = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-card-peek]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(peek.textContent).toBe("概念卡：沈砚（人物） 删除");
    await expandCards();
    expect(document.querySelector("[data-cascade-relations]")).toBeNull();
    expect(document.querySelector("[data-mentions]")).toBeNull();
  });

  it("删概念卡 · 已采纳（卡已经不在书里了）：照提议那一刻记下的画，连带的几张、出场几处照旧", async () => {
    stub([conceptRemove("adopted")]);
    mount({}, "idle", { work: WORK });
    await expandCards();
    const face = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-concept-remove-face]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(face.querySelector(".line-through")?.textContent).toBe("沈砚（人物）");
    expect(face.querySelector("[data-cascade-relations]")?.textContent).toContain("连带删掉 2 张关系卡");
    expect(face.querySelector("[data-mentions]")).not.toBeNull();
  });

  it.each(["adopted", "rejected"] as const)("已处理（%s）：照样看得到改前 → 改后，「前」是提议那一刻的", async (status) => {
    stub([existence({ exists_until: null }, { from: null, until: "t4" }, status)]);
    // 现在的书：已采纳的那一条已经写进去了，退场就是一直在。
    mount({}, "idle", { work: existenceNow({ from: null, until: null }) });
    await expandCards();
    expect(await screen.findByText("退场")).toBeTruthy();
    expect(end("until")?.textContent).toBe("退场南市火后→一直在");
  });

  /**
   * 作者 2026-09-20 在提议卡上提的三条，逐条一句判据。
   *
   * 三类在屏幕上各长各的样子（新添 / 改动 / 删除），所以**各问一条**——只问新添那一类，
   * 「把改动也画成绿底、不摆旧值」照样绿，而那会让作者看不出原来是什么。
   */
  /*
   * ~~「卡上不再摆这条记录自己的 id」~~ 写过一条，**撤掉了：它永远不会红**。
   *
   * 这一族的夹具是时刻（`time.point.*`），而 `mergeTimePointAdd` 叠出来的记录里根本
   * 没有 `id`（那一处注释写着「这一格不进合并视图」）——所以 `facesOf` 从来看不到它，
   * 把那一跳删掉也画不出 id 来。2026-09-20 实测：变异之后那一条照绿。
   *
   * **真的守着它的是 `changeList.test.ts` 的「labels the plan family's own fields…」**：
   * 计划节点那一族的 payload 里带 `id`，那一条用 `toEqual` 整份比，id 一冒出来就红
   * （同一个变异跑过，红的是它）。一条不会红的测试比没有更糟，所以这里只留这段话。
   */

  it("改动那一类照旧两侧对照 —— 不许被新添那一条顺手改掉", async () => {
    stub([
      item({
        kind: "time.point.move",
        target: { id: "t3" },
        payload: { parent_id: "sf2", after_id: "t2" },
        base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    // 旧值还在、箭头还在：作者要看得出「原来是什么」。
    expect(await screen.findByText("青绫案发")).toBeTruthy();
    expect(screen.getByText("卷一 · 青绫")).toBeTruthy();
    expect(document.body.textContent ?? "").toContain("→");
  });

  it("长字段折成五行，并且给得出展开的出口", async () => {
    stub([
      item({
        kind: "time.point.add",
        target: { parent_id: "sf4", after_id: null },
        payload: { title: "卷二第一刻", description: "卷二从这里起头。".repeat(40) },
        base: {},
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    await screen.findAllByText("卷二第一刻");
    /*
      **jsdom 量不出「几行」**：那边没有排版，`scrollHeight` 恒为 0，`FoldText` 判不出
      超没超。所以这里能守的是**那一层在不在**——字段的值被那块会折叠的壳包着
      （`[data-step-preview]` 是 `FoldText` 画出来的那一层）。壳一撤，作者就再也没有
      「看全」的出口，而那正是这一条要拦的事；真的「只露五行」由 `FoldText` 自己那一族
      的判据管（同一个 `THINKING_LINES`，复用的就是它）。
    */
    const rows = [...document.querySelectorAll("dd")];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(
        row.querySelector("[data-step-preview]"),
        `「${row.textContent?.slice(0, 12)}」那一行的值没有被可折叠的那一层包着`,
      ).not.toBeNull();
    }
  });

  it("新增一条时刻：只摆新值，**不摆「（无）→」**", async () => {
    /*
      ~~`time.point.add` 的「前」整条都是 `null`……所以摆「（无）」~~
      2026-09-20 作者裁了：「新增的内容不需要~(无)~，看着很丑。所有修改应该都可以写成
      diff 形式，会更好看一点。」——整条记录是新建的时候，「前」那一侧一行都不摆，
      新值按 diff 里「加进来的那一侧」上绿底。

      摆一个划着删除线的「（无）」，说的是「原来有个叫（无）的值，被改掉了」，那不是
      发生过的事。**这一族在屏幕上有三类**（新添 / 改动 / 删除），三类各自的样子写在
      `FieldRows` 里。
    */
    stub([
      item({
        kind: "time.point.add",
        target: { parent_id: "sf4", after_id: null },
        payload: { title: "卷二第一刻", description: "卷二从这里起头。" },
        base: {},
      }),
    ]);
    mount({}, "idle", { work: WORK });
    await expandCards();

    // 「卷二第一刻」标题行一份、字段里一份。
    expect((await screen.findAllByText("卷二第一刻")).length).toBeGreaterThan(0);
    expect(screen.getByText("卷二 · 未名")).toBeTruthy();
    expect(screen.getByText("卷二从这里起头。")).toBeTruthy();
    // 一个「（无）」都不该有：这一条是新建的，左边本来就没有东西可划掉。
    expect(screen.queryByText("（无）")).toBeNull();

    // `after_id` 本来是 `null`、现在还是 `null`：没变的字段一行都不出（§8.3）。
    expect(screen.queryByText("排在谁后面")).toBeNull();
  });

  it("目标已经找不到：只摆「本来想改成什么样」，没有「前」那一侧、也没有「应用」", async () => {
    // §8.8 末段：那条记录不在了，「它现在是什么样」就没有答案。编一份空的现值出来
    // 凑对称，等于在屏幕上摆一条不存在的记录。
    stub([
      item({
        kind: "time.point.rename",
        target: { id: "t404" },
        payload: { title: "改不到的新名" },
        base: { exists: true, id: "t404", title: "曾经有过" },
      }),
    ]);
    mount({}, "idle", { work: WORK });

    // ~~「目标已经找不到」~~ → 「失败」：不摆应用，也不摆放弃（作者 2026-09-23，CONTROL 定）。
    expect(await screen.findByText("失败")).toBeTruthy();
    await expandCards();
    expect(screen.getByText("标题")).toBeTruthy();
    expect(screen.getByText("改不到的新名")).toBeTruthy();

    expect(screen.queryByText("→")).toBeNull();
    expect(screen.queryByText("曾经有过")).toBeNull();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "放弃" })).toBeNull();
  });

  it("落点已经不在了：翻不出标题就把 id 原样摆着，不摆成「（无）」", async () => {
    // 「查不到」和「这一头没有」是两件事。后者才是「（无）」；把前者也印成「（无）」,
    // 屏幕上「落在顶层」和「落在一个已经没了的文件夹底下」就分不开了。
    stub([
      item({
        kind: "time.point.add",
        target: { parent_id: "sf404", after_id: null },
        payload: { title: "孤悬一刻" },
        base: {},
      }),
    ]);
    mount({}, "idle", { work: WORK });

    expect(await screen.findByText("失败")).toBeTruthy();
    await expandCards();
    expect(screen.getAllByText("孤悬一刻").length).toBeGreaterThan(0);
    expect(screen.getByText("sf404")).toBeTruthy();
    expect(screen.queryByText("（无）")).toBeNull();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
  });

  it("已经变过：让 agent 重出的那句话摆的是这几行字段现在的样子", async () => {
    // 结构族走的是逐字段那一句，不是正文族那一句。递错分支，agent 收到的会是一段
    // 空原文——而它长得完全像一句正常的话，屏幕上看不出来。
    stub([
      item({
        kind: "time.point.rename",
        target: { id: "t2" },
        payload: { title: "点名那一夜" },
        base: { exists: true, id: "t2", title: "被点名前" },
      }),
    ]);
    const { seen } = mount({}, "idle", { work: WORK });

    // ~~「已经变过 · 标题」~~ → 按钮旁一句极短的「原文已变」（CONTROL 2026-09-23），三条出路照旧。
    expect(await screen.findByText("原文已变")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "使用新版重做" }));
    // 框里那颗发送按钮作者 10-11 起叫「继续抽卡」（~~「送出去」~~）。
    fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));

    expect(seen.asked).toEqual([
      {
        itemId: "i1",
        text: "这一条我已经改过了，你那条提议按的是旧的。现在是：\n\n标题：名册被点\n\n请照现在的样子重新提一次。",
      },
    ]);
  });
});

/**
 * 只画一条的那一支。
 *
 * 页边协作里，一次 `propose_*` 调用下面那张卡就是这一支画的（作者实测第 12 条：
 * 「当工具使用了 propose* 后，直接在下方渲染卡片显示变更清单」）。**卡片本身是
 * 同一个 `Item`**——另画一套 diff 的话，同一条提议在页边和侧栏里会长成两个样。
 *
 * 「哪一次调用记下了哪一条」在 `CollabThread.test.tsx` 那一格问；这里问的是**这一条
 * 说的话对不对**，以及那两种「找不到」有没有各自的话。
 */
describe("面板 · 只画一条（页边协作里那张卡）", () => {
  /** 一条落得下去的正文提议——「应用」那颗按钮要在，得让判定算得出 `ready`。 */
  const READY = item({
    id: "i7",
    base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
    target: { chapter_id: "c1", anchor: "甲乙丙" },
    payload: { text: "丁戊己" },
  });

  /**
   * 判据 C2-1。活的清单上这一条已经收了口，卡上就得是收口那一侧的说法。
   *
   * **这一条钉的是「按 id 去活的清单上取」这件事本身。** 嵌在工具返回里的那份
   * `item` 是提议那一刻的快照，后端 `change_set.py` 的 `append_item` 里 `status`
   * 写死是 `"pending"`——照它画的卡永远停在「待定」，而屏幕上看不出任何异样：
   * 作者点了「采纳」，正文真的换了，卡片却还摆着两颗按钮等他再点一次。
   */
  it("活的清单上已采纳的那一条，卡上说的是「已采纳」", async () => {
    stub([item({ id: "i7", status: "adopted", rationale: "上一段刚说雨大" })]);
    mount({ c1: "雨停了" }, "idle", { onlyItemId: "i7" });

    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(screen.getByText("上一段刚说雨大")).toBeTruthy();
    // 「待定」那一侧的东西一样都不许在：收了口的条目没有可按的动作。
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "放弃" })).toBeNull();
  });

  /**
   * 还没收口的那一条照旧是整套动作——这一支不是「只读」，是「只这一条」。
   *
   * 作者原话里的另半句：「清单条目点击预览时要加载到正文和相关页面上，侧栏只显示
   * 修改的基本摘要」。页边这张卡走的是**同一个 `Item`**，所以预览、应用、继续抽卡（~~改一改~~）、
   * 放弃全在——把它退化成一张只能看的卡，等于让同一条提议在两个地方能做的事不一样。
   */
  it("还没收口的那一条，应用 / 放弃照旧在", async () => {
    stub([READY]);
    mount({ c1: "开头甲乙丙结尾。" }, "idle", { onlyItemId: "i7" });

    expect(await screen.findByRole("button", { name: "应用" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "放弃" })).toBeTruthy();
  });

  /** 清单上有三条，这一支只画点名的那一条。 */
  it("同一份清单里只画点名的那一条", async () => {
    stub([
      item({ id: "i1", rationale: "第一条的理由" }),
      item({ id: "i2", rationale: "第二条的理由" }),
      item({ id: "i3", rationale: "第三条的理由" }),
    ]);
    mount({ c1: "锚点在这里" }, "idle", { onlyItemId: "i2" });

    expect(await screen.findByText("第二条的理由")).toBeTruthy();
    expect(screen.queryByText("第一条的理由")).toBeNull();
    expect(screen.queryByText("第三条的理由")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  /**
   * 判据 C2-3。id 在活的清单里找不到——屏幕上得有一句**说得出来的话**。
   *
   * 三种下场里最坏的是「什么都没有」：作者刚看见模型提了一笔，卡片位置空着，他会
   * 以为提议丢了。第二坏的是画一张停在旧样子的卡。所以这里既钉那句话在，也钉它
   * 和「还没读回来」那句**不是同一句**——两者的下一步动作完全不同：一个是等，
   * 一个是别等了。
   */
  it("这一条已经不在清单上了 —— 有一句说得出来的话", async () => {
    stub([item({ id: "i1" })]);
    const view = mount({ c1: "锚点在这里" }, "idle", { onlyItemId: "不存在的那一条" });

    expect(await screen.findByText("这一条提议已经不在变更清单上了。")).toBeTruthy();
    // 一张卡都没有：既不是别人那一条，也不是一张停在旧样子的。
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    // 「什么都没有」是最坏的那一种下场，这里直接钉住它不许发生。
    expect(view.container.textContent).not.toBe("");
  });

  /**
   * 判据 C2-3 的另一半：还没读回来的时候说的是**另一句**。
   *
   * 这一格不 `await`：读回来之前那一帧正是要问的东西。等它读完了再问，就永远
   * 问不到这两句话到底是不是同一句。
   */
  it("还没读回来的时候说的是另一句", async () => {
    stub([READY]);
    const view = mount({ c1: "开头甲乙丙结尾。" }, "idle", { onlyItemId: "i7" });

    expect(screen.getByText("这一条正在从变更清单里读出来…")).toBeTruthy();
    expect(screen.queryByText("这一条提议已经不在变更清单上了。")).toBeNull();
    // 读回来之后这句话就该让位给那张卡。
    expect(await screen.findByRole("button", { name: "应用" })).toBeTruthy();
    expect(screen.queryByText("这一条正在从变更清单里读出来…")).toBeNull();
    expect(view.container.textContent).not.toBe("");
  });

  /*
    ~~不点名的时候整格照旧 —— 新加的这一支不许把原来那条路截了~~：整格那一路 CONTROL 2026-09-23 D 删了（产品里没有挂载点）。
    现在反过来：一种画法都不给，挂上那一刻就报错，不留一条什么都不画的路。
  */
  it("一种画法都不给：挂上那一刻就报错，一条请求都不发", () => {
    const sent = stub([item({ id: "i1" })]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() =>
        render(
          <ChangeListPanel
            threadId="t1"
            work={work({ chapters: { c1: "锚点在这里" } })}
            undoWork={NO_UNDO_WORK}
            timePoint={NO_TIME}
            applyToWork={async () => true}
            settleWork={() => null}
            saveStatus="idle"
            preview={{ itemId: null, toggle: () => {}, clear: () => {} }}
            activity={0}
          />,
        ),
      ).toThrow(NO_MODE);
    } finally {
      quiet.mockRestore();
    }
    expect(sent).toEqual([]);
  });
});

/**
 * B3：文本族的「前→后」照原型 D 画（`changeText.tsx`；design §4.1，D4–D9、D37）。判定、按钮、写入口径一概没动——
 * 这里只问画出来的样子，以及这一块里的按钮不许顺手把正文预览点亮。
 *
 * 每条用自己的条目 id：「逐字 / 对照」的手动选择记在模块级的表里（D7），同一个 id 会把上一条测试切过的带过来。
 */
describe("面板 · 「前→后」照原型 D 画", () => {
  /** 这么多个互不相同的字（码点）。两段取不同的起点，逐字 diff 就对不上任何一个字。 */
  const run = (count: number, from: number) =>
    Array.from({ length: count }, (_, index) => String.fromCodePoint(from + index)).join("");

  /** 章里那一段整段换掉：`anchor` → `text`。章是「开头…结尾。」，前后各有几个没改的字。 */
  function replaceInChapter(id: string, anchor: string, text: string) {
    const chapter = `开头${anchor}结尾。`;
    stub([
      item({
        id,
        base: { exists: true, chapter_id: "c1", text: chapter },
        target: { chapter_id: "c1", anchor },
        payload: { text },
      }),
    ]);
    return mount({ c1: chapter });
  }

  /** 计划节点正文：够不到正文，没有「在正文里看」（D5）。 */
  function replaceNodeBody(id: string, before: string, after: string) {
    stub([
      item({
        id,
        kind: "plan.node.body",
        target: { id: "n1" },
        payload: { description: after },
        base: { exists: true, body: before },
      }),
    ]);
    return mount({}, "idle", { work: { nodeBodies: { n1: before } } });
  }

  /** 「逐字 / 对照」、长改动的摘要与「展开全文」都在卡的「展开」里（作者 2026-09-23：收着只两行）。挂上之后先展开。 */
  const expanded = async () => fireEvent.click(await screen.findByRole("button", { name: "展开" }));

  const layoutGroup = () => screen.getByRole("group", { name: "显示方式" });
  const pressedLayout = () => within(layoutGroup()).getByRole("button", { pressed: true }).textContent;

  it("只换一个词 → 逐字；作者给的反例 → 上下对照（判据接到了侧栏卡上）", async () => {
    replaceInChapter("b3-one-word", "应声下去", "应声退下");
    await expanded();
    await waitFor(() => expect(pressedLayout()).toBe("逐字"));
    expect(screen.queryByText("原文")).toBeNull();
    cleanup();

    replaceInChapter("b3-counterexample", "北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线");
    await expanded();
    await waitFor(() => expect(pressedLayout()).toBe("对照"));
    expect(screen.getByText("原文")).toBeInTheDocument();
    expect(screen.getByText("修改后")).toBeInTheDocument();
  });

  it("切过「逐字 / 对照」的那张卡，重挂之后还是作者选的那个（D7）；切的那一下不点亮正文预览", async () => {
    const { seen } = replaceInChapter("b3-remember", "应声下去", "应声退下");
    await expanded();
    await waitFor(() => expect(pressedLayout()).toBe("逐字"));

    fireEvent.click(within(layoutGroup()).getByRole("button", { name: "对照" }));
    expect(pressedLayout()).toBe("对照");
    expect(seen.previewed).toEqual([]);
    cleanup();

    replaceInChapter("b3-remember", "应声下去", "应声退下");
    await expanded();
    await waitFor(() => expect(pressedLayout()).toBe("对照"));
  });

  it("不是长改动：整张摊开，什么都不加", async () => {
    replaceInChapter("b3-short", "应声下去", "应声退下");
    await expanded();
    await waitFor(() => expect(pressedLayout()).toBe("逐字"));
    expect(screen.queryByRole("button", { name: "展开全文" })).toBeNull();
    expect(screen.queryByRole("button", { name: "在正文里看" })).toBeNull();
    expect(rowText()).not.toMatch(/改动 \d+ 字/);
  });

  it("改动正好 200 字不算长，201 字算长——界线从判定一路接到了卡上", async () => {
    replaceInChapter("b3-edge-200", run(100, 0x4e00), run(100, 0x5e00));
    await expanded();
    await waitFor(() => expect(rowText()).toContain(run(100, 0x5e00)));
    expect(screen.queryByRole("button", { name: "展开全文" })).toBeNull();
    cleanup();

    replaceInChapter("b3-edge-201", run(100, 0x4e00), run(101, 0x5e00));
    await expanded();
    expect(await screen.findByRole("button", { name: "展开全文" })).toBeInTheDocument();
  });

  it("长改动：顶上一行摘要；「在正文里看」点一下递一次预览（不连带整行再点一次）；「展开全文」能来回", async () => {
    const { seen } = replaceInChapter("b3-long", run(150, 0x4e00), run(150, 0x5e00));
    await expanded();

    expect(await screen.findByText("改动 300 字 · 原文 155 字 → 修改后 155 字")).toBeInTheDocument();

    const look = screen.getByRole("button", { name: "在正文里看" });
    fireEvent.click(look);
    expect(seen.previewed).toHaveLength(1);
    expect(seen.previewed[0].itemId).toBe("b3-long");
    expect(look).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "展开全文" }));
    expect(screen.getByRole("button", { name: "收回" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "收回" }));
    expect(screen.getByRole("button", { name: "展开全文" })).toHaveAttribute("aria-expanded", "false");
    expect(seen.previewed).toHaveLength(1);
  });

  it("长改动「收回」：卡顶已在可视顶端之上，放回可视顶端下方 10px（D59）", async () => {
    replaceInChapter("b3-long-fold", run(150, 0x4e00), run(150, 0x5e00));
    await expanded();
    fireEvent.click(await screen.findByRole("button", { name: "展开全文" }));
    const back = screen.getByRole("button", { name: "收回" });
    // 回到的是整张卡的开头，不是正文那一截：卡自己标了 data-fold-block。
    const card = back.closest("[data-fold-block]") as HTMLElement;
    expect(card.tagName).toBe("LI");
    // jsdom 不排版：卡外面那一层当滚动区，位置由这里给。
    const pane = card.parentElement as HTMLElement;
    pane.style.overflowY = "auto";
    let scrollTop = 3767;
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    pane.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    // 副本上量到的那一次：卡顶离可视顶端 −1824.5。
    card.getBoundingClientRect = () => ({ top: 100 - 1824.5 }) as DOMRect;
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: "展开全文" })).toBeInTheDocument();
    expect(scrollTop).toBe(3767 - 1834.5);
  });

  it("够不到正文的长改动（计划节点正文）只有「展开全文」，没有「在正文里看」（D5）", async () => {
    replaceNodeBody("b3-node-long", run(150, 0x4e00), run(150, 0x5e00));
    await expanded();
    expect(await screen.findByRole("button", { name: "展开全文" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "在正文里看" })).toBeNull();
  });

  it("长的纯续写：没改的长段收成「…未改 N 字…」，点一下原地放回去，也不点亮正文预览", async () => {
    const kept = run(60, 0x4e00);
    const { seen } = replaceInChapter("b3-fold", kept, `${kept}${run(250, 0x5e00)}`);
    await expanded();

    // 改动前面那一段没改的是「开头」+ 60 字 = 62 字，靠着改动留 12 字，收起 50 字。
    const folded = await screen.findByRole("button", { name: "展开没改的 50 字" });
    expect(rowText()).not.toContain("开头");
    fireEvent.click(folded);
    expect(rowText()).toContain("开头");
    expect(seen.previewed).toEqual([]);
  });

  it("字不多、全部摊开排出来超过 12 行也算长；正好 12 行不算（量的是摊开的那份）", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    let height = 13 * 28;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
    try {
      replaceInChapter("b3-lines-13", "应声下去", "应声退下");
      await expanded();
      expect(await screen.findByRole("button", { name: "展开全文" })).toBeInTheDocument();
      cleanup();

      height = 12 * 28;
      replaceInChapter("b3-lines-12", "应声下去", "应声退下");
      await expanded();
      await waitFor(() => expect(pressedLayout()).toBe("逐字"));
      expect(screen.queryByRole("button", { name: "展开全文" })).toBeNull();
    } finally {
      if (original !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
    }
  });

  /**
   * 「露 4 行」（B1 评审第 1 条：`CLAMP_SHOW_LINES` 要在真正用它的地方钉住）。jsdom 不排版：这里让每一段量出来都是
   * 10 行高（280px），行高读不出来按 `leading-7` 的 28px 算，所以收着的那一格是 4 × 28 = 112px。
   */
  it("长改动收着时原文、修改后各露 4 行，裁切用 clip；展开全文后不再收", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 280 });
    try {
      replaceInChapter("b3-clamp", run(150, 0x4e00), run(150, 0x5e00));
      await expanded();
      await screen.findByRole("button", { name: "展开全文" });

      const row = screen.getAllByRole("listitem")[0];
      const clamped = [...row.querySelectorAll<HTMLElement>("[data-clamp]")];
      expect(clamped).toHaveLength(2);
      for (const box of clamped) {
        expect(box.style.maxHeight).toBe("112px");
        expect(box.style.overflow).toBe("clip");
      }

      fireEvent.click(screen.getByRole("button", { name: "展开全文" }));
      expect(row.querySelectorAll("[data-clamp]")).toHaveLength(0);
    } finally {
      if (original !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
    }
  });

  /**
   * 藏着的时候量到的不算（B8-5 真浏览器抓到的，同 `CollabRound` 的 `FoldText`）：看目录、只读那一条时正在说的那一条是
   * `hidden`（display: none），量出来是 0。拿它判「不长」「不用收」就把长改动摊成全文；回来那一帧先摊开、下一帧再收回去，
   * 浏览器的滚动锚点借着这一缩把读的位置挪走。两处量法各问一句：「展开全文」还在（判长），两格还收着（收几行）。
   */
  it("藏起来时量到的不算：长改动回来那一下不先全文摊开", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const remeasure: (() => void)[] = [];
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        constructor(callback: () => void) {
          remeasure.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    let height = 280;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
    try {
      replaceInChapter("b3-hidden", run(150, 0x4e00), run(150, 0x5e00));
      await expanded();
      await screen.findByRole("button", { name: "展开全文" });
      const row = screen.getAllByRole("listitem")[0];
      expect(row.querySelectorAll("[data-clamp]")).toHaveLength(2);
      // 前提：桩真的接上了——不然下面「还在」是白绿。
      expect(remeasure.length).toBeGreaterThan(0);

      row.hidden = true;
      height = 0;
      act(() => remeasure.forEach((callback) => callback()));
      row.hidden = false;
      height = 280;

      expect(screen.getByRole("button", { name: "展开全文" })).toBeInTheDocument();
      const clamped = [...row.querySelectorAll<HTMLElement>("[data-clamp]")];
      expect(clamped).toHaveLength(2);
      for (const box of clamped) expect(box.style.maxHeight).toBe("112px");
    } finally {
      if (original !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
      if (originalObserver === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
      else Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
    }
  });

  it("藏起来时量到的不算：字不多、只因为排出来超过 12 行才算长的那张，回来也还是长的", async () => {
    // 上一条的长改动光字数就够长，走不到「量出来几行」那一道（`useMeasuredLines`）；这一条字少，长不长全看量出来的行数。
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const remeasure: (() => void)[] = [];
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        constructor(callback: () => void) {
          remeasure.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    let height = 13 * 28;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
    try {
      replaceInChapter("b3-hidden-lines", "应声下去", "应声退下");
      await expanded();
      expect(await screen.findByRole("button", { name: "展开全文" })).toBeInTheDocument();
      const row = screen.getAllByRole("listitem")[0];

      row.hidden = true;
      height = 0;
      act(() => remeasure.forEach((callback) => callback()));
      row.hidden = false;
      height = 13 * 28;

      expect(screen.getByRole("button", { name: "展开全文" })).toBeInTheDocument();
    } finally {
      if (original !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
      if (originalObserver === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
      else Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
    }
  });

  it("待定的卡首行第一个 badge 是「待处理」；收了口的同一个位置换成「已拒绝」", async () => {
    /*
      ~~「待你处理」挂在右上、「已放弃」在左上~~——作者 2026-09-23：「待你处理的badge位置和已采纳、已放弃的badge布局位置不一样，待你处理
      参考后二者的布局改」。同一个位置（首行第一个）、同一种样式，词换成「待处理 / 已拒绝」。
    */
    replaceInChapter("b3-badge", "应声下去", "应声退下");
    const row = () => screen.getAllByRole("listitem")[0];
    const first = () => row().querySelector("[data-card-badges]")?.firstElementChild ?? null;
    await waitFor(() => expect(first()?.textContent).toBe("待处理"));
    const pendingClass = first()?.className.replace(/bg-\S+|text-\(color:--c-\w+\)/g, "").trim();

    discardWithoutNote(screen.getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(first()?.textContent).toBe("已拒绝"));
    expect(within(row()).queryByText("待处理")).toBeNull();
    // 同一种样式：去掉底色字色，剩下的那一串一样。
    expect(first()?.className.replace(/bg-\S+|text-\(color:--c-\w+\)/g, "").trim()).toBe(pendingClass);
  });
});

/**
 * 做了决定报一声（B4，D25）：导航条的琥珀点靠它重读。**只在决定真的记上了之后喊**——状态那条 PATCH 回来是好的；
 * 按下去那一刻不喊，写进作品了但状态没记上也不喊。
 */
describe("面板 · 做了决定报一声", () => {
  const CHAPTER = "开头甲乙丙结尾。";
  const one = (id: string) =>
    item({
      id,
      base: { exists: true, chapter_id: "c1", text: CHAPTER },
      target: { chapter_id: "c1", anchor: "甲乙丙" },
      payload: { text: "丁戊己" },
    });

  it("放弃记上了就喊一次", async () => {
    stub([one("d-discard")]);
    const onDecision = vi.fn();
    mount({ c1: CHAPTER }, "idle", { onDecision });

    discardWithoutNote(await screen.findByRole("button", { name: "放弃" }));
    await waitFor(() => expect(onDecision).toHaveBeenCalledTimes(1));
  });

  it("应用：写进作品、存上、状态记上之后才喊一次；按下去那一刻不喊", async () => {
    stub([one("d-adopt")]);
    const onDecision = vi.fn();
    const { seen, setSaveStatus } = mount({ c1: CHAPTER }, "idle", { onDecision });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(onDecision).not.toHaveBeenCalled();

    setSaveStatus("saving");
    setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();
    await waitFor(() => expect(onDecision).toHaveBeenCalledTimes(1));
  });

  it("状态没记上（那条 PATCH 失败）就不喊", async () => {
    stub([one("d-fail")]);
    const inner = vi.mocked(fetch);
    let patched = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/change-items/") && url.endsWith("/status")) {
          patched += 1;
          return new Response(JSON.stringify({ error: "boom", detail: "写不进去" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
        return inner(input, init);
      }),
    );
    const onDecision = vi.fn();
    mount({ c1: CHAPTER }, "idle", { onDecision });

    discardWithoutNote(await screen.findByRole("button", { name: "放弃" }));
    await waitFor(() => expect(patched).toBe(1));
    // 失败那一支之后还有一次重读；等它走完再看。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(onDecision).not.toHaveBeenCalled();
  });
});

/**
 * BU-F：撤回（design §4.2.3 那五步、§4.2.5 两种长相）。判定本身在 `changeList.undo.test.ts` 里测；这里问的是每一步的
 * 先后、每一步停下时作品与清单各是什么样子、以及屏幕上说的话。
 *
 * 大多数条用一章正文：「开头丁戊己结尾。」是采纳之后的样子，采纳记录说那一处原来是「甲乙丙」。
 */
describe("面板 · 撤回", () => {
  /**
   * 卡回到待处理（作者 2026-09-23「撤销后可以再应用」）：不再是已处理的样子（`data-settled` 没了）。这里的 `applyToWork` 只记一笔、
   * **不真的把作品改回去**，所以那一条回到待处理之后对着没变的作品判「找不到」，首行显示「失败」——那是这个替身的样子，不是撤回的样子；
   * 这一条要守的是「它不再是已处理的那张卡」。
   */
  const backToPending = async () => {
    await waitFor(() => expect(screen.getAllByRole("listitem")[0]).not.toHaveAttribute("data-settled"));
    expect(["pending", "failed"]).toContain(
      screen.getAllByRole("listitem")[0].getAttribute("data-card-status"),
    );
  };
  const AFTER = "开头丁戊己结尾。";
  const BEFORE = "开头甲乙丙结尾。";
  const RECORD = {
    kind: "chapter",
    chapterId: "c1",
    before: "甲乙丙",
    after: "丁戊己",
    contextBefore: "开头",
    contextAfter: "结尾。",
  };
  const adopted = (overrides: Partial<ChangeItemView> = {}) =>
    item({ id: "u1", status: "adopted", application: { ...RECORD }, ...overrides });
  const undoWorkOf = (chapterTexts: Record<string, string>): UndoWork => ({ ...NO_UNDO_WORK, chapterTexts });
  const isPoint = (one: Sent) => one.method === "POST" && one.url.includes("/history");
  const isRevert = (one: Sent) => one.method === "POST" && one.url.endsWith("/revert");
  const settle = async () => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  };
  const confirmWith = (answer: boolean) => vi.spyOn(window, "confirm").mockReturnValue(answer);

  // 关系删除的撤回只问两端还在不在：概念卡上被读到的只有 id。
  const CONCEPTS = [{ id: "k1" }, { id: "k2" }] as unknown as Concept[];
  const RELATION_GONE = { kind: "relationRemove", targetId: "r1", tombstoneId: "stone-1" };
  const TOMBSTONE = {
    id: "stone-1",
    kind: "relationRemove",
    targetId: "r1",
    createdAt: "2026-09-15T00:00:00Z",
    payload: {
      relation: { id: "r1", a_id: "k1", b_id: "k2", exists_from: null, exists_until: null },
      snapshots: [],
    },
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("已采纳那一行：撤得回是一颗「撤回」；旧条目（没有采纳记录）写「已经修改，无法撤回」，没有按钮", async () => {
    stub([adopted(), adopted({ id: "u2", variantGroup: "g2", position: 1, application: undefined })]);
    mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }) });

    expect(await screen.findByRole("button", { name: "撤回" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "撤回" })).toHaveLength(1);
    expect(screen.getByText("已经修改，无法撤回")).toBeTruthy();
    expect(screen.getAllByText("已采纳")).toHaveLength(2);
  });

  it("撤回时 applyToWork 抛了：当「没写」收场，卡上说一句，不发 …/revert，不卡在 busy（fe-frozen2 D 那道兜底）", async () => {
    /*
      fe-stale-undo 起撤回写回之前对着最新的作品重判，真挂载点上「落点在打点空档里没了」先被重判挡住，走不到接线层抛。这一道兜底
      还在（接线层那几个算槽号的函数照样会抛），在这里直接让它抛。
    */
    const sent = stub([adopted()]);
    confirmWith(true);
    mount({ c1: AFTER }, "idle", {
      undoWork: undoWorkOf({ c1: AFTER }),
      onApply: () => {
        throw new Error("落点已经不在了");
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    expect(await screen.findByText("写回作品那一步出了意外，撤回没有写进去。")).toBeTruthy();
    await settle();
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "撤回" })).toBeEnabled();
  });

  it("采纳之后那一处又改过：「已经修改，无法撤回」，没有按钮", async () => {
    stub([adopted()]);
    mount({ c1: "开头丁戊庚结尾。" }, "idle", { undoWork: undoWorkOf({ c1: "开头丁戊庚结尾。" }) });

    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  /*
    作者还没在保存冲突里选（单子 order-fix-1127-be 第 2 条）：AI 采纳撞上作者打字，屏幕上是作者那一份，卡对着它判撤不回——~~先说「已经修改，无法撤回」~~，作者点「改用最新内容」
    以后其实又撤得回。没选之前不下结论（同墓碑还没读回来：不摆那一行、不摆按钮），选了以后照实说。
  */
  it("保存冲突还没选：撤不回的那一行先不说（没有「已经修改，无法撤回」、没有按钮）；选了以后照实说", async () => {
    stub([adopted()]);
    const view = mount({ c1: "开头丁戊庚结尾。" }, "idle", { undoWork: undoWorkOf({ c1: "开头丁戊庚结尾。" }), undecided: true });
    await waitFor(() => expect(screen.getByText("已采纳")).toBeTruthy());
    await settle();
    expect(screen.queryByText("已经修改，无法撤回")).toBeNull();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();

    view.setUndecided(false);
    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("保存冲突还没选、对着屏幕上那一份撤得回：照摆「撤回」（按下去后端那一趟自己再判）", async () => {
    stub([adopted()]);
    mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }), undecided: true });
    expect(await screen.findByRole("button", { name: "撤回" })).toBeTruthy();
    expect(screen.queryByText("已经修改，无法撤回")).toBeNull();
  });

  it("撤回成功：先确认、再打「撤回变更前」的点、再写回，落定之后才记账；卡回到待处理（作者 2026-09-23「撤销后可以再应用」）、没有「撤回」、报一声", async () => {
    const sent = stub([adopted()]);
    const asked = confirmWith(true);
    const onDecision = vi.fn();
    const { seen, setSaveStatus } = mount({ c1: AFTER }, "idle", {
      undoWork: undoWorkOf({ c1: AFTER }),
      onDecision,
    });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toEqual([{ to: "chapter", chapterId: "c1", text: BEFORE }]));
    expect(asked).toHaveBeenCalledWith("撤回这一条？作品会改回采纳之前的样子。");
    // 撤回那一笔不要墓碑、不要新 id：`echo` 一格都不给。
    expect(Object.keys(seen.echoes[0])).toEqual([]);
    expect(seen.flushes).toBe(1);
    // body 是 `{ source: "before-revert", itemIds: [这一条] }`：不带 label，文案归后端（按 id 查出这一条、拼「撤回变更前 · …」）；
    // 也不是「应用变更前」那一种。
    expect(sent.filter(isPoint).map((one) => JSON.parse(String(one.body)))).toEqual([
      { source: "before-revert", itemIds: ["u1"] },
    ]);
    // 写还在半空：这时候记账就是替它打包票。
    expect(sent.filter(isRevert)).toHaveLength(0);

    setSaveStatus("saving");
    setSaveStatus("saved");
    await backToPending();
    expect(screen.queryByText("已撤回")).toBeNull();
    expect(sent.filter(isRevert).map((one) => one.url)).toEqual(["/api/change-items/u1/revert"]);
    expect(sent.findIndex(isPoint)).toBeLessThan(sent.findIndex(isRevert));
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
    await waitFor(() => expect(onDecision).toHaveBeenCalledTimes(1));
  });

  it("确认框按了取消：不打点、不写、不记账，还是「已采纳」，按钮还在", async () => {
    const sent = stub([adopted()]);
    const asked = confirmWith(false);
    const { seen } = mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }) });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    await settle();

    expect(sent.filter(isPoint)).toHaveLength(0);
    expect(seen.applied).toHaveLength(0);
    expect(seen.flushes).toBe(0);
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.getByText("已采纳")).toBeTruthy();
    expect((screen.getByRole("button", { name: "撤回" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("第 1 步重读判定不过（清单上那条的记录已经对不上作品）：不问、不打点、不写，写「已经修改，无法撤回」", async () => {
    const items = [adopted()];
    const sent = stub(items);
    const asked = confirmWith(true);
    const { seen } = mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }) });

    const button = await screen.findByRole("button", { name: "撤回" });
    // 按下去之前服务端那一条变了：重读回来的才是要判的那一份，不是屏幕上那一份。
    items[0].application = { ...RECORD, after: "别的字" };
    fireEvent.click(button);

    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    await settle();
    expect(asked).not.toHaveBeenCalled();
    expect(sent.filter(isPoint)).toHaveLength(0);
    expect(seen.applied).toHaveLength(0);
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("第 3 步打点失败：一个字不写、不记账，写「撤回没写进去，可以再点一次」，按钮还在", async () => {
    const sent = stub([adopted()], undefined, { historyFails: true });
    confirmWith(true);
    const { seen } = mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }) });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    expect(await screen.findByText("撤回没写进去，可以再点一次")).toBeTruthy();
    expect(sent.filter(isPoint)).toHaveLength(1);
    expect(seen.applied).toHaveLength(0);
    expect(seen.flushes).toBe(0);
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "撤回" })).toBeTruthy();
  });

  it("第 4 步登场区间那道门被取消：到此为止，不记账、不添话，还是「已采纳」", async () => {
    const sent = stub([adopted()]);
    confirmWith(true);
    const { seen } = mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }), applyRefused: true });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.refused).toHaveLength(1));
    await settle();

    expect(seen.flushes).toBe(0);
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.queryByText("撤回没写进去，可以再点一次")).toBeNull();
    expect((screen.getByRole("button", { name: "撤回" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("第 4 步写没落盘：不记账，写「撤回没写进去，可以再点一次」；再点一次凭指纹沿用同一个点", async () => {
    const sent = stub([adopted()]);
    confirmWith(true);
    const { seen, setSaveStatus } = mount({ c1: AFTER }, "idle", { undoWork: undoWorkOf({ c1: AFTER }) });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("error");
    expect(await screen.findByText("撤回没写进去，可以再点一次")).toBeTruthy();
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(sent.filter(isPoint)).toHaveLength(1);

    // 链好了，作者再点一次：正文没动过，沿用刚才那个点。
    setSaveStatus("idle");
    fireEvent.click(screen.getByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(2));
    expect(sent.filter(isPoint)).toHaveLength(1);
    expect(screen.queryByText("撤回没写进去，可以再点一次")).toBeNull();

    setSaveStatus("saving");
    setSaveStatus("saved");
    await backToPending();
    expect(sent.filter(isRevert)).toHaveLength(1);
  });

  it("按下去那一刻链上已经挂着失败：那一笔照发，但不记账，说「作品已经改回去了，但清单上还记着已采纳」", async () => {
    const sent = stub([adopted()]);
    confirmWith(true);
    const { seen, setSaveStatus } = mount({ c1: AFTER }, "error", { undoWork: undoWorkOf({ c1: AFTER }) });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(await screen.findByText("作品已经改回去了，但清单上还记着已采纳")).toBeTruthy();

    // 链自愈了也不骑着它记账（同采纳，`STRANDED`）。
    setSaveStatus("saving");
    setSaveStatus("saved");
    await settle();
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("第 5 步记账回 409：「作品已经改回去了，但清单上还记着已采纳」，不再给「撤回」，也不报决定", async () => {
    const sent = stub([adopted()], undefined, { revertFails: true });
    confirmWith(true);
    const onDecision = vi.fn();
    const { seen, setSaveStatus } = mount({ c1: AFTER }, "idle", {
      undoWork: undoWorkOf({ c1: AFTER }),
      onDecision,
    });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");

    expect(await screen.findByText("作品已经改回去了，但清单上还记着已采纳")).toBeTruthy();
    await settle();
    expect(sent.filter(isRevert)).toHaveLength(1);
    expect(screen.getByText("已采纳")).toBeTruthy();
    // 这一行的判定照旧会说「撤得回」（测试里的作品没跟着变）——按钮也不许出来：再点就是把作品再改一遍。
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
    expect(onDecision).not.toHaveBeenCalled();
  });

  it("撤回的点按条目记：同一个变更集里撤回第二条，照样再打一个点", async () => {
    const sent = stub([
      adopted(),
      adopted({
        id: "u2",
        variantGroup: "g2",
        position: 1,
        application: { kind: "chapter", chapterId: "c2", before: "天黑", after: "天亮", contextBefore: "", contextAfter: "了。" },
      }),
    ]);
    confirmWith(true);
    const chapters = { c1: AFTER, c2: "天亮了。" };
    const { seen, setSaveStatus } = mount(chapters, "idle", { undoWork: undoWorkOf(chapters) });

    fireEvent.click((await screen.findAllByRole("button", { name: "撤回" }))[0]);
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");
    await backToPending();

    // 测试里正文一个字没变——键要是按变更集，这一下就会沿用上一条的点。
    setSaveStatus("idle");
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(2));
    expect(seen.applied[1]).toEqual({ to: "chapter", chapterId: "c2", text: "天黑了。" });
    expect(sent.filter(isPoint)).toHaveLength(2);
  });

  it("删除类先读墓碑再判；复原成功：记账、回到待处理", async () => {
    const sent = stub([adopted({ application: { ...RELATION_GONE } })], undefined, {
      tombstones: { "stone-1": TOMBSTONE },
    });
    confirmWith(true);
    const { seen, setSaveStatus } = mount({}, "idle", {
      undoWork: { ...NO_UNDO_WORK, concepts: CONCEPTS },
      onApply: (apply, echo) => {
        if (apply.to === "restoreRemoved") echo.restored?.("restored");
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toEqual([{ to: "restoreRemoved", itemId: "u1" }]));
    expect(sent.some((one) => one.method === "GET" && one.url.endsWith("/tombstones/stone-1"))).toBe(true);
    setSaveStatus("saving");
    setSaveStatus("saved");

    await backToPending();
    expect(sent.filter(isRevert)).toHaveLength(1);
  });

  it("复原回 409 already_modified：「已经修改，无法撤回」，不记账，仍是「已采纳」", async () => {
    const sent = stub([adopted({ application: { ...RELATION_GONE } })], undefined, {
      tombstones: { "stone-1": TOMBSTONE },
    });
    confirmWith(true);
    const { seen, setSaveStatus } = mount({}, "idle", {
      undoWork: { ...NO_UNDO_WORK, concepts: CONCEPTS },
      onApply: (apply, echo) => {
        if (apply.to === "restoreRemoved") echo.restored?.("modified");
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");

    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    await settle();
    expect(sent.filter(isRevert)).toHaveLength(0);
    expect(screen.getByText("已采纳")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("删除类的墓碑读不回来（被复原用掉了、或根本没有）：「已经修改，无法撤回」，没有按钮", async () => {
    stub([adopted({ application: { ...RELATION_GONE, tombstoneId: "gone" } })]);
    mount({}, "idle", { undoWork: { ...NO_UNDO_WORK, concepts: CONCEPTS } });

    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  /*
    ~~「采纳的状态 PATCH 带上采纳记录：原文、新文、前后文」~~：正文两类搬到了后端（采纳搬到后端第 4 批，单子 order-adopt-b4）——卡上「应用」调
    `POST /change-items/adopt`，不发 `PATCH …/status`，记录由后端拼（`adopt_text.record`）。这一条问的「锚点替换记下原文、新文、前后各 8 个码元」现在是
    合同 `contracts/adopt-cases.json` 的 `records`「text.replace · 记录 · 锚点」（另有「两个码元的字」「插在第 2 段后」「空章追加」），后端
    `test_adopt_contract.py` 逐条比；后端真回包里那一份的键在 `test_adopt_b4.py`（`contracts/adopt-response-shape.json` 的 `application`）。
  */
  /*
    ~~「删除类采纳：要墓碑，接线层交回的墓碑 id 记进采纳记录」~~：七类带墓碑的删除搬到了后端（采纳搬到后端第 1 批）——卡上「应用」调
    `POST /change-items/adopt`，不经 `applyToWork`、不要 `echo.tombstone`、不发 `PATCH …/status`，记录由后端拼。新的那几条在 `adopt-remote.test.tsx`。
  */
});

/**
 * **一份顺序，两处共用**（作者 2026-09-20：「live mode 显示的顺序应该和 proposal 卡片
 * 从上往下看的顺序一致。后提出的 proposal 应该在对话显示的后面。」）。
 *
 * 这一组守的是**面板这一头**：卡片按 `ordered` 画，报给 live 的那一遍也走 `ordered`、
 * 并带上名次。live 那一头按名次排队，判据在 `live-stream.test.tsx`。
 *
 * ~~报落点那一遍走 `Object.values(itemsBySet).flat()`~~（2026-09-20 之前是这样）：**没排序**
 * ——集的先后看对象键、集内看接口回来的次序，而卡片按 `ordered` 画。同一份数据两种次序，
 * 今天集不多才没发作。这一组就是替它站岗的。
 */
describe("提议的次序 · 一份顺序两处共用", () => {
  /**
   * 两个集，**集内的条目故意按 `position` 倒着给**。
   *
   * 倒着给是这一组的命门：顺着给的话 `ordered` 和没排序的那一版**恰好一样**，
   * 「走哪一份」就分不开了，这一组成了空转。跨集也是同理——单集时两者同样一样。
   */
  const SETS: ChangeSetView[] = [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
    { id: "s2", threadId: "t1", roundId: "r2", createdAt: "2026-09-04T01:00:00Z", status: "pending" },
  ];
  const SCRAMBLED: ChangeItemView[] = [
    item({ id: "b", setId: "s1", position: 1, payload: { text: "第二句" } }),
    item({ id: "a", setId: "s1", position: 0, payload: { text: "第一句" } }),
    item({ id: "d", setId: "s2", position: 1, payload: { text: "第四句" } }),
    item({ id: "c", setId: "s2", position: 0, payload: { text: "第三句" } }),
  ];
  /** 作者从上往下读到的那一份：先按集（`createdAt`），集内按 `position`。 */
  const READING_ORDER = ["a", "b", "c", "d"];

  it("报给 live 的次序 == 卡片从上往下的次序，名次就是那一份次序的下标", async () => {
    const located: { itemId: string; rank: number }[] = [];
    stub(SCRAMBLED, SETS);
    /*
      挂**一张**卡（`onlyItemId`）：每张卡的面板读的都是整条对话的清单，报上去的也是整份次序（会话那一侧幂等）。~~不指定就是
      整格清单、一份面板~~——那一路删了；一条一个面板的话四份各报一遍，这一条要问的「次序、名次」看不清。
    */
    mount(
      { c1: "开头锚点在这里结尾。" },
      "idle",
      { onlyItemId: "c", onLocated: (itemId, _target, _derived, rank) => located.push({ itemId, rank }) },
    );

    await waitFor(() => expect(located.length).toBeGreaterThanOrEqual(4));
    /*
      **逐个相等，不是「集合一样」**：这一条问的就是次序，比集合的话把整份倒过来也照样绿。
      名次连着断：只断次序的话，那一侧改成「按报上来的先后自己编号」也过得去——而那就是
      第二份顺序。
    */
    expect(located).toEqual([
      { itemId: "a", rank: 0 },
      { itemId: "b", rank: 1 },
      { itemId: "c", rank: 2 },
      { itemId: "d", rank: 3 },
    ]);
  });

  it("卡片画出来的次序就是同一份 —— 两处不是各排一次碰巧一样", async () => {
    stub(SCRAMBLED, SETS);
    mount({ c1: "开头锚点在这里结尾。" });

    await screen.findByText("第一句");
    /*
      从屏幕上读出次序：每张卡是一个 `li`，按文档序取。**断的是屏幕**，不是内部那份数组
      ——内部对了而画出来倒着，作者看到的仍然是乱的。
    */
    const drawn = [...document.querySelectorAll("li")]
      .map((one) => (one.textContent ?? ""))
      .map((text) => ["第一句", "第二句", "第三句", "第四句"].find((mark) => text.includes(mark)))
      .filter((mark): mark is string => mark !== undefined);
    expect(drawn).toEqual(["第一句", "第二句", "第三句", "第四句"]);
    // 那四句话对应的正是 `READING_ORDER` 那四条——上面一条断的是同一份次序。
    expect(READING_ORDER).toEqual(["a", "b", "c", "d"]);
  });
});

/*
  ~~「按类别合起来那一行」一族（整格清单里的 `CategoryRow`）~~：整格清单 09-09 撤了，那一行产品里没有挂载点，
  作者一次都没看见过。合起来这件事挪到了对话「回复」里，判据全部改在真挂载点上（`variants/proposal-groups.test.tsx`）。
  ~~留在这里的只有「还有 N 条」的口径（`fitNames`）~~——作者 2026-09-23 晚（P2）把那一行的抬头改成只写类名 + 圈数，不再列名字，
  也就没有「还有几条没摆下」要数；`fitNames` 和它那两条一起删了。
*/

/*
  MDFIELDS（作者 11-22「提议卡的 diff 也按 Markdown 的样子显示」）：参考资料改正文、设定卡改描述，两边都认得出是 Markdown 时卡上摊开那一块按块比；
  表格改一格，那一行那一格标出来。资料是模型写的那一类（GFM 表格、格子里字面的 `<br>`），照转述造的。
*/
describe("提议卡 · 两边都是 Markdown 时按块比（MDFIELDS）", () => {
  const TABLE = (cell: string) => ["## 青绫纸的来历", "", "| 时期 | 用途 |", "|---|---|", "| 前朝 | 宫中誊录<br>只供内府 |", `| 本朝 | ${cell} |`].join("\n");

  it("参考资料改正文：那一行标「改了」，那一格逐字标；别的行原样、看不到一根竖线", async () => {
    stub([
      item({
        kind: "material.edit",
        target: { id: "m1" },
        payload: { materialId: "m1", before: { body: TABLE("北衙档案") }, after: { body: TABLE("北衙文书") } },
        base: { exists: true, before: { body: TABLE("北衙档案") } },
      }),
    ]);
    mount({}, "idle", {
      work: {
        material: (id) => (id === "m1" ? { id: "m1", title: "唐代巡夜职掌摘录", useWhen: "写值夜程序", body: TABLE("北衙档案"), afterId: null } : undefined),
      },
    });
    await expandCards();
    const rows = [...document.querySelectorAll("[data-md-diff-root] tbody tr")];
    expect(rows.map((row) => row.getAttribute("data-md-row"))).toEqual(["same", "changed"]);
    const cells = [...rows[1].querySelectorAll("td")];
    expect(cells.map((cell) => cell.getAttribute("data-md-cell"))).toEqual([null, "changed"]);
    expect([...cells[1].querySelectorAll("[data-diff]")].map((one) => `${one.getAttribute("data-diff")}:${one.textContent}`)).toEqual([
      "removed:档案",
      "added:文书",
    ]);
    expect(rows[0].querySelector("td br")).not.toBeNull();
    expect(document.querySelector("[data-md-diff-root]")?.textContent).not.toContain("|");
  });

  it("设定卡改描述：两边都是 Markdown 也按块比", async () => {
    const before = "### 沈砚\n\n- 巡夜司夜官\n- 未拆信";
    stub([
      item({
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: before.replace("未拆信", "已拆信") },
        base: { exists: true, kind: "concept", id: "k1", description: before },
      }),
    ]);
    mount({}, "idle", { work: { cardTextAt: cardsAt({ "concept:k1@": before }) } });
    await expandCards();
    const list = [...document.querySelectorAll("[data-md-card-diff] [data-md-list-row]")];
    expect(list.map((row) => row.getAttribute("data-md-list-row"))).toEqual(["same", "changed"]);
  });

  it("有一边不是 Markdown：照旧（旧值划掉 → 新值）", async () => {
    stub([
      item({
        kind: "material.edit",
        target: { id: "m1" },
        payload: { materialId: "m1", before: { body: "夜漏尽，街使巡行。" }, after: { body: TABLE("北衙文书") } },
        base: { exists: true, before: { body: "夜漏尽，街使巡行。" } },
      }),
    ]);
    mount({}, "idle", {
      work: {
        material: (id) => (id === "m1" ? { id: "m1", title: "唐代巡夜职掌摘录", useWhen: "写值夜程序", body: "夜漏尽，街使巡行。", afterId: null } : undefined),
      },
    });
    await expandCards();
    expect(document.querySelector("[data-md-diff-root]")).toBeNull();
  });
});
