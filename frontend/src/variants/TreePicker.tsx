import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PickerRow } from "../pickers";
import { Glyph } from "../ui";

/**
 * One modal for both structure pickers. The two differ only in where the tree
 * comes from, which rows may be chosen, and what sits at the end of a row —
 * search, folding, ancestor retention and dismissal are shared.
 */
export function TreePicker({
  title,
  rows,
  selectedId,
  onPick,
  onClose,
  placeholder,
  leading,
  footer,
}: {
  title: string;
  rows: PickerRow[];
  selectedId: string | null;
  onPick: (id: string) => void;
  onClose: () => void;
  placeholder: string;
  leading?: ReactNode;
  footer?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const selectedRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    // Guarded because jsdom has no layout and therefore no scrollIntoView.
    selectedRef.current?.scrollIntoView?.({ block: "center" });
  }, []);

  const text = query.trim();

  const visible = useMemo(() => {
    if (text === "") {
      // Folding only applies when nothing is being searched for; otherwise a
      // hit could sit inside a collapsed branch and never be seen.
      const out: PickerRow[] = [];
      let hideDeeperThan: number | null = null;
      rows.forEach((row) => {
        if (hideDeeperThan !== null) {
          if (row.depth > hideDeeperThan) return;
          hideDeeperThan = null;
        }
        out.push(row);
        if (collapsed.has(row.id)) hideDeeperThan = row.depth;
      });
      return out;
    }

    const kept = new Set<string>();
    rows.forEach((row, index) => {
      if (!row.label.includes(text)) return;
      kept.add(row.id);
      // An ancestor is the nearest earlier row at each shallower depth. Keeping
      // them is what tells the author *where* a hit lives; without it the tree
      // falls apart into orphan rows.
      let wanted = row.depth - 1;
      for (let back = index - 1; back >= 0 && wanted >= 0; back -= 1) {
        if (rows[back].depth === wanted) {
          kept.add(rows[back].id);
          wanted -= 1;
        }
      }
    });
    return rows.filter((row) => kept.has(row.id));
  }, [rows, text, collapsed]);

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div
      className="absolute inset-0 z-50 grid place-items-start bg-[#172c2a]/35 pt-20 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={title}
        className="mx-auto flex max-h-[70vh] w-[520px] flex-col overflow-hidden rounded-2xl border border-white/40 bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-5 py-3">
          <div className="text-[12px] font-medium text-[#4c443c]">{title}</div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#f0ece6] px-2 py-1 text-[10px] text-[#9e9388] hover:text-[#5a5149]"
          >
            Esc
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-[#eee5da] px-5 py-2.5">
          <Glyph name="search" className="text-[#a0958a]" />
          <input
            autoFocus
            aria-label={`${title}搜索`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={placeholder}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[#3f3934] outline-none"
          />
        </div>

        {leading}

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {visible.length === 0 && (
            <p className="px-3 py-8 text-center text-[11px] leading-5 text-[#a0958a]">
              没有符合的条目。
            </p>
          )}

          {visible.map((row) => {
            const open = !collapsed.has(row.id);
            const selected = selectedId === row.id;
            if (!row.selectable) {
              return (
                <button
                  type="button"
                  key={row.id}
                  onClick={() => row.expandable && toggle(row.id)}
                  style={{ paddingLeft: row.depth * 16 + 8 }}
                  className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-3 text-left text-[11px] font-semibold text-[#8b8177] hover:bg-[#f5f1eb]"
                >
                  {row.expandable && (
                    <span className="shrink-0 text-[13px] leading-none text-[#a79b8d]">
                      {open ? "▾" : "▸"}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate">{row.label}</span>
                  <span className="shrink-0 text-[10px] font-normal text-[#b0a498]">
                    {row.hint}
                  </span>
                </button>
              );
            }
            return (
              <div key={row.id} className="flex items-center">
                {row.expandable ? (
                  <button
                    type="button"
                    aria-label={`展开 ${row.label}`}
                    onClick={() => toggle(row.id)}
                    style={{ marginLeft: row.depth * 16 + 8 }}
                    className="shrink-0 text-[13px] leading-none text-[#a79b8d] hover:text-[#3f3730]"
                  >
                    {open ? "▾" : "▸"}
                  </button>
                ) : (
                  <span style={{ marginLeft: row.depth * 16 + 8 }} />
                )}
                <button
                  ref={selected ? selectedRef : undefined}
                  type="button"
                  aria-label={`选择 ${row.label}`}
                  onClick={() => onPick(row.id)}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-1.5 pr-3 text-left transition ${
                    selected
                      ? "bg-[#fff4dc] ring-1 ring-[#e0c58a]"
                      : "hover:bg-[#f5f1eb]"
                  }`}
                >
                  <span
                    className={`min-w-0 flex-1 truncate text-[12px] ${
                      selected ? "font-medium text-[#8b5716]" : "text-[#4f4842]"
                    }`}
                  >
                    {row.label}
                  </span>
                  <span className="shrink-0 text-[10px] text-[#b0a498]">
                    {row.hint}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {footer && (
          <div className="shrink-0 border-t border-[#eee5da] px-3 py-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
