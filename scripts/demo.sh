#!/usr/bin/env bash
# Runs the WI-128 replay demo end to end.
#
#   Part 1 needs only Node >= 22.12 and git.
#   Part 2 needs the Artaline tools (arta-replay, arta); it is wired up after integration.
set -euo pipefail
cd "$(dirname "$0")/.."

sha() { node -p "require('./demo/shas.json').$1"; }
BASELINE=$(sha baseline)
REV1=$(sha rev1)
REV2=$(sha rev2)
DATASET=datasets/pricing-updates-2026-10
EVALUATIONS=(replay.event-stream replay.effective-price replay.authorization-trace)

echo "== Part 1: service tests, dataset check, plain replay =="
npm test --silent
node scripts/generate-dataset.mjs --check
node scripts/check-bug.mjs

echo
echo "== Part 2: Artaline replay and gate (wired up after integration) =="
if ! command -v arta-replay >/dev/null || ! command -v arta >/dev/null; then
  echo "arta-replay / arta not found; skipping. Install @arta/replay and @arta/cli (not yet published)."
  exit 0
fi

# Rules, harness and dataset come from this checkout (the protected base). Each revision's
# code is checked out separately; only its src/ is loaded, by the adapter.
WT=.worktrees
cleanup() { for d in baseline rev1 rev2; do git worktree remove --force "$WT/$d" 2>/dev/null || true; done; }
trap cleanup EXIT
git worktree add --detach "$WT/baseline" "$BASELINE" >/dev/null
git worktree add --detach "$WT/rev1" "$REV1" >/dev/null
git worktree add --detach "$WT/rev2" "$REV2" >/dev/null

for rev in rev1 rev2; do
  head_sha=$([ "$rev" = rev1 ] && echo "$REV1" || echo "$REV2")
  echo
  echo "-- $rev ($head_sha)"
  for e in "${EVALUATIONS[@]}"; do
    # Exit 0 = passed, 1 = failed; both write out/$rev/$e.statement.json.
    arta-replay run \
      --evaluation "arta/evaluations/$e.yaml" \
      --dataset "$DATASET" \
      --baseline "$WT/baseline" \
      --head "$WT/$rev" \
      --adapter harness/pricing/adapter.mjs \
      --baseline-sha "$BASELINE" \
      --head-sha "$head_sha" \
      --out "out/$rev" || [ $? -eq 1 ]
  done

  # The gate needs the Change Revision for this head (revision_digest, pinned contracts and
  # evaluations). TODO(integration): generate demo/change-revision.$rev.json.
  if [ -f "demo/change-revision.$rev.json" ]; then
    arta gate --local \
      --revision "demo/change-revision.$rev.json" \
      --attestations "out/$rev" \
      --policy arta/policy.yaml \
      --evaluations arta/evaluations \
      --contracts arta/contracts || true   # exit 1 = blocked, 2 = awaiting approval
  else
    echo "demo/change-revision.$rev.json not found; skipping the gate for $rev."
  fi
done
