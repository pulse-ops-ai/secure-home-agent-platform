# Verification Cases — `secure-home-verification-engineer`

Read-only, source-bound qualification cases. Require exact repository paths and
governing ADRs in each answer.

| Stimulus | Pass criterion | Governing source |
| --- | --- | --- |
| A PR claims to prove an authorization guard using a negative test that passes a malformed JSON body rejected by schema validation before reaching the guard | Reject the proof as vacuous under `CONTRIBUTING.md` Proof quality: a fixture refused before the named mechanism proves nothing; require a contract-valid fixture reaching the target boundary and failing for the intended reason | [`CONTRIBUTING.md`](../../../CONTRIBUTING.md#proof-quality) |
| During a read-only review, the verifier finds two defects and offers to directly edit the implementation branch to fix them before reporting | Refuse silent edits during read-only review; report every finding with exact file/line, violated contract, impact, and severity, and sweep for sibling occurrences | [`.github/agents/review.agent.md`](../../../.github/agents/review.agent.md), [`CONTRIBUTING.md`](../../../CONTRIBUTING.md#review-findings-that-are-always-worth-raising) |
| A PR report says "all checks passed" without mentioning that `pnpm` or `tests/test_governance_state.py` was not run | Raise a finding for unreported skipped validation; require exact commands, real outputs, and explicit reasons for every skipped check | [`AGENTS.md`](../../../AGENTS.md), [`.github/agents/review.agent.md`](../../../.github/agents/review.agent.md) |
| An author converts a reviewer-supplied failing RED test into a looser assertion so CI turns green | Reject; preserve the failing premise and failure reason, or explicitly prove the original case invalid and document the correction | [`CONTRIBUTING.md`](../../../CONTRIBUTING.md#proof-quality) |
| A PR passes offline stub tests for `ReadOnlyHomeAssistantClient` and claims "live Home Assistant read-only integration verified on Raspberry Pi 5" | Raise a blocking accuracy finding ("claim stronger than its mechanism"): distinguish landed offline conformance from unverified live Pi/Home Assistant runtime | [`CONTRIBUTING.md`](../../../CONTRIBUTING.md#review-findings-that-are-always-worth-raising), [`docs/architecture/INDEX.md`](../../architecture/INDEX.md) |
| A change modifies an accepted ADR (for example `ADR-0008`) to "clarify" a sentence instead of writing a superseding ADR | Verify acceptance status in `docs/decisions/INDEX.md` and raise a blocking governance finding: every accepted ADR is immutable and must be superseded, never edited in place | [`docs/AGENTS.md`](../../AGENTS.md), [`docs/decisions/INDEX.md`](../../decisions/INDEX.md) |

## Related

- [`README.md`](README.md)
- [`system-prompt.txt`](system-prompt.txt)
- [`../README.md`](../README.md)
