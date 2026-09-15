import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { relativeTime } from "../fixture";

/**
 * D 的快速跳转导航条（BRIEF「D · 快速跳转导航条」，参照 ChatGPT 右侧那一列短横线）。
 *
 * 协作栏对话区右边一条竖轨，一轮一根横线，从上到下按轮次排，整条轨在可视区里垂直居中。
 *
 * - **静止**：只高亮一根——「当前」那一轮（卡片占着视口顶端的那一轮，也就是点横线跳过去落下的那一轮）
 *   深色，其余一律浅灰，滚动时实时换。有待你处理提议的那一轮，横线左边一个琥珀色小点；失败的那一轮横线
 *   偏红。别的状态不编码。
 *   第一版让视口里看得见的几轮都加深一档、最靠上的最深；作者 2026-09-14 推翻：「侧边栏的 indicator 应该
 *   同时只高亮一条，而不是好几条。这样没法定位具体是哪条。」
 * - **悬停**：横线按离指针的远近放大（像程序坞），同时在轨道左边浮出一张小卡，跟着指针对准的那根
 *   上下走、不跑出侧栏；指针离开轨道（连同小卡）就收回。悬停期间深色让给指针正对的那一根（小卡说的就是
 *   它），「当前」那根暂时回到浅灰；小卡收起就还给「当前」——任何时候只深一根（CONTROL 2026-09-14 定）。
 *   旁边跟着放大的只变长、不变深。
 * - **跳转**：点横线或小卡主体跳到那一轮；点小卡里的「过程 · N 步」跳过去并切到「过程」页签。
 * - **键盘**：轨道能 Tab 聚焦；↑ / ↓ 在轮之间移动（同时显示小卡），Enter 跳过去，Esc 收起。
 *
 * 位置、长短、颜色**全是行内样式**：`d/` 这个目录是 5174 起来之后才建的，Tailwind 的扫描看不到它，
 * 只在这里出现的类名一个都不会生成（见 memory「5174 起来后新建的目录没有新类」）。用到的类名都是
 * `a/`、`c/` 里已经有的。
 */

export type RailRound = {
  readonly ordinal: number;
  readonly createdAt: string;
  readonly question: string;
  /** 「提议 2 处 · 1 待处理」/「只讨论」/「无响应」。 */
  readonly result: string;
  /** 过程有几步；0 = 这一轮没有过程，小卡上不给「过程 · N 步」。 */
  readonly steps: number;
  readonly pending: boolean;
  readonly failed: boolean;
};

/** 对话区右边给轨道留的宽度。轨道单独一栏，不盖在正文和改动卡的按钮上。 */
export const RAIL_WIDTH = 18;
/** 一根横线占的高：线 2px + 间距 8px。轮数多到放不下时往下压（第 7 条），轨道本身不滚。 */
const PITCH = 10;
const TICK = 12;
/** 悬停时正对的那一根放到多长。 */
const TICK_MAX = 24;
/** 离指针多远以内的横线跟着放大。 */
const REACH = 44;
const CARD_WIDTH = 232;
const CARD_GAP = 6;
/** 指针离开轨道和小卡之后，等这么久再收回（见 `onPointerLeave`）。 */
const LEAVE_GRACE_MS = 160;

const INK = "#2f2a26";
const QUIET = "#d9d0c5";
const FAILED_INK = "#9c4c4c";
const FAILED_QUIET = "#e3b3ad";
const AMBER = "#d08a2c";

export function JumpRail({
  rounds,
  current,
  onJump,
}: {
  rounds: readonly RailRound[];
  /**
   * 「当前」那一轮的下标：卡片占着视口顶端的那一轮；跳到最后几轮、卡片滚不到顶时，就是跳去的那一轮
   * （见 `ThreadPane`）。-1 = 还没量出来。
   */
  current: number;
  onJump: (index: number, options: { process: boolean }) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  /** 指针在轨道上的纵坐标（相对轨道顶）；不在轨道上是 `null`。 */
  const [pointerY, setPointerY] = useState<number | null>(null);
  /** 小卡正在说哪一轮；`null` = 小卡收着。指针和键盘都写它。 */
  const [preview, setPreview] = useState<number | null>(null);
  const [cardTop, setCardTop] = useState(0);

  useLayoutEffect(() => {
    const rail = railRef.current;
    if (rail === null) return;
    const update = () => setHeight(rail.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    return () => observer.disconnect();
  }, []);

  const count = rounds.length;
  const pitch = count === 0 ? PITCH : Math.min(PITCH, Math.max(2, (height - 16) / count));
  const top0 = (height - pitch * count) / 2;
  const centerOf = (index: number) => top0 + pitch * (index + 0.5);
  const indexAt = (y: number) => Math.min(count - 1, Math.max(0, Math.floor((y - top0) / pitch)));

  // 小卡对准那一根横线的中心，上下都夹在轨道（= 对话区可视高度）里面：不跑出侧栏。
  useLayoutEffect(() => {
    if (preview === null) return;
    const card = cardRef.current;
    if (card === null) return;
    const cardHeight = card.offsetHeight;
    const want = top0 + pitch * (preview + 0.5) - cardHeight / 2;
    setCardTop(Math.min(Math.max(4, want), Math.max(4, height - cardHeight - 4)));
  }, [preview, height, pitch, top0]);

  /*
   * 指针离开轨道（连同小卡）才收回——但**晚一小会儿**收：小卡被夹在侧栏上下边缘时，它不一定正对着
   * 指针所在的横线，从横线斜着移过去会短暂落在两者之外。这一小会儿里回到轨道或小卡上，就不收。
   * 横着过去的那道缝由小卡外面那一圈透明的「桥」接住（见小卡）。
   */
  const leaveTimer = useRef<number | null>(null);
  const cancelLeave = () => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  };

  const jump = (index: number, process: boolean) => {
    cancelLeave();
    onJump(index, { process });
    setPreview(null);
    setPointerY(null);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    cancelLeave();
    // 在小卡上移动不换轮：作者是要去点小卡上的东西。
    if (cardRef.current !== null && cardRef.current.contains(event.target as Node)) return;
    const rail = railRef.current;
    if (rail === null || count === 0) return;
    const y = event.clientY - rail.getBoundingClientRect().top;
    setPointerY(y);
    setPreview(indexAt(y));
  };

  const onPointerLeave = () => {
    cancelLeave();
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = null;
      setPointerY(null);
      setPreview(null);
    }, LEAVE_GRACE_MS);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const from = preview ?? Math.max(0, current);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setPreview(preview === null ? from : Math.min(count - 1, from + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setPreview(preview === null ? from : Math.max(0, from - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      jump(from, false);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setPreview(null);
    }
  };

  const shown = preview === null ? null : rounds[preview];

  return (
    <div
      ref={railRef}
      role="listbox"
      aria-label="快速跳转"
      aria-activedescendant={preview === null ? undefined : `jump-rail-${preview}`}
      // 给看原型的人（和自查脚本）读的：「当前」是第几轮。不参与样式。
      data-current={current}
      tabIndex={0}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (pointerY === null) setPreview(null);
      }}
      className="relative shrink-0"
      style={{ width: RAIL_WIDTH }}
    >
      {rounds.map((round, index) => {
        const center = centerOf(index);
        // 放大量：指针在轨道上按距离算；键盘选中的那一根当成指针正对着它。
        const boost =
          pointerY !== null
            ? Math.max(0, 1 - Math.abs(pointerY - center) / REACH)
            : preview === index
              ? 1
              : 0;
        const width = TICK + (TICK_MAX - TICK) * boost;
        // 任何时候只深一根：小卡亮着（指针或键盘正对着某一根）时让给那一根，「当前」暂时回到浅灰；
        // 小卡收起就还给「当前」。
        const strong = index === (preview ?? current);
        const color = round.failed ? (strong ? FAILED_INK : FAILED_QUIET) : strong ? INK : QUIET;
        const thick = index === preview ? 3 : 2;
        return (
          <button
            key={index}
            id={`jump-rail-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={preview === index}
            aria-current={index === current ? "location" : undefined}
            aria-label={`第 ${round.ordinal} 轮：${round.question}`}
            onClick={() => jump(index, false)}
            style={{
              position: "absolute",
              right: 0,
              top: center - pitch / 2,
              height: pitch,
              // 放大时点得到的范围跟着横线往左伸，不然长出去的那半截点不着。
              width: Math.max(RAIL_WIDTH, width + 8),
              padding: 0,
              border: 0,
              background: "transparent",
              cursor: "pointer",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 3,
                top: "50%",
                width,
                height: thick,
                marginTop: -thick / 2,
                borderRadius: 2,
                backgroundColor: color,
                // 颜色不渐变：换「当前」时新旧两根要一下子换过来，不然渐变那一瞬两根都是半深。
                transition: "width 120ms ease",
              }}
            />
            {round.pending && (
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  right: 3 + width + 3,
                  top: "50%",
                  width: 4,
                  height: 4,
                  marginTop: -2,
                  borderRadius: 999,
                  backgroundColor: AMBER,
                }}
              />
            )}
          </button>
        );
      })}

      {shown !== null && shown !== undefined && preview !== null && (
        /*
         * 外面这一层是一座透明的「桥」：它贴着轨道的左边缘，右内边距就是小卡和轨道之间那道缝。指针从横线
         * 往左移到小卡上，一路都在这一层里，不会在缝里「离开轨道」把小卡收掉。看得见的卡是里面那一层。
         */
        <div
          ref={cardRef}
          style={{
            position: "absolute",
            right: "100%",
            top: cardTop,
            paddingRight: CARD_GAP,
            zIndex: 30,
          }}
        >
        <div
          onClick={() => jump(preview, false)}
          className="rounded-xl border border-[#e6ddd1] bg-white px-3 py-2"
          style={{
            width: CARD_WIDTH,
            cursor: "pointer",
            boxShadow: "0 8px 24px rgba(60, 40, 20, 0.16)",
          }}
        >
          <div className="text-[11px] text-[#b3a89c]">
            第 {shown.ordinal} 轮 · {relativeTime(shown.createdAt)}
          </div>
          <div className="mt-0.5 line-clamp-2 break-words text-[13px] leading-5 text-[#3f3934]">
            {shown.question}
          </div>
          <div
            className="mt-1 text-[12px]"
            style={{ color: shown.failed ? FAILED_INK : shown.pending ? "#8b5716" : "#8c8176" }}
          >
            {shown.result}
          </div>
          {shown.steps > 0 && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                jump(preview, true);
              }}
              className="mt-1 text-[12px] text-[#8b5716] underline underline-offset-2"
            >
              过程 · {shown.steps} 步
            </button>
          )}
        </div>
        </div>
      )}
    </div>
  );
}
