import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/**
 * 侧边栏里的一段。
 *
 * 每段只声明标题、角标和身体，摆法由下面这一个壳统一给。它原来是三个原型的
 * 共用面，作者在三个里选定了「折叠段落」之后，共用面留着的理由变了但没变弱：
 * 写作 / 世界观 / 故事计划三屏各给各的段落，摆法只有这一份。
 */
export type SidebarSection = {
  id: string;
  title: string;
  /** 角标：数目、状态词。这一段收起来时它是唯一还看得见的东西。 */
  badge?: ReactNode;
  /** 标题下面那行小字，说这一段是什么。 */
  hint?: string;
  body: ReactNode;
  /**
   * 收起来时**不卸**，藏起来（`hidden`）。只有「协作」这一段给（作者 2026-09-12：
   * 「折起来也在」——折起「协作」，正文底下那条底栏照旧在，正在跑的那一轮照旧不断）。
   * 其余几段照旧收起就卸掉，别扩大：下面「收起是卸掉」那一条对它们一个字没变。
   *
   * 身体自己知道它此刻是摊开还是折着（`useSectionOpen`）：「协作」折着时把它身体里那一
   * 片提议卡卸掉，保住「重新摊开 = 重挂 = 重新拉一遍清单」那一条。
   */
  keepMounted?: boolean;
};

/**
 * 这一段此刻摊开着没有。只有 `keepMounted` 的那一段才会在折着的时候还挂着、读得到
 * `false`；别的段折着就卸掉了，读到的永远是 `true`。不在侧边栏里（单独挂一格的测试）
 * 也是 `true`。
 */
const SectionOpenContext = createContext(true);

export function useSectionOpen(): boolean {
  return useContext(SectionOpenContext);
}

/**
 * 「把这一段摊开」的一次外部指令。
 *
 * ~~**它是承重的，不是装饰。** 收起来的那一段是**卸掉**的（见下面 `open &&`），
 * 于是点「让 agent 按新原文重出」时，如果「协作」正收着，拟好的那句话就没有任何一个
 * 挂载着的 `CollabThread` 收得下——话会被静默丢掉，而屏幕上什么都不会发生。~~ 原来那一版
 * 是三格页签，切过去必然重挂，这条路是白送的；换成折叠段落之后它得自己走出来。
 *
 * **2026-09-12 起「协作」折起来不卸了**（`keepMounted`，作者：「折起来也在」），上面那条
 * 「话会被静默丢掉」的理由对「协作」塌了：折着的时候 `CollabThread` 还挂着，话照样收得下、
 * 发得出去。**它仍然是承重的，理由换成两条**：一是折着的时候对话那一片是卸掉的，回答落在
 * 一片看不见的地方，和「没反应」分不出来；二是作者同一天又定了「发了就自动摊开『协作』」
 * ——从底栏发出去那一下要摊开，走的正是这一条（token 从 `session.collabRevealToken` 来，
 * 见 `VariantAWrite` 的 `useCollabReveal`）。
 *
 * 那颗按钮上一版在右栏「变更清单」那一段里；那一格 2026-09-09 撤了，按钮跟着提议卡进了
 * 「协作」自己那一段。**于是今天没有一条路点得到它的名**：按钮和收件人同段，「协作」一
 * 收，两个一起卸掉，按钮先没了；「协作」开着，这一段本来就不在 `shut` 里，摊开是空操作。
 * ~~这个类型和下面那个 effect 因此都留着但打不着——为什么不删，见 `VariantAWrite` 的
 * `useCollabReveal`。它守的那件事（收起 = 卸掉）一个字没塌，塌的是「按钮在别的段里」。~~
 * 那颗按钮那一支今天仍然打不着；打得着的是底栏发送那一支（2026-09-12）。
 *
 * 用 `token` 而不是布尔：作者随后自己把这一段收起来，不应该被同一次指令再摊开
 * 一次。`token` 只在真的又发生了一次「请摊开」时才变。
 */
export type SidebarReveal = { id: string; token: number };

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
 * 折叠段落 —— 作者在三个原型里选定的那一个。
 *
 * 每段一个标题条，各自收起或摊开，可以同时摊开多段。它比 tab 强的地方就是这一件：
 * 两段能同时在眼前。默认全部摊开，所以作者一进来看见的是整栏，收起是他自己的
 * 动作，不是这里替他做的决定。
 *
 * **收起是卸掉，不是藏起来。** 变更清单那套面板靠的正是这件事：它不轮询，也没有谁在
 * agent 提完之后推给它（裁决 Q3），所以「重新摊开」必须是一次重挂，重挂才会重新去拉
 * 一遍。上一版它是右栏「变更清单」那一段；那一段 2026-09-09 撤了，面板挪进「协作」里
 * `propose_*` 底下那张卡，收起「协作」照样把它连着对话一起卸掉，这一条一个字没变。
 * 改成 `hidden` 留着不卸，作者摊开看到的就是上次那一份。
 *
 * **例外只有一段：「协作」**（`keepMounted`，2026-09-12 作者：「折起来也在」）。它折着
 * 的时候身体挂着、藏起来，底栏和正在跑的那一轮都不断；上面那一条它照样守——它身体里那
 * 一片提议卡在折着的时候是卸掉的（`useSectionOpen` → `CollabThread` 的
 * `transcriptMounted`），摊开时重挂、重新拉一遍清单。
 */
export function UnifiedSidebar({
  header,
  sections,
  reveal,
  dimmed = false,
}: {
  header?: ReactNode;
  sections: readonly SidebarSection[];
  reveal?: SidebarReveal;
  dimmed?: boolean;
}) {
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // 收着的那一段被点名摊开。同一个 `token` 只认一次（`StrictMode` 下 effect 会
  // 跑两遍，这本账也管那一遍）；已经摊开着就原样返回，不白挨一次重渲染。
  const answered = useRef<number | null>(null);
  const revealId = reveal?.id;
  const revealToken = reveal?.token;
  useEffect(() => {
    if (revealId === undefined || revealToken === undefined) return;
    if (answered.current === revealToken) return;
    answered.current = revealToken;
    setShut((held) => {
      if (!held.has(revealId)) return held;
      const next = new Set(held);
      next.delete(revealId);
      return next;
    });
  }, [revealId, revealToken]);

  if (sections.length === 0) return null;
  const dim = dimmed ? "pointer-events-none opacity-30" : "";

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
                  aria-hidden="true"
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
              {(open || section.keepMounted === true) && (
                <div hidden={!open} className="px-4 pb-4">
                  <SectionOpenContext.Provider value={open}>
                    {section.body}
                  </SectionOpenContext.Provider>
                </div>
              )}
            </section>
          );
        })}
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
    <div className="rounded-xl border border-[#ecd8bd] bg-[#fff8e8] p-2.5">
      <div className="text-[12px] leading-4 text-[#9a5a00]">{message}</div>
      <button
        type="button"
        aria-label={actionAriaLabel}
        onClick={onAction}
        className="mt-1.5 w-full rounded-lg bg-white px-2 py-1.5 text-[12px] text-[#9a5a00] ring-1 ring-[#e4ddd5] transition hover:ring-[#d7c4a8]"
      >
        {actionLabel}
      </button>
    </div>
  );
}

/**
 * 侧边栏顶上那块常驻的抬头：此刻，或者当前故事时间。
 *
 * ~~三屏共用。~~ **今天只剩两处**：创作页的「页边协作」（`VariantAWrite.tsx` 的
 * `WriteSidebar`）和世界观页的「此刻」（`VariantA.tsx` 的 `WorldWorkbench`）。故事
 * 计划页那一块 2026-09-10 被 E4（`22291c5`）整块删掉了，连抬头一起——作者原话
 * 「选2，整块删掉，连抬头一起」，于是 `PlanWorkbench` 那台 `UnifiedSidebar` 今天
 * 根本不递 `header`（`header?` 本来就是可选的）。
 *
 * `children` 那一格挂着 `empty:hidden`：创作页那一处常态下只有一个
 * `ChangePreviewBanner`，没有预览的时候它 `return null`，这一格于是是真的空的
 * （连一个文本节点都没有），只剩 `mt-2` 那 8px 撑出一条什么都不写的空横条。作者
 * 2026-09-10 裁决 **「留标题，去掉空的那块」**——「页边协作」四个字和底下那条
 * `border-b` 都留着，空的时候只把这一格自己收掉。世界观页那一处底下常驻着
 * `NowSidebarBlock`，永远不空，`empty:hidden` 对它一个像素都不动。
 *
 * **这条收法 jsdom 守不住。** `empty:hidden` 是一条 Tailwind 的 CSS 规则，而 jsdom
 * 不跑 CSS——`:empty` 在那里算不出 `display`，抬头在不在、有多高一律测不到。所以这
 * 一处没有单元测试守卫，只在真浏览器（5174，作者的真书，没有预览的常态）上量过：
 * 抬头外层 div 的 `getBoundingClientRect().height` **改前 53.5px → 改后 45.5px**，
 * 少掉的正好是 `mt-2` 的 8px；同一屏上「正在参考」那一段的抬头从 top 201 → 193。
 * 有预览的时候这一格照旧出来：同一台浏览器上把横幅逼出来量，`display` 是 `block`、
 * 高 74px、里头就是「⚠ 正在应用变更清单预览 / 退出预览」，抬头 135.5px。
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
    <div className="shrink-0 border-b border-[#ded6cd] px-4 pb-3 pt-4">
      <div className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#a0958a]">
        {kicker}
      </div>
      <div className="mt-2 empty:hidden">{children}</div>
    </div>
  );
}
