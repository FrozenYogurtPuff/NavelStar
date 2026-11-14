import { clearItemHistoryRequest, useItemHistoryRequest } from "../history/itemHistoryRequest";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { deleteWithUndo } from "../history/deleteUndo";
import { createPortal } from "react-dom";
import {
  chapterLabel,
  conceptText,
  conceptTitle,
  relationLabel,
  timePointsOf,
} from "../model";
import { exportManuscriptText } from "../api/writes";
import { HistoryPanel } from "../history/HistoryPanel";
import { CHARACTER_COUNT_RULE, manuscriptCharacterCount } from "../manuscript";
import {
  MANUSCRIPT_EXPORT_ACTION,
  manuscriptExportMessage,
} from "../manuscriptExport";
import { saveBlob } from "../packages/download";
import { blockedBefore, EXIT_BLOCKED, EXIT_SAVING, leaveGate, RETRY_SAVE_ACTION, settleBeforeLeaving } from "../packages/library";
import { LeaveBlockedNotice, LeaveSavingOverlay } from "../packages/LeaveNotice";
import { PackagePanel } from "../packages/PackagePanel";
import { DataMigrationPanel } from "../packages/DataMigrationPanel";
import { MIGRATION_TITLE } from "../packages/migration";
import { TRANSFER_TITLE } from "../packages/transfer";
import { SettingsModal } from "../settings/SettingsModal";
import { TxtImportPanel } from "../TxtImportPanel";
import { TXT_IMPORT_ACTION } from "../txtImport";
import {
  clearRestoreNotice,
  readRestoreNotice,
  stashRestoreNotice,
  type WorkReplacedNotice,
} from "../history/restoreNotice";
import { LAYER } from "../layers";
import { ghostsAfter, liveCardOf, liveFieldsOf, liveShadowOf } from "../liveShadow";
import type { LivePaint } from "../liveTarget";
import { LiveCell, liveChangedLabel, LiveCharDiff, LiveGhostRow, LiveHit, LiveName, liveMarkClass, liveMarkLabel } from "./liveShadowUi";
import { PreviewManuscript } from "./PreviewManuscript";
import { MaterialCardLayout } from "./CardLayout";
import { OneLineTitle } from "./OneLineTitle";
import { USE_WHEN_HINT } from "../contextList";
import { ProposedCard } from "./ProposedCard";
import { firstLiveMark, useLandOnReveal } from "../landing";
import { useSession } from "../session";
import { OutlineWorkbench } from "../outline/OutlineWorkbench";
import type { Concept, Material, PlanPane, Relation, Surface, Work, WorldPane } from "../types";
import { Glyph, Rule, TinyButton } from "../ui";
import { LockToggle, lockLookOf } from "./LockToggle";
import { ChronologySurface } from "./ChronologyWorkbench";
import { CollabDock, CollabPaneSlot } from "./CollabDock";
import { FloatWindows } from "./FloatWindows";
import { LiveBar } from "./LiveHead";
import { LiveDeckUiProvider } from "./liveDeckUi";
import { ExistenceHost } from "./ExistenceHost";
import { TimeMoveHost } from "./TimeMoveHost";
import { HeldGoneNotices } from "./HeldRemoved";
import {
  DocumentEditorMode,
  FullscreenIcon,
  type DocumentEditorController,
  useDocumentEditorMode,
} from "./DocumentEditorMode";
import { WorkTitleField } from "./Onboarding";
import { PickerHost, usePicker } from "./PickerHost";
import { RelationSection } from "./RelationSection";
import { RelationArrow, UNCATEGORIZED } from "./cardCategoryUi";
import { LiveWholeDiff } from "./CardFieldValues";
import { RelationValueInline } from "./RelationValueInline";
import {
  CardCategoryControl,
  CardList,
  CategoryEditor,
  CategoryList,
  EmptyCategoryPane,
  SETTING_SEGMENTS,
  selectedCategory,
  type SettingSegment,
} from "./WorldSettingRail";
import { TensedEditor } from "./TensedEditor";
import { TimelineSurface } from "./TimelineWorkbench";
import { VolumesSurface, outlineDocumentKey, outlineDocumentOf } from "./VolumesWorkbench";
import {
  ChangePreviewBanner,
  WriteSurface,
  CollabBody,
  LiveDeckHost,
} from "./VariantAWrite";
import { SidebarBanner, UnifiedSidebar } from "./UnifiedSidebar";
import { centerPaneStyle, PANE_RIGHT_WIDTH_VAR, swapCellStyle, swapPlaceStyle, swapRowStyle, swapThroughStyle } from "./paneSwap";
import { usePanesSwapped } from "../appearance";
import { LeftRail, LeftRailHandleHost, RAIL_SCROLL_END } from "./LeftRail";
import { SQUEEZE_CLASS, squeezeProps, useSqueezeGuard } from "./centerSqueeze";
import { SqueezeNotices } from "./SqueezeNotice";
import { DOCUMENT_MIN_WIDTH, PANE_FIT_CLASS, planPaneMinWidth, WORLD_OVERVIEW_MIN_WIDTH } from "./paneFit";

export const variantName = "工作台";

/** 当前这一页拨到了别的时间，以及回去的那条路。 */
/*
 * ~~`type NowDrift` / `useNowDrifts()`：当前这一页此刻正看着的别处，连同那条
 * 「⚠ 当前正在查看「…」时间点的版本 / ⟳ 回到此刻」横幅。~~
 *
 * 2026-09-20 随世界观页那块侧栏抬头一起删掉（作者：「删除这部分」）。它只有一个
 * 调用方（`NowSidebarBlock`），而那一块只挂在世界观页——抬头没了，这条 hook 就再也
 * 走不到，留着就是留一段永远为假、却看着还在管事的判断（同一句话写在上面 2026-09-10
 * 那一次上）。
 *
 * **出口去哪了**：版本条那颗「回到此刻」（`VersionRail.tsx:186`）按的是同一个
 * `setWorldTimeId`，挂在这一页的设定卡与关系卡上。详细的两条证明写在
 * `WorldWorkbench` 撤掉抬头那一处。
 */

/**
 * 还原成功那条回执。**纯显示**——话从哪儿来、什么时候消失，都由 `TopBar` 决定。
 *
 * 它有两个来源：当场还原成功的那一句，以及兜底重载之后从 `sessionStorage` 里读回来
 * 的那一句。**同一句话只能有一个显示点**——state 留在这里的话，兜底那一路要在挂载
 * 时自己读一次、成功那一路又要由外面塞进来，两条路各写各的，早晚各漂各的。
 *
 * 带一颗「打开历史版本」：这句话挂出来的时候历史版本面板不在眼前，回头路却在那个面板
 * 里，别让作者自己想起来去哪儿找。**所以喂给它的只能是面板里真有回头路的那几路**——
 * TXT 导入（那条「导入前」），和还原（还原前的样子）；作品包导入没有，它走下面那条
 * `PackageImportNotice`。还原那一路 2026-09-30 起面板不关、回执就在面板里，只有两种时
 * 候才轮到这条横幅：读不回来整页重载之后（`restoreNotice.ts`），和还原在路上时面板已经
 * 被关掉了（`TopBar` 里 `afterRestore`）。
 */
function RestoreNotice({
  message,
  onOpen,
  onDismiss,
}: {
  message: string | null;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  if (message === null) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-t border-[#e6dcc8] bg-[#f6f0e4] px-6 py-2.5 text-[13px] text-[#6b5a33]"
    >
      <Glyph name="check" className="text-[14px] text-[#8a7433]" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#fffdf9]"
      >
        打开历史版本
      </button>
      <button
        type="button"
        aria-label="收起这条提示"
        onClick={onDismiss}
        className="shrink-0 rounded-lg px-2 py-1 text-[#a1968b] transition hover:bg-white"
      >
        <Glyph name="close" />
      </button>
    </div>
  );
}

/**
 * 「导入作品包」成功那条回执。**纯显示**，和上面那条一样——只是**没有那颗按钮**。
 *
 * 作者 2026-09-08 裁掉的：刚导完就在回执上摆一颗通向历史版本的按钮，容易被读成「点
 * 这儿能反悔」，而那正是同一轮里刚从 `IMPORT_SAFETY_NET` 那句话里拆掉的假话。导入之
 * 后面板里全是新包的历史，旧的那部整个改名挪成了同一层的备份目录，屏幕上没有一颗按
 * 钮通得到它——**留着它等于给一件做不到的事画一个入口**。
 *
 * **「收起」那颗 ✕ 留着。** 作者说的「没有按钮」说的是一个**去处**；一条赶不走的回
 * 执比一条能收起的更烦人。这一句是调度员 2026-09-08 的判断，不是作者的原话。
 *
 * 没有改成给 `RestoreNotice` 加一个开关，理由见下面那一段，一个字都不用改：屏幕上有
 * 没有那颗按钮，得是**看得见**的一件事。这里二选一那句 `if` 就摆在 `TopBar` 的
 * `return` 里，两个名字都在场；换成一个带开关的组件，它就藏进了一个可传可不传的参数。
 */
function PackageImportNotice({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss: () => void;
}) {
  if (message === null) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-t border-[#e6dcc8] bg-[#f6f0e4] px-6 py-2.5 text-[13px] text-[#6b5a33]"
    >
      <Glyph name="check" className="text-[14px] text-[#8a7433]" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        aria-label="收起这条提示"
        onClick={onDismiss}
        className="shrink-0 rounded-lg px-2 py-1 text-[#a1968b] transition hover:bg-white"
      >
        <Glyph name="close" />
      </button>
    </div>
  );
}

/**
 * 「导出整书」那条回执。**纯显示**，和上面那两条一样。
 *
 * 不并进 `RestoreNotice`：那一条身上挂着「打开历史版本」，因为还原之后撤销的入口
 * 在那个面板里。导出整书没有可撤销的东西——它一个字都没改——所以那颗按钮在这里
 * 没有去处。给它加一个 `action?:` 参数把两条合成一条，等于让一个组件说两件事，而
 * 分辨它此刻在说哪一件的办法是去看调用点传没传那个参数。
 *
 * 上面那条 `PackageImportNotice` 是同一句话的第二次落地：它和这一条形状一模一样（一
 * 句话 + 一颗收起），仍然分开写，因为它们说的不是同一件事——收起那颗的 `aria-label`
 * 各自点着自己那件事，合成一条之后就得从参数里现编。
 *
 * 成功和失败共用这一条：作者要读的是那句话本身（存下去的文件叫什么 / 为什么没存
 * 成），两种结果都只有一句话要说，分两个组件只是把同一句话画两遍。
 */
function ManuscriptExportNotice({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss: () => void;
}) {
  if (message === null) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-t border-[#e6dcc8] bg-[#f6f0e4] px-6 py-2.5 text-[13px] text-[#6b5a33]"
    >
      <Glyph name="export" className="text-[14px] text-[#8a7433]" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        aria-label={`收起${MANUSCRIPT_EXPORT_ACTION}的提示`}
        onClick={onDismiss}
        className="shrink-0 rounded-lg px-2 py-1 text-[#a1968b] transition hover:bg-white"
      >
        <Glyph name="close" />
      </button>
    </div>
  );
}

/**
 * 此刻，摆在侧边栏抬头里 —— 现在是它唯一的形态。
 *
 * 世界观页与故事计划页都走这个（时间轴那一格也在内：顶栏横栏撤掉之后，「它继续
 * 用横栏」这条排除没有了依据）。创作页没有自己的查看时间，那一栏抬头说的是当前
 * 故事时间，不是这一块。
 */
/** 侧边栏里那种占满一行的按钮。世界观页的新建与删除用它。 */
function SidebarRowButton({
  label,
  active = false,
  tone = "plain",
  icon,
  onClick,
}: {
  label: string;
  active?: boolean;
  tone?: "plain" | "primary" | "danger";
  icon?: string;
  onClick: () => void;
}) {
  const skin = active
    ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm"
    : tone === "primary"
      ? "bg-[#172c2a] text-[#f6e7b0]"
      : tone === "danger"
        ? "bg-white text-[#a66060] ring-1 ring-[#e6cccc] hover:ring-[#d7a8a8]"
        : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5] hover:ring-[#c8b9a8]";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition ${skin}`}
    >
      {icon !== undefined && <Glyph name={icon} className="text-[15px]" />}
      {label}
    </button>
  );
}

/**
 * 故事计划下面的四格版图。
 *
 * **名字是作者给的，id 一个字没动**（作者 2026-09-07：「故事线（原节点树改名）、
 * 大纲（原卷与章）、时间轴、时序图」）。id 牵着会话状态、跳转（`search.ts` 的
 * `openOutlineAt` 那一路）和一堆测试，改名只该改屏幕上那几个字。
 *
 * 顺序也是作者给的：时间轴排在时序图前面，和原来那一排不一样。
 *
 * 不带图标：原来在侧栏那一排竖着的行里，只有「时间轴」挂了一个钟——四格并排成一
 * 行之后，一个有三个没有反而看着像它是另一类东西。
 */
const PLAN_PANES: { id: PlanPane; label: string }[] = [
  { id: "tree", label: "故事线" },
  { id: "volumes", label: "大纲" },
  { id: "timeline", label: "时间轴" },
  { id: "chronology", label: "时序图" },
];

/** 世界观下面的两格。同上：只改 label，`setting` / `material` 原样。 */
const WORLD_PANES: { id: WorldPane; label: string }[] = [
  { id: "setting", label: "设定卡" },
  { id: "material", label: "参考资料" },
];

/**
 * 顶栏那一排下面的二级项：当前这一页的版图。
 *
 * **只出现当前这一页的那一组。** 三页的二级项同框，作者按下去会跳页，而这一排
 * 说的是「这一页里看哪一格」——两件事挤在一行，屏幕上就没有一个地方还说得清
 * 「我现在在哪儿」。创作页没有版图，这一行整条不出现。
 *
 * **不带条数。** 原来那两颗设定/资料按钮上挂着数：设定那个是全书的，资料那个
 * 是**跟着左边搜索框变的命中条数**。两个数并排摆到顶栏上，后者会被读成「全书
 * 有这么多份资料」——一个在作者删掉搜索词之后就会变的数。宁可不带。
 */
function surfacePanes(
  session: ReturnType<typeof useSession>,
): { key: string; label: string; active: boolean; go: () => void }[] {
  if (session.surface === "plan")
    return PLAN_PANES.map((pane) => ({
      key: pane.id,
      label: pane.label,
      active: session.planPane === pane.id,
      go: () => session.setPlanPane(pane.id),
    }));
  if (session.surface === "world")
    return WORLD_PANES.map((pane) => ({
      key: pane.id,
      label: pane.label,
      active: session.worldPane === pane.id,
      go: () => session.setWorldPane(pane.id),
    }));
  return [];
}

function TopBar() {
  const session = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const panes = surfacePanes(session);
  /**
   * 历史版本面板开着没有。**这一格在 session 上，不在这里**：作品菜单里那一项之外，
   * 正文上头那条按钮条也有一颗「查看历史版本」，两处隔着整棵组件树。各存各的话，
   * 屏幕上会有两个长得一样的面板，而「还原之后面板还开没开着」那一问（`afterRestore`）
   * 只问得到自己那一个。理由与形状写在 `session.tsx` 的 `versionsOpen` 头上。
   */
  const versionsOpen = session.versionsOpen;
  const setVersionsOpen = session.setVersionsOpen;
  /**
   * 同一个值，给异步回来的那一刻读：面板交出还原回执时（`afterRestore`），闭包里的 `versionsOpen` 还是按下「还原」那一刻
   * 的真（面板是开着才按得到的），而还原在路上时作者可能已经把面板关了。
   */
  const versionsOpenNow = useRef(versionsOpen);
  useEffect(() => {
    versionsOpenNow.current = versionsOpen;
  }, [versionsOpen]);
  /** 「这张卡的历史」那一类请求（单 31 第二步 ③，`itemHistoryRequest.ts`）：来了就打开面板、右边直接摆那一样的历史。 */
  const itemRequest = useItemHistoryRequest();
  useEffect(() => {
    if (itemRequest !== null) setVersionsOpen(true);
  }, [itemRequest, setVersionsOpen]);
  /**
   * 「历史版本」面板的「本章」筛选、「只拿回这一章」默认的那一章：作者在正文页上那一章（`session.chapterId`，换页不丢）。
   * 书里一章都没有（或者那一章刚被删了）就没有「本章」。名字照 `model.ts` 的 `chapterLabel`（「第3章 青绫纸」）。
   */
  const historyChapter =
    session.chapterId !== null &&
    session.planWork.chapters.some((item) => item.id === session.chapterId)
      ? { id: session.chapterId, label: chapterLabel(session.planWork, session.chapterId) }
      : null;
  /** 某一章此刻屏幕上的样子，草稿优先（同 `useChapter()` 的 `text`）；这一章不在书里了是 `null`。 */
  const historyChapterText = (id: string): string | null => {
    const found = session.planWork.chapters.find((item) => item.id === id);
    return found === undefined ? null : (session.drafts[id] ?? found.text);
  };
  const [transferOpen, setTransferOpen] = useState(false);
  const [txtOpen, setTxtOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);

  /**
   * 「退出作品」（作者 2026-09-12：「若未保存完成的作品退出时会loading等待保存完成后退出到主界面」）。
   *
   * 三拍，和「作品包」对话框切换前那次排空同一个办法（`PackagePanel` 的 `draining`）：
   *
   * 1. 按下去：`flushAllWrites()` 把合并器里等着的推出去，同一次点击里 `setExiting(true)`；
   * 2. 下一次渲染起问 ~~`exitGate(saveStatus)`~~ `leaveGate`：`wait` 就盖一层「正在保存…」等档位变；
   * 3. 落回来：`go` 回主页（`session.exitWork`）；`stop`（保存失败、那一笔还等着重发）**停下，留在这本
   *    书里**，另挂一句为什么没退，句子里自带一颗「重试保存」（同一个 `session.retryWrite`）——**绝不
   *    带着没存上的东西退出**。
   *
   * 「保存完成」为什么能拿 `saveStatus` 当信号、为什么不必「先见到 `saving`」，写在 `leaveGate` 头上。
   *
   * ~~作品包对话框里的切换**没改**：那边还是「保存没完成不让切」（作者 2026-09-08）。现在一处是
   * 「等」、一处是「拦」，要不要统一由调度端去问作者。~~ 作者 2026-09-12 选「都改成『等存完再走』」：
   * 切换现在也问这同一个 `leaveGate`（`PackagePanel` 的排空那一拍）。
   */
  const [exiting, setExiting] = useState(false);
  const [exitBlocked, setExitBlocked] = useState(false);
  const exitWork = session.exitWork;
  /** 这一次退出已经等过一次 `saving` 没有（见 `leaveGate`：途中失败的一律停）。每次按下清零。 */
  const exitWaitedRef = useRef(false);
  const retryable = session.retryWrite !== null;
  useEffect(() => {
    if (!exiting) return;
    const gate = leaveGate({
      saveStatus: session.saveStatus,
      retryable,
      waited: exitWaitedRef.current,
    });
    if (gate === "wait") {
      exitWaitedRef.current = true;
      return;
    }
    setExiting(false);
    if (gate === "stop") {
      setExitBlocked(true);
      return;
    }
    exitWork?.();
  }, [exiting, session.saveStatus, retryable, exitWork]);
  const beginExit = () => {
    setMenuOpen(false);
    setExitBlocked(false);
    exitWaitedRef.current = false;
    session.flushAllWrites();
    setExiting(true);
  };

  /**
   * 还原回执那句话。**初值仍然从 `sessionStorage` 里读**——那是兜底重载（见下面
   * `afterWorkReplaced` 读不回来那一支）之后作者看到它的唯一来源。
   *
   * **读是纯的、清在 effect 里**：应用跑在 `StrictMode` 下，初始挂载时组件函数与
   * effect 都会跑两次，拆开之后跑几次都是同一个结果（见 `restoreNotice.ts`）。
   * 这条理由没有因为主路不再重载而失效——兜底路还在，它就还在。
   */
  const [workNotice, setWorkNotice] = useState<WorkReplacedNotice | null>(() =>
    readRestoreNotice(),
  );
  useEffect(() => {
    clearRestoreNotice();
  }, []);

  /**
   * 那句话交给哪一条横幅。**二选一**——同一句话只能有一个显示点，两条各说各的的话，
   * 作者会同时看到两条一模一样的横幅，其中一条多一颗按钮。
   */
  const noticeWithUndo =
    workNotice !== null && workNotice.undoInHistory ? workNotice.message : null;
  const noticeWithoutUndo =
    workNotice !== null && !workNotice.undoInHistory ? workNotice.message : null;

  /**
   * 「导出整书」的回执。不进 `sessionStorage`——那一路是给「页面会重载一次」准备的，
   * 导出不重载任何东西。
   */
  const [manuscriptNotice, setManuscriptNotice] = useState<string | null>(null);

  /**
   * 整书导出。**直接调 `writes.ts`，不经过 `session.*`**——和
   * `PackagePanel` 里的 `exportPackage()` 是同一条路，理由也是同一条：「组件不许直
   * 接调 `writes.ts`」管的是**改作品的那些函数**（唯一调用者必须是 `session` 上的
   * 变更函数，否则写入链就不再是唯一那一条了）。这条路只读，取回来的字节直接交给
   * 浏览器，一个字节都不进应用状态，也没有 revision 要对。
   *
   * **没有 busy 闸。** 按下去菜单就收了，作者要再按一次得重新点开菜单——那时候他要
   * 的就是再导一份。加一道闸的结果是第二次点击悄悄没反应，而按钮那时已经不在屏幕上
   * 了，没有地方能把「正在导」这件事说给他听。
   */
  const runManuscriptExport = async () => {
    // 有改动没保存成功就不导出（EXP-BATCH4 B8，同切换书那一道、那一句）：~~照样导出、报成功~~——导出的文字里少了那一笔。
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setManuscriptNotice(blockedBefore("导出"));
      return;
    }
    const result = await exportManuscriptText();
    // 取回来了才交给浏览器；失败那一路什么都不存，只说话。同 `PackagePanel`。
    if (result.ok) saveBlob(result.value.blob, result.value.filename);
    setManuscriptNotice(manuscriptExportMessage(result));
  };

  /**
   * 磁盘上那部作品被**整个换掉**之后，应用必须换掉手里那份状态。**只有这一份。**
   *
   * 两个调用点：历史版本的「还原」，和作品包的「导入」。下面整段是还原那一路写出来
   * 的（它先落地），但没有一句的理由依赖「还原」这个动作本身——它们说的都是「磁盘上
   * 那份已经是另一份了，屏幕和写入链手里还攥着旧的」，导入之后一字不差地成立。所以
   * 是一个函数两个调用点：按同一个道理走的两条路各写一份，早晚补了这处漏了那处。
   *
   * 唯一的差别是**换好之后回执落在哪儿**（导入 / 切包关掉自己那个面板、挂顶栏横幅；还原
   * 2026-09-30 起面板不关，回执就在面板里），所以那一句由调用点传进来。
   *
   * **判据不是 `revision`**——它还原后会倒退、之后还会重号，拿数字比大小会判反。
   * 真正的判据是「`restore` 成功返回了」，收到之后要重新 `GET /work`，并把
   * `writeQueue` 的**已确认状态整体换掉**（design 5.4 第 5 步 / 交接第 2 条）。
   * 少了后半句，链手里还攥着还原前的已确认状态，下一次写入失败回滚就会把还原前的
   * 内容原样写回屏幕——而作者刚按下的那一下叫「还原」。
   *
   * ## 为什么曾经是整页重载，现在为什么不必
   *
   * 这里原先是 `window.location.reload()`。当时那是**唯一**做得对的接法：
   * `writeQueue` 只有槽级的 `slot.commit()`，没有队列级的「作废在途 + 整体换掉」，
   * `Session` 上也没有 `reloadWork()`——而进程重来一次，那条链连同已确认状态、
   * `epoch`、合并器里待发的那些、`keepFailed`、错误横条会全部一起没了，新链从新读到
   * 的 `work` 起步，正是这条不变量要的效果。代价是整棵树、以及作者当下所有没进包的
   * 界面状态（开着的面板、滚动位置、正在编的草稿）跟着一起没。
   *
   * 那两样东西现在有了（`queue.resetConfirmed()` 与 `session.reloadWork()`，
   * `wire-the-writes` 波 4 落的），所以换成精确的那一条：只把包和已确认状态换掉，
   * 页面留在原地。作者 2026-09-04 裁的就是这个。
   *
   * ## 成功之后要做的两件事，缺一不可
   *
   * 1. **把回执直接显示出来**——就是下面那两条横幅之一。**哪一条，看这次动作在历史
   *    版本面板里有没有回头路**：还原（还原前的样子）和 TXT 导入（那条「导入前」）有，
   *    走 `RestoreNotice`，带那颗「打开历史版本」；作品包导入没有，走
   *    `PackageImportNotice`，只有那句话。旧包连同它那条「导入前」整个改名挪成了同一层
   *    的备份目录，导入之后面板里全是新包的——**刚导完摆一颗通向历史版本的按钮，会被
   *    读成「点这儿能反悔」**，而那正是同一轮里刚从 `IMPORT_SAFETY_NET` 拆掉的那句假话
   *    （作者 2026-09-08 裁）。旧的那部靠那句话去文件夹里按名字找回来。
   *
   *    分路的判据写成「面板里有没有回头路」，不是「刚才是哪个动作」：按动作分的话，
   *    第四条路进来还得回这里加一格；按去处分，新的调用点自己就答得出来。
   * 2. **把面板关掉**（导入是作品包面板，两边都在显示同一句话）。同一句话同时挂在两个
   *    地方，早晚各漂各的；「关面板 + 显示横幅」本来就是原设计的那一对。
   *
   *    **还原那一路 2026-09-30 起反过来：面板不关，也不挂横幅**（作者 09-30：历史版本
   *    面板重做，H2a）。还原之后列表当场刷新、「当前」下面多出那一份「还原前」，回执点名
   *    它——回头路就在作者眼前那张列表里，不用再一颗「打开历史版本」把他领回去。同一句
   *    话一个显示点，这一条原样成立，只是那个点从横幅换成了面板。**唯一的例外**是还原还在
   *    路上时作者已经把面板关了：那句话没处说了，横幅照旧补上（`afterRestore`）。
   *
   * ## 读不回来（`reloadWork()` 回 `false`）：原样走回整页重载
   *
   * `reloadWork` 读不回来就**什么都不动**：包没换、`resetConfirmed()` 没跑。可是磁盘
   * 上已经还原完了，屏幕和链手里都还停在**还原前那个世界**，下一次写入失败回滚会把
   * 旧世界写回新包。此刻进程重来一次是唯一确定正确的路，而回执要自己穿过那次重载
   * （`stashRestoreNotice` → 挂载时读回来），因为重载会把面板连同它刚显示的那句话
   * 一起带走。这条兜底路和它那套 `sessionStorage` 一个字都不能删。
   *
   * **穿过去的是整条 `WorkReplacedNotice`，不只是那句话。** 上面第 1 条分路靠的是调用
   * 点自己知道走的是哪一路；重载之后调用点早没了，只剩存下来的那点东西。少带一个字段，
   * 导入的回执在这条路上会重新长出那颗按钮——而屏幕上作者看到的，正是这条路的产物。
   *
   * ## 一个已知代价，**记在这里，不在这一单里改**
   *
   * 从 `restore` POST 成功返回、到 `resetConfirmed()` 跑完之间隔着一个
   * `await fetchWork()` 的真实窗口：这段时间里链手里仍是**还原前**的已确认状态，
   * 期间落地的写入失败回滚，回滚到的是旧世界。这个顺序（读回来 → 换包 →
   * `resetConfirmed` → 各槽 commit）是 `session.reloadWork()` 自带的，不是这里引入
   * 的；整页重载那条路同样有这个窗口，只是短一些、而且那一路整棵树都要死掉。要不要
   * 把「作废在途」提到 `fetchWork()` 之前，得改 `reloadWork` 的形状，另议。
   */
  const afterWorkReplaced = (
    notice: WorkReplacedNotice,
    settle: () => void,
  ) => {
    void session.reloadWork().then((reloaded) => {
      if (!reloaded) {
        stashRestoreNotice(notice);
        window.location.reload();
        return;
      }
      settle();
    });
  };

  const afterRestore = (_restored: unknown, message: string) => {
    // 撤销这次还原的那个存档点就在历史版本面板里——面板不关，回执也在它里面（上面第 2 条）。
    // 面板在还原路上被关掉了，那句话没处说，才把它挂到横幅上，带那颗「打开历史版本」。
    // **按交出回执这一刻判**，不按 `reloadWork()` 落地那一刻：面板是在这一刻之前把话画上的，作者看完之后
    // 顺手关掉面板，不该再冒出一条一模一样的横幅。
    const shownInPanel = versionsOpenNow.current;
    const notice = { message, undoInHistory: true };
    afterWorkReplaced(notice, () => {
      if (!shownInPanel) setWorkNotice(notice);
    });
  };

  /**
   * 「历史版本」面板里「只拿回这一章」成功之后（原「本章历史」那一颗，H2b 并进来了）。面板发的是一次
   * `PUT /chapters/{id}/text`：服务端的正文已经是那一份了，而屏幕上这一份、草稿、写入队列手里的已确认值都还停在换之前——
   * 不换，作者下一个字会连着旧的那一份一起写回去，刚拿回来的东西当场没。所以和整本还原走**同一条** `afterWorkReplaced`
   * （读回新包 → 换掉已确认值 → 各槽 commit；读不回来就整页重载，回执穿过重载），落点也同一种：面板不关，回执就在面板里；
   * 交出回执那一刻面板已经被关了，才挂横幅。
   *
   * ~~从前（抽屉那时）读不回来的兜底**不**存回执~~：理由是那条回执带着一颗「打开历史版本」，而撤销这一次的存档点在「本章
   * 历史」里、不在作品级面板里。抽屉拆了之后「本章」就在作品级面板里，那颗按钮指的地方是对的，兜底照整本还原那一套存。
   */
  const afterChapterTakenBack = (message: string) => afterRestore(null, message);

  const afterImport = (message: string) => {
    // 旧的那部不在面板里，它在文件夹里、名字后面多一截「_backup」。
    const notice = { message, undoInHistory: false };
    afterWorkReplaced(notice, () => {
      setTransferOpen(false);
      setWorkNotice(notice);
    });
  };

  /**
   * 切了作品包之后。**第四个调用方**，走的是同一个 `afterWorkReplaced`。
   *
   * `undoInHistory` 给 `false`，理由和导入那条**不一样**：导入是「撤销的那条路不在
   * 应用里」，切换是**根本没有东西可撤销**。切包一个字节都没改，两部作品都原样躺
   * 着；摆一句「可以在历史版本里撤回去」会让作者去找一条不存在的路，而且会让他以为
   * 刚才那一下改动过什么。
   *
   * 另一层：这一刻的历史版本列表已经是**新那一部**的了。就算真去按，按下的也是另
   * 一部作品的还原点。
   */
  const afterSwitch = (message: string) => {
    const notice = { message, undoInHistory: false };
    afterWorkReplaced(notice, () => {
      setTransferOpen(false);
      setWorkNotice(notice);
    });
  };

  /**
   * TXT 导完之后要跳到**新进来的第一章**，而「哪一章是新的」这件事只有把导入前后两
   * 份章列表摆在一起才答得出来。
   *
   * ## 为什么要存一份旧的，而不是等回调里读新的
   *
   * `session.reloadWork()` 回的是 `Promise<boolean>`，**不带新的 work 回来**；而
   * `afterWorkReplaced` 那个 `.then` 里的 `session` 是这一次渲染闭包里的旧的一份，
   * 读它拿到的还是导入前的章。所以只能反过来：导入成功的**那一刻**（此时还没
   * `reloadWork`，屏幕上就是导入前那份）把章的 id 抄一份下来，等新的 work 到了，在
   * effect 里拿新列表去比。
   *
   * 用 id 的集合去比，不是「取第 N 章之后的那些」：后端是追加，但「追加」是它那边的
   * 实现，前端拿下标去认新章等于把那件事复述一遍，哪天顺序变了这里会静悄悄跳错章。
   *
   * ## 什么时候放弃
   *
   * `work` 的对象身份换过了（也就是 `reloadWork` 落了地）却一条新章都没找到，就把这
   * 份待办清掉、不跳。留着它的话，作者过一阵自己新建一章会莫名其妙被弹到那一章去——
   * 原地不动是这里唯一安全的失败方式。
   */
  const [chaptersBeforeTxt, setChaptersBeforeTxt] = useState<
    { ids: string[]; work: Work } | null
  >(null);

  const afterTxtImport = (message: string) => {
    setChaptersBeforeTxt({
      ids: session.planWork.chapters.map((chapter) => chapter.id),
      work: session.planWork,
    });
    // TXT 是追加，「导入前」那条自动存档点就在面板里（见 `TXT_IMPORT_SAFETY_NET`）。
    const notice = { message, undoInHistory: true };
    afterWorkReplaced(notice, () => {
      setTxtOpen(false);
      setWorkNotice(notice);
    });
  };

  useEffect(() => {
    if (chaptersBeforeTxt === null) return;
    // 还是导入前那一份，`reloadWork` 没落地：接着等。
    if (chaptersBeforeTxt.work === session.planWork) return;
    setChaptersBeforeTxt(null);
    const fresh = session.planWork.chapters.find(
      (chapter) => !chaptersBeforeTxt.ids.includes(chapter.id),
    );
    if (fresh === undefined) return;
    session.openWritingAt({ chapterId: fresh.id, beatId: null });
  }, [chaptersBeforeTxt, session]);

  const nav: { id: Surface; label: string; icon: string }[] = [
    { id: "write", label: "创作", icon: "write" },
    { id: "plan", label: "故事计划", icon: "plan" },
    { id: "world", label: "世界观", icon: "world" },
  ];
  return (
    <header className="shrink-0 border-b border-[#d8cfc4] bg-[#fbfaf7]">
      {/*
        三列网格，不是 `justify-between`。
        `justify-between` 把三个孩子摊到两端加中间，中间那一块落在**正中**的前提是
        左右两块等宽——这里左边是书名 + 包名，右边只有一颗存盘点加一颗菜单，左边宽得多，
        于是页签那一栏一直偏右。作者 2026-09-09 实测：「怎么感觉不居中了」。
        两侧各占一个 `1fr`、中间按内容宽，页签那一栏就钉在容器正中，和两侧多宽无关。

        用 `1fr` 不用 `minmax(0,1fr)`：`1fr` 的下限是内容宽，作品名长到撑破时它把页签
        挤开，不会把书名截断。**截书名比页签偏一点贵**——书名是作者自己起的字。
      */}
      <div className="grid h-[68px] grid-cols-[1fr_auto_1fr] items-center px-6">
        <div className="flex items-center gap-3">
          {/*
            ~~左边那一格是个装饰：深底方块里一个 ▥（`book`）。~~ 作者 2026-09-14：「TopBar 左侧那个
            图标删掉，换成一个退出按钮（← 一类的图标），点了回到书架。」

            走的是~~作品菜单里「退出作品」~~那一条 `beginExit`：先把合并器推出去，等保存落了地才走，
            保存失败就停在这本书里（理由写在 `beginExit` 上面）。另写一条直接 `exitWork()` 的路，就是
            带着没存上的字退出。~~菜单里那一项没撤——作者只说换掉这个图标。~~ 作者 2026-09-14 又把菜单
            里那一项删了：「「回到书架」按钮就是它的唯一入口」。

            ~~白底带框的方块~~ 作者同一天：「去掉边框，和头栏融为一体（悬停可以有轻微反馈，但静止时不要
            框）」——静止时没有框、没有底、没有阴影，悬停铺一层页签那一条的浅底。

            可访问名是「回到书架」。~~不是 `EXIT_ACTION`：两处同名……~~ 菜单那一项撤了之后不再撞名；名字
            留着，它说的是按下去去哪儿。`exitWork` 是 `null`（外面没挂书架，比如单独挂 `VariantA` 的测试）
            时没有地方可回，这一格不画。
          */}
          {exitWork !== null && (
            <button
              type="button"
              aria-label="回到书架"
              title="退出作品，回到书架"
              onClick={beginExit}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[18px] text-[#5c554e] transition hover:bg-[#f0ece6] hover:text-[#172c2a]"
            >
              <Glyph name="back" />
            </button>
          )}
          {/* 书名点一下就能改（AC2）。**常驻**——岔路 C-甲 点名要避开的洞
              就是「起名只在向导里，非空包改不了名」。空包的结构树里摆的是同
              一个控件，不是它的复制品。

              ~~书名底下那一行包名（`xxx.navelstar`）~~ 作者 2026-09-14 点名删掉，书名同时放大、
              垂直居中。从前那一行不能删的理由是「它撑着左块的下半截」——现在左块只剩一行，外层
              `items-center` 把它摆在 68px 的正中，那条理由跟着没了。 */}
          <WorkTitleField className="font-serif text-[22px] font-semibold leading-tight tracking-tight text-[#273331]" inputClassName="w-[260px] border-b border-[#c9bcae] font-serif text-[22px] font-semibold leading-tight tracking-tight text-[#273331]" />
        </div>
        <nav className="flex items-center gap-1 rounded-xl bg-[#f0ece6] p-1">
          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => session.setSurface(item.id)}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-[14px] font-medium transition ${
                session.surface === item.id
                  ? "bg-white text-[#172c2a] shadow-sm"
                  : "text-[#887e74] hover:text-[#384540]"
              }`}
            >
              <Glyph name={item.icon} className="text-[16px]" />
              {item.label}
            </button>
          ))}
        </nav>
        {/* 第三列，靠右收边：网格项默认拉伸满格，不收的话存盘点会飘到右列的左端。 */}
        <div className="flex items-center gap-3 justify-self-end text-[13px] text-[#8d8277]">
          <SaveDot />
          <div className="relative">
            <TinyButton aria-label="作品菜单" aria-expanded={menuOpen} className="border border-[#d8cfc4] bg-white text-[#5c554e]" onClick={() => setMenuOpen(!menuOpen)}>
              <Glyph name="more" />
            </TinyButton>
            {menuOpen && (
              <div className={`absolute right-0 top-9 ${LAYER.popup} w-52 rounded-xl border border-[#d8cfc4] bg-white p-1.5 text-[#4d4742] shadow-xl`}>
                {/* 作品级的唯一入口（design 6.1）。**不出现在世界观页面内**——
                    那里是设定卡与关系卡的版本轴，两者不同框。 */}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    // ~~画着影子的时候不开（L8）……闸放在开框之前——框都不该出来。~~ 理由没变：这几颗换掉的是**整部作品**，
                    // 而 live 手上那一条提议指着的是这一份里的某个 id，换完之后它指向何处说不准，屏幕上还画着它的红绿。变的是闸
                    // 的位置（作者 10-14：「为什么现在点数据迁移毫无反应」——框不开、一个字不说，连导出、翻历史这些只读的也一起
                    // 挡了）。CONTROL 定：**框照开，只读的照常用，只有换掉 / 追加作品的那一步按不下去，旁边写明为什么**——闸搬
                    // 进四个框里各自那一步（`liveLocked`，按下那一刻再问一次），这里不拦。
                    setVersionsOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"
                >
                  <Glyph name="file" />历史版本…
                </button>
                {/* 摆在「历史版本…」**紧挨着**，同一组里：两颗按钮换掉的都是整部作品，
                    而这一颗的撤销路正是上一颗那个面板。菜单本身就是那道距离——覆盖整部
                    作品这种事不该在任何一个作者每天要点几十次的地方伸手就够得着，它躲在
                    一个菜单、一个对话框、一次选文件、一次确认后面。 */}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    // ~~`if (session.liveLocked) return;`~~ 框照开，闸在框里导入 / 切换 / 新建那几步（见「历史版本…」那一颗）。
                    setTransferOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"
                >
                  <Glyph name="export" />{TRANSFER_TITLE}…
                </button>
                <Rule className="my-1" />
                {/* 和上面那颗「作品包」隔着一条分隔线：作品包是**覆盖**，这一颗是
                    **追加**。同一个菜单里两件相反的事，摆在一组里迟早有人按错。
                    措辞、判断、失败怎么说都在 `txtImport.ts`。 */}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    // ~~`if (session.liveLocked) return;`~~ 框照开，闸在框里最后那一颗「导入」（见「历史版本…」那一颗）。
                    setTxtOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"
                >
                  <Glyph name="import" />{TXT_IMPORT_ACTION}
                </button>
                {/* 整书是**交出去给人读的那一份** `.txt`：只有作品名、卷名、章名
                    和正文。它和上面那颗「作品包」不是一件事，所以两颗都在——把
                    `.zip` 当成「导出整书」，作者会把一个别人打不开的文件发出去；把
                    `.txt` 当成备份，卡、计划、历史就全丢了。措辞见
                    `manuscriptExport.ts` 开头那段。 */}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void runManuscriptExport();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"
                >
                  <Glyph name="export" />{MANUSCRIPT_EXPORT_ACTION}
                </button>
                <Rule className="my-1" />
                {/* **开框时不收菜单。** 收了这一项就跟着卸载，关框时焦点没有能还回去的
                    地方（`SettingsModal` 那道 `isConnected` 会拦下来，焦点掉回 `<body>`，
                    只有键盘的作者得从整页第一个控件重新数）。菜单 `LAYER.popup`、遮罩 `LAYER.modal`，框开着
                    的时候它本来就在遮罩底下；关掉之后作者回到的正是他点下去的那一行。
                    `focus()` 一句是补浏览器的差：Safari 点按钮不给它焦点。 */}
                <button type="button" onClick={(event) => { event.currentTarget.focus(); setSettingsOpen(true); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"><Glyph name="settings" />项目设置</button>
                <Rule className="my-1" />
                {/* 「数据迁移」（作者 10-11）管的是**整个程序**：所有的书、设置、技能，不是这一本——所以不和「作品包」那一组摆在一起
                    （那一组换的是这一部），自成一组摆在最后，离每天要点的那几项最远。导入会关掉这一部、换掉整个 data，同那几颗开框项：
                    ~~画着影子的时候不开（L8）~~ 画着影子的时候框照开、导出照常，只有「导入」按不下去（作者 10-14 点了它「毫无反应」，
                    见「历史版本…」那一颗）。选书页右上角还有一颗，开同一个框（新版本第一次打开是选书页，没有这个菜单）。 */}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setMigrationOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"
                >
                  <Glyph name="arrow" />{MIGRATION_TITLE}…
                </button>
                {/* ~~最后一项、隔一条线：「退出作品」~~ 作者 2026-09-14 删了：「「回到书架」按钮就是它的
                    唯一入口」——见顶栏左边那一颗，同一个 `beginExit`。 */}
              </div>
            )}
          </div>
        </div>
      </div>
      {/*
        二级项：当前这一页的版图。作者 2026-09-07 要求把侧栏那两处切换搬上顶栏
        （计划页的「视图」那一段、世界观页左列顶上那两颗）。

        **摆成常驻的一行，不是点开才有的下拉。** 作者说的是「点击故事计划时，能
        有下方选项」，呈现由这边定：这四格是作者一天里要来回切几十次的东西，藏进
        下拉等于给每一次切换加一次点击，而收起来那颗还得替他记着现在在哪一格。摊
        在顶栏底下这一行，「有哪几格」和「现在在哪一格」同时是看得见的。

        高度正好是撤掉的那条「此刻」横栏让出来的 `h-9`：整条顶栏的净高没有比原来
        更高。~~创作页没有版图，这一行整条不出现，那一页反而比原来矮了一条。~~（10-15 起三页常驻，见下面。）
      */}
      {/*
        副标题那一行，切成两截：右边那一截是 live 的胶囊条（`LiveBar`），**和右边那一格一样宽**（`--pane-right-width`，`CollabDock` 根上写的、
        按窗口夹过的那个数，换没换位置都是它），拖栏宽、换位置跟着走；左边那一截放版图那几格，在那一截里居中（放不下时靠左起排、不压到胶囊条
        上：`safe center`），两截永远不相交。作者 10-14：「进入 live mode 后，live mode 胶囊显示位置改变：从上半栏中的顶栏（见图片绿框位置）
        移动到此处（见图片红框位置）」；10-15：「现在胶囊条（也就是header下方那整个副标题条，按照当前右侧边栏的宽度对应切割的部分）变更相应
        颜色」。

        **三页常驻**（作者 10-15，CONTROL 问创作页怎么办，作者选「创作页也常驻这一行」）：~~创作页没有版图，这一行整条不出现~~，现在创作页
        也有这一行，左边那一截空着。~~`flex justify-center`、`panes.length > 0` 才画~~。高度照旧是撤掉的那条「此刻」横栏让出来的 `h-9`。
      */}
      <div
        data-subtitle-row=""
        className="grid h-9 shrink-0 border-t border-[#ece5db]"
        style={{ gridTemplateColumns: `minmax(0, 1fr) var(${PANE_RIGHT_WIDTH_VAR}, 316px)` }}
      >
        {/*
          左边那一截窄了（换过位置时右边那一格占半个窗口，程序允许的最窄 600 下只剩 232）：版图那几格收紧内边距（`@max-[320px]:`，量的是这一截，
          不是窗口）；真窄到收紧也放不下（换过位置又把右边那一格拖宽），这一截自己横着滚，几格照样够得着，不压到胶囊条上。
        */}
        <div className="@container flex h-full min-w-0 items-center overflow-x-auto [scrollbar-width:none]">
          <div className="flex h-full w-full min-w-max items-center px-6 @max-[320px]:px-2 [justify-content:safe_center]">
          {panes.length > 0 && (
            <nav aria-label="版图" className="flex h-full shrink-0 items-center gap-1 @max-[320px]:gap-0">
              {panes.map((pane) => (
                <button
                  key={pane.key}
                  type="button"
                  aria-current={pane.active ? "page" : undefined}
                  onClick={pane.go}
                  className={`flex h-full items-center gap-1.5 border-b-2 px-3 text-[13px] transition @max-[320px]:px-1.5 ${
                    pane.active
                      ? "border-[#c59a62] font-medium text-[#172c2a]"
                      : "border-transparent text-[#8d8277] hover:text-[#4a4139]"
                  }`}
                >
                  {pane.label}
                </button>
              ))}
            </nav>
          )}
          </div>
        </div>
        <LiveBar />
      </div>
      <RestoreNotice
        message={noticeWithUndo}
        onOpen={() => {
          // ~~`if (session.liveLocked) return;`~~ 同作品菜单「历史版本…」：框照开，还原那几步在框里按不下去。
          setVersionsOpen(true);
        }}
        onDismiss={() => setWorkNotice(null)}
      />
      <PackageImportNotice
        message={noticeWithoutUndo}
        onDismiss={() => setWorkNotice(null)}
      />
      <ManuscriptExportNotice
        message={manuscriptNotice}
        onDismiss={() => setManuscriptNotice(null)}
      />
      {/* 只在保存状态还是 `error` 时画：按「重试保存」存好了，这一句自己消失；不自动接着退出。 */}
      {exitBlocked && session.saveStatus === "error" && (
        <LeaveBlockedNotice
          className="mx-6 mt-2"
          message={EXIT_BLOCKED}
          retryWrite={session.retryWrite}
          onDismiss={() => setExitBlocked(false)}
        />
      )}
      {/* 退出时还有改动在保存：盖满屏幕、挡住手，等链见底。只在真的要等时才画——链本来就是空的
          那一下直接回主页，不闪这一层。 */}
      {exiting && session.saveStatus === "saving" && <LeaveSavingOverlay message={EXIT_SAVING} />}
      {versionsOpen &&
        createPortal(
          <HistoryPanel
            onClose={() => {
              setVersionsOpen(false);
              clearItemHistoryRequest();
            }}
            initialItem={itemRequest}
            onRestored={afterRestore}
            chapter={historyChapter}
            chapterText={historyChapterText}
            onChapterRestored={afterChapterTakenBack}
            liveLocked={session.liveLocked}
          />,
          document.body,
        )}
      {transferOpen &&
        createPortal(
          <PackagePanel
            workTitle={session.planWork.title}
            currentPackage={session.planWork.packageName}
            saveStatus={session.saveStatus}
            flushAllWrites={session.flushAllWrites}
            settleWrites={session.settleWrites}
            workGeneration={session.workGeneration}
            retryWrite={session.retryWrite}
            onClose={() => setTransferOpen(false)}
            onImported={afterImport}
            onSwitched={afterSwitch}
            liveLocked={session.liveLocked}
          />,
          document.body,
        )}
      {migrationOpen &&
        createPortal(
          <DataMigrationPanel
            onClose={() => setMigrationOpen(false)}
            settleWrites={session.settleWrites}
            onDataReplaced={(message) => {
              // 后端已经关掉了这一部、data 整个换过：回选书页（书单是新的），选书页把这个框接着开着说这一句。
              // 没挂书架（单独挂 `VariantA` 的测试）就留在框里说。
              session.exitWork?.(message);
            }}
            liveLocked={session.liveLocked}
          />,
          document.body,
        )}
      {txtOpen &&
        createPortal(
          <TxtImportPanel
            existingChapters={session.planWork.chapters.length}
            existingVolumes={session.planWork.volumes.length}
            onClose={() => setTxtOpen(false)}
            onImported={afterTxtImport}
            liveLocked={session.liveLocked}
          />,
          document.body,
        )}
      {/* `SettingsModal` 自己 portal 到 body——两个入口共用同一份挂载方式。 */}
      {/*
        两个来源共用这一处挂载：作者从顶栏点开（`settingsOpen`），和 live 跳到某一栏
        （`session.settingsCategory`，L7）。`initialCategory` 只喂初值——框已经开着的
        时候 live 再来一条别的栏目不会把它切过去，那是这一版的已知边界，记在这里。
      */}
      {(settingsOpen || session.settingsCategory !== null) && (
        <SettingsModal
          initialCategory={session.settingsCategory ?? undefined}
          onClose={() => {
            setSettingsOpen(false);
            session.closeSettings();
          }}
        />
      )}
    </header>
  );
}

/**
 * 顶栏那颗点。**三档，没有「冲突」这一档**——本项目不做保存冲突保护（父设计
 * 3.2，用户 2026-08-23 已定），造一档没有来源的状态出来等于让顶栏说一件应用无从
 * 知道的事。
 *
 * 读的是 `session.saveStatus`，也就是那条**全应用唯一**的写入链自己算出来的那一
 * 个状态。这里不数在飞的请求、不看有没有横条：链是唯一知道「还有几笔没落地、上
 * 一笔收没收场」的东西，顶栏再算一份，两处迟早会在某一刻说不一样的话。
 *
 * `idle` 与 `saved` 落在同一档。刚载入、一次都没写过的包，屏幕上每一个字都是从
 * 包里读出来的——说它「未保存」是撒谎。
 */
function SaveDot() {
  const session = useSession();
  const { dot, label } =
    session.saveStatus === "saving"
      ? { dot: "bg-amber-500", label: "保存中" }
      : session.saveStatus === "error"
        ? { dot: "bg-rose-500", label: "未保存" }
        : { dot: "bg-emerald-500", label: "已保存" };
  const body = (
    <>
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </>
  );

  /**
   * **只有「未保存」这一档可点**（design.md 4.1：红点·未保存（可点），点它滚到
   * 横条）。另外两档没有可去的地方，做成按钮只是个骗人的可点外观。
   *
   * 点它做的是**把那句话找出来**：顶栏只放得下一个词，「哪一样 · 什么状态 ·
   * 为什么」在横条上。作者知道出了事之后，下一个问题一定是「出了什么事」。
   *
   * **所以条件是两件事，不是一件。** 作者按过「知道了」之后横条就不在 DOM 里了，
   * 而这一档要等下一次写入成功才会离开——中间那段时间「未保存」仍然是实话，但
   * 「去看是哪一笔没存住」已经不是了：点下去只会静默地什么都不发生。读屏用户听
   * 到的是「……按钮」，按下去得到彻底的沉默。
   *
   * **反过来做是错的**：让「知道了」顺手把这一档也收掉，顶栏就会对着一次没恢复的
   * 失败说「已保存」——那正是这一波要消灭的第一件事。收起的是那句话，不是那件事。
   */
  if (session.saveStatus === "error" && session.writeError !== null) {
    return (
      <button
        type="button"
        data-testid="save-status"
        aria-label="未保存——去看是哪一笔没存住"
        onClick={() => {
          const notice = document.getElementById(WRITE_ERROR_ANCHOR);
          // jsdom 没有实现 scrollIntoView。可选调用而不是硬调，是为了让一个忘了
          // 桩它的测试点这颗点时得到「什么都没滚」，而不是一个和它要问的事毫无
          // 关系的崩溃。
          notice?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        }}
        className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[#8f4a3c] transition hover:bg-[#f5e4df]"
      >
        {body}
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1.5" data-testid="save-status">
      {body}
    </span>
  );
}

function WriteWorkbench() {
  return <WriteSurface />;
}

/*
  ~~故事线页原来那一套：左栏一棵窄的节点树（`NodeTree`）、中间面包屑（`PlanBreadcrumb`）+ 祖先那几层（`ancestorLayers`）+ 横向的
  「当前层」卡片链（`NodeChain` / `NodeCard` / `InsertSlot` / `ChainConnector`）、右边节点详情（`PlanDetails`），连同删线的确认
  （`confirmDeleteLine`）。~~ 作者 2026-10-06 定下竖向的多层大纲取代它们（原话：「重新设计故事线的界面与交互，使其变成纵向的……
  多层次缩进列表式样」；试过原型第二版之后：「可以的，第二版没问题，可以先合并了」），「当前层」那一排横向卡片作者明说取消。
  新的那一页在 `outline/OutlineWorkbench.tsx`（详情栏 `outline/OutlineDetails.tsx`，删线的确认搬到了那边）；live mode 在大纲上的
  画法也在那边。要翻旧代码看 `git log -- frontend/src/variants/VariantA.tsx`（fe-outline-formal 之前那一版）。
*/

function PlanWorkbench() {
  const session = useSession();
  /**
   * 换没换位置（`paneSwap.ts`）：换了这一页那一行是网格——各视图自己的左栏留在最左边，协作栏在中间，右边那一块是剩下的主体
   * （`rightWidthSwapped` 那个宽）。只订阅这一位（`usePanesSwapped`）。
   */
  const panesSwapped = usePanesSwapped();
  const currentWork = session.planWork;
  /**
   * 章纲 / 卷纲的单编模式（`outlineDocumentKey` 那种 `chapter:` / `volume:` 键）。
   *
   * 状态放在这一层而不是 `VolumesSurface` 里：换 pane 时 `VolumesSurface` 会卸掉，而「换
   * pane 前先排空、再退出」要一个活得比它久的持有者。~~这一层原来还负责进单编时撤掉
   * `UnifiedSidebar`~~——作者 2026-09-23：「全屏时协作栏和两边的侧边栏都应该留着」。
   */
  const [outlineDocument, setOutlineDocument] = useState<string | null>(null);
  /**
   * live 正看着的那一条要开哪一篇单编（章纲 / 卷纲修改，提议卡 fe-newkinds）；`null` = 这一条不是纲。`liveTarget.ts` 的落点说了
   * 「想开哪一篇」，开不开在这里定（作者这一次 live 里缩小过就不开，`session.liveOutlineOverview`）。
   */
  // ✓ 写成之后的正式页面（`liveFormalPlace`）照样开着那一篇，只是不画 diff——那一篇就是采纳后的正式章纲 / 卷纲。
  const livePlace = session.liveTarget?.place ?? session.liveFormalPlace ?? undefined;
  const liveOutlineKey =
    livePlace !== undefined && livePlace.page === "plan" && livePlace.planPane === "volumes" && livePlace.outline !== null
      ? outlineDocumentKey(livePlace.outline.scope, livePlace.outline.id)
      : null;
  /** 渲染这一拍的 `liveOutlineKey`：单编被关掉的那一下拿它判「是不是作者看着一条纲的时候自己缩小的」。 */
  const liveOutlineKeyRef = useRef(liveOutlineKey);
  liveOutlineKeyRef.current = liveOutlineKey;
  const chapterDocumentMode = useDocumentEditorMode({
    documentId: outlineDocument,
    onDocumentIdChange: (id) => {
      /*
        作者看着一条章纲 / 卷纲修改的时候自己缩小回总览（收起那一颗、Esc）：这一次 live 里尊重他，下一条纲不再拽回单编（09-23
        定的口径）。live 自己走开时收回单编那一下不算——那时正看着的已经不是纲（`liveOutlineKey` 是 `null`），见下面那个 effect；
        换页那一下（`useDocumentEditorMode` 的 `active` 落回 `false`）同理。
      */
      if (id === null && liveOutlineKeyRef.current !== null) session.noteLiveOutlineOverview();
      setOutlineDocument(id);
    },
    // 新添的那一卷 / 一章（还不在书里）在不在，看 live 正画没画着它：影子一收，单编自己退回总览（`outlineDocumentOf` 上面那段）。
    documentExists:
      outlineDocumentOf(currentWork, outlineDocument, session.liveLayers) !== undefined,
    active: session.surface === "plan" && session.planPane === "volumes",
    flushWrites: session.flushOutlineWrites,
  });
  /**
   * 此刻这个视图那一块（不算它自己的左栏，`paneFit.ts`）窄过它「再窄就没法用」的数就糊上、点不动，拉回来恢复；只盖一层，不卸
   * （`centerSqueeze.ts`）。量的是那一块（`fit.ref` 递给各视图）。**没换位置时盖整个中间那一格**（`centerRef`，连左栏一起——中间那一格
   * 糊就整格糊，底栏跟着挪去右边）；**换过位置盖右边那一格**（那一块自己，`paneSqueezed`），左栏照旧点得动。
   */
  const centerRef = useRef<HTMLDivElement>(null);
  const fit = useSqueezeGuard(true, planPaneMinWidth(session.planPane, outlineDocument !== null), {
    center: !panesSwapped,
    veil: panesSwapped ? undefined : centerRef,
  });
  const centerSqueezed = fit.squeezed && !panesSwapped;
  const paneSqueezed = fit.squeezed && panesSwapped;
  /**
   * live 替作者开的那一篇、和开之前停在哪一篇。**走开就还原**（派单：「退出 / 走开恢复」）：下一条不是纲、或者退出了 live，
   * 单编还开着 live 开的那一篇，就退回开之前那一篇（之前在总览就收起）。作者中途自己换了篇，那是他的选择，不动。
   */
  const liveOpenedRef = useRef<{ key: string; before: string | null } | null>(null);
  useEffect(() => {
    if (liveOutlineKey !== null) {
      if (session.liveOutlineOverview || outlineDocument === liveOutlineKey) return;
      // 连着看两篇纲：「之前」还是第一次开之前那一篇（`null` 是真值——之前在总览——不能拿 `??` 兜）。
      const held = liveOpenedRef.current;
      liveOpenedRef.current = { key: liveOutlineKey, before: held === null ? outlineDocument : held.before };
      if (outlineDocument === null) chapterDocumentMode.openDocument(liveOutlineKey);
      else chapterDocumentMode.switchDocument(liveOutlineKey);
      return;
    }
    const opened = liveOpenedRef.current;
    if (opened === null) return;
    liveOpenedRef.current = null;
    if (outlineDocument !== opened.key) return;
    if (opened.before === null) chapterDocumentMode.closeDocument();
    else chapterDocumentMode.switchDocument(opened.before);
    // 只由「正看着哪一篇纲」和「作者缩小过没有」驱动；`outlineDocument` 在里面读的是这一拍的值。
  }, [liveOutlineKey, session.liveOutlineOverview]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {/* 换过位置时这一行是网格（`swapRowStyle`）：左栏｜协作栏｜右边那一格，见 `paneSwap.ts`。 */}
      <div style={swapRowStyle(panesSwapped)} className="flex min-h-0 flex-1 overflow-hidden">
      {/*
        ~~底部协作栏浮在这一页上面（`CollabDock.tsx`），不占这里的版面；各个滚动区底边多留底栏那么高（`--collab-dock-space`）~~——
        作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，各滚动区只留自己的底边。

        换过位置时这一块是 `contents`（`swapThroughStyle`）：里面那一视图的左栏和主体直接排进上面那一行的网格。
      */}
      <div ref={centerRef} style={swapThroughStyle(panesSwapped)} {...squeezeProps(centerSqueezed)} className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-[#f7f3ee] ${SQUEEZE_CLASS}`}>{session.planPane === "timeline" ? <TimelineSurface paneRef={fit.ref} paneSqueezed={paneSqueezed} /> : session.planPane === "chronology" ? (
        // 时序图没有左栏：换过位置时整块就是右边那一格。里面那一层是「这一块」（`paneFit.ts`）：工具条、图例按它的宽度折行。
        <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
          <div ref={fit.ref} data-pane-fit="时序图" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>
            <ChronologySurface />
          </div>
        </div>
      ) : session.planPane === "volumes" ? <VolumesSurface documentMode={chapterDocumentMode} paneRef={fit.ref} paneSqueezed={paneSqueezed} /> : (
        /*
          「故事线」这一格是竖向的多层大纲（作者 2026-10-06，`outline/OutlineWorkbench.tsx`）：左栏只剩线的胶囊和建线框，中间大纲、右边
          它自己的节点详情。~~原来左栏一棵窄的节点树、中间面包屑 + 横向「当前层」卡片、右边 `PlanDetails`~~——作者 10-06 定的取消，
          理由在上面那段删线注释里。外面这一层框（换位置、挤窄、底栏留白）照原样给它。
        */
        <OutlineWorkbench
          frame={({ rail, pane }) => (
            /*
              ~~左栏只剩胶囊和建线框，收到 208（原来那棵节点树要 272），省下来的宽度给大纲。~~ 10-12 起和创作页章树共用一个宽（`LeftRail`，
              作者：「故事计划的系列页面中，左侧栏不像创作页中的左侧栏那样能够调整宽度……」），缺省 232；列宽是 `auto`，跟着那一栏自己的宽。
              最窄 180 就放得下（线胶囊、建线框都在栏里，10-12 真浏览器量过），不夹。栏自己不滚（拖动边骑在它右沿上），里面那一层滚；
              底边垫到浮窗按钮上面（`RAIL_SCROLL_END`）。
            */
            <div style={swapThroughStyle(panesSwapped)} className="grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden">
              <LeftRail aria-label="故事线" style={swapPlaceStyle("rail", panesSwapped)} className="flex min-h-0 flex-col border-r border-[#ded5cb] bg-[#f4f0ea]">
                <div className={`min-h-0 flex-1 overflow-y-auto px-4 pt-5 ${RAIL_SCROLL_END.lane}`}>{rail}</div>
              </LeftRail>
              <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
                <div ref={fit.ref} data-pane-fit="故事线" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>{pane}</div>
              </div>
            </div>
          )}
        />
      )}</div>
      {/* ~~这台侧边栏原来有一块 `header`：`SidebarHeader kicker="此刻"` 里摆着
          `ChangePreviewBanner` 和 `NowSidebarBlock`。~~ 2026-09-10 作者整块裁掉
          （「选2，整块删掉，连抬头一起」），理由抄在 `useNowDrifts` 头上。
          `header` 本来就是可选的，不给就一个字都不画。

          **跟着没的还有这一页上的「退出预览」那条横幅**：它就挂在这块抬头里。
          出口没有丢——`toggleChangePreview` 对同一条同一章再点一次就是熄灭并
          当场 return，而那条提议卡长在「协作」里、三个页面都挂。所以这一页退出
          预览的路是「再点一下那条点亮着的提议」。 */}
      {/*
        作者 2026-09-09：「现在三个页面上共享页边协作的内容」，「正在参考」「跟着一起过去」。作者 2026-09-15 第 4 条：「将协作
        作为侧边栏唯一的section」（D63）——协作那一格占满这一栏；「正在参考」B8-4 之前暂时挂在它下面。
      */}
      {/* 协作那一格只挂一份、换页不卸（LB）：这里只是它在这一页侧栏里的位置（`CollabDock.tsx`）。 */}
      <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
      </div>
    </>
  );
}

// ~~`confirmDeleteConcept`~~ 挪到 `WorldSettingRail.tsx`（卡片那一列删卡用它）。

/**
 * 卡上分类那一格。live 正画着改这张卡的分类（`liveFieldsOf` 的 `cardType`）：那一格只画前后（整格「旧的划掉、新的绿」，同字段值），分类
 * 那颗控件不画（作者 10-15：「对应原始控件在diff界面中直接不显示」）；别的时候就是 `CardCategoryControl`。同那颗胶囊一样大（`w-32`、
 * `px-3 py-1`、12px），标题那一行不跳。空着的那一侧写「未分类」（同那颗胶囊空着时的叫法）。
 *
 * ~~控件照画、底下另起一行画前后~~：那是 `CardCategoryControl` 里 `liveCategory` 那一支（`WorldSettingRail.tsx`）。这一单不碰那个文件
 * （be 要在那边加左栏分类提议的画法），所以在挂它的这一层换：画着 diff 时不挂它，它里面那一支从这里起走不到了，留给那边收。
 */
function CardCategorySlot({ kind, card }: { kind: "concept" | "relation"; card: Concept | Relation }) {
  const session = useSession();
  const live = liveFieldsOf(session.liveLayers, card.id).find((one) => one.key === "cardType");
  if (live === undefined) return <CardCategoryControl kind={kind} card={card} />;
  return (
    <span
      data-live-category=""
      className="inline-flex min-w-32 justify-center whitespace-nowrap rounded-full border border-dashed border-[#d8cfc4] bg-[#fbf7f0] px-3 py-1 text-[12px] font-medium"
    >
      <LiveWholeDiff
        diff={{
          ...live,
          before: live.before === "" ? UNCATEGORIZED : live.before,
          after: live.after === "" ? UNCATEGORIZED : live.after,
        }}
      />
    </span>
  );
}

/**
 * A concept, and everything hanging off it. The heading is the only part that
 * is specific to a concept — from the moment strip down it is the same
 * `TensedEditor` a relation card renders.
 */
function ConceptCard({
  currentWork,
  concept,
}: {
  currentWork: Work;
  concept: Concept;
}) {
  const session = useSession();
  /**
   * 画着影子的时候标题、类型两格写不出去，同 `RelationCard`（判据同别处——`session.liveLocked`）。~~这两格没挡~~：live mode 画着
   * diff 时还能改，改的可能正是作者在审的那张卡（fe 浮窗卡片化设计里顺带查出来的，作者 09-29 同意修）。
   */
  const locked = session.liveLocked;
  /**
   * live 正画着改这张卡的名字（`card.fields` 的 `title`，E 单）：名字那一格只画前后（整格「旧的划掉、新的绿」，同分类那一格），输入框不挂
   * （作者 10-15：「对应原始控件在diff界面中直接不显示」）。同输入框一样大一号字、一样的位置，标题那一行不跳。
   */
  const liveTitle = liveFieldsOf(session.liveLayers, concept.id).find((one) => one.key === "title");
  /**
   * 删这张卡（`card.remove`，E 单）：落点跳过来的就是这一张，抬头罩红、说一句「要删掉」（同 `RelationCard` 删关系那一档）——只画在左边那一列
   * 那一行上，作者一跳过来看到的是一张没有任何记号的卡。
   */
  const mark = liveShadowOf(session.liveLayers, { in: "concepts" }, (id) => currentWork.concepts.find((one) => one.id === id)?.title).rows[
    concept.id
  ];
  const removing = mark?.of === "removed" ? mark : undefined;

  return (
    <>
      <TensedEditor
        currentWork={currentWork}
        kind="concept"
        id={concept.id}
        card={concept}
        viewingId={session.worldTimeId}
        nowId={session.nowTimeId}
        onView={(id) => session.setWorldTimeId(id)}
        heading={
          <div className={`flex items-start gap-4 rounded-xl ${liveMarkClass(removing)}`}>
            <div className="min-w-0 flex-1">
              {/* 分类那一格（作者 10-06）：挑清单里的或打一个新名字，定下来才写、按 spec 套模板。~~「设定类型」那颗跟着每一下键盘写的胶囊~~。 */}
              <CardCategorySlot kind="concept" card={concept} />
              {liveTitle !== undefined ? (
                <div
                  data-live-card-title=""
                  className="mt-3 w-full rounded-lg border border-dashed border-[#d8cfc4] bg-[#fbf7f0] px-2 font-serif text-[38px] font-semibold text-[#2d3733] @max-[399px]:text-[30px]"
                >
                  <LiveWholeDiff diff={liveTitle} />
                </div>
              ) : (
                /*
                  整条显示（作者 10-21：「世界观卡的标题应该显示全，修改」）：一行字，放不下就折行、框跟着长高（`OneLineTitle`）。
                  ~~单行 `<input>`~~：长名字后半截被右边登场 / 退场那一块挡住、看不见。
                */
                <OneLineTitle
                  label="设定标题"
                  readOnly={locked}
                  value={concept.title}
                  onChange={(title) => {
                    if (locked) return;
                    session.updateConcept(concept.id, { title });
                  }}
                  className="mt-3 rounded-lg border border-transparent bg-transparent p-0 font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:border-[#d4b277] @max-[399px]:text-[30px]"
                />
              )}
              {removing !== undefined && (
                <span className="mt-2 inline-block rounded bg-white/70 px-1.5 text-[12px] font-normal text-[#7c6f63]">
                  {liveMarkLabel(removing, session.liveRecalled !== null)}
                </span>
              )}
            </div>
          </div>
        }
      />

      {/* 标注 6：关系区搬进侧边栏，卡片这里不再画 —— 否则同一份关系会在卡片和
          侧边栏里各出现一次。 */}
    </>
  );
}

/*
 * ~~`SETTING_VIEWS`（概念 / 关系 / 此刻）、`NOW_GROUPS`、`SettingList`~~——作者 10-06 把左栏改成「分类 / 卡片」两段，「此刻」退成卡片那一列
 * 底下的「仅显示此刻」勾选框（order-fe-card-categories）。新的那一列在 `WorldSettingRail.tsx`：卡片（`CardList`，概念关系合一列、三种排法
 * 照旧）、分类（`CategoryList` / `CategoryEditor`）。
 */

/**
 * A relation, and its two ends. Everything below the heading is the same
 * `TensedEditor` a concept renders — the author learns it once.
 */
function RelationCard({
  currentWork,
  relation,
}: {
  currentWork: Work;
  relation: Relation;
}) {
  const session = useSession();
  /**
   * 这一条关系上的记号（L7）。**落点跳过来的就是这一栏**（`relation.remove` 的
   * `place` 是 `settingView: "relation"`），所以红影得画在这里——只画在概念卡那一段上，
   * 作者一跳过来看到的是一张没有任何记号的卡。
   */
  const mark = liveShadowOf(
    session.liveLayers,
    { in: "relations", cardId: relation.aId },
    (id) => currentWork.concepts.find((one) => one.id === id)?.title,
  ).rows[relation.id];
  const markLabel = liveMarkLabel(mark, session.liveRecalled !== null);
  /** 画着影子的时候这一栏写不出去。判据同别处——`session.liveLocked`。 */
  const locked = session.liveLocked;
  /*
    live 正画着改两端 / 方向（`card.fields` 的 `aId` / `bId` / `directed`，E 单）：那两颗端钮、「关系方向」那颗钮里**改了的那几颗只画前后**（整格
    「旧的划掉、新的绿」，同分类那一格），原钮不挂；箭头跟着画成提议之后的方向（作者 10-15：「对应原始控件在diff界面中直接不显示」）。

    方向那一条起点换到另一端时 payload 连两端一起带（两端对调）：那不是换了两张卡，两颗端钮照原样，箭头掉个头指回 a 端（`pointing: "left"`）——
    画成两端各换一次，读起来像把沈砚换成了程录事、又把程录事换成了沈砚。
  */
  const cells = liveCardOf(session.liveLayers, relation.id);
  const ends = cells?.ends;
  const flipped = ends !== undefined && ends.after.aId === ends.before.bId && ends.after.bId === ends.before.aId;
  const endChanged = (side: "aId" | "bId") => ends !== undefined && !flipped && ends.after[side] !== ends.before[side];
  const direction = cells?.directed;
  const arrowDirected = direction?.after ?? relation.directed;
  /** 「关系方向」那颗钮上的字：有没有方向变了就是「有向 / 无向」；只是谁指向谁对调了，写「甲 → 乙」。 */
  const directionWord = (directed: boolean, pair: { aId: string; bId: string }) =>
    direction !== undefined && direction.before === direction.after && directed
      ? `${conceptTitle(currentWork, pair.aId)} → ${conceptTitle(currentWork, pair.bId)}`
      : directed
        ? "有向"
        : "无向";
  const endButton = (side: "aId" | "bId", hook: "a" | "b") =>
    ends !== undefined && endChanged(side) ? (
      <span data-live-relation-end={hook} className="rounded-lg border border-dashed border-[#d8cfc4] bg-[#fbf7f0] px-1.5">
        <LiveWholeDiff
          diff={{
            key: side,
            label: "两端",
            before: conceptTitle(currentWork, ends.before[side]),
            after: conceptTitle(currentWork, ends.after[side]),
            faint: cells?.faint,
          }}
        />
      </span>
    ) : (
      <button
        type="button"
        onClick={() => {
          session.setConceptId(relation[side]);
          session.setSettingView("concept");
        }}
        className="hover:text-[#9a5a00]"
      >
        {conceptTitle(currentWork, relation[side])}
      </button>
    );

  return (
    <TensedEditor
      currentWork={currentWork}
      kind="relation"
      id={relation.id}
      card={relation}
      viewingId={session.worldTimeId}
      nowId={session.nowTimeId}
      onView={(id) => session.setWorldTimeId(id)}
      heading={
          <div className={`flex items-start gap-4 rounded-xl ${liveMarkClass(mark)}`}>
            <div className="min-w-0 flex-1">
              {/*
                分类、值、方向分开（作者 10-06：「区分 badge 和线上字段」）。~~「关系类型」一格既是分类又是线上的字~~。分类同概念卡那一格
                （定下来才写、套模板）；值是线上的字，**在下面那张图的箭头上就地改**（作者 10-07：「删掉绿色框的部分，改为在黄色框中的部分
                可以点击文本修改」，`RelationValueInline`）。~~这一行里「值」那一格输入框~~。
              */}
              {/* 分类带一个小字说它是什么（「未分类」那颗胶囊单看读不出是什么，10-07 截图自查）。 */}
              <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                <span className="flex items-start gap-1.5">
                  <span aria-hidden="true" className="pt-1 text-[12px] text-[#a0958a]">
                    分类
                  </span>
                  <CardCategorySlot kind="relation" card={relation} />
                </span>
                {direction !== undefined ? (
                  // 同那颗钮一样大（`px-3 py-1`、12px），这一行不跳。
                  <span
                    data-live-relation-direction=""
                    className="whitespace-nowrap rounded-full border border-dashed border-[#d8cfc4] bg-[#fbf7f0] px-3 py-1 text-[12px] text-[#756b62]"
                  >
                    <LiveWholeDiff
                      diff={{
                        key: "directed",
                        label: "方向",
                        before: directionWord(direction.before, ends?.before ?? relation),
                        after: directionWord(direction.after, ends?.after ?? relation),
                        faint: cells?.faint,
                      }}
                    />
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label="关系方向"
                    onClick={() => {
                      if (locked) return;
                      session.updateRelation(relation.id, {
                        directed: !relation.directed,
                      });
                    }}
                    className="rounded-full border border-[#ded4c9] bg-white px-3 py-1 text-[12px] text-[#756b62] transition hover:border-[#c69745]"
                  >
                    {relation.directed ? "有向" : "无向"}
                  </button>
                )}
              </div>
              {/*
                两端中间那一截：值写在箭头上面（`RelationArrow`），无向就是一根线。箭头上的字点了就地改（`RelationValueInline`）；锁着（画着
                live 的影子）时不给 `editor`，照旧一行字、点不进，live 改值那一支画逐字 diff。
              */}
              <h2
                aria-label={relationLabel(currentWork, relation)}
                className="mt-3 flex flex-wrap items-center gap-2 font-serif text-[30px] font-semibold text-[#2d3733]"
              >
                {endButton("aId", "a")}
                {markLabel !== undefined && (
                  <span className="rounded bg-white/70 px-1.5 text-[12px] font-normal text-[#7c6f63]">
                    {markLabel}
                  </span>
                )}
                <RelationArrow
                  large
                  value={relation.value}
                  // 画着改方向：箭头是提议之后那个方向（两端对调那一种掉个头指回 a 端，见上）。
                  directed={arrowDirected}
                  pointing={flipped ? "left" : "right"}
                  editor={
                    locked ? undefined : (
                      <RelationValueInline
                        value={relation.value}
                        onCommit={(next) => session.updateRelation(relation.id, { value: next })}
                      />
                    )
                  }
                  live={
                    mark?.of === "changed" && mark.fields.some((one) => one.key === "value") ? (
                      <LiveCell mark={mark} field="value">
                        {relation.value}
                      </LiveCell>
                    ) : undefined
                  }
                />
                {endButton("bId", "b")}
              </h2>
            </div>
          </div>
      }
    />
  );
}

function EmptySettingPane() {
  return (
    <div className="rounded-xl border border-dashed border-[#d8cfc4] px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-[#6b6058]">还没有设定</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-[#a0958a]">
        {/* ~~「右上角」~~：那颗按钮 2026-09-20 从右栏搬到左列了（见 `WorldWorkbench`
            那一处）。空态这句话指着一个已经不在那儿的地方，比不给提示更糟。 */}
        设定是故事世界里成立的概念。用左边那颗「＋ 新建」加第一张。
      </p>
    </div>
  );
}

function EmptyMaterialPane() {
  return (
    <div className="rounded-xl border border-dashed border-[#d8cfc4] px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-[#6b6058]">还没有参考资料</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-[#a0958a]">
        参考资料是作者保留的外部材料。用左边那颗「＋ 新建」加第一份。
      </p>
    </div>
  );
}

/**
 * 顶栏那颗点滚过来的落点。写在一处，好让它**不是某一片的私产**。
 *
 * 用 id 而不是把 ref 一路传下去：横条挂在外壳上，点在顶栏里，两者中间隔着三个
 * 界面——为一次滚动穿一条 ref 通道，是让整棵树认识一件只有这两个地方在乎的事。
 */
const WRITE_ERROR_ANCHOR = "write-error-notice";

/**
 * What a failed write looks like — the whole sentence, assembled once in
 * `api/writeQueue.ts` and handed over ready to show. Nothing here composes
 * wording of its own: a second copy reads right the day it is written and
 * quietly parts company with the first afterwards.
 *
 * **它挂在外壳上，四片共用一条**（design.md 4.2）。原先它只在资料页里，那时资料
 * 是唯一会写盘的一片；现在卡片也接上了链，波 2/3/4 跟着接——把它留在资料页，等于
 * 「设定卡没存住」这句话只有翻到资料页才看得见，而作者根本不会翻过去。
 *
 * 顶栏那颗点已经不是装饰了（见 `SaveDot`）。两者说的不是同一件事，所以两个都
 * 留着：点说的是「现在整体处于哪一档」，横条说的是「刚才那一笔具体怎么了、你
 * 的东西还在不在」。
 */
function WriteErrorNotice() {
  const session = useSession();
  if (session.writeError === null) return null;
  return (
    <div
      id={WRITE_ERROR_ANCHOR}
      role="alert"
      className="mx-6 mt-4 flex shrink-0 items-start gap-3 rounded-xl border border-[#e0c0b6] bg-[#fbf0ec] px-4 py-3"
    >
      <span className="flex-1 text-[13px] leading-6 text-[#8f4a3c]">
        {session.writeError}
      </span>
      {/**
       * 「重试保存」排在「知道了」左边：重试是主动作，关掉是退路。
       *
       * **只在真有东西可重发时才画。** 绝大多数写入失败走的是回滚——合并器当场
       * 被清空，这时候摆一颗按钮出来，按下去只会静默地什么都不发生，读屏用户听
       * 到的却是「……按钮」。同一个道理在这个文件的顶栏那颗点上已经吃过一次亏
       * （见 `saveStatus.test.tsx` 里「知道了」之后不再承诺带谁去看那句话）。
       */}
      {session.retryWrite !== null && (
        <button
          type="button"
          onClick={session.retryWrite}
          className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
        >
          {RETRY_SAVE_ACTION}
        </button>
      )}
      <button
        type="button"
        onClick={session.dismissWriteError}
        className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
      >
        知道了
      </button>
    </div>
  );
}

/** 打字那一笔回「找不到」扔掉时作者打的字（EXP-BATCH7 单 25 · R5）：摆在失败横条下面，横条那一句说「字留在下面」。见 `HeldGoneNotices`。 */
function HeldGoneNoticeSlot() {
  const session = useSession();
  return <HeldGoneNotices held={session.heldGone} onDismiss={session.dismissHeldGone} />;
}

/** 同一本书在另一个页面里开着时顶上那一句（EXP-BATCH2 单 4 · H5，作者 11-03 定 D-2）。 */
export const BOOK_ELSEWHERE = "这本书在另一个页面里开着，这一页只能看。关掉那一页，这里就能接着写。";

/**
 * 后开的那一页顶上那一句（H5）：这一页只能看——正文只读、写入链一笔不发（`session.bookElsewhere`）。那一页关了这一句自己收起来（先重读一遍书）。
 */
function BookElsewhereNotice() {
  const session = useSession();
  if (!session.bookElsewhere) return null;
  return (
    <div
      role="status"
      data-book-elsewhere=""
      className="mx-6 mt-4 flex shrink-0 items-start gap-3 rounded-xl border border-[#e6d3a8] bg-[#fdf6e6] px-4 py-3"
    >
      <span className="flex-1 text-[13px] leading-6 text-[#7a5a17]">{BOOK_ELSEWHERE}</span>
    </div>
  );
}

/**
 * 再打开这本书时「找回没存上的字」那一处（EXP-BATCH2 单 4 · M1）：上次关页 / 刷新时还有字没存上、在浏览器里留了底的那几章（`session.draftRecovery`）。
 * 能贴回去的（那一章存好的那一份还是留底时那一份）点「找回」贴回去、照打字那条路存；后来在别处改过的不往上贴，给一颗「复制那段字」让作者自己挑着用。
 */
function DraftRecoveryNotice() {
  const session = useSession();
  const { offers, recover, dismiss } = session.draftRecovery;
  if (offers.length === 0 || session.bookElsewhere) return null;
  const nameOf = (chapterId: string) => `「${chapterLabel(session.planWork, chapterId)}」`;
  const recoverable = offers.filter((offer) => offer.kind === "recoverable");
  const changed = offers.filter((offer) => offer.kind === "changed");
  return (
    <div
      role="status"
      data-draft-recovery=""
      className="mx-6 mt-4 flex shrink-0 flex-col gap-2 rounded-xl border border-[#d9cfb9] bg-[#fbf7ee] px-4 py-3 text-[13px] leading-6 text-[#5e5240]"
    >
      {recoverable.length > 0 && (
        <p>上次关掉的时候，{recoverable.map((offer) => nameOf(offer.chapterId)).join("、")}还有字没存上。</p>
      )}
      {changed.map((offer) => (
        <p key={offer.chapterId} className="flex flex-wrap items-baseline gap-x-2">
          <span>{nameOf(offer.chapterId)}上次有字没存上，后来在别处改过了，没有贴回去。</span>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(offer.backup.text).catch(() => undefined)}
            className="rounded-lg px-2 py-0.5 text-[12px] text-[#8a6d3b] underline underline-offset-2 transition hover:bg-[#f3ead6]"
          >
            复制那段字
          </button>
        </p>
      ))}
      <div className="flex justify-end gap-2">
        {recoverable.length > 0 && (
          <button
            type="button"
            onClick={recover}
            className="rounded-lg bg-[#172c2a] px-3 py-1 text-[12px] text-[#f6e7b0] transition hover:bg-[#22403c]"
          >
            找回
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          className="rounded-lg px-3 py-1 text-[12px] text-[#8a6d3b] transition hover:bg-[#f3ead6]"
        >
          不要了
        </button>
      </div>
    </div>
  );
}

/**
 * 资料 · the detail pane. Every field is controlled and every change is sent:
 * before this, the body was a `defaultValue` with no `onChange`, so the
 * author could type into it and lose the lot on the next reload.
 */
function MaterialCard({
  material,
  documentMode,
}: {
  material: Material;
  documentMode: DocumentEditorController;
}) {
  const session = useSession();
  /** 画着影子的时候这三格也写不出去（L7）。判据同 `WorldWorkbench` 的 `worldLocked`。 */
  const locked = session.liveLocked;
  const commit = () => {
    if (locked) return;
    session.flushMaterialWrites();
  };
  /**
   * 这一份参考资料身上正画着的那几格（`material.edit`：正文、何时参考）。作者 2026-10-05：「左侧参考资料列表应该只显示标题与何时参考的
   * diff。正文部分要显示正文的diff。并且不管是文本框（缩小）情况还是放大正文全屏情况，都应该有diff显示。」
   *
   * **每一格画在它平时显示的地方**（规矩写在 `liveShadowUi.tsx` 的 `rowFields` 头上）：何时参考画在何时参考那一框、正文画在正文
   * 那一框、放大全屏的正文画在全屏里（`WorldWorkbench` 那一支）。画法照大纲页章纲 / 卷纲那一套（`VolumesWorkbench` 的
   * `OutlineDiff`）：**有 diff 的那一格整块换成只读的红删绿增**，框打不进字——live 锁着，作者要改得先采纳；没改的格照旧是输入框
   * （照旧带着 `locked` 那道闸）。
   *
   * 按 `subject` 认这一份（`liveFieldsOf`）：侧栏那一条说的可能是另一份资料，认不住就会把别的资料的 diff 画在这一份上。
   * ~~标题那一格今天没有哪一类提议会改（参考资料只有 `material.add` / `material.edit`，后者只收正文和何时参考），照同一个办法接着，
   * 哪天有了不用再补。~~ H 单（10-15）起 `material.edit` 收标题，这一格就是它的落点。
   */
  const live = liveFieldsOf(session.liveLayers, material.id);
  const liveOf = (key: string) => live.find((one) => one.key === key) ?? null;
  const liveTitle = liveOf("title");
  const liveUseWhen = liveOf("useWhen");
  const liveBody = liveOf("body");

  /*
    **版式走 `MaterialCardLayout`，这里只往槽里塞输入框**（2026-09-20 改）。

    抽出去是为了让「提议中的那一张」和「书里这一张」长得一样——作者要的是「界面和正常
    新增界面一样，在这个基础上显示 diff」。版式两处各写一遍的话，改了一处另一处不跟着变，
    屏幕上那两张卡从此各长各的。

    **版式件收不到回调**，所以它自己写不出去；能写的只有这里塞进去的这三个输入框，
    而它们照旧带着 `locked` 那道闸（L7）。
  */
  return (
    <MaterialCardLayout
      title={
        liveTitle !== null ? (
          <LiveHit className="block w-full" faint={liveTitle.faint}>
            <div
              data-live-material-title=""
              className="w-full whitespace-pre-wrap break-words font-serif text-[38px] font-semibold text-[#2d3733] @max-[399px]:text-[30px]"
            >
              <LiveCharDiff before={liveTitle.before} after={liveTitle.after} oneLine editable />
            </div>
          </LiveHit>
        ) : (
        // 整条显示、长了折行（作者 10-21，同设定卡那一格，`OneLineTitle`）。~~单行 `<input>`~~。
        <OneLineTitle
          label="参考资料标题"
          readOnly={locked}
          value={material.title}
          onChange={(title) => {
            if (locked) return;
            session.updateMaterial(material.id, { title });
          }}
          onBlur={commit}
          className="rounded-lg bg-transparent font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:bg-white/70 @max-[399px]:text-[30px]"
        />
        )
      }
      useWhenLabelFor={`material-use-when-${material.id}`}
      headAction={<LockToggle target={{ kind: "material", id: material.id }} reveal="group-hover/head:opacity-60" />}
      useWhen={
        liveUseWhen !== null ? (
          <LiveHit className="block w-full" faint={liveUseWhen.faint}>
            <div data-live-material-use-when="" className="w-full whitespace-pre-wrap break-words text-[14px] text-[#675b50]">
              <LiveCharDiff before={liveUseWhen.before} after={liveUseWhen.after} oneLine editable />
            </div>
          </LiveHit>
        ) : (
        <>
          <input
            id={`material-use-when-${material.id}`}
            aria-describedby={`material-use-when-hint-${material.id}`}
            readOnly={locked}
            value={material.useWhen}
            onChange={(event) => {
              if (locked) return;
              session.updateMaterial(material.id, { useWhen: event.target.value });
            }}
            onBlur={commit}
            placeholder="几个关键词，用顿号隔开"
            className="w-full rounded-md bg-transparent text-[14px] text-[#675b50] outline-none focus:bg-white/70"
          />
          {/*
            怎么写才匹配得上（作者 10-21 转来的使用意见第 9 条）：上下文清单按这一格挑资料（`contextList.ts` 的 `materialScore`）——按顿号（还有逗号、
            斜杠、空格）切成几个词，每个词（两个字起）在正文里出现一次算一次。写成一整句，那一句得在正文里一字不差出现才算，几乎匹配不上。
            ~~占位字「写清楚什么时候该翻出这份材料。」~~：照着它写就是一整句。
          */}
          <p id={`material-use-when-hint-${material.id}`} data-use-when-hint="" className="mt-1 text-[12px] leading-5 text-[#a0958a]">
            {USE_WHEN_HINT}
          </p>
        </>
        )
      }
      body={
        <div
          data-material-body={material.id}
          className="group/material-body"
        >
          <div className="mb-2 flex items-center justify-end gap-2">
            <span title={CHARACTER_COUNT_RULE} className="text-[12px] tabular-nums text-[#a0958a]">
              正文 {manuscriptCharacterCount(material.body, 0, material.body.length)} 字
            </span>
            <button
              ref={documentMode.holdExpandButton(material.id)}
              type="button"
              aria-label="展开参考资料正文全屏编辑"
              title="展开参考资料正文全屏编辑"
              onClick={() => documentMode.openDocument(material.id)}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[#756b62] opacity-0 transition hover:bg-white focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b87819] group-focus-within/material-body:opacity-100 group-hover/material-body:opacity-100"
            >
              <FullscreenIcon mode="expand" />
            </button>
          </div>
          {liveBody !== null ? (
            /* 同一个框的样子（高、边、字号行距），里面换成红删绿增；长了在框里滚，同那个文本框。 */
            <LiveHit className="block w-full" faint={liveBody.faint}>
              <div
                data-live-material-body=""
                className="h-64 w-full overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[19px] leading-9 text-[#3b3631]"
              >
                <LiveCharDiff before={liveBody.before} after={liveBody.after} editable />
              </div>
            </LiveHit>
          ) : (
          <textarea
            aria-label="参考资料正文"
            readOnly={locked}
            value={material.body}
            onChange={(event) => {
              if (locked) return;
              session.updateMaterial(material.id, { body: event.target.value });
            }}
            onBlur={commit}
            className="h-64 w-full resize-none rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[19px] leading-9 text-[#3b3631] outline-none focus:border-[#c69745]"
          />
          )}
        </div>
      }
      footnote="参考资料参与检索与阅读，不会自动变成设定或故事事实。"
    />
  );
}

/*
  ~~世界观清单最窄画 224（`WORLD_RAIL_FLOOR`，`LeftRail` 的 `floor`）~~——10-12 返修拿掉了，世界观照共用的宽画、最窄跟别的页一样 180。

  当初为什么夹：卡死它的是关系那一行（「沈砚 —怀疑→ 程录事」），两头的名字各 `truncate`、箭头不缩，名字和箭头只有「栏宽 − 137」那么宽；
  10-12 量样例书：180 时两头的名字被挤成 0 宽、一行只剩一根箭头，200 时「沈」切掉半个字，220 起省略号露出来，取 220 + 4。
  为什么不要了：那一行改成放不下就折行、名字照全名摆（`WorldSettingRail.tsx` 的 `data-relation-line`，fe 报告「要你定的」第 2 条，
  CONTROL 10-12 定的修法）。返修后在 180 真浏览器量过：关系那一行折成几行、两头全名都在、和箭头 / 分类标签 / ↗ × 不相交；别的（概念 / 资料
  的行、分段控件、排法和「仅显示此刻」那一行、搜索框、单编时的资料清单）本来就放得下 180（`e2e/world-rail.spec.ts`）。没有什么再要它夹。
*/

function WorldWorkbench() {
  const session = useSession();
  /**
   * 换没换位置（`paneSwap.ts`）：总览那一行换过时是网格——清单留在最左边，协作栏在中间，设定卡 / 资料那一块在右边；单编参考资料那一行
   * 本来就是「清单｜单编｜协作栏」三个兄弟，同创作页用 `order` 换（`centerStyle`）。只订阅这一位（`usePanesSwapped`）。
   */
  const panesSwapped = usePanesSwapped();
  const centerStyle = centerPaneStyle(panesSwapped);
  const openPicker = usePicker();
  const currentWork = session.planWork;
  const [query, setQuery] = useState("");
  // `.find() ?? [0]` is undefined once the last card is gone — reachable by
  // deleting them all, and the state a package with no cards in it starts in.
  const concept: Concept | undefined = currentWork.concepts.find((item) => item.id === session.conceptId) ?? currentWork.concepts[0];
  const material: Material | undefined = currentWork.materials.find((item) => item.id === session.materialId) ?? currentWork.materials[0];
  const [expandedMaterialId, setExpandedMaterialId] = useState<string | null>(
    null,
  );
  const expandedMaterial =
    expandedMaterialId === null
      ? undefined
      : currentWork.materials.find((item) => item.id === expandedMaterialId);
  const materialDocumentMode = useDocumentEditorMode({
    documentId: expandedMaterialId,
    onDocumentIdChange: setExpandedMaterialId,
    documentExists: expandedMaterial !== undefined,
    active: session.surface === "world" && session.worldPane === "material",
    flushWrites: session.flushMaterialWrites,
  });
  const listScrollRef = materialDocumentMode.listScrollRef;
  /**
   * 总览那一层的滚动容器（`world-list-scroll`）：单编进出时记 / 还滚动位置要的（`listScrollRef`），和没换位置时整格糊上的那一层，
   * 是同一个节点。
   */
  const centerRef = useRef<HTMLDivElement | null>(null);
  const worldListScroll = useCallback(
    (node: HTMLDivElement | null) => {
      listScrollRef.current = node;
      centerRef.current = node;
    },
    [listScrollRef],
  );
  /**
   * 设定卡 / 资料卡那一块（总览）、单编那一块窄过「再窄就没法用」的数就糊上（`paneFit.ts`、`centerSqueeze.ts`），在中间、在右边那一格
   * 都一样。量的是那一块自己（总览不算左边那条清单）。总览没换位置时盖整个中间那一格（清单和卡一起在 `world-list-scroll` 里滚，那就是
   * 中间那一格）；换过位置盖右边那一格（`overviewCell`：换过以后滚的是它，卡在它里面往下长）。单编那一块本来就自己是一格，量它、盖它
   * （单编时总览不挂，`overviewCell` 是空的，盖的落回量的那一块）。
   */
  const overviewInCenter = !panesSwapped && expandedMaterialId === null;
  const overviewCell = useRef<HTMLDivElement | null>(null);
  const fit = useSqueezeGuard(true, expandedMaterialId !== null ? DOCUMENT_MIN_WIDTH : WORLD_OVERVIEW_MIN_WIDTH, {
    center: !panesSwapped,
    veil: overviewInCenter ? centerRef : overviewCell,
  });
  const relation = currentWork.relations.find((item) => item.id === session.relationId);
  /** 分类那一段点开的那个（没点过就是头一个，`selectedCategory`）。 */
  const category = selectedCategory(currentWork, session.cardCategoryId);
  /**
   * 左栏「分类 / 卡片」两段（作者 10-06）。段落跟着 `settingView` 走：`"category"` 是分类，`"concept"` / `"relation"` 是卡片——中间开着的是哪一种卡。
   * 切回卡片那一段时回到上一次开着的那一种卡（关系卡开着去看了一眼分类，回来还是那条关系）。
   */
  const settingSegment: SettingSegment = session.settingView === "category" ? "category" : "card";
  const lastCardViewRef = useRef<"concept" | "relation">("concept");
  if (session.settingView !== "category") lastCardViewRef.current = session.settingView;
  const openSegment = (segment: SettingSegment) => {
    if (segment === "category") session.setSettingView("category");
    else session.setSettingView(lastCardViewRef.current === "relation" && relation !== undefined ? "relation" : "concept");
  };
  const materialMatches = currentWork.materials.filter((item) => `${item.title}${item.body}${item.useWhen}`.includes(query));

  /**
   * Whichever card the right-hand pane is showing. The delete used to live in
   * the card's own heading, where its subject was never in doubt; up here next
   * to 新建设定 the pair reads as 加 and 减 on the same list, so this has to
   * resolve the subject the same way the pane below does.
   */
  /**
   * 画着影子的时候这一页一个字都写不出去（L7）。判据同创作页那棵树、计划页、时间轴
   * ——`session.liveLocked`，全仓一个。闸放在每一个写入口的处理器里。
   */
  const worldLocked = session.liveLocked;

  /*
    换到一条落在这一页的提议时（点卡、胶囊前进后退、采纳拒绝后跳下一条、生成中新到的第一条亮起来——~~生成中轮播过来~~），落到它的第一处改动上（作者 10-12：「diff mode
    里预览部分，直接移动到出现diff的部分：如参考资料中中间才出现diff，点击卡片时，显示参考资料页，viewport从出现diff那段开始」，
    `landing.ts`）。~~这一页一处 `scrollTop` 都不写~~：换过来停在原来的位置（通常是顶上），改动在卡下面一截、在资料正文那个定高小框
    的中间，作者看到的是一张没变的卡。

    - 落点先认中间那张卡上画的（逐字的红删绿增、关系那一段的绿影、新添的那一张），**认正看着的这一条**（`firstLiveMark`）：本轮走过的那几处
      也还画着，同一张卡上前一条改过的那一格排在前面（挂着 `data-live-faint`，不算）。卡上一处都没画（关系删除只在清单那一行上罩红）就落到
      清单里这一条那一行。
    - 从那一处往外每一层会滚的都落一次：资料正文那个小框、没换位置时整栏一起滚的 `world-list-scroll`、换过位置时右边那一格 / 左栏自己。
    - 单编参考资料正文时不在这里：那一块是正文预览（`PreviewManuscript`），令牌递给它，它自己落。
  */
  const landingRoot = useRef<HTMLDivElement | null>(null);
  const livePlace = session.liveTarget?.place ?? null;
  useLandOnReveal(landingRoot, livePlace !== null && livePlace.page === "world" && expandedMaterialId === null, (root) => {
    const main = root.querySelector<HTMLElement>("[data-world-main]");
    const drawn = main === null ? null : firstLiveMark(main);
    if (drawn !== null || livePlace === null || livePlace.page !== "world") return drawn;
    const id = livePlace.worldPane === "material" ? livePlace.materialId : (livePlace.relationId ?? livePlace.conceptId);
    if (id === null) return null;
    const row = livePlace.worldPane === "material" ? `[data-material-row="${CSS.escape(id)}"]` : `[data-setting-row="${CSS.escape(id)}"]`;
    return root.querySelector<HTMLElement>(`[data-world-list] ${row}`);
  });

  /** 这一条现在叫什么：概念卡、参考资料合起来查。绿影上的名字照书里这一份走。 */
  const worldNameOf = (id: string): string | undefined =>
    currentWork.concepts.find((one) => one.id === id)?.title ??
    currentWork.materials.find((one) => one.id === id)?.title;
  /** 参考资料那一列上的影子（全书一组）。 */
  const materialShadow = liveShadowOf(session.liveLayers, { in: "materials" }, worldNameOf);
  /*
    正看着的这一条是不是「新添一张卡」——**两族各问一次**。

    **认的是落点（`paint.to.in`），不是自己再判一次 kind**：落点是判定层算好的那一份
    （`liveTarget.ts` 的 `slotsOf`），绿影也是照它画的，两处说的必然是同一条。自己按
    kind 再判一次「这算不算新添」就是第二把尺。

    ~~只管资料这一格：`LiveSlot` 里根本没有 `concepts` 这一维。~~ **2026-09-20 起有了**
    （`card.add` 那一笔补的），所以设定卡那一族一起接上，两族共用同一套只读版式。
    关系那一族画在「关系」那一段里（~~右栏~~ 2026-09-26 起在这一列、设定卡下面，见下面 `RelationSection` 那一处）。
  */
  const proposedPaint =
    session.liveTarget?.paint.of === "fields" ? session.liveTarget.paint : null;
  const proposedIn =
    proposedPaint === null || proposedPaint.to === null ? null : proposedPaint.to.in;
  const proposedCard =
    proposedPaint !== null &&
    ((session.worldPane === "material" && proposedIn === "materials") ||
      (session.worldPane === "setting" &&
        session.settingView === "concept" &&
        proposedIn === "concepts"))
      ? proposedPaint
      : null;

  /*
    ~~右栏那一节「条目」（`id: "world-actions"`，里面是「＋ 新建设定 / 删除条目」两颗
    整行按钮，hint 写着「原来在页顶横栏右边的增删。删除针对右边正开着的那一条。」）~~
    2026-09-20 整节撤掉。作者原话：「条目删除，下面添加设定和删除设定移动到最左侧的
    侧边栏。即，最左侧侧边栏添加「+ 新建」。移动到已有条目上hover有删除按钮，参考现在
    创作页中侧边栏的设计。」

    **删除的语义跟着变了，这一点要说清**：那两颗按钮删的是**右边正开着的那一条**
    （`removeOpenCard` / `removeOpenMaterial`，一并删掉了）；现在删的是**鼠标指着的
    那一条**。两者在「指着的正好就是开着的那一条」时结果一样，所以判据必须挑一条
    **不是**正开着的去删，否则分不出来（判据在 `world-entries.test.tsx`）。
  */
  /*
    ~~标注 6：关系区从概念卡里搬到右栏（`id: "world-relations"`，一段能折的「关系 N」），没有概念卡时整段不出现。~~
    2026-09-26 作者又把它挪回中间：「这个部分移动到中间区域的下方显示。在右侧边栏中删除。」（Agentation 标注在右栏那一格
    `max-h-[45%]` 上）。现在画在中间那一栏、设定卡**下面**（`RelationSection`，下面 `ConceptCard` 那一处），右栏只剩协作那一格。

    「没有概念卡时整段不出现」照旧，而且不用再单独判：它和 `ConceptCard` 长在同一个分支里，卡不画它就不画——原来那一句
    「这个判断必须和决定画 `ConceptCard` 的三元一致」从一条要人守的约定变成了结构。顺带一处：新添一张卡的预览
    （`proposedCard`）占着中间时，原来右栏照样列着开着那张卡的关系，现在不列——那张卡此刻不在屏幕上。
  */
  // 作者 2026-09-15 第 4 条：「将协作作为侧边栏唯一的section」。~~这一页自己的几段（操作、关系）照旧在上面、照旧能折~~（「操作」
  // 2026-09-20 撤了，「关系」2026-09-26 挪去了中间）；协作那一格占满这一栏，不带「协作」标头（D70）。

  /**
   * 左边那一栏里的东西（搜索、新建、清单）。总览与单编模式共用同一份：单编模式里点另一份资料就
   * 换到那一份接着编（`switchDocument`，先排空这一份的写入），不是回到总览。
   *
   * ~~这一份自己就是那一栏（`aside`，定宽 340）~~：作者 10-12「故事计划几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的页面也这样改下啊」
   * ——那一栏现在是 `LeftRail`（共用 `leftWidth`、挂拖动边，见下面 `worldRail`），这里只是装进去的内容；内边距、底边（`RAIL_SCROLL_END.world`）
   * 写在装它的那一层上，那一层在单编、换过位置时自己滚，内边距要在滚的那一层里面。
   */
  const listBody = (
    <><div className="flex items-center gap-2 rounded-lg border border-[#ded4c9] bg-white px-3 py-2"><Glyph name="search" className="text-[#a0958a]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索设定与参考资料" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" /><span className="text-[12px] text-[#b2a79c]">⌘ K</span></div>{/*
                「＋ 新建」2026-09-20 从右栏那一节搬到这里（作者：「即，最左侧侧边栏添加
                「+ 新建」」）。**建完就选中它**——右边那一栏画的是「正开着的那一条」，
                不选中的话作者按完这颗按钮屏幕上什么都不会变，他会以为没建出来。
                两侧各建各的，按当前这一格是设定还是资料分。
              */}
              <div className="mt-7 flex items-center justify-between gap-2">
                {/* 分类那一段不摆这一颗：「＋ 新建」建的是卡，分类在两组各自的「＋ 新建分类」里建（一个分类要先说是概念的还是关系的）。 */}
                {settingSegment === "category" && session.worldPane === "setting" ? <span /> : <TinyButton
                  aria-label={session.worldPane === "setting" ? "新建设定" : "新建参考资料"}
                  className="h-7 rounded-lg px-2 text-[#927044]"
                  onClick={() => {
                    if (worldLocked) return;
                    if (session.worldPane === "setting") {
                      session.setWorldPane("setting");
                      session.setConceptId(session.insertConcept());
                    } else {
                      const created = session.insertMaterial();
                      session.setMaterialId(created);
                      // 单编模式里建完就接着编新那一份（总览里这一句什么都不做）。
                      materialDocumentMode.switchDocument(created);
                    }
                  }}
                >
                  ＋ 新建
                </TinyButton>}
                <TinyButton className="h-7 w-7 rounded-lg p-0 text-[#927044]"><Glyph name="filter" /></TinyButton>
              </div>{session.worldPane === "setting" && <div role="tablist" aria-label="设定" className="mt-3 flex gap-1 rounded-lg bg-[#f2eee8] p-1">{SETTING_SEGMENTS.map((segment) => <button key={segment.id} type="button" role="tab" aria-selected={settingSegment === segment.id} onClick={() => openSegment(segment.id)} className={`flex-1 rounded-md px-2 py-1 text-[12px] transition ${settingSegment === segment.id ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278] hover:text-[#5a5149]"}`}>{segment.label}</button>)}</div>}<div data-world-list="" className="mt-5 space-y-1">{session.worldPane === "setting" ? (settingSegment === "category" ? <CategoryList currentWork={currentWork} query={query} /> : <CardList currentWork={currentWork} query={query} />) : <>{ghostsAfter(materialShadow, null).map((ghost, at) => <LiveGhostRow key={`mat-head-${at}`} ghost={ghost} indent="" />)}{materialMatches.map((item) => { const mark = materialShadow.rows[item.id]; const markLabel = liveMarkLabel(mark, session.liveRecalled !== null) ?? liveChangedLabel(mark, ["title", "useWhen"]); return <Fragment key={item.id}>{/*
                    删除从右栏那一节搬到**每一行自己身上**（作者 2026-09-20：「移动到
                    已有条目上hover有删除按钮」）。照的是这一页设定那一侧早就有的那一套
                    （`SettingList` 的 `row`，`:1997`）：行本身是跳转，×  是它的**兄弟
                    节点**不是子节点（按钮套按钮 DOM 里不成立），平时 `opacity-0`、指到
                    这一行才实，`focus-visible` 那一支管键盘。

                    `group` 因此从那颗按钮身上挪到外面这一层：× 和 ↗ 都在按钮外面，
                    指到它们时整行照样要亮着。

                    有 live 记号的时候只给记号那一套、不叠选中那一套（理由同 `SettingList` 的 `row`：叠在一起 `bg-white` 盖掉底色）。
                  */}<div className="group relative"><button type="button" data-material-row={item.id} onClick={() => { session.setMaterialId(item.id); materialDocumentMode.switchDocument(item.id); }} className={`flex w-full items-start gap-3 rounded-xl py-3 pl-3 pr-9 text-left ${mark !== undefined ? liveMarkClass(mark) : item.id === material?.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#c59a62] transition-opacity ${lockLookOf(session, { kind: "material", id: item.id }) === "none" ? "group-hover:opacity-0" : "opacity-0"}`} /><span className="min-w-0 flex-1"><span className="block text-[14px] font-medium text-[#4d4540]"><LiveName mark={mark} title={item.title} />{markLabel !== undefined && <span className="ml-1.5 rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">{markLabel}</span>}</span><span data-material-use-when-line="" className="mt-1 line-clamp-1 whitespace-pre-wrap text-[12px] text-[#a2978d]"><LiveCell mark={mark} field="useWhen">{item.useWhen}</LiveCell></span></span></button><Glyph name="arrow" className="pointer-events-none absolute right-3 top-2.5 text-[#bdb1a5] opacity-0 transition group-hover:opacity-100" /><button type="button" aria-label={`删除 ${item.title}`} onClick={() => { if (worldLocked) return; if (window.confirm(`删除资料「${item.title}」？`)) deleteWithUndo(item.title, (option) => { session.deleteMaterial(item.id, option); return true; }); }} className="absolute bottom-2 right-2.5 text-[16px] leading-none text-[#a79b90] opacity-0 transition hover:text-[#a66060] focus-visible:opacity-100 group-hover:opacity-100">×</button>{/* 锁定（作者 10-21）：画在最左边那颗色点那一格上、同色（色点让开），同设定卡那一行（`WorldSettingRail`）。~~标题那一行、↗ 左边一格，行的右内边距 `pr-9` → `pr-14`~~：缺省 232 宽时「唐代巡夜职掌摘录」被挤成两行。 */}<LockToggle target={{ kind: "material", id: item.id }} className="absolute left-1.5 top-3 !text-[#a87d45]" /></div>{ghostsAfter(materialShadow, item.id).map((ghost, at) => <LiveGhostRow key={`mat-${item.id}-${at}`} ghost={ghost} indent="" />)}</Fragment>; })}</>}</div></>
  );
  /**
   * 世界观的左栏（总览、单编各一处）：`LeftRail`——宽度读共用的 `leftWidth`（同创作页章树、故事线 / 卷与章 / 时间轴，`LeftRail.tsx`），
   * 右沿骑着同一条拖动边。~~定宽 340（总览 `grid-cols-[340px_…]` + 那一格 `width: 340`，单编 `w-[340px]`）~~：作者 10-12「故事计划几页的
   * 左栏能拖宽，并且和创作页共用同一个宽度：世界观的页面也这样改下啊」。作者原来在这一页看到的 340 不另外迁：改完是共用的那个宽（缺省 232，
   * 或者他在别的页拖过的宽）。~~共用的宽比 `WORLD_RAIL_FLOOR` 窄时这一页画它~~（10-12 返修拿掉了这个夹，理由写在 `WorldWorkbench` 上面那一处）。
   *
   * `LeftRail` 自己不滚（拖动边 `absolute` 骑在右沿上），内容装在里面那一层，那一层滚不滚看场合（`scrolls`）：
   * - 总览没换位置：清单和设定卡一起在外面那一层（`world-list-scroll`）里滚，这一栏是那个网格的一格、和那一行一样高——拖动边从顶到底
   *   都在，滚到哪里都抓得到；里面那一层不滚。
   * - 总览换过位置、单编：这一栏是一格窗口高的竖条，里面那一层自己滚（~~换过时外面那一格 `swapCellStyle(…, { scroll: "cell" })` 在滚~~：
   *   拖动边会跟着内容滚走、右沿探出去的那 4px 被那一格裁掉）。
   *
   * 内边距和底边（`RAIL_SCROLL_END.world`：至少垫到浮窗按钮上面，原来 `pb-[calc(1.5rem+var(--collab-dock-space,0px))]`）在里面那一层上：
   * 那一层自己滚时内边距要在滚的那一层里，滚到底最后一行才停在浮窗按钮上面（~~底栏~~，作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上）。
   *
   * 单编那一处的 `key` 见下面单编那一段。
   */
  const worldRail = (where: "overview" | "document") => {
    const overview = where === "overview";
    const scrolls = !overview || panesSwapped;
    return (
      <LeftRail
        key={overview ? "overview-rail" : "list-rail"}
        data-swap-cell={overview ? "rail" : undefined}
        style={overview ? swapPlaceStyle("rail", panesSwapped) : undefined}
        className="flex shrink-0 flex-col border-r border-[#d8cfc4] bg-[#f7f3ee]"
      >
        <div
          data-testid={overview ? undefined : "world-list-rail"}
          className={`flex-1 p-6 ${scrolls ? "min-h-0 overflow-y-auto" : ""} ${RAIL_SCROLL_END.world}`}
        >
          {listBody}
        </div>
      </LeftRail>
    );
  };

  /*
    资料正文的单编模式（作者 2026-09-23：「全屏时协作栏和两边的侧边栏都应该留着」——那句
    说的是章纲，资料这边照同一个读法）。只换掉中间那一块：左边清单自己滚、正文编辑器自己
    滚，右边统一侧边栏与底部协作栏在原位。总览是整页一起滚，所以两种模式的外层不是同一个。
  */
  if (expandedMaterialId !== null) {
    let documentPane: ReactNode;
    if (expandedMaterial === undefined) {
      // 共享控制会先排空资料写入再退出；这一帧不拿别的资料冒充已经消失的目标。
      documentPane = <div ref={fit.ref} style={centerStyle} {...squeezeProps(fit.squeezed)} className={`min-h-0 min-w-0 flex-1 bg-[#f8f5f0] ${SQUEEZE_CLASS}`} />;
    } else {
      const bodyCount = manuscriptCharacterCount(
        expandedMaterial.body,
        0,
        expandedMaterial.body.length,
      );
      /*
        放大全屏的正文也画 diff（作者 2026-10-05：「不管是文本框（缩小）情况还是放大正文全屏情况，都应该有diff显示」）。照大纲页单编
        那一套（`VolumesWorkbench` 的 `outlinePreview`）：编辑区整块换成 `PreviewManuscript`——同正文页预览一条提议的那一份，同一份
        字号、同一份红绿，编辑器整个不在了，也就打不进字。
      */
      const liveBody = liveFieldsOf(session.liveLayers, expandedMaterial.id).find((one) => one.key === "body");
      documentPane = (
        <DocumentEditorMode
          {...(liveBody === undefined
            ? {}
            : {
                body: (
                  <PreviewManuscript
                    before={liveBody.before}
                    after={liveBody.after}
                    // 落到第一处改动上（作者 10-12）：正看着的那一条就是改这一份资料时，递「换到这一条」那一下的号（`landing.ts`）。
                    revealToken={livePlace?.page === "world" && livePlace.worldPane === "material" && livePlace.materialId === expandedMaterial.id ? session.liveReveal?.requestId : undefined}
                  />
                ),
              })}
          style={centerStyle}
          rootRef={fit.ref}
          squeezed={fit.squeezed}
          regionLabel="参考资料正文文档"
          eyebrow="参考资料 · 正文"
          title={expandedMaterial.title || "未命名参考资料"}
          countLabel={`正文 ${bodyCount} 字`}
          closeLabel="退出参考资料正文全屏编辑"
          onClose={materialDocumentMode.closeDocument}
          chapterKey={`material-body:${expandedMaterial.id}`}
          chapterTitle={expandedMaterial.title || "未命名参考资料"}
          text={expandedMaterial.body}
          editorLabel="参考资料正文"
          placeholder="在这里整理这份参考资料……"
          readOnly={worldLocked}
          onTextChange={(text) => {
            if (worldLocked) return;
            session.updateMaterial(expandedMaterial.id, { body: text });
            materialDocumentMode.markDocumentChanged();
          }}
          onBlur={materialDocumentMode.flushDocumentWrites}
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/*
          `key`（`list-rail`，在 `worldRail` 里）不能省：总览那一层的头一个子节点~~也是 `div`~~，不写 key React 可能复用同一个 DOM
          节点，总览的 scrollTop 就原样带进这一栏——一进单编，左边清单是滚过的。10-12 起这一栏是 `LeftRail`、滚的是它里面那一层
          （`world-list-rail`），和总览那一层（`div`）不是同一种节点，key 照旧写着，不靠这一点。
        */}
        {worldRail("document")}
        {documentPane}
        <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
      </div>
    );
  }

  return (
    // 换过位置时这一行是网格（`swapRowStyle`）：清单｜协作栏｜设定卡 / 资料那一块，见 `paneSwap.ts`。
    <div ref={landingRoot} style={swapRowStyle(panesSwapped)} className="flex min-h-0 flex-1 overflow-hidden">
      {/*
        ~~底部协作栏浮在这一页上面（`CollabDock.tsx`），不占这里的版面。这一页整栏一起滚：底边多留底栏那么高
        （`--collab-dock-space`），最后一张卡、最后一个输入框能滚到底栏上方。~~——作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，下面这段说的余量跟着拿掉了。

        **那段余量留在下面两列各自身上，不留在这一层**（作者 2026-09-19：「主界面仍然不是全高，
        被底栏狠狠切走了一大块」）。~~原来这一层带着 `pb-[var(--collab-dock-space)]`。~~ 挂在这里
        的后果是：里面那个 `grid` 是 `flex-1`，只长到**内容盒**（窗口高减掉这段 padding），于是
        两列的底色提前断掉，padding 那一段露出这一层的 `#f7f3ee`——屏幕上就是「底栏切走了一块」。

        挪进列里之后，列自己变高、grid 跟着变高，底色一直铺到窗口底，而滚到底时最后一项照旧落在
        底栏上方。故事计划页（`:1746`、`:1764`）和时间轴那几处本来就是这么留的，这一页是唯一的例外。
      */}
      <div
        key="list-scroll"
        ref={worldListScroll}
        data-testid="world-list-scroll"
        // 换过位置时这一层（和下面那个网格）是 `contents`：清单、设定卡直接排进那一行的网格，各自滚。
        style={swapThroughStyle(panesSwapped)}
        {...squeezeProps(fit.squeezed && overviewInCenter)}
        className={`flex min-w-0 flex-1 flex-col overflow-y-auto bg-[#f7f3ee] ${SQUEEZE_CLASS}`}
      >
        {/* 标注 4：原来这里有一条横栏（「世界之内 · 世界之外」+ 说明文字 +
            删除/新建两个按钮），整条删掉：说明文字不要，两个操作按钮改到侧边栏。
            设定/资料 切换后来（2026-09-07）也从左列顶上搬去了顶栏，这里剩下的
            〔概念 / 关系 / 此刻〕是设定卡自己的三格，留在原地。 */}
        {/* 左栏那一列 ~~`340px`~~ 是 `auto`：多宽由那一栏自己说（`worldRail`，共用的 `leftWidth`）。 */}
        <div style={swapThroughStyle(panesSwapped)} className="grid flex-1 grid-cols-[auto_minmax(0,1fr)] gap-0">{worldRail("overview")}<div ref={overviewCell} data-swap-cell="center" style={swapCellStyle("center", panesSwapped, { scroll: "cell" })} {...squeezeProps(fit.squeezed && panesSwapped)} className={SQUEEZE_CLASS}>{/*
          设定卡 / 资料卡那一块是「这一块」（`paneFit.ts`）：按它自己的宽度排——窄了两边的白边收窄、登场 / 退场那一格排到标题下面
          （`TensedEditor`）。换过位置时它是右边那一格，量的是它。
          **糊的是外面这一格，不是它**（作者 10-11：「侧边栏滚动到较下方位置，空间缩窄后显示无内容」）：换过位置时滚的是这一格
          （`scroll: "cell"`），里面那一块只有一格高、卡溢出它往下长。~~糊也糊它~~：糊挂在它身上，`clip-path` 把第一屏以外全裁掉、牌子按它
          的框摆，滚过一屏再挤窄，看得见的那一截一片空白、牌子在视口外面。这一格不比窗口高、滚到哪都在原处，糊它、牌子摆它的正中。
        */}<div ref={fit.ref} data-pane-fit="世界观" className="@container grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-x-clip"><section data-world-main="" className="bg-[#fffdf9] px-4 pt-6 pb-9 @min-[560px]:px-12 @min-[560px]:pt-9"><div className="mx-auto max-w-[760px]">{proposedCard !== null ? <ProposedCard family={proposedIn === "concepts" ? "concept" : "material"} before={proposedCard.before} after={proposedCard.after} recalled={session.liveRecalled?.outcome ?? null} /> : session.worldPane === "setting" ? (session.settingView === "category" ? (category === undefined ? <EmptyCategoryPane /> : <CategoryEditor currentWork={currentWork} category={category} />) : session.settingView === "relation" && relation ? <RelationCard currentWork={currentWork} relation={relation} /> : concept === undefined ? <EmptySettingPane /> : <><ConceptCard currentWork={currentWork} concept={concept} /><RelationSection currentWork={currentWork} concept={concept} viewingId={session.worldTimeId} /></>) : material === undefined ? <EmptyMaterialPane /> : <MaterialCard material={material} documentMode={materialDocumentMode} />}</div></section></div></div></div>
      </div>
      {/* ~~这一栏原来有一块 `header`：`SidebarHeader kicker="此刻"` 里摆着
          `ChangePreviewBanner` 和 `NowSidebarBlock`。~~ 2026-09-20 作者整块裁掉
          （「删除这部分」）——和故事计划页 2026-09-10 那一次（「选2，整块删掉，连抬头
          一起」，见 `:1766`）是同一句话、同一个办法。`header` 本来就是可选的，不给就
          一个字都不画。

          **删之前把两条出口各证了一遍**，因为这一块上挂着的正是这两条：

          1. **「回到此刻」没丢。** 版本条上那颗（`VersionRail.tsx:186`，
             `aria-label="回到此刻"`）调的是 `onView(nowId)`，而这一页两张卡递进去的
             `onView` 就是 `session.setWorldTimeId`（设定卡 `:1835`、关系卡 `:2199`）
             ——和这块抬头里那条漂移横幅按的是同一个 setter。
             **一处窄口照实记**：参考资料（`MaterialCard`）没有版本条；但 `Material`
             （`types.ts:377`）根本没有时间版本字段，那一侧本来就没有可回的东西，
             撤掉这块抬头在资料那一侧不损失任何出口。
          2. **「退出预览」没丢。** 这一页的横幅跟着这块抬头一起没了，出口还剩
             「再点一下那条点亮着的提议卡」→ `toggleChangePreview` 的头一支
             `setChangePreview(null)`；提议卡长在协作里、三页都挂。这条路和它的守卫
             写在 `VariantAWrite.tsx:3698` 那一段上，创作页的横幅（`:1668`）不受影响。 */}
      <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
    </div>
  );
}

export function VariantA() {
  return (
    // The pickers belong to the workbench rather than the app shell: anything
    // that renders a surface needs them, including tests.
    //
    // 登场区间那道门包在里面：它要挡的两个落点（卡片上那颗按钮、变更清单里的
    // 「采纳」）都在 workbench 里，而其中一个就是从 picker 的 `onPick` 回来的。
    <PickerHost>
      <ExistenceHost>
      {/* 挪时间点那道门（EXP-BATCH3 单 10 · T6）：拖时间点（时间轴）、AI「挪时间点」卡上按「应用」（变更清单）两个落点都在里面。 */}
      <TimeMoveHost>
        {/*
          协作那一格在三个页面**外面**只挂一份（LB，`CollabDock.tsx`）：换页是 `Workbench` 那个三元卸掉一页挂上另一页，
          协作格要是还挂在页面里，回答到一半换页这一轮就断了。包在两道 host 里面：提议卡上的「采纳」要过登场区间那道门。
        */}
        {/*
          批阅那几样状态（多选、「继续抽卡」那个框、一趟批量）挂在这一层：顶上那枚胶囊（`TopBar`）和协作栏「提议列表」那张卡（`CollabBody`）
          读同一份，两处不在同一棵子树里（作者 10-14 胶囊挪到顶上，`liveDeckUi.tsx`）。
        */}
        <LiveDeckUiProvider>
          <CollabDock body={<CollabBody />}>
            <Workbench />
          </CollabDock>
        </LiveDeckUiProvider>
        {/* 挤窄糊上的那几块各叠一张「显示不下，拖宽就恢复」（作者 10-06）：一处看着全部带 `data-squeezed` 的，不由各页自己摆。 */}
        <SqueezeNotices />
      </TimeMoveHost>
      </ExistenceHost>
    </PickerHost>
  );
}

function Workbench() {
  const session = useSession();
  /*
    ~~那一份协作设置（含 live mode 那个全局开关）在这里读一次（`ensureCollabSettings`）~~——live mode 开关 10-15 拿掉了，剩下那两项（超时时间、
    跨章直接开新对话）单 32 也拿掉了，`/settings/collaboration` 前后端都没有了。
  */
  return (
    <div data-workbench="" className="flex h-full flex-col bg-[#f7f3ee] text-[#38332e]">
      <TopBar />
      <BookElsewhereNotice />
      <DraftRecoveryNotice />
      <WriteErrorNotice />
      <HeldGoneNoticeSlot />
      {/*
        ~~live mode 那枚导航胶囊**挂在这里，三页外面只挂一份**——和底栏同一个道理（`CollabDock.tsx`）；摆在 `TopBar` 底下、各页自己那一屏
        上头，2026-09-20 起按窗宽分档（`≥1280` 浮，窄了占一行）~~——**2026-10-05 撤掉**，~~这里不再挂任何 live 的东西~~。作者原话：「live mode
        的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里。最好重新设计这个卡片的标题部分，显示胶囊的按钮内容，将livemode、条数等
        拼配到一行中。」~~胶囊上的东西全搬进协作栏那张「live mode」卡的抬头（`LiveHead.tsx`）。~~

        **2026-10-14 又挪了一次，挪进上面那个 `TopBar`**（作者：「进入 live mode 后，live mode 胶囊显示位置改变：从上半栏中的顶栏（见图片
        绿框位置）移动到此处（见图片红框位置）」——红框在副标题那一行右边、右边那一格正上方；10-15 补：那一段整段是胶囊条、跟着右边那一格的宽，
        创作页也常驻那一行）。`TopBar` 本来就在三页外面
        只挂一份，「跨页跳过去之后屏幕上还有 n/N、点得到前进后退」「三页一致是结构上的」照旧成立；顶栏不变高，「盖不盖住抬头、推不推下面
        那一屏」也不用回答。~~协作栏里够不着那张卡的两种情形（摊开「历史」目录、被挤小糊上）~~：胶囊不在协作栏里了，这两种都够得着。
      */}
      {/*
        批阅按钮的兜底登记（返修 R1）：预览开着时把这条对话每一条都登记一遍，卡画没画出来（那一轮切到了「过程」）live 卡抬头上
        都有按钮（~~胶囊上~~，2026-10-05 胶囊并进那张卡）。不画任何东西。见 `LiveDeckHost`。
      */}
      <LiveDeckHost />
      {/*
        左栏那条拖动边挂的那一层（`LeftRail.tsx` 文件头「拖动边不在这一栏里面」）：套着三页、在它们前面，哪一页把中间连左栏一起糊上，
        这条边都在糊外面，照样拖得回来。
      */}
      <LeftRailHandleHost>
        {session.surface === "write" && <WriteWorkbench />}
        {session.surface === "plan" && <PlanWorkbench />}
        {session.surface === "world" && <WorldWorkbench />}
      </LeftRailHandleHost>
      {/*
        浮窗（按钮、窗口列表、一个个窗口）**也在三页外面只挂一份**，同底栏协作那一格、同 live 胶囊（作者 09-29：「action button 跨页面，
        在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」）。~~挂在创作页里，跳去故事计划 / 世界观页整层卸掉~~：换页时窗口、标签页、
        位置、透明度都不动（布局本来就在模块级 store 里，这下连组件都不重建）。书架上没有：没开书时这一整层 `VariantA` 都不在。
      */}
      <FloatWindows />
    </div>
  );
}
