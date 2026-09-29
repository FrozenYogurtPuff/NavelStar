import type {
  Fetched,
  HistoryRestoreImpact,
  HistoryRestoreResponse,
  HistorySource,
  HistoryVersion,
  WriteFailure,
} from "../api/writes";

/**
 * 历史版本面板背后的全部判断，一条 React 都不含。
 *
 * 分出来的理由是这棵树被同一个形状咬过七次（`.trellis/spec/guides/can-this-check-fail.md`）：
 * 「哪些排在上面」「这一条显示成什么时间」「确认框该说什么」都是能有答案对错的判断，
 * 埋在组件里就只能靠点一遍界面去验，而那种测试问的是渲染、答的是渲染。
 * 放在这里，每一条判断都能被单独喂一个输入、单独看它出什么。
 *
 * ## 措辞：防混五条（`08-25-the-agent-proposes/design.md` 第 6 节）
 *
 * 「历史版本」和设定卡 / 关系卡右栏的「版本轴」是两样东西，界面上不能被并排误读。
 * 这个文件产出的每一句话都受这五条约束，其中三条落在措辞上：
 *
 *  - **每一条用真实时钟**（`clockLabel`），版本轴用的是时间点名（「青绫抵司」）。
 *    读者靠词形就能分开，所以这里一个时间点名都不许出现——`packageTitle` 也不显示，
 *    见 `versionTitle`。
 *  - **「还原」这个动词只属于历史版本。** 版本轴那边是「选取时间节点」。
 *  - **不许单独用「版本」二字。** 要么「历史版本」，要么按份数说「这一份」。
 *    行级文案一律用「份」，这样单独的「版本」二字根本没有出现的机会。
 */

// ---------------------------------------------------------------------------
// 措辞
// ---------------------------------------------------------------------------

/** 面板与入口共用的那个词。**只有这一份**，改名字只改这里。 */
export const HISTORY_TITLE = "历史版本";

/**
 * 自动存下的那几种，为什么存。
 *
 * 写成 `Record<自动的那几种, string>` 而不是 `switch`：后端往 `source` 枚举里加一
 * 种，这里会红。`switch` 加 `default` 的话不会红，界面会悄悄给新来的那种显示一句
 * 兜底的话，而没有任何东西会告诉你。
 */
const AUTOMATIC_REASON: Record<Exclude<HistorySource, "manual">, string> = {
  "before-apply": "应用变更前",
  "before-import": "导入前",
  "before-restore": "还原前",
  // 撤回一条已采纳的提议之前打的那一份（D47；CONTROL 2026-09-15 定走服务端定标签的 source，不走 label）。
  "before-revert": "撤回变更前",
  session: "当天第一次改动前",
  // 删一个非空的笔记文件夹之前（2026-09-29）。屏幕上印的是后端那句标签（带着文件夹名，见 `versionTitle`），这一句只在标签空着时兜底。
  "before-delete": "删除文件夹前",
};

/**
 * 手动那条没名字时显示什么。后端拒收空名，所以这是给历史数据兜底的。
 *
 * **全仓只有这一处，而且不导出。** 作品级和「本章历史」两张面板显示一行叫什么
 * 走的是同一个 `versionTitle`（理由在 `chapterVersions.ts` 「一行叫什么」那段），
 * 所以这句兜底没有第二个地方可以漂。曾经导出过一次，是给章级那份自己的标题函数用
 * 的——那份已经删了。
 */
const UNNAMED = "未命名的一份";

/**
 * 一条在列表里叫什么。
 *
 * **不显示 `packageTitle`**，两个理由各自成立：
 *  - 它是存快照当时记下的作品名，包被串过之后是旧值、会骗人（交接第 1 条）。
 *    真话只在快照文件里，由 `GET /history/{id}/restore-impact` 读出来，那是确认框
 *    的事，不是列表的事。
 *  - `package_title` 是后来加的列，此前建的快照这里是空串（交接第 6 条）。空串是
 *    正常的历史数据，不是错误——不显示，也就没有「有的行有名字、有的行没有」这种
 *    看起来像坏了的列表。
 *
 * 只收 `{source, label}` 而不是整条 `HistoryVersion`，和下面 `VersionLike` 同一个办
 * 法、同一个理由：章级那一条回的是 `versionId` 不是 `id`、也没有 `packageTitle`，
 * 放宽之后「本章历史」不用补假字段就能直接调这一个（`ChapterHistoryPanel.tsx`），
 * 而不是照抄一份。**这是一次纯类型放宽**，运行时一个字节没动。
 *
 * **写成泛型约束而不是 `version: {source, label}`，是必须的，别顺手改简单。** 后者
 * 会触发 TypeScript 对**新鲜对象字面量**的多余属性检查：`txtImport.ts` 和
 * `packages/transfer.test.ts` 都是当场写一个字面量传进来算标题的，一改就
 * `TS2353: Object literal may only specify known properties, and 'id' does not
 * exist in type …`。`VersionLike` 那次没出这个问题，正因为它自始至终只出现在
 * `groupVersions<V extends VersionLike>` 的约束位上。
 */
export function versionTitle<V extends { source: HistorySource; label: string }>(
  version: V,
): string {
  if (version.source === "manual") {
    const named = version.label.trim();
    return named === "" ? UNNAMED : named;
  }
  /*
    「删除文件夹「X」前」印**后端那句标签**，不翻译 source：别的几种自动存档一种原因一句话，这一种要说清删的是**哪个**文件夹
    （同一天删过两个，分得清哪一份是哪一个），而文件夹名只在标签里。`chapterVersions.ts` 头上「翻译 source、不印 label」的理由
    说的是措辞会漂的那几种；这一句的名字部分不是措辞，是事实，由后端 `history.before_delete_folder` 一处写。
  */
  if (version.source === "before-delete") {
    const named = version.label.trim();
    return named === "" ? AUTOMATIC_REASON["before-delete"] : named;
  }
  return AUTOMATIC_REASON[version.source];
}

/** 手动的是作者存的，自动的是程序存的。折叠、排序、措辞都按这一条分。 */
export function isManual(version: { source: HistorySource }): boolean {
  return version.source === "manual";
}

// ---------------------------------------------------------------------------
// 真实时钟
// ---------------------------------------------------------------------------

const pad = (value: number) => String(value).padStart(2, "0");

/** 同一个自然日算「今天」，不是「24 小时以内」——作者看的是墙上的日历。 */
function daysApart(from: Date, to: Date): number {
  const startOf = (at: Date) =>
    new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  return Math.round((startOf(to) - startOf(from)) / 86_400_000);
}

/** 时间戳读不出来时显示什么。索引里的时间损坏过一次就会走到这里。 */
const UNKNOWN_CLOCK = "时间不详";

/**
 * 一条存下来的时刻，写成真实时钟：「今天 14:02」「昨天 21:14」「8月20日 09:31」。
 *
 * `now` 是参数不是 `new Date()`：一个读系统时钟的函数，测试只能跟着系统时钟写断言，
 * 而那种断言在跨过午夜的那一次运行里会自己变成另一个答案。
 *
 * 后端给的是带 `Z` 的 UTC，这里一律按**本机时区**显示——作者记得的是自己那块表。
 */
export function clockLabel(createdAt: string, now: Date): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return UNKNOWN_CLOCK;

  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const days = daysApart(at, now);
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;

  const date = `${at.getMonth() + 1}月${at.getDate()}日`;
  // 跨年的才写年份。同一年里写出来只是噪音，而列表最长的那一段全是同一年。
  return at.getFullYear() === now.getFullYear()
    ? `${date} ${time}`
    : `${at.getFullYear()}年${date} ${time}`;
}

// ---------------------------------------------------------------------------
// 分组
// ---------------------------------------------------------------------------

/**
 * 分组只认这三样。
 *
 * 收窄到这个形状而不是 `HistoryVersion`，是为了「本章历史」能真的复用下面这个
 * 函数，而不是照抄一份。章级那一份回的是 `versionId` 不是 `id`、也没有
 * `packageTitle`，改成结构型之后它补一个 `id` 就进得来（`chapterVersions.ts` 的
 * `chapterVersionRow`）。**这是一次纯类型放宽**，运行时一个字节没动。
 */
export type VersionLike = {
  id: string;
  createdAt: string;
  source: HistorySource;
};

export type VersionGroups<V extends VersionLike = HistoryVersion> = {
  /** 作者自己存的。**永远排在上面**，而且不折叠。 */
  manual: V[];
  /** 程序存的。默认折叠——它们是兜底，不是作者要找的那一条。 */
  automatic: V[];
};

/**
 * 时间戳读不出来的排到最后，而不是排到最前。
 *
 * `Date.parse` 给 `NaN`，拿它去比大小会让那一行的位置**取决于比较顺序**，也就是
 * 取决于排序算法怎么两两取元素——那不是一个答案，那是一个偶然。
 */
function timeKey(version: { createdAt: string }): number {
  const at = Date.parse(version.createdAt);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/**
 * 手动的在上、自动的在下，两组各自新的在前。
 *
 * 后端的 `list_versions` 已经按 `created_at DESC` 回了，这里仍然自己排一遍：这个
 * 函数对「新的在前」有它自己的承诺，靠上游的 `ORDER BY` 是把承诺寄存在别人身上，
 * 而那个 `ORDER BY` 改掉的那天，这里不会红。
 */
export function groupVersions<V extends VersionLike>(
  versions: readonly V[],
): VersionGroups<V> {
  const newestFirst = (a: V, b: V) => {
    const gap = timeKey(b) - timeKey(a);
    // 同一秒里存的两份（自动 + 手动挨着）靠 id 定序。id 带时间前缀，所以这不是
    // 随便挑一个稳定的键，它和时间同向。
    return gap !== 0 && !Number.isNaN(gap) ? gap : b.id.localeCompare(a.id);
  };
  return {
    manual: versions.filter(isManual).sort(newestFirst),
    automatic: versions.filter((version) => !isManual(version)).sort(newestFirst),
  };
}

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 一次失败的「为什么」。
 *
 * 不复用 `writeQueue.ts` 的 `failureSentence`：那一句组装的是**写入**失败——它带
 * 「刚才的改动已经还原」这半句，而历史面这几次请求失败时本地什么都没回滚，那半句
 * 是假的。同一个函数说两件不同的事，比两句话更贵。
 *
 * 导出是给「本章历史」用的（`chapterVersions.ts`）：那一格的失败是同一族——
 * 同一批路由、同样什么都没回滚。再写一份「连不上本机服务」就是两句会各自漂的话。
 */
export function reasonOf(failure: WriteFailure): string {
  // 没有 `write_busy` 这一支，而且不该加：历史版本的四条路由一条都不经过
  // `backend/plan.py` 的 `_write_package`（`history_write_guard` 也明确排除了
  // `/history` 前缀），而且就算后端回了它，`writes.ts` 的 `request()` 把 502-504
  // 一律判成 `unreachable`，这个 kind 根本走不到这里。**留一支到不了的分支，
  // 下一个人会以为它是活的**，而拿它当测试输入就是拿一个不可能的状态当验过。
  switch (failure.kind) {
    case "unreachable":
      return "连不上本机服务（后端没起来？）";
    case "not_found":
      return "它已经不在了";
    case "invalid_snapshot":
      return "它的快照读不出来，文件可能损坏";
    case "invalid_request":
    case "invalid_package":
      return failure.detail;
    case "invalid_response":
      return failure.detail;
    default: {
      const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
      return status === undefined
        ? `服务返回了错误：${failure.detail}`
        : `服务返回了 ${status}：${failure.detail}`;
    }
  }
}

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

export type HistoryListView =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  | { state: "empty" }
  | { state: "ready"; groups: VersionGroups };

/**
 * 列表这一屏该显示什么。`null` 表示还没回来。
 *
 * `history/` 读不出来时后端整个历史面 500（交接第 7 条）。**那不是卡点**——
 * `PUT /chapters/...` 照常 200，作者照常写字，这是这一格最贵的不变量。所以这里
 * 要说的是「历史版本暂时不可用」，并且明说写字不受影响，而不是白屏、也不是一句
 * 让作者以为自己刚写的东西没了的话。
 */
export function historyListView(
  load: Fetched<HistoryVersion[]> | null,
): HistoryListView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    return {
      state: "unavailable",
      message: `${HISTORY_TITLE}暂时不可用：${reasonOf(load.failure)}。你照常写，写入不受影响。`,
    };
  }
  if (load.value.length === 0) return { state: "empty" };
  return { state: "ready", groups: groupVersions(load.value) };
}

/** 折叠条上那句话。份数在里面，作者不用展开就知道有没有东西。 */
export function automaticSummary(count: number): string {
  return `自动存下的（${count} 份）`;
}

// ---------------------------------------------------------------------------
// 存一份
// ---------------------------------------------------------------------------

/** 后端拒收空名（`manual history label is required`），所以按钮先拦一道。 */
export function canSave(label: string): boolean {
  return label.trim() !== "";
}

export function saveOutcomeMessage(result: Fetched<HistoryVersion>): string {
  return result.ok
    ? `已经存下一份：「${versionTitle(result.value)}」。`
    : `没能存下这一份：${reasonOf(result.failure)}。`;
}

// ---------------------------------------------------------------------------
// 还原：确认框
// ---------------------------------------------------------------------------

export type RestoreConfirmView =
  | { state: "loading" }
  /** 打开确认框的这中间，这一份被保留策略清掉了。 */
  | { state: "gone"; message: string }
  | { state: "unavailable"; message: string }
  | {
      state: "ready";
      /** **从快照里读出来的**作品名，不是列表行上那个。 */
      workTitle: string;
      clock: string;
      prompt: string;
      canRestore: boolean;
      /** 不能还原时那一句；能还原时是 `null`。 */
      warning: string | null;
    };

const UNNAMED_WORK = "未命名作品";

/**
 * 确认框该显示什么。**输入只有预检的结果**，列表行进不来——这是交接第 1 条落地的
 * 地方：确认框里「你要还原的是哪本书」只有快照文件说了算。
 *
 * 三条硬要求都在这个函数里，所以三条都测得动：
 *  - 作品名与时间来自 `impact`（交接 1）；
 *  - `integrityOk === false` 时 `canRestore` 为假（交接 4）。后端仍会在替换之前
 *    拦住（422，`work.sqlite3` 一个字节不动），所以这道闸失效不会丢数据；它防的是
 *    让作者点一个必然失败的按钮；
 *  - 404 是「刚被自动清理掉了」，不是笼统的失败（交接 5）。
 */
export function restoreConfirmView(
  load: Fetched<HistoryRestoreImpact> | null,
  now: Date,
): RestoreConfirmView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    if (load.failure.kind === "not_found") {
      return {
        state: "gone",
        message: "这一份刚刚被自动清理掉了，已经没法还原到它。列表马上会刷新。",
      };
    }
    return {
      state: "unavailable",
      message: `读不出这一份的情况：${reasonOf(load.failure)}。没有还原，作品没有变。`,
    };
  }

  const impact = load.value;
  const clock = clockLabel(impact.createdAt, now);
  const named = impact.packageTitle.trim();
  const workTitle = named === "" ? UNNAMED_WORK : named;
  if (!impact.integrityOk) {
    return {
      state: "ready",
      workTitle,
      clock,
      prompt: `${clock}存下的这一份读不出来。`,
      canRestore: false,
      warning: "它的快照文件可能已经损坏，不能用它还原。作品保持现在的样子。",
    };
  }
  return {
    state: "ready",
    workTitle,
    clock,
    prompt: `要把《${workTitle}》整个换回${clock}存下的那一份吗？`,
    canRestore: true,
    warning: null,
  };
}

/** 确认框里那句「不会是单向门」。设计第 5.4 节的第 1 步就是为了这句话成立。 */
export const RESTORE_REASSURANCE =
  "换回去之前会先把现在的样子存下来，所以还能再撤销回来。";

// ---------------------------------------------------------------------------
// 还原：结果
// ---------------------------------------------------------------------------

/**
 * 还原之后跟作者说什么。
 *
 * 成功那句必须带「可以再撤销回去」：那正是 `beforeRestoreId` 这个字段存在的意义，
 * 而作者看不见字段。
 */
export function restoreOutcomeMessage(
  result: Fetched<HistoryRestoreResponse>,
  clock: string,
): string {
  if (result.ok) {
    return `已经换回${clock}存下的那一份。还原前的样子也存下来了，可以再撤销回去。`;
  }
  if (result.failure.kind === "not_found") {
    return "这一份刚刚被自动清理掉了，没能还原。作品没有变。";
  }
  return `没能还原：${reasonOf(result.failure)}。作品一个字都没动。`;
}
