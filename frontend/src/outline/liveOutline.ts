import { liveShadowOf, type LiveLayer, type LiveShadow } from "../liveShadow";
import type { LiveTarget } from "../liveTarget";
import { derivedTextRefs, spanLabel } from "../model";
import type { NarrativeSpan, PlanNode, Work } from "../types";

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
 * 镜头（作者 10-06：「跳到一条提议时，自动展开到那一层、滚到那一行（临时摊开，不改作者的折叠）。只看一条线时目标不在这条线上，
 * 临时切到它那条线」）。从 live 正看着的那一条（`session.liveTarget`）推出来，**落点照 live 自己算好的那一份**（`target.place`，
 * 会话的 `landAt` 拿它换页、选中节点）：
 *
 * - `lineId`：落在哪条线上（大纲只看另一条线时临时切过去；那条线收着就临时摊开）。
 * - `focus`：滚到哪一行——落点选中的那个节点；新添的那一个不在书里（`nodeId` 为 `null`），滚到正看着的那一行绿影（`data-live-current`）。
 * - `open`：要临时当成摊开的那几个节点——那个节点的上级们，外加落点那一组（新位 `to`、原位 `from`）的上级们：新添 / 挪到一个收着的
 *   节点底下时，绿影得看得见。
 *
 * 不落在故事线那一格的（大纲页、时间轴、世界观……）一律不动大纲。作者的折叠那一份（`fold`）一格不改：镜头只在渲染时叠上去，live
 * 一收就没了。
 */
export type OutlineCamera = { open: ReadonlySet<string>; lineId: string | null; focus: string | null };

export const NO_CAMERA: OutlineCamera = { open: new Set(), lineId: null, focus: null };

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
  const paint = target.paint;
  if (paint.of === "fields") {
    for (const slot of [paint.from, paint.to]) {
      if (slot !== null && slot.in === "planNodes") openFrom(slot.parentId);
    }
  }
  return { open, lineId: place.lineId ?? focused?.lineId ?? null, focus: focused?.id ?? null };
}
