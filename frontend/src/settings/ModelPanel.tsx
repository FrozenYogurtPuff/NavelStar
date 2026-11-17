import { useEffect, useId, useRef, useState } from "react";
import {
  deleteProviderProfile,
  fetchProviderModels,
  renameProviderProfile,
  saveProvider,
  setProviderProfileEnabled,
  type ModelSettings,
  type ProviderProfile,
} from "../api/settings";
import { PROVIDER_PROTOCOLS, type ProviderProtocol } from "../api/providerProtocol";
import { Glyph } from "../ui";
import { imeComposing } from "../ime";
import { ContextWindowSection } from "./ContextWindowSection";
import { IndexSection } from "./IndexSection";
import { ProtocolIcon } from "./ProtocolIcon";
import {
  apiKeyForProvider,
  baseUrlPlaceholder,
  BLANK_PROFILE_NAME,
  CHAT_MODEL_PURPOSE,
  KEY_NOT_NEEDED,
  keyPlaceholder,
  modelPool,
  newProfile,
  NO_PROFILES_YET,
  OTHER_PROVIDER_KEY_NOTE,
  PROTOCOL_LABELS,
  SAVED_NOTICE_MS,
  showsOtherProviderKeyNote,
  UNTOUCHED_KEY,
  type KeyEdit,
  type SettingsScope,
} from "./panel";
import { refreshModelSettings, reloadModelSettings, useModelSettings } from "./store";
import { WriterSection } from "./WriterSection";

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
 *   **只换协议不算换服务商**，key 照旧（理由在 `panel.ts` 协议那一段）。
 * - **设置读自 `store.ts` 那一份，不是自己 fetch 一遍。** 保存完重新问后端，问到的
 *   那一份右下角的 `AgentPicker` 同时就拿到了——两个组件之间原本没有通道，作者得
 *   整页刷新才能在选择器里看见刚勾上的模型。
 */

/*
  拉取的两种结果都记着**是拿哪个地址探的**（`from`）。「看」状态下只认拿存着的那个地址探回来的
  那一份——编辑时拿草稿地址探了一次、又按了「取消」，那张列表（或那句「连不上」）说的是一个
  已经丢掉的地址，留在「看」里，作者会照着它勾模型、存进这一档。

  **协议也记着**（`via`）：同一个地址、按草稿里切过去的那种协议探回来的列表，说的也是一个已经丢掉的配置。
*/
type Fetching =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed"; reason: string; from: string; via: ProviderProtocol };

type Fetched = { models: string[]; from: string; via: ProviderProtocol };

/**
 * 下面那块详情给哪一档、是「看」还是「编辑」。`null` ＝ 谁都没选，详情整块不画。
 *
 * **id 和状态放在一个值里**，不是两个 `useState`：每一条把一档放到眼前的路都得同时说它是哪
 * 一种（点一行 → 看，新建 → 编辑）。拆成两个，就会有一条路只换了 id、状态沿用上一档的——
 * 从 A 的编辑态点到 B，B 一打开就是解锁的。保存回来那一下也靠它：只把**存的那一档**放回
 * 「看」（见 `save()`），路上作者已经换去的别档不跟着动。
 */
type Shown = { id: string; mode: "view" | "edit" } | null;

/**
 * 保存之后那个槽里装的东西。
 *
 * **两种，去留不一样**：成功那句自己消失，失败那句留着。做成一个字符串再共用一套
 * 自动消失逻辑最省事，也正是不能做的那件事——报错消失之后作者看到的是一块空白，
 * 他会以为存上了。
 */
type Notice = { kind: "saved" } | { kind: "failed"; detail: string };

/**
 * 从哪儿打开的：`"work"` 是在一本书里面（作品菜单 → 项目设置、对话停用时那句「去设置里配」），`"home"` 是作品
 * 选择主页（那颗「⚙ 设置」）。主页上不画跟某一本书绑定的那一节（向量检索），见 `BOOK_BOUND_ON_HOME`。
 */
/**
 * ~~定义在这里~~ —— 搬进 `panel.ts` 了（左边那一列要按它过滤分类，而判断层不能反过来
 * import 这个组件文件）。这一行留着：已经从这个文件 import 它的那几处不用跟着动。
 */
export type { SettingsScope };

export function ModelPanel({
  scope = "work",
  onLeave,
  initialProfileId = null,
}: {
  scope?: SettingsScope;
  /** 设置框的「关掉」：索引层翻看里点段号跳到正文之前，连设置框一起关（`IndexViewer`）。 */
  onLeave?: () => void;
  /**
   * 打开时先看哪一档（只读看，同作者点那一行；单子 order-compaction-fix：「窗口太小」那一句的「前往设置」要落到这一档的「上下文窗口设置」）。
   * 是作者点「前往设置」那一下要的，不是替他挑：没有这一格时照旧谁都不选（下面 `shown` 那一段）。
   */
  initialProfileId?: string | null;
}) {
  const snapshot = useModelSettings();
  const load = snapshot.state === "ready" ? snapshot.settings : null;
  const loadFailure = snapshot.state === "failed" ? snapshot.detail : null;

  /*
    **我现在看 / 编辑的是哪一档。纯前端状态：不发任何请求，不落盘，刷新页面可以丢。**

    这不是从前那个 active 指针换了个名字——那个指针连同「当前那一档」这个概念一起
    没了（档案改成各自启用，多档同时算数）。下面那些框（Base URL、key、勾选的模型）
    总得作用在某一档上，这个状态回答的就只有这一句。

    ~~`null` 时退到 `profiles[0]`：不是「后端说第一档是当前那一档」的假投影，是「作者还
    没点过任何一行，先给他一行编着」。~~ —— 作者 2026-10-04 推翻：「只有点击已有档案，选择
    编辑档案或者新建档案的时候，才会显示下面的模型列表」。退到第一档等于替他点了一行：打开
    设置，详情里摆着的是一档他没选过的配置，而列表和详情要分开，正是为了让「看的是哪一档」
    只由他点出来。现在 `null` 就是谁都没选，详情整块不画；**不许再补一个退路**——点哪一档、
    看还是编辑，只有作者的点击说了算（见 `Shown`）。
  */
  const [shown, setShown] = useState<Shown>(() => (initialProfileId === null ? null : { id: initialProfileId, mode: "view" }));
  const selected =
    load === null || shown === null
      ? null
      : (load.profiles.find((profile) => profile.id === shown.id) ?? null);
  /*
    「编辑」才解锁地址、key、无需 key。**只问这一个值**：框锁不锁、保存发什么、拉取用哪个
    地址，全从它来——各处自己再判一遍，迟早有一处框锁着、发出去的却是草稿。
  */
  const editable = selected !== null && shown?.mode === "edit";
  /** 详情顶上那行「档案「X」」的 id：那一块的可及名就是它。 */
  const detailTitleId = useId();

  /*
    `keyless` 只从选中那一档取。它是**落盘的档案属性**，不是一次渲染的临时勾选：
    换走再换回来、关掉重开，读回来的还是它。所以这一侧从头到尾没有一份「我以为的
    keyless」。
  */
  const keyless = selected?.keyless ?? false;

  const [baseUrl, setBaseUrl] = useState("");
  /*
    协议的草稿。和地址同一套：「编辑」里才改得动，「取消」丢掉，换档 / 读回来时重来。初值只活到选中一档那一下
    （`seeded` 立刻按那一档重来），发出去的路都在那之后。~~`undefined` ＝ 后端没说过这一档是哪种（老后端），发出去
    整格不带~~ —— 后端合进来之后每一档都带协议，那一层拆了（`panel.ts` 协议那一段）。
  */
  const [protocol, setProtocol] = useState<ProviderProtocol>("openai");
  /** 两颗切换共用的 `name`：一个面板里只有一组，但别和档案列表那组单选撞名。 */
  const protocolGroup = useId();
  const [keyEdit, setKeyEdit] = useState<KeyEdit>(UNTOUCHED_KEY);
  const [enabled, setEnabled] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [fetched, setFetched] = useState<Fetched | null>(null);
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
  /** 这几条路都会发写请求。同一时间只许有一条在路上，否则两次删除会互相盖掉结果。 */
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
    每读回来一份新的、或者作者换去编辑另一档，草稿就跟着重来一遍。

    盯的是**对象身份**而不是内容：内容一样也得重来，因为「刚保存完」这一下 key 输
    入框必须回到「没碰过」——服务端本来就不回明文，这一侧也不留一份自己刚拿到的假
    装能显示。按内容比，作者敲的那把 key 末四位恰好和已存的一样时就不会重置，明文
    会留在框里。

    **换档也要重来一遍。** 少这一句，作者点到另一档，框里还挂着上一档的 Base URL 和
    勾选，他按保存就把 A 的配置写进了 B。
  */
  const seeded = useRef<{ load: ModelSettings; profileId: string } | null>(null);
  /*
    正在存的是哪一档，而且是从「编辑」里存的（`save` 开头记、收尾清）。这一次存完读回来的那一份就是作者刚存的草稿本身，
    重来一遍正是要的（key 框回到「没碰过」）；别的读回来（「看」里存模型之后那一下、别处触发的重读）赶上作者正在「编辑」，
    就不许重来——那会把作者刚敲 / 刚切的草稿冲掉（10-07 门槛里 `protocol-select.spec` 满负载偶发红：「看」里存完、
    「已保存。」刚出来作者就点「编辑档案」切协议，晚到的那一下读回来把切好的协议冲回存着的那一种）。
  */
  const savingFromEdit = useRef<string | null>(null);
  useEffect(() => {
    if (load === null || selected === null) return;
    if (seeded.current?.load === load && seeded.current.profileId === selected.id) return;
    const changedProfile = seeded.current !== null && seeded.current.profileId !== selected.id;
    if (seeded.current !== null && !changedProfile && editable && savingFromEdit.current !== selected.id) return;
    seeded.current = { load, profileId: selected.id };
    setBaseUrl(selected.baseUrl);
    setProtocol(selected.protocol);
    setEnabled(selected.enabledModels);
    setKeyEdit(UNTOUCHED_KEY);
    /*
      **只在换档时清，读回一份新设置时不清。** 拉回来的那张列表是**那一档的**——它是
      拿那一档的地址和 key 探出来的，后端也是按档存的。留着它，作者换到 B 之后看见的
      还是 A 的模型名，勾几个保存下去，B 的启用池里就有了它根本没有的模型。

      保存之后重新读那一下不能清：作者刚拉完、勾完、按了保存，列表在这一下消失等于
      让他再拉一次。
    */
    if (changedProfile) {
      setFetched(null);
      setAdded([]);
      setManual("");
      setFetching({ state: "idle" });
    }
  }, [load, selected, editable]);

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

  /*
    「看」状态下作数的只有拿**存着的那个地址**探出来的结果（见 `Fetching` 上面那段）。编辑时
    照旧：探的就是框里那个地址，探回来就显示。
  */
  const applies = (from: string, via: ProviderProtocol) =>
    editable || (from === selected?.baseUrl && via === selected?.protocol);
  const pulled = fetched !== null && applies(fetched.from, fetched.via) ? fetched.models : null;
  const pullFailure =
    fetching.state === "failed" && applies(fetching.from, fetching.via) ? fetching.reason : null;

  /*
    这一次发出去的协议、屏幕上那两颗切换停在哪，**也只问 `editable`**：「看」的时候是存着的那一种，「编辑」里是草稿。
    和地址同一个口径——锁着只管得住作者的手，管不住发出去的东西。
  */
  const protocolFor = (profile: ProviderProfile) => (editable ? protocol : profile.protocol);

  // 候选来自**选中那一档**的 `availableModels`。顶层那一份没有了，也不该有：
  // 它当年是从「当前那一档」投影出来的，多档同时启用之后那个投影根本没有对应物。
  const pool = modelPool(pulled ?? selected?.availableModels ?? [], enabled, added);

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
    if (selected === null) return;
    /*
      「看」状态下拿**存着的**地址去探，key 发 `null`（用存着的那把）。框锁着，框里那一格
      本来也该等于存着的——但这里不靠「应该相等」：发什么只由 `editable` 决定，和保存那条路
      同一个口径。
    */
    const from = editable ? baseUrl : selected.baseUrl;
    const via = protocolFor(selected);
    setFetching({ state: "loading" });
    setNotice(null);
    const result = await fetchProviderModels({
      /*
        **探哪一档，写明白。** 这条 POST 和保存共用一个请求体，后端会把探回来的列表
        存进 `profileId` 那一档。缺省的那条回退（「当前那一档」）已经没有了，缺了直接
        422；而在它还在的时候，漏发这一位的后果是最难查的一种——**探回来的模型列表被
        存进了另一个档案**，屏幕上一切正常。
      */
      profileId: selected.id,
      baseUrl: from,
      // 换了地址、又没重填 key，这里发的是 `""`：别拿上一个服务商的密钥去连这一个。
      // 「存着的地址」是**选中那一档的**——拿 `profiles[0]` 或任何别档的地址来比，
      // 作者改的是 B 的地址，比出来「没变」，于是 A 的 key 被原样发去连 B 家。
      apiKey: editable ? apiKeyForProvider(keyEdit, baseUrl, selected.baseUrl) : null,
      enabledModels: enabled,
      // **不是从 `apiKey` 推出来的。** `apiKey: null` 的意思是「没碰那个框」，
      // 「无需 key」是另一件事，只能由这一位单独说（合同 §8.1）。
      keyless,
      // 按哪种协议去问：「编辑」里切过去还没存的，就按草稿那一种（作者切成 Anthropic 再拉，问的得是 Anthropic 那一套）。
      protocol: via,
    });
    if (result.ok) {
      setFetched({ models: result.models, from, via });
      setFetching({ state: "idle" });
      return;
    }
    setFetching({ state: "failed", reason: result.reason, from, via });
  };

  /*
    启用 / 停用一档。**这才是这个列表里唯一发请求的动作。**

    和「我现在编辑的是哪一档」是两件完全不同的事，界面上也是两个控件：点那一行 =
    我在编辑它（纯前端，一个请求都不发）；扳那个开关 = 它算不算数（发这条 PUT）。
    接到同一个处理函数上，作者只是想看看 B 里配了什么，B 就被启用了——或者更糟，
    他点回 A 的时候把 B 停用了。

    **只发 `{enabled}`，不发这一档的任何内容**：停用不是删除的温和版，`baseUrl`、
    key、勾上的模型必须一字不差地留着（合同 §4）。这条路上尤其不许顺手清一次
    `enabledModels`——那会把作者只是「先停一会儿」的一档清成空的，而启用回来时他看到
    的是一档什么都没勾的配置。

    成功之后重新读**共用的那一份**：右下角那个「这本书用哪个模型」订阅的就是它，
    `models[]` 会跟着这一档的启用状态涨落，不刷新页面。这里没有第二条通往选择器的
    路：不许在选择器那边补轮询、补定时器、补 `focus` 重读，也不许拿 `key` 把它整个
    重挂一遍。
  */
  const toggleEnabled = async (profileId: string, next: boolean) => {
    if (switching) return;
    setSwitching(true);
    setProfileFailure(null);
    const result = await setProviderProfileEnabled(profileId, next);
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

    建完把编辑焦点挪过去：**那一步是纯前端的**（`setShown`），不再是从前那次
    「再切一次」——active 指针没有了，也没有第二个请求。少这一句，作者点了「新建档案」
    之后屏幕上多出一行，而他编辑的还是原来那一档，接着他填的地址和 key 全写进了旧的
    那一档。

    **挪过去落在「编辑」，不是「看」**（作者 2026-10-04：「新建或编辑档案的时候可以修改
    BASE url和API key」）。新的一档地址和 key 都是空的，落进「看」，作者得先找到「编辑档案」
    才填得进第一个字。之后按「取消」，这一档**留着**：自动删要发一次删除，作者没要。

    **新建那一档默认是启用的**：后端 `normalize_user_settings()` 给新档案的 `enabled`
    就是 `True`。这一侧不补一次 `PUT .../enabled`——补了就是两处各说一次「新档案算不算
    数」，改了一处另一处不知道。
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
      setShown({ id: draft.id, mode: "edit" });
      await reloadModelSettings();
    } else {
      setProfileFailure(result.failure.detail);
    }
    setSwitching(false);
  };

  /*
    删掉一档。

    ~~删的是正在编辑的那一档时，`editing` 自己退到 `profiles[0]`，这里不补一句
    `setEditingId(...)`。~~ —— 那条退路 2026-10-04 撤了（见 `shown` 上面那段）。删掉正在看
    的那一档，回到**谁都没选**：详情收起来，不替作者挑下一档。

    这里把 `shown` 清成 `null`，而不只靠「找不到那个 id 就是 `null`」：留着一个指向已删档案
    的 id，哪天同一个 id 又被读回来（另一个窗口建了一档、拿到了同一个 `profile-N`），详情会
    自己弹出来，还带着上一档留下的「编辑」。只清**被删的那一档**：路上作者已经换去看别档的
    话，不跟着收。

    「至少要留一个档案」那条规则**不在这一侧复制**：按钮不按剩几档去禁用，失败时把
    后端那句话原样显示。复制一份，规则改了这边不知道，作者看到的是两个不一致的说法。
  */
  const remove = async (profileId: string) => {
    if (switching) return;
    setSwitching(true);
    setProfileFailure(null);
    const result = await deleteProviderProfile(profileId);
    if (result.ok) {
      setShown((current) => (current?.id === profileId ? null : current));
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
    「编辑档案」：地址、key、无需 key 解锁。**这一步什么都不重来**——「看」的时候那几格改不了，
    草稿本来就等于存着的；丢草稿只有「取消」那一处做（见下面）。两处都做的话，「取消」漏丢
    草稿这件事就再也看不出来：下一次点「编辑档案」又悄悄洗干净了。
  */
  const startEdit = () => {
    if (selected === null) return;
    setShown({ id: selected.id, mode: "edit" });
  };

  /*
    「取消」：丢掉地址 / 协议 / key 的草稿，回到「看」。

    **只丢这三样。** 模型的勾选在「看」里也能改，它不是「编辑」专有的草稿，取消编辑不该把作者
    刚勾的那几个一起抹掉。拿草稿地址探回来的那张列表不用在这里收：「看」只认拿存着的地址探的
    那一份（`applies`）。
  */
  const cancelEdit = () => {
    if (selected === null) return;
    setBaseUrl(selected.baseUrl);
    setProtocol(selected.protocol);
    setKeyEdit(UNTOUCHED_KEY);
    setShown({ id: selected.id, mode: "view" });
  };

  /*
    `keylessNow` 是这一次要写下去的那一位；不给就沿用**后端说的**那一位。

    「无需 key」的勾选框走的就是这条路：勾一下等于保存一次。**这一侧不留一份「我以为
    的 keyless」**——勾上去之后屏幕上那个勾来自重新读回来的 `profiles[].keyless`，
    没写成功就不会变。做成本地状态的话，一次失败的保存会留下一个勾着的框和一档仍然
    需要 key 的档案。

    `then` 是存成功之后这一档落在哪：「保存」按钮那一路回到「看」，地址 / key 重新锁上
    （作者 2026-10-04 的口径）；「无需 key」那一路（`"stay"`）留在原地——那个勾只在「编辑」
    里按得动，勾一下就被弹回「看」，作者还没填的地址就得再点一次「编辑档案」才填得进。
  */
  const save = async (keylessNow: boolean = keyless, then: "view" | "stay" = "view") => {
    if (saving || switching || selected === null) return;
    const savedId = selected.id;
    /*
      按下「保存」那一刻是「看」还是「编辑」（就是那一个状态对象）。存完回到「看」**只在它还是这一个的时候**：路上作者自己
      动过（「已保存。」刚出来就点了「编辑档案」、点了「取消」、换了一档），那是作者后来的意思，晚到的这一下不许盖回去。
    */
    const startedFrom = shown;
    savingFromEdit.current = editable ? savedId : null;
    setSaving(true);
    stopDismissal();
    setNotice(null);
    setProfileFailure(null);
    const result = await saveProvider({
      // 写**选中的那一档**，按 id。这一位是必填的：后端那条「缺省就写当前那一档」
      // 的回退连同 active 指针一起没了，缺了直接 422。
      profileId: savedId,
      /*
        **「看」状态下发存着的原值，不是框里的。** 这时候的「保存」只存模型那一部分；地址
        那一格锁着，可「锁着」只管得住作者的手，管不住发出去的东西——哪天那一格的草稿
        没跟上（读回来晚了一拍、换档那一下没重来），发出去的就是一个空地址，后端照单写下，
        地址没了、跟着地址走的那把 key 也一起被清掉。
      */
      baseUrl: editable ? baseUrl : selected.baseUrl,
      // 同一条规则。存下来的那把 key 是和地址绑在一起的：地址换了还留着它，
      // 之后**每一次**对话都会拿着上一个服务商的密钥去连新的那个。
      //
      // 「存着的地址」必须是**这一档的**。换成 `profiles[0].baseUrl`，作者编辑第二档、
      // 把地址改成另一家，比出来「和第一档一样，没变」，于是这一档已存的那把 key 被
      // 当成没换服务商原样留着——下一次对话就拿着它去连新的那一家。
      //
      // 「看」状态下是 `null`（没碰过，用存着的那把），和上面的地址同一个理由。
      apiKey: editable ? apiKeyForProvider(keyEdit, baseUrl, selected.baseUrl) : null,
      enabledModels: enabled,
      /*
        **每一次保存都要把这一位原样带上。** 缺省或漏发一次，后端就会按 `false`
        处理，一档本来「无需 key」的档案会在作者只是改了个模型勾选之后被悄悄翻回
        「需要 key」——而界面上什么都不会变（合同 §3）。
      */
      keyless: keylessNow,
      // 「看」状态下是存着的那一种，和地址同一个理由（`protocolFor`）。
      protocol: protocolFor(selected),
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
      /*
        **读回来之后**才锁：先锁的话，有一拍框里还是作者刚敲的草稿（key 框里是明文），而它
        已经是「看」的样子了。读回来那一下草稿跟着重来（`seeded`），再落回「看」。

        只放回**存的那一档**：路上作者点去看了别档、或者新建了一档（落在「编辑」），那一档
        不归这次保存管。
      */
      if (then === "view") {
        setShown((current) =>
          current === startedFrom && current?.id === savedId && current.mode === "edit" ? { id: savedId, mode: "view" } : current,
        );
      }
    } else {
      setNotice({ kind: "failed", detail: result.failure.detail });
    }
    savingFromEdit.current = null;
    setSaving(false);
  };

  return (
    <div className="space-y-5">
      {loadFailure !== null && (
        <p role="status" className="rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          读不到当前设置：{loadFailure}
        </p>
      )}

      {/*
        档案列表。**读到设置就出现，哪怕一档都没有。**

        这里原来是「`profiles` 为空就整段不画」，理由是老后端不认识那几条路由，画出来
        等于让作者去点一个会 404 的按钮。这一版必须改：`_profile_list()` 在**全新安装**
        上就返回 `[]`（配置文件还不存在），而 `profileId` 现在是必填的——整段不画的话，
        作者手里既没有「新建档案」可点，「保存」也永远发不出去，一个刚装好的作品打开
        设置面板是条死路。所以空的时候画一句话加那颗按钮，而不是什么都不说。
      */}
      {load !== null && (
        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-[13px] font-medium text-(color:--c-3f3934)">服务商档案</span>
            <button
              type="button"
              onClick={() => void create()}
              disabled={switching}
              className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
            >
              <Glyph name="plus" />
              新建档案
            </button>
          </div>

          {profileFailure !== null && (
            /* 一个定时器都没有：这一句留着，直到作者再动一次。 */
            <p role="status" className="mb-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
              {profileFailure}
            </p>
          )}

          {load.profiles.length === 0 && (
            <p className="text-[13px] leading-5 text-(color:--c-a1968b)">{NO_PROFILES_YET}</p>
          )}

          <ul aria-label="服务商档案" className="space-y-1">
            {load.profiles.map((profile) => (
              <li
                key={profile.id}
                className={`rounded-lg px-2 py-1.5 ${profile.id === selected?.id ? "bg-(color:--c-f2ede6)" : "hover:bg-(color:--c-f5f1eb)"}`}
              >
                <div className="flex items-center gap-2">
                  {/*
                    **这一行上有两个控件，管的是两件事，谁也别接谁的处理函数。**

                    开关 = 这一档算不算数（发 `PUT .../enabled`）。
                    单选 = 我现在看的是哪一档（**一个请求都不发**）。

                    合成一个的诱惑很大——「点一行就用它」看着更顺手。但那样作者想看一眼
                    B 里配了什么，B 就被启用了；他再点回 A，B 又被停用。多档同时启用是
                    这一版的全部意义，而「看一眼」不该有副作用。
                  */}
                  <input
                    type="checkbox"
                    checked={profile.enabled}
                    onChange={(event) => void toggleEnabled(profile.id, event.target.checked)}
                    disabled={switching}
                    /* 和「改名」「删除」同一条规矩：名字进可及名，不做成一排都叫「启用」。 */
                    aria-label={`启用档案「${profile.name}」`}
                    className="shrink-0"
                  />
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-(color:--c-3f3934)">
                    <input
                      type="radio"
                      /*
                        **一组单选，不是一排「编辑」按钮。** 「我现在看的是哪一档」是
                        一个单选的事实，作者一眼要能看出来；一排长得一样的按钮只能靠位置
                        认。换一行不带草稿：下面那些框跟着新的一档重来（见上面 `seeded`）。

                        **点一行落在「看」**，哪怕上一档正开着「编辑」：作者点的是「我要看
                        这一档」，不是「我要改这一档」——改要再按一次「编辑档案」。

                        **`disabled` 里没有 `switching`**：这一下不发请求，也就不会和在
                        路上的那一条撞车。锁上反而是错的——一次失败的停用会把整个列表冻
                        住，作者连换去看看别档都不行。
                      */
                      name="provider-profile"
                      checked={profile.id === selected?.id}
                      onChange={() => setShown({ id: profile.id, mode: "view" })}
                    />
                    <span className="truncate">{profile.name}</span>
                  </label>
                  {/*
                    这一档说哪种协议的小标：一个图标，和这一行字等高（作者 2026-10-05：「带一个小标 claude 的那个 * 号，
                    OPENAI 兼容是 GPT 那个 icon」）。~~只给 Anthropic 挂一个写着字的小标，「OpenAI 兼容」不挂~~——作者看了要
                    两种都挂、换成图标：一个图标不占地方，「每行都挂等于每行都不挂」那条顾虑说的是一行字的宽度。

                    **摆在 `<label>` 外面**：名字（`sr-only` 那几个字、`title`）放进去会并进单选钮的名字，读屏念成「某某
                    档案 Anthropic」，按名字认档案的地方也跟着认不出来。图标本身 `aria-hidden`，读屏听到的是那几个字。
                  */}
                  <span
                    title={PROTOCOL_LABELS[profile.protocol]}
                    className="inline-flex shrink-0 items-center text-[13px] text-(color:--c-3f3934)"
                  >
                    <ProtocolIcon protocol={profile.protocol} />
                    <span className="sr-only">{PROTOCOL_LABELS[profile.protocol]}</span>
                  </span>
                  {renaming !== profile.id && (
                    <button
                      type="button"
                      onClick={() => startRename(profile.id, profile.name)}
                      disabled={switching}
                      /* 和「删除」同一条规矩：名字进可及名，不做成一排都叫「改名」。 */
                      aria-label={`给档案「${profile.name}」改名`}
                      className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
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
                    className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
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
                      className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[13px] text-(color:--c-3f3934) outline-none"
                    />
                    <button
                      type="submit"
                      disabled={switching}
                      aria-label={`保存档案「${profile.name}」的新名字`}
                      className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenaming(null)}
                      aria-label={`放弃给档案「${profile.name}」改名`}
                      className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-(color:--c-8a8078) transition hover:text-(color:--c-5c554e)"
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

      {/*
        下面这一块是**选中那一档的详情**，和上面的列表分开放（作者 2026-10-04：「隔离开档案item和
        下面的BASE URL、API key和模型列表」）。谁都没选就整块不画——不画一块空的，也不画第一档的。

        顶上写明是哪一档：列表滚走、或者作者盯着下面的框看的时候，「我改的是谁」得在这一块里
        自己看得见，不能只靠上面那个单选点。
      */}
      {selected !== null && (
        <section
          aria-labelledby={detailTitleId}
          className="space-y-5 rounded-lg border border-(color:--c-e1d8ce) bg-white p-4"
        >
          {/* 最小高度按「编辑档案」那颗按钮定：「编辑」里那颗换成一个小标记，顶行不变矮，下面不跟着跳。 */}
          <div className="flex min-h-8 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <span id={detailTitleId} className="truncate text-[13px] font-medium text-(color:--c-3f3934)">
                档案「{selected.name}」
              </span>
              {editable && (
                <span className="shrink-0 rounded-md bg-(color:--c-f2ede6) px-1.5 py-0.5 text-[11px] text-(color:--c-8a8078)">
                  编辑中
                </span>
              )}
            </div>
            {!editable && (
              <button
                type="button"
                onClick={startEdit}
                className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
              >
                编辑档案
              </button>
            )}
          </div>

          {/*
            协议摆在地址上面：先定说哪种话，再填往哪儿说——两种协议的地址长得不一样（Base URL 那一格的空态示例跟着它换）。
            ~~下面还有一句两种地址长什么样的提示~~ —— 作者 2026-10-05 要删掉，见 `panel.ts` 的 `baseUrlPlaceholder` 上面。

            **两颗切换，不是下拉**：一共两种，摊开来一眼就看见另一种是什么、现在是哪一种；下拉得点开才知道还有
            第二种。底下是一组原生单选，键盘左右键照常切。「看」的时候锁着（同地址 / key），停在存着的那一种。
          */}
          <Field label="协议">
            <div
              role="radiogroup"
              aria-label="协议"
              className={`inline-flex rounded-lg p-0.5 ${editable ? "bg-(color:--c-ece5dc)" : "bg-(color:--c-f2ede6)"}`}
            >
              {PROVIDER_PROTOCOLS.map((value) => {
                const on = protocolFor(selected) === value;
                const tone = on
                  ? editable
                    ? "bg-white text-(color:--c-3f3934) shadow-sm"
                    : "bg-(color:--c-e5ddd2) text-(color:--c-6d635a)"
                  : editable
                    ? "text-(color:--c-8a8078) hover:text-(color:--c-5c554e)"
                    : "text-(color:--c-b5aca2)";
                return (
                  <label
                    key={value}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] transition has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-(color:--c-172c2a) ${tone} ${editable ? "cursor-pointer" : "cursor-not-allowed"}`}
                  >
                    <input
                      type="radio"
                      name={protocolGroup}
                      value={value}
                      checked={on}
                      disabled={!editable}
                      onChange={() => setProtocol(value)}
                      className="sr-only"
                    />
                    {/*
                      字前面带同一个图标（档案那一行的小标也是它）。`aria-hidden`、不带 `<title>`：单选钮的名字照旧只有后面
                      那几个字。没选中的那一颗压淡一点（怎么压见 `ProtocolIcon` 的 `muted`）。
                    */}
                    <ProtocolIcon protocol={value} muted={!on} />
                    {PROTOCOL_LABELS[value]}
                  </label>
                );
              })}
            </div>
          </Field>

          <Field label="Base URL">
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={baseUrlPlaceholder(protocolFor(selected))}
              /*
                「看」的时候锁着：看得见存着的地址，改不了（作者 2026-10-04：「BASE URL、API KEY是
                disabled field状态」）。锁着的字压暗一档但还读得清——要看的就是它。
              */
              disabled={!editable}
              aria-label="Base URL"
              className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2) disabled:cursor-not-allowed disabled:bg-(color:--c-f2ede6) disabled:text-(color:--c-6d635a)"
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
                「看」的时候也是这样表示——锁着的框照样只有 placeholder，没有 value。
              */
              placeholder={keyPlaceholder(selected.apiKey.configured, keyless)}
              /*
                两道锁，管的是两件事：「看」的时候锁着（和 Base URL 一样）；勾了「无需 key」
                就填不进去。后一道**不是把框藏起来**：藏掉之后作者看不出这一档为什么不用填，
                取消勾选时那一格又凭空冒出来。留在原地、锁上、并在 placeholder 里说清楚保存时
                会发生什么。
              */
              disabled={!editable || keyless}
              aria-label="API key"
              autoComplete="off"
              className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2) disabled:cursor-not-allowed disabled:bg-(color:--c-f2ede6) disabled:text-(color:--c-a1968b)"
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

              2026-10-04 起它和地址、key 一起只在「编辑」里按得动；勾完**留在「编辑」**
              （`save(…, "stay")`），不像「保存」按钮那样回到「看」——理由在 `save()` 上面。
            */}
            <label className="mt-2 flex items-center gap-2 text-[13px] text-(color:--c-5c554e)">
              <input
                type="checkbox"
                checked={keyless}
                disabled={!editable || saving || switching}
                onChange={(event) => void save(event.target.checked, "stay")}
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
              // 比的是**选中那一档**存着的地址。拿 `profiles[0]` 去比，作者在第二档上换了
              // 服务商，这句话不出现，而保存时那把 key 照样被清掉——他事后才发现。
              selected.baseUrl,
              selected.apiKey.configured,
            ) && (
              <p role="status" className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
                {OTHER_PROVIDER_KEY_NOTE}
              </p>
            )}
          </Field>

          {/*
            模型这一块**「看」和「编辑」都能改**（作者 2026-10-04：「点击现有档案的时候，模型列表
            可以编辑」）：勾选、手填、从服务拉取都不跟着锁。「看」的时候拉取用的是存着的地址和
            key（见 `pull()`）。
          */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-(color:--c-3f3934)">启用哪些模型</span>
              <button
                type="button"
                onClick={() => void pull()}
                disabled={fetching.state === "loading"}
                className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
              >
                {fetching.state === "loading" ? "正在获取…" : "获取模型列表"}
              </button>
            </div>

            {pullFailure !== null && (
              /* 服务端那句话**原样**显示。这一侧不改写、不补充、不换成更委婉的说法。 */
              <p role="status" className="mb-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
                {pullFailure}
              </p>
            )}

            {pool.length === 0 ? (
              <p className="text-[13px] leading-5 text-(color:--c-a1968b)">
                还没有可勾选的模型。可以「获取模型列表」，也可以直接在下面填一个模型名。
              </p>
            ) : (
              <ul aria-label="启用哪些模型" className="space-y-1">
                {pool.map((name) => (
                  <li key={name}>
                    <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-(color:--c-3f3934) hover:bg-(color:--c-f5f1eb)">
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
                  // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
                  if (imeComposing(event)) return;
                  if (event.key === "Enter") addManual();
                }}
                placeholder="手动添加模型名"
                aria-label="手动添加模型名"
                className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
              />
              <button
                type="button"
                onClick={addManual}
                className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
              >
                <Glyph name="plus" />
                添加
              </button>
            </div>
          </div>

          {/*
            每个模型的上下文窗口设置（单 33 第一步）：挨着勾模型那一块，说的是同一批模型；每一行自己保存，不跟下面那颗「保存」走（`ContextWindowSection`）。
            列的是存下来的那几个（`selected`，不是草稿 `enabled`）。
          */}
          {load !== null && <ContextWindowSection profile={selected} models={load.models} />}

          <div className="flex items-center justify-between gap-3 border-t border-(color:--c-e1d8ce) pt-4">
            {/*
              一个槽，两种去留。成功那句几秒后自己撤掉，失败那句**留着**：一句会消失
              的报错，作者回头看到的是一块空白，他会把它读成「存上了」。
            */}
            {notice === null ? (
              <span />
            ) : (
              <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
                {notice.kind === "saved" ? "已保存。" : `没能保存：${notice.detail}`}
              </p>
            )}
            <div className="flex shrink-0 items-center gap-2">
              {/*
                「取消」只在「编辑」里有，挨着「保存」：两颗说的是同一件事的两个收尾——这一轮
                地址 / key 的改动要还是不要。存的路上按不动：那一下谁先落地说不准，作者看到的
                可能是「取消」了、磁盘上却存进去了。
              */}
              {editable && (
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={saving}
                  className="rounded-lg px-3 py-2 text-[13px] text-(color:--c-8a8078) transition hover:text-(color:--c-5c554e) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving}
                className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
              >
                保存
              </button>
            </div>
          </div>
        </section>
      )}

      {/*
        ~~三样模型各管什么~~ 两样：对话模型（不在设置框里选，协作框底栏的 `AgentPicker`，这里只说一句）、索引层（下面那一节）。~~向量检索那一段（嵌入模型 +
        那本书的向量索引，`EmbeddingSection`）、主页上换成的那一句（`BOOK_BOUND_ON_HOME`）~~：作者 10-26 定删掉嵌入模型（第 2f 步），删完这一页只剩对话模型
        和索引层两节。正文模型那一节（作者 10-26，调研第 2 步）加在两节中间，又是三样。
      */}
      <div className="border-t border-(color:--c-e1d8ce) pt-4">
        <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">对话模型</div>
        <p className="text-[12px] leading-5 text-(color:--c-a09585)">{CHAT_MODEL_PURPOSE}</p>
      </div>
      {/*
        正文模型（作者 10-26，调研第 2 步）：跟人走，主页上和书里一个样子（`WriterSection`）。挨着对话模型：写正文是对话那一轮里的一步，不选就是它写。
      */}
      <WriterSection />
      {/*
        索引层（作者 10-26，单子 1c）：索引模型跟人走（全局设置），主页上也能选；进度和翻看跟书走，主页上只说一句什么时候能看（`IndexSection`）。
      */}
      <IndexSection scope={scope} onLeave={onLeave} />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{label}</div>
      {children}
    </div>
  );
}
