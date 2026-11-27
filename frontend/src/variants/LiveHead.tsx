import { useThemeChoice } from "../appearance";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { AUTO_RUNNING_TITLE, useAutoRunning } from "../agent/autoMode";
import { useAskBlocked } from "../agent/roundRunning";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";
import type { LiveDeckHandle } from "../agent/cardDecisions";
import { STILL_SAVING_TITLE, useUnsavedProposalEdits } from "../agent/proposalEdits";
import { LOCKED_PROPOSAL_TITLE } from "../lockView";
import { LAYER } from "../layers";
import { scrubIndexAt, scrubSegments, type LiveSection } from "../liveScrubber";
import { useSession, type LiveProgressRow } from "../session";
import { HISTORY_WORD, inkShade, inkWash, STATUS_WORD, type CardStatus, themedInk } from "../statusWords";
import { DrawerCaret, Glyph, SideArrow, Spinner } from "../ui";
import { imeComposing } from "../ime";
import { DiffViewPicker, useDiffViewOnPage } from "./DiffViewPicker";
import { adoptInOrder, batchStopNote, lockedTitleAmong } from "./liveBatch";
import { useLiveDeckUi } from "./liveDeckUi";

/**
 * live mode 的胶囊条：`TopBar` 底下副标题那一行里、右边那一格正上方的那一整段（`LiveBar`）。在 live 里时是 `live mode` · ‹ n/N › ·
 * 版 · ✓ ✓✓ ✕ 继续抽卡 / 撤销 · 退出，整段按状态上色；不在 live 里、有待处理的时候是「待处理 N 条」+ 进入钮；都没有（或者没进对话）是一行淡字
 * 「目前无待处理」（作者 2026-10-16，~~都没有就空着~~）。
 *
 * 那枚胶囊最早的来历（prd「作者补答」）：「上面有个navigation的胶囊toast，在livemode的时候会显示，可以在这里点击前进后退，或者退出
 * livemode。」~~✎~~（作者 2026-10-11：「笔的icon改为重试的icon」，名字跟着卡上换成「继续抽卡」）。
 *
 * ## 数一个都不在这里算
 *
 * 「n/N」走 `livePosition`（会话那一层递成 `session.liveNav`）。这里**不拿数组下标当处数**：队列中途会插人、作者处理掉的那几条照旧占着
 * 位置，下标和作者看到的「第几处」一旦分家，计数就会在他眼皮底下跳一格。「待处理 N 条」是 `session.livePending`（进入之后排进队列的那一份）。
 *
 * ~~还有一句「还有 N 处没看」走 `liveUnseenCount`~~：作者 2026-09-22 让撤了（「胶囊中还有X 处没看的提示去掉」）。那个数会话里照旧算，
 * 这里不画。
 *
 * ## 它摆在哪
 *
 * 作者 2026-10-14（附截图：绿框框着协作栏 live mode 卡的抬头，红框框着版图那一行右端、右边那一格的正上方）：「进入 live mode 后，live mode
 * 胶囊显示位置改变：从上半栏中的顶栏（见图片绿框位置）移动到此处（见图片红框位置）。」「绿框部分的列表表头的 live mode 改名「提议列表」，仅
 * 保留该标题、右上角的收缩按钮，与下方列表。其它胶囊按钮全部迁移到红框位置。」10-15 又补：「进入 live mode后……现在胶囊条（也就是header
 * 下方那整个副标题条，按照当前右侧边栏的宽度对应切割的部分）变更相应颜色，颜色的部分参照之前的变色情况进行改变。让 live mode 的提示进入、
 * 进入状态与退出状态更醒目。」
 *
 * - **那一行**：`TopBar` 底下副标题那一行（版图那一行）。**三页都常驻**——~~创作页摆进最上面那一行、「已保存」左边~~（10-14 原单）：CONTROL
 *   问创作页怎么办，作者 10-15 选「创作页也常驻这一行」，左边空着；有没有提议、进没进 live mode 都不跳。
 * - **那一段**：那一行切成两截，右边那一截**和右边那一格一样宽**（`--pane-right-width`，`CollabDock` 写的、按窗口夹过的那个数；没换位置时是
 *   协作栏的宽，换过时是右边那一块主体的宽），拖栏宽、换位置都跟着走；左边那一截放版图那几格、在那一截里居中，永远不和这一段相交。
 * - **挂的是 `TopBar`**，本来就在三页外面只挂一份：换页时胶囊条还在、计数不变。
 *
 * 这是胶囊第三次换地方：~~09-20 浮在顶栏底下~~（按窗宽分档，三页抬头的碰撞表在 `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md`）
 * → ~~10-05 并进协作栏那张卡的抬头~~（作者：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里」——那时的理由是协作栏
 * 本来就在三页上、本来就占着自己那一格，「盖住谁、推下谁」两个问题都不存在）→ 10-14 / 10-15 顶上。这一次也不浮：它就是那一行的一截。
 * 代价照实记：创作页从前没有副标题那一行，现在常驻，正文往下让了一行（36px）——作者选的。
 *
 * ~~**协作栏里够不着它的时候**（2026-10-05 核过，只列、没补浮层）：协作栏摊开「历史」目录时卡跟着藏；换过位置、协作栏在中间被拖到
 * 最窄（`centerSqueeze`）时那一格整个 `inert` + 模糊、按不动~~——挪到顶上之后这两种都够得着了：顶栏不随协作栏藏、不被挤小糊上。
 *
 * ## 四种样子
 *
 * 1. 这条对话一条待处理的都没有、也不在 live 里（没进对话也算）：一行淡字「目前无待处理」，不上色、不描胶囊边、没有进入钮（作者 2026-10-16：
 *    「没有待审阅提议或者没有进对话的时候，右上角那个胶囊条就显示类似目前无待处理啊之类的」；~~这一段什么都不画~~）；
 * 2. 不在 live 里、有待处理的：「待处理 N 条」+ 一颗「进入」图标钮，一颗描边的小胶囊，不铺底色；
 * 3. 在 live 里：**整段上色**，配色照抬头那一行那时的换色规矩（`headTone`：已采纳、已拒绝、失效、全部处理完各是自己那一档），只有一处不同——
 *    光标停在待处理那一条上时上金色那一档（`LIVE_ON_COLOR`，CONTROL 10-15 定），~~默认颜色、不跟着换~~；
 * 4. 退出：回到 2 或 1，颜色收回有 300ms 的过渡，`prefers-reduced-motion` 时不动。
 *
 * ## 放不下的时候（`useFold`）
 *
 * 右边那一格拖到最窄是 260（`RIGHT_RANGE.min`）。按钮那一截（`data-live-capsule-slot`）`contain: inline-size`：它多宽只由这一段分给它多少决定，
 * **内容再宽也不撑开**；退出那一颗不在这一截里，永远在最右。放不下就一档一档收（每次画之前量：自然宽 > 那一截的宽就再收一档；那一截宽回来、
 * 够上一档量过的宽就放回一档）：
 *
 * 1. 收 `live mode` 那几个字（~~「轮播中」只剩那个跳动的点~~：作者 10-15 轮播整个拿掉了，见下面「胶囊下面那一格」）；
 * 2. 「版」和批阅那一组（✓ ✓✓ ✕ 继续抽卡 / 撤销）折进一颗「···」，点开在胶囊条下面摊开同一组按钮；
 * 3. ‹ › 也折进去，胶囊条上只剩计数（悬停照样出拖动条）、「···」和退出。
 *
 * 不靠写死的断点：计数几位、有没有「版」、批阅钮有几颗，能放下多少都不一样，浏览器排出来的才算数。jsdom 不排版（宽都是 0），永远是第 0 档。
 * 右边那一格很宽（换过位置，默认半个窗口）时按钮靠左排、退出在最右，底色铺满整段。
 *
 * ## 胶囊下面那一格
 *
 * 胶囊上的按钮引出来的那几样——「继续抽卡」那个框、一趟「一起采纳」的进度「正在应用 3 / 7」、停下那一句、多选批量走完那一句，以及第 2 档
 * 以后「···」摊开的那一组——**贴着胶囊条底下、浮在页面上**（portal 到 `<body>`、`fixed`、`popup` 那一档），左边和胶囊条对齐：不推下面的布局，
 * 也不被哪一层的 `overflow` 裁掉。~~画在卡的抬头下面那一格（`LiveProgressCard` 的 `data-live-strip`）~~，跟着胶囊挪上来。~~「轮播中」放得下，
 * 直接进了胶囊~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」轮播整个拿掉，这一句不再有（补充单一说它跟着胶囊条
 * 走，作废）。拖动条（悬停计数）摆在这一格下面，两样同时开着不叠。
 *
 * ## 退出是两件不同的事
 *
 * 这里的「退出 live mode」关的是**整个 live**（`liveExit`）：收掉 diff、解锁、回普通模式，之后点侧栏的卡照旧是单条预览。右栏抬头那条
 * 横幅上的「退出预览」关的是**手上这一条**（`clearChangePreview`），live 还开着，队列里没看过的照旧排着。两颗按钮不同名，也不是同一件
 * 事，所以都留着。
 *
 * ~~## 一行放不下的时候：协作栏正常宽（316）一行放得下；拖到最窄（260）、换位置后在中间（288）时批阅那一组先折到第二行~~——那是在卡的
 * 抬头里；副标题那一行不能折行（折了就变高），收法换成上面那三档。
 */

/**
 * 胶囊条的形：占满~~副标题那一行里右边那一段~~协作栏最上面那一行（高同那一行，`CollabDock` 的 `data-collab-head`）。四种样子都是这一个形，
 * 不随状态变（换色只换行内的底色，`liveBarColor`）；颜色进出有过渡，减少动态效果时不动。
 *
 * ~~左边一道分隔线对着右边那一格的左沿~~：作者 11-14 批的左侧导航拆了顶栏，这一条挪进协作栏最上面（单子 order-left-rail），左边那条线就是
 * 协作栏自己的边，再画一道成了两道。拿掉 `border-l`，补 `flex-1` 占满那一行（原来是网格的一格，自己就满）。
 */
export const LIVE_BAR_CLASS =
  "flex h-full min-w-0 flex-1 items-center transition-colors duration-300 motion-reduce:transition-none";

/** 在 live 里时那一段的类名（第 3 种样子）：形同上，里面按钮那一截靠左排、退出在最右。换色只换行内底色，这一串不变。 */
export const LIVE_BAR_LIVE_CLASS = `${LIVE_BAR_CLASS} gap-1 pl-3 pr-2`;

/** 按状态换色时那一段的底：那一档墨点色混进白底的几成（同胶囊浮着那时、并进卡里那时的 0.16，`inkWash`，不透明）。 */
export const LIVE_BAR_WASH = 0.16;

/**
 * 在 live 里、光标停在**待处理**那一条上（或者没有光标）时那一段的底。~~待处理是默认颜色、不跟着换~~（作者 09-29）——CONTROL 10-15 定：
 * 胶囊条整段上色是「进没进 live」的样子（作者 10-15：「让 live mode 的提示进入、进入状态与退出状态更醒目」），刚进 live 停在第一条待处理
 * 的上时还是白的，作者看不出进没进。取金色那一档：同「提议列表」里光标那一行的底、版图那一格选中时的下划线是一家，不和已采纳（灰绿）、
 * 已拒绝（灰）、失败（淡红）任何一档撞。写成 `rgb(…)`，同 `inkWash` 交出来的那几档一个写法。
 */
export const LIVE_ON_COLOR = "rgb(243, 230, 207)";

/** 在 live 里时那一段的底色：待处理 / 没有光标是 `LIVE_ON_COLOR`，全部处理完用已采纳那一档，别的档跟同名那一档。 */
export function liveBarColor(tone: HeadTone): string {
  const ink = headToneInk(tone);
  return ink === null ? liveOnColor() : inkWash(ink, LIVE_BAR_WASH);
}

/** `LIVE_ON_COLOR` 按眼前的主题（`statusWords.ts` 的 `themedInk`，主题第 2 段）：默认主题原样是那一串 `rgb(…)`。 */
const LIVE_ON_KEY = "f3e6cf";
function liveOnColor(): string {
  const themed = themedInk(LIVE_ON_KEY);
  return themed.slice(1) === LIVE_ON_KEY ? LIVE_ON_COLOR : themed;
}

/**
 * 「提议列表」那张卡的抬头那一行（`ProposalListHead`）：圆角跟着卡（12px 减 1px 描边）；下面没东西时连底边一起圆。~~胶囊并在这一行里时
 * 这一行按状态换底色~~——胶囊挪到顶上了，这一行只有标题和收起箭头。
 */
export const LIVE_HEAD_CLASS =
  "flex items-start gap-1 rounded-t-[11px] px-2 py-1.5 transition-colors duration-300 last:rounded-b-[11px] motion-reduce:transition-none";

/** 协作栏那张卡的名字（作者 2026-10-14：「绿框部分的列表表头的 live mode 改名「提议列表」」）。卡的 `aria-label` 也是它。 */
export const PROPOSAL_LIST_TITLE = "提议列表";

/**
 * 按光标停着的那一条的状态挑配色（作者 2026-09-27：「显示已同意的条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿」
 * 「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示状态小签」；09-29 起跟墨点色走：「跟，但是待处理的是现在默认颜色，不跟着
 * 换；其他的都跟着变」）：**全部处理完优先**（「可以结束了」）；待处理、没有光标是平常那一枚；其余几档各是自己那一档。平常那一枚在胶囊条上画成
 * 金色那一档（`LIVE_ON_COLOR`，CONTROL 2026-10-15），~~默认颜色、不跟着换~~。
 */
export type HeadTone = "plain" | "done" | Exclude<CardStatus, "pending">;

export function headTone(done: boolean, status: CardStatus | null): HeadTone {
  if (done) return "done";
  if (status === null || status === "pending") return "plain";
  return status;
}

/** 这一套配色取哪一档墨点色；平常那一枚是 `null`。**全部处理完 = 已采纳那一档**，别的档跟同名那一档。 */
export function headToneInk(tone: HeadTone): CardStatus | null {
  if (tone === "plain") return null;
  if (tone === "done") return "adopted";
  return tone;
}

/**
 * 胶囊上一颗图标钮的大小。**20px**（2026-10-05 在协作栏那张卡的抬头里量出来的：卡宽 291、抬头净宽 273，满编一行 269）。挪到顶上之后那
 * 一笔账不再卡着它（窄了按 `useFold` 收），照旧 20px：副标题那一行 36 高，放得下，不撑高。
 */
const ICON_BUTTON = "grid h-5 w-5 shrink-0 place-items-center rounded-full";

/**
 * 「退出 live mode」那一颗。平常是一颗图标钮（`exit` 那扇门）；**全部处理完之后它就是作者下一步该按的那一颗**，换成实心、白字的
 * 「退出」（作者 2026-09-27，胶囊那时就是这样）——那时批阅那一组多半只剩撤销，腾得出两个字的地方。
 *
 * 实心那一份的颜色跟着「完成」走：已采纳墨点色压深四成（`inkShade`，白字对比度 6.4），悬停压深五成。颜色走 CSS 变量
 * （`exitButtonInkStyle`），悬停那一档才接得上。
 */
export const EXIT_BUTTON_CLASS = `${ICON_BUTTON} text-[13px] text-(color:--c-8d8278) transition-colors hover:bg-(color:--c-efe8de) hover:text-(color:--c-4f463d)`;
export const EXIT_BUTTON_DONE_CLASS =
  "shrink-0 rounded-full border border-[var(--exit-ink)] bg-[var(--exit-ink)] px-2 text-[12px] font-medium leading-5 text-white transition-colors hover:border-[var(--exit-ink-hover)] hover:bg-[var(--exit-ink-hover)]";
export const EXIT_INK_SHADE = 0.4;
export const EXIT_INK_SHADE_HOVER = 0.5;

/** 全部处理完时那一颗实心退出钮的两个颜色（`EXIT_BUTTON_DONE_CLASS` 读的那两个变量）。 */
export function exitButtonInkStyle(): Record<"--exit-ink" | "--exit-ink-hover", string> {
  return { "--exit-ink": inkShade("adopted", EXIT_INK_SHADE), "--exit-ink-hover": inkShade("adopted", EXIT_INK_SHADE_HOVER) };
}

/**
 * 开着的那个框：「继续抽卡」那一句话（可以不写）。框画在胶囊下面那一格（~~卡的抬头下面~~），开关在胶囊的「继续抽卡」上。
 * ~~`"reject"`：放弃的理由框，开关在 ✕ 上~~——作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃」，✕ 点一下就放弃。
 */
export type DeckDialog = "revise" | null;

/**
 * 多选开着时（「提议列表」那张卡下面那颗「多选」）：✓ ✕ 继续抽卡作用于选中的那几条，不是光标那一条。✓✓（「到这一条为止」）和撤销
 * （这一条）说的都是光标那一条，多选时不摆。
 */
export type DeckBatch = {
  /** 选中的、此刻还待处理的几条。 */
  count: number;
  /** 一趟批量正在走（逐条采纳 / 逐条发），或者别处一趟「一起采纳」正在走：三颗都按不下去。 */
  busy: boolean;
  /**
   * 选中的里面有一条应用不了（`lockedTitleAmong`，同 ✓✓ 那一句）：「应用选中的 N 条」灰掉、悬停那一句（「已锁定，解锁后才能应用」「只读锁定中，换到
   * 「允许修改」才能应用」）；放弃、继续抽卡照常。都能应用是 `null`。
   */
  lockedTitle: string | null;
  onAdopt: () => void;
  /** 选中的那几条逐条放弃，点一下就走（作者 2026-10-11），不开框。 */
  onReject: () => void;
};

/** 收到第几档（见文件头「放不下的时候」）。 */
export const FOLD_LABEL = 1;
export const FOLD_DECK = 2;
export const FOLD_STEPS = 3;

/**
 * 量着收：每次画之前（layout effect）和那一格 / 胶囊变宽变窄时（`ResizeObserver`，`flushSync` 赶在这一帧画之前）比一次。
 *
 * `need[k]` 记的是上一次停在第 k 档时胶囊的自然宽：放不下就进一档；够得上上一档量过的宽就退一档。内容一变（`key`：第几处、几版、哪几颗
 * 批阅钮、多选开没开……）量过的数作废，从第 0 档重新量——同一帧里接连几次重排，画出来的只有最后那一档。上一档量过的数偏小（内容变宽了
 * 没换 key）时会退回去、放不下、再进来，进来那一下就记下了新数，不来回跳。
 */
function useFold(
  box: RefObject<HTMLElement | null>,
  row: RefObject<HTMLElement | null>,
  key: string,
  max: number,
  mounted: boolean,
): number {
  const [fold, setFold] = useState(0);
  const foldRef = useRef(0);
  foldRef.current = fold;
  const need = useRef<number[]>([]);
  const keyRef = useRef(key);
  const check = () => {
    const room = box.current?.clientWidth ?? 0;
    const width = row.current?.offsetWidth ?? 0;
    const at = foldRef.current;
    if (row.current === null) return at;
    need.current[at] = width;
    if (width > room && at < max) return at + 1;
    const back = at > 0 ? need.current[at - 1] : undefined;
    if (back !== undefined && back <= room) return at - 1;
    return at;
  };
  useLayoutEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      need.current = [];
      if (foldRef.current !== 0) {
        setFold(0);
        return;
      }
    }
    const next = check();
    if (next !== foldRef.current) setFold(next);
  });
  useLayoutEffect(() => {
    if (typeof ResizeObserver !== "function") return;
    if (box.current === null || row.current === null) return;
    const observer = new ResizeObserver(() => {
      const next = check();
      if (next !== foldRef.current) flushSync(() => setFold(next));
    });
    observer.observe(box.current);
    observer.observe(row.current);
    return () => observer.disconnect();
    /*
      两个节点只在 live 里才有（不在 live 里 `LiveBar` 画的是「待处理 N 条」那一种，没有这两格）：跟着 `mounted` 重接。~~挂上时接一次就够：两个
      节点跟着这个组件一起挂、一起卸~~——不对：`LiveBar` 挂上时多半还没进 live，那一下两个都是 null，观察器从来没接上；收档全靠每次重渲那一下量，
      拖栏宽会重渲所以看着好，宽度变了却没重渲（只改 `--pane-right-width` 那个数）就停在原档、按钮被裁（10-15 补第 2、3 档那条 e2e 量出来的）。
    */
  }, [mounted]); // eslint-disable-line react-hooks/exhaustive-deps
  return fold;
}

/** 胶囊下面那一格多宽、离视口两边至少留多少。 */
const BELOW_WIDTH = 320;
const BELOW_MARGIN = 8;

/**
 * 胶囊下面那一格摆在哪：胶囊条底下 6px，**左边和胶囊条的左沿对齐**（按钮都从左边排起，框、进度贴着按钮出来），左右夹在视口里——右边那一格
 * 拖到最窄（260）比这一格窄，往右伸会出屏，就往左让。
 */
function belowPlace(anchor: HTMLElement | null): { left: number; top: number; width: number } {
  const width = Math.min(BELOW_WIDTH, Math.max(window.innerWidth - 2 * BELOW_MARGIN, 0));
  const rect = anchor?.getBoundingClientRect();
  if (rect === undefined) return { left: BELOW_MARGIN, top: 0, width };
  const left = Math.min(Math.max(rect.left + BELOW_MARGIN, BELOW_MARGIN), Math.max(window.innerWidth - BELOW_MARGIN - width, BELOW_MARGIN));
  return { left, top: rect.bottom + 6, width };
}

function useBelowPlace(anchor: RefObject<HTMLElement | null>, shown: boolean) {
  const [place, setPlace] = useState(() => belowPlace(null));
  useLayoutEffect(() => {
    if (!shown) return;
    const measure = () =>
      setPlace((held) => {
        const next = belowPlace(anchor.current);
        return held.left === next.left && held.top === next.top && held.width === next.width ? held : next;
      });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (anchor.current !== null) observer?.observe(anchor.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [shown, anchor]);
  return place;
}

/** 内容的样子，变了就重新量（`useFold` 的 `key`）。 */
function deckShape(deck: LiveDeckHandle | null): string {
  if (deck === null) return "-";
  return (
    [deck.adopt, deck.reject, deck.revise, deck.undo].map((one) => (one === null ? 0 : 1)).join("") +
    (deck.unsaved ? "u" : "") +
    (deck.targetLocked ? `l${deck.lockedTitle ?? ""}` : "") +
    (deck.working ?? "")
  );
}

/**
 * 胶囊条（`TopBar` 底下副标题那一行里、右边那一格正上方那一段，见文件头「它摆在哪」）。四种样子：
 *
 * 1. 这条对话一条待处理的都没有、也不在 live 里（没进对话也算）：一行淡字「目前无待处理」，不上色（`data-live-bar="none"`）；
 * 2. 不在 live 里、有待处理的：「待处理 N 条」+ 一颗「进入」图标钮（`liveEnter`），像在提醒你可以进（`"invite"`）；
 * 3. 在 live 里（点进入的，或者 AI 一轮提议顺势进来的）：**整段上色**（`liveBarColor`），里面是胶囊的全部按钮（`"live"`）；
 * 4. 退出：回到 2 或 1，颜色收回有个过渡（`prefers-reduced-motion` 时不动）。
 */
/**
 * `inline`（第二期 2c，单子 order-tabs 5.2）：摆在输入框上面那一条弹出来的那一栏最上面一格（`ProposalBar`）——胶囊条高 36、宽同那一栏；胶囊下面那一格
 * （继续抽卡的框、正在应用 3 / 7、停下那一句、多选批量那一句、「···」摊开那一组）**排在胶囊条下面**、跟着那一栏滚，~~浮在页面上、贴着胶囊条底下~~
 * （那一栏下面紧接着一串提议，浮着就压在它们上面）。不给是原来的样子（单挂胶囊条的测试）。
 */
export function LiveBar({ inline = false }: { inline?: boolean } = {}) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  const session = useSession();
  const ui = useLiveDeckUi();
  /** 作者在 diff 上改了、还没存上的那几条（`proposalEdits.ts`）：✓✓ 要同意的里头有它，✓✓ 就灰掉。 */
  const unsaved = useUnsavedProposalEdits();
  // diff 三种看法：在 live 里时把作者选的那一档挂到 `<html>` 上（`diffView.css` 按它藏 / 压淡）。三页都挂着这一行，只挂这一份。弹出栏里（`inline`）由外面那一条挂。
  useDiffViewOnPage(!inline);
  const nav = session.liveNav;
  /** 正看着一张已处理的卡当时的改动（卡上 ↗，作者 10-29）：胶囊换成「只能看」那一档（`RecalledBar`）。 */
  const recalled = session.liveActive ? session.liveRecalled : null;
  const previewing = session.liveActive && (nav !== null || recalled !== null);
  const scrub = useScrubberHover(previewing);
  const barRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const belowRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const key =
    nav === null || !previewing || recalled !== null
      ? recalled !== null
        ? `recalled|${recalled.itemId}|${recalled.moved ? 1 : 0}`
        : "off"
      : [nav.at, nav.total, nav.done ? 1 : 0, session.liveVersions?.ids.length ?? 0, deckShape(session.liveDeck), ui.batch === null ? "" : "batch"].join("|");
  const fold = useFold(boxRef, rowRef, key, FOLD_STEPS, previewing);
  const [moreOpen, setMoreOpen] = useState(false);
  const folded = fold >= FOLD_DECK;
  /*
    放得下了（退回第 0、1 档）、或者退出了：「···」那一组跟着收。**放得下了要等一帧再判**：换了一处（`key` 变了）`useFold` 从第 0 档重新量，
    量的那几下 folded 先落到 false 再回到原档，都在这一帧画之前；当场判就把作者正摊开的那一组收了——第 3 档在那一组里按一下 ›，就得再点开
    一次（10-15 补第 2、3 档那条 e2e 量出来的）。真放宽了，下一帧照旧是 false，那时再收。
  */
  useEffect(() => {
    if (!previewing) {
      setMoreOpen(false);
      return;
    }
    if (folded) return;
    const frame = requestAnimationFrame(() => setMoreOpen(false));
    return () => cancelAnimationFrame(frame);
  }, [folded, previewing]);
  const applying = session.liveApplying;
  const checkAllNote = session.liveBatchNote;
  const strip = previewing && (ui.revising || applying !== null || checkAllNote !== null || ui.batchNote !== null);
  const more = previewing && folded && moreOpen;
  const belowShown = strip || more;
  const place = useBelowPlace(barRef, belowShown);
  // 「···」摊开那一组：点外面、按 Esc 收起（同别处弹出来的东西）。
  useEffect(() => {
    if (!more) return;
    const onDown = (event: globalThis.PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null) return;
      if (belowRef.current?.contains(target) || moreRef.current?.contains(target)) return;
      // 「···」里那颗 diff 看法开关点开的那三行挂在 `<body>` 上（`DiffViewPicker`）：点它不算点外面，不然这一组先收、那三行跟着卸掉，点不上。
      if (target instanceof Element && target.closest("[data-diff-view-menu]") !== null) return;
      setMoreOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [more]);

  /** 弹出栏里（`inline`）胶囊条那一行定高 36（同原来协作栏最上面那一行 `h-9`），下面那一格接在它底下。 */
  const row = (bar: ReactNode) => (inline ? <div className="flex h-9 shrink-0">{bar}</div> : bar);

  // 正看着一张已处理的卡当时的改动：只能看那一档（不摆批阅、不摆 ‹ ›，队列里没有它）。
  if (recalled !== null) return row(<RecalledBar barRef={barRef} recalled={recalled} onExit={session.liveExit} />);

  if (!previewing || nav === null) {
    const pending = session.livePending;
    return row(
      <div
        ref={barRef}
        data-live-bar={pending > 0 ? "invite" : "none"}
        className={`${LIVE_BAR_CLASS} px-3`}
      >
        {pending > 0 ? (
          /*
            第 2 种（作者 2026-10-15：「未进入 live mode 前，只要当前对话有未完成提议，胶囊部分即开始显示 待审阅xx条（或者现在提示的文案）字样，
            可以点击 进入 icon 按钮进入 livemode」）：文案照旧是「待处理 N 条」（`livePending`，和进入之后排进队列的同一份）。不铺底色——铺满
            底色是第 3 种「在 live 里」的样子；这一种是一颗描边的小胶囊，一个不跳的点，像在提醒，不像已经进去了。~~在协作栏那张卡的抬头里~~
            （10-14 原单还留在卡里，10-15 补充单挪到这里）。
          */
          <span data-live-invite="" className="flex min-w-0 items-center gap-1.5 rounded-full border border-(color:--c-e3cfae) bg-(color:--c-fdf8ef) py-0.5 pl-2 pr-0.5">
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-(color:--c-c59a62)" />
            <span data-live-pending="" className="min-w-0 truncate whitespace-nowrap text-[12px] leading-5 text-(color:--c-7a5a2e)">
              待处理 {pending} 条
            </span>
            <button
              type="button"
              aria-label="进入审阅提议"
              title="进入审阅提议"
              // 包一层：`liveEnter` 第二期起收一个 `itemId`（落在那一条），直接当 onClick 会把点击事件当成它传进去。
              onClick={() => session.liveEnter()}
              className={`${ICON_BUTTON} text-[13px] text-(color:--c-8b6a3c) transition-colors hover:bg-(color:--c-f3e6cf) hover:text-(color:--c-5b3f17)`}
            >
              <Glyph name="enter" />
            </button>
          </span>
        ) : (
          /*
            第 1 种（作者 2026-10-16：「没有待审阅提议或者没有进对话的时候，右上角那个胶囊条就显示类似目前无待处理啊之类的」）：一行淡字，照作者的话
            「目前无待处理」。和第 2 种一眼分得开：淡一档的字（`#a0958a`，同别处那几个淡标签）、不铺底、不描胶囊边、没有那个点、没有进入钮；不是按钮，
            点了什么都不做、鼠标不变手形（`cursor-default`）。没进对话（`livePending` 是 0）也落在这一种。~~什么都不画~~：那一段空着，看不出是「没有」
            还是「坏了」。
          */
          <span data-live-empty="" className="min-w-0 cursor-default select-none truncate whitespace-nowrap text-[12px] leading-5 text-(color:--c-a0958a)">
            目前无待处理
          </span>
        )}
      </div>,
    );
  }

  // 只有一条不出拖动条：没得拖。批阅框开着时也不出：作者正在框里写字（~~它会盖在框上~~——条现在摆在框底下，不盖，但悬停一下就弹出来照样碍事）。
  const scrubbable = nav.total > 1 && ui.dialog === null;
  const scrubbing = scrubbable && scrub.open;
  const tone = headTone(nav.done, nav.status);
  const locked = applying !== null || ui.running;

  /*
    ✓✓「连同前面的一起同意」（~~「一次同意到这一条」~~，10-29 改名）（作者 2026-09-27：「✓ 后面再加一个 重叠的 ✓ icon按钮……表示从开始到现在的都一次性同意」）：队列里第 1 处
    到光标停着的这一处（含）之间**还待处理**的那几条，按队列先后逐条采纳；已决策的跳过。「待处理」照队列那一格的状态
    （`liveProgress` 的 `status`，和卡上「待处理 X」同一个口径）。光标没停在哪一处（`at` 是 0）就是一条都没有。
  */
  const rows = session.liveProgress ?? [];
  const checkAllIds = rows
    .slice(0, nav.at)
    .filter((row) => row.status === "pending")
    .map((row) => row.itemId);
  const range = nav.at <= 1 ? "第 1 处" : `第 1–${nav.at} 处`;
  /*
    要同意的那几条里有作者在 diff 上改了、字还没存上的：灰掉，悬停说同一句（CONTROL 10-16）。~~按得下去、靠 `adopt()` 里那道兜底停在那一条~~：
    兜底照旧在，但按钮先说清楚，不让作者按了才看见「停在第几条」。
  */
  const checkAllSaving = checkAllIds.some((itemId) => unsaved.has(itemId));
  /*
    锁定（作者 10-21）：要同意的那几条里有动到锁着的东西的（登记表里那一条 `targetLocked`）：同上，灰掉、悬停「已锁定，解锁后才能应用」。按得下去的话
    逐条走到它会停在 `adopt()` 那道兜底上，前面几条照写——作者按的是「一次同意」，看到的是停在第几条。
  */
  const checkAllLockedTitle = lockedTitleAmong(session.liveDeckFor, checkAllIds);
  const checkAllLocked = checkAllLockedTitle !== null;
  const checkAllTitle = checkAllLockedTitle !== null
    ? checkAllLockedTitle
    : checkAllSaving
    ? STILL_SAVING_TITLE
    : checkAllIds.length === 0
      ? "这之前没有待处理的了"
      : `同意${range}里还待处理的 ${checkAllIds.length} 条`;
  const checkAll = () => {
    const ids = checkAllIds;
    const placeOf = (itemId: string) => rows.findIndex((row) => row.itemId === itemId) + 1;
    ui.setDialog(null);
    /*
      同卡上多选 ✓ 那一个入口（`adoptInOrder`）：同一套落定 / 重判 / 冻结 / 停下规矩；进度（「正在应用 3 / 7」）由会话那一层记、画在
      胶囊下面那一格。走完跳到下一条待处理的（一条都不剩才停在最后写成那一条的正式页面），**不留话**——跳过去那一下就是回音（作者
      2026-09-28：「全部完成就消失」）；中途停下跳到停下的那一条，胶囊下面换成停下那一句。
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

  // 第 3 档折进「···」的那一对。
  const steps = (
    <span className="flex shrink-0 items-center">
      <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />
      <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />
    </span>
  );
  const deckButtons = (
    <DeckButtons
      deck={session.liveDeck}
      locked={locked}
      dialog={ui.dialog}
      onDialog={(next) => {
        // 开了批阅框就收起 ✓✓ 那一句：框和那一句都在胶囊下面，一次只说一件事。
        if (next !== null) session.setLiveBatchNote(null);
        ui.setDialog(next);
      }}
      batch={ui.batch}
      checkAll={{
        count: checkAllIds.length,
        title: checkAllTitle,
        disabled:
          checkAllIds.length === 0 ||
          checkAllSaving ||
          checkAllLocked ||
          locked ||
          (session.liveDeck?.busy ?? false) ||
          (session.liveDeck?.working ?? null) !== null,
        onClick: checkAll,
      }}
    />
  );

  const bar = (
    <div
      ref={barRef}
      data-live-bar="live"
      data-live-capsule=""
      /*
        一条待处理的都不剩了（`liveNav.done`，和卡上「待处理 X」同一个口径）：换成「完成」那一档的底，退出那一颗成为最醒目的
        （作者 2026-09-27）。撤销一条、AI 又提了新的进了这次队列，就又回到平常的样子。
      */
      data-live-done={nav.done ? "" : undefined}
      // **按光标停着的那一条的状态换底色，不摆状态小签**（作者 2026-09-27，见 `headTone`）。读屏照样知道：下面那一段 `sr-only`。
      data-live-adopted={nav.status === "adopted" ? "" : undefined}
      data-live-tone={tone}
      data-live-fold={fold}
      role="group"
      aria-label="审阅提议导航"
      /*
        ~~live 自己要求开着「项目设置」框时（落到写作守则那几类，`settingsCategory`），这一行叠在遮罩上面（`LAYER.liveBar`）~~——作者 11-15「设置也做成全局页面吧」：
        设置是一页，没有遮罩要叠。**不带层级**：浮窗压在它上面、它弹出的拖动条压在浮窗上面（`layers.ts`，`float-layers.spec.ts` 守着）——~~一直抬着~~，门槛红在那两条上。
      */
      className={LIVE_BAR_LIVE_CLASS}
      style={{ backgroundColor: liveBarColor(tone) }}
    >
      {/*
        ~~光标停着的那一处要说的一句，摆成一颗小签（`data-live-note`）：已应用 / 已拒绝 / 失败~~——作者 2026-09-27：「不再显示状态小签」，
        状态由底色说。**读屏照样要知道**：那个词留成一段看不见的文字，屏幕上不占位。
      */}
      {nav.note !== null && (
        <span data-live-status="" className="sr-only">
          {nav.note}
        </span>
      )}
      {/*
        左边那一截：多宽由这一段分（`contain: inline-size`），内容不撑它；放不下按 `useFold` 一档一档收（文件头「放不下的时候」）。收到
        最后一档还放不下就裁，不出横向滚动。退出那一颗不在这一截里，永远在最右。
      */}
      <div ref={boxRef} data-live-capsule-slot="" className="flex min-w-0 flex-1 items-center overflow-x-clip [contain:inline-size]">
        <div ref={rowRef} className="flex w-max shrink-0 items-center gap-1">
          {fold < FOLD_LABEL && (
            <span className="shrink-0 pr-0.5 text-[12px] font-medium leading-5 text-(color:--c-5b5047)">审阅提议</span>
          )}
          {/*
            ~~「轮播中」（作者 2026-10-11：「上面proposal轮播可以提示正在轮播中」）：这一轮还在生成、还在自动跟着跳（`session.liveCarousel`）~~——作者
            2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」没有轮播，这一句不再有。
          */}
          {/*
            「‹ 1/27 ›」（作者 09-26：「1/27 ‹ › 改成 ‹ 1/27 ›」）。**计数永不折行、也不许被压窄**（`shrink-0 whitespace-nowrap`，1024 档
            那次事故来的口径：真挤的那一下，被压的不该是它）。收到第 3 档 ‹ › 折进「···」，计数照样在。
          */}
          <span className="flex shrink-0 items-center">
            {fold < FOLD_STEPS && <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />}
            <span
              ref={scrub.countRef}
              data-live-count=""
              onMouseEnter={scrub.enterCount}
              onMouseLeave={scrub.leaveCount}
              className="shrink-0 cursor-default whitespace-nowrap px-0.5 text-[13px] font-medium leading-5 tabular-nums text-(color:--c-4d4540)"
            >
              {/*
                **写成 `7/14`**（作者 2026-09-18：「A/B，比如一共14处这是第7处就是7/14」）。没有正在看的那一处时 `at` 是 0，`0/14` 读不通，
                只报总数（`共 14 处` 是一句完整的话）。
              */}
              {nav.at === 0 ? `共 ${nav.total} 处` : `${nav.at}/${nav.total}`}
            </span>
            {fold < FOLD_STEPS && <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />}
          </span>
          {!folded && <VersionPicker />}
          {!folded && deckButtons}
          {/* diff 怎么看（作者 10-15 第 3 条）：摆在批阅那一组后面，放不下时跟着它们一起折进「···」。 */}
          {!folded && <DiffViewPicker />}
          {folded && (
            <button
              ref={moreRef}
              type="button"
              data-live-more-toggle=""
              aria-expanded={moreOpen}
              aria-label={moreOpen ? "收起批阅按钮" : "展开批阅按钮"}
              title={moreOpen ? "收起批阅按钮" : "展开批阅按钮"}
              onClick={() => setMoreOpen(!moreOpen)}
              className={`${ICON_BUTTON} text-[12px] tracking-tighter text-(color:--c-6b6157) transition-colors hover:bg-(color:--c-f2eee8) hover:text-(color:--c-3f372f) ${moreOpen ? "bg-(color:--c-f2eee8)" : ""}`}
            >
              <Glyph name="more" />
            </button>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-label="退出审阅"
        title="退出审阅"
        onClick={session.liveExit}
        className={nav.done ? EXIT_BUTTON_DONE_CLASS : EXIT_BUTTON_CLASS}
        style={nav.done ? (exitButtonInkStyle() as CSSProperties) : undefined}
      >
        {nav.done ? "退出" : <Glyph name="exit" />}
      </button>
      {belowShown &&
        !inline &&
        createPortal(
          <div
            ref={belowRef}
            data-live-below=""
            style={{ left: place.left, top: place.top, width: place.width }}
            className={`fixed ${LAYER.popup} flex flex-col items-start gap-1.5`}
          >
            {more && (
              <div
                data-live-more=""
                className="flex max-w-full flex-wrap items-center gap-1 rounded-full border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) px-1.5 py-0.5 shadow-[0_8px_22px_var(--c-r73-58-43-0_16)]"
              >
                {fold >= FOLD_STEPS && steps}
                <VersionPicker />
                {deckButtons}
                <DiffViewPicker />
              </div>
            )}
            {strip && (
              <CapsuleStrip
                revising={ui.revising}
                selecting={ui.selecting}
                chosen={ui.chosen.length}
                onSend={ui.sendRevise}
                onCancel={() => ui.setDialog(null)}
                applying={applying}
                checkAllNote={checkAllNote}
                onDismissCheckAll={() => session.setLiveBatchNote(null)}
                batchNote={ui.batchNote}
              />
            )}
          </div>,
          document.body,
        )}
      {scrubbing && (
        <Scrubber
          at={nav.at}
          rows={session.liveProgress ?? []}
          onJump={session.liveJump}
          hover={scrub}
          below={belowShown ? belowRef : null}
        />
      )}
    </div>
  );
  if (!inline) return bar;
  return (
    <div className="flex shrink-0 flex-col">
      {row(bar)}
      {belowShown && (
        <div ref={belowRef} data-live-below="" className="flex flex-col items-start gap-1.5 px-2 pb-2">
          {more && (
            <div
              data-live-more=""
              className="flex max-w-full flex-wrap items-center gap-1 rounded-full border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) px-1.5 py-0.5 shadow-[0_8px_22px_var(--c-r73-58-43-0_16)]"
            >
              {fold >= FOLD_STEPS && steps}
              <VersionPicker />
              {deckButtons}
              <DiffViewPicker />
            </div>
          )}
          {strip && (
            <CapsuleStrip
              revising={ui.revising}
              selecting={ui.selecting}
              chosen={ui.chosen.length}
              onSend={ui.sendRevise}
              onCancel={() => ui.setDialog(null)}
              applying={applying}
              checkAllNote={checkAllNote}
              onDismissCheckAll={() => session.setLiveBatchNote(null)}
              batchNote={ui.batchNote}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 胶囊下面那一格（~~`LiveProgressCard` 里抬头下面那一格~~，作者 2026-10-14 胶囊挪到顶上，这一格跟着走）：「继续抽卡」那个框、一趟「一起
 * 采纳」的进度、停下那一句、多选批量走完那一句。都是胶囊上的按钮引出来的。
 */
function CapsuleStrip({
  revising,
  selecting,
  chosen,
  onSend,
  onCancel,
  applying,
  checkAllNote,
  onDismissCheckAll,
  batchNote,
}: {
  revising: boolean;
  selecting: boolean;
  chosen: number;
  onSend: (text: string) => void;
  onCancel: () => void;
  applying: { done: number; total: number } | null;
  checkAllNote: string | null;
  onDismissCheckAll: () => void;
  batchNote: string | null;
}) {
  return (
    <div
      data-live-strip=""
      className="flex w-full flex-col gap-1.5 rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) px-3 py-2 shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]"
    >
      {revising && (
        <div data-live-deck-dialog="">
          {selecting && (
            <p className="text-[12px] leading-5 text-(color:--c-81766d)">
              这句话会按次序对选中的 {chosen} 条各发一轮，前一轮回完再发下一轮。
            </p>
          )}
          <ReviseBox onSend={onSend} onCancel={onCancel} />
        </div>
      )}
      {/*
        一趟「一起采纳」正在走：转圈 + 「正在应用 3 / 7」（已经写成几条 / 一共几条，每写成一条更新；作者 2026-09-28：「全部应用按钮，
        应该在loading动画（如胶囊下方出现一个正在应用的转圈icon）时显示进度」）；停下时换成停下那一句；全部写成就什么都不留。
      */}
      {applying !== null ? (
        <div data-live-applying="" role="status" className="flex items-center gap-2 text-[12px] leading-5 text-(color:--c-5a5149)">
          <span className="text-[13px] text-(color:--c-8b7a66)">
            <Spinner />
          </span>
          <span data-live-applying-text="">
            正在应用 {applying.done} / {applying.total}
          </span>
        </div>
      ) : (
        checkAllNote !== null && (
          <div data-live-check-all-note="" className="flex items-start gap-2">
            <p className="min-w-0 flex-1 text-[12px] leading-5 text-(color:--c-8b5716)">{checkAllNote}</p>
            <button
              type="button"
              aria-label="收起这句话"
              onClick={onDismissCheckAll}
              className="shrink-0 rounded-full px-1 text-[13px] leading-5 text-(color:--c-a0958a) transition-colors hover:text-(color:--c-5a5149)"
            >
              ×
            </button>
          </div>
        )
      )}
      {batchNote !== null && (
        <p data-live-batch-note="" role="status" className="text-[12px] leading-5 text-(color:--c-8b5716)">
          {batchNote}
        </p>
      )}
    </div>
  );
}

/**
 * 「提议列表」那张卡的抬头那一行（作者 2026-10-14：「绿框部分的列表表头的 live mode 改名「提议列表」，仅保留该标题、右上角的收缩按钮，
 * 与下方列表」）。**进没进 live 都只有标题和收起箭头**：~~`live mode` · ‹ n/N › · 版 · ✓ ✓✓ ✕ 重新抽卡 · 退出 · 收起箭头~~（10-05 胶囊并进
 * 这一行，10-14 挪到顶上，`LiveBar`）；~~不在预览时 `live mode` ·「待处理 N 条」·「进入」~~（10-14 原单还留在这里，10-15 补充单挪到顶上那一段
 * 的第 2 种样子）。
 */
export function ProposalListHead({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div data-live-head="" className={`${LIVE_HEAD_CLASS} items-center`}>
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-5 text-(color:--c-5b5047)">{PROPOSAL_LIST_TITLE}</span>
      <HeadCaret open={open} onToggle={onToggle} />
    </div>
  );
}

/** 收起 / 展开下面那块（计数、多选、队列）。抬头这一行收起时照样在。 */
function HeadCaret({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? "收起队列" : "展开队列";
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={`${ICON_BUTTON} text-(color:--c-a79b8d) transition-colors hover:bg-(color:--c-efe8de) hover:text-(color:--c-5b5047)`}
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
 * 拖动条摆在哪：计数正下方、以计数的中线为轴，左右夹在视口里（胶囊靠右，320 宽的条从中线往右伸会出屏）。胶囊下面那一格开着（框、进度、
 * 「···」那一组）就摆在那一格底下，两样不叠。
 *
 * **只在打开时、窗口变了 / 外面滚了时量**，不跟着计数变：拖到下一条计数从「9/27」变成「10/27」，中线挪几像素，条跟着挪的话格子就在
 * 指针底下换了位置（胶囊那时「定宽、以中线为轴」的同一条理由）。
 */
function scrubPlace(count: HTMLElement | null, below: HTMLElement | null): { left: number; top: number; width: number } {
  const rect = count?.getBoundingClientRect();
  const width = Math.min(SCRUB_WIDTH, Math.max(window.innerWidth - 2 * SCRUB_MARGIN, 0));
  if (rect === undefined) return { left: SCRUB_MARGIN, top: 0, width };
  const center = rect.left + rect.width / 2;
  const left = Math.min(Math.max(center - width / 2, SCRUB_MARGIN), Math.max(window.innerWidth - SCRUB_MARGIN - width, SCRUB_MARGIN));
  const floor = below?.getBoundingClientRect().bottom ?? rect.bottom;
  return { left, top: Math.max(rect.bottom, floor) + 4, width };
}

/**
 * 计数下面那条拖动条：一格一条，按章分段（`scrubSegments`：挨着的同一章并成一段，段与段之间留一道细缝），滑块停在当前那一条。
 * 拖动 / 点一下就跳到那一条（`scrubIndexAt`：到每一章章首有轻的吸附和阻尼）；拿到焦点后 ←/→ 一条一条走、Home/End 到头尾。
 * 底下一行小字说当前这一条落在哪一章——章名不往条上挤。
 *
 * **portal 到 `<body>`、`fixed`、`popup` 那一档**（`layers.ts`）：贴着胶囊绝对定位会被外面哪一层的 `overflow` 裁掉（~~抬头在协作栏
 * 那一格里~~，10-14 挪到顶上，理由照旧）；临时弹出、要作者当下处理的东西压着浮窗。~~跟着胶囊那一层走、胶囊整层抬到 `popup`~~。
 */
function Scrubber({
  at,
  rows,
  onJump,
  hover,
  below,
}: {
  at: number;
  rows: readonly LiveProgressRow[];
  onJump: (index: number) => void;
  hover: ScrubHover;
  /** 胶囊下面那一格（开着时）：条摆在它底下。 */
  below: RefObject<HTMLDivElement | null> | null;
}) {
  const total = rows.length;
  const segments = scrubSegments(rows.map((row) => row.section));
  const starts = segments.map((segment) => segment.start);
  const current = at - 1;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState(() => scrubPlace(hover.countRef.current, below?.current ?? null));
  useLayoutEffect(() => {
    const measure = () => setPlace(scrubPlace(hover.countRef.current, below?.current ?? null));
    measure();
    window.addEventListener("resize", measure);
    // 捕获阶段：哪一层自己滚也算（~~协作栏那一格自己滚，计数跟着挪了~~：计数在顶栏上了，留着无妨）。
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [hover.countRef, below]);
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
      className={`fixed ${LAYER.popup} rounded-xl border border-(color:--c-dbd0c2) bg-white px-3 pb-1.5 pt-2.5 shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]`}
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
        className="relative h-5 cursor-pointer touch-none select-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-e5c9a0)"
      >
        {segments.map((segment) => (
          <span
            key={segment.start}
            data-live-scrub-segment={segment.start}
            title={label(segment.section)}
            className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${
              segment === here ? "bg-(color:--c-d8c3a5)" : "bg-(color:--c-ece5dc)"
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
            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-(color:--c-c2a883) bg-white shadow-[0_1px_4px_var(--c-r73-58-43-0_25)]"
            style={{ left: `${((current + 0.5) / total) * 100}%` }}
          />
        )}
      </div>
      <div className="mt-0.5 flex justify-between gap-2 text-[11px] leading-4 text-(color:--c-a0958a)">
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
 * 「版本 ‹ 2/3 ›」（~~「版 1 2」~~，作者 10-28 起叫版本）——同一处有好几个版本时，切主界面上画的是哪一版（prd 第 42 行）。
 *
 * 它和「上一处 / 下一处」不是一件事：那两颗换的是**处**，这两颗换的是**同一处的另一个版本**，所以摆在计数旁边、不混进那两颗里。
 * 侧栏那张卡组翻的是同一份（会话里 `versionShown`）；主界面同一处一次只画一版（作者 09-17 选的）。
 *
 * 只有一版时整格不画（`liveVersions` 回 `null`）：说「第 1 / 1 版」是句废话。读屏念的是每颗按钮的名字「看第 N 版」。
 */
function VersionPicker() {
  const session = useSession();
  const versions = session.liveVersions;
  if (versions === null) return null;
  /*
    「版本 ‹ 2/3 ›」（作者 10-28：「新版本与旧版本是并行的……改名叫版本1、版本2」；单子 order-fe-reroll-version-deck 第 6 条）：和卡上那张卡组同一份
    状态——这里换一版，卡组跟着翻（`liveVersionPick` 写会话里那一份）。~~「版 1 2」一版一颗~~：卡上是左右翻，这里同一个样子、小一号，提示色那一档同卡上。
    箭头同卡组那一对，画的（`SideArrow`，返修 fix2：「调整 <> 和 文本的高度，现在高度没有对齐」；~~字符「‹」「›」~~），和字在一条中线上。
  */
  const prev = versions.at >= 2 ? versions.ids[versions.at - 2] : null;
  const next = versions.at < versions.ids.length ? versions.ids[versions.at] : null;
  return (
    <span
      data-live-versions=""
      role="group"
      aria-label="这一处的几个版本"
      // 胶囊条上一格一格的宽是量过的（放不下按 `useFold` 收）：这一格和从前「版 1 2」差不多宽，字小一号、两颗 18px，不把批阅那一组挤进「···」。
      className="flex h-5 shrink-0 items-center rounded-full bg-(color:--c-fbf0d9) pl-1.5 text-(color:--c-8b5716) shadow-[inset_0_0_0_1px_var(--c-efdcbc)]"
    >
      <span aria-hidden className="text-[11px] leading-none">
        版本
      </span>
      <button
        type="button"
        // 名字里带「第几版」：它和左边那句「3/7」挨着，光一个「‹」读屏念出来分不出说的是处还是版。
        aria-label={prev === null ? "已经是第一版" : `看第 ${versions.at - 1} 版`}
        disabled={prev === null}
        onClick={() => prev !== null && session.liveVersionPick(prev)}
        className="grid h-5 w-[18px] place-items-center rounded-full transition hover:bg-(color:--c-f3e2bf) disabled:opacity-30 disabled:hover:bg-transparent"
      >
        <SideArrow to="left" className="h-3 w-3" />
      </button>
      {/*
        只有数字和斜杠：墨落在基线到大写高那一截，比行框的中线低——e2e 量出来比两边箭头低 1.08px（卡组那一句带着「版本」两个汉字，墨撑满整个字身，不偏）。
        往上提 1px，三样的竖直中心差到 0.1px 以内（返修 fix2 判据 ≤ 1px）。
      */}
      <span data-live-versions-at="" className="-translate-y-px text-[11px] font-semibold leading-none tabular-nums">
        {versions.at}/{versions.total}
      </span>
      <button
        type="button"
        aria-label={next === null ? "已经是最后一版" : `看第 ${versions.at + 1} 版`}
        disabled={next === null}
        onClick={() => next !== null && session.liveVersionPick(next)}
        className="grid h-5 w-[18px] place-items-center rounded-full transition hover:bg-(color:--c-f3e2bf) disabled:opacity-30 disabled:hover:bg-transparent"
      >
        <SideArrow to="right" className="h-3 w-3" />
      </button>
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
      className={`${ICON_BUTTON} text-[15px] text-(color:--c-8d8278) transition-colors hover:bg-(color:--c-f2eee8) hover:text-(color:--c-5a5149)`}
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
 * 「放弃」「继续抽卡」（~~「在此基础上修改」~~，作者 2026-10-11）；已应用、撤得回的给「撤销」，已拒绝的也给（作者 2026-10-11，
 * `rejectionUndoable`）。没人登记这一条（`deck` 是 `null`）就只剩 ✓✓（前面还有待处理的时候）。
 *
 * 多选开着时（`batch`）作用于选中的那几条：名字跟着换成「应用选中的 3 条」，一条没选时按不下去；✓✓ 和撤销不摆（见 `DeckBatch`）。
 */
/**
 * 已处理的卡 ↗ 进来时胶囊上那一句（作者 10-29）：「历史修改 · 已采纳」。状态词同卡上那颗 badge（`STATUS_WORD`）。~~「已采纳 · 当时的改动」/「已拒绝 · 当时提的」~~
 * ——作者 10-29：「正在看这一条当时的改动太拗口了：正在查看历史修改 即可」，CONTROL 照这一句定。
 */
export function recalledLabel(outcome: Exclude<CardStatus, "pending" | "failed">): string {
  return `${HISTORY_WORD} · ${STATUS_WORD[outcome]}`;
}

/** 今天的章里那一处后来改过、找不到了，照当时的画、位置是当时的（`LiveThen.moved`）。 */
export const RECALLED_MOVED_NOTE = "这里后来又改过，显示的是当时的位置";

/**
 * 正看着一张**已处理**的卡当时的改动（卡上 ↗，作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」）：胶囊条还是 live 那一段
 * （同一个形、按它的结论换底色，同光标停在已处理那一条上），**只能看**——不摆 ✓ ✕、撤回、继续抽卡，也不摆 ‹ › 和「第几处」（它不在这一次要批阅的
 * 那一队里）。左边说它是哪一档、画的是什么（`recalledLabel`；位置是当时的那一句在正文抬头下面那一行，悬停这一句也看得到）；diff 怎么看照旧能换；
 * 退出在最右，同平常那一颗（退出以后回到点 ↗ 之前那一处）。
 */
function RecalledBar({
  barRef,
  recalled,
  onExit,
}: {
  barRef: RefObject<HTMLDivElement | null>;
  recalled: { outcome: Exclude<CardStatus, "pending" | "failed">; moved: boolean };
  onExit: () => void;
  // ~~`raised`：live 要求开着「项目设置」框时叠在遮罩上面~~——设置是一页（作者 11-15），没有遮罩。
}) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  const tone = headTone(false, recalled.outcome);
  return (
    <div
      ref={barRef}
      data-live-bar="live"
      data-live-capsule=""
      data-live-recalled={recalled.outcome}
      data-live-tone={tone}
      role="group"
      aria-label="审阅提议导航"
      className={LIVE_BAR_LIVE_CLASS}
      style={{ backgroundColor: liveBarColor(tone) }}
    >
      <div data-live-capsule-slot="" className="flex min-w-0 flex-1 items-center overflow-x-clip [contain:inline-size]">
        <div className="flex w-max shrink-0 items-center gap-1.5">
          <span className="shrink-0 pr-0.5 text-[12px] font-medium leading-5 text-(color:--c-5b5047)">审阅提议</span>
          {/*
            位置是当时的那一句（`RECALLED_MOVED_NOTE`）不摆在这一段：这一段窄（协作栏那么宽），摆上去被裁成半句（10-29 e2e 截图量到的）。它说在正文抬头下面那一行
            （`VariantAWrite` 的预览说明，主界面上「旁边一句」），悬停这一句也看得到。
          */}
          <span
            data-live-recalled-label=""
            title={recalled.moved ? `${recalledLabel(recalled.outcome)}。${RECALLED_MOVED_NOTE}` : undefined}
            className="shrink-0 whitespace-nowrap text-[12px] font-medium leading-5 text-(color:--c-4d4540)"
          >
            {recalledLabel(recalled.outcome)}
          </span>
          <DiffViewPicker />
        </div>
      </div>
      <button type="button" aria-label="退出审阅" title="退出审阅" onClick={onExit} className={EXIT_BUTTON_CLASS}>
        <Glyph name="exit" />
      </button>
    </div>
  );
}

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
   * 别处一趟批量正在走：会话上一趟「一起采纳」（✓✓ 或多选 ✓，`session.liveApplying`），或卡上多选「继续抽卡」那一趟。那条链跑在头一条
   * 那张卡的面板里，光标这一条的入口常常是另一张卡登记的，`deck.busy` 不知道那边在跑——不拦的话走着的时候几颗还亮着、按得下去。
   */
  locked: boolean;
  dialog: DeckDialog;
  onDialog: (next: DeckDialog) => void;
  batch: DeckBatch | null;
  /** ✓✓「连同前面的一起同意」（~~「一次同意到这一条」~~，10-29 改名）：范围、条数、提示都在抬头那一层算好，这里只摆。 */
  checkAll: { count: number; title: string; disabled: boolean; onClick: () => void };
}) {
  // 「继续抽卡」会往对话里再发一轮：有一轮还在回答时灰掉、说「这一轮还没说完」（EXP-BATCH3 单 13 · U1，`roundRunning.ts`）。全自动那一句照旧由 `DeckButton` 说。
  const rerollBlocked = useAskBlocked("继续抽卡");
  if (batch !== null) {
    const suffix = `选中的 ${batch.count} 条`;
    const off = batch.count === 0 || batch.busy;
    return (
      <span data-live-deck="" role="group" aria-label="批阅选中的几条" className="flex shrink-0 items-center">
        <DeckButton
          label={`应用${suffix}`}
          title={batch.lockedTitle ?? undefined}
          glyph="✓"
          disabled={off || batch.lockedTitle !== null}
          onClick={batch.onAdopt}
        />
        {/* 点一下就逐条放弃（作者 2026-10-11）。~~开理由框，理由套到选中的每一条~~。图标是垃圾箱（作者 11-05；~~字符 ✕~~），同下面那一颗。 */}
        <DeckButton label={`放弃${suffix}`} glyph={<Glyph name="trash" />} disabled={off} onClick={batch.onReject} />
        {dialog !== "revise" && (
          <DeckButton
            label={`继续抽卡${suffix}`}
            title={rerollBlocked ?? undefined}
            glyph={<Glyph name="reroll" />}
            disabled={off || rerollBlocked !== null}
            onClick={() => onDialog("revise")}
          />
        )}
      </span>
    );
  }
  const any =
    deck !== null &&
    (deck.adopt !== null ||
      deck.unsaved ||
      deck.targetLocked ||
      deck.reject !== null ||
      deck.revise !== null ||
      deck.undo !== null ||
      deck.working !== null);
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
    // ~~「批阅这一条」~~（作者 10-29 文案自查，CONTROL 定）
    <span data-live-deck="" role="group" aria-label="批阅" className="flex shrink-0 items-center">
      {/*
        正在采纳的那一条（`working`）：「应用」照样摆着、转圈——写进作品那一拍它判不成「可应用」，入口是空的，按钮却不该跟着消失。
        作者改的字还没存上（`unsaved`）：同样摆着，灰掉、悬停说为什么，和卡上那颗一样（CONTROL 10-16；~~不摆~~：一边打字一边忽隐忽现）。
      */}
      {deck !== null && (deck.adopt !== null || deck.unsaved || deck.targetLocked || deck.working === "adopt") && (
        <DeckButton
          label="应用"
          title={deck.targetLocked ? (deck.lockedTitle ?? LOCKED_PROPOSAL_TITLE) : deck.unsaved ? STILL_SAVING_TITLE : undefined}
          glyph="✓"
          disabled={locked || deck.unsaved || deck.targetLocked}
          loading={deck.working === "adopt"}
          onClick={() => deck.adopt?.()}
        />
      )}
      {/*
        紧跟在 ✓ 后面（光标这一条已经有结论、没有 ✓ 时，它就排头一颗）。名字固定（「连同前面的一起同意」（~~「一次同意到这一条」~~，10-29 改名）），悬停提示说范围和条数；一条都
        没有时灰掉，提示「这之前没有待处理的了」。**不弹确认框**（CONTROL 09-27 定：每一条事后都能撤回）。
      */}
      <DeckButton
        // ~~「一次同意到这一条」~~（作者 10-29 文案自查，CONTROL 定：「连同前面的一起同意」）
        label="连同前面的一起同意"
        title={checkAll.title}
        glyph={<Glyph name="checkAll" />}
        disabled={checkAll.disabled}
        onClick={checkAll.onClick}
      />
      {/*
        **点一下就放弃**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。~~点了开理由框，框开着时这一颗
        不画，框里那一颗「放弃」才是确认~~（作者 09-23 P2）。图标是垃圾箱（作者 11-05：「放弃加上垃圾箱icon」；~~字符 ✕~~），同卡上那一颗。
      */}
      {deck !== null && (deck.reject !== null || deck.working === "reject") && (
        <DeckButton
          label="放弃"
          glyph={<Glyph name="trash" />}
          disabled={locked}
          loading={deck.working === "reject"}
          onClick={() => deck.reject?.()}
        />
      )}
      {/*
        「继续抽卡」（作者 2026-10-11：「这个功能也同步到live mode上栏中，笔的icon改为重试的icon」）。~~✎「在此基础上修改」~~。图标是
        一整个顺时针的环（`ui.tsx` 的 `reroll`），和后面那颗「撤销」（往左的钩）一眼分得开——两颗可能同时在这一排上。
      */}
      {deck !== null && deck.revise !== null && dialog !== "revise" && (
        <DeckButton
          label="继续抽卡"
          title={rerollBlocked ?? undefined}
          glyph={<Glyph name="reroll" />}
          disabled={locked || rerollBlocked !== null}
          onClick={() => onDialog("revise")}
        />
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
  /*
    自动模式在跑（作者 10-21「运行期间用户不能干预」）：胶囊上这一排（应用、一次同意、放弃、继续抽卡、撤销，多选那一组同样）都灰掉，悬停说怎么停。
    替身拍板走的是登记表里那只手，不经过这几颗。转圈的那一颗照转（替身正在按的那一条）。
  */
  const autoRunning = useAutoRunning();
  // 这一页只能看（单子 order-fix-readonly-import）：这一排都是写（应用、放弃、改、撤销、继续抽卡），同自动模式在跑那样灰掉、说那一句。
  const elsewhere = useBookElsewhere();
  return (
    <button
      type="button"
      aria-label={label}
      aria-busy={loading ? true : undefined}
      title={elsewhere ? elsewhereStep(label) : autoRunning ? AUTO_RUNNING_TITLE : title}
      disabled={disabled || autoRunning || elsewhere}
      onClick={onClick}
      // 转圈的那一颗也按不下去，但不跟着淡下去：淡了转圈就看不清了。
      className={`${ICON_BUTTON} text-[13px] text-(color:--c-6b6157) transition-colors hover:bg-(color:--c-f2eee8) hover:text-(color:--c-3f372f) disabled:hover:bg-transparent ${loading ? "disabled:opacity-100" : "disabled:opacity-40"}`}
    >
      {loading ? <Spinner /> : glyph}
    </button>
  );
}

/**
 * 「继续抽卡」那一句话（作者 2026-10-11；~~「在此基础上修改」~~）。框里写的是**给 AI 的一句话**（「这段再收一点」），和侧栏卡上那个框
 * 同一种话、同一条发送路（`decideCard` 的 `revise`）。**可以不写**：不写也按得下去，替作者发的那一句在发送路那一头补（`REROLL_DEFAULT`）。
 * ~~没写字发不出去~~。键盘：⌘/Ctrl+Enter 发出去（空着也发），Esc 取消。
 */
export function ReviseBox({ onSend, onCancel }: { onSend: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  /* 框开着的时候对话里又跑起了一轮：发出去那一颗灰掉、⌘Enter 不发（EXP-BATCH3 单 13 · U1）。框里的字留着，说完了照样发得出去。 */
  const blocked = useAskBlocked("继续抽卡");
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
      if (blocked === null) onSend(text);
    }
  };
  return (
    <div className="mt-2">
      {/* 抬头同侧栏卡上那个框（CONTROL 2026-10-11 定）。 */}
      <p className="mb-1 text-[12px] font-medium leading-5 text-(color:--c-5a5149)">继续抽卡</p>
      <textarea
        aria-label="继续抽卡"
        placeholder="想让它怎么改？可以不写，直接再抽一版"
        className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1.5 text-[13px] leading-6 text-(color:--c-5a5149)"
        rows={2}
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="mt-1.5 flex gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:opacity-40"
          data-revise-send=""
          disabled={blocked !== null}
          title={blocked ?? undefined}
          onClick={() => onSend(text)}
        >
          {/* 重试图标（作者 11-05：「所有的继续抽卡都加上重试icon」），同胶囊上、卡上那几颗。 */}
          <Glyph name="reroll" />
          继续抽卡
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          onClick={onCancel}
        >
          {/* 画的 ✕，同卡上那个框里的「取消」（作者 11-05）。 */}
          <Glyph name="statusRejected" />
          取消
        </button>
      </div>
    </div>
  );
}
