import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ancestorsOf,
  chapterLabel,
  childrenOf,
  conceptText,
  conceptTitle,
  derivedTextRefs,
  derivedTimeRange,
  nodeById,
  nodeMention,
  nodeNumber,
  planNodeAtCaret,
  pointRank,
  project,
  relationLabel,
  relationsOf,
  rootNodesOf,
  spanLabel,
  spanMention,
  subtreeOutsideOwn,
  subtreeTimeOutsideOwn,
  timeAt,
  timeNodeById,
  timePointsOf,
  timeTitle,
} from "../model";
import { exportManuscriptText, type StoryLineDeleteImpact } from "../api/writes";
import { HistoryPanel } from "../history/HistoryPanel";
import { manuscriptCharacterCount } from "../manuscript";
import {
  MANUSCRIPT_EXPORT_ACTION,
  manuscriptExportMessage,
} from "../manuscriptExport";
import { saveBlob } from "../packages/download";
import { EXIT_BLOCKED, EXIT_SAVING, leaveGate, RETRY_SAVE_ACTION } from "../packages/library";
import { LeaveBlockedNotice, LeaveSavingOverlay } from "../packages/LeaveNotice";
import { PackagePanel } from "../packages/PackagePanel";
import { TRANSFER_TITLE } from "../packages/transfer";
import { SettingsModal } from "../settings/SettingsModal";
import { ensureCollabSettings } from "../settings/collabStore";
import { TxtImportPanel } from "../TxtImportPanel";
import { TXT_IMPORT_ACTION } from "../txtImport";
import {
  clearRestoreNotice,
  readRestoreNotice,
  stashRestoreNotice,
  type WorkReplacedNotice,
} from "../history/restoreNotice";
import { LAYER } from "../layers";
import { conceptGhostsOf, ghostsAfter, liveFieldsOf, liveShadowOf, liveValueMarkOf, liveValueOf, NO_SHADOW, type LiveConceptGhost, type LiveFaint, type LiveGhost, type LiveLayer, type LiveRowMark, type LiveShadow } from "../liveShadow";
import type { LivePaint } from "../liveTarget";
import { LiveCell, liveChangedLabel, LiveCharDiff, LiveGhostCapsule, LiveGhostCard, LiveGhostRow, LiveHit, LiveName, liveMarkClass, liveMarkLabel, LiveValuePreview } from "./liveShadowUi";
import { PreviewManuscript } from "./PreviewManuscript";
import { MaterialCardLayout } from "./CardLayout";
import { ProposedCard } from "./ProposedCard";
import { useSession } from "../session";
import { OutlineWorkbench, type DetailsEdit } from "../outline/OutlineWorkbench";
import { isOutlineProto } from "../outline/prototype";
import type { Concept, Material, NarrativePoint, NarrativeSpan, PlanNode, PlanPane, Relation, SettingView, Surface, Work, WorldPane } from "../types";
import { Caret, Chevron, Glyph, Kicker, Plus, Rule, Tag, TinyButton } from "../ui";
import { ChronologySurface } from "./ChronologyWorkbench";
import { CollabDock, CollabPaneSlot } from "./CollabDock";
import { FloatWindows } from "./FloatWindows";
import { ExistenceHost } from "./ExistenceHost";
import {
  DocumentEditorMode,
  FullscreenIcon,
  type DocumentEditorController,
  useDocumentEditorMode,
} from "./DocumentEditorMode";
import { NewStoryLineField, NO_STORY_LINES_YET, WorkTitleField } from "./Onboarding";
import { PickerHost, usePicker } from "./PickerHost";
import { RelationSection } from "./RelationSection";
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
import { centerPaneStyle, swapCellStyle, swapPlaceStyle, swapRowStyle, swapThroughStyle } from "./paneSwap";
import { usePanesSwapped } from "../appearance";
import { SQUEEZE_CLASS, squeezeProps, useSqueezeGuard } from "./centerSqueeze";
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
                    // 画着影子的时候不开（L8）：这三颗换掉的是**整部作品**，而 live
                    // 手上那一条提议指着的是这一份里的某个 id。换完之后它指向何处说不
                    // 准，而屏幕上还画着它的红绿。闸放在开框之前——框都不该出来。
                    if (session.liveLocked) return;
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
                    if (session.liveLocked) return;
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
                    if (session.liveLocked) return;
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
        更高。创作页没有版图，这一行整条不出现，那一页反而比原来矮了一条。
      */}
      {panes.length > 0 && (
        <div className="flex h-9 shrink-0 items-center justify-center border-t border-[#ece5db] px-6">
          <nav aria-label="版图" className="flex h-full items-center gap-1">
            {panes.map((pane) => (
              <button
                key={pane.key}
                type="button"
                aria-current={pane.active ? "page" : undefined}
                onClick={pane.go}
                className={`flex h-full items-center gap-1.5 border-b-2 px-3 text-[13px] transition ${
                  pane.active
                    ? "border-[#c59a62] font-medium text-[#172c2a]"
                    : "border-transparent text-[#8d8277] hover:text-[#4a4139]"
                }`}
              >
                {pane.label}
              </button>
            ))}
          </nav>
        </div>
      )}
      <RestoreNotice
        message={noticeWithUndo}
        onOpen={() => {
          if (session.liveLocked) return;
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
            onClose={() => setVersionsOpen(false)}
            onRestored={afterRestore}
            chapter={historyChapter}
            chapterText={historyChapterText}
            onChapterRestored={afterChapterTakenBack}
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
          />,
          document.body,
        )}
      {txtOpen &&
        createPortal(
          <TxtImportPanel
            existingChapters={session.planWork.chapters.length}
            onClose={() => setTxtOpen(false)}
            onImported={afterTxtImport}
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

function outlineTimeLabel(currentWork: Work, node: PlanNode): string {
  const range = derivedTimeRange(currentWork, node.id);
  if (!range) return "未指定";
  return range.from === range.to
    ? timeTitle(currentWork, range.from)
    : `${timeTitle(currentWork, range.from)} – ${timeTitle(currentWork, range.to)}`;
}

/**
 * 一行计划节点，以及挂在它下面的整棵子树。
 *
 * `caretNodeId` 是光标那一段对应的节点，顺着递归往下传。**高亮和选中是两件
 * 事**：选中是作者点出来的（琥珀边框 + 琥珀底），高亮说的是「你正写的那一段
 * 在这儿」——两者能同时落在同一行上，所以高亮不动那一行的边框和底色，改用
 * 一层绝对定位的浅色罩子加左侧竖线画。绝对定位也是为了不推动这一行：竖线用
 * `border-l` + `pl-` 会把整行往右挪一次。
 */
function NodeTree({
  node,
  depth = 0,
  caretNodeId,
  onSelect,
}: {
  node: PlanNode;
  depth?: number;
  caretNodeId: string | null;
  onSelect: (node: PlanNode) => void;
}) {
  const session = useSession();
  const currentWork = session.planWork;
  const children = childrenOf(currentWork, node);
  const atCaret = caretNodeId === node.id;
  /*
    这一行所在那一层的影子，和它自己那一层（子节点那一层）的影子，是**两份**：
    红影绿影按「哪一根脉络的哪一层」算（`LiveGroup`），而这一行和它的孩子分属上下
    两层。算一份往下传的话，「在这个节点底下新添一个子节点」的绿影会画到它自己那
    一层去——屏幕上多出来的那一行摆在错的缩进上。
  */
  const nameOf = (id: string): string | undefined => nodeById(currentWork, id)?.title;
  const mine = liveShadowOf(
    session.liveLayers,
    { in: "planNodes", lineId: node.lineId, parentId: node.parentId },
    nameOf,
  );
  const below = liveShadowOf(
    session.liveLayers,
    { in: "planNodes", lineId: node.lineId, parentId: node.id },
    nameOf,
  );
  const mark = mine.rows[node.id];
  const markLabel = liveMarkLabel(mark);
  return (
    <div className="relative" style={{ marginLeft: Math.min(depth, 3) * 16 }}>
      {/*
        有 live 记号就只给记号那一套（底色、描边），描边色给中性那一档，形状不跳（`mark !== undefined ? … : 选中 ? … : …`，同设定卡、资料那两行）。
        ~~`${liveMarkClass(mark)} ${选中 ? "bg-[#fff8e8] …" : "bg-[#fffdf9] …"}`~~：两份底色叠写，谁赢看生成的样式表里谁在后面，`#fff8e8`、
        `#fffdf9` 都排在记号那几色后面——这一行不选中时也带着 `#fffdf9`，live 底色在这里从来没露出来过（10-05 真浏览器量的：挪走的那一行
        该是删除那一档的红底，量出来是选中的黄）。
      */}
      <button
        type="button"
        onClick={() => onSelect(node)}
        aria-current={atCaret ? "true" : undefined}
        className={`group relative isolate mb-2.5 flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition ${mark !== undefined ? `border-[#e4ddd5] ${liveMarkClass(mark)}` : session.nodeId === node.id ? "border-[#d7ad5c] bg-[#fff8e8] shadow-[0_5px_16px_rgba(142,100,35,0.1)]" : "border-[#e4ddd5] bg-[#fffdf9] hover:border-[#cabba9] hover:shadow-sm"}`}
      >
        {/*
          竖线挂在**这颗按钮**上，不在外面那个 `relative` 容器上——那个容器装
          着这一行加它全部后代行，挂上去会画成一条罩住整棵子树的长竖线。
        */}
        {atCaret && (
          <>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#172c2a]/[0.05]" />
            <span aria-hidden="true" data-testid="caret-rail" className="pointer-events-none absolute inset-y-2 left-0 -z-10 w-[3px] rounded-full bg-[#172c2a]" />
          </>
        )}
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: currentWork.lines.find((line) => line.id === node.lineId)?.color ?? "#999" }} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-[#403a35]"><span className="mr-1.5 text-[#a29487]">{nodeNumber(currentWork, node.id)}</span><LiveName mark={mark} title={node.title} />{markLabel !== undefined && <span className="ml-1.5 rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">{markLabel}</span>}</span>
          {/* ~~`<LiveFields mark={mark} />`~~：行上只画它平时显示的那几格（`LiveCell` 头上那条规矩，作者 10-05）。这一行显示名字和一行
              正文预览；计划节点原地改的只有正文（`plan.node.body`，整格 value），它画在节点详情的正文框里，不搬到这一行来。 */}
          {/* 正文预览那一格：改节点正文时画那一整段的 diff（`LiveValuePreview`，CONTROL 10-05：预览行要画），从改动那一行起，行数照旧一行。
              只露一行（`oneLine`）：窗口从改动前不超过 4 个字起，删掉的、加上的都露得出来（10-05 行数限制真生效之后补的，见 `PEEK_FOLD_AFTER_ONE_LINE`）。 */}
          <span className="mt-1 line-clamp-1 text-[13px] text-[#978c82]"><LiveValuePreview subject={node.id} oneLine>{node.body || "未写正文"}</LiveValuePreview></span>
          <span className="mt-2 flex items-center gap-2 text-[12px] text-[#a0958a]"><Tag tone="paper" className={derivedTimeRange(currentWork, node.id)?.derived ? "opacity-55" : ""}>{outlineTimeLabel(currentWork, node)}</Tag><LiveRefsLine work={currentWork} node={node} /></span>
        </span>
        {children.length > 0 && <span className="mt-1 text-[13px] text-[#a0958a]">↓</span>}
      </button>
      {/*
        排在**这一行后面**的绿影（同一层的下一个位置）。绿影没有自己的行 id，所以
        「摆在谁后面」只能由真行这一头问（`ghostsAfter`）。
      */}
      {ghostsAfter(mine, node.id).map((ghost, at) => (
        <LiveGhostRow key={`ghost-${at}`} ghost={ghost} indent="" />
      ))}
      {/* 这一行底下那一层的最前：那一层没有真行可挂时，只有这里问得到。 */}
      {ghostsAfter(below, null).map((ghost, at) => (
        <LiveGhostRow key={`under-${at}`} ghost={ghost} indent="ml-4" />
      ))}
      {children.map((child) => <NodeTree key={child.id} node={child} depth={depth + 1} caretNodeId={caretNodeId} onSelect={onSelect} />)}
    </div>
  );
}

function PlanBreadcrumb({
  currentWork,
  lineId,
  focusNode,
  onLine,
  onNode,
}: {
  currentWork: Work;
  lineId: string;
  focusNode?: PlanNode;
  onLine: () => void;
  onNode: (node: PlanNode) => void;
}) {
  const line = currentWork.lines.find((item) => item.id === lineId);
  const ancestors = focusNode ? [...ancestorsOf(currentWork, focusNode).reverse(), focusNode] : [];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 text-[13px] text-[#8f8479]">
      <button type="button" onClick={onLine} className="font-medium text-[#655a51] hover:text-[#9a5a00]">{line?.title ?? "故事线"}</button>
      {ancestors.map((ancestor) => <span key={ancestor.id} className="flex items-center gap-1"><span className="text-[#c1b5a9]">/</span><button type="button" onClick={() => onNode(ancestor)} className="hover:text-[#9a5a00]">{nodeNumber(currentWork, ancestor.id)} {ancestor.title}</button></span>)}
    </div>
  );
}

/**
 * Every layer the author drilled through on the way here, root-most first,
 * each paired with the card they opened to reach the next one.
 *
 * The current layer is not in this list: it is the one that can be edited, and
 * it is rendered on its own. These are kept only so the path down stays on
 * screen — showing one ancestor row meant that from 1.1.1 you could no longer
 * see that you came in through 1.
 */
function ancestorLayers(
  currentWork: Work,
  focusNode: PlanNode | undefined,
  lineId: string,
): { id: string; title: string; nodes: PlanNode[] }[] {
  if (!focusNode) return [];
  const lineTitle =
    currentWork.lines.find((line) => line.id === lineId)?.title ?? "故事线";
  const path = [...ancestorsOf(currentWork, focusNode).reverse(), focusNode];
  return path.map((node, index) => {
    const above = path[index - 1];
    return {
      id: node.id,
      title: above ? `${above.title}的拆解` : `${lineTitle} · 根层`,
      nodes: above
        ? childrenOf(currentWork, above)
        : rootNodesOf(currentWork, focusNode.lineId),
    };
  });
}

function InsertSlot({
  position,
  active,
  edge = false,
  onInsert,
  onDragOver,
  onDrop,
}: {
  position: number;
  active: boolean;
  edge?: boolean;
  onInsert: () => void;
  onDragOver: () => void;
  onDrop: (nodeId: string) => void;
}) {
  return (
    <div className={`group relative flex ${edge ? "w-10 min-w-10 flex-none" : "w-[88px] min-w-[88px] flex-none"} items-center justify-center self-stretch`} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; onDragOver(); }} onDrop={(event) => { event.preventDefault(); const nodeId = event.dataTransfer.getData("text/plain"); if (nodeId) onDrop(nodeId); }}>
      <span className={`absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8] transition ${active ? "bg-[#b87819] animate-[outline-drop-pulse_900ms_ease-in-out_infinite]" : "group-hover:bg-[#b87819]"}`} />
      {/* 加号是画的不是打的，见 `Plus` 头上那一段：作者报的「+ 轻微向下偏移」三处
          都有，但只有这一颗 24px 的圆钮偏到看得见（2.72px，另两处不到 1px）——多出
          来的那 1.75px 是 25.5px 的行盒塞不进 22px 的内容盒被顶下去的。 */}
      <button type="button" aria-label={`在第 ${position + 1} 个位置插入节点`} onClick={onInsert} className={`relative z-10 grid h-6 w-6 place-items-center rounded-full border text-[17px] transition ${active ? "border-[#b87819] bg-[#fff8e8] text-[#9a5a00] opacity-100" : "border-[#d8cfc4] bg-[#f7f3ee] text-[#b8aa9c] opacity-0 group-hover:opacity-100"}`}><Plus /></button>
    </div>
  );
}

function ChainConnector() {
  return (
    <div aria-hidden="true" className="relative w-[88px] min-w-[88px] flex-none self-stretch">
      <span className="absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
    </div>
  );
}

function NodeCard({
  currentWork,
  node,
  context,
  ownerId,
  selected,
  dragging = false,
  onSelect,
  onDrill,
  onDelete,
  onDragStart,
  onDragEnd,
  mark,
}: {
  currentWork: Work;
  node: PlanNode;
  context?: boolean;
  ownerId?: string | null;
  selected: boolean;
  dragging?: boolean;
  /** live 正画着的那一条在这张卡上的记号（红影 / 逐字 diff / 「就是这一行」）。 */
  mark?: LiveRowMark & LiveFaint;
  onSelect: () => void;
  onDrill: () => void;
  onDelete?: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}) {
  const hasChildren = childrenOf(currentWork, node).length > 0;
  const markLabel = liveMarkLabel(mark);
  const owner = context && ownerId === node.id;
  // A reference card carries only what you navigate by — number, title, and the
  // way back. Every layer above stays on screen now, so at four levels deep the
  // full card would be a wall of text nobody is reading. The details are one
  // click away in the panel.
  return (
    /*
      有 live 记号就只给记号那一套（底色、描边），同节点树那一行。~~常驻 `bg-[#fffdf9]` + 选中 `bg-[#fffaf0] ring-2 …` + 末尾 `${liveMarkClass(mark)}`~~：
      谁赢看生成的样式表里谁在后面，那两色都排在记号那几色后面，这张卡选不选中 live 底色都露不出来（10-05 真浏览器量的：挪走的那一张该是
      删除那一档的红底，量出来是常驻的 `#fffdf9`）。常驻那一层底色挪进「没记号、没选中」那一支。
    */
    <article onClick={onSelect} className={`group relative flex ${context ? "w-[176px] min-w-[176px] p-3" : "min-h-[214px] w-[220px] min-w-[220px] p-4"} flex-none cursor-pointer flex-col rounded-[20px] border shadow-[0_5px_18px_rgba(73,58,43,0.06)] transition ${mark !== undefined ? `border-[#e4ddd5] ${liveMarkClass(mark)}` : selected ? "border-[#c99745] bg-[#fffaf0] shadow-[0_9px_24px_rgba(142,100,35,0.14)] ring-2 ring-[#e6c98e]/35" : "border-[#e4ddd5] bg-[#fffdf9] hover:border-[#cbbcae] hover:shadow-[0_8px_22px_rgba(73,58,43,0.1)]"} ${context ? "scale-[.96] opacity-85" : ""} ${dragging ? "scale-[.98] opacity-60 ring-2 ring-[#d5a35c]/45" : ""}`}>
      {!context && onDelete && <button type="button" aria-label={`删除节点：${node.title}`} onClick={(event) => { event.stopPropagation(); onDelete(); }} className="absolute right-3 top-3 z-10 text-lg leading-none text-[#a79b90] opacity-0 transition hover:text-[#5f554c] focus-visible:opacity-100 group-hover:opacity-100">×</button>}
      <div className="flex items-start gap-2 pr-6">
        {!context && <span role="button" tabIndex={0} draggable onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", node.id);
          if (typeof event.dataTransfer.setDragImage === "function") {
            const transparentImage = document.createElement("div");
            transparentImage.style.width = "1px";
            transparentImage.style.height = "1px";
            transparentImage.style.opacity = "0";
            transparentImage.style.position = "fixed";
            transparentImage.style.left = "-9999px";
            document.body.appendChild(transparentImage);
            event.dataTransfer.setDragImage(transparentImage, 0, 0);
            window.setTimeout(() => transparentImage.remove(), 0);
          }
          onDragStart?.();
        }} onDragEnd={onDragEnd} className={`cursor-grab select-none pt-0.5 text-[15px] text-[#b8aa9c] outline-none transition active:cursor-grabbing focus-visible:text-[#9a5a00] ${dragging ? "text-[#9a5a00]" : ""}`} aria-label={`拖拽排序：${node.title}`}>⠿</span>}
        <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
          <span className="block text-[12px] font-semibold tracking-[0.08em] text-[#a29487]">{nodeNumber(currentWork, node.id)}</span>
          <span className="mt-1 line-clamp-2 text-[16px] font-medium leading-5 text-[#403a35]"><LiveName mark={mark} title={node.title} /></span>
          {markLabel !== undefined && <span className="mt-1 inline-block rounded bg-white/70 px-1.5 text-[11px] text-[#7c6f63]">{markLabel}</span>}
          {/* ~~`<LiveFields mark={mark} />`~~：同节点树那一行（规矩在 `LiveCell` 头上）。 */}
          {/* 同节点树那一行：正文预览那一格画 diff，行数照旧三行。 */}
          {!context && <span className="mt-1 line-clamp-3 text-[12px] leading-4 text-[#988c81]"><LiveValuePreview subject={node.id}>{node.body || "未写正文"}</LiveValuePreview></span>}
        </button>
      </div>
      {!context && <div className="mt-3 flex items-center gap-2 text-[12px] text-[#a0958a]">
        <Tag tone="paper" className={derivedTimeRange(currentWork, node.id)?.derived ? "opacity-55" : ""}>{outlineTimeLabel(currentWork, node)}</Tag>
        {/* 对应正文那一行小字：改这个节点的对应正文时画 diff（`LiveRefsLine`），同节点树那一行。 */}
        <LiveRefsLine work={currentWork} node={node} />
      </div>}
      <button type="button" aria-label={owner ? `回到${node.title}所在层` : hasChildren ? `下钻到${node.title}` : `为${node.title}添加子节点`} onClick={(event) => { event.stopPropagation(); onDrill(); }} className={`mx-auto grid h-7 w-9 place-items-center rounded-full border text-[17px] transition ${context ? "mt-2" : "mt-auto"} ${owner ? "border-[#b87819] bg-[#fff0c8] text-[#9a5a00]" : "border-[#ded2c5] bg-white text-[#a0958a] hover:border-[#b87819] hover:bg-[#fff7e8] hover:text-[#9a5a00]"}`}>{owner ? "↑" : hasChildren ? "↓" : "+"}</button>
    </article>
  );
}

/**
 * 一层节点排成一条横着的链，**链自己横着滚**（`data-scrolls-x`）：这一块被挤窄时（`paneFit.ts`）链不折行、不缩卡，在自己的滚动区里滚，
 * 页面本身不横滚——同时序图那张图。
 */
function NodeChain({
  currentWork,
  nodes,
  context = false,
  ownerId = null,
  selectedId,
  onSelect,
  onDrill,
  onDelete,
  onInsert,
  draggingId,
  dragSlot,
  onDragSlot,
  onDrop,
  onDragStart,
  onDragEnd,
  shadow = NO_SHADOW,
}: {
  currentWork: Work;
  nodes: PlanNode[];
  /**
   * live 正画着的那一条在**这一层**上的影子。祖先层那几条链（`context`）不收：
   * 它们是只读的参考，本来就没有写入口，也不是这一条提议要动的那一层。
   */
  shadow?: LiveShadow;
  context?: boolean;
  ownerId?: string | null;
  selectedId: string | null;
  onSelect: (node: PlanNode) => void;
  onDrill: (node: PlanNode) => void;
  onDelete?: (node: PlanNode) => void;
  onInsert?: (position: number) => void;
  draggingId?: string | null;
  dragSlot?: number | null;
  onDragSlot?: (position: number) => void;
  onDrop?: (nodeId: string, position: number) => void;
  onDragStart?: (node: PlanNode) => void;
  onDragEnd?: () => void;
}) {
  if (context) {
    return <div data-scrolls-x="" className="min-w-0 overflow-x-auto px-1 pb-2 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />{nodes.map((node, index) => <Fragment key={node.id}>{index > 0 && <ChainConnector />}<NodeCard currentWork={currentWork} node={node} context ownerId={ownerId} selected={ownerId === node.id} onSelect={() => onSelect(node)} onDrill={() => onDrill(node)} /></Fragment>)}</div></div>;
  }
  /**
   * 空线上的插入位**长在那个虚线框里**，不是摆在它前面。
   *
   * 作者 2026-09-09 报的原话：「新建了故事线，在无节点需要添加节点时，添加按钮显示
   * 在容器的线最左侧而非容器线中央。」
   *
   * 病根不在按钮身上，在这一行的宽度分配上：空线时这一行原本恰好两个孩子——一个
   * `w-10 flex-none` 的插入位和一个 `flex-1` 的虚线框。`flex-1` 把剩下的宽度全吃
   * 掉，外面那个 `justify-center` 就没有余量可分，40px 的按钮于是被顶到最左边。所以
   * 「给按钮加个 margin-left:auto」是在补影子：真正该改的是这两块的关系。
   *
   * 改成一块：虚线框本来就是 `items-center justify-center`，插入位放进去就落在框的
   * 正中，而框是 `flex-1` 铺满整行，框的正中就是「容器线中央」——作者要的那个位置。
   * 提示语让开中心那一格，钉在按钮下方。
   */
  /*
    这一层一个真节点都没有、却正画着要落进来的绿影（live 里新添这一层的第一个节点，作者 10-05 那一单自查出来的）：画那几张绿影卡，
    不换成下面那个虚线框——~~`nodes.length === 0` 就整块换成虚线框~~ 把影子一起藏了，空线上新添第一个节点，屏幕上一张卡都没有。
    影子一收（退出、放弃、采纳），这一层照旧是虚线框。
  */
  const headGhosts = ghostsAfter(shadow, null);
  if (nodes.length === 0 && headGhosts.length > 0) {
    return (
      <div data-scrolls-x="" className="min-h-[232px] min-w-0 overflow-x-auto px-1 pb-3 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
        {headGhosts.map((ghost, at) => <Fragment key={`ghost-head-${at}`}>{at > 0 && <ChainConnector />}<LiveGhostCard ghost={ghost} /></Fragment>)}
      </div></div>
    );
  }
  if (nodes.length === 0) {
    return (
      <div data-scrolls-x="" className="min-h-[232px] min-w-0 overflow-x-auto px-1 pb-3 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
        <div className="relative flex min-w-[240px] flex-1 items-center justify-center rounded-2xl border border-dashed border-[#d8cfc4] bg-white/45">
          <InsertSlot edge position={0} active={dragSlot === 0} onInsert={() => onInsert?.(0)} onDragOver={() => onDragSlot?.(0)} onDrop={(nodeId) => onDrop?.(nodeId, 0)} />
          <span className="pointer-events-none absolute left-1/2 top-[calc(50%+22px)] -translate-x-1/2 whitespace-nowrap text-[13px] text-[#a0958a]">从这里开始添加节点</span>
        </div>
      </div></div>
    );
  }
  return (
    <div data-scrolls-x="" className="min-h-[232px] min-w-0 overflow-x-auto px-1 pb-3 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
      <InsertSlot edge position={0} active={dragSlot === 0} onInsert={() => onInsert?.(0)} onDragOver={() => onDragSlot?.(0)} onDrop={(nodeId) => onDrop?.(nodeId, 0)} />
      {/* 这一层最前那几张绿影：它前面没有真卡，只有这里问得到（`ghostsAfter(shadow, null)`）。 */}
      {ghostsAfter(shadow, null).map((ghost, at) => <Fragment key={`ghost-head-${at}`}><LiveGhostCard ghost={ghost} /><ChainConnector /></Fragment>)}
      {nodes.map((node, index) => <Fragment key={node.id}><NodeCard currentWork={currentWork} node={node} mark={shadow.rows[node.id]} dragging={draggingId === node.id} selected={selectedId === node.id} onSelect={() => onSelect(node)} onDrill={() => onDrill(node)} onDelete={onDelete ? () => onDelete(node) : undefined} onDragStart={() => onDragStart?.(node)} onDragEnd={onDragEnd} />{ghostsAfter(shadow, node.id).map((ghost, at) => <Fragment key={`ghost-${node.id}-${at}`}><ChainConnector /><LiveGhostCard ghost={ghost} /></Fragment>)}<InsertSlot edge={index === nodes.length - 1} position={index + 1} active={dragSlot === index + 1 && draggingId !== null} onInsert={() => onInsert?.(index + 1)} onDragOver={() => onDragSlot?.(index + 1)} onDrop={(nodeId) => onDrop?.(nodeId, index + 1)} /></Fragment>)}
    </div></div>
  );
}

/**
 * 节点那一行 / 链上那张卡上那一行小字：这个节点的几段对应正文拼在一起（`derivedTextRefs`，一段都没有时是拆解来的那几段）。
 *
 * live 正看着的那一条要是改这个节点的对应正文（`plan.node.ref.*`，作者 10-05），这一行也画「改之前 → 改之后」的逐字 diff：它是
 * 这个节点「对应正文」那一格的一行预览，同 CONTROL 10-05 定的「预览行要画」（正文预览那两处）。改之后那一行拿详情那一块用的同一份
 * 影子拼：删掉的那一段不要、改的那一段换成改后的说法、加的那一段接在最后；节点自己一段都不剩了，就是拆解来的那几段。
 */
function liveRefsLine(work: Work, node: PlanNode, layers: readonly LiveLayer[]): { before: string; after: string } | null {
  const shadow = liveShadowOf(layers, { in: "textRefs", nodeId: node.id }, (id) => {
    const ref = node.textRefs.find((one) => one.id === id);
    return ref === undefined ? undefined : spanLabel(work, ref);
  });
  if (Object.keys(shadow.rows).length === 0 && shadow.ghosts.length === 0) return null;
  const line = (spans: readonly NarrativeSpan[]) =>
    spans.length > 0 ? spans.map((span) => spanLabel(work, span)).join("、") : "尚未对应正文";
  const own: string[] = [];
  for (const ref of node.textRefs) {
    const mark = shadow.rows[ref.id];
    if (mark?.of === "removed") continue;
    const changed = mark?.of === "changed" ? mark.fields.find((one) => one.key === "span") : undefined;
    own.push(changed?.after ?? spanLabel(work, ref));
  }
  own.push(...shadow.ghosts.map((ghost) => ghost.title));
  const bare = { ...work, nodes: work.nodes.map((one) => (one.id === node.id ? { ...one, textRefs: [] } : one)) };
  const before = line(derivedTextRefs(work, node.id).spans);
  const after = own.length > 0 ? own.join("、") : line(derivedTextRefs(bare, node.id).spans);
  return before === after ? null : { before, after };
}

/** 那一行小字：不在改就照原样（拆解来的那几段压淡），在改就画逐字 diff（`liveRefsLine`）。 */
function LiveRefsLine({ work, node }: { work: Work; node: PlanNode }) {
  const session = useSession();
  const refs = derivedTextRefs(work, node.id);
  const live = liveRefsLine(work, node, session.liveLayers);
  if (live !== null) {
    return (
      <LiveHit>
        <span data-live-refs-line="">
          <LiveCharDiff before={live.before} after={live.after} />
        </span>
      </LiveHit>
    );
  }
  return refs.spans.length > 0 ? (
    <span className={refs.derived ? "opacity-55" : ""}>{refs.spans.map((span) => spanLabel(work, span)).join("、")}</span>
  ) : (
    <span className="opacity-55">尚未对应正文</span>
  );
}

function PlanDetails({ currentWork, node, onDelete, edit: editOverride }: { currentWork: Work; node: PlanNode; onDelete: (node: PlanNode) => void; edit?: DetailsEdit }) {
  const session = useSession();
  /**
   * 这一栏写东西走哪儿。缺省是会话那一层（落盘）；大纲原型递进来的是页面内存里那一份（`outline/OutlineWorkbench.tsx`，改动不写盘），
   * 大纲那一行和这一栏改的是同一份，所以在这里改摘要，大纲上那一行跟着变。签名和会话那几个一样，换的只是接在哪。
   */
  const edit: DetailsEdit = editOverride ?? session;
  /**
   * 画着影子的时候这一栏也写不出去（L5）。判据同 `PlanWorkbench` 的 `planLocked`
   * ——`session.liveLocked`，全仓一个。
   *
   * 这一栏拿不到那个局部量（它是另一个组件），所以在这里自己问同一句话；不是第二份
   * 说法。`readOnly` 只是让作者一眼看出来，**真的闸是每个处理器开头那一句**。
   */
  const locked = session.liveLocked;
  /** live 正看着的那一条要是改这个节点的正文（`plan.node.body`），它的前后；不是就 `null`。画在下面正文那一框里。 */
  const liveBody = liveValueOf(session.liveLayers, node.id);
  const openPicker = usePicker();
  const [refEditorOpen, setRefEditorOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState<NarrativePoint | null>(null);
  const [draftTo, setDraftTo] = useState<NarrativePoint | null>(null);
  const [rangeMode, setRangeMode] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  useEffect(() => {
    setDraftFrom(null);
    setDraftTo(null);
    setRangeMode(false);
    setRefEditorOpen(false);
    // 展开是对这一个节点说的；换了节点还摊着，读到的就是另一份东西。
    setChecksOpen(false);
  }, [node.id]);
  const refs = derivedTextRefs(currentWork, node.id);
  /** live 正看着的那一条在这个节点的对应正文那一组上画什么（`plan.node.ref.*`）。绿影上的名字由判定层给（那一段的说法）。 */
  const refShadow = liveShadowOf(session.liveLayers, { in: "textRefs", nodeId: node.id }, (id) => {
    const ref = node.textRefs.find((one) => one.id === id);
    return ref === undefined ? undefined : spanLabel(currentWork, ref);
  });
  const resolvedTime = derivedTimeRange(currentWork, node.id);
  // 这几条叫「计划检查」，不叫「冲突」。它们不阻止任何操作，说的是计划树内部
  // 对不齐；而「冲突」这个词在本项目已经被 StoryTimeConflict 占住了——同一处
  // 正文被两个计划节点指到不同时间点，那件事会挡住「此刻是哪一刻」的推导。
  // 两个概念共用一个词，作者会以为保存出了问题。所以这一片的命名一律用 check。
  //
  // 每条都要说出「谁越界、越了什么」，所以句子里填的是实际持有那处引用 / 那个
  // 时间的后代节点，哪怕它是孙节点——指向直接子节点，作者点进去会发现那一层
  // 什么都没有，还得自己再往下找。节点自己各处对应正文之间的时间不一致没有
  // 子节点可指，所以那种情况单说一句。
  //
  // 句子里点名一律走 nodeMention：编号在外、名字加「」。「」本身就是边界，
  // 所以原先靠空格把名字和后面的动词隔开的地方，空格一并去掉。折叠条已经说明
  // 了这些是什么，所以每条不再重复「提示：」。
  const planChecks = [
    ...subtreeOutsideOwn(currentWork, node.id).map(
      (entry) =>
        `子节点 ${nodeMention(currentWork, entry.node.id)}范围包含正文${entry.spans.map((span) => spanMention(currentWork, span)).join("、")}，超出当前节点范围`,
    ),
    // 两边都点出来：只说落在哪里，作者不知道该改的是节点自己的对应时间，
    // 还是那一处 / 那个子节点。节点的对应时间是一个点，不是范围，所以说的是
    // 「不等于」，不是「超出」。
    ...subtreeTimeOutsideOwn(currentWork, node.id).map((entry) =>
      entry.kind === "self"
        ? `本节点对应时间是「${timeTitle(currentWork, node.timePointId)}」，但第 ${entry.place} 处对应正文落在「${timeTitle(currentWork, entry.timePointId)}」`
        : `本节点对应时间是「${timeTitle(currentWork, node.timePointId)}」，但子节点 ${nodeMention(currentWork, entry.node.id)}落在「${timeTitle(currentWork, entry.timePointId)}」`,
    ),
  ];
  const selectedPoint = node.timePointId ? timeNodeById(currentWork, node.timePointId) : null;
  const jumpToReference = (span: NarrativeSpan) => session.openWritingAt(span.from);
  const toggleRefEditor = () => {
    if (!refEditorOpen) {
      setDraftFrom(null);
      setDraftTo(null);
      setRangeMode(false);
    }
    setRefEditorOpen((open) => !open);
  };
  const pickChapter = (
    title: string,
    current: NarrativePoint | null,
    onPick: (point: NarrativePoint) => void,
  ) => openPicker({ kind: "chapter", title, current, onPick });
  const pickTime = (
    title: string,
    current: string | null,
    onPick: (id: string | null) => void,
  ) => openPicker({ kind: "time", title, current, onPick });
  return (
    <aside className="rounded-2xl border border-[#dfd5ca] bg-[#fffdf9] p-5 shadow-[0_5px_18px_rgba(73,58,43,0.06)]">
      <div className="flex items-center justify-between"><Kicker className="text-[#a0958a]">节点详情</Kicker><TinyButton onClick={() => onDelete(node)} className="h-7 rounded-lg border border-[#e9caca] px-2 text-[#a66060]">删除</TinyButton></div>
      <input aria-label="节点标题" readOnly={locked} value={node.title} onChange={(event) => { if (locked) return; edit.updateNode(node.id, { title: event.target.value }); }} className="mt-3 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[25px] leading-tight text-[#2d3733] outline-none focus:border-[#d4b277]" />
      {/*
        正文那一框画 live 正看着的那一条「改计划节点正文」（`plan.node.body`，整格 value）。~~从前哪儿都没画~~：落点把人带到这个节点，
        正文框里还是原样，侧栏那一条说的改动屏幕上一个字都没有（10-05 自查查出来的）。规矩同资料卡（作者 10-05：「正文部分要显示正文
        的diff」）：每一格的 diff 画在它平时显示的地方；有 diff 时这一框整块换成只读的红删绿增（照大纲页 `OutlineDiff`），打不进字。
        按 `subject` 认这个节点（`liveValueOf`）。
      */}
      {liveBody !== null ? (
        <LiveHit className="block w-full">
          <div data-live-node-body="" className="mt-4 h-28 w-full overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[#e4ddd5] bg-[#faf8f4] p-3 text-[14px] leading-5 text-[#5f554c]">
            <LiveCharDiff before={liveBody.before} after={liveBody.after} />
          </div>
        </LiveHit>
      ) : (
      <textarea aria-label="节点正文" readOnly={locked} value={node.body} onChange={(event) => { if (locked) return; edit.updateNode(node.id, { body: event.target.value }); }} className="mt-4 h-28 w-full resize-none rounded-lg border border-[#e4ddd5] bg-[#faf8f4] p-3 text-[14px] leading-5 text-[#5f554c] outline-none focus:border-[#c69745]" placeholder="补充这个节点要表达的安排……" />
      )}
      <Rule className="my-5 text-[#d8cfc4]" />
      <div className="space-y-4 text-[13px]">
        {/* 0 条就整条不渲染：一个写着「计划检查 · 0」的空壳，是让作者每次都
            确认一遍没事，那不是提示，那是噪音。折起来和摊开是同一样东西的两个
            状态，所以共用提示卡那套琥珀色。 */}
        {planChecks.length > 0 && (
          <div className="rounded-xl border border-[#ecd8bd] bg-[#fff8e8]">
            <button
              type="button"
              aria-expanded={checksOpen}
              onClick={() => setChecksOpen((open) => !open)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-[12px] text-[#8b6c42]"
            >
              <span>计划检查 · {planChecks.length}</span>
              {/* 「可以展开」不另写字：箭头加 aria-expanded 已经说完了。 */}
              <Chevron open={checksOpen} className="text-[#aa9a89]" />
            </button>
            {checksOpen && <div className="space-y-2 px-3 pb-3">{planChecks.map((check, index) => <p key={`${index}-${check}`} data-testid="plan-check" className="text-[12px] leading-4 text-[#8b6c42]">{check}</p>)}</div>}
          </div>
        )}
        <div><div className="mb-1 text-[#a0958a]">所属线</div><div className="font-medium text-[#504840]">{currentWork.lines.find((line) => line.id === node.lineId)?.title}</div></div>
        <div><div className="mb-1 text-[#a0958a]">{node.textRefs.length >= 2 ? "默认对应时间" : "对应时间"}</div><button type="button" aria-label="对应时间" onClick={() => { if (locked) return; pickTime("选择对应时间", node.timePointId, (id) => edit.updateNode(node.id, { timePointId: id })); }} className="flex w-full items-center gap-2 rounded-lg border border-[#e4ddd5] bg-white px-2.5 py-2 text-left text-[13px] text-[#504840] transition hover:border-[#c69745]"><span className="min-w-0 flex-1 truncate">{node.timePointId ? timeTitle(currentWork, node.timePointId) : "未指定 · 初始"}</span><Chevron className="text-[#a79b8d]" /></button>{!node.timePointId && resolvedTime?.derived && <div className="mt-1 text-[12px] text-[#a0958a]">拆解时间范围：{outlineTimeLabel(currentWork, node)}</div>}</div>
        <div>
          <div className="mb-1 flex items-center justify-between"><div className="text-[#a0958a]">对应正文{refs.derived && <span className="ml-1 text-[12px] opacity-70">· 来自拆解</span>}</div><button type="button" onClick={toggleRefEditor} className="text-[#9a5a00]">＋ 添加</button></div>
          {/*
            live 正看着的那一条要是改这个节点的对应正文（`plan.node.ref.*`，作者 10-05），画在这一块里——它平时显示的地方（live-fields
            那一单定的规矩）：加的那一段在它排到的位置画一行绿影（加的都排在最后，`liveTarget.ts` 的 `slotsOf`）；删的那一行罩红、
            说「要删掉」；改的那一行，起止那一格原地画前 → 后的逐字 diff。改的格不在这一行上（只有一段时这一行不摆对应时间），补一句
            「改动」（`liveChangedLabel`）。只画节点**自己**的那几段：「来自拆解」那几段是下层节点的，不是这一条说的事。
          */}
          <div data-text-refs="" className="flex flex-col gap-2">{ghostsAfter(refShadow, null).map((ghost, at) => <LiveGhostRow key={`ref-head-${at}`} ghost={ghost} indent="" />)}{refs.spans.map((span, index) => { const own = refs.derived ? undefined : node.textRefs[index]; const mark = own === undefined ? undefined : refShadow.rows[own.id]; const markLabel = liveMarkLabel(mark) ?? liveChangedLabel(mark, node.textRefs.length >= 2 ? ["span", "timePointId"] : ["span"]); return <Fragment key={`${span.from.chapterId}-${span.from.beatId}-${index}`}><div data-text-ref={own?.id} data-live-mark={mark?.of} className={`flex items-center gap-2 rounded-xl border border-[#eee6dd] px-2.5 py-2 ${mark !== undefined ? liveMarkClass(mark) : "bg-[#fcfaf6]"} ${refs.derived ? "opacity-60" : ""}`}><Tag tone="paper" className={`min-w-0 flex-1 ${mark?.of === "changed" ? "whitespace-normal" : "truncate"}`}><span className="mr-1 opacity-60">{index + 1}.</span><LiveCell mark={mark} field="span">{spanLabel(currentWork, span)}</LiveCell>{markLabel !== undefined && <span className="ml-1.5 rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">{markLabel}</span>}</Tag><button type="button" aria-label={`跳转到第 ${index + 1} 处对应正文`} onClick={() => jumpToReference(span)} className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-[#e4ddd5] bg-white text-[#9a5a00] transition hover:border-[#c69745] hover:bg-[#fff6e7]"><Glyph name="arrow" /></button><span className="flex shrink-0 items-center gap-1">{node.textRefs.length >= 2 && node.textRefs[index] && <button type="button" aria-label={`第 ${index + 1} 处对应时间`} onClick={() => { if (locked) return; pickTime(`选择第 ${index + 1} 处的对应时间`, node.textRefs[index].timePointId, (id) => edit.updateTextRef(node.id, node.textRefs[index].id, { timePointId: id })); }} className="max-w-[128px] truncate rounded border border-[#e4ddd5] bg-white px-1.5 py-1 text-[12px] text-[#8d8176] transition hover:border-[#c69745]"><LiveCell mark={mark} field="timePointId">{node.textRefs[index].timePointId ? timeTitle(currentWork, node.textRefs[index].timePointId) : `${timeTitle(currentWork, timeAt(currentWork, node, node.textRefs[index]))}（继承）`}</LiveCell></button>}{!refs.derived && node.textRefs[index] && <button type="button" aria-label={`删除第 ${index + 1} 处对应正文`} onClick={() => { if (locked) return; edit.removeTextRef(node.id, node.textRefs[index].id); }} className="grid h-7 w-7 place-items-center rounded-lg text-[#a66060] hover:bg-[#f8e8e8]">×</button>}</span></div>{own !== undefined && ghostsAfter(refShadow, own.id).map((ghost, at) => <LiveGhostRow key={`ref-${own.id}-${at}`} ghost={ghost} indent="" />)}</Fragment>; })}{refs.spans.length === 0 && <span className="text-[#a0958a]">尚未对应正文</span>}</div>
          {refEditorOpen && (
            <div className="mt-3 space-y-2 rounded-xl border border-[#e4ddd5] bg-[#faf8f4] p-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[#a0958a]">新增一处对应正文</span>
                {/* 绝大多数对应正文落在一处，所以单点是默认；跨段落是要
                    主动说出口的例外。 */}
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[#8d8176]">
                  <input
                    type="checkbox"
                    checked={rangeMode}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setRangeMode(on);
                      // 打开范围时终点先跟随起点；收起时把终点丢掉，
                      // 免得一个看不见的旧值悄悄决定了结果。
                      setDraftTo(on ? draftTo ?? draftFrom : null);
                    }}
                    className="accent-[#b87819]"
                  />
                  选取范围
                </label>
              </div>

              {(rangeMode
                ? ([
                    ["起点", draftFrom, (point: NarrativePoint) => { setDraftFrom(point); if (!draftTo) setDraftTo(point); }],
                    ["终点", draftTo, (point: NarrativePoint) => setDraftTo(point)],
                  ] as const)
                : ([["位置", draftFrom, (point: NarrativePoint) => setDraftFrom(point)]] as const)
              ).map(([label, value, onPick]) => (
                <button
                  type="button"
                  key={label}
                  aria-label={`选择对应正文${label}`}
                  onClick={() => pickChapter(`选择对应正文${label}`, value, onPick)}
                  className="flex w-full items-center gap-2 rounded-lg border border-[#e4ddd5] bg-white px-3 py-2 text-left text-[13px] transition hover:border-[#c69745]"
                >
                  <span className="shrink-0 text-[#a0958a]">{label}</span>
                  <span className={`min-w-0 flex-1 truncate ${value ? "text-[#504840]" : "text-[#b0a498]"}`}>
                    {value ? spanLabel(currentWork, { from: value, to: value }) : "选择章节或节拍"}
                  </span>
                  <Chevron className="text-[#a79b8d]" />
                </button>
              ))}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={toggleRefEditor}
                  className="rounded-lg border border-[#ded4c9] bg-white px-3 py-2 text-[12px] text-[#756b62] transition hover:border-[#c69745]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!draftFrom || (rangeMode && !draftTo)}
                  onClick={() => {
                    if (locked) return;
                    if (!draftFrom) return;
                    edit.addTextRef(node.id, {
                      from: draftFrom,
                      to: rangeMode ? draftTo ?? draftFrom : draftFrom,
                    });
                    setRefEditorOpen(false);
                  }}
                  className="flex-1 rounded-lg bg-[#172c2a] py-2 text-[12px] text-[#f6e7b0] disabled:opacity-40"
                >
                  添加对应正文
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {selectedPoint && <div className="mt-5 rounded-xl bg-[#f6f0e4] p-3"><div className="flex items-center gap-2 text-[13px] font-medium text-[#76552a]"><Glyph name="clock" />{selectedPoint.title}</div><p className="mt-1 text-[12px] leading-4 text-[#8d7962]">{selectedPoint.description}</p></div>}
    </aside>
  );
}

/**
 * 删这一条故事线之前，先把代价摆到作者眼前。
 *
 * 版式照删章那一处（`VolumesWorkbench` 的 `confirmDeleteChapter`）：标题、空行、
 * 「会受影响：」、缩进两格的那几行数、空行、一句收尾。
 *
 * **这里只念两个数，而且 0 的那一行不印——和删章那处正好相反。** 删线模型现在
 * 只含真实级联的两级；节拍与协作脉络没有通到故事线的路径，压根不在回包里。剩下两
 * 个数是一条链上的两级：节点没了，挂在节点身上的那些对应才跟着没。节点是
 *   0 的时候对应必然也是 0，两行一起印等于把同一句话说两遍。删章那四个数是四种互
 *   相独立的后果，所以那边 0 也有信息量，这边没有。
 *
 * 两个数都是 0（空线）就明说这一句，别留一个「会受影响：」下面空着。
 *
 * `impact` 是 `null` 表示这一次没能算出来（预检读失败）。**不许当成 0 放行，也不
 * 拦住不让删**——摆确认，在这一格里明说这次没算出来，同 `confirmDeleteChapter`。
 */
function confirmDeleteLine(
  title: string,
  impact: StoryLineDeleteImpact | null,
): boolean {
  const counted =
    impact === null
      ? null
      : [
          impact.planNodes > 0
            ? `  ${impact.planNodes} 个计划节点会跟着删掉`
            : null,
          impact.textRefs > 0 ? `  ${impact.textRefs} 处对应正文会消失` : null,
        ].filter((line): line is string => line !== null);
  const affected =
    counted === null
      ? ["  这次没能算出来会带走多少东西。"]
      : counted.length === 0
        ? ["  这条线上还没有节点。"]
        : counted;
  return window.confirm(
    [
      `删除「${title}」？`,
      "",
      "会受影响：",
      ...affected,
      "",
      "正文本身不删，消失的是节点与正文之间的那条对应。",
    ].join("\n"),
  );
}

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
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragSlot, setDragSlot] = useState<number | null>(null);
  const [dragPreview, setDragPreview] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const focusNode = session.planFocusId ? nodeById(currentWork, session.planFocusId) : undefined;
  /**
   * 「现在在哪条线上」只有一个来源：会话（AC9）。
   *
   * 这里原本另有一份 `lineFilter`，只在挂载时拿 `session.lineId` 起个头。两处
   * 切线的地方（线的胶囊、`selectFromTree`）一直是两个 setter 成对调的，所以它
   * 看着像同一件事——直到**这一波多出了第三个切线的人**：走引导建线的
   * `createStoryLine` 只调得到会话那一份，计划页那一份留在 `null`，于是线建成
   * 了、`insert` 照旧一个请求都不发。**同步一份新状态治的是这一个入口，删掉
   * 那份状态治的是往后每一个入口**，所以删。
   */
  const activeLineId = focusNode?.lineId ?? session.lineId;
  /**
   * 左栏那排胶囊现在还管一件事：**下面只列哪一条线**（作者 2026-09-09）。
   * `null` 就是那颗「全部」，一条不滤。
   *
   * **这是左栏自己的一份状态，不是 `session.lineId` 换了含义。** 会话那一份回答的
   * 是「作者正在排哪条线」——中间那一栏、面包屑、插入位发不发请求，全挂在它身上；
   * 这一份回答的是「左边这棵树现在收到多窄」。把过滤搭在 `lineId` 上，等于让「我
   * 只想看这一条」顺手改掉了「我正在排哪一条」。
   *
   * 生效条件里多一句 `railFilter === activeLineId`，不是把两份状态又粘回一起，是
   * **过滤只跟着作者走**：点胶囊两样一起动，所以平时它们本来就相等；会分家只有两
   * 种时候——新建了一条线（`createStoryLine` 当场把 `lineId` 指过去）、和刚删掉了
   * 被滤住的那一条（落到接任的那条线上）。这两种时候过滤必须自己松开，否则作者刚
   * 建的线不在屏幕上，而他按的是「新建故事线」。
   */
  const [railFilter, setRailFilter] = useState<string | null>(null);
  const railLineId = railFilter === activeLineId ? railFilter : null;
  const shownLines =
    railLineId === null
      ? currentWork.lines
      : currentWork.lines.filter((line) => line.id === railLineId);
  /**
   * 胶囊的三种样子。深色那一件是**过滤选中**——一排胶囊里只该有一件深的，否则
   * 「全部」和「就这一条」在屏幕上长得一样。
   *
   * 中间那一件是「全部」时给当前这条线留的一道细环：不滤的时候没有深色胶囊说话
   * 了，而「中间那栏正在排哪条线」这件事不能因此从屏幕上消失。
   */
  const capsuleTone = (lineId: string | null): string => {
    if (railLineId === lineId) return "bg-[#172c2a] text-[#f6e7b0] shadow-sm";
    if (lineId !== null && railLineId === null && activeLineId === lineId)
      return "bg-white text-[#756b62] ring-2 ring-[#c8b9a8]";
    return "bg-white text-[#756b62] ring-1 ring-[#e4ddd5] hover:ring-[#c8b9a8]";
  };
  /**
   * 线那一栏该画的影子（提议卡 fe-newkinds：故事线四类）。**同一份算法**（`liveShadow.ts`），和章树、大纲页那几处一样：原位的胶囊
   * 罩红 / 改名逐字，新位置插一颗绿影胶囊。
   */
  const lineShadow = liveShadowOf(session.liveLayers, { in: "storyLines" }, (id) =>
    currentWork.lines.find((one) => one.id === id)?.title,
  );
  const goToLine = (lineId: string) => {
    session.setLineId(lineId);
    session.setPlanFocus(null);
    session.setNodeId(rootNodesOf(currentWork, lineId)[0]?.id ?? null);
  };
  /**
   * 渲染边界。`activeLineId` 是 null 就是「这个包还没有线」（会话交出来的 `lineId` 只在这时是 null，见
   * `SessionState` 里它的派生），而读这一半照旧要一个 id：`rootNodesOf` 拿一个没有线认领的 id 回来就是空的。
   * 写那一半不能照办 —— 见 `insert`。
   *
   * 2026-10-04 起 null 的时候中间那一栏整个不画（作者：「没有添加故事线的时候，不要显示中间的故事线层次」），
   * 这几样算出来也没人用；留着是因为它们不分支，比拆成两半好读。
   */
  const shownLineId = activeLineId ?? "";
  const currentNodes = focusNode ? childrenOf(currentWork, focusNode) : rootNodesOf(currentWork, shownLineId);
  const layers = ancestorLayers(currentWork, focusNode, shownLineId);
  const selectedNode = nodeById(currentWork, session.nodeId ?? "") ?? currentNodes[0] ?? focusNode;
  const confirmDelete = (node: PlanNode) => {
    if (planLocked) return;
    if (window.confirm(`删除「${node.title}」及其全部子节点？`)) session.deletePlanNode(node.id);
  };
  /**
   * 删线走的是**带预检的那条路**：先问后端这一刀会带走多少东西，拿到数再摆确认。
   * 数是后端那两条 `ON DELETE CASCADE` 说了算的，这一端自己数一遍就是把同一条规矩
   * 抄成两份——理由写在 `fetchStoryLineDeleteImpact` 头上。
   *
   * 落在哪条线上由会话那边一并安排（见 `session.deleteStoryLine`）；左栏的过滤不
   * 用在这里收，`railLineId` 那一句自己会松开。
   */
  const deleteLine = (line: { id: string; title: string }) => {
    if (planLocked) return;
    void session.deleteStoryLine(line.id, (impact) =>
      confirmDeleteLine(line.title, impact),
    );
  };
  const selectNode = (node: PlanNode) => session.setNodeId(node.id);
  /**
   * 画着影子的时候这一页一个字都写不出去（L5）。
   *
   * **判据只有 `session.liveLocked` 一个**，同创作页那棵树（`VariantAWrite` 的
   * `treeLocked`）——不在这里另立一份「计划页是不是只读」，两份说法迟早分家。
   *
   * 闸放在每一个写入口的处理器里，不是靠外面罩一层 `pointer-events-none`：
   * 「看起来灰了」不是锁住了（`implement.md` §7）。
   */
  const planLocked = session.liveLocked;
  /** 这一行现在叫什么。绿影上挪来的那一行照书里这一份走，不从提议里另抄。 */
  const nodeNameOf = (id: string): string | undefined => nodeById(currentWork, id)?.title;
  /** 某一根脉络**顶层**那一组的影子。顶层最前那一行绿影只有这里问得到——它前面没有真行。 */
  const rootShadowOf = (lineId: string) =>
    liveShadowOf(session.liveLayers, { in: "planNodes", lineId, parentId: null }, nodeNameOf);
  const goToLayer = (node?: PlanNode) => {
    if (node) {
      session.setPlanFocus(node.parentId);
      session.setNodeId(node.id);
      return;
    }
    const roots = rootNodesOf(currentWork, shownLineId);
    session.setPlanFocus(null);
    session.setNodeId(roots[0]?.id ?? null);
  };
  const drill = (node: PlanNode) => { if (planLocked) return; if (session.planFocusId !== null && node.id === session.planFocusId) { goToLayer(node); return; } session.ensureChildAndDrill(node.id); };
  /**
   * 写入边界。没有故事线时**一个请求都不发**：`""` 不是包里可能存在的 id，后端 `_validate_id` 直接拒，
   * 发出去只会换回一个 404。
   *
   * ~~空包上这个插入位照旧渲染（岔路 E-甲），按下去不发请求，下一步在左边那句引导里。~~ —— 作者 2026-10-04：
   * 「没有添加故事线的时候，不要显示中间的故事线层次，会让人困惑」。E-甲 当时怕的是中栏彻底空白（09-02
   * design §6），可一层按下去什么都不落的架子比空白更难懂：作者看见插入位就会去按。现在没有线时中间
   * 只有一句话（`NO_STORY_LINES_YET`），插入位不画。
   *
   * **这道守卫留着**：屏幕上不画了，不等于没有别的入口——键盘、以后的调用点照样不能发空 `lineId`。
   */
  const insert = (position: number) => {
    if (planLocked) return;
    if (activeLineId === null) return;
    session.insertPlanNode(activeLineId, focusNode?.id ?? null, position);
  };
  const handleDrop = (nodeId: string, position: number) => { if (planLocked) return; session.reorderPlanNode(nodeId, position); setDraggingId(null); setDragSlot(null); setDragPreview(null); };
  useEffect(() => {
    if (!draggingId) return;
    const handleDragOver = (event: DragEvent) => {
      setDragPreview({ nodeId: draggingId, x: event.clientX, y: event.clientY });
    };
    document.addEventListener("dragover", handleDragOver);
    return () => document.removeEventListener("dragover", handleDragOver);
  }, [draggingId]);
  const dragNode = dragPreview ? nodeById(currentWork, dragPreview.nodeId) : undefined;
  const selectFromTree = (node: PlanNode) => {
    session.setLineId(node.lineId);
    session.setPlanFocus(node.parentId);
    session.setNodeId(node.id);
  };

  /**
   * 「我正写的这一段，对应哪个计划节点」——树里常驻高亮的就是它。
   *
   * The app already decided this when it worked out 此刻, so this reads that
   * decision rather than taking a second one.
   *
   * 在这里算一次再往下传，不在 `NodeTree` 里按节点算：`planNodeAtCaret` 每次
   * 都要走一遍全书，按节点算就是 O(节点数) 次全书遍历。
   *
   * 只认 `one`。`several` 是「两个节点覆盖了这一段、却对它发生在什么时候各执
   * 一词」——那没有一个可以高亮的答案，两行都点亮等于替作者把分歧说成了共识。
   * `none` 同理：没有对应的节点，就没有高亮，也不出任何提示。
   *
   * With no chapter there is no 这一段 to find a node for, and `""` is a
   * chapter id nothing covers — the answer comes back `none`, which is right.
   */
  const caretAnswer = planNodeAtCaret(currentWork, {
    chapterId: session.chapterId ?? "",
    beatId: session.beatId,
  });
  const caretNodeId = caretAnswer.kind === "one" ? caretAnswer.nodeId : null;

  return (
    <>
      {/* 换过位置时这一行是网格（`swapRowStyle`）：左栏｜协作栏｜右边那一格，见 `paneSwap.ts`。 */}
      <div style={swapRowStyle(panesSwapped)} className="flex min-h-0 flex-1 overflow-hidden">
      {/*
        底部协作栏浮在这一页上面（`CollabDock.tsx`），不占这里的版面：四格照旧满高。各个滚动区底边多留底栏那么高
        （`--collab-dock-space`），滚到底时最后一项落在底栏上方。

        换过位置时这一块是 `contents`（`swapThroughStyle`）：里面那一视图的左栏和主体直接排进上面那一行的网格。
      */}
      <div ref={centerRef} style={swapThroughStyle(panesSwapped)} {...squeezeProps(centerSqueezed)} className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-[#f7f3ee] ${SQUEEZE_CLASS}`}>{session.planPane === "timeline" ? <TimelineSurface paneRef={fit.ref} paneSqueezed={paneSqueezed} /> : session.planPane === "chronology" ? (
        // 时序图没有左栏：换过位置时整块就是右边那一格。里面那一层是「这一块」（`paneFit.ts`）：工具条、图例按它的宽度折行。
        <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
          <div ref={fit.ref} data-pane-fit="时序图" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>
            <ChronologySurface />
          </div>
        </div>
      ) : session.planPane === "volumes" ? <VolumesSurface documentMode={chapterDocumentMode} paneRef={fit.ref} paneSqueezed={paneSqueezed} /> : isOutlineProto() ? (
        /*
          大纲原型（作者 10-06，`outline/OutlineWorkbench.tsx`）：「故事线」这一格换成竖向的多层大纲，左栏只剩线的胶囊和建线框，中间那排横向
          「当前层」卡片取消，详情栏照旧是 `PlanDetails`（写入口换成页面内存里那一份）。外面这一层框（换位置、挤窄、底栏留白）照原样给它。
        */
        <OutlineWorkbench
          renderDetails={({ work, node, edit, onDelete }) => <PlanDetails currentWork={work} node={node} edit={edit} onDelete={onDelete} />}
          frame={({ rail, pane }) => (
            // 左栏只剩胶囊和建线框，收到 208（原来那棵节点树要 272），省下来的宽度给大纲。
            <div style={swapThroughStyle(panesSwapped)} className="grid min-h-0 flex-1 grid-cols-[208px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden">
              <aside aria-label="故事线" data-float-rail="" style={swapPlaceStyle("rail", panesSwapped, 208)} className="min-h-0 overflow-y-auto border-r border-[#ded5cb] bg-[#f4f0ea] px-4 pt-5 pb-[calc(1.25rem+var(--collab-dock-space,0px))]">{rail}</aside>
              <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
                <div ref={fit.ref} data-pane-fit="故事线" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>{pane}</div>
              </div>
            </div>
          )}
        />
      ) : <><div style={swapThroughStyle(panesSwapped)} className="grid min-h-0 flex-1 grid-cols-[272px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden">
      {/* 故事线那一条左栏：换过位置时留在最左边（网格里 `rail` 那一格，宽照旧 272）。 */}
      <aside aria-label="故事线" data-float-rail="" style={swapPlaceStyle("rail", panesSwapped, 272)} className="min-h-0 overflow-y-auto border-r border-[#ded5cb] bg-[#f4f0ea] px-4 pt-5 pb-[calc(1.25rem+var(--collab-dock-space,0px))]"><div className="mb-4 flex flex-wrap items-center gap-2"><Kicker className="mr-1 text-[#a0958a]">线</Kicker>
      {/* 「全部」摆在最左边，**不带颜色点**（作者 2026-09-09 的原话）：点是「这是哪
          一条线」的记号，给它一个点，它就成了名单上的第 N+1 条线。 */}
      <button type="button" aria-pressed={railLineId === null} onClick={() => setRailFilter(null)} className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] transition ${capsuleTone(null)}`}>全部</button>
      {/* 排在最前面的绿影（`afterId` 为 null）：摆在「全部」后面、第一条线前面。 */}
      {ghostsAfter(lineShadow, null).map((ghost, at) => <LiveGhostCapsule key={`line-ghost-front-${at}`} ghost={ghost} />)}
      {currentWork.lines.map((line) => {
        const mark = lineShadow.rows[line.id];
        /* 有影子时换掉胶囊自己的底色和描边（两套底色摆在一个元素上，谁赢由样式表的先后说了算，不由这里说）。 */
        return <Fragment key={line.id}><button type="button" data-live-mark={mark?.of} aria-pressed={railLineId === line.id} onClick={() => { setRailFilter(line.id); goToLine(line.id); }} className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] transition ${mark === undefined ? capsuleTone(line.id) : `${liveMarkClass(mark)} text-[#756b62]`}`}><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: line.color }} /><LiveName mark={mark} title={line.title} />{liveMarkLabel(mark) !== undefined && <span className="rounded bg-white/70 px-1 text-[11px] text-[#7d7268]">{liveMarkLabel(mark)}</span>}</button>{ghostsAfter(lineShadow, line.id).map((ghost, at) => <LiveGhostCapsule key={`line-ghost-${line.id}-${at}`} ghost={ghost} />)}</Fragment>;
      })}</div>
      {/* 建线的常驻入口（AC3）。同一个控件也摆在空包的结构树里，见 `Onboarding.tsx`。 */}
      <NewStoryLineField className="mb-4" />
      {shownLines.map((line) => <section key={line.id} className="mb-7"><div className="group mb-2.5 flex items-center gap-2 px-1 text-[13px] font-semibold text-[#504840]"><span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: line.color }} /><span className="min-w-0 truncate">{line.title}</span><span className="text-[11px] font-normal text-[#aaa095]">{currentWork.nodes.filter((node) => node.lineId === line.id).length}</span>
      {/* 删线摆在标题这一行的**末尾**，不摆在上面那颗胶囊上（作者 2026-09-09 指的是
          「左侧栏故事线标题旁」）。胶囊那一排现在是过滤器，把删混进去，一次滑过去
          点过滤就可能删掉一条线。平时淡着，指到这一行才实。 */}
      <button type="button" aria-label={`删除故事线「${line.title}」`} onClick={() => deleteLine(line)} className="ml-auto grid h-5 w-5 shrink-0 place-items-center rounded-md text-[#bdb2a6] opacity-0 transition hover:bg-white hover:text-[#a03c2e] focus-visible:opacity-100 group-hover:opacity-100"><Glyph name="close" /></button></div>{ghostsAfter(rootShadowOf(line.id), null).map((ghost, at) => <LiveGhostRow key={`root-ghost-${at}`} ghost={ghost} indent="" />)}{rootNodesOf(currentWork, line.id).map((node) => <NodeTree key={node.id} node={node} caretNodeId={caretNodeId} onSelect={selectFromTree} />)}</section>)}</aside>
      {/*
        主列 + 详情这一组是「这一块」（`paneFit.ts`）：没换时它是上面那个网格的第二列（左栏 272 后面剩下的），换过时它填满右边那一格。
        按它自己的宽度摆（容器查询，不按窗口）：放得下就主列 + 详情并排（≥ `STORY_LINE_SIDE_BY_SIDE_WIDTH`），放不下**详情排到主列
        下面**。~~主列最少 420、放不下就横向滚~~（作者 2026-10-01：「没有考虑过被压缩到较小比例的情况」——拖窄了整块横着滚，详情滚出
        视野）。

        排到下面而不是「点开一条盖在主列上、左上 ← 回去」：后一种点一下节点主列就整个不见了，要改的那一层、它的上下文、插入位都得点 ← 才
        回得来；而作者在窄栏里常做的正是「点一个节点、改一个字段、再点下一个」。上下排两样一直都在眼前。主列按内容高、最多占一半多一点
        （`max-h-[55%]`，长了自己滚），详情拿剩下的、自己滚——选中一个节点，详情的头几格（标题、正文）当场就在屏幕上，不用往下找。
      */}
      <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
      <div ref={fit.ref} data-pane-fit="故事线" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>
      {/*
        一条故事线都没有：中间不画节点层次（面包屑、当前层、插入位），右边的节点详情也不画，整块只有一句话说下一步
        （作者 2026-10-04：「没有添加故事线的时候，不要显示中间的故事线层次，会让人困惑」）。建出第一条线，会话把
        `lineId` 指过去，这一块当场换成下面那一组，和有线时一模一样。
      */}
      {activeLineId === null ? (
      <div className="min-h-0 flex-1 overflow-y-auto bg-[#f8f5f0] px-4 pt-4 pb-[calc(1.25rem+var(--collab-dock-space,0px))] @min-[480px]:px-6 @min-[480px]:pt-5">
        <p className="max-w-[520px] rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 px-5 py-4 text-[13px] leading-6 text-[#8a7f74]">{NO_STORY_LINES_YET}</p>
      </div>
      ) : (
      <div className="flex min-h-0 flex-1 flex-col @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_348px] @min-[700px]:grid-rows-[minmax(0,1fr)]">
      <main className="max-h-[55%] min-h-0 min-w-0 shrink-0 overflow-y-auto border-b border-[#e0d7ce] bg-[#f8f5f0] px-4 pt-4 pb-4 @min-[480px]:px-6 @min-[480px]:pt-5 @min-[700px]:max-h-none @min-[700px]:border-r @min-[700px]:border-b-0 @min-[700px]:pb-[calc(1.25rem+var(--collab-dock-space,0px))]"><PlanBreadcrumb currentWork={currentWork} lineId={shownLineId} focusNode={focusNode} onLine={() => goToLayer()} onNode={(node) => goToLayer(node)} />{layers.map((layer) => <div key={layer.id} data-testid="ancestor-layer" className="mb-3 rounded-2xl border border-[#e6ddd3] bg-[#f1ece6] px-3 pb-1 pt-3 shadow-[0_3px_12px_rgba(73,58,43,0.03)] @min-[480px]:px-4"><div className="flex items-center justify-between"><div className="text-[13px] text-[#8a7f74]">{layer.title}</div><span className="rounded-full bg-[#e8e0d7] px-2 py-1 text-[11px] text-[#a29589]">参考与导航</span></div><NodeChain currentWork={currentWork} nodes={layer.nodes} context ownerId={layer.id} selectedId={layer.id} onSelect={(node) => goToLayer(node)} onDrill={(node) => { if (node.id === layer.id) goToLayer(node); else session.ensureChildAndDrill(node.id); }} /></div>)}<section className="rounded-2xl border border-[#e5ddd4] bg-[#fffdf9] p-3 shadow-[0_5px_18px_rgba(73,58,43,0.05)] @min-[480px]:p-4"><div className="mb-2 flex items-end justify-between gap-2"><div><Kicker className="text-[#a0958a]">当前层</Kicker><div className="mt-1 text-[14px] font-medium text-[#4f4842]">{focusNode ? `${focusNode.title}的拆解` : `${currentWork.lines.find((line) => line.id === activeLineId)?.title ?? "故事线"} · 根层`}</div></div><div className="rounded-full bg-[#f3eee7] px-2.5 py-1 text-[12px] text-[#aa9e93]">{currentNodes.length} 个节点</div></div>
      {/* ~~岔路 E-甲 的后半句：「这个包还没有故事线，插入位按下去不会有节点落下来。先在左边〔新建故事线〕建一条。」
          插入位照旧渲染、按下去一个请求都不发，所以屏幕上得说清楚为什么什么都没发生。~~ —— 作者 2026-10-04 推翻
          （「没有添加故事线的时候，不要显示中间的故事线层次，会让人困惑」）：没有线时这一组整个不画，换成上面那
          一句 `NO_STORY_LINES_YET`；走到这里就一定有线，这句话没有可说的时候了。 */}
      <NodeChain currentWork={currentWork} nodes={currentNodes} shadow={liveShadowOf(session.liveLayers, { in: "planNodes", lineId: shownLineId, parentId: focusNode?.id ?? null }, nodeNameOf)} selectedId={session.nodeId} onSelect={selectNode} onDrill={drill} onDelete={confirmDelete} onInsert={insert} draggingId={draggingId} dragSlot={dragSlot} onDragSlot={setDragSlot} onDrop={handleDrop} onDragStart={(node) => { setDraggingId(node.id); setDragSlot(null); }} onDragEnd={() => { setDraggingId(null); setDragSlot(null); setDragPreview(null); }} /></section></main>
      <div data-plan-details="" className="min-h-0 flex-1 overflow-y-auto bg-[#f3eee8] px-3 pt-4 pb-[calc(1.25rem+var(--collab-dock-space,0px))] @min-[480px]:px-5 @min-[480px]:pt-5">{selectedNode ? <PlanDetails currentWork={currentWork} node={selectedNode} onDelete={confirmDelete} /> : <div className="rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 p-6 text-[13px] text-[#a0958a]">先在线上添加一个节点。</div>}</div>
      </div>
      )}
      </div>
      </div>
      </div></>}</div>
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
      {dragPreview && dragNode && createPortal(
        <div
          aria-hidden="true"
          data-testid="outline-drag-preview"
          className={`pointer-events-none fixed ${LAYER.drag} w-[188px] rounded-xl border border-[#d2a25b]/70 bg-[#fffaf0]/85 px-3 py-2.5 shadow-[0_10px_26px_rgba(73,58,43,0.16)] backdrop-blur-sm`}
          style={{ left: dragPreview.x + 16, top: dragPreview.y + 16 }}
        >
          <div className="animate-[outline-drag-float_700ms_ease-in-out_infinite_alternate]">
            <div className="text-[12px] font-semibold tracking-[0.08em] text-[#a29487]">{nodeNumber(currentWork, dragNode.id)}</div>
            <div className="mt-0.5 truncate text-[14px] font-medium text-[#403a35]">{dragNode.title || "未命名节点"}</div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The one place a concept's deletion is put to the author. Deleting a concept
 * takes its relations with it, so the count has to be said out loud wherever
 * the author can trigger it — the card and the list must not be able to drift
 * into telling different stories about the same cascade.
 */
function confirmDeleteConcept(currentWork: Work, concept: Concept): boolean {
  const related = relationsOf(currentWork, concept.id);
  const also = related.length > 0 ? `将同时失效 ${related.length} 条关系。` : "";
  return window.confirm(`删除「${concept.title}」？${also}`);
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
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <input
                aria-label="设定类型"
                readOnly={locked}
                value={concept.type}
                onChange={(event) => {
                  if (locked) return;
                  session.updateConcept(concept.id, { type: event.target.value });
                }}
                className="w-28 rounded-full bg-emerald-700/10 px-3 py-1 text-center text-[12px] font-medium text-emerald-800 outline-none focus:bg-emerald-700/15"
              />
              <input
                aria-label="设定标题"
                readOnly={locked}
                value={concept.title}
                onChange={(event) => {
                  if (locked) return;
                  session.updateConcept(concept.id, { title: event.target.value });
                }}
                className="mt-3 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:border-[#d4b277] @max-[399px]:text-[30px]"
              />
            </div>
          </div>
        }
      />

      {/* 标注 6：关系区搬进侧边栏，卡片这里不再画 —— 否则同一份关系会在卡片和
          侧边栏里各出现一次。 */}
    </>
  );
}

/**
 * A relation, and its two ends. Everything below the heading is the same
 * `TensedEditor` a concept renders — the author learns it once.
 */
const SETTING_VIEWS: { id: SettingView; label: string }[] = [
  { id: "concept", label: "概念" },
  { id: "relation", label: "关系" },
  { id: "now", label: "此刻" },
];

const NOW_GROUPS = [
  { state: "active" as const, label: "成立" },
  { state: "not-yet" as const, label: "尚未出现" },
  { state: "ended" as const, label: "已不成立" },
];

/**
 * The setting list, in whichever of three ways the author asked for it.
 *
 * 「此刻」 is the one that could not be had before: it answers "what does the
 * model see when I write here", which today can only be guessed at by opening
 * cards one at a time.
 */
function SettingList({ currentWork, query }: { currentWork: Work; query: string }) {
  const session = useSession();
  const at = session.worldTimeId;
  const [sortBy, setSortBy] = useState<"title" | "type" | "entrance">("title");
  const byType = sortBy === "type";
  const [shut, setShut] = useState<Set<string>>(new Set());
  const toggleType = (type: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });

  const hit = (text: string) => text.includes(query);
  const concepts = currentWork.concepts.filter((card) =>
    hit(`${card.title}${card.type}${card.description}`),
  );
  /*
    **提议新建的那几张卡，和真实那一列摆在一起排。**

    口径由 CONTROL 2026-09-20 定：「绿影摆在『这张卡采纳之后会出现的那个位置』——跟着
    当前那一档排序走」。~~按分类那一组的末尾~~ 那一版的前提是错的：这一页有**三档排序**
    （下面那个 `sortBy`），「那一分类那一组」只在 `type` 那一档存在，而缺省是按标题。

    **做法是「和真实那一列跑同一个比较器」，不是照排序再写一份摆放规则**：下面三档各自
    怎么排一个字没改，只是喂进去的那一列多了几行。两份规则迟早分岔，而分岔的样子正是
    作者采纳完发现卡跳到别处。

    **两处边角就是这么定下来的，不是另外挑的**（判据写在 `setting-ghost.test.tsx`）：

    - **按登场时间**：新卡两头都不设限（`existsFrom` 为 `null`）→ `pointRank` 算它是
      「初始」，和其余初始那几张同一档；**排在那一档的末尾**。
    - **按标题**：标题和某张已有的卡一样 → **排在它后面**。

    两条都不是偏好，是**采纳之后真会发生的事**：新卡是 `push` 进 `concepts` 的，而三档
    用的 `Array.prototype.sort` 都是稳定排序——同键时后进来的排在后面。这里把绿影**接在
    真实那几张的后面**再排，算出来的就是那个位置。
  */
  const conceptGhosts = conceptGhostsOf(session.liveLayers);
  type ConceptRow =
    | { ghost: null; card: Concept }
    | { ghost: LiveConceptGhost; card: null };
  const conceptRows: ConceptRow[] = [
    ...concepts.map((card): ConceptRow => ({ ghost: null, card })),
    ...conceptGhosts.map((ghost): ConceptRow => ({ ghost, card: null })),
  ];
  const rowTitle = (one: ConceptRow) => one.card?.title ?? one.ghost?.title ?? "";
  const rowType = (one: ConceptRow) => one.card?.type ?? one.ghost?.cardType ?? "";
  const rowExistsFrom = (one: ConceptRow) =>
    one.card === null ? one.ghost.existsFrom : one.card.existsFrom;
  /**
   * 设定卡那一行上的记号：改登场退场（几格字段）走列表那一层的影子；改描述（整格 value）不在那一层里，补一个「这一行被原地改了」
   * （`liveValueMarkOf`）。两样都只给底色和「改动」，改的那几格画在卡面上。
   */
  const conceptShadow = liveShadowOf(session.liveLayers, { in: "concepts" }, (id) =>
    currentWork.concepts.find((one) => one.id === id)?.title,
  );
  const conceptMark = (id: string) => conceptShadow.rows[id] ?? liveValueMarkOf(session.liveLayers, id);
  /** 一行：真的那一张走 `row`，提议那一张走绿影那一行。 */
  const conceptRow = (one: ConceptRow) =>
    one.card === null ? (
      <LiveGhostRow
        key={`ghost-${rowTitle(one)}`}
        ghost={{ afterId: null, title: rowTitle(one), moved: false, note: "", faint: one.ghost.faint }}
        indent=""
      />
    ) : (
      row(
        one.card.id,
        one.card.title,
        one.card.type,
        one.card.id === session.conceptId && session.settingView === "concept",
        "bg-[#7aa28f]",
        () => openConcept(one.card!.id),
        () => removeConcept(one.card!),
        conceptMark(one.card.id),
      )
    );
  const relations = currentWork.relations.filter((card) =>
    hit(`${relationLabel(currentWork, card)}${card.description}`),
  );

  const openConcept = (id: string) => {
    session.setConceptId(id);
    session.setSettingView("concept");
  };
  const openRelation = (id: string) => {
    session.setRelationId(id);
    session.setSettingView("relation");
  };

  /*
   * **画着影子的时候删不动**（判据只有 `session.liveLocked` 一个，同别处）。
   *
   * 这两句 2026-09-20 补上。在这之前锁在右栏那颗「删除条目」上，行上这一颗一直是没锁
   * 的——只是那时候屏幕上还有一条上了锁的路，这个洞没人走到。作者把增删搬到行上之后
   * （「移动到已有条目上hover有删除按钮」）**这里成了唯一的入口**，不补就是把原来有的
   * 保护弄丢了。
   *
   * 闸摆在确认框**之前**：先弹框再拦，作者会以为自己删掉了。
   */
  const removeConcept = (card: Concept) => {
    if (session.liveLocked) return;
    if (confirmDeleteConcept(currentWork, card)) session.deleteConcept(card.id);
  };
  // No cascade to warn about: a relation is the thing that goes, and nothing
  // else goes with it.
  const removeRelation = (card: Relation) => {
    if (session.liveLocked) return;
    if (window.confirm(`删除「${relationLabel(currentWork, card)}」？`))
      session.deleteRelation(card.id);
  };

  // 登场时间 orders by when a card comes on stage; 初始 sorts first, which is
  // what an unset 登场时间 means.
  const byEntrance = <T extends { existsFrom: string | null }>(cards: T[]) =>
    [...cards].sort(
      (a, b) => pointRank(currentWork, a.existsFrom) - pointRank(currentWork, b.existsFrom),
    );

  const sortToggle = (session.settingView === "concept" ||
    session.settingView === "relation") && (
    <div className="mb-2 flex items-center justify-end gap-2 px-1 text-[12px] text-[#a0958a]">
      {(
        [
          { id: "title", label: "按标题" },
          { id: "type", label: "按分类" },
          { id: "entrance", label: "按登场时间" },
        ] as const
      )
        .filter(
          (option) =>
            option.id !== "type" || session.settingView === "concept",
        )
        .map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => setSortBy(option.id)}
          className={`rounded px-1.5 py-0.5 transition ${sortBy === option.id ? "bg-white font-medium text-[#5a5149] shadow-sm" : "hover:text-[#5a5149]"}`}
        >
          {option.label}
        </button>
        ))}
    </div>
  );

  /**
   * One card in the list. The row itself is the jump, marked ↗ in the corner
   * it goes to; the way out sits in the opposite corner, far enough from ↗
   * that a slip on the way to opening a card cannot land on deleting it.
   *
   * The delete has to be a sibling of the row rather than a child of it — a
   * button inside a button is not a thing the DOM has.
   */
  const row = (
    key: string,
    label: string,
    hint: string,
    selected: boolean,
    dot: string,
    onClick: () => void,
    remove: () => void,
    /**
     * live 正画着的那一条在这一行上的记号（设定卡那几行给，CONTROL 10-05：「设定卡列表那一行补上『被动了』的底色……和资料那一行一致」）。
     * 改描述、改登场退场都不在这一行上画（那几格在卡面上），所以行上就是底色加一句「改动」（`liveChangedLabel`）。
     */
    mark?: LiveRowMark & LiveFaint,
  ) => (
    <div key={key} className="group relative">
      <button
        type="button"
        onClick={onClick}
        data-setting-row={key}
        data-live-mark={mark?.of}
        /* group-hover, not hover: the two corner marks sit outside this button,
           and the row should not go dark under the pointer that reached them.
           有记号的时候**只给记号那一套**，不叠选中那一套（同章树、节拍那一行）：live 的落点总是选中这一张，两套叠在一起时
           `bg-white` 在样式表里排在后面、盖掉底色，真浏览器里那一行是白的、只剩一圈边（e2e「设定卡」那一条量过）。 */
        className={`flex min-h-[56px] w-full items-start gap-3 rounded-xl py-3 pl-3 pr-9 text-left ${mark !== undefined ? liveMarkClass(mark) : selected ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}
      >
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-[#4d4540]">
            {label}
            {(liveMarkLabel(mark) ?? liveChangedLabel(mark, ["title", "cardType"])) !== undefined && (
              <span className="ml-1.5 rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">
                {liveMarkLabel(mark) ?? liveChangedLabel(mark, ["title", "cardType"])}
              </span>
            )}
          </span>
          {hint && <span className="mt-1 block text-[12px] text-[#a2978d]">{hint}</span>}
        </span>
      </button>
      <Glyph
        name="arrow"
        className="pointer-events-none absolute right-3 top-2.5 text-[#bdb1a5] opacity-0 transition group-hover:opacity-100"
      />
      <button
        type="button"
        aria-label={`删除 ${label}`}
        onClick={remove}
        className="absolute bottom-2 right-2.5 text-[16px] leading-none text-[#a79b90] opacity-0 transition hover:text-[#a66060] focus-visible:opacity-100 group-hover:opacity-100"
      >
        ×
      </button>
    </div>
  );

  if (session.settingView === "relation") {
    return (
      <>
        {sortToggle}
        {(sortBy === "entrance"
          ? byEntrance(relations)
          : [...relations].sort((a, b) =>
              relationLabel(currentWork, a).localeCompare(
                relationLabel(currentWork, b),
                "zh",
              ),
            )
        ).map((card) =>
          row(
            card.id,
            relationLabel(currentWork, card),
            card.type,
            card.id === session.relationId,
            "bg-[#c59a62]",
            () => openRelation(card.id),
            () => removeRelation(card),
          ),
        )}
        {relations.length === 0 && (
          <p className="px-3 py-6 text-[13px] text-[#b0a498]">还没有关系。</p>
        )}
      </>
    );
  }

  if (session.settingView === "now") {
    const cards = [
      ...concepts.map((card) => ({
        id: card.id,
        label: card.title,
        kind: "concept" as const,
        state: project(currentWork, card, at).state,
        range: card,
      })),
      ...relations.map((card) => ({
        id: card.id,
        label: relationLabel(currentWork, card),
        kind: "relation" as const,
        state: project(currentWork, card, at).state,
        range: card,
      })),
    ];
    return (
      <>
        {NOW_GROUPS.map((group) => {
          const inGroup = cards.filter((card) => card.state === group.state);
          return (
            <div key={group.state} className="mb-4">
              <div className="mb-1 flex items-center gap-2 px-3 text-[12px] font-semibold text-[#a0958a]">
                {group.label}
                <span className="font-normal">{inGroup.length}</span>
              </div>
              {inGroup.length === 0 ? (
                <p className="px-3 py-1 text-[12px] text-[#c2b6a9]">（无）</p>
              ) : (
                inGroup.map((card) =>
                  row(
                    `${group.state}-${card.id}`,
                    card.label,
                    group.state === "not-yet" && card.range.existsFrom
                      ? `自「${timeTitle(currentWork, card.range.existsFrom)}」起`
                      : group.state === "ended" && card.range.existsUntil
                        ? `至「${timeTitle(currentWork, card.range.existsUntil)}」止`
                        : "",
                    false,
                    group.state === "active" ? "bg-[#7aa28f]" : "bg-[#c2b6a9]",
                    () =>
                      card.kind === "concept"
                        ? openConcept(card.id)
                        : openRelation(card.id),
                    () =>
                      card.kind === "concept"
                        ? removeConcept(card.range)
                        : removeRelation(card.range),
                  ),
                )
              )}
            </div>
          );
        })}
      </>
    );
  }

  if (byType) {
    const groups = new Map<string, ConceptRow[]>();
    conceptRows.forEach((one) => {
      const held = groups.get(rowType(one)) ?? [];
      held.push(one);
      groups.set(rowType(one), held);
    });
    return (
      <>
        {sortToggle}
        {[...groups.entries()].map(([type, cards]) => (
          <div key={type} className="mb-2">
            <button
              type="button"
              aria-label={`${shut.has(type) ? "展开" : "收起"}分类 ${type}`}
              onClick={() => toggleType(type)}
              className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[13px] font-semibold text-[#8b8177] transition hover:bg-white/60"
            >
              <Caret open={!shut.has(type)} className="text-[#a79b8d]" />
              <span className="min-w-0 flex-1 truncate">{type}</span>
              <span className="text-[12px] font-normal text-[#b0a498]">
                {cards.length}
              </span>
            </button>
            {/* Indented under the type that owns them: this is the only view
                with a heading above the cards, and left-aligning the two made
                the heading read as one more card. */}
            {!shut.has(type) && (
              <div role="group" aria-label={`${type} 条目`} className="pl-4">
                {cards.map((one) => conceptRow(one))}
              </div>
            )}
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      {sortToggle}
      {(sortBy === "entrance"
        ? [...conceptRows].sort(
            (a, b) =>
              pointRank(currentWork, rowExistsFrom(a)) -
              pointRank(currentWork, rowExistsFrom(b)),
          )
        : [...conceptRows].sort((a, b) => rowTitle(a).localeCompare(rowTitle(b), "zh"))
      ).map((one) => conceptRow(one))}
    </>
  );
}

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
  const markLabel = liveMarkLabel(mark);
  /** 画着影子的时候这一栏写不出去。判据同别处——`session.liveLocked`。 */
  const locked = session.liveLocked;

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
              <div className="flex items-center gap-2">
                <input
                  aria-label="关系类型"
                  readOnly={locked}
                  value={relation.type}
                  onChange={(event) => {
                    if (locked) return;
                    session.updateRelation(relation.id, { type: event.target.value });
                  }}
                  className="w-28 rounded-full bg-[#f4b942]/20 px-3 py-1 text-center text-[12px] font-medium text-[#9a5a00] outline-none focus:bg-[#f4b942]/30"
                />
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
              </div>
              <h2 className="mt-3 flex flex-wrap items-baseline gap-2 font-serif text-[30px] font-semibold text-[#2d3733]">
                <button
                  type="button"
                  onClick={() => {
                    session.setConceptId(relation.aId);
                    session.setSettingView("concept");
                  }}
                  className="hover:text-[#9a5a00]"
                >
                  {conceptTitle(currentWork, relation.aId)}
                </button>
                {markLabel !== undefined && (
                  <span className="rounded bg-white/70 px-1.5 text-[12px] font-normal text-[#7c6f63]">
                    {markLabel}
                  </span>
                )}
                <span className="text-[22px] text-[#a79b8d]">
                  {relation.directed ? "→" : "—"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    session.setConceptId(relation.bId);
                    session.setSettingView("concept");
                  }}
                  className="hover:text-[#9a5a00]"
                >
                  {conceptTitle(currentWork, relation.bId)}
                </button>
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
   * 标题那一格今天没有哪一类提议会改（参考资料只有 `material.add` / `material.edit`，后者只收正文和何时参考），照同一个办法接着，
   * 哪天有了不用再补。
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
          <LiveHit className="block w-full">
            <div
              data-live-material-title=""
              className="w-full whitespace-pre-wrap break-words font-serif text-[38px] font-semibold text-[#2d3733] @max-[399px]:text-[30px]"
            >
              <LiveCharDiff before={liveTitle.before} after={liveTitle.after} />
            </div>
          </LiveHit>
        ) : (
        <input
          aria-label="参考资料标题"
          readOnly={locked}
          value={material.title}
          onChange={(event) => {
            if (locked) return;
            session.updateMaterial(material.id, { title: event.target.value });
          }}
          onBlur={commit}
          className="w-full rounded-lg bg-transparent font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:bg-white/70 @max-[399px]:text-[30px]"
        />
        )
      }
      useWhenLabelFor={`material-use-when-${material.id}`}
      useWhen={
        liveUseWhen !== null ? (
          <LiveHit className="block w-full">
            <div data-live-material-use-when="" className="w-full whitespace-pre-wrap break-words text-[14px] text-[#675b50]">
              <LiveCharDiff before={liveUseWhen.before} after={liveUseWhen.after} />
            </div>
          </LiveHit>
        ) : (
        <input
          id={`material-use-when-${material.id}`}
          readOnly={locked}
          value={material.useWhen}
          onChange={(event) => {
            if (locked) return;
            session.updateMaterial(material.id, { useWhen: event.target.value });
          }}
          onBlur={commit}
          placeholder="写清楚什么时候该翻出这份材料。"
          className="w-full rounded-md bg-transparent text-[14px] text-[#675b50] outline-none focus:bg-white/70"
        />
        )
      }
      body={
        <div
          data-material-body={material.id}
          className="group/material-body"
        >
          <div className="mb-2 flex items-center justify-end gap-2">
            <span className="text-[12px] tabular-nums text-[#a0958a]">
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
            <LiveHit className="block w-full">
              <div
                data-live-material-body=""
                className="h-64 w-full overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[19px] leading-9 text-[#3b3631]"
              >
                <LiveCharDiff before={liveBody.before} after={liveBody.after} />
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
   * 中间那一格）；换过位置盖右边那一格。单编那一块本来就自己是一格，量它、盖它。
   */
  const overviewInCenter = !panesSwapped && expandedMaterialId === null;
  const fit = useSqueezeGuard(true, expandedMaterialId !== null ? DOCUMENT_MIN_WIDTH : WORLD_OVERVIEW_MIN_WIDTH, {
    center: !panesSwapped,
    veil: overviewInCenter ? centerRef : undefined,
  });
  const relation = currentWork.relations.find((item) => item.id === session.relationId);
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
   * 左边那一栏（搜索、新建、清单）。总览与单编模式共用同一份：单编模式里点另一份资料就
   * 换到那一份接着编（`switchDocument`，先排空这一份的写入），不是回到总览。
   */
  const listAside = (
    <aside data-float-rail="" className="min-h-full border-r border-[#d8cfc4] p-6 pb-[calc(1.5rem+var(--collab-dock-space,0px))]"><div className="flex items-center gap-2 rounded-lg border border-[#ded4c9] bg-white px-3 py-2"><Glyph name="search" className="text-[#a0958a]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索设定与参考资料" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" /><span className="text-[12px] text-[#b2a79c]">⌘ K</span></div>{/*
                「＋ 新建」2026-09-20 从右栏那一节搬到这里（作者：「即，最左侧侧边栏添加
                「+ 新建」」）。**建完就选中它**——右边那一栏画的是「正开着的那一条」，
                不选中的话作者按完这颗按钮屏幕上什么都不会变，他会以为没建出来。
                两侧各建各的，按当前这一格是设定还是资料分。
              */}
              <div className="mt-7 flex items-center justify-between gap-2">
                <TinyButton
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
                </TinyButton>
                <TinyButton className="h-7 w-7 rounded-lg p-0 text-[#927044]"><Glyph name="filter" /></TinyButton>
              </div>{session.worldPane === "setting" && <div className="mt-3 flex gap-1 rounded-lg bg-[#f2eee8] p-1">{SETTING_VIEWS.map((view) => <button key={view.id} type="button" onClick={() => session.setSettingView(view.id)} className={`flex-1 rounded-md px-2 py-1 text-[12px] transition ${session.settingView === view.id ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278] hover:text-[#5a5149]"}`}>{view.label}</button>)}</div>}<div data-world-list="" className="mt-5 space-y-1">{session.worldPane === "setting" ? <SettingList currentWork={currentWork} query={query} /> : <>{ghostsAfter(materialShadow, null).map((ghost, at) => <LiveGhostRow key={`mat-head-${at}`} ghost={ghost} indent="" />)}{materialMatches.map((item) => { const mark = materialShadow.rows[item.id]; const markLabel = liveMarkLabel(mark) ?? liveChangedLabel(mark, ["title", "useWhen"]); return <Fragment key={item.id}>{/*
                    删除从右栏那一节搬到**每一行自己身上**（作者 2026-09-20：「移动到
                    已有条目上hover有删除按钮」）。照的是这一页设定那一侧早就有的那一套
                    （`SettingList` 的 `row`，`:1997`）：行本身是跳转，×  是它的**兄弟
                    节点**不是子节点（按钮套按钮 DOM 里不成立），平时 `opacity-0`、指到
                    这一行才实，`focus-visible` 那一支管键盘。

                    `group` 因此从那颗按钮身上挪到外面这一层：× 和 ↗ 都在按钮外面，
                    指到它们时整行照样要亮着。

                    有 live 记号的时候只给记号那一套、不叠选中那一套（理由同 `SettingList` 的 `row`：叠在一起 `bg-white` 盖掉底色）。
                  */}<div className="group relative"><button type="button" data-material-row={item.id} onClick={() => { session.setMaterialId(item.id); materialDocumentMode.switchDocument(item.id); }} className={`flex w-full items-start gap-3 rounded-xl py-3 pl-3 pr-9 text-left ${mark !== undefined ? liveMarkClass(mark) : item.id === material?.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#c59a62]" /><span className="min-w-0 flex-1"><span className="block text-[14px] font-medium text-[#4d4540]"><LiveName mark={mark} title={item.title} />{markLabel !== undefined && <span className="ml-1.5 rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">{markLabel}</span>}</span><span data-material-use-when-line="" className="mt-1 line-clamp-1 whitespace-pre-wrap text-[12px] text-[#a2978d]"><LiveCell mark={mark} field="useWhen">{item.useWhen}</LiveCell></span></span></button><Glyph name="arrow" className="pointer-events-none absolute right-3 top-2.5 text-[#bdb1a5] opacity-0 transition group-hover:opacity-100" /><button type="button" aria-label={`删除 ${item.title}`} onClick={() => { if (worldLocked) return; if (window.confirm(`删除资料「${item.title}」？`)) session.deleteMaterial(item.id); }} className="absolute bottom-2 right-2.5 text-[16px] leading-none text-[#a79b90] opacity-0 transition hover:text-[#a66060] focus-visible:opacity-100 group-hover:opacity-100">×</button></div>{ghostsAfter(materialShadow, item.id).map((ghost, at) => <LiveGhostRow key={`mat-${item.id}-${at}`} ghost={ghost} indent="" />)}</Fragment>; })}</>}</div></aside>
  );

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
            : { body: <PreviewManuscript before={liveBody.before} after={liveBody.after} /> })}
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
          `key` 不能省：总览那一层的头一个子节点也是 `div`，不写 key React 会复用同一个 DOM
          节点，总览的 scrollTop 就原样带进这一栏——一进单编，左边清单是滚过的。
        */}
        <div
          key="list-rail"
          data-testid="world-list-rail"
          className="min-h-0 w-[340px] shrink-0 overflow-y-auto bg-[#f7f3ee]"
        >
          {listAside}
        </div>
        {documentPane}
        <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
      </div>
    );
  }

  return (
    // 换过位置时这一行是网格（`swapRowStyle`）：清单｜协作栏｜设定卡 / 资料那一块，见 `paneSwap.ts`。
    <div style={swapRowStyle(panesSwapped)} className="flex min-h-0 flex-1 overflow-hidden">
      {/*
        底部协作栏浮在这一页上面（`CollabDock.tsx`），不占这里的版面。这一页整栏一起滚：底边多留底栏那么高
        （`--collab-dock-space`），最后一张卡、最后一个输入框能滚到底栏上方。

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
        <div style={swapThroughStyle(panesSwapped)} className="grid flex-1 grid-cols-[340px_minmax(0,1fr)] gap-0"><div data-swap-cell="rail" style={swapCellStyle("rail", panesSwapped, { width: 340, scroll: "cell" })}>{listAside}</div><div data-swap-cell="center" style={swapCellStyle("center", panesSwapped, { scroll: "cell" })}>{/*
          设定卡 / 资料卡那一块是「这一块」（`paneFit.ts`）：按它自己的宽度排——窄了两边的白边收窄、登场 / 退场那一格排到标题下面
          （`TensedEditor`）。换过位置时它是右边那一格，糊也糊它。
        */}<div ref={fit.ref} data-pane-fit="世界观" {...squeezeProps(fit.squeezed && panesSwapped)} className={`@container grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-x-clip ${SQUEEZE_CLASS}`}><section data-world-main="" className="bg-[#fffdf9] px-4 pt-6 pb-[calc(2.25rem+var(--collab-dock-space,0px))] @min-[560px]:px-12 @min-[560px]:pt-9"><div className="mx-auto max-w-[760px]">{proposedCard !== null ? <ProposedCard family={proposedIn === "concepts" ? "concept" : "material"} before={proposedCard.before} after={proposedCard.after} /> : session.worldPane === "setting" ? (session.settingView === "relation" && relation ? <RelationCard currentWork={currentWork} relation={relation} /> : concept === undefined ? <EmptySettingPane /> : <><ConceptCard currentWork={currentWork} concept={concept} /><RelationSection currentWork={currentWork} concept={concept} viewingId={session.worldTimeId} /></>) : material === undefined ? <EmptyMaterialPane /> : <MaterialCard material={material} documentMode={materialDocumentMode} />}</div></section></div></div></div>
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
        {/*
          协作那一格在三个页面**外面**只挂一份（LB，`CollabDock.tsx`）：换页是 `Workbench` 那个三元卸掉一页挂上另一页，
          协作格要是还挂在页面里，回答到一半换页这一轮就断了。包在两道 host 里面：提议卡上的「采纳」要过登场区间那道门。
        */}
        <CollabDock body={<CollabBody />}>
          <Workbench />
        </CollabDock>
      </ExistenceHost>
    </PickerHost>
  );
}

function Workbench() {
  const session = useSession();
  /*
    那一份协作设置（含 live mode 那个全局开关）在这里读一次就够——会话那一层只订阅、
    不自己去读（`useCollabSettingsQuiet` 抬头写了为什么：每挂一次会话多发一条 GET）。
  */
  useEffect(() => {
    ensureCollabSettings();
  }, []);
  return (
    <div data-workbench="" className="flex h-full flex-col bg-[#f7f3ee] text-[#38332e]">
      <TopBar />
      <WriteErrorNotice />
      {/*
        ~~live mode 那枚导航胶囊**挂在这里，三页外面只挂一份**——和底栏同一个道理（`CollabDock.tsx`）；摆在 `TopBar` 底下、各页自己那一屏
        上头，2026-09-20 起按窗宽分档（`≥1280` 浮，窄了占一行）~~——**2026-10-05 撤掉**，这里不再挂任何 live 的东西。作者原话：「live mode
        的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里。最好重新设计这个卡片的标题部分，显示胶囊的按钮内容，将livemode、条数等
        拼配到一行中。」胶囊上的东西全搬进协作栏那张「live mode」卡的抬头（`LiveHead.tsx`）。

        当初挂在三页外面，为的是「跨页跳过去之后屏幕上还有 n/N、点得到前进后退」，而且三页一致要是**结构上的**。协作那一格同样全书只挂
        一份、换页 portal 进各页侧栏（`CollabPaneSlot`），这两条照旧成立；浮层那一路要回答的「盖不盖住抬头、推不推下面那一屏」不再存在。
        协作栏里够不着那张卡的两种情形（摊开「历史」目录、被挤小糊上）记在 `LiveHead.tsx` 抬头上。
      */}
      {/*
        批阅按钮的兜底登记（返修 R1）：预览开着时把这条对话每一条都登记一遍，卡画没画出来（那一轮切到了「过程」）live 卡抬头上
        都有按钮（~~胶囊上~~，2026-10-05 胶囊并进那张卡）。不画任何东西。见 `LiveDeckHost`。
      */}
      <LiveDeckHost />
      {session.surface === "write" && <WriteWorkbench />}
      {session.surface === "plan" && <PlanWorkbench />}
      {session.surface === "world" && <WorldWorkbench />}
      {/*
        浮窗（按钮、窗口列表、一个个窗口）**也在三页外面只挂一份**，同底栏协作那一格、同 live 胶囊（作者 09-29：「action button 跨页面，
        在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」）。~~挂在创作页里，跳去故事计划 / 世界观页整层卸掉~~：换页时窗口、标签页、
        位置、透明度都不动（布局本来就在模块级 store 里，这下连组件都不重建）。书架上没有：没开书时这一整层 `VariantA` 都不在。
      */}
      <FloatWindows />
    </div>
  );
}
