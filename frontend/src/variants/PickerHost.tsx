import { createContext, useContext, useState, type ReactNode } from "react";
import {
  chapterPickerRows,
  pointFromRowId,
  rowIdFromPoint,
  timePickerRows,
} from "../pickers";
import { timeTitle } from "../model";
import { useSession } from "../session";
import type { NarrativePoint } from "../types";
import { TreePicker } from "./TreePicker";

/**
 * The pickers are opened from three different surfaces, so the request travels
 * through context rather than being threaded down as props.
 */
export type PickerRequest =
  | {
      kind: "chapter";
      title: string;
      current: NarrativePoint | null;
      onPick: (point: NarrativePoint) => void;
    }
  | {
      kind: "time";
      title: string;
      current: string | null;
      onPick: (timePointId: string | null) => void;
    };

const PickerContext = createContext<(request: PickerRequest) => void>(() => {});

export function usePicker() {
  return useContext(PickerContext);
}

export function PickerHost({ children }: { children: ReactNode }) {
  const session = useSession();
  const currentWork = session.planWork;
  const [request, setRequest] = useState<PickerRequest | null>(null);

  const close = () => setRequest(null);

  return (
    <PickerContext.Provider value={setRequest}>
      {children}

      {request?.kind === "chapter" && (
        <TreePicker
          title={request.title}
          placeholder="搜索章节或节拍…"
          rows={chapterPickerRows(currentWork)}
          selectedId={request.current ? rowIdFromPoint(request.current) : null}
          onPick={(id) => {
            request.onPick(pointFromRowId(id));
            close();
          }}
          onClose={close}
        />
      )}

      {request?.kind === "time" && (
        <TreePicker
          title={request.title}
          placeholder="搜索时间点…"
          rows={timePickerRows(currentWork)}
          selectedId={request.current}
          onPick={(id) => {
            request.onPick(id);
            close();
          }}
          onClose={close}
          leading={
            // 初始 is a synthetic value rather than a node in the tree, so it
            // gets its own fixed row above the list.
            <button
              type="button"
              aria-label="选择 初始"
              onClick={() => {
                request.onPick(null);
                close();
              }}
              className={`flex w-full items-center gap-2 border-b border-[#eee5da] px-5 py-2.5 text-left transition ${
                request.current === null ? "bg-[#fff4dc]" : "hover:bg-[#f5f1eb]"
              }`}
            >
              <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[#a79b8d]" />
              <span className="text-[12px] font-medium text-[#4f4842]">初始</span>
              <span className="text-[10px] text-[#a0958a]">
                不绑定时间点，早于全部时刻
              </span>
            </button>
          }
          footer={
            <button
              type="button"
              onClick={() => {
                const created = session.insertTimeNodeAfter(request.current);
                request.onPick(created);
                close();
              }}
              className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-[11px] text-[#756b62] hover:bg-[#f5f1eb]"
            >
              ＋ 在「{timeTitle(currentWork, request.current)}」之后新建时间点
            </button>
          }
        />
      )}
    </PickerContext.Provider>
  );
}
