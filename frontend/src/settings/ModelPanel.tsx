import { useEffect, useRef, useState } from "react";
import {
  deleteProviderProfile,
  fetchProviderModels,
  renameProviderProfile,
  saveProvider,
  switchProviderProfile,
  type ModelSettings,
} from "../api/settings";
import { Glyph } from "../ui";
import {
  ACTIVE_PROFILE_FALLBACK_NOTE,
  activeProfileOf,
  apiKeyForProvider,
  BLANK_PROFILE_NAME,
  KEY_NOT_NEEDED,
  keyPlaceholder,
  modelPool,
  newProfile,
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
    切档 / 新建 / 删除这三条路失败时那一句。

    **和保存那个槽分开。** 保存成功那句几秒后自己撤掉，共用一个槽的话，一次失败的
    删除会被上一次保存留下的定时器顺手清掉——报错消失之后作者看到的是一块空白，
    而那一档还在。这里一个定时器都没有。
  */
  const [profileFailure, setProfileFailure] = useState<string | null>(null);
  /** 三条路都会发写请求。同一时间只许有一条在路上，否则两次删除会互相盖掉结果。 */
  const [switching, setSwitching] = useState(false);

  /*
    正在改名的是哪一档，以及作者这一次敲进去的那几个字。

    **只存 id，不存那一档。** 屏幕上那个名字的真身在共用的那一份设置里，这里存的
    只是「还没提交的输入」。把整档抄一份下来，改完之后列表上那几个字就来自这一侧
    的副本而不是后端——同一份来源一旦分家，作者迟早会看到一个只在这个面板里改过名
    的档案（D-2b 那个 bug 就是这么来的）。
  */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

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

  /*
    切到另一档。

    **只发 id，不发任何一档的内容**（合同 §4）。切换成功之后重新读**共用的那一份**
    ——右下角那个「这本书用哪个模型」订阅的就是它，新那一档的启用池在这一句之后立刻
    出现在下拉里，不刷新页面。这里没有第二条通往选择器的路：不许在选择器那边补轮询、
    补定时器、补 `focus` 重读，也不许拿 `key` 把它整个重挂一遍。

    失败那一句来自 `PROFILE_SWITCH_FAILED`——这条路后端只回 `{saved:false}`，没有
    `reason`（合同 §4 对 §5 的不对称）。
  */
  const switchTo = async (profileId: string) => {
    if (switching || profileId === load?.activeProfile) return;
    setSwitching(true);
    setProfileFailure(null);
    const result = await switchProviderProfile(profileId);
    if (result.ok) {
      await reloadModelSettings();
    } else {
      setProfileFailure(result.reason);
    }
    setSwitching(false);
  };

  /*
    新建一档。

    后端没有单独的「创建」路由：**拿一个还不存在的 `profileId` 去 PUT 就是新建**
    （合同 §3）。id 和名字都在这一侧先算好，两者都要和现有的错开——两档同名时作者
    只能靠位置认，而按位置认正是这一版要拔掉的东西。

    建完还要再切一次：PUT 只写那一档，**不动 active 指针**。少这一步，作者点了
    「新建档案」之后屏幕上多出一行，而他编辑的还是原来那一档。
  */
  const create = async () => {
    if (switching || load === null) return;
    setSwitching(true);
    setProfileFailure(null);
    const draft = newProfile(load.profiles);
    const result = await saveProvider({
      profileId: draft.id,
      name: draft.name,
      baseUrl: "",
      // 新的一档从没有 key 开始。**不是 `null`**：`null` 的意思是「不动磁盘上那一份」，
      // 而这一档磁盘上还什么都没有。
      apiKey: "",
      enabledModels: [],
      keyless: false,
    });
    if (result.ok) {
      const switched = await switchProviderProfile(draft.id);
      if (!switched.ok) setProfileFailure(switched.reason);
      await reloadModelSettings();
    } else {
      setProfileFailure(result.failure.detail);
    }
    setSwitching(false);
  };

  /*
    删掉一档。

    删的是当前那一档时，新的 active 是**后端挑的**（合同 §5：移到剩下的第一个），
    这一侧不再自己挑一次——两处各挑一次，迟早挑出两个不一样的答案。所以这里只是
    重新读一遍。

    「至少要留一个档案」那条规则**不在这一侧复制**：按钮不按剩几档去禁用，失败时把
    后端那句话原样显示。复制一份，规则改了这边不知道，作者看到的是两个不一致的说法。
  */
  const remove = async (profileId: string) => {
    if (switching) return;
    setSwitching(true);
    setProfileFailure(null);
    const result = await deleteProviderProfile(profileId);
    if (result.ok) {
      await reloadModelSettings();
    } else {
      setProfileFailure(result.reason);
    }
    setSwitching(false);
  };

  /*
    开始给一档改名。**这一步一个请求都不发**，也不碰当前是哪一档：作者点的是那一行
    的「改名」，不是那一行的单选钮。
  */
  const startRename = (profileId: string, current: string) => {
    if (switching) return;
    setProfileFailure(null);
    setRenaming(profileId);
    setDraftName(current);
  };

  /*
    把新名字写下去。

    **走 `renameProviderProfile`（PATCH），不走 `save()`。** 那条是整写，只改名字也
    得把 key、地址、启用池一起发一遍——理由写在 `api/settings.ts` 那个函数上面。

    **不切档。** 改的是那一行的几个字，不是「作者现在用哪一档」：给另一档改个名就把
    当前档案换掉，作者下一次保存写进去的是另一档的配置。

    写成之后重新读**共用的那一份**。列表里那个名字、以及任何别处读这个名字的地方，
    都在这一句之后跟着变，不用刷新页面；这一侧没有第二份名字可以更新。
  */
  const commitRename = async (profileId: string) => {
    if (switching) return;
    const name = draftName.trim();
    if (name === "") {
      // 前端这一道。后端的 400 是兜底，不是第一道——见 `BLANK_PROFILE_NAME`。
      setProfileFailure(BLANK_PROFILE_NAME);
      return;
    }
    setSwitching(true);
    setProfileFailure(null);
    const result = await renameProviderProfile(profileId, name);
    if (result.ok) {
      setRenaming(null);
      await reloadModelSettings();
    } else {
      // 失败就留在编辑态：作者敲的那几个字还在框里，改一下就能再试一次。
      setProfileFailure(result.reason);
    }
    setSwitching(false);
  };

  /*
    `keylessNow` 是这一次要写下去的那一位；不给就沿用**后端说的**那一位。

    「无需 key」的勾选框走的就是这条路：勾一下等于保存一次。**这一侧不留一份「我以为
    的 keyless」**——勾上去之后屏幕上那个勾来自重新读回来的 `profiles[].keyless`，
    没写成功就不会变。做成本地状态的话，一次失败的保存会留下一个勾着的框和一档仍然
    需要 key 的档案。
  */
  const save = async (keylessNow: boolean = keyless) => {
    if (saving || switching) return;
    setSaving(true);
    stopDismissal();
    setNotice(null);
    setProfileFailure(null);
    const result = await saveProvider({
      // 写**当前这一档**，按 id。缺省的话后端也写当前那一档，但那是它那一侧的默认；
      // 这一侧手里已经有稳定 id 了，就别把「改哪一档」这件事交给一个默认值。
      profileId: active?.id ?? null,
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
      keyless: keylessNow,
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

      {/*
        档案列表。**老响应里没有 `profiles` 时整段不出现**（解析成 `[]`）：与其画一个
        空列表和一个「新建档案」按钮，让作者去点一个这台后端还不认识的路由，不如什么
        都不说。界面可以少说，不能错说。
      */}
      {load !== null && load.profiles.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-[13px] font-medium text-[#3f3934]">服务商档案</span>
            <button
              type="button"
              onClick={() => void create()}
              disabled={switching}
              className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
            >
              <Glyph name="plus" />
              新建档案
            </button>
          </div>

          {profileFailure !== null && (
            /* 一个定时器都没有：这一句留着，直到作者再动一次。 */
            <p role="status" className="mb-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-5 text-[#9a5a00]">
              {profileFailure}
            </p>
          )}

          <ul aria-label="服务商档案" className="space-y-1">
            {load.profiles.map((profile) => (
              <li key={profile.id} className="rounded-lg px-2 py-1.5 hover:bg-[#f5f1eb]">
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-[#3f3934]">
                    <input
                      type="radio"
                      /*
                        **一组单选，不是一排「切换」按钮。** 「当前用的是哪一档」是一个
                        单选的事实，作者一眼要能看出来；一排长得一样的按钮只能靠位置认。
                        切档不带草稿：换的是一整档配置，下面那些框跟着新的一档重来。
                      */
                      name="provider-profile"
                      checked={profile.id === load.activeProfile}
                      onChange={() => void switchTo(profile.id)}
                      disabled={switching}
                    />
                    <span className="truncate">{profile.name}</span>
                    {/*
                      §6.2：后端说它是回退挑的，就在**那一行旁边**说出来。挂在面板顶上
                      的一句话作者读不出是哪一档，而这件事的全部内容就是「哪一档」。
                    */}
                    {profile.id === load.activeProfile && load.activeProfileFallback && (
                      <span role="status" className="shrink-0 text-[12px] leading-4 text-[#9a5a00]">
                        {ACTIVE_PROFILE_FALLBACK_NOTE}
                      </span>
                    )}
                  </label>
                  {renaming !== profile.id && (
                    <button
                      type="button"
                      onClick={() => startRename(profile.id, profile.name)}
                      disabled={switching}
                      /* 和「删除」同一条规矩：名字进可及名，不做成一排都叫「改名」。 */
                      aria-label={`给档案「${profile.name}」改名`}
                      className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
                    >
                      改名
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void remove(profile.id)}
                    disabled={switching}
                    /*
                      名字进按钮的可及名。**不许做成一排都叫「删除」**：那样测试只能
                      `getAllByRole(...)[i]` 去点，而「第 i 个是哪一档」这件事源码单方面
                      就能改掉——守卫等于没守。作者用读屏时听到的也是同一句话。
                    */
                    aria-label={`删掉档案「${profile.name}」`}
                    className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
                  >
                    删除
                  </button>
                </div>

                {/*
                  改名的框长在那一行**下面**，不是顶掉那一行。

                  顶掉的话，改当前这一档的名字时那个单选钮会在编辑期间消失——屏幕上
                  一时之间没有任何一档是选中的，而「现在用的是哪一档」恰恰是这个列表
                  存在的理由。名字在上、框在下，两件事同时看得见。
                */}
                {renaming === profile.id && (
                  <form
                    className="mt-1.5 flex items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void commitRename(profile.id);
                    }}
                  >
                    <input
                      value={draftName}
                      onChange={(event) => setDraftName(event.target.value)}
                      aria-label={`档案「${profile.name}」的新名字`}
                      className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[13px] text-[#3f3934] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={switching}
                      aria-label={`保存档案「${profile.name}」的新名字`}
                      className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenaming(null)}
                      aria-label={`放弃给档案「${profile.name}」改名`}
                      className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#8a8078] transition hover:text-[#5c554e]"
                    >
                      取消
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </div>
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
          /*
            勾了「无需 key」就填不进去。**不是把框藏起来**：藏掉之后作者看不出这一档
            为什么不用填，取消勾选时那一格又凭空冒出来。留在原地、锁上、并在
            placeholder 里说清楚保存时会发生什么。
          */
          disabled={keyless}
          aria-label="API key"
          autoComplete="off"
          className="w-full rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2] disabled:bg-[#f2ede6] disabled:text-[#a1968b]"
        />
        {/*
          「无需 key」就落在 key 这一栏旁边——它说的是这一格的事，隔一屏放着作者不会
          把两件事连起来。

          **`checked` 来自后端返回的 `profiles[].keyless`，不是本地状态**：勾一下等于
          保存一次，没写成功这个勾就不会动。留一份本地的话，一次失败的保存会留下一个
          勾着的框和一档仍然需要 key 的档案，而两者长得一模一样。

          **代价，写在这里免得下一个人以为它只写 `keyless` 那一位**：勾一下等于把这张
          表**整个**保存一次——屏幕上那些还没保存的 Base URL / 启用模型草稿会跟着一起
          落盘。这是「勾的当前值必须来自后端」推出来的：要让屏幕上这个勾是后端说的，
          勾的动作就只能立刻写下去再读回来，而这一侧只有一条保存路。

          **作者已裁（2026-09-04）：行为保持现状，但勾一下要给出和「保存」按钮一样的
          「已保存。」提示。** 判的不是代价——代价本身可以接受——是不许它**静悄悄**地
          多做一件事。所以这里走的就是那条 `save()`，回执落在下面那个常驻的槽里，和
          按钮那一路一模一样；**不另造一句**，两句「存好了」会各自漂，而漂了没人发现。
          守卫见 `profiles.test.tsx`「勾一下也给「已保存。」，和按「保存」按钮同一句」。

          裁下来之后**仍然**别在这上面盖第二层——比如「只发 keyless、别的字段发原值」：
          那会把作者正在改的草稿悄悄回滚成磁盘上那一份，屏幕上却什么都不变，比现在这个
          代价更难发现。
        */}
        <label className="mt-2 flex items-center gap-2 text-[13px] text-[#5c554e]">
          <input
            type="checkbox"
            checked={keyless}
            disabled={saving || switching || active === null}
            onChange={(event) => void save(event.target.checked)}
          />
          {KEY_NOT_NEEDED}
        </label>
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
