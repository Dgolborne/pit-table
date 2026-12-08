#!/bin/sh
# pw.sh – Run a single Python Playwright E2E test using the Playwright
# version that matches the Chromium build installed in the dev container.
# Usage: scripts/dev/pw.sh tests/<name>.py [extra args...]

if [ $# -lt 1 ]; then
    printf 'Usage: %s <test-file.py> [args...]\n' "$0" >&2
    exit 2
fi

cd "$(dirname "$0")/../.." || exit 1

PW_VERSION="${PW_VERSION:-1.64.0}"

exec env PATH="$HOME/.local/bin:$PATH" uv run -q --no-project \
    --with "playwright==$PW_VERSION" python "$@"
