#!/bin/sh
# test-all.sh – Full test pass on the dev stack.
# Runs API tests (Node) and E2E browser tests (Playwright), logging results.

cd "$(dirname "$0")/../.." || exit 1
export PATH="$HOME/.local/node/bin:$PATH"

usage() {
    cat <<'USAGE'
Usage: scripts/dev/test-all.sh [options]

Options:
  --no-pull        Skip git pull before testing
  --no-restart     Skip docker restart of pitdev-app-1
  --only <substr>  Run only E2E tests whose name contains <substr>
  --no-api         Skip Node API/unit tests
  --log <file>     Log file (default: ${TMPDIR:-/tmp}/pit-full.log)
  -h, --help       Show this help
USAGE
}

NO_PULL=0
NO_RESTART=0
NO_API=0
ONLY=""
LOG="${TMPDIR:-/tmp}/pit-full.log"
OUTDIR="test-results/full"

while [ $# -gt 0 ]; do
    case "$1" in
        --no-pull)    NO_PULL=1 ;;
        --no-restart) NO_RESTART=1 ;;
        --no-api)     NO_API=1 ;;
        --only)       ONLY="$2"; shift ;;
        --log)        LOG="$2"; shift ;;
        -h|--help)    usage; exit 0 ;;
        *)            usage >&2; exit 2 ;;
    esac
    shift
done

: > "$LOG"

# --- Git pull ---
if [ "$NO_PULL" -eq 0 ]; then
    git pull -q --ff-only origin "$(git rev-parse --abbrev-ref HEAD)" >> "$LOG" 2>&1
fi
git log --oneline -1 >> "$LOG" 2>&1

# --- Docker restart + wait ---
if [ "$NO_RESTART" -eq 0 ]; then
    docker restart pitdev-app-1 >/dev/null 2>&1
    _wait=0
    while [ "$_wait" -lt 30 ]; do
        if curl -s -o /dev/null http://localhost:8130/; then
            break
        fi
        sleep 1
        _wait=$((_wait + 1))
    done
fi

# --- API tests ---
API_STATUS="skipped"
if [ "$NO_API" -eq 0 ]; then
    node --test tests/*.test.mjs 2>&1 \
        | grep -E "^# (tests|pass|fail)|^not ok" >> "$LOG"
    if grep -q "# fail 0" "$LOG"; then
        API_STATUS="ok"
    else
        API_STATUS="fail"
    fi
fi

# --- E2E tests ---
mkdir -p "$OUTDIR"
e2e_seen=0
e2e_pass=0
e2e_fail=0

while IFS= read -r _line <&3; do
    case "$_line" in
        ''|\#*) continue ;;
    esac

    # Parse test name (first token) and optional KEY=VALUE pairs
    set -- $_line
    _name="$1"
    shift

    if [ -n "$ONLY" ]; then
        case "$_name" in
            *"$ONLY"*) ;;
            *) continue ;;
        esac
    fi

    e2e_seen=$(( e2e_seen + 1 ))

    # Build env prefix from remaining KEY=VALUE tokens
    _env=""
    for _kv in "$@"; do
        _env="${_env} ${_kv}"
    done

    _start=$(date +%s)
    # shellcheck disable=SC2086
    env $_env scripts/dev/pw.sh "tests/${_name}.py" \
        < /dev/null > "${OUTDIR}/${_name}.txt" 2>&1
    _code=$?
    _end=$(date +%s)
    _secs=$(( _end - _start ))

    _fails=$(grep -c '^FAIL' "${OUTDIR}/${_name}.txt" 2>/dev/null || true)

    printf '%s exit=%s fails=%s %ss\n' \
        "$_name" "$_code" "$_fails" "$_secs" >> "$LOG"

    grep -E '^FAIL|^  \(' "${OUTDIR}/${_name}.txt" 2>/dev/null \
        | head -5 >> "$LOG"

    if [ "$_code" -eq 0 ] && [ "$_fails" -eq 0 ]; then
        e2e_pass=$(( e2e_pass + 1 ))
    else
        e2e_fail=$(( e2e_fail + 1 ))
    fi
done 3<<'E2E_LIST'
e2e_learn
e2e_recog
e2e_dice
e2e_life
e2e_cardpanel
e2e_rules
e2e_notes
e2e_draw
e2e_counters
e2e_layer_guard
e2e_phone_layer
e2e_feedback
e2e_pitchflow
e2e_turns
e2e_layout
e2e_digital
e2e_link
e2e_phonecam
e2e_lobby
e2e_terms
e2e_room MODE=mesh CAMDIR=fakecams-low
E2E_LIST

printf 'SUMMARY e2e_pass=%s e2e_fail=%s e2e_run=%s api=%s\n' \
    "$e2e_pass" "$e2e_fail" "$e2e_seen" "$API_STATUS" >> "$LOG"
printf 'ALLDONE\n' >> "$LOG"

tail -2 "$LOG"

if [ "$e2e_fail" -gt 0 ] || [ "$API_STATUS" = "fail" ]; then
    exit 1
fi
exit 0
