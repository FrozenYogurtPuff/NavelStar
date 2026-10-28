import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  APPROVE_BLOCKED_BY_GLOBAL_LOCK,
  APPROVE_REWRITE_LABEL,
  APPROVE_REWRITE_TITLE,
  APPROVE_BLOCKED_BY_RUNNING,
  HANDOFF_STATUS_LABELS,
  handoffVersionLine,
  RECORD_BLOCKED_BY_GLOBAL_LOCK,
  recordHandoff,
  unrecordedHint,
  unrecordedLine,
  type Handoff,
  type HandoffDiscard,
  type HandoffRecord,
  type HandoffSave,
  type HandoffShape,
} from "../api/handoffs";
import { listAllChangeItems } from "../api/writes";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { manuscriptCharacterCount } from "../manuscript";
import { useOptionalSession } from "../session";
import { proposedItemShown } from "./CollabRound";
import { handoffCounts, handoffPoints, handoffRows } from "./handoff";
import { HandoffDialog } from "./HandoffDialog";
import { BUTTON, Dotted, HandoffHead, Paragraphs, PRIMARY, UnrecordedButtons, UnrecordedLines, WEAK } from "./handoffParts";
import { handoffPlace, type LookupChapterName } from "./toolSummary";

/**
 * 交接单卡（作者 10-26 再改：「首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。这个过程可以由用户审阅并批准。」；
 * 单子 order-fe-writer-model「10-26 再改」第 1–3 条）。挂在 AI 写这张交接单的那一轮「回复」里、它调 `draft_handoff` 的那个位置，像「方向」那一块；AI 后来
 * 又改过的，**最新那一次调用的位置画整张卡**，前面几次只留一行「后来改过，现在第 N 版，在第 M 轮」（`HandoffSuperseded`）——一眼看得出哪一张是现在的。
 *
 * 卡上画的是**这张交接单现在的样子**（`GET …/handoffs` 读回来的那一份），不是那一次工具调用的快照：作者改过、批准了、写好了，卡跟着变。
 *
 * **10-28 起分两层**（作者：「发挥你的设计感，重新设计一下交接单卡，不局限于这几处。如果你觉得点击后打开modal显示更合适，那就改成modal」；单子
 * order-fe-handoff-redesign）：交接单十来格，~~整张摊开~~一千多像素高，把对话挤得很远，窄栏里读、改都不舒服；「批准」要花正文模型的钱，适合在一个专门的框里
 * 看完、改完、批完。所以对话里是一张**摘要卡**（回答「要不要现在批」），点开一个**对话框**（`HandoffDialog`，回答「细节对不对、要改什么」）：
 *
 * - 卡上从上到下：抬头（「交接单」、状态、第几版、谁批的）；写在哪一行（放不下截，悬停看全）；要完成什么（按段首字缩进，最多露三行）；一行要点（视点 · 出场 ·
 *   字数）；一行条数（不许写的几条 · 照应前文几处……，0 条的不出）；没记进清单那一块；按钮。点卡身（按钮以外）也打开对话框。
 * - 按钮：待批准「批准，开始写」（发一轮，`forwardedProps.approveHandoff = {id, version}`）、「看全文 · 改」、「不要了」（`discard`，弱一档）；只读锁定（三个模式
 *   里的那一档，~~全局锁定开着~~）、这一轮还没说完时「批准」点不了，写明为什么。在写：那一句 +「看交接单」；写好了：「看写好的那一条」+「看交接单」；不要了：
 *   整张收成一行 +「看交接单」。
 * - **作者直接改**（只有待批准的）在对话框里原位改；存（`PATCH` 带版本号、整份替换）、409 都在那里。卡上这一层管的是几样两处都有的动作（批准、不要了、
 *   再记一次、复制），框里点的走同一个回调。
 * - 谁批的（三个模式，作者 10-26）：抬头那一行写明（`APPROVED_BY_LINE`；作者 10-27：只写模式名，~~「没等你批，直接写了」「替你批了」~~）。
 * - 正文模型写好了、没记进清单（`unrecordedProse`，单子 order-be-keep-unrecorded-prose）：一块警示色——「正文写好了，没记进清单：原因」、下面一句小字说作者接下来
 *   怎么办（`unrecordedHint`，返修 fix1）、「写好的正文」露两行（~~点开在卡上展开~~ 10-28 起点开是对话框，全文在那里）、「再记一次」（照交接单现在的位置记，
 *   不调正文模型；只读锁定时灰掉）、「复制正文」。「再记一次」卡自己发（`recordHandoff`，地址照 `threadId` 拼），记成了先照回来的那一份画、请清单重读一遍
 *   （`noteChangeDecision`）；上层下次读交接单时换回上层那一份。这时「批准，开始写」退成浅色、改叫「批准，重新写」（重写要花钱，「再记一次」不花）。
 * - 「看写好的那一条」在回复里找不到卡（「再记一次」记下的那一条不是哪一次工具调用记的）时，照清单里点它的那一路打开——预览、跳到那一章那一处
 *   （`session.toggleChangePreview`，返修 fix1）。
 */

export type HandoffCardProps = {
  handoff: Handoff;
  lookupChapterName: LookupChapterName;
  /** 只读锁定此刻管用（三个模式里的那一档，~~全局锁定开着~~）：「批准」点不了。 */
  globalLock: boolean;
  /** 这条对话正有一轮在跑：「批准」点不了（批准是另发一轮）。 */
  running: boolean;
  onSave: (version: number, sheet: HandoffShape) => Promise<HandoffSave>;
  onApprove: () => void;
  onDiscard: () => Promise<HandoffDiscard>;
  /** 写好了：点了到那条提议（「回复」里那张卡）。不给就不画那颗按钮。 */
  onRevealProposal?: (itemId: string) => void;
  /** 「再记一次」。不给就卡自己发 `POST …/record`（`recordHandoff`）；测试里换成假的。 */
  onRecord?: () => Promise<HandoffRecord>;
};

/** 卡身上点了不开对话框的地方：按钮、链接、框，和没记进清单那一块（那里的字要能选中复制）。 */
const NOT_THE_BODY = "button, a, input, textarea, select, [data-handoff-unrecorded]";

/** 「看交接单」「看写好的那一条」那种字按钮。 */
const LINK = "text-[12px] text-[#8b5716] underline-offset-2 hover:underline";

export function HandoffCard({
  handoff: given,
  lookupChapterName,
  globalLock,
  running,
  onSave,
  onApprove,
  onDiscard,
  onRevealProposal,
  onRecord,
}: HandoffCardProps) {
  /** 「再记一次」回来的那一份：上层的交接单还没重读之前先照它画（记成了就是「写好了」）。上层换了一份进来就作废。 */
  const [override, setOverride] = useState<Handoff | null>(null);
  useEffect(() => setOverride(null), [given]);
  const handoff = override ?? given;
  const session = useOptionalSession();
  const [open, setOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** 卡上打开对话框的那一颗（「看全文 · 改」「看交接单」）：点卡身开的框，关了焦点还给它。 */
  const openRef = useRef<HTMLButtonElement>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const pending = handoff.status === "pending";
  const rows = handoffRows(handoff.handoff, lookupChapterName);
  const goal = rows.find((row) => row.key === "goal");
  const points = handoffPoints(rows);
  const counts = handoffCounts(rows);
  const place = handoffPlace(handoff.handoff, lookupChapterName);
  const approveBlocked = globalLock ? APPROVE_BLOCKED_BY_GLOBAL_LOCK : running ? APPROVE_BLOCKED_BY_RUNNING : null;
  const recordBlocked = globalLock ? RECORD_BLOCKED_BY_GLOBAL_LOCK : null;

  const discard = async (): Promise<boolean> => {
    if (discarding) return false;
    setDiscarding(true);
    setNote(null);
    const result = await onDiscard();
    if (!alive.current) return false;
    setDiscarding(false);
    if (result.kind === "failed") setNote(result.message);
    return result.kind === "ok";
  };

  const record = async () => {
    if (recording) return;
    setRecording(true);
    setNote(null);
    const result = await (onRecord ?? (() => recordHandoff(handoff.threadId, handoff.id)))();
    if (!alive.current) return;
    setRecording(false);
    if (result.kind === "recorded") {
      setOverride(result.handoff);
      // 清单里多了一条：请清单、活链重读一遍（同作者在别的卡上做了决定）。
      session?.noteChangeDecision();
      return;
    }
    if (result.current !== null) setOverride(result.current);
    // 原因已经在「没记进清单」那一行里了（`lastError`）就不重复说一遍。
    if (result.current?.lastError?.message !== result.message) setNote(result.message);
  };

  const copy = async () => {
    setNote(null);
    try {
      await navigator.clipboard.writeText(handoff.unrecordedProse ?? "");
      if (alive.current) setNote("正文复制好了。");
    } catch {
      if (alive.current) setNote("没能复制：浏览器不让写剪贴板。点开全文，选中了手动复制。");
    }
  };

  /**
   * 「看写好的那一条」：回复里看得到它（有卡、或折在合起来的那一行里）就照旧交给上层滚过去闪一下。看不到的——「再记一次」记下的那一条——照清单里
   * 点它的那一路打开：拿到那一条、问 L2 落在哪（`liveTargetOf`）、进预览（`toggleChangePreview`：不在那一章先跳过去，不在创作页先带过去）。已经在
   * 预览它就不再点一下（那一下是退出）。
   */
  const revealWritten = async (itemId: string) => {
    const scope = sectionRef.current?.closest("[data-collab-view]") ?? document;
    if (proposedItemShown(scope, itemId) || session === null) {
      onRevealProposal?.(itemId);
      return;
    }
    if (session.liveTarget?.itemId === itemId) return;
    setNote(null);
    const listed = await listAllChangeItems();
    if (!alive.current) return;
    const item = listed.ok ? listed.value.find((one) => one.id === itemId) : undefined;
    if (item === undefined) {
      setNote(listed.ok ? "清单里找不到那一条了。" : "没读到清单，过一会儿再点。");
      return;
    }
    // 判定层要的那一份作品同清单那一处（`VariantAWrite` 的 `workTextOf`：章正文含还没存下去的草稿）。动态取：`VariantAWrite` 在挂这张卡的那几层
    // 上面，静态 import 会绕成环；点到这一下时它早就载好了。
    const { workTextOf } = await import("../variants/VariantAWrite");
    if (!alive.current) return;
    const target = liveTargetOf(item, workTextOf(session.planWork, session.drafts, session.globalLock));
    if (isUnlocatable(target)) {
      setNote(`那一条在清单里，正文里画不出来：${target.unlocatable}`);
      return;
    }
    session.toggleChangePreview(target);
  };
  const reveal = handoff.status === "written" && handoff.proposalItemId !== null && onRevealProposal !== undefined ? handoff.proposalItemId : null;

  /**
   * 点卡身（按钮、链接、没记进清单那一块以外）：打开对话框。拖着选了字的那一下不算。对话框 portal 在 `<body>` 下，可 React 的事件照组件树往上冒：点遮罩
   * 关框那一下会冒到这里，不在卡这一块 DOM 里的一律不认，不然刚关就又开。
   */
  const openFromBody = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target instanceof Element) || sectionRef.current?.contains(event.target) !== true) return;
    if (event.target.closest(NOT_THE_BODY) !== null) return;
    if ((window.getSelection()?.toString() ?? "") !== "") return;
    setOpen(true);
  };

  const discarded = handoff.status === "discarded";
  const openButton = (label: string) => (
    <button ref={openRef} type="button" data-handoff-open="" aria-haspopup="dialog" className={pending ? BUTTON : LINK} onClick={() => setOpen(true)}>
      {label}
    </button>
  );

  return (
    <section
      ref={sectionRef}
      data-handoff-card={handoff.id}
      data-handoff-status={handoff.status}
      data-handoff-version={handoff.version}
      aria-label={`交接单（${handoffVersionLine(handoff)}）`}
      className={`mt-2 cursor-pointer rounded-lg border px-3 py-2 transition ${
        discarded ? "border-[#ece3d6] bg-[#faf7f2] hover:bg-[#f5f0e8]" : "border-[#e2d6c3] bg-[#fdfaf4] hover:bg-[#faf3e6]"
      }`}
      onClick={openFromBody}
    >
      {discarded ? (
        // 不要了：整张收成一行，淡色。
        <div data-handoff-collapsed="" className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5 text-[#a0958a]">
          <span>
            交接单 · <span data-handoff-version-line="">{handoffVersionLine(handoff)}</span> ·{" "}
            <span data-handoff-status-label="">{HANDOFF_STATUS_LABELS.discarded}</span>
          </span>
          {openButton("看交接单")}
        </div>
      ) : (
        <>
          <HandoffHead handoff={handoff} />
          {place !== null && (
            <p data-handoff-place="" title={place} className="mt-0.5 truncate text-[12px] leading-5 text-[#a0958a]">
              {place}
            </p>
          )}
          {handoff.unrecordedProse === null && handoff.lastError !== null && (
            <p data-handoff-last-error="" className="mt-1 text-[12px] leading-5 text-[#9a5a00]">
              上一次没写成：{handoff.lastError.message}
            </p>
          )}
          {goal !== undefined && "text" in goal && (
            // 卡上唯一一段成段的字：按段首字缩进，最多露三行。
            <div
              data-handoff-goal=""
              className="mt-1.5 line-clamp-3 break-words text-[13px] leading-6 text-[#3f3934]"
              style={{ whiteSpace: "pre-wrap" }}
            >
              <Paragraphs text={goal.text} />
            </div>
          )}
          {points.length > 0 && (
            <p data-handoff-points="" className="mt-1 text-[12px] leading-5 text-[#5c554e]">
              <Dotted parts={points} />
            </p>
          )}
          {counts.length > 0 && (
            <p data-handoff-counts="" className="text-[12px] leading-5 text-[#a0958a]">
              <Dotted parts={counts} />
            </p>
          )}
          {handoff.unrecordedProse !== null && (
            <Unrecorded
              prose={handoff.unrecordedProse}
              line={unrecordedLine(handoff.lastError)}
              hint={unrecordedHint(handoff.unrecordedProse)}
              onOpen={() => setOpen(true)}
              blocked={recordBlocked}
              recording={recording}
              onRecord={() => void record()}
              onCopy={() => void copy()}
            />
          )}
          {note !== null && (
            <p role="status" data-handoff-note="" className="mt-1 text-[12px] leading-5 text-[#9a5a00]">
              {note}
            </p>
          )}
          {pending && (
            <div className="mt-2 space-y-1">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
                {/* 有没记进去的正文时（返修 fix1）：「再记一次」不花钱是主的，再批一次是让正文模型重写，退成浅色、字和悬停说清。 */}
                {handoff.unrecordedProse === null ? (
                  <button type="button" className={PRIMARY} disabled={approveBlocked !== null} onClick={onApprove}>
                    批准，开始写
                  </button>
                ) : (
                  <button
                    type="button"
                    data-handoff-approve-rewrite=""
                    className={BUTTON}
                    title={APPROVE_REWRITE_TITLE}
                    disabled={approveBlocked !== null}
                    onClick={onApprove}
                  >
                    {APPROVE_REWRITE_LABEL}
                  </button>
                )}
                {openButton("看全文 · 改")}
                <button type="button" className={`${WEAK} ml-auto`} disabled={discarding} onClick={() => void discard()}>
                  不要了
                </button>
              </div>
              {approveBlocked !== null && (
                <p data-handoff-approve-blocked="" className="text-[11px] leading-4 text-[#a0958a]">
                  {approveBlocked}
                </p>
              )}
            </div>
          )}
          {handoff.status === "writing" && (
            <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 text-[12px] leading-5 text-[#3d5a63]">
              <span>正文模型在照这一版写，写好了会记进清单。</span>
              {openButton("看交接单")}
            </p>
          )}
          {handoff.status === "written" && (
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3">
              {reveal !== null && (
                <button type="button" data-handoff-reveal="" className={LINK} onClick={() => void revealWritten(reveal)}>
                  看写好的那一条
                </button>
              )}
              {openButton("看交接单")}
            </div>
          )}
        </>
      )}
      {open && (
        <HandoffDialog
          handoff={handoff}
          lookupChapterName={lookupChapterName}
          approveBlocked={approveBlocked}
          recordBlocked={recordBlocked}
          recording={recording}
          discarding={discarding}
          note={note}
          onSave={onSave}
          onApprove={onApprove}
          onDiscard={discard}
          onRecord={() => void record()}
          onCopy={() => void copy()}
          onRevealWritten={reveal === null ? null : () => void revealWritten(reveal)}
          fallbackFocus={() => openRef.current}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  );
}

/**
 * 正文模型写好了、没记进清单的那一块（卡上照旧）：那一行和小字、「写好的正文」露两行（按段首字缩进；全文在对话框里，「点开看全文」打开它）、「再记一次」
 * 「复制正文」。
 */
function Unrecorded(props: {
  prose: string;
  line: string;
  hint: string;
  onOpen: () => void;
  blocked: string | null;
  recording: boolean;
  onRecord: () => void;
  onCopy: () => void;
}) {
  const { prose, line, hint, onOpen, blocked, recording, onRecord, onCopy } = props;
  return (
    <div data-handoff-unrecorded="" className="mt-1.5 cursor-auto rounded-md border border-[#efdcbc] bg-[#fdf6ea] px-2 py-1.5">
      <UnrecordedLines line={line} hint={hint} />
      <div className="mt-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[12px] leading-4 text-[#8d8277]">写好的正文</span>
          <span className="text-[11px] text-[#a0958a]">{manuscriptCharacterCount(prose, 0, prose.length)} 字</span>
          <button
            type="button"
            aria-haspopup="dialog"
            data-handoff-unrecorded-toggle=""
            className="text-[11px] text-[#8b5716] underline-offset-2 hover:underline"
            onClick={onOpen}
          >
            点开看全文
          </button>
        </div>
        <div
          data-handoff-unrecorded-prose=""
          className="mt-0.5 line-clamp-2 break-words text-[13px] leading-6 text-[#3f3934]"
          style={{ whiteSpace: "pre-wrap" }}
        >
          <Paragraphs text={prose} />
        </div>
      </div>
      <div className="mt-1.5">
        <UnrecordedButtons blocked={blocked} recording={recording} onRecord={onRecord} onCopy={onCopy} />
      </div>
    </div>
  );
}

/** AI 后来又改过的那几次调用的位置上那一行：现在第几版、什么状态、在第几轮（整张卡在那一轮）。 */
export function HandoffSuperseded({ handoff, roundOrdinal }: { handoff: Handoff; roundOrdinal: number | null }) {
  return (
    <p data-handoff-superseded={handoff.id} className="mt-2 rounded-md bg-[#f7f4ef] px-2 py-1 text-[12px] leading-5 text-[#8b8177]">
      这张交接单后来改过：现在是第 {handoff.version} 版（{HANDOFF_STATUS_LABELS[handoff.status]}）
      {roundOrdinal === null ? "" : `，在第 ${roundOrdinal} 轮下面`}。
    </p>
  );
}
