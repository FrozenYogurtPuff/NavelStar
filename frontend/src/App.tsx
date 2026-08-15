import { useState } from "react";
import { SessionProvider, useSession } from "./session";
import { VariantA } from "./variants/VariantA";

function SearchLayer() {
  const session = useSession();
  const [query, setQuery] = useState("青绫");
  if (!session.searchOpen) return null;
  const hits = [
    { place: "第三章 青绫纸", text: "信是用旧年的青绫纸封的。" },
    { place: "设定 · 青绫纸", text: "北衙内库用纸，浆色难仿。" },
    { place: "资料 · 青绫与笺纸笔记", text: "青绫纸多用于内库档册与密笺。" },
  ];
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
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[#3f3934] outline-none"
          />
          <span className="rounded-md bg-[#f0ece6] px-2 py-1 text-[10px] text-[#9e9388]">
            Esc
          </span>
        </div>
        <div className="px-3 pb-3 pt-2">
          <div className="px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#a1968b]">
            全部结果
          </div>
          <ul className="space-y-1">
            {hits.map((hit, index) => (
              <li
                key={hit.place}
                className={`rounded-xl px-3 py-3 text-[12px] ${index === 0 ? "bg-[#f6f0e4]" : "hover:bg-[#f5f2ed]"}`}
              >
                <div className="text-[10px] text-[#a1968b]">{hit.place}</div>
                <div className="mt-1 text-[#4c4540]">{hit.text}</div>
              </li>
            ))}
          </ul>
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
    </div>
  );
}

export function App() {
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}
