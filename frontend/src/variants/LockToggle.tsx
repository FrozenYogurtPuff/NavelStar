import { memo, useCallback, useRef, type MouseEvent, type PointerEvent } from "react";
import { lockKey } from "../locks";
import { lockStateOf, type LockTarget } from "../lockTouches";
import { lockViewOf, type LockLook, type LockView } from "../lockView";
import { useLiveLock, useSession } from "../session";
import type { Work } from "../types";
import { Glyph } from "../ui";

/**
 * 锁定（作者 10-21）那一行上的那颗锁：章树的卷 / 章 / 节拍、故事线、大纲节点、时间点、设定卡（列表、单编页抬头、版本那一排）、参考资料
 * （列表、单编页抬头）。样子照 `lockViewOf`，点一下走 `session.toggleLock`（后端算谁加谁减，回包整份换）。
 *
 * 没锁时平时看不见、指到那一行才出淡色的打开的锁：靠调用处那一行的 `group`（`reveal` 传进那一行用的悬停类，默认 `group-hover`）。
 * **看不见也够得着**：只是 `opacity-0`，Tab 照样停在上面，停上去就显出来（`focus-visible`）。
 *
 * 只管锁这一件事：锁着的东西作者自己照样能改，这里不碰任何输入框。
 */
const LOOK_CLASS: Record<LockLook, string> = {
  none: "opacity-0 focus-visible:opacity-70",
  own: "opacity-80 hover:opacity-100",
  inherited: "opacity-35 hover:opacity-70",
  partial: "opacity-55 hover:opacity-90",
};

/**
 * 没锁时叠在那一行最右边、上下居中（那一行要 `relative`），带一层底色（同悬停那一行：`bg-white/60` 叠在纸色上）盖住底下的字：时间轴那几行
 * （右边摆着「2节点·3快照」，没锁的行个个让出一格的话「青绫抵司」就被截成「青绫…」）。
 */
export const LOCK_FLOAT_RIGHT = "absolute right-0 top-1/2 -translate-y-1/2 bg-(color:--c-fbf9f6)";

const GLYPH: Record<LockLook, string> = {
  none: "lockOpen",
  own: "lock",
  inherited: "lock",
  partial: "lockPartial",
};

/**
 * 两次画的 `view` 是不是同一个样子（逐格比：`lockViewOf` 每次交回一个新对象）。
 */
const sameView = (a: LockView, b: LockView): boolean =>
  a.look === b.look &&
  a.locked === b.locked &&
  a.cause === b.cause &&
  a.count === b.count &&
  a.full === b.full &&
  a.pending === b.pending &&
  a.action === b.action &&
  a.title === b.title;

/**
 * **样子没变就不重画**（EXP-BATCH4 单 20 · B3）：故事线大纲一行一颗，1,500 行就是 1,500 颗；`LockToggle` 订阅着会话，作者每打一个字它们都跟着画一遍，
 * 这一颗（连同里面的 `Glyph`）照样子没变也再画一遍——真浏览器采样里打字偶尔卡一下的那几拍，大头是它。`view` 逐格比，`onToggle` 比引用（`LockToggle`
 * 交的是稳定的那一个，里头读最新的）。
 */
export const LockButton = memo(function LockButton({
  view,
  onToggle,
  blocked = null,
  targetKey,
  reveal = "group-hover:opacity-60",
  openClass = "",
  className = "",
}: {
  view: LockView;
  /**
   * 只在没锁时加的类。给那几行窄、右边本来就摆着字的用：没锁的那一颗不占地方（`LOCK_FLOAT_RIGHT`），显出来（锁着、继承、部分）才回到流里占一格。
   */
  openClass?: string;
  /** 锁的是哪一样（`lockKey`），挂在 `data-lock-target` 上：同一屏上「锁定这张卡」可能有两颗（列表那一行、单编页抬头），按它分。 */
  targetKey?: string;
  onToggle: () => void;
  /** 按不下去，悬停说这一句（看历史修改时，`LockToggle`）。不给 = 按得动。 */
  blocked?: string | null;
  /** 没锁时，指到那一行才显出来的那个类（随那一行的 `group` 名字）。 */
  reveal?: string;
  className?: string;
}) {
  // 行本身多半点了就选中 / 能拖：锁这一下不许顺带选中那一行、也不许起拖。
  const hold = (event: PointerEvent | MouseEvent) => event.stopPropagation();
  return (
    <button
      type="button"
      data-lock={view.look}
      data-lock-target={targetKey}
      aria-pressed={view.locked}
      aria-label={view.action}
      aria-busy={view.pending || undefined}
      title={blocked ?? view.title}
      disabled={blocked !== null}
      onPointerDown={hold}
      onMouseDown={hold}
      onDoubleClick={hold}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      // 颜色固定一种（不随那一行的字色：节拍那一行的字是节拍色，锁跟着变色就成了另一种东西），四种样子靠深浅、形状分。
      className={`inline-grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-[13px] leading-none text-(color:--c-6f6459) transition-opacity hover:bg-black/[0.06] ${LOOK_CLASS[view.look]} ${view.look === "none" ? `${reveal} ${openClass}` : ""} ${className}`}
    >
      <Glyph name={GLYPH[view.look]} className={view.look === "partial" ? "text-[0.82em]" : ""} />
    </button>
  );
}, (prev, next) =>
  sameView(prev.view, next.view) &&
  prev.onToggle === next.onToggle &&
  (prev.blocked ?? null) === (next.blocked ?? null) &&
  prev.targetKey === next.targetKey &&
  prev.reveal === next.reveal &&
  prev.openClass === next.openClass &&
  prev.className === next.className);

/**
 * 此刻那一样的锁是哪种样子（同 `LockToggle` 画的那一颗），给要跟着让位的调用处用：章那一行的锁叠在字数上方，锁显出来时字数往左让一格。不是
 * hook，`map` 里也能调；`lockStateOf` 按作品对象记着，一屏几百行只算一次。
 */
export function lockLookOf(
  session: { planWork: Work; lockPending: Readonly<Record<string, boolean>> },
  target: LockTarget,
  folder = false,
): LockLook {
  return lockViewOf(lockStateOf(session.planWork), target, { pending: session.lockPending[lockKey(target)], folder }).look;
}

/** 接好会话的那一颗：调用处只给它锁的是哪一样。分组（时间轴上的文件夹）传 `folder`，说法换成「这个分组」。 */
export function LockToggle({
  target,
  folder = false,
  reveal,
  openClass,
  className,
}: {
  target: LockTarget;
  folder?: boolean;
  reveal?: string;
  openClass?: string;
  className?: string;
}) {
  const session = useSession();
  /*
    看历史修改时（已处理的卡 ↗）这一页画的是内存里撤完那一份书（fix1）：上面可能摆着一张今天已经删掉的卡，锁它就是写给书里没有的东西。只能看，这一颗按不下去
    （CONTROL 10-29：撤完那一份不许写回书）。
  */
  const lock = useLiveLock();
  // 在看历史修改时，或者这一页只能看（单子 order-fix-readonly-import）：改不了锁定，悬停说为什么（`useLiveLock` 按哪一样锁着说）。
  const blocked = session.liveRecalled !== null || session.bookElsewhere ? lock.step("改锁定") : null;
  const state = lockStateOf(session.planWork);
  const key = lockKey(target);
  const pending = session.lockPending[key];
  const view = lockViewOf(state, target, { pending, folder });
  const ref = { kind: target.kind, id: target.id, versionKey: target.versionKey ?? null };
  // 交给按钮的是稳定的那一个（`LockButton` 样子没变就不重画），点下去时读这一次画的这一份（这一颗跟着会话每次都画，这里总是最新的）。
  const latest = useRef(() => {});
  latest.current = () => {
    if (blocked !== null) return;
    session.toggleLock(ref, view.locked);
  };
  const onToggle = useCallback(() => latest.current(), []);
  return (
    <LockButton
      view={view}
      targetKey={key}
      reveal={reveal}
      openClass={openClass}
      className={className}
      blocked={blocked}
      onToggle={onToggle}
    />
  );
}
