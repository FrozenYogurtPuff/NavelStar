import {
  fetchCardCategoryFieldsImpact,
  fetchStoryLineFieldsImpact,
  type CardCategoryFieldsImpact,
  type Fetched,
  type StoryLineFieldsImpact,
} from "./api/writes";
import { normalizeTemplate } from "./fieldTemplates";
import type { FieldDef } from "./types";

/**
 * 「改分类的设置」「改故事线的设置」提议卡上那一句「采纳后 会清掉 N … 上的值」按现在的书现算（EXP-BATCH4 P2，合同 `contracts/field-drop.json` 的
 * `settingsImpact`）：拿这一条提议的 `payload.fields` 问 `POST …/fields-impact`（只算不写），回的就是采纳那一刻后端判 409 用的同一个函数算的数。
 * ~~读 `base.impact`~~：那是提议那一刻冻住的，作者之后又填了值，卡上照样不提醒，点下去照样清掉。
 *
 * 判定那一层（`changeList.ts`）是纯的，问不了后端：这里记着问回来的数，按「这一份书」（`stamp`，就是会话那一份 `Work` 对象）认——书一变（作者填了值、
 * 存上了），下一次被读到就重问；重问回来之前先交上一份，卡上那一句不闪。问回来通知一声（`subscribe`），读它的那一层重算卡面。问不到（字段表已经不合
 * 规矩回 422、连不上）就当没有那一句：采纳那一下后端照样会拦。
 */
export type SettingsDropKind = "card_category.settings" | "story_line.settings";

export type SettingsDropImpacts = {
  /** 这一条现算的数（原样的回包）；`stamp` 是这一份书。还没问回来是 `undefined`，问不到是 `null`。 */
  read: (kind: SettingsDropKind, id: string, fields: readonly FieldDef[], stamp: unknown) => unknown;
  subscribe: (listener: () => void) => () => void;
  /** 问回来一次加一（`useSyncExternalStore` 拿它判要不要重算）。 */
  version: () => number;
};

type Ask = (id: string, fields: FieldDef[]) => Promise<Fetched<unknown>>;

type Entry = { stamp: unknown; value: unknown; asking: unknown };

const NOT_ASKED = Symbol("not asked");

export function settingsDropImpacts(
  ask: { category: Ask; line: Ask } = { category: fetchCardCategoryFieldsImpact, line: fetchStoryLineFieldsImpact },
): SettingsDropImpacts {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let version = 0;
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const read: SettingsDropImpacts["read"] = (kind, id, fields, stamp) => {
    const key = `${kind}\u0000${id}\u0000${JSON.stringify(fields)}`;
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = { stamp: NOT_ASKED, value: undefined, asking: NOT_ASKED };
      entries.set(key, entry);
    }
    if (entry.stamp !== stamp && entry.asking !== stamp) {
      const held = entry;
      held.asking = stamp;
      const body = normalizeTemplate(fields);
      // 不在读的那一下发：读它的是渲染（`useMemo`），推到下一拍再问。
      queueMicrotask(() => {
        void (kind === "card_category.settings" ? ask.category(id, body) : ask.line(id, body)).then((answer) => {
          // 这一趟在路上时书又变了、已经另问了一趟：这一份作废，等那一趟。
          if (held.asking !== stamp) return;
          held.asking = NOT_ASKED;
          held.stamp = stamp;
          held.value = answer.ok ? answer.value : null;
          notify();
        });
      });
    }
    return entry.value;
  };
  return {
    read,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

/**
 * 替 AI 按的那只手（`decide_proposals`、全自动替身）碰上会清掉作者填的值的那一条，报回去的那一句（合同 `aiHand.why`，`{count}` 带一个前导空格）：
 * 「采纳这一条会清掉作者在 2 张卡上填过的值（「境界」2 张、「阵营」的选项「正派」1 张），要作者自己确认；这一条没有写进作品，留给作者」。
 * 那只手不替作者确认（同挪时间点会颠倒，H1 那一套），code 是 `needs_author`。
 */
export function aiDropWhy(impact: CardCategoryFieldsImpact | StoryLineFieldsImpact): string {
  const said =
    "cards" in impact
      ? {
          count: ` ${impact.cards} 张卡`,
          detail: [
            ...impact.fields.map((one) => `「${one.name}」${one.cards} 张`),
            ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.cards} 张`),
          ],
        }
      : {
          count: ` ${impact.nodes} 个节点`,
          detail: [
            ...impact.fields.map((one) => `「${one.name}」${one.nodes} 个节点`),
            ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.nodes} 个节点`),
          ],
        };
  return `采纳这一条会清掉作者在${said.count}上填过的值（${said.detail.join("、")}），要作者自己确认；这一条没有写进作品，留给作者`;
}

/** 这一份数会不会清掉值（分类数卡、故事线数节点）。 */
export const dropsAny = (impact: CardCategoryFieldsImpact | StoryLineFieldsImpact): boolean =>
  ("cards" in impact ? impact.cards : impact.nodes) > 0;
