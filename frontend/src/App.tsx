import { useState } from "react";
import { SessionProvider, useSession } from "./session";
import { ProtoProvider, ProtoSwitch } from "./prototypes/proto";
import { VariantA } from "./variants/VariantA";

function SearchLayer() {
  const session = useSession();
  const [query, setQuery] = useState("");
  if (!session.searchOpen) return null;
  return (
    <div
      className="absolute inset-0 z-40 grid place-items-start bg-[#172c2a]/35 pt-24 backdrop-blur-[2px]"
      onClick={() => session.setSearchOpen(false)}
    >
      <div
        className="mx-auto w-[560px] overflow-hidden rounded-2xl border border-white/40 bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[#e1d8ce] px-5 py-4">
          <span className="text-xl text-[#a1968b]">⌕</span>
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜正文、计划、设定、资料"
            className="min-w-0 flex-1 bg-transparent text-[16px] text-[#3f3934] outline-none"
          />
          <span className="rounded-md bg-[#f0ece6] px-2 py-1 text-[12px] text-[#9e9388]">
            Esc
          </span>
        </div>
        {/* Showed three hard-coded hits regardless of the query, which reads as
            a broken search rather than an unbuilt one. */}
        <div className="px-6 py-8 text-center">
          <div className="text-[14px] font-medium text-[#6b6058]">
            全书搜索尚未接入
          </div>
          <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-5 text-[#a1968b]">
            接入后会一并检索正文、计划节点、设定与资料。眼下请从左侧结构树或故事计划进入。
          </p>
        </div>
      </div>
    </div>
  );
}

function Shell() {
  return (
    <div className="relative h-full overflow-hidden">
      <VariantA />
      <SearchLayer />
      <ProtoSwitch />
    </div>
  );
}

// ProtoProvider 只在这里挂。组件测试直接渲染 VariantA / 各 workbench，拿不到
// provider，useProto() 会落到默认的 "none"，于是既有断言测的仍是现状那条路径。
export function App() {
  return (
    <ProtoProvider>
      <SessionProvider>
        <Shell />
      </SessionProvider>
    </ProtoProvider>
  );
}
