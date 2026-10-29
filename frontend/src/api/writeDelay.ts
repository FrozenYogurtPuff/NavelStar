/**
 * 打字停多久才发。
 *
 * 取的是资料那一片既有的节奏（原 `session.tsx` 的 `MATERIAL_WRITE_DELAY`，随
 * 那一片搬上链时并到这里），不是新定的一个数——规格没点名这个值，沿用现成的比
 * 另起一个少一份说法。它当初为什么是这个量级，原话值得留着：
 *
 * > 短到一次刷新只会丢掉一个词，长到一整句是一次写入而不是三十次。**离开字段
 * > 立刻就发**，所以这个数只框住停顿，从来框不住提交。
 *
 * 放在一个不带任何依赖的文件里（`writeQueue.ts` 从这里取、原样转出去）：e2e 也要读这个数（`card-jump-history.spec.ts` 退出后等满防抖再数写），
 * 而 `writeQueue.ts` 往下连着 `client.ts` 的 `import.meta.env`，`tsc -p e2e/tsconfig.json` 不认（同 `statusWords.ts`）。
 */
export const WRITE_DELAY = 300;
