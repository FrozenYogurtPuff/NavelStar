import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { work as sampleWork } from "./fixture";

/**
 * 默认写入桩：**所有写入都成功，意料之外的请求就抛**。
 *
 * 规格 `write-path-contract.md` 第 7 节点名要装这个，理由值得原样抄一遍：
 *
 * > 否则一接上写入，那批点击型 UI 测试会开始发真请求，回滚落在断言前还是断言
 * > 后取决于微任务时序——**那是间歇性失败，最难查**。
 *
 * 那批测试（`WorldWorkbench` / `TimelineWorkbench` / `TreePicker` /
 * `VariantAWrite` …）一个都没有自己桩 fetch：它们问的是界面，不是写入。没有
 * 这个默认桩，它们每点一次「新建设定」就会真去 fetch，失败后触发回滚，而回滚
 * 是 `.then()` 里跑的——它落在断言之前还是之后，取决于那一次的微任务排布。
 *
 * 自己桩了 fetch 的测试（`materials.test.tsx`、`api/*.test.ts`、
 * `session.test.tsx`）不受影响：它们的 `vi.stubGlobal` 盖住这一个，
 * `vi.unstubAllGlobals()` 之后下一个 `beforeEach` 再把它装回来。
 */

/** 每次写入都换一个新的 revision，好让「revision 有没有被推进」是可断言的。 */
let revision = 0;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 删除的响应比别的写入多一个 `deleted`，而卡片的删除要拿它**对账**（规格 5B），
 * 所以这里不能只回 `{revision}`——回错了，对账会失败、写入会被判失败、回滚会把
 * 刚删掉的卡放回屏幕上，那批点击型测试就红了，而红的原因和它们问的事情无关。
 *
 * 级联按种子里的关系算：删一个概念，连带失效的是每一条以它为端点的关系。这与
 * 后端 `cards.py` 的规则是同一条，也与 `session.tsx` 乐观清的那一遍是同一条。
 * 需要别的级联结果的测试自己桩 fetch——这只是默认值，不是唯一的答案。
 */
function deletionBody(url: string): { revision: number; deleted: string[] } | null {
  const concept = /\/concepts\/([^/?]+)$/.exec(url);
  if (concept !== null) {
    const id = decodeURIComponent(concept[1]);
    return {
      revision,
      deleted: [
        id,
        ...sampleWork.relations
          .filter((card) => card.aId === id || card.bId === id)
          .map((card) => card.id),
      ],
    };
  }
  const relation = /\/relations\/([^/?]+)$/.exec(url);
  if (relation !== null) {
    return { revision, deleted: [decodeURIComponent(relation[1])] };
  }
  /**
   * 计划节点删的是**整棵子树，连同子树上每一处对应正文**（`backend/plan.py` 的
   * `delete_plan_node`）。只回它自己一条，对账就必然不一致——那批点击型测试会
   * 因为一件与它们无关的事被打回去。
   */
  const planNode = /\/plan-nodes\/([^/?]+)$/.exec(url);
  if (planNode !== null) {
    const doomed = new Set<string>();
    const collect = (nodeId: string) => {
      if (doomed.has(nodeId)) return;
      doomed.add(nodeId);
      sampleWork.nodes
        .filter((node) => node.parentId === nodeId)
        .forEach((child) => collect(child.id));
    };
    collect(decodeURIComponent(planNode[1]));
    return {
      revision,
      deleted: [
        ...doomed,
        ...sampleWork.nodes
          .filter((node) => doomed.has(node.id))
          .flatMap((node) => node.textRefs.map((ref) => ref.id)),
      ],
    };
  }
  const textRef = /\/text-refs\/([^/?]+)$/.exec(url);
  if (textRef !== null) {
    return { revision, deleted: [decodeURIComponent(textRef[1])] };
  }
  return null;
}

function defaultWrites(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = String(input instanceof Request ? input.url : input);
  const method = (init?.method ?? "GET").toUpperCase();

  if (method === "GET") {
    // 读走的是另一条路（`api/client.ts` + `WorkGate.tsx`）。一个没桩 fetch 却
    // 发起了读的测试，多半是无意的——说出来，别悄悄给它一个空作品。
    throw new Error(
      `test-setup: 没有预料到的读请求 ${method} ${url}。要读就在这个测试里自己 vi.stubGlobal("fetch", …)。`,
    );
  }

  revision += 1;
  return json(method === "DELETE" ? (deletionBody(url) ?? { revision }) : { revision });
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      defaultWrites(input, init),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
