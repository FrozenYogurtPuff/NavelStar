import { vi } from "vitest";
import type { CardCategory, Concept, Relation, Work } from "../types";

/**
 * 设定卡分类那一单（作者 10-06，`spec-card-categories.md`）的假后端：照 spec 的规矩在内存里管设定卡、关系卡和分类清单，会话发出去的
 * 每一笔写入都落到这一份上。be 的 `be-card-categories` 合进来之前前端靠它测；合进来之后真后端 e2e 补同一批判据。
 *
 * **只照 spec 写，不多一格**：
 * - 卡上的分类存名字（`type`，可空 = 未分类）；关系另有 `value`（线上的字）。
 * - **自动跟着卡走**（spec 文末）：建卡 / 换分类换成清单里没有的名字 → 自动加（模板空，排在同一类最后）；删卡 / 换分类让某个分类在同一类
 *   里再没有卡、且模板空 → 自动删。有模板的留着。手动建的分类（没卡没模板）照常留着——自动删只在「删卡 / 换分类」那一刻判。
 * - `POST /card-categories {kind, name, template?}` → `{revision, id}`：名字空 422、同一类同名 409。
 * - `PATCH /card-categories/{id} {name?, template?}` → `{revision}`：改名时同一类、`type == 旧名` 的卡一起改；撞名 409。
 * - `DELETE /card-categories/{id}` → `{revision, cleared}`：用它的卡改成空串。
 * - `PUT /card-categories/order {kind, ids}` → `{revision}`：整份 id，不全 422。
 * - `GET /work` 回书里此刻的样子，带 `cardCategories`；`GET /card-categories` 只回那一份清单（`{cardCategories}`，CONTROL 10-07 加的
 *   轻接口：写完之后前端只读这一条）。
 *
 * 套模板**不在这里**：spec 说作者在界面上新建 / 换分类时前端套好、写入照常发（后端只在记 AI 提议时套）。所以这里存的正文就是前端发来的
 * 那一份——测「前端套没套」问的正是它。
 *
 * 别的写入一律回 `{revision}`；别的 GET 只认登场区间预检（回 0），其余 404。
 */
export type Sent = { method: string; path: string; body: unknown };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function stubCardServer(work: Work) {
  let concepts: Concept[] = clone(work.concepts);
  let relations: Relation[] = clone(work.relations);
  let categories: CardCategory[] = clone(work.cardCategories);
  const log: Sent[] = [];
  let revision = work.revision;
  let made = 0;
  let failing: { match: (sent: Sent) => boolean; status: number } | null = null;

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = (extra: Record<string, unknown> = {}) => json(200, { revision: ++revision, ...extra });

  const cardsOf = (kind: "concept" | "relation"): readonly { type: string }[] => (kind === "concept" ? concepts : relations);
  const ofKind = (kind: string) => categories.filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);

  /** 自动加：名字非空、同一类清单里没有 → 加在最后，模板空。 */
  const autoAdd = (kind: "concept" | "relation", name: string) => {
    if (name === "" || categories.some((one) => one.kind === kind && one.name === name)) return;
    const last = ofKind(kind).at(-1);
    categories.push({ id: `cat-auto-${++made}`, kind, name, template: "", position: last === undefined ? 0 : last.position + 1, description: "", fields: [] });
  };
  /** 自动删：同一类里再没有卡用它、且模板空。 */
  const autoRemove = (kind: "concept" | "relation", name: string) => {
    if (name === "") return;
    if (cardsOf(kind).some((card) => card.type === name)) return;
    categories = categories.filter((one) => !(one.kind === kind && one.name === name && one.template === ""));
  };

  const handle = (sent: Sent): Response => {
    if (failing !== null && failing.match(sent)) return json(failing.status, { error: "boom", detail: "服务那边写不进去" });
    const { method, path } = sent;
    const body = (sent.body ?? {}) as Record<string, unknown>;
    let hit: RegExpExecArray | null;

    /* ---- 概念卡 ---- */
    if (method === "POST" && path === "/concepts") {
      const card: Concept = {
        id: String(body.id),
        title: String(body.title ?? ""),
        type: String(body.type ?? ""),
        aliases: [],
        fieldValues: {},
        description: String(body.description ?? ""),
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
      };
      concepts.push(card);
      autoAdd("concept", card.type);
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/concepts\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = concepts.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "concept not found" });
      concepts = concepts.map((card) => (card.id === id ? { ...card, ...(body as Partial<Concept>) } : card));
      if (typeof body.type === "string" && body.type !== was.type) {
        autoAdd("concept", body.type);
        autoRemove("concept", was.type);
      }
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/concepts\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = concepts.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "concept not found" });
      const gone = relations.filter((card) => card.aId === id || card.bId === id);
      concepts = concepts.filter((card) => card.id !== id);
      relations = relations.filter((card) => !gone.includes(card));
      autoRemove("concept", was.type);
      for (const relation of gone) autoRemove("relation", relation.type);
      return ok({ deleted: [id, ...gone.map((card) => card.id)] });
    }

    /* ---- 关系卡 ---- */
    if (method === "POST" && path === "/relations") {
      const card: Relation = {
        id: String(body.id),
        aId: String(body.aId),
        bId: String(body.bId),
        type: String(body.type ?? ""),
        value: String(body.value ?? ""),
        directed: body.directed !== false,
        aliases: [],
        fieldValues: {},
        description: String(body.description ?? ""),
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
      };
      relations.push(card);
      autoAdd("relation", card.type);
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/relations\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = relations.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "relation not found" });
      relations = relations.map((card) => (card.id === id ? { ...card, ...(body as Partial<Relation>) } : card));
      if (typeof body.type === "string" && body.type !== was.type) {
        autoAdd("relation", body.type);
        autoRemove("relation", was.type);
      }
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/relations\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = relations.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "relation not found" });
      relations = relations.filter((card) => card.id !== id);
      autoRemove("relation", was.type);
      return ok({ deleted: [id] });
    }

    /* ---- 卡上那一份正文（初始那一份 / 某一刻那一份） ---- */
    if (method === "PUT" && (hit = /^\/cards\/(concept|relation)\/([^/]+)\/text$/.exec(path)) !== null) {
      const kind = hit[1];
      const id = decodeURIComponent(hit[2]);
      const at = (body.timePointId as string | null) ?? null;
      const text = String(body.text ?? "");
      const write = <T extends Concept | Relation>(card: T): T =>
        card.id !== id ? card : at === null ? { ...card, description: text } : { ...card, snapshots: { ...card.snapshots, [at]: text } };
      if (kind === "concept") concepts = concepts.map(write);
      else relations = relations.map(write);
      return ok();
    }

    /* ---- 分类清单 ---- */
    if (method === "POST" && path === "/card-categories") {
      const kind = String(body.kind) as "concept" | "relation";
      const name = String(body.name ?? "");
      if (name.trim() === "") return json(422, { detail: "name must not be empty" });
      if (categories.some((one) => one.kind === kind && one.name === name)) return json(409, { detail: "duplicate category" });
      const last = ofKind(kind).at(-1);
      const id = `cat-new-${++made}`;
      categories.push({ id, kind, name, template: String(body.template ?? ""), position: last === undefined ? 0 : last.position + 1, description: "", fields: [] });
      return ok({ id });
    }
    if (method === "PUT" && path === "/card-categories/order") {
      const kind = String(body.kind);
      const ids = body.ids as string[];
      const group = ofKind(kind);
      if (ids.length !== group.length || group.some((one) => !ids.includes(one.id))) return json(422, { detail: "order incomplete" });
      categories = categories.map((one) => (one.kind === kind ? { ...one, position: ids.indexOf(one.id) } : one));
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/card-categories\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = categories.find((one) => one.id === id);
      if (was === undefined) return json(404, { detail: "category not found" });
      if (typeof body.name === "string" && body.name !== was.name) {
        const name = body.name;
        if (name.trim() === "") return json(422, { detail: "name must not be empty" });
        if (categories.some((one) => one.kind === was.kind && one.name === name)) return json(409, { detail: "duplicate category" });
        if (was.kind === "concept") concepts = concepts.map((card) => (card.type === was.name ? { ...card, type: name } : card));
        else relations = relations.map((card) => (card.type === was.name ? { ...card, type: name } : card));
      }
      categories = categories.map((one) =>
        one.id === id
          ? {
              ...one,
              ...(typeof body.name === "string" ? { name: body.name } : {}),
              ...(typeof body.template === "string" ? { template: body.template } : {}),
            }
          : one,
      );
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/card-categories\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = categories.find((one) => one.id === id);
      if (was === undefined) return json(404, { detail: "category not found" });
      let cleared = 0;
      const clear = <T extends { type: string }>(card: T): T => {
        if (card.type !== was.name) return card;
        cleared += 1;
        return { ...card, type: "" };
      };
      if (was.kind === "concept") concepts = concepts.map(clear);
      else relations = relations.map(clear);
      categories = categories.filter((one) => one.id !== id);
      return ok({ cleared });
    }

    if (method === "GET" && path === "/work") {
      return json(200, { ...clone(work), revision, concepts, relations, cardCategories: categories });
    }
    if (method === "GET" && path === "/card-categories") return json(200, { cardCategories: categories });
    if (method === "GET" && path.endsWith("/existence-impact")) return json(200, { snapshotsOutsideRange: 0 });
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
    return handle(sent);
  });
  vi.stubGlobal("fetch", fetchStub);

  return {
    log,
    /** 书里此刻一类分类的名字，按清单的先后。 */
    names: (kind: "concept" | "relation") => ofKind(kind).map((one) => one.name),
    category: (kind: "concept" | "relation", name: string) => categories.find((one) => one.kind === kind && one.name === name),
    concept: (id: string) => concepts.find((card) => card.id === id),
    relation: (id: string) => relations.find((card) => card.id === id),
    fail: (match: (sent: Sent) => boolean, status = 500) => {
      failing = { match, status };
    },
    heal: () => {
      failing = null;
    },
  };
}
