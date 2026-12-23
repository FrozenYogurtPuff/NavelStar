import { CHAPTER_STATUSES, CHAPTER_STATUS_LABEL, commonStatus, statusOf } from "../chapterStatus";
import { recordChangeUndo } from "../history/deleteUndo";
import { chapterLabel } from "../model";
import { useLiveLock, useSession } from "../session";
import type { ChapterStatus } from "../types";
import { shiftedOrder, type RowMenuItem } from "./RowMenu";

/**
 * 卷改名、卷上移 / 下移、故事线改名的界面入口（单子 UIPOLISH 1；从前 `session.renameVolume` / `reorderVolumes` / `renameStoryLine` 只有采纳 AI 提议会调用）。
 * 章树和大纲页的卷头、故事线左栏和正页段头走这一份，几处说同一句话：
 *
 * - **拦**：画着 AI 影子（live、审阅）、这一页只能看时按不下去，说的是同一处别的改动说的那一句（`useLiveLock().step`：「……先不能重命名……」）。
 * - **写**：走会话那几只手（写入链、乐观更新、失败回滚、`describe` 进历史），这里不自己发请求。
 * - **能撤销**：做完记一笔（`recordChangeUndo`），底下那一行「撤销」/ ⌘Z 反着再写一笔（同删除那一叠，后做的先撤）。
 */
export function useStructureEdits() {
  const session = useSession();
  const lock = useLiveLock();
  const blocked = (what: string): string | null => (session.writeLocked ? lock.step(what) : null);
  const volumeTitle = (id: string) => session.planWork.volumes.find((one) => one.id === id)?.title;
  const lineTitle = (id: string) => session.planWork.lines.find((one) => one.id === id)?.title;

  /** 卷改名。名字原样交给会话（它挡空名）；一个字没改不发。交回拒绝的那一句，成了是 `null`。 */
  const renameVolume = (id: string, title: string): string | null => {
    if (blocked("重命名") !== null) return blocked("重命名");
    const before = volumeTitle(id);
    if (before === undefined) return "这一卷已经不在了";
    if (title === before) return null;
    const refused = session.renameVolume(id, title);
    if (refused !== undefined) return refused.why;
    recordChangeUndo(title, {
      done: `已将「${before}」重命名为「${title}」`,
      undoLabel: "撤销",
      undone: `已撤销重命名，卷名回到「${before}」。`,
      revert: () => session.renameVolume(id, before)?.why ?? true,
    });
    return null;
  };

  /** 卷往前 / 往后挪一格（全书卷的先后，`reorderVolumes`）。已经在头 / 尾的挪不动、不发。 */
  const moveVolume = (id: string, by: -1 | 1): void => {
    if (blocked(by < 0 ? "上移" : "下移") !== null) return;
    const before = session.planWork.volumes.map((one) => one.id);
    const next = shiftedOrder(before, id, by);
    if (next === null) return;
    const title = volumeTitle(id) ?? "";
    session.reorderVolumes(next);
    const verb = by < 0 ? "上移" : "下移";
    recordChangeUndo(title, {
      done: `已${verb}「${title}」`,
      undoLabel: "撤销",
      undone: `已撤销${verb}「${title}」。`,
      revert: () => {
        const now = session.planWork.volumes.map((one) => one.id);
        // 卷数变了（中间新增、删了一卷）：原样那一份对不上，不硬写。
        if (now.length !== before.length || before.some((one) => !now.includes(one))) return "卷在那之后又有增删，没法原样撤销";
        session.reorderVolumes(before);
        return true;
      },
    });
  };

  /** 能不能往前 / 往后挪（菜单里那两项灰不灰）。 */
  const canMoveVolume = (id: string, by: -1 | 1): boolean => shiftedOrder(session.planWork.volumes.map((one) => one.id), id, by) !== null;

  /** 故事线改名。同卷改名。 */
  const renameLine = (id: string, title: string): string | null => {
    if (blocked("重命名") !== null) return blocked("重命名");
    const before = lineTitle(id);
    if (before === undefined) return "这条故事线已经不在了";
    if (title === before) return null;
    const refused = session.renameStoryLine(id, title);
    if (refused !== undefined) return refused.why;
    recordChangeUndo(title, {
      done: `已将故事线「${before}」重命名为「${title}」`,
      undoLabel: "撤销",
      undone: `已撤销重命名，故事线名回到「${before}」。`,
      revert: () => session.renameStoryLine(id, before)?.why ?? true,
    });
    return null;
  };

  /**
   * 章节状态（CHAPTERSTATE）：这几章都改成 `status`（章树多选着几章时一次改几章，一笔写）。已经是这一档的那几章不发；一章都不用改就什么都不做。
   * 做完记一笔能撤销的（`recordChangeUndo`）：撤销时各回各原来那一档（同一笔反着写回去），同卷改名那一叠、⌘Z 一次只撤最近一步。
   */
  const setChapterStatus = (ids: readonly string[], status: ChapterStatus): void => {
    if (blocked("改状态") !== null) return;
    const chapters = ids.flatMap((id) => session.planWork.chapters.filter((chapter) => chapter.id === id));
    const before = new Map(chapters.filter((chapter) => statusOf(chapter) !== status).map((chapter) => [chapter.id, statusOf(chapter)] as const));
    if (before.size === 0) return;
    const next = new Map([...before.keys()].map((id) => [id, status] as const));
    const refused = session.setChapterStatuses(next);
    if (refused !== undefined) {
      session.reportRefusal(`状态没有改：${refused.why}`);
      return;
    }
    const one = before.size === 1 ? chapterLabel(session.planWork, [...before.keys()][0]) : null;
    const word = CHAPTER_STATUS_LABEL[status];
    const back = commonStatus([...before.values()].map((value) => ({ status: value })));
    recordChangeUndo(one ?? `${before.size} 章`, {
      done: one !== null ? `已将「${one}」标为${word}` : `已将 ${before.size} 章标为${word}`,
      undoLabel: "撤销",
      undone:
        one !== null
          ? `已撤销，「${one}」回到${CHAPTER_STATUS_LABEL[back ?? "draft"]}。`
          : back !== null
            ? `已撤销，${before.size} 章回到${CHAPTER_STATUS_LABEL[back]}。`
            : `已撤销，${before.size} 章回到原来的状态。`,
      revert: () => session.setChapterStatuses(before)?.why ?? true,
    });
  };

  return { blocked, renameVolume, moveVolume, canMoveVolume, renameLine, setChapterStatus };
}

/**
 * 章那一行右键菜单（CHAPTERSTATE）：「标为草稿」「标为定稿」「标为已发布」三项，这几章现在都是的那一档打勾、灰着（「已经是定稿」）。
 * `ids` 是要改的那几章：右键的那一章在勾着的几章里就是勾着的全部，不在就只是它自己（同访达）。
 */
export function chapterStatusMenuItems(edits: ReturnType<typeof useStructureEdits>, chapters: readonly { id: string; status?: ChapterStatus }[]): RowMenuItem[] {
  const now = commonStatus(chapters.map((chapter) => ({ status: statusOf(chapter) })));
  return CHAPTER_STATUSES.map((status) => ({
    label: `标为${CHAPTER_STATUS_LABEL[status]}`,
    checked: now === status,
    blocked: edits.blocked("改状态") ?? (now === status ? (chapters.length === 1 ? `已经是${CHAPTER_STATUS_LABEL[status]}` : `这几章都已经是${CHAPTER_STATUS_LABEL[status]}`) : null),
    act: () => edits.setChapterStatus(chapters.map((chapter) => chapter.id), status),
  }));
}

/** 卷头右键菜单那三项（章树、大纲页卷头同一份）：「重命名」「上移」「下移」。已经在头 / 尾的那一项灰着。 */
export function volumeMenuItems(edits: ReturnType<typeof useStructureEdits>, id: string, startRename: () => void): RowMenuItem[] {
  return [
    { label: "重命名", blocked: edits.blocked("重命名"), act: startRename },
    { label: "上移", blocked: edits.blocked("上移") ?? (edits.canMoveVolume(id, -1) ? null : "已经是第一卷"), act: () => edits.moveVolume(id, -1) },
    { label: "下移", blocked: edits.blocked("下移") ?? (edits.canMoveVolume(id, 1) ? null : "已经是最后一卷"), act: () => edits.moveVolume(id, 1) },
  ];
}
