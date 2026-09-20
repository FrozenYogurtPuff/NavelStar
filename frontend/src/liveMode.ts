/**
 * Live mode 的排队规则：哪一条提议什么时候亮、亮多久、什么时候不再自动跳。
 *
 * 作者要的是：AI 每出一条提议，主界面就跳过去，在原内容上画红删绿增；一轮里多条
 * 严格按产生顺序逐条来，每处至少停约 5 秒；作者自己点过前进 / 后退之后，本轮就别
 * 再抢他的屏幕了，新到的排着队、告诉他「还有 N 处没看」，下一轮再恢复自动跳。
 *
 * ## 为什么是一份纯函数
 *
 * 这些规矩每一条都跨页面：正文、章树、节拍、时间轴、设定卡……九个界面，谁都可能是
 * 下一条提议的落点。规矩要是散在各个界面里，「停够 5 秒没有」就会有九份说法，而这
 * 九份迟早各自漂走。所以判断全在这里做一次，界面只拿结果去画。
 *
 * 也因此这里**不读钟**：`now` 一律由事件带进来。定时器、rAF、滚动、导航都在外面，
 * 这里只说「该做什么」（`LiveEffect`）。测试里量不出真实的 5 秒——jsdom 里几次
 * `fireEvent` 落在同一毫秒上——钟从外面注入，5 秒这条规矩才断得出来。
 *
 * ## 三态，不是四态
 *
 * `design.md` §3.1 原本写了 `ordinary / waiting / showing / locked` 四态。这里合成
 * 三态：**「锁定」由「正在亮着」派生**（画着 diff 就该锁住作品，两者不可能分家），
 * 少一个能自己漂的状态——四态里 `showing` 与 `locked` 一旦被两处代码分别改写，就会
 * 出现「画着 diff 却能打字」或者「什么都没画却改不了字」，后者作者只会当成卡死。
 *
 * 同理，三态本身也不存进状态里，由 `liveKind()` 从队列和「正在亮的是第几条」算出来：
 * 存一份就得维护一份，而它没有任何自己的信息。
 *
 * ## 队列一律按 itemId
 *
 * 去重、排序、合并全按 `itemId`。不按标题——同一条提议改着改着标题就变了；不按数组
 * 下标——队列中途会插人。同一条又来一次（内容长出来了）合并到原来那一条上，不排第二
 * 次，只记一笔 `changedAt` 供界面高亮「这一处变了」。
 *
 * 定位不住的（`target` 算不出来）不进队列、不亮、不画假 diff，单独记在 `unlocatable`
 * 里，界面照现有的话说「有 N 处在侧栏里看」。
 */

/**
 * 每一处至少停这么久。
 *
 * 作者原话是「可能约5秒」。它只管跳转节流——不约束写入，也不当作「这一条已经看过」
 * 的判据：作者盯着看了十秒还是扫一眼就走，这里都不知道，也不该猜。
 */
export const LIVE_MIN_DWELL_MS = 5000;

/**
 * 队列里的一条。
 *
 * `target` 在这一层是不透明的：这里只管排队，落到哪一页哪一段是 L2 的 `LiveTarget`
 * 的事。泛型而不是 `unknown`，是为了让宿主把自己的目标类型原样带出去。
 */
export type LiveQueued<T> = {
  /** **正画着的那一版**。同一处有好几版时，它是 `versions` 里的一个。 */
  itemId: string;
  target: T;
  /**
   * 这一处的各版，按产生顺序，含正画着的那一版（作者没点过「在此基础上继续修改」时
   * 就只有一条）。
   *
   * 为什么两版合成一条队列项，而不是各占一条：作者眼里那是**同一处**——同一段正文、
   * 同一张卡，只是有第 1 版和第 2 版两种改法。各占一条的话，胶囊上会报「第 2 / 3 处」，
   * 而主界面上那两「处」指的是同一个地方；自动跳还会逐条把同一处亮两遍。所以合成一条，
   * 「第几处」照旧数处，版本在胶囊上另给一个 `第 1 / 2 版`（prd 第 42 行）。
   *
   * **画哪一版只有 `itemId` 一个说法**，这里只是花名册：存一份「at」就得有人维护它
   * 和 `itemId` 不分家。
   */
  versions: readonly string[];
  /**
   * 这一处在**卡片从上往下那一份次序**里排第几（面板 `ordered` 的下标）。队列按它排。
   *
   * **不是「第几个变得可用」**：那两件事不一样，而按后者排就是作者 2026-09-20 报的那个
   * 毛病——「live mode 显示的顺序应该和 proposal 卡片从上往下看的顺序一致」。一条先报
   * 「定位不住」、面板重读后再报「定得住」的，按可用次序会掉到队尾（复现过：卡片
   * `i1 i2 i3`，live 走成 `i2 i3 i1`）。
   *
   * 名次由面板给（它本来就owns那一份次序，卡片就是按它画的），这一层**不自己排**：
   * 自己排就是第二份顺序，两处迟早分岔而且没人看得见。
   */
  rank: number;
  arrivedAt: number;
  /** 同一条又来一次的时刻；没更新过是 null。界面据此高亮「这一处变了」。 */
  changedAt: number | null;
  /** 第一次亮起来的时刻；没亮过是 null。「还有 N 处没看」数的就是这些。 */
  revealedAt: number | null;
  /** 作者已经应用 / 放弃了这一条：它不再有 diff 可画，跳转时跳过去。 */
  settled: boolean;
};

export type LiveState<T> = {
  /** 全局开关。点「退出」就是关掉它；持久化是 L9 的事，这一层只吃这个值。 */
  enabled: boolean;
  /**
   * 本轮的提议，**按 `rank` 排**——也就是卡片从上往下那一份次序。
   *
   * ~~按产生顺序~~：2026-09-20 之前这里写的是这句，而实际是「按变得可用的次序」（入队
   * 走的是 `push`，一条晚定位的会掉到队尾）。名不副实的就是那一句，见 `LiveQueued.rank`。
   */
  queue: readonly LiveQueued<T>[];
  /** 正在亮着的是队列里的第几条；没有就是 -1。 */
  showing: number;
  /** 那一条是什么时候亮的——最短停留从这里算。 */
  shownAt: number;
  /** 作者点过前进 / 后退：本轮不再自动跳，新到的照样排队。 */
  manual: boolean;
  /** 定位不住的提议，按 itemId 记一次。 */
  unlocatable: readonly string[];
};

export type LiveEvent<T> =
  /** 作者在设置页或协作栏把 live mode 打开：从头开始，不继承上一次的队列。 */
  | { kind: "enable"; now: number }
  /** 作者点「退出」：清空队列，关掉开关。 */
  | { kind: "exit"; now: number }
  /**
   * AI 出了一条提议。`target` 为 null = 定位不住。
   *
   * `derivedFrom` = 这一条是「在此基础上继续修改」哪一条改出来的（后端的
   * `derivedFromItemId`），不是的话给 `null`。指得中队列里某一处的某一版时，这一条就
   * **并进那一处**当新的一版，不另占一格。
   */
  | {
      kind: "proposed";
      itemId: string;
      target: T | null;
      derivedFrom: string | null;
      /** 卡片从上往下那一份次序里的名次。见 `LiveQueued.rank`。 */
      rank: number;
      now: number;
    }
  /** 作者在侧栏点了某一条（普通模式下的单条预览走的也是这条路）。 */
  | {
      kind: "picked";
      itemId: string;
      target: T | null;
      /** 同 `proposed`：卡片从上往下那一份次序里的名次。见 `LiveQueued.rank`。 */
      rank: number;
      now: number;
    }
  /** 作者点了胶囊上的前进 / 后退。 */
  | { kind: "stepped"; delta: 1 | -1; now: number }
  /**
   * 这一处不看了：再点一次那张亮着的卡、作者自己换到别的章去、或者那一行从清单上没了。
   *
   * 和 `exit` 分开：`exit` 是「live mode 别再管我」——开关关掉、队列清空；`dismiss`
   * 只是把光标收回来，**队列一条不动、开关一格不动**。没看过的还是没看过，作者只是
   * 从这一处走开了，侧栏里它们照旧待处理。
   *
   * 也**不顺势亮下一条**：作者刚做的动作就是「别看了」，紧接着弹出另一处 diff 是抢屏。
   */
  | { kind: "dismiss" }
  /** 作者应用 / 放弃了这一条。 */
  | { kind: "settled"; itemId: string; now: number }
  /** 新一轮 AI 回答开始：恢复自动跳。 */
  | { kind: "round"; now: number }
  /** 外面约好的那一刻到了。 */
  | { kind: "tick"; now: number };

/**
 * 该做什么。
 *
 * 只有这三样：跳过去画（`reveal`）、原地闪一下（`highlight`）、到点再叫我一次
 * （`wake`）。收起 overlay、解锁正文这些不在这里——它们是从状态渲染出来的，不是
 * 一次动作；写成效果就会有第二份真相。
 */
export type LiveEffect<T> =
  | { kind: "reveal"; itemId: string; target: T }
  | { kind: "highlight"; itemId: string }
  | { kind: "wake"; atMs: number };

export type LiveStep<T> = {
  state: LiveState<T>;
  effects: LiveEffect<T>[];
};

export type LiveKind = "ordinary" | "waiting" | "showing";

export function liveInit<T>(enabled: boolean): LiveState<T> {
  return {
    enabled,
    queue: [],
    showing: -1,
    shownAt: Number.NEGATIVE_INFINITY,
    manual: false,
    unlocatable: [],
  };
}

export function liveReduce<T>(
  state: LiveState<T>,
  event: LiveEvent<T>,
): LiveStep<T> {
  const effects: LiveEffect<T>[] = [];
  switch (event.kind) {
    case "enable":
      /*
        重新打开是从头开始：上一次退出时手上那一队提议，作者已经用脚投过票了。

        **`liveInit` 这一下今天是等价变异**：`exit` 已经把队列清空了（它回的也是
        `liveInit`），关着的那段时间里新来的又被下面 `proposed` 开头那一句挡在门外，
        所以重新打开时手上本来就没有东西可补。换成 `{ ...state, enabled: true }` 全量
        照样绿（试过）。留着 `liveInit` 是因为它把「从头开始」写成了一句话，而不是靠
        「反正也没东西」这个巧合——但它**不算已验证**。
      */
      return { state: state.enabled ? state : liveInit<T>(true), effects };

    case "exit":
      return { state: liveInit<T>(false), effects };

    case "round": {
      // 只把「本轮别自动跳」放掉。队列不清：没看过的提议还是没看过，清掉等于
      // 悄悄把它们从作者眼前拿走，而侧栏里它们还待处理着。
      const resumed = state.manual ? { ...state, manual: false } : state;
      /*
        放开那道闸之后**当场再问一次「该亮谁了」**。不问的话，上一轮排着没看的那几条
        会一直停在原地等——`manual` 亮着的那段时间里谁都没约过下一次醒来（`reveal` 只在
        自动跳开着的时候约），于是新一轮要是没再提出新提议，它们就再也不会自己亮。

        走 `advance` 不是直接 `reveal`：最短停留那道闸照旧管着（`advance` 会在没停够时
        改约一次醒来）。
      */
      return { state: advance(resumed, event.now, effects), effects };
    }

    case "proposed": {
      // 退出之后新到的提议不再自动亮，也不排队——普通模式没有这条队。
      if (!state.enabled) return { state, effects };
      if (event.target === null) {
        return { state: markUnlocatable(state, event.itemId), effects };
      }
      const at = indexOfItem(state.queue, event.itemId);
      const from =
        at >= 0 || event.derivedFrom === null
          ? -1
          : indexOfItem(state.queue, event.derivedFrom);
      let next: LiveState<T>;
      if (at < 0 && from >= 0) {
        /*
          **「在此基础上继续修改」改出来的那一版：并进原来那一处，当它的新一版。**

          位置不动（`arrivedAt` 原样留着）：作者眼里这还是那一处，不是队尾新来的一处。
          画的那一版换成新的——他刚要的就是这一版。

          **作者眼下在不在这一处，决定「看没看过」怎么算**：

          - 不在（在看别处、或者走开了）：这一处重新算**没看过**，自动跳该再带他回来。
            不清的话，他写完一句「这段再收一点」、AI 答完，屏幕上一动不动——而新一版
            明明已经到了。
          - 就在这一处：新一版当着他的面换上去（画的那一版跟着换），再记一笔「没看过」
            就成了胡说——胶囊会一边画着这一版一边说「还有 1 处没看」。这一档改用原地闪
            一下（`highlight`），和「同一条又更新了」那一档同一个说法。
        */
        const kept = state.queue[from];
        const watching = liveShowing(state) !== null && from === state.showing;
        next = {
          ...state,
          queue: replaceAt(state.queue, from, {
            ...kept,
            itemId: event.itemId,
            target: event.target,
            versions: [...kept.versions, event.itemId],
            changedAt: event.now,
            revealedAt: watching ? kept.revealedAt : null,
          }),
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
        if (watching) {
          effects.push({ kind: "highlight", itemId: event.itemId });
        }
      } else if (at < 0) {
        /*
          **按 `rank` 插进去，不是 `push` 到队尾。**

          `push` 排出来的是「变得可用的次序」，不是作者在清单上读到的次序——那正是作者
          2026-09-20 报的毛病。插入会挪动 `showing` 那个下标，所以两样一起算
          （`insertByRank`）。
        */
        next = {
          ...state,
          ...insertByRank(state.queue, state.showing, {
            itemId: event.itemId,
            target: event.target,
            versions: [event.itemId],
            rank: event.rank,
            arrivedAt: event.now,
            changedAt: null,
            revealedAt: null,
            settled: false,
          }),
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
      } else if (state.queue[at].itemId !== event.itemId) {
        /*
          报上来的是这一处**没在画**的那一版（作者切回了第 1 版，而面板每次重读会把这
          一处的每一版都报一遍）。它的落点不能盖到正画着的那一版头上——那样屏幕上就是
          「卡说的是第 1 版，画的位置是第 2 版的」。这一拍什么都不做。
        */
        return {
          state: { ...state, unlocatable: dropId(state.unlocatable, event.itemId) },
          effects,
        };
      } else {
        // 同一条又来一次：合到原来那一条上，不排第二次，位置也不动。
        next = {
          ...state,
          queue: replaceAt(state.queue, at, {
            ...state.queue[at],
            target: event.target,
            changedAt: event.now,
          }),
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
        if (at === state.showing) {
          effects.push({ kind: "highlight", itemId: event.itemId });
        }
      }
      return { state: advance(next, event.now, effects), effects };
    }

    case "picked": {
      if (event.target === null) {
        return { state: markUnlocatable(state, event.itemId), effects };
      }
      // 普通模式下这就是「单条预览」：队列里只留作者点的这一条。
      if (!state.enabled) {
        const only: LiveQueued<T> = {
          itemId: event.itemId,
          target: event.target,
          versions: [event.itemId],
          rank: event.rank,
          arrivedAt: event.now,
          changedAt: null,
          revealedAt: null,
          settled: false,
        };
        const seeded: LiveState<T> = {
          ...state,
          queue: [only],
          showing: -1,
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
        return { state: reveal(seeded, 0, event.now, effects), effects };
      }
      const at = indexOfItem(state.queue, event.itemId);
      if (at < 0) {
        /*
          作者点的这一条还没入队（它定位过、但那一刻没送进来）。**同样按 `rank` 插**，
          不是 `push` 到队尾：队列的次序是作者在清单上读到的那一份，不因为「谁先被点开」
          而变。插完再亮的是**它自己那一格**，所以拿插入后的下标，不是 `length - 1`。
        */
        const placed = insertByRank(state.queue, state.showing, {
          itemId: event.itemId,
          target: event.target,
          versions: [event.itemId],
          rank: event.rank,
          arrivedAt: event.now,
          changedAt: null,
          revealedAt: null,
          settled: false,
        });
        const appended: LiveState<T> = {
          ...state,
          ...placed,
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
        return {
          state: reveal(
            appended,
            placed.queue.findIndex((one) => one.itemId === event.itemId),
            event.now,
            effects,
          ),
          effects,
        };
      }
      /*
        **这条路同时是「切版本」那一下。** 作者点的可能是这一处**另一版**的卡（侧栏里
        两版并排摆着），也可能是胶囊上的「第 1 / 2 版」——两处按下去都是一句「这一处，
        现在给我画这一版」。所以 `itemId` 跟着换：不换的话，屏幕上那一处画的还是原来
        那一版，而作者刚点的是另一版。
      */
      const refreshed: LiveState<T> = {
        ...state,
        queue: replaceAt(state.queue, at, {
          ...state.queue[at],
          itemId: event.itemId,
          target: event.target,
        }),
        unlocatable: dropId(state.unlocatable, event.itemId),
      };
      return { state: reveal(refreshed, at, event.now, effects), effects };
    }

    case "stepped": {
      // 按下去就算作者接管了本轮——哪怕这一下没地方可去（已经在头 / 尾）。
      const taken: LiveState<T> = { ...state, manual: true };
      const to = neighbour(taken.queue, taken.showing, event.delta);
      if (to < 0) return { state: taken, effects };
      return { state: reveal(taken, to, event.now, effects), effects };
    }

    case "settled": {
      const at = indexOfItem(state.queue, event.itemId);
      if (at < 0 || state.queue[at].settled) return { state, effects };
      // `showing` 是作者停在第几条这个光标，**不动**：它被处理掉了不等于作者回到
      // 了队首。不然「应用当前这一条，再点前进」会跳回第一条去，而不是下一条。
      // 这一条还画不画、锁不锁、拦不拦下一条，全由 `settled` 经 `liveShowing` 说了
      // 算：同一个判据只存这一处，不在这里再置一次光标当第二道闸——两道等价的闸门
      // 谁都以为对方守着，拆掉一道时测试还是绿的。
      const marked: LiveState<T> = {
        ...state,
        queue: replaceAt(state.queue, at, { ...state.queue[at], settled: true }),
      };
      return { state: advance(marked, event.now, effects), effects };
    }

    case "dismiss":
      // 只收光标。不走 `advance`（那会亮下一条），也不动 `enabled` / `queue`。
      return { state: state.showing < 0 ? state : { ...state, showing: -1 }, effects };

    case "tick":
      return { state: advance(state, event.now, effects), effects };
  }
}

/**
 * 三态：由队列和「正在亮的是第几条」算出来，不另存一份。
 *
 * 光标停在一条已经应用 / 放弃掉的提议上时，屏幕上没有 diff 可画——它已经没有
 * 「改动前 / 改动后」两版了——所以不算 showing，作品也跟着解锁。
 */
export function liveKind<T>(state: LiveState<T>): LiveKind {
  if (liveShowing(state)) return "showing";
  if (state.enabled && firstUnseen(state.queue) >= 0) return "waiting";
  return "ordinary";
}

/** 画着 diff 就锁住作品：要改字，先应用 / 放弃，或者退出。 */
export function liveIsLocked<T>(state: LiveState<T>): boolean {
  return liveKind(state) === "showing";
}

/** 正画着的那一条；光标落在已处理的那条上时没有东西可画。 */
export function liveShowing<T>(state: LiveState<T>): LiveQueued<T> | null {
  const at = state.showing;
  if (at < 0) return null;
  const item = state.queue[at];
  return item.settled ? null : item;
}

/**
 * **本轮已经走过、还没处理掉的那几处**——当前这一条不在里面（作者 2026-09-20：「比如我
 * 添加了五个设定卡片，在 T step 中看不到前 T-1 个 step 的内容。应该保持前 T-1 个 step
 * 和最新的 T step 同时显示，前面的 T-1 个 step 可以是颜色非常浅的 diff，最后一个 step
 * 是正常的 diff 显示。」）。
 *
 * **判据是「亮过」（`revealedAt !== null`），不是「排在当前这一条前面」**：作者按「上一处」
 * 退回去看时，排在他后面的那几处是**已经走过**的，照样该留在屏幕上；按下标切的话它们会
 * 凭空消失一片。
 *
 * **次序就是队列的次序**（= 卡片从上往下那一份，见 `LiveQueued.rank`），不在这里另排：
 * 浅影的排布和卡片的排布必须是同一份，理由和队列那一段一字不差。
 *
 * 已经应用 / 放弃的那几条**不在里面**：它们没有 diff 可画了（CONTROL 的口径：按现有规矩
 * 退出屏幕，不留浅影）。
 */
export function liveTrail<T>(state: LiveState<T>): readonly LiveQueued<T>[] {
  const current = liveShowing(state);
  return state.queue.filter(
    (one) => !one.settled && one.revealedAt !== null && one !== current,
  );
}

/**
 * 胶囊上那句「第 n / N 处」。
 *
 * `total` 数的是**这一轮一共提了几处**，已经应用 / 放弃掉的照旧算在里面：作者处理掉
 * 一条，分母就缩一格的话，「第 2 / 3 处」会在他眼皮底下跳成「第 2 / 2 处」，看着像
 * 少提了一条。`at` 是从 1 数起的第几处，**没有正在看的那一处时是 0**（走开了、或者
 * 刚处理完手上这一条）——不是 `null`，因为「还有 N 处没看」那句话这时候仍然要说。
 *
 * 队列空着回 `null`：这一轮还没有可看的，胶囊整个不画。
 */
export function livePosition<T>(
  state: LiveState<T>,
): { at: number; total: number } | null {
  if (state.queue.length === 0) return null;
  return {
    at: liveShowing(state) === null ? 0 : state.showing + 1,
    total: state.queue.length,
  };
}

/**
 * 胶囊上那句「第 n / N 版」——正看着的这一处有几种改法，现在画的是哪一种（prd 第 42 行）。
 *
 * 只有一版时回 `null`：一处只有一种改法，说「第 1 / 1 版」是句废话，还会让作者以为
 * 别处藏着第 2 版。没有正在看的那一处时也是 `null`。
 *
 * `ids` 原样交出去，界面点哪一版就拿哪一个 id 回来——**不让界面按下标算 id**：队列
 * 那一层随时可能往花名册后面再添一版，两边各数一遍迟早分家。
 */
export function liveVersions<T>(
  state: LiveState<T>,
): { at: number; total: number; ids: readonly string[] } | null {
  const showing = liveShowing(state);
  if (showing === null || showing.versions.length < 2) return null;
  return {
    at: showing.versions.indexOf(showing.itemId) + 1,
    total: showing.versions.length,
    ids: showing.versions,
  };
}

/** 胶囊上那句「还有 N 处没看」。 */
export function liveUnseenCount<T>(state: LiveState<T>): number {
  return state.queue.filter((item) => !item.settled && item.revealedAt === null)
    .length;
}

/** 「有 N 处在侧栏里看」：定位不住、主界面画不出来的。 */
export function liveUnlocatableCount<T>(state: LiveState<T>): number {
  return state.unlocatable.length;
}

/**
 * 轮到下一条了吗。
 *
 * 三道闸，顺序就是作者的三条规矩：退出了不跳；作者接管了本轮不跳；当前这一处没停
 * 够 `LIVE_MIN_DWELL_MS` 不跳（只约一次醒来）。当前这一条已经被应用 / 放弃时不算
 * 「正在看」，最短停留自然也不拦它。
 */
function advance<T>(
  state: LiveState<T>,
  now: number,
  effects: LiveEffect<T>[],
): LiveState<T> {
  if (!state.enabled || state.manual) return state;
  const next = firstUnseen(state.queue);
  if (next < 0) return state;
  // 「正在看的那一处」走 `liveShowing`：光标落在已经应用 / 放弃掉的那条上时它是
  // null，最短停留也就不再拦下一条——作者已经处理完了，没有理由让他再等满 5 秒。
  const current = liveShowing(state);
  if (current) {
    const until = state.shownAt + LIVE_MIN_DWELL_MS;
    if (now < until) {
      effects.push({ kind: "wake", atMs: until });
      return state;
    }
  }
  return reveal(state, next, now, effects);
}

function reveal<T>(
  state: LiveState<T>,
  index: number,
  now: number,
  effects: LiveEffect<T>[],
): LiveState<T> {
  const item = state.queue[index];
  const queue = replaceAt(state.queue, index, {
    ...item,
    // 回头再看一遍不改「第一次看到」那个时刻：它是「没看过」的判据，不是滚动位置。
    //
    // 但别把这一句当守卫：今天「没看过」只看它非空，改成 `revealedAt: now` 从外面
    // 一点都看不出来（CONTROL 2026-09-18 拆过这一刀，32 条全绿）。哪天有人按
    // `revealedAt` 排序或者算「看了多久」，才轮得到它，那时要连测试一起补。
    revealedAt: item.revealedAt ?? now,
  });
  effects.push({ kind: "reveal", itemId: item.itemId, target: item.target });
  const next: LiveState<T> = { ...state, queue, showing: index, shownAt: now };
  // 后面还排着没看的，就先约一次醒来：不然安静到没有新事件时，队列会停在这里。
  if (next.enabled && !next.manual && firstUnseen(queue) >= 0) {
    effects.push({ kind: "wake", atMs: now + LIVE_MIN_DWELL_MS });
  }
  return next;
}

function markUnlocatable<T>(state: LiveState<T>, itemId: string): LiveState<T> {
  if (state.unlocatable.includes(itemId)) return state;
  return { ...state, unlocatable: [...state.unlocatable, itemId] };
}

function firstUnseen<T>(queue: readonly LiveQueued<T>[]): number {
  return queue.findIndex((item) => !item.settled && item.revealedAt === null);
}

/** 前进 / 后退落在哪一条：跳过已处理的；`showing` 是 -1 时当作在队首之前。 */
function neighbour<T>(
  queue: readonly LiveQueued<T>[],
  showing: number,
  delta: 1 | -1,
): number {
  for (let at = showing + delta; at >= 0 && at < queue.length; at += delta) {
    if (!queue[at].settled) return at;
  }
  return -1;
}

/**
 * 这个 id 落在第几处。
 *
 * **问的是「哪一处」，不是「哪一版」**：认的是每一处的整份花名册，所以同一处的第 1 版
 * 和第 2 版指向同一格。只比 `itemId`（正画着的那一版）的话，作者切到第 2 版之后，第 1
 * 版的采纳、重新定位、再点一次全都会被当成一处新的，队尾凭空多出一格。
 */
function indexOfItem<T>(
  queue: readonly LiveQueued<T>[],
  itemId: string,
): number {
  return queue.findIndex((item) => item.versions.includes(itemId));
}

/**
 * 按 `rank` 把一条插进队列，**并把 `showing` 那个下标跟着搬**。
 *
 * `showing` 是队列里的下标，不是 id——在它前面插一条，它指的就不再是同一处了（屏幕上
 * 画着 A，胶囊说「第 2 处」，而第 2 处已经变成 B）。所以这两样只能一起算，不许谁先谁后。
 *
 * 同名次落在一起时**后来的排在后面**（`>` 不是 `>=`）：名次由面板给，正常不会撞；真撞上
 * 了也照「先到的在前」摆，和作者读到的一致。
 */
function insertByRank<T>(
  queue: readonly LiveQueued<T>[],
  showing: number,
  item: LiveQueued<T>,
): { queue: readonly LiveQueued<T>[]; showing: number } {
  let at = queue.findIndex((each) => each.rank > item.rank);
  if (at < 0) at = queue.length;
  return {
    queue: [...queue.slice(0, at), item, ...queue.slice(at)],
    showing: showing >= at ? showing + 1 : showing,
  };
}

function replaceAt<T>(
  queue: readonly LiveQueued<T>[],
  index: number,
  item: LiveQueued<T>,
): readonly LiveQueued<T>[] {
  return queue.map((each, at) => (at === index ? item : each));
}

function dropId(
  ids: readonly string[],
  itemId: string,
): readonly string[] {
  return ids.includes(itemId) ? ids.filter((each) => each !== itemId) : ids;
}
