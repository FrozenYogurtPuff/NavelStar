import { createContext, useContext, useState, type ReactNode } from "react";
import type { OutlineHistory } from "./outlineHistory";
import { useBlockedWrites, type BlockedWrite } from "./protoGate";

/**
 * 大纲原型开没开（作者 10-06：「先做一个能点的原型给作者看」）。只认起 vite 时给的 `VITE_OUTLINE_PROTO=1`——作者正在用的 5174
 * 不带它，那边一个字节都不变；原型那台（5180）带着它起，故事计划页「故事线」那一格换成大纲、请求层挂上写入闸（`protoGate.ts`）。
 *
 * 是函数不是常量：测试里 `vi.stubEnv` 要能在渲染之前拨它。
 */
export function isOutlineProto(): boolean {
  return import.meta.env.VITE_OUTLINE_PROTO === "1";
}

type DraftSlot = {
  history: OutlineHistory | null;
  setHistory: (next: OutlineHistory | null) => void;
};

const DraftContext = createContext<DraftSlot | null>(null);

/**
 * 原型里那一份改过的树放在这里，**挂在整页外面**（`App.tsx` 的 `Shell`）：换到创作页再回来，故事计划页卸了又挂，试改的东西还在；
 * 刷新才没。`null` 是「还没改过」——大纲照书里那一份画（`OutlineWorkbench`）。
 */
export function OutlineDraftProvider({ children }: { children: ReactNode }) {
  const [history, setHistory] = useState<OutlineHistory | null>(null);
  return <DraftContext.Provider value={{ history, setHistory }}>{children}</DraftContext.Provider>;
}

/** 外面挂了 `OutlineDraftProvider` 就用那一份，没挂（单测直接渲染大纲）就用组件自己的一份。 */
export function useDraftSlot(): DraftSlot {
  const shared = useContext(DraftContext);
  const [history, setHistory] = useState<OutlineHistory | null>(null);
  return shared ?? { history, setHistory };
}

/**
 * 拦下的那一笔是什么。作者点开清单看见一串 POST 会以为原型想写书；认得出来的几种说一句人话。
 *
 * 协作栏一挂上就 POST `/agent/chat` 探一次模型（`probeModel`，不落盘），每进一次页面都会被拦一次——这是闸在干活，不是大纲在写。
 */
export function explainBlocked(entry: BlockedWrite): string | null {
  if (entry.url.startsWith("/api/agent/chat")) return "协作栏探模型 / 发消息（原型里协作栏用不了）";
  if (entry.url.startsWith("/api/agent/")) return "协作栏";
  return null;
}

/**
 * 页面顶上那一条：「原型：改动不会保存」，醒目、一直在。闸拦下过请求就在这一条上数出来（拦下的没有发出去），点开看是哪几个。
 */
export function PrototypeBanner() {
  const blocked = useBlockedWrites();
  const slot = useContext(DraftContext);
  const [open, setOpen] = useState(false);
  const dirty = slot?.history != null && slot.history.past.length > 0;
  return (
    <div role="region" aria-label="原型提示" className="relative z-[60] shrink-0 bg-[#172c2a] text-[#f6e7b0]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2 text-[13px]">
        <span className="rounded-full bg-[#f6e7b0] px-2.5 py-0.5 text-[12px] font-semibold tracking-[0.12em] text-[#172c2a]">原型</span>
        <strong className="font-semibold">改动不会保存</strong>
        <span className="text-[#f6e7b0]/70">读的是书里的故事线；这里改的只在这一页里，刷新就回到书里的样子。</span>
        <span className="ml-auto flex items-center gap-3">
          {blocked.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className="rounded-full bg-[#7a2e24] px-3 py-1 text-[12px] font-medium text-[#ffe9e2] ring-1 ring-[#ffb4a2]/40 transition hover:bg-[#8c372b]"
            >
              拦下了 {blocked.length} 个写请求（没有发出去）
            </button>
          )}
          {slot !== null && (
            <button
              type="button"
              disabled={!dirty}
              onClick={() => slot.setHistory(null)}
              className="rounded-full px-3 py-1 text-[12px] ring-1 ring-[#f6e7b0]/35 transition hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
            >
              放弃改动，回到书里的样子
            </button>
          )}
        </span>
      </div>
      {open && blocked.length > 0 && (
        <ol role="alert" className="max-h-40 overflow-y-auto border-t border-white/10 px-5 py-2 font-mono text-[12px] leading-5 text-[#ffd9cf]">
          {blocked.map((entry, index) => (
            <li key={`${entry.at}-${index}`}>
              {new Date(entry.at).toLocaleTimeString()} · {entry.method} {entry.url}
              {explainBlocked(entry) !== null && <span className="ml-2 font-sans text-[#f6e7b0]/60">— {explainBlocked(entry)}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
