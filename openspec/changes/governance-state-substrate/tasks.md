# Implementation Tasks: governance-state-substrate

Current governance state is not authored here. Use [the canonical registry](../../../governance/state.json),
[its generated projection](../../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Normative requirements, scenarios and source-era review records below retain
their contract or historical meaning; they are not independent live-state answers.
Registry data grants no implementation or runtime authority.

> Current lifecycle, question resolution and program answers come from
> canonical governance. The authorization records below describe their exact
> historical epochs; they do not authorize another execution. Task metadata and
> checkboxes define scope/progress, never current governance authority.

> The bridge source and original transition are immutable historical evidence.
> Neither the bridge record nor an earlier task receipt authorizes another
> manual transition, canonical activation or owner ceremony.

## Contract

Implementation is governed by:

- `proposal.md`
- `specs/**`
- `design.md`
- `assurance.md`

These artifacts define the accepted change contract. Task completion does not
redefine the specification, architecture, or assurance model.

**The original planning landing executed no implementation task.** The
PR-2 records below retain that preparation history; live governance answers
and an external authorizing task remain separate.

> **Revised again after review 5058723445** — withdrawal and replacement are
> owned by implementation and verification tasks, PR-3's seam becomes one
> commit, and PR-4 depends on a merged PR-3 rather than on a mid-landing task.
>
> **Revised after review 5058683298** — the PR-3 order is made possible
> (build the seam, freeze, attest, verify), PR-1 owns all five collection
> classes, and the PR-1 completion definition no longer claims an activation
> seam it must not contain.
>
> **Revised after the `2d04d3d` review** — the real owner ceremony moves
> to PR-3, where the activation identity exists; PR-2 proves the mechanism with
> test attestations; and 6.7's task metadata names the file it changes.
>
> **Revised after review 5058507190** — a human-only genesis attestation
> ceremony, 6.4 aligned to the scan-universe/inventory-row split, 7.2 depending
> on the task it tests, and `ADV-G50` proven in PR-1 where it belongs.
>
> **Revised after review 5058244198** — `runner/L1` leaves the seeded
> graph, task 6.1 splits locally-verified from human-attested sources, the
> completion envelope binds an observed lifecycle, and the PR-2 verification net
> owns every newly added control.
>
> **Revised after review 5058112067** — canonical namespaced identifiers,
> `runner/L1` corrected to the post-ratification landing, a genesis completion
> envelope for the historical `Complete` landings, a conditional external-index
> handoff, and exact pre/post-activation artifact paths so PR-2 no longer
> creates the root `governance/` directory without its README.

> **Revised after review 5059134998** — the post-genesis runner-node identity
> set is closed to unlinked introductions; base currentness and first appearance
> are pairwise PR-2 proofs; activation requires an exact-base freshness fence;
> 8.5a and 8.6 verify and freeze a closed seam without broad subtree authority;
> and PR-1 claims target-state rules only.

> **Revised after review 5059408696** — the canonical freshness extraction,
> comparison, candidate identity, and digest proof move to PR-2; final merge
> requires activation-base equality; candidate and activation-intent deletions
> gain exact authoring owners; withdrawal succession proofs move to PR-2; and
> replacement fork wording is made direct.
>
> **Revised after review 5056996739.** The previous decomposition landed
> `governance/state.json` at its canonical path in PR-2 and deleted the prose
> copies in PR-4 — the coequal-authority interval the proposal prohibits — and
> assigned two-revision hostile cases to a one-revision checker. The
> decomposition below builds every mechanism first, keeps the pre-activation
> seed at a fixture path, and makes the canonical registry's first appearance a
> single atomic activation that also turns on history validation.

> **Historical PR #113 amendment record (superseded by the current record below).**
> Further PR-1 implementation is suspended until this planning amendment is
> reviewed and merged and the owner refreshes the implementation authorization.
> PR #111 remains frozen and draft; this amendment does not modify its
> implementation.

---

## Implementation Authorization

This section RECORDS external authorization. It can never create it.

The PR-1/PR #113 and PR #125 genesis-amendment records below are historical
authorization provenance for their named epochs, not current execution
instructions. Their historical "Current" labels do not define today's execution boundary. Task checkboxes are progress records, not authority.

### Historical exact-S PR-2 implementation authorization

External source: the repository owner's **OWNER IMPLEMENTATION AUTHORIZATION —
GOVERNANCE-STATE PR-2 / PR #124** instruction in the controlling conversation,
2026-09-19. This records implementation authority; no GitHub identity or human
attestation instant is invented for that instruction.

- Exact fetched/live main before reconciliation: S
  `c82fda72927464d813ec769aee53f4079ebe3b20`.
- Existing draft PR #124 remote head:
  `dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e`; local head
  `bffc11c6c1f93b57ada459b04cfcbdad1301ef19` and tracked provisional diff
  `9d27321e18a12bf9707eecc0ece739a8024362eb217018d5bd6aded61e432d94`
  verified before any mutation.
- Preservation checkpoint `48a62642f90673d1efd284b66e791e477e81b500` retained
  those exact provisional bytes, explicitly unvalidated and not frozen.
  Ordinary conflict-free merge of S produced
  `20c10d12c012c1f0ac34e7b16b1c05b374a4ef91`, with checkpoint and S as parents.
  No rebase, discarded implementation, replacement PR or rewritten history.
- Scope: preserve/revalidate delivered 4.x/5.x; complete remaining PR-2 genesis,
  T.1–T.6 and T.7 preparation/proof in this existing draft. The final head and
  fresh candidate identities are review evidence, not self-approval.
- M `83e6cd8fa7d2d05ab246a39de039129b4056966d` remains the L4/L5/L7 archive-stage
  identity at the exact archive roots; only the common genesis source becomes S.
- PR #101 stays OPEN/DRAFT at `559d78cc32cc40f8eaa7aba15a961554f3033b43`.
  Accepted ADRs and immutable bridge records remain byte-identical.
- No canonical state, real owner genesis ceremony, projection activation,
  PR-3/PR-4, ADR-0020 acceptance, U4/GATE-U4 change, L8/L9 or runtime work.
- Stop at independent PR-2 review of the exact completed draft head. Do not merge.

### PR-2 implementation and mechanical-proof checkpoint

Tasks 4.x/5.x, 6.1–6.8, 7.1–7.3 and T.1–T.6 are implemented in the existing
PR #124 history. The complete targeted run from zero,
`uv run pytest tests/test_governance_state.py tests/test_governance_acceptance_audit.py -q -x`,
passed **433 tests**. The additional source-set permutation and explicit
preparation-replay checks passed through the same production entry points.
No test author performed an owner attestation.

The complete audit at S has 24 ADRs, 23 Accepted, 0 Rejected, 23 exact transition
observations, 22 same-UTC-calendar-date cases and ADR-0022's one divergence;
no object is missing. U7 retains August 15. The candidate remains unattested.
Its final three-member freeze and exact replay checkpoint are recorded in the
[candidate receipt](../../../tests/fixtures/governance/candidate/README.md).

These checkboxes track implementation/mechanical proof, not independent approval.
The final-head aggregate and hosted CI results belong to T.7's PR verification
receipt; T.7 and the independent-review checkbox remain unchecked. B.5 has its
exact-S authority and implementation handoff, but cannot be complete before
independent PR-2 review/merge. B.6/PR-3/PR-4 remain NOT AUTHORIZED.

### Historical temporal proposal authority — not implementation authority

| Field | Value |
| --- | --- |
| External source | Explicit owner task in this conversation, **OWNER AUTHORIZATION — GOVERNANCE TEMPORAL-SEMANTICS PROPOSAL ONLY**, 2026-09-17; no GitHub comment identity or authenticated authorship is invented |
| Proposal branch base | Exact fetched main `83e6cd8fa7d2d05ab246a39de039129b4056966d` (durable PR-2A merge M) |
| Authorized scope now | One new Proposed ADR-0023, its necessary INDEX registration, and this change's five contingent planning artifacts; documentation validation and independent-review handoff only |
| Operative architecture | ADR-0021 remains Accepted and byte-unchanged, including its RFC 3339 acceptance rule while ADR-0023 is Proposed |
| Proposed relationship | ADR-0023 refines ADR-0021 §7a's ADR acceptance/rejection temporal evidence only, plus directly dependent checks/projections; no whole-ADR `supersedes` relationship |
| PR #124 | OPEN / DRAFT; remote head `dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e`; local reconciliation head `bffc11c6c1f93b57ada459b04cfcbdad1301ef19` and uncommitted provisional work remain frozen/untouched by this proposal |
| Current execution state | **IMPLEMENTATION_PAUSED_TEMPORAL_SEMANTICS** — do not resume implementation, modify/regenerate candidate files or digests, or freeze the candidate |
| Resume prerequisite | Separate reviewed human acceptance of ADR-0023 and reviewed contingent plan, then a **later** owner authorization naming exact main/base and PR #124 reconciliation scope; this proposal and prior resumption authority are not that refresh |
| Later work | Canonical `governance/state.json` absent; PR-3 and PR-4 NOT_AUTHORIZED; no real owner genesis attestation |
| PR #101 | Untouched at `559d78cc32cc40f8eaa7aba15a961554f3033b43`; no modification, rebase, narrowing, closure or merge |

Only the new Proposed registration changes INDEX; no historical acceptance
record or accepted ADR byte changes. Proposal review, ADR acceptance and
implementation authorization remain separate acts. No task below is executed
in this proposal.

### Historical bootstrap bridge proposal authority — not acceptance or implementation authority

| Field | Value |
| --- | --- |
| External source | Explicit owner task **OWNER AUTHORIZATION — PROPOSE ONE-SHOT GOVERNANCE BOOTSTRAP BRIDGE ONLY**, 2026-09-19, in the controlling conversation; no authenticated GitHub comment identity is invented |
| Exact proposal base | `5815094efcc85164bf9bf95fd0cda03192ebb7dc`, fetched main and PR #128 durable merge |
| Authorized now | Proposed ADR-0024, byte-identical ADR-0023 filename cleanup and required links/Proposed-set mirrors, contingent D13/B planning and proposal-only validation; draft review handoff |
| Operative boundary | ADR-0021 remains Accepted and unchanged; ADR-0023/ADR-0024 Proposed; no bridge authority selected or consumed |
| Protected work | PR #124 remote `dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e`, local reconciliation `bffc11c6c1f93b57ada459b04cfcbdad1301ef19`, complete provisional work and candidate remain paused/unchanged; PR #101 stays `559d78cc32cc40f8eaa7aba15a961554f3033b43` |
| Future authority | Independent bootstrap-legality review first; later exact joint owner acceptance under ADR-0024; then separate post-bridge PR #124 authorization against actual S. Neither prior ADR-0023-only acceptance nor this proposal is that authority |
| Excluded | Either acceptance; all T work; candidate regeneration/freeze; canonical state; real genesis attestations; PR-3/PR-4; ADR-0020/U4/GATE-U4; L8/L9; PR #101 changes |

The historical temporal proposal record above is preserved for its named epoch.
The B/D13 proposal owned the proposed acceptance-path qualification; it did
not make a Proposed exception operative. No existing checkbox is changed.

### Current joint acceptance authority — no implementation authority

**Historical acceptance-epoch receipt.** PR #130 has since merged at S. The
wording below records that acceptance-only epoch, not the current PR-2 release.

The owner's **OWNER CORRECTION — PR #130 JOINT ACCEPTANCE EVIDENCE ONLY**
instruction supplies the fresh joint acceptance and supersedes all earlier
acceptance instructions. Its exact session timestamp is
`2026-09-19T09:59:46.7922478Z`, retained in [bridge-verification.md](bridge-verification.md).
The durable issue #106 review comment `5740741488` was created at
`2026-09-19T09:23:12Z`; the process proof requires that instant to precede
this fresh owner act. Review provenance and human acceptance remain separate.
It binds exact B `ff7b240397385e8d2571ee1208e2e440cb77825c` and the reviewed
PR #129 head `89c5669e8a858adae3dcd9987c03cf7f5d5ea2ad`. It authorizes only
this pair's acceptance candidate, receipt, manual mirrors and process proof,
then one draft PR and independent review. It does not authorize merge.

The target accepts both ADRs, consumes the bridge and grants no implementation
authority. No T task runs. PR #124's remote/local heads, complete provisional
work and candidate member digests remain frozen; PR #101 remains untouched.
Actual durable S does not yet exist. After independent review and a separately
authorized **merge commit (not squash/rebase)** preserving the pair object,
record S and expiry externally; only a NEW exact-S owner implementation task
may resume PR-2. Archive-stage M remains
`83e6cd8fa7d2d05ab246a39de039129b4056966d` for L4/L5/L7. No real genesis
attestation, canonical state, PR-3 or PR-4 is authorized.

### External authority

| Field | Value |
|---|---|
| Source type | `github_issue` |
| Source issue | **[#106](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106)** — *Implement ADR-0021 governance-state substrate and migrate mutable governance projections* |
| Governing ADR | **ADR-0021** — `Accepted`, immutable, SHA-256 `0db0b5b7d3342b13b2f23602d3f7017f993705410d3e9a9966b1577cfd8cd66a` |
| Authorized scope | **PR-1 only** — tasks `1.1`, `1.2`, `2.1`, `2.2`, `2.3`, `2.4`, `3.1`, `3.2`, `3.3`, and the **PR-1 completion gate** |
| Constraints | This authorization releases only the named PR-1 scope. It does not authorize PR-2, PR-3, PR-4, the separately reviewed PR #101 transition, or any work outside those tasks. PR #101 is not to be modified. |
| Owner | @mikegtech (repository owner) |

### Planning-contract baseline

The reviewed planning-contract baseline is the exact commit
`7a2d731837ea9f14cae09436ddb78e6e47607ee5`, which entered `main` by merging
PR #107. It is the baseline and base of PR #110. It is not the post-merge
PR-1 implementation checkout and must not be used as the implementation-start
base after PR #110 merges.

### Owner authorization sources

Issue #106 contains both owner authorization records. The following metadata
was obtained from the exact GitHub API comment bodies. Each digest is the
SHA-256 of the exact UTF-8 comment body string returned by GitHub, without
manual normalization.

| Record | Stable comment | `created_at` | `updated_at` | Exact body SHA-256 |
|---|---|---|---|---|
| Original authorization | [#5466054457](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5466054457) — **`OWNER AUTHORIZATION — GOVERNANCE-STATE PR-1 ONLY`** | `2026-08-30T01:42:32Z` | `2026-08-30T01:42:32Z` | `5250026ad78ee9633ff1affebc38c346bbf485b26d67431a74b4b777400ceb7b` |
| Start-base clarification | [#5466777202](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5466777202) — **`OWNER AUTHORIZATION CLARIFICATION — GOVERNANCE-STATE PR-1 START BASE`** | `2026-08-30T04:49:54Z` | `2026-08-30T04:49:54Z` | `6a6378e700cde3f96cb8c47e8dcd9fbeb5cf6a92fcc55c5f4b1c41d238bae15f` |

A later body mismatch for either recorded comment invalidates the external
provenance recorded here and requires renewed owner review. Neither comment
is copied, edited, deleted, or replaced by this change.

### Authorization transition

The authorization transition is [PR #110](https://github.com/pulse-ops-ai/secure-home-agent-platform/pull/110),
the authorization-recording change for the named PR-1 scope. The PR-1
authorization becomes operative only when PR #110 merges. An open or draft
PR #110 does not authorize PR-1 execution, and PR #110 must remain limited to
authorization recording with no PR-1 implementation.

### Implementation-start base

The implementation-start base is the exact commit placed on
`refs/heads/main` by merging PR #110. This rule deliberately does not attempt
to record PR #110's future merge SHA in this pre-merge file. The PR-1
implementation agent must, before editing code:

1. fetch PR #110 after it has merged;
2. obtain its exact merged commit identity from GitHub;
3. fetch `origin/main`;
4. require `origin/main` to equal that merged commit;
5. create the PR-1 branch from that exact commit; and
6. record that exact implementation base in PR-1 pull-request metadata.

If `main` advances after PR #110 merges and before PR-1 branch creation, the
implementation agent must stop with
`NOT_AUTHORIZED_PENDING_BASE_REFRESH`. The merge of PR #110 itself is the one
expected change from the planning-contract baseline above and is not an
invalidating unrelated `main` advance.

### Status

**`NOT_AUTHORIZED`**

The prior PR-1 release recorded by PR #110 is suspended by the
owner-authorized planning amendment recorded in issue #106 comment
`#5468720338`, titled **`OWNER AUTHORIZATION — GOVERNANCE-STATE ARCHIVED
OPENSPEC IDENTITY CONTRACT AMENDMENT ONLY`**. Further PR-1 implementation is
`NOT_AUTHORIZED` pending amendment merge and a separate owner authorization
refresh. PR #111 remains frozen and draft. No task checkbox is changed by this
amendment.

The owner authorization for this amendment is the exact issue #106 comment
below. It authorizes this four-file planning correction only; it does not
release PR-1:

| Source | Stable comment ID | Created | Updated | Exact UTF-8 body SHA-256 |
| --- | --- | --- | --- | --- |
| [issue #106 comment](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5468720338) — `OWNER AUTHORIZATION — GOVERNANCE-STATE ARCHIVED OPENSPEC IDENTITY CONTRACT AMENDMENT ONLY` | `5468720338` | `2026-08-30T12:35:41Z` | `2026-08-30T12:35:41Z` | `9502342f7f770e7fced9c9c64a85ca304add09a7e8455dee326b4d8f9f415b60` |

A later mismatch in that comment's exact UTF-8 body invalidates the recorded
amendment provenance and requires renewed owner review. The comment is not
copied into this change and is neither edited nor replaced here.

### Governance convergence refresh — planning only

A second owner-authorized planning-only reconciliation supplements the
amendment above. It brings this branch forward to current `main` and corrects
the contract against the first end-to-end governed delivery in this repository
(PRs #120–#123). It releases no implementation task:

| Source | Stable comment ID | Created | Updated | Exact UTF-8 body SHA-256 |
| --- | --- | --- | --- | --- |
| [issue #106 comment](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5623842299) — `OWNER AUTHORIZATION — GOVERNANCE-STATE CONVERGENCE REFRESH, PLANNING ONLY` | `5623842299` | `2026-09-10T18:53:26Z` | `2026-09-10T18:53:26Z` | `3c80e8ff1cf352621437d2e017125d490b447f415f895112ac7bec04478ee42b` |

Reconciliation base: `main` at `449b46b85390a99a1bdd636930e1e4a08862fba3`. A
later mismatch in that comment's exact UTF-8 body invalidates the recorded
provenance and requires renewed owner review.

PR-1 remains **`NOT_AUTHORIZED`**. No task checkbox is changed by this
reconciliation, and the reviewed task decomposition is not renumbered.

**Task ownership after the correction.** The convergence does not move work
between landings; it sharpens which layer owns which fact, so PR-1's
implementation reads unambiguously:

| Owner | Owns |
| --- | --- |
| Shared semantic model — task `2.3`, which owns landings, completion policies and evidence | Both `reviewedIdentity` forms and their selection; the stage rules and which form each applies to; commit durability as reachability from `HEAD`; the review-witness comparison; member-byte equality; `bundleSha256` composition; and the derivation that completion reads `delivery.lifecycle` and its evidence — never reviewed planning bytes. |
| Shared review-contract component — `scripts/openspec-review-contract.mjs`, extracted under task `2.3` | The `preimplementation-review-v2` constants, `validateReviewRecordShapeAndAcceptance(record)`, and the canonical planning-artifact projection. PURE and versioned: no Git history traversal, no review-epoch history, no base freshness, no repository mutation, no governance-state or completion semantics. `scripts/openspec-review-gate.mjs` and the governance model both consume it, so there is exactly ONE implementation of contract/schema/rubric identity, accepted verdict, counts, flags, the `reviewed_artifact` entry shape, and the planning projection. |
| Rules-free Git/content observation adapter | Root presence and absence, scoped tree observation, blob identity, commit reachability as an OBSERVATION, and real-path containment. It answers what the repository contains and decides nothing: not which identity form is required, not whether an unreachable object is fatal, not whether a stage rule applies. |
| Current-revision checker entry point — task `2.4` | Wiring the above into the offline checker, refusing an empty required member set, and reporting `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION` when a required identity is not durable — never downgrading a recorded commit identity to the content form. |
| Verification net — tasks `3.1`–`3.3` | The hostile corpus, property and mutation coverage for all of the above, including `EX-G29` in both reviewed-identity forms over the same archived package. |
| Later two-revision work — PR-2 | Base selection and the refusal of a self-selecting comparison window; the mutation, disappearance and regression rules over completion evidence. |
| External and manual | `MAN-G03` semantic association of an archive with a landing; historical authorization; anything requiring live external verification. |

Task `2.3` keeps the archived-OpenSpec identity contract; task `2.4` keeps the
checker entry point and the rules-free Git/content observation adapter, and is
otherwise unchanged. Neither task moves. Task `2.3`'s declared paths widen by
exactly the two files the shared-contract extraction touches —
`scripts/openspec-review-contract.mjs` and `scripts/openspec-review-gate.mjs` —
and no further; `scripts/**` as a whole is not opened. It owns the extraction
not because it owns review, but because reviewed-delivery completion is what
consumes the review record. Design rationale is D4.7. `2.3`'s scope changes only in that
`reviewedIdentity` is now a closed two-form union, so its proof obligation gains
the durability, review-witness, class-error and both-forms cases.

Two-revision work stays in PR-2. The delivery exposed a Git-history defect in a
different repository authority, which is not a reason to move history validation
earlier; PR-1 still proves only what one revision can prove.

If the amendment is merged and the owner separately refreshes PR-1 authority,
only the previously named PR-1 tasks (`1.1`, `1.2`, `2.1`, `2.2`, `2.3`, `2.4`,
`3.1`, `3.2`, `3.3`) and the PR-1 completion gate may become executable after
the exact implementation-base preflight; the amendment itself does not release
them. PR-2, PR-3, PR-4, and the separately reviewed PR #101 transition remain
`NOT_AUTHORIZED`, and PR #101 remains untouched.

- PR-2 remains **`NOT_AUTHORIZED`**.
- PR-3 remains **`NOT_AUTHORIZED`**.
- PR-4 and the separately reviewed PR #101 transition remain
  **`NOT_AUTHORIZED`**.
- PR #101 remains **untouched** — not modified, rebased, narrowed, closed, or
  merged.

- Authority narrower than the landing plan ⇒ every uncovered landing remains
  `NOT_AUTHORIZED`, named explicitly above.
- Assurance completeness is necessary but never sufficient.
- Neither issue #106's existence, nor ADR-0021's acceptance, nor any future
  satisfied prerequisite manufactures permission to start.

While status is **`NOT_AUTHORIZED`**, no implementation task may begin.

After this amendment merges, only a separate owner authorization refresh
against the exact new `main` commit may release the named PR-1 tasks. PR-2,
PR-3, PR-4, and the PR #101 transition must not begin without their separate
authorizations.

### Current PR-2 genesis amendment — planning only

| Field | Value |
| --- | --- |
| External owner authority | [issue #106 comment #5651203973](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5651203973), `OWNER AUTHORIZATION — GOVERNANCE-STATE PR-2 GENESIS CONTRACT AMENDMENT ONLY` |
| Created / updated | `2026-09-13T04:44:21Z` / `2026-09-13T04:44:21Z` |
| Exact UTF-8 body SHA-256 | `80f80e6b8d1419018658bd5d380ffefb3ea229aec548ae58c197fdd62250bff2` |
| Archive-prerequisite planning supplement | [issue #106 comment #5653176749](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5653176749), `OWNER AUTHORIZATION SUPPLEMENT — PR-2 HISTORICAL ARCHIVE PREPARATION PREREQUISITE` |
| Supplement created / updated | `2026-09-13T12:10:31Z` / `2026-09-13T12:10:31Z` |
| Supplement exact UTF-8 body SHA-256 | `82d6c51a1b878c882ffcdcc0d94b4084e52290a4a52276315fbc80d680a06b4e` |
| Exact planning base | `7c201e28c027ff73ae6f11cba6c5006bf4c21c84` — PR #111 merged; PR-1 is already landed |
| Authorized now | Planning correction of `specs/governance-state/spec.md`, `design.md`, `assurance.md`, and `tasks.md` under this change only |
| Prior PR-2 release | [comment #5649203747](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5649203747); this amendment does not resume it |
| Blocked implementation | PR #124, OPEN / DRAFT, frozen at `dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e` |
| Current implementation status | PR-2 genesis implementation **SUSPENDED**; no PR #124 edit is authorized while this amendment is developed/reviewed |
| Resume condition | PR #125 review/merge, separately authorized PR-2A implementation/review/merge, its durable merge commit recorded, then a **new** owner PR-2 refresh against exact resulting `main`; follow the sequence below |
| PR-2A status | **NOT_AUTHORIZED** for implementation; the supplement authorizes its planning only |
| Later work | PR-3, PR-4 and PR #101 remain **NOT_AUTHORIZED** |
| PR #101 | UNCHANGED at `559d78cc32cc40f8eaa7aba15a961554f3033b43` |

A mismatch in either exact authorization body requires renewed owner review. No
implementation, fixture, candidate, canonical registry, real attestation, ADR
body/status, runtime or CI file is changed by this amendment. The outer
`genesisCompletion` envelope and its D3.2a canonicalization are preserved.
The exact historical rules are D6.6a–D6.6c and their normative spec requirements.

**Required authorization and branch sequence — D6.5.**

1. **A.** PR #125 is independently reviewed and merged.
2. **B.** The owner separately authorizes **PR-2A — historical archive preparation**
   against exact then-current `refs/heads/main`, before its branch is created.
3. **C.** PR-2A is implemented within AP.1's six root surfaces, independently
   reviewed and merged as a separate PR.
4. **D.** Record the exact merge commit **M** placed on `refs/heads/main` in
   PR-2A metadata and verify the preparation output at M.
5. **E.** The owner issues a **new** PR-2 implementation authorization for
   PR #124 against exact resulting main, recording M as the merged prerequisite.
6. **F.** Only then reconcile PR #124 onto that exact authorized main and resume
   the existing PR-2 implementation scope. Tasks 6.1–6.8 require merged PR-2A.

If main advances between any exact-base authorization and branch creation or
reconciliation, **STOP for another owner refresh** against the new exact base.
The prior PR-2 authorization #5649203747 does not survive these main advances.
Neither the planning supplement nor an unmerged PR-2A branch/green CI resumes
PR #124. Its current frozen head remains unchanged throughout PR #125 and
PR-2A; reconciliation itself requires step E.

**Semantic ownership for the resumed PR-2, once separately authorized.** These
are task-local allocations, not permission borrowed from task 4.2, 6.4, or
6.8's former broad `scripts/governance/model/**` path. Every production edit
needed by this amendment has an explicit authoring owner:

| Task | Production ownership for the clarified genesis semantics | Verification owner |
| --- | --- | --- |
| 6.1 | `scripts/governance/genesis/**` supplies extraction/observations; `scripts/governance/model/validate.mjs` owns closed historical row/disposition validation; `scripts/governance/model/canonical.mjs` applies existing entity-set and set-valued classes to `historicalCompletions` and `waivedMinimumArtifacts` | 7.2, `ADV-G86`, `EX-G30` |
| 6.3 | `scripts/governance/genesis/**` supplies source/equivalence inputs; `scripts/governance/model/validate.mjs` and `scripts/governance/model/digests.mjs` own source binding and equivalence; `scripts/check-governance-state.mjs` and `scripts/check-governance-history.mjs` wire the selected manifest and revision observations only | 7.2, `ADV-G20`, `ADV-G31`, `ADV-G87` |
| 6.5 | `scripts/governance/model/validate.mjs` owns variant dispatch, policy evidence and member/row correspondence; `scripts/governance/model/archived-openspec.mjs` owns the bounded historical profile; `scripts/governance/model/digests.mjs` owns the historical preimage; `scripts/governance/model/history.mjs` applies existing terminal/genesis immutability and ordinary-route refusal; `scripts/governance/genesis/**` orchestrates candidate construction through those owners | 6.7 and 7.2, `EX-G23`, `EX-G30`, `EX-G31`, `ADV-G51`–`G53`, `ADV-G57`, `ADV-G63`, `ADV-G83`, `ADV-G86`–`G89`; 7.3, `MUT-G16` |
| 6.8 | `scripts/governance/genesis/**` supplies freshness extraction; the exact `canonical.mjs`, `validate.mjs`, and `digests.mjs` model files own freshness canonicalization, comparison/result validation and digest construction | 6.8, existing freshness corpus plus source-disposition and historical-evidence drift |

Genesis source/extraction helpers consume the shared model; they do not copy
schema, completion, archive, digest, or history rules. Tasks 6.2/6.6 own
candidate preparation/freeze only; 6.7/7.2/7.3 own fixture/test code only. If a
proof exposes a production defect, correction belongs to its named semantic
authoring task, never a verification task or an unrelated broad glob. The
renderer, query, Git adapters, and shared OpenSpec review-contract component
need no semantic change for this correction.

### PR #101

PR #101 remains **untouched** — not modified, rebased, narrowed, closed, or
merged — until the completed substrate has independently passed review and
merged.

---

## Landing Plan

| Landing | Ships | Canonical `state.json`? | Authority posture | Completion condition |
|---|---|---|---|---|
| **PR-1** | model, strict reader, collection canonicalization, current checker, its proof net | **no** | none | current-revision rules proven; canonical path absent |
| **PR-2A** | only D6.5's three historical package relocations and AP.1 proof | **no** | none | independently reviewed and merged; exact durable M recorded and output verified |
| **PR-2** | history checker, renderer, query, genesis machinery, canonical freshness extraction/comparison and digest proof, **candidate** seed at a fixture path, full proof net | **no** | none | merged PR-2A and fresh exact-base authority; every mechanism and freshness proof proven against the refreshed candidate; canonical path still absent |
| **PR-3** | **atomic activation** after freshness invocation and final base-equality gate | **first appearance** | authoritative | exact freshness equivalence proven, whole seam present, all gates on, external index transitioned, final base equality holds |
| **PR-4** | rebase and narrow PR #101 | — | consumer | only after PR-1–PR-3 merged and reviewed |

A landing is the unit that may be independently merged. **Do not merge a
partial atomic seam.** Verification required to trust a component lands with
that component.

### Decided before implementation, not during it

`design.md` D2.1–D2.3 close the vocabularies that would otherwise be
invented while coding: the v1 gate-predicate vocabulary is the single name
`exactly-one-current-accepted-resolver`; the v1 node kinds are
`implementation-landing`, `spike-landing`, `gate`;
program-node identifiers are namespaced (`runner/L9`, `runner/GATE-U4`) with
bare shorthand refused as a dangling reference; and question severity **is** in
v1 as authored, rule-free, non-identity-bearing data. Extending either vocabulary is a reviewed schema-version change, because
predicates and kinds are identity-bearing rule inputs.

---

# PR-1 — Model, strict reader, and current-revision checker

**No canonical `governance/state.json`.** Fixtures only.

## Completion Definition

Complete only when every PR-1 task is complete, every current-revision scenario
is proven through the real checker, every assigned invariant has its proof, the
complete PR-1 model/checker seam is present — **not** the activation seam, which
PR-1 must not contain — and review has completed on one frozen head.

## 1. Representation

- [ ] **1.1 Strict canonical reader, serializer, and collection semantics**
  <!-- agent-task: 1.1 paths=scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=none -->

  **Implements**
  - Requirement: *The registry is the sole authored authority in a closed canonical representation*; *Every collection is classified, ordered, and duplicate-free*
  - Invariant(s): `INV-G11`, `INV-G12`, `INV-G13`, `INV-G27`, `INV-G04`
  - Design decision(s): `D3.1`, `D3.2`

  **Change**
  Duplicate keys rejected **before object construction**; closed-schema unknown
  field rejection; deterministic canonical serializer; and **all five
  collection classes** the design declares, because PR-1 owns the
  canonical reader, serializer and collection model:

  | Class | Rule |
  |---|---|
  | entity collection | sorted by id; duplicate ids rejected |
  | set-valued relationship | sorted; duplicates rejected; order meaningless; identity `scope[]` is its canonical-path-set specialization |
  | sequence-valued | order preserved and identity-bearing |
  | completion-envelope entity set | keyed by `landingId`; ordered; duplicate `landingId` and one `digest` under two landings rejected; preimage over `{landingId, digest}` tuples |
  | policy-evidence identity set | sorted by member bytes; duplicates rejected |

  Identity `scope[]` collections are not a sixth class: they are set-valued
  relationships specialized to canonical repository-relative paths, sorted
  lexicographically with duplicates rejected and no order meaning.
  `archivedOpenSpec.members[]` is an entity set keyed by `path`, sorted by path,
  with duplicate paths rejected and each member's exact content digest bound.

  **Proof required**
  - `ADV-G01` duplicate key · `ADV-G02` unknown field · `ADV-G03` noncanonical ·
    `ADV-G23` truncated never reads as empty
  - `PROP-G09` reordering any canonical set — relationship, envelope members, or
    evidence identities — yields identical bytes and digests
  - `ADV-G38` duplicate collection member rejected
  - `ADV-G65` duplicate `landingId`, one `digest` under two landings, or a
    duplicated evidence identity
  - `ADV-G39` unclassified collection refused
  - `PROP-G02` canonical round-trip and order independence
  - `MUT-G01` strict reader → permissive `JSON.parse`
  - `MUT-G12` unknown-field rejection → ignore
  - `MUT-G13` set canonical sort removed → reordering changes the digest

- [ ] **1.2 Digest computation and preimage construction**
  <!-- agent-task: 1.2 paths=scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=1.1 -->

  **Implements**
  - Requirement: *Acceptance and genesis attestations are non-self-referential and digest-bound*
  - Invariant(s): `INV-G15`
  - Design decision(s): `D3.3`, `D3.4`

  **Proof required**
  - `ADV-G19` attestation inside its own preimage
  - `PROP-G03` a **preimage** field change changes the digest
  - `PROP-G08` an attestation-envelope change does **not** change the digest it
    attests, and is instead caught by evidence validation

## 2. Semantics

- [ ] **2.1 Decision lifecycle, header mirror, and evidence completeness**
  <!-- agent-task: 2.1 paths=scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=1.1 -->

  **Implements** — *The decision lifecycle is a closed vocabulary…*;
  `INV-G14`; `D5.1`, `D5.2`

  **Proof required** — current-revision manifestations only
  - `ADV-G04` accepted bytes no longer match the recorded digest
  - `ADV-G05` superseded document's historical header rewritten
  - `ADV-G25` rejection lacking its final-byte attestation
  - `EX-G07` legal supersession leaves old bytes and header intact
  - `MUT-G02` digest comparison → unconditional pass

- [ ] **2.2 Derived resolution and gate predicates**
  <!-- agent-task: 2.2 paths=scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=2.1 -->

  **Implements** — *Question resolution and gate satisfaction are derived…*;
  `INV-G02`, `INV-G17`, `INV-G04`

  **Proof required**
  - `ADV-G06` two current resolvers · `ADV-G07` proposed resolver resolves
    nothing · `ADV-G09` unevaluable predicate
  - `EX-G01` authored `resolved`/`satisfied` rejected as unknown fields
  - `MUT-G03` resolver uniqueness → first-match-wins · `MUT-G11` unevaluable →
    silently false

- [ ] **2.3 Landings, prerequisites, completion policies, and node replacement**
  <!-- agent-task: 2.3 paths=scripts/governance/model/**,scripts/openspec-review-contract.mjs,scripts/openspec-review-gate.mjs checks=node,pytest risk=trust-critical prerequisites=2.2 -->

  **Implements** — *Landings carry immutable rule inputs…*; *Completion is an
  identity-bound transition…*; the withdrawal and replacement protocols;
  `INV-G18`, the current-state portion of `INV-G45`, `INV-G46`; `D4`, `D5.3`,
  `D5a.1`, `D5a.2`

  **Closed policy-discriminated completion evidence.** This task owns the
  ordinary post-genesis completion envelope and its exact policy-specific
  evidence branches,
  with no broad evidence-field union:

  ```json
  {
    "from": "Planned",
    "to": "Complete",
    "digest": "<completionDigest>",
    "evidence": {
      "policy": "reviewed-delivery-v1",
      "deliveredIdentity": {
        "class": "local-git-commit",
        "value": "<local Git object id>",
        "scope": ["<repository-relative delivered path>"]
      },
      "archivedOpenSpec": {
        "schemaVersion": 1,
        "contract": "archived-openspec-change-v1",
        "changeId": "<canonical-change-id>",
        "activeRoot": "openspec/changes/<canonical-change-id>",
        "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
        "members": [
          {
            "path": "<relative-member-path>",
            "contentSha256": "<64 lowercase hex>"
          }
        ],
        "bundleSha256": "<64 lowercase hex>",
        "reviewedIdentity": {
          "class": "local-git-commit",
          "value": "<local Git object id>",
          "scope": [
            "openspec/changes/<canonical-change-id>/<relative-member-path>"
          ]
        },
        "archivedPackageIdentity": {
          "class": "local-git-commit",
          "value": "<local Git object id>",
          "scope": [
            "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>/<relative-member-path>"
          ]
        }
      }
    },
    "attestation": {
      "digest": "<completionDigest>",
      "actor": "<human actor>",
      "at": "<RFC 3339 time>",
      "outcome": "completed",
      "authority": {
        "type": "github-issue",
        "repository": "pulse-ops-ai/secure-home-agent-platform",
        "number": 106
      }
    }
  }
  ```

  The envelope has no optional fields: `from` is `Planned` or `InProgress`,
  `to` is `Complete`, and PR-2 proves that `from` equals the prior lifecycle.
  `digest` and `attestation.digest` equal the recomputed `completionDigest`.
  The preimage obtains the authority anchor and completion policy from the
  landing, so neither is duplicated in the envelope. `evidence.policy` is a
  required discriminator and checked mirror of the landing policy, not a
  second authority. The attestation's `authority` is distinct from the
  landing's authority anchor.

  For `reviewed-delivery-v1`, `evidence.deliveredIdentity` is a closed union of
  `local-git-commit` and `content-sha256`. The first requires an existing
  commit and nonempty canonical scope; the second requires exactly one
  canonical repository-relative path in `scope[]` and exact-byte hashing. An
  `external-git-commit` is opaque and cannot satisfy completion. The nested
  `archivedPackageIdentity` remains `local-git-commit` only;
  `reviewedIdentity` is a closed union of `local-git-commit` and
  `content-sha256`. The JSON blocks here are EXAMPLES of one valid variant, not
  the sole closed shape.

  The complete `reviewed-spike-evidence-v1` evidence branch is:

  ```json
  {
    "policy": "reviewed-spike-evidence-v1",
    "openSpecApplicability": "not-applicable",
    "mergedEvidencePullRequest": {
      "type": "github-pull-request",
      "repository": "pulse-ops-ai/secure-home-agent-platform",
      "number": 106
    },
    "mergedEvidenceIdentity": {
      "class": "local-git-commit",
      "value": "<local Git object id>",
      "scope": [
        "docs/spikes/<canonical-spike-id>/<relative-evidence-path>"
      ]
    },
    "evidenceRoot": "docs/spikes/<canonical-spike-id>",
    "evidenceManifestIdentity": {
      "class": "content-sha256",
      "value": "<64 lowercase hex>",
      "scope": ["docs/spikes/<canonical-spike-id>/MANIFEST.sha256"]
    },
    "findingsIdentity": {
      "class": "content-sha256",
      "value": "<64 lowercase hex>",
      "scope": [
        "docs/spikes/<canonical-spike-id>/<findings-file>"
      ]
    }
  }
  ```

  This spike branch has no optional fields. `openSpecApplicability` is
  mandatory and has exactly the one v1 value `not-applicable`; omission,
  aliases, `null`, booleans, or any other string fail closed. The branch
  contains no `archivedOpenSpec`, `deliveredIdentity`, `deliveredScope`, or
  nested attestation member. The landing's typed `authorityAnchor` is the
  required authority issue and is not copied into evidence. The PR reference
  is supporting external provenance, not offline proof; the local merged
  commit, complete evidence-root scope, manifest bytes, findings bytes, and
  envelope attestation are required. A retrospective archive cannot replace
  this explicit no-OpenSpec applicability fact. Because the completion preimage
  includes the complete evidence branch, `openSpecApplicability` participates
  in `completionDigest`. Unknown fields, aliases, and fields belonging to
  another policy fail closed.

  The nested `archivedOpenSpec` object is:

  ```json
  {
    "schemaVersion": 1,
    "contract": "archived-openspec-change-v1",
    "changeId": "<canonical-change-id>",
    "activeRoot": "openspec/changes/<canonical-change-id>",
    "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
    "members": [
      {
        "path": "<relative-member-path>",
        "contentSha256": "<64 lowercase hex>"
      }
    ],
    "bundleSha256": "<64 lowercase hex>",
    "reviewedIdentity": {
      "class": "local-git-commit",
      "value": "<local Git object id>",
      "scope": [
        "openspec/changes/<canonical-change-id>/<relative-member-path>"
      ]
    },
    "archivedPackageIdentity": {
      "class": "local-git-commit",
      "value": "<local Git object id>",
      "scope": [
        "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>/<relative-member-path>"
      ]
    }
  }
  ```

  `changeId` uses `[a-z0-9]+(?:-[a-z0-9]+)*`. `activeRoot` is exactly
  `openspec/changes/<changeId>`. `archiveRoot` is exactly
  `openspec/changes/archive/YYYY-MM-DD-<changeId>`, with a valid calendar date
  and exact suffix correspondence. The active root is the package location in
  the reviewed active-change commit; the archive root is the package location
  in the selected archived-package snapshot commit and current snapshot; the
  contract makes no claim that that commit introduced the archive. For ordinary
  post-genesis `reviewed-delivery-v1`, the package must contain `.openspec.yaml`,
  `proposal.md`, `design.md`, `assurance.md`, `tasks.md`, and at least one
  `specs/**/spec.md` file. Those required artifacts, together with every other
  tracked regular file under the package root, are the complete membership set;
  a correctly named package containing only arbitrary files or only a README is
  refused. Each required and additional member must be present in the reviewed
  active tree, the archived-package snapshot, the current archive, and
  `members[]`, with identical bytes and Git mode `100644`. Each member `path` is
  relative to `activeRoot`; the archive path is the same relative suffix under
  `archiveRoot`. Members are sorted lexicographically by canonical relative path
  and must be duplicate-free, complete, and exact-byte bound. Historical genesis
  may use only the explicit closed D6.6a disposition for an older package
  shape, implemented by tasks 6.1/6.3/6.5; it is not a generic post-genesis
  fallback and does not alter this task's ordinary completion semantics. Every
  member in each
  observed tree must have Git mode `100644`; symlink, gitlink, executable, and
  all other modes fail. Mode is a fixed validity constraint rather than an
  unbound digest field.

  Stage exclusivity is required in addition to membership equality, wherever a
  snapshot exists to observe. At a commit-backed `reviewedIdentity`,
  `activeRoot` must exist with the complete required package, `archiveRoot` must
  be absent, and its value must differ from `archivedPackageIdentity`. At
  `archivedPackageIdentity`, `archiveRoot` must exist with the complete package
  and `activeRoot` must be absent. The current snapshot must likewise contain
  only the complete `archiveRoot` package and no `activeRoot`. A content-backed
  `reviewedIdentity` names no snapshot, so no reviewed-stage rule applies to it;
  its obligation is the review-witness comparison. Every commit-classed nested
  identity must additionally be reachable from the current `HEAD` — object
  presence is not durability. These are snapshot-shape rules only; they make no
  chronology or first-introduction claim.
  Absolute paths, traversal, empty segments, symlinks, missing members, extra
  members, and non-regular files fail. An active completion, ADR, README,
  arbitrary file, archive subfile, path-unrelated archive root, or mismatched
  ID/root fails. The checker does not label a mechanically valid archive
  semantically unrelated to a landing; that judgment is `MAN-G03`.

  The bundle preimage is exactly:

  ```json
  {
    "schemaVersion": 1,
    "contract": "archived-openspec-change-v1",
    "changeId": "<canonical-change-id>",
    "activeRoot": "openspec/changes/<canonical-change-id>",
    "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
    "members": [
      {
        "path": "<relative-member-path>",
        "contentSha256": "<64 lowercase hex>"
      }
    ]
  }
  ```

  `bundleSha256` is the SHA-256 of the canonical serialization of exactly
  `{schemaVersion, contract, changeId, activeRoot, archiveRoot, members}`,
  excluding `bundleSha256`, `reviewedIdentity`, and
  `archivedPackageIdentity`. The
  implementation must provide an independent literal golden vector and
  mutation cases for `changeId`, `activeRoot`, `archiveRoot`, every member path,
  and every member digest. Ordinary post-genesis completion requires an
  `archivedPackageIdentity` that is a `local-git-commit` reachable from the
  current `HEAD`, whose archived-package snapshot tree matches the complete
  member set and bytes, and a `reviewedIdentity` in one of its two forms: a
  `local-git-commit` reachable from `HEAD` whose reviewed active tree matches
  that member set and bytes, or a `content-sha256` over the accepted review
  artifact carrying a complete accepting `preimplementation-review-v2` record
  whose `reviewed_artifacts[]` EQUALS the planning projection of the archived
  package with matching digests. Object presence alone is not durability. Opaque, missing, out-of-scope, or mismatched provenance fails
  closed. The archived-package identity does not claim first appearance in its
  commit. This provenance supports, but does not replace, the human completion
  attestation. The completion preimage binds the landing, lifecycle transition,
  landing-owned authority anchor and completion policy, and the complete
  policy-specific evidence object. A genesis disposition is not an ordinary
  fallback.

  **Proof required** — current-revision manifestations only
  - `ADV-G10` cycle · `ADV-G12` dangling reference · `ADV-G50` bare shorthand
    identifier refused as a dangling reference
  - `ADV-G26` arbitrary commit as completion evidence
  - `ADV-G27` arbitrary issue + merged PR as spike evidence, or omitted,
    aliased, null, boolean, or non-`not-applicable` `openSpecApplicability`
  - `ADV-G28` retrospective OpenSpec archive substituted
  - `ADV-G30` unknown / generic-legacy policy · `ADV-G33` absent local commit
  - `ADV-G78` closed parent/nested shape, minimum OpenSpec package structure,
    and policy-specific substitution refusal, including an arbitrary-only
    correctly named package
  - `ADV-G79` complete three-way membership, stage exclusivity, path, symlink,
    mode, and exact-byte refusal
  - `ADV-G80` bundle preimage and digest refusal
  - `ADV-G81` durable nested provenance: reachability-from-`HEAD` refusal for
    commit-classed identities, review-witness refusal for the content form, and
    distinct-stage refusal; no downgrade of a recorded commit identity
  - `ADV-G82` machine-decidable scope, authority-anchor, and stale-binding refusal;
    semantic association remains `MAN-G03`
  - `ADV-G84` real-path containment and traversal refusal
  - `ADV-G85` reviewed-observation/current-archive/manifest equality, root
    absence, distinct snapshot identities, mode refusal, and the class error of
    asserting a commit-stage rule against a content-backed reviewed identity
  - `EX-G29` valid complete archived child change with minimum OpenSpec package
    structure and `MAN-G03` human association, proved in BOTH reviewed-identity
    forms over the same archived package
  - `MAN-G03` semantic archive-to-landing association is human-attested, not inferred
  - `PROP-G11` independent bundle field sensitivity
  - `MUT-G15` weakened archive bundle/association guards, stage guards, or the
    spike no-OpenSpec applicability preimage are killed
  - `EX-G02` `Planned`/`InProgress` never satisfy a prerequisite
  - `MUT-G09` scope binding → bare hash accepted

  **Replacement is owned by the shared model, not by the history entry point.**
  This task implements replacement parsing and closed-schema validation,
  semantic-identity and `replacementDigest` construction, replacement-graph
  acyclicity and cardinality, current-identity derivation, and the complete
  transitive current-dependent closure. It validates that current nodes point
  only to current prerequisites, while preserving historical references on
  non-current records. The history checker may compare two model states, but it
  does not become a second replacement-rule authority.

  Required current-revision fixtures under
  `tests/fixtures/governance/replacement/current/` include:

  | Case | Outcome |
  |---|---|
  | `runner/L8` replaced with `runner/L8-v2` while current `runner/L9` and `runner/L10` depend on it transitively | pass only with `L9-v2` and `L10-v2` in the same batch, with all new prerequisites repointed |
  | only a direct dependent replaced, or any current dependent left naming an old identity | fail (`ADV-G66`) |
  | historical `runner/L9` retaining its original `runner/L8` reference | pass; historical references are not checked against the current graph |
  | replacement landing carrying `Complete`/`Withdrawn`, inherited evidence, or a missing/kind-inconsistent completion policy, or replacement gate carrying delivery state | fail (`ADV-G66`); replacements initialize `Planned` with the policy selected for their kind, or gate-without-delivery |
  | replacement digest omitting, swapping, or mislabelling any old/new semantic-identity input, including gate `sources` | fail (`ADV-G66`); `PROP-G10` covers preimage sensitivity |
  | two distinct replacement nodes directly naming the same target, or a replacement cycle or kind change | fail (`ADV-G66`); whether a target was current before the change is proved pairwise by PR-2 |
  | three-node replacement chain `A <- B <- C` | pass only with `C` current and `A`/`B` historical and queryable |

  These are target-state fixtures only. They prove that every landing carries
  its kind-selected policy at identity introduction, that lifecycle and terminal
  evidence have a valid shape, and that replacement identities do not inherit
  terminal state or evidence. They do **not** compare revisions, prove that a
  replacement target was current in the base, prove first appearance, or prove
  a `Planned -> Complete` transition. Those pairwise proofs belong exclusively
  to PR-2 task 4.2 and its `EX-G26`, `EX-G27`, `ADV-G15`, and `ADV-G16` cases.

  **Target-state withdrawal validity is implemented here, not deferred to first
  use.** ADR-0021 puts `Withdrawn` in the closed lifecycle and requires its typed
  protocol, so specified-but-unimplemented is not an option;
  specified-and-fixture-exercised is. This task validates only one target
  snapshot. It does not claim a predecessor lifecycle or later immutability;
  those succession proofs belong exclusively to PR-2 task 4.2.

  | Case | Outcome |
  |---|---|
  | target snapshot carrying `Withdrawn` with digest, evidence, attestation and no completion envelope | pass (`ADV-G67`); predecessor is not inferred |
  | without `withdrawalDigest` | fail (`ADV-G67`) |
  | without evidence | fail (`ADV-G67`) |
  | without attestation | fail (`ADV-G67`) |
  | malformed or mutually exclusive completion/withdrawal envelopes | fail (`ADV-G67`) |
  | `Withdrawn` counted as satisfying a prerequisite | fail (`ADV-G68`) |
  | any withdrawal-preimage field changed | `withdrawalDigest` changes (`PROP-G10`) |

  **The shared review-contract extraction, and its regression obligation.** The
  content-backed `reviewedIdentity` consumes `preimplementation-review-v2`, and
  the specification requires exactly ONE semantic owner for it. Those semantics
  live today in `scripts/openspec-review-gate.mjs`, so this task extracts the
  pure, versioned part into `scripts/openspec-review-contract.mjs`:

  | Owned by the shared component | Explicitly NOT owned by it |
  |---|---|
  | `preimplementation-review-v2` contract, schema and rubric constants | Git history traversal |
  | `validateReviewRecordShapeAndAcceptance(record)` — closed gate shape, acceptance verdict, finding counts, invariant and authority flags, placeholder and real-instant checks, `reviewed_artifacts` entry shape | review-epoch history; base freshness |
  | the canonical planning-artifact projection | repository mutation |
  | — | governance-state or completion semantics |

  `scripts/openspec-review-gate.mjs` remains the OpenSpec review gate and
  consumes the component for its record and planning semantics, keeping
  everything history-dependent. The governance model consumes the same component
  for the content-backed reviewed identity, which is what lets it run offline
  over an archived package with no history available.

  This is a REFACTOR of existing behaviour, not a change to it. Verification
  SHALL prove:

  | Obligation | Outcome |
  |---|---|
  | run the existing OpenSpec review-gate tests after the extraction | pass UNCHANGED; a behavioural difference in the review gate is a defect in the extraction, not an accepted consequence |
  | the governance content-backed witness validates through the same component | pass; it does not carry its own record validator |
  | change one acceptance rule inside the shared component | BOTH consumers move together; a single owner only one consumer reads is the same defect renamed |
  | search `scripts/governance/**` for duplicated review-contract constants or tables | none present — asserted by a test, not assumed |

  `tests/test_openspec_review_gate.py` need not change unless the extraction
  itself requires a test adaptation; running it is mandatory either way.

- [ ] **2.4 Current-revision checker entry point**
  <!-- agent-task: 2.4 paths=scripts/check-governance-state.mjs,scripts/governance/git-tree/** checks=node,pytest risk=trust-critical prerequisites=2.3 -->

  A thin entry point over the model, implementing **no** rule of its own. This
  task also owns the rules-free Git-tree observation adapter: given a local
  commit and repository-relative scope, it returns recursively enumerated tree
  paths, entry modes, blob bytes, and whether each requested stage root is
  present or absent. The adapter applies no archive, identity, lifecycle, or
  landing-association rule; task 2.3's shared model remains the sole semantic
  owner.

  **Proof required** — `EX-G12` offline run; `MUT-G05` a predicate
  re-implemented in the entry point is detected; every current-revision `ADV-`
  case above must fail through **this** entry point.

## 3. Verification net for PR-1

- [ ] **3.1 Current-revision hostile corpus**
  <!-- agent-task: 3.1 paths=tests/test_governance_state.py,tests/fixtures/governance/** checks=pytest risk=trust-critical prerequisites=2.4 -->
  **Proves** — `ADV-G01`–`G07`, `G09`, `G10`, `G12`, `G19`, `G23`, `G25`–`G28`,
  `G30`, `G33`, `G38`, `G39`, **`G50`**, **`G65`**, **`G67`**, **`G68`** (bare shorthand refused — proven here, in
  the landing that owns reference resolution); **`G66`** (replacement graph,
  closure, identity and lifecycle); **`G78`**–**`G82`**, **`G84`** (closed
  archived OpenSpec identity, minimum package structure, complete membership,
  local proof, stage exclusivity, machine bindings, and real-path containment);
  **`ADV-G85`** (three-way membership equality, root exclusivity, and mode
  refusal); **`EX-G29`** (valid complete archive); `MAN-G03` remains the human
  semantic-association control; PR-2 may repeat these as integration coverage

- [ ] **3.2 Property coverage**
  <!-- agent-task: 3.2 paths=tests/test_governance_state.py checks=pytest risk=high prerequisites=2.4 -->
  **Proves** — `PROP-G01`, `G02`, `G03`, `G06`, `G07`, `G08`, **`G09`**,
  **`G10`**, **`PROP-G11`** (including active/archive path sensitivity and
  provenance independence)

- [ ] **3.3 Mutation coverage**
  <!-- agent-task: 3.3 paths=tests/test_governance_state.py checks=pytest risk=trust-critical prerequisites=3.1 -->
  **Proves** — `MUT-G01`, `G02`, `G03`, `G05`, `G09`, `G11`, `G12`, `G13`,
  **`MUT-G15`**

## PR-1 Completion Gate

- [ ] Every PR-1 task complete; every current-revision scenario proven through
      the real checker.
- [ ] **No two-revision case is claimed here** — those belong to PR-2.
- [ ] No rule implemented outside the model.
- [ ] **`governance/state.json` does not exist.**
- [ ] Review completed on one frozen head.

---

# PR-2A — Historical archive preparation

**Separately mergeable prerequisite; implementation NOT_AUTHORIZED.** D6.5
and the current authorization sequence above govern. Existing PR-2 task
numbers and semantic owners do not move.

- [ ] **AP.1 Relocate the three historical packages and prove preservation**
  <!-- agent-task: AP.1 paths=openspec/changes/runner-control-orchestration/**,openspec/changes/archive/2026-09-13-runner-control-orchestration/**,openspec/changes/runner-image-lineage/**,openspec/changes/archive/2026-09-13-runner-image-lineage/**,openspec/changes/runner-platform-adapters/**,openspec/changes/archive/2026-09-13-runner-platform-adapters/** checks=git,openspec,scaffold,repository,manual risk=trust-critical prerequisites=pr-125-merged,pr-2a-owner-authorization -->

  **Implements** — *Historical archive preparation merges before candidate
  extraction*; `D6.5`. This is the sole owner of these exact pairs:

  | Exact source root | Exact archive root |
  | --- | --- |
  | `openspec/changes/runner-control-orchestration` | `openspec/changes/archive/2026-09-13-runner-control-orchestration` |
  | `openspec/changes/runner-image-lineage` | `openspec/changes/archive/2026-09-13-runner-image-lineage` |
  | `openspec/changes/runner-platform-adapters` | `openspec/changes/archive/2026-09-13-runner-platform-adapters` |

  The date is D6.5's fixed namespace, not delivery chronology or first archive
  appearance. No arbitrary `openspec/changes/**` or archive-directory authority
  is granted. No script, fixture, spec-sync, reference-repair or generated
  review file is part of this landing; no repository path outside the six
  surfaces may change.

  **Change** — pure relocation of active-only inputs to archive-only outputs.
  Enumerate complete membership including dotfiles. Strip only the respective
  root prefix; normalized member sets, every relative path, exact bytes and
  Git modes must match. No member edit/addition/removal, task-checkbox edit,
  generated `.openspec.yaml`, review witness or `reviews/**`, permission/mode
  change, or symlink/gitlink substitution is permitted. All three active roots
  must be absent and all exact destinations present. L2/L3/L6 evidence is
  unchanged. Preparation creates archive-stage evidence only.

  **Proof required** — `EX-G32`, `ADV-G91`–`ADV-G97`, `MUT-G17`, and the
  external merge preflight of `ADV-G98`. Use a temporary comparison harness
  and isolated hostile/mutation repositories; record exact harness source,
  commands and outputs in PR metadata, never in a package member or a new
  repository test/script. Compare the exact authorized base with reviewed
  output and reverify at the actual merge commit M. Run strict OpenSpec for
  each package before relocation and from isolated root-normalized output
  copies, `bash scripts/validate-scaffold.sh`, `bash scripts/scan-secrets.sh`,
  `node scripts/check-openspec-review-history.mjs`, applicable repository
  gates (`bash scripts/check.sh`), and `git diff --check`; record every skip
  and reason. A missing required proof cannot count as a pass.

  **Merge handoff** — independent review and successful merge are required.
  Record M, the exact commit placed on `refs/heads/main`, and verify the output
  there before fresh PR-2 authority is requested. An internal PR #124 commit
  may disappear on squash merge; its future squash SHA is unavailable during
  candidate authoring. Neither can replace M. `archivedPackageIdentity` stays
  commit-backed under D4.4; no identity class or schema field is added.

**`pr-2a-merged` means** AP.1's proof and independent review completed, the
separate PR actually merged, and its exact M recorded with verified output.
A branch head or CI success alone does not satisfy it. This prerequisite is
necessary but not sufficient: PR #124 also requires the new owner authority
in step E before any reconciliation or resumption.

---

# PR-2 — History, renderer, query, and the candidate seed

**Still no canonical `governance/state.json`.** The seed lives at
`tests/fixtures/governance/candidate/`.

## 4. History validation

- [x] **4.1 Git history adapter — bytes only**
  <!-- agent-task: 4.1 paths=scripts/governance/history/** checks=node,pytest risk=trust-critical prerequisites=2.4 -->
  Resolves a revision to bytes; encodes **no** rule.
  **Proof required** — `MUT-G06` a regression rule moved into the adapter is
  detected

- [x] **4.2 History checker with exclusive explicit base**
  <!-- agent-task: 4.2 paths=scripts/check-governance-history.mjs,scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=4.1 -->

  **Implements** — *History validation uses an exclusive explicit base…*;
  `INV-G23`, the history portion of `INV-G45`, `INV-G16`, `INV-G47`; `D2.2a`,
  `D5.5`, `D5a.1` (history only), `D8.2`

  The checker invokes the shared model for both revisions. The replacement
  history fixture under `tests/fixtures/governance/replacement/history/` uses
  a base and target state. The pairwise comparison helper and its history
  semantics are owned in `scripts/governance/model/**` within this task; the
  history entry point owns only revision selection, bytes, and reporting. It
  does not parse replacement semantics, derive current identities, or implement
  closure rules independently. The shared model still owns current-state
  replacement parsing, graph validation, currency, and closure invariants.

  **Proof required** — the two-revision corpus, which only this checker can
  prove
  - `ADV-G21` invalid / missing / non-commit base — **no fallback**
  - `ADV-G08` `Accepted -> Proposed` / `Accepted -> Rejected` regression
  - `ADV-G04h` accepted bytes **and** recorded digest replaced together
  - `ADV-G40` accepted acceptance-evidence mutated
  - `ADV-G11` `runner/GATE-U4` predicate mutated in place
  - `ADV-G13` `runner/L8` removed from `runner/L9`'s prerequisites
  - `ADV-G14` `runner/L9` repointed away from issue #57
  - `ADV-G15` node kind or completion policy mutated in place, including a
    policy assigned or changed during `Planned -> Complete`
  - `EX-G27` a legal two-revision `Planned -> Complete` transition preserves
    the selected policy and semantic identity while adding valid evidence
  - `EX-G26` a legal two-revision transitive replacement with at least two
    dependent levels: the target is current in the base, every post-genesis
    identity is a sanctioned replacement, and each new identity, relationship,
    digest, and attestation arrives atomically
  - `ADV-G16` a two-revision replacement-history violation: an old record,
    historical prerequisite reference, replacement relationship, replacement
    digest, or replacement attestation is edited, removed, repointed, or
    reassociated; the target was not current in the base; a gate or landing
    first appears after genesis without a valid paired replacement; a genuinely
    new conceptual node is introduced; or a new replacement identity,
    relationship and attestation do not arrive together. Target-state graph and
    closure semantics are delegated to the shared model and are covered by
    PR-1's `ADV-G66` and target-state fixture data.
  - `ADV-G18` authorization-evidence record introduced
  - `ADV-G29` terminal delivery or withdrawal evidence/envelope mutated or
    removed
  - `EX-G25` legal two-revision `Planned -> Withdrawn` and
    `InProgress -> Withdrawn` transitions with valid withdrawal evidence;
    `ADV-G75` illegal source lifecycle to `Withdrawn`
  - `ADV-G34` record deleted or renumbered · `ADV-G35` resolver disappeared
  - `ADV-G41` a post-activation base carrying no registry — refused, never a
    second genesis
  - `ADV-G58` an unbound registry-less base claiming the exception
  - `ADV-G59` a replacement activation after a revert — v1 defines no
    reactivation protocol
  - `MUT-G04` explicit-base exclusivity → silent fallback
  - `MUT-G08` rule-input immutability → in-place edit permitted

## 5. Renderer and query

- [x] **5.1 Deterministic renderer and marker registry**
  <!-- agent-task: 5.1 paths=scripts/render-governance-state.mjs checks=node,pytest risk=high prerequisites=2.4 -->
  **Implements** — *Projections are generated, registered, and byte-for-byte
  verified*; `INV-G21`, `INV-G22`; `D7.3`
  **Proof required** — `EX-G11` `--check` no-op, write mode separate;
  `ADV-G22` unregistered target/marker; `ADV-G36` hand-edited projection;
  `PROP-G04`; `MUT-G07` `--check` → non-byte-exact

- [x] **5.2 Read-only query with separated axes**
  <!-- agent-task: 5.2 paths=scripts/query-governance-state.mjs checks=node,pytest risk=trust-critical prerequisites=2.4 -->
  **Implements** — *The query reports separate axes and never authorizes*;
  `INV-G06`, `INV-G07`, `INV-G08`; `D5.4`
  **Proof required** — `PROP-G05` no output contains `AUTHORIZED`; `ADV-G17`
  readiness read as authorization; `ADV-G18`; `EX-G18` the derived chain for a
  **hypothetical** ADR-0020 acceptance, proven as a fixture and **not** by
  transitioning any registry; `MUT-G05` axis separation → collapsed status

- [x] **5.3 Scripts documentation for write vs `--check`**
  <!-- agent-task: 5.3 paths=scripts/README.md checks=none risk=low prerequisites=5.1 -->

## 6. Genesis machinery and the candidate seed

**Entry prerequisite for every task 6.1–6.8:** successful **merge** of PR-2A
(`pr-2a-merged`), verified durable M, and a new exact-base owner authorization
for PR #124. No pre-preparation candidate/source row is reusable. D6.5 originally
bound the common historical snapshot and archive stages to M. Accepted ADR-0023
and D12.5 now advance only the common source to exact post-bridge S under the
current owner authorization. L4/L5/L7 retain M and their exact archive scopes.
The authorized temporal schema correction is limited to D12/T below.

- [x] **6.1 Closed genesis source manifest**
  <!-- agent-task: 6.1 paths=scripts/governance/genesis/**,scripts/governance/model/validate.mjs,scripts/governance/model/canonical.mjs,tests/fixtures/governance/candidate/** checks=node,pytest risk=trust-critical prerequisites=4.2,pr-2a-merged -->

  **Implements** — *The version-one program is seeded whole, from a closed
  source manifest*; `INV-G28`; `D6.1`, `D6.2`

  **Change**
  Enforce D6.5's merged-prerequisite/source-refresh admission (`ADV-G98`).
  Obtain M from the verified merge handoff; all historical source rows use M,
  and L4/L5/L7 bind `archivedPackageIdentity` to M at their exact archive scopes.
  Rebuild stale rows instead of accepting a pre-preparation candidate.
  Per-primitive rows: identity, exact path or typed external reference, source
  revision or content digest, extraction rule,
  `locally-verified | externally-attested`, human disposition.

  Implement D6.6a's exact `historicalCompletions` entity set and closed rows
  `{landingId, sourceSnapshotIdentity, evidence, packageDisposition}`. The
  archive remains the existing `archivedOpenSpec` object inside the exact
  delivery evidence branch. Its disposition is the closed
  `historical-genesis-package-v1` / `observed-historical-v1` record, with exact
  landing/source/bundle mirrors, `waivedMinimumArtifacts`, `reviewWitness`, and
  nonempty human-reviewed rationale. Spike rows require a null disposition.
  The model owns validation and canonicalization; extraction helpers only
  supply observations. No archive is rewritten and no new policy is created.

  **The split is not "all rule inputs are externally attested".** Once this
  planning contract is merged, the values it states directly are
  content-addressable repository bytes, bound by **exact file blob identity at
  the PR #107 merge commit, with each amendment pinned to its own reviewed
  merge-commit blob identities** — this governance planning change itself
  need not be archived; that does not waive merged PR-2A for L4/L5/L7. An
  eventual archived copy of this change is a later equivalence check:

  | Classification | Covers |
  |---|---|
  | **locally-verified** | the gate-predicate and node-kind vocabularies; the canonical identifier form; canonicalization and collection rules; completion-policy semantics and the envelope protocol; the whole-program enumeration; the activation contract |
  | **externally-attested** | historical interpretation of pre-registry evidence; node-to-policy assignment; source-conflict dispositions; acceptance of externally hosted anchors |

  **Proof required** — `ADV-G42` primitive with no manifest row; `ADV-G43`
  externally-attested row reported as locally verified; the historical archive
  reviewed active/archive identities and landing disposition are present and
  bound for every seeded completion; `ADV-G86` malformed, mis-bound or overbroad
  disposition; `EX-G30` both policy branches and retained historical proof;
  `PROP-G09` on historical source rows and waiver tokens, with duplicate and
  noncanonical-input refusals in `ADV-G86`/`ADV-G87`

- [x] **6.2 Candidate seed of the whole v1 program**
  <!-- agent-task: 6.2 paths=tests/fixtures/governance/candidate/** checks=node,pytest risk=trust-critical prerequisites=6.1,pr-2a-merged -->

  **Implements** — *Genesis authors primitives only…*; `INV-G25`, `INV-G26`;
  `D6.3`, `D6.4`

  **Change**
  Extract afresh after merged PR-2A and the new authorization, from the exact
  authorized main containing M. Refuse/rebuild any pre-preparation candidate
  (`ADV-G98`); retain L2/L3 archive identities and L6 spike evidence unchanged.
  Author **primitives only**: ADR lifecycles including **ADR-0020 `Proposed`**,
  `ADR-0020.resolves = ["U4"]`, the `runner/GATE-U4` predicate, and every node of
  the representable program — `runner/L2`…`runner/L10`, `runner/GATE-U6`,
  `runner/GATE-U4` — each with its kind, prerequisite set and authority anchor,
  including `runner/L9.requires = ["runner/GATE-U4","runner/L8"]` and
  `runner/L9`'s anchor issue #57.

  Delivery lifecycle and completion policy apply where the kind carries a
  delivery object: gates have none, while every implementation or spike landing
  receives its kind-selected policy at identity introduction. Only landings
  seeded `Complete` carry the exact D6.6b non-null typed completion with its
  historical digest and complete evidence, matched to a computed envelope
  member; planned
  and in-progress landings carry the selected policy with no terminal evidence.

  **`runner/L1` is deliberately not a node.** The constitution defines L1 as
  post-ratification human acts in externally hosted systems, which neither v1
  completion policy covers. Keeping it as a lifecycle-less node would leave
  `runner/L2` and `runner/L6` — both `Complete` — behind a permanently
  unsatisfiable prerequisite: an impossible graph. L1 is preserved in the source
  manifest and generated historical context with the original ratified DAG, and
  **`runner/L2` and `runner/L6` are seeded as roots**.

  **Author no conclusion.** U4 open, GATE-U4 unsatisfied and L9 `NotReady` are
  **derived** and asserted by tests and the query.

  Delivery lifecycle comes from **repository evidence**. The known source
  disagreement — the external index says L5 is next and L7 waits on L5, and
  issues #53/#55 are open, while the repository records both landed — is
  recorded with its human disposition and named by the attestation, never
  silently reconciled.

  **Proof required**
  - `EX-G16` before/after derivation identical — seeding moves nothing
  - `EX-G17` non-contiguous accepted set preserved, never a continuous range
  - `EX-G19` U4/GATE-U4/L9 derived, with no stored conclusion present
  - `ADV-G32` seed authoring an accepted lifecycle, a resolution, or a
    satisfaction
  - `ADV-G44` partial program seed
  - `ADV-G50` bare shorthand identifier refused
  - `ADV-G56` a completed node behind an unsatisfiable prerequisite is refused
  - `EX-G22` the seeded graph contains no node whose prerequisite no registry
    state can satisfy
  - `ADV-G45` delivery lifecycle taken from issue state rather than repository
    evidence

- [x] **6.3 Genesis attestation and relationship equivalence**
  <!-- agent-task: 6.3 paths=scripts/governance/genesis/**,scripts/governance/model/validate.mjs,scripts/governance/model/digests.mjs,scripts/check-governance-state.mjs,scripts/check-governance-history.mjs checks=node,pytest risk=trust-critical prerequisites=6.2,pr-2a-merged -->
  **Change** — bind D6.6a rows/dispositions to their exact source snapshot and
  the general genesis proof through the shared model. Wire canonical
  `governance/genesis-source-manifest.json` or candidate/test sibling
  `source-manifest.json` into current evaluation, and the same bytes from each
  evaluated revision into history. The entry points only select/read inputs;
  no historical-mode permission flag or duplicate semantic validator is added.
  This task supplies the source context consumed by 6.5's variant validation.

  **Proof required** — `ADV-G20` byte-correct seed asserting an undeclared
  relationship, failing **without** a prior revision; `ADV-G31` omitted /
  unparseable / conflicting source; historical archive-to-landing dispositions
  and `archivedOpenSpec` identities are bound to their source rows; `ADV-G87`
  source-snapshot mismatch, row/evidence mismatch or missing revision input;
  `MUT-G10` equivalence digest → derived-count comparison only

- [x] **6.4 Closed consumer inventory**
  <!-- agent-task: 6.4 paths=tests/fixtures/governance/candidate/consumers.json,scripts/governance/model/** checks=node,pytest risk=trust-critical prerequisites=5.1,pr-2a-merged -->

  **Implements** — *The migration is proven against a closed consumer
  inventory*; `INV-G29`; `D7.1`, `D7.2`

  **Change**
  Three contracts, kept distinct — the inventory is **not** one row per tracked
  file:

  | Contract | Definition |
  |---|---|
  | scan universe | **every tracked file**, not only Markdown — `openspec/config.yaml` is a YAML consumer ADR-0021 names by mandate |
  | inventory rows | every **discovered governance surface**, plus exact classified exclusions |
  | failure | a detected governance claim in a file with no row |

  Each row carries current path, fact classes copied, one of the five closed
  dispositions — `generated-region | stable-pointer | historical-record |
  retained-semantic-prose | not-a-governance-consumer` — the generated-region
  identifier where applicable, the migration landing, and the reason for any
  retained prose. **No sixth disposition exists**; the 26 surfaces originally discovered in
  live, unarchived OpenSpec changes are classified individually into those five,
  never as a category of their own.

  Counts are **generated from the enumeration**, never written beside it.

  The historical exemption is a **rule, not a glob**: archived, or evidenced as
  merged and frozen. The 26 files observed in live, unarchived OpenSpec changes
  before PR-2A are classified on their own merits. Re-enumerate the inventory
  after merged PR-2A; that earlier observation supplies no reusable candidate
  paths or count after the three relocations.

  Lives at `tests/fixtures/governance/candidate/consumers.json` until
  activation.

  **Proof required** — `ADV-G46` surface absent from the inventory; `ADV-G47`
  `retained-semantic-prose` row with no reason; `ADV-G54` live unarchived change
  claiming the historical exemption; `EX-G20` historical records neither
  rewritten nor reported; `ADV-G60` a prose count disagreeing with the inventory; `EX-G21` counts
  regenerate to the enumeration

- [x] **6.5 Genesis completion envelope**
  <!-- agent-task: 6.5 paths=scripts/governance/genesis/**,scripts/governance/model/validate.mjs,scripts/governance/model/archived-openspec.mjs,scripts/governance/model/digests.mjs,scripts/governance/model/history.mjs,tests/fixtures/governance/candidate/** checks=node,pytest risk=trust-critical prerequisites=6.3,pr-2a-merged -->

  **Implements** — *Historical completions carry a genesis completion envelope*;
  `INV-G34`; `D6.6`

  **Change**
  Consume D6.5's verified durable M and refreshed rows: L4/L5/L7 use their
  exact prepared archives, with archive-stage and common source-snapshot
  bindings to M. This task performs no archive move and weakens no identity.
  One envelope at the schema-declared location `attestations.genesisCompletion`,
  binding the canonically ordered, duplicate-free set of
  `{landingId, genesisHistoricalCompletionDigest}` tuples (D3.2a) for the six
  landings seeded
  `Complete` — `runner/L2`, `runner/L3`, `runner/L4`, `runner/L5`, `runner/L6`,
  `runner/L7`.

  Implement exactly D6.6b's per-landing
  `{type: "genesis-historical-completion-v1", digest, evidence}` variant and
  historical preimage, including the complete source-bound disposition (null
  for spikes). No `from`, `to`, ordinary `completionDigest`, or per-landing
  attestation is present. The source row, variant and existing outer member
  must correspond exactly in both directions. The outer envelope is preserved,
  not redesigned, and its members remain the immutable genesis set after
  activation.

  The shared archive validator applies only D6.6a's enumerated existence
  waivers and retains all available path/member/byte/mode/stage/identity proof.
  Commit-backed evidence requires no separate v2 witness; content-backed evidence
  still requires its existing complete accepting witness. An ordinary envelope
  always uses the ordinary profile, regardless of retained genesis evidence.
  All historical validation must pass before existing readiness derivation.

  Integrate the representation with existing history rules: seeded terminal
  evidence, source rows and genesis envelopes survive unchanged; an ordinary
  transition or replacement cannot introduce the historical route, even with
  all digests recomputed. This is bounded genesis integration into the existing
  history semantic owner, not a redesign of the PR #124 history contract.
  Candidate construction computes records and members but records no human
  attestation. The owner's single real completion act remains in PR-3.

  **Proof required**
  - `ADV-G51` `Complete` landing with no envelope member
  - `ADV-G52` source-manifest row offered as an attestation
  - `ADV-G53` altering any member changes the envelope digest
  - `ADV-G57` a prior lifecycle bound into a genesis completion preimage
  - `ADV-G83` an ordinary post-genesis completion using a genesis disposition or
    treating it as a generic archive fallback
  - `EX-G23` the envelope's members are exactly the landings seeded `Complete`
  - `EX-G30` exact historical delivery/spike variants and retained evidence
  - `EX-G31` historical terminal preservation beside a later ordinary completion
  - `ADV-G86`–`ADV-G89` closed disposition, source binding, variant closure,
    retained evidence and terminal/genesis immutability
  - `MUT-G16` every narrowed guard is load-bearing through the real entry points

- [x] **6.6 Freeze the genesis artifacts for review**
  <!-- agent-task: 6.6 paths=tests/fixtures/governance/candidate/** checks=node,pytest risk=trust-critical prerequisites=6.4,6.5,pr-2a-merged -->

  **Implements** — *Genesis attestations are a human act on frozen artifacts*
  (step 1)

  Refuse a pre-preparation candidate (`ADV-G98`). Recompute all resulting
  historical/seed digests and the existing three-member `candidateFreezeIdentity`
  from the refreshed candidate/source/inventory bytes; no old freeze is reused.
  Freeze the candidate state, source manifest, consumer inventory, evidence
  identities, historical-completion preimages, and every resulting digest, and
  present them as a reviewable set. This task computes and presents; it
  **records no attestation**. The frozen candidate has the exact D6.6b records
  and `attestations: {genesis: {}}`, with no `genesisCompletion` human envelope.
  Full completion validation must refuse it until attestations are supplied;
  preimage/structural checks are reported separately from a full checker pass.

- [x] **6.7 Prove the attestation mechanism with test attestations**
  <!-- agent-task: 6.7 paths=tests/fixtures/governance/genesis/**,tests/test_governance_state.py checks=node,pytest risk=trust-critical prerequisites=6.6,pr-2a-merged -->

  **Implements** — *Genesis attestations are a human act on frozen artifacts*
  (step 1); `INV-G42` (the authorship limitation), `INV-G44` (member
  canonicalization)

  **Change**
  Exercise the whole attestation path — preimage construction, digest
  computation, envelope shape, member-set canonicalization, immutability — using
  **test** attestations on isolated copies of the frozen candidate under
  `tests/fixtures/governance/genesis/**` or temporary test repositories. Use
  explicit fixture actor identities, never an owner-authorship claim. The frozen
  candidate and its freeze digest do not change. No test envelope is promoted;
  PR-3 adds only the two real top-level attestations to unchanged primitives.
  Full validation refuses the unattested candidate and accepts the valid test
  copies, without an invented prior lifecycle or per-landing attestation.

  **This task does not perform the real ceremony and must not claim it has.**
  The real attestation binds an `activationIdentity` that does not exist until
  the activation pull request is opened in PR-3. Binding a not-yet-allocated
  identity here would either force the ceremony to restart when the real number
  arrived, or make the binding self-referential.

  **Proof required**
  - `ADV-G62` a post-attestation edit to a bound artifact invalidates it
  - `PROP-G09` reordered envelope members produce identical bytes
  - `ADV-G65` duplicate `landingId`, or one `digest` under two landings
  - `EX-G24` the checker validates shape, bindings and digests and **makes no
    claim about authorship**; `ADV-G90` raw unattested candidate fails full
    completion validation; test-versus-owner provenance remains `MAN-G01`

- [x] **6.8 Implement and prove candidate freshness extraction**
  <!-- agent-task: 6.8 paths=scripts/governance/genesis/**,scripts/governance/model/canonical.mjs,scripts/governance/model/validate.mjs,scripts/governance/model/digests.mjs,tests/test_governance_state.py,tests/fixtures/governance/freshness/** checks=node,pytest risk=trust-critical prerequisites=6.7,pr-2a-merged -->

  **Implements** — the reusable canonical extraction, comparison, equivalent
  result construction, and `activationFreshnessDigest` mechanism used by the
  activation gate. PR-2 owns this mechanism and its proof; PR-3 task 8.1a may
  only invoke the already-merged implementation against the real activation
  base.

  Include D6.5's durable M, exact prepared archives, refreshed historical source
  rows and re-extracted consumer inventory in the existing comparison. Prove
  `ADV-G98`: pre-preparation source/candidate evidence is stale even if its old
  digests are internally consistent. This adds no freeze member or preimage
  field and does not move PR-3's final-base equality gate into PR-2.

  `candidateFreezeIdentity` is a closed, content-bound identity. Its exact
  shape is:

  ```json
  {
    "schemaVersion": 1,
    "type": "governance-candidate-bundle",
    "members": [
      { "path": "tests/fixtures/governance/candidate/consumers.json", "contentSha256": "<64 lowercase hex>" },
      { "path": "tests/fixtures/governance/candidate/source-manifest.json", "contentSha256": "<64 lowercase hex>" },
      { "path": "tests/fixtures/governance/candidate/state.json", "contentSha256": "<64 lowercase hex>" }
    ],
    "bundleSha256": "<64 lowercase hex>"
  }
  ```

  `members` is exactly this three-item set, sorted by `path`. `bundleSha256`
  is the SHA-256 of the canonical serialization of the same object with
  `bundleSha256` omitted; a commit name, label, or non-content identifier is
  never a substitute. A candidate byte change therefore changes the identity.

  The mechanism extracts the candidate and an explicit activation base into
  canonically ordered primitive source tuples, relationship tuples, locally
  verifiable evidence identities, and the complete consumer inventory. It
  compares every tuple field and byte, constructs the equivalent result, and
  computes the digest over the exact canonical inputs. The result records
  `candidateFreezeIdentity`, `activationBaseCommit`, all comparison tuple
  identities, `activationFreshnessDigest`, and `outcome: "equivalent"` only
  after every comparison passes.

  **Proof required** — `ADV-G69`–`ADV-G74` lifecycle, relationship, new-ADR,
  inventory, evidence, source-artifact, and skipped/commit-only drift;
  `ADV-G76` non-content-bound, missing-member, or stale candidate identity;
  `EX-G28` equivalent result; `MUT-G14` commit-only or skipped extraction;
  `INV-G48`. The freshness fixtures include every negative case, including a
  byte-identical stale candidate and a freshness check reduced to commit
  identity. Include historical source rows, package dispositions and complete
  evidence in source/evidence comparison; test changed waiver, source, archive
  and historical digest with otherwise unchanged candidate bytes. Use isolated
  freshness fixtures, preserving 6.6's unattested candidate. No PR-3 task owns
  first proof of this mechanism; no completion/profile rule is borrowed from
  this task's path allocation.

## 7. Verification net for PR-2

- [x] **7.1 Two-revision hostile corpus**
  <!-- agent-task: 7.1 paths=tests/test_governance_state.py,tests/fixtures/governance/** checks=pytest risk=trust-critical prerequisites=4.2 -->
  **Proves** — `ADV-G04h`, `G08`, `G11`, `G13`–`G16`, `G18`, `G21`, `G29`,
  `G34`, `G35`, `G40`, `G41`, **`G47`**, **`G58`**, **`G59`**; `EX-G25`,
  `EX-G26`, and `EX-G27`; `ADV-G75` covers an illegal withdrawal
  source lifecycle. This includes a two-revision replacement fixture with at least two
  dependent levels and a valid multi-level current cascade in the target,
  proving base currentness, post-genesis first-appearance legality, atomic
  replacement evidence, and the `Planned -> Complete` policy-preservation
  transition. It also includes legal `Planned -> Withdrawn` and
  `InProgress -> Withdrawn` transitions, illegal source lifecycle cases, and
  terminal withdrawal envelope/evidence mutation or removal. Target graph
  semantics remain delegated to the shared model.

- [x] **7.2 Genesis, projection, and query corpus**
  <!-- agent-task: 7.2 paths=tests/test_governance_state.py,tests/fixtures/governance/genesis/** checks=pytest risk=trust-critical prerequisites=6.3,6.4,6.5,6.6,6.7,6.8,5.2 -->
  **Proves** — `ADV-G17`, `G20`, `G22`, `G31`, `G32`, `G36`, `G42`–`G47`,
  **`G51`–`G53`**, **`G54`**, **`G56`**, **`G57`**, **`G60`**; `G50` again as
  integration coverage, having been proven in PR-1;
  `EX-G16`, `G17`, `G18`, `G19`, `G20`, **`G21`**, **`G22`**, **`G23`**;
  `PROP-G04`, `G05`; **`ADV-G83`** (genesis archive disposition cannot become an
  ordinary post-genesis fallback), including a fully rehashed target against a
  registry-bearing base and an ordinary-envelope attempt in the current checker;
  **`ADV-G63`**, **`ADV-G86`–`ADV-G89`**, **`EX-G30`**, **`EX-G31`**. Exercise
  missing/extra rows and members, exact variant fields, both policy branches,
  digest/disposition/source sensitivity, unchanged terminal continuation and
  ordinary `EX-G29` regression through the real entry points. Extend `PROP-G09`
  to historical source rows and waiver tokens; reject duplicate members and
  noncanonical serialized inputs through `ADV-G86`/`ADV-G87`.

  Prove `ADV-G98` candidate/source admission for 6.1/6.2 and refusal to freeze
  stale rows in 6.6. Task 6.8 retains the freshness portion; AP.1 retains
  preparation and external merge preflight proof.

  Only the controls listed for task 7.2 are owned here. Freshness is owned by
  task 6.8, withdrawal history by task 7.1, and final-base equality by task 8.8;
  those assignments remain explicit in `assurance.md`. The 7.2 completion gate
  cannot pass while a proof assigned to this task is unexecuted.

- [x] **7.3 Mutation coverage for PR-2**
  <!-- agent-task: 7.3 paths=tests/test_governance_state.py checks=pytest risk=trust-critical prerequisites=7.1,7.2 -->
  **Proves** — `MUT-G04`, `G06`, `G07`, `G08`, `G10`; `MUT-G08` includes
  identity-bearing replacement relationships and evidence, not only ordinary
  rule-input edits. **`MUT-G16`** covers the historical profile, exact preimage,
  source/member binding, variant dispatch and post-genesis refusal. Tests mutate
  temporary subject copies; production fixes remain in 6.1/6.3/6.5.

## PR-2 Completion Gate

- [x] PR-2A independently reviewed and **merged**, exact M recorded and output
      verified; new PR-2 authority names the exact reconciliation base. Tasks
      6.1–6.8 consumed the refreshed source snapshot and prepared archive
      evidence, `ADV-G98` passed, and the three-member candidate freeze was
      recomputed. Branch heads, green CI and pre-preparation rows do not count.
- [x] Every mechanism — history, renderer, query, genesis — proven against
      isolated test-attested copies of the frozen candidate; the raw unattested
      candidate is correctly refused by full completion validation.
- [x] D6.6a–D6.6c implemented only by their exact task/path owners; `ADV-G83`,
      `ADV-G86`–`ADV-G90`, `EX-G30`, `EX-G31` and `MUT-G16` proven; all ordinary
      post-genesis archive/completion regression cases remain green.
- [x] The reusable freshness extraction/comparison/digest mechanism and its
      negative corpus are implemented and proven by task 6.8 before PR-3; task
      8.1a only invokes that merged mechanism.
- [x] **`governance/state.json` still does not exist**; the seed is at a fixture
      path and no consumer is generated from it.
- [x] The consumer inventory enumerates every discovered governance surface,
      each carrying one of the five closed dispositions.
- [x] The attestation mechanism is proven with **test** attestations, and this
      landing makes **no claim** that the real activation has been attested.
- [ ] Review completed on one frozen head.

---

# PR-3 — Atomic activation

**Indivisible.** This is the first and only revision in which the canonical
registry appears, and it appears already protected.

## 8. Activation

- [ ] **8.0 Open the activation pull request to allocate `activationIdentity`**
  <!-- agent-task: 8.0 paths=openspec/changes/governance-state-substrate/ACTIVATION-INTENT.md checks=manual risk=trust-critical prerequisites=7.3 -->

  The draft activation PR is opened **before** anything binds its identity,
  yielding a stable number.

  **How it is opened before it has a reviewable diff**, decided here rather than
  left to the implementer: the branch begins with a single **activation-intent
  commit** — a short, explicitly non-authoritative note under this change's own
  directory recording that the branch will carry the activation and holds no
  governance authority yet — exactly
  `openspec/changes/governance-state-substrate/ACTIVATION-INTENT.md`. It creates
  no `governance/` path and asserts no state.

  **Disposition:** the note is **deleted by the activation-seam commit (8.5a)**,
  so it does not survive into `main`. `activationIdentity` is the closed typed reference
  `{ type: "github-pull-request", repository, number }`, supplied to the checker
  by CI and compared byte-for-byte against the value the genesis evidence binds.

- [ ] **8.1 Human step: write the conditional handoff into the external index**
  <!-- agent-task: 8.1 paths=none checks=manual risk=trust-critical prerequisites=8.0 -->

  **Performed by the repository owner — no implementation agent can edit a
  GitHub issue.**

  **Implements** — *The external program index stops claiming authority at
  activation*; `INV-G37`; `D7.6`

  Written **before** activation, not at the merge boundary, because the
  repository and the external system share no transaction. An unconditional
  demotion would leave an interval with no authority anywhere, strand the index
  demoted if the merge were abandoned, and invert the race on revert.

  **Conditional text:**

  ```text
  Until activation PR #<number> is merged and governance/state.json exists on
  main, this issue remains the manual program-state authority.

  When both conditions are true, governance/state.json is authoritative and
  this issue becomes a human-facing mirror and authority-anchor index.

  If that activation is reverted and the canonical registry disappears, manual
  authority resumes and remains in force. Restoring the registry then requires
  a new governance decision, not a repeat of this activation.
  ```

  The last sentence matters: version one defines **no reactivation protocol**,
  and the genesis exception is bound to one activation identity. Promising that
  a replacement activation would restore the registry would describe a recovery
  path the history rule refuses.

  **Evidence bound by the activation change:** the index's stable identity, the
  exact conditional body bytes or their SHA-256, the activation change identity,
  and the expected canonical registry path.

  **Gate:** activation is **refused** unless that binding is present.

  **Carrier:** retain the observed issue/comment identity and exact UTF-8 body
  SHA-256 (no appended LF) for task 8.7's required
  `attestations.genesis.externalIndexHandoff` under D7.6. The sibling
  `activationIdentity` supplies the PR reference; do not duplicate it in the
  handoff or put the evidence in `externalReferences[]`. PR metadata records
  the human observation but does not replace the digest-bound carrier. The
  offline checker cannot establish actual publication, authorship or current
  external contents. Base/head references explicitly recorded "at allocation"
  are historical, not the later `activationBaseCommit`.

- [ ] **8.1a Activation-base freshness gate**
  <!-- agent-task: 8.1a paths=none checks=node,manual risk=trust-critical prerequisites=8.1,pr-2-merged -->

  **Purpose** — prove that the PR-2 candidate still describes the exact
  repository state on which PR-3 will activate. This is a verification gate,
  not an authoring task, and it produces no repository file.

  PR-3 SHALL be based on exact current `main`; the gate records that revision as
  `activationBaseCommit`. Against that commit it reruns every locally verifiable
  PR-2 genesis extraction and compares the following canonical inputs with the
  frozen candidate and its manifests, byte for byte and field by field:

  - primitive source tuples, including every ADR lifecycle and relationship;
  - relationship tuples;
  - every relevant locally verifiable delivery and evidence identity; and
  - the complete consumer inventory.

  D7.2c's frozen retained knowledge paths come from the candidate inventory,
  not current discovery. Their adjudicated bytes come from the candidate
  manifest's bound `sourceSnapshotIdentity` S, independently proven equal to
  the reviewed correction's bytes. S witnesses content only, not reviewer,
  time, policy or knowledge lifecycle. Compare S:path with the exact activation
  base and include `{path, contentSha256}` in `localEvidenceIdentities` and the
  freshness digest. Changed bytes refuse even with identical fact classes.
  Extraction, including `WORKTREE`, must use this same shared path authority
  and S witness. ADR-0016 catalog review remains an independent proof, not a
  replacement for the semantic adjudication or its activation freshness.

  The task's inputs are the frozen candidate state, source manifest, consumer
  inventory, candidate-freeze identity, extraction rules, and exact base
  commit. Its output is an `equivalent` freshness result containing
  `candidateFreezeIdentity`, `activationBaseCommit`, the canonical comparison
  tuple identities, and `activationFreshnessDigest`. The result and digest are
  the values bound into `attestations.genesis` by task 8.7.

  The canonical extraction, comparison, digest construction, and equivalent-
  result mechanism is implemented and proven by PR-2 task 6.8 and is already
  merged before this task runs. This task only invokes that mechanism against
  the real activation base; it does not implement or first prove the freshness
  rules.

  A commit-identity comparison alone is not an implementation of this gate.
  Missing or ambiguous extraction, any field or byte difference, a changed
  base, a skipped extraction, or a check reduced to commit identity refuses
  candidate promotion and prevents the activation seam. The same comparison
  is rerun immediately before 8.5a; if the base or any input changes, the
  candidate is refreshed and reviewed rather than patched in the seam.

  **Proof required** — an equivalent result over the real activation base with
  the content-bound `candidateFreezeIdentity` and freshness digest bound to the
  result and genesis attestation. Mechanism proofs `ADV-G69`–`ADV-G74`,
  `ADV-G76`, `EX-G28`, and `MUT-G14` belong exclusively to PR-2 task 6.8;
  this task records their successful invocation, plus the `D8.2a` and
  `INV-G48` activation gate.

> **Tasks 8.2, 8.2a, and 8.3 through 8.5 are one commit.** The contract forbids any revision
> holding a canonical `governance/state.json` beside a surviving hand-authored
> copy. Committing them separately would violate that in the intermediate
> revisions even if the PR squash-merged correctly, so they are staged together
> and committed once as the **activation-seam commit**. The branch's content
> history is exactly: (1) the activation-intent note, (2) the complete seam,
> (3) the owner attestations — then verification only.

- [ ] **8.2 Promote the candidate artifacts to their canonical paths**
  <!-- agent-task: 8.2 paths=governance/state.json,governance/genesis-source-manifest.json,governance/consumers.json,governance/README.md,tests/fixtures/governance/candidate/state.json,tests/fixtures/governance/candidate/source-manifest.json,tests/fixtures/governance/candidate/consumers.json checks=node,pytest risk=trust-critical prerequisites=8.1a -->

  The candidates proven through D6.6c isolated test-attestation copies move
  with their frozen per-landing records and no test envelopes to their durable
  paths, and this task
  authors the exact three candidate-source deletions — no other candidate path
  is in scope and no new registry content is invented:

  | From | To |
  |---|---|
  | `tests/fixtures/governance/candidate/state.json` | `governance/state.json` |
  | `tests/fixtures/governance/candidate/source-manifest.json` | `governance/genesis-source-manifest.json` |
  | `tests/fixtures/governance/candidate/consumers.json` | `governance/consumers.json` |
  | — | `governance/README.md` (created here, with the domain) |

  The three source files in the table are deleted after promotion. The
  candidate directory is not an open-ended deletion scope: any extra tracked
  candidate file, or any retained candidate copy usable as authored current
  state, fails the task and activation.

  **Proof required** — `ADV-G55` a candidate copy left usable as authored
  current state after activation

- [ ] **8.2a Author the activation-intent deletion**
  <!-- agent-task: 8.2a paths=openspec/changes/governance-state-substrate/ACTIVATION-INTENT.md checks=none risk=trust-critical prerequisites=8.2 -->

  This task authors only deletion of the exact activation-intent file in the
  working tree. It creates no replacement content and does not commit
  independently. Task 8.5a only stages this already-authorized deletion as part
  of the activation seam.

- [ ] **8.3 Generate projections and delete the copies they replace**
  <!-- agent-task: 8.3 paths=governance/STATE.md,docs/decisions/INDEX.md,docs/architecture/unresolved-decisions.md checks=node,pytest,scaffold risk=trust-critical prerequisites=8.2,8.2a -->
  **Atomic with 8.2 and 8.2a.** Each generated region and the deletion of the
  hand-authored values it replaces land together.
  Invoke the separately reviewed D7.3a preparation interface with the exact
  8.1a base, candidate bundle and freshness digest. It recomputes the complete
  frozen-candidate/freshness proof before exposing derivation; the structural
  helper alone is not permission to render. Use explicit preparation `--write`,
  then preparation `--check`, against the exact promoted unattested members.
  Ordinary rendering continues to refuse until both real envelopes exist.
  This invocation adds no task path and does not authorize renderer changes in
  the activation seam; the correction must already be reviewed and merged.
  **Proof required** — `EX-G14` generated index still satisfies
  `validate-scaffold.sh` bidirectional index rules

- [ ] **8.4 Replace every remaining enumerated consumer copy with a pointer**
  <!-- agent-task: 8.4 paths=.github/agents/architecture.agent.md,.github/agents/implementation.agent.md,.github/copilot-instructions.md,.github/pull_request_template.md,AGENTS.md,CLAUDE.md,CONTRIBUTING.md,README.md,agents/AGENTS.md,agents/adapters/README.md,apps/README.md,deploy/AGENTS.md,deploy/README.md,deploy/compose/README.md,deploy/images/README.md,deploy/images/runner-base/Dockerfile,deploy/images/runner-base/README.md,deploy/runtime/README.md,docs/AGENTS.md,docs/README.md,docs/architecture/INDEX.md,docs/architecture/api-contract-model.md,docs/architecture/degraded-mode.md,docs/architecture/distributed-effect-lifecycle.md,docs/architecture/effect-boundary-model.md,docs/architecture/knowledge-promotion-model.md,docs/architecture/knowledge-selection-model.md,docs/architecture/runner-model.md,docs/architecture/trust-boundaries.md,docs/operations/INDEX.md,docs/operations/pi-bootstrap.md,knowledge/AGENTS.md,knowledge/README.md,knowledge/household/README.md,knowledge/platform/README.md,knowledge/platform/degraded-operation/README.md,knowledge/platform/governance/README.md,knowledge/runbooks/README.md,openspec/AGENTS.md,openspec/README.md,openspec/changes/governance-state-substrate/assurance.md,openspec/changes/governance-state-substrate/design.md,openspec/changes/governance-state-substrate/proposal.md,openspec/changes/governance-state-substrate/specs/governance-state/spec.md,openspec/changes/governance-state-substrate/tasks.md,openspec/changes/knowledge-content-assurance/assurance.md,openspec/changes/knowledge-content-assurance/design.md,openspec/changes/knowledge-content-assurance/proposal.md,openspec/changes/knowledge-content-assurance/specs/knowledge-admission/spec.md,openspec/changes/knowledge-content-assurance/tasks.md,openspec/changes/knowledge-promotion-path/assurance.md,openspec/changes/knowledge-promotion-path/design.md,openspec/changes/knowledge-promotion-path/proposal.md,openspec/changes/knowledge-promotion-path/specs/knowledge-promotion/spec.md,openspec/changes/knowledge-promotion-path/tasks.md,openspec/changes/okf-format-decision/assurance.md,openspec/changes/okf-format-decision/design.md,openspec/changes/okf-format-decision/proposal.md,openspec/changes/okf-format-decision/specs/knowledge-format/spec.md,openspec/changes/okf-format-decision/tasks.md,openspec/changes/ts7-emit-proof-lifecycle/assurance.md,openspec/changes/ts7-emit-proof-lifecycle/proposal.md,openspec/config.yaml,packages/README.md,profiles/README.md,profiles/household/README.md,schemas/README.md,schemas/automation/README.md,services/AGENTS.md,services/README.md,services/control-plane/README.md,services/runner-control/README.md checks=node,pytest,scaffold risk=trust-critical prerequisites=8.3 -->
  Scoped by the frozen inventory, not by glob: the concrete `paths=` set above
  MUST equal exactly every `stable-pointer` row, with no duplicate, omission or
  non-pointer addition. The current checked count is **72**. The four protected
  PR-101 planning rows are `retained-semantic-prose` under D7.2b and MUST NOT be
  edited. The three exact-byte-reviewed knowledge sources in D7.2c are also
  retained semantic prose, not mutable current-state copies; neither they nor
  their catalog reviews may be edited by PR-3.
  `packages/runner-core/README.md` has no discovered governance claim or
  inventory row and is not an authoring target. `openspec/config.yaml` remains
  the named regression case. Permanent real-inventory/task-metadata tests prove
  this equality and the protected dispositions before activation.

- [ ] **8.5 Turn on every gate in this same change**
  <!-- agent-task: 8.5 paths=.github/workflows/checks.yml,scripts/validate-scaffold.sh,scripts/check-governance-state.mjs,scripts/check-governance-history.mjs checks=node,pytest,ci,scaffold risk=trust-critical prerequisites=8.4 -->
  Current-revision validation, **history validation**, prohibited-copy
  enforcement, and `governance/` structural coverage — all in the unconditional
  governance job, with an explicit base and the single D8.2 genesis exception.
  The renderer and query scripts are already owned by PR-2 and are not reopened
  here; the four exact paths above are the only scripts/workflow files this task
  may modify.
  **Proof required** — `ADV-G24` prohibited claim reintroduced; `ADV-G48` a
  revision in which the canonical registry coexists with a surviving copy;
  `ADV-G55` a candidate copy left usable after activation

- [ ] **8.5a Stage 8.2, 8.2a, and 8.3–8.5 as the single activation-seam commit**
  <!-- agent-task: 8.5a paths=none checks=node,pytest,scaffold risk=trust-critical prerequisites=8.5,8.1a,8.2a -->

  This task authors no content and stages no new content. It verifies and stages
  only the already-authored outputs of tasks 8.2, 8.2a, and 8.3–8.5 into one
  activation-seam commit. The candidate-source deletions are authored by 8.2;
  the activation-intent deletion is authored by 8.2a. This task only stages
  those deletions. **No intermediate revision may contain the registry
  alongside a copy it replaces.**

  Before staging, compute `ACTIVATION_SEAM_SCOPE` as the sorted unique union of
  the concrete paths in task scopes 8.2, 8.2a, 8.3, 8.4, and 8.5. Those scopes
  currently yield exactly **87 paths**, mechanically checked against the frozen
  inventory and concrete task metadata, never inferred from a subtree glob.
  The count is a regression expectation, not authority to add a path.
  These scopes enumerate the exact candidate-source and activation-intent
  deletions. After staging, require sorted
  `git diff --cached --name-only` to equal `ACTIVATION_SEAM_SCOPE` byte for
  byte. Any changed path outside it,
  including an accepted ADR, a domain authority, an unrelated
  service/schema/script, or a broad subtree expansion, fails activation. This
  task does not authorize any path outside that equality check and does not
  tick or author task content.

  Immediately before staging, rerun the complete 8.1a comparison, including
  D7.2c retained path/content identities from the same frozen inventory and S.
  Require the same exact base, freeze identity, all four comparison identities
  and freshness digest. A changed source with unchanged discovery classes still
  refuses; do not patch provenance or re-attest knowledge to force equivalence.

- [ ] **8.6 Freeze the complete activation seam**
  <!-- agent-task: 8.6 paths=none checks=node,pytest,scaffold risk=trust-critical prerequisites=8.5a -->

  This task authors no content. It verifies and freezes the exact seam produced
  by 8.5a: registry, manifests, generated regions and their deletions, pointers,
  named governance scripts/workflow wiring, and the candidate and
  activation-intent deletions already authored by 8.2 and 8.2a. Recompute the
  same `ACTIVATION_SEAM_SCOPE` from the concrete authoring scopes of 8.2, 8.2a,
  and 8.3–8.5 (the checked **87-path** union) and require the seam commit's
  exact sorted `git diff --name-only <seam-parent> <seam-commit>` to equal it;
  checking only the worktree is insufficient. Any path outside that union
  fails the freeze; this task has no authority to add, remove, or edit content.

- [ ] **8.6a Human step: record single-owner procedural approval (`MAN-G02`)**
  <!-- agent-task: 8.6a paths=none checks=manual risk=trust-critical prerequisites=8.6 -->

  Secure Home is currently a personal, single-owner, pre-production project.
  Under the amended `MAN-G02` procedural model, the owner may use their normal
  development workstation with existing GitHub CLI authentication, SSH keys,
  and GitHub Apps active — no dedicated agent-free computer, credential
  revocation ceremony, or cross-device credential audit is required.

  The implementation agent stops before real owner attestation (`8.7`) and
  before final merge (`8.8`). Before recording either real genesis attestation,
  the owner records a concise single-owner procedural approval note in
  activation PR metadata confirming:

  - independent technical review of the frozen activation seam is complete;
  - existing GitHub branch/ruleset protections, required checks, and
    provenance-branch protections remain active with zero bypass actors;
  - the owner personally authorizes and performs `MAN-G01` attestation,
    `MAN-G03` historical completion review, and final normal protected merge;
    and
  - the owner explicitly accepts the residual risk that implementation agents
    in the normal developer environment may retain technical access through
    existing developer credentials (this procedural approval is NOT represented
    as technically enforced credential separation).

  If explicit owner confirmation or active branch/ruleset protection is absent,
  the activation is refused. Stronger technical credential separation (and any
  future detached signing mechanism) remain security enhancements to reconsider
  before multi-user, commercial, or higher-risk deployment.

- [ ] **8.7 Human step: record the two real genesis attestations**
  <!-- agent-task: 8.7 paths=governance/state.json checks=node,pytest,ci risk=trust-critical prerequisites=8.6a -->
  After both owner envelopes are recorded, use only ordinary full validation and
  rendering; D7.3a preparation refuses attested input and is never ceremony proof.

  **Performed by the repository owner. An implementation agent may compute a
  digest; it may not attest to one.**

  **Implements** — *Genesis attestations are a human act on frozen artifacts*
  (steps 5–7); `INV-G42`; `MAN-G02` must already be evidenced

  This is the **last content change of the landing**. Attesting earlier would
  bind artifacts that later tasks then modify, so the "post-attestation head"
  would not be final — which is exactly why the ceremony sits here rather than
  before 8.2.

  | Field | Value |
  |---|---|
  | Actor | @mikegtech (repository owner) |
  | Attests | `attestations.genesis` — seed digest, relationship-equivalence digest, source-snapshot identity, **`activationBaseCommit` and equivalent `activationFreshness` result/digest**, **`activationIdentity` allocated by 8.0**, and **the complete D7.6 `externalIndexHandoff`** in the same genesis digest |
  | Attests | `attestations.genesisCompletion` — envelope digest over the ordered `{landingId, digest}` tuples for `runner/L2`, `runner/L3`, `runner/L4`, `runner/L5`, `runner/L6`, `runner/L7` |
  | Evidence reviewed | exactly the seam frozen by 8.6, plus the allocated identity |
  | Authority reference | issue #106 |
  | **Recorded in** | **`governance/state.json`** — the `attestations` object, which 8.2 has already created |
  | Invalidated by | any change to a bound artifact; the ceremony restarts at 8.6 |

  **Authorship and procedural approval are review gates, not machine checks**
  (`MAN-G01` and `MAN-G02`). The offline checker proves shape, bindings,
  digests and subsequent immutability, and makes no claim about who authored
  the envelope or who could merge; the `actor` string and single-owner
  procedural approval note are explicit human records reviewed by the owner
  (not represented as technical credential separation).

  The handoff is required only in this real populated envelope, never in the
  empty pre-attestation candidate. It is activation evidence, not a primitive;
  no candidate governance fact changes when the owner binds it. The owner
  verifies task 8.1's exact issue/comment/body observation and its conditional
  text before recording the D7.6 shape; the checker remains offline.

- [ ] **8.8 Verify on the post-attestation head**
  <!-- agent-task: 8.8 paths=none checks=node,pytest,scaffold,ci risk=trust-critical prerequisites=8.7 -->

  The checker, history checker, hostile suite, formatting, secret scan,
  `git diff --check` and hosted CI all run on the **exact head carrying the
  attestations**. The owner also re-checks `MAN-G02` at the merge gate. Before
  merge, final activation review reobserves the exact D7.6 external comment,
  compares its body digest and conditional semantics to the bound envelope,
  and checks its sibling activation PR identity. This is human external
  provenance review, not a network operation in the checker. Before
  merge, the final gate rereads `refs/heads/main` and the PR-3 current base SHA
  and requires:

  ```text
  current refs/heads/main == PR-3 current base SHA == attested activationBaseCommit
  ```

  This equality gate is separate from `MAN-G02` and post-attestation CI. If it
  fails, merge is refused: PR-3 is updated onto the new exact `main`, freshness
  is rerun through 8.1a, the seam is rebuilt or revalidated, the seam is frozen
  again, new owner attestations are recorded, and hosted checks are rerun. No
  prior attestation may be reused after the base changes. Nothing bound may
  change afterwards without restarting at 8.6.

  **Including this checklist.** Ticking a box edits `tasks.md`, which moves the
  head and would require CI to run again on a head the owner did not attest. So:
  **every repository task and status edit for PR-3 is made before 8.7**, and the
  evidence for 8.8 is recorded in **PR metadata only** — never by editing a file
  in the repository. Any repository edit after the attestation restarts the
  ceremony at 8.6.

## PR-3 Completion Gate

- [ ] The complete seam is present: registry, genesis attestation, **completion
      envelope**, source manifest, consumer inventory, generated regions **and
      their deletions**, pointers, all gates, bound conditional handoff.
- [ ] **The repository owner recorded both real attestations** (8.7) binding the
      `activationIdentity` allocated by 8.0, **after** the complete seam was
      built and frozen (8.6), and the full gate passed on that exact
      post-attestation head (8.8).
- [ ] Human review confirmed the owner performed the attestation act — the
      checker does not and cannot establish authorship.
- [ ] **`MAN-G02` single-owner procedural approval (including explicit
      residual-risk acceptance and active branch-protection confirmation) was
      recorded before attestation and re-confirmed at merge; the implementation
      agent stopped before real attestation and final merge.**
- [ ] **At the final merge gate, current `refs/heads/main`, the PR-3 current
      base SHA, and attested `activationBaseCommit` were equal.** A mismatch
      refused merge and required freshness, seam, freeze, attestation, and CI
      restart.
- [ ] **No second copy of authored current state remains usable** — the
      candidate directory is removed or explicitly frozen and refused.
- [ ] **No surviving hand-authored copy of any fact the registry owns.**
- [ ] History validation is on **in this change**, not a later one.
- [ ] Reverting this change removes registry, regions and pointers together.
- [ ] **ADR-0020 still `Proposed`; U4 still derived open; GATE-U4 still derived
      unsatisfied; L9 still `NotReady`.**
- [ ] Formatting, secret scan, and `git diff --check` green on generated state.
- [ ] Review completed on one frozen head.

---

# PR-4 — PR #101 as the first consumer

**Not authorized here, and not part of the substrate's completion.**

- [ ] **9.1 Handoff: separately plan the PR #101 transition**
  <!-- agent-task: 9.1 paths=none checks=manual risk=trust-critical prerequisites=pr-3-merged -->

  This is a **non-executable handoff**, not an implementation task and not an
  authorization to edit PR #101. After PR-3 merges, the owner must create a
  separately reviewed transition plan for rebasing and narrowing PR #101. That
  later plan, rather than this substrate change, must enumerate its exact
  authoring paths and proof obligations after inspecting the activated registry
  and generated projections.

  **Prerequisite is a merged PR-3, not a task inside it.** The previous metadata
  named `8.5`, which would have permitted work on PR #101 before the seam was
  frozen (8.6), before the owner attested (8.7), before the final head was
  validated (8.8), and before PR-3 was reviewed and merged at all.

  Only after PR-1 through PR-3 have independently passed review and merged.
  PR #101 then retains only genuine semantic architecture edits — the two
  physical realizations of B4, the system topology, and the runner "Runs on"
  semantics — while ADR-0020 `Proposed -> Accepted` becomes one registry
  transition whose U4, GATE-U4, count, table and L9-blocker consequences are
  regenerated. ADR-0020's obligation F5 will then be satisfied by mechanical
  reconciliation rather than by hand-editing its five named documents.

  **Until then, PR #101 is not modified, rebased, narrowed, closed, or merged.**

---

## T. Accepted temporal work — PR-2 implementation in progress

The joint acceptance satisfied only the architecture prerequisite. The current
exact-S owner implementation authorization above now releases these T tasks.
The historical task assignments below
identify semantic owners, not a release. No implementation authorization is
inferred from issue #106, this plan's merge, an Accepted ADR, or a green check.
The existing PR-2 4.x/5.x work must be preserved and revalidated, not silently
dropped when the temporal correction changes a shared rule.

D13/B fixes the acceptance path as the single atomic ADR-0024 + ADR-0023
bridge, selected and consumed by this target, with expiry and exact S handoff.
It executes no T task and grants no subsequent manual acceptance path.

- [x] **T.1 — Closed decision evidence and digest projection.** Owners: existing
  1.1/1.2/2.1 semantic seams, corrected within later-authorized PR-2. Paths:
  `scripts/governance/model/validate.mjs`, `canonical.mjs`, and `digests.mjs`.
  Replace only ADR acceptance/rejection `at` with `decisionDate`; preserve
  non-temporal evidence, other attestation timestamps, and the exact causal
  preimage. Review the explicit ADR-0023 partial refinement before changing
  landed PR-1 behavior. Proof: INV-G54/G56/G58, ADV-G99/G100/G111, PROP-G12.
- [x] **T.2 — Exact historical extraction and manifest validation.** Owners:
  6.1/6.3 and current entry-point 2.4. Existing genesis source helpers supply
  observations; the shared model owns D12's closed `decisionEvidence`, source
  agreement, selection, disposition and complete-audit rules. Encoded
  `gitAuthorAt`/`gitCommitterAt` and `committerUtcDateDiffers` must not be presented
  as proof of actual recording time or latency. Paths:
  `scripts/governance/genesis/`, `scripts/governance/model/validate.mjs`, and
  `scripts/check-governance-state.mjs`; no wider scripts authority. Proof:
  EX-G33–G35 and ADV-G101–G104/G107/G108/G109/G113; no candidate emission on refusal.
- [x] **T.3 — History and non-self-reference.** Owner: 4.x. Paths:
  `scripts/governance/model/history.mjs`, rules-free
  `scripts/governance/history/` observations, and
  `scripts/check-governance-history.mjs`. Refuse changed historical dates and
  evidence even with recomputed digests; retain terminal acceptance through
  supersession; observe encoded Git metadata after the commit exists
  without self-reference, genesis replay, or a new mutable authority. Proof:
  ADV-G105/G109/G112 and existing PR-2 two-revision obligations.
- [x] **T.4 — Date-precision projection/query.** Owners: 5.1/5.2. Paths:
  `scripts/governance/model/validate.mjs`,
  `scripts/render-governance-state.mjs`, `scripts/query-governance-state.mjs`.
  Use decision dates and `resolvedOn`, preserve query axes and fail-closed
  evaluation, and do not activate canonical generated projections. Proof:
  EX-G33/G34, ADV-G106 and the existing renderer/query corpus.
- [x] **T.5 — Full positive, hostile and mutation proof.** Owners: 6.7 and
  7.1/7.2/7.3. Paths: `tests/test_governance_state.py`,
  `tests/test_governance_acceptance_audit.py`, and isolated
  `tests/fixtures/governance/genesis/` proof helpers. Implement all temporal
  assurance cases through actual entry points and separately killed mutants;
  no production fix belongs to this proof-only task. Run the interrupted
  targeted suite from zero plus existing PR-2 proof. Raw unattested candidate
  refusal is required; test authorship is never owner attestation.
- [x] **T.6 — Authorized source refresh and candidate handoff.** Owners:
  6.2/6.4/6.6/6.8 after T.1–T.5 and a clean full audit at exact S. Reconcile
  D12.5 with the new owner's exact-base authorization; enumerate added ADRs,
  preserve archive-stage M, refresh affected source rows, consumer inventory,
  digests and freshness bindings, and only then prepare/freeze the three
  existing candidate members under `tests/fixtures/governance/candidate/`
  with its README. No canonical registry, real attestation or PR-3 seam.
  Proof: EX-G35, ADV-G108–G110, full existing freshness/candidate obligations.
- [ ] **T.7 — Independent PR-2 review gate.** Owner: PR-2 completion gate after
  T.1–T.6. Re-run strict OpenSpec validation and the complete repository gate;
  require hosted CI evidence on the exact future candidate head before review
  disposition. Document commands, failures/skips and exact identities. Keep
  #124 draft and stop for independent review; do not merge or start PR-3.

The acceptance candidate's independent review is **not** T.7 and cannot mark any T
task complete. These additions leave every existing task checkbox unchanged.

---

## Deferred, with named owners

The additional bridge process stages below are separate from these implementation
deferrals and from T.1–T.7; none is an implementation release.

| Deferred item | Owning landing / authority |
|---|---|
| Locally consumable authorization-evidence contract | a **new ADR**; refused as an unknown field until then |
| Additional completion policies | a **new ADR** |
| Additional gate-predicate names or node kinds | a reviewed **schema-version change**; both vocabularies are closed for v1 |
| Nested `governance/AGENTS.md` | a later decision; v1 has none |
| Fact families beyond ADR-0021 §3 | a later ADR |

## B. One-shot bridge process — completed bridge, PR-2 handoff in progress

These stages are subordinate to ADR-0024 and design D13. The source record
retains B.1's supplied prior review and Proposed landing, B.2's joint owner act,
and B.3's candidate process proof. B.4 completed with independently reviewed
PR #130 head `fc7d44ff48de015afd14faa7836fe11c58c457aa` and durable S. B.5's
authority prerequisite is satisfied by the current exact-S instruction; PR-2
implementation/review remains in progress. B.6 is NOT AUTHORIZED. No checkbox
authenticates a human. The receipt is
historical evidence, not a checker, genesis or implementation authorization.

- [x] **B.1 — Independent proposal/legality review and Proposed landing.**
  Review ADR-0024's §12 selection argument, exact bridge shape, both temporal
  envelopes and expiry. Verify ADR-0023's pure rename and byte identity with
  PR #128. Merge only after independent review, with both ADRs still Proposed.
- [x] **B.2 — Separate exact joint owner authority.** Record live main B and
  exact reviewed proposal/accepted candidates; require the fresh owner act
  explicitly accepting BOTH with the D13 digests and source-backed RFC 3339
  evidence. No prior single-ADR instruction or proposal approval is reused.
- [x] **B.3 — One acceptance-only PR.** Under that separate authority, assemble
  exactly the pair, closed immutable bridge receipt/source evidence, enumerated
  metadata-only ADR deltas and all required manual mirrors. No canonical state,
  executable governance mechanism, candidate changes or T execution. Run the
  D13/EX-G36/ADV-G114–G134 process proof and the ordinary applicable gates;
  report mechanical checks separately from independent human provenance review.
- [x] **B.4 — Independent final review, merge, S and expiry.** Review the exact
  complete candidate after evidence assembly; recheck live B and candidate
  freshness before the separately authorized merge. Preserve the original pair
  transition in durable history. Record resulting main as S externally and
  prove permanent expiry. A failure/stale identity supplies no retry authority.
- [ ] **B.5 — Separate PR-2 handoff only after expiry.** Obtain a NEW owner
  authorization against exact S, then reconcile/resume T.1–T.7 preserving
  delivered 4.x/5.x behavior. Audit every ADR and the bridge evidence, preserve
  archive-stage M, refresh source identities/digests only under that later
  authority, regenerate/freeze and independently review/merge PR-2.
- [ ] **B.6 — Separately authorized canonical activation.** Only after PR-2
  review/merge, PR-3 may perform its separately authorized real owner ceremony
  and atomic activation. ADR-0020 remains Proposed until the canonical mechanism
  exists and its own acceptance authority is supplied. PR #101 is never opened
  by bridge authority.

---

## Genesis state this plan must not disturb

No task in this change alters any of the following, and PR-1 through PR-3 must
each leave them unchanged until a separate, legal, human-attested transition
occurs:

- ADR-0001 through ADR-0019 and ADR-0021 `Accepted`; **ADR-0020 `Proposed`** —
  a **non-contiguous** accepted set, never compressed into a range
- **U4 derived open**; **GATE-U4 derived unsatisfied** — neither is authored
- `runner/L8` outstanding; `runner/L9` requires
  `["runner/GATE-U4","runner/L8"]`; `runner/L9` anchor issue #57; readiness
  derived `NotReady`
- No implementation authorization inferred from registry state, issue
  existence, accepted ADRs, or satisfied prerequisites
