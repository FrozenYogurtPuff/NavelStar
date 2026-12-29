import { HISTORY_WORD, STATUS_WORD, type CardStatus } from "./statusWords";

/**
 * Live mode 的排队规则：哪一条提议什么时候亮、光标什么时候自己动。
 *
 * **作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」** 光标自己动的只有这几下（CONTROL 10-15 定）：
 *
 * 1. 这一次预览里光标还没停在一条待处理的上面（刚进入、AI 一轮提议顺势进来、前面的都处理完了），新到的**第一条**亮起来（`lightFirst`）；
 * 2. 作者自己的动作和它直接带出的跳转：‹ ›、拖动条、列表点一行、点卡（`stepped` / `picked`）；✓ ✕ 之后跳到下一条待处理的、✓✓ / 批量走完跳过去
 *    （会话那一层的 `afterDecision` / `afterTogether`，作者按了才有）；切版本（`picked`）。
 * 3. 除此之外一律不动：生成中再流进来多少条，只排队、计数变；生成完也不跳。
 *
 * ~~AI 每出一条提议，主界面就跳过去……一轮里多条严格按产生顺序逐条来，~~每处至少停约 5 秒~~**下一条到了就当场切过去**（作者 2026-10-11：
 * 「没必要设置最低切换下一条的速度，只要下一条出来了就可以切换」）；这一轮整个生成完，跳回这一次队列里第一条待处理的、停在那里等审批（同一句：
 * 「全部都生成结束，生成完成后，自动跳转回第一条等待用户审批」）；作者自己点过前进 / 后退、或者自己换了页（作者 2026-10-13，`navigated`）、对某一张
 * 提议卡动了手（作者 10-14，`touched`）之后，本轮就别再抢他的屏幕了，新到的照样排队，下一轮再恢复自动跳；生成中胶囊上写「轮播中」（作者 10-11：
 * 「上面proposal轮播可以提示正在轮播中」）~~——这几句都被作者 10-15 那一句推翻：轮播整个拿掉，`advance` / `roundEnd` / `round` / `navigated` /
 * `touched` / `liveCarousel` 和只为它们存在的 `manual` / `generating` / `roundArrived` 一起删了。
 *
 * ## ~~偏好和「当前预览」是两件事（作者 2026-09-22 修订）~~ live mode 永远开着（作者 2026-10-15）
 *
 * ~~`enabled` 是设置里那个勾（跟人走、持久化）；`active` 是这一次预览开没开~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，
 * live mode永远不可禁用，成为程序的默认启用项，不再支持禁用。」`enabled` 那一格、`preference` 事件、`liveInit` 的参数连同「设置里关着时……」
 * 那些分支一起拿掉了，只剩 `active`：这一次预览开没开。胶囊上的「退出」只把它关掉；之后点任意一张提议卡（或者胶囊条上的「进入」）就重新
 * 进入（`entered` + `restored`），当前对话全部仍待处理的那几条一起进队。~~退出 = 关掉全局开关~~（2026-09-14 定稿，09-22 作者推翻：
 * 「点击胶囊中退出 live mode 指的是退出预览模式，设置中不要取消勾选开启 live mode」）。
 *
 * ## 为什么是一份纯函数
 *
 * 这些规矩每一条都跨页面：正文、章树、节拍、时间轴、设定卡……九个界面，谁都可能是
 * 下一条提议的落点。规矩要是散在各个界面里，「该不该跳」就会有九份说法，而这
 * 九份迟早各自漂走。所以判断全在这里做一次，界面只拿结果去画。
 *
 * 也因此这里**不读钟**：`now` 一律由事件带进来（「第一次亮起来是什么时候」这几格记的就是它）。定时器、rAF、滚动、导航都在外面，
 * 这里只说「该做什么」（`LiveEffect`）。~~一轮什么时候开始、什么时候结束也是事件带进来的（`round` / `roundEnd`）~~——10-15 起光标不跟着一轮的
 * 起止动，这两个事件拿掉了（一轮结束时的重算照旧，在会话那一层，走 `recount`）。
 * ~~测试里量不出真实的 5 秒，钟从外面注入，5 秒这条规矩才断得出来~~——最短停留 2026-10-11 撤了（见下面 `advance`）。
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
 * 里。~~界面照现有的话说「有 N 处……」~~——作者 2026-09-24 删了那句话；定位不住的就是「失败」（P1），不进队列。
 */

/*
  ~~`LIVE_MIN_DWELL_MS = 5000`：每一处至少停这么久（作者原话「可能约5秒」），只管跳转节流~~——作者 2026-10-11 撤了：「没必要设置
  最低切换下一条的速度，只要下一条出来了就可以切换」。流过来的一条定位好了就当场切过去（`advance`）；那道闸（状态里的 `shownAt`）和为它约的
  醒来（`wake` 效果、`tick` 事件、会话里那个计时器）一起拿掉——`shownAt` 别处没人读，「走过的」浅影认的是 `revealedAt`。
*/

/**
 * 队列里的一条。
 *
 * `target` 在这一层是不透明的：这里只管排队，落到哪一页哪一段是 L2 的 `LiveTarget`
 * 的事。泛型而不是 `unknown`，是为了让宿主把自己的目标类型原样带出去。
 */
export type LiveQueued<T> = {
  /** **正画着的那一版**。同一处有好几版时，它是 `versions` 里的一个。 */
  itemId: string;
  /**
   * 画什么。**`null` = 这一处画不出来**：定位不住的待处理，已放弃 / 已作废 / 已撤回的，
   * 以及已应用但对不上、或者这一族还没有「已应用」画法的。还在队里的照样占一个位置，走到那一处不画、不锁，胶囊上
   * 说一句为什么（`liveNote`）。~~这一次预览的队列进来了几张卡，总数就是几（作者 2026-09-23）~~——作者 2026-10-12 起
   * 队列随时重算（`recount`）：作废的、更早几轮里处理过的拿掉。
   */
  target: T | null;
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
  /**
   * 第一次亮起来的时刻；没亮过是 null。「下一处没看过的是谁」按它找（`firstUnseen`），
   * 「走过的」浅影也按它认（`liveTrail`）。
   *
   * ~~胶囊上「还有 N 处没看」数的就是这些~~：那句话作者 2026-09-22 让撤了（「胶囊中还有
   * X 处没看的提示去掉」）。这一格照旧记，只是不画。
   */
  revealedAt: number | null;
  /**
   * 这一条现在的结论；`null` 是还待处理。
   *
   * ~~`settled: boolean`，处理掉的那一条跳转时跳过去~~——作者 2026-09-23：「完成的卡片不
   * 自动从队列中去除，也就是说在当前次的队列中显示的卡片不变」。~~处理过的留在原位、总数
   * 不变、前进后退照样经过它~~——**作者 2026-10-12 推翻**：「最近一轮已经确认接受/拒绝的仍然保留，此前所有轮次接受/拒绝的从队列
   * （胶囊数字以及清单）中移除，所有已作废的移除」。结论一变由外面送一次重算（`recount`）：**最近一轮**里处理过的留在原位、前进后退
   * 照样经过它；更早几轮里处理过的、作废的拿掉。留着的已应用画淡一档，别的只标一句。
   */
  outcome: LiveOutcome | null;
  /**
   * 这一处是 AI 这一次回答里**流过来**的（到达 + 定位合上）。**只有这种会被自动跳到**：
   * 进入预览时整批算进来的那些是这条对话里早就摆着的，作者自己在翻，不是刚到的——拿它们
   * 自动跳，一轮新回答开头屏幕就会先被拽去最早那一张旧卡。
   */
  streamed: boolean;
};

/** 还不知道名次（面板还没报上来）：先排在队尾，重算时知道了再补上、挪回原位（`fillRanks`）。 */
export const LIVE_RANK_UNKNOWN = Number.MAX_SAFE_INTEGER;

/** 一条提议的结论，名字照后端 `ChangeStatus`（`pending` 之外那五档）。 */
export type LiveOutcome = "adopted" | "rejected" | "superseded" | "stale" | "reverted";

/** 进入预览时算进队列的一条（`entered` / `restored` 用）。 */
export type LiveSeed<T> = {
  itemId: string;
  target: T | null;
  derivedFrom: string | null;
  rank: number;
  outcome: LiveOutcome | null;
};

/**
 * 重算时外面带进来的一条（`recount`）：这条对话此刻每一条的结论、**属于哪一轮**（作者 2026-10-12）。
 *
 * `round` 是提它的那一轮在后端的 id（变更集的 id 就是轮 id，`change_set.id = round_id`）；不知道（面板没报、老测试）是 `null`，
 * 这一条就**不按轮拿掉**——宁可多留一条，也不凭一个不知道的值把作者刚处理的那一条从清单上抹掉。
 */
export type LiveFact<T> = LiveSeed<T> & { round: string | null };

export type LiveState<T> = {
  // ~~`enabled`：全局持久化偏好；退出当前预览不会改它~~——作者 2026-10-15：「live mode永远不可禁用」，这一格拿掉了。
  /**
   * 这一次预览开没开。~~和上面那个勾是两件事（作者 2026-09-22）~~（那个勾 10-15 没了）。胶囊上「退出」只把它关掉；
   * 关着的时候 AI 新提的不自动跳，作者点一张卡（或者胶囊条上的「进入」）才重新开。
   */
  active: boolean;
  /**
   * 这一次预览的队列**算过没有**（作者 2026-09-23：「当每次离开 preview，重新进入时，会计算
   * 新的待处理队列」）。进入那一刻算一次：这条对话里所有还待处理的，按卡片次序；之后 AI 新提的接进来，~~处理过的不拿掉~~——作者
   * 2026-10-12 起每次有变化都重算一遍（`recount`：作废的、更早几轮处理过的拿掉，撤销回到待处理的放回来）。退出、换对话（~~设置里关掉~~ 10-15 没有这个开关了），
   * 回到没算过。
   *
   * 首次打开页面时预览是开着的（`active`）但队列没算过：第一条流过来的提议到了才算。
   */
  open: boolean;
  /**
   * 这一次的队列是**重算拿空的**：原来有几处，处理完、都拿掉了（CONTROL 2026-10-12：「队列空了就没有光标、胶囊照『全部处理完』
   * 那一套」）。只在队列空着时有人读（`livePosition` / `liveAllHandled`）——进入预览时就没有一条（设置里重新打开、没有待处理的）
   * 照旧不画胶囊，那不是「处理完了」，是「本来就没有」。
   */
  emptied: boolean;
  /**
   * 本轮的提议，**按 `rank` 排**——也就是卡片从上往下那一份次序。
   *
   * ~~按产生顺序~~：2026-09-20 之前这里写的是这句，而实际是「按变得可用的次序」（入队
   * 走的是 `push`，一条晚定位的会掉到队尾）。名不副实的就是那一句，见 `LiveQueued.rank`。
   */
  queue: readonly LiveQueued<T>[];
  /** 正在亮着的是队列里的第几条；没有就是 -1。 */
  showing: number;
  /* ~~`shownAt`：那一条是什么时候亮的——最短停留从这里算~~。最短停留 2026-10-11 撤了。 */
  /*
   * ~~`manual`：作者点过前进 / 后退、或者自己换了页（`navigated`）、或者生成中对某一张提议卡动了手（`cardTaken`，作者 2026-10-14）：本轮不再
   * 自动跳~~、~~`generating`：这一轮 AI 回答还在生成，「轮播中」和「生成完跳回第一条待处理的」读它~~、~~`roundArrived`：这一轮里有没有提议
   * 流进这一次的队列，一条都没有生成完就不跳回去~~——作者 2026-10-15「live mode不自动跳转，只要用户不点击，永远停留在第一条」，没有自动跳、
   * 没有轮播，三格都只剩写的人、没人读了，一起拿掉。
   */
  /** 定位不住的提议，按 itemId 记一次。 */
  unlocatable: readonly string[];
  /**
   * 作者在一张**已处理**的卡上点了 ↗，正看着它**当时的改动**（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」；
   * ~~已处理的点了不进 live~~，作者 09-23 那半句 10-29 推翻了）。`null` = 没在看。
   *
   * **不进队列**：队列是这一次要批阅的那几条，处理过的按轮次留 / 拿（`recount`）——更早几轮的一条进了队，下一次重算就把作者正看着的那一条
   * 拿掉了；也不该让胶囊上「第几处 / 共几处」多出一条不用批阅的。它压在光标上面：有它时正画着的就是它（`liveShowing`），只能看——胶囊不摆
   * 批阅那几颗，作品照样锁着。光标一动（‹ ›、点一张待处理的卡）、熄掉、退出就收掉；别的事件（重算、补进队列、AI 新提的）不动它，也不把它顶掉。
   */
  historic: LiveRecalled<T> | null;
};

/** 正看着的那一条已处理的卡（`LiveState.historic`）：队列那一格的形状，画的那几处照读；`target` 是当时那一份，`outcome` 是它的结论。 */
export type LiveRecalled<T> = LiveQueued<T> & { target: T; outcome: LiveOutcome };

export type LiveEvent<T> =
  /** 当前预览从空队列重新开起来（换对话之后）。偏好开着才送。 */
  | { kind: "enable"; now: number }
  /**
   * 作者点了一张提议卡，**等于进入 live**（作者 2026-09-22：「当点击卡片时应该再次自动进入
   * live mode 模式」）：当前预览开起来。~~但本轮不自动跳——作者正在自己挑看哪一条~~（10-15 起本来就不自动跳）。
   *
   * ~~`reopen`~~：Codex 起的名字，只想着「退出之后再点」。CONTROL 09-23 定了首次加载后点
   * 卡也走这一条（第 5 条），它就不止是「重开」了。
   *
   * 队列里放什么不在这里：紧接着的 `restored` 放当前对话全部待处理，`picked` 选中所点那条。
   */
  | {
      kind: "entered";
      items: readonly LiveSeed<T>[];
      // ~~`manual`：本轮停不停自动跳（点卡进来的 `true`，AI 顺势进来的 `false`）~~——10-15 起没有自动跳，这一格拿掉了。
      now: number;
    }
  /**
   * 进入预览之后，面板**晚一步才读回来**的那几条补进这一次的队列（面板分批读、重读都会晚到）。
   *
   * **只插，不跳、不闪、不改已经在队里的**：它补的是「总数」，不是一次到达。
   */
  | { kind: "restored"; items: readonly LiveSeed<T>[]; now: number }
  // ~~`preference`：设置页主动改变持久化偏好；关闭同时结束当前预览、挡住之后的新提议~~——作者 2026-10-15 设置里那个开关拿掉了。
  /**
   * 作者点胶囊上的「退出」：**只结束当前预览**——队列清空、diff 收掉、解锁，偏好不动
   * （作者 2026-09-22：「点击胶囊中退出 live mode 指的是退出预览模式，设置中不要取消勾选」）。
   */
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
  /**
   * 作者在侧栏点了某一条（普通模式下的单条预览走的也是这条路），或者胶囊上切了「第 N 版」。~~生成中这一下算作者接手本轮（`cardTaken`，
   * 作者 2026-10-14）~~——10-15 起没有轮播可停。
   */
  | {
      kind: "picked";
      itemId: string;
      target: T | null;
      /** 同 `proposed`：卡片从上往下那一份次序里的名次。见 `LiveQueued.rank`。 */
      rank: number;
      /** 点的是一张已经有结论的卡（它不在这一次的队列里时，照这个结论插进去）。 */
      outcome?: LiveOutcome | null;
      now: number;
    }
  /** 作者点了胶囊上的前进 / 后退。 */
  /** 胶囊上前进 / 后退是 ±1；live 面板上点队列里的某一行，隔几处走几步（作者 2026-09-23 P4）。 */
  | { kind: "stepped"; delta: number; now: number }
  /*
   * ~~`navigated`：作者自己换了页（CONTROL 10-13 问「生成中自己换页要不要也算接手」，作者答「算」）——本轮置 `manual`，不再把他拽回提议那一页~~
   * ——10-15 起 live 本来就不拽人（「只要用户不点击，永远停留在第一条」），这一下只剩置一个没人读的 `manual`，连同会话里的 `authorTurn` 拿掉了。
   */
  /**
   * 这一处不看了：再点一次那张亮着的卡、作者自己换到别的章去、或者那一行从清单上没了。
   *
   * 和 `exit` 分开：`exit` 是「这一次预览到此为止」——队列清空、当前预览停掉；`dismiss`
   * 只是把光标收回来，**队列一条不动、预览照旧开着**。没看过的还是没看过，作者只是
   * 从这一处走开了，侧栏里它们照旧待处理。
   *
   * 也**不顺势亮下一条**：作者刚做的动作就是「别看了」，紧接着弹出另一处 diff 是抢屏。
   */
  | {
      kind: "dismiss";
      // ~~`card`：是作者再点那张亮着的卡熄掉的，生成中算他接手本轮（`cardTaken`，作者 2026-10-14）~~——10-15 起没有轮播可停。
    }
  /*
   * ~~`touched`：作者在协作历史里对某一张提议卡动了手，生成中算他接手本轮（`cardTaken`，作者 2026-10-14：「点击具体卡片时，停止 live mode
   * 轮播」）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条」。没有轮播，这一下只剩置一个没人读的 `manual`，连同
   * `ChangeListPanel.tsx` 卡上五只手先报的 `onCardTouched`（be 的 `270f75b`）一起拆了。
   */
  /**
   * 这一条的结论变了：作者（在侧栏或胶囊上）应用 / 放弃 / 撤销了它，或者同组另一版被采纳、
   * 它被顶掉了。`target` 是它此刻该怎么画（已应用且对得上 → 淡一档的那一份；别的 → `null`）。
   *
   * **这一下只换结论和画法：原位不动、光标不动、不往下跳**。~~（作者 2026-09-23：「完成的卡片不自动从队列中去除」）~~——作者
   * 2026-10-12 起拿不拿掉归紧跟着的那一次重算（`recount`）管：它要知道「这一条是哪一轮的、最近一轮是哪一轮」，这一下手上没有。
   * ~~应用完就放行下一条，不再等满 5 秒~~——那是「处理掉的离队」那一版的规矩。
   */
  | { kind: "decided"; itemId: string; outcome: LiveOutcome | null; target: T | null; now: number }
  /**
   * **重算这一次的队列**（作者 2026-10-12：「每一轮对话结束、生成了新的条目，以及每次一点击接受/拒绝导致旧的条目失效等等后，就重新
   * 计算……当点击撤销等，导致发生变化的时候，也要重新计算」）。外面带一份这条对话此刻**每一条**的结论和轮次（`items`，目录里有的全部）
   * 和「最近一轮是哪一轮」（`latestRound`，`null` = 不知道，不按轮拿掉）进来，这里不读钟、不自己去读清单（CONTROL 定的第 5 条）。
   *
   * 留什么（CONTROL 2026-10-12 第 1 条）：待处理的不管哪一轮都留（预览中途变得定位不住、判成「失败」的也算待处理）；**最近一轮**里处理
   * 过的留；更早几轮里处理过的拿掉；作废的不管哪一轮都拿掉——几版合成一格时只把作废那一版从花名册里拿掉，这一格照剩下那一版算。撤销
   * 之后回到待处理、已经不在队里的那几条按名次放回原位。光标怎么落见 `recount` 那个函数。
   */
  | { kind: "recount"; items: readonly LiveFact<T>[]; latestRound: string | null; now: number }
  /**
   * 这一条要改画另一份，别的一概不动（不记「这一处变了」、不闪）：作品在它底下变了（同一章
   * 前面一条刚被应用），判定层给它重新定了位。见会话里 `noteProposalLocated` 那一段。
   */
  | { kind: "retarget"; itemId: string; target: T | null }
  /**
   * 作者在一张**已处理**的卡上点了 ↗：live 开着（没开就开起来，队列由会话先算好，同点待处理的卡），画它当时的改动（`LiveState.historic`），跳过去。
   */
  | { kind: "recalled"; itemId: string; target: T; outcome: LiveOutcome; now: number };
  /*
   * ~~`round`：新一轮 AI 回答开始，恢复自动跳、记下这一轮在生成~~；~~`roundEnd`：这一轮整个结束了，「轮播中」收掉、跳回第一条待处理的（作者
   * 2026-10-11：「全部都生成结束，生成完成后，自动跳转回第一条等待用户审批」）~~——作者 2026-10-15 推翻：「live mode不自动跳转，只要用户不点击，
   * 永远停留在第一条」。两个事件拿掉；一轮结束时的那一次重算照旧（会话那一层的 `noteRoundEnd` → `recount`）。
   */
/* ~~`| { kind: "tick"; now: number }`：外面约好的那一刻到了~~——只有最短停留约过那一刻，2026-10-11 跟着它撤了。 */

/**
 * 该做什么。
 *
 * 只有这两样：跳过去画（`reveal`）、原地闪一下（`highlight`）。~~到点再叫我一次（`wake`）~~——只为最短停留约，2026-10-11 跟着它撤了。
 * 收起 overlay、解锁正文这些不在这里——它们是从状态渲染出来的，不是一次动作；写成效果就会有第二份真相。
 */
export type LiveEffect<T> =
  | { kind: "reveal"; itemId: string; target: T }
  | { kind: "highlight"; itemId: string };

export type LiveStep<T> = {
  state: LiveState<T>;
  effects: LiveEffect<T>[];
};

export type LiveKind = "ordinary" | "waiting" | "showing";

/** ~~`liveInit(enabled)`~~：偏好那一格 10-15 拿掉了，一开始就是开着的。 */
export function liveInit<T>(): LiveState<T> {
  return {
    active: true,
    open: false,
    emptied: false,
    queue: [],
    showing: -1,
    unlocatable: [],
    historic: null,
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
        今天只有「换了一条对话」那一处送它，紧跟在 `exit` 后面：这一下只把预览重新开起来，
        队列没算过（`open: false`）——这条对话里 AI **新提**的第一条到了才算，首次打开 /
        换对话不自动补亮历史（CONTROL 2026-09-23 第 5 条）。

        ~~`liveInit<T>(true)`，从头开始~~：那时它还兼着「设置里重新打开」。设置那一路
        2026-09-21 起走 `preference`（~~那个事件~~ 10-15 随设置里的开关一起拿掉了）。
      */
      return { state: { ...state, active: true }, effects };

    case "entered": {
      /*
        **进入预览：这一次的队列就是这一份，算一次。** 作者点了一张卡（「当点击卡片时应该再次
        自动进入 live mode 模式」），或者 AI 在预览没开时提了新的、或者设置里重新打开——三处
        都由会话把这条对话此刻的待处理整批递进来。

        整批进来的这些都不会自己亮（`streamed: false`）：它们是早就摆着的卡。AI 顺势带进来的那一下，紧跟着的 `proposed` 把那一条认作到达，
        光标空着、它就亮起来（`lightFirst`）。~~作者点卡进来的那一次本轮还停掉自动跳（`manual`）……AI 顺势带进来的那一下不清掉作者已经接的手~~
        ——10-15 起没有自动跳（作者：「live mode不自动跳转，只要用户不点击，永远停留在第一条」），`manual` 那一格拿掉了。~~`if (!state.enabled)
        return`~~：live 永远开着（作者 10-15）。
      */
      let next: LiveState<T> = {
        ...state,
        active: true,
        open: true,
        emptied: false,
        queue: [],
        showing: -1,
        unlocatable: [],
      };
      next = seed(next, event.items, event.now, false);
      return { state: next, effects };
    }

    case "restored":
      if (!state.open) return { state, effects };
      return { state: seed(state, event.items, event.now, false), effects };

    // ~~case "preference"~~：设置里的开关 10-15 拿掉了（作者：「live mode永远不可禁用」）。

    case "exit":
      /*
        只结束这一次预览：队列、光标、自动跳全清，偏好原样（见 `exit` 事件上那一段）。
        下一次进入重新算队列——这一次里处理过的，下一次就不在了。
      */
      return { state: { ...liveInit<T>(), active: false }, effects };

    /*
      ~~case "round"~~：放开「本轮别自动跳」、记下这一轮在生成、当场 `advance` 到最新那一条；~~case "roundEnd"~~：「轮播中」收掉，跳到这一次队列里
      第一条待处理的（作者 2026-10-11：「全部都生成结束，生成完成后，自动跳转回第一条等待用户审批」）——作者 2026-10-15 推翻：「live mode不自动跳转，
      只要用户不点击，永远停留在第一条」。生成完光标不动。
    */

    case "proposed": {
      // 退出之后新到的提议不亮，也不排队：作者点一张卡（或者胶囊条上的「进入」）才重新进入。
      if (!state.active) return { state, effects };
      const at = indexOfItem(state.queue, event.itemId);
      let next: LiveState<T>;
      if (at < 0) {
        /*
          新到的一条接进这一次的队列（按名次——新一轮的卡名次靠后，自然接在队尾），**总数
          加一**。~~定位不住的也占一个位置：它是一张待处理的卡，只是主界面画不出来~~——作者 2026-09-24（P6）起会话不再送定位不住的
          进来（`session.tsx` 的 `fireReadyProposals` / `seedOf`）；这一支留着，状态机本身不挑。
        */
        next = enqueue(
          state,
          { ...event, outcome: null, streamed: true },
          event.now,
          effects,
        );
        if (event.target === null) next = markUnlocatable(next, event.itemId);
        // ~~这一轮流进来了一条：生成完要跳回第一条待处理的（`roundEnd`）~~——10-15 起生成完不跳。
      } else if (state.queue[at].itemId !== event.itemId) {
        /*
          报上来的是这一处**没在画**的那一版（作者切回了第 1 版，而面板每次重读会把这
          一处的每一版都报一遍）。它的落点不能盖到正画着的那一版头上——那样屏幕上就是
          「卡说的是第 1 版，画的位置是第 2 版的」。这一拍什么都不做。
        */
        return { state, effects };
      } else {
        /*
          同一条又来一次：合到原来那一条上，不排第二次，位置也不动。

          **两种「又来一次」**：它是进入预览时整批算进来的（`streamed: false`），现在才真正
          流到——这是它的到达，标成流过来的、可以自动跳，**不**记「这一处变了」（面板常常
          比对话那一侧先读到它）；或者它本来就是流过来的，内容又长出来了——记一笔、正亮着
          就闪一下。
        */
        const held = state.queue[at];
        const arriving = !held.streamed;
        next = {
          ...state,
          queue: replaceAt(state.queue, at, {
            ...held,
            target: event.target,
            streamed: true,
            changedAt: arriving ? held.changedAt : event.now,
          }),
          unlocatable:
            event.target === null
              ? addId(state.unlocatable, event.itemId)
              : dropId(state.unlocatable, event.itemId),
          // ~~`roundArrived`：整批算进来的旧卡这一拍才真流到，算这一轮流进来的~~（10-15 拿掉了，见 `LiveState`）。
        };
        if (!arriving && at === state.showing && event.target !== null) {
          effects.push({ kind: "highlight", itemId: event.itemId });
        }
      }
      // ~~`advance`：流进来一条就跳过去~~（作者 10-15：「live mode不自动跳转」）——只在光标空着时亮新到的第一条。
      return { state: lightFirst(next, event.now, effects), effects };
    }

    case "picked": {
      // 点了一张待处理的卡（或者胶囊上切版本）：正看着的那一条已处理的收掉（`historic`）。
      if (state.historic !== null) return liveReduce({ ...state, historic: null }, event);
      // 普通模式下这就是「单条预览」：队列里只留作者点的这一条。
      if (!state.active) {
        if (event.target === null) {
          return { state: markUnlocatable(state, event.itemId), effects };
        }
        const only: LiveQueued<T> = {
          itemId: event.itemId,
          target: event.target,
          versions: [event.itemId],
          rank: event.rank,
          arrivedAt: event.now,
          changedAt: null,
          revealedAt: null,
          outcome: null,
          streamed: false,
        };
        const seeded: LiveState<T> = {
          ...state,
          queue: [only],
          showing: -1,
          unlocatable: dropId(state.unlocatable, event.itemId),
        };
        return { state: reveal(seeded, 0, event.now, effects), effects };
      }
      // ~~生成中作者自己挑了一条看：本轮算他接手（`cardTaken`，作者 2026-10-14）~~——10-15 起流过来的本来就不拽人。
      const taken = state;
      const at = indexOfItem(taken.queue, event.itemId);
      if (at < 0) {
        /*
          作者点的这一条不在这一次的队列里（面板还没报上来，或者预览开着时点了一张早就处理过
          的卡）。**按 `rank` 插**，不是 `push` 到队尾：队列的次序是作者在清单上读到的那一份。
        */
        const placed = insertByRank(taken.queue, taken.showing, {
          itemId: event.itemId,
          target: event.target,
          versions: [event.itemId],
          rank: event.rank,
          arrivedAt: event.now,
          changedAt: null,
          revealedAt: null,
          outcome: event.outcome ?? null,
          streamed: false,
        });
        const appended: LiveState<T> = {
          ...taken,
          ...placed,
          unlocatable:
            event.target === null
              ? addId(taken.unlocatable, event.itemId)
              : dropId(taken.unlocatable, event.itemId),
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
        现在给我画这一版」。所以 `itemId` 跟着换。
      */
      const refreshed: LiveState<T> = {
        ...taken,
        queue: replaceAt(taken.queue, at, {
          ...taken.queue[at],
          itemId: event.itemId,
          target: event.target,
        }),
      };
      return { state: reveal(refreshed, at, event.now, effects), effects };
    }

    case "stepped": {
      // 光标一动，正看着的那一条已处理的收掉（`historic`），从光标原来那一格走。
      if (state.historic !== null) return liveReduce({ ...state, historic: null }, event);
      // ~~按下去就算作者接管了本轮（置 `manual`）~~——10-15 起没有自动跳可接管。到头了（已经在头 / 尾）原样返回。
      const to = state.showing + event.delta;
      if (to < 0 || to >= state.queue.length) return { state, effects };
      return { state: reveal(state, to, event.now, effects), effects };
    }

    // ~~case "navigated"~~：作者自己换了页就置 `manual`（作者 10-13「算」接手）——10-15 起 live 不拽人，拿掉了。

    case "decided": {
      // 正看着它当时的改动、它的结论又变了（撤回了……）：那一份不再是它的样子，收掉（`historic`）。
      if (state.historic !== null && state.historic.itemId === event.itemId && state.historic.outcome !== event.outcome) {
        return liveReduce({ ...state, historic: null }, event);
      }
      const at = indexOfItem(state.queue, event.itemId);
      if (at < 0) return { state, effects };
      const held = state.queue[at];
      /*
        **报上来的是这一处没在画的那一版**（同一处有好几版，`versions`）。

        - 它被采纳了：这一处的结论就是它，画它（`itemId` 换成它）。采纳一版、同处别的版作废（后端 `_supersede`），作者眼里是「这一处采纳了」。
        - 别的结论（作废、拒绝、过期、回到待处理）：**不动这一处**。最常见的是「采纳了另一版、它跟着作废」——每张卡、兜底那一份各自重读，
          两版的结论谁先报到不一定；照收的话「已采纳」被后报的「已作废」顶掉，各档的数多出一档作废、少一档采纳，拖动条那一格的落点也
          被换成作废那一版的空落点（作者 10-11：「接纳新出的修改，导致旧修改作废之后……索引数和滑动条里的分类都会错误」）。
          同 `proposed` 那一支「没在画的那一版不盖正画着的」、会话里撤回那一支「那一处画的是另一版时不动它」。
      */
      if (held.itemId !== event.itemId) {
        if (event.outcome !== "adopted") return { state, effects };
        return {
          state: {
            ...state,
            queue: replaceAt(state.queue, at, { ...held, itemId: event.itemId, outcome: "adopted", target: event.target }),
          },
          effects,
        };
      }
      // 面板每次重读都会把有结论的那几条再报一遍：结论、画法都没变就原样返回。
      if (held.outcome === event.outcome && held.target === event.target) {
        return { state, effects };
      }
      const marked: LiveState<T> = {
        ...state,
        queue: replaceAt(state.queue, at, {
          ...held,
          outcome: event.outcome,
          target: event.target,
        }),
      };
      // `showing` 是作者停在第几处这个光标，**不动**：「胶囊停在它身上」。拿不拿掉、光标落到哪归紧跟着的那一次 `recount`。
      return { state: marked, effects };
    }

    case "recount":
      // 队列还没算过（首次打开、退出之后）就没有可重算的：进入预览那一下自己算。
      if (!state.open) return { state, effects };
      return { state: recount(state, event.items, event.latestRound, event.now, effects), effects };

    case "retarget": {
      const at = indexOfItem(state.queue, event.itemId);
      if (at < 0 || state.queue[at].itemId !== event.itemId) return { state, effects };
      if (state.queue[at].target === event.target) return { state, effects };
      return {
        state: {
          ...state,
          queue: replaceAt(state.queue, at, { ...state.queue[at], target: event.target }),
        },
        effects,
      };
    }

    case "dismiss":
      // 只收光标（正看着的那一条已处理的也收掉，`historic`）。不亮下一条，也不动 `active` / `queue`（~~`enabled`~~ 10-15 拿掉了；~~作者再点那张亮着的卡熄掉它，生成中算他接手~~，同上）。
      return { state: state.showing < 0 && state.historic === null ? state : { ...state, showing: -1, historic: null }, effects };

    case "recalled": {
      // 已处理的卡 ↗（作者 10-29）：开着 live、压在光标上面画它当时的改动，跳过去。队列、光标一格不动（`LiveState.historic` 抬头）。
      const historic: LiveRecalled<T> = {
        itemId: event.itemId,
        target: event.target,
        versions: [event.itemId],
        rank: LIVE_RANK_UNKNOWN,
        arrivedAt: event.now,
        changedAt: null,
        revealedAt: event.now,
        outcome: event.outcome,
        streamed: false,
      };
      effects.push({ kind: "reveal", itemId: event.itemId, target: event.target });
      return { state: { ...state, active: true, historic }, effects };
    }

    // ~~case "touched"~~：生成中对某一张卡动了手就停轮播（作者 10-14）——10-15 起没有轮播，拿掉了。
  }
}

/*
 * ~~`cardTaken`：生成中作者对某一张提议卡动了手，本轮就算他接手（作者 2026-10-14：「点击具体卡片时，停止 live mode 轮播」）——置 `manual`，
 * 「轮播中」收掉、之后流过来的不自动亮、生成完不跳回第一条待处理的~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条」。
 * 没有轮播可停，连同 `touched` 事件、`dismiss` 的 `card`、`picked` 里那一句一起拿掉（be 的 `270f75b`）。
 */

/**
 * 三态：由队列和「正在亮的是第几条」算出来，不另存一份。
 *
 * 光标停在一处画不出来的那一条上（已放弃、定位不住……）时屏幕上没有 diff，所以不算
 * showing，作品也跟着解锁。
 */
export function liveKind<T>(state: LiveState<T>): LiveKind {
  if (liveShowing(state)) return "showing";
  if (state.active && firstUnseen(state.queue) >= 0) return "waiting";
  return "ordinary";
}

/**
 * 画着 diff 就锁住作品：要改字，先应用 / 放弃，或者退出。
 *
 * **画着「已应用」那一份淡的也锁**（CONTROL 2026-09-23 F）：画的是预览，不是编辑器。
 */
export function liveIsLocked<T>(state: LiveState<T>): boolean {
  return liveKind(state) === "showing";
}

/**
 * 锁着的时候，换掉 / 追加整部作品的那一步（数据迁移、作品包的导入 / 切换 / 新建、历史版本的还原 / 拿回这一章、导入 TXT 的最后一步）
 * 按不下去，按钮旁边说的那一句。`what` 是那一步叫什么（「导入」「还原、拿回这一章」）。
 *
 * 作者 10-14：「为什么现在点数据迁移毫无反应」——~~闸放在开框之前，框都不该出来~~（L8），连导出、翻历史这些只读的也一起挡了，
 * 而且一个字不说。CONTROL 定：框照开，只读的照常用，只有那一步按不下去，旁边写明为什么、怎么解。
 *
 * 怎么解：~~「或者先把这一条处理掉」~~（单子上的原话）换成「把待处理的提议都处理完」——e2e 量的（fe-live-locked-menu 探针）：只有一条时
 * 应用 / 放弃它，预览收了、这一步当场解开；有两条时处理掉眼前这一条，live 自己跳到下一条待处理的（作者 2026-09-27），照样画着、照样锁。
 * 「这一条」只在它是最后一条时说得对。`live-locked-menu.spec.ts` 两半各钉一条。
 */
export function liveLockedStep(what: string, recalled = false): string {
  // 看历史修改时（已处理的卡 ↗，`recalled`）锁着的理由同一个，解法只剩退出：那时没有「把待处理的处理完」可言（CONTROL 10-29 定，分开说）。
  if (recalled) return `${liveLockLead(true)}，先不能${what}。退出审阅再做。`;
  // ~~「live mode 正在看提议，先不能…：在胶囊上退出 live mode，或者把待处理的提议都处理完。」~~——作者 10-29：文案自查（「能短就短」），CONTROL 定。
  return `${liveLockLead(false)}，先不能${what}。退出审阅，或者把待处理的提议处理完。`;
}

/**
 * live 画着改动、作品锁着时，各处那一句的开头：在预览提议，还是在查看历史修改（已处理的卡 ↗，`Session.liveRecalled`）。大纲、故事线设置、笔记、浮窗、
 * 上面那一句都从这里取，两种说法只写这一处（CONTROL 10-29：「看历史修改时那几句……分开说」）。~~「live mode 正在看提议」「live mode 正在正文上画改动」~~。
 */
export function liveLockLead(recalled: boolean): string {
  return recalled ? `正在查看${HISTORY_WORD}` : "正在审阅提议";
}

/** 光标停着的那一处，画不画得出来都算。没有光标是 `null`。 */
export function liveCursor<T>(state: LiveState<T>): LiveQueued<T> | null {
  return state.showing < 0 ? null : (state.queue[state.showing] ?? null);
}

/**
 * 正画着的那一条：光标停着、而且画得出来的（`target` 不是 `null`）。
 *
 * 已应用、对得上的那一条也在这里——画的是它自己记下的前后两版，淡一档（`liveFaint`）。
 */
export function liveShowing<T>(
  state: LiveState<T>,
): (LiveQueued<T> & { target: T }) | null {
  // 正看着一条已处理的卡当时的改动：画的是它（压在光标上面，`LiveState.historic`）。
  if (state.historic !== null) return state.historic;
  const item = liveCursor(state);
  if (item === null || item.target === null) return null;
  return item as LiveQueued<T> & { target: T };
}

/** 正画着的那一条是不是「已应用」那一份（画淡一档）。 */
export function liveFaint<T>(state: LiveState<T>): boolean {
  return liveShowing(state)?.outcome === "adopted";
}

/**
 * 正文先不能打字的那一条和那几章（作者 11-01：预览拆章 / 合章 / 节拍范围这几类时锁正文，单子 order-fe-preview-lock 第 1 条）。三格同时成立
 * 才锁，第四格（屏幕上这一章是不是其中一章）归正文那一屏问：
 *
 * 1. 正画着一条提议（`liveShowing`）；
 * 2. 它**还待处理**：已采纳那一份画淡一档时没有东西要保护了，`outcome` 有了结论就不锁。**↗ 进来看的已处理的卡（`historic`）也是这一格挡的**：
 *    它压在光标上面、一定带着结论（`LiveRecalled.outcome`），那时正文另有只读（`Session.liveRecalled`），说的也是另一句。~~单独问一句
 *    `state.historic !== null`~~——刀打下去不红（它的结论先把它挡了），删了；
 * 3. 它是打字会让它作废的那几类：`voids` 交出它动到的那几章（`liveTarget.ts` 的 `typingVoids`），别的类交 `undefined`。
 *
 * 什么时候解（第 4 条）：应用 / 放弃（结论有了）、翻到别的提议（光标换了一条）、退出（没有光标）——都是从状态算出来的，不另记一份。
 */
export function liveTypingLock<T>(
  state: LiveState<T>,
  voids: (target: T) => readonly string[] | undefined,
): { target: T; chapterIds: readonly string[] } | null {
  const shown = liveShowing(state);
  if (shown === null || shown.outcome !== null) return null;
  const chapterIds = voids(shown.target) ?? [];
  return chapterIds.length === 0 ? null : { target: shown.target, chapterIds };
}

/**
 * 队列里这一格现在算哪一档——胶囊上那一句（`liveNote`）、live 面板那一行的状态点、「待处理 X · 已采纳 Y · 已拒绝 Z · 失败 W」那几个数
 * 都读它（作者 2026-09-23 P4：「数字和胶囊读同一份状态」）。有结论的就是那个结论；没结论而落点是 `null` 的（预览中途变得定位不住）
 * 是「失败」；其余是待处理。
 */
export function liveSlotStatus<T>(slot: LiveQueued<T>): CardStatus {
  if (slot.outcome !== null) return slot.outcome;
  return slot.target === null ? "failed" : "pending";
}

/**
 * 批阅完光标停着的这一条之后，**下一条要审批的**在队列里哪一格（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的
 * 条目」）：光标之后第一条待处理的；后面没有了就绕回队列里第一条待处理的；一条都没有了是 `null`（停下）。光标自己那一格不算。
 *
 * 「待处理」照 `liveSlotStatus`（和 live 面板「待处理 X」、`liveAllHandled` 同一个口径）：已采纳、已拒绝、失败的都跳过。光标没停在
 * 哪一处时从队首找起。
 */
export function liveNextPending<T>(state: LiveState<T>): number | null {
  const count = state.queue.length;
  const from = state.showing < 0 ? -1 : state.showing;
  const steps = from < 0 ? count : count - 1;
  for (let step = 1; step <= steps; step += 1) {
    const at = (from + step) % count;
    if (liveSlotStatus(state.queue[at]) === "pending") return at;
  }
  return null;
}

/**
 * 这一次 live 的队列里**一条待处理的都不剩了**——胶囊变绿、「退出 live mode」成为最醒目的那一颗（作者 2026-09-27：「live mode
 * 全部完成后，胶囊颜色可以变绿色表示已经可以结束」）。
 *
 * 「待处理」就是 live 面板上「待处理 X」那个数的口径：逐格问 `liveSlotStatus`，是 `pending` 的才算，**不另起一套**。所以已采纳、
 * 已拒绝、失败（预览中途变得定位不住的，本来就没法再应用）都算处理完；撤销一条（结论清回 `null`、回到待处理）、AI 新提的一条进了
 * 这次队列，它就又是 `false`。~~队列是空的不算：没有东西可完成~~——**重算拿空的算**（`emptied`，CONTROL 2026-10-12：「队列空了就
 * 没有光标、胶囊照『全部处理完』那一套」）：处理过的拿掉之后一条不剩，就是全部处理完了。进入预览时本来就空着的照旧不算。
 */
export function liveAllHandled<T>(state: LiveState<T>): boolean {
  if (state.queue.length === 0) return state.emptied;
  return state.queue.every((slot) => liveSlotStatus(slot) !== "pending");
}

/**
 * 光标停着的那一处的状态**用一个词怎么说**：已应用 / 已拒绝 / 失败……待处理的、没有光标的是 `null`。判哪一档走 `liveSlotStatus`，和
 * live 面板上那一行的状态点同一个判据。
 *
 * **胶囊上不再摆出来**（作者 2026-09-27：「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示状态小签」）：状态由整枚胶囊的
 * 配色说（`liveCursorStatus`），这个词只留给读屏（胶囊里一段看不见的文字）。~~胶囊上照这个词摆一颗小签~~；~~已采纳的回 `null`、由整枚
 * 变绿来说（同日上午那一版）~~——现在四种都由配色说，读屏那一段四种都要有词，所以已采纳的也回「已应用」。
 */
export function liveNote<T>(state: LiveState<T>): string | null {
  const item = liveCursor(state);
  if (item === null) return null;
  const status = liveSlotStatus(item);
  return status === "pending" ? null : NOTE[status];
}

/**
 * 光标停着的那一处的状态（`liveSlotStatus`）；没有光标是 `null`。胶囊按它整枚换色（作者 2026-09-27）：已采纳用完成那一套绿、已拒绝
 * 淡红、失败（以及被顶掉 / 过期 / 旧的撤回）淡灰、~~待处理平常白~~（在 live 里待处理那一条上金色那一档，CONTROL 2026-10-15，`LiveHead.tsx` 的
 * `liveBarColor`）；全部处理完时一律用完成那一套（`LiveHead.tsx` 的 `headTone`；~~`LiveCapsule.tsx` 的 `capsuleTone`~~，2026-10-05 胶囊并进 live 卡的抬头）。
 */
export function liveCursorStatus<T>(state: LiveState<T>): CardStatus | null {
  const item = liveCursor(state);
  return item === null ? null : liveSlotStatus(item);
}

/**
 * 胶囊上各档怎么说：和卡首行那个状态 badge 同一张词表（`statusWords.ts`，作者 2026-09-24 P6：~~已放弃~~ → 已拒绝）。
 *
 * - 已采纳说「已采纳」（~~「已应用」，作者 2026-09-23：「显示背景更淡的 diff，表示已被应用」~~——作者 11-16「这一行也写「已采纳」」，全软件一个词，同 `STATUS_WORD`）。
 *   ~~作者 2026-09-27 上午改成整枚胶囊变绿、这一档不再说~~——同日下午四种状态都改由配色说、小签全撤，这张表只剩读屏那一段用（见 `liveNote`），已采纳那一档回来了。
 * - 定位不住的那一条：~~「在侧栏里看」~~——作者 2026-09-24：「胶囊有时候出现的『在侧栏里看』是什么意思？看不懂，可以删掉。」定位不住 =
 *   用不上 = 失败（P1），进入预览时本来就不排它；这里只剩**预览中途**变得定位不住的那一条（作品被改了），胶囊上说「失败」，和卡上那个
 *   badge 同一个词。
 */
const NOTE: Record<Exclude<CardStatus, "pending">, string> = {
  adopted: STATUS_WORD.adopted,
  failed: STATUS_WORD.failed,
  rejected: STATUS_WORD.rejected,
  superseded: STATUS_WORD.superseded,
  stale: STATUS_WORD.stale,
  reverted: STATUS_WORD.reverted,
};

/**
 * **当前这一处前面、已经走过、还待处理的那几处**——当前这一条不在里面（作者 2026-09-20：
 * 「比如我添加了五个设定卡片，在 T step 中看不到前 T-1 个 step 的内容。应该保持前 T-1 个
 * step 和最新的 T step 同时显示，前面的 T-1 个 step 可以是颜色非常浅的 diff，最后一个 step
 * 是正常的 diff 显示。」）。
 *
 * 三道判据一起：亮过（`revealedAt !== null`）、**排在当前这一处前面**、还待处理。
 *
 * ~~判据只是「亮过」，不看排在前后：作者按「上一处」退回去看时，排在他后面的那几处是已经
 * 走过的，照样该留在屏幕上。~~ 作者 2026-09-22 12:43 报这就是 bug：「live mode 回退有问题，
 * 比如从 7/8 前进到 8/8，再退回到 7/8，8/8 的内容仍然存在」。他说的「前 T-1 个 step」
 * 按的是**此刻站在第几处**，不是「一路走过哪些」——退回第 7 处，T 就是 7。
 *
 * 有结论的不在里面：已应用的那一份只在光标停在它身上时画（淡一档，`liveFaint`），不和
 * 走过的浅影叠成同一个浅度——两件事画成一个样子，作者分不出哪一处是「看过了」、哪一处
 * 是「已经改进书里了」。
 *
 * 没有正在看的那一处时（走开了）不按位置切，亮过的都算：那时没有「此刻站在第几处」可比。
 *
 * **次序就是队列的次序**（= 卡片从上往下那一份，见 `LiveQueued.rank`），不在这里另排。
 */
export function liveTrail<T>(
  state: LiveState<T>,
): readonly (LiveQueued<T> & { target: T })[] {
  const current = liveCursor(state);
  const here = state.showing;
  return state.queue.filter(
    (one, index): one is LiveQueued<T> & { target: T } =>
      one.target !== null &&
      one.outcome === null &&
      one.revealedAt !== null &&
      one !== current &&
      (here < 0 || index < here),
  );
}

/**
 * 胶囊上那句「第 n / N 处」。
 *
 * `total` 是**这一次预览的队列此刻有几处**——进入时算的待处理，加上之后流过来的，每次重算之后的那个数（`recount`）。~~这一次里处理
 * 掉的**照旧算在里面**（作者 2026-09-23：「在当前次的队列中显示的卡片不变」）~~——作者 2026-10-12：更早几轮处理过的、作废的「从
 * 队列（胶囊数字以及清单）中移除」，最近一轮处理过的照旧算。`at` 是从 1
 * 数起的第几处，**没有光标时是 0**（走开了）——胶囊这时候照旧在，退回「共 N 处」。光标停在
 * 画不出来的那一处上照样报它的位置：它是一张卡，只是屏幕上没有 diff。
 *
 * 队列空着回 `null`：这一次还没有可看的，胶囊整个不画。**重算拿空的例外**（`emptied`）：回 `0 / 0`，胶囊照「全部处理完」那一套
 * 画（`liveAllHandled`，CONTROL 2026-10-12）——作者刚把最后一条处理掉，胶囊不该一下子不见了、连「退出」都没处按。
 */
export function livePosition<T>(
  state: LiveState<T>,
): { at: number; total: number } | null {
  if (state.queue.length === 0) return state.emptied ? { at: 0, total: 0 } : null;
  return {
    at: liveCursor(state) === null ? 0 : state.showing + 1,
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

/**
 * 还有几处没亮过（待处理的）。
 *
 * ~~胶囊上那句「还有 N 处没看」~~：作者 2026-09-22 让撤了那句话，这个数照旧算、照旧放进
 * `session.liveNav`，只是界面上不再画。
 */
export function liveUnseenCount<T>(state: LiveState<T>): number {
  return state.queue.filter(
    (item) => item.outcome === null && item.target !== null && item.revealedAt === null,
  ).length;
}

/** 定位不住、主界面画不出来的有几处（~~「有 N 处……」那句话~~ 2026-09-24 删了，产品里没有人再读这个数）。 */
export function liveUnlocatableCount<T>(state: LiveState<T>): number {
  return state.unlocatable.length;
}

/*
 * ~~`liveCarousel`：胶囊上写不写「轮播中」（作者 2026-10-11：「上面proposal轮播可以提示正在轮播中」）——这一轮还在生成、还在自动跟着跳~~——作者
 * 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条」。没有轮播，这一句不再有（补充单一说它跟着胶囊条走，作废）。
 */

/**
 * 光标空着时亮新到的第一条（CONTROL 2026-10-15 定的第 1 条）：这一次预览里光标还没停在一条**待处理**的上面——刚进入、AI 一轮提议顺势进来、
 * 前面的都处理完了（光标停在已采纳 / 已拒绝那一格上，或者重算拿空了）——新流进来的**第一条**（队列里排得最前、还没亮过的那一条）亮起来。
 * 光标停在待处理的那一条上时一律不动：生成中再流进来多少条，只排队、计数变。
 *
 * ~~`advance`：流过来的一条定位好了就当场切过去；好几条一起等着时只跳一次、停在最新那一条~~——作者 2026-10-15：「live mode不自动跳转，只要用户
 * 不点击，永远停留在第一条。」
 *
 * **只亮流过来的那几条**（`streamed`）：进入预览时整批算进来的旧卡不会自己亮（同从前那一条）。
 */
function lightFirst<T>(
  state: LiveState<T>,
  now: number,
  effects: LiveEffect<T>[],
): LiveState<T> {
  if (!state.active) return state;
  // 作者正看着一条已处理的卡当时的改动（`historic`）：新到的只排队，不抢屏。
  if (state.historic !== null) return state;
  const at = state.queue[state.showing];
  if (at !== undefined && liveSlotStatus(at) === "pending") return state;
  const first = firstUnseen(state.queue);
  if (first < 0) return state;
  return reveal(state, first, now, effects);
}

/**
 * 光标挪到第 `index` 处。画得出来就跳过去画（`reveal` 效果）；画不出来的只挪光标——胶囊上
 * 报它的位置和那一句为什么，屏幕不动。
 */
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
  if (item.target !== null) {
    effects.push({ kind: "reveal", itemId: item.itemId, target: item.target });
  }
  // ~~后面还排着没看的，就先约一次醒来~~：那是最短停留要的，2026-10-11 跟着它撤了。
  return { ...state, queue, showing: index };
}

/** 一批卡按名次放进队列：已经在里面的（按花名册认）不动，不跳、不闪。 */
function seed<T>(
  state: LiveState<T>,
  items: readonly LiveSeed<T>[],
  now: number,
  streamed: boolean,
): LiveState<T> {
  let next = state;
  // 先低名次后高名次：同一处的新一版要等它的上一版进了队才并得进去。
  for (const one of [...items].sort((left, right) => left.rank - right.rank)) {
    if (indexOfItem(next.queue, one.itemId) >= 0) continue;
    // 并进同一处时它会说一声「闪一下」；这一拍没有新到的东西，那一声不往外送。
    next = enqueue(next, { ...one, streamed }, now, []);
    if (one.target === null && one.outcome === null) next = markUnlocatable(next, one.itemId);
  }
  return next;
}

/**
 * **重算这一次的队列**（`recount` 事件；作者 2026-10-12，口径 CONTROL 同日定）。三步：
 *
 * 1. 走一遍现在的队列：作废的那一版从花名册里拿掉（一版不剩就整格拿掉）；这一格画的那一版有结论、又不是最近一轮的，整格拿掉。
 *    「哪一轮」认的是画的那一版（`LiveFact.round`）：几版合成一格时，作者采纳的是哪一版，这一处就算哪一轮的。
 * 2. 回到待处理、不在队里的（撤销了一条已经拿掉的）按名次放回去——它同一处的另几版还在队里，就只并进那一格的花名册，那一格画哪一版
 *    不动（同撤销之前那一处的样子：撤销那一下 `decided` 已经把画着的那一版清回待处理）。「同一处」顺着 `derivedFrom` 往上认到头，
 *    不只看直接上一版：第 3 版留在队里、第 1 版和第 2 版一起放回来时，第 1 版的直接下一版还不在队里。
 * 3. 光标（CONTROL 第 3 条）：停着的那一格还在就跟着它（下标变了，「第 N 处」跟着变）；它被拿掉了就落到它原来后面的第一格，后面没有了
 *    落到前一格——落到的那一格照「亮一处」那样跳过去画（`reveal`），光标和屏幕上画着的不许是两处。**拿掉之后一条待处理的都不剩
 *    （队列空了也是）就不落**：没有光标、屏幕停在原处（CONTROL 2026-10-12 第 6 条改）。**不问 `lightFirst`**（~~不置 `manual`、不问 `advance`~~）：重算不是
 *    作者翻过，也不替他自动跳到别处去。
 *
 * 什么都没变就原样返回同一个对象：面板每重读一次就重算一次，不该每次都重画。
 */
function recount<T>(
  state: LiveState<T>,
  items: readonly LiveFact<T>[],
  latestRound: string | null,
  now: number,
  effects: LiveEffect<T>[],
): LiveState<T> {
  const facts = new Map(items.map((one) => [one.itemId, one]));
  const voided = (itemId: string) => facts.get(itemId)?.outcome === "superseded";
  /** 有结论、属于更早的一轮：拿掉。哪一边不知道都不拿（见 `LiveFact.round`）。 */
  const earlier = (itemId: string) => {
    const round = facts.get(itemId)?.round ?? null;
    return latestRound !== null && round !== null && round !== latestRound;
  };
  let changed = false;
  const queue: LiveQueued<T>[] = [];
  let showing = -1;
  /** 光标那一格被拿掉时：它原来后面第一格留下来的，落在新队列的第几格。 */
  let after = -1;
  state.queue.forEach((slot, index) => {
    const versions = slot.versions.filter((itemId) => !voided(itemId));
    if (versions.length === 0) {
      changed = true;
      return;
    }
    let held = slot;
    if (versions.length !== slot.versions.length) {
      changed = true;
      held = { ...slot, versions };
      if (!versions.includes(slot.itemId)) {
        /*
          画着的那一版作废了、同一处还剩别的版（两版的结论各自报到、先后不定时会有这一拍）：改画剩下里采纳了的那一版，没有就画
          最后那一版。
        */
        const drawn = versions.find((itemId) => facts.get(itemId)?.outcome === "adopted") ?? versions[versions.length - 1];
        const fact = facts.get(drawn);
        held = { ...held, itemId: drawn, target: fact?.target ?? null, outcome: fact?.outcome ?? null };
      }
    }
    if (held.outcome !== null && earlier(held.itemId)) {
      changed = true;
      return;
    }
    if (index === state.showing) showing = queue.length;
    else if (state.showing >= 0 && index > state.showing && after < 0) after = queue.length;
    queue.push(held);
  });
  const relocated = state.showing >= 0 && showing < 0;
  if (relocated) showing = after >= 0 ? after : queue.length - 1;
  let next: LiveState<T> = { ...state, queue, showing };

  const rankOf = (itemId: string) => facts.get(itemId)?.rank ?? LIVE_RANK_UNKNOWN;
  const rootOf = (itemId: string) => {
    const seen = new Set<string>([itemId]);
    let at = itemId;
    for (;;) {
      const up = facts.get(at)?.derivedFrom ?? null;
      if (up === null || seen.has(up)) return at;
      seen.add(up);
      at = up;
    }
  };
  // 找出撤回后要放回的条目。已在队里的各版只数一次，避免每条待处理都扫描整队。
  const queuedIds = new Set(queue.flatMap((slot) => slot.versions));
  const back = items
    .filter((one) => one.outcome === null && one.target !== null && !queuedIds.has(one.itemId))
    .sort((left, right) => left.rank - right.rank);
  for (const one of back) {
    changed = true;
    const root = rootOf(one.itemId);
    const family = next.queue.findIndex((slot) => slot.versions.some((itemId) => rootOf(itemId) === root));
    if (family >= 0) {
      const slot = next.queue[family];
      const versions = [...slot.versions, one.itemId].sort((left, right) => rankOf(left) - rankOf(right));
      next = { ...next, queue: replaceAt(next.queue, family, { ...slot, versions }) };
      continue;
    }
    // 放回来的不算这一轮流过来的（`streamed: false`）：不自动跳过去，作者自己点撤销的，光标照旧停在他那一处。
    next = enqueue(next, { ...one, streamed: false }, now, []);
  }
  const ranked = fillRanks(next, facts);
  if (ranked !== next) {
    changed = true;
    next = ranked;
  }
  if (!changed) return state;
  next = { ...next, emptied: next.queue.length === 0 && (state.queue.length > 0 || state.emptied) };
  if (relocated && next.showing >= 0) {
    /*
      **拿掉之后一条待处理的都不剩：不挪光标**（CONTROL 2026-10-12 第 6 条改）——没有光标、屏幕停在原处，胶囊照「全部处理完」那一套。
      最常见的是作者在更早一轮的最后一条待处理的上按了 ✓：会话先切到它的正式页面（`showLiveFormal`），紧跟着的这一次重算把它拿掉；
      落到旁边那一格（最近一轮里处理过的）并跳过去，就把作者从刚写进去的那一处拽走了。还有待处理的才照上面那样落。
    */
    if (!next.queue.some((slot) => liveSlotStatus(slot) === "pending")) return { ...next, showing: -1 };
    return reveal(next, next.showing, now, effects);
  }
  return next;
}

/**
 * 一条**还不在队里**的提议放进队列：是某一处的新一版就并进那一处，否则按 `rank` 插一格。
 *
 * `proposed`（刚到的）、`entered` / `restored`（进入预览时整批算的）共用这一份：同一条规矩
 * 写两遍，两条路迟早排出两种次序。**不在这里问「该亮谁了」**——那是 `proposed` 自己的事。
 */
function enqueue<T>(
  state: LiveState<T>,
  item: {
    itemId: string;
    target: T | null;
    derivedFrom: string | null;
    rank: number;
    outcome: LiveOutcome | null;
    streamed: boolean;
  },
  now: number,
  effects: LiveEffect<T>[],
): LiveState<T> {
  const from =
    item.derivedFrom === null ? -1 : indexOfItem(state.queue, item.derivedFrom);
  if (from >= 0) {
    /*
      **「在此基础上继续修改」改出来的那一版：并进原来那一处，当它的新一版。**

      位置不动（`arrivedAt` 原样留着）：作者眼里这还是那一处，不是队尾新来的一处。
      画的那一版换成新的——他刚要的就是这一版。

      **作者眼下在不在这一处，决定「看没看过」怎么算**：

      - 不在（在看别处、或者走开了）：这一处重新算**没看过**，自动跳该再带他回来。
      - 就在这一处：新一版当着他的面换上去（画的那一版跟着换），再记一笔「没看过」
        就成了胡说。这一档改用原地闪一下（`highlight`）。
    */
    const kept = state.queue[from];
    /*
      **这一处已经采纳了一版，并进来的这一版是有了别的结论的**（作废、拒绝……——进入预览时整批算进来那一路才会有，流过来的新一版
      都是待处理）：只记进花名册，结论、画法照旧是采纳的那一版。采纳一版、另一版跟着作废，这一处就是「已采纳」；按名次先算进来的是
      采纳那一版、后并进来的是作废那一版时，照下面那样换上去，这一处就成了「已作废」（同 `decided` 那一支，作者 10-11）。
    */
    if (kept.outcome === "adopted" && item.outcome !== null && item.outcome !== "adopted") {
      return { ...state, queue: replaceAt(state.queue, from, { ...kept, versions: [...kept.versions, item.itemId] }) };
    }
    const watching = liveShowing(state) !== null && from === state.showing;
    if (watching) effects.push({ kind: "highlight", itemId: item.itemId });
    return {
      ...state,
      queue: replaceAt(state.queue, from, {
        ...kept,
        itemId: item.itemId,
        target: item.target,
        versions: [...kept.versions, item.itemId],
        changedAt: now,
        revealedAt: watching ? kept.revealedAt : null,
        outcome: item.outcome,
        streamed: kept.streamed || item.streamed,
      }),
    };
  }
  /*
    **按 `rank` 插进去，不是 `push` 到队尾。**

    `push` 排出来的是「变得可用的次序」，不是作者在清单上读到的次序——那正是作者
    2026-09-20 报的毛病。插入会挪动 `showing` 那个下标，所以两样一起算
    （`insertByRank`）。
  */
  return {
    ...state,
    ...insertByRank(state.queue, state.showing, {
      itemId: item.itemId,
      target: item.target,
      versions: [item.itemId],
      rank: item.rank,
      arrivedAt: now,
      changedAt: null,
      revealedAt: null,
      outcome: item.outcome,
      streamed: item.streamed,
    }),
  };
}

function markUnlocatable<T>(state: LiveState<T>, itemId: string): LiveState<T> {
  if (state.unlocatable.includes(itemId)) return state;
  return { ...state, unlocatable: [...state.unlocatable, itemId] };
}

/** 该自动亮的：流过来的、还待处理、画得出来、还没亮过。 */
function unseen<T>(item: LiveQueued<T>): boolean {
  return item.streamed && item.outcome === null && item.target !== null && item.revealedAt === null;
}

/** 第一处该自动亮的（`liveKind` 的「等着」那一态问它）。 */
function firstUnseen<T>(queue: readonly LiveQueued<T>[]): number {
  return queue.findIndex(unseen);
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
 * **进队时还不知道名次的那一格（`LIVE_RANK_UNKNOWN`），知道了就补上、挪回它该在的位置，光标跟着那一格走。**
 *
 * 开页、换对话之后马上点一张卡的 ↗：卡已经画出来了、面板还没把这条对话的提议报上来（会话那份目录刚清空），会话给不出名次，那一条先摆在
 * 队尾；别的几条晚一步报上来，都插到它前面。~~之后名次报到了也不动它~~：作者点的是第一条，胶囊写「3/3」、列表里它排在最后（门槛两次红在
 * `live-capsule-first-entry.spec.ts` 的 a，12-23 查清）。已经有名次的不动——这里只补不知道的，不重排。
 */
function fillRanks<T>(state: LiveState<T>, facts: ReadonlyMap<string, LiveFact<T>>): LiveState<T> {
  const missing = (slot: LiveQueued<T>) => slot.rank === LIVE_RANK_UNKNOWN && facts.has(slot.itemId);
  if (!state.queue.some(missing)) return state;
  const shown = state.showing;
  const placed = state.queue
    .map((slot, index) => ({ slot: missing(slot) ? { ...slot, rank: (facts.get(slot.itemId) as LiveFact<T>).rank } : slot, index }))
    .sort((left, right) => left.slot.rank - right.slot.rank || left.index - right.index);
  return { ...state, queue: placed.map((one) => one.slot), showing: shown < 0 ? shown : placed.findIndex((one) => one.index === shown) };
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

function addId(ids: readonly string[], itemId: string): readonly string[] {
  return ids.includes(itemId) ? ids : [...ids, itemId];
}

function dropId(
  ids: readonly string[],
  itemId: string,
): readonly string[] {
  return ids.includes(itemId) ? ids.filter((each) => each !== itemId) : ids;
}
