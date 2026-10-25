import { lockKey } from "./locks";
import type { LockState, LockTarget } from "./lockTouches";
import type { LockKind } from "./types";

/**
 * 锁定（作者 10-21）那一颗锁在一行上的样子，和点一下会怎样（`variants/LockToggle.tsx` 照它画）。
 *
 * 四种样子：
 * - `none` 没锁：平时不显示，指到那一行才出淡色的打开的锁；
 * - `own` 自己锁着：实心锁，一直显示；
 * - `inherited` 继承来的锁：淡一点的实心锁，一直显示，悬停说是随哪一级锁的；
 * - `partial` 部分锁定（底下有显式锁、自己没锁）：小一圈的空心锁带个点，一直显示，悬停「有 N 项锁定」。
 *
 * **「底下全锁了、自己没锁」照样是部分锁定**（单子让 fe 定）：后端不自动往上并，那一级自己确实没锁——AI 还能往里加新的、能改它自己
 * （章名、节点标题……），画成锁着就是骗作者。悬停多说一句「底下全锁了，X 本身没锁」，点一下照常是锁上它。
 *
 * 点一下谁加谁减**不在这里算**：这里只说此刻的样子和那一下的说法；真正的规矩是后端的（`POST /locks/toggle`），回包整份换。
 */
export type LockLook = "none" | "own" | "inherited" | "partial";

/** 待处理的提议动到锁着的东西：卡上、胶囊上「应用」「一次同意」灰掉时悬停的那一句（单子原话），卡上那颗小锁也说它。 */
export const LOCKED_PROPOSAL_TITLE = "已锁定，解锁后才能应用";

/**
 * 全局锁定（只读模式）（作者 10-21：「只审不改干脆叫全局锁定（只读模式）吧……全局锁定不会更改现在的锁定条目」）：整本书一个开关，存在书里。
 * 开着时待处理的提议「应用」「一次同意」「应用选中的 N 条」都灰，悬停这一句（同 `LOCKED_PROPOSAL_TITLE` 那一套，`ChangeListPanel` 的
 * `lockOfItem` 一处判）。
 */
export const GLOBAL_LOCK_PROPOSAL_TITLE = "只读锁定中，关掉才能应用";

/** 底栏那颗「全局锁定」开关上悬停那一句（单子原话）。 */
export const GLOBAL_LOCK_TITLE = "开着时 AI 只读、只给意见，不改这本书；你自己照样能改";

export type LockView = {
  look: LockLook;
  /** `aria-pressed`：此刻锁着（自己的或继承来的）。 */
  locked: boolean;
  /** 继承来的：锁着它的那一把显式锁叫什么（同后端 `LockTree` 的叫法，如 卷「第一卷」）。 */
  cause: string | null;
  /** 部分锁定：底下有几把显式锁（作者亲手点上的那几项）。 */
  count: number;
  /** 部分锁定、并且直接的下一级每一样都锁着。 */
  full: boolean;
  /** 点了还没落定：照点完的样子画。 */
  pending: boolean;
  /** 点一下会怎样（`aria-label`）：「锁定这一章」「解锁这个节拍（同一章里其余节拍保持锁定）」…… */
  action: string;
  /** 悬停（`title`）：此刻的样子，加点一下会怎样。 */
  title: string;
};

/** 那一样在句子里怎么叫（「锁定这一章」）。分组是时间点的一种，调用处知道（`TimeNode.kind`）。 */
const NOUN: Record<LockKind, string> = {
  volume: "这一卷",
  chapter: "这一章",
  beat: "这个节拍",
  story_line: "这条故事线",
  plan_node: "这个节点",
  time_point: "这个时间点",
  card: "这张卡",
  card_version: "这一版",
  material: "这份资料",
};

/** 当上一级时的简称（「同一章里」）。 */
const HOLDER: Partial<Record<LockKind, string>> = {
  volume: "卷",
  chapter: "章",
  story_line: "故事线",
  plan_node: "节点",
  time_point: "分组",
  card: "张卡",
};

/** 当下一级时的简称（「其余节拍」）。 */
const MEMBER: Partial<Record<LockKind, string>> = {
  chapter: "章",
  beat: "节拍",
  plan_node: "节点",
  time_point: "时间点",
  card_version: "版本",
};

export function lockNoun(kind: LockKind, folder = false): string {
  return kind === "time_point" && folder ? "这个分组" : NOUN[kind];
}

const LOCKED_MEANS = "AI 只能读、不能改";

/**
 * 一样东西此刻的锁的样子。`state` 是 `lockStateOf(work)`（书里一把锁都没有时是 `null`：全都没锁）；`pending` 是会话里点了还没落定的
 * 那一格（`lockPending[lockKey(target)]`，点完该显示锁上还是没锁）。
 */
export function lockViewOf(state: LockState | null, target: LockTarget, options: { pending?: boolean; folder?: boolean } = {}): LockView {
  const noun = lockNoun(target.kind, options.folder);
  const lockIt = `锁定${noun}`;
  const lockTitle = `点一下：锁定${noun}（锁定后${LOCKED_MEANS}）`;
  if (options.pending !== undefined) {
    // 在途：被点的那一个照点完的样子画；底下、旁边怎么跟着变等回包。
    const locked = options.pending;
    return {
      look: locked ? "own" : "none",
      locked,
      cause: null,
      count: 0,
      full: false,
      pending: true,
      action: locked ? `解锁${noun}` : lockIt,
      title: locked ? `正在锁定${noun}…` : `正在解锁${noun}…`,
    };
  }
  if (state === null) {
    return { look: "none", locked: false, cause: null, count: 0, full: false, pending: false, action: lockIt, title: lockTitle };
  }
  const key = lockKey(target);
  if (state.explicit.has(key)) {
    const action = `解锁${noun}`;
    return {
      look: "own",
      locked: true,
      cause: null,
      count: 0,
      full: false,
      pending: false,
      action,
      title: `已锁定：${LOCKED_MEANS}\n点一下：${action}`,
    };
  }
  const cause = state.cause(target);
  if (cause !== null) {
    const causeName = state.tree.name(cause);
    const parent = state.tree.ancestors(target)[0];
    const holder = HOLDER[cause.kind];
    const member = MEMBER[target.kind];
    const rest =
      parent !== undefined && lockKey(parent) === lockKey(cause) && holder !== undefined && member !== undefined
        ? `同一${holder}里其余${member}保持锁定`
        : `${causeName}里其余的保持锁定`;
    const action = `解锁${noun}（${rest}）`;
    return {
      look: "inherited",
      locked: true,
      cause: causeName,
      count: 0,
      full: false,
      pending: false,
      action,
      title: `随${causeName}锁定\n点一下：${action}`,
    };
  }
  const count = state.tree.descendants(target).filter((one) => state.explicit.has(lockKey(one))).length;
  if (count > 0) {
    const children = state.tree.children.get(key) ?? [];
    const full = children.length > 0 && children.every((one) => state.locked(one));
    const said = full ? `有 ${count} 项锁定（底下全锁了，${noun}本身没锁，AI 还能往里加）` : `有 ${count} 项锁定`;
    return {
      look: "partial",
      locked: false,
      cause: null,
      count,
      full,
      pending: false,
      action: lockIt,
      title: `${said}\n点一下：锁定${noun}（连同底下全部）`,
    };
  }
  return { look: "none", locked: false, cause: null, count: 0, full: false, pending: false, action: lockIt, title: lockTitle };
}
