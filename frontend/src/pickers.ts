import { manuscriptCharacterCount } from "./manuscript";
import {
  beatsInTextOrder,
  chapterLabel,
  planNodeNumberLabel,
  project,
  standingAt,
  tensedCards,
  timeNodesInFolder,
  timeOrder,
  timePointUsage,
  timeTitle,
  volumeBuckets,
} from "./model";
import { stepUpdate } from "./versionRail";
import type { NarrativePoint, Tensed, Work } from "./types";

/**
 * Rows for the two structure pickers. Both trees are flattened to an array
 * with a depth, the same way the timeline page renders — filtering is then a
 * filter and folding is a slice, neither of which a recursive component gives
 * for free.
 */
export type PickerRow = {
  id: string;
  label: string;
  depth: number;
  /** Groups are shown but cannot be chosen; they are not what the field holds. */
  selectable: boolean;
  /** Trailing detail: granularity for chapters, reference counts for moments. */
  hint: string;
  /**
   * 名字下面折行的一段说明（「添加内置技能」「添加外部技能」那两把：技能的 description，作者 10-10「每行是技能名字 + 说明」）。说明常有上百字，放进
   * `hint` 那一格（靠右、不缩）会把名字挤没，所以另起一行。不给就没有这一行，DOM 一个字节不变。
   */
  description?: string;
  expandable: boolean;
  /**
   * Multi-select decoration, same vocabulary as `RailTick` on a card's version
   * rail: solid where the card says something of its own, hollow where it
   * carries the earlier version forward. Left undefined by the pickers that
   * are not about one card's versions, and then nothing is drawn.
   */
  updated?: boolean;
  /** Current story time falls here — or, on a group row, somewhere inside it. */
  now?: boolean;
  /**
   * Why this one row cannot be taken, when it cannot — the row-by-row form of
   * `TreePicker`'s `unavailable`, drawn the same way.
   *
   * The prop form gives one reason to a whole set of rows, which is right when
   * the reason is the caller's («已添加»). This form is for when the reason is
   * the row's own and differs between them: on a card's moments, one row is
   * blocked because the card has not appeared yet and the next because it has
   * already ended. Neither form is written into the picker itself.
   */
  unavailable?: string;
  /**
   * Where this row sits in the source tree. Only the picker that can create a
   * row fills it in — without it the gaps between rows have no target, and
   * insert mode is not offered at all.
   */
  place?: { parentId: string | null; position: number };
  /**
   * 搜索时除了 `label` 还认这几个词（设定 / 关系卡的别名：搜「沈夜官」要找得到沈砚）。只有浮窗侧栏的目录填；模态选择器不填，
   * 搜法和从前一样只看 `label`。
   */
  keywords?: readonly string[];
  /**
   * 第 0 层的行归哪一段。画出来的相邻两个第 0 层行分属两段，`TreeList` 在它们中间画一条淡分割线（浮窗侧栏：笔记那一组和书里的
   * 那些组）。只有浮窗侧栏的目录填；模态选择器不填，一条线都不画。
   */
  division?: string;
  /**
   * 这一行是一个文件夹（笔记文件夹，作者自己建的；`cardDirectory.ts` 的 `folderRowId`）：不能选（它不是卡），能折叠，`TreeList` 画成
   * 带文件夹记号的普通一行，不是灰字抬头。只有目录（和从它来的 `cardPickerRows`）填。
   */
  folder?: boolean;
};

/**
 * A slot between two rows, resolved to the tree.
 *
 * The gaps on an indented list are not a total description of the tree: where
 * the list steps back out — the last moment of a stretch, then the next
 * stretch's header — one gap stands for two or three real slots. This picks
 * the innermost of them: 「right after that row, alongside it」.
 *
 * Choosing the innermost costs nothing in story order: the timeline is walked
 * in pre-order, so «last inside this folder» and «first outside it» are the
 * same rank. What differs is which folder the new moment belongs to, and that
 * is a drag away on the timeline page.
 */
export type InsertTarget = { parentId: string | null; position: number };

/** `chapterId` or `chapterId:beatId`, matching narrativeIndex's key shape. */
export function pointFromRowId(id: string): NarrativePoint {
  const [chapterId, beatId] = id.split(":");
  return { chapterId, beatId: beatId ?? null };
}

export function rowIdFromPoint(point: NarrativePoint): string {
  return point.beatId ? `${point.chapterId}:${point.beatId}` : point.chapterId;
}

/**
 * 卷 → 章 → 节拍, in the same order as buildNarrativeOrder so the picker and
 * every position comparison agree. A volume is not a narrative position, so it
 * groups but cannot be picked.
 *
 * 节拍按正文里的起点排（`beatsInTextOrder`，和左侧「卷与章」树同一个函数）。~~从前按
 * `position`~~：左侧树 09-27 改成正文顺序以后，这里再按 `position` 就是同一章的几拍在两处
 * 摆的先后不一样，作者在这里挑「从这一拍到那一拍」时看到的上下和树里对不上。
 */
export function chapterPickerRows(work: Work): PickerRow[] {
  const rows: PickerRow[] = [];

  const pushChapter = (chapterId: string, depth: number) => {
    const chapter = work.chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    const beats = beatsInTextOrder(chapter.beats);
    rows.push({
      id: chapter.id,
      // 这棵树一行只画一个 `label`，`TreePicker` 那边没有另开一格放号，所以号拼在
      // 这里。**这里比别处更要紧**：作者要在这棵树上挑一个位置，而一章和一个节拍
      // 完全可以同名（样例包里 c2 和 b2 都叫「名册」），没有号就是两行一模一样的
      // 字、点哪一行全凭运气；再加上空名章，那两行连字都没有。
      label: chapterLabel(work, chapter.id),
      depth,
      selectable: true,
      hint: "整章",
      expandable: beats.length > 0,
    });
    beats.forEach((beat) =>
      rows.push({
        id: `${chapter.id}:${beat.id}`,
        label: beat.title,
        depth: depth + 1,
        selectable: true,
        hint: `${beat.range === null ? 0 : Math.max(0, beat.range.end - beat.range.start)} 字`,
        expandable: false,
      }),
    );
  };

  work.volumes.forEach((volume) => {
    const chapters = work.chapters.filter(
      (chapter) => chapter.volumeId === volume.id,
    );
    rows.push({
      id: volume.id,
      label: volume.title,
      depth: 0,
      selectable: false,
      hint: `${chapters.length} 章`,
      expandable: chapters.length > 0,
    });
    chapters.forEach((chapter) => pushChapter(chapter.id, 1));
  });

  // Chapters outside any known volume stay reachable rather than vanish.
  const known = new Set(work.volumes.map((volume) => volume.id));
  work.chapters
    .filter((chapter) => chapter.volumeId === null || !known.has(chapter.volumeId))
    .forEach((chapter) => pushChapter(chapter.id, 0));

  return rows;
}

/**
 * The timeline's folder tree. A folder is a stretch of time, not a moment, so
 * it groups but cannot be picked — the same invariant the rest of the app
 * holds. 初始 is not in the tree; the picker offers it separately.
 */
export function timePickerRows(work: Work): PickerRow[] {
  const order = timeOrder(work);
  return order.flat.map(({ node, depth }) => {
    if (node.kind === "folder") {
      const range = order.subtree.get(node.id);
      const held =
        range === undefined
          ? 0
          : order.flat
              .slice(range[0] + 1, range[1] + 1)
              .filter((row) => row.node.kind === "point").length;
      return {
        id: node.id,
        label: node.title,
        depth,
        selectable: false,
        hint: `${held} 个时间点`,
        expandable: held > 0,
        place: { parentId: node.parentId, position: node.position },
      };
    }
    const usage = timePointUsage(work, node.id);
    return {
      id: node.id,
      label: node.title,
      depth,
      selectable: true,
      hint: `${usage.nodes + usage.textRefs}节点 · ${usage.snapshots}快照`,
      expandable: false,
      place: { parentId: node.parentId, position: node.position },
    };
  });
}

/**
 * Concepts, grouped by type. Flat one level deep — a concept has no children,
 * so the "tree" here is only the grouping, which still earns the shared picker:
 * search, ancestor retention and folding all come for free.
 */
export function conceptPickerRows(work: Work, exclude: string[] = []): PickerRow[] {
  const rows: PickerRow[] = [];
  const byType = new Map<string, typeof work.concepts>();
  work.concepts
    .filter((concept) => !exclude.includes(concept.id))
    .forEach((concept) => {
      const held = byType.get(concept.type) ?? [];
      held.push(concept);
      byType.set(concept.type, held);
    });

  byType.forEach((concepts, type) => {
    rows.push({
      id: `type:${type}`,
      label: type,
      depth: 0,
      selectable: false,
      hint: `${concepts.length}`,
      expandable: true,
    });
    concepts.forEach((concept) => {
      rows.push({
        id: concept.id,
        label: concept.title,
        depth: 1,
        selectable: true,
        hint: relationCountHint(work, concept.id),
        expandable: false,
      });
    });
  });
  return rows;
}

function relationCountHint(work: Work, conceptId: string): string {
  const count = work.relations.filter(
    (relation) => relation.aId === conceptId || relation.bId === conceptId,
  ).length;
  return count > 0 ? `${count}条关系` : "";
}

/**
 * The same tree as `timePickerRows`, told which moments this one card says
 * something of its own at and where the story is standing.
 *
 * Solid/hollow means exactly what it means on the world page's version rail —
 * one visual language for «this card has its own version here», learned once.
 *
 * Moments outside the card's existence range are offered but blocked, with the
 * reason on the row. Taking one would put a version into the sent context that
 * the card itself cannot read at that moment; hiding them instead would leave
 * the author looking for a moment they know is on the timeline. The dimming is
 * the same one 「已添加」 uses — 「这一项存在，但此刻不能选」 is one idea, not one
 * per caller — and widening the range un-blocks them with nothing to undo.
 */
export function momentPickerRows(
  work: Work,
  card: Tensed,
  nowId: string | null,
): PickerRow[] {
  return timePickerRows(work).map((row) => {
    if (!row.selectable) {
      // A folder cannot be picked, so it gets no bullet — but it still has to
      // say 此刻 is inside, or folding one hides the author's own position.
      const inside = timeNodesInFolder(work, row.id);
      return { ...row, now: inside.some((node) => node.id === nowId) };
    }
    const standing = standingAt(work, card, row.id);
    return {
      ...row,
      updated: row.id in card.snapshots,
      now: row.id === nowId,
      unavailable:
        standing === "not-yet"
          ? "这一刻卡未登场"
          : standing === "ended"
            ? "这一刻卡已退场"
            : undefined,
    };
  });
}

export type MomentDefault = {
  /** Which versions to start on, in story order. `null` is 初始. */
  selected: (string | null)[];
  /**
   * This card changes at 此刻 and there is an earlier version to contrast it
   * with — the reason two moments were chosen rather than one.
   */
  changingNow: boolean;
};

/**
 * Which versions of a card to take when the author has not said.
 *
 * Normally the one in force right now, and nothing else — a card with one
 * version is sent without a time point name at all.
 *
 * But a card that has its own version *exactly* at 此刻 is a card that is
 * changing in the passage being written, and the pair before/at is what makes
 * that legible. Choosing both is a default rather than a rule: 重置默认 comes
 * back to it, and the author can drop either half.
 */
export function defaultMoments(
  work: Work,
  card: Tensed,
  nowId: string | null,
): MomentDefault {
  // A version the card cannot read here is not a version it turns on here, so
  // 此刻正在改变 must not fire for one. `stepUpdate` already skips them going
  // backwards, which leaves only 此刻 itself to check.
  const ownVersionNow =
    nowId === null
      ? card.description.trim() !== ""
      : nowId in card.snapshots && standingAt(work, card, nowId) === "active";
  const previous = stepUpdate(work, card, nowId, -1);
  // Nothing earlier to contrast with: the card is not turning here, it is
  // simply starting. One version, and no 转变 wording downstream.
  if (!ownVersionNow || previous === undefined) {
    return { selected: [nowId], changingNow: false };
  }
  return { selected: [previous, nowId], changingNow: true };
}

/* ———————————————————————————— 上下文「＋添加」那几组 ———————————————————————————— */
/*
 * 从 `VariantAWrite.tsx` 的 `AddPicker` 里**原样**挪过来的（设计 `docs/float-cards-design.md` §3、单子 F2 第 2 条）：那里只剩选中之后
 * 怎么进上下文，行怎么排、叫什么、右边那行小字写什么都在这里。`AddPicker` 的测试原样过。
 */

/**
 * 选择器右边那一行小字：这一卷 / 这一章的纲目写了多少。
 *
 * 措辞**和数字**都跟 `buildOutlineEntry` 给那一行的 badge 一致（`N 字` / 「还没写」）
 * ——选的时候看见的那句话，加进清单之后还是同一句，作者不用在两套说法之间对账。
 *
 * **这一行里故意有两把尺，不要统一。** 理由整段写在 `contextList.ts` 的
 * `buildOutlineEntry` 上（那段注释的头一句就是「这一行里故意有两把尺，不要统一」），
 * 这里只记结论：「有没有写过」用 `outline.length > 0`，判的是原始字符串的真假，对上后
 * 端 `backend/context_list.py` 的 `if outline else '还没写'`——一份只敲了个换行的纲目
 * 两边都得算「写过」；「写了多少字」才用 `manuscriptCharacterCount`（`/\s/g`，不数空
 * 白），对上后端的 `manuscript_character_count`。把这个判断也一起换成新尺子，会让同一
 * 份纲目前端说「还没写」、后端说「写过」。
 *
 * 2026-09-10：这是 `7fae8d1` 漏掉的一处。那一笔的提交信息说「前端还有四处在用
 * `.length`」，改的也确实是那四处（`fixture.ts` 的 `wordCount`、`contextList.ts` 的
 * `chapterWords` 兜底支、`session.tsx` 里同形状的那一支、`contextList.ts` 的纲目角
 * 标）——这个函数是没被数进去的第五处，也是最后一处。漏的代价看得见：样例书卷一那段
 * 纲目里有一个换行，选择器上写「36 字」，一屏之外的上下文清单里写「35 字」，同一段
 * 纲目两个数。守卫在 `volumes.test.tsx` 的「卷和章都能选，各自带上写了多少的小字」。
 */
export function outlineHint(outline: string): string {
  return outline.length > 0
    ? `${manuscriptCharacterCount(outline, 0, outline.length)} 字`
    : "还没写";
}

/** 计划节点：线 → 节点（平铺一层，名字带「线 · 编号」，右边是对应时间）。空线不出。 */
export function planNodePickerRows(work: Work): PickerRow[] {
  const rows: PickerRow[] = [];
  work.lines.forEach((line) => {
    const held = work.nodes.filter((node) => node.lineId === line.id);
    if (held.length === 0) return;
    rows.push({
      id: `line:${line.id}`,
      label: line.title,
      depth: 0,
      selectable: false,
      hint: `${held.length}`,
      expandable: true,
    });
    held.forEach((node) =>
      rows.push({
        id: node.id,
        label: `${planNodeNumberLabel(work, node.id)} ${node.title}`.trim(),
        depth: 1,
        selectable: true,
        hint: timeTitle(work, node.timePointId),
        expandable: false,
      }),
    );
  });
  return rows;
}

/**
 * 卷纲与章纲。
 *
 * 卷与章两种都能选，所以卷这一行 `selectable: true`——它和别的选择器里那些
 * 只用来分组的卷不是一回事：一个卷身上有卷纲，卷纲是作者真要送进上下文的东
 * 西。`expandable` 照旧，卷底下还挂着它的章。
 *
 * 「未分卷」那一桶在这里连标题都不画：它不是一个卷，选不了，而一个既选不了
 * 又不用展开就能看见底下几行的分组标题，只是一行占位。
 */
export function outlinePickerRows(work: Work): PickerRow[] {
  const rows: PickerRow[] = [];
  volumeBuckets(work).forEach((bucket) => {
    const volume = bucket.volume;
    if (volume !== null) {
      rows.push({
        id: `volume:${volume.id}`,
        label: volume.title,
        depth: 0,
        selectable: true,
        hint: outlineHint(volume.outline),
        expandable: bucket.chapters.length > 0,
      });
    }
    bucket.chapters.forEach((chapter) =>
      rows.push({
        id: `chapter:${chapter.id}`,
        // 这棵树一行只画一个 `label`，旁边没有号那一格——上面计划节点那一支自己
        // 拼了 `planNodeNumberLabel`，章这一支跟着走 `chapterLabel`。
        label: chapterLabel(work, chapter.id),
        depth: volume === null ? 0 : 1,
        selectable: true,
        hint: outlineHint(chapter.outline),
        expandable: false,
      }),
    );
  });
  return rows;
}

/** 参考资料：平铺，右边是「什么时候用」。 */
export function materialPickerRows(work: Work): PickerRow[] {
  return work.materials.map((material) => ({
    id: material.id,
    label: material.title,
    depth: 0,
    selectable: true,
    hint: material.useWhen,
    expandable: false,
  }));
}

/** 设定与关系：两组，右边是卡的类型，此刻不成立的说一声。 */
export function settingPickerRows(work: Work, nowTimeId: string | null): PickerRow[] {
  const cards = tensedCards(work);
  const rows: PickerRow[] = [];
  (
    [
      ["设定", "concept"],
      ["关系", "relation"],
    ] as const
  ).forEach(([title, kind]) => {
    const held = cards.filter((entry) => entry.kind === kind);
    if (held.length === 0) return;
    rows.push({
      id: `kind:${kind}`,
      label: title,
      depth: 0,
      selectable: false,
      hint: `${held.length}`,
      expandable: true,
    });
    held.forEach((entry) => {
      const standing = project(work, entry.card, nowTimeId).state;
      rows.push({
        id: entry.id,
        label: entry.label,
        depth: 1,
        selectable: true,
        hint:
          standing === "not-yet"
            ? "此刻尚未出现"
            : standing === "ended"
              ? "此刻已不成立"
              : entry.type,
        expandable: false,
      });
    });
  });
  return rows;
}
