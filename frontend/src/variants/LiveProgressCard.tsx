import { useEffect, useState } from "react";
import type { TogetherEnd } from "../agent/cardDecisions";
import { FAMILY_GLYPH } from "../agent/ChangeListPanel";
import { RejectNote } from "../agent/RejectNote";
import { kindBadges } from "../changeList";
import { useSession, type LiveProgressRow } from "../session";
import { STATUS_INK, STATUS_WORD, type CardStatus } from "../statusWords";
import { DrawerCaret, Glyph, Spinner } from "../ui";
import { ReviseBox } from "./LiveCapsule";
import { adoptInOrder, batchStopNote } from "./liveBatch";

/**
 * live mode 进度面板（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量
 * 等情况整理」）。
 *
 * 挂在协作格抬头下面那一格里、「上下文」卡紧**上面**（作者 2026-09-26：「右侧上栏中 live mode 放在上面，上下文 放在 下面」；~~紧下面~~）
 * （`CollabPane` 的 `nextRound`，同样不随对话滚），样子照「上下文」那一格：同一个框、
 * 同一种抬头、同一颗朝下 / 朝上的箭头，可以收起。live mode 在设置里关着时整格不画——那时候没有预览可进。
 *
 * - **不在预览时**：「待处理 N 条」+「进入 live mode」（此刻算队列、落在第一条上，`session.liveEnter`）。N 就是进入预览会排进队列的
 *   那几条（`session.livePending`，和算队列同一份：失败的、定位不住的不在里面），N = 0 时写「没有待处理的提议」、不摆按钮。
 * - **在预览时**（和胶囊同一个条件）：「第 i / N 处」、这一次预览里的「待处理 X · 已采纳 Y · 已拒绝 Z · 失败 W」、队列一格一行（提议
 *   类型的图标 + 标题 + 状态点，胶囊停着的那一行亮着）。点一行 = 胶囊跳到那一处：走胶囊「上一处 / 下一处」那一步（`liveStep`），隔几处
 *   走几步，不另写一条跳转。
 *
 * 数都从会话读——「第 i / N 处」就是胶囊上那一格（`liveNav`），各档的数从 `liveProgress` 一格一格数（状态走 `liveSlotStatus`，胶囊上
 * 那一句也读它），这里不另算一份。
 *
 * **批阅**（作者 2026-09-26：「右侧边栏 live mode 的右上区域也可以添加 ✓ ✕ ✎ 按钮，还可以添加多选，点击多选按钮后可以在条目列表
 * 左侧出现选择框，可以多选后进行审核操作」「添加多选和全选，全选点亮后再点是取消全选（全不选）」）：「第 i / N 处」那一行右边
 * 摆 ✓ ✕ ✎ 和「多选」，见 `Progress`。
 */
export function LiveProgressCard() {
  const session = useSession();
  const [open, setOpen] = useState(true);
  if (!session.liveEnabled) return null;
  const nav = session.liveNav;
  const rows = session.liveProgress;
  const pending = session.livePending;
  const previewing = session.liveActive && nav !== null && rows !== null;
  // 同胶囊：光标没停在哪一处（`at` 是 0）时只报总数，「第 0 / N 处」读不通。
  const where = nav === null ? null : nav.at === 0 ? `共 ${nav.total} 处` : `第 ${nav.at} / ${nav.total} 处`;
  const summary = previewing ? where : pending === 0 ? "没有待处理的提议" : `待处理 ${pending} 条`;

  return (
    <section
      data-live-panel=""
      aria-label="live mode 进度"
      // ~~`mt-2`~~：它排在上下文卡上面了（作者 09-26），两张卡之间的距离由外面那一层的 `gap-2` 管。
      className="rounded-xl border border-[#e4d9cb] bg-[#fbf8f3]"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left transition hover:bg-white/70"
      >
        {/* 收着时抬头上带一句现在的样子（同「上下文 · N 项」那一格：收起来也看得出个大概）。 */}
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[#5b5047]">
          live mode{!open && summary !== null ? ` · ${summary}` : ""}
        </span>
        <DrawerCaret open={open} className="text-[11px] text-[#a79b8d]" />
      </button>
      {open && (
        <div className="border-t border-[#ece3d8] px-3 pb-3 pt-2">
          {previewing ? (
            <Progress
              where={where ?? ""}
              rows={rows}
              // 胶囊停着第 `at` 处（从 1 数），光标是 `at - 1`；没停在哪一处时是 -1。点第 `index` 行就走这么多步。
              onJump={(index) => session.liveStep(index - (nav.at - 1))}
            />
          ) : pending === 0 ? (
            <p data-live-panel-idle="" className="text-[12px] leading-5 text-[#81766d]">
              没有待处理的提议
            </p>
          ) : (
            <div className="flex items-center gap-2">
              <p data-live-panel-idle="" className="min-w-0 flex-1 text-[12px] leading-5 text-[#5a5149]">
                待处理 {pending} 条
              </p>
              <button
                type="button"
                onClick={session.liveEnter}
                className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
              >
                进入 live mode
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** 四个数（CONTROL 2026-09-23 P4 点名的那四档）总是摆；另外三档这一次里有才摆。 */
const ALWAYS: readonly CardStatus[] = ["pending", "adopted", "rejected", "failed"];
const SOMETIMES: readonly CardStatus[] = ["superseded", "stale", "reverted"];

/** 面板上开着的那个框：放弃的理由，或者「在此基础上修改」那一句话。 */
type PanelDialog = "reject" | "revise" | null;


function Progress({
  where,
  rows,
  onJump,
}: {
  where: string;
  rows: readonly LiveProgressRow[];
  onJump: (index: number) => void;
}) {
  const session = useSession();
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const shown = [...ALWAYS, ...SOMETIMES.filter((status) => count(status) > 0)];
  /** 多选开着没有。开着时每一行左边一个选择框，✓ ✕ ✎ 作用于选中的那几条。 */
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<PanelDialog>(null);
  /** 一趟批量正在走（逐条采纳 / 逐条发）。走着的时候三颗都按不下去。 */
  const [running, setRunning] = useState(false);
  /** 批量走完 / 停下时那一句（停在第几条、为什么、后面几条没写）。 */
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const deck = session.liveDeck;
  // 光标挪到别的那一处，框跟着收（同胶囊：它说的是上一处）。多选时框说的是选中的那几条，不跟光标走。
  const cursor = deck?.itemId ?? null;
  useEffect(() => {
    if (!selecting) setDialog(null);
  }, [cursor, selecting]);

  /*
    **决策过的不能选**（照「决策过的不再进待处理」的规矩）：只有待处理的那几条有选择框可勾。选中之后它才变成已采纳 / 已拒绝的，
    也就自动不算选中了——「选中的」每次都按此刻的状态现算，不另存一份会过期的名单。
  */
  const selectable = rows.filter((row) => row.status === "pending").map((row) => row.itemId);
  const open = new Set(selectable);
  /** 选中的那几条，**按队列次序**（就是提议次序）——批量时逐条走的次序。 */
  const chosen = rows.filter((row) => picked.has(row.itemId) && open.has(row.itemId)).map((row) => row.itemId);
  const allOn = selectable.length > 0 && chosen.length === selectable.length;
  /** 第几处（从 1 数，同「第 i / N 处」）。 */
  const placeOf = (itemId: string) => rows.findIndex((row) => row.itemId === itemId) + 1;

  /**
   * 批量停下那一句。`index` 从 0 数，是选中的第几条；`done` 是停下之前已经做成的几条。句子怎么拼在 `liveBatch.ts`（胶囊上的 ✓✓ 说
   * 同一种话），这里只给开头那半句。
   */
  const stopped = (verb: "采纳" | "修改", index: number, why: string, done: number) =>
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
   * 不住，进不了 live 那一队（`adopt-together.test.tsx`「真挂载点上胶囊停不到这种卡」），面板上也就没有它那一行可选。真碰到了，
   * `adoptTogether` 照样停在它身上（它单独判不成），不替作者把没选上的那一条捎上。
   */
  const adoptChosen = () => {
    const ids = chosen;
    const end = ({ written, stop }: TogetherEnd) => {
      setRunning(false);
      const note = stop === null ? `批量采纳：选中的 ${ids.length} 条都写进了作品。` : stopped("采纳", stop.index, stop.why, written.length);
      setBatchNote(note);
      // 进度画在胶囊下面（会话那一层，作者 2026-09-28）：停下时那一行换成停下那一句；写完不留话（跳到下一条待处理的就是回音）。
      if (stop !== null) session.setLiveBatchNote(note);
    };
    setBatchNote(null);
    // 起跑走 `adoptInOrder`（胶囊上的 ✓✓ 走的也是它）：头一条那张卡登记的「一起采纳」。
    setRunning(true);
    if (!adoptInOrder(session.liveDeckFor, ids, end)) {
      setRunning(false);
      setBatchNote("批量采纳没开始：这几条此刻采纳不了。");
    }
  };

  /** 多选「✕」：一个理由框，理由套到选中的每一条，逐条放弃（每一条走它自己那一只 `reject`，同胶囊）。 */
  const rejectChosen = (note: string) => {
    setBatchNote(null);
    for (const itemId of chosen) session.liveDeckFor(itemId)?.reject?.(note);
  };

  /**
   * 多选「✎」：作者写一次，**按提议次序逐条各发一轮**，每轮带同一句话、各自引用那一条（后端 `/agent/chat` 一轮只认一个
   * `derivedFromItem`）；前一轮回完再发下一轮，不并发。某一轮失败就停下，说清停在第几条、后面几条没发。
   * 每一轮的话前面带「（批量修改 i/n）」：协作栏里看得出这几轮是同一次批量发的。
   */
  const reviseChosen = async (text: string) => {
    const ids = chosen;
    setBatchNote(null);
    setRunning(true);
    for (const [index, itemId] of ids.entries()) {
      const revise = session.liveDeckFor(itemId)?.revise ?? null;
      if (revise === null) {
        setRunning(false);
        setBatchNote(stopped("修改", index, "这一条此刻改不了", index));
        return;
      }
      // 先挂上等，再拟话：拟好的下一拍就可能发出去。
      const done = session.waitForAsk(itemId);
      revise(`（批量修改 ${index + 1}/${ids.length}）${text.trim()}`);
      const outcome = await done;
      if (!outcome.ok) {
        setRunning(false);
        setBatchNote(stopped("修改", index, outcome.why, index));
        return;
      }
    }
    setRunning(false);
    setBatchNote(`批量修改：选中的 ${ids.length} 条都发出去了，各自回完了。`);
  };

  /*
    一趟「一起采纳」正在走（这里的多选 ✓，或者胶囊上的 ✓✓——`session.liveApplying`）：全都按不下去。那条链跑在头一条那张卡的面板里，
    光标这一条的入口常常是另一张卡登记的，它自己的 `busy` 不知道那边在跑，要在这里拦。
  */
  const batching = running || session.liveApplying !== null;
  // 按下去到落定之间（`deck.working`）三颗都按不下去，按的那一颗转圈（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画」）。
  const busy = batching || (deck?.busy ?? false) || (deck?.working ?? null) !== null;
  const none = chosen.length === 0;
  const can = selecting
    ? { adopt: !none && !batching, reject: !none && !batching, revise: !none && !batching }
    : {
        adopt: deck?.adopt != null && !busy,
        reject: deck?.reject != null && !busy,
        revise: deck?.revise != null && !busy,
      };
  const suffix = selecting ? `选中的 ${chosen.length} 条` : "";

  return (
    <>
      <div className="flex items-center gap-1">
        <p data-live-panel-position="" className="min-w-0 flex-1 text-[13px] font-medium leading-6 text-[#3f4844]">
          {where}
        </p>
        <span
          data-live-panel-deck=""
          role="group"
          aria-label={selecting ? "批阅选中的几条" : "批阅这一条"}
          className="flex shrink-0 items-center gap-0.5"
        >
          {/*
            平时作用于**当前那一条**：调的就是胶囊上那三颗调的那一份入口（`session.liveDeck`，最终是卡登记上来的 `decideCard`），
            这里不知道怎么应用、怎么放弃。多选时作用于选中的那几条。
          */}
          <PanelButton
            label={selecting ? `应用${suffix}` : "应用"}
            glyph="✓"
            disabled={!can.adopt}
            loading={!selecting && deck?.working === "adopt"}
            onClick={() => (selecting ? adoptChosen() : deck?.adopt?.())}
          />
          <PanelButton
            label={selecting ? `放弃${suffix}` : "放弃"}
            glyph="✕"
            disabled={!can.reject}
            loading={!selecting && deck?.working === "reject"}
            onClick={() => setDialog(dialog === "reject" ? null : "reject")}
          />
          <PanelButton
            label={selecting ? `在此基础上修改${suffix}` : "在此基础上修改"}
            glyph="✎"
            disabled={!can.revise}
            onClick={() => setDialog(dialog === "revise" ? null : "revise")}
          />
        </span>
        {selecting && (
          <TogglePill
            label="全选"
            on={allOn}
            disabled={selectable.length === 0 || running}
            // 亮着再点 = 全不选（作者 09-26：「全选点亮后再点是取消全选（全不选）」）。
            onClick={() => setPicked(allOn ? new Set() : new Set(selectable))}
          />
        )}
        <TogglePill
          label="多选"
          on={selecting}
          disabled={running}
          onClick={() => {
            // 再点一次退出多选、选择清空。
            setSelecting(!selecting);
            setPicked(new Set());
            setDialog(null);
            setBatchNote(null);
          }}
        />
      </div>
      <p data-live-panel-counts="" className="text-[12px] leading-5 text-[#81766d]">
        {shown.map((status) => `${STATUS_WORD[status]} ${count(status)}`).join(" · ")}
      </p>
      {batchNote !== null && (
        <p data-live-batch-note="" role="status" className="mt-1 text-[12px] leading-5 text-[#8b5716]">
          {batchNote}
        </p>
      )}
      {dialog === "reject" && (
        <div data-live-panel-dialog="">
          {selecting && (
            <p className="mt-1 text-[12px] leading-5 text-[#81766d]">理由会套到选中的 {chosen.length} 条上。</p>
          )}
          <RejectNote
            disabled={busy}
            onConfirm={(note) => {
              if (selecting) rejectChosen(note);
              else deck?.reject?.(note);
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        </div>
      )}
      {dialog === "revise" && (
        <div data-live-panel-dialog="">
          {selecting && (
            <p className="mt-1 text-[12px] leading-5 text-[#81766d]">
              这句话会按次序对选中的 {chosen.length} 条各发一轮，前一轮回完再发下一轮。
            </p>
          )}
          <ReviseBox
            onSend={(text) => {
              if (selecting) void reviseChosen(text);
              else deck?.revise?.(text);
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        </div>
      )}
      <ol data-live-queue="" className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
        {rows.map((row, index) => {
          const badges = row.face === null ? null : kindBadges(row.face.kind);
          return (
            <li key={row.itemId} className="flex items-center gap-1">
              {selecting && (
                <input
                  type="checkbox"
                  data-live-queue-pick={row.itemId}
                  aria-label={`选中第 ${index + 1} 处`}
                  // 决策过的不能选（见上面 `selectable`）。
                  disabled={!open.has(row.itemId) || running}
                  checked={open.has(row.itemId) && picked.has(row.itemId)}
                  onChange={(event) =>
                    setPicked((held) => {
                      const next = new Set(held);
                      if (event.target.checked) next.add(row.itemId);
                      else next.delete(row.itemId);
                      return next;
                    })
                  }
                  className="h-3.5 w-3.5 shrink-0 accent-[#b98a4c]"
                />
              )}
              <button
                type="button"
                data-live-queue-row={row.itemId}
                data-live-queue-family={badges?.family}
                aria-current={row.current ? "step" : undefined}
                /*
                  状态说在名字里，不写成一段字：侧栏里「已采纳」「待处理」这些词卡上本来就有（状态 badge），这里再摆一份字，按字找的
                  地方（读屏跳读、测试、e2e）就会找到两处。
                */
                aria-label={`${row.face?.title ?? ""} · ${STATUS_WORD[row.status]}`}
                onClick={() => onJump(index)}
                className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] leading-5 transition ${
                  row.current ? "bg-[#f3e6cf] text-[#3f3934]" : "text-[#5a5149] hover:bg-[#f1ebe2]"
                }`}
              >
                <span className="flex w-4 shrink-0 justify-center text-[#8b7355]">
                  {badges !== null && <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.face?.title ?? ""}</span>
                <span
                  aria-hidden="true"
                  data-live-queue-status={row.status}
                  title={STATUS_WORD[row.status]}
                  data-status-ink=""
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: STATUS_INK[row.status] }}
                />
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** ✓ ✕ ✎ 那三颗：图标 + `aria-label`，样子照胶囊上那三颗（`LiveCapsule` 的 `DeckButton`）。 */
function PanelButton({
  label,
  glyph,
  disabled,
  loading = false,
  onClick,
}: {
  label: string;
  glyph: string;
  disabled: boolean;
  /** 按下去到落定之间：图标换成转圈（同胶囊那一颗，`Spinner`），`aria-busy`。 */
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-busy={loading ? true : undefined}
      title={label}
      disabled={disabled}
      onClick={onClick}
      // 转圈的那一颗也按不下去，但不跟着淡下去（同胶囊那一颗）。
      className={`grid h-6 w-6 place-items-center rounded-full text-[13px] text-[#6b6157] transition-colors hover:bg-[#f2eee8] hover:text-[#3f372f] disabled:hover:bg-transparent ${loading ? "disabled:opacity-100" : "disabled:opacity-35"}`}
    >
      {loading ? <Spinner /> : glyph}
    </button>
  );
}

/** 「多选」「全选」：点亮 / 熄灭的开关（`aria-pressed`）。 */
function TogglePill({
  label,
  on,
  disabled,
  onClick,
}: {
  label: string;
  on: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] leading-4 transition disabled:opacity-40 ${
        on
          ? "border-[#c9a46e] bg-[#f3e6cf] text-[#6b4a1e]"
          : "border-[#e0d6ca] bg-white text-[#7a6f65] hover:bg-[#f7f3ec]"
      }`}
    >
      {label}
    </button>
  );
}
