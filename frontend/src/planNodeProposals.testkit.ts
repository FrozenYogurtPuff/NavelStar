/**
 * **夹具阶段**（be 合进来之前，order-fe-plan-node-proposals）：共用接口 spec-plan-node-proposals「采纳记录」那一节写死的合同那两格，照 spec
 * 一字不差、不多一格。be 改了 `contracts/change-applications.json` 之后**删掉这个文件**，测试改回只读合同——留着它，合同和这一份各说各的，
 * 两边对不上也没人红。
 *
 * - `planNodeMove`：新形状 `{kind, planNodeId, before: {lineId, parentId, afterId}, after: {…}}`（老形状顶层那格 `parentId` 不在新键集合里，
 *   老记录照旧读得回，见 `parseApplication`）。和 `proposalKind` 的对应照现有规矩——今天是 `null`。
 * - `planNodeFields`（新）：`{kind, planNodeId, before, after}`，`proposalKind: "plan.node.fields"`。
 */
type ApplicationKinds = Record<string, { fields: string[]; proposalKind: string | null }>;

export const SPEC_APPLICATION_KINDS: ApplicationKinds = {
  planNodeMove: { fields: ["after", "before", "kind", "planNodeId"], proposalKind: null },
  planNodeFields: { fields: ["after", "before", "kind", "planNodeId"], proposalKind: "plan.node.fields" },
};

/** 合同那一份叠上 spec 这两格（夹具阶段）。 */
export function withSpecApplications<T extends { kinds: ApplicationKinds }>(contract: T): T {
  return { ...contract, kinds: { ...contract.kinds, ...SPEC_APPLICATION_KINDS } };
}
