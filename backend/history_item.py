"""历史记录像 Time Machine 的第二步（单 31 ② ③，作者 11-10 批；单子 order-be-history-tm 第二步，合同 `contracts/history-item.json`）。

## ② 比对里每一条都能「只拿回这一样」

`GET /history/{versionId}/take-back?kind=&id=` 先看会怎样（不写），`POST` 同一条真拿回。`kind` / `id` 同 `/history/compare` 清单里那一条
（`history_compare` 的 15 类；分类的 id 是「`concept` / `relation`:名字」，同比对）。

- **现在还在的**（`replace`）：换回那一份里的样子——比对那一类比的每一格（`history_compare` 文件头那张表），连「位置」「顺序」：
  换了组的放回那一份里那一组；同一组里的先后，放到那一份里紧挨在它前面、现在也还在这一组的那一条后面（前面的都没了就放最前）。
- **现在已经删掉的**（`putBack`）：照那一份里的样子放回原来的位置（位置同上）。只放这一条本身——卷不带它的章、故事线不带它的节点、
  文件夹不带里面的笔记：那几样各是比对里的一条，要一起回来就各自拿回（或者「还原到这一份」整本）。
- **那一份里还没有的**（那之后新加的）：`none`，拿不回——拿回就是删掉它，那走删除（带墓碑、时间线上找得回）。
- **章**：正文和节拍照「只拿回这一章」（`take_back.take_back_chapter`）那一套摆；名字、时间点、所在的卷和先后也换回。章纲是另一类
  （`chapterOutline`），不跟着。
- **节拍**：名字、颜色、所在的章；范围是那一份里那一章的偏移——两章正文一样就照原样，不一样就沿逐字对照映到现在的正文上再吸附到整段
  （同「只拿回这一章」里后建的那几个），落不下（字没了、和别的节拍重叠）就没落位（范围空着，回包 `unplacedBeatIds`）。
- **作品名**（`work`）：只有名字。

## 牵连（`needs`）

拿回这一样要用到、现在书里却没有了的那几样（那一份里有就能一起拿回，`available`；那一份里也没有就拿不回）。不勾（`also` 里没有）就
409 `needs_more`，`detail` 说清缺哪几样、`needs` 同预览；勾了一起回。牵连的牵连一起列（摊平、不重复）。

| 类 | 要先有的 |
|---|---|
| 章 | 它在的卷、它定在的时间点 |
| 章纲 | 那一章 |
| 节拍 | 它在的章 |
| 计划节点 | 它在的故事线、上级节点、定在的时间点、对应正文指着的章 / 节拍 |
| 时间点 / 时间文件夹 | 它在的文件夹 |
| 设定卡 | 存在时间、随时间变的说明、字段值定在的那几个时间点；它的分类 |
| 关系卡 | 两头的卡；同设定卡那几个时间点、分类 |
| 笔记 | 它在的文件夹 |
| 笔记文件夹 | 上一级文件夹 |
| 卷、故事线、分类、资料、守则、作品名 | 没有 |

## 怎么做

- 先读那一份（只读打开），算好要写的，再存「还原前」（`history.before_restore`，同「只拿回这一章」、整本还原）：拿回本身也能从历史退回去。
- 一个写事务里写完这一条和勾上的牵连、作品修订号 +1；半路出错整笔回滚（「还原前」那一份留着，书一个字不动）。
- 路由挂在 `/history/...` 下：不打「当天第一次改动前」那一份（`app.history_write_guard`，同「只拿回这一章」）。

## ③ 按样东西查

`GET /history/item?kind=&id=`：这一样在各份存档里的样子，新的在前——每一份里它在不在、叫什么、相比列表里紧挨在下面那一份怎么了（同
`GET /history` 那一行的摘要，只看这一样）；另带「现在」那一行（相比最近一份）。从任一份「只拿回这一版」走上面 ② 那一条。
比对按名字搜、只看删掉 / 改过 / 新增、按类筛：`GET /history/compare` 的 `q` / `change` / `kind`（后端筛：清单已经在进程里算好，筛一下不多花）。
"""
from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import HTTPException

from .history_compare import HistoryKind

NOT_READY = "接口已定，实现在下一笔（HIST2 IFACE）"


class TakeBackRefused(Exception):
    """拿不回 / 牵连没勾全：409。"""

    def __init__(self, error: str, detail: str, needs: list[dict[str, Any]] | None = None) -> None:
        super().__init__(detail)
        self.error, self.detail, self.needs = error, detail, needs

    def body(self) -> dict[str, Any]:
        body: dict[str, Any] = {"error": self.error, "detail": self.detail}
        if self.needs is not None:
            body["needs"] = self.needs
        return body


def filter_comparison(result: dict[str, Any], *, q: str | None = None, change: Sequence[str] | None = None,
                      kind: Sequence[str] | None = None) -> dict[str, Any]:
    """比对清单按名字（子串，不分大小写）、哪几种改动、哪几类筛。`counts` / `plus` / `minus` / `chapterIds` 照旧是整份的。"""
    needle = (q or "").strip().casefold()
    changes = [
        one for one in result["changes"]
        if (not needle or needle in str(one["name"]).casefold())
        and (not change or one["change"] in change)
        and (not kind or one["kind"] in kind)
    ]
    return {**result, "changes": changes}


def item_history(package: str, kind: HistoryKind, item_id: str) -> dict[str, Any]:
    raise HTTPException(status_code=501, detail=NOT_READY)


def take_back_preview(package: str, version_id: str, kind: HistoryKind, item_id: str) -> dict[str, Any]:
    raise HTTPException(status_code=501, detail=NOT_READY)


def take_back_item(package: str, version_id: str, kind: HistoryKind, item_id: str,
                   also: list[tuple[str, str]]) -> dict[str, Any]:
    raise HTTPException(status_code=501, detail=NOT_READY)
