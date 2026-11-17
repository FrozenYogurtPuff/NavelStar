import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { FIELD_TYPE_WORDS, mintPreset, templateProblem, type FieldTemplatePreset } from "../fieldTemplates";
import type { FieldDef, FieldOption, FieldType } from "../types";
import { DropLine, gripClass, GripDots, reorderedIds, useRowDrag } from "./rowDrag";

/**
 * 模板字段的编辑（C2，作者 10-10）：设定卡分类的设置、故事线的设置（B 步）**共用这一个组件**（spec「编辑界面：一个组件」）。它不认识
 * 「分类」「故事线」，只管一张有序字段表：字段增删、改名、调先后；单选 / 多选的选项增删、改文字、调先后；套用预设。
 *
 * 先后怎么调：每一行左边一个六点手柄，按住拖、或者聚焦它按 ↑ / ↓（作者 10-07 对分类列表说的「上下按钮改为item左侧有六点拖拽手柄可挪动的」，
 * 单子 fe-deferred-batch 第 5 条照它统一；~~↑ ↓ 两颗按钮~~）。拖法和分类列表是同一份（`rowDrag.tsx`）：字段那一层一组，每个字段的选项
 * 那一层各一组，只在同一组里挪。
 *
 * - **受控**：字段表在外面（`fields`），每一下改动都 `onChange` 交回整份；**该存的时候** `onCommit` 交回整份——增删、调先后、改类型、
 *   套预设当场交；名字 / 选项文字是打字，**焦点离开这个字段那一块**（或者回车）才交一笔。存不存、怎么存（删掉有值的格子先确认、不合
 *   规矩不存）是外面的事。
 * - 打字为什么按「离开这个字段那一块」算，不按「离开这个输入框」：新字段缺省是任意值，作者打完名字去挑类型，焦点从名字框挪到同一块里的
 *   类型框——要是这一下就存，存下去的是一个任意值字段，类型当场锁死（已存的字段不许改类型），作者再也挑不成单选。
 * - `savedIds`：已经存下的字段。类型只摆字样（「单选」），旁边一句「类型不能改，删掉再加一个」——值按字段 id 存，同一个 id 换类型旧值就
 *   不合了（后端回 422），要换只能删了重建（删有值的字段照删字段的规矩先确认）。还没存过的字段类型随便挑。
 * - 不合规矩（`templateProblem`：没名字、重名、空选项、选项重复）就地说那一句；外面照规矩不存（后端也会 422）。
 * - `presets`：给了才有「套用预设」——选一套 = 照 `mintPreset` 铸一份新字段（每个字段、每个选项都是新 id）**整份换掉**；之后和预设
 *   再无关系。设定卡分类不给预设（预设是故事线那三套）。
 * - `readOnly`：画着影子的时候（`liveLocked`）照样摆出来，一处都改不了。
 */
export function FieldTemplateEditor({
  fields,
  onChange,
  onCommit,
  newId,
  savedIds,
  presets,
  readOnly = false,
}: {
  fields: FieldDef[];
  /** 每一下改动（打字也算）：整份新字段表。 */
  onChange: (next: FieldDef[]) => void;
  /** 该存的时候：整份字段表（就是最后一次 `onChange` 交出去的那一份，同一个对象）。 */
  onCommit: (next: FieldDef[]) => void;
  /** 铸新字段 / 新选项的 id（ULID：后端只认 ULID，`ids.ts` 的 `ulid`）。 */
  newId: () => string;
  savedIds: ReadonlySet<string>;
  presets?: readonly FieldTemplatePreset[];
  readOnly?: boolean;
}) {
  /**
   * 手上最新的那一份：一拍里连着几下（打字之后紧跟着失焦、点按钮）时 `fields` 还是上一拍的，接着改要接在刚交出去的那一份上，不能接在
   * 上一拍的 props 上（不然后一下把前一下盖掉）。每次画都从 props 重新对齐。
   */
  const latest = useRef<FieldDef[]>(fields);
  latest.current = fields;
  /** 打过字、还没交过一笔：失焦 / 回车时才交（没打字的失焦不交，免得点一下就发一笔一模一样的）。 */
  const typed = useRef(false);
  /** 刚加出来的那一格（新字段的名字框、新选项的文字框）：画出来之后把焦点放进去。 */
  const focusKey = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const key = focusKey.current;
    if (key === null) return;
    focusKey.current = null;
    rootRef.current?.querySelector<HTMLElement>(`[data-focus-key="${key}"]`)?.focus();
  });

  const edit = (next: FieldDef[], settle: boolean) => {
    if (readOnly) return;
    latest.current = next;
    onChange(next);
    if (settle) {
      typed.current = false;
      onCommit(next);
    } else {
      typed.current = true;
    }
  };
  const settleTyping = () => {
    if (!typed.current || readOnly) return;
    typed.current = false;
    onCommit(latest.current);
  };

  const withField = (id: string, change: (field: FieldDef) => FieldDef): FieldDef[] =>
    latest.current.map((field) => (field.id === id ? change(field) : field));

  const addField = () => {
    const id = newId();
    focusKey.current = `name:${id}`;
    edit([...latest.current, { id, name: "", type: "text", options: [] }], true);
  };
  const rename = (id: string, name: string) => edit(withField(id, (field) => ({ ...field, name })), false);
  const retype = (id: string, type: FieldType) => {
    if (savedIds.has(id)) return;
    // 任意值没有选项；从任意值换成单选 / 多选从空选项起。单选、多选之间换，选项留着。
    edit(withField(id, (field) => ({ ...field, type, options: type === "text" || field.type === "text" ? [] : field.options })), true);
  };
  const removeField = (id: string) => edit(latest.current.filter((field) => field.id !== id), true);
  const moveField = (id: string, step: -1 | 1) => {
    const at = latest.current.findIndex((field) => field.id === id);
    if (at === -1) return;
    const next = swapped(latest.current, at, step);
    // 到头了（第一个按 ↑、最后一个按 ↓）：原样，不交一笔一模一样的。
    if (next.every((field, index) => field === latest.current[index])) return;
    focusKey.current = `field-handle:${id}`;
    edit(next, true);
  };

  const addOption = (fieldId: string) => {
    const id = newId();
    focusKey.current = `option:${id}`;
    edit(withField(fieldId, (field) => ({ ...field, options: [...field.options, { id, label: "" }] })), true);
  };
  const relabel = (fieldId: string, optionId: string, label: string) =>
    edit(
      withField(fieldId, (field) => ({
        ...field,
        options: field.options.map((option) => (option.id === optionId ? { ...option, label } : option)),
      })),
      false,
    );
  const removeOption = (fieldId: string, optionId: string) =>
    edit(withField(fieldId, (field) => ({ ...field, options: field.options.filter((option) => option.id !== optionId) })), true);
  const moveOption = (fieldId: string, optionId: string, step: -1 | 1) => {
    const field = latest.current.find((one) => one.id === fieldId);
    const at = field === undefined ? -1 : field.options.findIndex((option) => option.id === optionId);
    if (field === undefined || at === -1) return;
    const options = swapped(field.options, at, step);
    if (options.every((option, index) => option === field.options[index])) return;
    focusKey.current = `option-handle:${optionId}`;
    edit(withField(fieldId, (one) => ({ ...one, options })), true);
  };

  /*
    按住手柄拖（`rowDrag.tsx`，同分类列表）：字段那一层是 `fields` 一组，每个字段的选项那一层是 `options:<字段 id>` 一组。松手照插入线那道缝
    整份重排，当场交一笔（同增删）；落回原位不交。键盘挪完焦点放回同一个手柄上（`focusKey`），接着按还是它。
  */
  const drag = useRowDrag<string>({
    rowAttr: (group) => (group === FIELDS_GROUP ? "data-field-row" : "data-option-row"),
    locked: () => readOnly,
    onDrop: (group, id, shown, gap) => {
      if (group === FIELDS_GROUP) {
        const ids = latest.current.map((field) => field.id);
        const order = reorderedIds(ids, shown, id, gap);
        if (order.every((one, at) => one === ids[at])) return;
        edit(order.map((one) => latest.current.find((field) => field.id === one) as FieldDef), true);
        return;
      }
      const fieldId = group.slice(OPTIONS_GROUP.length);
      const field = latest.current.find((one) => one.id === fieldId);
      if (field === undefined) return;
      const ids = field.options.map((option) => option.id);
      const order = reorderedIds(ids, shown, id, gap);
      if (order.every((one, at) => one === ids[at])) return;
      const options = order.map((one) => field.options.find((option) => option.id === one) as FieldOption);
      edit(withField(fieldId, (one) => ({ ...one, options })), true);
    },
  });
  const dragging = (group: string): { id: string; lineTop: number | null } | null =>
    drag.view !== null && drag.view.group === group ? drag.view : null;
  /** 手柄上按 ↑ / ↓：同一组里和上 / 下一个对调。 */
  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>, move: (step: -1 | 1) => void) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (readOnly) return;
    move(event.key === "ArrowUp" ? -1 : 1);
  };

  const applyPreset = (name: string) => {
    const preset = presets?.find((one) => one.name === name);
    if (preset === undefined) return;
    edit(mintPreset(preset, newId), true);
  };

  const onTextKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    settleTyping();
  };
  /** 焦点离开这个字段那一块（挪到同一块里的类型框、选项框、按钮上不算）：打过的字交一笔。 */
  const onRowBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    settleTyping();
  };

  const problem = templateProblem(fields);

  return (
    <div ref={rootRef} data-field-template-editor="">
      {presets !== undefined && presets.length > 0 && (
        <div className="mb-2 flex justify-end">
          <select
            aria-label="套用预设"
            value=""
            disabled={readOnly}
            onChange={(event) => applyPreset(event.target.value)}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5a5149) outline-none focus:border-(color:--c-c69745) disabled:opacity-50"
          >
            <option value="" disabled>
              套用预设…
            </option>
            {presets.map((preset) => (
              <option key={preset.name} value={preset.name}>
                {preset.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {fields.length === 0 ? (
        <p className="text-[13px] text-(color:--c-b0a498)">还没有字段。</p>
      ) : (
        <ul
          ref={(element) => {
            drag.sections.current[FIELDS_GROUP] = element;
          }}
          className="relative space-y-2"
        >
          {fields.map((field, index) => {
            const word = fieldWord(field, index);
            const saved = savedIds.has(field.id);
            const lifted = dragging(FIELDS_GROUP)?.id === field.id;
            return (
              <li
                key={field.id}
                role="group"
                aria-label={word}
                data-field-row={field.id}
                data-dragging={lifted ? "" : undefined}
                onBlur={onRowBlur}
                className={`group/field rounded-xl border border-(color:--c-e4ddd5) bg-white py-2 pl-1 pr-3 transition-opacity ${lifted ? "opacity-40" : ""}`}
              >
                <div className="flex items-center gap-2">
                  {/* 六点手柄：平时不实、位置留着（字不跳）；指到这一块、或者这一块里有键盘焦点才实。 */}
                  <button
                    type="button"
                    aria-label={`拖动调整${word}的位置`}
                    aria-disabled={readOnly || undefined}
                    data-field-handle={field.id}
                    data-focus-key={`field-handle:${field.id}`}
                    onPointerDown={(event) => drag.start(FIELDS_GROUP, field.id, event)}
                    onKeyDown={(event) => onGripKey(event, (step) => moveField(field.id, step))}
                    className={`shrink-0 ${gripClass(readOnly, "group/field")}`}
                  >
                    <GripDots />
                  </button>
                  <input
                    aria-label="字段名"
                    data-focus-key={`name:${field.id}`}
                    readOnly={readOnly}
                    value={field.name}
                    placeholder="字段名"
                    onChange={(event) => rename(field.id, event.target.value)}
                    onKeyDown={onTextKey}
                    className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-[14px] font-medium text-(color:--c-3b3631) outline-none placeholder:font-normal placeholder:text-(color:--c-b5aca2) hover:border-(color:--c-efe8df) focus:border-(color:--c-c69745)"
                  />
                  {saved ? (
                    <>
                      <span
                        data-field-type={field.type}
                        className="shrink-0 rounded-full bg-(color:--c-f4efe8) px-2 py-0.5 text-[12px] text-(color:--c-6d6258)"
                      >
                        {FIELD_TYPE_WORDS[field.type]}
                      </span>
                      {/* 平时收着（每个字段都挂一句太吵），指到这一块、焦点在这一块里才露出来。 */}
                      <span className="shrink-0 whitespace-nowrap text-[11px] text-(color:--c-b0a498) opacity-0 transition group-focus-within/field:opacity-100 group-hover/field:opacity-100">
                        类型不能改，删掉再加一个
                      </span>
                    </>
                  ) : (
                    <select
                      aria-label={`${word}的类型`}
                      value={field.type}
                      disabled={readOnly}
                      onChange={(event) => retype(field.id, event.target.value as FieldType)}
                      className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5a5149) outline-none focus:border-(color:--c-c69745) disabled:opacity-50"
                    >
                      {FIELD_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {FIELD_TYPE_WORDS[type]}
                        </option>
                      ))}
                    </select>
                  )}
                  <SmallButton label={`删掉${word}`} disabled={readOnly} danger onClick={() => removeField(field.id)}>
                    ×
                  </SmallButton>
                </div>
                {field.type !== "text" && (
                  <div className="mt-1.5 pl-3">
                    <ul
                      ref={(element) => {
                        drag.sections.current[`${OPTIONS_GROUP}${field.id}`] = element;
                      }}
                      aria-label={`${word}的选项`}
                      className="relative space-y-1"
                    >
                      {field.options.map((option, at) => {
                        const optionLabel = optionWord(option, at);
                        const optionLifted = dragging(`${OPTIONS_GROUP}${field.id}`)?.id === option.id;
                        return (
                          <li
                            key={option.id}
                            data-option-row={option.id}
                            data-dragging={optionLifted ? "" : undefined}
                            className={`group/option flex items-center gap-2 transition-opacity ${optionLifted ? "opacity-40" : ""}`}
                          >
                            <button
                              type="button"
                              aria-label={`拖动调整${optionLabel}的位置`}
                              aria-disabled={readOnly || undefined}
                              data-option-handle={option.id}
                              data-focus-key={`option-handle:${option.id}`}
                              onPointerDown={(event) => drag.start(`${OPTIONS_GROUP}${field.id}`, option.id, event)}
                              onKeyDown={(event) => onGripKey(event, (step) => moveOption(field.id, option.id, step))}
                              className={`shrink-0 ${gripClass(readOnly, "group/option")}`}
                            >
                              <GripDots />
                            </button>
                            {/* 单选画圆点、多选画方块：一眼分得出这一格能选几个。 */}
                            <span
                              aria-hidden="true"
                              className={`h-2 w-2 shrink-0 border border-(color:--c-c2b6a9) ${field.type === "single" ? "rounded-full" : "rounded-[2px]"}`}
                            />
                            <input
                              aria-label="选项文字"
                              data-focus-key={`option:${option.id}`}
                              readOnly={readOnly}
                              value={option.label}
                              placeholder="选项文字"
                              onChange={(event) => relabel(field.id, option.id, event.target.value)}
                              onKeyDown={onTextKey}
                              className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] text-(color:--c-4d4540) outline-none placeholder:text-(color:--c-b5aca2) hover:border-(color:--c-efe8df) focus:border-(color:--c-c69745)"
                            />
                            <SmallButton
                              label={`删掉${optionLabel}`}
                              disabled={readOnly}
                              danger
                              onClick={() => removeOption(field.id, option.id)}
                            >
                              ×
                            </SmallButton>
                          </li>
                        );
                      })}
                      {(() => {
                        const line = dragging(`${OPTIONS_GROUP}${field.id}`);
                        return line !== null && line.lineTop !== null ? <DropLine top={line.lineTop} inset="left-0 right-0" /> : null;
                      })()}
                    </ul>
                    <button
                      type="button"
                      aria-label={`给${word}加选项`}
                      disabled={readOnly}
                      onClick={() => addOption(field.id)}
                      className="mt-1 rounded-md px-1.5 py-0.5 text-[12px] text-(color:--c-927044) transition hover:bg-(color:--c-f7f3ee) disabled:opacity-50"
                    >
                      ＋ 加选项
                    </button>
                  </div>
                )}
              </li>
            );
          })}
          {(() => {
            const line = dragging(FIELDS_GROUP);
            return line !== null && line.lineTop !== null ? <DropLine top={line.lineTop} inset="left-0 right-0" /> : null;
          })()}
        </ul>
      )}
      {problem !== null && (
        <p data-template-problem="" aria-live="polite" className="mt-2 text-[12px] text-(color:--c-a4685c)">
          {problem}
        </p>
      )}
      <button
        type="button"
        disabled={readOnly}
        onClick={addField}
        className="mt-2 rounded-lg px-2 py-1.5 text-[13px] text-(color:--c-927044) transition hover:bg-(color:--c-f7f3ee) disabled:opacity-50"
      >
        ＋ 加字段
      </button>
    </div>
  );
}

const FIELD_TYPES: readonly FieldType[] = ["text", "single", "multi"];

/** 拖动那几组的名字（`useRowDrag` 的 `G`）：字段那一层一组；每个字段的选项那一层一组，名字后面接字段 id。 */
const FIELDS_GROUP = "fields";
const OPTIONS_GROUP = "options:";

/** 读屏和按钮名里怎么叫这个字段：有名字叫「字段「阵营」」，还没名字叫「第 3 个字段」。 */
const fieldWord = (field: FieldDef, index: number): string =>
  field.name.trim() === "" ? `第 ${index + 1} 个字段` : `字段「${field.name.trim()}」`;

const optionWord = (option: FieldOption, index: number): string =>
  option.label.trim() === "" ? `第 ${index + 1} 个选项` : `选项「${option.label.trim()}」`;

/** 第 `index` 个和它上 / 下一个对调；到头了原样。 */
function swapped<T>(list: readonly T[], index: number, step: -1 | 1): T[] {
  const next = [...list];
  const to = index + step;
  if (to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

function SmallButton({
  label,
  disabled,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-6 w-6 place-items-center rounded-md text-[13px] leading-none text-(color:--c-a79b90) transition hover:bg-(color:--c-f4efe8) disabled:opacity-30 disabled:hover:bg-transparent ${danger ? "hover:text-(color:--c-a66060)" : "hover:text-(color:--c-5a5149)"}`}
    >
      {children}
    </button>
  );
}
