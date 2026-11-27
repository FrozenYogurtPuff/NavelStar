import { Fragment, type ReactNode } from "react";
import {
  APPROVE_REWRITE_LABEL,
  APPROVE_REWRITE_TITLE,
  APPROVED_BY_LINE,
  approvedByOf,
  HANDOFF_STATUS_LABELS,
  handoffVersionLine,
  RESTORE_TITLE,
  UNRECORDED_TITLE,
  type Handoff,
} from "../api/handoffs";
import { Glyph } from "../ui";
import { lines } from "./handoffEdit";

/*
  交接单卡（对话里那张摘要卡，`HandoffCard`）和交接单对话框（`HandoffDialog`）共用的几样（作者 10-28「重新设计一下交接单卡」；单子
  order-fe-handoff-redesign）：按钮、抬头那一行、按段缩进的字、跟着字长高的框、一条一行的圆点、还没放进提议列表那几句。颜色、按钮全是应用里现有的，不另起一套。
*/

export const BUTTON =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)";
/** 深色的主按钮：改的时候那几颗「保存」「照我改的存」。 */
export const PRIMARY =
  "rounded-lg bg-(color:--c-172c2a) px-2.5 py-1 text-[12px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)";
/**
 * 「开始撰写」「加入提议列表」那种该点的一步（作者 10-28 返修 fix2：「现在深色虽然能警示，但是不好看，能不能偏绿一点……在警示的同时也告诉用户这是正确时应采纳的
 * 行为」）：绿色实底、白字。绿取应用里那一族（连贯修改那个点 `#3f9a6b`）深一档 `#2f7d55`——白字对比约 5.0:1（`#3f9a6b` 只有约 3.5，不够 4.5）；悬停再深
 * 一档 `#276a48`（约 6.5:1）。~~深色 `PRIMARY`~~。
 */
export const GO =
  "inline-flex items-center gap-1 rounded-lg bg-(color:--c-2f7d55) px-2.5 py-1 text-[12px] text-white transition hover:bg-(color:--c-276a48) disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)";
/** 弱一档的字按钮（「舍弃」：不抢「开始撰写」）。 */
export const WEAK = "rounded px-0.5 py-1 text-[12px] text-(color:--c-978c82) transition hover:text-(color:--c-5c554e) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)";

/** 状态那一颗的颜色：待批准是要作者动手的那一种，深一点；写好了 / 已舍弃淡下去。 */
const STATUS_CLASS: Readonly<Record<Handoff["status"], string>> = {
  pending: "bg-(color:--c-fbf0d9) text-(color:--c-8b5716)",
  writing: "bg-(color:--c-e8eef0) text-(color:--c-3d5a63)",
  written: "bg-(color:--c-e7efe4) text-(color:--c-4f6b45)",
  discarded: "bg-(color:--c-f1ece6) text-(color:--c-a0958a)",
};

/**
 * 抬头那一行：「交接单」、状态、第几版（~~最后是 AI 还是你改的~~，作者 10-27 拿掉）、谁批的（三个模式，作者 10-26：作者批的「你批准的」、连贯修改、
 * 全自动模式；作者 10-27 只写模式名）。卡上、对话框头部同一行；对话框里「交接单」那几个字是框的标题（`titleId`）。
 */
export function HandoffHead({ handoff, titleId, large = false }: { handoff: Handoff; titleId?: string; large?: boolean }) {
  const approvedBy = approvedByOf(handoff);
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span id={titleId} className={large ? "font-serif text-[17px] font-semibold text-(color:--c-273331)" : "text-[13px] font-medium text-(color:--c-3f3934)"}>
        交接单
      </span>
      <span data-handoff-status-label="" className={`rounded px-1.5 text-[11px] leading-5 ${STATUS_CLASS[handoff.status]}`}>
        {HANDOFF_STATUS_LABELS[handoff.status]}
      </span>
      <span data-handoff-version-line="" className="text-[11px] text-(color:--c-978c82)">
        {handoffVersionLine(handoff)}
      </span>
      {approvedBy !== null && (
        <span data-handoff-approved-by={approvedBy} className="text-[11px] text-(color:--c-8a7f75)">
          {APPROVED_BY_LINE[approvedBy]}
        </span>
      )}
    </div>
  );
}

/**
 * 成段的字按 AI 写的换行拆开，一段一块，每一块开头空两个字（作者 10-28「首字缩进」）：整格只给一个 `text-indent` 只缩第一行，~~`each-line`~~ 不到 95%
 * （同 `PlainTextManuscript`）。空行不算一段；AI 自己在段首打的空格去掉，不然缩两回。缩进写成行内样式：vitest 里没有 Tailwind 那份样式，按算出来的断。
 */
export function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {lines(text).map((paragraph, index) => (
        <div key={index} data-handoff-paragraph="" style={{ textIndent: "2em" }}>
          {paragraph}
        </div>
      ))}
    </>
  );
}

/** 一条一行：圆点单占一格、字对齐在它后面，一条折成两行时第二行不顶到圆点下面（窄处分得清哪条是哪条）。 */
export function Bullets({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul>
      {items.map((item, index) => (
        <li key={index} className="flex">
          <span aria-hidden="true" className="w-4 shrink-0 pl-0.5">
            ·{" "}
          </span>
          <span className="min-w-0 flex-1">{item}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 「a · b · c」一行（卡上的要点、条数）：每一样不从中间折开（~~「约 300」「字」分在两行~~），点跟在前一样后面——折行时点留在上一行末尾，不落到下一行开头。
 */
export function Dotted({ parts }: { parts: readonly string[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="whitespace-nowrap">{index < parts.length - 1 ? `${part} ·` : part}</span>
        </Fragment>
      ))}
    </>
  );
}

/** 改的时候那几个框的样子；字号、行高由调用方给（同显示时那一格）。 */
export const FIELD = "w-full rounded-md border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-(color:--c-3f3934)";

/**
 * 跟着字长高的框，不出内部滚动条（单子判据；~~固定 `rows`~~：字一多框里就滚）。同一个格子里叠一块看不见、字一样的块把它撑高（grid 两层叠在一格），
 * 框变窄了跟着重新折行，不用量。末尾补一个空格：最后打了回车时那一行也撑出来。
 */
export function GrowingField({
  label,
  value,
  textClass,
  onChange,
}: {
  label: string;
  value: string;
  textClass: string;
  onChange: (event: { target: { value: string } }) => void;
}) {
  return (
    <div className="grid">
      <textarea
        aria-label={label}
        rows={1}
        className={`${FIELD} ${textClass} col-start-1 row-start-1 resize-none overflow-hidden`}
        value={value}
        onChange={onChange}
      />
      <div
        aria-hidden="true"
        data-handoff-grow=""
        className={`${FIELD} ${textClass} invisible col-start-1 row-start-1 break-words`}
        style={{ whiteSpace: "pre-wrap" }}
      >
        {`${value} `}
      </div>
    </div>
  );
}

/**
 * 卡上、对话框底栏同一颗「✓ 开始撰写」（~~批准，开始写~~，作者 10-28 返修 fix2）：绿色实底（`GO`），勾是画的（同「已采纳」那一个勾），不是字符。
 */
export function StartWritingButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" data-handoff-start="" className={GO} disabled={disabled} onClick={onClick}>
      <Glyph name="statusAdopted" />
      开始撰写
    </button>
  );
}

/** 有还没放进提议列表的正文时那一颗「重新撰写」：浅色（同「修改」），悬停说重写一遍要交给正文模型。 */
export function RewriteButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" data-handoff-approve-rewrite="" className={BUTTON} title={APPROVE_REWRITE_TITLE} disabled={disabled} onClick={onClick}>
      {APPROVE_REWRITE_LABEL}
    </button>
  );
}

/** 「✎ 修改」（~~改~~，作者 10-28 返修 fix2）：笔是画的（同模式菜单那一支）。卡上那一颗开对话框（`opensDialog`）。 */
export function EditButton({ opensDialog = false, onClick }: { opensDialog?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-handoff-edit=""
      aria-haspopup={opensDialog ? "dialog" : undefined}
      className={`${BUTTON} inline-flex items-center gap-1`}
      onClick={onClick}
    >
      <Glyph name="pen" />
      修改
    </button>
  );
}

/**
 * 已舍弃的那一张上「撤回」（单子 order-handoff-undo-discard B 段；作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：字按钮，样子由调用方给——卡上同
 * 「查看正文」那一档（收成一行那一处、展开以后按钮那一处），对话框底栏同那里的「查看正文」；悬停说撤回以后是什么样（`RESTORE_TITLE`）。
 */
export function RestoreButton({ className, disabled, title, onClick }: { className: string; disabled: boolean; title?: string; onClick: () => void }) {
  return (
    <button type="button" data-handoff-restore="" className={className} title={title ?? RESTORE_TITLE} disabled={disabled} onClick={onClick}>
      撤回
    </button>
  );
}

/**
 * 还没放进提议列表那几句（~~没记进清单~~；作者 10-28 返修 fix2：贴了这一块说「这个我没懂」）：标题「写好了，还没放进提议列表」（警示色）；为什么另起一行（后端给的那一句，改过交接单
 * 以后清掉了就不写）；作者接下来怎么办（小字）。~~「写好了，但没能加入提议列表：原因」一行~~。
 */
export function UnrecordedLines({ reason, hint }: { reason: string | null; hint: string }) {
  return (
    <>
      <p data-handoff-unrecorded-line="" className="text-[12px] font-medium leading-5 text-(color:--c-9a5a00)">
        {UNRECORDED_TITLE}
      </p>
      {reason !== null && (
        <p data-handoff-unrecorded-reason="" className="text-[12px] leading-5 text-(color:--c-9a5a00)">
          {reason}
        </p>
      )}
      <p data-handoff-unrecorded-hint="" className="text-[11px] leading-4 text-(color:--c-a0958a)">
        {hint}
      </p>
    </>
  );
}

/**
 * 「加入提议列表」「复制」（作者 10-28：「「再记一次」和「复制正文」看不懂，不是人话，改」；~~再记一次、复制正文~~）。「加入提议列表」同「开始撰写」那一种绿
 * （返修 fix2）。只读锁定时「加入提议列表」灰掉，悬停说为什么：灰掉的按钮自己收不到悬停，那一句挂在包着它的那一层上。
 */
export function UnrecordedButtons(props: { blocked: string | null; recording: boolean; onRecord: () => void; onCopy: () => void }) {
  const { blocked, recording, onRecord, onCopy } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span title={blocked ?? undefined} data-handoff-record-blocked={blocked === null ? undefined : ""}>
        <button type="button" data-handoff-record="" className={GO} disabled={blocked !== null || recording} onClick={onRecord}>
          {recording ? "正在加入…" : "加入提议列表"}
        </button>
      </span>
      <button type="button" className={BUTTON} title="复制写好的这段文字" onClick={onCopy}>
        复制
      </button>
    </div>
  );
}
