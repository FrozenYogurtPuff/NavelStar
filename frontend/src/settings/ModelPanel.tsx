import { useEffect, useState } from "react";
import {
  fetchModelSettings,
  fetchProviderModels,
  saveProvider,
  type ModelSettings,
} from "../api/settings";
import { Glyph } from "../ui";
import {
  apiKeyForProvider,
  keyStatusLabel,
  modelPool,
  OTHER_PROVIDER_KEY_NOTE,
  showsOtherProviderKeyNote,
  storageNote,
  UNTOUCHED_KEY,
  type KeyEdit,
} from "./panel";

/**
 * 「模型」面板 —— 服务商那一半，跟这台机器走。
 *
 * 三件在这个界面上必须一直成立、写下来是因为它们各自都能被「顺手改好一点」磨掉
 * 的事：
 *
 * - **key 输入框永远是空的。** 服务端回来的只有 `{configured, hint}`，遮蔽串在
 *   旁边当状态显示，**不进 `value`**。作者没碰它，这一次 PUT 就发 `null`。
 * - **「手动添加模型名」常驻。** 不是拉取失败之后才冒出来的补救 UI：很多自建服务
 *   压根不实现 `/models`，对它们来说手填是**唯一**的一条路，不是备用的那条
 *   （design 8.6）。
 * - **拉取失败时把服务端那句 `reason` 原样显示。** 四种人话已经在后端分好了，
 *   前端再编一套，作者看到的就是两个不一致的说法。
 * - **换了 Base URL 就不再用已存的那把 key。** 出去的两条路都发 `""`，并且面板上
 *   一直挂着一句话说明为什么。这一侧不许因为「后端会比对」就不做——反过来也一样。
 */

type Fetching = { state: "idle" } | { state: "loading" } | { state: "failed"; reason: string };

export function ModelPanel() {
  const [load, setLoad] = useState<ModelSettings | null>(null);
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [keyEdit, setKeyEdit] = useState<KeyEdit>(UNTOUCHED_KEY);
  const [enabled, setEnabled] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [fetched, setFetched] = useState<string[] | null>(null);
  const [manual, setManual] = useState("");
  const [fetching, setFetching] = useState<Fetching>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const adopt = (settings: ModelSettings) => {
    setLoad(settings);
    setBaseUrl(settings.baseUrl);
    setEnabled(settings.enabledModels);
    // 读回来之后 key 输入框回到「没碰过」：刚保存那一次也不回显明文，服务端本来
    // 就不会给，这里也不留一份自己刚拿到的假装能显示。
    setKeyEdit(UNTOUCHED_KEY);
  };

  useEffect(() => {
    let alive = true;
    void fetchModelSettings().then((result) => {
      if (!alive) return;
      if (result.ok) adopt(result.settings);
      else setLoadFailure(result.failure.detail);
    });
    return () => {
      alive = false;
    };
  }, []);

  const pool = modelPool(fetched ?? load?.availableModels ?? [], enabled, added);

  const toggle = (name: string) => {
    setEnabled((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    );
  };

  const addManual = () => {
    const name = manual.trim();
    if (name === "") return;
    setManual("");
    setAdded((current) => (current.includes(name) ? current : [...current, name]));
    // 手填一个就等于要用它——顺手勾上，省掉一次「填了怎么没生效」。
    setEnabled((current) => (current.includes(name) ? current : [...current, name]));
  };

  const pull = async () => {
    setFetching({ state: "loading" });
    setNotice(null);
    const result = await fetchProviderModels({
      baseUrl,
      // 换了地址、又没重填 key，这里发的是 `""`：别拿上一个服务商的密钥去连这一个。
      apiKey: apiKeyForProvider(keyEdit, baseUrl, load?.baseUrl ?? null),
      enabledModels: enabled,
    });
    if (result.ok) {
      setFetched(result.models);
      setFetching({ state: "idle" });
      return;
    }
    setFetching({ state: "failed", reason: result.reason });
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    const result = await saveProvider({
      baseUrl,
      // 同一条规则。存下来的那把 key 是和地址绑在一起的：地址换了还留着它，
      // 之后**每一次**对话都会拿着上一个服务商的密钥去连新的那个。
      apiKey: apiKeyForProvider(keyEdit, baseUrl, load?.baseUrl ?? null),
      enabledModels: enabled,
    });
    if (result.ok) {
      setNotice("已保存。");
      // 重新读一次**设置**，不是重新读作品：保存之后 `hint` 会变，而作品一个字
      // 都没动（design 8.3）。这条路上不许出现 `/work`。
      const reread = await fetchModelSettings();
      if (reread.ok) adopt(reread.settings);
    } else {
      setNotice(`没能保存：${result.failure.detail}`);
    }
    setSaving(false);
  };

  return (
    <div className="space-y-5">
      {/* 常驻说明。折起来、放进 tooltip、或者只在第一次显示，都会让它形同不存在。 */}
      <p className="rounded-lg bg-[#f0ece6] px-3 py-2.5 text-[12px] leading-5 text-[#5c554e]">
        {storageNote(load?.configPath ?? null)}
      </p>

      {loadFailure !== null && (
        <p role="status" className="rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-5 text-[#9a5a00]">
          读不到当前设置：{loadFailure}
        </p>
      )}

      <Field label="Base URL">
        <input
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder="https://api.example.com/v1"
          aria-label="Base URL"
          className="w-full rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
        />
      </Field>

      <Field label="API key">
        <div className="flex items-center gap-2">
          <input
            type="password"
            /*
              `value` 只跟着作者这一次的输入走。**不回填 `hint`。**
              一个「看起来已经填好了」的输入框，作者按下保存时就会把遮蔽串当成
              真 key 存回去。
            */
            value={keyEdit.touched ? keyEdit.value : ""}
            onChange={(event) => setKeyEdit({ touched: true, value: event.target.value })}
            placeholder="留空则不改动已存的那一份"
            aria-label="API key"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
          />
          <span className="shrink-0 text-[12px] text-[#8d8277]">
            {keyStatusLabel(load?.apiKey ?? { configured: false, hint: null })}
          </span>
        </div>
        {/*
          常驻，不是 toast：作者可能先改地址、去别处翻一遍新 key、几分钟后才回来。
          一句只出现两秒的提示在他回来时什么都不剩，而「已配置 · …cdef」还挂在
          旁边——他会以为 key 是好的。
        */}
        {showsOtherProviderKeyNote(
          keyEdit,
          baseUrl,
          load?.baseUrl ?? null,
          load?.apiKey.configured ?? false,
        ) && (
          <p role="status" className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-5 text-[#9a5a00]">
            {OTHER_PROVIDER_KEY_NOTE}
          </p>
        )}
        <p className="mt-1 text-[12px] leading-5 text-[#a1968b]">
          输进来的 key 只会随这一次保存发给本机后端；这一侧不留任何副本。清空并保存＝删掉已存的那一份。
        </p>
      </Field>

      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-[#3f3934]">启用哪些模型</span>
          <button
            type="button"
            onClick={() => void pull()}
            disabled={fetching.state === "loading"}
            className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
          >
            {fetching.state === "loading" ? "正在获取…" : "获取模型列表"}
          </button>
        </div>

        {fetching.state === "failed" && (
          /* 服务端那句话**原样**显示。这一侧不改写、不补充、不换成更委婉的说法。 */
          <p role="status" className="mb-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-5 text-[#9a5a00]">
            {fetching.reason}
          </p>
        )}

        {pool.length === 0 ? (
          <p className="text-[13px] leading-5 text-[#a1968b]">
            还没有可勾选的模型。可以「获取模型列表」，也可以直接在下面填一个模型名。
          </p>
        ) : (
          <ul aria-label="启用哪些模型" className="space-y-1">
            {pool.map((name) => (
              <li key={name}>
                <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-[#3f3934] hover:bg-[#f5f1eb]">
                  <input
                    type="checkbox"
                    checked={enabled.includes(name)}
                    onChange={() => toggle(name)}
                  />
                  {name}
                </label>
              </li>
            ))}
          </ul>
        )}

        {/*
          常驻，不是失败后才出现的补救 UI。改成「仅在拉取失败后显示」，
          `ModelPanel.test.tsx` 里那条「一次拉取都没发起时手填框可见」会红。
        */}
        <div className="mt-3 flex items-center gap-2">
          <input
            value={manual}
            onChange={(event) => setManual(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") addManual();
            }}
            placeholder="手动添加模型名"
            aria-label="手动添加模型名"
            className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
          />
          <button
            type="button"
            onClick={addManual}
            className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            <Glyph name="plus" />
            添加
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-[#e1d8ce] pt-4">
        {notice === null ? (
          <span />
        ) : (
          <p role="status" className="text-[13px] leading-5 text-[#5c554e]">
            {notice}
          </p>
        )}
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="shrink-0 rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
        >
          保存
        </button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[13px] font-medium text-[#3f3934]">{label}</div>
      {children}
    </div>
  );
}
