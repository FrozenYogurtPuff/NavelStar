import { useEffect, useRef, useState } from "react";
import type { WriteStatus } from "../api/writeQueue";
import {
  addImportedModelSettings,
  createPackage,
  exportPackage,
  importPackage,
  selectPackage,
  type ExportPick,
  type ImportedModelSettingsOffer,
} from "../api/writes";
import { reloadModelSettings } from "../settings/store";
import { ExportPickDialog } from "./ExportPickDialog";
import { ModelSettingsOfferDialog } from "./ModelSettingsOfferDialog";
import { Glyph, Rule } from "../ui";
import { saveBlob } from "./download";
import {
  canSwitchTo,
  createdNotice,
  createFailureMessage,
  currentPackageSentence,
  leaveGate,
  blockedBefore,
  settleBeforeLeaving,
  type LeaveVerb,
  LIBRARY_TITLE,
  packageNameProblem,
  SWITCH_ACTION,
  SWITCH_BLOCKED,
  SWITCH_SAVING,
  SWITCH_EXPLANATION,
  switchConfirmPrompt,
  switchedNotice,
  switchFailureMessage,
  switchReplacedNotice,
} from "./library";
import { LAYER } from "../layers";
import { LiveLockedStep, useLiveLock } from "../session";
import { LeaveBlockedNotice, LeaveSavingOverlay } from "./LeaveNotice";
import { CreatePackageField, RosterList, useRoster } from "./PackageRoster";
import {
  canImport,
  CHOOSE_LABEL,
  EXPORT_ACTION,
  EXPORT_EXPLANATION,
  exportOutcomeMessage,
  MODEL_SETTINGS_SKIPPED,
  modelSettingsAddedMessage,
  IMPORT_ACTION,
  IMPORT_OVERWRITE_WARNING,
  IMPORT_SAFETY_NET,
  importChoiceLabel,
  importConfirmPrompt,
  importOutcomeMessage,
  TRANSFER_TITLE,
} from "./transfer";

/**
 * 作品级的面板：换一部来写、整包出去、整包进来。
 *
 * **判断不在这里。** 确认框该说什么、失败该说什么、那颗按钮什么时候才能按，全在
 * `transfer.ts` 和 `library.ts`，那两边一条 React 都不含（和
 * `history/HistoryPanel.tsx` 同一个分法，同一个理由：界面点得动、判断验不动）。
 *
 * ## 三段的顺序：切换在最上面
 *
 * 「换一部来写」是作者每天都会做的事，导出和导入是偶尔才做一次的事，所以它在最上
 * 面。还有一层：导入那一段带着一句红字「这会覆盖你现在这部作品」，切换那一段说的
 * 是「两部都还在，谁都不会被覆盖」——**先读到不覆盖的那一句，再读到覆盖的那一
 * 句**，反过来的话作者会拿上面那句红字去理解下面这一段。
 *
 * ## 为什么导入要多一道确认框
 *
 * 导入是这个程序里破坏性最强的一个动作——它换掉的是整部作品，不是一章、一张卡。
 * 「历史版本」的还原已经有一道确认框，而还原至少换回的是这部作品自己的过去；导入
 * 换进来的是**另一份东西**，选错文件的后果没有上限。所以这里的形状和还原一样：
 * 选文件不会导入，按「导入并覆盖」也不会导入，只有确认框里那颗才会。
 *
 * 切换也有一道确认框，理由完全不同：它不破坏任何东西，但它**把屏幕上的一切换
 * 掉**。作者手边开着的正文、卡片、时间轴会整个变成另一部的，那一下没有确认框会让
 * 人以为程序出了岔子。
 */

function ConfirmDialog({
  fileName,
  workTitle,
  importing,
  liveLocked,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  workTitle: string;
  importing: boolean;
  /** 问着的时候 live 亮起来了（下一条流进来）：「导入」跟着灰下去，说为什么。 */
  liveLocked: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入确认"
      className="absolute inset-0 z-10 grid place-items-center bg-(color:--c-172c2a)/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-(color:--c-3f3934)">
          {importConfirmPrompt(fileName, workTitle)}
        </p>
        {/* 「还回得来」那一句摆在最后一步上，位置和还原确认框里的
            `RESTORE_REASSURANCE` 一样：作者是在这一刻决定要不要按下去的。 */}
        <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">{IMPORT_SAFETY_NET}</p>
        {liveLocked && (
          <p data-live-locked-reason="" className="mt-2 text-[12px] leading-5 text-(color:--c-a1968b)">
            <LiveLockedStep what="导入" />
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            disabled={importing || liveLocked}
            onClick={onConfirm}
            className="rounded-lg bg-(color:--c-7c2d12) px-4 py-2 text-[13px] text-(color:--c-fdf1e6) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {importing ? "正在导入…" : "导入"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 切之前问的那一句。形状和上面那个一样，颜色不一样：确认键不是红的。
 *
 * 红色在这块面板上是有意思的——它专门留给「导入并覆盖」那一条会吃掉东西的路。切换
 * 什么都不吃，用红色会让作者以为自己正要毁掉什么。
 */
function SwitchConfirmDialog({
  from,
  to,
  onCancel,
  onConfirm,
}: {
  from: string;
  to: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="切换确认"
      className="absolute inset-0 z-10 grid place-items-center bg-(color:--c-172c2a)/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-(color:--c-3f3934)">
          {switchConfirmPrompt(from, to)}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition hover:bg-(color:--c-3c625c)"
          >
            {SWITCH_ACTION}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 一次正在飞的切换，两拍。
 *
 * **两拍不能合成一拍**：`flushAllWrites()` 只是把合并器里那几笔推上链，它**不返回
 * 任何可以 await 的东西**（`queue.flush` 是 `void`，链上也没有暴露一个「排空了」的
 * promise）。真的排空了这件事，这一侧唯一看得到的证据就是 `saveStatus` 从 `saving`
 * 落回来——所以第一拍只能是「等」，等在一个 effect 里看那个 prop 变。
 *
 * `created` 记的是这次切换是不是紧跟在一次新建后面：~~两条路走的是同一段代码，只有
 * 最后那句横幅上的话不一样~~——fe-frozen ④ 起新建那一路第一拍不同：`settling` 等的是 `settleWrites()` 交回的落定
 * （它是一个可以 await 的东西了），不看 `saveStatus` 跳没跳过 `saving`。理由在 `beginSwitch`。
 */
type Switching = { phase: "draining" | "settling" | "sending"; to: string; created: boolean };

export function PackagePanel({
  workTitle,
  currentPackage,
  saveStatus,
  flushAllWrites,
  settleWrites,
  workGeneration = 0,
  retryWrite,
  onClose,
  onImported,
  onSwitched,
  liveLocked = false,
  importLocked = liveLocked,
}: {
  /** 要被覆盖掉的那部作品，用在确认框里。 */
  workTitle: string;
  /**
   * 现在开着的那一部，**磁盘上的名字**（`work.packageName`，带 `.navelstar`）。
   *
   * 不在这里自己去查：它是 `work` 的一个字段，切完之后由 `reloadWork()` 换掉，这一
   * 格只读。自己再查一次就会有两个「现在开着哪一部」，而它们会分家。
   */
  currentPackage: string;
  /** 那条全应用唯一的写入链现在什么状态。切之前要等它见底。 */
  saveStatus: WriteStatus;
  /** 把合并器里等着的写入现在就推出去。见 `session.flushAllWrites` 的注释。 */
  flushAllWrites: () => void;
  /**
   * 推出去**并且等它落定**（`session.settleWrites` → `writeQueue.settle`）：兑现 `true` = 这一刻链上挂着的全部进了包、途中一次失败
   * 都没有；`false` = 有失败（或者还压着一笔失败了等重发的）；链上、合并器里什么都没有时同步交回 `null`。
   *
   * 只有**新建之后紧跟的那次切换**用它（fe-frozen ④，见 `beginSwitch`）。
   */
  settleWrites: () => Promise<boolean> | null;
  /**
   * 作品被整个换过几次（`session.workGeneration`）。新建之后那一次等到的落定是 `false` 时拿它分：途中换过一次世界（fe-stale ③），
   * 说的是 `switchReplacedNotice`，不是「有改动没保存成功」。不给就当它从没换过。
   */
  workGeneration?: number;
  /**
   * 失败横条上那颗「重试保存」调的东西（`session.retryWrite`），**没得重试时是 `null`**。
   *
   * 两处用它：切换被拦下时那一句里的「重试保存」就是它（不另写一条）；`leaveGate` 靠它分「失败了、
   * 那一笔还等着重发」（停下）和「失败的那一笔已经退回」（照样切过去）。
   */
  retryWrite: (() => void) | null;
  onClose: () => void;
  /**
   * 导入成功之后。**调用点必须把整个应用的状态换掉**——磁盘上的包已经是另一份了，
   * 屏幕和写入链手里却还是导入前那个世界，理由与还原那条路一字不差，见 `VariantA`
   * 里 `afterWorkReplaced` 那段注释。
   *
   * `message` 是已经组装好的那句回执（含「可以再撤销回去」）。**送到作者眼前是调用点
   * 的事**：这个面板会在同一拍被关掉，或者整页重载一次，两条路都会把它连同它自己那句
   * 提示一起带走。（~~和还原一样~~：还原那一路 2026-09-30 起历史版本面板不关、回执留在
   * 面板里；这里照旧是关面板、挂顶栏横幅。）
   */
  onImported: (message: string) => void;
  /**
   * 切换成功之后。和 `onImported` 一样，**调用点必须把整个应用的状态换掉**——后端那
   * 边默认打开的已经是另一部了，屏幕和写入链手里却还是切换前那个世界。
   *
   * 两条路在 `VariantA` 里汇到同一个 `afterWorkReplaced`，**不许另起一条重载的
   * 路**：那条路上「读回来 → 换掉包 → `resetConfirmed()` → 各槽 commit 新值」的顺
   * 序是有理由的，第二份实现只会漂。切换这一条 `undoInHistory` 给 `false`。
   */
  onSwitched: (message: string) => void;
  /**
   * live mode 正画着 diff（`session.liveLocked`）。导出照常；**导入、切换、新建（建完直接切过去）按不下去**，各自旁边说为什么
   * （`liveLockedStep`）。框开着时 live 可能变，每次渲染跟着它走，按下那一刻再问一次（`runImport` / `beginSwitch` / `runCreate`）。
   */
  liveLocked?: boolean;
  /**
   * 导入按不按得下去（`session.writeLocked`：live 锁着、或者这一页只能看）。切换、新建不归只能看管（只能看的那一页照样能切到别的书、建一本新的，
   * 单子 order-fix-readonly-import），照旧只看 `liveLocked`。不给就同 `liveLocked`。
   */
  importLocked?: boolean;
}) {
  /** 锁着时那几句怎么说：预览提议，还是查看历史修改（`useLiveLock`）。 */
  const lock = useLiveLock();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** 导出之前那个框开着没有（单 34：勾选带哪几样）。 */
  const [pickingExport, setPickingExport] = useState(false);
  /**
   * 导入落地了、包里带着模型设置，正在问要不要加（单 34）：问的是哪一份、导入那一句是什么（答完拼在一起交给 `onImported`）。这一问没答完
   * 之前不调 `onImported`——应用还没换成新那一部；关面板算「不添加」（`close`）。
   */
  const [offer, setOffer] = useState<{ offer: ImportedModelSettingsOffer; imported: string } | null>(null);
  const [addingSettings, setAddingSettings] = useState(false);

  /**
   * 名单。`null` 是还没读回来——和「读回来是空的」不是一回事。读名单、名单那一格、新建那一格
   * 2026-09-12 搬进了 `PackageRoster.tsx`，和作品选择主页共用一份（调度端 133：「别另写一份」）。
   */
  const { roster } = useRoster(setNotice);
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState<Switching | null>(null);
  const [askingSwitch, setAskingSwitch] = useState(false);
  /** 上一次切换被拦下了（存失败）。只在保存状态还是 `error` 时画那一句——重试存好了它自己消失。 */
  const [switchBlocked, setSwitchBlocked] = useState(false);
  /** 导入 / 导出被拦下了（有改动没保存成功，EXP-BATCH4 B8）：拦的是哪一样。同切换那一句，只在保存状态还是 `error` 时画。 */
  const [blockedVerb, setBlockedVerb] = useState<LeaveVerb | null>(null);
  /** 导入、导出之前先等存完（同切换那一道，`settleBeforeLeaving`）。`true` = 被拦下了。 */
  const blockedFor = async (verb: LeaveVerb): Promise<boolean> => {
    const leave = await settleBeforeLeaving({ flushAllWrites, settleWrites, retryable: () => retryWrite !== null });
    if (leave !== "stop") return false;
    setBlockedVerb(verb);
    return true;
  };
  /** 这一次切换已经等过一次 `saving` 没有（见 `leaveGate`：途中失败的一律停）。每次按下清零。 */
  const waitedRef = useRef(false);
  /** 新建之后那一次正在等的落定是第几次切换的（`beginSwitch`）。换了一次、或者面板关了，等回来的那一下作废。 */
  const settleToken = useRef(0);
  /** 此刻作品被换过几次（每次渲染抄一份）：开始等的那一刻记下来。 */
  const generationRef = useRef(workGeneration);
  generationRef.current = workGeneration;
  /**
   * 新建之后那一次等到的落定是 `false`：切的是哪一部、开始等时作品被换过几次。**画哪一句在渲染里比**（拿此刻的 `workGeneration`）：
   * 落定那一下可能跑在换世界之后那次渲染之前，那时在回调里比，比到的还是旧数。
   */
  const [createdUnsettled, setCreatedUnsettled] = useState<{ to: string; generation: number } | null>(null);
  /** 途中换过一次世界（fe-stale ③）：没切过去的那一部。 */
  const switchReplaced =
    createdUnsettled !== null && createdUnsettled.generation !== workGeneration ? createdUnsettled.to : null;
  useEffect(
    () => () => {
      settleToken.current += 1;
    },
    [],
  );

  /**
   * 一次切换正在飞。新建那条路也算——它建完立刻切，中间那段时间按钮同样不许再按。
   *
   * 这个值喂给 `canSwitchTo` 的 `busy`。**拆掉它那颗「切换」在排空期间就是活的**，
   * 作者连按两下会发出两条切换请求，第二条落在第一条已经换掉的世界上。
   */
  const switchBusy = switching !== null || creating;

  /**
   * 第一拍：排空。
   *
   * ~~`saveStatus === "saving"` 就什么都不做——effect 会在它变化时自己再跑一次。真的
   * 落回来之后**重新问一次 `canSwitchTo`**，而不是直接发请求：排空这段时间里那几笔
   * 写入可能是失败收场的（`error`），那一格必须停下说话、不许切过去。~~
   *
   * ~~`busy` 传 `false`：正在飞的那一次切换就是这一次，拿它自己去挡自己等于永远不
   * 走。~~
   *
   * 2026-09-12 起问的是和「退出作品」**同一个** `leaveGate`（作者：「切换作品也和退出一样」）：
   * `wait` 就什么都不做、盖着「正在保存…」等 effect 再跑；`stop` 停下、留在这本书里、说为什么
   * （带「重试保存」）；`go` 才进第二拍。`canSwitchTo` 不再在这里重问：它剩下的三条（在切、没选、
   * 切到自己）按下那一刻已经问过，排空这段时间里一条都不会变。
   */
  useEffect(() => {
    if (switching === null || switching.phase !== "draining") return;
    const leave = leaveGate({ saveStatus, retryable: retryWrite !== null, waited: waitedRef.current });
    if (leave === "wait") {
      waitedRef.current = true;
      return;
    }
    if (leave === "stop") {
      setSwitchBlocked(true);
      setSwitching(null);
      return;
    }
    setSwitching({ ...switching, phase: "sending" });
  }, [switching, saveStatus, retryWrite]);

  /** 第二拍：真的切。链已经见底了，这一刻发出去的是这一部的最后一件事。 */
  useEffect(() => {
    if (switching === null || switching.phase !== "sending") return;
    const { to, created } = switching;
    let alive = true;
    void selectPackage(to).then((result) => {
      if (!alive) return;
      setSwitching(null);
      if (!result.ok) {
        setNotice(switchFailureMessage(result));
        return;
      }
      // 一句话一个组装点。回的是**盘上的名字**，屏幕上怎么称呼它由
      // `displayPackageName` 在这两个函数里决定。
      onSwitched(created ? createdNotice(result.value.name) : switchedNotice(result.value.name));
    });
    return () => {
      alive = false;
    };
    // 依赖里**只有 `switching`**。`onSwitched` 每次渲染都是一个新的箭头
    // （`VariantA` 里现搭的），放进去会让这个 effect 反复重跑，把同一条切换请求发好
    // 几遍——而它每一次都换掉一次世界。这个 effect 只由 `switching` 那一次
    // `draining → sending` 的跃迁驱动，`onSwitched` 读的是当次渲染的那一份，够用。
  }, [switching]);

  /**
   * 按下确认之后走的那一步。**顺序不许改**：先推、再等、最后才发切换请求。
   *
   * `flushAllWrites()` 必须在这里、在 `setSwitching` 之前：合并器里压着的那几个字属
   * 于**现在这一部**，等 300 毫秒的计时器自己想起来，中间世界可能已经换过一次。
   */
  const beginSwitch = (to: string, created: boolean) => {
    if (liveLocked) return;
    setSwitchBlocked(false);
    setCreatedUnsettled(null);
    waitedRef.current = false;
    settleToken.current += 1;
    if (created) {
      /*
        **新建之后紧跟的那一次：等写入链自己的落定，不看档位跳没跳过 `saving`**（fe-frozen ④，CONTROL 2026-09-25）。

        ~~同一段排空（`flushAllWrites` + 下面那个 effect 问 `leaveGate`）~~：这一下是在 `await createPackage` 之后才调的，不在作者
        的点击里，React 不保证先画出 `saving` 那一拍——推出去的那一笔在下一次渲染之前就失败收场，两档并成一次，`waited` 是假，
        回滚型的失败就被当成按下之前的旧失败，照走不停，横条跟着这一部一起没了（`leaveGate` 抬头那一段）。`settle` 的答案不靠
        渲染：途中一次失败就是 `false`（`failures` 前后一比）。

        落定是失败：**拦下、留在这本书里、说明**（`SWITCH_BLOCKED`，横条那句还在屏幕上），和显式切换「途中失败的一律停」是同一条
        规矩；~~切过去、让横条跟到新那一部~~——那句话说的是这一部的一笔，挂到另一部上是对不上号的话，重试也重在已经换掉的世界。
        `settle` 自己也管着另外两条：压着一笔失败了等重发的（keep）→ `false` → 停；按下之前就回滚过的旧失败 → 链是空的 →
        `null` → 走——和 `leaveGate` 的两条一样。

        显式切换那一路不改：`flushAllWrites()` 和进入排空在同一次点击里，下一次渲染一定先见到 `saving`，`waited` 靠得住。
      */
      const token = settleToken.current;
      const generation = generationRef.current;
      const settling = settleWrites();
      setSwitching({ phase: "settling", to, created });
      void (async () => {
        const landed = settling === null ? true : await settling;
        if (token !== settleToken.current) return;
        if (!landed) {
          // 途中换过一次世界（fe-stale ③）要说是这件事——保存状态被那一下清成了 `idle`，「有改动没保存成功」那句不画。哪一句由
          // 渲染比（`switchReplaced`）；没换过就是途中失败，照旧那一句。
          setCreatedUnsettled({ to, generation });
          setSwitching(null);
          return;
        }
        setSwitching((held) => (held === null || held.phase !== "settling" ? held : { ...held, phase: "sending" }));
      })();
      return;
    }
    flushAllWrites();
    setSwitching({ phase: "draining", to, created });
  };

  const runCreate = async () => {
    // **原样送出去，不 trim。** `packageNameProblem` 那边写明了理由：「巡夜录 」是
    // 个建得出来的目录，悄悄替他去掉，他打的名字和磁盘上的名字从第一天起就不是同
    // 一个。
    if (packageNameProblem(newName) !== null || creating || switching !== null || liveLocked) return;
    setCreating(true);
    const result = await createPackage(newName);
    setCreating(false);
    if (!result.ok) {
      setNotice(createFailureMessage(result));
      return;
    }
    setNewName("");
    // 建完直接切过去（这一条是调度端定的）。切的是**后端回来的那个名字**，不是作者
    // 打的那个——后缀是后端加的，这一侧不许自己拼。
    beginSwitch(result.value.name, true);
  };

  const runExport = async (pick: ExportPick) => {
    if (busy) return;
    setBusy(true);
    // 有改动没保存成功就不导出（EXP-BATCH4 B8）：~~照样导出、报成功~~——导出的文件里少了那一笔。
    if (await blockedFor("导出")) {
      setPickingExport(false);
      setBusy(false);
      return;
    }
    const result = await exportPackage(pick);
    // 取回来了才交给浏览器；失败那一路什么都不存，只说话。
    if (result.ok) saveBlob(result.value.blob, result.value.filename);
    setNotice(exportOutcomeMessage(result));
    setPickingExport(false);
    setBusy(false);
  };

  /** 导入这一下收尾：那一句（连同模型设置加没加）交给上一层，应用换成新那一部。 */
  const finishImport = (message: string) => {
    setOffer(null);
    setNotice(message);
    onImported(message);
  };
  const addSettings = async () => {
    if (offer === null || addingSettings) return;
    setAddingSettings(true);
    const result = await addImportedModelSettings(offer.offer.token);
    setAddingSettings(false);
    // 加进来了：设置那一份（右下角的模型选择、设置面板）重读一遍，新加的档案马上看得见。
    if (result.ok) void reloadModelSettings();
    finishImport(`${offer.imported}${modelSettingsAddedMessage(result)}`);
  };
  const skipSettings = () => {
    if (offer === null || addingSettings) return;
    finishImport(`${offer.imported}${MODEL_SETTINGS_SKIPPED}`);
  };
  /** 关面板（遮罩、右上角那颗）。正在问模型设置时算「不添加」，照样收尾；正在添加的那一下不让关。 */
  const close = () => {
    if (addingSettings) return;
    if (offer !== null) {
      skipSettings();
      return;
    }
    onClose();
  };

  const runImport = async (chosen: File) => {
    if (busy || importLocked) return;
    setBusy(true);
    // 有改动没保存成功就不导入（EXP-BATCH4 B8）：~~照样导入~~——导入以后屏幕和写入链换成新的那一份，那一笔没了，「导入前」那一份里也没有它。
    if (await blockedFor("导入")) {
      setConfirming(false);
      setBusy(false);
      return;
    }
    const result = await importPackage(chosen);
    const message = importOutcomeMessage(result);
    setNotice(message);
    setConfirming(false);
    setBusy(false);
    if (!result.ok) return;
    // 包里带着模型设置（单 34）：先问，答完再交出去（`finishImport`）。不问不加。
    if (result.value.modelSettings !== null) {
      setOffer({ offer: result.value.modelSettings, imported: message });
      return;
    }
    // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次。
    onImported(message);
  };

  /** 正在问的是哪个文件。没在问、或者手里没有文件，都不问。 */
  const asking = confirming ? file : null;

  const gate = canSwitchTo({
    selected,
    current: currentPackage,
    busy: switchBusy,
    liveLocked,
    recalled: lock.recalled,
  });
  /** 正在问要不要切到哪一部。没在问、或者这一刻本来就不能切，都不问。 */
  const askingSwitchTo = askingSwitch && gate.can && selected !== null ? selected : null;

  return (
    <div
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TRANSFER_TITLE}
        className="relative flex max-h-full w-[520px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">
            {TRANSFER_TITLE}
          </div>
          <button
            type="button"
            aria-label={`关闭${TRANSFER_TITLE}`}
            onClick={close}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="px-6 py-5">
          <div className="font-serif text-[14px] font-semibold text-(color:--c-273331)">
            {LIBRARY_TITLE}
          </div>
          <p className="mt-1 text-[13px] leading-6 text-(color:--c-3f3934)">
            {currentPackageSentence(currentPackage)}
          </p>
          <p className="text-[13px] leading-6 text-(color:--c-6b6058)">{SWITCH_EXPLANATION}</p>

          <RosterList
            mode="pick"
            roster={roster}
            current={currentPackage}
            selected={selected}
            onSelect={setSelected}
          />

          <div className="mt-3 flex items-center justify-between gap-3">
            {/* 灰着的按钮必须带着理由。`canSwitchTo` 的~~五条~~三条（2026-09-12 起看保存状态的那两条不在按钮上了，见
                它头上的新裁决）各有各的一句话，摆在按
                钮旁边而不是底下那条 `role="status"` 里：它说的是这颗按钮此刻为什么
                按不动，不是刚刚发生了什么。 */}
            <span className="min-w-0 text-[12px] leading-5 text-(color:--c-a1968b)">
              {gate.can ? "" : gate.because}
            </span>
            <button
              type="button"
              disabled={!gate.can}
              onClick={() => setAskingSwitch(true)}
              className="shrink-0 rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
            >
              {switching === null ? SWITCH_ACTION : "正在切换…"}
            </button>
          </div>
          {switchReplaced !== null && (
            <LeaveBlockedNotice
              className="mt-3"
              message={switchReplacedNotice(switchReplaced)}
              retryWrite={null}
              onDismiss={() => setCreatedUnsettled(null)}
            />
          )}
          {blockedVerb !== null && saveStatus === "error" && (
            <LeaveBlockedNotice
              className="mt-3"
              message={blockedBefore(blockedVerb)}
              retryWrite={retryWrite}
              onDismiss={() => setBlockedVerb(null)}
            />
          )}
          {(switchBlocked || (createdUnsettled !== null && switchReplaced === null)) && saveStatus === "error" && (
            <LeaveBlockedNotice
              className="mt-3"
              message={SWITCH_BLOCKED}
              retryWrite={retryWrite}
              onDismiss={() => {
                setSwitchBlocked(false);
                setCreatedUnsettled(null);
              }}
            />
          )}

          <CreatePackageField
            value={newName}
            onChange={setNewName}
            busy={switchBusy}
            blocked={liveLocked ? lock.step("新建") : null}
            creating={creating}
            onCreate={() => void runCreate()}
          />
        </div>

        <Rule />

        <div className="px-6 py-5">
          <p className="text-[13px] leading-6 text-(color:--c-6b6058)">{EXPORT_EXPLANATION}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => setPickingExport(true)}
            className="mt-3 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
          >
            <Glyph name="export" className="mr-2 text-[13px]" />
            {busy ? "正在导出…" : EXPORT_ACTION}
          </button>
        </div>

        <Rule />

        <div className="px-6 py-5">
          {/* 「会覆盖」这一句摆在选文件**之前**：作者该在打开文件选择框之前就知道
              这颗按钮是干什么的，而不是在最后一步才被吓一跳。 */}
          <p className="rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
            {IMPORT_OVERWRITE_WARNING}
          </p>
          <input
            type="file"
            accept=".zip,application/zip"
            aria-label={CHOOSE_LABEL}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            className="mt-3 block w-full text-[13px] text-(color:--c-5c554e) file:mr-3 file:rounded-lg file:border file:border-(color:--c-d8cfc4) file:bg-white file:px-3 file:py-1.5 file:text-[13px] file:text-(color:--c-5c554e)"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[12px] text-(color:--c-a1968b)">
              {importChoiceLabel(file)}
            </span>
            <button
              type="button"
              disabled={!canImport(file, busy) || importLocked}
              onClick={() => setConfirming(true)}
              className="shrink-0 rounded-lg bg-(color:--c-7c2d12) px-4 py-2 text-[13px] text-(color:--c-fdf1e6) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
            >
              {IMPORT_ACTION}
            </button>
          </div>
          {importLocked && (
            <p data-live-locked-reason="" className="mt-2 text-[12px] leading-5 text-(color:--c-a1968b)">
              <LiveLockedStep what="导入" />
            </p>
          )}
        </div>

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-5 rounded-lg bg-(color:--c-f0ece6) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)"
          >
            {notice}
          </p>
        )}

        {/* 切过去之前还有改动在保存：盖住这块面板等链见底，存完自动切过去。和退出那一层同一族。 */}
        {switching !== null && switching.phase !== "sending" && saveStatus === "saving" && (
          <LeaveSavingOverlay message={SWITCH_SAVING} contained />
        )}

        {askingSwitchTo !== null && (
          <SwitchConfirmDialog
            from={currentPackage}
            to={askingSwitchTo}
            onCancel={() => setAskingSwitch(false)}
            onConfirm={() => {
              setAskingSwitch(false);
              beginSwitch(askingSwitchTo, false);
            }}
          />
        )}

        {pickingExport && (
          <ExportPickDialog exporting={busy} onCancel={() => setPickingExport(false)} onExport={(pick) => void runExport(pick)} />
        )}

        {offer !== null && (
          <ModelSettingsOfferDialog offer={offer.offer} adding={addingSettings} onAdd={() => void addSettings()} onSkip={skipSettings} />
        )}

        {asking !== null && (
          <ConfirmDialog
            fileName={asking.name}
            workTitle={workTitle}
            importing={busy}
            liveLocked={importLocked}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void runImport(asking)}
          />
        )}
      </div>
    </div>
  );
}
