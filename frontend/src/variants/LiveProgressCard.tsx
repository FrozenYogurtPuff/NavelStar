import { Fragment, useEffect, useState } from "react";
import type { TogetherEnd } from "../agent/cardDecisions";
import { FAMILY_GLYPH } from "../agent/ChangeListPanel";
import { RejectNote } from "../agent/RejectNote";
import { kindBadges } from "../changeList";
import { useSession, type LiveProgressRow } from "../session";
import { STATUS_INK, STATUS_WORD, type CardStatus } from "../statusWords";
import { Glyph, Spinner } from "../ui";
import { LiveHead, ReviseBox, type DeckDialog } from "./LiveHead";
import { adoptInOrder, batchStopNote } from "./liveBatch";

/**
 * live mode 那张卡（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量
 * 等情况整理」）。
 *
 * 挂在协作格抬头下面那一格里、「上下文」卡紧**上面**（作者 2026-09-26：「右侧上栏中 live mode 放在上面，上下文 放在 下面」；~~紧下面~~）
 * （`CollabPane` 的 `nextRound`，同样不随对话滚）。live mode 在设置里关着时整格不画——那时候没有预览可进。
 *
 * 从上到下三块：
 *
 * - **抬头那一行**（`LiveHead`）：~~「live mode（收着时 · 概况）」+ 收起箭头，整条是一颗开合按钮~~——2026-10-05 原来浮在页面上的
 *   导航胶囊整个并进这一行（作者：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里。最好重新设计这个卡片的标题
 *   部分，显示胶囊的按钮内容，将livemode、条数等拼配到一行中」）。预览中是 `live mode` · ‹ n/N › · ✓ ✓✓ ✕ ✎ · 退出 · 收起箭头；不在预览
 *   是 `live mode` ·「待处理 N 条」·「进入」。**收起只收下面那块，这一行和它的按钮照样在、照样能按。**
 * - **抬头下面那一格**（收起也在）：生成时的「轮播中」（作者 2026-10-11）、批阅框（放弃的理由 / 在此基础上修改）、一趟「一起采纳」的进度「正在应用 3 / 7」、停下那一句、多选
 *   批量走完那一句。~~胶囊下面弹一份、卡里「第 i / N 处」那一行下面又一份~~，合成这一处。
 * - **下面那块**（预览中、展开时）：各档的数（「待处理 X · 已采纳 Y · 已拒绝 Z · 失败 W」）+ 多选 / 全选、队列一格一行（提议类型的
 *   图标 + 标题 + 状态点，光标停着的那一行亮着）。点一行 = 跳到那一处：走「上一处 / 下一处」那一步（`liveStep`），隔几处走几步，不另写
 *   一条跳转。~~「第 i / N 处」~~ 不再单写一行：抬头上就是那个数。
 *
 * 数都从会话读——「n/N」是 `liveNav`，各档的数从 `liveProgress` 一格一格数（状态走 `liveSlotStatus`），这里不另算一份。
 *
 * **批阅只有一套**（作者 2026-09-26：「右侧边栏 live mode 的右上区域也可以添加 ✓ ✕ ✎ 按钮，还可以添加多选，点击多选按钮后可以在条目
 * 列表左侧出现选择框，可以多选后进行审核操作」「添加多选和全选，全选点亮后再点是取消全选（全不选）」）：就是抬头上那一组。平时作用于
 * 光标那一条，多选开着时作用于选中的那几条——所以多选的状态（开没开、选了哪几条、一趟走没走完）记在整张卡上，抬头和下面的选择框
 * 读同一份。~~卡里「第 i / N 处」那一行右边另摆一组 ✓ ✕ ✎~~（和胶囊上那一组重复，2026-10-05 撤掉）。
 */
export function LiveProgressCard() {
  const session = useSession();
  const [open, setOpen] = useState(true);
  /** 多选开着没有。开着时每一行左边一个选择框，抬头上的 ✓ ✕ ✎ 作用于选中的那几条。 */
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<DeckDialog>(null);
  /** 卡上一趟批量正在走（多选的逐条采纳 / 逐条发）。走着的时候批阅那几颗都按不下去。 */
  const [running, setRunning] = useState(false);
  /** 多选批量走完那一句、多选 ✎ 停下那一句、没开始那一句。多选 ✓ 停下那一句记在会话上（见 `adoptChosen`）。 */
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const nav = session.liveNav;
  const rows = session.liveProgress;
  const previewing = session.liveActive && nav !== null && rows !== null;
  const deck = session.liveDeck;
  // 光标挪到别的那一处，框跟着收：它说的是上一处，留着会把话记到另一张卡上。多选时框说的是选中的那几条，不跟光标走。
  const cursor = deck?.itemId ?? null;
  const at = nav?.at ?? 0;
  useEffect(() => {
    if (!selecting) setDialog(null);
  }, [cursor, at, selecting]);
  // 预览一关，卡上自己那几样跟着清（~~那时下面那块整个卸掉，状态跟着没了~~：状态提到整张卡上之后要自己清）。
  useEffect(() => {
    if (previewing) return;
    setSelecting(false);
    setPicked(new Set());
    setDialog(null);
    setBatchNote(null);
  }, [previewing]);
  if (!session.liveEnabled) return null;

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
  /** 第几处（从 1 数，同抬头上的「n/N」）。 */
  const placeOf = (itemId: string) => queue.findIndex((row) => row.itemId === itemId) + 1;

  /**
   * 批量停下那一句。`index` 从 0 数，是选中的第几条；`done` 是停下之前已经做成的几条。句子怎么拼在 `liveBatch.ts`（抬头上的 ✓✓ 说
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
   * 不住，进不了 live 那一队（`adopt-together.test.tsx`「真挂载点上胶囊停不到这种卡」），队列里也就没有它那一行可选。真碰到了，
   * `adoptTogether` 照样停在它身上（它单独判不成），不替作者把没选上的那一条捎上。
   */
  const adoptChosen = () => {
    const ids = chosen;
    const end = ({ written, stop }: TogetherEnd) => {
      setRunning(false);
      /*
        停下那一句记在会话上（`session.liveBatchNote`，作者 2026-09-28：进度和停下都画在一处，✓✓ 也写那里），画在抬头下面、带 ×；
        ~~卡上自己再记一份~~——胶囊那时两处各画一份（胶囊下面、卡里），并进卡里之后就成了同一张卡上同一句话说两遍。写完那一句
        卡上自己记（跳到下一条待处理的就是回音，会话上那一处不留话）。
      */
      if (stop === null) setBatchNote(`批量采纳：选中的 ${ids.length} 条都写进了作品。`);
      else session.setLiveBatchNote(stopped("采纳", stop.index, stop.why, written.length));
    };
    setBatchNote(null);
    // 起跑走 `adoptInOrder`（抬头上的 ✓✓ 走的也是它）：头一条那张卡登记的「一起采纳」。
    setRunning(true);
    if (!adoptInOrder(session.liveDeckFor, ids, end)) {
      setRunning(false);
      setBatchNote("批量采纳没开始：这几条此刻采纳不了。");
    }
  };

  /** 多选「✕」：一个理由框，理由套到选中的每一条，逐条放弃（每一条走它自己那一只 `reject`）。 */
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
    一趟「一起采纳」正在走（多选 ✓，或者抬头上的 ✓✓——`session.liveApplying`）：全都按不下去。那条链跑在头一条那张卡的面板里，
    光标这一条的入口常常是另一张卡登记的，它自己的 `busy` 不知道那边在跑，要在这里拦。
  */
  const batching = running || session.liveApplying !== null;
  const exitSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
    setDialog(null);
  };
  const applying = session.liveApplying;
  const checkAllNote = session.liveBatchNote;
  const rejecting = dialog === "reject" && (selecting || deck?.reject != null);
  const revising = dialog === "revise" && (selecting || deck?.revise != null);
  const carousel = session.liveCarousel;
  const strip =
    previewing &&
    (carousel || rejecting || revising || applying !== null || checkAllNote !== null || batchNote !== null);

  return (
    <section
      data-live-panel=""
      aria-label="live mode 进度"
      // ~~`mt-2`~~：它排在上下文卡上面了（作者 09-26），两张卡之间的距离由外面那一层的 `gap-2` 管。
      className="rounded-xl border border-[#e4d9cb] bg-[#fbf8f3]"
    >
      <LiveHead
        open={open}
        onToggle={() => {
          // 收起时多选跟着退出：选择框在收起的那一块里，看不见选了哪几条，抬头那几颗就不该还作用于它们。
          if (open && selecting) exitSelecting();
          setOpen(!open);
        }}
        dialog={dialog}
        onDialog={setDialog}
        batch={selecting ? { count: chosen.length, busy: batching, onAdopt: adoptChosen } : null}
        running={running}
      />
      {strip && (
        <div data-live-strip="" className="flex flex-col gap-1.5 border-t border-[#ece3d8] px-3 py-2">
          {/*
            「轮播中」（作者 2026-10-11：「上面proposal轮播可以提示正在轮播中」）：这一轮还在生成、还在自动跟着跳（`session.liveCarousel`）。
            摆在抬头下面这一格、和「正在应用 3 / 7」同一个样子，不进抬头那一行——那一行在协作栏正常宽时已经满了（`LiveHead` 的 `ICON_BUTTON`
            那一笔账：269 / 273），再塞三个字批阅那一组就被挤到第二行。点了「上一处 / 下一处」、或者这一轮生成完，这一行就收掉。
          */}
          {carousel && (
            <div data-live-carousel="" role="status" className="flex items-center gap-2 text-[12px] leading-5 text-[#5a5149]">
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#b08a5a] motion-safe:animate-pulse" />
              <span>轮播中</span>
            </div>
          )}
          {rejecting && (
            <div data-live-deck-dialog="">
              {selecting && (
                <p className="text-[12px] leading-5 text-[#81766d]">理由会套到选中的 {chosen.length} 条上。</p>
              )}
              <RejectNote
                disabled={batching || (deck?.busy ?? false)}
                onConfirm={(note) => {
                  if (selecting) rejectChosen(note);
                  else deck?.reject?.(note);
                  setDialog(null);
                }}
                onCancel={() => setDialog(null)}
              />
            </div>
          )}
          {revising && (
            <div data-live-deck-dialog="">
              {selecting && (
                <p className="text-[12px] leading-5 text-[#81766d]">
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
          {/*
            一趟「一起采纳」正在走：转圈 + 「正在应用 3 / 7」（已经写成几条 / 一共几条，每写成一条更新；作者 2026-09-28：「全部应用按钮，
            应该在loading动画（如胶囊下方出现一个正在应用的转圈icon）时显示进度」）；停下时换成停下那一句；全部写成就什么都不留。
          */}
          {applying !== null ? (
            <div data-live-applying="" role="status" className="flex items-center gap-2 text-[12px] leading-5 text-[#5a5149]">
              <span className="text-[13px] text-[#8b7a66]">
                <Spinner />
              </span>
              <span data-live-applying-text="">
                正在应用 {applying.done} / {applying.total}
              </span>
            </div>
          ) : (
            checkAllNote !== null && (
              <div data-live-check-all-note="" className="flex items-start gap-2">
                <p className="min-w-0 flex-1 text-[12px] leading-5 text-[#8b5716]">{checkAllNote}</p>
                <button
                  type="button"
                  aria-label="收起这句话"
                  onClick={() => session.setLiveBatchNote(null)}
                  className="shrink-0 rounded-full px-1 text-[13px] leading-5 text-[#a0958a] transition-colors hover:text-[#5a5149]"
                >
                  ×
                </button>
              </div>
            )
          )}
          {batchNote !== null && (
            <p data-live-batch-note="" role="status" className="text-[12px] leading-5 text-[#8b5716]">
              {batchNote}
            </p>
          )}
        </div>
      )}
      {previewing && open && (
        <Progress
          rows={queue}
          selecting={selecting}
          selectable={selectable}
          openIds={openIds}
          picked={picked}
          allOn={allOn}
          running={running}
          onPick={setPicked}
          onSelecting={() => {
            // 再点一次退出多选、选择清空。
            if (selecting) exitSelecting();
            else {
              setSelecting(true);
              setPicked(new Set());
              setDialog(null);
            }
            setBatchNote(null);
          }}
          // 光标停着第 `at` 处（从 1 数），光标是 `at - 1`；没停在哪一处时是 -1。点第 `index` 行就走这么多步。
          onJump={(index) => session.liveStep(index - (at - 1))}
        />
      )}
    </section>
  );
}

/** 四个数（CONTROL 2026-09-23 P4 点名的那四档）总是摆；另外三档这一次里有才摆。 */
const ALWAYS: readonly CardStatus[] = ["pending", "adopted", "rejected", "failed"];
const SOMETIMES: readonly CardStatus[] = ["superseded", "stale", "reverted"];

/** 下面那块：各档的数 + 多选 / 全选、队列。收起时整块不画。 */
function Progress({
  rows,
  selecting,
  selectable,
  openIds,
  picked,
  allOn,
  running,
  onPick,
  onSelecting,
  onJump,
}: {
  rows: readonly LiveProgressRow[];
  selecting: boolean;
  selectable: readonly string[];
  openIds: ReadonlySet<string>;
  picked: ReadonlySet<string>;
  allOn: boolean;
  running: boolean;
  onPick: (next: ReadonlySet<string> | ((held: ReadonlySet<string>) => ReadonlySet<string>)) => void;
  onSelecting: () => void;
  onJump: (index: number) => void;
}) {
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const shown = [...ALWAYS, ...SOMETIMES.filter((status) => count(status) > 0)];
  return (
    <div className="border-t border-[#ece3d8] px-3 pb-3 pt-2">
      <div className="flex items-start gap-1">
        <p data-live-panel-counts="" className="min-w-0 flex-1 text-[12px] leading-5 text-[#81766d]">
          {/* 一档一个不拆开的词（「已拒绝 0」不折成两行）：这一行和「多选」挤在一起，窄到 260 时要折行，折在档与档之间。 */}
          {shown.map((status, index) => (
            <Fragment key={status}>
              {index > 0 && " · "}
              <span className="whitespace-nowrap">{`${STATUS_WORD[status]} ${count(status)}`}</span>
            </Fragment>
          ))}
        </p>
        {selecting && (
          <TogglePill
            label="全选"
            on={allOn}
            disabled={selectable.length === 0 || running}
            // 亮着再点 = 全不选（作者 09-26：「全选点亮后再点是取消全选（全不选）」）。
            onClick={() => onPick(allOn ? new Set() : new Set(selectable))}
          />
        )}
        <TogglePill label="多选" on={selecting} disabled={running} onClick={onSelecting} />
      </div>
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
                  // 决策过的不能选（见卡上 `selectable`）。
                  disabled={!openIds.has(row.itemId) || running}
                  checked={openIds.has(row.itemId) && picked.has(row.itemId)}
                  onChange={(event) =>
                    onPick((held) => {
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
    </div>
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
