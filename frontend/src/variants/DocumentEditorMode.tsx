import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefCallback,
  type RefObject,
} from "react";

import { PlainTextManuscript } from "../PlainTextManuscript";

export function FullscreenIcon({ mode }: { mode: "expand" | "shrink" }) {
  return (
    <svg
      aria-hidden="true"
      data-testid={`fullscreen-${mode}-icon`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      {mode === "expand" ? (
        <>
          {/* 只留右上与左下两支向外箭头；四角框会读成「进入全屏」。 */}
          <path d="M9.5 2.5h4v4M13.5 2.5 9 7" />
          <path d="M6.5 13.5h-4v-4M2.5 13.5 7 9" />
        </>
      ) : (
        <>
          <path d="M13.5 2.5 9 7M9 3v4h4" />
          <path d="M2.5 13.5 7 9M3 9h4v4" />
        </>
      )}
    </svg>
  );
}

export type DocumentEditorController = {
  documentId: string | null;
  listScrollRef: RefObject<HTMLDivElement | null>;
  holdExpandButton: (id: string) => RefCallback<HTMLButtonElement>;
  openDocument: (id: string) => void;
  markDocumentChanged: () => void;
  flushDocumentWrites: () => void;
  closeDocument: () => void;
};

/**
 * 清单与独立文档态之间只有这一套往返控制。
 *
 * 章纲与资料正文都会暂时用文档替换整片工作区；Escape、换 pane、目标被删和组件卸载
 * 都必须先排空各自的写入队列。把这些控制留在两个页面里各写一遍，最容易漏掉的恰好
 * 是作者没有按「收起」、而是从别处离开的那些路，所以它们和滚动/回焦一起收在这里。
 */
export function useDocumentEditorMode({
  documentId,
  onDocumentIdChange,
  documentExists,
  active,
  flushWrites,
}: {
  documentId: string | null;
  onDocumentIdChange: (id: string | null) => void;
  documentExists: boolean;
  active: boolean;
  flushWrites: () => void;
}): DocumentEditorController {
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef(0);
  const returnFocusIdRef = useRef<string | null>(null);
  const hadDocumentOpenRef = useRef(false);
  const expandButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const documentIdRef = useRef(documentId);
  const flushWritesRef = useRef(flushWrites);
  const documentNeedsFlushRef = useRef(false);

  documentIdRef.current = documentId;
  flushWritesRef.current = flushWrites;

  const holdExpandButton = useCallback(
    (id: string): RefCallback<HTMLButtonElement> =>
      (button) => {
        if (button === null) expandButtonsRef.current.delete(id);
        else expandButtonsRef.current.set(id, button);
      },
    [],
  );

  const openDocument = useCallback(
    (id: string) => {
      listScrollTopRef.current = listScrollRef.current?.scrollTop ?? 0;
      returnFocusIdRef.current = id;
      // 即使正文没改，进入前那个 compact 字段也可能还有一笔等在同一条队列里。
      documentNeedsFlushRef.current = true;
      onDocumentIdChange(id);
    },
    [onDocumentIdChange],
  );

  const markDocumentChanged = useCallback(() => {
    documentNeedsFlushRef.current = true;
  }, []);

  const flushDocumentWrites = useCallback(() => {
    if (!documentNeedsFlushRef.current) return;
    documentNeedsFlushRef.current = false;
    flushWritesRef.current();
  }, []);

  const closeDocument = useCallback(() => {
    if (documentIdRef.current === null) return;
    // 指针点收起时，按钮拿到焦点会先触发 editor blur；这里只消费还没被 blur 消费的那一笔。
    flushDocumentWrites();
    onDocumentIdChange(null);
  }, [flushDocumentWrites, onDocumentIdChange]);

  useEffect(() => {
    if (documentId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeDocument();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeDocument, documentId]);

  /* `useLayoutEffect` 让换 pane 那一帧仍先排空再把文档面换走，避免先露出另一格再提交。 */
  useLayoutEffect(() => {
    if (documentId === null || (active && documentExists)) return;
    closeDocument();
  }, [active, closeDocument, documentExists, documentId]);

  useLayoutEffect(() => {
    if (documentId !== null) {
      hadDocumentOpenRef.current = true;
      return;
    }
    if (!hadDocumentOpenRef.current) return;
    hadDocumentOpenRef.current = false;
    if (listScrollRef.current !== null) {
      listScrollRef.current.scrollTop = listScrollTopRef.current;
    }
    const id = returnFocusIdRef.current;
    if (id !== null) {
      expandButtonsRef.current.get(id)?.focus({ preventScroll: true });
    }
  }, [documentId]);

  /*
   * 离开整个 surface 会直接卸载持有者，没有下一帧可供上面的 active 分支收尾。
   * 必须是 layout cleanup：passive cleanup 要等卸载提交之后，晚于“离开前排空”的边界，
   * 也可能和 SessionProvider 里写入队列自己的卸载清理次序打架。
   */
  useLayoutEffect(
    () => () => {
      if (documentIdRef.current !== null) flushDocumentWrites();
    },
    [flushDocumentWrites],
  );

  return {
    documentId,
    listScrollRef,
    holdExpandButton,
    openDocument,
    markDocumentChanged,
    flushDocumentWrites,
    closeDocument,
  };
}

export function DocumentEditorMode({
  regionLabel,
  eyebrow,
  title,
  countLabel,
  closeLabel,
  onClose,
  chapterKey,
  chapterTitle,
  text,
  editorLabel,
  placeholder,
  onTextChange,
  onBlur,
  readOnly = false,
}: {
  regionLabel: string;
  eyebrow: string;
  title: string;
  countLabel: string;
  closeLabel: string;
  onClose: () => void;
  chapterKey: string;
  chapterTitle: string;
  text: string;
  editorLabel: string;
  placeholder: string;
  onTextChange: (text: string) => void;
  onBlur: () => void;
  readOnly?: boolean;
}) {
  return (
    <section
      aria-label={regionLabel}
      data-document-editor-mode=""
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f8f1e5]"
    >
      <div className="flex shrink-0 items-center gap-5 border-b border-[#dfd2c2] bg-[#fbf6ec] px-8 py-4">
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium tracking-[0.08em] text-[#9a7c59]">
            {eyebrow}
          </div>
          <h1 className="mt-1 truncate font-serif text-[21px] font-semibold text-[#3f352d]">
            {title}
          </h1>
        </div>
        <span className="shrink-0 text-[12px] tabular-nums text-[#8f8174]">
          {countLabel}
        </span>
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[#75695e] transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b87819]"
        >
          <FullscreenIcon mode="shrink" />
        </button>
      </div>
      <PlainTextManuscript
        chapterKey={chapterKey}
        chapterTitle={chapterTitle}
        text={text}
        resetSelectionToken={0}
        ariaLabel={editorLabel}
        placeholder={placeholder}
        autoFocus
        readOnly={readOnly}
        onTextChange={onTextChange}
        onBlur={onBlur}
      />
    </section>
  );
}
