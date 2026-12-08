#!/usr/bin/env bash
# Replays the WI-128 story end to end with the Artaline tools (arta-replay and arta).
#
#   scripts/demo.sh           run the story
#   scripts/demo.sh --keep    keep the generated files in out/ and print where
#   scripts/demo.sh --check   run the story and diff its output against demo/expected-output.txt
#
# Needs Node.js 22.12 or later and git. The Artaline tools ship with the demo as single files in
# tools/ (arta.mjs, arta-replay.mjs). Set $ARTA_CLI / $ARTA_REPLAY to use other builds; a path
# ending in .js or .mjs is run with node.
#
# Every step must end with its expected exit code (replay: 0 passed, 1 failed; gate: 0 assured,
# 1 blocked, 2 waiting for approval); otherwise the script stops with exit code 1.
# Times are fixed (the story happens on 2026-11-17), so the output is the same on every run.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

usage() { sed -n '4,6p' "$0" | sed 's/^# \{0,1\}//'; }

KEEP=0
CHECK=0
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    --check) CHECK=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 64 ;;
  esac
done

export NO_COLOR=1

# --- --check: run the story and compare its output with the recorded one ---------------------
if [ "$CHECK" = 1 ]; then
  actual=$(mktemp "${TMPDIR:-/tmp}/artaline-demo-check.XXXXXX")
  trap 'rm -f "$actual"' EXIT
  status=0
  "$0" >"$actual" 2>&1 || status=$?
  # Temp paths are the only part that may differ between machines.
  sed -E -i.bak 's#[^ ]*artaline-demo\.[A-Za-z0-9]+#<tmp>#g' "$actual" && rm -f "$actual.bak"
  if [ "$status" -ne 0 ]; then
    cat "$actual"
    echo "✗ The demo exited with $status." >&2
    exit 1
  fi
  if diff -u --label demo/expected-output.txt --label "scripts/demo.sh output" demo/expected-output.txt "$actual"; then
    echo "✓ Output matches demo/expected-output.txt"
  else
    echo "✗ Output differs from demo/expected-output.txt (diff above)." >&2
    exit 1
  fi
  exit 0
fi

# --- Tools ------------------------------------------------------------------------------------
node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12)) {
    console.error("Node.js 22.12 or later is needed (found " + process.version + ").");
    process.exit(1);
  }' || exit 1
# find_tool <env value> <bundled file>: prints the path of the tool, or nothing.
find_tool() {
  if [ -n "$1" ]; then
    if [ -e "$1" ] || command -v "$1" >/dev/null; then echo "$1"; else echo "Not found: $1 (set in the environment)" >&2; fi
  elif [ -f "$ROOT/tools/$2" ]; then
    echo "$ROOT/tools/$2"
  fi
}
ARTA_CLI=$(find_tool "${ARTA_CLI:-}" arta.mjs)
ARTA_REPLAY=$(find_tool "${ARTA_REPLAY:-}" arta-replay.mjs)
if [ -z "$ARTA_CLI" ] || [ -z "$ARTA_REPLAY" ]; then
  echo "The Artaline tools were not found. They ship in tools/ (arta.mjs, arta-replay.mjs);" >&2
  echo "restore them with: git checkout -- tools" >&2
  exit 127
fi
run_tool() {
  local tool=$1; shift
  case "$tool" in
    *.js|*.mjs|*.cjs) node "$tool" "$@" ;;
    *) "$tool" "$@" ;;
  esac
}
arta() { run_tool "$ARTA_CLI" "$@"; }
arta_replay() { run_tool "$ARTA_REPLAY" "$@"; }

# --- Inputs -----------------------------------------------------------------------------------
sha() { node -p "require('./demo/shas.json').$1"; }
BASELINE=$(sha baseline)   # main's code, where the PR branch forks
REV1=$(sha rev1)
REV2=$(sha rev2)
for c in "$BASELINE" "$REV1" "$REV2"; do
  git cat-file -e "$c^{commit}" 2>/dev/null || {
    echo "Commit $c is missing. Run: git fetch origin wi-128/skip-unchanged-updates" >&2
    exit 1
  }
done

DATASET=datasets/pricing-updates-2026-10
EVALUATIONS=(replay.event-stream replay.effective-price replay.authorization-trace)
REPO_NAME=ehsanmx/artaline-demo
RUNNER=https://github.com/ehsanmx/artaline-demo/.github/workflows/replay.yml@refs/heads/main
PR=1287
AGENT='codex-agent[bot]'
REQUESTER=sam-okafor
APPROVER=jonas-weber
MANDATE_EXPIRES=2026-12-31T23:59:59Z
NOW_REV1=2026-11-17T14:10:00Z
NOW_REV2=2026-11-17T15:40:00Z
DECIDED_AT=2026-11-17T16:05:00Z
DECISION_VALID_UNTIL=2026-12-01T16:05:00Z
NOW_APPROVED=2026-11-17T16:10:00Z
DECISION_ID=dec_01KBJ5Z8Q4W7N2M6R3T9V5X8YC
POLICY_VERSION=$(awk '/^version:/ {print $2; exit}' arta/policy.yaml)

if [ "$KEEP" = 1 ]; then
  WORK=$ROOT/out
  rm -rf "$WORK"
  mkdir -p "$WORK"
else
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/artaline-demo.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
fi
LOG=$WORK/tools.log   # stderr of every tool call
: >"$LOG"

# --- Helpers ----------------------------------------------------------------------------------
say() { printf '%s\n' "$*"; }
indent() { sed "s/^/${1:-    }/"; }

# expect <exit code> <command...>: runs the command with stdout in $WORK/last.out and stderr in
# the log. Stops the demo if the exit code is not the expected one.
expect() {
  local want=$1; shift
  local got=0
  printf '\n$ %s\n' "$*" >>"$LOG"
  "$@" >"$WORK/last.out" 2>>"$LOG" || got=$?
  if [ "$got" -ne "$want" ]; then
    say
    say "✗ Unexpected exit code $got (expected $want) from: $*"
    say "  stdout:"; indent <"$WORK/last.out"
    say "  stderr (last lines):"; tail -n 6 "$LOG" | indent
    exit 1
  fi
}

# Code of a revision, extracted from git. The adapter loads src/pricing from it.
extract() { mkdir -p "$WORK/code/$1"; git archive "$2" | tar -x -C "$WORK/code/$1"; }

field() { node -p "require(process.argv[1]).$2" "$1"; }

# The requester (who may not approve) comes from the revision's work_item.
GATE_ARGS=(--policy arta/policy.yaml --evaluations arta/evaluations --contracts arta/contracts)

# replay_and_gate <rev> <head sha> <now> <expected gate exit code>
replay_and_gate() {
  local rev=$1 head=$2 now=$3 want_gate=$4
  extract "$rev" "$head"
  expect 0 arta revision --repo . --base "$BASELINE" --head "$head" --pr "$PR" \
    --author "$AGENT" --executor "$AGENT" --repo-name "$REPO_NAME" --work-item WI-128 --requester "$REQUESTER" \
    --mandate-expires "$MANDATE_EXPIRES" --out "$WORK/$rev.revision.json"
  local digest
  digest=$(field "$WORK/$rev.revision.json" revision_digest)

  say "  Replayed next to main on 12,000 pinned cases:"
  mkdir -p "$WORK/$rev/statements"
  local e want
  for e in "${EVALUATIONS[@]}"; do
    want=0
    if [ "$rev" = rev1 ] && [ "$e" = replay.event-stream ]; then want=1; fi
    expect "$want" arta_replay run \
      --evaluation "arta/evaluations/$e.yaml" \
      --dataset "$DATASET" \
      --baseline "$WORK/code/baseline" \
      --head "$WORK/code/$rev" \
      --adapter harness/pricing/adapter.mjs \
      --baseline-sha "$(field "$WORK/$rev.revision.json" baseline_sha)" \
      --head-sha "$head" \
      --revision-digest "$digest" \
      --runner-identity "$RUNNER" \
      --subject-name "$REPO_NAME" \
      --out "$WORK/$rev/replay"
    grep -v '^Wrote ' "$WORK/last.out" | indent
    cp "$WORK/$rev/replay/$e.statement.json" "$WORK/$rev/statements/"
  done

  say "  The gate:"
  expect "$want_gate" arta gate --local "${GATE_ARGS[@]}" \
    --revision "$WORK/$rev.revision.json" --attestations "$WORK/$rev/statements" --now "$now"
  indent <"$WORK/last.out"
  expect "$want_gate" arta brief "${GATE_ARGS[@]}" \
    --revision "$WORK/$rev.revision.json" --attestations "$WORK/$rev/statements" --now "$now" \
    --evidence "$WORK/$rev/replay" --repo .
  cp "$WORK/last.out" "$WORK/$rev.brief.md"
  say "  Jonas's brief says: \"$(head -n 1 "$WORK/$rev.brief.md" | sed 's/^#* *//')\""
}

# --- The story --------------------------------------------------------------------------------
extract baseline "$BASELINE"

say "WI-128: \"Skip price updates that change nothing, to cut compute cost.\""
say "Requested by sam-okafor, built by codex-agent in PR #$PR, approved by jonas-weber (owner of"
say "the pricing process). Rules, harness and data come from main (${BASELINE:0:7})."
say
say "1. The agent's first try"
say "  Rev 1 (${REV1:0:7}) skips the recompute when the new amount equals the old one."
replay_and_gate rev1 "$REV1" "$NOW_REV1" 1
say "  The 3 failing cases go back to the agent (fix attempt 1 of 3)."

say
say "2. The fix"
say "  Rev 2 (${REV2:0:7}) compares amount and currency."
replay_and_gate rev2 "$REV2" "$NOW_REV2" 2

say
say "3. Jonas approves"
REV2_DIGEST=$(field "$WORK/rev2.revision.json" revision_digest)
mkdir -p "$WORK/decisions"
cat >"$WORK/decisions/$DECISION_ID.json" <<EOF
{
  "schema_version": "3.0",
  "id": "$DECISION_ID",
  "revision_digest": "$REV2_DIGEST",
  "change": {"provider": "github", "repo": "$REPO_NAME", "number": $PR},
  "decision": "approve",
  "rationale": "All required checks pass on revision 2: the fix compares amount and currency, so only identical prices are skipped.",
  "not_applicable_accepted": [],
  "actor": {"id": "$APPROVER", "role": "process_owner"},
  "recorded_at": "$DECIDED_AT",
  "valid_until": "$DECISION_VALID_UNTIL",
  "policy_version": $POLICY_VERSION
}
EOF
say "  jonas-weber approves exactly rev 2 (revision ${REV2_DIGEST:0:19}…)."
FINAL_ARGS=("${GATE_ARGS[@]}" --revision "$WORK/rev2.revision.json"
            --attestations "$WORK/rev2/statements" --decisions "$WORK/decisions" --now "$NOW_APPROVED")
say "  The gate:"
expect 0 arta gate --local "${FINAL_ARGS[@]}"
indent <"$WORK/last.out"
expect 0 arta brief "${FINAL_ARGS[@]}" --evidence "$WORK/rev2/replay" --repo .
cp "$WORK/last.out" "$WORK/approved.brief.md"
say "  Jonas's brief says: \"$(head -n 1 "$WORK/approved.brief.md" | sed 's/^#* *//')\""

say
say "4. Anyone can re-check"
say "  Revision, rules, results and decision go into one file, checked offline:"
expect 0 arta export "${FINAL_ARGS[@]}" --synthetic --out "$WORK/rev2.export.json"
expect 0 arta verify-export "$WORK/rev2.export.json"
indent <"$WORK/last.out"

say "  Someone edits rev 1's export to hide the failed check:"
expect 0 arta export "${GATE_ARGS[@]}" --revision "$WORK/rev1.revision.json" \
  --attestations "$WORK/rev1/statements" --now "$NOW_REV1" --synthetic --out "$WORK/rev1.export.json"
node -e '
  const fs = require("fs");
  const [src, dst] = process.argv.slice(1);
  const bundle = JSON.parse(fs.readFileSync(src, "utf8"));
  const p = bundle.attestations
    .find((a) => a.statement.predicate.evaluation_id === "replay.event-stream").statement.predicate;
  p.status = "passed";
  p.cases.passed += p.cases.failed;
  p.cases.failed = 0;
  for (const m of p.measurements) m.value = 0;
  fs.writeFileSync(dst, JSON.stringify(bundle, null, 2));
' "$WORK/rev1.export.json" "$WORK/rev1.edited.export.json"
expect 1 arta verify-export "$WORK/rev1.edited.export.json"
# Digest lines change with every replay run (run ids and times), so they are left out here.
grep -v 'sha256:' "$WORK/last.out" | indent

say
say "Locally nothing is signed: the gate trusts each result as signed by its runner_identity."
say "In CI, .github/workflows/replay.yml signs each result in a job the PR code never runs in."
if [ "$KEEP" = 1 ]; then
  say "Outputs kept in out/ (revisions, statements, evidence, briefs, exports, tools.log)."
fi
