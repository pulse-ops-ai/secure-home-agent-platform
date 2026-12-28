# GitHub Native Merge Queue — Enablement and Rollback Runbook

Operator procedure for enabling, verifying, and rolling back GitHub's native
merge queue on `refs/heads/main` for `pulse-ops-ai/secure-home-agent-platform`.

> **Current live posture:** Repository workflows are `merge_group`-ready, while
> live Ruleset `30743817` (`Secure Home - Protect main`) remains unchanged until
> the repository owner explicitly activates the replacement ruleset.

---

## 1. Prerequisites

Before enabling the merge queue on GitHub:

1. **Merge CI enablement changes to `main` first.**
   The branch containing `merge_group` support in
   [`.github/workflows/checks.yml`](../../.github/workflows/checks.yml),
   [`scripts/resolve-ci-refs.mjs`](../../scripts/resolve-ci-refs.mjs), and
   [`packages/contracts/src/schema/ledger-history.ts`](../../packages/contracts/src/schema/ledger-history.ts)
   must already be on `main`.
2. **Strongly recommended: land PR `#131` (Governance State Substrate activation)
   BEFORE activating the merge queue.**
   See [§5 PR `#131` Compatibility and Safe Operating Procedure](#5-pr-131-compatibility-and-safe-operating-procedure).
3. **Confirm repository eligibility and merge settings** (read-only):

   ```bash
   gh api repos/pulse-ops-ai/secure-home-agent-platform \
     --jq '{owner: .owner.login, owner_type: .owner.type, visibility, allow_merge_commit}'
   ```

   Expected: `owner_type: "Organization"`, `visibility: "public"`,
   `allow_merge_commit: true`.
4. **Confirm CodeQL Default Setup state** (read-only):

   ```bash
   gh api repos/pulse-ops-ai/secure-home-agent-platform/code-scanning/default-setup
   ```

   Expected: `"state": "configured"` with languages `actions`, `javascript`,
   `javascript-typescript`, `python`, `typescript`.
5. **Back up live Ruleset `30743817`** before making any live change:

   ```bash
   gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 \
     > /tmp/ruleset-30743817-backup.json
   ```

---

## 2. Workflow and CodeQL Compatibility Audit

### Repository workflows

| Workflow | Triggered on `merge_group`? | Required on `main`? | Rationale |
| --- | --- | --- | --- |
| [`.github/workflows/checks.yml`](../../.github/workflows/checks.yml) | **Yes** (`types: [checks_requested]`) | **Yes** (5 checks, app `15368`) | Emits `repository governance`, `affected-target calculation`, `select affected targets`, `typescript targets`, and `python inference target`. Uses `scripts/resolve-ci-refs.mjs` to validate and fetch `merge_group.base_sha`/`head_sha` (fail-closed) and keys concurrency by `merge_group.head_sha` with `cancel-in-progress: false`. |
| [`.github/workflows/images.yml`](../../.github/workflows/images.yml) | No | No | Path-filtered OCI build/verify gate. GitHub's `merge_group` event does not support `paths:` filters; enabling it here would run on unrelated PRs. If `build and verify image identities` is ever promoted to a required check, `images.yml` must first gain `merge_group` ref handling. |
| [`.github/workflows/toolchain-platform.yml`](../../.github/workflows/toolchain-platform.yml) | No | No | Path-filtered native x64/ARM64 toolchain proof governed by `scripts/toolchain-boundaries.json`. Must gain `merge_group` support before any future promotion to a required check. |
| [`.github/workflows/review-boundary.yml`](../../.github/workflows/review-boundary.yml) | **Prohibited** | No | Default-branch-only `repository_dispatch` trust boundary; must never trigger on PR or `merge_group`. |
| [`.github/workflows/toolchain-maintenance-boundary.yml`](../../.github/workflows/toolchain-maintenance-boundary.yml) | **Prohibited** | No | Default-branch-only three-domain `repository_dispatch` verifier; must never trigger on PR or `merge_group`. |

### Authoritative CodeQL `merge_group` behavior (why `code_scanning` replaces `57789` in `required_status_checks`)

Live Ruleset `30743817` required `{ "context": "CodeQL", "integration_id": 57789 }`
(`github-advanced-security`) inside `required_status_checks`. Authoritative
GitHub documentation and upstream issue evidence confirm why keeping `CodeQL`
(`57789`) in `required_status_checks` deadlocks a merge queue:

1. **CodeQL Default Setup does not trigger on `merge_group`.**
   Per official GitHub Docs (*About setup types for code scanning*,
   `setup-types.md`), Default Setup triggers only on initial enablement, pushes
   to default/protected branches, pull requests against default/protected
   branches (excluding forks), and a weekly schedule.
2. **Adding a duplicate CodeQL workflow while Default Setup is enabled is
   prohibited.**
   Per official GitHub Docs (*Two CodeQL workflows*, `two-codeql-workflows.md`),
   Default Setup disables custom CodeQL workflows and blocks their SARIF API
   uploads.
3. **Even with Advanced Setup (`on: merge_group`), `github-advanced-security`
   (`57789`) does not emit the `CodeQL` PR status check on `merge_group` commits.**
   Confirmed in `github/codeql-action#1537` (*"GitHub merge queue builds don't
   report CodeQL status"*, open through May 2026) and `github/codeql-action#4125`
   (September 2026, noting alerts on ephemeral `gh-readonly-queue/*` refs are
   never surfaced and GitHub's own `codeql.yml` sets
   `upload: ${{ (github.event_name != 'merge_group' && 'always') || 'never' }}`).
   Keeping `CodeQL` (`57789`) in `required_status_checks` leaves every queued
   entry stuck at `Expected — Waiting for status to be reported` until
   `check_response_timeout_minutes` ejects it.
4. **Native GitHub Ruleset fix (zero duplicate workflows, zero deadlock):**
   [`github-main-merge-queue-ruleset.json`](github-main-merge-queue-ruleset.json)
   keeps all 5 `github-actions` (`15368`) checks in `required_status_checks` and
   enforces CodeQL via the native `code_scanning` ruleset rule
   (`tool: "CodeQL"`, `alerts_threshold: "errors"`,
   `security_alerts_threshold: "high_or_higher"`). Per official GitHub Docs
   (*Code scanning merge protection*, `merge-protection.md`), this rule works
   natively with CodeQL Default Setup, blocks pull requests with alerts or
   pending/missing analysis before queue entry, and explicitly does **not**
   block merge queue groups. Note that GitHub's `code_scanning` ruleset rule
   also exempts Dependabot pull requests analyzed by Default Setup; this is
   mitigated by CodeQL Default Setup automatically scanning every merged commit
   on `push` to `main` (and on its weekly schedule) plus human review of
   Dependabot PRs.

> **Optional future alternative:** If the owner later wants CodeQL static
> analysis to execute on `merge_group` commits as well, disable CodeQL Default
> Setup first, add a SHA-pinned Advanced Setup `.github/workflows/codeql.yml`
> with `on: merge_group: { types: [checks_requested] }` and
> `upload: ${{ (github.event_name != 'merge_group' && 'always') || 'never' }}`,
> and require the `github-actions` (`15368`) `Analyze (<language>)` jobs in
> `required_status_checks` (never `CodeQL` `57789`).

---

## 3. Recommended Queue Settings and CI Consumption Estimate

The importable ruleset in
[`github-main-merge-queue-ruleset.json`](github-main-merge-queue-ruleset.json)
sets:

| Parameter | Value | Rationale |
| --- | --- | --- |
| `merge_method` | `"MERGE"` | Preserves live Ruleset `30743817`'s `allowed_merge_methods: ["merge"]` and non-squash DAG provenance required by `scripts/check-openspec-review-history.mjs`. |
| `grouping_strategy` | `"ALLGREEN"` | **Mandatory for path-aware CI.** Every queued entry (`mq-1`, `mq-2`) must pass its own checks independently; `HEADGREEN` would allow entry #2 (diffing `mq-1..mq-2`) to skip a target that entry #1 broke. |
| `max_entries_to_build` | `2` | Each `checks.yml` run spawns up to 9 concurrent jobs (`governance`, `select`, 7 `classifier` shards). Capping concurrent queue builds at `2` (`2 × 9 = 18` jobs) stays inside GitHub's 20-job public runner concurrency ceiling and avoids shard starvation. |
| `min_entries_to_merge` | `1` | Never artificially delays a single ready PR. |
| `max_entries_to_merge` | `2` | Matches `max_entries_to_build`; lets two concurrently green queued PRs land in one batch, sharing a single post-merge `push` run on `main`. |
| `min_entries_to_merge_wait_minutes` | `5` | Standard default (inactive while `min_entries_to_merge` is `1`). |
| `check_response_timeout_minutes` | `60` | Provides ~3× headroom over the observed worst-case `checks.yml` wall-clock time (~20.5 min) to absorb transient runner queueing without hanging indefinitely. |
| `strict_required_status_checks_policy` | `false` | Allows green PRs to enter the merge queue without manual "Update branch" rebases; the merge queue itself tests every entry against the live `main` tip and preceding queued entries before advancing `main`. |

### Measured CI consumption estimate

Measured from 9 consecutive successful `checks.yml` runs on `pulse-ops-ai/secure-home-agent-platform`
(7-shard governance test matrix):

- **Wall-clock duration per `checks.yml` run:** `10.4–20.5 min` (median `~15 min`;
  critical path is `affected-target calculation (shard 6/7)` at `~20.4 min`).
- **Billable runner-minutes per `checks.yml` run (12 jobs summed):**
  `~61 runner-min` when TypeScript/Python targets are skipped; `~63–68 runner-min`
  when TypeScript and/or Python targets execute (public repository standard
  Linux runners are free of monetary charge, bounded by the 20 concurrent jobs
  quota).
- **Per-PR lifecycle with merge queue (solo PR):**
  - `pull_request`: 1× `checks.yml` (`~61–68` runner-min) + CodeQL Default Setup (`~2–4` runner-min)
  - `merge_group`: 1× `checks.yml` (`~61–68` runner-min; CodeQL does not re-run)
  - `push` to `main`: 1× `checks.yml` (`~61–68` runner-min) + CodeQL Default Setup (`~3–4` runner-min)
  - **Total solo PR:** `~188–212 runner-min` (~3× a single `checks.yml` run).
- **Concurrent burst (2 PRs queued together, `max_entries_to_build: 2`,
  `max_entries_to_merge: 2`):**
  - Peak concurrency: `18` simultaneous jobs (within 20-job public ceiling).
  - Shared single post-merge `push` on `main`: saves ~61–68 runner-min compared
    to two serialized direct merges (`~310–350` total runner-min across both PRs,
    or `~155–175` runner-min per PR).
  - **Warning:** If an entry fails or a PR jumps to the top of the queue, behind
    entries are rebuilt (`+61–68 runner-min` per rebuilt entry). Avoid using
    "Jump to top of queue" during routine operation.

---

## 4. Compatibility With `packages/contracts` Identity Ledger

`packages/contracts/src/conformance/identity-ledger.test.ts` runs during
`checks.yml`'s `typescript targets` job (which uses a shallow checkout) and
compares `schemas/identity-ledger.json` against the trusted base commit.
[`packages/contracts/src/schema/ledger-history.ts`](../../packages/contracts/src/schema/ledger-history.ts)
reads `merge_group.base_sha` from `GITHUB_EVENT_PATH`, fetches it on demand
(`git fetch --depth=1 origin <base_sha>`), and fails closed if a `merge_group`
event omits a valid non-zero `base_sha`.

---

## 5. PR `#131` Compatibility and Safe Operating Procedure

PR `#131` (Governance State Substrate activation, PR-3 in
[`openspec/changes/governance-state-substrate/tasks.md`](../../openspec/changes/governance-state-substrate/tasks.md))
enforces two strict invariants that interact directly with a merge queue:

1. **Exact-base genesis binding (`activationBaseCommit`, `ADV-G58`, Task 8.8):**
   `scripts/governance/model/history.mjs` admits the one-time genesis exception
   if and only if `supplied base == genesis.attestations.genesis.activationBaseCommit`.
   Task 8.8 additionally requires before final merge:

   ```text
   current refs/heads/main == PR-3 current base SHA == attested activationBaseCommit
   ```

   If PR `#131` enters a non-empty merge queue behind another PR `#X`, GitHub
   constructs `mq-2 = merge(mq-1, #131)` with `merge_group.base_sha = mq-1 != main`.
   Both `ADV-G58` and the Task 8.8 equality gate fail immediately, and once `#X`
   advances `main`, PR `#131`'s `activationBaseCommit`,
   `activationFreshnessDigest`, and owner genesis attestations are invalidated
   (requiring a full ceremony restart from Task 8.1a / 8.6).
2. **Mandatory human owner-controlled merge (`MAN-G02`, Task 8.8):**
   The unsigned v1 activation path requires the human owner to personally
   control the final merge, re-verify `MAN-G02`, re-observe the external index
   comment, and re-check `refs/heads/main == activationBaseCommit` at merge time.
   Asynchronous merge-queue execution (and implicit auto-merge if queued before
   checks finish) widens the race window against competing merges or queue jumps.

### Safe Operating Procedure for PR `#131`

- **Option A (Strongly Recommended):**
  1. Merge this merge-queue CI enablement branch to `main` while live Ruleset
     `30743817` remains active (no merge queue yet).
  2. Complete and merge PR `#131` via direct owner-controlled merge under
     Ruleset `30743817` (`strict_required_status_checks_policy: true`,
     `bypass_actors: []`).
  3. **After** PR `#131` lands on `main`, activate the merge queue ruleset per
     [§6](#6-activation-procedure). All subsequent PRs use pairwise governance
     history (`base` carries `governance/state.json`), which composes cleanly
     across stacked `merge_group` commits.
- **Option B (If the Merge Queue Is Already Enabled Before PR `#131` Lands):**
  1. **Drain the merge queue and temporarily switch back to Ruleset `30743817`**
     before starting Task 8.1a: wait until the merge queue reaches `0` entries,
     then re-enable legacy Ruleset `30743817` (`Secure Home - Protect main`)
     and disable the merge-queue ruleset via the safe read-modify-write
     commands in [§7](#7-rollback-procedure) so no queued or competing PR can
     advance `main` during the activation window.
  2. Execute PR `#131` freshness (`8.1a`), attestation (`8.7`), hosted CI (`8.8`),
     `MAN-G02` confirmation, and Task 8.8 exact-base equality on the quiet `main`
     tip, then land PR `#131` via direct owner-controlled merge under Ruleset
     `30743817`.
  3. After PR `#131` has landed on `main`, re-enable the merge-queue ruleset
     and disable Ruleset `30743817` using the safe read-modify-write procedure
     in [§6](#6-activation-procedure).

---

## 6. Activation Procedure

Perform these steps only after [§1 Prerequisites](#1-prerequisites) (and
preferably Option A in [§5](#5-pr-131-compatibility-and-safe-operating-procedure))
are satisfied.

### Step 1: Import the replacement ruleset (GitHub Web UI — recommended)

1. Open **Settings → Rules → Rulesets** on
   `pulse-ops-ai/secure-home-agent-platform`.
2. Click **New ruleset → Import a ruleset** and select
   [`docs/operations/github-main-merge-queue-ruleset.json`](github-main-merge-queue-ruleset.json).
3. Verify the imported fields before saving:
   - Target: `refs/heads/main`, Enforcement: `Active`, Bypass list: empty
   - Pull request: `Allowed merge methods: Merge` only, `Require conversation resolution`, `Require extra approval for unattributed changes`
   - Merge queue: `Merge`, `Build concurrency: 2`, `Min/Max group size: 1 / 2`, `Wait time: 5 min`, `Require all queue entries to pass required checks (ALLGREEN)`, `Status check timeout: 60 min`
   - Status checks: exact 5 `github-actions` (`15368`) checks (`repository governance`, `affected-target calculation`, `select affected targets`, `typescript targets`, `python inference target`), `Require branches to be up to date` unchecked
   - Code scanning results: `CodeQL` (`Alerts: Errors`, `Security alerts: High or higher`)
4. Click **Create** to save the new ruleset, then set legacy Ruleset `30743817`
   (`Secure Home - Protect main`) to **Disabled** (keep it disabled rather than
   deleted during initial soak so rollback is one click).

### Alternative: Activate via GitHub REST API (`gh api`)

> **API safety note:** `PUT /repos/{owner}/{repo}/rulesets/{ruleset_id}`
> replaces the entire ruleset definition. Always use a read-modify-write
> pipeline that preserves `name`, `target`, `enforcement`, `bypass_actors`,
> `conditions`, and `rules` — never send a partial `-f enforcement=...` `PUT`.

```bash
# 1. Create the new merge-queue ruleset from the tracked JSON
gh api -X POST repos/pulse-ops-ai/secure-home-agent-platform/rulesets \
  --input docs/operations/github-main-merge-queue-ruleset.json

# 2. Disable legacy Ruleset 30743817 via safe read-modify-write (keep it intact for instant rollback)
gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 \
  | jq '{name, target, enforcement: "disabled", bypass_actors, conditions, rules}' \
  | gh api -X PUT repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 --input -
```

> **Important:** Do **not** leave both Ruleset `30743817` (which requires
> `CodeQL` `57789` in `required_status_checks`) and the merge-queue ruleset
> active simultaneously — active rulesets union their required status checks,
> which would reintroduce the `57789` merge-queue deadlock.

### Step 2: Verification on a low-risk test PR

1. Open a small docs-only or test PR targeting `main` and wait for PR checks
   (all 5 `checks.yml` jobs + CodeQL Default Setup) to pass.
2. Click **Merge when ready** to enqueue the PR.
3. Verify in **Actions** that `checks` triggers with event `merge_group`:
   - `Resolve event baseline for history gates` prints
     `✓ resolve-ci-refs (merge_group/history) — base=<main-sha> head=<mq-sha>`.
   - `select affected targets` computes the diff over `<main-sha>..<mq-sha>`
     (not `unknown base — running all targets`).
   - All 5 required checks report `success` (`typescript targets` and
     `python inference target` report `success` even when skipped).
   - No `CodeQL` check hangs at `Expected — Waiting for status to be reported`.
4. Confirm the PR merges via a merge commit onto `main` and triggers post-merge
   `push` runs for `checks` and CodeQL Default Setup.
5. Verify a stacked 2-PR test (enqueue PR B while PR A is building in the queue)
   and confirm both `merge_group` runs execute concurrently without cancelling
   each other and merge cleanly.

---

## 7. Rollback Procedure

To immediately revert to the exact pre-merge-queue baseline (Ruleset `30743817`):

### Fast rollback (if Ruleset `30743817` was kept disabled)

1. Drain or remove any stuck PRs from the merge queue (UI: open the PR and
   click **Remove from queue**).
2. In **Settings → Rules → Rulesets**:
   - Re-enable Ruleset `30743817` (`Secure Home - Protect main`) to **Active**.
   - Set `Secure Home - Protect main (Merge Queue)` to **Disabled** (or delete
     it).

Or via CLI using safe read-modify-write pipelines (replace `<NEW_RULESET_ID>`
with the merge-queue ruleset ID from
`gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets`):

```bash
# 1. Re-enable legacy Ruleset 30743817 without dropping its rules or conditions
gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 \
  | jq '{name, target, enforcement: "active", bypass_actors, conditions, rules}' \
  | gh api -X PUT repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 --input -

# 2. Disable the merge-queue ruleset while preserving its full definition
gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets/<NEW_RULESET_ID> \
  | jq '{name, target, enforcement: "disabled", bypass_actors, conditions, rules}' \
  | gh api -X PUT repos/pulse-ops-ai/secure-home-agent-platform/rulesets/<NEW_RULESET_ID> --input -
```

### Full restoration (if Ruleset `30743817` was modified in place)

Restore the exact baseline configuration captured from live Ruleset `30743817`
(`strict_required_status_checks_policy: true`, all 6 `required_status_checks`
including `CodeQL` with `integration_id: 57789`, no `merge_queue` rule, no
`code_scanning` rule, `bypass_actors: []`):

```bash
gh api -X PUT repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 \
  --input - <<'JSON'
{
  "name": "Secure Home - Protect main",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": {
    "ref_name": {
      "exclude": [],
      "include": ["refs/heads/main"]
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "required_reviewers": [],
        "require_code_owner_review": false,
        "dismissal_restriction": { "enabled": false, "allowed_actors": [] },
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "require_extra_approval_for_unattributed_changes": true,
        "allowed_merge_methods": ["merge"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "repository governance", "integration_id": 15368 },
          { "context": "affected-target calculation", "integration_id": 15368 },
          { "context": "select affected targets", "integration_id": 15368 },
          { "context": "typescript targets", "integration_id": 15368 },
          { "context": "python inference target", "integration_id": 15368 },
          { "context": "CodeQL", "integration_id": 57789 }
        ]
      }
    }
  ]
}
JSON
```

### Verify rollback

```bash
gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets \
  --jq '.[] | {id, name, enforcement}'
gh api repos/pulse-ops-ai/secure-home-agent-platform/rulesets/30743817 \
  --jq '{name, enforcement, rules: [.rules[] | .type]}'
```

Expected: only `Secure Home - Protect main` (`30743817`) is `active`, with rules
`["deletion", "non_fast_forward", "pull_request", "required_status_checks"]`.
No workflow rollback is required: `checks.yml`'s `merge_group` trigger is inert
when no merge queue is enabled, while `pull_request`, `push`, and
`workflow_dispatch` remain fully intact.

---

## Related

- [`INDEX.md`](INDEX.md) — Operational runbooks index
- [`github-main-merge-queue-ruleset.json`](github-main-merge-queue-ruleset.json) — Importable GitHub repository ruleset JSON for `refs/heads/main`
- [`.github/workflows/checks.yml`](../../.github/workflows/checks.yml) — Repository merge gate workflow (`pull_request`, `merge_group`, `push`, `workflow_dispatch`)
- [`scripts/resolve-ci-refs.mjs`](../../scripts/resolve-ci-refs.mjs) — Event base/head commit resolver
- [`CONTRIBUTING.md`](../../CONTRIBUTING.md) — Development workflow and CI validation contract
