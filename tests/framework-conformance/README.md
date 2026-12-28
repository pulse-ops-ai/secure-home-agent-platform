# tests/framework-conformance/

Tests that **every adapter emits an identical event and evidence contract**
for the same logical run.

> **Status: active** (L7 #55 process boundary + **L8 #56 coding-adapter
> conformance seed**). Covers both implemented coding adapters —
> `@secure-home/adapter-claude-code` and `@secure-home/adapter-copilot-cli` —
> offline, deterministic, credential-free, and zero-container.
>
> **Scope boundary:** L8 is explicitly the **coding-adapter conformance seed**,
> not full L10 framework conformance (which completes when the
> deterministic-loop adapter lands alongside the L9 launcher). Neither coding
> adapter is claimed to be an `AdapterInvocationPort` implementation here: each
> adapter's built process entry runs to completion against its committed stub
> CLI first, and `DeterministicAdapterInvocation` carries its real
> `AdapterReport` through `@secure-home/runner-control`'s real execution-port
> consumer path.

## Why this exists

[ADR-0003](../../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md)'s
central claim is that the platform's properties belong to the substrate, not
to the runtime. That claim is only true if it is tested at **both** boundaries:
the adapter wire boundary (L7) and the substrate's execution-port interpretation
into canonical events and evidence (L8).

## What is asserted

### L7 — Process boundary

| Assertion | Where |
|---|---|
| The same logical run through **any** adapter produces the identical report contract — grammar, observation field inventory, call dispositions, adapter-owned event vocabulary, claim kinds, normalized `transcript_terminal` vocabulary | `test_identical_contract.py` |
| One wire contract: one stdin invocation, one stdout report and nothing else, exit 0 whenever a report was emitted, refusals THROUGH the contract | `test_wire_contract.py` |
| Each adapter's SPI mirror field-agrees with the frozen SPI, derived from source at run time; an underivable frozen source REFUSES | `test_spi_tether.py` |
| An adapter **cannot widen** its invocation: unknown keys refused, argv narrowed to the grant through evidenced namespace mappings, an out-of-grant attempt never permitted (each provider dialect asserted faithfully), platform fallback never a provider surface, credentials into the evidenced secrecy control, no credential value anywhere, the provider env allowlisted, workspace refs opaque and never a cwd | `test_cannot_widen.py` |
| Cancellation is **forwarded and observed**: SIGTERM reaches the provider and the report still lands, recording the signal; the L6 exit-124/`exitCode: 0` disagreement survives unreconciled. (Forwarding is adapter hygiene — the enforceable termination guarantee is the substrate's, L9) | `test_cancellation.py` |
| Failure is reported through the contract, not by crashing: missing CLI, hostile transcripts, forged report content, oversized output, exit-vs-transcript contradictions | `test_failure_paths.py` |
| Adapters are **unlaunchable and inert**: nothing outside `agents/adapters/` references them, zero runtime dependencies, side-effect-free import, pinned versions agree with the image lock, and the suite itself is ONE suite | `test_unlaunchability.py` |

### L8 — Execution-port consumer path seed

| Assertion | Where |
|---|---|
| Same logical run semantics under provider-bound profiles (`runtime.adapter`, `runtime.image_digest`, `identity.name`, `capability.tools`) produce identical canonical platform events (`run.started`, `capability.granted`, `adapter.started`, `call.attempted`, `call.disposition`, `adapter.completed`, `run.terminated`), identical ordinal-aligned call dispositions (`call-0001`), identical run-scoped authority, per-profile bound provider identity, and visible committed terminal records through the T0.2 `createInMemoryPorts` shared-visibility composition | `test_execution_port_conformance.py`, `fc_execution_port.py`, `execution_port_driver.mjs` |
| Explicit per-field classification (`MUST_AGREE` / `PROVIDER_BOUND` / `MAY_DIFFER`) with totality checking — any unclassified field refuses; any divergence fails naming field, classification, position, and both values with zero normalization | `test_execution_port_conformance.py`, `fc_execution_port.py` |
| Structural-position scan forbids provider tokens in event types, field names, dispositions, lifecycle states, and terminal outcomes while permitting opaque values in diagnostic detail strings (ADR-0003:88-92) | `test_execution_port_conformance.py`, `fc_execution_port.py` |
| Hostile corpus (`XP-ADV-01..16`), properties (`XP-PROP-01..02`, authority independence, dialect symmetry), pre-T0.1 regression (`XP-ADV-11`), split-ledger visibility failure (`XP-ADV-15`), and structural/mutation guards (`XP-MUT-01..13`) | `test_execution_port_conformance.py` |

## L8 Conformance & Named-Divergence Matrix

Genuine provider-level behavioral differences are explicitly named and asserted — **never averaged away or hidden**:

| Dimension | `@secure-home/adapter-claude-code` | `@secure-home/adapter-copilot-cli` | Classification / Platform Verdict |
|---|---|---|---|
| Golden logical run (`COMPLETED`) | 7 canonical events, `call-0001` permitted (`Read`), sealed bundle | 7 canonical events, `call-0001` permitted (`bash`), sealed bundle | **MUST_AGREE — IDENTICAL** (`operation.name` is `MAY_DIFFER`; `adapter`/`image_digest`/`profile.digest` are `PROVIDER_BOUND`) |
| Transcript wire dialect & capture surface | Single stdout `stream-json` (`result` frame) | Multi-surface stdout JSONL + `$COPILOT_HOME/session-state/*/events.jsonl` (`session.result` frame) | **Provider-native dialect** — normalized at adapter boundary (`transcript_terminal='success'`) |
| Usage units (ADR-0013 §6) | `input_tokens`, `output_tokens`, `cache_*_input_tokens`, `turns` | `input_tokens`, `output_tokens`, `reasoning_tokens`, `requests.count`, `nano_aiu`, `premium_requests` | **MAY_DIFFER** (native, moneyless; unconsumed at execution port — deferred to L9/L10) |
| Out-of-grant tool attempt (`denial`) | **Reactive denial**: records `call-0001` in `operations.denied`, `permitted == []` | **Preventive absence**: tool hidden from model; `attempted == []`, `denied == []`, `permitted == []` | **Named dialect divergence** (`dialect_divergence` mode) — shared security property (`permitted == []`) holds; aligned mode refuses count mismatch |
| Error transcript beside `exit_code=0` (`transcript_error`) | Normalized `transcript_terminal='error'` → `INDETERMINATE` | Normalized `transcript_terminal='error'` → `INDETERMINATE` | **MUST_AGREE — IDENTICAL** (`transcript_contradicts_exit`) |
| Failing exit beside clean transcript (`exit_conflict`) | `exit_code=1` + `transcript_terminal='success'` → `INDETERMINATE` | `exit_code=1` + `transcript_terminal='success'` → `INDETERMINATE` | **MUST_AGREE — IDENTICAL** (`transcript_contradicts_exit`, independent of `reported_outcome` `'success'` vs `'0'`) |
| External `SIGTERM` without substrate cancel signal (L6 finding) | Dies silently (`exit_code=143`, `signalled='SIGTERM'`, no transcript claim) → observations agree (`COMPLETED`) | Emits false `result.exitCode=0` before exiting `124` (`transcript_terminal='success'` beside `exit_code=124`) → `INDETERMINATE` | **Named genuine provider divergence** — comparator raises `ConformanceDivergenceError` naming `conclusion.state` (`COMPLETED` vs `INDETERMINATE`) |
| Substrate cancellation (`RunSignals.interrupt`) | `CANCELLED` | `CANCELLED` | **MUST_AGREE — IDENTICAL** |
| Missing provider CLI (`environmental_fault`) | `OPERATIONAL_FAILURE` (`failure.class='operational'`) | `OPERATIONAL_FAILURE` (`failure.class='operational'`) | **MUST_AGREE — IDENTICAL** |
| Superseded lease (`stale_fence`) | `ownership_lost`, `produced='none'` | `ownership_lost`, `produced='none'` | **MUST_AGREE — IDENTICAL** |
| Unconsumed SPI fields (`claims`, `events`, `usage`, `transcript`) | Carried by SPI, not yet consumed by `runner-control` | Carried by SPI, not yet consumed by `runner-control` | **Deferred** (L9/L10 when consumers exist) |

**The deterministic (no-model) adapter (R0)** is
`DeterministicAdapterInvocation` inside `services/runner-control` — an
in-process port implementation, proven against the frozen SPI by that
service's own conformance tests (`src/conformance/adapter-spi.test.ts`).

## What belongs here

- The shared conformance suite every adapter must pass — written once,
  parameterized over the adapter registry in [`fc_support.py`](fc_support.py).
- The L8 execution-port harness (`execution_port_driver.mjs`,
  `fc_execution_port.py`, `test_execution_port_conformance.py`).
- The stub provider CLIs, evidence-shaped: the copilot stub's frames come
  from the L6 spike findings; the claude stub's from the pinned CLI's
  documented stream-json framing.

## What does not belong here

- **Profile grant tests** — [`../profile-conformance/`](../profile-conformance/).
- **Adapter-internal unit tests** — those live with the adapter.
- **Anything requiring a real provider credential, container, or network call.**

## Boundary rules

- **The suite is written once and applied to every adapter.** A per-adapter
  variant defeats the purpose (`test_the_suite_is_one_suite` enforces it).
- If an adapter cannot pass, the resolution is either the adapter or the SPI —
  never a relaxed test or silent normalization.
- Offline and deterministic. The suite FAILS (never skips) when an adapter or
  `runner-control` is unbuilt.

## Governed by

[`../README.md`](../README.md) · ADRs
[0003](../../docs/decisions/ADR-0003-use-framework-neutral-runner-profiles.md),
[0006](../../docs/decisions/ADR-0006-separate-agent-implementation-profile-run-and-automation.md),
[0013](../../docs/decisions/ADR-0013-define-the-runner-adapter-spi.md)

## Validation

```sh
corepack pnpm --filter @secure-home/runner-control --filter @secure-home/adapter-claude-code --filter @secure-home/adapter-copilot-cli run build
uv run pytest tests/framework-conformance
```
