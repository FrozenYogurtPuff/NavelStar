import { useEffect, useRef, useState } from "react";
import { useSession } from "../session";
import { imeComposing } from "../ime";
import { liveFieldsOf } from "../liveShadow";
import { WORK_TITLE_SUBJECT } from "../liveTarget";
import { LiveCharDiff, LiveHit } from "./liveShadowUi";

/**
 * 空包开工引导的两个能力控件。
 *
 * **一处实现，两处摆放**，这是岔路 C-甲 的整个要点：三件事都做成**常驻能力**，
 * 空包时把它们摆到显眼处，而不是做一个只在空包里存在的模态向导。向导专属的话，
 * 「非空包里改不了名」就是一个新洞——而且向导一旦被跳过就回不来，作者退回白屏，
 * 那正是这一波要治的病。
 *
 * 所以这两个控件各自有两个摆放点：
 *
 * - `WorkTitleField`　顶栏那个书名（常驻，任何包任何界面都改得到）＋ 空包的结构树；
 * - `NewStoryLineField`　计划页「线」侧栏（常驻）＋ 空包的结构树。
 *
 * 第三件事——建章——本来就是常驻按钮（`VariantAWrite.tsx` 的〔＋新建章〕），
 * 这一波只是把 `onClick` 接上，不需要在这里再做一个。
 */

/**
 * 起名（AC2）。点一下变成输入框，回车或失焦确认，Esc 取消。
 *
 * 空标题不发——那一层挡在 `session.setWorkTitle` 里，不在这里：挡两遍就是两份
 * 规则，而屏幕这一半只该管「作者打了什么、什么时候算确认」。
 */
export function WorkTitleField({
  className = "",
  inputClassName = "",
}: {
  className?: string;
  inputClassName?: string;
}) {
  const session = useSession();
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    if (draft === null) return;
    // 画着影子的时候改不动书名（L8）：它是整本作品上的一格字，和别处的写入口同一条
    // 判据——`session.liveLocked`，全仓一个。
    if (session.writeLocked) {
      setDraft(null);
      return;
    }
    session.setWorkTitle(draft);
    setDraft(null);
  };

  /*
    live（F 单，AI 提议改书名）：书名就显示在这一格，原地画逐字 diff；原来那颗能点开的按钮不画（改的那一格只画 diff、原控件不画，作者
    10-15）。全书只有一个书名，按 `WORK_TITLE_SUBJECT` 认这一条。
  */
  const live = liveFieldsOf(session.liveLayers, WORK_TITLE_SUBJECT).find((one) => one.key === "title");
  if (live !== undefined) {
    return (
      <LiveHit className={`block truncate text-left ${className}`} faint={live.faint}>
        <span data-live-work-title="">
          <LiveCharDiff before={live.before} after={live.after} oneLine editable />
        </span>
      </LiveHit>
    );
  }

  if (!editing) {
    return (
      <button
        type="button"
        aria-label="给作品起名"
        onClick={() => setDraft(session.planWork.title)}
        className={`truncate text-left ${className}`}
      >
        {session.planWork.title}
      </button>
    );
  }

  return (
    <input
      ref={inputRef}
      aria-label="作品名"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
        if (imeComposing(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape") setDraft(null);
      }}
      className={`min-w-0 bg-transparent outline-none ${inputClassName}`}
    />
  );
}

/**
 * 一条故事线都没有时，故事计划页「故事线」视图中间那一栏只有这一句（作者 2026-10-04：「没有添加故事线的
 * 时候，不要显示中间的故事线层次，会让人困惑」）。
 *
 * 话里指的是左栏那个常驻的建线框（`NewStoryLineField`，placeholder 就是「新建故事线」）——**中间不另摆
 * 一个**：同一个页面上两个一模一样的建线框，作者得猜两个有什么不同。
 */
export const NO_STORY_LINES_YET = "还没有故事线。先在左边〔新建故事线〕建一条，节点在这里一层一层排开。";

/**
 * 时序图「计划节点序」在一条故事线都没有时的那一句（作者 10-05 同意「空架子」那两处一起改）。和上面那句同一个口径：
 * 说清下一步，用屏幕上的词。时序图这一页没有建线的框，所以指去「故事线」那一栏。
 */
export const CHRONOLOGY_NO_STORY_LINES = "还没有故事线。先到「故事线」里〔新建故事线〕建一条，这里按它的节点画时序图。";

/**
 * 一个卷也没有、一章也没有时那一句。大纲（`VolumesWorkbench`）和时序图「全书章序」说的是同一件事，**只有这一份**：
 * 两处各写一遍，哪天改了一处，作者在两页之间看见两种说法。
 */
export const NO_VOLUMES_OR_CHAPTERS_YET = "这个包还没有卷，也还没有章。先去创作页左边那棵树里建第一章。";

/**
 * 时间轴左边那一列，一个时间点（连文件夹）都没有时的那一句。**不是**「没有符合的时间点。」——那句说的是「有，被筛掉了」，
 * 空包上说它，作者会去找哪个筛选没关。出路就在这一列底下（〔新建时间点〕〔新建文件夹〕）。
 */
export const NO_TIME_POINTS_YET = "还没有时间点。";

/** 同一时刻时间轴中间那一块：没有可选的，就不说「选一个」，说怎么来第一个。 */
export const TIMELINE_EMPTY_DETAIL = "先用左下〔新建时间点〕建一个，选中它，这里显示它的内容与此刻发生的事。";

/**
 * 建线（AC3）。形状照结构树里那个「添加节奏」——同一个应用里「打个名字按确认」
 * 只该有一种手感。
 *
 * 建完 `session.createStoryLine` 会把 `session.lineId` 指到新线上；那一句在会话
 * 里，不在这里，理由同上：切过去是这次新建的一部分，不是某个界面的礼貌。
 */
export function NewStoryLineField({
  className = "",
  onCreate,
  autoFocus = false,
  onDone,
}: {
  className?: string;
  /**
   * 建线交给调用方（大纲原型：建在页面内存里那一份，不写盘，`outline/OutlineWorkbench.tsx`）。不给就照旧走会话那一层。
   */
  onCreate?: (title: string) => void;
  /** 一出来就拿焦点（故事线页：点了列表栏上「＋ 新建故事线」才出这一格，作者 11-14 批的左侧导航）。 */
  autoFocus?: boolean;
  /** 这一格用完了：建好一条、或者按 Esc 时框里已经空着（故事线页拿它把这一格收回去）。不给就一直摆着（空包引导里那一格）。 */
  onDone?: () => void;
}) {
  const session = useSession();
  const [title, setTitle] = useState("");

  const create = () => {
    const next = title.trim();
    if (next === "") return;
    if (onCreate !== undefined) onCreate(next);
    // 画着影子的时候不建（同上面 `WorkTitleField`，判据 `session.liveLocked`）：看历史修改时这一页照内存里撤完那一份书画，撤成一本空书时这一格就会露出来。
    else if (session.writeLocked) return;
    else session.createStoryLine(next);
    setTitle("");
    onDone?.();
  };

  return (
    <div
      className={`flex items-center gap-2 rounded-md border border-dashed border-(color:--c-cfc4b8) px-2 py-1.5 ${className}`}
    >
      <span className="w-2.5 text-center text-[14px] text-(color:--c-a0866a)">＋</span>
      <input
        aria-label="新建故事线"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
          if (imeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            create();
          }
          // 第一下 Esc 清掉打了的字；已经空着再按一下就收起这一格（`onDone`，故事线页）。
          if (event.key === "Escape") {
            if (title === "") onDone?.();
            else setTitle("");
          }
        }}
        autoFocus={autoFocus}
        placeholder="新建故事线"
        className="min-w-0 flex-1 bg-transparent text-[12px] text-(color:--c-6f655c) outline-none placeholder:text-(color:--c-978c82)"
      />
      <button
        type="button"
        aria-label="确认新建故事线"
        disabled={title.trim() === ""}
        onClick={create}
        className="grid h-5 w-5 place-items-center rounded-md text-[14px] text-(color:--c-8e651f) disabled:text-(color:--c-b9aea3)"
      >
        {title.trim() === "" ? "—" : "✓"}
      </button>
    </div>
  );
}
