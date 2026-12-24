#!/usr/bin/env bash
# cron's entry point: replay bench.config.json against the site once a day, publishing — so every model page shows the
# latest measurement instead of a number from the day it was first run. Installed in the user's crontab (crontab -l):
#
#   CRON_TZ=Europe/Zurich
#   30 3 * * * /home/xiayao/Documents/projects/researchcomputer/benchmark/scripts/daily-bench.sh
#
#   scripts/daily-bench.sh --check   verify the environment (secrets, node, the site, the model pages) — runs nothing
#   scripts/daily-bench.sh --now     run now, whatever the clock says
#   scripts/daily-bench.sh           run — what cron calls
#
# Logs to logs/bench-<date>.log (the newest 14 kept); never overlaps itself (flock); when any endpoint fails, retries
# once 15 minutes later. API keys are read from bench.secrets.env (never printed, never in the crontab).
#
# BENCH_CONFIG=<file> overrides the config (defaults to bench.config.json).
set -euo pipefail

cd "$(dirname "$0")/.."
# cron's PATH is /usr/bin:/bin; node here lives under Homebrew.
export PATH="/home/linuxbrew/.linuxbrew/bin:/usr/bin:/bin"
export HOME="${HOME:-$(dirname "$PWD")}"
umask 077

CONFIG="${BENCH_CONFIG:-bench.config.json}"
SECRETS="bench.secrets.env"
SITE="https://bench.research.computer"
MODE="${1:-run}"

die() {
  echo "daily-bench: $*" >&2
  exit 1
}

# ---------------------------------------------------------------- check
if [ "$MODE" = "--check" ]; then
  ok=0
  [ -f "$SECRETS" ] && grep -qE '^(SWISSAI_API_KEY|BENCH_PUBLISH_TOKEN)=.+' "$SECRETS" && echo "secrets: $SECRETS has both variables" || { echo "✗ $SECRETS missing or without SWISSAI_API_KEY / BENCH_PUBLISH_TOKEN"; ok=1; }
  [ -f "$CONFIG" ] || die "config not found: $CONFIG"
  echo "config: $CONFIG — $(node -e 'const c=require("./'"$CONFIG"'");console.log(`${c.endpoints.length} endpoints, ${c.reps ?? 3} reps, rpm ${c.rpm ?? "unpaced"}`)')"
  command -v node >/dev/null && echo "node: $(node --version) at $(command -v node)" || { echo "✗ node not on PATH"; ok=1; }
  [ -x node_modules/.bin/tsx ] && echo "tsx: node_modules/.bin/tsx" || { echo "✗ node_modules/.bin/tsx missing (npm install)"; ok=1; }
  if health="$(curl -sf --max-time 20 "$SITE/api/health" 2>/dev/null)"; then echo "site: $SITE → $health"; else echo "✗ $SITE/api/health unreachable"; ok=1; fi
  missing="$(node -e '
    const cfg = require("./'"$CONFIG"'");
    fetch("'"$SITE"'/api/models").then((r) => r.json()).then(({ models }) => {
      const ids = new Set(models.map((m) => m.id));
      const miss = cfg.endpoints.map((e) => e.catalogModelId).filter((id) => id && !ids.has(id));
      console.log(miss.length ? miss.join(" ") : "");
    })')"
  if [ -z "$missing" ]; then echo "pages: every model in the config already has its page"; else echo "• pages not on the site yet (the CLI creates them on the way): $missing"; fi
  if crontab -l 2>/dev/null | grep -q "daily-bench.sh"; then
    echo "crontab:"; crontab -l | grep -B2 "daily-bench.sh" | sed 's/^/  /'
  else
    echo "• no crontab entry yet"
  fi
  exit $ok
fi

# ---------------------------------------------------------------- run
[ -f "$SECRETS" ] || die "$SECRETS not found"
[ -x node_modules/.bin/tsx ] || die "node_modules/.bin/tsx missing (npm install)"
[ "$MODE" = "--now" ] || [ "$MODE" = "run" ] || die "unknown argument: $MODE (use --check or --now)"

mkdir -p logs
exec 9>logs/.daily-bench.lock
if ! flock -n 9; then
  echo "daily-bench: another run holds the lock — skipping $(date '+%F %T')" >&2
  exit 0
fi

set -a
# shellcheck disable=SC1091
. "./$SECRETS"
set +a

bench() {
  node_modules/.bin/tsx scripts/benchmark.ts --config "$CONFIG" --publish --token-env BENCH_PUBLISH_TOKEN --verbose
}
log="logs/bench-$(date +%F).log"
{
  echo "=== $(date '+%F %T %Z') · $CONFIG ==="
  if bench; then
    echo "result: ok"
  else
    echo "result: failed — retrying once in 15 minutes"
    sleep 900
    echo "=== retry · $(date '+%F %T %Z') ==="
    if bench; then echo "result: ok (retry)"; else echo "result: failed (retry too)"; fi
  fi
} >>"$log" 2>&1

# The newest 14 daily logs stay.
ls -t logs/bench-*.log 2>/dev/null | tail -n +15 | xargs -r rm -f
