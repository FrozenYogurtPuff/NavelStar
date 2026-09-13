#!/usr/bin/env python3
"""把 index.html 引的那两个 Google 字体下到本地，产出 `fonts-local.css`。

为什么要自托管：headless chromium 直连 fonts.googleapis.com 时，`document.fonts.check`
一直是 false——字体没落地，编辑器掉回 Songti SC、标签掉回 PingFang。
拿掉回去的字体量出来的字形盒是**假数**，而这一整套结论就是靠字形盒撑的。

只下覆盖到探针字符的那几个子集（Google 把 SC 字体切成 100+ 片），
所以是十几个文件、不是几百个。跑完在同目录生成 fonts-local.css，两个页面直接引它。

    python3 fetch-fonts.py

注意：字体文件本身**不入库**（体积 + 许可），这个脚本入库。
"""

import os
import re
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CSS_URL = (
    "https://fonts.googleapis.com/css2"
    "?family=Noto+Sans+SC:wght@400;500;600;700"
    "&family=Noto+Serif+SC:wght@400;600;700"
    "&display=swap"
)
# 必须带浏览器 UA，否则 Google 回的是 ttf 而不是 woff2 分片
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
)

# 两个页面里出现的全部字符：正文四行 + 标签「名册」
PROBE_TEXT = "第一二三四行的正文用来量距字形盒收尾，名册"

# 只留这三副：正文 serif 400、标签 sans 400/500（`font-medium` 是 500）
WANTED = {("Noto Serif SC", 400), ("Noto Sans SC", 400), ("Noto Sans SC", 500)}


def unicode_ranges(raw: str):
    out = []
    for part in raw.split(","):
        part = part.strip().replace("U+", "")
        if "-" in part:
            low, high = part.split("-")
            out.append((int(low, 16), int(high, 16)))
        else:
            out.append((int(part, 16), int(part, 16)))
    return out


def main() -> None:
    request = urllib.request.Request(CSS_URL, headers={"User-Agent": UA})
    css = urllib.request.urlopen(request).read().decode("utf-8")

    needed = {ord(char) for char in PROBE_TEXT}
    fonts_dir = os.path.join(HERE, "fonts")
    os.makedirs(fonts_dir, exist_ok=True)

    faces, downloaded = [], set()
    for block in re.findall(r"@font-face\s*\{(.*?)\}", css, re.S):
        family = re.search(r"font-family:\s*'([^']+)'", block)
        weight = re.search(r"font-weight:\s*(\d+)", block)
        url = re.search(r"url\((https://[^)]+)\)", block)
        ranges = re.search(r"unicode-range:\s*([^;]+);", block)
        if not (family and weight and url and ranges):
            continue
        family, weight, url = family.group(1), int(weight.group(1)), url.group(1)
        if (family, weight) not in WANTED:
            continue
        spans = unicode_ranges(ranges.group(1))
        if not any(low <= cp <= high for cp in needed for low, high in spans):
            continue
        name = url.rsplit("/", 1)[-1]
        if name not in downloaded:
            urllib.request.urlretrieve(url, os.path.join(fonts_dir, name))
            downloaded.add(name)
        # `font-display: block` 而不是 swap：量的时候宁可等，也不要量到回退字体
        faces.append(
            f"@font-face{{font-family:'{family}';font-style:normal;"
            f"font-weight:{weight};font-display:block;"
            f"src:url(fonts/{name}) format('woff2');"
            f"unicode-range:{ranges.group(1)};}}"
        )

    with open(os.path.join(HERE, "fonts-local.css"), "w", encoding="utf-8") as out:
        out.write("\n".join(faces))
    print(f"{len(faces)} 个 @font-face，{len(downloaded)} 个 woff2 → fonts-local.css")


if __name__ == "__main__":
    main()
