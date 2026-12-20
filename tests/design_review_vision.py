#!/usr/bin/env python3
"""Pit Table design-review via local Qwen vision model (stdlib only)."""

import argparse
import base64
import json
import re
import sys
import urllib.request
from datetime import date
from pathlib import Path


def parse_args():
    p = argparse.ArgumentParser(description="Send screenshots to a local vision model for design review.")
    p.add_argument("--shots", default="test-results/design", help="Directory containing PNG screenshots")
    p.add_argument("--url", default="http://192.168.1.20:11434/v1/chat/completions", help="OpenAI-compatible chat endpoint")
    p.add_argument("--out", default=None, help="Output markdown file (default docs/design-review-<date>.md)")
    p.add_argument("--only", default=None, help="Substring filter on filenames")
    p.add_argument("--extra-note", default=None, help="Extra note appended to every prompt")
    return p.parse_args()


def infer_profile_and_screen(filename: str):
    """Infer profile (phone/desktop) and screen name from filename prefix."""
    stem = Path(filename).stem  # e.g. phone_01_lobby or desktop_03_digital_empty
    if stem.startswith("phone_"):
        profile = "phone"
        rest = stem[len("phone_"):]
    elif stem.startswith("desktop_"):
        profile = "desktop"
        rest = stem[len("desktop_"):]
    else:
        profile = "unknown"
        rest = stem

    # Strip leading number sequence (e.g. "01_", "01b_", "08b_")
    m = re.match(r"^\d+[a-z]?_(.+)$", rest)
    screen_name = m.group(1).replace("_", " ") if m else rest.replace("_", " ")

    profile_label = {
        "phone": "phone 390x844",
        "desktop": "desktop 1440x900",
    }.get(profile, f"{profile}")

    return profile, screen_name, profile_label


def build_prompt(profile_label: str, screen_name: str, reviewer_role: str, extra_note: str | None):
    context = (
        "Pit Table is a web app for playing a card game (Flesh and Blood) over webcams "
        "or on a digital table. The screenshot is from "
        f"<profile: {profile_label}>, screen <{screen_name}>."
    )

    if reviewer_role == "A":
        focus = (
            "You are a visual designer. Review for: alignment, spacing, overlap, clipping, "
            "consistent sizing of buttons, visual hierarchy, colour/contrast."
        )
    else:
        focus = (
            "You are a mobile UX designer. Review for: tap-target size (≥ 44 px), thumb reach, "
            "overlapping or hidden controls, text that wraps badly, things off-screen, desktop space use."
        )

    instructions = (
        "Ask for at most 6 concrete findings, each one line: "
        "`[high|medium|low] what is wrong, where on screen - specific CSS-level fix`, "
        "then `VERDICT: ship | fix first`. Be adversarial; no praise."
    )

    prompt = f"{context}\n\n{focus}\n\n{instructions}"
    if extra_note:
        prompt += f"\n\nKnown issues from automated tests: {extra_note}"
    return prompt


def strip_think_block(text: str) -> str:
    """Remove any <think>...</think> blocks from the reply."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def call_vision(url: str, image_path: Path, prompt_text: str) -> str:
    """POST an OpenAI-style chat completion with one image and return the assistant reply."""
    img_b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    data_url = f"data:image/png;base64,{img_b64}"

    payload = {
        "model": "local",
        "temperature": 0.3,
        "max_tokens": 900,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"/no_think\n{prompt_text}"},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            }
        ],
    }

    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    with urllib.request.urlopen(req, timeout=300) as resp:
        result = json.loads(resp.read().decode("utf-8"))

    # Extract assistant message content
    choices = result.get("choices", [])
    if not choices:
        return "[ERROR] No choices in response"
    content = choices[0].get("message", {}).get("content", "")
    return strip_think_block(content)


def main():
    args = parse_args()

    shots_dir = Path(args.shots)
    if not shots_dir.is_dir():
        print(f"ERROR: shots directory not found: {shots_dir}", file=sys.stderr)
        sys.exit(1)

    out_path = Path(args.out) if args.out else Path(f"docs/design-review-{date.today().isoformat()}.md")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Collect and sort PNG files
    png_files = sorted(shots_dir.glob("*.png"))
    if args.only:
        png_files = [f for f in png_files if args.only in f.name]

    if not png_files:
        print("No matching PNG files found.", file=sys.stderr)
        sys.exit(1)

    reviewers = {
        "A": "visual designer",
        "B": "mobile UX designer",
    }

    lines: list[str] = []
    high_findings: list[tuple[str, str]] = []  # (filename, finding_line)

    lines.append(f"# Pit Table design review ({date.today().isoformat()})")
    lines.append("")

    for png_file in png_files:
        profile, screen_name, profile_label = infer_profile_and_screen(png_file.name)
        print(f"Processing {png_file.name} (profile={profile}, screen={screen_name})...")

        lines.append(f"## {png_file.name}")
        lines.append("")

        for reviewer_key, reviewer_label in reviewers.items():
            prompt_text = build_prompt(profile_label, screen_name, reviewer_key, args.extra_note)
            print(f"  Reviewer {reviewer_key} ({reviewer_label})...")

            try:
                reply = call_vision(args.url, png_file, prompt_text)
            except Exception as exc:
                reply = f"[ERROR] {exc}"
                print(f"    ERROR: {exc}")

            lines.append(f"### Reviewer {reviewer_key}")
            lines.append("")
            lines.append(reply)
            lines.append("")

            # Collect high findings
            for line in reply.splitlines():
                stripped = line.strip()
                if "[high]" in stripped.lower() or "[high]" in stripped:
                    high_findings.append((png_file.name, stripped))

    # Summary section
    lines.append("## All high findings")
    lines.append("")
    if high_findings:
        for fname, finding in high_findings:
            lines.append(f"- **{fname}**: {finding}")
    else:
        lines.append("_No high-severity findings._")
    lines.append("")

    out_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"\nDone. Review written to {out_path}")


if __name__ == "__main__":
    main()
