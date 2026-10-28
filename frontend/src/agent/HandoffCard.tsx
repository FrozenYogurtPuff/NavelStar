import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  APPROVE_BLOCKED_BY_GLOBAL_LOCK,
  APPROVE_REWRITE_LABEL,
  APPROVE_REWRITE_TITLE,
  APPROVED_BY_LINE,
  approvedByOf,
  APPROVE_BLOCKED_BY_RUNNING,
  HANDOFF_STATUS_LABELS,
  handoffConflictLine,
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
import { HANDOFF_LABELS, handoffRows, type HandoffRow } from "./handoff";
import type { LookupChapterName } from "./toolSummary";

/**
 * 交接单卡（作者 10-26 再改：「首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。这个过程可以由用户审阅并批准。」；
 * 单子 order-fe-writer-model「10-26 再改」第 1–3 条）。挂在 AI 写这张交接单的那一轮「回复」里、它调 `draft_handoff` 的那个位置，像「方向」那一块；AI 后来
 * 又改过的，**最新那一次调用的位置画整张卡**，前面几次只留一行「后来改过，现在第 N 版，在第 M 轮」（`HandoffSuperseded`）——一眼看得出哪一张是现在的。
 *
 * 卡上画的是**这张交接单现在的样子**（`GET …/handoffs` 读回来的那一份），不是那一次工具调用的快照：作者改过、批准了、写好了，卡跟着变。
 *
 * - 几格都摆出来（`handoffRows`，「过程」里那一步是同一份）；写明第几版（~~、最后是 AI 还是你改的~~，作者 10-27 拿掉）；状态：待批准 / 在写 / 写好了（点了到那条提议）/ 不要了；
 *   上一次没写成写明为什么。
 * - **作者直接改**（只有待批准的）：能改的是写的内容那几格——要完成什么、视点、出场的人、字数、不许写的、交接笔记三格。「写在哪」「要照应的前文」是段号和
 *   章，改错了正文模型就写到别处去，这两格不在卡上改，要换跟 AI 说（它重写一版）。存的时候 `PATCH` 带上照着改的那一版的版本号、整份替换；409（AI 刚改过）
 *   写清楚、把现在那一版摆出来，作者改的留在框里不丢，可以照它再存一次。
 * - 两颗按钮只在待批准时有：「批准，开始写」（发一轮，`forwardedProps.approveHandoff = {id, version}`）、「不要了」（`discard`）。只读锁定（三个模式里的那一档，
 *   ~~全局锁定开着~~）、这一轮还没说完、作者改的还没存时「批准」点不了，写明为什么。
 * - 谁批的（三个模式，作者 10-26）：抬头那一行写明——作者批的「你批准的」、连贯修改「连贯修改」、全自动模式「全自动模式」（`APPROVED_BY_LINE`；作者 10-27：
 *   只写模式名，~~「没等你批，直接写了」「替你批了」~~）。
 * - 正文模型写好了、没记进清单（`unrecordedProse`，单子 order-be-keep-unrecorded-prose）：抬头下面一行「正文写好了，没记进清单：原因」（替掉「上一次没写成」
 *   那一行——写成了，只是没记进去），下面一格「写好的正文」（默认收着只露两行，点开看全文），两颗按钮「再记一次」（照交接单现在的位置记，不调正文模型；
 *   只读锁定时灰掉）、「复制正文」。「再记一次」卡自己发（`recordHandoff`，地址照 `threadId` 拼），记成了先照回来的那一份画、请清单重读一遍
 *   （`noteChangeDecision`）；上层下次读交接单时换回上层那一份。
 * - 返修（单子 order-be-keep-unrecorded-prose-fix1）：原因下面一句小字说作者接下来怎么办（`unrecordedHint`）；这时「批准，开始写」退成浅色、改叫
 *   「批准，重新写」（重写要花钱，「再记一次」不花）；「看写好的那一条」在回复里找不到卡（「再记一次」记下的那一条不是哪一次工具调用记的）时，照清单里点它
 *   的那一路打开——预览、跳到那一章那一处（`session.toggleChangePreview`）。
 */

type Draft = {
  goal: string;
  viewpoint: string;
  characters: string;
  length: string;
  avoid: string;
  approach: string;
  details: string;
  open_questions: string;
};

function draftOf(handoff: Handoff): Draft {
  const sheet = handoff.handoff;
  return {
    goal: sheet.goal,
    viewpoint: sheet.viewpoint ?? "",
    characters: sheet.characters.join("、"),
    length: sheet.length === null ? "" : String(sheet.length),
    avoid: sheet.avoid.join("\n"),
    approach: sheet.notes.approach,
    details: sheet.notes.details.join("\n"),
    open_questions: sheet.notes.open_questions.join("\n"),
  };
}

/** 一行一条（不许写的、细节、拿不准的）：空行不算。 */
const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== "");

/** 出场的人：顿号、逗号、空白都算分隔。 */
const names = (text: string): string[] =>
  text
    .split(/[、，,\s]+/)
    .map((one) => one.trim())
    .filter((one) => one !== "");

/** 作者改过的几格并回整份交接单（没改的格子原样，`PATCH` 是整份替换）。字数不是正整数就不给（`null`），后端照没写字数处理。 */
function sheetFrom(handoff: Handoff, draft: Draft): HandoffShape {
  const length = Number.parseInt(draft.length, 10);
  return {
    ...handoff.handoff,
    goal: draft.goal.trim(),
    viewpoint: draft.viewpoint.trim() === "" ? null : draft.viewpoint.trim(),
    characters: names(draft.characters),
    length: Number.isInteger(length) && length > 0 ? length : null,
    avoid: lines(draft.avoid),
    notes: { approach: draft.approach.trim(), details: lines(draft.details), open_questions: lines(draft.open_questions) },
  };
}

const BUTTON =
  "rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]";
const PRIMARY =
  "rounded-lg bg-[#172c2a] px-2.5 py-1 text-[12px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]";
/** 卡上直接改时那几个框：字号同卡上正文（13px，作者 10-27「稍微调大字号」；~~12px~~）。 */
const FIELD = "w-full rounded-md border border-[#d8cfc4] bg-white px-2 py-1 text-[13px] leading-6 text-[#3f3934]";
/** 一格的标题：卡上那几格、改的时候那几个框上面，同一个样子（小一号、淡色）。 */
const LABEL = "block text-[12px] leading-4 text-[#8d8277]";

/** 状态那一颗的颜色：待批准是要作者动手的那一种，深一点；写好了 / 不要了淡下去。 */
const STATUS_CLASS: Readonly<Record<Handoff["status"], string>> = {
  pending: "bg-[#fbf0d9] text-[#8b5716]",
  writing: "bg-[#e8eef0] text-[#3d5a63]",
  written: "bg-[#e7efe4] text-[#4f6b45]",
  discarded: "bg-[#f1ece6] text-[#a0958a]",
};

/**
 * 交接单那几格（作者 10-27：「现在交接单太难阅读，需要1. 稍微调大字号，2. 双栏改为标题-正文式；3. 为什么内容没有换行？应该有换行。」）：
 * - 标题单独一行（同改的时候框上面那个标题），正文在下面占满整行；~~左边 5.5em 一栏标题、右边正文~~。格与格之间隔开一点。
 * - 正文 13px、行高同气泡正文（`leading-6`）；~~12px~~。
 * - AI 写的换行照原样换（`white-space: pre-wrap`）：~~原来直接放进 `<dd>`，换行被并成一行~~，真书两张交接单的「要完成什么」都写了好几行。
 *   写成行内样式不写类名：测试里没有 Tailwind 那份样式，只有行内的算得出来（vitest 按算出来的 `white-space` 断）。
 * - 一条一条的那几格（不许写的、要照应的前文、要保持一致的细节、拿不准的）一条一行。
 */
function Rows({ rows }: { rows: readonly HandoffRow[] }) {
  return (
    <dl className="mt-2 space-y-2.5">
      {rows.map((row) => (
        <div key={row.key} data-handoff-row={row.key}>
          <dt className={LABEL}>{row.label}</dt>
          <dd className="mt-0.5 break-words text-[13px] leading-6 text-[#3f3934]" style={{ whiteSpace: "pre-wrap" }}>
            {"text" in row ? (
              row.text
            ) : (
              <ul>
                {/* 圆点单占一格、字对齐在它后面：一条折成两行时第二行不顶到圆点下面（窄侧栏里分得清哪条是哪条）。 */}
                {row.items.map((item, index) => (
                  <li key={index} className="flex">
                    <span aria-hidden="true" className="w-4 shrink-0 pl-0.5">
                      ·{" "}
                    </span>
                    <span className="min-w-0 flex-1">{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={`mb-0.5 ${LABEL}`}>{label}</span>
      {children}
    </label>
  );
}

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
  const [recording, setRecording] = useState(false);
  const [proseOpen, setProseOpen] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** 改着的那一份：照着第几版改的、框里的字。`null` = 没在改。 */
  const [editing, setEditing] = useState<{ base: number; draft: Draft } | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const pending = handoff.status === "pending";
  // 不是待批准了（批准了、写好了、不要了）：框收起来，改不了了。
  useEffect(() => {
    if (!pending) setEditing(null);
  }, [pending]);

  const rows = handoffRows(handoff.handoff, lookupChapterName);
  const approvedBy = approvedByOf(handoff);
  const conflict = editing !== null && editing.base !== handoff.version;
  const approveBlocked = globalLock
    ? APPROVE_BLOCKED_BY_GLOBAL_LOCK
    : running
      ? APPROVE_BLOCKED_BY_RUNNING
      : editing !== null
        ? "你改的还没存：先存，或者放弃改的，再批准。"
        : null;

  const save = async () => {
    if (editing === null || saving) return;
    setSaving(true);
    setNote(null);
    // 照现在那一版的版本号存：409 之后作者再点一次「照我改的存」，存到的就是刚摆出来的那一版上。
    const result = await onSave(handoff.version, sheetFrom(handoff, editing.draft));
    if (!alive.current) return;
    setSaving(false);
    if (result.kind === "saved") {
      setEditing(null);
      return;
    }
    if (result.kind === "refused") setNote(result.message);
    // 409：上层已经把现在那一份换上来了（`handoff` 变了），框里的字原样留着，`conflict` 那一句照版本号说。
  };

  const discard = async () => {
    if (discarding) return;
    setDiscarding(true);
    setNote(null);
    const result = await onDiscard();
    if (!alive.current) return;
    setDiscarding(false);
    if (result.kind === "failed") setNote(result.message);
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

  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setEditing((was) => (was === null ? was : { ...was, draft: { ...was.draft, [key]: event.target.value } }));

  return (
    <section
      ref={sectionRef}
      data-handoff-card={handoff.id}
      data-handoff-status={handoff.status}
      data-handoff-version={handoff.version}
      aria-label={`交接单（${handoffVersionLine(handoff)}）`}
      className="mt-2 rounded-lg border border-[#e2d6c3] bg-[#fdfaf4] px-3 py-2"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[13px] font-medium text-[#3f3934]">交接单</span>
        <span data-handoff-status-label="" className={`rounded px-1.5 text-[11px] leading-5 ${STATUS_CLASS[handoff.status]}`}>
          {HANDOFF_STATUS_LABELS[handoff.status]}
        </span>
        <span data-handoff-version-line="" className="text-[11px] text-[#a0958a]">
          {handoffVersionLine(handoff)}
        </span>
        {/* 谁批的（三个模式，作者 10-26）：连贯修改、全自动模式没等作者点「批准」就写了，卡上写明；作者自己批的也说一句。还没批的不写。 */}
        {approvedBy !== null && (
          <span data-handoff-approved-by={approvedBy} className="text-[11px] text-[#8a7f75]">
            {APPROVED_BY_LINE[approvedBy]}
          </span>
        )}
      </div>
      {handoff.unrecordedProse !== null ? (
        <Unrecorded
          prose={handoff.unrecordedProse}
          line={unrecordedLine(handoff.lastError)}
          hint={unrecordedHint(handoff.unrecordedProse)}
          open={proseOpen}
          onToggle={() => setProseOpen((was) => !was)}
          blocked={globalLock ? RECORD_BLOCKED_BY_GLOBAL_LOCK : null}
          recording={recording}
          onRecord={() => void record()}
          onCopy={() => void copy()}
        />
      ) : (
        handoff.lastError !== null && (
          <p data-handoff-last-error="" className="mt-1 text-[12px] leading-5 text-[#9a5a00]">
            上一次没写成：{handoff.lastError.message}
          </p>
        )
      )}
      {editing !== null && conflict && (
        <p role="status" data-handoff-conflict="" className="mt-1 rounded-md bg-[#fdf1e6] px-2 py-1 text-[12px] leading-5 text-[#9a5a00]">
          {handoffConflictLine(editing.base, handoff.version)}
        </p>
      )}
      <Rows rows={rows} />

      {editing !== null && (
        <div data-handoff-editor="" className="mt-2 space-y-1.5 border-t border-[#ece3d6] pt-2">
          <p className="text-[11px] leading-4 text-[#a0958a]">
            {HANDOFF_LABELS.place}、{HANDOFF_LABELS.refs}是段号和章，不在这里改：要换跟 AI 说，它重写一版。一行一条的格子，一行写一条。
          </p>
          <Field label={HANDOFF_LABELS.goal}>
            <textarea rows={3} className={FIELD} value={editing.draft.goal} onChange={set("goal")} />
          </Field>
          <Field label={HANDOFF_LABELS.viewpoint}>
            <input className={FIELD} value={editing.draft.viewpoint} onChange={set("viewpoint")} />
          </Field>
          <Field label={`${HANDOFF_LABELS.characters}（用顿号隔开）`}>
            <input className={FIELD} value={editing.draft.characters} onChange={set("characters")} />
          </Field>
          <Field label={`${HANDOFF_LABELS.length}（大约多少字）`}>
            <input inputMode="numeric" className={FIELD} value={editing.draft.length} onChange={set("length")} />
          </Field>
          <Field label={`${HANDOFF_LABELS.avoid}（一行一条）`}>
            <textarea rows={2} className={FIELD} value={editing.draft.avoid} onChange={set("avoid")} />
          </Field>
          <Field label={HANDOFF_LABELS.approach}>
            <textarea rows={3} className={FIELD} value={editing.draft.approach} onChange={set("approach")} />
          </Field>
          <Field label={`${HANDOFF_LABELS.details}（一行一条）`}>
            <textarea rows={3} className={FIELD} value={editing.draft.details} onChange={set("details")} />
          </Field>
          <Field label={`${HANDOFF_LABELS.open_questions}（一行一条）`}>
            <textarea rows={2} className={FIELD} value={editing.draft.open_questions} onChange={set("open_questions")} />
          </Field>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button type="button" className={PRIMARY} disabled={saving} onClick={() => void save()}>
              {saving ? "正在存…" : conflict ? `照我改的存（存成第 ${handoff.version + 1} 版）` : "存"}
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={saving}
              onClick={() => {
                setEditing(null);
                setNote(null);
              }}
            >
              {conflict ? "不存了，用现在这一版" : "放弃改的"}
            </button>
          </div>
        </div>
      )}

      {note !== null && (
        <p role="status" data-handoff-note="" className="mt-1 text-[12px] leading-5 text-[#9a5a00]">
          {note}
        </p>
      )}

      {pending && (
        <div className="mt-2 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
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
            {editing === null && (
              <button type="button" className={BUTTON} onClick={() => setEditing({ base: handoff.version, draft: draftOf(handoff) })}>
                改
              </button>
            )}
            <button type="button" className={BUTTON} disabled={discarding} onClick={() => void discard()}>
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
      {handoff.status === "writing" && <p className="mt-1.5 text-[12px] leading-5 text-[#3d5a63]">正文模型在照这一版写，写好了会记进清单。</p>}
      {handoff.status === "written" && handoff.proposalItemId !== null && onRevealProposal !== undefined && (
        <button
          type="button"
          data-handoff-reveal=""
          className="mt-1.5 text-[12px] text-[#8b5716] underline-offset-2 hover:underline"
          onClick={() => void revealWritten(handoff.proposalItemId as string)}
        >
          看写好的那一条
        </button>
      )}
    </section>
  );
}

/**
 * 正文模型写好了、没记进清单的那一块：那一行、「写好的正文」（标题-正文式同上面几格，`pre-wrap`；收着时只露两行）、「再记一次」「复制正文」。
 * 只读锁定时「再记一次」灰掉，悬停说为什么：灰掉的按钮自己收不到悬停，那一句挂在包着它的那一层上。
 */
function Unrecorded(props: {
  prose: string;
  line: string;
  hint: string;
  open: boolean;
  onToggle: () => void;
  blocked: string | null;
  recording: boolean;
  onRecord: () => void;
  onCopy: () => void;
}) {
  const { prose, line, hint, open, onToggle, blocked, recording, onRecord, onCopy } = props;
  return (
    <div data-handoff-unrecorded="" className="mt-1.5 rounded-md border border-[#efdcbc] bg-[#fdf6ea] px-2 py-1.5">
      <p data-handoff-unrecorded-line="" className="text-[12px] leading-5 text-[#9a5a00]">
        {line}
      </p>
      <p data-handoff-unrecorded-hint="" className="text-[11px] leading-4 text-[#a0958a]">
        {hint}
      </p>
      <div className="mt-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className={LABEL}>写好的正文</span>
          <span className="text-[11px] text-[#a0958a]">{manuscriptCharacterCount(prose, 0, prose.length)} 字</span>
          <button
            type="button"
            aria-expanded={open}
            data-handoff-unrecorded-toggle=""
            className="text-[11px] text-[#8b5716] underline-offset-2 hover:underline"
            onClick={onToggle}
          >
            {open ? "收起" : "点开看全文"}
          </button>
        </div>
        <div
          data-handoff-unrecorded-prose=""
          data-open={open ? "true" : "false"}
          className={`mt-0.5 break-words text-[13px] leading-6 text-[#3f3934] ${open ? "" : "line-clamp-2"}`}
          style={{ whiteSpace: "pre-wrap" }}
        >
          {prose}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <span title={blocked ?? undefined} data-handoff-record-blocked={blocked === null ? undefined : ""}>
          <button type="button" className={PRIMARY} disabled={blocked !== null || recording} onClick={onRecord}>
            {recording ? "正在记…" : "再记一次"}
          </button>
        </span>
        <button type="button" className={BUTTON} onClick={onCopy}>
          复制正文
        </button>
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
