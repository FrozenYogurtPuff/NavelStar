/**
 * 测试桩记下请求体时摘掉 `base`（BASECHECK 的底稿，合同 `contracts/base-check.json`）。用它的那几份测试问的是「这一笔写了哪几格」，有的桩还拿请求体
 * 核「只许有这几格」；底稿是传输层多出来的一格，另由 `session.baseCheck.test.tsx`（每个接口都带、键照合同）和 `api/writeQueue.baseCheck.test.ts`
 * （发出去那一刻按已确认值取、409 扣下）管。叶子模块，不 import 应用里的东西（test-setup 里 import 应用模块会让 vi.mock 接不上）。
 */
export function withoutBase<T>(body: T): T {
  if (body === null || typeof body !== "object" || Array.isArray(body) || !("base" in body)) return body;
  const { base: _base, ...rest } = body as Record<string, unknown>;
  return rest as T;
}

/** 同 `withoutBase`，给把请求体当字符串记下来的那几份桩：读得懂就摘掉 `base` 再写回字符串，读不懂原样。 */
export function withoutBaseText(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && "base" in parsed ? JSON.stringify(withoutBase(parsed)) : text;
  } catch {
    return text;
  }
}
