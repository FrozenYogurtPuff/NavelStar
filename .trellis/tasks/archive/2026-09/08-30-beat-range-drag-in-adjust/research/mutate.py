#!/usr/bin/env python3
"""逐条跑变异：改源码 → 跑指定测试 → 记录红/绿 → 用 git checkout 改回。

`mutation-red-green.md` 里那份记录就是这个脚本跑出来的。落进 research/ 是为了
F1 那条新判据能被复跑——记录能读，但读不出来「换个写法还红不红」。

    python3 .trellis/tasks/archive/2026-09/08-30-beat-range-drag-in-adjust/research/mutate.py        # 全跑
    python3 .../mutate.py F1                                                          # 只跑一条
    python3 .../mutate.py M3-literal M3-bounds M8-literal M8-reaches                  # 跑几条

还原走 `git checkout -- <path>`，不做反向文本替换：有两条变异（M6/M7）替换完会
让锚点字符串在文件里出现两次，反向替换会喊「期望恰好一处匹配」然后把工作区留脏。

**跑之前先确认工作区干净**——`finally` 里的 `git checkout` 会连你没提交的改动一起冲掉。
"""
import subprocess, sys, os, json, re

# 仓库根：本文件在 <root>/.trellis/tasks/archive/2026-09/<task>/research/ 下，往上六层。
ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
FE = os.path.join(ROOT, "frontend")
MAN = "src/PlainTextManuscript.tsx"
VAW = "src/variants/VariantAWrite.tsx"

MUTATIONS = {}


def mut(name, edits, tests):
    MUTATIONS[name] = {"edits": edits, "tests": tests}


mut("M1", [(MAN,
  "    if (!takeoverActive || initialDragging !== null || dragging !== null) return;",
  "    if (!initialBeatSelection || initialDragging !== null) return;")],
  ["src/beatRangeDrag.test.tsx"])

mut("M2", [(MAN,
  "        start: paragraphs[startIndex].from,\n        end: paragraphs[endIndex].to,",
  "        start: paragraphs[startIndex].from,\n        end: paragraphs[endIndex].from,")],
  ["src/beatRangeDrag.test.tsx"])

# M3 字面版：只放开 anchor 的 clamp（任务书写的那一处）
mut("M3-literal", [(MAN,
  "    const anchor = clamp(paragraphIndex, minimum, maximum);",
  "    const anchor = paragraphIndex;")],
  ["src/beatRangeDrag.test.tsx"])

# M3 上界版：把 minimum / maximum 本身放开（拖动目标的夹子在这里）
mut("M3-bounds", [(MAN,
  "    const minimum = previousPreviousSpan?.end !== undefined\n      ? previousPreviousSpan.end + 1\n      : 0;\n    const maximum = nextNextSpan?.start !== undefined\n      ? nextNextSpan.start - 1\n      : paragraphs.length - 1;",
  "    const minimum = 0;\n    const maximum = paragraphs.length - 1;")],
  ["src/beatRangeDrag.test.tsx"])

mut("M4", [(MAN,
  """        const editor = editorRef.current;
        if (editor !== null) {
          switchBeatToParagraph(
            initialDragging.pressedParagraphIndex,
            manuscriptParagraphRanges(normalizeEditorText(editor)),
          );
        }""",
  """        const editor = editorRef.current;
        const nativeSelection = window.getSelection();
        if (
          editor !== null &&
          nativeSelection !== null &&
          nativeSelection.anchorNode !== null &&
          editor.contains(nativeSelection.anchorNode)
        ) {
          const offset = rangeOffset(
            editor,
            nativeSelection.anchorNode,
            nativeSelection.anchorOffset,
          );
          const caretParagraphs = manuscriptParagraphRanges(
            normalizeEditorText(editor),
          );
          switchBeatToParagraph(
            closestParagraphIndex(caretParagraphs, offset),
            caretParagraphs,
          );
        }""")],
  ["src/beatRangeDrag.test.tsx"])

mut("M5", [(MAN,
  "      if (initialDragMovedRef.current) {",
  "      if (true) {")],
  ["src/beatRangeDrag.test.tsx"])

mut("M6", [(MAN,
  """      if (initialDragMovedRef.current) {
        if (updates !== null) {
          onBeatRangesCommitRef.current?.(
            updates,
            "drag",""",
  """      if (initialDragMovedRef.current) {
        if (updates !== null) {
          onBeatRangesCommitRef.current?.(
            updates,
            "initial",""")],
  ["src/beatRangeDrag.test.tsx"])

mut("M7", [(MAN,
  """      if (initialBeatSelection) {
        onInitialBeatSelectionCancelRef.current?.();
      }""",
  """      onInitialBeatSelectionCancelRef.current?.();""")],
  ["src/beatRangeDrag.test.tsx"])

# M8 字面版：只把守卫里的模式判断拿掉。这一条**永远绿**，留着是证据本身：
# 退出后没有 band 是 active，函数在 `active === undefined` 就早退了，
# preventDefault() 根本够不着——守卫存在不等于守卫守得住。
mut("M8-literal", [(MAN,
  "    const takeoverActive = initialBeatSelection || beatModeActive;",
  "    const takeoverActive = true;")],
  ["src/beatRangeDrag.test.tsx"])

# M8 加强版：同时让 active 兜底，才够得着 preventDefault()
mut("M8-reaches", [(MAN,
  "    const takeoverActive = initialBeatSelection || beatModeActive;",
  "    const takeoverActive = true;"),
  (MAN,
  "    const active = beatBands[activeIndex];",
  "    const active = beatBands[activeIndex] ?? beatBands[0];")],
  ["src/beatRangeDrag.test.tsx"])

mut("M9", [(VAW,
  '"在正文里上下拖动就改这个节拍的范围，点一下切到别的节拍；横向起止控制柄照旧可用。范围按整段吸附，一次回车就是一段。"',
  '"上下拖动正文中的横向起止控制柄；范围按整段吸附，一次回车就是一段。"')],
  ["src/variants/VariantAWrite.test.tsx"])

mut("M10", [(MAN,
  "          onMouseUp={syncSelection}",
  """          onMouseUp={() => {
            resetFocus();
            syncSelection();
          }}""")],
  ["src/beatRangeDrag.test.tsx"])

# F1（Pi 复评）：把跨段判定改回「两个夹过的数比」。按下点在允许范围之外时两边夹到
# 同一个边界值，跨段完全不可见，一次真拖动被读成点击。
mut("F1", [(MAN,
  "      if (paragraphIndex !== initialDragging.pressedParagraphIndex) {",
  "      if (current !== initialDragging.anchorParagraphIndex) {")],
  ["src/beatRangeDrag.test.tsx"])


def run(tests):
    out = subprocess.run(
        ["rtk", "proxy", "npx", "vitest", "run", *tests, "--reporter=verbose"],
        cwd=FE, capture_output=True, text=True)
    return out.stdout + out.stderr


def apply(edits):
    for path, old, new in edits:
        full = os.path.join(FE, path)
        s = open(full).read()
        if s.count(old) != 1:
            raise SystemExit(f"{path}: 期望恰好一处匹配，实际 {s.count(old)} 处\n{old[:120]}")
        open(full, "w").write(s.replace(old, new))


def summarize(text):
    fails = re.findall(r"FAIL\s+(\S+) > (.+)", text)
    errs = re.findall(r"^(AssertionError|TypeError|ReferenceError|Error): (.+)$",
                      text, re.M)
    tally = re.search(r"^\s*Tests\s+(.+)$", text, re.M)
    return {
        "tally": tally.group(1).strip() if tally else "?",
        "failed": [f"{f[0]} > {f[1].strip()}" for f in fails],
        "errors": [f"{e[0]}: {e[1].strip()}" for e in errs],
    }


if __name__ == "__main__":
    which = sys.argv[1:] or list(MUTATIONS)
    results = {}
    for name in which:
        m = MUTATIONS[name]
        apply(m["edits"])
        try:
            text = run(m["tests"])
        finally:
            subprocess.run(["git", "checkout", "--",
                            *{"frontend/" + e[0] for e in m["edits"]}],
                           cwd=ROOT, check=True)
        results[name] = summarize(text)
        print(f"### {name}: {results[name]['tally']}")
        for f in results[name]["failed"]:
            print("   RED  " + f)
        for e in results[name]["errors"][:6]:
            print("        " + e)
    # 想留一份机读的：MUTATE_JSON=/path/to/out.json python3 .../mutate.py
    target = os.environ.get("MUTATE_JSON")
    if target:
        json.dump(results, open(target, "w"), ensure_ascii=False, indent=2)
