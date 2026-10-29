import type { NodeFieldValues } from "../fieldTemplates";
import { liveShadowOf, type LiveLayer, type LiveShadow } from "../liveShadow";
import type { LiveSlot, LiveTarget } from "../liveTarget";
import { derivedTextRefs, spanLabel } from "../model";
import { NOT_APPLIED } from "../pendingNames";
import type { FieldDef, NarrativeSpan, PlanNode, Work } from "../types";
import type { NodeFieldsChange } from "./NodeFieldTags";

/**
 * live mode 在大纲上要的那几样，算法都是 `liveShadow.ts` 那一份（作者 10-06：「复用 `liveShadowOf`，不新写算法」），这里只是把它问成
 * 大纲那一行要的形状。
 */

/** 一个节点「对应正文」那一组的影子：加的绿影、删的罩红、改的那一段前后（`plan.node.ref.*`）。绿影上的名字是那一段的说法。 */
export function refShadowOf(work: Work, node: PlanNode, layers: readonly LiveLayer[]): LiveShadow {
  return liveShadowOf(layers, { in: "textRefs", nodeId: node.id }, (id) => {
    const ref = node.textRefs.find((one) => one.id === id);
    return ref === undefined ? undefined : spanLabel(work, ref);
  });
}

/**
 * 大纲那一行「对应正文」那枚小签的「旧 → 新」：live 正看着的那一条要是改这个节点的对应正文，小签上画改之前那一串和改之后那一串
 * （从原来节点树那一行小字搬来，`VariantA` 的 ~~`liveRefsLine`~~，口径一字不改）。
 *
 * 改之后那一串拿详情那一块用的同一份影子拼：删掉的那一段不要、改的那一段换成改后的说法、加的那一段接在最后；节点自己一段都不剩了，
 * 就是拆解来的那几段（子节点的），再没有才是「尚未对应正文」。两串一样（只换了对应时间——这枚小签上不摆时间）就不画。
 */
export function liveRefsChange(
  work: Work,
  node: PlanNode,
  layers: readonly LiveLayer[],
): { before: string; after: string; faint: boolean } | null {
  if (layers.length === 0) return null;
  const shadow = refShadowOf(work, node, layers);
  const marks = Object.values(shadow.rows);
  if (marks.length === 0 && shadow.ghosts.length === 0) return null;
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
  if (before === after) return null;
  // 浅不浅：这一组里有一处是正看着的那一层，就照正常画（同 `liveShadowOf`：浅的不许盖住正常的）。
  const faint = [...marks, ...shadow.ghosts].every((one) => one.faint);
  return { before, after, faint };
}

/**
 * 大纲那一行字段小标签的「旧的划掉、新的绿」（C2 B 步）：画着的那几层里有一条在原地改这个节点的字段值（`plan.node.fields` 的 `values`，
 * `LivePaint` 的 `nodeValues`，两头都没有位置）就是它——`before` 是节点现在的值、`after` 的键就是改了哪几格（`NodeFieldsChange`）。
 * **正看着的那一层优先**，其次才是浅的里面最后那一条（同 `liveMoveOf`）；同一行上只画一层（一格叠两份前后读不通，同 `liveFieldsOf`）。
 */
export function liveNodeFieldsChange(layers: readonly LiveLayer[], nodeId: string): NodeFieldsChange | null {
  let faintHit: NodeFieldsChange | null = null;
  for (const layer of layers) {
    const paint = layer.target.paint;
    if (paint.of !== "fields" || paint.subject !== nodeId || paint.nodeValues === undefined) continue;
    if (paint.from !== null || paint.to !== null) continue;
    const hit = { before: paint.nodeValues.before, after: paint.nodeValues.after, faint: layer.faint };
    if (!layer.faint) return hit;
    faintHit = hit;
  }
  return faintHit;
}

/**
 * live 正看着「计划节点新增」那一条时，右边节点详情照提议画的那一份（作者 10-15：「故事线的节点详情仍然不会显示这个新增节点的内容」）。
 * 提议里给了什么就是什么：标题、摘要（`body`，可以是空串）、字段值（只有填了的格子）；对应时间、对应正文提议里没有这两格（`propose_plan_node`
 * 的 add 不收），详情照新节点真建出来时那样空着。
 */
export type LiveNodeAdd = {
  id: string;
  title: string;
  body: string;
  values: NodeFieldValues;
  /** 它要挂上的那条线：书里那一条，或者同一轮里新添、还没应用的那一条（名字、颜色、节点模板都是那条提议里的）。 */
  line: { title: string; color: string | null; fields: readonly FieldDef[] };
  /** 上级叫什么：`null` 是挂在线的顶层；书里还没有的（同一轮里先新添的那一个）后面跟「（还没应用）」（`pendingNames.ts` 的说法）。 */
  parent: string | null;
};

/**
 * 画着的那几层里，**正看着的那一条**是不是新添 `nodeId` 这个计划节点：落点是计划树上一个新位置（只有 `to`）、`subject` 是它。是就交回详情
 * 要画的那几格（`LiveNodeAdd`），不是回 `null`——详情退回「点大纲里的一个节点」那一张。
 *
 * **只认正看着的那一层**，不认浅的：作者翻到别处（同一页上不选中节点的那几类、别的页再回来）时会话的 `nodeId` 还指着这个 id，绿影照旧浅浅地
 * 画在大纲上，详情却不再画它（单子：「拒绝 / 翻走之后详情不再画它」）；采纳之后它进了书，详情接着画真节点（落点选中的就是这个 id）。
 *
 * 挂在待定的上级 / 待定的新线上的那一种（C1 1.2）：那两样书里还没有，名字、模板从这一条的链上取（`LiveTarget.chain`，上级先、线先）。
 * 认法同 `liveShadow.ts` 抬头那一条，只看落点和那几格，不认 kind 的名字。
 */
export function liveNodeAddOf(work: Work, layers: readonly LiveLayer[], nodeId: string): LiveNodeAdd | null {
  const added = (target: LiveTarget, id: string, slot: "planNodes" | "storyLines") => {
    const paint = target.paint;
    return paint.of === "fields" && paint.subject === id && paint.from === null && paint.to?.in === slot ? paint : null;
  };
  for (const layer of layers) {
    if (layer.faint) continue;
    const paint = added(layer.target, nodeId, "planNodes");
    if (paint === null || paint.to?.in !== "planNodes") continue;
    const to = paint.to;
    const chain = layer.target.chain ?? [];
    const pending = (id: string, slot: "planNodes" | "storyLines") =>
      chain.map((step) => added(step, id, slot)).find((one) => one !== null) ?? null;
    const text = (fields: typeof paint.after, key: string) => fields[key]?.value ?? "";
    const bookLine = work.lines.find((one) => one.id === to.lineId);
    const newLine = bookLine === undefined ? pending(to.lineId, "storyLines") : null;
    const line = {
      title: bookLine?.title ?? (newLine === null ? "故事线" : text(newLine.after, "title")),
      color: bookLine?.color ?? (newLine === null ? null : text(newLine.after, "color") || null),
      fields: bookLine?.fields ?? newLine?.line?.fields ?? [],
    };
    let parent: string | null = null;
    if (to.parentId !== null) {
      const inBook = work.nodes.find((one) => one.id === to.parentId);
      const waiting = inBook === undefined ? pending(to.parentId, "planNodes") : null;
      parent =
        inBook !== undefined
          ? inBook.title.trim() || "未命名节点"
          : waiting !== null
            ? `${text(waiting.after, "title").trim() || "未命名节点"}${NOT_APPLIED}`
            : "未命名节点";
    }
    return { id: nodeId, title: text(paint.after, "title"), body: text(paint.after, "body"), values: paint.nodeValues?.after ?? {}, line, parent };
  }
  return null;
}

/** 一条线的抬头底下那一块（「改故事线的设置」，C2 B 步）：改了哪几样、各自旧 → 新，换模板会清掉值时那一句。 */
export type LineSettingsChange = {
  rows: readonly { key: string; label: string; before: string; after: string }[];
  /** 「会清掉 N 个节点上的值：……」（判定层「采纳后」那一行），没有就是 `null`。 */
  note: string | null;
  faint: boolean;
};

/** 判定层那几行里，线的设置那几样的键（`changeList.ts` 的 `lineSettingsFaces`）。 */
const LINE_SETTING_KEYS = ["description", "template", "templateFields"] as const;

/**
 * 画着的那几层里，有没有一条在改这条线的作用描述 / 节点模板（`story_line.settings`）：落在这条线上、原地改（两头都没有位置），判定层那几行里
 * 有线的设置那几样。行照判定层给的先后（作用描述、节点模板叫什么、有哪几格），旧值 / 新值是给人看的字（空串 = 那一侧没有）。**正看着的那一层
 * 优先**，同 `liveMoveOf`。只认位置和那几个键，不认 kind 的名字（同 `liveShadow.ts` 抬头那一条）。
 */
export function liveLineSettingsChange(layers: readonly LiveLayer[], lineId: string): LineSettingsChange | null {
  let faintHit: LineSettingsChange | null = null;
  for (const layer of layers) {
    const paint = layer.target.paint;
    if (paint.of !== "fields" || paint.subject !== lineId || paint.from !== null || paint.to !== null) continue;
    const rows = LINE_SETTING_KEYS.flatMap((key) => {
      const after = paint.after[key];
      if (after === undefined) return [];
      return [{ key, label: after.label, before: paint.before[key]?.value ?? "", after: after.value ?? "" }];
    });
    if (rows.length === 0) continue;
    const hit = { rows, note: paint.after["impact"]?.value ?? null, faint: layer.faint };
    if (!layer.faint) return hit;
    faintHit = hit;
  }
  return faintHit;
}

/** 挪计划节点那一类在这个节点身上：它要挪到哪（`to`，计划树上一个位置）、是不是浅的那一层。 */
export type LiveMove = { to: Extract<LiveSlot, { in: "planNodes" }>; faint: boolean };

/**
 * 画着的那几层里，有没有一条要把这个节点挪走（`plan.node.move`：原位置、新位置都在计划树上）。**正看着的那一层优先**，其次才是浅的里面
 * 最后那一条——判据是 `faint` 不是先后，同 `liveShadow.ts` 的 `pickLayer`（作者退回去看时当前那一层不在末尾）。
 *
 * 只认位置，不认 kind 的名字（同 `liveShadow.ts` 抬头那一条）：两头都是计划树上的位置、`subject` 是它，就是挪它。
 */
export function liveMoveOf(layers: readonly LiveLayer[], nodeId: string): LiveMove | null {
  let faintHit: LiveMove | null = null;
  for (const layer of layers) {
    const paint = layer.target.paint;
    if (paint.of !== "fields" || paint.subject !== nodeId) continue;
    if (paint.from?.in !== "planNodes" || paint.to?.in !== "planNodes") continue;
    const hit = { to: paint.to, faint: layer.faint };
    if (!layer.faint) return hit;
    faintHit = hit;
  }
  return faintHit;
}

/**
 * 原来那一行挂的那枚小签说去哪（作者 10-07，spec「live」：「将挪到 ‹线名› · ‹上级标题› 下」；同一条线只说上级；顶层说「顶层」）。
 *
 * 同一条线、同一个上级底下（只换先后）spec 没写：说「将挪到 ‹前一个› 后面」，排第一个说「将挪到这一层最前」——说「将挪到 ‹它现在的
 * 上级› 下」等于什么都没说。名字查不到（不该发生：判定层放行时它们都在）退回「未命名节点」，不摆 id。
 *
 * `recalled`：正在查看历史修改（已处理的卡 ↗）。那时这一挪早就挪过了，「将挪到」是反话，说「挪到 …」（CONTROL 10-30：不用「将」，也不加「当时」）。
 * 必填，同 `liveMarkLabel`。这个模块不碰 session，由画它的那一层给。
 */
export function moveTagText(work: Work, node: PlanNode, to: LiveMove["to"], recalled: boolean): string {
  const name = (id: string) => work.nodes.find((one) => one.id === id)?.title.trim() || "未命名节点";
  const verb = recalled ? "挪到" : "将挪到";
  if (to.lineId !== node.lineId) {
    const line = work.lines.find((one) => one.id === to.lineId)?.title ?? "另一条线";
    return `${verb} ${line} · ${to.parentId === null ? "顶层" : `${name(to.parentId)} 下`}`;
  }
  if (to.parentId !== node.parentId) return to.parentId === null ? `${verb}顶层` : `${verb} ${name(to.parentId)} 下`;
  return to.afterId === null ? `${verb}这一层最前` : `${verb} ${name(to.afterId)} 后面`;
}

/**
 * 镜头（作者 10-06：「跳到一条提议时，自动展开到那一层、滚到那一行（临时摊开，不改作者的折叠）。只看一条线时目标不在这条线上，
 * 临时切到它那条线」）。从 live 正看着的那一条（`session.liveTarget`）推出来，**落点照 live 自己算好的那一份**（`target.place`，
 * 会话的 `landAt` 拿它换页、选中节点）：
 *
 * - `lines`：要摆出来的那几条线（大纲只看另一条线时临时切过去；那条线收着就临时摊开）。第一条是落点那条线；**跨线挪动**（作者 10-07）
 *   另加目标那一条——原位那一行的小签和新位置的绿影各在一条线上，两条都得看得见（`OutlineWorkbench` 只看一条线时临时摆两条）。
 *   ~~`lineId`：只有一条~~。
 * - `focus`：滚到哪一行——落点选中的那个节点；新添的那一个不在书里（落点选中的是提议铸好的 id，书里查不到；~~`nodeId` 为 `null`~~），
 *   滚到正看着的那一行绿影（`data-live-current`）。
 * - `open`：要临时当成摊开的那几个节点——那个节点的上级们，外加落点那一组（新位 `to`、原位 `from`）的上级们：新添 / 挪到一个收着的
 *   节点底下时，绿影得看得见。
 *
 * 不落在故事线那一格的（大纲页、时间轴、世界观……）一律不动大纲。作者的折叠那一份（`fold`）、只看哪条线（`lineFilter`）一格不改：镜头
 * 只在渲染时叠上去，live 一收就没了。
 */
export type OutlineCamera = { open: ReadonlySet<string>; lines: readonly string[]; focus: string | null };

export const NO_CAMERA: OutlineCamera = { open: new Set(), lines: [], focus: null };

export function cameraOf(nodes: readonly PlanNode[], target: LiveTarget | null): OutlineCamera {
  if (target === null) return NO_CAMERA;
  const place = target.place;
  if (place.page !== "plan" || place.planPane !== "tree") return NO_CAMERA;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const open = new Set<string>();
  /** 这个节点和它的上级们都当成摊开。 */
  const openFrom = (id: string | null) => {
    for (let at = id; at !== null; at = byId.get(at)?.parentId ?? null) {
      if (!byId.has(at) || open.has(at)) break;
      open.add(at);
    }
  };
  const focused = place.nodeId === null ? undefined : byId.get(place.nodeId);
  if (focused !== undefined) openFrom(focused.parentId);
  const lines: string[] = [];
  const keep = (lineId: string | null | undefined) => {
    if (lineId !== null && lineId !== undefined && !lines.includes(lineId)) lines.push(lineId);
  };
  keep(place.lineId ?? focused?.lineId);
  const paint = target.paint;
  if (paint.of === "fields") {
    for (const slot of [paint.from, paint.to]) {
      if (slot === null || slot.in !== "planNodes") continue;
      openFrom(slot.parentId);
      keep(slot.lineId);
    }
  }
  return { open, lines, focus: focused?.id ?? null };
}
