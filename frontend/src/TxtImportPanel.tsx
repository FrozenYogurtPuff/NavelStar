import { useEffect, useRef, useState } from "react";
import { extractManuscript, importManuscript, previewManuscript } from "./api/writes";
import type {
  Fetched,
  LineVerdict,
  ManuscriptDraft,
  ManuscriptPreview,
  RejectedLine,
} from "./api/writes";
import { LAYER } from "./layers";
import { LiveLockedStep } from "./session";
import { Glyph, Rule } from "./ui";
import {
  chapterGloss,
  decodeManuscript,
  demoteLabel,
  DEMOTE_TO_PROSE,
  hasMissedLines,
  ignoredPromotions,
  importActionLabel,
  isWordFile,
  MANUSCRIPT_ACCEPT,
  previewRows,
  previewTally,
  promoteLabel,
  skippedVolumesSentence,
  PROMOTE_CHAPTER,
  PROMOTE_VOLUME,
  TXT_CHOOSE_EXPLANATION,
  TXT_CHOOSE_LABEL,
  TXT_IMPORT_ACTION,
  TXT_IMPORT_SAFETY_NET,
  TXT_OVERRIDE_IGNORED,
  TXT_REJECTED_EXPLANATION,
  TXT_REJECTED_TITLE,
  TXT_TREE_TITLE,
  TXT_UNREADABLE_ENCODING,
  txtImportOutcomeMessage,
  txtPreviewFailureMessage,
  withVerdict,
  wordReadFailureMessage,
  WORD_READING,
  type TreeRow,
} from "./txtImport";

/**
 * 「导入 TXT」那个三段式的面板：**选文件 → 看预览改判定 → 确认导入**。
 *
 * **判断不在这里。** 字节怎么解成中文、总账那句怎么说、按钮叫什么、失败说哪一句，
 * 全在 `txtImport.ts`，那边一条 React 都不含（同 `PackagePanel` / `transfer.ts`
 * 的分法，同一个理由：界面点得动、判断验不动）。
 *
 * ## 这一层手里**没有**「上次预览的结果」
 *
 * 后端切分是纯函数、不存会话态。所以作者每改一次判定，这里做的事是把
 * **原文连同全部 `overrides` 整个重发一次**，再拿回包整份重画——不在前端缓存一份
 * 树然后局部打补丁。切分 5 ms，本机回环传几 MB 是白菜价，而打补丁那条路上「预览
 * 里看见的」和「导进去的」会在某一份真稿子上第一次分家，那时候作者已经把书导完了。
 *
 * 落点是那个 `draft`：**同一个对象**先交给 `previewManuscript()`，确认时原样交给
 * `importManuscript()`。两处各自拼一份 body 的写法，界面上看不出任何区别。
 *
 * ## 选完文件必过预览，一步都不能省
 *
 * 发预览的只有下面那个 effect，触发它的只有 `draft` 变了。「自动导入」在这个形状
 * 里根本没有落脚点：导入是作者按下确认那一下，`draft` 已经预览过了。
 *
 * ## Word 只多一步：先读成字
 *
 * 选的是 Word（`isWordFile`）就先把字节交给后端 `extractManuscript` 读成纯文本，拿回来的字连同原文件名放进同一个
 * `draft`——之后预览、改判定、导入和 TXT 一步不差，切分规矩也是同一套（作者 2026-09-29：「解析方案可以和txt保持类似」）。
 * TXT 那条路没动：还是前端自己解码、不经过后端读字。
 */

function readBytes(file: File): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(reader.result instanceof ArrayBuffer ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsArrayBuffer(file);
  });
}

function Missed({
  rows,
  overrides,
  ignored,
  onVerdict,
}: {
  rows: RejectedLine[];
  overrides: ManuscriptDraft["overrides"];
  ignored: number[];
  onVerdict: (line: number, verdict: LineVerdict | null) => void;
}) {
  return (
    <ul aria-label={TXT_REJECTED_TITLE} className="space-y-2">
      {rows.map((row) => {
        const verdict = overrides[String(row.line)];
        return (
          <li
            key={row.line}
            className="rounded-lg border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) px-3 py-2"
          >
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 text-[12px] tabular-nums text-(color:--c-a1968b)">
                第 {row.line} 行
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-(color:--c-3f3934)">
                {row.text}
              </span>
            </div>
            {/* **那句人话理由。** 作者要看懂我们为什么没认它，才知道该不该点下面
                那两颗按钮——没有这一行，「提为章」就成了一颗凭感觉按的按钮。 */}
            <p className="mt-1 text-[12px] leading-5 text-(color:--c-8d8277)">{row.reason}</p>
            {ignored.includes(row.line) && (
              <p className="mt-1 rounded bg-(color:--c-fdf1e6) px-2 py-1 text-[12px] leading-5 text-(color:--c-9a5a00)">
                {TXT_OVERRIDE_IGNORED}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                aria-label={promoteLabel(row, "chapter")}
                aria-pressed={verdict === "chapter"}
                onClick={() =>
                  onVerdict(row.line, verdict === "chapter" ? null : "chapter")
                }
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) aria-pressed:border-(color:--c-172c2a) aria-pressed:bg-(color:--c-172c2a) aria-pressed:text-(color:--c-f6e7b0)"
              >
                {PROMOTE_CHAPTER}
              </button>
              <button
                type="button"
                aria-label={promoteLabel(row, "volume")}
                aria-pressed={verdict === "volume"}
                onClick={() =>
                  onVerdict(row.line, verdict === "volume" ? null : "volume")
                }
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) aria-pressed:border-(color:--c-172c2a) aria-pressed:bg-(color:--c-172c2a) aria-pressed:text-(color:--c-f6e7b0)"
              >
                {PROMOTE_VOLUME}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Tree({
  rows,
  onDemote,
}: {
  rows: TreeRow[];
  onDemote: (line: number) => void;
}) {
  return (
    <ul aria-label={TXT_TREE_TITLE} className="space-y-1">
      {rows.map((row, index) => (
        <li
          key={`${row.level}:${row.line ?? index}`}
          data-level={row.level}
          className={`flex items-baseline gap-2 rounded-lg px-2 py-1.5 ${
            row.level === "volume" ? "bg-(color:--c-f0ece6)" : "pl-5"
          }`}
        >
          <span className="min-w-0 flex-1">
            <span
              className={
                row.level === "volume"
                  ? "font-serif text-[14px] font-semibold text-(color:--c-273331)"
                  : "text-[13px] text-(color:--c-3f3934)"
              }
            >
              {row.title}
            </span>
            {row.level === "chapter" && (
              <span className="ml-2 text-[12px] text-(color:--c-a1968b)">
                {chapterGloss(row)}
              </span>
            )}
          </span>
          {/* 没有行号的那一章降不了：`overrides` 的键就是行号。见 `TreeRow`。 */}
          {row.line !== undefined && (
            <button
              type="button"
              aria-label={demoteLabel(row.line, row.title)}
              onClick={() => onDemote(row.line as number)}
              className="shrink-0 rounded-lg px-2 py-0.5 text-[12px] text-(color:--c-8d8277) transition hover:bg-white hover:text-(color:--c-5c554e)"
            >
              {DEMOTE_TO_PROSE}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Preview({
  preview,
  overrides,
  onVerdict,
  bookHasVolumes,
}: {
  preview: ManuscriptPreview;
  overrides: ManuscriptDraft["overrides"];
  onVerdict: (line: number, verdict: LineVerdict | null) => void;
  bookHasVolumes: boolean;
}) {
  const missed = hasMissedLines(preview);
  const ignored = ignoredPromotions(preview, overrides);
  const skipped = skippedVolumesSentence(preview, bookHasVolumes);
  return (
    <>
      {/* 总账。K 不为 0 时换一种底色——这是作者能发现「漏切了」的唯一一处。 */}
      <p
        role="status"
        className={`rounded-lg px-3 py-2 text-[13px] leading-6 ${
          missed ? "bg-(color:--c-fdf1e6) text-(color:--c-9a5a00)" : "bg-(color:--c-f0ece6) text-(color:--c-5c554e)"
        }`}
      >
        {previewTally(preview)}
      </p>
      {/* 这一次稿子里的卷不建（EXP-BATCH3 单 8 · T2）：摆在那棵树上面——树上没有卷那几行，作者先读到为什么。不是 `status`：上面那句总账才是。 */}
      {skipped !== null && (
        <p
          data-skipped-volumes=""
          className="mt-2 rounded-lg border border-(color:--c-e1d8ce) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)"
        >
          {skipped}
        </p>
      )}
      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div>
          <div className="mb-2 text-[12px] font-semibold tracking-wide text-(color:--c-8d8277)">
            {TXT_TREE_TITLE}
          </div>
          <Tree
            rows={previewRows(preview)}
            onDemote={(line) => onVerdict(line, "prose")}
          />
        </div>
        <div>
          <div className="mb-2 text-[12px] font-semibold tracking-wide text-(color:--c-8d8277)">
            {TXT_REJECTED_TITLE}
          </div>
          {preview.rejected.length === 0 ? (
            <p className="text-[12px] leading-5 text-(color:--c-a1968b)">
              没有拿不准的行。
            </p>
          ) : (
            <>
              <p className="mb-2 text-[12px] leading-5 text-(color:--c-8d8277)">
                {TXT_REJECTED_EXPLANATION}
              </p>
              <Missed
                rows={preview.rejected}
                overrides={overrides}
                ignored={ignored}
                onVerdict={onVerdict}
              />
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function TxtImportPanel({
  existingChapters,
  existingVolumes,
  onClose,
  onImported,
  liveLocked = false,
}: {
  /** 作品里现在有多少章。只用来把「这是追加」说清楚。 */
  existingChapters: number;
  /**
   * 作品里现在有几卷。只用来挑稿子里的卷这一次不建时说哪一句（`skippedVolumesSentence`：一卷都没有 / 有卷）；建不建是后端定的，
   * 前端不拿它判。
   */
  existingVolumes: number;
  onClose: () => void;
  /**
   * 导入成功之后。**调用点必须把整个应用的状态换掉**——磁盘上已经多了几卷几章，
   * 屏幕和写入链手里却还是导入前那份，理由与作品包导入那条路一字不差，见
   * `VariantA` 里 `afterWorkReplaced` 那段注释。
   *
   * `message` 是已经组装好的那句回执（含「可以再撤销回去」）。
   */
  onImported: (message: string) => void;
  /**
   * live mode 正画着 diff（`session.liveLocked`）。这个框整个就是追加：选文件、看预览、改判定照常，**最后那一颗「导入」按不下去**，
   * 旁边说为什么（`liveLockedStep`）——追加进来的卷章会挪动 live 手上那一条的落点（L8 那条理由）。框开着时 live 可能变，每次渲染
   * 跟着它走，按下那一刻再问一次（`runImport`）。
   */
  liveLocked?: boolean;
}) {
  const [draft, setDraft] = useState<ManuscriptDraft | null>(null);
  const [found, setFound] = useState<Fetched<ManuscriptPreview> | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  /** 解不出编码、Word 读不出来、或者导入失败。预览自己的失败走 `found`。 */
  const [notice, setNotice] = useState<string | null>(null);
  /** 后端正在把 Word 读成字。 */
  const [reading, setReading] = useState(false);
  /**
   * 作者选的是第几份。Word 要等后端读完才有 `draft`，这几秒里作者可能又换了一份——晚回来的那一份不许盖掉后选的，
   * 同上面那个 `live`。
   */
  const picked = useRef(0);

  /**
   * **发预览的只有这一处。** 触发它的只有 `draft` 变了——第一次选完文件，以及此后
   * 每一次改判定。`live` 是老规矩：作者连点两下时，先回来的那一份不许盖掉后发的。
   */
  useEffect(() => {
    if (draft === null) return;
    let live = true;
    setBusy(true);
    void previewManuscript(draft).then((result) => {
      if (!live) return;
      setFound(result);
      setBusy(false);
    });
    return () => {
      live = false;
    };
  }, [draft]);

  const chooseWord = async (filename: string, bytes: ArrayBuffer, pick: number) => {
    // 读的这几秒里，屏幕上不能留着上一份稿子冒充这一份。
    setNotice(null);
    setDraft(null);
    setFound(null);
    setReading(true);
    const extracted = await extractManuscript(bytes, filename);
    if (pick !== picked.current) return;
    setReading(false);
    if (!extracted.ok) {
      setNotice(wordReadFailureMessage(extracted.failure));
      return;
    }
    // 从这里起就是 TXT 那一条：同一个 `draft`，文件名是作者选的那一个（理由见 `choose` 里那段）。
    setDraft({ text: extracted.value.text, filename, overrides: {} });
  };

  const choose = async (file: File | null) => {
    if (file === null) return;
    const pick = ++picked.current;
    const bytes = await readBytes(file);
    if (bytes !== null && isWordFile(file.name, bytes)) {
      await chooseWord(file.name, bytes, pick);
      return;
    }
    // 从这一行往下是 TXT 那一条，和加 Word 之前一样；只多这一句：前一份 Word 还在读的话，那句「正在读取」该收了。
    setReading(false);
    const text = bytes === null ? null : decodeManuscript(bytes);
    if (text === null) {
      // 认不出来就到此为止：不发请求，也不把上一份稿子留在屏幕上冒充这一份。
      setNotice(TXT_UNREADABLE_ENCODING);
      setDraft(null);
      setFound(null);
      return;
    }
    setNotice(null);
    setFound(null);
    /*
      **文件名和正文一起进 `draft`。** 它不是给屏幕看的装饰：整份稿子一个标题都没认
      出来时，后端拿它去掉后缀当那一章的名字（`txt_import.py` 的 `if not accepted:`），
      漏送这一格，作者导进去的是一章「未命名」。放在 `draft` 里而不是另起一个状态，
      是为了让「预览发的」「导入发的」「屏幕上显示的」是**同一个字符串**——下面那行
      灰字读的就是这一格。
    */
    setDraft({ text, filename: file.name, overrides: {} });
  };

  const verdict = (line: number, next: LineVerdict | null) => {
    if (draft === null) return;
    // 原文和文件名一个字不动，只换 overrides，然后整份重发。
    setDraft({ ...draft, overrides: withVerdict(draft.overrides, line, next) });
  };

  const runImport = async () => {
    if (draft === null || importing || liveLocked) return;
    setImporting(true);
    // **同一个对象**，不是照着它重拼的一份。见文件头那段。
    const result = await importManuscript(draft);
    const message = txtImportOutcomeMessage(result);
    setImporting(false);
    if (!result.ok) {
      setNotice(message);
      return;
    }
    onImported(message);
  };

  const preview = found !== null && found.ok ? found.value : null;

  return (
    <div
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TXT_IMPORT_ACTION}
        className="relative flex max-h-full w-[720px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">
            {TXT_IMPORT_ACTION}
          </div>
          <button
            type="button"
            aria-label={`关闭${TXT_IMPORT_ACTION}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="shrink-0 px-6 py-5">
          <p className="text-[13px] leading-6 text-(color:--c-6b6058)">
            {TXT_CHOOSE_EXPLANATION}
          </p>
          <input
            type="file"
            accept={MANUSCRIPT_ACCEPT}
            aria-label={TXT_CHOOSE_LABEL}
            onChange={(event) => void choose(event.target.files?.[0] ?? null)}
            className="mt-3 block w-full text-[13px] text-(color:--c-5c554e) file:mr-3 file:rounded-lg file:border file:border-(color:--c-d8cfc4) file:bg-white file:px-3 file:py-1.5 file:text-[13px] file:text-(color:--c-5c554e)"
          />
          {/* 读的是 `draft.filename`——**送出去的就是这一个**，不是它的副本。 */}
          {draft !== null && (
            <div className="mt-2 truncate text-[12px] text-(color:--c-a1968b)">{draft.filename}</div>
          )}
          {reading && (
            <p role="status" className="mt-2 text-[13px] text-(color:--c-8d8277)">
              {WORD_READING}
            </p>
          )}
        </div>

        {draft !== null && (
          <>
            <Rule />
            <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
              {busy && found === null && (
                <p className="text-[13px] text-(color:--c-8d8277)">正在切分…</p>
              )}
              {found !== null && !found.ok && (
                <p role="status" className="text-[13px] leading-6 text-(color:--c-a66060)">
                  {txtPreviewFailureMessage(found.failure)}
                </p>
              )}
              {preview !== null && (
                <Preview
                  preview={preview}
                  overrides={draft.overrides}
                  onVerdict={verdict}
                  bookHasVolumes={existingVolumes > 0}
                />
              )}
            </div>
            <Rule />
            <div className="shrink-0 px-6 py-5">
              <p className="text-[12px] leading-5 text-(color:--c-8d8277)">
                {TXT_IMPORT_SAFETY_NET}
              </p>
              <div className="mt-3 flex items-center justify-end gap-2">
                {liveLocked && (
                  <span data-live-locked-reason="" className="mr-auto min-w-0 text-[12px] leading-5 text-(color:--c-a1968b)">
                    <LiveLockedStep what="导入" />
                  </span>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={preview === null || busy || importing || liveLocked}
                  onClick={() => void runImport()}
                  className="shrink-0 rounded-lg bg-(color:--c-7c2d12) px-4 py-2 text-[13px] text-(color:--c-fdf1e6) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
                >
                  {importing
                    ? "正在导入…"
                    : preview === null
                      ? "正在切分…"
                      : importActionLabel(preview, existingChapters)}
                </button>
              </div>
            </div>
          </>
        )}

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-5 shrink-0 rounded-lg bg-(color:--c-f0ece6) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)"
          >
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
