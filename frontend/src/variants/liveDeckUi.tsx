import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { REROLL_DEFAULT, type TogetherEnd } from "../agent/cardDecisions";
import { useSession } from "../session";
import type { DeckBatch, DeckDialog } from "./LiveHead";
import { adoptInOrder, batchStopNote, lockedTitleAmong } from "./liveBatch";

/**
 * 批阅那一套的几样状态：多选开没开、选了哪几条、「继续抽卡」那个框开没开、卡上一趟批量走没走完、批量走完 / 停下那一句。
 *
 * **两处读同一份**：顶上那枚胶囊（`LiveCapsule`，挂在 `TopBar`）上的 ✓ ✕ 继续抽卡，多选开着时作用于选中的那几条；协作栏「提议列表」
 * 那张卡（`LiveProgressCard`）下面的选择框就是选的那几条。~~记在那张卡上~~——作者 2026-10-14 把胶囊从卡的抬头挪到页面顶上（「其它胶囊按钮
 * 全部迁移到红框位置」），两处不在同一棵子树里了，提到两边共同的上一层：`VariantA` 里包着协作那一格（`CollabDock`）和三页
 * （`Workbench` → `TopBar`）的那一层。**不进会话那一层**：它们只活这一次预览、只是这两处界面的手，`session.tsx` 不必知道（be 同时在改那个
 * 文件，CONTROL 10-14 交代尽量不碰）。
 *
 * 规矩照旧（原来写在 `LiveProgressCard` 里的那几段原样搬过来）：决策过的不能选；选中的按队列次序（就是提议次序）逐条走；预览一关几样全清；
 * 光标挪到别的那一处，没在多选时「继续抽卡」那个框跟着收。
 */
export type LiveDeckUi = {
  selecting: boolean;
  /** 多选开着就是选中的那几条（此刻还待处理的，按队列次序）；没开是 `null`。胶囊上那一组读它。 */
  batch: DeckBatch | null;
  /** 选中的那几条（按队列次序）。卡上的选择框、「全选」读它。 */
  chosen: readonly string[];
  /** 此刻还待处理、有选择框可勾的那几条。 */
  selectable: readonly string[];
  openIds: ReadonlySet<string>;
  picked: ReadonlySet<string>;
  allOn: boolean;
  setPicked: (next: ReadonlySet<string> | ((held: ReadonlySet<string>) => ReadonlySet<string>)) => void;
  /** 「多选」那颗：开着再点 = 退出、选择清空。 */
  toggleSelecting: () => void;
  exitSelecting: () => void;
  dialog: DeckDialog;
  setDialog: (next: DeckDialog) => void;
  /** 「继续抽卡」那个框此刻开着（多选时说的是选中的那几条，不多选时光标那一条得改得了）。 */
  revising: boolean;
  /** 框里发出去：多选时选中的那几条逐条各发一轮，不多选时光标那一条。 */
  sendRevise: (text: string) => void;
  /** 卡上一趟批量正在走（多选的逐条采纳 / 逐条发）。走着的时候批阅那几颗都按不下去。 */
  running: boolean;
  /** 多选批量走完那一句、多选「继续抽卡」停下那一句、没开始那一句。多选 ✓ 停下那一句记在会话上（`session.liveBatchNote`）。 */
  batchNote: string | null;
  clearBatchNote: () => void;
  /**
   * 输入框上面那一条往上弹出的那一栏开着没有（第二期 5.2 补，`ProposalBar` 报上来）。开着时这条对话每一条的批阅入口都登记一遍（`LiveDeckHost`）——
   * 一打开那一栏，每一行的「应用」「拒绝」「撤回」就按得下去，不靠对话里那张卡画出来、不要求先预览（exp EXP-BATCH36）。
   */
  listOpen: boolean;
  setListOpen: (open: boolean) => void;
};

const Context = createContext<LiveDeckUi | null>(null);

export function useLiveDeckUi(): LiveDeckUi {
  const held = useContext(Context);
  if (held === null) throw new Error("useLiveDeckUi 要挂在 LiveDeckUiProvider 里面（VariantA 那一层）");
  return held;
}

/** 同 `useLiveDeckUi`，外面没挂那一层时是 `null`（`LiveDeckHost` 在单挂几页的测试里也画）。 */
export function useOptionalLiveDeckUi(): LiveDeckUi | null {
  return useContext(Context);
}

export function LiveDeckUiProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  /** 多选开着没有。开着时卡上每一行左边一个选择框，胶囊上的 ✓、放弃（垃圾箱）、继续抽卡作用于选中的那几条。 */
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<DeckDialog>(null);
  const [running, setRunning] = useState(false);
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const nav = session.liveNav;
  const progress = session.liveProgress;
  const previewing = session.liveActive && nav !== null && progress !== null;
  /*
    能勾的是哪几行：预览时是这一次的队列（`liveProgress`），不在预览时是弹出栏里列着的这条对话全部的提议（`liveOverview`，第二期 5.2 补「预览时和不预览时用同一套」）。
  */
  const rows: readonly { itemId: string; status: string }[] | null = previewing ? progress : session.liveOverview.rows;
  const deck = session.liveDeck;
  // 光标挪到别的那一处，框跟着收：它说的是上一处，留着会把话记到另一张卡上。多选时框说的是选中的那几条，不跟光标走。
  const cursor = deck?.itemId ?? null;
  const at = nav?.at ?? 0;
  useEffect(() => {
    if (!selecting) setDialog(null);
  }, [cursor, at, selecting]);
  // 预览一关、弹出栏一收，这几样跟着清（~~那时下面那块整个卸掉，状态跟着没了~~：状态提到上一层之后要自己清）。不在预览、弹出栏开着时多选照样用（5.2 补）。
  useEffect(() => {
    if (previewing || listOpen) return;
    setSelecting(false);
    setPicked(new Set());
    setDialog(null);
    setBatchNote(null);
  }, [previewing, listOpen]);

  const queue = rows ?? [];
  /*
    **决策过的不能选**（照「决策过的不再进待处理」的规矩）：只有待处理的那几条有选择框可勾。选中之后它才变成已采纳 / 已拒绝的，
    也就自动不算选中了——「选中的」每次都按此刻的状态现算，不另存一份会过期的名单。
  */
  const selectable = queue.filter((row) => row.status === "pending").map((row) => row.itemId);
  const openIds = new Set(selectable);
  /** 选中的那几条，**按队列次序**（就是提议次序）——批量时逐条走的次序。 */
  const chosen = queue.filter((row) => picked.has(row.itemId) && openIds.has(row.itemId)).map((row) => row.itemId);
  const allOn = selectable.length > 0 && chosen.length === selectable.length;
  /** 第几处（从 1 数，同胶囊上的「n/N」）。 */
  const placeOf = (itemId: string) => queue.findIndex((row) => row.itemId === itemId) + 1;

  /**
   * 批量停下那一句。`index` 从 0 数，是选中的第几条；`done` 是停下之前已经做成的几条。句子怎么拼在 `liveBatch.ts`（胶囊上的 ✓✓ 说
   * 同一种话），这里只给开头那半句。
   */
  const stopped = (verb: "采纳" | "继续抽卡", index: number, why: string, done: number) =>
    batchStopNote({
      lead: `批量${verb}停在选中的`,
      verb,
      index,
      total: chosen.length,
      place: placeOf(chosen[index]),
      why,
      done,
    });

  /**
   * 多选「✓」：选中的那几条**按提议次序逐条采纳**，走「连同它依赖的那几条一起采纳」那一条通路（`adoptTogether`，同一套落定 /
   * 重判 / 冻结规矩），某一条不成就停在那一条、已经写成的不回滚。
   *
   * 「某一条要先采纳一条没选上的」（「同一处」里接在别人后面的那一步）**今天在这里碰不到**：那一步单独判是「目标已经找不到」，定位
   * 不住，进不了 live 那一队（`adopt-together.test.tsx`「真挂载点上胶囊停不到这种卡」），队列里也就没有它那一行可选。真碰到了，
   * `adoptTogether` 照样停在它身上（它单独判不成），不替作者把没选上的那一条捎上。
   */
  const adoptChosen = () => {
    const ids = chosen;
    const end = ({ written, stop }: TogetherEnd) => {
      setRunning(false);
      /*
        停下那一句记在会话上（`session.liveBatchNote`，作者 2026-09-28：进度和停下都画在一处，✓✓ 也写那里），画在胶囊下面、带 ×；
        ~~卡上自己再记一份~~——胶囊那时两处各画一份（胶囊下面、卡里），合成一处之后就成了同一句话说两遍。写完那一句
        这里自己记（跳到下一条待处理的就是回音，会话上那一处不留话）。
      */
      if (stop === null) setBatchNote(`批量采纳：选中的 ${ids.length} 条都写进了作品。`);
      // 不在预览时胶囊不在、会话上那一句没处画：记在这里，弹出栏顶上说（5.2 补）。
      else if (previewing) session.setLiveBatchNote(stopped("采纳", stop.index, stop.why, written.length));
      else setBatchNote(stopped("采纳", stop.index, stop.why, written.length));
    };
    setBatchNote(null);
    // 起跑走 `adoptInOrder`（胶囊上的 ✓✓ 走的也是它）：头一条那张卡登记的「一起采纳」。
    setRunning(true);
    if (!adoptInOrder(session.liveDeckFor, ids, end)) {
      setRunning(false);
      setBatchNote("批量采纳没开始：这几条此刻采纳不了。");
    }
  };

  /**
   * 多选「✕」：点一下，选中的那几条逐条放弃（每一条走它自己那一只 `reject`），不带理由（作者 2026-10-11：「点击放弃后直接放弃」）。
   * ~~先开一个理由框，理由套到选中的每一条~~。
   */
  const rejectChosen = () => {
    setBatchNote(null);
    for (const itemId of chosen) session.liveDeckFor(itemId)?.reject?.();
  };

  /**
   * 多选「继续抽卡」（~~「✎」~~，作者 2026-10-11）：作者写一次（可以不写），**按提议次序逐条各发一轮**，每轮带同一句话、各自引用那一条
   * （后端 `/agent/chat` 一轮只认一个 `derivedFromItem`）；前一轮回完再发下一轮，不并发。某一轮失败就停下，说清停在第几条、后面几条没发。
   * 每一轮的话前面带「（批量继续抽卡 i/n）」（~~「（批量修改 i/n）」「（批量重新抽卡 i/n）」~~）：协作栏里看得出这几轮是同一次批量发的。**没写字时每一条都发
   * `REROLL_DEFAULT`**（CONTROL 2026-10-11 定）——前缀拼上去之后那句话就不是空的了，发送路那一头认不出「作者没写」，所以这里先补。
   */
  const reviseChosen = async (text: string) => {
    const ids = chosen;
    const said = text.trim() === "" ? REROLL_DEFAULT : text.trim();
    setBatchNote(null);
    setRunning(true);
    for (const [index, itemId] of ids.entries()) {
      const revise = session.liveDeckFor(itemId)?.revise ?? null;
      if (revise === null) {
        setRunning(false);
        // ~~「这一条此刻改不了」~~（作者 10-29 文案自查，CONTROL 定）
        setBatchNote(stopped("继续抽卡", index, "此刻改不了", index));
        return;
      }
      // 先挂上等，再拟话：拟好的下一拍就可能发出去。
      const done = session.waitForAsk(itemId);
      revise(`（批量继续抽卡 ${index + 1}/${ids.length}）${said}`);
      const outcome = await done;
      if (!outcome.ok) {
        setRunning(false);
        setBatchNote(stopped("继续抽卡", index, outcome.why, index));
        return;
      }
    }
    setRunning(false);
    setBatchNote(`批量继续抽卡：选中的 ${ids.length} 条都发出去了，各自回完了。`);
  };

  /*
    一趟「一起采纳」正在走（多选 ✓，或者胶囊上的 ✓✓——`session.liveApplying`）：全都按不下去。那条链跑在头一条那张卡的面板里，
    光标这一条的入口常常是另一张卡登记的，它自己的 `busy` 不知道那边在跑，要在这里拦。
  */
  const batching = running || session.liveApplying !== null;
  const exitSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
    setDialog(null);
  };
  const value: LiveDeckUi = {
    selecting,
    batch: selecting
      ? {
          count: chosen.length,
          busy: batching,
          // 锁定（作者 10-21）：选中的里面有一条应用不了（锁着、只读锁定），「应用选中的 N 条」整颗灰掉（同胶囊上 ✓✓ 那一句，`lockedTitleAmong`）。
          lockedTitle: lockedTitleAmong(session.liveDeckFor, chosen),
          onAdopt: adoptChosen,
          onReject: rejectChosen,
        }
      : null,
    chosen,
    selectable,
    openIds,
    picked,
    allOn,
    setPicked,
    toggleSelecting: () => {
      // 再点一次退出多选、选择清空。
      if (selecting) exitSelecting();
      else {
        setSelecting(true);
        setPicked(new Set());
        setDialog(null);
      }
      setBatchNote(null);
    },
    exitSelecting,
    dialog,
    setDialog,
    // ~~`rejecting`：放弃的理由框开着~~（作者 2026-10-11 撤了理由框）。
    revising: dialog === "revise" && (selecting || deck?.revise != null),
    sendRevise: (text) => {
      if (selecting) void reviseChosen(text);
      else deck?.revise?.(text);
      setDialog(null);
    },
    running,
    batchNote,
    clearBatchNote: () => setBatchNote(null),
    listOpen,
    setListOpen,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
