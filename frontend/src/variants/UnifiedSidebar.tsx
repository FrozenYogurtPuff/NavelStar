import { useInTabs } from "../tabs/inTabs";
import { useState } from "react";
import { effectiveRightWidth, MIN_VISIBLE_COLLAB_WIDTH, useAppearance } from "../appearance";
import { useViewportSize } from "../fabDrag";
import { SQUEEZE_CLASS, squeezeProps, useSqueezeGuard } from "./centerSqueeze";
import { collabPaneStyle } from "./paneSwap";
import { CollabBoundary } from "./ResizeHandle";
import type { ReactNode } from "react";

/**
 * 侧边栏里的一段。
 *
 * 每段只声明标题、角标和身体，摆法由下面这一个壳统一给。它原来是三个原型的
 * 共用面，作者在三个里选定了「折叠段落」之后，共用面留着的理由变了但没变弱：
 * 写作 / 世界观 / 故事计划三屏各给各的段落，摆法只有这一份。
 *
 * ~~`keepMounted`：收起来时不卸、藏起来，只「协作」一段给~~——B8-3 起「协作」不是一段了（作者 2026-09-15 第 4 条：
 * 「将协作作为侧边栏唯一的section，去掉标头的 toggle 协作 板块」，D63），它是下面的 `pane`，没有标头、不能折，
 * 于是也就没有「折着还挂着」这回事。其余几段照旧：收起就卸掉。
 */
export type SidebarSection = {
  id: string;
  title: string;
  /** 角标：数目、状态词。这一段收起来时它是唯一还看得见的东西。 */
  badge?: ReactNode;
  /** 标题下面那行小字，说这一段是什么。 */
  hint?: string;
  body: ReactNode;
};

/*
  `relative` 是跟着那条可拖动的分割线补的：热区用 `absolute` 骑在这一栏的左边上，没有这
  一层它会去找更外面那个定位祖先。`transition` 撤了——拖动时每一帧都在改宽度，留着栏会
  追着鼠标慢半拍。（同一段话写在创作页左栏那一处。）
*/
const FRAME =
  "relative flex min-h-0 shrink-0 flex-col border-(color:--c-d8cfc4) bg-(color:--c-f7f4ef)";

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-full bg-(color:--c-ece5db) px-2 py-0.5 text-[12px] tabular-nums text-(color:--c-8d8277)">
      {children}
    </span>
  );
}

/**
 * 折叠段落 —— 作者在三个原型里选定的那一个；B8-3 起加上占满这一栏的协作那一格（`pane`）。
 *
 * 每段一个标题条，各自收起或摊开，可以同时摊开多段。默认全部摊开，所以作者一进来看见的是整栏，收起是他自己的动作，
 * 不是这里替他做的决定。**收起是卸掉，不是藏起来**：重新摊开是一次重挂，重挂才会重新去拉一遍。
 *
 * **`pane`**（B8-3，`design.md` §13.2、D63、D70）：协作那一格，不是一段——没有标头、不能折，占满这一栏剩下的高度（不少于
 * 320px），里面的视图各自一个滚动区（D66）。
 *
 * - 创作页、故事计划页：只有它（加上创作页的抬头）。
 * - ~~世界观页：那一页自己的几段（操作、关系）照旧在上面、照旧能折（D70，CONTROL 2026-09-15 照推荐定），协作那一格在它们下面。~~
 *   世界观页今天也只有它：「操作」2026-09-20 撤了，「关系」2026-09-26 挪去了中间那一栏（作者：「这个部分移动到中间区域的下方
 *   显示。在右侧边栏中删除。」）。`sections` 这一格今天没有哪一页递非空的，留着是给「某一页自己的几段」这个摆法。
 *
 * ~~**`footer`**：排在协作那一格下面的段（「正在参考」）~~——B8-4 把它嵌进了正在说的那一条最后的「下一轮」卡（D64），
 * 这一格删了。
 */
export function UnifiedSidebar({
  header,
  sections,
  pane,
  dimmed = false,
  variant = "column",
}: {
  header?: ReactNode;
  sections: readonly SidebarSection[];
  pane?: ReactNode;
  dimmed?: boolean;
  /**
   * `column`：~~各页自己画的右边那一栏~~；`tab`：标签页里的协作标签（作者 11-15 批，单子 order-tabs：「原来右边的协作栏不再是固定的一栏，它就是右组里的一个
   * 协作标签」）——铺满那一组、没有自己的分界线（拖宽、互换在两组中间那条分隔线上）。标签页布局里（`useInTabs`）`column` 那一种不画。
   */
  variant?: "column" | "tab";
}) {
  const inTabs = useInTabs();
  const appearance = useAppearance();
  const viewport = useViewportSize();
  /** 换到中间时被挤得太窄就糊上（`centerSqueeze.ts`）；在右边当侧栏时它不在中间，不管。 */
  const guard = useSqueezeGuard(appearance.panesSwapped, MIN_VISIBLE_COLLAB_WIDTH);
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (sections.length === 0 && pane === undefined) return null;
  // 标签页布局里各页不再自己画右边那一栏（协作是一个标签）。
  if (inTabs && variant === "column") return null;
  const dim = dimmed ? "pointer-events-none opacity-30" : "";

  const renderSection = (section: SidebarSection) => {
    const open = !shut.has(section.id);
    return (
      <section key={section.id} className="border-b border-(color:--c-e6ded4) last:border-b-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => toggle(section.id)}
          className="flex w-full items-center gap-2 px-4 py-3 text-left transition hover:bg-white/60"
        >
          <span
            aria-hidden="true"
            className={`text-[11px] text-(color:--c-a79b8d) transition-transform ${open ? "rotate-90" : ""}`}
          >
            ▶
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-(color:--c-4a4139)">{section.title}</span>
            {section.hint !== undefined && (
              <span className="mt-0.5 block text-[12px] leading-4 text-(color:--c-a1968b)">{section.hint}</span>
            )}
          </span>
          {section.badge !== undefined && <Badge>{section.badge}</Badge>}
        </button>
        {open && <div className="px-4 pb-4">{section.body}</div>}
      </section>
    );
  };

  return (
    /* 宽度 ~~`w-[316px]`~~ 现在从程序设置里读（作者 2026-09-20 要的可拖动）；缺省是 `DEFAULT_APPEARANCE.rightWidth`，~~316~~ 11-14 起
       400（单子 order-collab-layout-abcf · A：输入框挪进这一栏最底下）。
       2026-10-01 起这一栏能和中间那一块换位置（`paneSwap.ts`）：换了它在中间、占剩下那一大块，`rightWidth` 归右边那一格。
       分界那条边跟着换边：没换时是左边线，换了是右边线（左边挨着的章树自己有右边线）。 */
    <aside
      style={variant === "tab" ? { flex: "1 1 0%", minWidth: 0 } : collabPaneStyle(appearance.panesSwapped, effectiveRightWidth(appearance, viewport.width))}
      className={`${FRAME} ${variant === "tab" ? "" : appearance.panesSwapped ? "border-r" : "border-l"} ${dim}`}
      aria-label="统一侧边栏"
    >
      {variant === "column" && <CollabBoundary />}
      {/*
        分界线（`CollabBoundary`）以外的那一整块。包这一层是为了**糊的时候不糊线**：换到中间被挤窄时这一层 `inert` + 模糊，线和
        交换按钮在它外面，照样拖得回来、点得回去（`centerSqueeze.ts`）。
      */}
      <div
        ref={guard.ref}
        data-collab-body=""
        {...squeezeProps(guard.squeezed)}
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${SQUEEZE_CLASS}`}
      >
        {header}
        {pane === undefined ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {sections.map(renderSection)}
          </div>
        ) : (
          <>
            {sections.length > 0 && (
              <div className="max-h-[45%] shrink-0 overflow-y-auto border-b border-(color:--c-e6ded4)">
                {sections.map(renderSection)}
              </div>
            )}
            <div className="flex min-h-[320px] min-w-0 flex-1 flex-col">{pane}</div>
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * 侧边栏抬头里那条米黄色的横幅：一句「现在看到的不是常态」，加一条回去的路。
 *
 * **一份长相，三处内容。** 世界观页拨到别的时刻、时间轴页拨到别的时刻、正文上
 * 铺着一条提议的预览——三件事在作者眼里是同一类：屏幕上这一份不是他平常那一份，
 * 而且随时可以退回去。长相各画各的，早晚会长成三个样子（`RoundCard` 那次已经
 * 是这个理由），所以摆法只有这一份，各自只交出话和那颗按钮上写什么。
 */
export function SidebarBanner({
  message,
  actionLabel,
  actionAriaLabel,
  onAction,
}: {
  message: ReactNode;
  actionLabel: string;
  actionAriaLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="rounded-xl border border-(color:--c-ecd8bd) bg-(color:--c-fff8e8) p-2.5">
      <div className="text-[12px] leading-4 text-(color:--c-9a5a00)">{message}</div>
      <button
        type="button"
        aria-label={actionAriaLabel}
        onClick={onAction}
        className="mt-1.5 w-full rounded-lg bg-white px-2 py-1.5 text-[12px] text-(color:--c-9a5a00) ring-1 ring-(color:--c-e4ddd5) transition hover:ring-(color:--c-d7c4a8)"
      >
        {actionLabel}
      </button>
    </div>
  );
}

/**
 * 侧边栏顶上那块常驻的抬头：此刻，或者当前故事时间。
 *
 * ~~三屏共用。~~ ~~今天只剩两处。~~ **今天只剩一处**：世界观页的「此刻」
 * （`VariantA.tsx` 的 `WorldWorkbench`）。
 *
 * 另外两处都被作者裁掉了，而且裁的都是**整块抬头**：
 *
 * - 故事计划页 2026-09-10（E4 `22291c5`，原话「选2，整块删掉，连抬头一起」）；
 * - 创作页的「页边协作」2026-09-16（第二轮验收，原话「右侧顶栏页边协作这一条删掉」）。
 *
 * 于是这两页的 `UnifiedSidebar` 今天都不递 `SidebarHeader`（`header?` 本来就是可选
 * 的）：故事计划页一个 `header` 都不递，创作页递的是 `ChangePreviewBanner` 本身——
 * 横幅是作者 2026-09-10 点名要的，抬头删了它留着。
 *
 * `children` 那一格挂着 `empty:hidden`，来历是创作页那一处：它常态下只有一个
 * `ChangePreviewBanner`，没有预览的时候它 `return null`，这一格于是是真的空的
 * （连一个文本节点都没有），只剩 `mt-2` 那 8px 撑出一条什么都不写的空横条。作者
 * 2026-09-10 裁决 **「留标题，去掉空的那块」**，所以空的时候把这一格自己收掉。
 * **那一页今天连抬头都没有了，所以这条收法现在不再对任何一页起作用**：世界观页
 * 底下常驻着 `NowSidebarBlock`，永远不空。留着是因为它对「以后谁再往这里挂一个
 * 可能渲染成空的东西」仍然成立。
 *
 * **这条收法 jsdom 守不住。** `empty:hidden` 是一条 Tailwind 的 CSS 规则，而 jsdom
 * 不跑 CSS——`:empty` 在那里算不出 `display`，抬头在不在、有多高一律测不到。所以当年
 * 只在真浏览器（5174，作者的真书，没有预览的常态）上量过：抬头外层 div 的
 * `getBoundingClientRect().height` **改前 53.5px → 改后 45.5px**，少掉的正好是
 * `mt-2` 的 8px；有预览的时候这一格照旧出来，`display` 是 `block`、高 74px，里头就是
 * 「正在预览提议 / 退出预览」（~~「⚠ 正在应用变更清单预览」~~，10-29 改字），抬头 135.5px。
 * **没有为了凑一条守卫，写一条在 jsdom 里「看起来在守」实则永远绿的测试。**
 */
export function SidebarHeader({
  kicker,
  children,
}: {
  kicker: string;
  children: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-(color:--c-ded6cd) px-4 pb-3 pt-4">
      <div className="text-[11px] font-medium uppercase tracking-[0.14em] text-(color:--c-a0958a)">
        {kicker}
      </div>
      <div className="mt-2 empty:hidden">{children}</div>
    </div>
  );
}
