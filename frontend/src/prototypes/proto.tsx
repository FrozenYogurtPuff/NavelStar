import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

/**
 * 哪一个侧边栏原型正在显示。
 *
 * 「现状」不是第四个原型，是没开原型时的样子 —— 作者要横向比的是三个新形态
 * 和它现在每天在用的那个，所以它必须留在原地，一行不改。默认值也因此是它：
 * 组件测试渲染 `VariantA` 时不会套 provider，读到的就是这个默认值，于是整套
 * 既有断言仍然测的是现状那条路径。
 */
export type Proto = "none" | "a" | "b" | "c";

export const PROTOS: { id: Proto; label: string; blurb: string }[] = [
  { id: "none", label: "现状", blurb: "改动前的样子，用来对照" },
  { id: "a", label: "一 · 折叠段落", blurb: "每段各有标题，可分别收起" },
  { id: "b", label: "二 · 连续脉络", blurb: "不收不折，上游到下游一路读下来" },
  { id: "c", label: "三 · 轨道抽屉", blurb: "右缘一条轨道，选中的那段才展开" },
];

const STORAGE_KEY = "navelstar:sidebar-proto";

function isProto(value: string | null): value is Proto {
  return value === "none" || value === "a" || value === "b" || value === "c";
}

/**
 * URL 优先于 localStorage：作者要把某一个原型的链接发给别人看时，链接里写的
 * 那个必须赢，否则对方上一次选的会把它顶掉。
 */
function readInitial(): Proto {
  if (typeof window === "undefined") return "none";
  const fromUrl = new URLSearchParams(window.location.search).get("proto");
  if (isProto(fromUrl)) return fromUrl;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (isProto(stored)) return stored;
  } catch {
    // 隐私模式下 localStorage 会抛。记不住选择是小事，白屏是大事。
  }
  return "none";
}

const ProtoContext = createContext<{
  proto: Proto;
  setProto: (next: Proto) => void;
}>({ proto: "none", setProto: () => {} });

export function ProtoProvider({ children }: { children: ReactNode }) {
  const [proto, setProtoState] = useState<Proto>(readInitial);

  const setProto = useCallback((next: Proto) => {
    setProtoState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 同上。
    }
    const url = new URL(window.location.href);
    if (next === "none") url.searchParams.delete("proto");
    else url.searchParams.set("proto", next);
    window.history.replaceState(null, "", url);
  }, []);

  // 前进/后退按钮改了 ?proto= 时跟上。原型是拿来来回对照的，浏览器的返回键
  // 是最顺手的那个来回。
  useEffect(() => {
    const onPop = () => setProtoState(readInitial());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return (
    <ProtoContext.Provider value={{ proto, setProto }}>
      {children}
    </ProtoContext.Provider>
  );
}

export function useProto(): Proto {
  return useContext(ProtoContext).proto;
}

/** 左下角那个切换器。只有它需要写权限，所以只有它读整个 context。 */
export function ProtoSwitch() {
  const { proto, setProto } = useContext(ProtoContext);
  const [open, setOpen] = useState(false);
  const current = PROTOS.find((item) => item.id === proto) ?? PROTOS[0];

  return (
    <div className="fixed bottom-4 left-4 z-[60] text-[13px]">
      {open && (
        <div className="mb-2 w-[248px] overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-1.5 shadow-[0_18px_55px_rgba(70,56,41,0.22)]">
          {PROTOS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setProto(item.id);
                setOpen(false);
              }}
              className={`block w-full rounded-xl px-3 py-2 text-left transition ${
                item.id === proto
                  ? "bg-[#172c2a] text-[#f6e7b0]"
                  : "text-[#4d4742] hover:bg-[#f5f1eb]"
              }`}
            >
              <span className="block font-medium">{item.label}</span>
              <span
                className={`mt-0.5 block text-[12px] leading-4 ${
                  item.id === proto ? "text-[#c8bd93]" : "text-[#a1968b]"
                }`}
              >
                {item.blurb}
              </span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        aria-label="切换侧边栏原型"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-2 rounded-full border border-[#d8cfc4] bg-[#fffdf9]/95 px-3.5 py-2 text-[#4d4742] shadow-lg backdrop-blur transition hover:border-[#c69745]"
      >
        <span className="h-2 w-2 rounded-full bg-[#b87819]" />
        侧边栏原型：<span className="font-medium">{current.label}</span>
      </button>
    </div>
  );
}
