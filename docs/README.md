# docs/

All governed documentation for this repository.

## What belongs here

- **[`architecture/`](architecture/)** — how the system is shaped and why it is
  constrained the way it is. Entry point: [`architecture/INDEX.md`](architecture/INDEX.md).
- **[`decisions/`](decisions/)** — Architecture Decision Records. Entry point:
  [`decisions/INDEX.md`](decisions/INDEX.md).
- **[`operations/`](operations/)** — runbooks and operational procedures for the
  people who run the Pi. Entry point: [`operations/INDEX.md`](operations/INDEX.md).
- **[`agents/`](agents/)** — canonical Appetura `agent-control` engineering
  (coding) agent role definitions, shared working contract, and read-only
  verification cases. Subordinate to [`../AGENTS.md`](../AGENTS.md) and accepted
  ADRs; strictly distinct from household runtime agents under
  [`../agents/`](../agents/). Entry point: [`agents/README.md`](agents/README.md).
- **[`skills/`](skills/)** — canonical portable coding-agent skills projected
  into worktrees by `agent-control`. Strictly distinct from runtime portable
  knowledge under [`../knowledge/`](../knowledge/) and household agents. Entry
  point: [`skills/README.md`](skills/README.md).

## What does not belong here

- **Product narrative for a first-time reader** — that is the root
  [`README.md`](../README.md).
- **Universal and subtree repository contracts for coding agents** — those are
  [`AGENTS.md`](../AGENTS.md) and the nested `AGENTS.md` files (which sit above
  [`agents/`](agents/) in instruction precedence).
- **Household runtime agents, adapters, and execution profiles** — those live in
  [`../agents/`](../agents/) and [`../profiles/`](../profiles/).
- **Directory-scoped rules** — those live in that directory's `README.md`.
- **Implementation notes for a single service** — those belong in the service's
  own README.
- **Copies of upstream architecture documents.** This repository adopts the
  upstream contract by pinned reference and does not vendor it
  ([ADR-0001](decisions/ADR-0001-adopt-security-first-architecture.md)).
- **Secrets, real device identifiers, household member details, or network
  addresses.** Ever.

## Ownership and boundary rules

- `decisions/` records **why**; `architecture/` records **what follows**. When
  they disagree, the ADR wins and the architecture document is the defect.
- An accepted ADR is immutable. Reverse it with a superseding ADR.
- **ADR-0001 through ADR-0019 and ADR-0021 through ADR-0024 are `Accepted`** and
  immutable (foundational set 2026-08-05; ADR-0012 2026-08-06; ADR-0017 and
  ADR-0018 2026-08-17; ADR-0019 2026-08-21; ADR-0021 2026-08-28; ADR-0022
  2026-09-01; ADR-0023/ADR-0024 jointly 2026-09-19). ADR-0020 remains `Proposed` and non-operative. A new ADR
  starts `Proposed`; acceptance is a human decision, never an agent's.
- **ADR-0023/ADR-0024's atomic acceptance consumes the one-shot bridge.**
  It grants no implementation authority, leaves PR #124 paused and does not
  authorize PR-3 or create canonical governance state.
- **Accepting ADR-0022 authorized no implementation.** TypeScript remains 6.0.3
  and ESLint remains installed and current. Its parity foundation (PR-B) and
  TypeScript 7 cutover (PR-C) both remain `NOT_AUTHORIZED`, but on **different**
  prerequisites — the exact-base rule belongs to PR-B alone:
  - **PR-B** requires merged PR-A2, the exact post-PR-A2 `main` as its starting
    base, and a separate Scope-1 implementation authorization.
  - **PR-C** stays blocked until PR-B is merged and its parity evidence is
    accepted. It then requires a fresh Scope-2 review epoch and its own
    authorization, and begins from the exact then-current post-PR-B `main` —
    never from the post-PR-A2 commit (`INV-TS7-17`).
- Both `architecture/` and `decisions/` are index-validated: every file must be
  in its `INDEX.md`, and every index entry must point at a file that exists.
  [`scripts/validate-scaffold.sh`](../scripts/validate-scaffold.sh) enforces
  this.
- Nothing in [`architecture/unresolved-decisions.md`](architecture/unresolved-decisions.md)
  may be resolved by a documentation edit. Resolving one requires an ADR.

## Governed by

[`../AGENTS.md`](../AGENTS.md), then [`AGENTS.md`](AGENTS.md) in this directory.

## Validation

```sh
bash scripts/validate-scaffold.sh   # index integrity, required files, link targets
```

Future: Markdown link checking, Mermaid render validation, and a check that no
document describes an unimplemented component in the present tense without
marking it.
