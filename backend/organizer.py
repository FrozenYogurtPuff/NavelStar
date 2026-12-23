"""后台整理器（作者 10-26：「0-3都做，添加一个整理模型，在设置里需要指定。整理出来的内容用户能翻看，但是目前仅只读即可，也要显示进度。」；发单之后又改名：「整理模型改名叫索引模型」「整理层改名叫索引层」）。

**名字**：作者看得到的字一律叫「索引」（设置里「索引模型」、「还没指定索引模型」、「已索引 N / M 章」）；代码里的名字、`organizer.sqlite3`、
`/organizer/*` 不跟着改，免得和向量索引（`derived/index.sqlite3`、`/search/index/*`）撞名。交给模型的说明和输入照旧说「整理」，那是给模型看的活计名。

方案见 `docs/调研-分层索引替换上下文检索-20261025.md` 第四、七节，这是第 1a 步：整理器本体、进度和只读接口（单子 order-be-step1a-organizer）。
前情提要和 `read_chapter` 接上它是 1b，界面是 1c；名字出现位置、未回收账、卷摘要是第 2 步——但第 2 步要用的原料（出场名字、埋下 / 回收的事）
在这里同一次调用一起抽出来，不另花额度。

**做什么**：开着的那本书，每章问一次「索引模型」（`settings.organizer_selection`；没指定就不整理，**不拿对话模型顶替**），交回摘要、关键事件
（带段号区间）、出场名字、这一章埋下 / 回收的事，存进 `derived/organizer.sqlite3`（`organizer_store`）。只写 `derived/`、不碰书，所以锁定、
只读锁定都不管它。说明在 `organizer_instructions.md`（每次现读）；输入是章标题、上一章的摘要（衔接用）、带段号的正文（每段行首 `[12] `，1 起，
~~`【12】`~~ 10-27 换成和 `read_chapter` 同一个写法 `agent_tools.mark_paragraph`；段号同 `read_chapter` 的 `_addressable_paragraphs`：一个换行一段，空行不算一段）。

**哪一章要整理**：有正文，而且没有整理记录，或者记录的 `text_hash`（整理时那一份正文的 sha256）和现在的正文对不上。改回原文（哈希又对上）
就不用再整理；还原历史以后对得上的照样算整理过（还原不删这个库，见 `history.restore_version`）。只看正文：改章名、挪位置不重整。

**防抖**（没有统一的写入钩子，靠轮询）：每 `POLL_SECONDS` 看一次书——库文件和 `-wal` 的（inode、修改时刻、大小）没变就用上一次读到的，变了才
重读全部章的正文、算哈希（`read_book`）。整理器自己记着每一章上一次看到的哈希和「看到它变了」的时刻；一章变了以后要连着
`DEBOUNCE_SECONDS`（3 分钟）没再变才排进来，中途又变就从头等。开书时头一回看到的章不知道什么时候改的，当作早就停了，不用等。

**顺序**：一次 `CONCURRENCY`（1）章，整理完一章接下一章；程序关了，下次开书接着来（哪些整理过记在库里）。先整理作者此刻在写的那一章前后——
「在写的那一章」是这一次开书以来最近一次看到正文变了的那一章：它前面 `FOCUS_BEFORE` 章到后面 `FOCUS_AFTER` 章按书序先来（前情提要往前倒着取，
前面几章最要紧），剩下的按书序补全。还没看到作者改过哪一章，就按书序从头来。

**出错**（照「出错说人话」那一套认 `code`，`run_errors.run_error_code`，认不出的再分「格式不对」和「别的」）：每一次都记进库（错在哪一份正文上、
第几次、打过码的那一行），记一行日志（只有章 id、code、次数和打码的那一行，没有正文）。
- 每错一次，下一次调用之前先退避：`BACKOFF_FIRST_SECONDS` 起、每连错一次翻倍、最多 `BACKOFF_MAX_SECONDS`（服务商 429 / 5xx 不连轰）；成一次就清零。
- 同一章、同一份正文连错 `MAX_ATTEMPTS`（3）次就不再试这一章，等它的正文再变。
- 密钥被拒、找不到模型：换哪一章都一样，当场停下（`blocked`），等作者改了索引模型的设置（档案、地址、密钥、模型、思考深度任一样）或者点「继续」。
- 连着 `HALT_AFTER_FAILED_CHAPTERS`（2）章都错满三次：也停下，同上。所以服务商一直不行时，一共最多白问 6 次，不会自己无限重试。
停下、退避只记在内存里（重开程序就重新试一轮）；暂停是作者点的，按书记在派生库里。

**名字索引**（第 2a 步，`name_index.py`）：每一步先补名字的出现位置（不花额度）；没归过的名字攒够一批、或者这一章也没有要索引的了，这一步拿去问
索引模型并叫法，不索引章。并叫法出错同索引一章的规矩（退避、密钥被拒当场停），同一整串连错三次不再问它，等有新名字。

**段摘要、未回收事项账**（第 2b 步，`book_map.py`、`open_threads.py`）：没有要索引的章了（空闲），这一步先做一段卷 / 十章摘要，没有要做的段再记一章账；
都只给索引、不给正文。出错同上（退避、密钥被拒当场停，同一份输入连错三次不再试）。账按章认、往后接着核：改前面一章只重记输入真变了的那几章，
不另外防抖（`open_threads` 模块说明）。

**生命周期**：`OrganizerSupervisor` 挂在 `app.state.organizer` 上，跟着 lifespan 起停：每 `SUPERVISE_SECONDS` 看一眼开着的是哪本书
（`app.state.default_package`），开书起一个后台任务、换书 / 关书停掉旧的换新的、关程序全停。不在模块里存「开着的那本」（规范：开着的书是运行时状态）。
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import threading
import time
from collections.abc import Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

from pydantic import BaseModel, Field

from . import book_map, open_threads, organizer_store, spend
from . import settings as _settings
from .organizer_store import Digest
from .run_errors import (
    CONTEXT_TOO_LONG,
    EMPTY_REPLY,
    PROVIDER_AUTH,
    PROVIDER_NOT_FOUND,
    PROVIDER_RATE_LIMIT,
    PROVIDER_UNAVAILABLE,
    run_error_code,
)
from .storage import (
    CURRENT_SCHEMA_VERSION,
    _open_connection,
    closed_after,
    connect,
    package_db_path,
)
from .text_metrics import manuscript_character_count

INSTRUCTIONS_PATH = Path(__file__).with_name("organizer_instructions.md")

POLL_SECONDS = 10.0
DEBOUNCE_SECONDS = 180.0
CONCURRENCY = 1
MAX_ATTEMPTS = 3
BACKOFF_FIRST_SECONDS = 30.0
BACKOFF_MAX_SECONDS = 600.0
HALT_AFTER_FAILED_CHAPTERS = 2
FOCUS_BEFORE = 10
FOCUS_AFTER = 2
SUPERVISE_SECONDS = 2.0
# `GET /organizer/chapters` 一次最多给几章。
CHAPTER_PAGE_LIMIT = 100

NAME_KINDS = ("人物", "地点", "物品", "其他")
STATES = ("done", "stale", "pending", "failed", "empty")

BAD_OUTPUT = "bad_output"
MODEL_UNUSABLE = "model_unavailable"
UNKNOWN = "unknown"
HALTED = "halted"
NEWER_STORE = "newer_store"

ERROR_SENTENCES: dict[str, str] = {
    EMPTY_REPLY: "索引模型没有交回内容。",
    CONTEXT_TOO_LONG: "这一章超过了索引模型能接受的长度，换一个长上下文的索引模型。",
    PROVIDER_AUTH: "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_NOT_FOUND: "服务商找不到这个索引模型：模型名可能不对，或者这个接口没开通它。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_RATE_LIMIT: "请求太频繁或额度用完了，过一会儿自动再试。",
    PROVIDER_UNAVAILABLE: "服务商那边出错或超时了，过一会儿自动再试。",
    BAD_OUTPUT: "索引模型交回的格式不对。",
    MODEL_UNUSABLE: "索引模型所在的档案没填地址。",
    UNKNOWN: "索引这一章时出错了。",
}
# 账那一路（进度里账那一格的 `lastError.message`）、地图那一路（`GET /organizer/map` 每段 `error.message`）各一张，键同上，说的是屏幕上的
# 「记账」「做地图」（第 2b-3 步：借章索引那一份的话，「认不出的错」就成了「索引这一章时出错了」）。
LEDGER_ERROR_SENTENCES: dict[str, str] = {
    EMPTY_REPLY: "记账时索引模型没有交回内容。",
    CONTEXT_TOO_LONG: "记这一章的账时，交给索引模型的超过了它能接受的长度，换一个长上下文的索引模型。",
    PROVIDER_AUTH: "服务商拒绝了记账的请求：密钥可能不对、过期，或这个模型没开通。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_NOT_FOUND: "记账时服务商找不到这个索引模型：模型名可能不对，或者这个接口没开通它。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_RATE_LIMIT: "记账的请求太频繁或额度用完了，过一会儿自动再试。",
    PROVIDER_UNAVAILABLE: "记账时服务商那边出错或超时了，过一会儿自动再试。",
    BAD_OUTPUT: "记账时索引模型交回的格式不对。",
    MODEL_UNUSABLE: "索引模型所在的档案没填地址，记不了账。",
    UNKNOWN: "记这一章的账时出错了。",
}
MAP_ERROR_SENTENCES: dict[str, str] = {
    EMPTY_REPLY: "做地图时索引模型没有交回内容。",
    CONTEXT_TOO_LONG: "做这一段地图时，交给索引模型的超过了它能接受的长度，换一个长上下文的索引模型。",
    PROVIDER_AUTH: "服务商拒绝了做地图的请求：密钥可能不对、过期，或这个模型没开通。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_NOT_FOUND: "做地图时服务商找不到这个索引模型：模型名可能不对，或者这个接口没开通它。请前往「设置 · 模型」检查索引模型。",
    PROVIDER_RATE_LIMIT: "做地图的请求太频繁或额度用完了，过一会儿自动再试。",
    PROVIDER_UNAVAILABLE: "做地图时服务商那边出错或超时了，过一会儿自动再试。",
    BAD_OUTPUT: "做地图时索引模型交回的格式不对。",
    MODEL_UNUSABLE: "索引模型所在的档案没填地址，做不了地图。",
    UNKNOWN: "做这一段地图时出错了。",
}
# 换哪一章都一样的错：当场停下，不再一章一章地试。
HALTING = frozenset({PROVIDER_AUTH, PROVIDER_NOT_FOUND, MODEL_UNUSABLE})
RESUME_HINT = "改了索引模型的设置或者点「继续」，再接着来。"
HALTED_MESSAGE = "连着两章都索引失败，先停下了。" + RESUME_HINT
NEWER_STORE_MESSAGE = "这本书的索引是新版本的程序写的，这一版不动它。"
PAUSED_REASON = "索引已暂停"

NO_PREVIOUS_FIRST = "（没有：这是全书第一章）"
NO_PREVIOUS_TEXT = "（没有：前面几章都没有正文）"
NO_PREVIOUS_YET = "（没有：上一章还没整理）"
STALE_PREVIOUS = "（上一章后来改过，这份可能过期）"

_LOG = logging.getLogger("uvicorn.error")


def instructions() -> str:
    """交给索引模型的说明，每一次现读（改了文件不用重启）。首尾空白去掉（pydantic-ai 发出去时也去掉）。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


# ---------------------------------------------------------------- 读书

@dataclass(frozen=True)
class ChapterText:
    """一章此刻的正文。`paragraphs` 按 `read_chapter` 的切法（`_addressable_paragraphs`）；`chars` 是作者看到的字数（不算空白）。"""

    id: str
    title: str
    text: str
    hash: str
    paragraphs: tuple[str, ...]
    chars: int


_BOOK_CACHE: dict[Path, tuple[tuple[Any, ...], list[ChapterText]]] = {}
_BOOK_CACHE_LOCK = threading.Lock()
_BOOK_CACHE_SIZE = 4


def text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _file_marks(db: Path) -> tuple[Any, ...]:
    """库文件和 `-wal` 的（inode、修改时刻、大小）：书里写了任何一笔，至少一样会变（还原历史是换了一个文件，inode 变）。"""
    marks: list[Any] = []
    for path in (db, db.with_name(f"{db.name}-wal")):
        try:
            stat = path.stat()
        except FileNotFoundError:
            marks.append(None)
            continue
        marks.append((stat.st_ino, stat.st_mtime_ns, stat.st_size))
    return tuple(marks)


def chapter_text(chapter_id: str, title: str, text: str) -> ChapterText:
    """一章此刻的样子。后台（`read_book`）和协作那一侧（`index_reading`）共用这一份：段怎么切、哈希、字数都同一个口径。"""
    from .agent_tools import _addressable_paragraphs

    return ChapterText(id=chapter_id, title=title, text=text, hash=text_hash(text),
                       paragraphs=tuple(_addressable_paragraphs(text)), chars=manuscript_character_count(text))


def read_book(package: str | Path, *, migrate: bool) -> list[ChapterText] | None:
    """全书按书序（同 `storage._load_chapters`）每章的正文和哈希。文件没变就用上一次读到的。

    `migrate`：接口那一侧照别的路由那样开书（`connect`，旧书会升级、新版本的书抛 `FutureSchemaError`）；后台那一侧不替作者升级书——
    书不是这一版的格式就回 `None`、什么都不做，等作者自己打开。
    """
    db = package_db_path(package)
    marks = _file_marks(db)
    key = db.resolve()
    with _BOOK_CACHE_LOCK:
        cached = _BOOK_CACHE.get(key)
    if cached is not None and cached[0] == marks:
        return cached[1]
    with closed_after(connect(package) if migrate else _open_connection(db)) as conn:
        row = conn.execute("SELECT schema_version FROM work WHERE id=1").fetchone()
        if not migrate and (row is None or int(row[0]) != CURRENT_SCHEMA_VERSION):
            return None
        rows = conn.execute(
            "SELECT c.id, c.title, c.text FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id "
            "ORDER BY (v.position IS NULL), v.position, c.position, c.id"
        ).fetchall()
    chapters = [chapter_text(str(one[0]), str(one[1]), str(one[2])) for one in rows]
    with _BOOK_CACHE_LOCK:
        _BOOK_CACHE.pop(key, None)
        _BOOK_CACHE[key] = (marks, chapters)
        while len(_BOOK_CACHE) > _BOOK_CACHE_SIZE:
            _BOOK_CACHE.pop(next(iter(_BOOK_CACHE)))
    return chapters


# ---------------------------------------------------------------- 一次调用

def _previous_summary(book: Sequence[ChapterText], index: int, digests: dict[str, Digest]) -> str:
    """上一章（往前跳过没有正文的章）的摘要，衔接用。"""
    if index == 0:
        return NO_PREVIOUS_FIRST
    previous = next((one for one in reversed(book[:index]) if one.paragraphs), None)
    if previous is None:
        return NO_PREVIOUS_TEXT
    row = digests.get(previous.id)
    if row is None or row.text_hash is None or not row.summary:
        return NO_PREVIOUS_YET
    return row.summary if row.text_hash == previous.hash else row.summary + STALE_PREVIOUS


def chapter_prompt(chapter: ChapterText, previous: str) -> str:
    """交给索引模型的那一份：章标题、上一章的摘要、带段号的正文（每段行首 `[N] `，1 起；同 `read_chapter` 的 `mark_paragraph`，单子 order-be-paragraph-markers：
    ~~`【N】`~~ 不用，书里论坛帖那种写法满是【】）。"""
    from .agent_tools import mark_paragraph

    lines = [f"章标题：{chapter.title}", "", f"上一章的摘要（衔接用）：{previous}", "",
             f"正文（共 {len(chapter.paragraphs)} 段，每段行首的 [N] 是段号，从 1 起；[N] 不是正文）："]
    lines.extend(mark_paragraph(number, paragraph) for number, paragraph in enumerate(chapter.paragraphs, start=1))
    return "\n".join(lines)


class KeyEventOutput(BaseModel):
    from_paragraph: int = Field(description="起始段号（正文每段行首的 [N]，从 1 起）")
    to_paragraph: int = Field(description="结束段号（含）；只占一段就和 from_paragraph 写同一个数")
    text: str = Field(description="一句话说这件事")


class NameOutput(BaseModel):
    name: str = Field(description="照书里原样写的名字")
    kind: str = Field(description="人物 / 地点 / 物品 / 其他", json_schema_extra={"enum": list(NAME_KINDS)})


class ThreadOutput(BaseModel):
    text: str = Field(description="一句话")
    paragraph: int = Field(description="最能代表它的那一段的段号（从 1 起）")


class ChapterDigestOutput(BaseModel):
    summary: str = Field(description="这一章的摘要，200 字左右，不超过 300 字")
    key_events: list[KeyEventOutput] = Field(default_factory=list, description="关键事件，按发生的先后，3 到 8 条")
    names: list[NameOutput] = Field(default_factory=list, description="这一章出场或被提到的专有名字")
    opened: list[ThreadOutput] = Field(default_factory=list, description="这一章埋下的、还没交代清楚的事")
    resolved: list[ThreadOutput] = Field(default_factory=list, description="这一章回收、交代或解决了的事")


def clean(output: ChapterDigestOutput, paragraphs: int) -> dict[str, Any]:
    """模型交回的那一份滤一道再存：段号不在 1…段数里的扔掉，倒着写的区间顺过来，空的句子扔掉；不认识的种类算「其他」，同一个名字只留第一次。"""
    def inside(number: int) -> bool:
        return 1 <= number <= paragraphs

    events: list[dict[str, Any]] = []
    for event in output.key_events:
        start, end = sorted((event.from_paragraph, event.to_paragraph))
        if event.text.strip() and inside(start) and inside(end):
            events.append({"from_paragraph": start, "to_paragraph": end, "text": event.text.strip()})
    names: list[dict[str, Any]] = []
    seen: set[str] = set()
    for one in output.names:
        name = one.name.strip()
        if name and name not in seen:
            seen.add(name)
            names.append({"name": name, "kind": one.kind if one.kind in NAME_KINDS else "其他"})

    def threads(items: Sequence[ThreadOutput]) -> list[dict[str, Any]]:
        return [{"text": item.text.strip(), "paragraph": item.paragraph} for item in items
                if item.text.strip() and inside(item.paragraph)]

    return {"summary": output.summary.strip(), "key_events": events, "names": names,
            "opened": threads(output.opened), "resolved": threads(output.resolved)}


def model_settings(effort: str | None) -> Any:
    """发给服务商的参数：思考深度指定了才带（两种协议都从 `openai_reasoning_effort` 那一格读，见 `settings.ClaudeModel`）。"""
    from pydantic_ai.models.openai import OpenAIChatModelSettings

    return OpenAIChatModelSettings(openai_reasoning_effort=cast(Any, effort)) if effort else OpenAIChatModelSettings()


class OrganizerModelMissing(Exception):
    """索引模型那一档没填地址（`settings.build_model` 回 `None`）。"""


def error_code(error: BaseException) -> str:
    """这一次的错认成哪一类：先照「出错说人话」（`run_error_code`），认不出的再看是不是回得不合格（pydantic-ai 的 `UnexpectedModelBehavior`）。"""
    from pydantic_ai.exceptions import UnexpectedModelBehavior

    code = run_error_code(error)
    if code is not None:
        return code
    chain: list[BaseException] = []
    current: BaseException | None = error
    while current is not None and current not in chain:
        chain.append(current)
        current = current.__cause__ or current.__context__
    if any(isinstance(one, OrganizerModelMissing) for one in chain):
        return MODEL_UNUSABLE
    if any(isinstance(one, UnexpectedModelBehavior) for one in chain):
        return BAD_OUTPUT
    return UNKNOWN


def _prompt_secrets(secrets: tuple[str, ...]) -> tuple[str, ...]:
    """打码要换掉的字：密钥，加上交给模型的那一份（整份，再一行一行——错误文字里引的多半是重排过的一段，整份对不上，一行一行对得上）。"""
    lines = tuple(line for secret in secrets[1:] for line in secret.splitlines() if len(line.strip()) >= 4)
    return (*secrets, *lines)


def _without_detail(detail: str) -> str:
    """记日志的那一行只到 `at=` 为止（类型、状态码、出在哪），不带 `detail=` 后面那段错误文字：那段可能引着交给模型的正文、名字，
    日志里不许有书里的字（`logging-guidelines.md`：只记理由码，不记内容）。打过码的整行存进派生库，界面上作者自己看得到。"""
    return detail.split(" detail=", 1)[0]


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


Selection = tuple[dict[str, Any], str, str | None]


def _selection_key(selection: Selection) -> tuple[str, ...]:
    """索引模型的设置，变了没有：档案、模型、思考深度、地址、密钥（只留哈希）、协议。"""
    provider, model_name, effort = selection
    secret = hashlib.sha256(str(provider.get("apiKey") or "").encode("utf-8")).hexdigest()
    return (str(provider.get("id")), model_name, str(effort), str(provider.get("baseUrl")), secret,
            _settings.profile_protocol(provider))


# ---------------------------------------------------------------- 后台那一个

class Organizer:
    """一本书的整理器。`step()` 走一步（看一眼书、最多整理 `CONCURRENCY` 章），`run()` 一直走。`clock` 是单调钟（防抖、退避用），测试注入。"""

    def __init__(self, package: str | Path, *, clock: Callable[[], float] = time.monotonic,
                 is_current: Callable[[], bool] | None = None) -> None:
        self.package = Path(package).expanduser().resolve()
        self._clock = clock
        self._is_current = is_current or (lambda: True)
        self._seen: dict[str, tuple[str, float | None]] = {}
        self._focus: str | None = None
        self.current: str | None = None
        self.blocked: dict[str, str] | None = None
        self._blocked_on: tuple[str, ...] | None = None
        self._backoff_until: float | None = None
        self._failures_in_a_row = 0
        self._failed_chapters_in_a_row = 0
        self._model: Any = None
        self._model_key: tuple[str, ...] | None = None

    def retry_in(self) -> int | None:
        """还要退避几秒（没在退避是 `None`）。"""
        if self._backoff_until is None:
            return None
        left = self._backoff_until - self._clock()
        return math.ceil(left) if left > 0 else None

    def resume(self) -> None:
        """作者点了「继续」：停下、退避、连错的数都清掉。"""
        self.blocked = None
        self._blocked_on = None
        self._backoff_until = None
        self._failures_in_a_row = 0
        self._failed_chapters_in_a_row = 0

    def _block(self, code: str, message: str, key: tuple[str, ...]) -> None:
        self.blocked = {"code": code, "message": message}
        self._blocked_on = key

    async def run(self) -> None:
        while True:
            try:
                worked = await self.step()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 - 后台那一个不能因为一次读盘失败就停掉；只记类型，不记内容
                _LOG.warning("organizer: step failed error=%s", type(error).__name__)
                worked = False
            await asyncio.sleep(0 if worked else POLL_SECONDS)

    async def step(self) -> bool:
        """走一步：问了模型（不管成没成）回 `True`，这一步什么都没做回 `False`。"""
        try:
            selection = _settings.organizer_selection()
        except _settings.ModelUnavailableError:
            return False
        if selection is None:
            return False
        key = _selection_key(selection)
        if self.blocked is not None:
            if self._blocked_on == key:
                return False
            self.resume()  # 作者改了索引模型的设置：接着来
        if self._backoff_until is not None and self._clock() < self._backoff_until:
            return False
        if await asyncio.to_thread(organizer_store.is_paused, self.package):
            return False
        book = await asyncio.to_thread(read_book, self.package, migrate=False)
        if book is None:
            return False
        now = self._clock()
        self._observe(book, now)
        digests = await asyncio.to_thread(organizer_store.read_digests, self.package)
        queue = self._queue(book, digests, now)
        # 名字索引（第 2a 步，`name_index`）：每一步先补出现位置（不花额度）；没归过的名字攒够一批、或者这一章也没有要索引的了，这一步拿去问
        # 索引模型并叫法，不索引章。
        if await self._names_step(selection, key, digests, idle=not queue):
            return True
        if not queue:
            # 第 2b 步：空闲了，先做段摘要（一本书几十段），再记账（一章一次）。
            return await self._map_step(selection, key, book, digests) or await self._ledger_step(selection, key, book, digests)
        try:
            at_epoch = await asyncio.to_thread(organizer_store.epoch, self.package)
        except organizer_store.NewerFormatError:
            self._block(NEWER_STORE, NEWER_STORE_MESSAGE, key)
            return False
        await asyncio.gather(*(self._organize(book, digests, chapter, selection, key, at_epoch)
                               for chapter in queue[:CONCURRENCY]))
        return True

    def _observe(self, book: Sequence[ChapterText], now: float) -> None:
        present: set[str] = set()
        for chapter in book:
            present.add(chapter.id)
            seen = self._seen.get(chapter.id)
            if seen is None:
                self._seen[chapter.id] = (chapter.hash, None)
            elif seen[0] != chapter.hash:
                self._seen[chapter.id] = (chapter.hash, now)
                self._focus = chapter.id
        for gone in set(self._seen) - present:
            del self._seen[gone]

    def _needs(self, chapter: ChapterText, row: Digest | None, now: float) -> bool:
        if not chapter.paragraphs:
            return False
        if row is not None:
            if row.text_hash == chapter.hash:
                return False
            if row.error_hash == chapter.hash and row.attempts >= MAX_ATTEMPTS:
                return False
        changed_at = self._seen.get(chapter.id, (chapter.hash, None))[1]
        return changed_at is None or now - changed_at >= DEBOUNCE_SECONDS

    def _queue(self, book: Sequence[ChapterText], digests: dict[str, Digest], now: float) -> list[ChapterText]:
        waiting = [(index, chapter) for index, chapter in enumerate(book) if self._needs(chapter, digests.get(chapter.id), now)]
        focus = next((index for index, chapter in enumerate(book) if chapter.id == self._focus), None)
        if focus is None:
            return [chapter for _, chapter in waiting]
        near = [chapter for index, chapter in waiting if focus - FOCUS_BEFORE <= index <= focus + FOCUS_AFTER]
        far = [chapter for index, chapter in waiting if not focus - FOCUS_BEFORE <= index <= focus + FOCUS_AFTER]
        return near + far

    def _model_for(self, selection: Selection, key: tuple[str, ...]) -> Any:
        provider, model_name, _ = selection
        if self._model_key != key:
            self._model = _settings.build_model(provider, model_name)
            self._model_key = key
        if self._model is None:
            raise OrganizerModelMissing("organizer profile has no base url")
        return self._model

    async def _spent(self, kind: spend.SpendKind, selection: Selection, result: Any) -> None:
        """用量（EXPORTUSE）：整理层问了一次模型、回来了，记一行（记进这本书的协作库，不记进 `derived/`：那里坏了会整个重建）。"""
        provider, model_name, _ = selection
        await asyncio.to_thread(spend.record, self.package, kind, model_name, result.all_messages(),
                                profile_id=str(provider.get("id") or "") or None)

    async def _ask(self, selection: Selection, key: tuple[str, ...], prompt: str) -> ChapterDigestOutput:
        from pydantic_ai import Agent, ModelRetry

        effort = selection[2]
        tidy = Agent(self._model_for(selection, key), output_type=ChapterDigestOutput, instructions=instructions(), retries=0)

        @tidy.output_validator
        def has_summary(output: ChapterDigestOutput) -> ChapterDigestOutput:
            if not output.summary.strip():
                raise ModelRetry("summary 是空的")
            return output

        result = await tidy.run(prompt, model_settings=model_settings(effort))
        await self._spent("organizer_digest", selection, result)
        return result.output

    async def _organize(self, book: Sequence[ChapterText], digests: dict[str, Digest], chapter: ChapterText,
                        selection: Selection, key: tuple[str, ...], at_epoch: int) -> None:
        provider, model_name, _ = selection
        index = next(number for number, one in enumerate(book) if one.id == chapter.id)
        prompt = chapter_prompt(chapter, _previous_summary(book, index, digests))
        started = time.monotonic()
        self.current = chapter.id
        try:
            try:
                output = await self._ask(selection, key, prompt)
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 - 服务商报的错、回得不合格的，一律记下、照规矩退避 / 停下，不往外抛
                await self._failed(chapter, error, key, at_epoch, (str(provider.get("apiKey") or ""), prompt))
                return
            if not self._is_current():
                return
            saved = await asyncio.to_thread(
                organizer_store.save_digest, self.package, chapter.id, text_hash=chapter.hash,
                paragraph_count=len(chapter.paragraphs), digest=clean(output, len(chapter.paragraphs)),
                model=f"{provider.get('id')}:{model_name}", built_at=_now_iso(), at_epoch=at_epoch,
            )
            self._backoff_until = None
            self._failures_in_a_row = 0
            self._failed_chapters_in_a_row = 0
            _LOG.info("organizer: chapter=%s organized paragraphs=%s input_chars=%s saved=%s seconds=%.1f",
                      chapter.id, len(chapter.paragraphs), len(prompt), saved, time.monotonic() - started)
        finally:
            self.current = None

    async def _failed(self, chapter: ChapterText, error: Exception, key: tuple[str, ...], at_epoch: int,
                      secrets: tuple[str, ...]) -> None:
        from .agent import describe_run_error

        code = error_code(error)
        detail = describe_run_error(error, _prompt_secrets(secrets))
        attempts = None
        if self._is_current():
            attempts = await asyncio.to_thread(
                organizer_store.save_failure, self.package, chapter.id, text_hash=chapter.hash, code=code,
                detail=detail, at=_now_iso(), at_epoch=at_epoch,
            )
        _LOG.warning("organizer: chapter=%s failed code=%s attempts=%s %s", chapter.id, code, attempts, _without_detail(detail))
        if code in HALTING:
            self._block(code, f"{ERROR_SENTENCES[code]}索引先停下了，{RESUME_HINT}", key)
            return
        self._failures_in_a_row += 1
        self._backoff_until = self._clock() + min(BACKOFF_FIRST_SECONDS * 2 ** (self._failures_in_a_row - 1),
                                                   BACKOFF_MAX_SECONDS)
        if attempts is not None and attempts >= MAX_ATTEMPTS:
            self._failed_chapters_in_a_row += 1
            if self._failed_chapters_in_a_row >= HALT_AFTER_FAILED_CHAPTERS:
                self._block(HALTED, HALTED_MESSAGE, key)


    async def _names_step(self, selection: Selection, key: tuple[str, ...], digests: dict[str, Digest], *, idle: bool) -> bool:
        """名字索引那一步（`name_index` 模块说明）：补出现位置；该归一批了就问一次索引模型，问了（不管成没成）回 `True`。"""
        from pydantic_ai import Agent

        from . import name_index

        snapshot = await asyncio.to_thread(name_index.update, self.package)
        failure = await asyncio.to_thread(organizer_store.name_group_failure, self.package)
        plan = name_index.next_batch(snapshot, idle=idle, failure=failure)
        if plan is None:
            return False
        batch, batch_key = plan
        provider, model_name, effort = selection
        prompt = name_index.grouping_prompt(snapshot, digests, batch)
        started = time.monotonic()
        try:
            grouper = Agent(self._model_for(selection, key), output_type=name_index.NameGroupingOutput,
                            instructions=name_index.instructions(), retries=0)
            answered = await grouper.run(prompt, model_settings=model_settings(effort))
            await self._spent("organizer_names", selection, answered)
            output = answered.output
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - 同索引一章：记下、照规矩退避 / 停下，不往外抛
            await self._names_failed(error, key, batch_key, (str(provider.get("apiKey") or ""), prompt))
            return True
        if not self._is_current():
            return True
        decisions = name_index.decide(snapshot, batch, output)
        await asyncio.to_thread(organizer_store.save_grouping, self.package, decisions,
                                model=f"{provider.get('id')}:{model_name}", at=_now_iso())
        self._backoff_until = None
        self._failures_in_a_row = 0
        merged = sum(1 for name, (canonical, _) in decisions.items() if canonical != name)
        _LOG.info("organizer: names grouped batch=%s merged=%s input_chars=%s seconds=%.1f",
                  len(batch), merged, len(prompt), time.monotonic() - started)
        return True

    async def _names_failed(self, error: Exception, key: tuple[str, ...], batch_key: str, secrets: tuple[str, ...]) -> None:
        """并叫法那一次没成：同一章的规矩（`_failed`）——记下、退避；密钥被拒这一类当场停；同一整串连错三次就不再问它（`next_batch`）。"""
        from .agent import describe_run_error

        code = error_code(error)
        detail = describe_run_error(error, _prompt_secrets(secrets))
        attempts = None
        if self._is_current():
            attempts = await asyncio.to_thread(organizer_store.save_name_group_failure, self.package, batch=batch_key,
                                               code=code, detail=detail, at=_now_iso())
        _LOG.warning("organizer: names grouping failed code=%s attempts=%s %s", code, attempts, _without_detail(detail))
        self._after_failure(code, key)

    def _after_failure(self, code: str, key: tuple[str, ...]) -> None:
        """并叫法、段摘要、记账没成以后：密钥被拒这一类当场停，别的退避（同 `_failed`）。"""
        if code in HALTING:
            self._block(code, f"{ERROR_SENTENCES[code]}索引先停下了，{RESUME_HINT}", key)
            return
        self._failures_in_a_row += 1
        self._backoff_until = self._clock() + min(BACKOFF_FIRST_SECONDS * 2 ** (self._failures_in_a_row - 1),
                                                   BACKOFF_MAX_SECONDS)

    def _succeeded(self) -> None:
        self._backoff_until = None
        self._failures_in_a_row = 0

    async def _side_failed(self, error: Exception, key: tuple[str, ...], secrets: tuple[str, ...], what: str,
                           save: Callable[[str, str], int]) -> None:
        """段摘要、记账那一次没成：同并叫法（`_names_failed`）——记下（`save(code, 打过码的那一行)` 回连错几次）、日志只记类型和次数、退避或停下。"""
        from .agent import describe_run_error

        code = error_code(error)
        detail = describe_run_error(error, _prompt_secrets(secrets))
        attempts = await asyncio.to_thread(save, code, detail) if self._is_current() else None
        _LOG.warning("organizer: %s failed code=%s attempts=%s %s", what, code, attempts, _without_detail(detail))
        self._after_failure(code, key)

    async def _map_step(self, selection: Selection, key: tuple[str, ...], book: Sequence[ChapterText],
                        digests: dict[str, Digest]) -> bool:
        """段摘要那一步（`book_map` 模块说明）：按书序头一段要做的，问一次索引模型；问了（不管成没成）回 `True`。"""
        from pydantic_ai import Agent, ModelRetry

        volumes = await asyncio.to_thread(book_map.read_volumes, self.package)
        found = book_map.segments(book, volumes)
        rows = await asyncio.to_thread(organizer_store.read_segments, self.package)
        plan = book_map.next_segment(found, rows, digests, MAX_ATTEMPTS)
        if plan is None:
            return False
        segment, input_key = plan
        provider, model_name, effort = selection
        prompt = book_map.prompt(segment, digests)
        started = time.monotonic()
        try:
            summarizer = Agent(self._model_for(selection, key), output_type=book_map.SegmentSummaryOutput,
                               instructions=book_map.instructions(), retries=0)

            @summarizer.output_validator
            def has_summary(output: book_map.SegmentSummaryOutput) -> book_map.SegmentSummaryOutput:
                if not output.summary.strip():
                    raise ModelRetry("summary 是空的")
                return output

            answered = await summarizer.run(prompt, model_settings=model_settings(effort))
            await self._spent("organizer_map", selection, answered)
            output = answered.output
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - 同索引一章：记下、照规矩退避 / 停下，不往外抛
            await self._side_failed(error, key, (str(provider.get("apiKey") or ""), prompt), f"map segment={segment.id}",
                                    lambda code, detail: organizer_store.save_segment_failure(
                                        self.package, segment.id, input_key=input_key, code=code, detail=detail, at=_now_iso()))
            return True
        if not self._is_current():
            return True
        await asyncio.to_thread(organizer_store.save_segment, self.package, segment.id, input_key=input_key,
                                summary=output.summary.strip(), model=f"{provider.get('id')}:{model_name}", built_at=_now_iso(),
                                keep={one.id for one in found})
        self._succeeded()
        _LOG.info("organizer: map segment=%s summarized chapters=%s input_chars=%s seconds=%.1f",
                  segment.id, len(segment.chapters), len(prompt), time.monotonic() - started)
        return True

    async def _ledger_step(self, selection: Selection, key: tuple[str, ...], book: Sequence[ChapterText],
                           digests: dict[str, Digest]) -> bool:
        """记账那一步（`open_threads` 模块说明）：账停下的那一章能记就记一章；要问模型就问一次。记了一章（问没问模型、成没成）回 `True`。"""
        from pydantic_ai import Agent

        ledger = await asyncio.to_thread(open_threads.read_state, self.package, book, digests, MAX_ATTEMPTS)
        if ledger.reason not in (open_threads.NOT_RECORDED, open_threads.CHANGED):
            return False
        link = ledger.links[ledger.valid]
        digest = digests[link.chapter.id]
        input_key = ledger.key
        assert input_key is not None
        keep = {one.chapter.id for one in ledger.links}
        provider, model_name, effort = selection
        if not open_threads.needs_model(ledger, digest):
            await asyncio.to_thread(organizer_store.record_ledger, self.package, chapter_id=link.chapter.id, fingerprint=input_key,
                                    resolved=[], opened=[], keep=keep, model=None, at=_now_iso())
            return True
        prompt, ids, earlier = open_threads.prompt(ledger, digest)
        started = time.monotonic()
        try:
            recorder = Agent(self._model_for(selection, key), output_type=open_threads.output_type(ids, earlier),
                             instructions=open_threads.instructions(), retries=0)
            answered = await recorder.run(prompt, model_settings=model_settings(effort))
            await self._spent("organizer_ledger", selection, answered)
            output = answered.output
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - 同索引一章：记下、照规矩退避 / 停下，不往外抛
            await self._side_failed(error, key, (str(provider.get("apiKey") or ""), prompt), f"ledger chapter={link.chapter.id}",
                                    lambda code, detail: organizer_store.save_ledger_failure(
                                        self.package, key=open_threads.failure_key(link, input_key), code=code, detail=detail,
                                        at=_now_iso()))
            return True
        if not self._is_current():
            return True
        resolved, opened = open_threads.decide(ledger, output)
        placed = open_threads.reuse(ledger, opened)
        await asyncio.to_thread(organizer_store.record_ledger, self.package, chapter_id=link.chapter.id, fingerprint=input_key,
                                resolved=resolved, opened=placed, keep=keep, model=f"{provider.get('id')}:{model_name}", at=_now_iso())
        self._succeeded()
        _LOG.info("organizer: ledger chapter=%s recorded seq=%s resolved=%s opened=%s reused=%s input_chars=%s seconds=%.1f",
                  link.chapter.id, link.seq, len(resolved), len(opened), sum(1 for one in placed if one[2] is not None), len(prompt),
                  time.monotonic() - started)
        return True


class OrganizerSupervisor:
    """跟着开着的那本书起停整理器（`app.state.organizer`）。"""

    def __init__(self) -> None:
        self.worker: Organizer | None = None
        self._task: asyncio.Task[None] | None = None

    def worker_for(self, package: str | Path) -> Organizer | None:
        """正在整理 `package` 的那一个；没在整理它是 `None`。"""
        worker = self.worker
        return worker if worker is not None and worker.package == Path(package).expanduser().resolve() else None

    def follow(self, package: str | Path | None) -> None:
        target = Path(package).expanduser().resolve() if package is not None else None
        if self.worker is not None and self.worker.package == target and self._task is not None and not self._task.done():
            return
        self.stop()
        if target is None:
            return
        worker = Organizer(target, is_current=lambda: self.worker is worker)
        self.worker = worker
        self._task = asyncio.get_running_loop().create_task(worker.run(), name="organizer")

    def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
        self._task = None
        self.worker = None

    async def run(self, current: Callable[[], str | Path | None]) -> None:
        try:
            while True:
                self.follow(current())
                await asyncio.sleep(SUPERVISE_SECONDS)
        finally:
            task = self._task
            self.stop()
            if task is not None:
                with suppress(asyncio.CancelledError, Exception):
                    await task


# ---------------------------------------------------------------- 进度和只读接口

def state_of(chapter: ChapterText, row: Digest | None) -> str:
    """已整理 `done` / 过期 `stale`（有上一版、正文改过了）/ 待整理 `pending` / 失败 `failed`（这一份正文连错三次）/ 空章 `empty`（没有正文，不用整理）。"""
    if not chapter.paragraphs:
        return "empty"
    if row is not None:
        if row.text_hash == chapter.hash:
            return "done"
        if row.error_hash == chapter.hash and row.attempts >= MAX_ATTEMPTS:
            return "failed"
        if row.text_hash is not None:
            return "stale"
    return "pending"


def error_sentence(code: str) -> str:
    return ERROR_SENTENCES.get(code, ERROR_SENTENCES[UNKNOWN])


def ledger_error_sentence(code: str) -> str:
    return LEDGER_ERROR_SENTENCES.get(code, LEDGER_ERROR_SENTENCES[UNKNOWN])


def map_error_sentence(code: str) -> str:
    return MAP_ERROR_SENTENCES.get(code, MAP_ERROR_SENTENCES[UNKNOWN])


def organizer_status(package: str | Path, worker: Organizer | None) -> dict[str, Any]:
    """`GET /organizer/status`：有没有指定索引模型、暂停没有、各种状态的章数、正在整理哪一章、待整理的字数、最近一次错误。"""
    try:
        chosen = _settings.organizer_selection() is not None
        model_status: dict[str, Any] = {"usable": chosen, "reason": None if chosen else _settings.ORGANIZER_NOT_CHOSEN}
    except _settings.ModelUnavailableError as exc:
        chosen = True
        model_status = {"usable": False, "reason": str(exc)}
    book = read_book(package, migrate=True) or []
    digests = organizer_store.read_digests(package)
    states = [state_of(chapter, digests.get(chapter.id)) for chapter in book]
    paused = organizer_store.is_paused(package)
    blocked = dict(worker.blocked) if worker is not None and worker.blocked is not None else None
    current = None
    if worker is not None and worker.current is not None:
        current = next(({"chapterId": chapter.id, "title": chapter.title, "index": index}
                        for index, chapter in enumerate(book, start=1) if chapter.id == worker.current), None)
    errors = [(digests[chapter.id], chapter) for chapter in book
              if chapter.id in digests and digests[chapter.id].error is not None]
    last_error = None
    if errors:
        row, chapter = max(errors, key=lambda pair: pair[0].error_at or "")
        code = str(row.error)
        last_error = {"chapterId": chapter.id, "title": chapter.title, "code": code, "message": error_sentence(code),
                      "detail": row.error_detail or "", "at": row.error_at}
    reason = model_status["reason"] or (PAUSED_REASON if paused else None) or (blocked["message"] if blocked else None)
    return {
        "modelConfigured": chosen,
        "modelStatus": model_status,
        "paused": paused,
        "running": worker is not None,
        "blocked": blocked,
        "retryInSeconds": worker.retry_in() if worker is not None else None,
        "reason": reason,
        "chapters": len(book),
        **{state: states.count(state) for state in STATES},
        # 进度那一句（作者 10-26 改名后定的说法）：分母是有正文的章，空章不用索引、不算。
        "progress": f"已索引 {states.count('done')} / {len(book) - states.count('empty')} 章",
        "current": current,
        "pendingChars": sum(chapter.chars for chapter, state in zip(book, states) if state in ("pending", "stale")),
        "lastError": last_error,
        # 第 2b 步：账记到第几章（停在哪一章、为什么）、地图做了几段 / 共几段。
        "threads": open_threads.status_block(open_threads.read_state(package, book, digests, MAX_ATTEMPTS)),
        "map": book_map.status_block(book_map.read_map(package, book, digests)),
    }


def _chapter_view(index: int, chapter: ChapterText, row: Digest | None, worker: Organizer | None) -> dict[str, Any]:
    state = state_of(chapter, row)
    shown = row if row is not None and row.text_hash is not None and state in ("done", "stale") else None
    error = None
    if row is not None and row.error is not None and row.error_hash == chapter.hash:
        error = {"code": row.error, "message": error_sentence(row.error), "detail": row.error_detail or "", "at": row.error_at,
                 "attempts": row.attempts}
    return {
        "index": index,
        "chapterId": chapter.id,
        "title": chapter.title,
        "state": state,
        "working": worker is not None and worker.current == chapter.id,
        "paragraphCount": shown.paragraph_count if shown else None,
        "summary": shown.summary if shown else None,
        "keyEvents": [{"fromParagraph": one.get("from_paragraph"), "toParagraph": one.get("to_paragraph"), "text": one.get("text")}
                      for one in shown.key_events] if shown else [],
        "names": [{"name": one.get("name"), "kind": one.get("kind")} for one in shown.names] if shown else [],
        "opened": [{"text": one.get("text"), "paragraph": one.get("paragraph")} for one in shown.opened] if shown else [],
        "resolved": [{"text": one.get("text"), "paragraph": one.get("paragraph")} for one in shown.resolved] if shown else [],
        "model": shown.model if shown else None,
        "builtAt": shown.built_at if shown else None,
        "error": error,
    }


def organizer_chapters(package: str | Path, first: int | None, last: int | None, worker: Organizer | None) -> dict[str, Any]:
    """`GET /organizer/chapters?from=&to=`：按书序第 `first` 到第 `last` 章（1 起、含两头，最多 `CHAPTER_PAGE_LIMIT` 章）的整理结果和状态。
    过期的照旧给上一版（段号是那一版正文的）。"""
    book = read_book(package, migrate=True) or []
    digests = organizer_store.read_digests(package)
    start = first if first is not None else 1
    end = min(len(book), last if last is not None else len(book), start + CHAPTER_PAGE_LIMIT - 1)
    end = max(end, start - 1)
    return {
        "total": len(book),
        "first": start,
        "last": end,
        "chapters": [_chapter_view(index, chapter, digests.get(chapter.id), worker)
                     for index, chapter in enumerate(book[start - 1:end], start=start)],
    }


def organizer_threads(package: str | Path, status: str, before: int | None, offset: int, limit: int) -> dict[str, Any]:
    """`GET /organizer/threads`（第 2b 步，`open_threads.threads_page`）。"""
    book = read_book(package, migrate=True) or []
    return open_threads.threads_page(open_threads.read_state(package, book, organizer_store.read_digests(package), MAX_ATTEMPTS),
                                     status, before, offset, limit)


def organizer_map(package: str | Path) -> dict[str, Any]:
    """`GET /organizer/map`（第 2b 步，`book_map.api_view`）。"""
    book = read_book(package, migrate=True) or []
    rows = organizer_store.read_segments(package)
    made = book_map.book_map(book_map.segments(book, book_map.read_volumes(package) if book else {}), rows,
                             organizer_store.read_digests(package))
    return book_map.api_view(made, rows)


def pause(package: str | Path) -> None:
    organizer_store.set_paused(package, True)


def resume(package: str | Path, worker: Organizer | None) -> None:
    """作者点「继续」：暂停那一格关掉；跑着的那一个停下了（密钥被拒、连错）也接着来。"""
    organizer_store.set_paused(package, False)
    if worker is not None:
        worker.resume()


def rebuild(package: str | Path) -> None:
    """全部重建：清掉这本书的整理结果从头来（`organizer_store.clear_digests`）。"""
    organizer_store.clear_digests(package)


__all__ = [
    "CHAPTER_PAGE_LIMIT", "ChapterDigestOutput", "ChapterText", "Organizer", "OrganizerSupervisor", "chapter_prompt",
    "chapter_text", "clean", "error_code", "error_sentence", "instructions", "ledger_error_sentence", "map_error_sentence", "organizer_chapters",
    "organizer_map", "organizer_status", "organizer_threads", "pause",
    "read_book", "rebuild", "resume", "state_of", "text_hash",
]
