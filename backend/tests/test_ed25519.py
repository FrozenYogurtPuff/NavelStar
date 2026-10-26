"""纯 Python 的 Ed25519（`backend/ed25519.py`）：更新包的清单靠它签、靠它验（调研 `docs/调研-本地更新包自动升级-20261027.md` 第九节）。

- RFC 8032 第 7.1 节的五组测试向量都过（`fixtures/rfc8032-ed25519.json`，从 RFC 原文逐字取出）；
- 和开发环境里的 `cryptography` 互相签、验（包里不带它，这里只拿它当对照）；
- 改一个字节、换一把钥匙、长度不对、``s`` 越界，都验不过。
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

import pytest

from backend import ed25519

VECTORS: list[dict[str, Any]] = json.loads(
    (Path(__file__).parent / "fixtures" / "rfc8032-ed25519.json").read_text(encoding="utf-8")
)["vectors"]


def test_the_fixture_holds_all_five_rfc_vectors() -> None:
    assert [vector["name"] for vector in VECTORS] == ["1", "2", "3", "1024", "SHA(abc)"]
    assert [len(bytes.fromhex(vector["message"])) for vector in VECTORS] == [0, 1, 2, 1023, 64]
    # 最后一组的消息是 SHA-512("abc")：取出来的字节没走样。
    assert VECTORS[4]["message"] == hashlib.sha512(b"abc").hexdigest()


@pytest.mark.parametrize("vector", VECTORS, ids=[vector["name"] for vector in VECTORS])
def test_rfc8032_vectors(vector: dict[str, Any]) -> None:
    secret, public = bytes.fromhex(vector["secret"]), bytes.fromhex(vector["public"])
    message, signature = bytes.fromhex(vector["message"]), bytes.fromhex(vector["signature"])
    assert ed25519.public_key(secret) == public
    assert ed25519.sign(secret, message) == signature
    assert ed25519.verify(public, message, signature)


def test_a_changed_byte_another_key_or_a_bad_length_does_not_verify() -> None:
    vector = VECTORS[2]
    public, message, signature = (bytes.fromhex(vector[key]) for key in ("public", "message", "signature"))
    assert not ed25519.verify(public, message + b"\x00", signature)
    assert not ed25519.verify(public, bytes([message[0] ^ 1]) + message[1:], signature)
    assert not ed25519.verify(public, message, bytes([signature[0] ^ 1]) + signature[1:])
    assert not ed25519.verify(public, message, signature[:32] + bytes([signature[32] ^ 1]) + signature[33:])
    assert not ed25519.verify(bytes.fromhex(VECTORS[0]["public"]), message, signature)
    assert not ed25519.verify(public, message, signature[:63])
    assert not ed25519.verify(public[:31], message, signature)
    # s 不小于群的阶：拒（同一个 R、s 加上 q 的那一份，数学上「等价」，照 RFC 一律不认）。
    s = int.from_bytes(signature[32:], "little") + ed25519._Q
    assert s < 2**256
    assert not ed25519.verify(public, message, signature[:32] + s.to_bytes(32, "little"))


def test_a_secret_key_of_the_wrong_size_is_refused() -> None:
    with pytest.raises(ValueError):
        ed25519.public_key(b"\x00" * 31)
    with pytest.raises(ValueError):
        ed25519.sign(b"\x00" * 33, b"")


def test_signs_and_verifies_against_cryptography_both_ways() -> None:
    crypto = pytest.importorskip("cryptography.hazmat.primitives.asymmetric.ed25519")
    serialization = pytest.importorskip("cryptography.hazmat.primitives.serialization")
    exceptions = pytest.importorskip("cryptography.exceptions")
    for size in (0, 1, 64, 1000, 5000):
        secret, message = os.urandom(32), os.urandom(size)
        theirs = crypto.Ed25519PrivateKey.from_private_bytes(secret)
        their_public = theirs.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        assert ed25519.public_key(secret) == their_public
        ours = ed25519.sign(secret, message)
        assert ours == theirs.sign(message)
        theirs.public_key().verify(ours, message)  # 不抛就是验过了
        assert ed25519.verify(their_public, message, theirs.sign(message))
        with pytest.raises(exceptions.InvalidSignature):
            theirs.public_key().verify(ours, message + b"!")
