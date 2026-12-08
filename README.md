# Artaline replay demo: WI-128

**Artaline is a control plane for agent-delivered software. Humans decide. Agents build. Artaline proves and gates.**
Each agent change is checked against the process owner's rules by replaying it next to the baseline on pinned data, in a workflow the agent can't touch, and a person approves the exact revision that passed.

This repository is a small, self-contained replay of that story. All data is fictional (Acme Marketplace).

## The story

The `pricing` process computes an offer's effective price from seller price updates and emits a `PriceChanged` event whenever that price changes. Search, checkout and seller payouts consume the event.

1. **Intent.** Sam Okafor (engineer) asks: "Skip price updates that change nothing, to cut compute cost. Prices and events must stay correct." This is work item **WI-128**. Jonas Weber, the process owner, approves the spec.
2. **Build.** `codex-agent` opens PR #1287 on branch `wi-128/skip-unchanged-updates`.
3. **Verify, revision 1.** The agent skips the recompute when the new amount equals the current amount. Unit tests pass. Replay on the pinned dataset finds the bug: in **3 of 12,000** cases a currency-only change (for example 1999 EUR → 1999 PLN) is treated as unchanged, and its `PriceChanged` event is lost. `replay.event-stream` **fails**. `replay.effective-price` and `replay.authorization-trace` pass. The gate is **blocked**.
4. **Fix, revision 2.** Artaline sends the three failing cases back to the agent (fix attempt 1 of 3). The agent now compares amount **and** currency. All three evaluations pass on all 12,000 cases. The gate waits for one human approval.
5. **Approve.** Jonas approves revision 2. The gate is **assured** for exactly that code.

| | Commit | `replay.event-stream` | `replay.effective-price` | `replay.authorization-trace` |
|---|---|---|---|---|
| baseline (`main`) | `0dfa3d11731a9f460b65611ccf0478508d1f27e9` | | | |
| rev 1 | `3c1be279a0f45a155aa2f6e4395e15e09db65907` | **failed** (3 of 12,000) | passed | passed |
| rev 2 | `b06a3a7c0830d0a40669e191ccfaccd8de727847` | passed | passed | passed |

The harness is pinned at `bac7fa80895b6c69d64e5fd59fbf04f7a40adf54`, the commit that added it. The same SHAs are in [`demo/shas.json`](demo/shas.json). Commits on `main` after the baseline change only documentation, the demo script, the bundled tools and the workflow; `src/`, `arta/`, the harness and the dataset are unchanged.

The diff between revisions is one line in [`src/pricing/apply-price-update.js`](src/pricing/apply-price-update.js):

```diff
-  if (update.price.amount_minor === state.seller_price.amount_minor) {
+  if (samePrice(update.price, state.seller_price)) {
```

## What's in the repository

| Path | What it is |
|---|---|
| `src/pricing/` | The pricing logic: a pure `applyPriceUpdate(state, update, {now})` returning `{state, events, outcome}`, seller authorization and effective price. `src/server.js` is a tiny HTTP wrapper (`npm start`). |
| `test/` | Unit tests (`npm test`, `node:test`). |
| `arta/` | The rules. `policy.yaml` (process `pricing`, approver `jonas-weber`, `codex-agent` at autonomy level 3), three contracts and three `differential_replay` evaluations. They follow the Artaline v3 schemas. |
| `harness/pricing/adapter.mjs` | The trusted replay adapter: `createRunner(codeDir)` → `{ run(input, ctx) }`. It loads `src/pricing` from a checkout and returns `{events, result, metrics}`. |
| `datasets/pricing-updates-2026-10/` | The pinned dataset: `manifest.json` and `cases.jsonl` (12,000 update sequences, one offer each). |
| `scripts/generate-dataset.mjs` | Seeded generator for the dataset. It checks that exactly 3 cases contain an authorized currency-only change. Run with `--check` to confirm the committed files match. |
| `scripts/check-bug.mjs` | Replays baseline, rev 1 and rev 2 through the adapter with no Artaline packages. |
| `tools/` | The Artaline tools as single-file bundles: `arta.mjs` (`@arta/cli`), `arta-replay.mjs` (`@arta/replay`) with its replay child process in `replay/runner/child.mjs`, and `THIRD-PARTY-NOTICES.txt`. Built with `npm run bundle` from Artaline commit `57311e5`. Used by the demo and the workflow, always from the protected base. |
| `scripts/demo.sh` | Runs the whole story with the Artaline tools: revisions, replays, gate, approval, export. Expected output in `demo/expected-output.txt`. |
| `.github/workflows/pr.yml` | Fires on each pull request. Has no permissions and runs no PR code; it only starts `replay.yml`. |
| `.github/workflows/replay.yml` | The protected workflow (runs from `main` via `workflow_run`) that replays a PR, signs one attestation per evaluation and posts the `arta/gate` status on the PR. |
| `.github/CODEOWNERS` | Owner review for `arta/`, `harness/`, `datasets/`, `tools/` and workflows. |

### Dataset

- **Dataset digest:** `sha256:0fa8a0debc9eb9ba026f1609b00ee3766ef10774960f11d3611e0bd6287d2f0c`. This is the SHA-256 of the RFC 8785 canonical JSON of `manifest.json`. Every evaluation pins it.
- **`cases.jsonl` digest:** recorded in the manifest.
- **Case mix:** about 6,000 normal price changes (some switch currency with a converted amount), about 3,000 sequences with unchanged repeats, about 1,500 with retries (same `op_id`), about 1,500 with unauthorized attempts (another seller, an internal job or an unapproved bulk import), and exactly 3 currency-only changes: `pu-001288`, `pu-005420` and `pu-010343`.

Each line is `{"case_id", "at", "input": {"offer", "updates": [...]}}`. The replay clock is frozen at `at`.

### Evaluations

| Evaluation | Contract | Comparator |
|---|---|---|
| `replay.event-stream` | `pricing.required-events` (required) | `event_stream`, key `offer_id`, per-key order, required type `PriceChanged`, no extra events |
| `replay.effective-price` | `pricing.effective-price` (critical) | `exact` on `effective_price.amount_minor` and `effective_price.currency`, key `offer_id` |
| `replay.authorization-trace` | `pricing.seller-authorization` (critical) | `threshold`: `untraced_price_changes <= 0` |

## Run the demo

You need Node.js 22.12 or later and git. Nothing to install: the Artaline tools ship in `tools/` as single files.

```sh
git clone https://github.com/ehsanmx/artaline-demo.git && cd artaline-demo
scripts/demo.sh
```

It prints (also in [`demo/expected-output.txt`](demo/expected-output.txt)):

```text
WI-128: "Skip price updates that change nothing, to cut compute cost."
Requested by sam-okafor, built by codex-agent in PR #1287, approved by jonas-weber (owner of
the pricing process). Rules, harness and data come from main (0dfa3d1).

1. The agent's first try
  Rev 1 (3c1be27) skips the recompute when the new amount equals the old one.
  Replayed next to main on 12,000 pinned cases:
    ✗ replay.event-stream failed — 3 of 12,000 cases
      pu-001288: missing PriceChanged for offer_id off-001288
      pu-005420: missing PriceChanged for offer_id off-005420
      pu-010343: missing PriceChanged for offer_id off-010343
    ✓ replay.effective-price passed — 12,000 cases
    ✓ replay.authorization-trace passed — 12,000 cases
  The gate:
    ✗ Blocked — 2 things need to happen
      A rule failed on test data. [EVALUATION_FAILED replay.event-stream]
      Waiting for a person to approve. [APPROVAL_MISSING]
  Jonas's brief says: "Blocked — 2 things need to happen"
  The 3 failing cases go back to the agent (fix attempt 1 of 3).

2. The fix
  Rev 2 (b06a3a7) compares amount and currency.
  Replayed next to main on 12,000 pinned cases:
    ✓ replay.event-stream passed — 12,000 cases
    ✓ replay.effective-price passed — 12,000 cases
    ✓ replay.authorization-trace passed — 12,000 cases
  The gate:
    ○ Waiting for approval
      Waiting for a person to approve. [APPROVAL_MISSING]
  Jonas's brief says: "Ready for your approval"

3. Jonas approves
  jonas-weber approves exactly rev 2 (revision sha256:7952f711e80e…).
  The gate:
    ✓ Assured
      Valid until 2026-12-01T16:05:00Z.
  Jonas's brief says: "Approved — nothing is needed from you"

4. Anyone can re-check
  Revision, rules, results and decision go into one file, checked offline:
    ✓ Export verified — same result: assured
  Someone edits rev 1's export to hide the failed check:
    ✗ Export does not verify — 7 problems:
      assurance_case.attestations[2].status: stored failed, recomputed passed
      gate.status: stored blocked, recomputed awaiting_approval
      gate.reasons: stored [EVALUATION_FAILED replay.event-stream, APPROVAL_MISSING], recomputed [APPROVAL_MISSING]

Locally nothing is signed: the gate trusts each result as signed by its runner_identity.
In CI, .github/workflows/replay.yml signs each result in a job the PR code never runs in.
```

The script stops with an error if any step ends differently. Times are fixed, so the output is the same on every run. `scripts/demo.sh --check` compares the output with `demo/expected-output.txt`. `scripts/demo.sh --keep` keeps the generated files (revisions, statements, evidence, briefs, exports) in `out/`. To use other builds of the tools, set `ARTA_CLI` and `ARTA_REPLAY` to their paths.

**Signed in CI, trusted locally.** In CI, `.github/workflows/replay.yml` signs each replay result with the workflow's Sigstore identity, in a job where the PR code never runs, and the gate job checks those signatures. Locally nothing is signed: `arta gate --local` trusts each result as signed by the `runner_identity` written in it, and says so. The local run shows the logic; only the CI run is evidence.

Without the Artaline tools you can still check the pieces:

```sh
npm test                                   # service unit tests
node scripts/generate-dataset.mjs --check  # the dataset matches its seeded generator
node scripts/check-bug.mjs                 # baseline vs rev 1 vs rev 2 on 12,000 cases, plain Node
```

## How the trust boundary works

- **Rules come from the base.** Rules, harness, dataset and tools are read from the protected base, never from the PR. Changes to them need CODEOWNERS review.
- **Untrusted code can't sign.** `replay.yml` runs the candidate code in a job with a read-only token and no secrets. A separate job holds the signing identity (`id-token: write`) and only signs the statement files. The candidate code never runs there.
- **The gate checks the signer.** A last job checks each signature with `gh attestation verify` against the pinned identity, runs the gate on the verified results only and writes the plain-language brief as the job summary.
- **The PR can't change its checker.** GitHub blocks `pull_request_target` on public repos by default, so `pr.yml` fires on the PR and `replay.yml` runs via `workflow_run`, which always uses the workflow file from `main`.
- **Verifiers are pinned.** The signer's identity is `https://github.com/ehsanmx/artaline-demo/.github/workflows/replay.yml@refs/heads/main`. That is the only entry in each evaluation's `eligible_verifiers`.
- **Replays are deterministic.** The adapter uses only the case input and `ctx`: no wall clock and no `Math.random`.
