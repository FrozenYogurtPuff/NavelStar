import type { MaskedApiKey, ProviderProfile, ReasoningEffort } from "../api/settings";

/**
 * 设置面板的判断，一条 React 都不含。
 *
 * 和 `history/versions.ts` 分家的理由相同：界面点得动、判断验不动。「没碰输入框
 * 时该发什么」「启用池该由哪几份并出来」「那句常驻说明怎么写」都是能单独钉住的
 * 事实，混进组件里之后唯一的验证方式就是点一遍界面——而那种测试问的是渲染。
 */

/** 模态框的标题，也是入口按钮上的那四个字——两处必须是同一份。 */
export const SETTINGS_TITLE = "项目设置";

/** 左侧分类。**由数组驱动**：加一项是加数据，不是改结构（design 8.7）。 */
export type SettingsCategoryId = "model";

export type SettingsCategory = { id: SettingsCategoryId; label: string };

/**
 * 第一版只有一项。
 *
 * **不预置灰掉的「外观 / 导出」占位。** 一个点不开的分类在作者眼里不是「以后会
 * 有」，是「这里坏了」——空分类比没有分类更像 bug（design 8.7）。
 */
export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [{ id: "model", label: "模型" }];

/**
 * key 输入框的状态。
 *
 * 「有没有被碰过」是一个**独立于内容**的事实，不能从「输入框是不是空的」推出来：
 * 空输入框既可能是「作者没管它」（要保持不变），也可能是「作者把它清空了」
 * （要显式清除）。两者发出去的东西不一样，所以这里记的是有没有碰过。
 */
export type KeyEdit = { touched: false } | { touched: true; value: string };

export const UNTOUCHED_KEY: KeyEdit = { touched: false };

/**
 * 这一次 PUT 该把 `apiKey` 发成什么（后端 `settings.py:104` 的三态）。
 *
 * - 没碰过 → `null` → 后端保持已存的那一份不变。
 * - 碰过、空串 → `""` → 显式清除。
 * - 碰过、非空 → 覆盖。
 *
 * **绝不能把 `hint` 当成「当前值」回填进输入框再原样发回来**：那会把遮蔽串
 * `…f4a2` 当成真 key 存进配置文件，而界面上一切看起来都正常——下一次对话才会
 * 以一句 401 的形式露出来，而那时没人会想到是设置面板把 key 吃掉了。
 */
export function apiKeyForSave(edit: KeyEdit): string | null {
  return edit.touched ? edit.value : null;
}

/**
 * 输入框里的 Base URL 已经和**读回来的那一份**不一样了。
 *
 * 比的是「读回来的那一份」而不是「上一次渲染的那一份」：作者在框里敲字的过程中
 * 每一帧都在变，但那不叫换了服务商；换没换，只有和服务端存着的那一份比才知道。
 * `null` ＝ 还没读到，那时什么都不知道，一律当没换。
 */
export function baseUrlChanged(typed: string, stored: string | null): boolean {
  return stored !== null && typed !== stored;
}

/**
 * 发给服务商那两条路（拉列表 / 保存）时，`apiKey` 该是什么。
 *
 * 比 `apiKeyForSave` 多问一件事：**Base URL 换了没有。**
 *
 * 换了、而 key 输入框没被碰过，发的是 `""` 而不是 `null`。两者在界面上都是「作者
 * 没动那个框」，发出去必须不一样：`null` 的意思是「用已存的那把」，而已存的那把
 * 是**上一个服务商的**——照 `null` 发出去，本机后端会拿着 A 家的密钥去连 B 家，
 * 而 B 家在自己的日志里就收到了 A 家的密钥。作者做的事只是改了个地址。
 *
 * `""` 的意思是「这一次别用已存的那把」。它落到保存上就是把那把 key 清掉——本来
 * 也该清：它跟着上一个地址走，留着只会在下一次被再发一遍。面板上那句
 * `OTHER_PROVIDER_KEY_NOTE` 就是为这件事写的，两者必须同时在。
 */
export function apiKeyForProvider(edit: KeyEdit, typed: string, stored: string | null): string | null {
  if (edit.touched) return apiKeyForSave(edit);
  return baseUrlChanged(typed, stored) ? "" : apiKeyForSave(edit);
}

/**
 * Base URL 换了、key 还没重填时，面板上**一直**挂着的那句话。
 *
 * 不做成 toast、不做成一闪而过的东西：作者可能先改地址、去别处翻一遍新 key、
 * 几分钟后才回来。一句只出现两秒的提示，在他回来的时候什么都不剩，而屏幕上
 * 「已配置 · …cdef」还挂在那儿——他会以为 key 是好的。
 */
export const OTHER_PROVIDER_KEY_NOTE =
  "Base URL 变了。已存的那把 key 是上一个服务商的——保存时会把它清掉，不会拿去连新地址。请填一把这个服务商的 key。";

/** 那句话现在该不该在。没存过 key 就没什么可警告的，那时不写。 */
export function showsOtherProviderKeyNote(
  edit: KeyEdit,
  typed: string,
  stored: string | null,
  configured: boolean,
): boolean {
  return !edit.touched && configured && baseUrlChanged(typed, stored);
}

/**
 * 「这一档不需要 key」这件事，作者在屏幕上看到的那几个字。
 *
 * **只有这一份。** 勾选框的标签、key 那一栏的状态说明、输入框里的空态提示，三处
 * 说的是同一件事，写三遍就会有一天只改到其中两遍——而它们挨在一起，作者一眼就看见
 * 两种说法。
 *
 * 它对应的是后端那个**落盘的** `keyless`，不是一次渲染的临时勾选（合同 §2）。
 */
export const KEY_NOT_NEEDED = "无需 key";

/**
 * key 的状态说明。**只用遮蔽串，永远不碰明文**——前端根本没有拿到明文的路。
 *
 * **这一版界面上不显示它**（作者说「不需要在这里显示」，换成了输入框里的圆点占位，
 * 见 `keyPlaceholder`）。留着的理由和后端那个 `hint` 字段一样：它是前端这一侧唯一
 * 把「回显只能是遮蔽串」这条契约写成代码的地方，「这一版不显示」不等于「不要了」。
 *
 * 「无需」排在最前面，**先于 `configured`**：一档 keyless 的档案磁盘上可能还留着
 * 一把旧 key（作者手工写进配置文件的），后端读模型列表时不会发它，这里也不该把它
 * 说成「已配置」——说了，作者就会以为那把 key 还在被用。
 *
 * **注意这个函数今天一个像素都渲染不到屏幕上**（全仓引用只有 `panel.test.ts`）。
 * 「无需」这一态真正落在作者眼前的地方是 `keyPlaceholder` 和那个勾选框——只往这里
 * 加一个分支是**静默的空改**：测试能绿，界面一个字不变。
 */
export function keyStatusLabel(key: MaskedApiKey, keyless: boolean): string {
  if (keyless) return KEY_NOT_NEEDED;
  if (!key.configured) return "未配置";
  return key.hint === null ? "已配置" : `已配置 · ${key.hint}`;
}

/**
 * 已配置时，key 输入框里那串**只是形状**的圆点。
 *
 * 两件必须一起成立、少一件这个占位就从「看得见的状态」变成事故的事：
 *
 * 1. **它是 `placeholder`，不是 `value`。** 一个「看起来已经填好了」的输入框，作者
 *    按下保存就会把这串圆点当成真 key 存回配置文件——界面上一切正常，下一轮对话才
 *    以一句 401 露出来。`apiKeyForSave` 那条三态说的是同一件事：没碰过就发 `null`。
 * 2. **个数写死，和真 key 的长度无关。** 长度本身也是信息：照着长度画，屏幕上就多
 *    了一条关于那把 key 的事实，而前端连它有多长都不该知道。
 */
export const KEY_CONFIGURED_PLACEHOLDER = "••••••";

/** 没配过 key 时输入框里那句空态提示。 */
export const KEY_EMPTY_PLACEHOLDER = "留空则不改动已存的那一份";

/**
 * 勾了「无需 key」之后那一格里写什么。
 *
 * **绝不能是圆点。** 那一格此刻是 `disabled` 的，作者填不进东西；再画上一串圆点，
 * 屏幕上就同时说着「这儿有一把 key」和「这儿不需要 key」，而他能做的只有猜。
 * 后半句是这次勾选**真正会发生的事**（合同 §7：`keyless:true` 无条件把磁盘上那一份
 * 写成空串）——不说，作者会以为只是「这次不发」，取消勾选就能拿回来。
 */
export const KEY_NOT_NEEDED_PLACEHOLDER = `${KEY_NOT_NEEDED}——保存时会清掉已存的那一份`;

/**
 * key 输入框的 placeholder。**只看两个布尔**——它拿不到、也不该拿到真 key 的任何
 * 一部分。
 *
 * `keyless` 排在前面：一档 keyless 的档案磁盘上可能还留着一把旧 key（作者手工写进
 * 配置文件的），后端读模型列表时不会发它——这一格也就不该画出「已配置」那串圆点。
 *
 * **为什么是扩这一个函数，而不是另写一个三态的。** 上一版还有个 `keyStatusLabel`
 * 也在讲同一件事，但它一个像素都渲染不到屏幕上；再添第三个「讲 key 状态」的函数，
 * 下一个人改文案时改中哪一个全凭运气。作者看得见的那一格只有这里，所以三态必须
 * 全落在这里。代价是 `panel.test.ts` 那条 arity 守卫要跟着重写——重写的口径写在
 * 那条测试里。
 */
export function keyPlaceholder(configured: boolean, keyless: boolean): string {
  if (keyless) return KEY_NOT_NEEDED_PLACEHOLDER;
  return configured ? KEY_CONFIGURED_PLACEHOLDER : KEY_EMPTY_PLACEHOLDER;
}

/**
 * 「已保存。」在屏幕上待多久。
 *
 * **只管成功那一句。** 失败那句「没能保存：…」不走这条路，也不许走：一句自己消失
 * 的报错，作者回头看到的是一块空白，他会读成「存上了」。两条提示共用一个槽位，但
 * 它们的去留是两件事。
 */
export const SAVED_NOTICE_MS = 3000;

/**
 * 勾选启用池时列出来的候选。
 *
 * 三份并起来，顺序稳定、去重：拉回来的（`availableModels`）、已经勾上的
 * （`enabledModels`，可能是上一台机器上拉到、这次没拉的）、以及作者这次手填的。
 *
 * **已经勾上的那些必须在**：否则一次拉取失败就会让作者眼睁睁看着自己的选择从
 * 列表里消失，而配置文件里其实还在。
 */
export function modelPool(
  available: readonly string[],
  enabled: readonly string[],
  added: readonly string[],
): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];
  for (const name of [...available, ...enabled, ...added]) {
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    pool.push(name);
  }
  return pool;
}

/**
 * 落库的 effort 里，界面认得的那一档。
 *
 * SDK 有七档，后端收四档（多一个 `"none"`），**界面只出三档 + 「不指定」**
 * （design 8.5）：作者要的是「想深一点还是快一点」，七档只会让人停下来研究档位
 * 差别。认不出来的一律显示成「不指定」，而不是画一个空的下拉——包括后端允许、
 * 界面不出的 `"none"`。
 */
export function effortChoice(stored: string | null): ReasoningEffort | null {
  return stored === "low" || stored === "medium" || stored === "high" ? stored : null;
}

/** 下拉里「不指定」那一项的值。选中它发出去的是 `null`，不是这个字符串。 */
export const EFFORT_UNSPECIFIED = "";

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

/**
 * 思考深度下拉旁边那句**常驻**说明。
 *
 * 本来打算做的是「试出来不支持之后把控件标成『此模型不支持』」（design 8.5 原文）。
 * 那条被删了：后端那份记忆是个模块级 set，没有任何读路交到前端，作者永远看不见；
 * 而且判据是文本匹配，一次误判会把那个 `(baseUrl, model)` 的档位永久静默禁掉直到
 * 重启——**变灰本身也可能是误判变的**，补出口救不了这一条。
 *
 * 换成事先说明白。作者对着 GPT-4o 选「高」这件事仍然会发生，
 * 变的是他**当时就知道**那一档不会起作用，而不是以为起了作用。
 */
export const EFFORT_APPLIES_NOTE =
  "只有推理模型认这个档位（o 系列 / GPT-5 / R1 之类）；普通模型会忽略它。";

/**
 * 哪一半跟机器走、哪一半跟书走，以及 key 存在哪个文件。
 *
 * **这一版面板上不渲染它了**——作者连着三次要求删掉解释性文字，这是其中一段。
 * 代价记在这儿，不必下一个人重新猜：删掉之后，界面上**再没有**任何地方告诉作者
 * 「你的 key 是明文存在磁盘上的哪个文件里」。安全行为一个字没变（key 仍然只进
 * `0600` 的用户级配置文件、仍然不进作品包），少的是这条知情告知。这是作者自己的
 * 选择，不要当成遗漏补回去。
 *
 * 函数和 `configPath` 一起留着，理由和 `keyStatusLabel` 相同：这一版不显示 ≠ 它
 * 没用了。路径是后端给的，**不在这里拼**；字段还没到位时退到不写绝对路径的那一
 * 句，而不是猜一条出来——指错地方比不指更糟（design 8.2）。
 */
export function storageNote(configPath: string | null): string {
  const where =
    configPath === null ? "用户级配置文件" : `用户级配置文件（${configPath}）`;
  return (
    `Base URL、API key、启用哪些模型跟这台机器走，明文存在${where}；` +
    `这本书选中的模型与 thinking effort 跟这本书走，存在作品包里，换台机器打开还是它。`
  );
}

/**
 * 当前是哪一档。**按 id 找，找不到就是 `null`。**
 *
 * 特意**不**退到 `profiles[0]`：后端已经替我们退过一次了，而且退的时候会把
 * `activeProfileFallback` 置成 `true` 告诉我们（合同 §1）。这一侧再默默退第二次，
 * 「指针指向一个不存在的档案」就再也没有任何一处会显出来——界面会安安静静地画着
 * 第一档，而作者选的是别的那一档。
 *
 * 用 id 而不是下标：同一个 baseUrl 下的两个账号必须能共存，下标和 name 都不是身份
 * （合同 §2）。
 */
export function activeProfileOf(
  profiles: readonly ProviderProfile[],
  activeProfile: string | null,
): ProviderProfile | null {
  if (activeProfile === null) return null;
  return profiles.find((profile) => profile.id === activeProfile) ?? null;
}

/**
 * `activeProfileFallback` 为真时，当前档案那一行旁边挂着的那一句。
 *
 * 后端读到的 active id 在 `profiles` 里不存在，于是它自己挑了第一档
 * （合同 §1）。照着渲染而不说，作者看到的是「当前档案 = 第一档」，和他记得的选择
 * 对不上，他会以为是自己记错了。
 *
 * 一句话，常驻在那一行旁边，**不做成弹窗**：这不是一个需要他当场处理的事故，是一条
 * 「你看到的为什么和你记得的不一样」的解释，他随时回头看都该还在。
 */
export const ACTIVE_PROFILE_FALLBACK_NOTE = "原来钉着的那一档已经不在了，现在用的是这一档。";

/** 新建档案时那个默认名字。后端缺省也是这四个字（合同 §3）。 */
export const NEW_PROFILE_NAME = "新档案";

/**
 * 改名时把空名字挡回去的那一句。
 *
 * **前端这一道是真闸门，不是提示。** 后端也会拦（400「档案名称不能为空」），但那是
 * 兜底：一档名字被清空之后，作者在列表里只能靠位置去认它，而「按位置认档案」正是
 * 这一版要拔掉的东西——让它先飞到后端再弹回来，中间那一拍屏幕上就已经没有那一行的
 * 名字了。
 *
 * **只有这一道。** 不再给「保存」按钮加一个 `disabled={空名}`：两道等价的闸门
 * 拆掉任何一道另一道还挡着，判据 2 那条变异会假绿——而且作者点了没反应也不知道
 * 为什么。
 */
export const BLANK_PROFILE_NAME = "档案名不能是空的。";

/** 新建时前端自己拟的那一档。id 是身份，name 是作者看的那几个字，两者一起定。 */
export type DraftProfile = { id: string; name: string };

/**
 * 新建一档时用哪个 id、叫什么名字。
 *
 * **id 由前端拟、且和位置无关。** 后端的 `PUT /settings/provider` 见到一个不存在的
 * `profileId` 就当新建（合同 §3），所以这里必须先有一个不会撞上现有档案的 id。取
 * 「没被占用的最小那个 `profile-N`」而不是 `crypto.randomUUID()`：一来它是纯函数，
 * 同一份输入永远同一个输出，守卫能直接断言；二来 id 一旦写进磁盘就再也不动，随机
 * 与否对作者没有任何区别。
 *
 * **名字也去重，而且这件事是有分量的**：两档同名时，界面上那两行长得一模一样，
 * 作者点「删除」只能靠位置去认——而「按位置认」正是这一版要连根拔掉的东西。名字唯一
 * 之后，那一行才认得出、也才守得住。
 */
export function newProfile(profiles: readonly ProviderProfile[]): DraftProfile {
  const ids = new Set(profiles.map((profile) => profile.id));
  let n = 1;
  while (ids.has(`profile-${n}`)) n += 1;

  const names = new Set(profiles.map((profile) => profile.name));
  if (!names.has(NEW_PROFILE_NAME)) return { id: `profile-${n}`, name: NEW_PROFILE_NAME };
  let m = 2;
  while (names.has(`${NEW_PROFILE_NAME} ${m}`)) m += 1;
  return { id: `profile-${n}`, name: `${NEW_PROFILE_NAME} ${m}` };
}
