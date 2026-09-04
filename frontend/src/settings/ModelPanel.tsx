import { useEffect, useRef, useState } from "react";
import { fetchProviderModels, saveProvider, type ModelSettings } from "../api/settings";
import { Glyph } from "../ui";
import {
  activeProfileOf,
  apiKeyForProvider,
  keyPlaceholder,
  modelPool,
  OTHER_PROVIDER_KEY_NOTE,
  SAVED_NOTICE_MS,
  showsOtherProviderKeyNote,
  UNTOUCHED_KEY,
  type KeyEdit,
} from "./panel";
import { refreshModelSettings, reloadModelSettings, useModelSettings } from "./store";

/**
 * 「模型」面板 —— 服务商那一半，跟这台机器走。
 *
 * 五件在这个界面上必须一直成立、写下来是因为它们各自都能被「顺手改好一点」磨掉
 * 的事：
 *
 * - **key 输入框永远是空的。** 服务端回来的只有 `{configured, hint}`，两者都
 *   **不进 `value`**。已配置这件事由 placeholder 里那串圆点表示，圆点是形状、不是
 *   内容（`keyPlaceholder`）。作者没碰它，这一次 PUT 就发 `null`。
 * - **「手动添加模型名」常驻。** 不是拉取失败之后才冒出来的补救 UI：很多自建服务
 *   压根不实现 `/models`，对它们来说手填是**唯一**的一条路，不是备用的那条
 *   （design 8.6）。
 * - **拉取失败时把服务端那句 `reason` 原样显示。** 四种人话已经在后端分好了，
 *   前端再编一套，作者看到的就是两个不一致的说法。
 * - **换了 Base URL 就不再用已存的那把 key。** 出去的两条路都发 `""`，并且面板上
 *   一直挂着一句话说明为什么。这一侧不许因为「后端会比对」就不做——反过来也一样。
 * - **设置读自 `store.ts` 那一份，不是自己 fetch 一遍。** 保存完重新问后端，问到的
 *   那一份右下角的 `AgentPicker` 同时就拿到了——两个组件之间原本没有通道，作者得
 *   整页刷新才能在选择器里看见刚勾上的模型。
 */

type Fetching = { state: "idle" } | { state: "loading" } | { state: "failed"; reason: string };

/**
 * 保存之后那个槽里装的东西。
 *
 * **两种，去留不一样**：成功那句自己消失，失败那句留着。做成一个字符串再共用一套
 * 自动消失逻辑最省事，也正是不能做的那件事——报错消失之后作者看到的是一块空白，
 * 他会以为存上了。
 */
type Notice = { kind: "saved" } | { kind: "failed"; detail: string };

export function ModelPanel() {
  const snapshot = useModelSettings();
  const load = snapshot.state === "ready" ? snapshot.settings : null;
  const loadFailure = snapshot.state === "failed" ? snapshot.detail : null;

  /*
    当前是哪一档。**按 id 找，找不到就是 null**——不在这一侧偷偷退到第一档，后端
    已经退过一次并且用 `activeProfileFallback` 说了（合同 §1）。

    `keyless` 只从这里取。它是**落盘的档案属性**，不是一次渲染的临时勾选：切走再切
    回来、关掉重开，读回来的还是它。所以这一侧从头到尾没有一份「我以为的 keyless」。
  */
  const active = load === null ? null : activeProfileOf(load.profiles, load.activeProfile);
  const keyless = active?.keyless ?? false;

  const [baseUrl, setBaseUrl] = useState("");
  const [keyEdit, setKeyEdit] = useState<KeyEdit>(UNTOUCHED_KEY);
  const [enabled, setEnabled] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [fetched, setFetched] = useState<string[] | null>(null);
  const [manual, setManual] = useState("");
  const [fetching, setFetching] = useState<Fetching>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  /*
    每读回来一份新的，草稿就跟着它重来一遍。

    盯的是**对象身份**而不是内容：内容一样也得重来，因为「刚保存完」这一下 key 输
    入框必须回到「没碰过」——服务端本来就不回明文，这一侧也不留一份自己刚拿到的假
    装能显示。按内容比，作者敲的那把 key 末四位恰好和已存的一样时就不会重置，明文
    会留在框里。
  */
  const seeded = useRef<ModelSettings | null>(null);
  useEffect(() => {
    if (load === null || seeded.current === load) return;
    seeded.current = load;
    setBaseUrl(load.baseUrl);
    setEnabled(load.enabledModels);
    setKeyEdit(UNTOUCHED_KEY);
  }, [load]);

  /*
    「已保存。」的定时器。只有它有；失败那句一个定时器都不许沾。
    存进 ref 是为了在下一次保存和卸载时收掉——不收，一个已经卸载的面板会在几秒后
    往一棵不存在的树上 setState。
  */
  const dismissal = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopDismissal = () => {
    if (dismissal.current === null) return;
    clearTimeout(dismissal.current);
    dismissal.current = null;
  };
  useEffect(() => stopDismissal, []);

  // 打开面板就重新问一次后端。问到的那一份是**大家共用**的那一份，右下角的选择器
  // 同时就跟上了。
  useEffect(() => {
    refreshModelSettings();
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
      // **不是从 `apiKey` 推出来的。** `apiKey: null` 的意思是「没碰那个框」，
      // 「无需 key」是另一件事，只能由这一位单独说（合同 §8.1）。
      keyless,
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
    stopDismissal();
    setNotice(null);
    const result = await saveProvider({
      baseUrl,
      // 同一条规则。存下来的那把 key 是和地址绑在一起的：地址换了还留着它，
      // 之后**每一次**对话都会拿着上一个服务商的密钥去连新的那个。
      apiKey: apiKeyForProvider(keyEdit, baseUrl, load?.baseUrl ?? null),
      enabledModels: enabled,
      /*
        **每一次保存都要把这一位原样带上。** 缺省或漏发一次，后端就会按 `false`
        处理，一档本来「无需 key」的档案会在作者只是改了个模型勾选之后被悄悄翻回
        「需要 key」——而界面上什么都不会变（合同 §3）。
      */
      keyless,
    });
    if (result.ok) {
      setNotice({ kind: "saved" });
      // 成功那句自己走。**失败那句下面一个定时器都没有**，那是故意的。
      dismissal.current = setTimeout(() => {
        dismissal.current = null;
        setNotice((current) => (current?.kind === "saved" ? null : current));
      }, SAVED_NOTICE_MS);
      // 重新读一次**设置**，不是重新读作品：保存之后 `hint` 和启用池都会变，而作品
      // 一个字都没动（design 8.3）。这条路上不许出现 `/work`。
      //
      // 读进的是**共用的那一份**：右下角那个「这本书用哪个模型」订阅的就是它，作者
      // 刚勾上的模型在这一句之后立刻出现在下拉里，不用整页刷新。
      await reloadModelSettings();
    } else {
      setNotice({ kind: "failed", detail: result.failure.detail });
    }
    setSaving(false);
  };

  return (
    <div className="space-y-5">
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
        <input
          type="password"
          /*
            `value` 只跟着作者这一次的输入走。**不回填 `hint`，也不回填那串圆点。**
            一个「看起来已经填好了」的输入框，作者按下保存时就会把那一串当成真 key
            存回去——「我没动」于是变成了「我要把 key 改成六个点」。
          */
          value={keyEdit.touched ? keyEdit.value : ""}
          onChange={(event) => setKeyEdit({ touched: true, value: event.target.value })}
          /*
            「有没有配过」从这里看：配过就是一串圆点，没配过还是那句空态提示。
            圆点是**纯展示层**，个数写死，和真 key 的长度无关（`keyPlaceholder`）。
          */
          placeholder={keyPlaceholder(load?.apiKey.configured ?? false, keyless)}
          aria-label="API key"
          autoComplete="off"
          className="w-full rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
        />
        {/*
          常驻，不是 toast：作者可能先改地址、去别处翻一遍新 key、几分钟后才回来。
          一句只出现两秒的提示在他回来时什么都不剩，而输入框里那串圆点还挂着——
          它现在是屏幕上唯一说「这儿配过一把」的东西，他会以为 key 是好的。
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
        {/*
          一个槽，两种去留。成功那句几秒后自己撤掉，失败那句**留着**：一句会消失
          的报错，作者回头看到的是一块空白，他会把它读成「存上了」。
        */}
        {notice === null ? (
          <span />
        ) : (
          <p role="status" className="text-[13px] leading-5 text-[#5c554e]">
            {notice.kind === "saved" ? "已保存。" : `没能保存：${notice.detail}`}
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
