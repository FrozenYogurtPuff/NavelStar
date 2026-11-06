from __future__ import annotations

from bisect import bisect_right
from collections.abc import Collection, Mapping
from typing import Any, cast

from .field_templates import summary_line
from .projection import field_values_at, project, version_at
from .rule_scopes import rule_entry
from .skills import resident_skills
from .text_metrics import manuscript_character_count

BUDGET = 4000
CAP = 5

Item = dict[str, Any]
Work = Mapping[str, Any]


def _items(work: Work, key: str) -> list[Item]:
    return [cast(Item, item) for item in work.get(key, [])]


def _time_nodes(work: Work) -> list[Item]:
    nodes = _items(work, 'timeNodes')
    children: dict[Any, list[Item]] = {}
    for n in nodes: children.setdefault(n.get('parentId'),[]).append(n)
    for xs in children.values(): xs.sort(key=lambda n:(n.get('position',0),n.get('id','')))
    out=[]; seen=set()
    def visit(parent: Any) -> None:
        for n in children.get(parent,[]):
            if n['id'] in seen: continue
            seen.add(n['id']); out.append(n)
            if n.get('kind')=='folder': visit(n['id'])
    visit(None)
    for n in nodes:
        if n['id'] not in seen:
            seen.add(n['id']); out.append(n)
            if n.get('kind')=='folder': visit(n['id'])
    return out

# ~~`_point_ranks` / `_rank(work, value)` / `_time_title(work, value)`~~：每调一次都把整条时间轴重排一遍，清单里每排一张卡调好几次。判法原样搬进
# `_Points`（一次调用量一遍，单子 order-be-tool-caps）。
def _narrative(work: Work) -> tuple[dict[str, int], dict[str, tuple[int, int]], dict[str, int]]:
    index={}; spans={}; order={}; known={v['id'] for v in _items(work,'volumes')}
    cs=[c for v in _items(work,'volumes') for c in _items(work,'chapters') if c.get('volumeId')==v['id']]
    cs += [c for c in _items(work,'chapters') if c.get('volumeId') is None or c.get('volumeId') not in known]
    slot=0
    for ordinal,c in enumerate(cs):
        start=slot; order[c['id']]=ordinal; index[c['id']]=slot; slot+=1
        for b in sorted(c.get('beats',[]),key=lambda b:b.get('position',0)): index[f"{c['id']}:{b['id']}"]=slot; slot+=1
        spans[c['id']]=(start,slot-1)
    return index,spans,order

def _chapter_label(
    work: Mapping[str, Any], chapter_id: str, order: Mapping[str, int]
) -> str:
    chapter = next(
        (item for item in _items(work, 'chapters') if item.get('id') == chapter_id),
        None,
    )
    if chapter is None:
        return '已失效的章'
    ordinal = order.get(chapter_id)
    number = '' if ordinal is None else f'第{ordinal + 1}章'
    name = chapter.get('title', '') or '未命名'
    return ' '.join(part for part in (number, name) if part)

# ~~`_nindex(work, p)` / `_span_covers(work, ref, p)`~~：每调一次都把全书的叙事先后（`_narrative`）重建一遍，清单里每一章各调两次——608 章的书看最后
# 一章要 86 秒（EXP-BATCH2 单 3 · M5，单子 order-be-tool-caps）。叙事先后一次调用只建一份（`StoryTimes.slot` / `StoryTimes.index` / `spans`），
# 同前端 `model.ts` 的 `orderCache`；引用盖不盖得住同 `StoryTimes.refs`。
def _node(work: Work, nid: str) -> Item | None: return next((n for n in _items(work,'nodes') if n.get('id')==nid),None)
def _ancestors(work: Work, node: Mapping[str, Any]) -> list[Item]:
    out=[]; seen={node.get('id')}; parent=node.get('parentId')
    while parent and parent not in seen:
        n=_node(work, cast(str, parent))
        if not n:break
        out.append(n); seen.add(parent); parent=n.get('parentId')
    return out
def _ref_precision(r: Mapping[str, Any]) -> str:
    return 'beat' if r['from'].get('beatId') or r['to'].get('beatId') else 'chapter'


class StoryTimes:
    """「此刻」那一套故事时间的推法（计划引用 → 章标注 → 继承 → 顺延；前端 `model.ts` 的 `currentStoryTime` 同一套），一本书只量一遍：叙事先后、
    每条引用盖住的那一段、每一处直接推出来的时间、顺延到每一处的时间各算一次。`_current_story_time` / `_story_direct` 就是它的 `at` / `direct`，
    判法一条没改；读工具要每一章的故事时间（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1）也照它（`chapter_story_times`），不另写一份。
    ~~每推一处都把叙事先后、全书的引用重算一遍~~：50 章、100 条引用的书逐章推一遍要二十多秒。"""

    def __init__(self, work: Work) -> None:
        self.work = work
        # 叙事先后一次建好（同前端 `orderCache`）：`index` 是每一处（章、章:节拍）的位次，`spans` 是每一章连同节拍占的那一段，`order` 是第几章（0 起）。
        self.index, self.spans, self.order = _narrative(work)
        self.chapters: dict[Any, Item] = {}
        for chapter in _items(work, 'chapters'):
            self.chapters.setdefault(chapter['id'], chapter)
        self.nodes: dict[Any, Item] = {}
        for node in _items(work, 'nodes'):
            self.nodes.setdefault(node.get('id'), node)
        # 每条引用和它盖住的那一段（叙事先后里的两头）；两头有一头对不上的哪儿都不盖（~~同 `_span_covers`~~，它删了，判法照旧）。两头不是 `from` / `to` 的（老形状、手搭的
        # 夹具）也哪儿都不盖：~~按 `r['from']` 取~~，读计划节点、读章现在也推时间，一条认不出的引用不该让整次读崩掉。
        self.refs: list[tuple[Item, Item, str, int, int]] = []
        for n in _items(work, 'nodes'):
            for r in n.get('textRefs', []):
                if not isinstance(r.get('from'), Mapping) or not isinstance(r.get('to'), Mapping):
                    continue
                a, b = self._endpoint(r['from']), self._endpoint(r['to'])
                if a is not None and b is not None:
                    self.refs.append((n, r, _ref_precision(r), min(a[0], b[0]), max(a[1], b[1])))
        self._carried: tuple[list[int], list[str | None]] | None = None

    def _endpoint(self, x: Mapping[str, Any]) -> tuple[int, int] | None:
        if x.get('beatId'):
            z = self.index.get(f"{x['chapterId']}:{x['beatId']}")
            return None if z is None else (z, z)
        chapter_id = x.get('chapterId')
        return self.spans.get(chapter_id) if isinstance(chapter_id, str) else None

    def slot(self, p: Mapping[str, Any]) -> int:
        return self.index.get(f"{p['chapterId']}:{p['beatId']}" if p.get('beatId') else p['chapterId'], -1)

    def _covering(self, p: Mapping[str, Any]) -> list[tuple[Item, Item, str]]:
        at = self.slot(p)
        return [(n, r, q) for n, r, q, lo, hi in self.refs if lo <= at <= hi]

    def _ancestors(self, node: Mapping[str, Any]) -> list[Item]:
        out = []; seen = {node.get('id')}; parent = node.get('parentId')
        while parent and parent not in seen:
            n = self.nodes.get(parent)
            if not n: break
            out.append(n); seen.add(parent); parent = n.get('parentId')
        return out

    def direct(self, p: Mapping[str, Any]) -> str | None:
        refs = self._covering(p)
        for precision in ('beat', 'chapter'):
            ids = {r.get('timePointId') for n, r, q in refs if q == precision and r.get('timePointId')}
            if len(ids) == 1:
                value = next(iter(ids))
                return value if isinstance(value, str) else None
            if len(ids) > 1: return None
        c = self.chapters.get(p['chapterId'])
        if c and isinstance(c.get('timePointId'), str): return str(c['timePointId'])
        owners = {a.get('timePointId') for n, r, q in refs for a in ([n] if n.get('timePointId') else self._ancestors(n)) if a.get('timePointId')}
        if len(owners) == 1:
            value = next(iter(owners))
            return value if isinstance(value, str) else None
        return None

    def carried(self, slot: int) -> str | None:
        """顺延：叙事先后里到 `slot`（含）为止，最后一处直接推得出来的时间。整本书顺一遍、记下每一处顺延到的，之后只查。"""
        if self._carried is None:
            chapters = _items(self.work, 'chapters')
            points = [{'chapterId': c['id'], 'beatId': None} for c in chapters] + [
                {'chapterId': c['id'], 'beatId': b['id']} for c in chapters for b in c.get('beats', [])]
            slots: list[int] = []; values: list[str | None] = []; carried = None
            for point in sorted(points, key=self.slot):
                t = self.direct(point)
                if t is not None: carried = t
                slots.append(self.slot(point)); values.append(carried)
            self._carried = (slots, values)
        slots, values = self._carried
        last = bisect_right(slots, slot)
        return values[last - 1] if last else None

    def at(self, p: Mapping[str, Any]) -> dict[str, Any]:
        refs = self._covering(p)
        conflicts: list[dict[str, Any]] = []
        beat_marked = [(n, r) for n, r, q in refs if q == 'beat' and r.get('timePointId')]
        beat_ids = {r['timePointId'] for n, r in beat_marked}
        if len(beat_ids) == 1 and not conflicts:
            return {'id': next(iter(beat_ids)), 'sourceNodeId': beat_marked[0][0]['id'], 'conflicts': []}
        if len(beat_ids) > 1:
            conflicts += [{'timePointId': r['timePointId'], 'nodeId': n['id'], 'refId': r['id']} for n, r in beat_marked]
        c = self.chapters.get(p['chapterId'])
        chapter_marked = [(n, r) for n, r, q in refs if q == 'chapter' and r.get('timePointId')]
        chapter_ids = {r['timePointId'] for n, r in chapter_marked}
        if not conflicts and len(chapter_ids) == 1:
            return {'id': next(iter(chapter_ids)), 'sourceNodeId': chapter_marked[0][0]['id'], 'conflicts': []}
        if len(chapter_ids) > 1:
            conflicts += [{'timePointId': r['timePointId'], 'nodeId': n['id'], 'refId': r['id']} for n, r in chapter_marked]
        if not conflicts and c and c.get('timePointId'):
            return {'id': c['timePointId'], 'conflicts': []}
        owners = []
        for n, r, q in refs:
            o = n if n.get('timePointId') else next((a for a in self._ancestors(n) if a.get('timePointId')), None)
            if o: owners.append((o, r))
        owner_ids = {o['timePointId'] for o, r in owners}
        if not conflicts and len(owner_ids) == 1: return {'id': next(iter(owner_ids)), 'sourceNodeId': owners[0][0]['id'], 'conflicts': []}
        if len(owner_ids) > 1:
            existing = {(x['nodeId'], x['timePointId']) for x in conflicts}
            conflicts += [{'timePointId': o['timePointId'], 'nodeId': o['id'], 'refId': r['id']} for o, r in owners if (o['id'], o['timePointId']) not in existing]
        return {'id': self.carried(self.slot(p)), 'conflicts': conflicts}


def _story_direct(work: Work, p: Mapping[str, Any]) -> str | None:
    return StoryTimes(work).direct(p)


def _current_story_time(work: Work, p: Mapping[str, Any]) -> dict[str, Any]:
    return StoryTimes(work).at(p)


def chapter_story_times(work: Work) -> dict[str, str | None]:
    """每一章（章那一级，不到节拍）的故事时间：同此刻那一套推法（`StoryTimes.at`），推不出来是 `None`。整本书量一遍。"""
    times = StoryTimes(work)
    return {str(chapter_id): times.at({'chapterId': chapter_id, 'beatId': None})['id'] for chapter_id in times.chapters}


def _node_label(work: Work, n: Mapping[str, Any]) -> str:
    parts: list[str] = []
    cur: Mapping[str, Any] | None = n
    while cur:
        sib = sorted([x for x in _items(work, 'nodes') if x.get('lineId') == cur.get('lineId') and x.get('parentId') == cur.get('parentId')], key=lambda x: x.get('position', 0))
        parts.append(str(next((i + 1 for i, x in enumerate(sib) if x['id'] == cur['id']), 0)))
        parent_id = cur.get('parentId')
        cur = _node(work, parent_id) if isinstance(parent_id, str) else None
    num='.'.join(reversed(parts)); line=next((l for l in _items(work,'lines') if l.get('id')==n.get('lineId')),None); return f'{line["title"]} · {num} {n.get("title","")}'.strip() if line else f'{num} {n.get("title","")}'.strip()
def _relation_title(work: Work, c: Mapping[str, Any]) -> str:
    """「沈砚 →怀疑→ 程录事」：箭头中间是关系线上的字（`value`，作者 10-06 起和分类 `type` 分开）；线上没写字就只一个箭头「沈砚 → 程录事」。"""
    cs={x.get('id'):x.get('title','') for x in _items(work,'concepts')}; arrow='→' if c.get('directed') else '—'; value=str(c.get('value',''))
    line=f'{arrow}{value}{arrow}' if value else arrow
    return f'{cs.get(c.get("aId"),"已失效的概念")} {line} {cs.get(c.get("bId"),"已失效的概念")}'
def _relation_send_title(work: Work, c: Mapping[str, Any]) -> str:
    cs={x.get('id'):x.get('title','') for x in _items(work,'concepts')}; join='对' if c.get('directed') else '与'; value=str(c.get('value',''))
    return f'{cs.get(c.get("aId"),"已失效的概念")}{join}{cs.get(c.get("bId"),"已失效的概念")}' + (f'（{value}）' if value else '')
def _occ(t: str, n: str) -> int:
    if not n:return 0
    out=0; p=0
    while out<3:
        p=t.find(n,p)
        if p<0:break
        out+=1;p+=len(n)
    return out
def _hits(c: Mapping[str, str], t: str) -> int: return 0 if not t.strip() else _occ(c['selection'],t)*6+_occ(c['plan'],t)*4+_occ(c['passage'],t)*3


class _Points:
    """一次调用里时间点的先后和名字只量一遍：`rank` 同 `_rank`、`title` 同 `_time_title`（那两个每调一次都把整条时间轴重排一遍）。"""

    def __init__(self, work: Work) -> None:
        nodes = _time_nodes(work)
        self.ranks = {n['id']: i for i, n in enumerate(n for n in nodes if n.get('kind') == 'point')}
        self.titles: dict[Any, str] = {}
        for n in nodes:
            if n.get('kind') == 'point':
                self.titles.setdefault(n.get('id'), str(n.get('title', '')))

    def rank(self, value: str | None) -> int:
        return -1 if value is None else self.ranks.get(value, -1)

    def title(self, value: str | None) -> str:
        return '初始' if value is None else self.titles.get(value, '未知时点')


def _card_entry(work: Work, c: Mapping[str, Any], kind: str, moments: list[str | None], now: str | None, reason: str, points: _Points) -> Item:
    rank=points.rank
    ordered=sorted(set(moments),key=rank); past=[i for i,x in enumerate(ordered) if x!=now and rank(x)<rank(now)]; future=[i for i,x in enumerate(ordered) if x!=now and rank(x)>=rank(now)]; words=['']*len(ordered)
    for p,i in enumerate(past):words[i]='先前' if len(past)==1 else ('稍后' if p==len(past)-1 else '更早')
    for i,x in enumerate(ordered):
        if x==now: words[i]='此刻'
    for p,i in enumerate(future):
        if ordered[i]!=now: words[i]='将来' if len(future)==1 or p==0 else '更远'
    vs=[]
    # 卡上的字段值（C2）：每个版本那一刻的值拼成一行（`field_templates.summary_line`），一格都没填就不带这个键——黄金合同里的老用例一个字不动。
    fields=next((list(x.get('fields') or []) for x in _items(work,'cardCategories') if x.get('kind')==kind and x.get('name')==c.get('type') and c.get('type')),[])
    for i,at in enumerate(ordered):
        v=version_at(work,c,at); labelled=len(ordered)>1 or at!=now; version={'at':at,'asOf':v['as_of'],'order':words[i] if labelled else '','name':points.title(at) if labelled else '','text':v['text']}
        line=summary_line(fields,field_values_at(work,c,fields,at)) if fields else ''
        if line: version['fields']=line
        vs.append(version)
    label=c.get('title','') if kind=='concept' else _relation_title(work,c)
    send_label=label if kind=='concept' else _relation_send_title(work,c)
    return {'id':f'card:{c["id"]}','section':'setting','title':label,'sendTitle':send_label,'badge':'◷ '+'+'.join(points.title(v['asOf']) for v in vs),'included':True,'available':True,'pinned':False,'note':'','reason':reason,'detail':{'kind':'card','cardId':c['id'],'cardKind':kind,'standing':project(work,c,now).get('state'),'moments':ordered,'versions':vs}}
def _tail_of(chapter: Mapping[str, Any], paragraphs: int) -> dict[str, Any]:
    """一章的结尾几段（同前端 `contextList.ts` 的 `cutTail`）：正文、字数、带了几段，和第一段在这一章里的段号（`first`）。分段同 read_chapter。"""
    from .agent_tools import _paragraph_ranges

    text = str(chapter.get('text', ''))
    ranges = _paragraph_ranges(text)
    taken = ranges[max(0, len(ranges) - paragraphs):]
    if not taken:
        return {'text': text, 'words': chapter.get('wordCount', 0) or manuscript_character_count(text), 'count': 0, 'first': 1}
    piece = text[taken[0][0]:taken[-1][1]]
    return {'text': piece, 'words': manuscript_character_count(piece), 'count': len(taken), 'first': len(ranges) - len(taken) + 1}


def build_context_list(work: Work, focus: Mapping[str, Any], now_id: str | None, options: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """按焦点和此刻算上下文清单。

    焦点落不到一章上（``chapterId`` 为 ``None``：整本书，书里还没有章；或者那一章不在书里）时，跟着「这一章」走的那几段
    一律空着——当前选区、计划链、章纲卷纲、关联正文；守则、设定、资料照常（2026-10-01）。~~写一行「未知章节」、
    再拿那个不存在的落点去算故事时间~~：前者是编出来的一章，后者在 ``chapterId`` 为 ``None`` 时直接抛
    （``None + ''``）。前端 ``contextList.ts`` 的 ``selectionSection`` 同一条规矩；黄金合同十二条都落在真有的章上。
    """
    # 叙事先后、故事时间（引用、顺延）、时间点的先后和名字，这一次调用各建一份（单子 order-be-tool-caps，EXP-BATCH2 单 3 · M5；同前端 `orderCache` /
    # `carriedCache`）。~~每看一章都重建一遍全书次序（`_nindex`）、每排一张卡都重排一遍时间轴（`_rank`）~~：608 章的书看最后一章要 86 秒，线程里跑、停止也停不下。
    times=StoryTimes(work); points=_Points(work)
    opt=options or {}; budget=opt.get('wordBudget',BUDGET); cap=opt.get('cap',CAP); at=focus['at']; ch=next((c for c in _items(work,'chapters') if c['id']==at.get('chapterId')),None); beat=next((b for b in (ch or {}).get('beats',[]) if b['id']==at.get('beatId')),None) if at.get('beatId') else None; sel=focus.get('selection',''); chapter_order=times.order; chapter_label=_chapter_label(work,ch['id'],chapter_order) if ch else ''; where=f'{chapter_label} ·「{beat["title"]}」这一节拍' if ch and beat else chapter_label
    story: dict[str, Any] = times.at(at) if ch else {'id': None, 'conflicts': []}
    ids=[x['nodeId'] for x in story['conflicts']] if story['conflicts'] else ([story['sourceNodeId']] if story.get('sourceNodeId') else []); chain: list[Mapping[str, Any]]=[]
    for nid in ids:
        node = _node(work, nid)
        if node is not None:
            for ancestor in list(reversed(_ancestors(work, node))) + [node]:
                if not any(y['id'] == ancestor['id'] for y in chain):
                    chain.append(ancestor)
    pe=[]
    for chain_node in chain:
        label = _node_label(work, chain_node)
        detail: dict[str, Any] = {'kind':'plan','nodeId':chain_node['id'],'body':chain_node.get('body','')}
        # 节点的字段值（C2 B 步）：按所在那条线的节点模板拼成一行（`field_templates.summary_line`，一行里看得出方向和作用），一格都没填
        # 就不带这个键——黄金合同里的老用例一个字不动。前端 `contextList.ts` 的 `planSection` 同一个拼法。
        line_fields=next((list(x.get('fields') or []) for x in _items(work,'lines') if x.get('id')==chain_node.get('lineId')),[])
        node_fields=summary_line(line_fields,chain_node.get('fieldValues') or {}) if line_fields else ''
        if node_fields: detail['fields']=node_fields
        pe.append({'id':f'plan:{chain_node["id"]}','section':'plan','title':label,'sendTitle':label,'badge':'','included':True,'available':True,'pinned':False,'note':'','reason':'当前计划节点' if chain_node['id'] in ids else '上级安排','detail':detail})
    if ch:
        v=next((x for x in _items(work,'volumes') if x['id']==ch.get('volumeId')),None)
        if v:
            outline = v.get('outline', '')
            pe.append({'id':f'plan:outline:volume:{v["id"]}','section':'plan','title':f'卷纲 · {v["title"]}','sendTitle':f'卷纲 · {v["title"]}','badge':f'{manuscript_character_count(outline)} 字' if outline else '还没写','included':bool(outline),'available':bool(outline),'pinned':False,'note':'','reason':'当前章所属卷','detail':{'kind':'outline','scope':'volume','volumeId':v['id'],'body':outline}})
        outline = ch.get('outline', '')
        label = f'章纲 · {_chapter_label(work, ch["id"], chapter_order)}'
        pe.append({'id':f'plan:outline:chapter:{ch["id"]}','section':'plan','title':label,'sendTitle':label,'badge':f'{manuscript_character_count(outline)} 字' if outline else '还没写','included':bool(outline),'available':bool(outline),'pinned':False,'note':'','reason':'当前章','detail':{'kind':'outline','scope':'chapter','chapterId':ch['id'],'body':outline}})
    # 「写作守则」那一段 = 常驻技能整段带上（`skills.resident_skills`，今天只有写作守则那一项）。文件技能是按需的，不进这张清单。
    # 适用范围（作者 10-21 使用意见第 8 条）：`options.ruleScopes` 是这一轮开场带全文的那几档（前端按作者在哪一页算），对不上的只列一行开头
    # （`rule_scopes.rule_entry`）；不给是每一条都带全文（和加这一格之前一样）。
    rule_scopes = (options or {}).get('ruleScopes')
    rule_entries=[rule_entry(r, rule_scopes) for skill in resident_skills(_items(work,'writingRules')) for r in skill.rules]
    selection_entries=[{'id':'selection','section':'selection','title':where,'sendTitle':where,'badge':'','included':True,'available':True,'pinned':False,'note':'','reason':'光标所在','detail':{'kind':'selection','where':where,'text':sel}}] if ch else []
    sections=[{'id':'rule','title':'写作守则','hint':f'{len(rule_entries)} 项','more':0,'entries':rule_entries},{'id':'selection','title':'当前选区','hint':'','more':0,'entries':selection_entries},{'id':'plan','title':'计划','hint':f'{len(pe)} 项','more':0,'entries':pe}]
    te=[]
    # 前面那几章各带结尾几段（`options.tailParagraphs`，同前端 `textSection` 的 T5）；不给照旧整章。`detail.firstParagraph` 是 `detail.text` 第一段在那一章
    # 里的段号（整章是 1，结尾几段从真段号起）：开场材料、read_context_list 照它标段号（单子 order-be-paragraph-markers）。
    tail=opt.get('tailParagraphs')
    def ce(c: Mapping[str, Any], inc: bool, current: bool, reason: str, piece: Mapping[str, Any] | None = None) -> Item:
        whole=c.get('wordCount',0) or manuscript_character_count(c.get('text','')); words=whole if piece is None else piece['words']; label=_chapter_label(work,c['id'],chapter_order)
        return {'id':f'text:{c["id"]}','section':'text','title':f'{label}（当前章）' if current else label,'sendTitle':label,'badge':f'{words} 字' if piece is None else f'结尾 {piece["count"]} 段 · {words} 字','included':inc,'available':True,'pinned':False,'note':'','reason':reason,'detail':{'kind':'chapter','chapterId':c['id'],'words':words,'text':c.get('text','') if piece is None else piece['text'],'current':current,'beatTitle':beat.get('title') if current and beat else None,'firstParagraph':1 if piece is None else piece['first']}}
    if ch:
        te.append(ce(ch,True,True,'当前章')); spent=ch.get('wordCount',0) or manuscript_character_count(ch.get('text','')); here=times.slot({'chapterId':ch['id'],'beatId':None}); earlier=sorted([(times.slot({'chapterId':c['id'],'beatId':None}),c) for c in _items(work,'chapters') if 0<=times.slot({'chapterId':c['id'],'beatId':None})<here and c.get('text','').strip()],reverse=True); listed=0
        for _,c in earlier:
            piece=None if tail is None else _tail_of(c,int(tail))
            listed+=1; w=(c.get('wordCount',0) or manuscript_character_count(c.get('text',''))) if piece is None else piece['words']
            # 前一章的结尾是保底的：超了预算也带上（同前端）。
            guaranteed=piece is not None and listed==1
            if guaranteed or spent+w<=budget:
                reason='前一章的结尾，超预算也带上' if guaranteed and spent+w>budget else ('往前补足字数预算' if piece is None else '往前补足字数预算（只带结尾几段）')
                te.append(ce(c,True,False,reason,piece)); spent+=w; continue
            te.append(ce(c,False,False,'超出字数预算',piece)); break
        inc=sum(x['detail']['words'] for x in te if x['included']); sections.append({'id':'text','title':'关联正文','hint':f'约 {inc} 字','more':max(0,len(earlier)-listed),'entries':te})
    else:sections.append({'id':'text','title':'关联正文','hint':'约 0 字','more':0,'entries':[]})
    beat_range = beat.get('range') if beat else None
    passage = (ch or {}).get('text', '')
    if beat_range and ch:
        passage = ch['text'][beat_range['start']:beat_range['end']]
    corpus: dict[str, str] = {'selection': str(sel), 'passage': str(passage), 'plan': '\n'.join(f'{chain_node.get("title","")}\n{chain_node.get("body","")}' for chain_node in chain)}
    concepts = _items(work, 'concepts')
    relations = _items(work, 'relations')
    direct = {c['id']: _hits(corpus, str(c.get('title', ''))) for c in concepts}
    scores = dict(direct)
    cards: list[tuple[int, int, str, Mapping[str, Any]]] = []
    for r in relations:
        if project(work,r,now_id).get('state')!='active': scores[r['id']]=0; continue
        a=direct.get(r.get('aId'),0); b=direct.get(r.get('bId'),0); scores[r['id']]=max(a,b)//2
        if a>0:scores[r.get('bId')]=scores.get(r.get('bId'),0)+a//2
        if b>0:scores[r.get('aId')]=scores.get(r.get('aId'),0)+b//2
    for kind,key in (('concept','concepts'),('relation','relations')):
        for c in _items(work,key):
            if project(work,c,now_id).get('state')=='active': cards.append((scores.get(c['id'],0),len(cards),kind,c))
    cards.sort(key=lambda x:(-x[0],x[1])); entries=[]
    selected_cards=cards[:cap]
    turning=[x for x in cards[cap:] if now_id is not None and now_id in x[3].get('snapshots',{}) and project(work,x[3],now_id).get('state')=='active']
    for score, _, kind, card in selected_cards + turning:
        own=(now_id is not None and now_id in card.get('snapshots',{}) and project(work,card,now_id).get('state')=='active'); moments=[now_id]
        if own:
            prior=[x for x in card.get('snapshots',{}) if points.rank(x)<points.rank(now_id)]
            moments=[max(prior,key=points.rank) if prior else None,now_id]
        entries.append(_card_entry(work,card,kind,moments,now_id,'此刻正在改变' if len(moments)>1 else '此刻成立',points))
    sections.append({'id':'setting','title':'关联设定与关系','hint':f'{len(entries)} 项','more':max(0,len(cards)-len(entries)),'entries':entries}); ms=sorted(_items(work,'materials'),key=lambda x:x.get('position',0)); ms.sort(key=lambda m:(-(_hits(corpus,m.get('title',''))+sum(_hits(corpus,p) for p in __import__('re').split(r'[、,，/／\s]+',m.get('useWhen','')) if len(p)>=2)),m.get('position',0))); ms=ms[:cap]; me=[{'id':f'material:{m["id"]}','section':'material','title':m['title'],'sendTitle':m['title'],'badge':'','included':True,'available':True,'pinned':False,'note':'','reason':f'用于{m["useWhen"]}' if m.get('useWhen') else '','detail':{'kind':'material','materialId':m['id'],'useWhen':m.get('useWhen',''),'body':m.get('body','')}} for m in ms]; sections.append({'id':'material','title':'关联参考资料','hint':f'{len(me)} 项','more':max(0,len(_items(work,'materials'))-len(me)),'entries':me}); return {'now':{'id':now_id,'title':points.title(now_id)},'focus':at,'sections':sections}


# ---------------------------------------------------------------------------
# 清单拼成送出去的那一串字（前端 `contextList.ts` 的 `renderContextList` / `renderEntry` / `joinBlocks` / `focusIds` 照搬；单子
# order-be-request-shape，EXP-BATCH4 单 17 · I6）。前端那一份是作者面板上确认过、随这一轮发来的（`forwardedProps.contextText`）；这一份只给
# 正文模型那一路用：交接单写的那一处不是作者点「开始撰写」时所在的那一章时，照写的那一处现算一份清单（`build_context_list`）再拼成字
# （`writer.target_opening`）。抬头、条目的写法和前端一字不差，前端改了这里跟着改。
# ---------------------------------------------------------------------------

SEND_HEADINGS: dict[str, str] = {
    'rule': '【写作守则 —— 全书通用，每一条都要照做】',
    'selection': '【正在写的位置】',
    'plan': '【这一段的安排 —— 是尚未写进正文的计划，不是已发生的正文】',
    'text': '【正文】',
    'setting': '【设定与关系】',
    'material': '【参考资料】',
    'note': '【笔记】',
    'passage': '【选区邻近 —— 光标 / 选区所在那一段和前后几段的原文，按段给，接着往下写时要接得上】',
    'beats': '【这一章的节拍进度 —— 写没写、写了多少】',
    'cast': '【此刻在场的人 —— 按此刻这一刻算】',
}
NOT_YET_HEADING = '【以下尚未在正文中发生 —— 可以埋伏笔、可以让读者隐约察觉，但不得写成已经发生的事，也不得让角色知道】'
ENDED_HEADING = '【以下已经不再成立 —— 是先前的样子，供对照，不要当作现状】'


def _join_blocks(blocks: list[str]) -> str:
    """两块里有一块不止一行就空一行，两条单行之间不空（前端 `joinBlocks`）。"""
    text = ''
    for index, block in enumerate(blocks):
        if index == 0:
            text = block
            continue
        gap = '\n\n' if '\n' in block or '\n' in blocks[index - 1] else '\n'
        text = f'{text}{gap}{block}'
    return text


def _focus_ids(focus: Mapping[str, Any]) -> str:
    return f"章 {focus.get('chapterId')}" if focus.get('beatId') is None else f"章 {focus.get('chapterId')} · 节拍 {focus.get('beatId')}"


def _render_entry(entry: Mapping[str, Any], focus: Mapping[str, Any]) -> str:
    """一条（前端 `renderEntry`）。"""
    from .agent_tools import numbered_text
    from .rule_scopes import rule_head, scope_label

    lines: list[str] = []
    detail = entry.get('detail', {})
    kind = detail.get('kind')
    send_title = str(entry.get('sendTitle', ''))
    if kind == 'rule':
        if detail.get('scope') is None:
            lines.append(f"{detail.get('ruleId')} · {detail.get('text', '')}")
        elif detail.get('brief'):
            lines.append(f"{detail.get('ruleId')} · （只对{scope_label(detail['scope'])}，写到这一类内容时会附上全文）{rule_head(str(detail.get('text', '')))}")
        else:
            lines.append(f"{detail.get('ruleId')} · （只对{scope_label(detail['scope'])}）{detail.get('text', '')}")
    elif kind == 'selection':
        lines.append(_focus_ids(focus))
        lines.append(str(detail.get('where', '')))
        if str(detail.get('text', '')).strip():
            lines.append(f"选区：{detail.get('text')}")
    elif kind == 'plan':
        fields = f"【{detail['fields']}】" if detail.get('fields') is not None else ''
        lines.append(f"{detail.get('nodeId')} · {send_title}{fields}")
        if str(detail.get('body', '')).strip():
            lines.append(str(detail['body']))
    elif kind == 'chapter':
        mark = ''
        if detail.get('current'):
            if detail.get('beatTitle'):
                mark = (f"（当前章，选区在 {focus.get('beatId')}「{detail['beatTitle']}」）" if focus.get('beatId')
                        else f"（当前章，选区在「{detail['beatTitle']}」）")
            else:
                mark = '（当前章）'
        lines.append(f"{detail.get('chapterId')} · {send_title}{mark}")
        if str(detail.get('text', '')).strip():
            lines.append(numbered_text(str(detail['text']), int(detail.get('firstParagraph', 1))))
    elif kind == 'brief':
        lines.append(send_title)
        if str(detail.get('text', '')).strip():
            lines.append(str(detail['text']))
    elif kind == 'card':
        versions = list(detail.get('versions', []))

        def fields_of(version: Mapping[str, Any] | None) -> str:
            return f"【{version['fields']}】" if version is not None and version.get('fields') is not None else ''

        if not any(version.get('order', '') != '' for version in versions):
            first = versions[0] if versions else None
            lines.append(f"{detail.get('cardId')} · {send_title}{fields_of(first)} —— {(first or {}).get('text', '')}")
        else:
            lines.append(f"{detail.get('cardId')} · {send_title}")
            lines.extend(f"  {version.get('order')}（{version.get('name')}）{fields_of(version)}—— {version.get('text')}" for version in versions)
    elif kind == 'material':
        lines.append(f"{detail.get('materialId')} · {send_title} —— {detail.get('body', '')}")
    elif kind == 'outline':
        owner = detail.get('volumeId') if detail.get('scope') == 'volume' else detail.get('chapterId')
        lines.append(f"{owner} · {send_title} —— {detail.get('body', '')}")
    elif kind == 'beat':
        lines.append(_focus_ids({'chapterId': detail.get('chapterId'), 'beatId': detail.get('beatId')}))
        lines.append(send_title)
        if str(detail.get('text', '')).strip():
            lines.append(str(detail['text']))
    elif kind == 'line':
        lines.append(f"{detail.get('lineId')} · {send_title}")
        lines.extend(f"{node.get('id')} · {node.get('label')}" for node in detail.get('nodes', []))
    elif kind in ('time', 'note'):
        owner = detail.get('timeNodeId') if kind == 'time' else detail.get('noteId')
        lines.append(f"{owner} · {send_title}")
        if str(detail.get('body', '')).strip():
            lines.append(str(detail['body']))
    if str(entry.get('note', '')).strip():
        lines.append(f"  作者说明：{entry['note']}")
    return '\n'.join(lines)


# 勾没勾跟着焦点走的那几段：「关联正文」是从焦点那一章往前数字数预算勾的（`build_context_list` 的 `te`，前端 `textSection` 同），换一处焦点，
# 同一章的勾就不是作者勾的了（在第 8 章那一份里第 3 章可能正好「超出字数预算」没勾）。
PAGE_TICKED_SECTIONS = frozenset({'text'})


def apply_ticks(listing: dict[str, Any], included_rule_ids: Collection[str] | None,
                context_included: Mapping[str, bool] | None, *, page_sections: Collection[str] = ()) -> dict[str, Any]:
    """后端重算的那一份清单照作者这一轮勾没勾改 ``included``（单子 order-be-unticked-rules，``contracts/context-ticks.json``）：守则照
    ``includedRuleIds``（没勾的 ``false``）；守则以外的条目 id 在 ``contextIncluded`` 里的照它，不在的照后端自己算的。~~一律 ``included: true``~~：
    作者取消勾选的也报成带进了开场。「关联正文」那一段的「约 N 字」跟着改过的勾重数。两格都没带（老前端）原样交回。

    ``page_sections``：这几段不照 ``contextIncluded``、照后端自己算的。``read_context_list`` 不给（它报的是作者发出去的那一份里有没有）；
    交接包照交接单写的那一处现算开场清单（``writer.target_opening``，BINT）给 ``PAGE_TICKED_SECTIONS``：作者在别的章发的那一份里，
    「关联正文」的勾是照那一章的字数预算勾的。原来在 ``agent_tools._ticked``，挪到这里两处共用。"""
    if included_rule_ids is None and context_included is None:
        return listing
    for section in listing.get('sections', []):
        entries = section.get('entries', [])
        follows_author = section.get('id') not in page_sections
        for entry in entries:
            detail = entry.get('detail', {})
            if detail.get('kind') == 'rule':
                if included_rule_ids is not None:
                    entry['included'] = str(detail.get('ruleId')) in included_rule_ids
            elif follows_author and context_included is not None and entry.get('id') in context_included:
                entry['included'] = context_included[str(entry['id'])]
        if section.get('id') == 'text':
            section['hint'] = f"约 {sum(int(entry['detail'].get('words', 0)) for entry in entries if entry['included'])} 字"
    return listing


def render_context_list(listing: Mapping[str, Any]) -> str:
    """清单送出去的那一串字（前端 `renderContextList`）：只收勾着、给得出的；设定那一段按此刻在不在场分三组，空的组不出抬头。"""
    focus = listing.get('focus') or {}
    blocks: list[str] = []
    for section in listing.get('sections', []):
        entries = [entry for entry in section.get('entries', []) if entry.get('included') and entry.get('available')]
        if not entries:
            continue
        if section.get('id') != 'setting':
            blocks.append(f"{SEND_HEADINGS.get(str(section.get('id')), '')}\n{_join_blocks([_render_entry(entry, focus) for entry in entries])}")
            continue

        def standing(entry: Mapping[str, Any]) -> str:
            detail = entry.get('detail', {})
            return str(detail.get('standing')) if detail.get('kind') == 'card' else 'active'

        for heading, wanted in ((SEND_HEADINGS['setting'], 'active'), (NOT_YET_HEADING, 'not-yet'), (ENDED_HEADING, 'ended')):
            group = [entry for entry in entries if standing(entry) == wanted]
            if group:
                blocks.append(f"{heading}\n{_join_blocks([_render_entry(entry, focus) for entry in group])}")
    return '\n\n'.join(blocks)
