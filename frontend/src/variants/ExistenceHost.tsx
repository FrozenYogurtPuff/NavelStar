import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { fetchCardExistenceImpact } from "../api/writes";
import {
  existenceGateVerdict,
  resolveExistenceRange,
  type ExistencePatch,
  type ExistenceVerdict,
} from "../cardExistence";
import { LAYER } from "../layers";
import { useSession, type CardKind } from "../session";

/**
 * 登场区间那道门。
 *
 * 收窄一张卡的登场区间，会让区间外的那几份版本当场读不到。以前这件事**一声不吭**
 * 地发生：作者把「登场时间」从第一刻挪到第三刻，之前写在第一刻、第二刻的两份描述
 * 就没了，界面上什么都没说。这里在写下去之前先问后端一句「改完之后有几份落在区间
 * 外」，有代价才拦一下。
 *
 * ---
 *
 * **为什么是一道门，不是两处各写一遍。**
 *
 * 收窄区间有两个入口：作者自己在卡片上点那颗按钮（`TensedEditor`），和从变更清单
 * 里采纳 agent 提的那一笔（`VariantAWrite` 的 `applyToWork`）。两条路的后果一模
 * 一样，不该只有一条路上有话说。所以两处都调 `useExistenceGate()`，同一道门。
 *
 * **时序是「先 await，再决定弹不弹」**（协调端裁的）：
 *
 * ```
 * gate(kind, id, patch)
 *   ├─ flushCardWrites()
 *   ├─ await GET existence-impact   ← 屏幕上什么都没有
 *   ├─ N === 0  → 直接写，作者看不见任何东西
 *   ├─ N  >  0  → 弹框：「改完之后…N 份…读不到。」
 *   └─ 读不回来 → 弹框：「这次没能算出来」
 * ```
 *
 * **`flushCardWrites()` 是我加的，不在单子上，理由要说清楚。** 那个数是后端对着
 * 盘上那份包算的。作者刚敲进第二刻的那份描述要是还压在写入链上没发出去，后端的
 * `snapshots` 里就没有它，**数会少报**——少报的正好是损失。所以先把待发的那一版
 * 推出去。**但这只是把窗口收窄，没有关上**：`flushCardWrites` 只负责发，它拿不到
 * 「这一发落了」的信号（乐观链上根本没有这个信号，`ChangeListPanel` 当初要另加
 * 一个 `landed` 就是因为这个）。真要关上得等一个逐笔完成的回执，那是另一单。
 */

export type ExistenceGate = (
  kind: CardKind,
  cardId: string,
  patch: ExistencePatch,
) => Promise<boolean>;

/**
 * 没有宿主时**抛**，不是静默地当成 true 或 false。
 *
 * 默认值写成 `async () => true` 的话，哪天有人把落点挪到 `ExistenceHost` 外面去，
 * 表现是「这道门从此不再拦任何东西」——界面上和门正常工作时长得一模一样，测试也
 * 全绿。抛出来至少是当场炸。
 */
const ExistenceContext = createContext<ExistenceGate>(() => {
  throw new Error("ExistenceHost 不在上面：登场区间的写入没有经过预检那道门。");
});

export function useExistenceGate(): ExistenceGate {
  return useContext(ExistenceContext);
}

/**
 * 同一道门，**只问、不写**（采纳搬到后端第 3 批，单子 order-adopt-b3）：卡上「应用」「撤回」一条改在场区间的提议，写那一笔在后端
 * （`POST /change-items/adopt`、`…/undo`），前端只在调后端之前问作者（设计 5.4、10.1 第 2 条：门照旧弹，挪到调后端之前）。交回 `true` 才调后端；
 * 作者按取消交回 `false`，什么都不发、不打点。数和框都同 `useExistenceGate`。
 */
const ExistenceAskContext = createContext<ExistenceGate>(() => {
  throw new Error("ExistenceHost 不在上面：登场区间的采纳没有经过预检那道门。");
});

export function useExistenceAsk(): ExistenceGate {
  return useContext(ExistenceAskContext);
}

type Asking = {
  verdict: Extract<ExistenceVerdict, { decide: "ask" }>;
  /** 作者点「仍然改」时真正落下去的那一笔。 */
  apply: () => void;
  settle: (ok: boolean) => void;
};

export function ExistenceHost({ children }: { children: ReactNode }) {
  const session = useSession();
  const [asking, setAsking] = useState<Asking | null>(null);

  // 预检要往返一趟，回来的时候闭包里那份 `planWork` 可能已经旧了；`gate` 本身也
  // 要保持同一个身份，否则每次 render 都会把下面整棵子树的 context 掀一遍。
  const latest = useRef({ session });
  latest.current = { session };
  // 上一问还悬着就又来一问时，得有人去把上一个 Promise 结掉——`setAsking` 一覆盖
  // 它就再也没人 settle，采纳链会永远挂在半空。
  const pending = useRef<((ok: boolean) => void) | null>(null);

  const run = useCallback(async (kind: CardKind, cardId: string, patch: ExistencePatch, write: boolean): Promise<boolean> => {
    const held = latest.current.session;
    // 见抬头：先把压在链上的那一版推出去，否则后端数的是一份少了它的包。
    held.flushCardWrites();
    // 照真的那一份书算（`bookWork`）：看历史修改时 `planWork` 是内存里撤完那一份（fix1），拿它算出来的区间问后端，问的是另一本书。
    const range = resolveExistenceRange(held.bookWork, kind, cardId, patch);
    // `range === null` 是「盘上找不到这张卡」。不拿一对瞎猜的边界去问——
    // `existenceGateVerdict(null)` 会走「这次没能算出来」那一支。
    const load = range === null ? null : await fetchCardExistenceImpact(kind, cardId, range);
    const verdict = existenceGateVerdict(load);
    // 往返回来之后落笔，用的是**这一刻**的 session，不是发问那一刻的那份。只问不写那一种（`useExistenceAsk`）不落笔，写在后端。
    const commit = () => {
      if (write) latest.current.session.setCardExistence(kind, cardId, patch);
    };
    if (verdict.decide === "apply") {
      commit();
      return true;
    }
    return await new Promise<boolean>((settle) => {
      const previous = pending.current;
      if (previous !== null) previous(false);
      const next: Asking = {
        verdict,
        apply: commit,
        settle,
      };
      pending.current = settle;
      setAsking(next);
    });
  }, []);
  const gate = useCallback<ExistenceGate>((kind, cardId, patch) => run(kind, cardId, patch, true), [run]);
  const ask = useCallback<ExistenceGate>((kind, cardId, patch) => run(kind, cardId, patch, false), [run]);

  const answer = (ok: boolean) => {
    if (asking === null) return;
    if (ok) asking.apply();
    pending.current = null;
    setAsking(null);
    asking.settle(ok);
  };

  return (
    <ExistenceContext.Provider value={gate}>
      <ExistenceAskContext.Provider value={ask}>
      {children}
      {asking !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="登场区间确认"
          className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-(color:--c-172c2a)/35 p-6`}
        >
          <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
            <p className="text-[14px] leading-6 text-(color:--c-3f3934)">
              {asking.verdict.message}
            </p>
            {asking.verdict.detail !== null && (
              <p className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
                {asking.verdict.detail}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => answer(false)}
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => answer(true)}
                className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c)"
              >
                仍然改
              </button>
            </div>
          </div>
        </div>
      )}
      </ExistenceAskContext.Provider>
    </ExistenceContext.Provider>
  );
}
