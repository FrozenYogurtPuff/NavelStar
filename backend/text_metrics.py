import re

# Exact ECMAScript `\s` set. Python's `\s`/str.isspace() also remove U+001C-U+001F
# and miss U+FEFF, so neither can define the manuscript character-count contract.
_JAVASCRIPT_WHITESPACE = re.compile(
    "[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]"
)


def manuscript_character_count(text: str) -> int:
    return len(_JAVASCRIPT_WHITESPACE.sub("", text))


INVISIBLE = "\ufeff\u200b\u200c\u200d\u2060"
"""看不见的那几个字符（BOM、零宽空格、零宽连接符……）：认空白行时和空白一样算。"""


def is_blank_char(char: str) -> bool:
    return char.isspace() or char in INVISIBLE


def is_blank_line(line: str) -> bool:
    """整行只有空白（空格、制表符、全角空格、不换行空格……）和看不见的字符（`INVISIBLE`）：算空行。导入（`txt_import._body`）和 AI 写进
    正文的字（`agent_tools.shaped_prose`）同一个口径（作者 11-19：段与段之间不留空行）。"""
    return all(is_blank_char(char) for char in line)
