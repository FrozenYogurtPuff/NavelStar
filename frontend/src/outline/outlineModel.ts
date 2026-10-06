import type { NarrativeSpan, PlanNode, StoryLine, TextRef } from "../types";

/**
 * 故事线大纲（作者 10-06：「变成纵向的……多层次缩进列表」）的纯数据那一半：一棵按线分组的节点树，和作者在大纲上按的那几下——
 * 回车新建同级、Tab 缩进、Shift+Tab 提级、上下挪、退格删空节点。
 *
 * **只认 `lines` / `nodes` 两样**：大纲上动的只有它们。每个操作收一份、交回新的一份（不改传进来的那一份），所以撤回就是留着旧的
 * 那一份（`outlineHistory.ts`）。原型里这一份只活在页面内存里；正式版把每一步换成会话那一层的写入时，这里的「改成什么样」照旧是
 * 判据——后端落定之后的树要和这里算出来的一样。
 *
 * 同一组兄弟（同一条线、同一个父节点）里的 `position` 每一步之后都重排成 0..n-1：大纲按它排序、按它编号，中间留洞的话「排第几」
 * 和「编号是几」就会是两个数。
 */
export type OutlineDraft = { lines: StoryLine[]; nodes: PlanNode[] };

/** 这一步没做、为什么。界面拿它说一句话（`refusalText`），不改树。 */
export type OutlineRefusal =
  | "no-previous-sibling"
  | "at-root"
  | "at-top"
  | "at-bottom"
  | "has-children"
  | "has-refs"
  | "has-summary"
  | "not-empty"
  | "missing";

export type OutlineStep = { draft: OutlineDraft } | { refused: OutlineRefusal };

/** 作者看得懂的那一句。用屏幕上的词：「摘要」「对应正文」「子节点」。 */
export function refusalText(reason: OutlineRefusal): string {
  switch (reason) {
    case "no-previous-sibling":
      return "上面没有同级节点，缩进不了。";
    case "at-root":
      return "已经在最外层，不能再提级。";
    case "at-top":
      return "已经在这一层的最上面。";
    case "at-bottom":
      return "已经在这一层的最下面。";
    case "has-children":
      return "这个节点下面还有子节点，退格不删。要删去右边详情栏点「删除」。";
    case "has-refs":
      return "这个节点挂着对应正文，退格不删。要删去右边详情栏点「删除」。";
    case "has-summary":
      return "这个节点写着摘要，退格不删。要删去右边详情栏点「删除」。";
    case "not-empty":
      return "标题还有字，退格不删节点。";
    case "missing":
      return "这个节点已经不在了。";
  }
}

const byPosition = (a: PlanNode, b: PlanNode) => a.position - b.position;

export function findNode(draft: OutlineDraft, id: string): PlanNode | undefined {
  return draft.nodes.find((node) => node.id === id);
}

/** 同一组兄弟，按位置排好。`parentId` 为 `null` 就是这条线的最外层。 */
export function siblingGroup(draft: OutlineDraft, lineId: string, parentId: string | null): PlanNode[] {
  return draft.nodes.filter((node) => node.lineId === lineId && node.parentId === parentId).sort(byPosition);
}

export function childrenIn(draft: OutlineDraft, node: PlanNode): PlanNode[] {
  return siblingGroup(draft, node.lineId, node.id);
}

/**
 * 换掉几组兄弟的排法：每组按给的顺序把 `position` 重写成 0..n-1，节点身上别的字段照旧（`patch` 里另给的除外）。
 * 一次只算一遍 `nodes`，几组一起交进来——挪一个节点往往同时动两组（离开的那一组、落进去的那一组）。
 */
function regroup(
  draft: OutlineDraft,
  groups: PlanNode[][],
  patch: Record<string, Partial<PlanNode>> = {},
): OutlineDraft {
  const placed = new Map<string, PlanNode>();
  for (const group of groups) {
    group.forEach((node, position) => {
      placed.set(node.id, { ...node, ...patch[node.id], position });
    });
  }
  return { ...draft, nodes: draft.nodes.map((node) => placed.get(node.id) ?? node) };
}

/** 一个新节点该有的样子：标题空着、没摘要、没对应正文、没对应时间。 */
export function blankNode(id: string, lineId: string, parentId: string | null, position: number): PlanNode {
  return { id, lineId, parentId, position, title: "", body: "", textRefs: [], timePointId: null };
}

/**
 * 回车：在 `afterId` **下面**新建一个同级节点（排在它整棵子树后面，同一个父节点下）。
 *
 * 在标题中间回车也是新建、不拆字（作者 10-06 定的）——拆字是正文的手感，节点标题不是一段话。
 */
export function insertSiblingAfter(draft: OutlineDraft, afterId: string, id: string): OutlineStep {
  const anchor = findNode(draft, afterId);
  if (anchor === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, anchor.lineId, anchor.parentId);
  const at = group.findIndex((node) => node.id === anchor.id) + 1;
  const fresh = blankNode(id, anchor.lineId, anchor.parentId, at);
  const next = { ...draft, nodes: [...draft.nodes, fresh] };
  return { draft: regroup(next, [[...group.slice(0, at), fresh, ...group.slice(at)]]) };
}

/** 一条线最外层的末尾添一个（空线上的第一个、工具栏「＋节点」在没选中节点时）。 */
export function appendRoot(draft: OutlineDraft, lineId: string, id: string): OutlineStep {
  const group = siblingGroup(draft, lineId, null);
  const fresh = blankNode(id, lineId, null, group.length);
  return { draft: { ...draft, nodes: [...draft.nodes, fresh] } };
}

/**
 * Tab：变成**上一个同级节点的最后一个子节点**（Workflowy 的规矩）。整棵子树跟着走——子节点认的是 `parentId`，父节点挪了它们
 * 不用动。上面没有同级节点（这一层的第一个）就不动。
 */
export function indent(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, node.lineId, node.parentId);
  const at = group.findIndex((one) => one.id === id);
  if (at <= 0) return { refused: "no-previous-sibling" };
  const newParent = group[at - 1];
  const adopted = childrenIn(draft, newParent);
  return {
    draft: regroup(
      draft,
      [group.filter((one) => one.id !== id), [...adopted, node]],
      { [id]: { parentId: newParent.id } },
    ),
  };
}

/**
 * Shift+Tab：提一级，**排到原父节点后面**（Workflowy 的规矩）。原来排在它后面的兄弟留在原父节点底下，不跟着走、也不被它收养
 * ——作者只按了这一个节点。已经在最外层就不动（线不是节点，不能提到线外面去）。
 */
export function outdent(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  if (node.parentId === null) return { refused: "at-root" };
  const parent = findNode(draft, node.parentId);
  if (parent === undefined) return { refused: "missing" };
  const left = siblingGroup(draft, node.lineId, node.parentId).filter((one) => one.id !== id);
  const outer = siblingGroup(draft, parent.lineId, parent.parentId);
  const at = outer.findIndex((one) => one.id === parent.id) + 1;
  return {
    draft: regroup(
      draft,
      [left, [...outer.slice(0, at), node, ...outer.slice(at)]],
      { [id]: { parentId: parent.parentId } },
    ),
  };
}

/** Alt/Option + ↑↓、工具栏上移 / 下移：和同一层相邻那一个换位置。到头了就不动（不跨到别的父节点底下去）。 */
export function moveWithinSiblings(draft: OutlineDraft, id: string, direction: -1 | 1): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, node.lineId, node.parentId);
  const at = group.findIndex((one) => one.id === id);
  const to = at + direction;
  if (to < 0) return { refused: "at-top" };
  if (to >= group.length) return { refused: "at-bottom" };
  const order = [...group];
  [order[at], order[to]] = [order[to], order[at]];
  return { draft: regroup(draft, [order]) };
}

/**
 * 退格能不能删掉这个节点：标题空、没有子节点、没挂对应正文——作者 10-06 定的三条。
 *
 * **多问了一条「摘要也空」**（单子上没写，fe 加的）：摘要是作者写下的字，按一下退格把它一起吞掉，和「有子节点不删」是同一个道理。
 * 判的顺序就是提示的顺序：先说最要紧的那一条。
 */
export function backspaceRefusal(draft: OutlineDraft, id: string): OutlineRefusal | null {
  const node = findNode(draft, id);
  if (node === undefined) return "missing";
  if (node.title !== "") return "not-empty";
  if (childrenIn(draft, node).length > 0) return "has-children";
  if (node.textRefs.length > 0) return "has-refs";
  if (node.body.trim() !== "") return "has-summary";
  return null;
}

/** 删掉这个节点**连同整棵子树**（详情栏那颗「删除」走这一条；退格只在 `backspaceRefusal` 为空时才来，那时子树就是它自己）。 */
export function removeSubtree(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const doomed = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of draft.nodes) {
      if (one.parentId !== null && doomed.has(one.parentId) && !doomed.has(one.id)) {
        doomed.add(one.id);
        grew = true;
      }
    }
  }
  const kept = { ...draft, nodes: draft.nodes.filter((one) => !doomed.has(one.id)) };
  return { draft: regroup(kept, [siblingGroup(kept, node.lineId, node.parentId)]) };
}

/** 退格删节点：判过 `backspaceRefusal` 才删。 */
export function removeByBackspace(draft: OutlineDraft, id: string): OutlineStep {
  const refusal = backspaceRefusal(draft, id);
  if (refusal !== null) return { refused: refusal };
  return removeSubtree(draft, id);
}

/** 改一个节点身上的字段（标题、摘要、对应时间）。 */
export function patchNode(
  draft: OutlineDraft,
  id: string,
  patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>,
): OutlineDraft {
  return { ...draft, nodes: draft.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)) };
}

/** 详情栏那几处对应正文：加一段（排最后）、改一段、删一段。 */
export function addTextRef(draft: OutlineDraft, nodeId: string, span: NarrativeSpan, id: string): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, textRefs: [...node.textRefs, { ...span, id, position: node.textRefs.length, timePointId: null }] }
        : node,
    ),
  };
}

export function updateTextRef(
  draft: OutlineDraft,
  nodeId: string,
  refId: string,
  patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>,
): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, textRefs: node.textRefs.map((ref) => (ref.id === refId ? { ...ref, ...patch } : ref)) }
        : node,
    ),
  };
}

export function removeTextRef(draft: OutlineDraft, nodeId: string, refId: string): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? {
            ...node,
            textRefs: node.textRefs
              .filter((ref) => ref.id !== refId)
              .map((ref, position) => ({ ...ref, position })),
          }
        : node,
    ),
  };
}

/** 新建一条线，排在最后。颜色照会话那边新建线的缺省色。 */
export function addLine(draft: OutlineDraft, id: string, title: string, color: string): OutlineDraft {
  return { ...draft, lines: [...draft.lines, { id, title, color, position: draft.lines.length }] };
}

/** 删一条线连它底下全部节点。 */
export function removeLine(draft: OutlineDraft, lineId: string): OutlineDraft {
  return {
    lines: draft.lines.filter((line) => line.id !== lineId).map((line, position) => ({ ...line, position })),
    nodes: draft.nodes.filter((node) => node.lineId !== lineId),
  };
}

export function linesInOrder(draft: OutlineDraft): StoryLine[] {
  return [...draft.lines].sort((a, b) => a.position - b.position);
}

/**
 * 大纲上排出来的一行。`number` 按兄弟里的真实位置编（1 / 1.1 / 1.1.1），搜索筛掉的兄弟照样占号——筛一下编号就变，作者就没法拿
 * 编号说话了。
 */
export type OutlineRow = {
  node: PlanNode;
  depth: number;
  number: string;
  hasChildren: boolean;
  /** 收着（有子节点、没摊开）。搜索时不算：搜的时候命中的那条路一律摊开。 */
  collapsed: boolean;
  /** 搜索时：这一行自己命中了（`false` 是为了把命中的子孙连上才摆出来的祖先）。不搜时一律 `true`。 */
  matched: boolean;
  children: OutlineRow[];
};

export function matchesQuery(node: PlanNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return node.title.toLowerCase().includes(q) || node.body.toLowerCase().includes(q);
}

/**
 * 一条线排成的那棵树（只含要摆出来的行）。
 *
 * - 不搜：收着的节点不往下摆；
 * - 搜（按标题和摘要）：留下命中的行和它们的**祖先链**，祖先标成 `matched: false`（界面上压淡），收没收着都摊开。命中行底下没命中的
 *   子孙不摆——那是 Workflowy 的规矩，作者要看就清掉搜索词。
 * - `keep`：搜着的时候新建的节点（标题还空着，搜不中）照样摆出来，否则回车新建的那一行当场被筛掉，光标没处落。
 */
export function outlineRows(
  draft: OutlineDraft,
  lineId: string,
  options: { collapsed: ReadonlySet<string>; query: string; keep?: ReadonlySet<string> },
): OutlineRow[] {
  const searching = options.query.trim() !== "";
  const kept = (node: PlanNode) => options.keep?.has(node.id) === true;
  const walk = (parentId: string | null, depth: number, prefix: string): OutlineRow[] => {
    const rows: OutlineRow[] = [];
    siblingGroup(draft, lineId, parentId).forEach((node, index) => {
      const number = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      const kids = childrenIn(draft, node);
      const hasChildren = kids.length > 0;
      if (searching) {
        const below = walk(node.id, depth + 1, number);
        const matched = matchesQuery(node, options.query) || kept(node);
        if (matched || below.length > 0) {
          rows.push({ node, depth, number, hasChildren, collapsed: false, matched, children: below });
        }
        return;
      }
      const collapsed = hasChildren && options.collapsed.has(node.id);
      rows.push({
        node,
        depth,
        number,
        hasChildren,
        collapsed,
        matched: true,
        children: collapsed ? [] : walk(node.id, depth + 1, number),
      });
    });
    return rows;
  };
  return walk(null, 0, "");
}

/** 把摆出来的树摊平成上下顺序（键盘 ↑↓、退格后光标落到上一个，都按这个顺序走）。 */
export function flattenRows(rows: readonly OutlineRow[]): OutlineRow[] {
  return rows.flatMap((row) => [row, ...flattenRows(row.children)]);
}

/** 这条线最深有几层（工具栏「展开到第 N 层」摆几档按这个）。空线是 0。 */
export function deepestLevel(draft: OutlineDraft, lineId?: string): number {
  const depthOf = new Map<string, number>();
  const depth = (node: PlanNode): number => {
    const known = depthOf.get(node.id);
    if (known !== undefined) return known;
    const parent = node.parentId === null ? undefined : findNode(draft, node.parentId);
    const value = parent === undefined ? 1 : depth(parent) + 1;
    depthOf.set(node.id, value);
    return value;
  };
  return draft.nodes
    .filter((node) => lineId === undefined || node.lineId === lineId)
    .reduce((deepest, node) => Math.max(deepest, depth(node)), 0);
}

/**
 * 「展开到第 N 层」要收起的那些节点：第 N 层及更深、且有子节点的。第 1 层是最外层，所以 N = 1 只剩最外层那一排。
 * `null` 是「全部展开」。
 */
export function collapsedForLevel(draft: OutlineDraft, level: number | null): Set<string> {
  const collapsed = new Set<string>();
  if (level === null) return collapsed;
  const parents = new Set(draft.nodes.map((node) => node.parentId).filter((id): id is string => id !== null));
  const levelOf = (node: PlanNode): number => {
    let count = 1;
    let current = node;
    const seen = new Set<string>([node.id]);
    while (current.parentId !== null) {
      const parent = findNode(draft, current.parentId);
      if (parent === undefined || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
      count += 1;
    }
    return count;
  };
  for (const node of draft.nodes) {
    if (parents.has(node.id) && levelOf(node) >= level) collapsed.add(node.id);
  }
  return collapsed;
}
