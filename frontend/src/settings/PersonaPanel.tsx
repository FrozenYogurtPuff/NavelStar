import { useEffect, useState } from "react";
import {
  createPersona,
  deletePersona,
  fetchPersonas,
  setActivePersona,
  setPersonaEnabled,
  setPersonaShowOriginal,
  setPersonaModel,
  updatePersona,
  type Persona,
  type PersonaSettings,
} from "../api/personas";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import type { Fetched, WriteFailure } from "../api/writes";
import { reasonOf } from "../history/versions";
import { modelEndpoint } from "./panel";
import { useModelSettings } from "./store";
import {
  PERSONA_MODEL_LABEL,
  PERSONA_NO_MODELS,
  PERSONA_MODEL_NONE,
  PERSONA_MODEL_PURPOSE,
  PERSONA_MODEL_TITLE,
  personaModelFailed,
  DESCRIPTION_HINT,
  DESCRIPTION_PLACEHOLDER,
  EMPTY_FORM,
  FIELD_LABELS,
  PERSONA_CANCEL,
  PERSONA_DELETE,
  PERSONA_EDIT,
  PERSONA_EMPTY,
  PERSONA_ENABLE_LABEL,
  PERSONA_EXPLANATION,
  PERSONA_SHOW_ORIGINAL_HINT,
  PERSONA_SHOW_ORIGINAL_LABEL,
  PERSONA_FORM_EDIT_TITLE,
  PERSONA_FORM_NEW_TITLE,
  PERSONA_IN_USE,
  PERSONA_LIST_LABEL,
  PERSONA_NEW,
  PERSONA_NONE_SELECTED,
  PERSONA_OFF_NOTE,
  PERSONA_SAVE,
  PERSONA_SAVED,
  PERSONA_USE,
  counterOf,
  draftOf,
  formOf,
  formProblems,
  noneSelected,
  personaDeleteMessage,
  personaDeleteTitle,
  personaLoadFailed,
  personaSummary,
  personaWriteFailed,
  type PersonaField,
  type PersonaForm,
} from "./persona";

/**
 * 设置里「智能体人设」那一类（单子 `orders/order-fe-persona.md`，作者 11-12；~~AI 人设~~ 11-12 改名，order-persona-2）：从上到下开关、人设列表、新建 / 编辑表单。
 *
 * - 人设跟着人走（用户设置），主页和书里都画。
 * - **后端回的那一份说了算**：每改一样（开关、使用、新建、编辑、删除）照回包那一整份画（`api/personas.ts` 文件头）。
 * - 关着时列表照常能编辑，只说一句「关闭时 AI 按默认方式回复」；开着没选人设，顶上说「未选择人设，AI 按默认方式回复」。
 * - 表单（作者 11-12「不要写死字段」）：名称 + 人设描述（一个大的多行框）；字数计数、上限同后端，超了那一格下面说、保存灰掉；
 *   后端 422 的那一句照常摆在表单里，输入的字一个不清。
 */

/** 失败那一句：后端给了中文（422 重名、超长……）就是它，英文 / 空的照 `reasonOf`（同单 copy-pass 的规矩）。 */
const reasonFor = (failure: WriteFailure): string => (/[^\x00-\x7f]/.test(failure.detail) ? failure.detail : reasonOf(failure));

type Load = { state: "loading" } | { state: "ready"; settings: PersonaSettings } | { state: "failed"; detail: string };

/** 表单开着时是新建还是编辑哪一个。 */
type Editing = { mode: "new" } | { mode: "edit"; persona: Persona };

const FIELDS: readonly PersonaField[] = ["name", "description"];

export function PersonaPanel() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  /** 列表上方那一句：「已保存。」（灰字）或者「保存失败：…」（醒目的颜色）。 */
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<Persona | null>(null);
  /** 开关点下去、回包还没到的那一下：先画成点过的样子（不然勾一下又弹回去、回包到了才勾上）；回包到了照回包画，失败弹回原样。 */
  const [enabling, setEnabling] = useState<boolean | null>(null);
  /** 「未改写完成前显示原文」点下去、回包还没到的那一下（同 `enabling`）。 */
  const [showingOriginal, setShowingOriginal] = useState<boolean | null>(null);

  const reload = async () => {
    const answered = await fetchPersonas();
    setLoad(answered.ok ? { state: "ready", settings: answered.value } : { state: "failed", detail: reasonFor(answered.failure) });
  };

  useEffect(() => {
    void reload();
  }, []);

  /** 改一样：成了照回包那一整份画；失败说那一句（屏幕上留着改之前的样子）。 */
  const write = async (send: () => Promise<Fetched<PersonaSettings>>): Promise<Fetched<PersonaSettings>> => {
    setBusy(true);
    setNotice(null);
    const result = await send();
    if (result.ok) setLoad({ state: "ready", settings: result.value });
    else setNotice({ text: personaWriteFailed(reasonFor(result.failure)), failed: true });
    setBusy(false);
    return result;
  };

  if (load.state === "loading") return <p className="text-[13px] text-(color:--c-978c82)">正在读取…</p>;
  if (load.state === "failed") {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
          {personaLoadFailed(load.detail)}
        </p>
        <button
          type="button"
          onClick={() => void reload()}
          className="self-start rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec)"
        >
          重试
        </button>
      </div>
    );
  }

  const settings = load.settings;
  return (
    <div data-persona-panel="" className="flex flex-col gap-4">
      {noneSelected(settings) && (
        <p data-persona-none="" role="status" className="rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          {PERSONA_NONE_SELECTED}
        </p>
      )}

      <div>
        <label className="flex items-center gap-2 text-[13px] font-medium text-(color:--c-3f3934)">
          <input
            type="checkbox"
            data-persona-enabled=""
            checked={enabling ?? settings.enabled}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.checked;
              setEnabling(next);
              void write(() => setPersonaEnabled(next)).then(() => setEnabling(null));
            }}
          />
          {PERSONA_ENABLE_LABEL}
        </label>
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-978c82)">{PERSONA_EXPLANATION}</p>
        {/* 「未改写完成前显示原文」（作者 11-12，缺省勾上）：开关关着也能改（同列表照常能编辑），下一轮起照它。 */}
        <label className="mt-3 flex items-center gap-2 text-[13px] text-(color:--c-3f3934)">
          <input
            type="checkbox"
            data-persona-show-original=""
            checked={showingOriginal ?? settings.showOriginalWhileRewriting}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.checked;
              setShowingOriginal(next);
              void write(() => setPersonaShowOriginal(next)).then(() => setShowingOriginal(null));
            }}
          />
          {PERSONA_SHOW_ORIGINAL_LABEL}
        </label>
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-978c82)">{PERSONA_SHOW_ORIGINAL_HINT}</p>
      </div>

      {notice !== null && (
        <p role="status" data-persona-notice={notice.failed ? "failed" : "saved"} className={`text-[13px] leading-5 ${notice.failed ? "text-(color:--c-9a5a00)" : "text-(color:--c-8d8277)"}`}>
          {notice.text}
        </p>
      )}

      {editing !== null ? (
        <PersonaEditor
          key={editing.mode === "edit" ? editing.persona.id : "new"}
          editing={editing}
          others={settings.personas.filter((one) => editing.mode !== "edit" || one.id !== editing.persona.id).map((one) => one.name)}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async (draft) => {
            setBusy(true);
            const result = editing.mode === "edit" ? await updatePersona(editing.persona.id, draft) : await createPersona(draft);
            if (result.ok) {
              setLoad({ state: "ready", settings: result.value });
              setEditing(null);
              setNotice({ text: PERSONA_SAVED, failed: false });
            }
            setBusy(false);
            return result;
          }}
        />
      ) : (
        <section aria-label={PERSONA_LIST_LABEL} className="flex flex-col gap-2 border-t border-(color:--c-e1d8ce) pt-4">
          {!settings.enabled && <p data-persona-off="" className="text-[12px] leading-5 text-(color:--c-978c82)">{PERSONA_OFF_NOTE}</p>}
          {settings.personas.length === 0 ? (
            <p data-persona-empty="" className="text-[13px] text-(color:--c-8d8277)">
              {PERSONA_EMPTY}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {settings.personas.map((persona) => {
                const active = persona.id === settings.activeId;
                return (
                  <li
                    key={persona.id}
                    data-persona-row={persona.id}
                    aria-current={active ? "true" : undefined}
                    className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${active ? "border-(color:--c-c59a62) bg-(color:--c-fffaf0)" : "border-(color:--c-e1d8ce) bg-white"}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-(color:--c-3f3934)">{persona.name}</div>
                      <div className="truncate text-[12px] text-(color:--c-8d8277)">{personaSummary(persona)}</div>
                    </div>
                    {active ? (
                      <span className="shrink-0 rounded-md bg-(color:--c-f6e7c8) px-2 py-1 text-[12px] text-(color:--c-8b5716)">{PERSONA_IN_USE}</span>
                    ) : (
                      <button
                        type="button"
                        data-persona-use={persona.id}
                        disabled={busy}
                        onClick={() => void write(() => setActivePersona(persona.id))}
                        className="shrink-0 rounded-md border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec) disabled:opacity-60"
                      >
                        {PERSONA_USE}
                      </button>
                    )}
                    <button
                      type="button"
                      data-persona-edit={persona.id}
                      disabled={busy}
                      onClick={() => {
                        setNotice(null);
                        setEditing({ mode: "edit", persona });
                      }}
                      className="shrink-0 rounded-md px-2 py-1 text-[12px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec) disabled:opacity-60"
                    >
                      {PERSONA_EDIT}
                    </button>
                    <button
                      type="button"
                      data-persona-delete={persona.id}
                      disabled={busy}
                      onClick={() => setDeleting(persona)}
                      className="shrink-0 rounded-md px-2 py-1 text-[12px] text-(color:--c-a0524a) hover:bg-(color:--c-f6e3df) disabled:opacity-60"
                    >
                      {PERSONA_DELETE}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <button
            type="button"
            data-persona-new=""
            disabled={busy}
            onClick={() => {
              setNotice(null);
              setEditing({ mode: "new" });
            }}
            className="self-start rounded-lg border border-dashed border-(color:--c-d8cfc4) px-3 py-1.5 text-[12px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec) disabled:opacity-60"
          >
            ＋ {PERSONA_NEW}
          </button>
        </section>
      )}

      {editing === null && <PersonaModelSection settings={settings} disabled={busy} onSaved={(next) => setLoad({ state: "ready", settings: next })} />}

      {deleting !== null && (
        <ConfirmDeleteDialog
          title={personaDeleteTitle}
          message={personaDeleteMessage(deleting.name)}
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const target = deleting;
            void write(() => deletePersona(target.id)).then(() => setDeleting(null));
          }}
        />
      )}
    </div>
  );
}

/**
 * 「改写用的模型」那一节（作者 11-12 补：「AI人设的重写部分可以设置一个单独的模型，不设置的话也是用默认对话的模型」），照「正文模型」那一节
 * （`WriterSection.tsx`）的写法：
 * - **不选是正常的一种**：缺省「不选（使用对话模型）」，不替作者预选；后端这时说能用，这一节不印警告。
 * - **选了却用不了**（档案删了 / 停用了 / 模型没勾）：后端那一句原样（`rewriteModelStatus.reason`）；落库的那个不在表里也照实列出来，标签用后端那一句。
 * - 列的是模型设置里摊平的那张表（`useModelSettings`，同正文模型、索引模型那两个下拉），选中的那一个和状态照人设设置那一份回包。
 * - 思考深度不给选：改写那一次照后端定的 low（be 单子「跑的时候」）。
 */
function PersonaModelSection({
  settings,
  disabled,
  onSaved,
}: {
  settings: PersonaSettings;
  disabled: boolean;
  onSaved: (next: PersonaSettings) => void;
}) {
  const snapshot = useModelSettings();
  const models = snapshot.state === "ready" ? snapshot.settings.models : null;
  const profiles = snapshot.state === "ready" ? snapshot.settings.profiles : [];
  /** 刚选下去、回包还没到的那一个（`undefined` = 没在换）。 */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState<string | null>(null);

  const model = pending === undefined ? settings.rewriteModel : pending;
  const orphan = models !== null && model !== null && !models.some((one) => one.qualified === model) ? model : null;
  const orphanLabel = settings.rewriteModelStatus.reason ?? orphan;
  const endpoint = modelEndpoint(model, models ?? [], profiles);
  // 「用不了」那一句看后端确认过的那一份（`settings`），不是下拉里刚点下去的那个；不选时后端说能用，一句都不印。
  const modelLine = settings.rewriteModelStatus.usable ? null : settings.rewriteModelStatus.reason;

  const choose = async (next: string | null) => {
    setPending(next);
    setFailed(null);
    const result = await setPersonaModel(next);
    setPending(undefined);
    if (result.ok) onSaved(result.value);
    else setFailed(personaModelFailed(reasonFor(result.failure)));
  };

  return (
    <section data-persona-model-section="" aria-label={PERSONA_MODEL_TITLE} className="border-t border-(color:--c-e1d8ce) pt-4">
      <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{PERSONA_MODEL_TITLE}</div>
      <p className="mb-3 text-[12px] leading-5 text-(color:--c-978c82)">{PERSONA_MODEL_PURPOSE}</p>
      {models !== null &&
        (models.length === 0 ? (
          <p data-persona-no-models="" className="text-[13px] leading-5 text-(color:--c-978c82)">{PERSONA_NO_MODELS}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span className="text-[12px] text-(color:--c-8d8277)">{PERSONA_MODEL_LABEL}</span>
              <select
                aria-label={PERSONA_MODEL_LABEL}
                value={model ?? ""}
                disabled={disabled || pending !== undefined}
                onChange={(event) => void choose(event.target.value === "" ? null : event.target.value)}
                className="max-w-[220px] rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[13px] text-(color:--c-3f3934)"
              >
                <option value="">{PERSONA_MODEL_NONE}</option>
                {models.map((one) => (
                  <option key={one.qualified} value={one.qualified}>
                    {one.providerName} · {one.model}
                  </option>
                ))}
                {orphan !== null && <option value={orphan}>{orphanLabel}</option>}
              </select>
            </label>
            {endpoint !== null && <span className="text-[12px] text-(color:--c-8d8277)">改写请求发往：{endpoint}</span>}
          </div>
        ))}
      {failed !== null && (
        <p role="status" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          {failed}
        </p>
      )}
      {modelLine !== null && (
        <p data-persona-model-line="" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          {modelLine}
        </p>
      )}
    </section>
  );
}

/** 新建 / 编辑表单：各格带字数计数，超了那一格下面说、保存灰掉；后端拒收（422 重名、超长）的那一句摆在表单底下，字不清。 */
function PersonaEditor({
  editing,
  others,
  busy,
  onCancel,
  onSave,
}: {
  editing: Editing;
  others: readonly string[];
  busy: boolean;
  onCancel: () => void;
  onSave: (draft: ReturnType<typeof draftOf>) => Promise<Fetched<PersonaSettings>>;
}) {
  const [form, setForm] = useState<PersonaForm>(editing.mode === "edit" ? formOf(editing.persona) : EMPTY_FORM);
  const [refused, setRefused] = useState<string | null>(null);
  const problems = formProblems(form, others);
  const canSave = !busy && FIELDS.every((field) => problems[field] === null);

  return (
    <form
      data-persona-form={editing.mode}
      aria-label={editing.mode === "edit" ? PERSONA_FORM_EDIT_TITLE : PERSONA_FORM_NEW_TITLE}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        setRefused(null);
        void onSave(draftOf(form)).then((result) => {
          if (!result.ok) setRefused(personaWriteFailed(reasonFor(result.failure)));
        });
      }}
      className="flex flex-col gap-3 border-t border-(color:--c-e1d8ce) pt-4"
    >
      <h3 className="text-[14px] font-medium text-(color:--c-3f3934)">{editing.mode === "edit" ? PERSONA_FORM_EDIT_TITLE : PERSONA_FORM_NEW_TITLE}</h3>
      {FIELDS.map((field) => {
        const id = `persona-${field}`;
        const problem = problems[field];
        // 一格什么都没填时不标红（一打开就满屏红字不像话；保存照样灰着）；只填了空白才说「请输入…」。
        const shown = problem !== null && form[field] !== "" ? problem : null;
        const common = {
          id,
          value: form[field],
          "aria-invalid": shown !== null ? true : undefined,
          onChange: (event: { target: { value: string } }) => setForm((was) => ({ ...was, [field]: event.target.value })),
          className: `w-full rounded-lg border bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none focus:border-(color:--c-c59a62) ${shown !== null ? "border-(color:--c-d9a08f)" : "border-(color:--c-d8cfc4)"}`,
        };
        return (
          <div key={field} data-persona-field={field}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <label htmlFor={id} className="text-[12px] font-medium text-(color:--c-5c554e)">
                {FIELD_LABELS[field]}
              </label>
              <span data-persona-counter={field} className={`text-[11px] tabular-nums ${shown !== null ? "text-(color:--c-a0524a)" : "text-(color:--c-978c82)"}`}>
                {counterOf(field, form)}
              </span>
            </div>
            {field === "description" ? <textarea rows={8} placeholder={DESCRIPTION_PLACEHOLDER} {...common} /> : <input {...common} />}
            {field === "description" && shown === null && <p className="mt-1 text-[11px] text-(color:--c-978c82)">{DESCRIPTION_HINT}</p>}
            {shown !== null && <p className="mt-1 text-[11px] text-(color:--c-a0524a)">{shown}</p>}
          </div>
        );
      })}
      {refused !== null && (
        <p data-persona-refused="" role="alert" className="rounded-lg bg-(color:--c-fbf0ec) px-3 py-2 text-[13px] leading-5 text-(color:--c-8f4a3c)">
          {refused}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec)">
          {PERSONA_CANCEL}
        </button>
        <button
          type="submit"
          disabled={!canSave}
          className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
        >
          {PERSONA_SAVE}
        </button>
      </div>
    </form>
  );
}
