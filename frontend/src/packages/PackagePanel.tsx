import { useEffect, useState } from "react";
import type { WriteStatus } from "../api/writeQueue";
import {
  createPackage,
  exportPackage,
  importPackage,
  listPackages,
  selectPackage,
} from "../api/writes";
import { Glyph, Rule } from "../ui";
import { saveBlob } from "./download";
import {
  canSwitchTo,
  CREATE_ACTION,
  CREATE_EXPLANATION,
  CREATE_LABEL,
  createdNotice,
  createFailureMessage,
  currentPackageSentence,
  displayPackageName,
  LIBRARY_TITLE,
  packageNameProblem,
  ROSTER_EMPTY,
  ROSTER_LABEL,
  rosterFailureMessage,
  samePackage,
  SWITCH_ACTION,
  SWITCH_EXPLANATION,
  switchConfirmPrompt,
  switchedNotice,
  switchFailureMessage,
} from "./library";
import {
  canImport,
  CHOOSE_LABEL,
  EXPORT_ACTION,
  EXPORT_EXPLANATION,
  exportOutcomeMessage,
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
  onCancel,
  onConfirm,
}: {
  fileName: string;
  workTitle: string;
  importing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入确认"
      className="absolute inset-0 z-10 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-[#3f3934]">
          {importConfirmPrompt(fileName, workTitle)}
        </p>
        {/* 「还回得来」那一句摆在最后一步上，位置和还原确认框里的
            `RESTORE_REASSURANCE` 一样：作者是在这一刻决定要不要按下去的。 */}
        <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">{IMPORT_SAFETY_NET}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={onConfirm}
            className="rounded-lg bg-[#7c2d12] px-4 py-2 text-[13px] text-[#fdf1e6] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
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
      className="absolute inset-0 z-10 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-[#3f3934]">
          {switchConfirmPrompt(from, to)}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-[#2f4f4a] px-4 py-2 text-[13px] text-[#f2f7f5] transition hover:bg-[#3c625c]"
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
 * `created` 记的是这次切换是不是紧跟在一次新建后面：两条路走的是同一段代码，只有
 * 最后那句横幅上的话不一样。
 */
type Switching = { phase: "draining" | "sending"; to: string; created: boolean };

export function PackagePanel({
  workTitle,
  currentPackage,
  saveStatus,
  flushAllWrites,
  onClose,
  onImported,
  onSwitched,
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
  onClose: () => void;
  /**
   * 导入成功之后。**调用点必须把整个应用的状态换掉**——磁盘上的包已经是另一份了，
   * 屏幕和写入链手里却还是导入前那个世界，理由与还原那条路一字不差，见 `VariantA`
   * 里 `afterRestore` 那段注释。
   *
   * `message` 是已经组装好的那句回执（含「可以再撤销回去」）。和还原一样，**送到
   * 作者眼前是调用点的事**：这个面板会在同一拍被关掉，或者整页重载一次，两条路都会
   * 把它连同它自己那句提示一起带走。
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
}) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  /** 名单。`null` 是还没读回来——和「读回来是空的」不是一回事。 */
  const [roster, setRoster] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState<Switching | null>(null);
  const [askingSwitch, setAskingSwitch] = useState(false);

  useEffect(() => {
    let alive = true;
    void listPackages().then((result) => {
      if (!alive) return;
      if (result.ok) setRoster(result.value.packages);
      else {
        setRoster([]);
        setNotice(rosterFailureMessage(result));
      }
    });
    return () => {
      alive = false;
    };
  }, []);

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
   * `saveStatus === "saving"` 就什么都不做——effect 会在它变化时自己再跑一次。真的
   * 落回来之后**重新问一次 `canSwitchTo`**，而不是直接发请求：排空这段时间里那几笔
   * 写入可能是失败收场的（`error`），那一格必须停下说话、不许切过去。
   *
   * `busy` 传 `false`：正在飞的那一次切换就是这一次，拿它自己去挡自己等于永远不
   * 走。
   */
  useEffect(() => {
    if (switching === null || switching.phase !== "draining") return;
    if (saveStatus === "saving") return;
    const gate = canSwitchTo({
      selected: switching.to,
      current: currentPackage,
      saveStatus,
      busy: false,
    });
    if (!gate.can) {
      setNotice(gate.because);
      setSwitching(null);
      return;
    }
    setSwitching({ ...switching, phase: "sending" });
  }, [switching, saveStatus, currentPackage]);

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
    flushAllWrites();
    setSwitching({ phase: "draining", to, created });
  };

  const runCreate = async () => {
    // **原样送出去，不 trim。** `packageNameProblem` 那边写明了理由：「巡夜录 」是
    // 个建得出来的目录，悄悄替他去掉，他打的名字和磁盘上的名字从第一天起就不是同
    // 一个。
    if (packageNameProblem(newName) !== null || creating || switching !== null) return;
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

  const runExport = async () => {
    if (busy) return;
    setBusy(true);
    const result = await exportPackage();
    // 取回来了才交给浏览器；失败那一路什么都不存，只说话。
    if (result.ok) saveBlob(result.value.blob, result.value.filename);
    setNotice(exportOutcomeMessage(result));
    setBusy(false);
  };

  const runImport = async (chosen: File) => {
    if (busy) return;
    setBusy(true);
    const result = await importPackage(chosen);
    const message = importOutcomeMessage(result);
    setNotice(message);
    setConfirming(false);
    setBusy(false);
    if (result.ok) {
      // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次。
      onImported(message);
    }
  };

  /** 正在问的是哪个文件。没在问、或者手里没有文件，都不问。 */
  const asking = confirming ? file : null;

  const gate = canSwitchTo({
    selected,
    current: currentPackage,
    saveStatus,
    busy: switchBusy,
  });
  /** 正在问要不要切到哪一部。没在问、或者这一刻本来就不能切，都不问。 */
  const askingSwitchTo = askingSwitch && gate.can && selected !== null ? selected : null;
  const nameProblem = packageNameProblem(newName);

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TRANSFER_TITLE}
        className="relative flex max-h-full w-[520px] max-w-full flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-[#273331]">
            {TRANSFER_TITLE}
          </div>
          <button
            type="button"
            aria-label={`关闭${TRANSFER_TITLE}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="px-6 py-5">
          <div className="font-serif text-[14px] font-semibold text-[#273331]">
            {LIBRARY_TITLE}
          </div>
          <p className="mt-1 text-[13px] leading-6 text-[#3f3934]">
            {currentPackageSentence(currentPackage)}
          </p>
          <p className="text-[13px] leading-6 text-[#6b6058]">{SWITCH_EXPLANATION}</p>

          {roster !== null &&
            (roster.length === 0 ? (
              <p className="mt-3 text-[12px] text-[#a1968b]">{ROSTER_EMPTY}</p>
            ) : (
              <div
                role="radiogroup"
                aria-label={ROSTER_LABEL}
                className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-[#e1d8ce] bg-white"
              >
                {roster.map((name) => (
                  <label
                    key={name}
                    className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] text-[#3f3934] transition hover:bg-[#f7f3ec]"
                  >
                    <input
                      type="radio"
                      name="navelstar-package"
                      checked={selected !== null && samePackage(selected, name)}
                      onChange={() => setSelected(name)}
                    />
                    {/* 屏幕上只出现名字。**不出现路径**——这一波不做任何路径输入
                        框，works root 在哪儿由程序决定，作者不需要知道。 */}
                    <span className="min-w-0 truncate">{displayPackageName(name)}</span>
                    {samePackage(name, currentPackage) && (
                      <span className="shrink-0 text-[12px] text-[#8d8277]">现在开着</span>
                    )}
                  </label>
                ))}
              </div>
            ))}

          <div className="mt-3 flex items-center justify-between gap-3">
            {/* 灰着的按钮必须带着理由。`canSwitchTo` 的五条各有各的一句话，摆在按
                钮旁边而不是底下那条 `role="status"` 里：它说的是这颗按钮此刻为什么
                按不动，不是刚刚发生了什么。 */}
            <span className="min-w-0 text-[12px] leading-5 text-[#a1968b]">
              {gate.can ? "" : gate.because}
            </span>
            <button
              type="button"
              disabled={!gate.can}
              onClick={() => setAskingSwitch(true)}
              className="shrink-0 rounded-lg bg-[#2f4f4a] px-4 py-2 text-[13px] text-[#f2f7f5] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {switching === null ? SWITCH_ACTION : "正在切换…"}
            </button>
          </div>

          <p className="mt-4 text-[13px] leading-6 text-[#6b6058]">{CREATE_EXPLANATION}</p>
          <div className="mt-2 flex items-center gap-3">
            <input
              type="text"
              value={newName}
              aria-label={CREATE_LABEL}
              onChange={(event) => setNewName(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934]"
            />
            <button
              type="button"
              disabled={nameProblem !== null || switchBusy}
              onClick={() => void runCreate()}
              className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
            >
              {creating ? "正在新建…" : CREATE_ACTION}
            </button>
          </div>
          {nameProblem !== null && (
            <p className="mt-2 text-[12px] leading-5 text-[#a1968b]">{nameProblem}</p>
          )}
        </div>

        <Rule />

        <div className="px-6 py-5">
          <p className="text-[13px] leading-6 text-[#6b6058]">{EXPORT_EXPLANATION}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runExport()}
            className="mt-3 rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
          >
            <Glyph name="export" className="mr-2 text-[13px]" />
            {busy ? "正在导出…" : EXPORT_ACTION}
          </button>
        </div>

        <Rule />

        <div className="px-6 py-5">
          {/* 「会覆盖」这一句摆在选文件**之前**：作者该在打开文件选择框之前就知道
              这颗按钮是干什么的，而不是在最后一步才被吓一跳。 */}
          <p className="rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
            {IMPORT_OVERWRITE_WARNING}
          </p>
          <input
            type="file"
            accept=".zip,application/zip"
            aria-label={CHOOSE_LABEL}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            className="mt-3 block w-full text-[13px] text-[#5c554e] file:mr-3 file:rounded-lg file:border file:border-[#d8cfc4] file:bg-white file:px-3 file:py-1.5 file:text-[13px] file:text-[#5c554e]"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[12px] text-[#a1968b]">
              {importChoiceLabel(file)}
            </span>
            <button
              type="button"
              disabled={!canImport(file, busy)}
              onClick={() => setConfirming(true)}
              className="shrink-0 rounded-lg bg-[#7c2d12] px-4 py-2 text-[13px] text-[#fdf1e6] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {IMPORT_ACTION}
            </button>
          </div>
        </div>

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-5 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]"
          >
            {notice}
          </p>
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

        {asking !== null && (
          <ConfirmDialog
            fileName={asking.name}
            workTitle={workTitle}
            importing={busy}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void runImport(asking)}
          />
        )}
      </div>
    </div>
  );
}
