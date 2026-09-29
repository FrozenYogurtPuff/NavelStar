import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { RejectNote } from "../agent/RejectNote";
import type { LiveDeckHandle } from "../agent/cardDecisions";
import { scrubIndexAt, scrubSegments, type LiveSection } from "../liveScrubber";
import { useSession, type LiveProgressRow } from "../session";
import { Glyph, Spinner } from "../ui";
import { adoptInOrder, batchStopNote } from "./liveBatch";
import type { CardStatus } from "../statusWords";
import {
  CAPSULE_BODY_CLASS,
  CAPSULE_INK_BODY_CLASS,
  capsuleInkStyle,
  capsuleShellClass,
  EXIT_BUTTON_CLASS,
  EXIT_BUTTON_DONE_CLASS,
  exitButtonInkStyle,
  FLOAT_MIN_WIDTH,
} from "./liveCapsuleLayout";

/**
 * live mode 那枚 navigation 胶囊：**第几处 · 上一处 / 下一处 · 退出**。
 *
 * 作者原话（prd「作者补答」）：「上面有个navigation的胶囊toast，在livemode的时候会
 * 显示，可以在这里点击前进后退，或者退出livemode。」
 *
 * ## 数一个都不在这里算
 *
 * 「n/N」走 `livePosition`（会话那一层递成 `session.liveNav`）。这里**不拿数组下标当处数**：
 * 队列中途会插人、作者处理掉的那几条照旧占着位置，下标和作者看到的「第几处」一旦分家，
 * 胶囊就会在他眼皮底下跳一格。
 *
 * ~~还有一句「还有 N 处没看」走 `liveUnseenCount`~~：作者 2026-09-22 让撤了（「胶囊中还有
 * X 处没看的提示去掉」）。那个数会话里照旧算，这里不画。
 *
 * ## 它摆在哪
 *
 * **三页外面只挂一份**，在 `VariantA.tsx` 的 `Workbench` 里、`TopBar` 底下、各页自己
 * 那一屏上头（和底栏同一个道理，见 `CollabDock.tsx`）。
 *
 * 2026-09-18 之前它挂在创作页里（章抬头和正文之间）。~~29 类提议里有 **12 类**落在故事
 * 计划 / 世界观（计划节点四类、时刻四类、卡面两类、关系卡两类）~~——这个数 2026-09-20 复现不出来（按 live 落点数到 15，按只算设定卡那一栏数到 13），先去掉；要用这个数的地方请当场数。
 * 落在那两页的那些类跳过去之后，屏幕上就没有「n/N」、点不到前进后退了——而 live mode
 * 的全部意思就是跨页跳。真浏览器截图逐类看过，记在
 * `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md`。
 *
 * 挂在这一层之后，「三页一致」是**结构上的**，不是三处各摆一枚再靠判据去比：只有一个
 * 挂点、一份 `session.liveNav`。要在某一页上单独改它的样子，就得先把它拆成三份——那件
 * 事本身会在 review 里被看见。
 *
 * ## 它为什么不是一条浮层
 *
 * 作者说的是「navigation的胶囊toast」，头一版照着做了：和底部协作栏同一层
 * （`CollabDock` 那个根）、同一列、绝对定位浮在上面。**在真 chromium 里看了一眼就
 * 推翻了**，两次都压着东西：
 *
 * - `top-0` 压在顶栏上，正好盖住「创作 / 故事计划 / 世界观」那三颗；
 * - 落到顶栏底下（`top-[69px]`）之后，1440 档下它停在章抬头那一行的空白处，看着挺好；
 *   **1024 档下那一行没有空位**——面包屑在左、「自动保存 · 本章历史」在右，中间那点
 *   距离不够 264px，胶囊把「自动保存」整个盖住了（截图与逐元素量的结果见交付记录）。
 *
 * 所以改成**在正文上方自己占一行**，摆在章抬头和正文之间。这样「挡不挡正文」不再是
 * 一个要靠量才知道的问题：它根本不叠在任何东西上面，窄到多少都一样。代价是 live 亮着
 * 的时候正文往下让 40 来个像素——只在亮着的时候让，退出就还回去。
 *
 * 底栏那一条能浮得住是因为它下面**本来就是空的**（各滚动区自己留了 `--collab-dock-space`
 * 那么高的余量）；顶上没有这样一段余量，硬浮就是盖字。~~要真做成浮的，得先给三页顶部
 * 各留一段余量——那是 L4 起胶囊上另外两页时一起算的账，不在这一单里。~~
 *
 * ~~**2026-09-18 起了另外两页，这笔账的结论是「不浮」**~~——**2026-09-20 作者推翻了它**：
 * 「live mode 的胶囊仍然占高度，我希望它不改变原有的界面，是在上方float出现的，现在会
 * 将整体布局往下移动。」
 *
 * 新的结论是**按窗宽分档**（CONTROL 2026-09-20 裁的 D 案）：够宽就浮，窄了退回占一行。
 * 理由是作者抱怨的是「整体布局被往下推」，而这个毛病**只在宽屏上真正困扰他**（他发来的
 * 截图都是宽屏）；窄窗口退回今天的行为不是退步——今天那样本来就能用，不是坏的。
 *
 * 另外三条各自被否掉的理由，一并记下，省得下一个人再试一遍：
 *
 * - **把胶囊收窄到塞进空隙**：空隙随章名变长而缩小，等于把一个保证换成一个赌；
 * - **按空隙动态决定浮不浮**：换页会跳，正是 2026-09-18 否掉浮层的那条理由；
 * - **让创作页那一组横向让位**：仍然是「live 一亮，抬头就换个位置」，只是方向从竖的
 *   换成横的。
 *
 * 阈值怎么来的、量到什么，见下面 `FLOAT_MIN_WIDTH`。**「浮低一点、躲进抬头下面那条空带」
 * 这条路先被排除了**：空带只有创作 12px / 故事计划 1px / 世界观 2px（2026-09-20 量的），
 * 而胶囊高 34px（2026-09-20 抬到 40px 之后更塞不下），三页都塞不下。
 *
 * ## 退出是两件不同的事
 *
 * 这里的「退出 live mode」关的是**整个 live**（`liveExit`）：收掉 diff、解锁、回普通
 * 模式，之后点侧栏的卡照旧是今天那样的单条预览。右栏抬头那条横幅上的「退出预览」关的
 * 是**手上这一条**（`clearChangePreview`），live 还开着，队列里没看过的照旧排着。两颗
 * 按钮不同名，也不是同一件事，所以都留着。
 */

/**
 * 这一刻够不够宽。
 *
 * 认 `window.innerWidth` 而不是 CSS 断点：这一层要按宽度**换一种布局**（占位 / 不占位），
 * 不只是换个样子，而那件事 React 这边得知道。
 */
function useWideEnough(): boolean {
  const [wide, setWide] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= FLOAT_MIN_WIDTH,
  );
  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= FLOAT_MIN_WIDTH);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return wide;
}

export function LiveCapsule() {
  const session = useSession();
  const nav = session.liveNav;
  const floats = useWideEnough();
  /** 胶囊下面开着的是哪一个框（放弃的理由 / 在此基础上修改）。 */
  const [opened, setOpened] = useState<DeckOpened>(null);
  // 光标挪到别的那一处，框跟着收：它说的是上一处，留着会把话记到另一张卡上。
  const cursorItem = session.liveDeck?.itemId ?? null;
  const at = nav?.at ?? 0;
  useEffect(() => setOpened(null), [cursorItem, at]);
  /*
    ~~✓✓ 那一句、那一趟走没走完，胶囊自己记（`checkAllNote` / `checkAllRunning`）~~：live 面板多选 ✓ 的进度也画在胶囊下面（作者
    2026-09-28），两路共用会话上那一份——正在走的进度 `session.liveApplying`、停下那一句 `session.liveBatchNote`。那一句**不跟着光标收**：
    停下会跳到停下的那一条，光标会挪——跟着收的话那一句一出来就没了。作者自己收（×）、下一趟开跑、退出 live 时才没。
  */
  const batchNote = session.liveBatchNote;
  const applying = session.liveApplying;
  const scrub = useScrubberHover(session.liveActive && nav !== null);
  if (!session.liveActive || nav === null) return null;
  // 只有一条不出拖动条：没得拖。批阅框开着时也不出——它和框摆在同一块地方。
  const scrubbable = nav.total > 1 && opened === null;
  const scrubbing = scrubbable && scrub.open;
  /*
    胶囊底下此刻弹着东西没有：批阅框（`DeckDialog` 自己那一道：有人登记、开着一个）、拖动条、进度 / 停下那一句。弹着就整层抬到 `popup`，
    压着浮窗（`capsuleShellClass`，CONTROL 09-30：浮窗在胶囊上面，但在所有临时弹出的东西下面）。下面画不画它们用的就是这几个。
  */
  const raised = (session.liveDeck !== null && opened !== null) || scrubbing || applying !== null || batchNote !== null;
  const tone = capsuleTone(nav.done, nav.status);
  const toneInk = capsuleToneInk(tone);

  /*
    ✓✓「一次同意到这一条」（作者 2026-09-27：「✓ 后面再加一个 重叠的 ✓ icon按钮……表示从开始到现在的都一次性同意」）：队列里第 1 处
    到光标停着的这一处（含）之间**还待处理**的那几条，按队列先后逐条采纳；已决策的跳过。「待处理」照队列那一格的状态
    （`liveProgress` 的 `status`，和面板「待处理 X」同一个口径）。光标没停在哪一处（`at` 是 0）就是一条都没有。
  */
  const rows = session.liveProgress ?? [];
  const upTo = rows.slice(0, nav.at);
  const checkAllIds = upTo.filter((row) => row.status === "pending").map((row) => row.itemId);
  const range = nav.at <= 1 ? "第 1 处" : `第 1–${nav.at} 处`;
  const checkAllTitle =
    checkAllIds.length === 0 ? "这之前没有待处理的了" : `同意${range}里还待处理的 ${checkAllIds.length} 条`;
  const checkAll = () => {
    const ids = checkAllIds;
    const placeOf = (itemId: string) => rows.findIndex((row) => row.itemId === itemId) + 1;
    setOpened(null);
    /*
      同面板多选 ✓ 那一个入口（`adoptInOrder`）：同一套落定 / 重判 / 冻结 / 停下规矩；进度（「正在应用 3 / 7」）由会话那一层记、画在
      胶囊下面。走完跳到下一条待处理的（一条都不剩才停在最后写成那一条的正式页面），**不留话**——跳过去那一下就是回音（作者 2026-09-28：
      「全部完成就消失」；~~「一次同意：第 1–N 处里待处理的 K 条都写进了作品。」~~）；中途停下跳到停下的那一条，那一行换成停下那一句。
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

  /*
    **浮的做法是把外层压成 0 高，不是绝对定位。**

    位置和占一行时**一模一样**（还是 `TopBar` 底下、水平居中），只是这一层不再占高度，
    于是下面那一屏不往下让——作者要的正是这个（「我希望它不改变原有的界面，是在上方
    float出现的，现在会将整体布局往下移动」）。

    不用 `absolute` 是因为那样要自己算 `top`：顶栏 68px、错误提示条有没有出现、各页抬头
    多高——每一样变了都要跟着改一个数。压成 0 高把这些全绕开了：它还在原来那个位置上，
    只是不再把别人推走。
  */
  return (
    <div
      data-live-capsule-shell=""
      data-live-capsule-float={floats ? "" : undefined}
      data-live-capsule-raised={raised ? "" : undefined}
      className={capsuleShellClass(floats, raised)}
    >
      <div
        className={`relative flex max-w-full flex-col items-center gap-2 ${floats ? "pointer-events-auto mt-3" : ""}`}
      >
      <div
        data-live-capsule=""
        /*
          一条待处理的都不剩了（`liveNav.done`，和 live 面板「待处理 X」同一个口径）：整枚换成「完成」的绿，退出那一颗成为最醒目的
          （作者 2026-09-27）。撤销一条、AI 又提了新的进了这次队列，就又回到平常的样子。颜色见 `liveCapsuleLayout.ts`。
        */
        data-live-done={nav.done ? "" : undefined}
        /*
          **按光标停着的那一条的状态整枚换色，不摆状态小签**（作者 2026-09-27：「显示已同意的条目时badge不是添加一个新的「已应用的小
          气泡」，而是整个badge变绿，就像全局完成时候的那个badge背景变绿一样」「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示
          状态小签」）：~~已采纳完成绿、已拒绝淡红、失效淡灰~~——09-29 起跟着墨点色走（作者：「跟，但是待处理的是现在默认颜色，不跟着
          换；其他的都跟着变」）：已采纳、全部处理完是已采纳墨点色（灰绿）的淡底，已拒绝深灰、失败偏红、已撤回灰红、已作废 / 已过期浅灰，各是
          自己那一档墨点色的淡底；待处理照旧平常白。全部处理完时一律完成那一套（「可以结束了」优先）。退出钮只在全部处理完时变实心。哪一种
          配色见 `capsuleTone`，颜色见 `liveCapsuleLayout.ts` 的 `capsuleInkStyle`。
        */
        data-live-adopted={nav.status === "adopted" ? "" : undefined}
        data-live-tone={tone}
        role="group"
        aria-label="live mode 导航"
        className={toneInk === null ? CAPSULE_BODY_CLASS : CAPSULE_INK_BODY_CLASS}
        style={toneInk === null ? undefined : capsuleInkStyle(toneInk)}
      >
        {/*
          **这一格永不折行、也不许被压窄**（`shrink-0 whitespace-nowrap`）。这条口径是
          从 1024 档那次事故来的：胶囊还挂在正文列里、位置写成「第 12 / 16 处」的时候，
          满编要 452px 而正文列只给 396px，浏览器挑中的就是这一格——它被折成三行
          「第 12 /」「16」「处」，整枚胶囊撑成一坨。

          **今天两件事都变了，这一句照旧留着**：胶囊挪到三页外面那一层（可用宽度变成整屏），
          位置那一格也改成了 `12/16`（窄了 38px）。留着不是因为今天还挤——是因为「窄到多少
          才挤不下」取决于将来还往这一行上加什么，而真挤的那一下，被压的不该是它。

          这一行今天是：上一处、位置、下一处、版本、退出。
        */}
        {/*
          「‹ 1/27 ›」（作者 09-26：「1/27 ‹ › 改成 ‹ 1/27 ›」）：上一处在计数左边、下一处在右边。~~计数在前、两颗箭头跟在后面~~。
        */}
        <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />
        <span
          ref={scrub.countRef}
          data-live-count=""
          onMouseEnter={scrub.enterCount}
          onMouseLeave={scrub.leaveCount}
          className="shrink-0 cursor-default whitespace-nowrap px-1.5 tabular-nums text-[#4d4540]"
        >
          {/*
            **写成 `7/14`，不写「7/14」**（作者 2026-09-18 原话：「胶囊那个改成：
            A/B，比如一共14处这是第7处就是7/14」）。斜杠两边不留空格，「第」「处」两个字
            都不要——它旁边就是两颗箭头，位置这件事本来就不用再说一遍。

            没有正在看的那一处时（作者走开了、或者手上这一条刚处理完）`at` 是 0：这时候
            `0/14` 和「0/14」一样读不通（0 不是一个位置），所以**仍然只报总数**。
            这一支作者没提，照旧留着那句话——`共 14 处` 是一句完整的话，不是半个 A/B。
          */}
          {nav.at === 0 ? `共 ${nav.total} 处` : `${nav.at}/${nav.total}`}
        </span>
        <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />
        {/*
          ~~光标停着的那一处要说的一句，摆成一颗小签（`data-live-note`）：已应用 / 已拒绝 / 失败~~——作者 2026-09-27：「不再显示状态小签」，
          状态由整枚胶囊的配色说（见上）。**读屏照样要知道**：那个词留成一段看不见的文字（`sr-only`），读屏读得到、屏幕上不占位。
        */}
        {nav.note !== null && (
          <span data-live-status="" className="sr-only">
            {nav.note}
          </span>
        )}
        <VersionPicker />
        <DeckButtons
          deck={session.liveDeck}
          applying={applying !== null}
          opened={opened}
          onOpen={(next) => {
            // 开了批阅框就收起 ✓✓ 那一句：两块摆在同一个地方。
            if (next !== null) session.setLiveBatchNote(null);
            setOpened(next);
          }}
          checkAll={{
            count: checkAllIds.length,
            title: checkAllTitle,
            disabled:
              checkAllIds.length === 0 ||
              applying !== null ||
              (session.liveDeck?.busy ?? false) ||
              (session.liveDeck?.working ?? null) !== null,
            onClick: checkAll,
          }}
        />
        {/*
          ~~这里原来摆着「还有 N 处没看」，挤不下的时候由它让位（`min-w-0 truncate`）~~——作者
          2026-09-22 撤掉了那句话。那一段量宽的账（1024 / 1180 / 1440 三档、「还有 12 处没看」
          95px）随它一起作废；**让位的规矩还在**：真挤的那一下，被压的不该是位置那一格，也不该是
          最右边的「退出 live mode」——它是这枚胶囊上最不能丢的一颗（`shrink-0`）。
        */}
        <button
          type="button"
          onClick={session.liveExit}
          /*
            **它是一个动作，要看得出能点**（作者 2026-09-20：「样子没撑起来」，那一枚上
            他点名的就是这一颗——原来是 12px 字 + 一层浅底，读起来像一段说明文字）。

            给的是一颗真按钮该有的三样：描边（和底色分开，浅底自己撑不出边界）、
            比周围重一档的底色、以及 `font-medium`。字号从 12 抬到 13——**比胶囊本体的
            14 小一档是故意的**：这一颗是次级动作，抢在位置那一格前面就反客为主了。

            **高度是有天花板的**：胶囊整枚在 1280 档最高只能到 41px（世界观页「回到此刻」
            挡着，`live-capsule-float.spec.ts` 量的那张表），而这一颗是胶囊里最高的那一格
            ——它长高多少，整枚就长高多少。所以这里不给 `py-1.5`。

            全部处理完之后它换成实心绿（`EXIT_BUTTON_DONE_CLASS`，作者 2026-09-27）：那时候它就是下一步该按的那一颗。两份类都在
            `liveCapsuleLayout.ts`，只差颜色。
          */
          className={nav.done ? EXIT_BUTTON_DONE_CLASS : EXIT_BUTTON_CLASS}
          style={nav.done ? (exitButtonInkStyle() as CSSProperties) : undefined}
        >
          退出 live mode
        </button>
      </div>
      <DeckDialog deck={session.liveDeck} opened={opened} onClose={() => setOpened(null)} />
      {/* ✓✓ 那一句。拖动条开着时先让开（两块摆在同一个地方），拖动条收了再露出来。 */}
      {/*
        胶囊下面那一行（拖动条开着时先让开，两块摆在同一个地方）：一趟「一起采纳」正在走时是进度——转圈 + 「正在应用 3 / 7」（已经写成
        几条 / 一共几条，每写成一条更新；作者 2026-09-28：「全部应用按钮，应该在loading动画（如胶囊下方出现一个正在应用的转圈icon）时显示
        进度」）；停下时换成停下那一句；全部写成就什么都不留。
      */}
      {!scrubbing &&
        (applying !== null ? (
          <div
            data-live-applying=""
            role="status"
            className="flex items-center gap-2 rounded-xl border border-[#dbd0c2] bg-white px-3 py-2 text-[12px] leading-5 text-[#5a5149] shadow-[0_10px_28px_rgba(73,58,43,0.18)]"
          >
            <span className="text-[13px] text-[#8b7a66]">
              <Spinner />
            </span>
            <span data-live-applying-text="">
              正在应用 {applying.done} / {applying.total}
            </span>
          </div>
        ) : (
          batchNote !== null && (
            <div
              data-live-check-all-note=""
              className="flex w-[360px] max-w-full items-start gap-2 rounded-xl border border-[#dbd0c2] bg-white px-3 py-2 shadow-[0_10px_28px_rgba(73,58,43,0.18)]"
            >
              <p className="min-w-0 flex-1 text-[12px] leading-5 text-[#5a5149]">{batchNote}</p>
              <button
                type="button"
                aria-label="收起这句话"
                onClick={() => session.setLiveBatchNote(null)}
                className="shrink-0 rounded-full px-1 text-[13px] leading-5 text-[#a0958a] transition-colors hover:text-[#5a5149]"
              >
                ×
              </button>
            </div>
          )
        ))}
      {scrubbing && (
        <Scrubber
          at={nav.at}
          rows={session.liveProgress ?? []}
          onJump={session.liveJump}
          hover={scrub}
        />
      )}
      </div>
    </div>
  );
}

/** 胶囊整枚用哪一套配色：平常（待处理、没有光标）、全部处理完，或者光标那一条那一档。 */
export type CapsuleTone = "plain" | "done" | Exclude<CardStatus, "pending">;

/**
 * 按光标停着的那一条的状态挑配色（作者 2026-09-27，见胶囊本体那一段）：**全部处理完优先**（「可以结束了」）；待处理、没有光标，平常白；
 * 其余几档各是自己那一档（09-29 起跟墨点色走，`TONE_INK`）。~~失败，以及被顶掉 / 过期 / 旧的撤回这几档「这一条用不上了」，一律淡灰~~
 * ——墨点上那几档各有各的颜色（已撤回灰红、已作废 / 已过期浅灰），胶囊跟着墨点，就各跟各的。
 */
export function capsuleTone(done: boolean, status: CardStatus | null): CapsuleTone {
  if (done) return "done";
  if (status === null || status === "pending") return "plain";
  return status;
}

/**
 * 这一套配色取哪一档墨点色（`capsuleInkStyle`）；平常那一枚是 `null`——白底一个字节不动（作者 09-29：「待处理的是现在默认颜色，不跟着
 * 换」）。**全部处理完 = 已采纳那一档**（原来就是「全部处理完一律完成那一套」，完成那一套现在就是已采纳墨点色）；别的档跟同名那一档。
 */
export function capsuleToneInk(tone: CapsuleTone): CardStatus | null {
  if (tone === "plain") return null;
  if (tone === "done") return "adopted";
  return tone;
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
  // 胶囊收起时（退出 live）一并收：计数被拿掉的那一下浏览器不报「离开」，留着 `open` 下次进来条会自己弹出来。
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

/**
 * 胶囊下面那条拖动条：一格一条，按章分段（`scrubSegments`：挨着的同一章并成一段，段与段之间留一道细缝），滑块停在当前那一条。
 * 拖动 / 点一下就跳到那一条（`scrubIndexAt`：到每一章章首有轻的吸附和阻尼）；拿到焦点后 ←/→ 一条一条走、Home/End 到头尾。
 * 底下一行小字说当前这一条落在哪一章——章名不往条上挤。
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
  return (
    <div
      ref={hover.barRef}
      data-live-scrubber=""
      onMouseEnter={hover.enterBar}
      onMouseLeave={hover.leaveBar}
      /*
        **定宽、以胶囊的中线为轴**，贴在胶囊正下方。胶囊整枚是居中摆的，宽窄会变（计数从「9/27」到「10/27」、多出一句「已应用」、
        「版」那一格出没），但中线不动——条挂在中线上，拖的时候格子就不会在指针底下挪位置。
        ~~对准计数那一格居中~~：计数在胶囊左边，条往左伸出去一百来像素，像是从别处掉下来的（头一轮截图）。
        ~~和胶囊一样宽~~：拖到下一条、胶囊一变宽，整条跟着伸缩，指针底下换了一格。
        ~~`z-50`~~：它开着时胶囊那一层整层抬到 `popup`（`capsuleShellClass` 的 `raised`），它跟着那一层走，自己不另带层级。
      */
      className="absolute left-1/2 top-[calc(100%+0.25rem)] w-[320px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl border border-[#dbd0c2] bg-white px-3 pb-1.5 pt-2.5 shadow-[0_10px_28px_rgba(73,58,43,0.18)]"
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
    </div>
  );
}

/**
 * 「第 1 / 2 版」——同一处有好几种改法时，切主界面上画的是哪一版（prd 第 42 行）。
 *
 * ## 它和「上一处 / 下一处」不是一件事
 *
 * 那两颗换的是**处**（另一段正文、另一张卡）；这几颗换的是**同一处的另一种改法**
 * ——作者在卡上写了「这段再收一点」，AI 又给了一版，两版说的是同一段。所以它摆在
 * 「n/N」旁边，而不是混进那两颗里。
 *
 * ## 为什么摆按钮而不是一句话
 *
 * 侧栏那两张卡上「看上一版 / 看新一版」互相跳，管的是**读**；这里管的是**画**——
 * 主界面同一处一次只画一版（两套红绿叠在同一段正文上看不清，作者 09-17 选的就是
 * 这条），所以得有地方说「现在给我画第 1 版」。
 *
 * 只有一版时整格不画（`liveVersions` 回 `null`）：说「第 1 / 1 版」是句废话，还会让
 * 作者以为别处藏着第 2 版。
 */
function VersionPicker() {
  const session = useSession();
  const versions = session.liveVersions;
  if (versions === null) return null;
  return (
    <span
      data-live-versions=""
      role="group"
      aria-label="这一处的各版"
      className="flex shrink-0 items-center gap-0.5 border-l border-[#eee7de] pl-1.5"
    >
      {/*
        **写「版 1 2」而不是「第 1 版 第 2 版」，是为了窄。** 这枚胶囊在 1024 档下本来
        就紧（上一版量过：浮在章抬头那一行时 264px 就已经把「自动保存」盖住了，才改成
        自己占一行的），而它同一行上还站着「3/7」「‹ ›」「还有 N 处没看」「退出
        live mode」。两颗写全的按钮要多吃 110 来个像素，外面那一层是 `overflow-hidden`
        ——真挤不下时被切掉的是最右边的「退出」，那是这枚胶囊上最不能丢的一颗。

        **2026-09-18 量过了**（headless chromium，临时端口，样例书 + all-kinds 夹具；
        原来标的「未量」作废）。满编那一行是「12/16 ‹ › 版 1 2 还有 12 处没看
        退出 live mode」，逐格宽度：处数 53、两颗箭头各 12、**这一格 76**、还有 N 处 95、
        退出 105，加 gap 与内边距，内容要 **452px**。

        正文那一列给的宽度（`px-10` 之后的净宽）：**1024 档 396、1180 档 552、1440 档 812**。
        所以只有 1024 档不够，差 56px——让位的规矩就是为它定的（见下面那两段）。让位之后
        三档都是**一行、不切、「退出」整颗在里面**（量到的 scrollWidth 394 / 452 / 452）。

        **以上是这一格自己的账，今天仍然成立；它外面那两笔 2026-09-18 都变了**：胶囊挪到
        三页外面那一层（可用宽度从正文列变成整屏，1024 档 944px），位置那一格改成 `12/16`
        （省 38px）。合起来，满编从 452 掉到 410 上下，而地方从 396 涨到 944——**三档都
        不再截**（逐格的数记在 `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md`）。

        **2026-09-22 起「还有 N 处没看」那一格撤了**（作者：「胶囊中还有 X 处没看的提示去掉」），
        这一行比上面记的窄 95px 上下。上面的数是那时的账，照留；它们只会让余量更大，不会更小。

        这一格写成缩写的理由**不跟着作废**：它是为了少占一行里的位置，而不是为了躲某一档
        的截断。

        「版 1 2」写成缩写而不是「第 1 版 第 2 版」，也是这笔账：写全要多吃 110 来个像素，
        1024 档当场就切了。

        读屏不受这个缩写影响：每颗按钮自己的 `aria-label` 仍是「看第 N 版」。
      */}
      <span aria-hidden className="px-1 text-[12px] text-[#a0958a]">
        版
      </span>
      {versions.ids.map((itemId, index) => {
        const on = index + 1 === versions.at;
        return (
          <button
            key={itemId}
            type="button"
            aria-pressed={on}
            /*
              名字里带「第几版」而不只是一个数字：它和左边那句「3/7」挨着，
              光一个「2」读屏念出来分不出说的是处还是版。
            */
            aria-label={`看第 ${index + 1} 版`}
            onClick={() => session.liveVersionPick(itemId)}
            className={`rounded-full px-2 py-0.5 text-[12px] tabular-nums transition-colors ${
              on
                ? "bg-[#f2eee8] text-[#4d4540]"
                : "text-[#a0958a] hover:bg-[#f7f4ef] hover:text-[#5a5149]"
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
 * 前进 / 后退那两颗。
 *
 * **按到头也照样按得下去**，不置灰：按下去算作者接管了本轮（`liveMode.ts` 的 `stepped`
 * 抬头——哪怕这一下没地方可去）。置灰会把那件事悄悄吞掉，作者再也没法用这两颗按钮告诉
 * live「别抢我的屏幕了」。
 */
function StepButton({
  label,
  glyph,
  onClick,
}: {
  label: string;
  glyph: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-6 w-6 place-items-center rounded-full text-[15px] text-[#8d8278] transition-colors hover:bg-[#f2eee8] hover:text-[#5a5149]"
    >
      {glyph}
    </button>
  );
}

type DeckOpened = "reject" | "revise" | null;

/**
 * 胶囊上的批阅按钮（作者 2026-09-23：「顶栏胶囊也会携带应用、拒绝、基于 xx 修改这种侧边的
 * 选项，可以直接在胶囊中进行批阅」）。
 *
 * **每一颗都只是调侧栏那张卡登记上来的入口**（`session.liveDeck`，最终是 `decideCard`），
 * 胶囊自己不知道怎么应用、怎么放弃——两处各写一份，迟早一处多一步一处少一步。
 *
 * 待处理的那一条给「应用」「放弃」「在此基础上修改」；已应用、撤得回的给「撤销」。没人登记这一条
 * （`deck` 是 `null`）就什么都不摆。~~那张卡还没画出来就什么都不摆~~——返修 R1：预览开着时另有一个
 * 不画东西的面板把这条对话每一条都登记一遍（`LiveDeckHost`），卡画没画出来都有按钮。
 *
 * **四颗都是图标 + `aria-label`，宽窄都一样**：胶囊浮起来时碰撞检查用的那个框是
 * `CAPSULE_WIDEST`（440px）量出来的，写成字「应用 / 放弃 / 在此基础上修改」要再宽出 190px 上下，
 * 1280 档那张「一个都不盖住」的表就得重量、阈值跟着往上挪；图标一颗 24px，三颗加起来 80px 上下，
 * 还在那个框里。「退出 live mode」照旧整颗在（`shrink-0`），不让位。
 */
function DeckButtons({
  deck,
  applying,
  opened,
  onOpen,
  checkAll,
}: {
  deck: LiveDeckHandle | null;
  /**
   * 一趟「一起采纳」正在走（`session.liveApplying`，胶囊 ✓✓ 或面板多选 ✓）。那条链跑在头一条那张卡的面板里，光标这一条的入口常常是
   * 另一张卡登记的，`deck.busy` 不知道那边在跑——不拦的话走着的时候 ✓ ✕ ✎ 还亮着、按得下去。
   */
  applying: boolean;
  opened: DeckOpened;
  onOpen: (next: DeckOpened) => void;
  /** ✓✓「一次同意到这一条」：范围、条数、提示都在胶囊那一层算好（见那一段），这里只摆。 */
  checkAll: { count: number; title: string; disabled: boolean; onClick: () => void };
}) {
  if (deck === null) return null;
  const any =
    deck.adopt !== null || deck.reject !== null || deck.revise !== null || deck.undo !== null || deck.working !== null;
  /*
    光标停着的这一条自己没有可做的（已拒绝的那一条就是这样）时，前面还有待处理的，✓✓ 照样摆出来——它说的是「到这一条为止」，不是
    「这一条」。一条待处理的都没有，这一组就整个不画（一颗灰掉的 ✓✓ 独自站着，是一句没用的话）。
  */
  if (!any && checkAll.count === 0) return null;
  /*
    按下去到落定之间（`deck.working`：这一条正在采纳 / 放弃），那一颗转圈、其余几颗灰掉不能连点（作者 2026-09-28：「点击审批按钮应用时，
    应该有加载动画」）；`busy` 是面板手上另有一件没完（撤回之类）、`applying` 是一趟「一起采纳」正在走，同样都按不下去。
  */
  const locked = deck.busy || deck.working !== null || applying;
  return (
    <span
      data-live-deck=""
      role="group"
      aria-label="批阅这一条"
      className="flex shrink-0 items-center gap-0.5 border-l border-[#eee7de] pl-1.5"
    >
      {/* 正在采纳的那一条（`working`）：「应用」照样摆着、转圈——写进作品那一拍它判不成「可应用」，入口是空的，按钮却不该跟着消失。 */}
      {(deck.adopt !== null || deck.working === "adopt") && (
        <DeckButton
          label="应用"
          glyph="✓"
          disabled={locked}
          loading={deck.working === "adopt"}
          onClick={() => deck.adopt?.()}
        />
      )}
      {/*
        紧跟在 ✓ 后面（光标停着的这一条已经有结论、没有 ✓ 时，它就排头一颗）。名字固定（「一次同意到这一条」），悬停提示说范围和
        条数；一条都没有时灰掉，提示「这之前没有待处理的了」。**不弹确认框**（CONTROL 09-27 定：每一条事后都能撤回）。
      */}
      <DeckButton
        label="一次同意到这一条"
        title={checkAll.title}
        glyph={<Glyph name="checkAll" />}
        disabled={checkAll.disabled}
        onClick={checkAll.onClick}
      />
      {/* 框开着时这一颗不画：框里那一颗「放弃」就是确认（同侧栏那张卡）。 */}
      {(deck.reject !== null || deck.working === "reject") && opened !== "reject" && (
        <DeckButton
          label="放弃"
          glyph="✕"
          disabled={locked}
          loading={deck.working === "reject"}
          onClick={() => onOpen("reject")}
        />
      )}
      {deck.revise !== null && opened !== "revise" && (
        <DeckButton
          label="在此基础上修改"
          glyph="✎"
          disabled={locked}
          onClick={() => onOpen("revise")}
        />
      )}
      {deck.undo !== null && (
        <DeckButton label="撤销" glyph="↶" disabled={locked} onClick={deck.undo} />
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
      className={`grid h-6 w-6 place-items-center rounded-full text-[13px] text-[#6b6157] transition-colors hover:bg-[#f2eee8] hover:text-[#3f372f] ${loading ? "disabled:opacity-100" : "disabled:opacity-40"}`}
    >
      {loading ? <Spinner /> : glyph}
    </button>
  );
}

/**
 * 胶囊下面弹的那个框：放弃的理由（**和侧栏卡上是同一个组件** `RejectNote`，放弃走同一条路），
 * 或者「在此基础上修改」那一句话（发出去和在卡上发一模一样，都经 `decideCard`）。
 */
function DeckDialog({
  deck,
  opened,
  onClose,
}: {
  deck: LiveDeckHandle | null;
  opened: DeckOpened;
  onClose: () => void;
}) {
  if (deck === null || opened === null) return null;
  const reject = deck.reject;
  const revise = deck.revise;
  return (
    <div
      data-live-deck-dialog=""
      className="w-[360px] max-w-full rounded-xl border border-[#dbd0c2] bg-white px-3 pb-3 pt-1 shadow-[0_10px_28px_rgba(73,58,43,0.18)]"
    >
      {opened === "reject" && reject !== null && (
        <RejectNote
          disabled={deck.busy}
          onConfirm={(note) => {
            reject(note);
            onClose();
          }}
          onCancel={onClose}
        />
      )}
      {opened === "revise" && revise !== null && (
        <ReviseBox
          onSend={(text) => {
            revise(text);
            onClose();
          }}
          onCancel={onClose}
        />
      )}
    </div>
  );
}

/**
 * 「在此基础上修改」那一句话。框里写的是**给 AI 的一句话**（「这段再收一点」），和侧栏卡上
 * 那个框同一种话、同一条发送路（`decideCard` 的 `revise`）；没写字发不出去（理由同那个框）。
 */
export function ReviseBox({
  onSend,
  onCancel,
}: {
  onSend: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const empty = text.trim() === "";
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !empty) {
      event.preventDefault();
      onSend(text);
    }
  };
  return (
    <div className="mt-2">
      <textarea
        aria-label="在此基础上修改"
        placeholder="想让它怎么改？例如：这段再收一点"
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
          disabled={empty}
          onClick={() => onSend(text)}
        >
          送出去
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
