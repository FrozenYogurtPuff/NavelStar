import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createHistoryVersion,
  fetchRestoreImpact,
  listHistoryVersions,
  restoreHistoryVersion,
  type Fetched,
  type HistoryRestoreImpact,
  type HistoryRestoreResponse,
  type HistoryVersion,
} from "../api/writes";
import { Glyph, Rule } from "../ui";
import {
  automaticSummary,
  canSave,
  clockLabel,
  historyListView,
  HISTORY_TITLE,
  restoreConfirmView,
  restoreOutcomeMessage,
  RESTORE_REASSURANCE,
  saveOutcomeMessage,
  versionTitle,
} from "./versions";

/**
 * 作品级的「历史版本」面板：一份列表、一个「存一份」、一次「还原」。
 *
 * **判断不在这里。** 哪些排在上面、一条显示成什么时间、确认框该说什么、失败该说
 * 什么，全在 `versions.ts`，那边一条 React 都不含。这个文件只负责取数、把结果交
 * 给那些函数、把它们的答案画出来。这样分是因为界面点得动、判断验不动——两者混在
 * 一起时，唯一能验证判断的方式是点一遍界面，而那种测试问的是渲染。
 *
 * 防混（design 第 6 节）：这是**作品级**的一个入口，从顶栏的作品菜单进来，
 * **不出现在世界观页面内**；里面每一条用真实时钟，一个时间点名都没有；
 * 「还原」这个动词只在这里出现。
 */

type Confirming = {
  version: HistoryVersion;
  /** `null` 表示预检还没回来。 */
  impact: Fetched<HistoryRestoreImpact> | null;
};

function Row({
  version,
  now,
  onRestore,
}: {
  version: HistoryVersion;
  now: Date;
  onRestore: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-[#f5f1eb]">
      <span className="min-w-0">
        <span className="block truncate text-[13px] text-[#3f3934]">
          {versionTitle(version)}
        </span>
        {/* 真实时钟。版本轴那边用的是时间点名，两者靠词形分开。 */}
        <span className="mt-0.5 block text-[12px] text-[#a1968b]">
          {clockLabel(version.createdAt, now)}
        </span>
      </span>
      <button
        type="button"
        onClick={onRestore}
        className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
      >
        还原到这一份
      </button>
    </li>
  );
}

function ConfirmDialog({
  confirming,
  now,
  restoring,
  onCancel,
  onConfirm,
}: {
  confirming: Confirming;
  now: Date;
  restoring: boolean;
  onCancel: () => void;
  onConfirm: (clock: string) => void;
}) {
  const view = restoreConfirmView(confirming.impact, now);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="还原确认"
      className="absolute inset-0 z-10 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        {view.state === "loading" && (
          <p className="text-[13px] text-[#6b6058]">正在核对这一份…</p>
        )}
        {(view.state === "gone" || view.state === "unavailable") && (
          <p className="text-[13px] leading-6 text-[#6b6058]">{view.message}</p>
        )}
        {view.state === "ready" && (
          <>
            <p className="text-[14px] leading-6 text-[#3f3934]">{view.prompt}</p>
            {view.warning === null ? (
              <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">
                {RESTORE_REASSURANCE}
              </p>
            ) : (
              <p className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
                {view.warning}
              </p>
            )}
          </>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          {view.state === "ready" && (
            <button
              type="button"
              disabled={!view.canRestore || restoring}
              onClick={() => onConfirm(view.clock)}
              className="rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {restoring ? "正在还原…" : "还原"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function HistoryPanel({
  onClose,
  onRestored,
}: {
  onClose: () => void;
  /**
   * 还原成功之后。**调用点必须把整个应用的状态换掉**——理由见 `VariantA` 里
   * `afterRestore` 那段注释，那是这条不变量今天唯一的落点。
   *
   * `message` 是已经组装好的那句回执（含「可以再撤销回去」）。**它必须由调用点负责
   * 送到作者眼前**：调用点换完状态就把这个面板关掉（成功路径），或者整页重载一次
   * （读不回来的兜底路径）——两条路都会把这个面板连同它自己那句提示一起带走，
   * 回执在这里 `setNotice` 一次是不够的，那一帧作者根本看不到。
   */
  onRestored: (restored: HistoryRestoreResponse, message: string) => void;
}) {
  const [load, setLoad] = useState<Fetched<HistoryVersion[]> | null>(null);
  const [automaticOpen, setAutomaticOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  /**
   * 「今天 / 昨天」是相对这一刻算的，而这一刻在面板开着的时候不该动：让它每次渲染
   * 都取一次系统时钟，同一条会在午夜前后自己改口，而作者什么都没做。
   */
  const now = useMemo(() => new Date(), []);

  const reload = useCallback(async () => {
    setLoad(await listHistoryVersions());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = async () => {
    if (!canSave(label) || busy) return;
    setBusy(true);
    const result = await createHistoryVersion(label.trim());
    setNotice(saveOutcomeMessage(result));
    if (result.ok) setLabel("");
    // 存一份会顺手清理旧的（保留策略），所以成功之后列表和存之前不一样。
    await reload();
    setBusy(false);
  };

  const openConfirm = async (version: HistoryVersion) => {
    setConfirming({ version, impact: null });
    // 确认框里的作品名与时间只能来自预检：列表行上的 `packageTitle` 是存快照当时
    // 记下的，串包之后是旧值、会骗人（交接第 1 条）。
    const impact = await fetchRestoreImpact(version.id);
    setConfirming((held) =>
      held !== null && held.version.id === version.id ? { ...held, impact } : held,
    );
  };

  const restore = async (version: HistoryVersion, clock: string) => {
    if (busy) return;
    setBusy(true);
    const result = await restoreHistoryVersion(version.id);
    const message = restoreOutcomeMessage(result, clock);
    setNotice(message);
    setConfirming(null);
    setBusy(false);
    if (result.ok) {
      // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次。
      // 主路现在不重载了（调用点走 `session.reloadWork()`），所以送到作者眼前的是
      // 调用点那条顶栏横幅——它拿的就是这个参数，而这个面板会在同一拍被关掉。
      // 上面这一次 `setNotice` 留着：读不回来那条兜底路要整页重载，重载之前作者能
      // 看到的只有面板里这一句。
      onRestored(result.value, message);
      return;
    }
    // 失败里有一种是「这一份刚被自动清理掉了」，列表因此已经过期。
    await reload();
  };

  const view = historyListView(load);

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={HISTORY_TITLE}
        className="relative flex max-h-full w-[560px] max-w-full flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-[#273331]">
            {HISTORY_TITLE}
          </div>
          <button
            type="button"
            aria-label={`关闭${HISTORY_TITLE}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 px-6 py-4">
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="给这一份起个名字"
            aria-label="这一份叫什么"
            className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
          />
          <button
            type="button"
            disabled={!canSave(label) || busy}
            onClick={() => void save()}
            className="shrink-0 rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
          >
            存一份
          </button>
        </div>

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-3 shrink-0 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]"
          >
            {notice}
          </p>
        )}

        <Rule />

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {view.state === "loading" && (
            <p className="px-3 py-6 text-center text-[13px] text-[#a1968b]">
              正在读{HISTORY_TITLE}…
            </p>
          )}
          {view.state === "unavailable" && (
            <p className="mx-3 rounded-lg bg-[#fdf1e6] px-3 py-3 text-[13px] leading-6 text-[#9a5a00]">
              {view.message}
            </p>
          )}
          {view.state === "empty" && (
            <p className="px-3 py-6 text-center text-[13px] leading-6 text-[#a1968b]">
              还没有存下任何一份。
            </p>
          )}
          {view.state === "ready" && (
            <>
              {view.groups.manual.length > 0 && (
                <>
                  <div className="px-3 pb-1 pt-2 text-[12px] text-[#8d8277]">
                    你自己存的
                  </div>
                  <ul aria-label="你自己存的">
                    {view.groups.manual.map((version) => (
                      <Row
                        key={version.id}
                        version={version}
                        now={now}
                        onRestore={() => void openConfirm(version)}
                      />
                    ))}
                  </ul>
                </>
              )}
              {view.groups.automatic.length > 0 && (
                <>
                  {/* 自动的默认折叠：它们是兜底，不是作者要找的那一条，而列表每多
                      一条噪音，那一条就更难找（design 5.2）。 */}
                  <button
                    type="button"
                    aria-expanded={automaticOpen}
                    onClick={() => setAutomaticOpen(!automaticOpen)}
                    className="mt-2 flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
                  >
                    <Glyph name={automaticOpen ? "close" : "plus"} className="text-[11px]" />
                    {automaticSummary(view.groups.automatic.length)}
                  </button>
                  {automaticOpen && (
                    <ul aria-label={automaticSummary(view.groups.automatic.length)}>
                      {view.groups.automatic.map((version) => (
                        <Row
                          key={version.id}
                          version={version}
                          now={now}
                          onRestore={() => void openConfirm(version)}
                        />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {confirming !== null && (
          <ConfirmDialog
            confirming={confirming}
            now={now}
            restoring={busy}
            onCancel={() => setConfirming(null)}
            onConfirm={(clock) => void restore(confirming.version, clock)}
          />
        )}
      </div>
    </div>
  );
}
