import { useState } from "react";
import type { ReactNode } from "react";
import type { Proto } from "./proto";

/**
 * 侧边栏里的一段。
 *
 * 三个原型共用同一份内容，只在「怎么摆」上分叉 —— 否则比的就不是形态，而是
 * 三份各自长歪的实现。所以每段只声明标题、角标和身体，摆法留给下面三个壳。
 */
export type SidebarSection = {
  id: string;
  title: string;
  /** 角标：数目、状态词。轨道收起时它是这一段唯一还看得见的东西。 */
  badge?: ReactNode;
  /** 标题下面那行小字，说这一段是什么。连续脉络里它承担分段的活。 */
  hint?: string;
  body: ReactNode;
};

const FRAME =
  "flex min-h-0 shrink-0 flex-col border-l border-[#d8cfc4] bg-[#f7f4ef] transition";

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-full bg-[#ece5db] px-2 py-0.5 text-[12px] tabular-nums text-[#8d8277]">
      {children}
    </span>
  );
}

/**
 * 原型一 · 折叠段落 —— 作者说「可以接受但不是最优解」的那个。
 *
 * 每段一个标题条，各自收起或摊开，可以同时摊开多段。它比 tab 强的地方只有
 * 一个：两段能同时在眼前。留它进来是因为作者点了名，也因为另外两个都得跟它
 * 比才知道好在哪。
 */
function Accordion({
  header,
  sections,
  dim,
}: {
  header: ReactNode;
  sections: readonly SidebarSection[];
  dim: string;
}) {
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <aside className={`${FRAME} w-[316px] ${dim}`} aria-label="统一侧边栏">
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sections.map((section) => {
          const open = !shut.has(section.id);
          return (
            <section key={section.id} className="border-b border-[#e6ded4]">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(section.id)}
                className="flex w-full items-center gap-2 px-4 py-3 text-left transition hover:bg-white/60"
              >
                <span
                  className={`text-[11px] text-[#a79b8d] transition-transform ${open ? "rotate-90" : ""}`}
                >
                  ▶
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-[#4a4139]">
                    {section.title}
                  </span>
                  {section.hint !== undefined && (
                    <span className="mt-0.5 block text-[12px] leading-4 text-[#a1968b]">
                      {section.hint}
                    </span>
                  )}
                </span>
                {section.badge !== undefined && <Badge>{section.badge}</Badge>}
              </button>
              {open && <div className="px-4 pb-4">{section.body}</div>}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

/**
 * 原型二 · 连续脉络 —— 一段也不收，从上往下一路读到底。
 *
 * 作者给的语义依据是「这些最终的计划是用于协作脉络的上下文」（作者原话，那一格
 * 后来按他的意思改叫「协作」了，引文照旧）：这几段本来就是
 * 一条链，上游在前、下游在后。所以这里根本不给收起的开关 —— 能收起就等于承认
 * 它们各自独立，那正是 tab 的毛病。分段只由左边那条线和贴顶的小标题承担。
 */
function Continuous({
  header,
  sections,
  dim,
}: {
  header: ReactNode;
  sections: readonly SidebarSection[];
  dim: string;
}) {
  return (
    <aside className={`${FRAME} w-[316px] ${dim}`} aria-label="统一侧边栏">
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sections.map((section, index) => (
          <section key={section.id} className="relative pl-4">
            {/* 那条竖线是「同一条链」的全部证据，所以它必须穿过段与段之间，
                最后一段之后收住。 */}
            <span
              aria-hidden="true"
              className={`absolute left-[9px] top-0 w-px bg-[#e0d6ca] ${
                index === sections.length - 1 ? "h-8" : "bottom-0"
              }`}
            />
            <div className="sticky top-0 z-10 -ml-4 flex items-center gap-2 bg-[#f7f4ef]/95 px-4 pb-2 pt-4 backdrop-blur-sm">
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full bg-[#c8b9a8] ring-4 ring-[#f7f4ef]"
              />
              <span className="text-[12px] font-medium tracking-[0.08em] text-[#8d8277]">
                {section.title}
              </span>
              {section.badge !== undefined && <Badge>{section.badge}</Badge>}
            </div>
            {section.hint !== undefined && (
              <p className="pb-2 pr-4 text-[12px] leading-4 text-[#a1968b]">
                {section.hint}
              </p>
            )}
            <div className="pb-6 pr-4">{section.body}</div>
          </section>
        ))}
      </div>
    </aside>
  );
}

/**
 * 原型三 · 轨道抽屉 —— 右缘一条常驻轨道，选中的那一段在旁边摊开。
 *
 * 和 tab 的差别在于轨道不会消失：每一段的角标一直亮着，所以「协作里有三条
 * 新的」这种事不用切过去才知道。代价是同一时刻只看得见一段 —— 三个原型里，
 * 这是唯一一个把「看得全」换成「看得深」的。
 */
function RailDrawer({
  header,
  sections,
  dim,
}: {
  header: ReactNode;
  sections: readonly SidebarSection[];
  dim: string;
}) {
  const [activeId, setActiveId] = useState(sections[0]?.id ?? "");
  const active =
    sections.find((section) => section.id === activeId) ?? sections[0];

  return (
    <div className={`flex min-h-0 shrink-0 ${dim}`} aria-label="统一侧边栏">
      <aside className={`${FRAME} w-[300px]`}>
        {header}
        {active !== undefined && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="text-[13px] font-medium text-[#4a4139]">
                {active.title}
              </span>
              {active.badge !== undefined && <Badge>{active.badge}</Badge>}
            </div>
            {active.hint !== undefined && (
              <p className="mb-3 text-[12px] leading-4 text-[#a1968b]">
                {active.hint}
              </p>
            )}
            {active.body}
          </div>
        )}
      </aside>
      <nav className="flex w-11 shrink-0 flex-col items-center gap-1 border-l border-[#d8cfc4] bg-[#efeae3] py-3">
        {sections.map((section) => {
          const on = section.id === active?.id;
          return (
            <button
              key={section.id}
              type="button"
              aria-label={section.title}
              aria-current={on}
              onClick={() => setActiveId(section.id)}
              className={`flex w-8 flex-col items-center gap-1.5 rounded-lg py-3 transition ${
                on
                  ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm"
                  : "text-[#8d8277] hover:bg-white/70"
              }`}
            >
              <span className="text-[12px] [writing-mode:vertical-rl]">
                {section.title}
              </span>
              {section.badge !== undefined && (
                <span
                  className={`text-[11px] tabular-nums ${on ? "text-[#c8bd93]" : "text-[#a79b8d]"}`}
                >
                  {section.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export function UnifiedSidebar({
  proto,
  header,
  sections,
  dimmed = false,
}: {
  proto: Exclude<Proto, "none">;
  header?: ReactNode;
  sections: readonly SidebarSection[];
  dimmed?: boolean;
}) {
  if (sections.length === 0) return null;
  const dim = dimmed ? "pointer-events-none opacity-30" : "";
  const props = { header, sections, dim };
  if (proto === "a") return <Accordion {...props} />;
  if (proto === "b") return <Continuous {...props} />;
  return <RailDrawer {...props} />;
}

/** 侧边栏顶上那块常驻的抬头：此刻，或者当前故事时间。三个壳共用。 */
export function SidebarHeader({
  kicker,
  children,
}: {
  kicker: string;
  children: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-[#ded6cd] px-4 pb-3 pt-4">
      <div className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#a0958a]">
        {kicker}
      </div>
      <div className="mt-2">{children}</div>
    </div>
  );
}
