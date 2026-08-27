import { useRef } from "react";
import type { WriteFailure, WriteResult } from "./writes";

/**
 * 全应用**唯一**一条写入链。
 *
 * 规格：`wire-the-writes` 的 `research/write-path-contract.md`（提交 ce867db）。
 * 本文件只实现那份规格里有的东西——第 7 节原话「只建规格里有的东西，别顺手加
 * 功能」。缺了什么先 `ask`，不在这里私自扩。
 *
 * 一条链、一份已确认状态、四个入口。**不是每片一条**（规格第 1 节）：
 *
 *  - 删时间点的回滚跨三片，per-slice 的已确认状态兜不住；
 *  - 正文必须先于变长的节拍范围落库，一条链让这个顺序天然成立；
 *  - 顶栏那颗保存点只能有一个真相来源。
 *
 * 这里不认识任何领域类型。槽知道自己那一片长什么样，变更函数知道改了什么，
 * 链只知道「排队、epoch、防抖、回滚、状态、把失败翻成一句话」。
 */

/** 顶栏那颗点的三档（外加静止）。规格第 5.3 节的状态机。 */
export type WriteStatus = "idle" | "saving" | "saved" | "error";

export type WriteAction = "create" | "update" | "delete" | "reorder" | "move";

/** 失败横条那句话的原料。措辞在本文件一处组装，见 `failureSentence`。 */
export type WriteDescription = {
  /** 作者眼里的那一片：「正文」「节拍」「计划树」「时间轴」「资料」「设定卡」 */
  scope: string;
  /** 这个对象自己的名字，有就给：「第三章」「潜入」「新资料」 */
  subject?: string;
  action: WriteAction;
};

/**
 * 失败之后本地状态怎么办。**默认回滚，`"keep"` 是封装的一个参数，不是绕过封装
 * 的分支**（规格第 5 节）。
 *
 * 判据只有一句：**只有「本地状态本身就是作者亲手打进去的那份劳动」的写入才用
 * `"keep"`**。结构性变更——建、删、移、改属性、重排——一律 `"rollback"`：半个
 * 节点、半棵被删的子树、改了一半的顺序，都比没改更糟。
 *
 * 按这条判据全项目只有 `setDraftText` 与 `setBeatRanges` 两处允许 `"keep"`。
 * **卡片一处都没有**：每一个卡片写入都是结构性的。
 */
export type FailureMode = "rollback" | "keep";

export type WriteQueueHandlers = {
  /** 每次写入成功后服务端回的 revision。 */
  onRevision: (revision: number) => void;
  /** 顶栏那颗点。 */
  onStatus: (status: WriteStatus) => void;
  /** 失败横条的整句话，已经组装好，直接显示。null 表示把横条收起来。 */
  onFailure: (message: string | null) => void;
};

/** 一片的登记：它当下长什么样、怎么放回去、载入时是什么。 */
export type SlotSpec<T> = {
  /**
   * 这一片当下的本地状态。**读 ref，不读 state**——同一 tick 里可能已经改过
   * 好几次。
   *
   * 规格第 2.2 节要求 `register` 收这个字段。本文件的机制目前没有调用它：
   * 已确认值从 `initial` 起步、由 `confirm` 推进，回滚用的是已确认值而不是
   * 当下值。**保留字段而不是删掉**，因为改签名会让 `wire-the-writes` 收编
   * 资料时对不上，而那正是这份规格要避免的分叉。已上报。
   */
  read: () => T;
  /** 回滚：把本地状态放回给定的已确认值。**这是这一片唯一写回滚代码的地方。** */
  restore: (confirmed: T) => void;
  /** 载入时包里的样子。 */
  initial: T;
};

export type SlotWriteJob<T> = {
  send: () => Promise<WriteResult>;
  /** 只有服务端点头后才跑。**纯函数，不许在里面 setState。** */
  confirm: (held: T) => T;
  describe: WriteDescription;
  /** `write` 不接受 `"keep"`，见 `slotWrite` 里的抛错。 */
  failureMode?: FailureMode;
};

export type SlotPatchJob<T, M> = {
  /** 同 key 的编辑互相合并。 */
  key: string;
  merge: (previous: M | undefined) => M;
  send: (merged: M) => Promise<WriteResult>;
  confirm: (held: T, merged: M) => T;
  describe: WriteDescription;
  failureMode?: FailureMode;
};

export type Slot<T> = {
  /** 立刻发一次：新建 / 删除 / 改属性这类。 */
  write: (job: SlotWriteJob<T>) => void;
  /** 打字类：按 key 合并 + 防抖，静止后一起发。 */
  patch: <M>(job: SlotPatchJob<T, M>) => void;
  /** 多片写入时，在 `confirm` 里自己推进这一槽的已确认值。 */
  commit: (next: T) => void;
};

export type QueueWriteJob = {
  send: () => Promise<WriteResult>;
  /** 多槽形式：无参，自己在里面 `slot.commit(...)`。 */
  confirm: () => void;
  describe: WriteDescription;
};

export type WriteQueue = {
  register: <T>(spec: SlotSpec<T>) => Slot<T>;
  /** 一次写入动到多片时用这个。失败时**所有槽一起回滚**。 */
  write: (job: QueueWriteJob) => void;
  /** 把等在防抖里的全部立刻发出去。 */
  flush: () => void;
  /**
   * 把 keep 状态下待发的那些立刻发出去（横条上〔重试保存〕调它）。
   *
   * 与 `flush()` 实现是同一条路径，**但导出两个名字**：调用点想说的是两件事
   * （规格第 5.2 节第 3 条）。失焦时说的是「我写完了」，重试时说的是「刚才
   * 那次没成，再来一次」。
   */
  retry: () => void;
};

/**
 * 打字停多久才发。取的是资料那一片既有的节奏（`session.tsx` 的
 * `MATERIAL_WRITE_DELAY`），不是新定的一个数——规格没点名这个值，沿用现成的
 * 比另起一个少一份说法。
 */
export const WRITE_DELAY = 300;

// ---------------------------------------------------------------------------
// 失败措辞：只在这里组装一次
// ---------------------------------------------------------------------------

/**
 * 一句话必须回答三件事：**哪一样东西 · 它现在什么状态 · 为什么**（规格 4.2）。
 *
 * **任何一片都不许自己拼失败句子。** 理由与
 * `.trellis/spec/frontend/quality-guidelines.md:51` 讲上下文清单措辞时是同一条：
 * 第二份拷贝在写下的那天看着是对的，之后就会和第一份分叉，而分叉是看不见的。
 */
function subjectOf({ scope, subject }: WriteDescription): string {
  return subject === undefined || subject === "" ? scope : `${scope}「${subject}」`;
}

/** 它现在什么状态——回滚说「已经还原」，keep 说「你写的字还在」。 */
function stateClauseOf(
  describe: WriteDescription,
  mode: FailureMode,
): string {
  if (mode === "keep") {
    // keep 的整句重点不是「失败了」，是「屏幕上这份还在」。
    return `${subjectOf(describe)}还没存进包里——你写的字还在，没有丢。`;
  }
  const what = subjectOf(describe);
  switch (describe.action) {
    case "create":
      return `${what}没能建进包里，刚才的改动已经还原。`;
    case "delete":
      return `${what}没能从包里删掉，刚才的改动已经还原。`;
    case "reorder":
    case "move":
      return `${what}的新位置没能存进包里，刚才的改动已经还原。`;
    case "update":
      return `${what}的改动没能存进包里，刚才的改动已经还原。`;
  }
}

/**
 * 为什么——按失败类型翻成人话。
 *
 * **不要把服务端的英文 detail 直接甩出去当主句**（规格 4.2）。detail 只在它
 * 确实是给人看的那两档里出现。
 *
 * `write_busy` 这一行**目前到不了**：`writes.ts` 的 `request()` 把 502-504
 * 一律判成 `unreachable`（那条规则是为 dev proxy 写的），而后端的 write_busy
 * 正是 503（`backend/app.py:258`）。这是规格与传输层的一处打架，已上报；这里
 * 照规格把行留着，不去私自改传输层的判定——改它会连带影响资料那一片。
 */
function reasonOf(failure: WriteFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "连不上本机服务（后端没起来？）";
    case "not_found":
      return "包里已经没有这个对象了，可能在别处被删过。建议重新载入。";
    case "invalid_request":
    case "invalid_package":
      return `服务拒绝了这次写入：${failure.detail}`;
    case "duplicate_id":
      return "这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。";
    case "write_busy":
      return "包正被别的写入占着，稍后再试。";
    default: {
      const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
      return status === undefined
        ? `服务返回了错误：${failure.detail}`
        : `服务返回了 ${status}：${failure.detail}`;
    }
  }
}

export function failureSentence(
  describe: WriteDescription,
  failure: WriteFailure,
  mode: FailureMode,
): string {
  return `${stateClauseOf(describe, mode)}原因：${reasonOf(failure)}`;
}

// ---------------------------------------------------------------------------
// 链
// ---------------------------------------------------------------------------

type SlotState<T> = {
  spec: SlotSpec<T>;
  confirmed: T;
  /**
   * 这一槽正持有一次 keep 失败。
   *
   * **持有 keep 失败的槽，不参与别人触发的回滚**（规格 5.2 第 2 条）。否则一次
   * 无关的计划树写入失败，会顺手把作者刚敲的正文一起抹掉。这条不是可选优化，
   * 是「正文不回滚」这个决定能成立的前提。
   */
  keepFailed: boolean;
};

/** 合并器里的一项：同 key 的编辑合到一起，等静止或 flush。 */
type Pending = {
  slot: SlotState<unknown>;
  merged: unknown;
  send: (merged: unknown) => Promise<WriteResult>;
  confirm: (held: unknown, merged: unknown) => unknown;
  describe: WriteDescription;
  mode: FailureMode;
};

export function useWriteQueue(handlers: WriteQueueHandlers): WriteQueue {
  // 处理器每次渲染都是新的闭包；链是跨渲染活着的，所以读 ref 而不是捕获。
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const queueRef = useRef<WriteQueue | null>(null);
  if (queueRef.current !== null) return queueRef.current;

  const slots: SlotState<unknown>[] = [];

  /**
   * 写请求一个一个发，**提交顺序即发送顺序**。两笔改同一个对象的写不会被
   * 「谁先回来谁说了算」决定。
   */
  let chain: Promise<void> = Promise.resolve();
  /**
   * 回滚时 +1。排在失败那次后面的写入全部丢弃不发：它们是对着一份刚被扔掉的
   * 状态算出来的。
   */
  let epoch = 0;
  /** 还没落地的提交数，用来判断链什么时候真的空了。 */
  let outstanding = 0;
  const pending = new Map<string, Pending>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const status = (next: WriteStatus) => handlersRef.current.onStatus(next);

  const stopTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  /**
   * 回滚：epoch +1，把还没发的丢掉，把每一槽的本地状态放回已确认值。
   *
   * 持有 keep 失败的槽整个跳过——本地状态不动，合并器里属于它的那些也留着等
   * 重发。
   */
  const rollBack = () => {
    epoch += 1;
    for (const [key, item] of [...pending.entries()]) {
      if (!item.slot.keepFailed) pending.delete(key);
    }
    if (pending.size === 0) stopTimer();
    for (const slot of slots) {
      if (slot.keepFailed) continue;
      slot.spec.restore(slot.confirmed);
    }
  };

  /**
   * 链当下是不是挂着一次没收场的失败。
   *
   * 有它才敢在链空的时候说「已保存」：没有的话，一次失败之后紧跟着的那句
   * `saved` 会把 `error` 盖掉，而 `error` 恰恰是要一直挂着的那一档——它表达的
   * 是「屏幕上的东西和磁盘上的不一样」。
   */
  let failed = false;

  const handleFailure = (
    failure: WriteFailure,
    describe: WriteDescription,
    mode: FailureMode,
    slot: SlotState<unknown> | null,
    keepPending?: () => void,
  ) => {
    if (mode === "keep" && slot !== null) {
      // 本地状态不动、epoch 不变、合并器里那一项放回去等下次 flush 自动重发。
      slot.keepFailed = true;
      keepPending?.();
    } else {
      rollBack();
    }
    failed = true;
    handlersRef.current.onFailure(failureSentence(describe, failure, mode));
    status("error");
  };

  const handleSuccess = (
    revision: number,
    slot: SlotState<unknown> | null,
    confirm: () => void,
  ) => {
    confirm();
    if (slot !== null) slot.keepFailed = false;
    handlersRef.current.onRevision(revision);
    // 别人还挂着 keep 失败时不要收横条：那句话说的是另一片的事，还没解决。
    if (!slots.some((item) => item.keepFailed)) {
      failed = false;
      handlersRef.current.onFailure(null);
    }
  };

  /**
   * 一次提交。`send` **只有链排到它、且 epoch 仍匹配时**才执行；`confirm`
   * **只有服务端点头后**才执行。
   *
   * epoch 前后各查一次不是冗余：排队时 epoch 还是好的，等到轮到它时前面可能
   * 已经失败过；发出去之后、回来之前也可能有别的写入失败。
   */
  const submit = (
    describe: WriteDescription,
    mode: FailureMode,
    slot: SlotState<unknown> | null,
    run: () => Promise<WriteResult>,
    confirm: () => void,
    keepPending?: () => void,
  ) => {
    const at = epoch;
    outstanding += 1;
    status("saving");
    chain = chain.then(async () => {
      try {
        if (at !== epoch) return;
        const result = await run();
        if (at !== epoch) return;
        // **只有这一处**决定 confirm 跑不跑。守卫写成两份的话，删掉其中一份
        // 测试照样绿——那种测试看起来在守、实际什么都没守住。
        if (!result.ok) {
          handleFailure(result.failure, describe, mode, slot, keepPending);
          return;
        }
        handleSuccess(result.revision, slot, confirm);
      } finally {
        outstanding -= 1;
        // 链真的空了、而且没有挂着的失败，才敢说「已保存」——中间那些成功只是
        // 路过，而 `error` 不能被一句迟到的 `saved` 盖掉。
        if (outstanding === 0 && !failed) status("saved");
      }
    });
  };

  const flushPending = () => {
    stopTimer();
    const queued = [...pending.entries()];
    pending.clear();
    for (const [key, item] of queued) {
      const merged = item.merged;
      submit(
        item.describe,
        item.mode,
        item.slot,
        () => item.send(merged),
        () => {
          item.slot.confirmed = item.confirm(item.slot.confirmed, merged);
        },
        () => {
          // keep 失败：这一项回到合并器里等重发。**作者在这期间又敲过就不覆盖**
          // ——那是更新的一版，重发旧的会把刚打的字倒退回去。
          if (!pending.has(key)) pending.set(key, item);
        },
      );
    }
  };

  const register = <T,>(spec: SlotSpec<T>): Slot<T> => {
    const state: SlotState<T> = {
      spec,
      confirmed: spec.initial,
      keepFailed: false,
    };
    slots.push(state as SlotState<unknown>);

    const slotWrite = (job: SlotWriteJob<T>) => {
      const mode = job.failureMode ?? "rollback";
      if (mode === "keep") {
        // 规格 5.2 第 1 条：keep 的含义是「这一项留在合并器里等下次重发」，
        // 而只有 patch 有合并器。一个立刻发出、失败了的 write 手上没有任何可
        // 重发的东西——静默接受等于让调用点以为自己做了一件没做的事。
        throw new Error(
          'write() 不接受 failureMode "keep"：没有合并器就没有可重发的东西，请改用 patch()。',
        );
      }
      submit(
        job.describe,
        mode,
        state as SlotState<unknown>,
        job.send,
        () => {
          state.confirmed = job.confirm(state.confirmed);
        },
      );
    };

    const slotPatch = <M,>(job: SlotPatchJob<T, M>) => {
      const key = `${slots.indexOf(state as SlotState<unknown>)} ${job.key}`;
      const previous = pending.get(key)?.merged as M | undefined;
      pending.set(key, {
        slot: state as SlotState<unknown>,
        merged: job.merge(previous),
        send: (merged) => job.send(merged as M),
        confirm: (held, merged) => job.confirm(held as T, merged as M),
        describe: job.describe,
        mode: job.failureMode ?? "rollback",
      });
      stopTimer();
      timer = setTimeout(flushPending, WRITE_DELAY);
    };

    return {
      write: slotWrite,
      patch: slotPatch,
      commit: (next: T) => {
        state.confirmed = next;
      },
    };
  };

  const queue: WriteQueue = {
    register,
    write: (job) => {
      // 多片：失败时所有槽一起回滚，所以不绑在某一槽上。
      submit(job.describe, "rollback", null, job.send, () => job.confirm());
    },
    flush: flushPending,
    retry: flushPending,
  };
  queueRef.current = queue;
  return queue;
}
