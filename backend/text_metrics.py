import re

# Exact ECMAScript `\s` set. Python's `\s`/str.isspace() also remove U+001C-U+001F
# and miss U+FEFF, so neither can define the manuscript character-count contract.
_JAVASCRIPT_WHITESPACE = re.compile(
    "[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]"
)


def manuscript_character_count(text: str) -> int:
    return len(_JAVASCRIPT_WHITESPACE.sub("", text))
