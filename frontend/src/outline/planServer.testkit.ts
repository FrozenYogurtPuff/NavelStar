import { vi } from "vitest";
import { insertNodeAt, planSiblings, relocatePlanNode, removeNodeSubtree, withSiblingOrder } from "../model";
import type { PlanNode, Work } from "../types";

/**
 * 大纲测试用的假后端：照后端的规矩在内存里管一份计划节点（`backend/plan.py`、`backend/tombstone.py`），会话发出去的每一笔写入都落到
 * 这一份上。测试问的是「书里变成了什么」（`server.nodes()`）和「发了哪几笔」（`server.log`），不只是屏幕上画了什么——乐观更新
 * 让屏幕先变，书没变的那种对不上，只有问书才看得出来。
 *
 * 管的路由：
 * - `POST /plan-nodes`、`PATCH /plan-nodes/{id}`、`DELETE /plan-nodes/{id}[?tombstone=1]`（回 `deleted` = 整棵子树 + 它们的对应
 *   正文；要了墓碑回 `tombstoneId`）；
 * - `PUT /story-lines/{line}/node-order`；
 * - `POST /plan-nodes/{id}/move`（`{ lineId, parentId, afterId }`；节点 / 线不存在 404，挪不了 422，同 `backend/plan.py` 的
 *   `move_plan_node`）；
 * - `POST /tombstones/{id}/restore`（成功回 revision；不存在 404；复原过 409 `already_restored`；id 被占 / 上级没了 409
 *   `already_modified`，同 `backend/tombstone.py`）；
 * - `GET /work` 回书里此刻的样子（整本重读用）；别的写入一律回 `{ revision }`，别的 GET 一律 404。
 *
 * `fail(match)` 让匹配的那一笔回 500（或给的状态码）：测「写失败界面回到写之前」。
 */
export type Sent = { method: string; path: string; body: unknown };

export function stubPlanServer(work: Work) {
  let nodes: PlanNode[] = work.nodes.map((node) => ({ ...node, textRefs: node.textRefs.map((ref) => ({ ...ref })) }));
  const tombstones = new Map<string, { removed: PlanNode[]; restored: boolean }>();
  const log: Sent[] = [];
  let revision = 0;
  let failing: { match: (sent: Sent) => boolean; status: number } | null = null;
  let tombstoneCount = 0;

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = () => json(200, { revision: ++revision });

  const subtree = (id: string): PlanNode[] => {
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of nodes) {
        if (node.parentId !== null && ids.has(node.parentId) && !ids.has(node.id)) {
          ids.add(node.id);
          grew = true;
        }
      }
    }
    return nodes.filter((node) => ids.has(node.id));
  };

  const handle = (sent: Sent, query: URLSearchParams): Response => {
    if (failing !== null && failing.match(sent)) return json(failing.status, { error: "boom", detail: "服务那边写不进去" });
    const { method, path } = sent;
    const body = (sent.body ?? {}) as Record<string, unknown>;
    let hit: RegExpExecArray | null;

    if (method === "POST" && path === "/plan-nodes") {
      const node: PlanNode = {
        id: String(body.id),
        lineId: String(body.lineId),
        parentId: (body.parentId as string | null) ?? null,
        position: Number(body.position),
        title: String(body.title ?? ""),
        body: String(body.body ?? ""),
        textRefs: [],
        timePointId: (body.timePointId as string | null) ?? null,
      };
      nodes = insertNodeAt(nodes, node, node.position);
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/plan-nodes\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      if (!nodes.some((node) => node.id === id)) return json(404, { detail: "plan node not found" });
      nodes = nodes.map((node) => (node.id === id ? { ...node, ...body } : node));
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/plan-nodes\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      if (!nodes.some((node) => node.id === id)) return json(404, { detail: "plan node not found" });
      const removed = subtree(id).map((node) => ({ ...node, textRefs: node.textRefs.map((ref) => ({ ...ref })) }));
      nodes = removeNodeSubtree(nodes, id).nodes;
      const deleted = [...removed.map((node) => node.id), ...removed.flatMap((node) => node.textRefs.map((ref) => ref.id))];
      revision += 1;
      if (query.get("tombstone") === "1") {
        const tombstoneId = `tomb-${++tombstoneCount}`;
        tombstones.set(tombstoneId, { removed, restored: false });
        return json(200, { revision, deleted, tombstoneId });
      }
      return json(200, { revision, deleted });
    }
    if (method === "POST" && (hit = /^\/tombstones\/([^/]+)\/restore$/.exec(path)) !== null) {
      const held = tombstones.get(decodeURIComponent(hit[1]));
      if (held === undefined) return json(404, { error: "not_found", detail: "没有这一份墓碑" });
      if (held.restored) return json(409, { error: "already_restored", detail: "这一份已经复原过了" });
      const ids = new Set(held.removed.map((node) => node.id));
      const root = held.removed.find((node) => node.parentId === null || !ids.has(node.parentId))!;
      if (nodes.some((node) => ids.has(node.id))) {
        return json(409, { error: "already_modified", detail: "复原不了：这些节点的 id 已经被别的节点占了" });
      }
      if (root.parentId !== null && !nodes.some((node) => node.id === root.parentId)) {
        return json(409, { error: "already_modified", detail: "复原不了：它原来的上级节点已经没了" });
      }
      held.restored = true;
      nodes = [...insertNodeAt(nodes, { ...root }, root.position), ...held.removed.filter((node) => node.id !== root.id)];
      return ok();
    }
    if (method === "POST" && (hit = /^\/plan-nodes\/([^/]+)\/move$/.exec(path)) !== null) {
      if (!nodes.some((node) => node.id === decodeURIComponent(hit![1]))) return json(404, { error: "not_found", detail: "没有这个节点" });
      const moved = relocatePlanNode(nodes, decodeURIComponent(hit[1]), {
        lineId: String(body.lineId),
        parentId: (body.parentId as string | null) ?? null,
        afterId: (body.afterId as string | null) ?? null,
      });
      if (moved === null) return json(422, { error: "constraint_violated", detail: "上级节点不在这条故事线上" });
      nodes = moved;
      return ok();
    }
    if (method === "PUT" && (hit = /^\/story-lines\/([^/]+)\/node-order$/.exec(path)) !== null) {
      const lineId = decodeURIComponent(hit[1]);
      const parentId = (body.parentId as string | null) ?? null;
      const order = (body.nodeIds as string[]).map((id) => nodes.find((node) => node.id === id)!);
      const group = planSiblings(nodes, lineId, parentId);
      if (order.length !== group.length || order.some((node) => node === undefined)) return json(422, { detail: "顺序不完整" });
      nodes = withSiblingOrder(nodes, lineId, parentId, order);
      return ok();
    }
    // 整本重读（`reloadWork`）：书里此刻的样子。
    if (method === "GET" && path === "/work") return json(200, { ...work, revision, nodes });
    if (method === "GET") return json(404, { detail: "not stubbed" });
    return ok();
  };

  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/api/, "");
    const body = init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body));
    const sent: Sent = { method, path, body };
    if (method !== "GET") log.push(sent);
    return handle(sent, url.searchParams);
  });
  vi.stubGlobal("fetch", fetchStub);

  return {
    log,
    /** 书里此刻的计划节点（按线、上级、位置排好，方便比）。 */
    nodes: () => [...nodes].sort((a, b) => (a.lineId + (a.parentId ?? "") + a.position).localeCompare(b.lineId + (b.parentId ?? "") + b.position)),
    node: (id: string) => nodes.find((node) => node.id === id),
    /** 一条线在书里排出来的样子：「编号 标题」，从上到下。 */
    outline: (lineId: string) => {
      const out: string[] = [];
      const walk = (parentId: string | null, prefix: string) =>
        planSiblings(nodes, lineId, parentId).forEach((node, index) => {
          const number = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
          out.push(`${number}:${node.title}`);
          walk(node.id, number);
        });
      walk(null, "");
      return out;
    },
    fail: (match: (sent: Sent) => boolean, status = 500) => {
      failing = { match, status };
    },
    heal: () => {
      failing = null;
    },
  };
}
