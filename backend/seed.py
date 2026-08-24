"""Create .navelstar packages from the bundled sample or stress seed."""
from __future__ import annotations

import argparse
from pathlib import Path

from .storage import create_package, sample_seed, stress_seed


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a NavelStar package")
    parser.add_argument("path", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--sample", action="store_true", help="seed the 《巡夜录》 sample")
    group.add_argument("--stress", action="store_true", help="seed a nested 240-point timeline")
    args = parser.parse_args()
    seed = stress_seed() if args.stress else sample_seed() if args.sample else {"title": "未命名"}
    create_package(args.path, seed)


if __name__ == "__main__":
    main()
