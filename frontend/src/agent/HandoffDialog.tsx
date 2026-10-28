import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { APPROVE_REWRITE_LABEL, APPROVE_REWRITE_TITLE, handoffConflictLine, unrecordedHint, unrecordedLine, type Handoff, type HandoffSave, type HandoffShape } from "../api/handoffs";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import { HANDOFF_LABELS, handoffRows } from "./handoff";
import { draftOf, EDIT_HINTS, editable, LOCKED_HINT, sameDraft, sheetFrom, type Draft } from "./handoffEdit";
import { BUTTON, Bullets, FIELD, GrowingField, HandoffHead, Paragraphs, PRIMARY, UnrecordedButtons, UnrecordedLines, WEAK } from "./handoffParts";
import { ParagraphLink, ParagraphLinkContext, type ParagraphLinks } from "./paragraphLinks";
import { handoffPlace, handoffPlaceJump, handoffRef, handoffRefJump, type LookupChapterName } from "./toolSummary";

/**
 * 交接单对话框（作者 10-28：「发挥你的设计感，重新设计一下交接单卡……如果你觉得点击后打开modal显示更合适，那就改成modal」；单子 order-fe-handoff-redesign）。
 * 对话里那张摘要卡回答「要不要现在批」，这里回答「细节对不对、要改什么」：「批准」要花正文模型的钱，在一个专门的框里集中看完、改完、批完。
 *
 * - **写法照 `SettingsModal`**（不造第三种弹窗，`NameDialog.tsx` 抬头那两族）：`createPortal` 在组件里；`role="dialog"` + `aria-modal` +
 *   `aria-labelledby`；打开时焦点搬进来、关了还给开框的那一处（开框那一下焦点不在控件上——点的是卡身——就还给卡上「看全文 · 改」）；Tab 圈在框里，圈的是
 *   `settings/focusTrap.ts` 那两个函数；Esc、右上「×」、点遮罩都关。遮罩、白底、圆角、阴影同它。
 * - **有没存的改动时先不关**：底栏换成一行「有没保存的改动」+「保存」「放弃改动」，不用浏览器的 confirm。
 * - 宽 `min(720px, 100vw - 32px)`、高最多 85vh，中间那段自己滚；窗口窄于 640px 铺满。
 * - 头部：抬头那一行、写在哪（章名可点：关框、跳到正文那一处，同回复里段号链接那一路）。中间一栏约 37 个字宽居中，分「任务 / 人物 / 约束 / 交接笔记」四组；
 *   没记进清单的正文单成一组摆在最前。要照应的前文每一处是段号链接。
 * - 底栏：待批准时「批准，开始写」（有没记进去的正文时退成浅色「批准，重新写」，同卡上的主次）、「改」、「不要了」（弱一档）、「关闭」；改的时候「保存」「取消」；
 *   在写 / 写好了 / 不要了只读，只有「关闭」（写好了另加「看写好的那一条」）。版本冲突那一句在底栏上面。
 * - **改（原位）**：每一格就在它的位置变成框，组、标题、先后、间距不动；能改的空格子也摆出来，摆在它本来的先后上。框跟着字长高、字号行高同显示时。
 *   「写在哪」「要照应的前文」照旧显示，旁边一句「跟 AI 说才能改」。存的时候带照着改的那一版的版本号、整份替换（`sheetFrom`）；409 之后上层把现在那一份换上来，
 *   框里作者改的留着，和现在那一版不一样的那几格框下面写一行「现在那一版：…」。
 */

export type HandoffDialogProps = {
  handoff: Handoff;
  lookupChapterName: LookupChapterName;
  /** 「批准」为什么点不了（只读锁定、这一轮还没说完）；点得了是 `null`。 */
  approveBlocked: string | null;
  /** 「再记一次」为什么点不了（只读锁定）。 */
  recordBlocked: string | null;
  recording: boolean;
  discarding: boolean;
  /** 卡上那几样动作（不要了、再记一次、复制）回来的那一句，框里也摆。 */
  note: string | null;
  onSave: (version: number, sheet: HandoffShape) => Promise<HandoffSave>;
  /** 同卡上那一颗「批准，开始写」：同一个回调。 */
  onApprove: () => void;
  /** 不要了：成了回 `true`（框跟着关）。 */
  onDiscard: () => Promise<boolean>;
  onRecord: () => void;
  onCopy: () => void;
  /** 写好了：「看写好的那一条」（先关框）。不给就不画。 */
  onRevealWritten: (() => void) | null;
  /** 关了焦点还给哪儿：开框那一下焦点不在一个控件上（点的是卡身）时。 */
  fallbackFocus: () => HTMLElement | null;
  onClose: () => void;
};

/** 四组和每组里那几格（`HANDOFF_LABELS` 的键）。「写在哪」在头部。 */
const GROUPS: readonly { id: string; label: string; keys: readonly (keyof typeof HANDOFF_LABELS)[]; pair?: boolean }[] = [
  { id: "task", label: "任务", keys: ["goal", "length"] },
  { id: "people", label: "人物", keys: ["viewpoint", "characters"], pair: true },
  { id: "rules", label: "约束", keys: ["avoid", "refs", "details"] },
  { id: "notes", label: "交接笔记", keys: ["approach", "open_questions"] },
];

/** 「要完成什么」是整张单子的主文：大一号、行距松一点（同读书）；别的格同卡上正文。框里字号行高同显示时。 */
const textClassOf = (key: string): string => (key === "goal" ? "text-[14px] leading-[1.85]" : "text-[13px] leading-6");

/** 组里每一格的标题、组名：13px 粗一档；字号、粗细写成行内样式，vitest 按算出来的断。 */
const TITLE_STYLE = { fontSize: "13px", fontWeight: 500 } as const;
const GROUP_STYLE = { fontSize: "13px", fontWeight: 600 } as const;

type Editing = { readonly base: number; readonly draft: Draft; readonly initial: Draft };

export function HandoffDialog(props: HandoffDialogProps) {
  const { handoff, lookupChapterName, approveBlocked, recordBlocked, recording, discarding, note, onSave, onApprove, onDiscard, onRecord, onCopy } = props;
  const { onRevealWritten, fallbackFocus, onClose } = props;
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  /** 有没存的改动时要关：底栏换成「有没保存的改动」那一行。 */
  const [confirmClose, setConfirmClose] = useState(false);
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
    if (!pending) {
      setEditing(null);
      setConfirmClose(false);
    }
  }, [pending]);

  const dirty = editing !== null && !sameDraft(editing.draft, editing.initial);
  const conflict = editing !== null && editing.base !== handoff.version;
  const requestClose = () => {
    if (dirty) setConfirmClose(true);
    else onClose();
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  /*
    打开时焦点搬进来，关了**原样**还给开框的那一处（理由同 `SettingsModal`：不还，只有键盘的作者下一次 Tab 从整页第一个控件重新开始）。开框那一下焦点在
    `<body>` 上（点的是卡身，不是哪一颗按钮）就还给卡上那一颗（`fallbackFocus`）；开框那一处在框开着的时候没了（不要了之后卡收成一行）同样退到它。
  */
  const fallbackRef = useRef(fallbackFocus);
  fallbackRef.current = fallbackFocus;
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : fallbackRef.current();
      back?.focus();
    };
  }, []);

  // Esc 与 Tab，挂在 `document` 上（焦点可能不在框里：点了遮罩），理由同 `SettingsModal`。输入法还在选字时的 Esc 是输入法的，不关框。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.isComposing) return;
        event.preventDefault();
        requestCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  /* 点段号（要照应的前文、写在哪的章名）：先关框，再照外面那一层跳（同 `IndexViewer`）。有没存的改动时不跳，先出「有没保存的改动」那一行。 */
  const outer = useContext(ParagraphLinkContext);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const links = useMemo<ParagraphLinks | null>(
    () =>
      outer === null
        ? null
        : {
            chapterIdOf: outer.chapterIdOf,
            open: (target) => {
              if (dirtyRef.current) {
                setConfirmClose(true);
                return;
              }
              onClose();
              outer.open(target);
            },
          },
    [outer, onClose],
  );

  const save = async (thenClose: boolean) => {
    if (editing === null || saving) return;
    setSaving(true);
    setSaveNote(null);
    // 照现在那一版的版本号存：409 之后作者再点一次「照我改的存」，存到的就是刚摆出来的那一版上。
    const result = await onSave(handoff.version, sheetFrom(handoff, editing.draft));
    if (!alive.current) return;
    setSaving(false);
    setConfirmClose(false);
    if (result.kind === "saved") {
      setEditing(null);
      if (thenClose) onClose();
      return;
    }
    if (result.kind === "refused") setSaveNote(result.message);
    // 409：上层已经把现在那一份换上来了（`handoff` 变了），框里的字原样留着，`conflict` 那一句照版本号说。
  };

  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setEditing((was) => (was === null ? was : { ...was, draft: { ...was.draft, [key]: event.target.value } }));

  const rows = handoffRows(handoff.handoff, lookupChapterName);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const current = conflict ? draftOf(handoff) : null;
  const place = handoffPlace(handoff.handoff, lookupChapterName, true);
  const placeJump = handoffPlaceJump(handoff.handoff, lookupChapterName);
  const refs = handoff.handoff.refs.flatMap((ref) => {
    const label = handoffRef(ref, lookupChapterName);
    if (label === null) return [];
    const jump = handoffRefJump(ref);
    return [jump === null ? label : <ParagraphLink chapterId={jump.chapterId} from={jump.from} to={jump.to} label={label} />];
  });

  const cell = (key: keyof typeof HANDOFF_LABELS): ReactNode => {
    const row = byKey.get(key);
    const edit = editing !== null && editable(key);
    if (!edit && row === undefined) return null;
    const hint = editing === null ? null : edit ? EDIT_HINTS[key as keyof Draft] : LOCKED_HINT;
    return (
      <div key={key} data-handoff-row={key}>
        <dt className="flex flex-wrap items-baseline gap-x-2">
          <span className="leading-5 text-[#5c554e]" style={TITLE_STYLE}>
            {HANDOFF_LABELS[key]}
          </span>
          {hint !== null && (
            <span data-handoff-row-hint="" className="text-[11px] leading-4 text-[#a0958a]">
              {hint}
            </span>
          )}
        </dt>
        <dd className={`mt-0.5 break-words text-[#3f3934] ${textClassOf(key)}`} style={{ whiteSpace: "pre-wrap" }}>
          {edit && editing !== null ? (
            <EditBox
              keyName={key as keyof Draft}
              label={hint === null ? HANDOFF_LABELS[key] : `${HANDOFF_LABELS[key]}（${hint}）`}
              value={editing.draft[key as keyof Draft]}
              current={current?.[key as keyof Draft] ?? null}
              onChange={set(key as keyof Draft)}
            />
          ) : key === "refs" ? (
            <Bullets items={refs} />
          ) : row === undefined ? null : "text" in row ? (
            key === "goal" || key === "approach" ? <Paragraphs text={row.text} /> : row.text
          ) : (
            <Bullets items={row.items} />
          )}
        </dd>
      </div>
    );
  };

  const written = handoff.status === "written" && onRevealWritten !== null;
  const footer = confirmClose ? (
    <>
      <span data-handoff-unsaved="" className="mr-1 text-[12px] text-[#9a5a00]">
        有没保存的改动
      </span>
      <button type="button" className={PRIMARY} disabled={saving} onClick={() => void save(true)}>
        {saving ? "正在存…" : "保存"}
      </button>
      <button type="button" className={BUTTON} disabled={saving} onClick={() => onClose()}>
        放弃改动
      </button>
    </>
  ) : editing !== null ? (
    <>
      <button type="button" className={PRIMARY} disabled={saving} onClick={() => void save(false)}>
        {saving ? "正在存…" : conflict ? `照我改的存（存成第 ${handoff.version + 1} 版）` : "保存"}
      </button>
      <button
        type="button"
        className={BUTTON}
        disabled={saving}
        onClick={() => {
          setEditing(null);
          setSaveNote(null);
        }}
      >
        {conflict ? "不存了，用现在这一版" : "取消"}
      </button>
    </>
  ) : (
    <>
      {pending && (
        <>
          {/* 有没记进去的正文时：「再记一次」不花钱是主的（在上面那一组里），再批一次是让正文模型重写，退成浅色（同卡上）。 */}
          {handoff.unrecordedProse === null ? (
            <button
              type="button"
              className={PRIMARY}
              disabled={approveBlocked !== null}
              onClick={() => {
                onApprove();
                onClose();
              }}
            >
              批准，开始写
            </button>
          ) : (
            <button
              type="button"
              data-handoff-approve-rewrite=""
              className={BUTTON}
              title={APPROVE_REWRITE_TITLE}
              disabled={approveBlocked !== null}
              onClick={() => {
                onApprove();
                onClose();
              }}
            >
              {APPROVE_REWRITE_LABEL}
            </button>
          )}
          <button
            type="button"
            className={BUTTON}
            onClick={() => {
              const initial = draftOf(handoff);
              setEditing({ base: handoff.version, draft: initial, initial });
              setSaveNote(null);
            }}
          >
            改
          </button>
          <button
            type="button"
            className={WEAK}
            disabled={discarding}
            onClick={() => {
              void onDiscard().then((done) => {
                if (done && alive.current) onClose();
              });
            }}
          >
            不要了
          </button>
        </>
      )}
      {written && (
        <button
          type="button"
          data-handoff-reveal=""
          className={BUTTON}
          onClick={() => {
            onClose();
            onRevealWritten?.();
          }}
        >
          看写好的那一条
        </button>
      )}
      <button type="button" className={`${BUTTON} ml-auto`} onClick={onClose}>
        关闭
      </button>
    </>
  );

  const notes = [saveNote, note].filter((one): one is string => one !== null);

  return createPortal(
    <div
      data-handoff-dialog-backdrop=""
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-[#172c2a]/35 p-4 backdrop-blur-[2px] max-sm:p-0`}
      onClick={requestClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-handoff-dialog={handoff.id}
        data-handoff-status={handoff.status}
        data-handoff-version={handoff.version}
        data-editing={editing === null ? undefined : ""}
        className="relative flex max-h-[85vh] w-[min(720px,calc(100vw_-_32px))] flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl outline-none max-sm:h-full max-sm:max-h-none max-sm:w-full max-sm:rounded-none max-sm:border-0"
        onClick={(event) => event.stopPropagation()}
      >
        <ParagraphLinkContext.Provider value={links}>
          <header className="shrink-0 border-b border-[#e1d8ce] px-6 py-4">
            <div className="flex items-start justify-between gap-3">
              <HandoffHead handoff={handoff} titleId={titleId} large />
              <button
                type="button"
                aria-label="关闭交接单"
                onClick={requestClose}
                className="-mr-2 -mt-1 shrink-0 rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
              >
                <Glyph name="close" />
              </button>
            </div>
            {place !== null && (
              <p data-handoff-place="" className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5 text-[#8a7f75]">
                <span>
                  <span className="text-[#a0958a]">写在哪 · </span>
                  {placeJump !== null && place.startsWith(placeJump.label) ? (
                    <>
                      <ParagraphLink chapterId={placeJump.chapterId} from={placeJump.from} to={placeJump.to} label={placeJump.label} />
                      {place.slice(placeJump.label.length)}
                    </>
                  ) : (
                    place
                  )}
                </span>
                {editing !== null && (
                  <span data-handoff-row-hint="" className="text-[11px] leading-4 text-[#a0958a]">
                    {LOCKED_HINT}
                  </span>
                )}
              </p>
            )}
          </header>

          <div data-handoff-dialog-body="" className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[560px] space-y-7 px-6 py-5">
              {handoff.unrecordedProse !== null && (
                <section data-handoff-group="unrecorded" aria-label="写好的正文（没记进清单）">
                  <GroupTitle>写好的正文（没记进清单）</GroupTitle>
                  <div className="mt-3 space-y-2">
                    <div>
                      <UnrecordedLines line={unrecordedLine(handoff.lastError)} hint={unrecordedHint(handoff.unrecordedProse)} />
                    </div>
                    <div data-handoff-unrecorded-full="" className="break-words text-[14px] leading-[1.85] text-[#3f3934]" style={{ whiteSpace: "pre-wrap" }}>
                      <Paragraphs text={handoff.unrecordedProse} />
                    </div>
                    <UnrecordedButtons blocked={recordBlocked} recording={recording} onRecord={onRecord} onCopy={onCopy} />
                  </div>
                </section>
              )}
              {handoff.unrecordedProse === null && handoff.lastError !== null && (
                <p data-handoff-last-error="" className="text-[12px] leading-5 text-[#9a5a00]">
                  上一次没写成：{handoff.lastError.message}
                </p>
              )}
              {GROUPS.map((group) => {
                const cells = group.keys.map(cell).filter((one) => one !== null);
                if (cells.length === 0) return null;
                return (
                  <section key={group.id} data-handoff-group={group.id} aria-label={group.label}>
                    <GroupTitle>{group.label}</GroupTitle>
                    <dl className={`mt-3 ${group.pair === true ? "grid gap-x-6 gap-y-4 min-[560px]:grid-cols-2" : "space-y-4"}`}>{cells}</dl>
                  </section>
                );
              })}
            </div>
          </div>

          {(conflict || notes.length > 0) && (
            <div className="shrink-0 space-y-1 px-6 pt-2">
              {editing !== null && conflict && (
                <p role="status" data-handoff-conflict="" className="rounded-md bg-[#fdf1e6] px-2 py-1 text-[12px] leading-5 text-[#9a5a00]">
                  {handoffConflictLine(editing.base, handoff.version)}
                </p>
              )}
              {notes.map((one) => (
                <p key={one} role="status" data-handoff-note="" className="text-[12px] leading-5 text-[#9a5a00]">
                  {one}
                </p>
              ))}
            </div>
          )}
          <footer className="shrink-0 border-t border-[#e1d8ce] px-6 py-3">
            <div data-handoff-dialog-actions="" className="flex flex-wrap items-center gap-2">
              {footer}
            </div>
            {pending && editing === null && !confirmClose && approveBlocked !== null && (
              <p data-handoff-approve-blocked="" className="mt-1 text-[11px] leading-4 text-[#a0958a]">
                {approveBlocked}
              </p>
            )}
          </footer>
        </ParagraphLinkContext.Provider>
      </div>
    </div>,
    document.body,
  );
}

function GroupTitle({ children }: { children: ReactNode }) {
  return (
    <h3 data-handoff-group-title="" className="border-b border-[#ece3d6] pb-1 leading-5 text-[#8d8277]" style={GROUP_STYLE}>
      {children}
    </h3>
  );
}

/** 原位的框：视点、字数一行的 `input`（同原来），别的跟着字长高（`GrowingField`）。409 之后现在那一版和框里不一样，框下面写一行。 */
function EditBox({
  keyName,
  label,
  value,
  current,
  onChange,
}: {
  keyName: keyof Draft;
  label: string;
  value: string;
  current: string | null;
  onChange: (event: { target: { value: string } }) => void;
}) {
  return (
    <>
      {keyName === "viewpoint" || keyName === "length" ? (
        <input
          aria-label={label}
          inputMode={keyName === "length" ? "numeric" : undefined}
          // 字数是短格：框也短，不铺满一行。
          className={`${FIELD} ${textClassOf(keyName)} ${keyName === "length" ? "max-w-[10em]" : ""}`}
          value={value}
          onChange={onChange}
        />
      ) : (
        <GrowingField label={label} value={value} textClass={textClassOf(keyName)} onChange={onChange} />
      )}
      {current !== null && current !== value && (
        <p data-handoff-current="" className="mt-0.5 text-[12px] leading-5 text-[#9a5a00]">
          现在那一版：{current === "" ? "（空着）" : current}
        </p>
      )}
    </>
  );
}
