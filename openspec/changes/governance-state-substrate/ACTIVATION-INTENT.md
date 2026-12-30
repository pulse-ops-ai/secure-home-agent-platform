# PR-3 activation intent — pre-attestation renewal for PR #131

This branch replays the governed pre-attestation activation preparation for
existing pull request **#131** against exact durable `main`
(`86b9f35caf93c37da4638e9a4ce99fda660d81a3`) under
[task 8.0](tasks.md#8-activation). This note is intentionally non-authoritative:
it carries no governance authority and grants no activation authority.

At this intent-only stage:

- Canonical `governance/state.json` does not exist; no candidate has been promoted.
- No genesis attestation has been performed.
- External index conditional handoff comment `5747024392` on issue #19 remains
  unactivated pending real owner attestations and owner merge; no activation has
  occurred.
- ADR-0020, ADR-0025, ADR-0026, ADR-0027, and ADR-0028 remain Proposed, U4
  remains open, and GATE-U4 remains unsatisfied.
- PR #101 remains untouched.

Tasks 8.6a (`MAN-G02`), 8.7 (real owner attestations), and 8.8 (owner merge)
are repository-owner human steps and have not started. This branch represents
pre-attestation readiness only, not completed activation.

This note will be deleted inside the later atomic activation-seam commit under
tasks 8.2a/8.5a; it must not survive into `main`.
