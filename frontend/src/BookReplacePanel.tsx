import { useState } from "react";
import { previewReplace, runReplace, undoReplace, type ReplaceAsk } from "./api/replace";
import { useAskBlocked } from "./agent/roundRunning";
import {
  CHOICE_NOTE,
  DEFAULT_REPLACE_PICK,
  LOCKED_SECTION,
  MATCH_CASE_LABEL,
  PREVIEW_LABEL,
  PREVIEW_LOADING,
  REPLACE_CATEGORIES,
  REPLACE_EMPTY_FIND,
  REPLACE_SCOPE_LABEL,
  REPLACE_STALE,
  REPLACE_WITH_LABEL,
  REPLACING,
  SKIPPED_SECTION,
  UNDO_REPLACE,
  UNDOING,
  checkedCount,
  choiceHitCount,
  choiceHitsNote,
  moreSnippets,
  initialChecked,
  pickedCategories,
  previewFailedMessage,
  refName,
  replaceSelection,
  rowField,
  rowTitle,
  skipReasonText,
  previewSections,
  previewSummary,
  replaceButtonLabel,
  replaceFailedMessage,
  replacedMessage,
  undoFailedMessage,
  undoneMessage,
  type ReplacePick,
  type ReplacePreview,
  type ReplaceRow,
  lastReplaceLine,
} from "./bookReplace";
import { blockedBefore, settleBeforeLeaving } from "./packages/library";
import { lastReplaceOf, rememberReplace, type LastReplace } from "./bookReplaceMemory";
import { useLiveLock, useSession } from "./session";

/**
 * 全书搜索那一处的「替换」（EXP-BATCH11 单 30；话和怎么选在 `bookReplace.ts`）：替换为、区分大小写、替换范围（缺省只勾正文）→ 预览（每一样一行、几处、前后几个字，
 * 能勾掉；锁着的单列缺省不勾；换完不合规矩的列出来不换）→ 替换所选 → 撤回替换。
 *
 * - 换之前先冲写入链（`settleBeforeLeaving`，同导出、整本还原、只拿回这一章），冲不掉就拦，话同那几处（`blockedBefore("替换")`）。
 * - 回 409（预览之后书变了）→ 重新预览、说一声，不拿旧预览硬换。
 * - 换完 / 撤回完整份重读（`reloadWork`）。
 * - 画着 AI 影子（`liveLocked`）、协作栏一轮还在回答、全自动在跑时，「替换所选」「撤回替换」按不下去，旁边说为什么（同只拿回这一章、整本还原）。
 */
export function BookReplace({ query }: { query: string }) {
  const session = useSession();
  const lock = useLiveLock();
  const askBlocked = useAskBlocked("替换");
  const [replaceWith, setReplaceWith] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [pick, setPick] = useState<ReplacePick>(DEFAULT_REPLACE_PICK);
  const [preview, setPreview] = useState<ReplacePreview | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<"preview" | "replace" | "undo" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * 上一次替换：撤回要的那个 id，和换的是哪个词（FINDWRITE 第 5 节）。撤回过就收掉。按书记在这一页里（`bookReplaceMemory.ts`）：~~记在面板自己身上~~，
   * 关掉搜索那一层面板整个卸掉，「撤回替换」跟着没了。
   */
  const book = session.bookWork.packageName;
  const [last, setLastState] = useState<LastReplace | null>(() => lastReplaceOf(book));
  const setLast = (next: LastReplace | null) => {
    rememberReplace(book, next);
    setLastState(next);
  };
  const undoId = last?.replaceId ?? null;

  const ask = (): ReplaceAsk => ({ find: query, replace: replaceWith, caseSensitive: matchCase, parts: pickedCategories(pick) });
  /** 写不动的原因（画着 AI 影子 / 一轮还在回答 / 全自动在跑）；能写是 `null`。 */
  const writeBlocked = session.writeLocked ? lock.step("替换") : askBlocked;

  const loadPreview = async (): Promise<ReplacePreview | null> => {
    setBusy("preview");
    const answered = await previewReplace(ask());
    setBusy(null);
    if (!answered.ok) {
      setPreview(null);
      setNotice(previewFailedMessage(answered.failure.detail));
      return null;
    }
    setPreview(answered.value);
    setChecked(initialChecked(answered.value));
    return answered.value;
  };

  const onPreview = async () => {
    setNotice(null);
    if (query.trim() === "") {
      setNotice(REPLACE_EMPTY_FIND);
      return;
    }
    await loadPreview();
  };

  const onReplace = async () => {
    if (preview === null || writeBlocked !== null) return;
    setBusy("replace");
    setNotice(null);
    // 先冲写入链：刚打的字要在换完的书里（单子第 3 条）。冲不掉就拦。
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setBusy(null);
      setNotice(blockedBefore("替换"));
      return;
    }
    const outcome = await runReplace(ask(), preview.revision, replaceSelection(preview, checked));
    if (!outcome.ok && outcome.stale) {
      setBusy(null);
      await loadPreview();
      setNotice(REPLACE_STALE);
      return;
    }
    if (!outcome.ok) {
      setBusy(null);
      setNotice(replaceFailedMessage(outcome.failure.detail));
      return;
    }
    await session.reloadWork();
    setBusy(null);
    setPreview(null);
    setLast({ replaceId: outcome.done.replaceId, find: query, replace: replaceWith });
    setNotice(replacedMessage(outcome.done.counts));
  };

  const onUndo = async () => {
    if (undoId === null || writeBlocked !== null) return;
    setBusy("undo");
    setNotice(null);
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setBusy(null);
      setNotice(blockedBefore("替换"));
      return;
    }
    const answered = await undoReplace(undoId);
    if (!answered.ok) {
      setBusy(null);
      setNotice(undoFailedMessage(answered.failure.detail));
      return;
    }
    await session.reloadWork();
    setBusy(null);
    setLast(null);
    setNotice(undoneMessage(answered.value.alreadyModified.map((ref) => refName(session.planWork, ref))));
  };

  const toggleRow = (key: string) =>
    setChecked((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const sections = preview === null ? null : previewSections(preview);
  const count = preview === null ? 0 : checkedCount(preview, checked);

  return (
    <div data-book-replace="" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2.5 border-b border-(color:--c-e1d8ce) px-5 py-3">
        <div className="flex items-center gap-3">
          <span aria-hidden className="w-12 shrink-0 text-[13px] text-(color:--c-8d8277)">{REPLACE_WITH_LABEL}</span>
          <input
            data-replace-input=""
            aria-label={REPLACE_WITH_LABEL}
            value={replaceWith}
            onChange={(event) => {
              setReplaceWith(event.target.value);
              setPreview(null);
            }}
            className="min-w-0 flex-1 rounded-lg border border-(color:--c-e1d8ce) bg-white px-3 py-1.5 text-[14px] text-(color:--c-3f3934) outline-none focus:border-(color:--c-b9a98f)"
          />
          <label className="flex shrink-0 items-center gap-1.5 text-[13px] text-(color:--c-5c554e)">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(event) => {
                setMatchCase(event.target.checked);
                setPreview(null);
              }}
            />
            {MATCH_CASE_LABEL}
          </label>
        </div>
        <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <legend className="mb-1 text-[12px] text-(color:--c-8d8277)">{REPLACE_SCOPE_LABEL}</legend>
          {REPLACE_CATEGORIES.map((category) => (
            <label key={category.key} className="flex items-center gap-1.5 text-[13px] text-(color:--c-3f3934)">
              <input
                type="checkbox"
                data-replace-category={category.key}
                checked={pick[category.key]}
                onChange={(event) => {
                  setPick((was) => ({ ...was, [category.key]: event.target.checked }));
                  setPreview(null);
                }}
              />
              {category.label}
            </label>
          ))}
        </fieldset>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-replace-preview=""
            disabled={busy !== null || pickedCategories(pick).length === 0}
            onClick={() => void onPreview()}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-default disabled:text-(color:--c-b5aca2)"
          >
            {busy === "preview" ? PREVIEW_LOADING : PREVIEW_LABEL}
          </button>
          {undoId !== null && (
            <button
              type="button"
              data-replace-undo=""
              disabled={busy !== null || writeBlocked !== null}
              onClick={() => void onUndo()}
              className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-8b5716) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-default disabled:text-(color:--c-b5aca2)"
            >
              {busy === "undo" ? UNDOING : UNDO_REPLACE}
            </button>
          )}
        </div>
        {notice !== null && (
          <p role="status" data-replace-notice="" className="text-[12px] leading-5 text-(color:--c-8b5716)">
            {notice}
          </p>
        )}
        {/* 关掉再开时（这一回还没说过话）说一句「撤回替换」撤的是哪一次（FINDWRITE 第 5 节）。 */}
        {notice === null && last !== null && (
          <p data-replace-last="" className="text-[12px] leading-5 text-(color:--c-8d8277)">
            {lastReplaceLine(last.find, last.replace)}
          </p>
        )}
      </div>
      {preview !== null && sections !== null && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2" data-replace-preview-list="">
            <p className="px-2 py-1 text-[12px] text-(color:--c-8d8277)">{previewSummary(preview)}</p>
            {sections.open.map((row) => (
              <PreviewRow key={row.key} row={row} field={rowField(session.planWork, row)} replaceWith={replaceWith} checked={checked.has(row.key)} onToggle={() => toggleRow(row.key)} />
            ))}
            {sections.locked.length > 0 && (
              <section data-replace-locked="" className="mt-3">
                <h3 className="px-2 py-1 text-[12px] font-medium text-(color:--c-8d8277)">{LOCKED_SECTION}</h3>
                {sections.locked.map((row) => (
                  <PreviewRow key={row.key} row={row} field={rowField(session.planWork, row)} replaceWith={replaceWith} checked={checked.has(row.key)} onToggle={() => toggleRow(row.key)} />
                ))}
              </section>
            )}
            {sections.skipped.length > 0 && (
              <section data-replace-skipped="" className="mt-3">
                <h3 className="px-2 py-1 text-[12px] font-medium text-(color:--c-8d8277)">{SKIPPED_SECTION}</h3>
                {sections.skipped.map((row) => (
                  <PreviewRow key={row.key} row={row} field={rowField(session.planWork, row)} replaceWith={replaceWith} checked={false} onToggle={null} />
                ))}
              </section>
            )}
            {choiceHitCount(preview) > 0 && (
              <p data-replace-choice-note="" className="mt-3 px-2 text-[12px] leading-5 text-(color:--c-8d8277)" title={CHOICE_NOTE}>
                {choiceHitsNote(choiceHitCount(preview))}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-3 border-t border-(color:--c-e1d8ce) px-5 py-3">
            {writeBlocked !== null && <p className="mr-auto text-[12px] leading-5 text-(color:--c-a1968b)">{writeBlocked}</p>}
            <button
              type="button"
              data-replace-run=""
              disabled={busy !== null || count === 0 || writeBlocked !== null}
              onClick={() => void onReplace()}
              className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
            >
              {busy === "replace" ? REPLACING : replaceButtonLabel(count)}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** 预览里的一行：勾不勾、名字 · 哪一格、几处；底下每一处前后几个字，命中的字划掉、后面接替换成的字。不换的那一行没有勾、底下写原因。 */
function PreviewRow({
  row,
  field,
  replaceWith,
  checked,
  onToggle,
}: {
  row: ReplaceRow;
  /** 哪一格（「正文」「别名」「说明 · 青绫抵司」，`rowField`）。 */
  field: string;
  replaceWith: string;
  checked: boolean;
  onToggle: (() => void) | null;
}) {
  const title = rowTitle(row);
  const skip = skipReasonText(row);
  return (
    <div data-replace-row={row.key} data-replace-row-locked={row.locked ? "" : undefined} className="rounded-lg px-2 py-1.5 hover:bg-(color:--c-f7f3ec)">
      <label className="flex items-baseline gap-2 text-[13px] text-(color:--c-3f3934)">
        {onToggle !== null ? <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`替换${title}的${field}`} /> : <span className="w-[13px]" />}
        <span className="min-w-0 flex-1 truncate">
          {title}
          <span className="ml-1.5 text-[12px] text-(color:--c-8d8277)">{field}</span>
        </span>
        <span className="shrink-0 text-[12px] text-(color:--c-8d8277)">{row.count} 处</span>
      </label>
      <ul className="ml-[21px] mt-0.5 space-y-0.5">
        {row.snippets.map((one, index) => (
          <li key={index} className="truncate text-[12px] leading-5 text-(color:--c-6f665d)">
            {one.before}
            <del className="bg-(color:--c-f6e3df) text-(color:--c-9a5b4f)">{one.match}</del>
            {skip === null && <ins className="bg-(color:--c-e3efe2) text-(color:--c-3f6b46) no-underline">{replaceWith}</ins>}
            {one.after}
          </li>
        ))}
        {/* 后端最多给前 5 处的前后几个字（合同 `snippets`）：多出来的说一句，不让作者以为只有这几处。 */}
        {row.count > row.snippets.length && <li className="text-[12px] leading-5 text-(color:--c-a1968b)">{moreSnippets(row.count - row.snippets.length)}</li>}
      </ul>
      {skip !== null && <p className="ml-[21px] text-[12px] leading-5 text-(color:--c-9a5b4f)">{skip}</p>}
    </div>
  );
}
