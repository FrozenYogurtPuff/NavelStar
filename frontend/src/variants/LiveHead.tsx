import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { LiveDeckHandle } from "../agent/cardDecisions";
import { LAYER } from "../layers";
import { scrubIndexAt, scrubSegments, type LiveSection } from "../liveScrubber";
import { useSession, type LiveProgressRow } from "../session";
import { inkShade, inkWash, type CardStatus } from "../statusWords";
import { DrawerCaret, Glyph, Spinner } from "../ui";
import { imeComposing } from "../ime";
import { adoptInOrder, batchStopNote } from "./liveBatch";

/**
 * 协作栏那张「live mode」卡的**抬头那一行**：`live mode` · ‹ n/N › · 版 · ✓ ✓✓ ✕ 重新抽卡 · 退出 · 收起箭头。~~✎~~（作者 2026-10-11：
 * 「笔的icon改为重试的icon」，名字跟着卡上换成「重新抽卡」）。
 *
 * 作者 2026-10-05（附截图，红框框着那张卡的抬头）：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里。最好重新设计
 * 这个卡片的标题部分，显示胶囊的按钮内容，将livemode、条数等拼配到一行中。」——原来那枚浮在三页上头的导航胶囊（`LiveCapsule.tsx`）
 * 整个搬进来，页面上不再浮任何东西。胶囊上原有的一样不少：前后跳、拖动条、各版、✓ ✓✓ ✕ ✎ / 在此基础上修改、退出、采纳中的转圈、
 * 按光标那一条的状态换色、全部处理完的样子。
 *
 * 那枚胶囊最早的来历（prd「作者补答」）：「上面有个navigation的胶囊toast，在livemode的时候会显示，可以在这里点击前进后退，或者退出
 * livemode。」
 *
 * ## 数一个都不在这里算
 *
 * 「n/N」走 `livePosition`（会话那一层递成 `session.liveNav`）。这里**不拿数组下标当处数**：队列中途会插人、作者处理掉的那几条照旧占着
 * 位置，下标和作者看到的「第几处」一旦分家，计数就会在他眼皮底下跳一格。
 *
 * ~~还有一句「还有 N 处没看」走 `liveUnseenCount`~~：作者 2026-09-22 让撤了（「胶囊中还有X 处没看的提示去掉」）。那个数会话里照旧算，
 * 这里不画。
 *
 * ## 它摆在哪
 *
 * **协作栏里那张「live mode」卡的抬头**（`LiveProgressCard`）。协作那一格全书只挂一份、换页时 portal 进各页侧栏的挂点
 * （`CollabPaneSlot`），所以「三页一致」照旧是**结构上的**：一个挂点、一份 `session.liveNav`，跨页跳过去这一行还在原处。
 *
 * ~~**三页外面只挂一份**，在 `VariantA.tsx` 的 `Workbench` 里、`TopBar` 底下、各页自己那一屏上头~~；~~2026-09-18 之前挂在创作页里
 * （章抬头和正文之间），落在故事计划 / 世界观的那些类跳过去之后屏幕上就没有「n/N」~~；~~先在正文上方自己占一行，2026-09-20 作者推翻
 * （「live mode 的胶囊仍然占高度，我希望它不改变原有的界面，是在上方float出现的，现在会将整体布局往下移动」），改成按窗宽分档：≥1280
 * 浮在顶栏底下（`FLOAT_MIN_WIDTH`，三页抬头逐元素量过的碰撞表），窄了退回占一行~~——**2026-10-05 整条路撤掉**（作者原话见上）。
 * 那几笔账为什么作废：它们全是在回答「一枚浮在页面上的东西会盖住谁、会把谁往下推」，而协作栏本来就在三页上、本来就占着自己那一格，
 * 搬进来之后这两个问题都不存在了。量过的数（阈值 1280、满编宽度上界 440、纵向天花板 41px、三页抬头的碰撞表）连同那个模块
 * `liveCapsuleLayout.ts` 一起删了，原文在 git 历史和 `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md` 里——**下一个人想再让
 * 它浮起来，从那里接着量，别重来一遍。**
 *
 * **协作栏里够不着它的时候**（2026-10-05 核过，只列、没补浮层）：
 *
 * - 协作栏摊开「历史」目录时：这张卡在「正在说的那一条」那一片里（`CollabPane` 的 `data-collab-view="live"`），目录开着那一片整个
 *   `hidden`，卡跟着藏；回到对话就在。
 * - 换过位置、协作栏在中间被拖到最窄（`centerSqueeze`）：那一格整个 `inert` + 模糊，按不动——挤小的既定设计，拉回来就能用。
 *
 * ## 退出是两件不同的事
 *
 * 这里的「退出 live mode」关的是**整个 live**（`liveExit`）：收掉 diff、解锁、回普通模式，之后点侧栏的卡照旧是单条预览。右栏抬头那条
 * 横幅上的「退出预览」关的是**手上这一条**（`clearChangePreview`），live 还开着，队列里没看过的照旧排着。两颗按钮不同名，也不是同一件
 * 事，所以都留着。
 *
 * ## 一行放不下的时候
 *
 * 协作栏正常宽（316）一行放得下：按钮全是图标，每颗都有 `aria-label` 和悬停提示。拖到最窄（260）、换位置后在中间（288）时，**批阅那一组
 * 先折到第二行**，「退出」和收起箭头始终在第一行最右：左边那一段（`live mode`、计数、版、批阅）自己 `flex-wrap`，排在最后的批阅那一组
 * 先被挤下去；右边那一段不参与折行。不靠量宽度切换两种布局——浏览器折的就是「放不下」那一刻，宽窄怎么变都跟着走。
 */

/** 抬头那一行的形：不随状态变（换色只换行内的底色，`liveHeadInkStyle`）。圆角跟着卡（12px 减 1px 描边）；下面没东西时连底边一起圆。 */
export const LIVE_HEAD_CLASS =
  "flex items-start gap-1 rounded-t-[11px] px-2 py-1.5 transition-colors duration-300 last:rounded-b-[11px] motion-reduce:transition-none";

/**
 * 按状态换色时那一行的底：那一档墨点色混进白底的几成（同胶囊那时的 0.16，`inkWash`，不透明）。只换底色——胶囊那时还换描边、带投影，
 * 那是一枚浮在正文上的东西要的；卡里这一行和卡同一层。
 */
export const LIVE_HEAD_WASH = 0.16;

/** 这一档那一行的底色（全部处理完用已采纳那一档）。待处理 / 没有光标不走这里：没有行内颜色，就是卡的底。 */
export function liveHeadInkStyle(status: CardStatus): { backgroundColor: string } {
  return { backgroundColor: inkWash(status, LIVE_HEAD_WASH) };
}

/**
 * 按光标停着的那一条的状态挑配色（作者 2026-09-27：「显示已同意的条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿」
 * 「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示状态小签」；09-29 起跟墨点色走：「跟，但是待处理的是现在默认颜色，不跟着
 * 换；其他的都跟着变」）：**全部处理完优先**（「可以结束了」）；待处理、没有光标是平常那一行；其余几档各是自己那一档。
 */
export type HeadTone = "plain" | "done" | Exclude<CardStatus, "pending">;

export function headTone(done: boolean, status: CardStatus | null): HeadTone {
  if (done) return "done";
  if (status === null || status === "pending") return "plain";
  return status;
}

/** 这一套配色取哪一档墨点色；平常那一行是 `null`。**全部处理完 = 已采纳那一档**，别的档跟同名那一档。 */
export function headToneInk(tone: HeadTone): CardStatus | null {
  if (tone === "plain") return null;
  if (tone === "done") return "adopted";
  return tone;
}

/**
 * 抬头上一颗图标钮的大小。**20px 是量出来的**（2026-10-05，headless chromium，协作栏 316 宽）：卡宽 291、抬头去掉内边距净宽 273；
 * 预览中满编一行（无「版」那一格）是 `live mode` 56 + ‹ 12/27 › 81 + ✓ ✓✓ ✕ ✎ 80 + 退出 20 + 收起 20 + 三道间距 12 = 269（✎ 2026-10-11 换成
 * 「重新抽卡」那个环，同一颗 20px 的钮，这笔账不变）。胶囊那时的
 * 24px 要多 28，22px 要多 14——计数到两位数（「12/27」）就挤下去了。
 */
const ICON_BUTTON = "grid h-5 w-5 shrink-0 place-items-center rounded-full";

/**
 * 「退出 live mode」那一颗。平常是一颗图标钮（`exit` 那扇门）；**全部处理完之后它就是作者下一步该按的那一颗**，换成实心、白字的
 * 「退出」（作者 2026-09-27，胶囊那时就是这样）——那时批阅那一组多半只剩撤销，腾得出两个字的地方。
 *
 * 实心那一份的颜色跟着「完成」走：已采纳墨点色压深四成（`inkShade`，白字对比度 6.4），悬停压深五成。颜色走 CSS 变量
 * （`exitButtonInkStyle`），悬停那一档才接得上。
 */
export const EXIT_BUTTON_CLASS = `${ICON_BUTTON} text-[13px] text-[#8d8278] transition-colors hover:bg-[#efe8de] hover:text-[#4f463d]`;
export const EXIT_BUTTON_DONE_CLASS =
  "shrink-0 rounded-full border border-[var(--exit-ink)] bg-[var(--exit-ink)] px-2 text-[12px] font-medium leading-5 text-white transition-colors hover:border-[var(--exit-ink-hover)] hover:bg-[var(--exit-ink-hover)]";
export const EXIT_INK_SHADE = 0.4;
export const EXIT_INK_SHADE_HOVER = 0.5;

/** 全部处理完时那一颗实心退出钮的两个颜色（`EXIT_BUTTON_DONE_CLASS` 读的那两个变量）。 */
export function exitButtonInkStyle(): Record<"--exit-ink" | "--exit-ink-hover", string> {
  return { "--exit-ink": inkShade("adopted", EXIT_INK_SHADE), "--exit-ink-hover": inkShade("adopted", EXIT_INK_SHADE_HOVER) };
}

/**
 * 卡上开着的那个框：「重新抽卡」那一句话（可以不写）。框画在抬头下面（`LiveProgressCard`），开关在这一行的「重新抽卡」上。
 * ~~`"reject"`：放弃的理由框，开关在 ✕ 上~~——作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃」，✕ 点一下就放弃。
 */
export type DeckDialog = "revise" | null;

/**
 * 多选开着时（`LiveProgressCard` 下面那颗「多选」）：✓ ✕ 重新抽卡作用于选中的那几条，不是光标那一条。✓✓（「到这一条为止」）和撤销
 * （这一条）说的都是光标那一条，多选时不摆。
 */
export type DeckBatch = {
  /** 选中的、此刻还待处理的几条。 */
  count: number;
  /** 一趟批量正在走（逐条采纳 / 逐条发），或者别处一趟「一起采纳」正在走：三颗都按不下去。 */
  busy: boolean;
  onAdopt: () => void;
  /** 选中的那几条逐条放弃，点一下就走（作者 2026-10-11），不开框。 */
  onReject: () => void;
};

export function LiveHead({
  open,
  onToggle,
  dialog,
  onDialog,
  batch,
  running,
}: {
  /** 下面那块（计数、多选、队列）开着没有。抬头这一行收不起来。 */
  open: boolean;
  onToggle: () => void;
  dialog: DeckDialog;
  onDialog: (next: DeckDialog) => void;
  /** 多选开着就是选中的那几条；没开是 `null`。 */
  batch: DeckBatch | null;
  /** 卡上一趟批量正在走（多选 ✓ / 重新抽卡）。走着的时候光标那一条的几颗也按不下去。 */
  running: boolean;
}) {
  const session = useSession();
  const nav = session.liveNav;
  const previewing = session.liveActive && nav !== null;
  const scrub = useScrubberHover(previewing);
  if (!previewing || nav === null) return <IdleHead />;

  // 只有一条不出拖动条：没得拖。批阅框开着时也不出——它会盖在框上。
  const scrubbable = nav.total > 1 && dialog === null;
  const scrubbing = scrubbable && scrub.open;
  const tone = headTone(nav.done, nav.status);
  const toneInk = headToneInk(tone);
  const applying = session.liveApplying !== null;

  /*
    ✓✓「一次同意到这一条」（作者 2026-09-27：「✓ 后面再加一个 重叠的 ✓ icon按钮……表示从开始到现在的都一次性同意」）：队列里第 1 处
    到光标停着的这一处（含）之间**还待处理**的那几条，按队列先后逐条采纳；已决策的跳过。「待处理」照队列那一格的状态
    （`liveProgress` 的 `status`，和卡上「待处理 X」同一个口径）。光标没停在哪一处（`at` 是 0）就是一条都没有。
  */
  const rows = session.liveProgress ?? [];
  const checkAllIds = rows
    .slice(0, nav.at)
    .filter((row) => row.status === "pending")
    .map((row) => row.itemId);
  const range = nav.at <= 1 ? "第 1 处" : `第 1–${nav.at} 处`;
  const checkAllTitle =
    checkAllIds.length === 0 ? "这之前没有待处理的了" : `同意${range}里还待处理的 ${checkAllIds.length} 条`;
  const checkAll = () => {
    const ids = checkAllIds;
    const placeOf = (itemId: string) => rows.findIndex((row) => row.itemId === itemId) + 1;
    onDialog(null);
    /*
      同卡上多选 ✓ 那一个入口（`adoptInOrder`）：同一套落定 / 重判 / 冻结 / 停下规矩；进度（「正在应用 3 / 7」）由会话那一层记、画在
      抬头下面。走完跳到下一条待处理的（一条都不剩才停在最后写成那一条的正式页面），**不留话**——跳过去那一下就是回音（作者 2026-09-28：
      「全部完成就消失」）；中途停下跳到停下的那一条，抬头下面换成停下那一句。
    */
    const started = adoptInOrder(session.liveDeckFor, ids, ({ written, stop }) => {
      if (stop === null) return;
      session.setLiveBatchNote(
        batchStopNote({
          lead: "一次同意停在",
          verb: "采纳",
          index: stop.index,
          total: ids.length,
          place: placeOf(ids[stop.index]),
          why: stop.why,
          done: written.length,
        }),
      );
    });
    if (!started) session.setLiveBatchNote("一次同意没开始：这几条此刻采纳不了。");
  };

  return (
    <div
      data-live-head=""
      /*
        一条待处理的都不剩了（`liveNav.done`，和卡上「待处理 X」同一个口径）：这一行换成「完成」那一档的底，退出那一颗成为最醒目的
        （作者 2026-09-27）。撤销一条、AI 又提了新的进了这次队列，就又回到平常的样子。
      */
      data-live-done={nav.done ? "" : undefined}
      // **按光标停着的那一条的状态换底色，不摆状态小签**（作者 2026-09-27，见 `headTone`）。读屏照样知道：下面那一段 `sr-only`。
      data-live-adopted={nav.status === "adopted" ? "" : undefined}
      data-live-tone={tone}
      role="group"
      aria-label="live mode 导航"
      className={LIVE_HEAD_CLASS}
      style={toneInk === null ? undefined : liveHeadInkStyle(toneInk)}
    >
      {/*
        ~~光标停着的那一处要说的一句，摆成一颗小签（`data-live-note`）：已应用 / 已拒绝 / 失败~~——作者 2026-09-27：「不再显示状态小签」，
        状态由这一行的底色说。**读屏照样要知道**：那个词留成一段看不见的文字，屏幕上不占位。直接挂在这一行下面（不进左边那一段）：
        「屏幕上看得见的那几格里没有这几个词」那条判据按这一行的直接子元素数。
      */}
      {nav.note !== null && (
        <span data-live-status="" className="sr-only">
          {nav.note}
        </span>
      )}
      {/* 左边那一段：放不下时自己折行，排在最后的批阅那一组先下去（见文件头）。 */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1">
        <span className="shrink-0 text-[12px] font-medium leading-5 text-[#5b5047]">live mode</span>
        {/*
          「‹ 1/27 ›」（作者 09-26：「1/27 ‹ › 改成 ‹ 1/27 ›」）。**这一格永不折行、也不许被压窄**（`shrink-0 whitespace-nowrap`，1024 档
          那次事故来的口径：真挤的那一下，被压的不该是它）。
        */}
        <span className="flex shrink-0 items-center">
          <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />
          <span
            ref={scrub.countRef}
            data-live-count=""
            onMouseEnter={scrub.enterCount}
            onMouseLeave={scrub.leaveCount}
            className="shrink-0 cursor-default whitespace-nowrap px-0.5 text-[13px] font-medium leading-5 tabular-nums text-[#4d4540]"
          >
            {/*
              **写成 `7/14`**（作者 2026-09-18：「A/B，比如一共14处这是第7处就是7/14」）。没有正在看的那一处时 `at` 是 0，`0/14` 读不通，
              只报总数（`共 14 处` 是一句完整的话）。
            */}
            {nav.at === 0 ? `共 ${nav.total} 处` : `${nav.at}/${nav.total}`}
          </span>
          <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />
        </span>
        <VersionPicker />
        <DeckButtons
          deck={session.liveDeck}
          locked={applying || running}
          dialog={dialog}
          onDialog={(next) => {
            // 开了批阅框就收起 ✓✓ 那一句：框和那一句都在抬头下面，一次只说一件事。
            if (next !== null) session.setLiveBatchNote(null);
            onDialog(next);
          }}
          batch={batch}
          checkAll={{
            count: checkAllIds.length,
            title: checkAllTitle,
            disabled:
              checkAllIds.length === 0 ||
              applying ||
              running ||
              (session.liveDeck?.busy ?? false) ||
              (session.liveDeck?.working ?? null) !== null,
            onClick: checkAll,
          }}
        />
      </div>
      {/* 右边那一段：退出、收起箭头。不参与折行，始终在第一行最右（高度和左边一行对齐）。 */}
      <span className="flex h-5 shrink-0 items-center">
        <button
          type="button"
          aria-label="退出 live mode"
          title="退出 live mode"
          onClick={session.liveExit}
          className={nav.done ? EXIT_BUTTON_DONE_CLASS : EXIT_BUTTON_CLASS}
          style={nav.done ? (exitButtonInkStyle() as CSSProperties) : undefined}
        >
          {nav.done ? "退出" : <Glyph name="exit" />}
        </button>
        <HeadCaret open={open} onToggle={onToggle} />
      </span>
      {scrubbing && (
        <Scrubber at={nav.at} rows={session.liveProgress ?? []} onJump={session.liveJump} hover={scrub} />
      )}
    </div>
  );
}

/**
 * 不在预览时那一行：`live mode` ·「待处理 N 条」/「没有待处理的提议」·「进入」（N = 0 不摆）。
 *
 * N 就是进入预览会排进队列的那几条（`session.livePending`，和算队列同一份：失败的、定位不住的不在里面）。「进入」此刻算队列、落在第一条
 * 上（`session.liveEnter`）。**这一态没有收起箭头**：下面没有东西可收（~~展开后那一句「待处理 N 条」~~ 现在就在这一行上）。
 */
function IdleHead() {
  const session = useSession();
  const pending = session.livePending;
  return (
    <div data-live-head="" className={`${LIVE_HEAD_CLASS} items-center`}>
      <span className="shrink-0 text-[12px] font-medium leading-5 text-[#5b5047]">live mode</span>
      <span
        data-live-panel-idle=""
        className={`min-w-0 flex-1 truncate text-[12px] leading-5 ${pending === 0 ? "text-[#81766d]" : "text-[#5a5149]"}`}
      >
        {pending === 0 ? "没有待处理的提议" : `待处理 ${pending} 条`}
      </span>
      {pending > 0 && (
        <button
          type="button"
          aria-label="进入 live mode"
          title="进入 live mode"
          onClick={session.liveEnter}
          className="shrink-0 rounded-md border border-[#d8cfc4] bg-white px-2 text-[12px] leading-5 text-[#5c554e] transition hover:bg-[#f7f3ec]"
        >
          进入
        </button>
      )}
    </div>
  );
}

/** 收起 / 展开下面那块（计数、多选、队列）。抬头这一行和它上面的按钮收起时照样在、照样能按。 */
function HeadCaret({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? "收起队列" : "展开队列";
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={`${ICON_BUTTON} text-[#a79b8d] transition-colors hover:bg-[#efe8de] hover:text-[#5b5047]`}
    >
      <DrawerCaret open={open} className="text-[11px]" />
    </button>
  );
}

/** 鼠标离开计数和拖动条之后，隔这么久才收起（在两者之间挪过去那一下不收）。 */
export const SCRUB_CLOSE_MS = 250;

type ScrubHover = ReturnType<typeof useScrubberHover>;

/**
 * 拖动条什么时候出、什么时候收（作者 09-26：「hover 在 1/27 上下方出现一个滚动条」）：鼠标停在计数上就出；离开计数和拖动条
 * `SCRUB_CLOSE_MS` 之后收；**拖动期间不收**（拖出去一截、鼠标早离开了计数也照样开着），松手时鼠标不在两者之上才开始计时。
 */
function useScrubberHover(shown: boolean) {
  const [open, setOpen] = useState(false);
  const countRef = useRef<HTMLSpanElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragging = useRef(false);
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = () => {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = null;
      if (!dragging.current) setOpen(false);
    }, SCRUB_CLOSE_MS);
  };
  useEffect(() => cancel, []);
  // 退出 live 时一并收：计数被拿掉的那一下浏览器不报「离开」，留着 `open` 下次进来条会自己弹出来。
  useEffect(() => {
    if (shown) return;
    cancel();
    dragging.current = false;
    setOpen(false);
  }, [shown]);
  return {
    open,
    countRef,
    barRef,
    enterCount: () => {
      cancel();
      setOpen(true);
    },
    leaveCount: () => {
      if (!dragging.current) later();
    },
    enterBar: cancel,
    leaveBar: () => {
      if (!dragging.current) later();
    },
    dragStart: () => {
      dragging.current = true;
      cancel();
    },
    /** 松手：鼠标此刻不在计数、也不在拖动条上，才开始计时收起。 */
    dragEnd: (clientX: number, clientY: number) => {
      dragging.current = false;
      const under = typeof document.elementFromPoint === "function" ? document.elementFromPoint(clientX, clientY) : null;
      const inside = (node: HTMLElement | null) => node !== null && under !== null && node.contains(under);
      if (!inside(countRef.current) && !inside(barRef.current)) later();
    },
  };
}

/** 拖动条多宽、离视口两边至少留多少。 */
const SCRUB_WIDTH = 320;
const SCRUB_MARGIN = 8;

/**
 * 拖动条摆在哪：计数正下方、以计数的中线为轴，左右夹在视口里（协作栏贴着右边，320 宽的条从中线往右伸会出屏）。
 *
 * **只在打开时、窗口变了 / 外面滚了时量**，不跟着计数变：拖到下一条计数从「9/27」变成「10/27」，中线挪几像素，条跟着挪的话格子就在
 * 指针底下换了位置（胶囊那时「定宽、以中线为轴」的同一条理由）。
 */
function scrubPlace(count: HTMLElement | null): { left: number; top: number; width: number } {
  const rect = count?.getBoundingClientRect();
  const width = Math.min(SCRUB_WIDTH, Math.max(window.innerWidth - 2 * SCRUB_MARGIN, 0));
  if (rect === undefined) return { left: SCRUB_MARGIN, top: 0, width };
  const center = rect.left + rect.width / 2;
  const left = Math.min(Math.max(center - width / 2, SCRUB_MARGIN), Math.max(window.innerWidth - SCRUB_MARGIN - width, SCRUB_MARGIN));
  return { left, top: rect.bottom + 4, width };
}

/**
 * 计数下面那条拖动条：一格一条，按章分段（`scrubSegments`：挨着的同一章并成一段，段与段之间留一道细缝），滑块停在当前那一条。
 * 拖动 / 点一下就跳到那一条（`scrubIndexAt`：到每一章章首有轻的吸附和阻尼）；拿到焦点后 ←/→ 一条一条走、Home/End 到头尾。
 * 底下一行小字说当前这一条落在哪一章——章名不往条上挤。
 *
 * **portal 到 `<body>`、`fixed`、`popup` 那一档**（`layers.ts`）：抬头在协作栏那一格里，那一格和它外面几层都 `overflow` 着，贴着抬头
 * 绝对定位会被裁掉；临时弹出、要作者当下处理的东西压着浮窗。~~跟着胶囊那一层走、胶囊整层抬到 `popup`~~——胶囊没了。
 */
function Scrubber({
  at,
  rows,
  onJump,
  hover,
}: {
  at: number;
  rows: readonly LiveProgressRow[];
  onJump: (index: number) => void;
  hover: ScrubHover;
}) {
  const total = rows.length;
  const segments = scrubSegments(rows.map((row) => row.section));
  const starts = segments.map((segment) => segment.start);
  const current = at - 1;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState(() => scrubPlace(hover.countRef.current));
  useLayoutEffect(() => {
    const measure = () => setPlace(scrubPlace(hover.countRef.current));
    window.addEventListener("resize", measure);
    // 捕获阶段：协作栏那一格自己滚（`data-collab-scroll`）也算，计数跟着挪了。
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [hover.countRef]);
  /**
   * 正拖着的那一下：哪根指针、最后跳到了第几条。阻尼按「最后跳到的」算，不按画面上的 `current`——拖得快时画面可能还是上一拍。
   */
  const drag = useRef<{ pointer: number; at: number } | null>(null);
  const indexAt = (clientX: number, from: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (rect === undefined) return from;
    return scrubIndexAt({ x: clientX - rect.left, width: rect.width, total, starts, from });
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // 不 `preventDefault`：按下去照常把焦点给这一条（之后 ←/→ 接着走），选不中字靠 `select-none`。
    event.currentTarget.setPointerCapture?.(event.pointerId);
    hover.dragStart();
    const to = indexAt(event.clientX, current);
    drag.current = { pointer: event.pointerId, at: to };
    onJump(to);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (held === null || held.pointer !== event.pointerId) return;
    const to = indexAt(event.clientX, held.at);
    if (to === held.at) return;
    held.at = to;
    onJump(to);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null || drag.current.pointer !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    hover.dragEnd(event.clientX, event.clientY);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const to =
      event.key === "ArrowLeft"
        ? Math.max(current - 1, 0)
        : event.key === "ArrowRight"
          ? Math.min(current + 1, total - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? total - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    if (to !== current) onJump(to);
  };
  const here = segments.find((segment) => current >= segment.start && current < segment.end) ?? null;
  const label = (section: LiveSection | null) => section?.label ?? "";
  return createPortal(
    <div
      ref={hover.barRef}
      data-live-scrubber=""
      onMouseEnter={hover.enterBar}
      onMouseLeave={hover.leaveBar}
      style={{ left: place.left, top: place.top, width: place.width }}
      className={`fixed ${LAYER.popup} rounded-xl border border-[#dbd0c2] bg-white px-3 pb-1.5 pt-2.5 shadow-[0_10px_28px_rgba(73,58,43,0.18)]`}
    >
      <div
        ref={trackRef}
        data-live-scrubber-track=""
        role="slider"
        tabIndex={0}
        aria-label="拖动切换到第几处"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={Math.max(at, 1)}
        aria-valuetext={at === 0 ? `共 ${total} 处` : `${at}/${total}${here?.section ? ` · ${here.section.label}` : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        className="relative h-5 cursor-pointer touch-none select-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[#e5c9a0]"
      >
        {segments.map((segment) => (
          <span
            key={segment.start}
            data-live-scrub-segment={segment.start}
            title={label(segment.section)}
            className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${
              segment === here ? "bg-[#d8c3a5]" : "bg-[#ece5dc]"
            }`}
            style={{
              // 段与段之间留一道 2px 的细缝：每段左右各让 1px。
              left: `calc(${(segment.start / total) * 100}% + 1px)`,
              width: `calc(${((segment.end - segment.start) / total) * 100}% - 2px)`,
            }}
          />
        ))}
        {current >= 0 && (
          <span
            data-live-scrub-thumb={current}
            aria-hidden
            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#c2a883] bg-white shadow-[0_1px_4px_rgba(73,58,43,0.25)]"
            style={{ left: `${((current + 0.5) / total) * 100}%` }}
          />
        )}
      </div>
      <div className="mt-0.5 flex justify-between gap-2 text-[11px] leading-4 text-[#a0958a]">
        <span data-live-scrub-label="" className="min-w-0 truncate">
          {label(here?.section ?? null)}
        </span>
        <span className="shrink-0 tabular-nums">{at === 0 ? `共 ${total} 处` : `${at}/${total}`}</span>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 「版 1 2」——同一处有好几种改法时，切主界面上画的是哪一版（prd 第 42 行）。
 *
 * 它和「上一处 / 下一处」不是一件事：那两颗换的是**处**，这几颗换的是**同一处的另一种改法**，所以摆在计数旁边、不混进那两颗里。
 * 侧栏那两张卡上「看上一版 / 看新一版」管的是**读**；这里管的是**画**——主界面同一处一次只画一版（作者 09-17 选的）。
 *
 * 只有一版时整格不画（`liveVersions` 回 `null`）：说「第 1 / 1 版」是句废话。写「版 1 2」而不是「第 1 版 第 2 版」是为了窄（胶囊那时
 * 量过：写全要多吃 110 来个像素）；读屏不受影响，每颗按钮的名字仍是「看第 N 版」。
 */
function VersionPicker() {
  const session = useSession();
  const versions = session.liveVersions;
  if (versions === null) return null;
  return (
    <span data-live-versions="" role="group" aria-label="这一处的各版" className="flex shrink-0 items-center gap-0.5">
      <span aria-hidden className="px-0.5 text-[12px] text-[#a0958a]">
        版
      </span>
      {versions.ids.map((itemId, index) => {
        const on = index + 1 === versions.at;
        return (
          <button
            key={itemId}
            type="button"
            aria-pressed={on}
            // 名字里带「第几版」而不只是一个数字：它和左边那句「3/7」挨着，光一个「2」读屏念出来分不出说的是处还是版。
            aria-label={`看第 ${index + 1} 版`}
            onClick={() => session.liveVersionPick(itemId)}
            className={`h-5 min-w-5 rounded-full px-1.5 text-[12px] tabular-nums transition-colors ${
              on ? "bg-[#f2eee8] text-[#4d4540]" : "text-[#a0958a] hover:bg-[#f7f4ef] hover:text-[#5a5149]"
            }`}
          >
            {index + 1}
          </button>
        );
      })}
    </span>
  );
}

/**
 * 前进 / 后退那两颗。**按到头也照样按得下去**，不置灰：按下去算作者接管了本轮（`liveMode.ts` 的 `stepped`——哪怕这一下没地方可去）。
 * 置灰会把那件事悄悄吞掉，作者再也没法用这两颗按钮告诉 live「别抢我的屏幕了」。
 */
function StepButton({ label, glyph, onClick }: { label: string; glyph: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`${ICON_BUTTON} text-[15px] text-[#8d8278] transition-colors hover:bg-[#f2eee8] hover:text-[#5a5149]`}
    >
      {glyph}
    </button>
  );
}

/**
 * 批阅那一组（作者 2026-09-23：「顶栏胶囊也会携带应用、拒绝、基于 xx 修改这种侧边的选项，可以直接在胶囊中进行批阅」；09-26 卡上也要
 * ✓ ✕ ✎ 和多选）。**全书只有这一组**：~~胶囊上一组、卡上「第 i / N 处」那一行又一组~~（2026-10-05 胶囊并进卡里，两份合成这一份）。
 *
 * **每一颗都只是调卡登记上来的入口**（`session.liveDeck`，最终是 `decideCard`），这里不知道怎么应用、怎么放弃。待处理的那一条给「应用」
 * 「放弃」「重新抽卡」（~~「在此基础上修改」~~，作者 2026-10-11）；已应用、撤得回的给「撤销」，已拒绝的也给（作者 2026-10-11，
 * `rejectionUndoable`）。没人登记这一条（`deck` 是 `null`）就只剩 ✓✓（前面还有待处理的时候）。
 *
 * 多选开着时（`batch`）作用于选中的那几条：名字跟着换成「应用选中的 3 条」，一条没选时按不下去；✓✓ 和撤销不摆（见 `DeckBatch`）。
 */
function DeckButtons({
  deck,
  locked: elsewhere,
  dialog,
  onDialog,
  batch,
  checkAll,
}: {
  deck: LiveDeckHandle | null;
  /**
   * 别处一趟批量正在走：会话上一趟「一起采纳」（✓✓ 或多选 ✓，`session.liveApplying`），或卡上多选「重新抽卡」那一趟。那条链跑在头一条
   * 那张卡的面板里，光标这一条的入口常常是另一张卡登记的，`deck.busy` 不知道那边在跑——不拦的话走着的时候几颗还亮着、按得下去。
   */
  locked: boolean;
  dialog: DeckDialog;
  onDialog: (next: DeckDialog) => void;
  batch: DeckBatch | null;
  /** ✓✓「一次同意到这一条」：范围、条数、提示都在抬头那一层算好，这里只摆。 */
  checkAll: { count: number; title: string; disabled: boolean; onClick: () => void };
}) {
  if (batch !== null) {
    const suffix = `选中的 ${batch.count} 条`;
    const off = batch.count === 0 || batch.busy;
    return (
      <span data-live-deck="" role="group" aria-label="批阅选中的几条" className="flex shrink-0 items-center">
        <DeckButton label={`应用${suffix}`} glyph="✓" disabled={off} onClick={batch.onAdopt} />
        {/* 点一下就逐条放弃（作者 2026-10-11）。~~开理由框，理由套到选中的每一条~~。 */}
        <DeckButton label={`放弃${suffix}`} glyph="✕" disabled={off} onClick={batch.onReject} />
        {dialog !== "revise" && (
          <DeckButton label={`重新抽卡${suffix}`} glyph={<Glyph name="reroll" />} disabled={off} onClick={() => onDialog("revise")} />
        )}
      </span>
    );
  }
  const any =
    deck !== null &&
    (deck.adopt !== null || deck.reject !== null || deck.revise !== null || deck.undo !== null || deck.working !== null);
  /*
    光标停着的这一条自己没有可做的（已拒绝的那一条就是这样）时，前面还有待处理的，✓✓ 照样摆出来——它说的是「到这一条为止」，不是
    「这一条」。一条待处理的都没有，这一组就整个不画（一颗灰掉的 ✓✓ 独自站着，是一句没用的话）。
  */
  if (!any && checkAll.count === 0) return null;
  /*
    按下去到落定之间（`deck.working`：这一条正在采纳 / 放弃），那一颗转圈、其余几颗灰掉不能连点（作者 2026-09-28：「点击审批按钮应用时，
    应该有加载动画」）；`busy` 是面板手上另有一件没完（撤回之类），同样都按不下去。
  */
  const locked = elsewhere || (deck !== null && (deck.busy || deck.working !== null));
  return (
    <span data-live-deck="" role="group" aria-label="批阅这一条" className="flex shrink-0 items-center">
      {/* 正在采纳的那一条（`working`）：「应用」照样摆着、转圈——写进作品那一拍它判不成「可应用」，入口是空的，按钮却不该跟着消失。 */}
      {deck !== null && (deck.adopt !== null || deck.working === "adopt") && (
        <DeckButton
          label="应用"
          glyph="✓"
          disabled={locked}
          loading={deck.working === "adopt"}
          onClick={() => deck.adopt?.()}
        />
      )}
      {/*
        紧跟在 ✓ 后面（光标这一条已经有结论、没有 ✓ 时，它就排头一颗）。名字固定（「一次同意到这一条」），悬停提示说范围和条数；一条都
        没有时灰掉，提示「这之前没有待处理的了」。**不弹确认框**（CONTROL 09-27 定：每一条事后都能撤回）。
      */}
      <DeckButton
        label="一次同意到这一条"
        title={checkAll.title}
        glyph={<Glyph name="checkAll" />}
        disabled={checkAll.disabled}
        onClick={checkAll.onClick}
      />
      {/*
        **点一下就放弃**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。~~点了开理由框，框开着时这一颗
        不画，框里那一颗「放弃」才是确认~~（作者 09-23 P2）。
      */}
      {deck !== null && (deck.reject !== null || deck.working === "reject") && (
        <DeckButton
          label="放弃"
          glyph="✕"
          disabled={locked}
          loading={deck.working === "reject"}
          onClick={() => deck.reject?.()}
        />
      )}
      {/*
        「重新抽卡」（作者 2026-10-11：「这个功能也同步到live mode上栏中，笔的icon改为重试的icon」）。~~✎「在此基础上修改」~~。图标是
        一整个顺时针的环（`ui.tsx` 的 `reroll`），和后面那颗「撤销」（往左的钩）一眼分得开——两颗可能同时在这一排上。
      */}
      {deck !== null && deck.revise !== null && dialog !== "revise" && (
        <DeckButton label="重新抽卡" glyph={<Glyph name="reroll" />} disabled={locked} onClick={() => onDialog("revise")} />
      )}
      {deck !== null && deck.undo !== null && (
        // 图标同正文按钮条、大纲工具栏那两颗（`ui.tsx` 的 `undo`）。~~字符 `↶`~~：作者 10-07「换个比例正常一点的」。
        <DeckButton label="撤销" glyph={<Glyph name="undo" />} disabled={locked} onClick={deck.undo} />
      )}
    </span>
  );
}

function DeckButton({
  label,
  title = label,
  glyph,
  disabled,
  loading = false,
  onClick,
}: {
  label: string;
  /** 悬停提示。不给就是名字本身。 */
  title?: string;
  glyph: ReactNode;
  disabled: boolean;
  /** 按下去到落定之间：图标换成转圈（`Spinner`，减少动态效果时是静态的「…」），`aria-busy`。 */
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-busy={loading ? true : undefined}
      title={title}
      disabled={disabled}
      onClick={onClick}
      // 转圈的那一颗也按不下去，但不跟着淡下去：淡了转圈就看不清了。
      className={`${ICON_BUTTON} text-[13px] text-[#6b6157] transition-colors hover:bg-[#f2eee8] hover:text-[#3f372f] disabled:hover:bg-transparent ${loading ? "disabled:opacity-100" : "disabled:opacity-40"}`}
    >
      {loading ? <Spinner /> : glyph}
    </button>
  );
}

/**
 * 「重新抽卡」那一句话（作者 2026-10-11；~~「在此基础上修改」~~）。框里写的是**给 AI 的一句话**（「这段再收一点」），和侧栏卡上那个框
 * 同一种话、同一条发送路（`decideCard` 的 `revise`）。**可以不写**：不写也按得下去，替作者发的那一句在发送路那一头补（`REROLL_DEFAULT`）。
 * ~~没写字发不出去~~。键盘：⌘/Ctrl+Enter 发出去（空着也发），Esc 取消。
 */
export function ReviseBox({ onSend, onCancel }: { onSend: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法选字时的键是给输入法的（`ime.ts`）：选字时按 Esc 是撤掉拼了一半的字，不是收起这个框、丢掉写好的话。
    if (imeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSend(text);
    }
  };
  return (
    <div className="mt-2">
      {/* 抬头同侧栏卡上那个框（CONTROL 2026-10-11 定）。 */}
      <p className="mb-1 text-[12px] font-medium leading-5 text-[#5a5149]">重新抽卡</p>
      <textarea
        aria-label="重新抽卡"
        placeholder="想让它怎么改？可以不写，直接重抽"
        className="w-full rounded-lg border border-[#d8cfc4] bg-white px-2 py-1.5 text-[13px] leading-6 text-[#5a5149]"
        rows={2}
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="mt-1.5 flex gap-2">
        <button
          type="button"
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:opacity-40"
          onClick={() => onSend(text)}
        >
          重新抽卡
        </button>
        <button
          type="button"
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>
  );
}
