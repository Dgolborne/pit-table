"""Experiment helper for ``scripts/eval-feedback.mjs`` runs.

Edits the FIT_INSETS constant in ``public/js/match.js`` so that a series of
quick fit experiments can be scripted without hand-editing source.  Any
change made by this script **must** be committed or reverted afterwards —
it intentionally leaves the working tree dirty until you do.

Usage:
    python scripts/dev/set-fit-insets.py              # print current line
    python scripts/dev/set-fit-insets.py "0, 0.045, -0.05"   # replace it
"""

import re
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
_TARGET = _REPO_ROOT / "public" / "js" / "match.js"
_PATTERN = re.compile(r"^const FIT_INSETS = \[[^\]]*\];$", re.MULTILINE)


def _parse_values(raw: str) -> list[str]:
    """Return a cleaned list of value strings, or exit 2."""
    parts = [p.strip() for p in raw.split(",")]
    if not (1 <= len(parts) <= 6):
        print(f"error: expected 1–6 comma-separated numbers, got {len(parts)}", file=sys.stderr)
        sys.exit(2)
    cleaned: list[str] = []
    for p in parts:
        try:
            v = float(p)
        except ValueError:
            print(f"error: '{p}' is not a valid number", file=sys.stderr)
            sys.exit(2)
        if v != v or v in (float("inf"), float("-inf")):  # NaN / inf check
            print(f"error: '{p}' is not finite", file=sys.stderr)
            sys.exit(2)
        if not (-0.2 <= v <= 0.2):
            print(f"error: {v} out of range [-0.2, 0.2]", file=sys.stderr)
            sys.exit(2)
        cleaned.append(p)
    return cleaned


def main() -> None:
    content = _TARGET.read_text(encoding="utf-8", newline="")
    matches = list(_PATTERN.finditer(content))
    if len(matches) != 1:
        print(f"error: expected exactly 1 FIT_INSETS line, found {len(matches)}", file=sys.stderr)
        sys.exit(2)

    old_line = matches[0].group(0)

    if len(sys.argv) < 2:
        print(old_line)
        return

    values = _parse_values(sys.argv[1])
    new_line = f"const FIT_INSETS = [{', '.join(values)}];"

    updated = content[: matches[0].start()] + new_line + content[matches[0].end() :]
    _TARGET.write_text(updated, encoding="utf-8", newline="")

    print(f"old: {old_line}")
    print(f"new: {new_line}")


if __name__ == "__main__":
    main()
