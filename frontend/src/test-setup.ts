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
   *
   * **边界：级联按种子算，看不见测试当场造出来的东西。** 下面从
   * `sampleWork.nodes` 找子节点，对应正文也从种子取——一个测试里
   * `insertPlanNode` 新建的节点、`addTextRef` 新加的那一处，这个桩都不知道。
   * 所以**「先建一个节点（或加一处对应正文），再删掉它的祖先」这一类测试，在默认
   * 桩下写不了**：`session.tsx` 那边把新造的 id 算进了自己清掉的那一份，桩不会
   * 把它算进 `deleted`，删除当场判 cascade_mismatch，节点被回滚放回屏幕上——红的
   * 原因和那条测试问的事情无关。
   *
   * 撞上时**不会静默**：横条把两边的 id 列表原样念出来（「服务端删掉的是 …，这边
   * 清掉的是 …」），多出来的那个 ULID 就是当场造的那个。要写这类测试就自己
   * `vi.stubGlobal("fetch", …)`——`plan.test.tsx` 的 `stubPackage` 就是记状态的
   * 那个版本，照它抄。
   *
   * 同样的边界在上面 concepts / relations 那两条分支上一直都在（先建一条关系、再
   * 删它的端点概念），**不是计划树引进来的**；只是计划树的删除现在真的会对账，
   * 踩中的面积比以前大。让桩自己记状态也能解，评审与协调端都不主张为此扩大改动面
   * （`review-w3-plan-tree.md` F2），所以这里选的是把边界写死。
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
