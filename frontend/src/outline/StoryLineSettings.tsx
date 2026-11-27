import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StoryLineFieldsImpact } from "../api/writes";
import { FIELD_TEMPLATE_PRESETS, normalizeTemplate, templateProblem } from "../fieldTemplates";
import { ulid } from "../ids";
import { LAYER } from "../layers";
import { useLiveLock, useSession } from "../session";
import { focusables, trapTarget } from "../settings/focusTrap";
import type { FieldDef } from "../types";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import { FieldTemplateEditor } from "../variants/FieldTemplateEditor";

/**
 * 故事线设置（C2 B 步，作者 10-10：「可以给每条线设置一个添加自定义模板的功能（类似设定卡分类那样），在自定义模板中提供作用、方向等
 * 字段」；「故事计划线添加线作用的描述用来参考」）。大纲每条线抬头上那颗「设置」、节点详情里「这条线还没有节点模板」旁边那颗打开它。
 *
 * - **是一个盖满整页的框**（`LAYER.modal`，同设置、改名那一族），不是侧面板：节点模板那一块（`FieldTemplateEditor`）一行摆手柄、名字、
 *   类型、删除（~~三颗按钮~~：↑ ↓ 换成了六点手柄，单子 fe-deferred-batch 第 5 条），右边详情栏那 348 宽摆不下；删有值的格子那一问（`ConfirmDeleteDialog`，`LAYER.confirm`）叠在它上面。外壳和键盘照
 *   `NameDialog`：portal 到 `<body>`、点遮罩 / Esc 关、Tab 圈在框里、关掉焦点还给开框的那颗按钮。**挂在大纲那一块的 React 树外面**
 *   （`OutlineWorkbench` 最底下）：框里按 ⌘Z 是输入框自己的撤回，不冒到大纲的 `onPaneKey` 去撤节点。
 * - **线名**只读（改名不在这一单）。
 * - **作用描述**：打字走合并器（`setStoryLineDescription`，同分类描述），失焦 / 关框时发出去。
 * - **节点模板**：照分类设置那一套（`WorldSettingRail` 的 `CategoryEditor`）接共用编辑组件，多给「套用预设」（`FIELD_TEMPLATE_PRESETS`）。
 *   手上改着的那一份是草稿；增删、挪、改类型、套预设当场存，名字 / 选项文字离开那一块时存，**不合规矩不存**（组件里就地说为什么）。删掉
 *   **已存的**字段 / 选项时先问后端会清掉几个节点上的值（`checkStoryLineFields`，字段 id 全书唯一，挪到别的线上、留着不显示的那一格也算，
 *   前端看不全）：有就弹「N 个节点上有这一格的值，删掉会一起清掉：…」，确认了才带 `dropValues` 存；取消草稿回到存着的那一份（一笔没发）；
 *   没有就直接存。
 * - **画着影子的时候**（`session.liveLocked`，全仓一个判据，同分类设置）整块只读：照样摆出来，一处都改不了。
 */
export function StoryLineSettings({ lineId, onClose }: { lineId: string; onClose: () => void }) {
  const session = useSession();
  /** 锁着时那一句的开头：预览提议，还是查看历史修改（`useLiveLock`）。 */
  const lock = useLiveLock();
  const locked = session.writeLocked;
  const line = session.planWork.lines.find((one) => one.id === lineId);
  const dialogRef = useRef<HTMLDivElement>(null);

  /** 模板的草稿（`null` = 摆存着的那一份）。ref 里同一份：预检回来时要知道作者这会儿手上是不是还是送去预检的那一份。 */
  const [draft, setDraftState] = useState<FieldDef[] | null>(null);
  const draftRef = useRef<FieldDef[] | null>(null);
  const setDraft = (next: FieldDef[] | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  /** 模板那一块底下的一句：预检没问到（带「再试一次」）、会话这一侧挡下来的理由。 */
  const [note, setNote] = useState<{ text: string; retry: boolean } | null>(null);
  /** 正问着作者「删掉会一起清掉」的那一份。 */
  const [dropping, setDropping] = useState<{ fields: FieldDef[]; impact: StoryLineFieldsImpact } | null>(null);
  /** 每交一笔模板加一：预检回来时已经不是最新那一笔（后来又交了一笔、框关了），回来的数作废。 */
  const turn = useRef(0);

  // 线不在了（别处删了、整本换了）：框收起来。
  const gone = line === undefined;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  // 框关了之后回来的预检作废。
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  /**
   * 关框：先让焦点离开框里那一格——打着的字名（字段名、选项文字）在「离开那一块」时才交，Esc / 点遮罩直接卸掉框的话那一下就丢了；作用
   * 描述压在合并器里的那一笔也趁这一下发出去。
   */
  const close = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && dialogRef.current?.contains(active)) active.blur();
    session.flushOutlineWrites();
    onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // 打开时焦点搬进框里（落在框本身：作者可能是来写描述、也可能是来改模板），关掉时还给开框的那颗按钮。
  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Esc 与 Tab 挂在 `document` 上（同 `NameDialog`）。确认框开着时让给它：两个框都接 Esc 会一下关两层，都圈 Tab 会把焦点抢回底下这一层。
  const asking = dropping !== null;
  useEffect(() => {
    if (asking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [asking]);

  if (line === undefined) return null;
  const shown = draft ?? line.fields;

  const save = (next: FieldDef[], dropValues: boolean) => {
    const refused = session.setStoryLineFields(lineId, next, dropValues ? { dropValues: true } : undefined);
    if (refused !== undefined) {
      setNote({ text: refused.why, retry: false });
      return;
    }
    setNote(null);
    // 存下去的就是手上这一份：草稿收起来，摆存着的。等预检那一会儿作者又改了（手上已经不是这一份），草稿留着。
    if (draftRef.current === next) setDraft(null);
  };

  const commit = (next: FieldDef[]) => {
    if (session.writeLocked) return;
    // 不合规矩：草稿留着、组件里就地说那一句，不发（后端也会 422）。
    if (templateProblem(next) !== null) return;
    const saved = line.fields;
    turn.current += 1;
    if (sameFields(normalizeTemplate(next), saved)) {
      if (draftRef.current === next) setDraft(null);
      return;
    }
    if (!dropsSavedFields(saved, next)) {
      save(next, false);
      return;
    }
    const mine = turn.current;
    setNote(null);
    void session.checkStoryLineFields(lineId, next).then((answer) => {
      if (mine !== turn.current) return;
      if (!answer.ok) {
        setNote({ text: "没问到有几个节点填了要删的这几格，先没存。", retry: true });
        return;
      }
      if (answer.value.nodes === 0) save(next, false);
      else setDropping({ fields: next, impact: answer.value });
    });
  };

  const sectionTitle = "mb-2 text-[14px] font-medium text-(color:--c-4f4842)";

  return createPortal(
    <div
      data-story-line-settings={lineId}
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={close}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="故事线设置"
        tabIndex={-1}
        className="flex max-h-full w-[580px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="min-h-0 overflow-y-auto px-6 pt-6 pb-4">
          <div className="text-[12px] font-medium text-(color:--c-a0958a)">故事线设置</div>
          <div className="mt-1.5 flex items-center gap-2">
            <span aria-hidden="true" className="h-6 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: line.color }} />
            <h2 data-story-line-name="" className="min-w-0 truncate font-serif text-[24px] font-semibold leading-tight text-(color:--c-2d3733)">
              {line.title}
            </h2>
          </div>
          {locked && (
            // ~~「live mode 正在看提议，这里先只能看；退出 live mode 再改。」~~（作者 10-29 文案自查，CONTROL 定）：开头分预览提议 / 查看历史修改。
            <p className="mt-2 text-[12.5px] text-(color:--c-a0958a)">{lock.lead}，这里先只能看。退出审阅再改。</p>
          )}

          <div className="mt-6">
            <div className={sectionTitle}>作用描述</div>
            <textarea
              aria-label="作用描述"
              readOnly={locked}
              value={line.description}
              placeholder="这条线管什么，比如「期待账：记每个期待的埋和兑现」。"
              onChange={(event) => {
                if (locked) return;
                session.setStoryLineDescription(lineId, event.target.value);
              }}
              onBlur={() => session.flushOutlineWrites()}
              className="h-24 w-full resize-y rounded-xl border border-(color:--c-e4ddd5) bg-white px-4 py-3 text-[14px] leading-7 text-(color:--c-3b3631) outline-none placeholder:text-(color:--c-b5aca2) focus:border-(color:--c-c69745)"
            />
          </div>

          <div className="mt-6" data-story-line-fields="">
            <div className={sectionTitle}>节点模板</div>
            <FieldTemplateEditor
              fields={shown}
              onChange={(next) => {
                if (locked) return;
                setDraft(next);
              }}
              onCommit={commit}
              newId={ulid}
              savedIds={new Set(line.fields.map((field) => field.id))}
              presets={FIELD_TEMPLATE_PRESETS}
              readOnly={locked}
            />
            {note !== null && (
              <p role="alert" className="mt-1 flex items-center gap-2 text-[13px] text-(color:--c-a4685c)">
                {note.text}
                {note.retry && (
                  <button
                    type="button"
                    onClick={() => {
                      if (draftRef.current !== null) commit(draftRef.current);
                    }}
                    className="font-medium text-(color:--c-9a5a00) hover:underline"
                  >
                    再试一次
                  </button>
                )}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 justify-end border-t border-(color:--c-efe8df) px-6 py-4">
          <button
            type="button"
            onClick={close}
            className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c)"
          >
            完成
          </button>
        </div>
        {/* 挂在白卡里面：确认框 portal 到 `<body>`，React 的事件照组件树往上冒，卡上那一道 `stopPropagation` 挡住它冒到遮罩、关掉这一层。 */}
        {dropping !== null && (
          <ConfirmDeleteDialog
            title="删掉有值的字段"
            confirmLabel="删掉"
            message={nodeDropMessage(dropping.impact)}
            onCancel={() => {
              // 不删了：草稿回到存着的那一份，节点上的值一格没动（这一笔根本没发）。
              setDropping(null);
              setDraft(null);
            }}
            onConfirm={() => {
              const held = dropping;
              setDropping(null);
              if (session.writeLocked) return;
              save(held.fields, true);
            }}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * 删掉有值的字段 / 选项那一问（spec：「N 个节点上有这一格的值，删掉会一起清掉」，同分类那一句 `fieldDropMessage`，「张卡」换成「个节点」）。
 * N 是后端算的个数（一个节点几格都要清只算一个），后面列是哪几格、哪几个选项，各几个。
 */
export function nodeDropMessage(impact: StoryLineFieldsImpact): string {
  const parts = [
    ...impact.fields.map((one) => `「${one.name}」${one.nodes} 个节点`),
    ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.nodes} 个节点`),
  ];
  return `${impact.nodes} 个节点上有这一格的值，删掉会一起清掉${parts.length > 0 ? `：${parts.join("、")}` : ""}。`;
}

/*
  下面两个和分类设置那边（`WorldSettingRail` 的 `sameFields` / `dropsSavedFields`）是同一条规矩；那两个没导出、那个文件这一单不归这里改，
  先各留一份。挪进 `fieldTemplates.ts` 共用是下一步。
*/

function sameFields(a: readonly FieldDef[], b: readonly FieldDef[]): boolean {
  return (
    a.length === b.length &&
    a.every((field, at) => {
      const other = b[at];
      return (
        field.id === other.id &&
        field.name === other.name &&
        field.type === other.type &&
        field.options.length === other.options.length &&
        field.options.every((option, index) => option.id === other.options[index].id && option.label === other.options[index].label)
      );
    })
  );
}

/** 换成 `next` 会不会删掉**已存的**字段或选项（只有这一种要先问后端会清掉几个节点上的值；新加没存过的删了就删了，节点上不可能有它的值）。 */
function dropsSavedFields(saved: readonly FieldDef[], next: readonly FieldDef[]): boolean {
  return saved.some((field) => {
    const kept = next.find((one) => one.id === field.id);
    return kept === undefined || field.options.some((option) => !kept.options.some((one) => one.id === option.id));
  });
}
