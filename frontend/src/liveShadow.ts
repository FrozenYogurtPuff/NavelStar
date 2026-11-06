/**
 * 一条提议在**一棵列表上**该画的影子：哪几行画红影、哪一行上逐字 diff、哪几行绿影
 * 插在谁后面。
 *
 * 章树（创作页左栏）、章行（大纲页）、节拍行（章树里那一截）问的是同一个问题，所以
 * 算只算一次，三处渲染共用这一份。散成三份的话，「挪一章」在章树上画了原位置红影、
 * 在大纲页上只画了绿影，而两边都不报错——作者看见的是两个互相矛盾的屏幕。
 *
 * ## 真实顺序一格不动
 *
 * 这里回的是**画在真实列表旁边的东西**：`rows` 是给已经在屏幕上的那几行加记号，
 * `ghosts` 是插在某一行后面的一行影子。候选一个字都不写进真实的章 / 节拍数组——
 * 提议还没被采纳，作品就不该变（prd「真实数据不随显示改变」）。
 *
 * ## 不按 kind 分岔
 *
 * 和 `liveTarget.ts` 同一条理由，也同一套做法：分岔只看 L2 给的 `paint`。
 *
 * - `fields` 那一族：**`from` 有就画原位置红影，`to` 有就画新位置绿影，两头都没有就是
 *   原地改动、在那一行上逐字 diff**。三句话盖住新添 / 删除 / 挪动 / 改名 / 改范围，
 *   一个 kind 的名字都不用出现。
 * - `structure` 那一族（拆 / 合）：判定层已经把前后两栏整份算好了，按 id 对一遍就够
 *   ——`before` 有 `after` 没有的是被拿掉的那几行（合并那两类就是被并掉的），`after`
 *   有 `before` 没有的是切出来的新行，L2 给的 `subject` 就是「动的是这一行」那一行。
 *
 * ## 记号按行 id 发
 *
 * `rows` 的键是行 id，渲染那一头拿自己这一行的 id 去查。所以**落不到这一组里的记号
 * 自然就落空了**：卷一那棵树查不到卷二那一章的 id。绿影不一样——它插在两行之间，没有
 * 自己的行 id，所以要认组（`LiveGroup`）：不认的话「把第三章挪到卷二」会在每一卷底下
 * 都画一行绿影。
 */

import { CARD_FIELD_KEY_PREFIX, type Fields, type StructureLine, type StructureUnit } from "./changeList";
import type { LiveCardCells, LiveSlot, LiveSpan, LiveTarget } from "./liveTarget";
import { noteTitle, UNVOLUMED_TITLE, volumeBuckets, type VolumeBucket } from "./model";
import type { FieldDef, FieldValue, Work } from "./types";

/**
 * 一行上一格字段的前后。下游拿它做逐字 diff（`diff.ts` 的 `diffChars`）。
 *
 * `key` 是判定层那张表里的字段名（`Fields` 的键，`changeList.ts` §7.1），`label` 是给
 * 人看的那几个字。**两样都要**：名字那一格要画在行上原来放名字的地方，别的格只能另起
 * 一行，而分得开它们的只有 `key`——改名给的是 `title`、改范围给的是 `range`，两条都
 * 是「这一行自己变了」，按顺序取第一格就会把范围的引文画到节拍名的位置上。
 */
export type LiveFieldDiff = { key: string; label: string; before: string; after: string };

/** 真实列表里某一行该加的记号。 */
export type LiveRowMark =
  /**
   * 原位置红影：删掉的、挪走的、被并掉的那几行。
   *
   * **这一行照旧画在原地**，只是罩一层红——不从真实列表里拿掉（prd：真实数据不随
   * 显示改变）。`into` 是「并进〈谁〉」那一句里的那个名字，只有合并那两类有。
   *
   * `moved` 是「它是挪走，不是删掉」。分得开这两件事是因为下游要说的话不一样：真浏览器
   * 里看过一次「挪章」——原位置写着「要删掉」、新位置写着「提议新增」，一次挪动被说成了
   * 两件事，作者读到的是「删一章再建一章」。
   */
  | {
      of: "removed";
      into: string | null;
      moved: boolean;
      /** 解散一个时间轴分组（H 单）：行尾说「解散」（里面的不删，接到它原来的位置）。别的不带。 */
      dissolved?: true;
    }
  /** 这一行上逐字 diff：改名、改范围。 */
  | { of: "changed"; fields: readonly LiveFieldDiff[] }
  /**
   * 「就是这一行」：被拆的那一行、合并之后留下的那一行。
   *
   * 和 `changed` 分开，因为它没有「前→后」可画：拆一章那一刻，这一行的名字一个字
   * 都没变，变的是它后面多出来一行。标出来只为让作者看见动的是哪一行。
   */
  | { of: "focus" };

/** 插在某一行后面的一行绿影。`afterId` 为 `null` = 这一组最前。 */
export type LiveGhost = {
  afterId: string | null;
  title: string;
  /** 这一行是**挪来**的，不是新添的。理由同 `removed` 上的 `moved`。 */
  moved: boolean;
  /** 行尾那半截小字（拆 / 合那两类判定层给了：章是「字数 · N 个节拍」，节拍是引文）。没有就是空串。 */
  note: string;
  /**
   * 新添一条故事线那一颗绿影胶囊前面的颜色点（提议卡 fe-newkinds）：提议里那一格 `color`。只有「故事线新增」有；挪来的线、别的族
   * 都不带这一格（挪来的那一条在原位置那颗胶囊上本来就带着它自己的颜色）。
   */
  color?: string;
  /**
   * 新添的一卷 / 一章（不是挪来的）：那一条记录自己的 id 和它带的纲（卷纲 / 章纲，可以是空串）。只有这两族的新添有。
   *
   * 列表只画名字（同真实那一行），**纲画在大纲页总览那一块和单编里**（作者 10-05：「那这个在live mode里显示有问题，没有正确
   * 预览」——空书上新添一卷带着长卷纲，屏幕上一个字都没有）。`id` 是单编那一篇的键（`VolumesWorkbench` 的 `outlineDocumentKey`）。
   */
  add?: { id: string; outline: string };
  /**
   * 挪来的是哪一个计划节点（作者 10-07：大纲上挪来的那一行绿影要说「连同 N 个子节点」，数子节点得知道是谁）。只有计划树那一族的挪动有；
   * 别的族、新添的都不带——新添的那一个还不在书里，没有子节点可数。
   */
  node?: string;
  /**
   * 新添的那一个计划节点 / 那一条故事线 / 那一个时间点自己的 id（提议里铸好的，还不在书里，C1 1.2；时间点是单子 fe-tp-chain）。同一轮
   * 里别的新节点会挂在它底下、排在它后面、落在这条新线上，别的新时间点会排在它后面——那几行绿影的组和「排在谁后面」说的就是这个 id，
   * 渲染那一头拿它接着往下摆。挪来的、别的族不带。
   */
  newId?: string;
  /**
   * 新添的那一个计划节点带的字段值（C2 B 步，`plan.node.add` 的 `values`，存 id）：绿影那一行照真行的样子画字段小标签（`NodeFieldTags`，
   * 模板是它那条线的；待定新线是那条 `story_line.add` 提议里的）。没带值的、挪来的、别的族不带。
   */
  values?: Readonly<Record<string, FieldValue>>;
  /**
   * 新添的那一条故事线带的作用描述、节点模板（C2 B 步，`story_line.add`）：大纲里新线那一块绿影写模板名和描述，挂在它上面的新节点绿影
   * 按这份模板画小标签。老提议没有就不带。
   */
  line?: { description: string; fields: readonly FieldDef[] };
  /**
   * 新建的那一条关系带的字段值（C2 B 步，`relation.add` 的 `values`），已经翻成给人看的那几行（判定层 `Fields` 里键是 `field:<字段 id>`
   * 的那几行：标签是字段名、值是选项文字）。关系那一段的绿影底下照卡片上那一格的样子画（`CardFieldValues`）。别的族不带。
   */
  fieldCells?: readonly { key: string; label: string; value: string }[];
};

/**
 * **浅不浅**：本轮已经走过的那几处画得很浅，正看着的这一处画正常
 * （作者 2026-09-20：「前面的 T-1 个 step 可以是颜色非常浅的 diff，最后一个 step 是
 * 正常的 diff 显示」）。
 *
 * 这一格只说**哪一层**，不说浅到什么程度——具体多浅是渲染那一头的事（`liveShadowUi`），
 * 判据问的也是关系（浅的那一层不透明度必须低于正常那一层），不是某个写死的数值。
 */
export type LiveFaint = { faint: boolean };

/**
 * 屏幕上同时画着的一层。`faint` 为真 = 本轮已经走过的那几处之一。
 *
 * **次序承重**：这一串按队列的次序给（= 卡片从上往下那一份），而且**正看着的那一条排在
 * 最后**——同一行同时落在两层里时后写的赢，于是它的记号盖在浅影上面。
 */
export type LiveLayer = { target: LiveTarget; faint: boolean };

/** 一层自己算出来的记号，还没说浅不浅。 */
type RawShadow = {
  rows: Record<string, LiveRowMark>;
  ghosts: LiveGhost[];
};

export type LiveShadow = {
  /** 按行 id。没有记号的行不在表里。 */
  rows: Readonly<Record<string, LiveRowMark & LiveFaint>>;
  ghosts: readonly (LiveGhost & LiveFaint)[];
};

/**
 * 画的是哪一组。绿影要认组，理由见抬头。
 *
 * 章那一组的 `volumeId` 为 `null` 是「未分卷」那一桶，是真值——`LiveSlot` 那一头也是
 * 这么记的，两边对得上。
 */
export type LiveGroup =
  | { in: "chapters"; volumeId: string | null }
  | { in: "beats"; chapterId: string }
  /**
   * 故事计划页那棵树里的一层兄弟。**认到 `lineId` + `parentId` 两维**：节点树是多根多层的，
   * 只认 `parentId` 的话，两根脉络下各有一批顶层节点（`parentId` 都是 `null`），一条
   * 「在这根脉络最前新添一个节点」会在**每一根**脉络的最前都画一行绿影。
   */
  | { in: "planNodes"; lineId: string; parentId: string | null }
  /** 时间轴那一层兄弟。`parentId` 为 `null` 是顶层那一组，是真值（同章那一组的 `volumeId`）。 */
  | { in: "timePoints"; parentId: string | null }
  /** 参考资料全书一列，没有分组这一维。 */
  | { in: "materials" }
  /**
   * 设定卡那一列。**没有分组这一维，也没有「排在谁后面」**：这一族没有存下来的顺序，
   * 它排在哪儿由作者当下选的那一档排序说了算（设定页三档：按标题 / 按分类 / 按登场时间）。
   *
   * 所以这一族的绿影**不走 `ghostsAfter`**，走 `conceptGhostsOf`——那一个给的是排序键，
   * 由渲染那一头拿它和真实那一列跑同一个比较器现算位置。理由写在 `conceptGhostsOf` 上。
   */
  | { in: "concepts" }
  /**
   * 某一张概念卡上的关系那一段。
   *
   * **一条关系在两端的卡上都画**（作者要在哪一端看都看得见），所以这一组问的是「这张
   * 卡是不是它的一端」，不是「它排在第几」——关系不排序（`LiveSlot` 的 `relations`
   * 那一支：它的位置就是两端是谁）。
   */
  | { in: "relations"; cardId: string }
  /** 写作守则只追加，全书一列。 */
  | { in: "writingRules" }
  /**
   * 故事线、卷（提议卡 fe-newkinds）：全书各一列，没有分组这一维（同参考资料）。线画在故事计划页线那一栏的胶囊上，卷画在大纲页
   * 左边那条快速道上。
   */
  | { in: "storyLines" }
  | { in: "volumes" }
  /** 设定卡的分类（D，作者 10-14）：世界观左栏「分类」那一段，概念、关系各一组（同 `LiveSlot` 的 `cardCategories`）。 */
  | { in: "cardCategories"; kind: "concept" | "relation" }
  /** 一个计划节点的对应正文那一组（节点详情里「对应正文」那一块，作者 10-05）。 */
  | { in: "textRefs"; nodeId: string }
  /** 浮窗目录侧栏里某一层的笔记 / 子文件夹（G 单）。`null` 是最外层，是真值（同章那一组的 `volumeId`）。 */
  | { in: "notes"; folderId: string | null }
  | { in: "noteFolders"; parentId: string | null };

export const NO_SHADOW: LiveShadow = { rows: {}, ghosts: [] };

/**
 * 按卷分组（`model.ts` 的 `volumeBuckets`），外加一条：**「未分卷」那一组一章都没有、却正画着要落进它的影子时，照样摆出来**。
 *
 * 空书上 AI 提的第一章落在「未分卷」开头，而 `volumeBuckets` 桶空就不出——live 开着时胶囊停在它上面，列表上却一行绿影都没有
 * （2026-10-01 创作页那一次，「空书也能协作」）。只为影子摆这一组，影子一收（采纳了、放弃了、退出预览）它就跟着没；采纳之后那一组
 * 里真有了这一章，照常由 `volumeBuckets` 出。
 *
 * **创作页章树和大纲页共用这一份**（2026-10-05 大纲页「空书上新添没有预览」那一单起）：从前只写在创作页里，大纲页照旧
 * `volumeBuckets`，同一条「空书新添一章」在创作页有绿影、在大纲页一个字都没有。
 */
export function bucketsWithGhosts(
  work: Work,
  layers: readonly LiveLayer[],
  nameOf: (id: string) => string | undefined,
): VolumeBucket[] {
  const loose = volumeBuckets(work);
  if (loose.some((bucket) => bucket.volume === null)) return loose;
  if (liveShadowOf(layers, { in: "chapters", volumeId: null }, nameOf).ghosts.length === 0) return loose;
  return [...loose, { volume: null, key: UNVOLUMED_TITLE, title: UNVOLUMED_TITLE, chapters: [] }];
}

/** 一层自己那一份的空值。和 `NO_SHADOW` 分开，因为它还没说浅不浅。 */
const NO_RAW: RawShadow = { rows: {}, ghosts: [] };

/**
 * 一条提议 → 这一组列表上该画的影子。
 *
 * `target` 为 `null`（没在看任何一条、或者定位不住）一律不画。`nameOf` 查的是**这一行
 * 现在叫什么**，绿影上写谁的名字见 `ghostTitle`。
 */
export function liveShadowOf(
  layers: readonly LiveLayer[],
  group: LiveGroup,
  nameOf: (id: string) => string | undefined,
): LiveShadow {
  if (layers.length === 0) return NO_SHADOW;
  const rows: Record<string, LiveRowMark & LiveFaint> = {};
  const ghosts: (LiveGhost & LiveFaint)[] = [];
  for (const layer of withChains(layers)) {
    const one = oneShadowOf(layer.target, group, nameOf);
    /*
      **同一行落在两层里时，浅的不许盖住正常的。**

      判据是 `faint`，**不是先后**：层按队列次序给（= 卡片从上往下那一份），而正看着的
      那一条在那一份里排第几不一定——作者按「上一处」退回去看时它就排在前面。按先后判的
      那一版当场把「退回去看」那条判红了。

      浅盖浅：后写的赢（两处都只是「本轮动过」，没有谁更要紧）。
    */
    for (const [id, mark] of Object.entries(one.rows)) {
      const held = rows[id];
      if (held !== undefined && !held.faint && layer.faint) continue;
      rows[id] = { ...mark, faint: layer.faint };
    }
    for (const ghost of one.ghosts) ghosts.push({ ...ghost, faint: layer.faint });
  }
  return { rows, ghosts };
}

/**
 * 挂在待定的新故事线 / 新节点上的那一条（C1 1.2，`LiveTarget.chain`）：链上那几条一起画，插在它前面、**画浅**（它们是这一条挂靠的
 * 那几层，不是正看着的这一条）。链上那一条自己本来就在队里（作者在 live 里走到过、或者正看着它）就不再画第二份——它那一层自己画。
 */
function withChains(layers: readonly LiveLayer[]): readonly LiveLayer[] {
  if (!layers.some((layer) => layer.target.chain !== undefined && layer.target.chain.length > 0)) return layers;
  const drawn = new Set(layers.map((layer) => layer.target.itemId));
  const out: LiveLayer[] = [];
  for (const layer of layers) {
    for (const step of layer.target.chain ?? []) {
      if (drawn.has(step.itemId)) continue;
      drawn.add(step.itemId);
      out.push({ target: step, faint: true });
    }
    out.push(layer);
  }
  return out;
}

/** 一层自己那一份。层与层怎么叠是上面那一个的事。 */
function oneShadowOf(
  target: LiveTarget,
  group: LiveGroup,
  nameOf: (id: string) => string | undefined,
): RawShadow {
  const paint = target.paint;
  if (paint.of === "structure") {
    return structureShadow(paint.subject, paint.unit, paint.before, paint.after, group);
  }
  if (paint.of === "fields") {
    if (paint.pinned === true) return pinnedShadow(paint.subject, paint.from, group);
    const shadow = fieldsShadow(paint.subject, paint.before, paint.after, paint.from, paint.to, group, nameOf);
    const marked = shadow.rows[paint.subject];
    const tagged =
      paint.dissolve === true && marked?.of === "removed"
        ? { ...shadow, rows: { ...shadow.rows, [paint.subject]: { ...marked, dissolved: true as const } } }
        : shadow;
    return withCascade(withGhostExtras(tagged, paint), paint.cascade);
  }
  // 正文那两类（`manuscript`）和一整格字那两类（`value`）不落在列表上。
  return { rows: {}, ghosts: [] };
}

/* ==========================================================================
 * 正文色带上的候选范围
 * ========================================================================== */

/**
 * 正文里画的一段候选。**红绿两色的口径和树上那一套一字不差**：旧的红、新的绿；
 * 只有新的画绿，只有旧的画红。
 *
 * `splitAt` / `mergeAt` 是**一条界**，不是一段——拆要作者看的是「从这里切开」，合要
 * 看的是「这几条界没了」。`start === end` 的一段在屏幕上量不出宽度（`getClientRects`
 * 对塌缩的区间回空表），所以它们另成两档，由渲染那一头各画一条竖线。
 */
export type LiveBand =
  | { of: "removed" | "added"; start: number; end: number }
  /** 要多出来的一条界（拆），画绿。 */
  | { of: "splitAt"; at: number }
  /** 要消失的一条界（合），画红。和 `splitAt` 对称：多一条 / 少几条，一眼看得出。 */
  | { of: "mergeAt"; at: number };

export const NO_BANDS: readonly (LiveBand & LiveFaint)[] = [];

/**
 * 一条提议 → **这一章正文**上该画的候选范围。
 *
 * 认章和树上绿影认组是同一件事、同一个理由：范围是正文里的 UTF-16 偏移，不认章的话，
 * 「把第三章那一拍的范围往后挪」会在作者正打开的任何一章上画出一段色带来。
 *
 * ## 谁有候选范围
 *
 * L2 只给 `beat.add` 和 `beat.range` 算了 `band`（`liveTarget.ts` 的 `band()`），
 * 这一层照收，不自己再算一份：
 *
 * - `beat.range`：旧范围红、新范围绿。两段常常**叠着**（往后拉一截就是这样），叠的部分
 *   两色都画——留给渲染那一头分层，不在这里先做差集。做了差集就成了第二套口径：树上
 *   「挪一章」画的是整行红影 + 整行绿影，不是「只画变了的那半行」。
 * - `beat.add`：只有新范围，画绿。没定范围的（`band.to` 为 `null`）不画——那一拍本来就
 *   还没压在正文上。
 *
 * ## 拆 / 合：画界，不铺色
 *
 * **拆画要多出来的那一条界（绿），合画要消失的那几条界（红）。** 两者对称，一眼看得出
 * 「多一条 / 少几条」。
 *
 * 不铺色是试出来的，两边各有各的坏法：拆一拍那一刻，旧范围是 `[s,e)`、留下那一半是
 * `[s,offset)`、切出来那一半是 `[offset,e)`，三段并起来整段既红又绿；合完之后的新范围
 * 是几拍的并集，把它铺绿、把被并掉的那几拍铺红，红整个在绿里面，屏幕上只剩一片绿。
 * 两种都是「一整章被涂满」，等于什么都没说。
 *
 * 合并那一族要消失的界在哪儿：**被并掉的那几拍各自的起点**。合 [A, B, C] 留下 A，A|B
 * 和 B|C 两条界没了，而它们正好落在 B 和 C 的起点上。「被并掉的」= `before` 里有、
 * `after` 里没有的那几行（同 `structureShadow` 那一段的算法，同一个判据）。
 *
 * **只有节拍那一族有界可画。** `chapter.merge` 合的是几章，章与章之间没有「正文里的
 * 一个偏移」——两章是两份正文，那条界不在任何一章的字里面。所以按 `unit` 挡掉。
 *
 * `rangeOf` 问的是**某一拍现在压在正文哪一段**。这一层拿不到作品，和 `liveShadowOf`
 * 的 `nameOf` 同一个路子：由渲染那一头递进来。查不到（那一拍不在书里 / 还没定范围）
 * 就不画那一条——同「定位不住就不画」。
 */
export function liveBandsOf(
  layers: readonly LiveLayer[],
  chapterId: string,
  rangeOf: (beatId: string) => LiveSpan | null,
): readonly (LiveBand & LiveFaint)[] {
  /*
    **逐层算、按序接起来**：浅的在前、正看着的那一条在最后，于是它的色带画在浅影上面
    （同 `liveShadowOf` 那一段，也是「后写的赢」）。层内红先绿后那条承诺一个字没改。
  */
  const all: (LiveBand & LiveFaint)[] = [];
  for (const layer of layers) {
    for (const band of oneBandsOf(layer.target, chapterId, rangeOf)) {
      all.push({ ...band, faint: layer.faint });
    }
  }
  return all;
}

function oneBandsOf(
  target: LiveTarget,
  chapterId: string,
  rangeOf: (beatId: string) => LiveSpan | null,
): readonly LiveBand[] {
  const paint = target.paint;
  if (paint.of === "structure") {
    const cut = paint.splitAt;
    if (cut !== undefined) {
      return cut.chapterId === chapterId ? [{ of: "splitAt", at: cut.start }] : NO_BANDS;
    }
    if (paint.unit !== "个节拍") return NO_BANDS;
    const kept = new Set(paint.after.map((line) => line.id));
    const bands: LiveBand[] = [];
    for (const line of paint.before) {
      if (kept.has(line.id)) continue;
      const span = rangeOf(line.id);
      if (span === null || span.chapterId !== chapterId) continue;
      bands.push({ of: "mergeAt", at: span.start });
    }
    return bands;
  }
  if (paint.of !== "fields" || paint.band === undefined) return NO_BANDS;
  const bands: LiveBand[] = [];
  const { from, to } = paint.band;
  // 红先绿后：叠着的时候绿画在红上面，「留下来的那一半」因此是绿的，剩下露出来的红
  // 正好是「要让出去的那一截」。顺序是这一层给的承诺，渲染那一头照序摆。
  if (from !== null && from.chapterId === chapterId && from.end > from.start) {
    bands.push({ of: "removed", start: from.start, end: from.end });
  }
  if (to !== null && to.chapterId === chapterId && to.end > to.start) {
    bands.push({ of: "added", start: to.start, end: to.end });
  }
  return bands;
}

/* ==========================================================================
 * 正文里节拍那一行小字标题：跟着画 diff，切过去时滚到节拍开头
 * ========================================================================== */

/*
  作者 2026-09-27：「节拍的 live mode 切换时，正文部分跳转到 beat 所在的开头，并且也要显示现在节拍的那个行上小字标题，也是在 diff
  的背景色和颜色里。」

  正文里每一拍开头那一行小字（「— 雨停」，`PlainTextManuscript` 的节拍标签）是**照作品里现在的样子**画的——提议里要新添的那一拍
  还不在书里，那一行根本不存在；要删掉的那一拍标签照旧画着，看不出它要没了。这一层算两件事：

  - **标签怎么画**（`liveBeatLabelsOf`）：已经在书里的那一拍，给它的标签一个记号（删掉 = 红底删除线；起点挪走了的旧位置 = 淡红；
    原地改了范围终点 / 只挪了次序 = 「改了」那一档）；书里还没有的那一行（新添、拆出来的那一拍、起点挪到的新位置），另画一行绿的。
    颜色一律照正文 diff 那一套（`diff.ts` 的 `markClass`：新增绿、删除红带删除线）和树上影子的「改了」那一档，不另造。
  - **滚到哪儿**（`liveBeatAnchorOf`）：这一拍在正文里的开头（见下面逐类）。
*/

/** 一行节拍标签上的 diff。`beatId` 那几档改的是书里已有的那一行；`added` 是书里还没有、另画的一行，摆在正文 `at` 那一处。 */
export type LiveBeatLabel =
  | { of: "added"; at: number; title: string }
  | { of: "removed"; beatId: string }
  /** 起点挪走了：书里那一行留在旧位置，画淡红。新位置另有一行 `added`。 */
  | { of: "movedFrom"; beatId: string }
  /** 起点没动，改的是终点或次序：那一行原地画「改了」。 */
  | { of: "changed"; beatId: string };

export const NO_BEAT_LABELS: readonly (LiveBeatLabel & LiveFaint)[] = [];

const BEAT_KINDS = new Set(["beat.add", "beat.range", "beat.move", "beat.remove", "beat.split", "beat.merge"]);

/**
 * 画着的那几层（`liveLayers`）→ **这一章**正文里节拍标签上该画的 diff。逐层算、按序接起来，浅的那几层带 `faint`（同 `liveBandsOf`）。
 *
 * `rangeOf` 问某一拍现在压在正文哪一段、`titleOf` 问它现在叫什么——这一层拿不到作品，由渲染那一头递进来（同 `liveBandsOf`）。
 */
export function liveBeatLabelsOf(
  layers: readonly LiveLayer[],
  chapterId: string,
  rangeOf: (beatId: string) => LiveSpan | null,
  titleOf: (beatId: string) => string | undefined,
): readonly (LiveBeatLabel & LiveFaint)[] {
  const all: (LiveBeatLabel & LiveFaint)[] = [];
  for (const layer of layers) {
    for (const label of oneBeatLabelsOf(layer.target, chapterId, rangeOf, titleOf)) {
      all.push({ ...label, faint: layer.faint });
    }
  }
  // 什么都不画时交回同一个空表：正文那一层拿它当量矩形那一趟的依赖，每次一个新空数组它就每次重量一遍。
  return all.length === 0 ? NO_BEAT_LABELS : all;
}

function oneBeatLabelsOf(
  target: LiveTarget,
  chapterId: string,
  rangeOf: (beatId: string) => LiveSpan | null,
  titleOf: (beatId: string) => string | undefined,
): readonly LiveBeatLabel[] {
  if (!BEAT_KINDS.has(target.kind)) return [];
  const paint = target.paint;
  const here = (beatId: string) => rangeOf(beatId)?.chapterId === chapterId;
  if (paint.of === "structure") {
    const before = new Set(paint.before.map((line) => line.id));
    const after = new Set(paint.after.map((line) => line.id));
    // 拆：切出来的那一拍（改完之后才有的那一行）在切点另画一行绿的。
    const cut = paint.splitAt;
    if (cut !== undefined) {
      if (cut.chapterId !== chapterId) return [];
      const born = paint.after.find((line) => !before.has(line.id));
      return born === undefined ? [] : [{ of: "added", at: cut.start, title: born.name }];
    }
    // 合：被并掉的那几拍（改完之后没了的那几行），标签画删除。
    return paint.before
      .filter((line) => !after.has(line.id) && here(line.id))
      .map((line) => ({ of: "removed" as const, beatId: line.id }));
  }
  if (paint.of !== "fields") return [];
  const subject = paint.subject;
  if (target.kind === "beat.remove") return here(subject) ? [{ of: "removed", beatId: subject }] : [];
  if (target.kind === "beat.move") return here(subject) ? [{ of: "changed", beatId: subject }] : [];
  const band = paint.band;
  if (band === undefined) return [];
  if (target.kind === "beat.add") {
    const to = band.to;
    // 没定范围的那一拍不压在正文上，正文里没有它那一行。
    if (to === null || to.chapterId !== chapterId) return [];
    const title = paint.after["title"]?.value ?? "";
    return [{ of: "added", at: to.start, title }];
  }
  // beat.range
  const from = band.from;
  const to = band.to;
  if (to === null || to.chapterId !== chapterId) {
    // 改成没有范围：书里那一行要没了，画删除。
    return from !== null && from.chapterId === chapterId ? [{ of: "removed", beatId: subject }] : [];
  }
  if (from === null || from.chapterId !== chapterId) {
    // 原来没有范围：书里没有那一行，新起点另画一行绿的。
    return [{ of: "added", at: to.start, title: titleOf(subject) ?? "" }];
  }
  if (from.start === to.start) return [{ of: "changed", beatId: subject }];
  return [
    { of: "movedFrom", beatId: subject },
    { of: "added", at: to.start, title: titleOf(subject) ?? "" },
  ];
}

/**
 * 切到一条节拍提议时，这一章正文要滚到哪儿（正文里的偏移）；不是节拍那几类、不落在这一章、或者没有范围可对准时是 `null`（不滚）。
 *
 * - 新添 / 改范围：**新范围的开头**（改成没有范围的，退到原范围的开头）；
 * - 删除、只挪次序：这一拍现在的开头；
 * - 拆：切开的那一处；
 * - 合：合完之后那一段的开头——被合的那几拍里最靠前的起点。
 *
 * 没有范围的那一拍（新添时没定范围、原来就没压在正文上）：`null`，正文不动——那一拍不在正文里，对不准任何一处；它在树上那一行照样
 * 有影子。
 */
export function liveBeatAnchorOf(
  target: LiveTarget | null,
  chapterId: string,
  rangeOf: (beatId: string) => LiveSpan | null,
): number | null {
  if (target === null || !BEAT_KINDS.has(target.kind)) return null;
  const paint = target.paint;
  const inChapter = (span: LiveSpan | null) => (span !== null && span.chapterId === chapterId ? span.start : null);
  if (paint.of === "structure") {
    if (paint.splitAt !== undefined) return inChapter(paint.splitAt);
    // `before` 是这一章的**全部**节拍（整份前后结构）：只看留下的那一拍（`subject`）和被并掉的那几拍（改完之后没了的那几行）。
    const after = new Set(paint.after.map((line) => line.id));
    const merged = [paint.subject, ...paint.before.filter((line) => !after.has(line.id)).map((line) => line.id)];
    const starts = merged
      .map((beatId) => inChapter(rangeOf(beatId)))
      .filter((start): start is number => start !== null);
    return starts.length === 0 ? null : Math.min(...starts);
  }
  if (paint.of !== "fields") return null;
  if (target.kind === "beat.remove" || target.kind === "beat.move") return inChapter(rangeOf(paint.subject));
  const band = paint.band;
  if (band === undefined) return null;
  return inChapter(band.to) ?? inChapter(band.from);
}

/* ==========================================================================
 * 不落在列表上的那两族：原地改几格字、整格字换一份
 * ========================================================================== */

export const NO_FIELDS: readonly (LiveFieldDiff & LiveFaint)[] = [];

/**
 * 一条提议在**某一条记录自己身上**改了哪几格。
 *
 * 原地改动那一族（改描述、改登场退场、改参考资料、改名、改范围）没挪窝，所以
 * **不问组**：卡面那一族根本不在任何一列上，硬塞一个组进来只是为了过参数。
 * 挪窝的那几类回空表——它们要画的是红影绿影，不是这一格前后。
 */
export function liveFieldsOf(
  layers: readonly LiveLayer[],
  subject: string,
): readonly (LiveFieldDiff & LiveFaint)[] {
  /*
    **一条记录身上只画一层**，不叠：这几格是「这一格从什么改成什么」，同一格叠两份
    前后，读出来是一句自相矛盾的话（「甲→乙」压着「甲→丙」）。

    取**最后一层**里说得上话的那一条——层按队列次序给、正看着的那一条在最后，所以
    作者正在看的那一处赢。它只在浅那几层里出现时，照浅的画：那张卡本轮被动过，
    屏幕上得留着这件事（浅的判据就是这么来的）。
  */
  const hit = pickLayer(layers, subject, "fields");
  if (hit === null) return NO_FIELDS;
  const paint = hit.target.paint;
  if (paint.of !== "fields" || paint.from !== null || paint.to !== null) return NO_FIELDS;
  return fieldDiffs(paint.before, paint.after).map((one) => ({ ...one, faint: hit.faint }));
}

/**
 * 改设定卡几格（`card.fields`，E 单）里那几格存原样的前后（`LivePaint` 的 `card`）：别名一串、关系两端、方向。卡的编辑区和世界观那一列那一行
 * 拿它把别名逐个、两端逐端、方向那颗钮画成「旧的划掉、新的绿」。
 *
 * 同 `liveFieldsOf`：**一条记录身上只画一层**、按 `subject` 认这张卡、正看着的那一层优先（`pickLayer`）。没有就是 `null`。
 */
export function liveCardOf(layers: readonly LiveLayer[], subject: string): (LiveCardCells & LiveFaint) | null {
  const hit = pickLayer(layers, subject, "fields");
  if (hit === null) return null;
  const paint = hit.target.paint;
  if (paint.of !== "fields" || paint.card === undefined) return null;
  return { ...paint.card, faint: hit.faint };
}

/**
 * 整格字换一份（卡面描述、计划节点正文）的前后。
 *
 * 和上面分开，因为它不是「几格字段」而是一整块正文：下游画的是那个 textarea 的上下
 * 对照，不是行上的一串红绿（`LivePaint` 的 `value` 那一支说了同一件事）。
 */
export function liveValueOf(
  layers: readonly LiveLayer[],
  subject: string,
): ({ before: string; after: string } & LiveFaint) | null {
  // 同 `liveFieldsOf`：一整块正文上只画一层。改设定卡几格（`card.fields`）那一条带着的模板正文（`fields` 的 `text`）也是一整块正文，同这里画。
  const hit = pickLayer(layers, subject, "value");
  if (hit === null) return null;
  const paint = hit.target.paint;
  if (paint.of === "value") return { before: paint.before, after: paint.after, faint: hit.faint };
  if (paint.of === "fields" && paint.text !== undefined) return { ...paint.text, faint: hit.faint };
  return null;
}

/**
 * 整格字换一份那一类（改设定卡描述、改计划节点正文、改章纲）在**列表那一行**上的记号：「这一行被原地改了」，没有哪一格画在行上
 * （`fields` 为空）。行上照这个给底色和「改动」（`liveShadowUi` 的 `liveMarkClass` / `liveChangedLabel`）；改的那一整段画在它平时
 * 显示的地方（详情那一框、正文框，预览那一格由 `LiveValuePreview` 画）。按 `subject` 认这一条，同 `liveValueOf`。
 */
export function liveValueMarkOf(
  layers: readonly LiveLayer[],
  subject: string,
): (LiveRowMark & LiveFaint) | undefined {
  const value = liveValueOf(layers, subject);
  return value === null ? undefined : { of: "changed", fields: [], faint: value.faint };
}

/**
 * 这一条记录身上该画哪一层。
 *
 * **正看着的那一层优先**，其次才是浅的里面最后那一条——判据是 `faint` 不是先后，理由与
 * `liveShadowOf` 那一段一字不差（作者退回去看时，当前那一层不在末尾）。
 */
function pickLayer(
  layers: readonly LiveLayer[],
  subject: string,
  of: "fields" | "value",
): LiveLayer | null {
  let faintHit: LiveLayer | null = null;
  for (const layer of layers) {
    const paint = layer.target.paint;
    // 「一整块正文」那一问也认带着 `text` 的 `fields`（`card.fields` 的模板正文），见 `liveValueOf`。
    const carries = paint.of === of || (of === "value" && paint.of === "fields" && paint.text !== undefined);
    if (!carries || paint.subject !== subject) continue;
    if (!layer.faint) return layer;
    faintHit = layer;
  }
  return faintHit;
}

/**
 * 设定卡那一族的绿影：**只给排序键，不给位置**。
 *
 * 位置由渲染那一头现算——把这一条和真实那一列摆在一起、跑**同一个比较器**，它落在哪儿
 * 就画在哪儿。口径由 CONTROL 2026-09-20 定：「绿影摆在『这张卡采纳之后会出现的那个
 * 位置』——跟着当前那一档排序走」。
 *
 * **为什么不像别的族那样给 `afterId`**：别的族的顺序存在库里（`position`），一个 id 就
 * 说清了位置；设定卡没有那一格，它排第几取决于作者当下点的是「按标题」「按分类」还是
 * 「按登场时间」——那是界面状态，这一层看不见，也不该看见。
 *
 * **跑同一个比较器，不是在这里再排一次**：排两次就是两份说法，作者采纳完会发现卡跳到
 * 了别处，而两边都不报错。
 */
export type LiveConceptGhost = LiveFaint & {
  title: string;
  cardType: string;
  /** **时刻 id**，不是翻好的标题——按登场时间排要拿它去 `pointRank`。 */
  existsFrom: string | null;
};

export function conceptGhostsOf(layers: readonly LiveLayer[]): readonly LiveConceptGhost[] {
  const ghosts: LiveConceptGhost[] = [];
  for (const layer of layers) {
    const paint = layer.target.paint;
    if (paint.of !== "fields" || paint.to === null || paint.to.in !== "concepts") continue;
    ghosts.push({
      title: paint.to.title,
      cardType: paint.to.cardType,
      existsFrom: paint.to.existsFrom,
      faint: layer.faint,
    });
  }
  return ghosts;
}

/**
 * 排在这一行后面的绿影；`rowId` 为 `null` 问的是这一组最前面那几行。
 *
 * **摆的规矩只有这一条**：两处渲染各写一遍的话，同一条提议在章树上插在第三章后面、
 * 在大纲页上插在第二章后面，而两边都画得出来。
 */
/**
 * 屏幕上正画着的那一条「新添一卷 / 一章」：按那条新记录的 id 找，回它的名字和纲。找不到（这一条不在层里了：退出 live、放弃了、
 * 采纳了）回 `null`。
 *
 * 大纲页单编开一篇**还不存在**的卷 / 章（`VolumesWorkbench` 的 `outlineDocumentOf`）就靠它：那一篇在不在、写什么，只由屏幕上画
 * 没画着它说了算——影子一收，那一篇就不在了，单编自己退回总览。认法和 `fieldsShadow` 给绿影挂 `add` 那一句是同一条：没有原位置、
 * 有新位置、新位置是卷 / 章那一组。同一行落在两层里时后写的赢（同 `liveShadowOf`）。
 */
export function liveAddOf(
  layers: readonly LiveLayer[],
  scope: "volumes" | "chapters",
  id: string,
): { title: string; outline: string } | null {
  for (let at = layers.length - 1; at >= 0; at -= 1) {
    const paint = layers[at].target.paint;
    if (paint.of !== "fields" || paint.from !== null || paint.to === null) continue;
    if (paint.to.in !== scope || paint.subject !== id) continue;
    return { title: valueOf(paint.after, "title") ?? "", outline: valueOf(paint.after, "outline") ?? "" };
  }
  return null;
}

export function ghostsAfter(
  shadow: LiveShadow,
  rowId: string | null,
): readonly (LiveGhost & LiveFaint)[] {
  return shadow.ghosts.filter((one) => one.afterId === rowId);
}

/* ==========================================================================
 * 字段族：新添 / 删除 / 挪动 / 改名 / 改范围
 * ========================================================================== */

function fieldsShadow(
  subject: string,
  before: Fields,
  after: Fields,
  from: LiveSlot | null,
  to: LiveSlot | null,
  group: LiveGroup,
  nameOf: (id: string) => string | undefined,
): RawShadow {
  // 两头都没有位置 = 没挪窝，改的是这一行自己的某几格字。
  if (from === null && to === null) {
    const fields = fieldDiffs(before, after);
    return fields.length === 0 ? NO_RAW : { rows: { [subject]: { of: "changed", fields } }, ghosts: [] };
  }
  const rows: Record<string, LiveRowMark> = {};
  // 两头都有位置 = 挪动：原地那一行照旧画着、罩一层红，绿影另画在新位置上。
  const moved = from !== null && to !== null;
  if (from !== null) rows[subject] = { of: "removed", into: null, moved };
  const ghosts: LiveGhost[] = [];
  if (to !== null && inGroup(to, group)) {
    const color = to.in === "storyLines" && !moved ? valueOf(after, "color") : null;
    // 新添的卷 / 章带上它自己的纲（卷纲 / 章纲）：大纲页总览和单编里要画全文绿字，见 `LiveGhost` 的 `add`。
    const add = !moved && (to.in === "volumes" || to.in === "chapters")
      ? { id: subject, outline: valueOf(after, "outline") ?? "" }
      : null;
    ghosts.push({
      afterId: afterIdOf(to),
      title: ghostTitle(subject, after, to, moved, nameOf),
      note: "",
      moved,
      ...(color === null ? {} : { color }),
      ...(add === null ? {} : { add }),
      ...(moved && to.in === "planNodes" ? { node: subject } : {}),
      // 没铸 id 的旧时间点新增（`subject` 是空串，`liveTarget` 的 `subjectOf`）没有谁能排在它后面，不带。
      // 新建的分类（D）同样带：中间那一块照提议画一份绿的、左栏那一行绿影标成选中，都按这个 id 认（`WorldSettingRail.tsx`）。
      ...(!moved && subject !== "" && (to.in === "planNodes" || to.in === "storyLines" || to.in === "timePoints" || to.in === "cardCategories") ? { newId: subject } : {}),
    });
  }
  return { rows, ghosts };
}

/**
 * 新添的那一个节点 / 那一条线的绿影带上提议里的字段值、作用描述和模板（C2 B 步，`LivePaint` 的 `nodeValues` / `line`）。只给**新添**的那一行
 * （带 `newId` 的，同 `fieldsShadow` 认新添的那一句）；挪来的那一行画的是书里那一条，它的值在书里。
 */
function withGhostExtras(shadow: RawShadow, paint: Extract<LiveTarget["paint"], { of: "fields" }>): RawShadow {
  if (shadow.ghosts.length === 0 || paint.from !== null) return shadow;
  // 新建关系带的字段值：判定层那几行里键是 `field:<字段 id>` 的、有值的那几行（没填的不画，同卡片列表行那一格）。
  const cells =
    paint.to?.in === "relations"
      ? Object.entries(paint.after)
          .filter(([key, view]) => key.startsWith(CARD_FIELD_KEY_PREFIX) && view.value !== null && view.value !== "")
          .map(([key, view]) => ({ key, label: view.label, value: view.value ?? "" }))
      : [];
  if (paint.nodeValues === undefined && paint.line === undefined && cells.length === 0) return shadow;
  return {
    ...shadow,
    ghosts: shadow.ghosts.map((ghost) => {
      if (cells.length > 0) return { ...ghost, fieldCells: cells };
      if (ghost.newId === undefined) return ghost;
      if (paint.to?.in === "planNodes" && paint.nodeValues !== undefined) return { ...ghost, values: paint.nodeValues.after };
      if (paint.to?.in === "storyLines" && paint.line !== undefined) return { ...ghost, line: paint.line };
      return ghost;
    }),
  };
}

/**
 * 删概念卡（E 单）外键连带删掉的那几张关系卡（`LivePaint` 的 `cascade`）：那几行同样罩红「要删掉」——它们是这一笔的后果，不是另一条提议，
 * 不标出来作者看见的是「删一张卡」，采纳下去少的是一张卡加几条关系。**按行 id 发、不问组**，同删掉的那一行：哪一组的那一行查得到就画在哪一组上
 * （关系那一段按 a 端认组只管绿影，罩红认的是行）。已经有记号的那一行（同一层里不会有，留着是不盖掉别的）不动。
 *
 * 连内容删一个文件夹（EXP-BATCH4 P1）同一条：里面的时间点、下级文件夹各在自己那一层，时间轴按层问影子（`TimelineWorkbench.tsx` 的 `shadowAt`），
 * 不问组才问得到。
 */
function withCascade(shadow: RawShadow, cascade: readonly string[] | undefined): RawShadow {
  if (cascade === undefined || cascade.length === 0) return shadow;
  const rows = { ...shadow.rows };
  for (const id of cascade) {
    if (rows[id] === undefined) rows[id] = { of: "removed", into: null, moved: false };
  }
  return { ...shadow, rows };
}

/**
 * 挪一拍有范围的节拍（`LivePaint` 的 `pinned`）：它按正文位置排，采纳完在列表上不会挪，所以**不画「原位红 + 新位置绿」**——画了就是
 * 预览一件不会发生的事。只把那一行标成「就是这一行」（`focus`，同拆 / 合里被动的那一行），作者看得见这张卡说的是哪一拍；为什么
 * 不挪，卡上那一句说（`changeList.ts` 的 `BEAT_MOVE_PINNED`）。
 */
function pinnedShadow(subject: string, from: LiveSlot | null, group: LiveGroup): RawShadow {
  if (from === null || !inGroup(from, group)) return NO_RAW;
  return { rows: { [subject]: { of: "focus" } }, ghosts: [] };
}

/**
 * 绿影上写谁的名字。**分岔看的是「这一行是不是书里已有的那一条」，不是「哪个先查得到」。**
 *
 * - **挪动**（两头都有位置）：画的就是书里那一条记录，名字跟着真实那一份走。
 * - **新添**（只有新位置）：这一条还不在书里，名字只有提议里那一格。
 *
 * 写成 `nameOf(subject) ?? valueOf(after, "title")` 一句、靠「谁先查得到」分，两边碰巧
 * 都对，可它靠的是一个没人守的巧合：**挪动那几类的判定结果里压根没有名字这一格**——
 * `chapter.move` / `beat.move` 摆的是「所在卷」「排在谁后面」两行，`time.point.move` /
 * `plan.node.move` 只摆真的变了的那几格（`facesOf` 只收 `before !== after` 的字段）。
 * 换句话说，那一句里的 `valueOf(after, "title")` 在挪动这一支上永远是 `null`，把两项
 * 对调过来跑，448 条一条都不会红——它是一次**等价变异**，不是没被守住。守住这一点的是
 * 下面「挪动那几类的 after 里没有名字这一格」那条测试。
 *
 * 反过来那一半是真的会咬：新添那几类**不查 id 撞没撞**（`assessChapterAdd` 判的是卷和
 * 落点，`chapterId` 在不在书里一个字都没问），先问书就会把「新添〈乙〉」的绿影写成书里
 * 那一行的名字〈甲〉——屏幕上多出一行叫〈甲〉的新章，而提议里没有这个名字。
 */
function ghostTitle(
  subject: string,
  after: Fields,
  to: LiveSlot,
  moved: boolean,
  nameOf: (id: string) => string | undefined,
): string {
  /*
    关系那一族现拼一行：**两端写的是那两张卡现在的名字**。

    判定层那两格给的是 **id**（真跑出来是 `a_id: "k1"`，不是「沈砚」），照抄上去屏幕上
    会出现一行「k1 隶属 k2」。所以这里去书里查两端现在叫什么——和挪动那几类的绿影同一
    条理由，只是那边查的是一个 id、这边是两个。查不到就退回那个 id，不编一个名字。
  */
  if (to.in === "relations") {
    const a = nameOf(to.aId) ?? to.aId;
    const b = nameOf(to.bId) ?? to.bId;
    // 线上的字是 `value`（作者 10-06；~~`type`~~ 现在是分类，画在卡上那颗小标签上，不进这一行的名字）。
    const value = valueOf(after, "value") ?? "";
    return value === "" ? `${a} — ${b}` : `${a} —${value}→ ${b}`;
  }
  const named = NAME_FIELD[to.in] ?? "title";
  if (moved) return nameOf(subject) ?? valueOf(after, named) ?? "";
  // 新添一张笔记：提议里那一格是整段正文，绿影上写它的名字（第一行，同目录里那一行）。
  if (to.in === "notes") return noteTitle(valueOf(after, named) ?? "");
  return valueOf(after, named) ?? nameOf(subject) ?? "";
}

/**
 * 两侧都有、值又不一样的那几格。
 *
 * 按 `after` 的顺序摆——判定层那几格的顺序就是屏幕上的顺序（`changeList.ts` 里每一支
 * 组 `fields` 时都写了这句）。值为 `null` 的那一侧当空串：那一侧「没有」，画出来就是
 * 一段全新增或者全删掉。
 */
function fieldDiffs(before: Fields, after: Fields): LiveFieldDiff[] {
  const diffs: LiveFieldDiff[] = [];
  for (const [key, view] of Object.entries(after)) {
    const was = before[key];
    if (was === undefined) continue;
    const left = was.value ?? "";
    const right = view.value ?? "";
    if (left === right) continue;
    diffs.push({ key, label: view.label, before: left, after: right });
  }
  return diffs;
}

/**
 * 一行的名字摆在判定层哪一格里。
 *
 * **不能一律问 `title`**：守则那一族根本没有这一格，它的那一行字在 `text` 里
 * （`assessWritingRuleAdd` 摆的就是 `{ text }`），问 `title` 会得到一行空白的绿影。
 * 关系那一族不在这张表里——它的一行字要现拼，见 `ghostTitle`。
 */
const NAME_FIELD: Record<string, string> = {
  chapters: "title",
  beats: "title",
  planNodes: "title",
  timePoints: "title",
  materials: "title",
  concepts: "title",
  writingRules: "text",
  storyLines: "title",
  volumes: "title",
  // 一段对应正文没有名字，绿影上写的就是那一段（「第3章 青绫纸 – 第4章 南市」，判定层 `refFields` 的 `span` 那一格）。
  textRefs: "span",
  // 笔记没有名字那一格：名字就是正文第一行（`ghostTitle` 里现取）；文件夹是 `title`。
  notes: "body",
  noteFolders: "title",
  // 设定卡的分类（D）：判定层那一格叫「分类名」（`assessCardCategoryAdd` 的 `name`）。
  cardCategories: "name",
};

function inGroup(slot: LiveSlot, group: LiveGroup): boolean {
  if (slot.in === "chapters" && group.in === "chapters") return slot.volumeId === group.volumeId;
  if (slot.in === "beats" && group.in === "beats") return slot.chapterId === group.chapterId;
  if (slot.in === "planNodes" && group.in === "planNodes") {
    // 两维都要比，理由写在 `LiveGroup` 那一支上。
    return slot.lineId === group.lineId && slot.parentId === group.parentId;
  }
  if (slot.in === "timePoints" && group.in === "timePoints") return slot.parentId === group.parentId;
  if (slot.in === "materials" && group.in === "materials") return true;
  if (slot.in === "concepts" && group.in === "concepts") return true;
  if (slot.in === "writingRules" && group.in === "writingRules") return true;
  if (slot.in === "storyLines" && group.in === "storyLines") return true;
  if (slot.in === "volumes" && group.in === "volumes") return true;
  if (slot.in === "textRefs" && group.in === "textRefs") return slot.nodeId === group.nodeId;
  if (slot.in === "notes" && group.in === "notes") return slot.folderId === group.folderId;
  if (slot.in === "noteFolders" && group.in === "noteFolders") return slot.parentId === group.parentId;
  if (slot.in === "cardCategories" && group.in === "cardCategories") return slot.kind === group.kind;
  // 两端都算：同一条关系在「沈砚」那张卡和「巡夜司」那张卡上各画一次。
  if (slot.in === "relations" && group.in === "relations") {
    return slot.aId === group.cardId || slot.bId === group.cardId;
  }
  return false;
}

/**
 * 「排在谁后面」。关系与守则没有这一维——关系不排序，守则只追加——回 `null`，
 * 也就是「这一组的最前」，渲染那一头照它摆。
 */
function afterIdOf(slot: LiveSlot): string | null {
  return slot.in === "chapters" ||
    slot.in === "beats" ||
    slot.in === "planNodes" ||
    slot.in === "timePoints" ||
    slot.in === "materials" ||
    slot.in === "storyLines" ||
    slot.in === "volumes" ||
    slot.in === "textRefs" ||
    slot.in === "cardCategories"
    ? slot.afterId
    : null;
}

function valueOf(fields: Fields, key: string): string | null {
  return fields[key]?.value ?? null;
}

/* ==========================================================================
 * 结构族：拆 / 合
 * ========================================================================== */

/**
 * 拆 / 合：判定层已经把前后两栏整份算好了（`StructureDetail`），按 id 对一遍。
 *
 * **这一族认组只认到 `unit`**（章 / 节拍），不认是哪一卷、哪一章：它给的两栏本来就是
 * 那一组的整份，记号按行 id 落，绿影挂在它前面那一行真实的行上——那一行只存在于它自己
 * 那一组里，所以不会画到别的组去。
 *
 * 绿影挂的是**前面最近的一行真行**，不是前一行：连着两行新的时，第二行挂不到第一行那
 * 行影子上（影子没有自己的行 id）。拆那两类只切出一行，这条只在两行以上时才看得出来。
 */
function structureShadow(
  subject: string,
  unit: StructureUnit,
  before: readonly StructureLine[],
  after: readonly StructureLine[],
  group: LiveGroup,
): RawShadow {
  if (!matchesUnit(unit, group)) return NO_RAW;
  const rows: Record<string, LiveRowMark> = {};
  const beforeIds = new Set(before.map((line) => line.id));
  const afterIds = new Set(after.map((line) => line.id));
  for (const line of before) {
    // 合并那两类在这几行上带着「并进〈谁〉」——不说一句，作者看不出它们去了哪儿。
    // 拆 / 合没有「挪走」这回事：`before` 有 `after` 没有的，是真的被拿掉了。
    if (!afterIds.has(line.id)) {
      rows[line.id] = { of: "removed", into: line.mergedInto ?? null, moved: false };
    }
  }
  const ghosts: LiveGhost[] = [];
  let lastReal: string | null = null;
  for (const line of after) {
    if (!beforeIds.has(line.id)) {
      ghosts.push({ afterId: lastReal, title: line.name, note: line.note, moved: false });
      continue;
    }
    lastReal = line.id;
  }
  /*
    「就是这一行」标在 **`subject`** 上——拆那两类是被拆的那一行，合那两类是留下的
    那一行（`liveTarget.ts` 的 `subjectOf`：`chapterSplit` 给 `chapterId`，
    `chapterMerge` 给 `keepChapterId`）。

    ~~按 `StructureLine.changed` 标~~ 不行，试出来的：合并两章空章时，留下那一行的
    名字和字数一个字没变，判定层给的就是 `changed: false`，于是「留下的那一行」一点
    记号都没有。`changed` 回答的是「这一行显示出来的那几格变没变」，不是「动的是不是
    它」——两个问题，答案会不一样。
  */
  if (rows[subject] === undefined && afterIds.has(subject)) rows[subject] = { of: "focus" };
  return { rows, ghosts };
}

function matchesUnit(unit: StructureUnit, group: LiveGroup): boolean {
  return unit === "章" ? group.in === "chapters" : group.in === "beats";
}
