"""纯 Python 的 Ed25519：拼包时给更新包的清单签名，程序升级时验签（调研 `docs/调研-本地更新包自动升级-20261027.md` 第九节，CONTROL 10-27 定签）。

包里自带的运行时不多装东西（`cryptography` 只在开发环境里有），所以带这一份：照 RFC 8032 第 6 节的 Python 参考写法（扩展坐标、
二进制展开的点乘），只签、验 Ed25519（不带 context、不预哈希）。慢（签一次、验一次各几十毫秒），只验一个签名，无所谓。

和 RFC 里那一段不一样的地方：
- 长度不对、点解不开、``s >= q`` 一律回 ``False``（RFC 的 ``verify`` 里签名长度不对那一句漏了 ``raise``）；
- 公开的只有 ``public_key`` / ``sign`` / ``verify`` 三个，参数都是 ``bytes``；
- **不防侧信道**（同 RFC 那一句说明）：拼包在作者自己的机器上签，程序只验公开的东西，用不着。

出处与许可（RFC 8032 的代码段照 IETF Trust 法律条款第 4.e 节，以简化 BSD 许可提供）：

    Copyright (c) 2017 IETF Trust and the persons identified as the document authors (S. Josefsson, I. Liusvaara).
    All rights reserved.

    Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following
    conditions are met:
    - Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
    - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided with the distribution.
    - Neither the name of Internet Society, IETF or IETF Trust, nor the names of specific contributors, may be used to endorse or
      promote products derived from this software without specific prior written permission.

    THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING,
    BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT
    SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
    DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
    INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
    NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

测试向量（RFC 8032 第 7.1 节五组）和与 `cryptography` 互相签、验在 `backend/tests/test_ed25519.py`。
"""
from __future__ import annotations

import hashlib

Point = tuple[int, int, int, int]

# 基域 Z_p、曲线常数 d、群的阶 q。
_P = 2**255 - 19
_D = -121665 * pow(121666, _P - 2, _P) % _P
_Q = 2**252 + 27742317777372353535851937790883648493
_SQRT_M1 = pow(2, (_P - 1) // 4, _P)


def _inv(x: int) -> int:
    return pow(x, _P - 2, _P)


def _sha512(data: bytes) -> bytes:
    return hashlib.sha512(data).digest()


def _sha512_mod_q(data: bytes) -> int:
    return int.from_bytes(_sha512(data), "little") % _Q


# 点用扩展坐标 (X, Y, Z, T) 表示：x = X/Z、y = Y/Z、x*y = T/Z。


def _add(p: Point, q: Point) -> Point:
    a = (p[1] - p[0]) * (q[1] - q[0]) % _P
    b = (p[1] + p[0]) * (q[1] + q[0]) % _P
    c = 2 * p[3] * q[3] * _D % _P
    d = 2 * p[2] * q[2] % _P
    e, f, g, h = b - a, d - c, d + c, b + a
    return (e * f, g * h, f * g, e * h)


def _mul(scalar: int, point: Point) -> Point:
    result: Point = (0, 1, 1, 0)  # 单位元
    while scalar > 0:
        if scalar & 1:
            result = _add(result, point)
        point = _add(point, point)
        scalar >>= 1
    return result


def _equal(p: Point, q: Point) -> bool:
    return (p[0] * q[2] - q[0] * p[2]) % _P == 0 and (p[1] * q[2] - q[1] * p[2]) % _P == 0


def _recover_x(y: int, sign: int) -> int | None:
    """由 y 和 x 的最低位求 x；求不出（不在曲线上）回 ``None``。"""
    if y >= _P:
        return None
    x2 = (y * y - 1) * _inv(_D * y * y + 1)
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = x * _SQRT_M1 % _P
    if (x * x - x2) % _P != 0:
        return None
    if (x & 1) != sign:
        x = _P - x
    return x


_G_Y = 4 * _inv(5) % _P
_G_X = _recover_x(_G_Y, 0)
assert _G_X is not None
_G: Point = (_G_X, _G_Y, 1, _G_X * _G_Y % _P)


def _compress(point: Point) -> bytes:
    z_inv = _inv(point[2])
    x = point[0] * z_inv % _P
    y = point[1] * z_inv % _P
    return int.to_bytes(y | ((x & 1) << 255), 32, "little")


def _decompress(data: bytes) -> Point | None:
    if len(data) != 32:
        return None
    y = int.from_bytes(data, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    return None if x is None else (x, y, 1, x * y % _P)


def _expand(secret: bytes) -> tuple[int, bytes]:
    if len(secret) != 32:
        raise ValueError("Ed25519 的私钥是 32 字节")
    digest = _sha512(secret)
    a = int.from_bytes(digest[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a, digest[32:]


def public_key(secret: bytes) -> bytes:
    """32 字节的私钥（RFC 8032 的 secret key，也就是种子）→ 32 字节的公钥。"""
    a, _prefix = _expand(secret)
    return _compress(_mul(a, _G))


def sign(secret: bytes, message: bytes) -> bytes:
    """对 ``message`` 签名，回 64 字节。同一把钥匙、同一段字节，签出来永远一样（Ed25519 是确定性的）。"""
    a, prefix = _expand(secret)
    public = _compress(_mul(a, _G))
    r = _sha512_mod_q(prefix + message)
    encoded_r = _compress(_mul(r, _G))
    h = _sha512_mod_q(encoded_r + public + message)
    s = (r + h * a) % _Q
    return encoded_r + int.to_bytes(s, 32, "little")


def verify(public: bytes, message: bytes, signature: bytes) -> bool:
    """签名对不对。长度不对、公钥或 R 不是曲线上的点、``s`` 不小于群的阶，都是不对。"""
    if len(public) != 32 or len(signature) != 64:
        return False
    point_a = _decompress(public)
    if point_a is None:
        return False
    encoded_r = signature[:32]
    point_r = _decompress(encoded_r)
    if point_r is None:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= _Q:
        return False
    h = _sha512_mod_q(encoded_r + public + message)
    return _equal(_mul(s, _G), _add(point_r, _mul(h, point_a)))
