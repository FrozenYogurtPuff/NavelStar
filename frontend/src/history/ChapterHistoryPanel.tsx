import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchChapterHistoryVersion,
  listChapterHistory,
  saveChapterText,
  type ChapterHistoryDetail,
  type ChapterHistoryEntry,
  type Fetched,
} from "../api/writes";
import { markClass } from "../diff";
import { Glyph, Rule } from "../ui";
import {
  chapterAutomaticSummary,
  chapterCompareView,
  chapterHistoryView,
  chapterRestoreConfirmView,
  chapterRestoreOutcomeMessage,
  chapterVersionClock,
  chapterVersionState,
  type ChapterVersionRow,
} from "./chapterVersions";
import { versionTitle } from "./versions";

/**
 * 「本章历史」：同样那几份存档，只看当前这一章。
 *
 * **判断不在这里**，全在 `chapterVersions.ts`——哪些排在上面、一行说什么、确认框
 * 说什么、失败说什么。这个文件只负责取数、把结果交给那些函数、把答案画出来。和
 * `HistoryPanel.tsx` 同一个分法、同一个理由。
 *
 * 只有「一行叫什么」是越过 `chapterVersions.ts` 直接从 `versions.ts` 借的
 * （`versionTitle`，和作品级那一面用的是同一个函数、同一次调用）：那一句必须两张面板
 * 一字不差，中间再放一层转发就又多了一个能改坏的地方。理由写在 `chapterVersions.ts`
 * 「一行叫什么」那段。
 *
 * 和作品级那个「历史版本」面板的关系：**读的是同一批存档，动的东西差一个数量级。**
 * 那边还原的是整部作品（`POST /history/{id}/restore`，连世界观、计划、时间线一起
 * 换掉），这边只把一章正文写回去。所以这边没有「存一份」，也没有「还原」这个动词
 * ——按钮上写的是「拿回这一章」。两个入口挨在正文抬头上，词形必须一眼分得开。
 */

type Viewing = {
  row: ChapterVersionRow;
  /** `null` 表示这一份的正文还没回来。 */
  detail: Fetched<ChapterHistoryDetail> | null;
};

function Row({
  row,
  now,
  onOpen,
}: {
  row: ChapterVersionRow;
  now: Date;
  onOpen: () => void;
}) {
  const title = versionTitle(row);
  return (
    <li>
      {/*
        整行是一颗按钮，而不是「一行字 + 右边一颗小按钮」：这一格里点一行永远只有
        一个意思（打开这一份），没有第二个动作要和它抢位置。不在场、读不出来的那两
        种也照样点得开——理由在 `chapterCompareView` 上：列表是一次请求，正文是另一
        次，行上写的状态不保证到点开那一刻还成立，而那时候要说的是当时那句实话。
      */}
      <button
        type="button"
        aria-label={`查看 ${title}`}
        onClick={onOpen}
        className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition hover:bg-[#f5f1eb]"
      >
        <span className="min-w-0">
          <span className="block truncate text-[13px] text-[#3f3934]">{title}</span>
          {/* 真实时钟。和作品级那一面同一个 `clockLabel`。 */}
          <span className="mt-0.5 block text-[12px] text-[#a1968b]">
            {chapterVersionClock(row, now)}
          </span>
        </span>
        <span className="shrink-0 text-[12px] tabular-nums text-[#a1968b]">
          {chapterVersionState(row)}
        </span>
      </button>
    </li>
  );
}

function ConfirmDialog({
  versionText,
  currentText,
  clock,
  restoring,
  onCancel,
  onConfirm,
}: {
  versionText: string;
  currentText: string;
  clock: string;
  restoring: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const view = chapterRestoreConfirmView(versionText, currentText, clock);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="拿回这一章确认"
      className="absolute inset-0 z-10 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-[#3f3934]">{view.prompt}</p>
        {/* 覆盖多少字：这一句是作者真正要判断的那一句，所以给它自己的一块底色。 */}
        <p className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
          {view.cost}
        </p>
        <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">{view.reassurance}</p>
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
            disabled={restoring}
            onClick={onConfirm}
            className="rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
          >
            {restoring ? "正在换回…" : "拿回这一章"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Compare({
  viewing,
  currentText,
  now,
  onBack,
  onRestore,
}: {
  viewing: Viewing;
  currentText: string;
  now: Date;
  onBack: () => void;
  onRestore: (versionText: string, clock: string) => void;
}) {
  const view = chapterCompareView(viewing.detail, currentText);
  const clock = chapterVersionClock(viewing.row, now);
  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="mb-2 flex items-center gap-1.5 rounded-lg px-3 py-2 text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
      >
        <Glyph name="back" className="text-[11px]" />
        所有存档
      </button>
      <div className="px-3">
        <div className="text-[13px] text-[#3f3934]">
          {versionTitle(viewing.row)}
        </div>
        <div className="mt-0.5 text-[12px] text-[#a1968b]">{clock}</div>

        {view.state === "loading" && (
          <p className="py-6 text-center text-[13px] text-[#a1968b]">
            正在读这一份…
          </p>
        )}
        {(view.state === "nothing" || view.state === "unavailable") && (
          <p className="mt-3 rounded-lg bg-[#fdf1e6] px-3 py-3 text-[13px] leading-6 text-[#9a5a00]">
            {view.message}
          </p>
        )}
        {view.state === "ready" && (
          <>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-[12px] tabular-nums text-[#8d8277]">
                {view.summary}
              </span>
              {!view.changed && (
                <span className="text-[12px] text-[#b0a498]">和现在一模一样</span>
              )}
            </div>
            {/*
              对照的长相照抄设定卡那一处（`variants/VersionDiff.tsx`）：同一个
              `diffChars` 方向、同一对底色（`diff.ts` 的 `markClass`，全仓唯一写着
              那两串颜色的地方）。这一格没有新造第二种 diff 观感。

              多的只有 `whitespace-pre-wrap`：那边对的是一段卡片描述，这边对的是整章
              正文，分段全靠换行——不留白就会糊成一大坨，那不是同一种观感，那是没法读。
            */}
            <p className="mt-2 whitespace-pre-wrap font-serif text-[16px] leading-8 text-[#5a5149]">
              {view.parts.map((part, index) => (
                <span key={index} className={markClass(part.kind)}>
                  {part.text}
                </span>
              ))}
            </p>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => onRestore(view.text, clock)}
                className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
              >
                拿回这一章
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function ChapterHistoryPanel({
  chapterId,
  chapterName,
  currentText,
  onClose,
  onRestored,
}: {
  chapterId: string;
  chapterName: string;
  /**
   * 屏幕上这一章此刻的样子，**含还没落库的草稿**。
   *
   * 确认框要说「现在的多少字会被覆盖」，作者眼里的「现在」就是他正看着的这一份。
   * 拿服务端那一份去数，他刚敲进去还没保存的那一段就不在这个数里，而那一段照样会没。
   */
  currentText: string;
  onClose: () => void;
  /**
   * 换回去成功之后。**调用点必须把本地状态换掉**（`session.reloadWork()`）：这里发的
   * 是一次 `PUT /chapters/{id}/text`，服务端的正文变了，而屏幕上那一份、草稿、写入
   * 队列的已确认值都还停在换之前——不换掉，作者下一个字会把刚拿回来的东西再覆盖掉。
   *
   * `message` 是已经组装好的那句回执。面板自己也显示一次，因为它不会被这一下带走。
   */
  onRestored: (message: string) => void;
}) {
  const [load, setLoad] = useState<Fetched<ChapterHistoryEntry[]> | null>(null);
  const [automaticOpen, setAutomaticOpen] = useState(false);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [confirming, setConfirming] = useState<{ text: string; clock: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  /** 「今天 / 昨天」相对这一刻算，而这一刻在面板开着的时候不该动。同 `HistoryPanel`。 */
  const now = useMemo(() => new Date(), []);

  const reload = useCallback(async () => {
    setLoad(await listChapterHistory(chapterId));
  }, [chapterId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = async (row: ChapterVersionRow) => {
    setViewing({ row, detail: null });
    const detail = await fetchChapterHistoryVersion(chapterId, row.versionId);
    setViewing((held) =>
      held !== null && held.row.id === row.id ? { ...held, detail } : held,
    );
  };

  const restore = async (text: string, clock: string) => {
    if (busy) return;
    setBusy(true);
    /**
     * **拿回来就是一次普通的正文修改**，走的是所有人写字都走的那条路
     * （`PUT /chapters/{id}/text`）。理由写在 `chapterVersions.ts` 的文件头：走这条
     * 路，这一次覆盖自己也会进历史，所以换错了还能再换回来；专开一条还原端点会绕
     * 开正文那条路，也就绕开了那份可回头的记录。
     */
    const result = await saveChapterText(chapterId, { text });
    const message = chapterRestoreOutcomeMessage(result, clock);
    setNotice(message);
    setConfirming(null);
    setBusy(false);
    if (result.ok) {
      setViewing(null);
      onRestored(message);
      return;
    }
    // 失败里有一种是「这一章已经不在了」，列表因此已经过期。
    await reload();
  };

  const view = chapterHistoryView(load);

  return (
    /*
      右侧抽屉，不是居中模态。**遮罩仍旧是 `fixed inset-0`**：作者裁决保留的是这具
      壳子的样子（原「修订历史」那一张，右贴边 410px、`border-l`、不圆
      角），而那一张的遮罩是 `absolute`，只盖得住正文那一片——侧栏照点，换得了章。
      这一格问的是「当前这一章」，换章之后开着的就成了上一章的历史。所以搬过来的只
      有几何：定位、宽度、那条左边线；盖满整屏这件事一个字不改（理由写在
      `VariantAWrite.tsx` 那个 `chapterHistoryOpen` 头上）。

      **只有内层滚。** 外面这层不给高度约束以外的任何滚动：抬头 `shrink-0`、列表
      `flex-1 overflow-y-auto` 那套原样留着，抽屉自己 `overflow-hidden`。两层都滚就
      是两根滚动条——那具壳子是整张 `overflow-y-auto` 连抬头一起滚的，那一半
      **没有**抄过来。
    */
    <div
      className="fixed inset-0 z-40 bg-[#172c2a]/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="本章历史"
        className="absolute right-0 top-0 flex h-full w-[410px] max-w-full flex-col overflow-hidden border-l border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="min-w-0">
            <div className="font-serif text-[17px] font-semibold text-[#273331]">
              本章历史
            </div>
            <div className="mt-0.5 truncate text-[12px] text-[#a1968b]">
              {chapterName}
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭本章历史"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </div>

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-3 mt-3 shrink-0 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]"
          >
            {notice}
          </p>
        )}

        <Rule />

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {viewing !== null ? (
            <Compare
              viewing={viewing}
              currentText={currentText}
              now={now}
              onBack={() => setViewing(null)}
              onRestore={(text, clock) => setConfirming({ text, clock })}
            />
          ) : (
            <>
              {view.state === "loading" && (
                <p className="px-3 py-6 text-center text-[13px] text-[#a1968b]">
                  正在读本章历史…
                </p>
              )}
              {view.state === "unavailable" && (
                <p className="mx-3 rounded-lg bg-[#fdf1e6] px-3 py-3 text-[13px] leading-6 text-[#9a5a00]">
                  {view.message}
                </p>
              )}
              {/*
                这一支和下面那句 `notice` 是两件事，**不能并成一片空白**：这里说的是
                「一份存档都没有过」，下面说的是「存档有，这一章在里面一次都没出现过」。
                后者照画整张列表，因为存档确实在那儿。
              */}
              {view.state === "empty" && (
                <p className="px-3 py-6 text-center text-[13px] leading-6 text-[#a1968b]">
                  {view.message}
                </p>
              )}
              {view.state === "ready" && (
                <>
                  {view.notice !== null && (
                    <p className="mx-3 mb-2 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]">
                      {view.notice}
                    </p>
                  )}
                  {view.groups.manual.length > 0 && (
                    <>
                      <div className="px-3 pb-1 pt-2 text-[12px] text-[#8d8277]">
                        你自己存的
                      </div>
                      <ul aria-label="你自己存的">
                        {view.groups.manual.map((row) => (
                          <Row
                            key={row.id}
                            row={row}
                            now={now}
                            onOpen={() => void open(row)}
                          />
                        ))}
                      </ul>
                    </>
                  )}
                  {view.groups.automatic.length > 0 && (
                    <>
                      {/* 自动的默认折叠，同作品级那一面：它们是兜底，不是作者要找的那一条。 */}
                      <button
                        type="button"
                        aria-expanded={automaticOpen}
                        onClick={() => setAutomaticOpen(!automaticOpen)}
                        className="mt-2 flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
                      >
                        <Glyph
                          name={automaticOpen ? "close" : "plus"}
                          className="text-[11px]"
                        />
                        {chapterAutomaticSummary(view.groups.automatic.length)}
                      </button>
                      {automaticOpen && (
                        <ul
                          aria-label={chapterAutomaticSummary(
                            view.groups.automatic.length,
                          )}
                        >
                          {view.groups.automatic.map((row) => (
                            <Row
                              key={row.id}
                              row={row}
                              now={now}
                              onOpen={() => void open(row)}
                            />
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {confirming !== null && (
          <ConfirmDialog
            versionText={confirming.text}
            currentText={currentText}
            clock={confirming.clock}
            restoring={busy}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void restore(confirming.text, confirming.clock)}
          />
        )}
      </div>
    </div>
  );
}
