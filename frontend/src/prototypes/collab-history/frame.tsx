import { useState, type ReactNode } from "react";

/**
 * 三个原型共用的外壳：顶上一条（回索引、这是哪个方向、加宽开关、A / B / C 切换），下面左边是灰色
 * 占位的正文区，右边是**真实宽度 316px** 的协作栏（`variants/UnifiedSidebar.tsx` 的 `w-[316px]`）。
 *
 * 各方向只往协作栏里放东西：`<PrototypeFrame direction="a">…</PrototypeFrame>`。协作栏是一个
 * `position: relative` 的纵向滚动容器，覆盖层 / 抽屉用 `absolute inset-0` 就盖在栏里、不盖正文。
 *
 * 加宽到 420px 那个开关写在地址里（`?w=420`）：切到别的方向时宽度跟着走，刷新也还在。
 */

export type DirectionId = "a" | "b" | "c" | "d";

export const PROTO_BASE = "/proto/collab-history";

export const DIRECTIONS: readonly {
  readonly id: DirectionId;
  readonly letter: string;
  readonly name: string;
  /** 索引页上那一句。短。 */
  readonly line: string;
}[] = [
  {
    id: "a",
    letter: "A",
    name: "对话流",
    line: "像聊天：提问靠右、回复靠左，过程收成一行，改动卡嵌在回复里。",
  },
  {
    id: "b",
    letter: "B",
    name: "轨迹",
    line: "像运行日志：每段思考、每次工具、每条提议都是时间线上的一步。",
  },
  {
    id: "c",
    letter: "C",
    name: "卷宗",
    line: "结果优先：先看结论和改动，参考来源是一排标签，过程默认收起。",
  },
  {
    id: "d",
    letter: "D",
    name: "合体",
    line: "A 的气泡和回复，C 的分隔、参考来源和卷宗；过程收进页签，历史可按章或按时间。",
  },
];

/** 协作栏的两档宽度。316 是真实宽度；420 只用来看弹性。 */
export const SIDEBAR_WIDTH = { narrow: 316, wide: 420 } as const;

function readWide(): boolean {
  return new URLSearchParams(window.location.search).get("w") === String(SIDEBAR_WIDTH.wide);
}

/** 去某一页的地址，带上当前的宽度。 */
export function protoHref(id: DirectionId | null, wide: boolean): string {
  const path = id === null ? PROTO_BASE : `${PROTO_BASE}/${id}`;
  return wide ? `${path}?w=${SIDEBAR_WIDTH.wide}` : path;
}

/** 右上角那一排 A / B / C。当前那一个是实底。 */
export function SwitchBar({ current, wide }: { current: DirectionId | null; wide: boolean }) {
  return (
    <nav aria-label="切换原型" className="flex items-center gap-0.5 rounded-lg bg-[#f0ece6] p-0.5">
      {DIRECTIONS.map((direction) => (
        <a
          key={direction.id}
          href={protoHref(direction.id, wide)}
          aria-current={direction.id === current ? "page" : undefined}
          title={`${direction.letter} · ${direction.name}`}
          className={`grid h-6 min-w-7 place-items-center rounded-md px-2 text-[12px] font-medium transition ${
            direction.id === current
              ? "bg-white text-[#172c2a] shadow-sm"
              : "text-[#887e74] hover:text-[#384540]"
          }`}
        >
          {direction.letter}
        </a>
      ))}
    </nav>
  );
}

/** 左边那一大块：只是占位，让协作栏有个「旁边是正文」的样子。 */
function ManuscriptPlaceholder() {
  const lines = [92, 100, 96, 88, 100, 64, 0, 100, 94, 98, 72, 0, 100, 90, 84];
  return (
    <div aria-hidden="true" className="min-w-0 flex-1 overflow-hidden px-10 py-10">
      <div className="mx-auto max-w-[640px]">
        <div className="h-3 w-24 rounded-full bg-[#e3dcd2]" />
        <div className="mt-4 h-6 w-48 rounded-md bg-[#ddd5ca]" />
        <div className="mt-8 space-y-3">
          {lines.map((width, index) =>
            width === 0 ? (
              <div key={index} className="h-3" />
            ) : (
              <div
                key={index}
                className="h-3 rounded-full bg-[#e7e1d8]"
                style={{ width: `${width}%` }}
              />
            ),
          )}
        </div>
      </div>
    </div>
  );
}

export function PrototypeFrame({
  direction,
  children,
}: {
  direction: DirectionId;
  children: ReactNode;
}) {
  const [wide, setWide] = useState(readWide);
  const meta = DIRECTIONS.find((item) => item.id === direction);
  const width = wide ? SIDEBAR_WIDTH.wide : SIDEBAR_WIDTH.narrow;

  const toggleWide = () => {
    const next = !wide;
    setWide(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("w", String(SIDEBAR_WIDTH.wide));
    else url.searchParams.delete("w");
    window.history.replaceState(null, "", url);
  };

  return (
    <div className="flex h-full flex-col bg-[#f7f3ee] font-sans text-[#38332e]">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[#d8cfc4] bg-[#fbfaf7] px-4 text-[12px] text-[#75695f]">
        <a href={protoHref(null, wide)} className="transition hover:text-[#3f4844]">
          ← 协作侧栏历史 · 原型
        </a>
        {meta !== undefined && (
          <span className="font-medium text-[#3f4844]">
            {meta.letter} · {meta.name}
          </span>
        )}
        <span className="ml-auto" />
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={wide}
            onChange={toggleWide}
            className="accent-[#8b5716]"
          />
          加宽到 {SIDEBAR_WIDTH.wide}px
        </label>
        <SwitchBar current={direction} wide={wide} />
      </header>
      <div className="flex min-h-0 flex-1">
        <ManuscriptPlaceholder />
        {/* 协作栏：底色和左边线照 `UnifiedSidebar` 的 `FRAME`。纵向滚动；**不藏横向溢出**——316px 下
            哪里撑破了，要能一眼看见横向滚动条，不能被 `overflow-x-hidden` 盖住。 */}
        <aside
          aria-label="协作栏"
          style={{ width }}
          className="relative flex min-h-0 shrink-0 flex-col border-l border-[#d8cfc4] bg-[#f7f4ef] transition-[width]"
        >
          <div className="relative min-h-0 flex-1 overflow-y-auto">{children}</div>
        </aside>
      </div>
    </div>
  );
}
