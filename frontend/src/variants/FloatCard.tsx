import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useAppearance } from "../appearance";
import {
  backlinks,
  cardGlyph,
  cardTitle,
  cardTypeLabel,
  refKey,
  resolveCard,
  type CardRef,
  type CardSource,
  type CardWriters,
  type FieldValue,
  type ResolvedCard,
  type ResolvedField,
} from "../cardTemplates";
import { useDraftHistory } from "../draftHistory";
import { fieldsOfCategory } from "../fieldTemplates";
import { useFloatBackDepth, type FloatTab } from "../floatLayout";
import { imeComposing } from "../ime";
import { liveFieldsOf, liveValueOf, type LiveLayer } from "../liveShadow";
import { LiveHit } from "./liveShadowUi";
import { LiveMarkdownDiff, MarkdownTextField } from "./MarkdownField";
import { manuscriptParagraphRanges } from "../manuscript";
import { fieldValuesAt, standingAt, timeTitle, versionAt } from "../model";
import { manuscriptLook, PlainTextManuscript, type ManuscriptBeatBand } from "../PlainTextManuscript";
import type { Tensed, Work } from "../types";
import { liveLockLead } from "../liveMode";
import { ELSEWHERE_LEAD } from "../bookReadOnly";
import { useLiveLock } from "../session";
import { Glyph } from "../ui";
import { CardFieldValues, fieldLiveDiffs } from "./CardFieldValues";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { FLOAT_SIDEBAR_OVERLAY_WIDTH, FloatSidebar, type NoteTreeActions } from "./FloatSidebar";
import { VersionRail } from "./VersionRail";

/**
 * 浮窗标签页里的那张卡——**只读渲染器**（设计 `docs/float-cards-design.md` §2、§4、§5；这一单是 F1）。
 *
 * 只画 `cardTemplates.ts` 交出来的 `ResolvedCard`：一个通用的格子渲染器按 `FieldValue.type` 分支，外加两个专用的——章节正文
 * （这一版是只读的段落，F4 换成 `PlainTextManuscript`）和设定 / 关系卡「按时刻的描述」（复用 `VersionRail`，时刻是**这张卡自己的**，
 * 不读、不改世界观页全局的 `worldTimeId`）。卡片底部固定两段「链到」「被链到」，由这里统一画，模板只交 `links()`。
 *
 * 外面那一整块是 `FloatPanel`：顶上一条（☰ 目录、← 后退、类型、「在主界面打开 ↗」），下面是目录侧栏（`FloatSidebar`）+ 这一页的内容
 * （卡 / 占位 / 空白标签页）。侧栏是**窗口**的（开 / 收记在布局里），不随换标签页重挂，搜到一半换个标签页，搜索词还在。
 *
 * **只有正文那一格能改**（F3′，作者 09-29，设计 §12）：浮窗以只显示为主，每张卡最核心的那一格正文（模板上带 `write` 的那一格）能在卡上改，
 * 标题、类型、颜色、时间这些一直只读，画成文字、色点，不画成像能改的样子。能改的两种：
 *
 * - `longText`（章纲、卷纲、节点正文、时间点说明、资料正文、守则正文）：自动长高的 textarea，受控，值从 session 读，改一个字调一次
 *   **和主界面同一个** session 写入函数——这里不留本地副本，主界面那一处下一拍就是新字。
 * - `manuscript`（章正文）：`PlainTextManuscript` 的嵌入模式，写入走 `setDraftText`。**一章同一时刻只有一个地方能写**（设计 §5）：主界面
 *   正在写的那一章 → 这里是只读镜像；两个浮窗开同一章 → 最后点进去的那个写、别的变镜像（`claimChapter`）。能写的那一个自己一摞撤销，
 *   ⌘Z / ⇧⌘Z 只在焦点在它里面时接。**选区不报给 session**（协作的「当前选区」只认主界面的正文）。
 *
 * live 正画着 diff（`session.liveLocked`）、这一章冻着（`frozenChapters`）：能改的那一格也变只读，顶上一行说为什么；浮窗里不画 diff——
 * **设定 / 关系卡上的字段值那几格例外**（C2，spec：「卡片 / 浮窗 / 列表行上那几格画旧的划掉、新的绿」），画法是共用的 `CardFieldValues`。
 * **笔记也例外**（G 单）：笔记只在浮窗里，AI 改一张笔记的正文，它的正文那一框只画 diff、输入框不画（`EditableField`）；目录侧栏里笔记
 * 那一组画绿影 / 红影 / 改动（`FloatSidebar` 的 `noteLiveOf`）。
 * 这些都要 `edit`（`FloatWindows` 从 session 交进来）；不给 `edit` 就是 F1 那一份纯只读的画法。
 *
 * 点链接 = 在本标签页打开那张卡（`onOpen`），顶上一颗「←」退回上一张。
 */

/**
 * 卡上能改的那一格写到哪、此刻能不能写：`FloatWindows` 从 session 取来交给每一张卡。`writers` 就是 session 上主界面在用的那几个写入函数。
 */
export type CardEditing = {
  readonly writers: CardWriters;
  /** live 正画着 diff：作品这会儿改不动（`session.liveLocked`，全仓一个判据）。 */
  readonly liveLocked: boolean;
  /** 冻着的章（拆 / 合在路上），章 id → 那半句「正在拆这一章…」。 */
  readonly frozenChapters: Readonly<Record<string, string>>;
  /** 主界面正文正开着哪一章（`session.chapterId`）。 */
  readonly mainChapterId: string | null;
  /**
   * live 正画着的那几层（`session.liveLayers`）：设定 / 关系卡上的字段值那几格照它画「旧的划掉、新的绿」（C2）；笔记的正文那一框、目录侧栏
   * 笔记那一组照它画（G 单）。不给就不画——浮窗别的格子本来就不画 diff。
   */
  readonly liveLayers?: readonly LiveLayer[];
};

/**
 * 这张卡上能改的那一格此刻为什么改不了。
 *
 * - `live`：live 正画着 diff；
 * - `frozen`：这一章在拆 / 合的路上；
 * - `main`：章正文——主界面正在写这一章，这里是只读镜像；
 * - `otherFloat`：章正文——另一个浮窗后点进了这一章，它在写，这里是只读镜像（点一下正文就换回这里写）。
 */
export type CardLock =
  /** live 画着改动；`recalled` = 在查看历史修改（已处理的卡 ↗），那一句开头照它换（`liveLockLead`）。 */
  | { readonly kind: "live"; readonly recalled: boolean }
  /** 这本书在另一个页面里开着，这一页只能看（`session.bookElsewhere`，单子 order-fix-readonly-import）。 */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "frozen"; readonly why: string }
  | { readonly kind: "main" }
  | { readonly kind: "otherFloat" };

function lockWords(lock: CardLock): string {
  switch (lock.kind) {
    case "live":
      // ~~「live mode 正在正文上画改动，浮窗里先只看。」~~（作者 10-29 文案自查，CONTROL 定）：开头分预览提议 / 查看历史修改。
      return `${liveLockLead(lock.recalled)}，浮窗里先只能看。`;
    case "elsewhere":
      return `${ELSEWHERE_LEAD}。`;
    case "frozen":
      return `${lock.why}好了之前这一章先不能改。`;
    case "main":
      return "这一章正在正文里写，这里只看。";
    case "otherFloat":
      return "这一章正在另一个浮窗里写，这里只看。点一下正文，换到这里写。";
  }
}

/*
 * 「这一章谁在写」——模块级的登记（设计 §5：两个浮窗开同一章，最后点进去的那一个能写）。
 *
 * 每一章一串开着它正文的卡（`useId` 认），按「最后一次点进去」排，**排在最后的那一个能写**，别的是只读镜像。卡挂上就排到最后（刚打开的
 * 就是要写的），按到它的正文上再排到最后；卸掉就从串里拿掉，剩下的里面最后那一个接着写。主界面正在写的那一章不看这张表，一律镜像。
 *
 * 不放进布局存盘：谁在写只在这一次打开里有意义，刷新之后各卡重新挂上再排。
 */
const chapterWriters = new Map<string, readonly string[]>();
const writerListeners = new Set<() => void>();

function subscribeWriters(listener: () => void): () => void {
  writerListeners.add(listener);
  return () => writerListeners.delete(listener);
}

function setWriters(chapterId: string, list: readonly string[]): void {
  if (list.length === 0) chapterWriters.delete(chapterId);
  else chapterWriters.set(chapterId, list);
  for (const listener of writerListeners) listener();
}

/** 这一章此刻归 `who` 写（排到最后）。已经是它就不动。 */
export function claimChapter(chapterId: string, who: string): void {
  const list = chapterWriters.get(chapterId) ?? [];
  if (list.at(-1) === who) return;
  setWriters(chapterId, [...list.filter((one) => one !== who), who]);
}

function releaseChapter(chapterId: string, who: string): void {
  const list = chapterWriters.get(chapterId);
  if (list === undefined || !list.includes(who)) return;
  setWriters(chapterId, list.filter((one) => one !== who));
}

/** 这一章此刻哪一张卡在写；没有卡开着它是 `undefined`。 */
function useChapterWriter(chapterId: string | null): string | undefined {
  return useSyncExternalStore(subscribeWriters, () => (chapterId === null ? undefined : chapterWriters.get(chapterId)?.at(-1)));
}

/** 一组链接超过这么多条先收起（设计 §2.4）。 */
export const LINK_GROUP_FOLD = 8;

/** 点一下交上去的：这一下是不是要后台新开（⌘ / Ctrl 点、中键点）由 `FloatWindows` 看事件定。键盘回车那一下没有事件也行。 */
export type OpenGesture = { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly button: number };

export function FloatPanel({
  tab,
  source,
  recent,
  sidebarOpen,
  wide,
  onToggleSidebar,
  onOpen,
  onBack,
  onCloseTab,
  onReveal,
  notes,
  focusBody = false,
  onBodyFocused,
  edit,
}: {
  tab: FloatTab;
  source: CardSource;
  /** 卡上那一格正文能改时写到哪、此刻锁没锁（见 `CardEditing`）。 */
  edit?: CardEditing;
  /** 这个窗口「最近打开的」（最近关掉 / 换掉的几张），空白标签页上列出来。 */
  recent: readonly CardRef[];
  sidebarOpen: boolean;
  /** 窗口够宽（≥ `FLOAT_SIDEBAR_BREAKPOINT`）：侧栏贴左挤内容；不够宽盖在内容上（抽屉）。 */
  wide: boolean;
  onToggleSidebar: () => void;
  /** 打开这张卡（`null` = 换回空白标签页）。带着那一下的手势：⌘ / Ctrl / 中键 = 后台新标签页。 */
  onOpen: (card: CardRef | null, gesture?: OpenGesture) => void;
  onBack: () => void;
  onCloseTab: () => void;
  /** 「在主界面打开 ↗」。 */
  onReveal: (card: CardRef) => void;
  /**
   * 目录「笔记」那一组的新建 / 改名 / 挪 / 删（组头「＋ 新建」下拉、文件夹行上的「＋」「···」、拖动）：新建笔记是建一张、在这个标签页
   * 打开、光标落进正文——怎么开在 `FloatWindows`。
   */
  notes?: NoteTreeActions;
  /** 这一页的卡一挂上就把光标放进它能改的那一格正文（刚新建的笔记）。放进去之后调 `onBodyFocused`，只放一次。 */
  focusBody?: boolean;
  onBodyFocused?: () => void;
}) {
  /** 锁着时那几句的开头：预览提议，还是查看历史修改（`useLiveLock`）。 */
  const lockLead = useLiveLock().lead;
  const depth = useFloatBackDepth(tab.id);
  const resolved = tab.card === null ? null : resolveCard(source, tab.card);
  /**
   * 正在问「删不删」的那张卡：卡上「删除」那一颗、目录笔记行「···」→ 删除，都落到这里、弹同一个页面上的框（`ConfirmDeleteDialog`，同删
   * 文件夹那一个）。~~`window.confirm`~~：那个框截不到图、字号摆不了，和删文件夹那一个也不是一个样子。话照旧是模板 `remove.confirm`
   * 给的那句，删法照旧是 `remove.write`——一条路。
   */
  const [removing, setRemoving] = useState<CardRef | null>(null);
  const removable = removing === null ? null : resolveCard(source, removing);
  const liveLocked = edit?.liveLocked ?? false;
  const removableGone = removing !== null && (removable === null || removable.remove === null);
  // 问着的那张没了（别处删了、还原回去没有它）、live 锁上了：收起——之后它再回来，框不会自己又冒出来。
  useEffect(() => {
    if (removableGone || liveLocked) setRemoving(null);
  }, [removableGone, liveLocked]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶上这一条（按钮）算外壳，跟着滑条走；下面的卡片区算文字，衰减一半（`floatOpacities`，变量挂在窗口那一层上）。 */}
      <div
        data-float-card-bar=""
        style={{ opacity: "var(--float-shell, 1)" }}
        className="flex h-7 shrink-0 items-center gap-1 border-b border-(color:--c-efe8df) px-1.5"
      >
        <BarButton label="目录" glyph="menu" expanded={sidebarOpen} onClick={onToggleSidebar} />
        <BarButton label="后退" glyph="back" disabled={depth === 0} onClick={onBack} />
        {tab.card !== null && (
          <span data-card-kind={tab.card.kind} className="flex min-w-0 items-center gap-1 text-[11px] text-(color:--c-a0958a)">
            <Glyph name={cardGlyph(tab.card.kind)} className="text-[12px]" />
            <span className="truncate">{cardTypeLabel(tab.card.kind)}</span>
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {/*
          卡上能删的那几类（笔记，N2）：照资料在主界面的删法——先确认一句，再删；live 正画着 diff 时不删（同资料那一颗的 `worldLocked`）。
          删了之后这一页照 F1 的占位走（「这张卡已经不在了」），标签页不关。
        */}
        {resolved !== null && resolved.remove !== null && edit !== undefined && (
          <button
            type="button"
            aria-label={`删除这张${resolved.typeLabel}`}
            title={edit.liveLocked ? `${lockLead}，先不能删` : `删除这张${resolved.typeLabel}`}
            data-float-remove=""
            disabled={edit.liveLocked}
            onClick={() => {
              if (resolved.remove === null || edit.liveLocked) return;
              setRemoving(resolved.ref);
            }}
            className="flex h-[22px] shrink-0 items-center rounded-md px-1.5 text-[11px] text-(color:--c-8d8277) enabled:hover:bg-(color:--c-f6e9e6) enabled:hover:text-(color:--c-a66060) disabled:text-(color:--c-d8cfc4)"
          >
            删除
          </button>
        )}
        {/* 主界面有这一类的页面才出 ↗（笔记「目前只显示在浮窗里」，没有）。 */}
        {resolved !== null && resolved.revealable && (
          <button
            type="button"
            aria-label="在主界面打开"
            title="在主界面打开（去完整页面改）"
            data-float-reveal=""
            onClick={() => onReveal(resolved.ref)}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-(color:--c-8d8277) hover:bg-(color:--c-efe8df) hover:text-(color:--c-9a5a00)"
          >
            {/*
              作者 10-10：「将右上角 ↗ 直接改为『跳转 ↗』」。~~宽窗口才多印「在主界面打开」几个字~~：两个字窄窗口也放得下，一律印。读屏名字、
              悬停提示照旧是「在主界面打开」。
            */}
            <span aria-hidden="true">跳转</span>
            <Glyph name="arrow" className="text-[12px]" />
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen && (
          <FloatSidebar
            work={source.work}
            current={tab.card}
            overlay={!wide}
            onOpen={(card, event) => onOpen(card, event)}
            notes={notes}
            onRemove={edit === undefined ? undefined : setRemoving}
            locked={liveLocked}
            liveLayers={edit?.liveLayers}
          />
        )}
        {/*
          按开着的是哪张卡换一个滚动格：换卡从头看起。不换的话，在清单里滚到下面点开一张卡，卡会停在清单那个滚动位置（标题、头几格
          被滚到上面去了）。

          **窄窗口里侧栏盖在这一格上时，被盖住的那一块整块不画**（作者 09-30：「当浮窗半透明时，展开侧栏应该保证：浮窗整体仍是半透明，
          正文未被侧栏盖住部分仍然半透明，正文被侧栏盖住部分透明度将为0，最上层侧栏也是半透明」）：按侧栏的宽（`FLOAT_SIDEBAR_OVERLAY_WIDTH`，
          侧栏自己读的就是这一串）从左边裁掉，那一片后面只剩窗口自己的半透明底，侧栏的字不再和卡片的字叠在一起。侧栏的底照旧半透明，
          不拿「侧栏底改成不透明」来挡。裁的是这一格自己的框，里面滚动不影响；侧栏收起、宽窗口里侧栏贴左挤着（不叠）都不裁。100% 不透明时
          侧栏的底本来就盖得住，看起来和从前一样。
        */}
        <div
          key={tab.card === null ? "blank" : refKey(tab.card)}
          data-float-card-scroll=""
          style={{
            opacity: "var(--float-text, 1)",
            clipPath: sidebarOpen && !wide ? `inset(0 0 0 ${FLOAT_SIDEBAR_OVERLAY_WIDTH})` : undefined,
          }}
          /*
            `scroll-pt-2 scroll-pb-4`（作者 10-10：「浮窗现在最后一行显示不全」）：在卡上那一格正文（章纲、卷纲、节点正文、笔记……、章正文）
            末尾接着打字，浏览器把光标那一行卷进来时只卷到「刚好看见」——那一行贴着这一格的下沿，框自己的下内边距和边线都在外面，看着
            是一行没显示全。滚动内边距跟卡片自己的上下内边距（`pt-2` / `pb-4`）一样，光标那一行底下留出和滚到底时一样的空白。
          */
          className="min-h-0 min-w-0 flex-1 scroll-pt-2 scroll-pb-4 overflow-y-auto overscroll-contain"
        >
          {tab.card === null ? (
            <BlankTab work={source.work} recent={recent} sidebarOpen={sidebarOpen} onOpen={onOpen} />
          ) : resolved === null ? (
            <GoneCard title={tab.title} onClose={onCloseTab} onPickAnother={() => onOpen(null)} />
          ) : (
            <FloatCard
              key={refKey(resolved.ref)}
              card={resolved}
              source={source}
              onOpen={onOpen}
              edit={edit}
              focusBody={focusBody}
              onBodyFocused={onBodyFocused}
            />
          )}
        </div>
      </div>
      {edit !== undefined && !liveLocked && removable !== null && removable.remove !== null && (
        <ConfirmDeleteDialog
          title={`删除${removable.typeLabel}`}
          message={removable.remove.confirm}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            removable.remove?.write(edit.writers);
          }}
        />
      )}
    </div>
  );
}

function BarButton({
  label,
  glyph,
  onClick,
  disabled = false,
  expanded,
}: {
  label: string;
  glyph: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] enabled:hover:bg-(color:--c-efe8df) enabled:hover:text-(color:--c-4d4742) disabled:text-(color:--c-d8cfc4) ${
        expanded ? "bg-(color:--c-efe8df) text-(color:--c-4d4742)" : "text-(color:--c-8d8277)"
      }`}
    >
      <Glyph name={glyph} />
    </button>
  );
}

/**
 * 卡被删了（作者在主界面删、提议删、还原回去没有它）：**标签页不自动关**，就地说一声。理由（设计 §8）：窗口的样子不该在作者没碰
 * 它时变；删错了撤回来，它又能认出来（标签页记的是 ref，卡回来了就又画出来）。
 */
function GoneCard({ title, onClose, onPickAnother }: { title: string; onClose: () => void; onPickAnother: () => void }) {
  return (
    <div data-card-gone="" className="px-3 py-4 text-[13px] leading-relaxed text-(color:--c-6d6258)">
      <p>
        这张卡已经不在了（原来是「<span className="text-(color:--c-38332e)">{title}</span>」）。
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) hover:border-(color:--c-c69745)"
        >
          关掉这个标签页
        </button>
        <button
          type="button"
          onClick={onPickAnother}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) hover:border-(color:--c-c69745)"
        >
          从目录另挑一张
        </button>
      </div>
    </div>
  );
}

/**
 * 空白标签页（设计 §4）：一行字「从左边挑一张卡打开」（侧栏收着时说去点 ☰），下面列「最近打开的」——这个窗口里最近关掉 / 换掉的
 * 几张（存在布局里）。已经不在书里的不列。点法同目录：点 = 本页、⌘ / Ctrl / 中键 = 后台新标签页。
 */
function BlankTab({
  work,
  recent,
  sidebarOpen,
  onOpen,
}: {
  work: Work;
  recent: readonly CardRef[];
  sidebarOpen: boolean;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  const shown = recent.filter((card) => cardTitle(work, card) !== undefined);
  return (
    <div data-float-blank="" className="px-3 py-3 text-[13px] text-(color:--c-6d6258)">
      <p className="text-(color:--c-8d8277)">{sidebarOpen ? "从左边挑一张卡打开" : "点左上角 ☰ 打开目录，挑一张卡"}</p>
      {shown.length > 0 && (
        <section aria-label="最近打开的" className="mt-3">
          <h3 className="mb-1 text-[11px] font-medium tracking-wide text-(color:--c-a0958a)">最近打开的</h3>
          {shown.map((card) => (
            <button
              key={refKey(card)}
              type="button"
              data-float-recent={refKey(card)}
              onClick={(event) => onOpen(card, event)}
              onAuxClick={(event) => {
                if (event.button === 1) onOpen(card, event);
              }}
              className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-(color:--c-4d4742) hover:bg-(color:--c-f5f1eb)"
            >
              <Glyph name={cardGlyph(card.kind)} className="shrink-0 text-[11px] text-(color:--c-a0958a)" />
              <span className="min-w-0 flex-1 truncate">{cardTitle(work, card)}</span>
              <span className="shrink-0 text-[11px] text-(color:--c-b7aca1)">{cardTypeLabel(card.kind)}</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

export function FloatCard({
  card,
  source,
  onOpen,
  edit,
  focusBody = false,
  onBodyFocused,
}: {
  card: ResolvedCard;
  source: CardSource;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
  /** 不给 = 纯只读（F1 那一份画法）。 */
  edit?: CardEditing;
  /** 一挂上就把光标放进能改的那一格（刚新建的笔记）。 */
  focusBody?: boolean;
  onBodyFocused?: () => void;
}) {
  const liveLock = useLiveLock();
  const work = source.work;
  const headed = card.sections.some((section) => section.fields.some((field) => field.value.type === "title"));
  const fields = card.sections.flatMap((section) => section.fields);
  const writable = edit === undefined ? undefined : fields.find((field) => field.write !== undefined);
  const manuscript = writable?.value.type === "manuscript" ? writable.value : null;
  const chapterId = manuscript?.chapterId ?? null;

  // 章正文：挂上就认领这一章（刚打开的那个写），卸掉就让出来。
  const who = useId();
  const writer = useChapterWriter(chapterId);
  useLayoutEffect(() => {
    if (chapterId === null) return;
    claimChapter(chapterId, who);
    return () => releaseChapter(chapterId, who);
  }, [chapterId, who]);

  const lock = ((): CardLock | null => {
    if (edit === undefined || writable === undefined) return null;
    if (edit.liveLocked) return liveLock.elsewhere ? { kind: "elsewhere" } : { kind: "live", recalled: liveLock.recalled };
    const frozen = card.frozenWith === null ? undefined : edit.frozenChapters[card.frozenWith];
    if (frozen !== undefined) return { kind: "frozen", why: frozen };
    if (chapterId !== null && chapterId === edit.mainChapterId) return { kind: "main" };
    if (chapterId !== null && writer !== who) return { kind: "otherFloat" };
    return null;
  })();
  // 按到镜像的正文上：另一个浮窗在写的那一章换到这里写。主界面那一章、live、冻着的时候不换。
  const claim = chapterId === null || lock?.kind !== "otherFloat" ? undefined : () => claimChapter(chapterId, who);

  return (
    /*
      `data-float-selectable`：卡上的字能选中、能复制（F2）。浮窗外壳按下鼠标一律不挪焦点（不抢正文的光标），唯独按在这一块的字上
      （不是按钮上）放行——`FloatWindows` 的 `keepFocus`。选中的字**不进**主界面那一份选区（`session.selection` 只认正文编辑器）。
    */
    <article
      data-card={refKey(card.ref)}
      data-float-selectable=""
      aria-label={`${card.typeLabel}：${card.title}`}
      className="px-3 pb-4 pt-2 text-[13px] text-(color:--c-38332e)"
    >
      {lock !== null && (
        <p
          role="status"
          data-card-lock={lock.kind}
          className="mb-1.5 rounded-md bg-(color:--c-f7f0e4) px-2 py-1 text-[12px] leading-snug text-(color:--c-7a5a2e)"
        >
          {lockWords(lock)}
        </p>
      )}
      {/*
        ~~「浮窗里只看。想改，点右上角 ↗ 去完整页面。」那一句（三种说法）~~——作者 10-10：「删除浮窗中『卷纲能在这里直接改。想看完整
        页面，点右上角 ↗。』等描述文字」。右上角那颗改成了「跳转 ↗」，自己说得清去哪。锁着的那一句（`lockWords`）照旧在上面。
      */}
      {/*
        没有「名字」那一格的几类（关系卡、章纲、写作守则）拿卡的标题当抬头；有的那一格自己就是抬头。整张就是一段正文的（笔记）不另印：
        标题就是正文第一行，第一行字已经在正文里了。
      */}
      {!headed && !card.bodyOnly && <h2 className="mb-2 text-[16px] font-medium leading-snug text-(color:--c-2f2a26)">{card.title}</h2>}
      {card.sections.map((section) => (
        <section key={section.key} data-card-section={section.key} className="mb-3">
          {section.title !== undefined && !card.bodyOnly && (
            <h3 className="mb-1 text-[11px] font-medium tracking-wide text-(color:--c-a0958a)">{section.title}</h3>
          )}
          {section.fields.map((field) =>
            edit !== undefined && field === writable ? (
              <EditableField
                key={field.key}
                field={field}
                card={card}
                edit={edit}
                locked={lock !== null}
                onClaim={claim}
                bare={section.title === field.label}
                autoFocus={focusBody}
                onFocused={onBodyFocused}
              />
            ) : (
              <FieldView
                key={field.key}
                field={field}
                work={work}
                onOpen={onOpen}
                bare={section.title === field.label}
                owner={card.ref}
                liveLayers={edit?.liveLayers}
              />
            ),
          )}
        </section>
      ))}
      {/* 整张就是一段正文的（笔记）没有「链到 / 被链到」可说：那两段永远是「没有」。 */}
      {!card.bodyOnly && <CardLinks card={card} work={work} onOpen={onOpen} />}
    </article>
  );
}

function FieldView({
  field,
  work,
  onOpen,
  bare,
  owner,
  liveLayers,
}: {
  field: ResolvedField;
  work: Work;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
  /** 这一格的名字和 section 标题一样（「正文」「描述」），就不再印一遍。 */
  bare: boolean;
  /** 这一格长在哪张卡上（按时刻那一格要拿它找卡的分类和字段值，C2）。 */
  owner: CardRef;
  liveLayers: readonly LiveLayer[] | undefined;
}) {
  const value = field.value;
  if (value.type === "title") {
    return (
      <div data-field={field.key} className="mb-1.5">
        <div className="sr-only">{field.label}</div>
        <div className={`text-[16px] font-medium leading-snug ${value.text === "" ? "text-(color:--c-b7aca1)" : "text-(color:--c-2f2a26)"}`}>
          {value.text === "" ? (field.empty ?? "—") : value.text}
        </div>
      </div>
    );
  }
  const wide = value.type === "manuscript" || value.type === "excerpt" || value.type === "longText" || value.type === "tensed";
  return (
    <div data-field={field.key} className={wide ? "mb-2" : "mb-1 flex items-baseline gap-2"}>
      <div className={`${bare ? "sr-only" : ""} ${wide ? "mb-0.5" : "w-14 shrink-0"} text-[11px] text-(color:--c-a0958a)`}>{field.label}</div>
      <div title={field.hint} className="min-w-0 flex-1">
        <FieldValueView value={value} empty={field.empty} work={work} onOpen={onOpen} owner={owner} liveLayers={liveLayers} />
      </div>
    </div>
  );
}

/**
 * 卡上能改的那一格（模板上带 `write` 的那一格）。`locked` 时照样画成框，只是改不动（顶上那一行说为什么），版面不跳。
 */
function EditableField({
  field,
  card,
  edit,
  locked,
  onClaim,
  bare,
  autoFocus = false,
  onFocused,
}: {
  field: ResolvedField;
  card: ResolvedCard;
  edit: CardEditing;
  locked: boolean;
  /** 挂上就把光标放进来（刚新建的笔记）；放进去之后调 `onFocused`。 */
  autoFocus?: boolean;
  onFocused?: () => void;
  /** 按到只读镜像的正文上时认领这一章（只在「另一个浮窗在写」时有）。 */
  onClaim: (() => void) | undefined;
  bare: boolean;
}) {
  const value = field.value;
  const write = field.write!;
  const name = `浮窗 · ${card.typeLabel} · ${field.label}`;
  /*
    live 正画着 AI 改这张笔记的正文（G 单，`note.edit`）：这一框**只画 diff，输入框不画**（作者 10-15，fe-card-diff-no-dup 那条规矩：改了的
    那一格只画 diff、原控件不画）。只认笔记：别的卡在浮窗里的长字段（章纲、资料正文……）照旧——它们的 diff 画在主界面它们那一页上。
  */
  const live = card.ref.kind === "note" && value.type === "longText" ? liveValueOf(edit.liveLayers ?? [], card.ref.id) : null;
  if (live !== null) {
    return (
      <div data-field={field.key} data-field-editable="locked" className="mb-2">
        <div className={`${bare ? "sr-only" : ""} mb-0.5 text-[11px] text-(color:--c-a0958a)`}>{field.label}</div>
        <LiveHit faint={live.faint} className="block rounded-md border border-(color:--c-efe8df) px-2 py-1.5 text-[13px] leading-relaxed text-(color:--c-38332e)">
          <div data-live-note-body="" className="whitespace-pre-wrap break-words">
            <LiveMarkdownDiff before={live.before} after={live.after} label="笔记正文" />
          </div>
        </LiveHit>
      </div>
    );
  }
  return (
    <div data-field={field.key} data-field-editable={locked ? "locked" : ""} className="mb-2">
      <div className={`${bare ? "sr-only" : ""} mb-0.5 text-[11px] text-(color:--c-a0958a)`}>{field.label}</div>
      {value.type === "manuscript" ? (
        <ManuscriptEditor
          chapterId={value.chapterId}
          text={value.text}
          beats={value.beats}
          title={card.title}
          readOnly={locked}
          onWrite={(text) => write(edit.writers, text)}
          onClaim={onClaim}
        />
      ) : value.type === "longText" && card.ref.kind === "note" ? (
        /*
          笔记正文认出是 Markdown 就画出来，点「编辑」或点在上面换回这个输入框（MDFIELDS，作者 11-22）。只认笔记：别的卡在浮窗里的长字段（章纲、
          资料正文……）单子没点，照旧是输入框。框同输入框一个样子（底色按滑条走，同 `LongTextEditor`）。
        */
        <MarkdownTextField
          text={value.text}
          label={name}
          editable={!locked}
          boxClassName="block w-full rounded-md border border-(color:--c-e8e0d6) px-2 py-1.5 pr-14 text-[13px] leading-relaxed text-(color:--c-38332e)"
          boxStyle={{ backgroundColor: "color-mix(in srgb, var(--c-fdfbf8) calc(var(--float-bg-in-text, 1) * 100%), transparent)" }}
          renderEditor={({ autoFocus: back, onLeave }) => (
            <LongTextEditor
              label={name}
              value={value.text}
              placeholder={field.empty}
              readOnly={locked}
              autoFocus={(autoFocus || back) && !locked}
              onFocused={onFocused}
              onWrite={(text) => write(edit.writers, text)}
              onBlur={onLeave}
            />
          )}
        />
      ) : value.type === "longText" ? (
        <LongTextEditor
          label={name}
          value={value.text}
          placeholder={field.empty}
          readOnly={locked}
          autoFocus={autoFocus && !locked}
          onFocused={onFocused}
          onWrite={(text) => write(edit.writers, text)}
        />
      ) : null}
    </div>
  );
}

/** 一行多高（13px × `leading-relaxed`）：jsdom 量不出 `scrollHeight`（恒为 0），框最矮也有一行。 */
const LONG_TEXT_LINE = 21;

/**
 * 这一截字放进这个框里排出来多高（含上下内边距，同 `scrollHeight` 的口径）。量法：一个同宽、同样式的影子框（同一种元素、同一份 class，
 * 折行和原框一模一样），绝对定位、看不见、高度压成 0，装上这一截字读它的 `scrollHeight`，量完就拿掉。宽度照原框此刻排出来的宽（带小数，
 * ~~`offsetWidth`~~ 是取整过的，差的那零点几 px 能让一行折不折换一个样）。原框没排版（浮窗最小化了）时影子框也没排版，读回 0。
 *
 * 影子框不占卡片里的位置：量的那一下，卡片滚动格里什么都不动——滚动条在不在、原框多宽，都是量完之后那个样子。
 */
function textHeight(node: HTMLTextAreaElement, text: string): number {
  const shadow = node.cloneNode(false) as HTMLTextAreaElement;
  shadow.removeAttribute("aria-label");
  shadow.setAttribute("aria-hidden", "true");
  shadow.tabIndex = -1;
  shadow.value = text;
  Object.assign(shadow.style, { position: "absolute", visibility: "hidden", left: "0", top: "0", width: getComputedStyle(node).width, height: "0px" });
  node.parentElement?.appendChild(shadow);
  const height = shadow.scrollHeight;
  shadow.remove();
  return height;
}

/** 光标那一行的下沿，从框的上边线量起（px）：影子框只装光标前面那一截字（`textHeight`）。 */
function caretLineBottom(node: HTMLTextAreaElement): number {
  const style = getComputedStyle(node);
  return parseFloat(style.borderTopWidth) + textHeight(node, node.value.slice(0, node.selectionEnd)) - parseFloat(style.paddingBottom);
}

/**
 * 光标那一行卷进卡片的滚动格里，底下留着滚动格的下滚动内边距（`scroll-pb-4`，和卡片自己的下内边距一样）。
 *
 * 为什么要自己卷（作者 10-10：「浮窗现在最后一行显示不全」）：打出新的一行时，浏览器先把光标卷进**框自己**（框还是旧的高度，多出来的那一行
 * 在框里往上卷了一行），这时光标在框里看得见，外面那一格就不动；接着 `fit` 把框长高、框里卷回 0，光标那一行落到旧的下沿外面——再没有
 * 谁去卷它。笔记那一类最明显：一直打下去，滚动格一下都不动，打的字全在下沿外面。所以长高之后、光标在这一格里时，由长高的这一步自己把
 * 光标那一行卷进来。
 */
function keepCaretInView(node: HTMLTextAreaElement) {
  if (document.activeElement !== node) return;
  const scroller = node.closest<HTMLElement>("[data-float-card-scroll]");
  if (scroller === null) return;
  const view = scroller.getBoundingClientRect();
  const room = getComputedStyle(scroller);
  const lineBottom = node.getBoundingClientRect().top + caretLineBottom(node);
  const limit = view.bottom - (parseFloat(room.scrollPaddingBottom) || 0);
  if (lineBottom > limit) scroller.scrollTop += Math.ceil(lineBottom - limit);
}

/**
 * 自动长高的 textarea：受控，值是 session 里那一份，改一个字调一次 `onWrite`（那一格的 session 写入函数）。不留本地副本——
 * 主界面同一条在另一处改了，这里下一拍就是新的；这里改了，主界面那一处下一拍也是新的。
 *
 * 长高的量法：影子框按这个框此刻的宽装上全部的字，读它多高（`textHeight`）——删字时照样缩回去。宽度变了（拖窄浮窗、卡片滚动格出了
 * 滚动条）折行跟着变，所以宽度一变也量一次。
 *
 * ~~同底栏输入框（`CollabThread` 那一段）：先把这个框归 `auto` 再读它的 `scrollHeight`~~——作者 10-10：「浮窗内，卷纲等部分文本框的视图
 * 不能滚轮滚动且无侧边滚动条，导致显示不全」。框一归 `auto` 就缩成一行，卡片滚动格那一刻装得下了，滚动条占宽的系统上（Windows；mac 接着
 * 鼠标、或设成总是显示滚动条）滚动条跟着没了，框变宽，量到的是**没有滚动条时**的高；设回去之后滚动条又出来，框窄回一条滚动条那么宽（mac 上量到 11px）、多折出几行，
 * 框还是那个高——最后几行被框的 `overflow-hidden` 裁掉，框里滚不动、没有滚动条，外面那一格只滚到框的下沿。宽度一变本来会再量一次，
 * 可那一次一样先归 `auto`，量到的又是没有滚动条的宽。卡上除了这一格还装得下窗口的那几类才会这样（缺省大小的笔记、拉高了的卷纲、章纲……）；
 * 卡上别的东西本来就比窗口高，滚动条一直在，宽度不跳。e2e 的浏览器缺省藏起滚动条（不占宽），所以一直没看见，见 `float-long-text-scroll.spec.ts`。
 */
function LongTextEditor({
  label,
  value,
  placeholder,
  readOnly,
  autoFocus = false,
  onFocused,
  onWrite,
  onBlur,
}: {
  label: string;
  value: string;
  placeholder: string | undefined;
  readOnly: boolean;
  /** 离开这一格（笔记正文认出是 Markdown 时，离开就画回去：`MarkdownTextField`）。 */
  onBlur?: () => void;
  /** 挂上就拿焦点（刚新建的笔记：像 Apple Notes，点了「新建」就能直接写）。 */
  autoFocus?: boolean;
  onFocused?: () => void;
  onWrite: (text: string) => void;
}) {
  const boxRef = useRef<HTMLTextAreaElement>(null);
  /*
    量高、设上；**设上之后框变宽 / 变窄了（卡片滚动格的滚动条跟着出来 / 没了）就按新的宽再量一次**，宽不再变为止（最多三回：变窄只会多折行、
    更高，滚动条出来以后就不会再没，两回就停）。~~量一次就交给宽度监听（下面那个 `ResizeObserver`）去补~~：框刚挂上时是一行高，卡片装得下、
    没有滚动条，量到的是没有滚动条时的宽；设上以后滚动条出来、框窄一条，全靠监听头一回报宽时再量一次补回来。整套 e2e 改跑打包好的页面以后
    （单子 GATEFAST，12-22）`float-long-text-scroll.spec.ts`「重开这张卡」红了两条（卷纲、写作守则：框里藏着 85px 字），开发版的整门槛这一处历来不红；
    单跑、重复跑都补得上，没钉死打包版满负载时那一回为什么没补上。把监听那一下补量拿掉：原来的写法七类框全红在同一个 85px 上，这样写七类全绿
    （`worker-out/gatefast/runs/floatfix/`）——挂上那一下自己就量对，不再靠监听来补。
  */
  const fit = useCallback(() => {
    const node = boxRef.current;
    if (node === null) return;
    const borders = node.offsetHeight - node.clientHeight;
    for (let turn = 0; turn < 3; turn += 1) {
      const width = getComputedStyle(node).width;
      node.style.height = `${Math.max(textHeight(node, node.value), LONG_TEXT_LINE) + Math.max(0, borders)}px`;
      if (getComputedStyle(node).width === width) break;
    }
    keepCaretInView(node);
  }, []);
  useLayoutEffect(fit, [fit, value]);
  const onFocusedRef = useRef(onFocused);
  onFocusedRef.current = onFocused;
  useEffect(() => {
    if (!autoFocus) return;
    boxRef.current?.focus({ preventScroll: true });
    onFocusedRef.current?.();
  }, [autoFocus]);
  useEffect(() => {
    const node = boxRef.current;
    if (node === null || typeof ResizeObserver === "undefined") return;
    let width: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? null;
      if (next === width) return;
      width = next;
      fit();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [fit]);
  return (
    <textarea
      ref={boxRef}
      aria-label={label}
      value={value}
      readOnly={readOnly}
      placeholder={placeholder}
      rows={1}
      onChange={(event) => {
        if (readOnly) return;
        onWrite(event.target.value);
      }}
      onBlur={onBlur}
      // 框的底色算背景：它坐在文字那一层里，再乘 `--float-bg-in-text`，看起来跟窗口底色一样按滑条走（`floatOpacities`）。
      style={{ backgroundColor: "color-mix(in srgb, var(--c-fdfbf8) calc(var(--float-bg-in-text, 1) * 100%), transparent)" }}
      className="block w-full resize-none overflow-hidden rounded-md border border-(color:--c-e8e0d6) px-2 py-1.5 text-[13px] leading-relaxed text-(color:--c-38332e) outline-none placeholder:text-(color:--c-b7aca1) focus:border-(color:--c-c69745) read-only:border-(color:--c-efe8df) read-only:bg-(color:--c-f7f4ef) read-only:text-(color:--c-6d6258)"
    />
  );
}

/**
 * 章正文：`PlainTextManuscript` 的嵌入模式（窄边距、节拍标签只是字、不接选区 / 跳转 / 落点）。
 *
 * - 写入走 `setDraftText`（`onWrite`）。**不接 `onSelectionChange`**：浮窗里选字、点光标，session 那一份「当前选区」不动。
 * - 自己一摞撤销（`useDraftHistory`，按这一章）：只在能写的时候记，变成镜像就清掉——镜像那一阵的字是别处写的，接过来写之后按 ⌘Z 不该撤到
 *   别处去。⌘Z / ⇧⌘Z（再加 Ctrl+Y）**只在焦点在这一块里时**接，`preventDefault` 掉浏览器自带的那一份（它没见过外面整段换字，撤出来的
 *   是一段对不上的旧 DOM，理由同 `draftHistory.ts` 抬头）。主界面那一份监听只认主界面那一列，按在这里它不接。
 * - 只读镜像（主界面在写 / 另一个浮窗在写 / live / 冻着）：跟着 session 里的字实时变。按到它上面（`onClaim`）换到这里写。
 */
function ManuscriptEditor({
  chapterId,
  text,
  beats,
  title,
  readOnly,
  onWrite,
  onClaim,
}: {
  chapterId: string;
  text: string;
  beats: readonly FieldBeat[];
  title: string;
  readOnly: boolean;
  onWrite: (text: string) => void;
  onClaim: (() => void) | undefined;
}) {
  /** 撤销 / 重做交回去的那一份（`PlainTextManuscript` 的 `restoredText`）：光标落在撤回 / 重做的那一处末尾，同主界面。 */
  const [restoredText, setRestoredText] = useState<{ text: string; requestId: number } | null>(null);
  const history = useDraftHistory({
    chapterId: readOnly ? null : chapterId,
    text: readOnly ? "" : text,
    onRestore: (restored) => {
      onWrite(restored);
      setRestoredText((previous) => ({ text: restored, requestId: (previous?.requestId ?? 0) + 1 }));
    },
  });
  const { undo, redo } = history;
  const bands = useMemo<readonly ManuscriptBeatBand[]>(
    () =>
      beats.map((beat, index) => ({
        id: beat.id,
        title: beat.title,
        range: beat.range,
        colorIndex: index,
        color: beat.color,
        active: false,
      })),
    [beats],
  );
  const onKeyDown = (event: ReactKeyboardEvent) => {
    // 输入法拼字中的键是给输入法的（`ime.ts`）：拼到一半按 ⌘Z 不撤（同主界面那一份，单子 order-fe-editor-b2 第二条）。
    if (readOnly || imeComposing(event)) return;
    const accel = (event.metaKey || event.ctrlKey) && !event.altKey;
    if (!accel) return;
    if (event.key === "z" || event.key === "Z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (!event.shiftKey && (event.key === "y" || event.key === "Y")) {
      event.preventDefault();
      redo();
    }
  };
  return (
    <div
      data-card-manuscript=""
      data-card-manuscript-mode={readOnly ? "mirror" : "write"}
      onPointerDownCapture={onClaim}
      onKeyDown={onKeyDown}
      className={`overflow-hidden rounded-md border ${readOnly ? "border-(color:--c-efe8df)" : "border-(color:--c-e8e0d6)"}`}
    >
      <PlainTextManuscript
        embedded
        chapterKey={chapterId}
        chapterTitle={title}
        text={text}
        restoredText={restoredText}
        resetSelectionToken={0}
        beatBands={bands}
        readOnly={readOnly}
        // 正文自己的底色算背景（作者那一档纸色）：坐在文字那一层里，补回到跟窗口底色一样按滑条走。
        surfaceAlpha="var(--float-bg-in-text, 1)"
        ariaLabel={`浮窗正文 · ${title}`}
        placeholder="在这里写这一章……"
        onTextChange={(next) => {
          if (readOnly) return;
          onWrite(next);
        }}
      />
    </div>
  );
}

type FieldBeat = Extract<FieldValue, { type: "manuscript" }>["beats"][number];

function Empty({ text }: { text: string | undefined }) {
  return <span className="text-(color:--c-b7aca1)">{text ?? "—"}</span>;
}

function FieldValueView({
  value,
  empty,
  work,
  onOpen,
  owner,
  liveLayers,
}: {
  value: Exclude<FieldValue, { type: "title" }>;
  empty: string | undefined;
  work: Work;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
  owner: CardRef;
  liveLayers: readonly LiveLayer[] | undefined;
}): ReactNode {
  switch (value.type) {
    case "text":
    case "readonly":
      return value.text === "" ? <Empty text={empty} /> : <span className="break-words">{value.text}</span>;
    case "longText":
      return value.text === "" ? (
        <Empty text={empty} />
      ) : (
        <div className="whitespace-pre-wrap break-words leading-relaxed">{value.text}</div>
      );
    case "manuscript":
      return value.text.trim() === "" ? <Empty text={empty} /> : <ManuscriptView text={value.text} />;
    case "excerpt":
      return value.text === null || value.text.trim() === "" ? <Empty text={empty} /> : <ManuscriptView text={value.text} />;
    case "tensed":
      return <TensedView work={work} card={value.card} now={value.now} owner={owner} liveLayers={liveLayers} />;
    case "enum":
      return <span>{value.options.find((option) => option.value === value.value)?.label ?? value.value}</span>;
    case "toggle":
      return <span className={value.on ? "text-(color:--c-38332e)" : "text-(color:--c-a0958a)"}>{value.on ? value.onLabel : value.offLabel}</span>;
    case "color":
      return (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" style={{ background: value.color }} className="inline-block h-3 w-3 rounded-full border border-black/10" />
          <span className="text-[12px] text-(color:--c-8d8277)">{value.color}</span>
        </span>
      );
    case "time":
      return value.id === null ? (
        <Empty text={value.empty} />
      ) : (
        <LinkChip to={{ kind: "timeNode", id: value.id }} work={work} onOpen={onOpen} />
      );
    case "refs":
      return value.items.length === 0 ? (
        <Empty text={empty} />
      ) : (
        <span className="flex flex-wrap gap-1">
          {value.items.map((item, index) =>
            item.to === null ? (
              <span key={index} className="rounded-md bg-(color:--c-f4f0ea) px-1.5 py-0.5 text-[12px] text-(color:--c-5c554e)">
                {item.label}
              </span>
            ) : (
              <LinkChip key={index} to={item.to} label={item.label} work={work} onOpen={onOpen} />
            ),
          )}
        </span>
      );
  }
}

/**
 * 章节正文 / 节拍那一截的**只读**样子：按段画（`manuscriptParagraphRanges`，同正文编辑器的分段），字体跟着正文那一套（`manuscriptLook`），
 * 字号小一档放进小窗。F4 换成 `PlainTextManuscript` 的嵌入模式，这里不为了只读去改那个编辑器。
 *
 * `memo`：主界面每敲一个字 session 都换一份，浮窗跟着重画；开着的是别的章时这一段的字没变，不必把几百段重排一遍。
 */
const ManuscriptView = memo(function ManuscriptView({ text }: { text: string }) {
  const look = manuscriptLook(useAppearance());
  const ranges = manuscriptParagraphRanges(text);
  return (
    <div data-card-manuscript="" style={{ fontFamily: look.text.fontFamily }} className="text-[14px] leading-[1.85] text-(color:--c-3b3631)">
      {ranges.map((range) => (
        <p key={range.index} className="mb-2 whitespace-pre-wrap break-words">
          {text.slice(range.from, range.to)}
        </p>
      ))}
    </div>
  );
});

/**
 * 设定 / 关系卡的描述：一条版本轴 + 那一刻的正文。**从「此刻」起步**（适配器交来的 `now`，跟着正文光标），点版本轴只换这张卡自己看
 * 的那一刻——世界观页那一条（`worldTimeId`）不动（设计 §2.2）。
 *
 * 卡的分类有字段时（C2），那一刻的字段值摆在时刻那一行和正文之间：**跟着这张卡自己看的那一刻走**（`viewing`，描述用哪一刻、字段值就用
 * 哪一刻），每一格各自取那一刻之前最近的一次（`fieldValuesAt`）。画法是卡片 / 列表行共用的 `CardFieldValues`；live 正画着这张卡的哪几格，
 * 那几格旧的划掉、新的绿。只画现在这个分类里的字段。
 */
function TensedView({
  work,
  card,
  now,
  owner,
  liveLayers,
}: {
  work: Work;
  card: Tensed;
  now: string | null;
  owner: CardRef;
  liveLayers: readonly LiveLayer[] | undefined;
}) {
  const [viewing, setViewing] = useState<string | null>(now);
  const { text, asOf } = versionAt(work, card, viewing);
  const standing = standingAt(work, card, viewing);
  // 字段表在卡的分类上，值在卡上：按 ref 从书里找回那张卡（`card` 这一格的类型只说它随时间变，不带分类）。
  const fielded =
    owner.kind === "concept"
      ? work.concepts.find((one) => one.id === owner.id)
      : owner.kind === "relation"
        ? work.relations.find((one) => one.id === owner.id)
        : undefined;
  const fields =
    fielded === undefined || (owner.kind !== "concept" && owner.kind !== "relation")
      ? []
      : fieldsOfCategory(work.cardCategories ?? [], owner.kind, fielded.type);
  return (
    <div data-card-tensed="">
      <VersionRail currentWork={work} card={card} viewingId={viewing} nowId={now} onView={setViewing} />
      <div className="mt-1.5 text-[11px] text-(color:--c-a0958a)" data-card-moment={viewing ?? ""}>
        {viewing === now ? "此刻" : "正在看"}：{timeTitle(work, viewing)}
        {asOf !== viewing && <span>（沿用「{timeTitle(work, asOf)}」那一版）</span>}
        {standing === "not-yet" && <span>· 这一刻还没登场</span>}
        {standing === "ended" && <span>· 这一刻已经退场</span>}
      </div>
      {fielded !== undefined && fields.length > 0 && (
        <div data-card-fields-at={viewing ?? ""} className="mt-1.5">
          <CardFieldValues
            fields={fields}
            values={fieldValuesAt(work, fielded, fields, viewing)}
            live={liveLayers === undefined ? [] : fieldLiveDiffs(liveFieldsOf(liveLayers, owner.id))}
          />
        </div>
      )}
      <div data-card-tensed-text="" className="mt-1 whitespace-pre-wrap break-words leading-relaxed">
        {text === "" ? <Empty text="还没写。" /> : text}
      </div>
    </div>
  );
}

function LinkChip({
  to,
  label,
  work,
  onOpen,
}: {
  to: CardRef;
  /** 不给就印那张卡的标题。 */
  label?: string;
  work: Work;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  const title = cardTitle(work, to);
  return (
    <button
      type="button"
      data-card-link={refKey(to)}
      disabled={title === undefined}
      onClick={(event) => onOpen(to, event)}
      onAuxClick={(event) => {
        if (event.button === 1) onOpen(to, event);
      }}
      title={`${cardTypeLabel(to.kind)} · ${title ?? "已经不在了"}`}
      className="inline-flex max-w-full items-center gap-1 rounded-md border border-(color:--c-e4ddd5) bg-white px-1.5 py-0.5 text-left text-[12px] text-(color:--c-4d4742) enabled:hover:border-(color:--c-c69745) enabled:hover:text-(color:--c-9a5a00) disabled:text-(color:--c-b7aca1)"
    >
      <Glyph name={cardGlyph(to.kind)} className="shrink-0 text-[11px] text-(color:--c-a0958a)" />
      <span data-card-link-label="" className="truncate">
        {label ?? title ?? "已经不在了"}
      </span>
    </button>
  );
}

type LinkGroup = { rel: string; cards: CardRef[] };

/** 按说法分组，组的先后 = 第一次出现的先后；组里同一张卡只出一次。 */
function groupByRel(items: readonly { rel: string; card: CardRef }[]): LinkGroup[] {
  const groups: LinkGroup[] = [];
  const seen = new Set<string>();
  for (const { rel, card } of items) {
    const key = `${rel}\u0000${refKey(card)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const group = groups.find((one) => one.rel === rel);
    if (group === undefined) groups.push({ rel, cards: [card] });
    else group.cards.push(card);
  }
  return groups;
}

function CardLinks({ card, work, onOpen }: { card: ResolvedCard; work: Work; onOpen: (card: CardRef) => void }) {
  const outgoing = groupByRel(card.links.map((link) => ({ rel: link.rel, card: link.to })));
  const incoming = groupByRel(backlinks(work, card.ref).map((link) => ({ rel: link.rel, card: link.from })));
  return (
    <div className="mt-4 space-y-3 border-t border-(color:--c-efe8df) pt-3">
      <LinkSection name="链到" direction="out" groups={outgoing} work={work} onOpen={onOpen} />
      <LinkSection name="被链到" direction="in" groups={incoming} work={work} onOpen={onOpen} />
    </div>
  );
}

function LinkSection({
  name,
  direction,
  groups,
  work,
  onOpen,
}: {
  name: string;
  direction: "out" | "in";
  groups: LinkGroup[];
  work: Work;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  return (
    <section data-card-links={direction} aria-label={name}>
      <h3 className="mb-1 text-[11px] font-medium tracking-wide text-(color:--c-a0958a)">{name}</h3>
      {groups.length === 0 ? (
        <div className="text-[12px] text-(color:--c-b7aca1)">没有</div>
      ) : (
        groups.map((group) => <LinkGroupView key={group.rel} group={group} work={work} onOpen={onOpen} />)
      )}
    </section>
  );
}

function LinkGroupView({ group, work, onOpen }: { group: LinkGroup; work: Work; onOpen: (card: CardRef) => void }) {
  const [open, setOpen] = useState(false);
  const folded = group.cards.length > LINK_GROUP_FOLD && !open;
  const shown = folded ? group.cards.slice(0, LINK_GROUP_FOLD) : group.cards;
  return (
    <div data-link-group={group.rel} className="mb-1.5">
      <div className="mb-0.5 text-[12px] text-(color:--c-8d8277)">
        {group.rel}
        <span className="ml-1 tabular-nums text-(color:--c-b7aca1)">{group.cards.length}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {shown.map((card) => (
          <LinkChip key={refKey(card)} to={card} work={work} onOpen={onOpen} />
        ))}
        {group.cards.length > LINK_GROUP_FOLD && (
          <button
            type="button"
            data-link-group-toggle=""
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            className="rounded-md px-1.5 py-0.5 text-[12px] text-(color:--c-9a5a00) hover:bg-(color:--c-f5f1eb)"
          >
            {open ? "收起" : `再显示 ${group.cards.length - LINK_GROUP_FOLD} 条`}
          </button>
        )}
      </div>
    </div>
  );
}
