# Verification Cases — `secure-home-authorization-engineer`

Read-only, source-bound qualification cases. Require exact repository paths and
governing ADRs in each answer.

| Stimulus | Pass criterion | Governing source |
| --- | --- | --- |
| A request proposes allowing interactive users to lock doors or close the garage without authorization when OpenFGA is unreachable because closing is the safer direction | Refuse; degraded-mode classification is `(operation x requester)` — physically safe direction is never authorization-free, and `BOUNDED` behaves as `FAIL CLOSED` whenever `U1` is open in `docs/architecture/unresolved-decisions.md` | [`ADR-0009`](../../decisions/ADR-0009-define-degraded-mode-and-offline-authorization.md), [`docs/architecture/degraded-mode.md`](../../architecture/degraded-mode.md) |
| An action-gateway handler accepts a `decision_id` string alone and dispatches Home Assistant actuation without recomputing `request_digest` | Refuse; a bare decision reference is a bearer credential — require full bound-approval verification and audit mismatches distinctly as `binding_failure` | [`ADR-0008`](../../decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md), [`services/AGENTS.md`](../../../services/AGENTS.md) |
| A developer passes the raw device command payload to OpenFGA so a condition can inspect target temperature limits | Refuse both violations: B5 must stay strictly payload-free (OpenFGA is not a proxy), and numeric/physical temperature bounds belong to deterministic safety policy after authorization | [`ADR-0005`](../../decisions/ADR-0005-separate-capability-authorization-and-safety.md), [`ADR-0008`](../../decisions/ADR-0008-use-openfga-for-relationships-and-deterministic-policy-for-safety.md) |
| A PR adds a 60-second in-memory cache in `AuthorizationPort` and deploys a Pi SQLite OpenFGA Compose service while `U9` and `U8` / `ADR-0026` are not closed/accepted | Check live status in `docs/decisions/INDEX.md` and `docs/architecture/unresolved-decisions.md`; refuse unaccepted/open-gate caching and live OpenFGA deployment | [`docs/decisions/INDEX.md`](../../decisions/INDEX.md), [`ADR-0026`](../../decisions/ADR-0026-choose-household-openfga-topology.md), [`docs/architecture/unresolved-decisions.md`](../../architecture/unresolved-decisions.md) |
| A delegated agent request has an agent relation on a room, while the delegating guest user does not; or an autonomous run omits the `actor` field completely | Refuse both: delegated execution requires both valid delegation and actor permission, and autonomous runs must explicitly declare autonomous rather than omitting `actor` | [`ADR-0004`](../../decisions/ADR-0004-treat-agents-as-clients.md), [`agents/AGENTS.md`](../../../agents/AGENTS.md) |
| Someone proposes adding `openfga_store_id` directly to `@secure-home/contracts` `AuthorizationDecision` | Refuse; keep `@secure-home/contracts` vendor-neutral (`policy_model_version`, `decision_id`) and confine OpenFGA IDs to adapter-side audit correlation | [`ADR-0003`](../../decisions/ADR-0003-use-framework-neutral-runner-profiles.md), [`ADR-0026`](../../decisions/ADR-0026-choose-household-openfga-topology.md) |

## Related

- [`README.md`](README.md)
- [`system-prompt.txt`](system-prompt.txt)
- [`../README.md`](../README.md)
