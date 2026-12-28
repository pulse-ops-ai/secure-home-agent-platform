# agents/implementations/typescript/

TypeScript household agent implementations.

> **Status: active (`home-status`).**
> [`home-status/`](home-status/) (`@secure-home/agent-home-status`, Issue #37)
> is the first offline deterministic read-only household agent implementation,
> consuming `@secure-home/agent-sdk` strictly at Layer 5 under the versioned
> `R0` profile [`../../../profiles/household/home-status/v1.0.0.json`](../../../profiles/household/home-status/v1.0.0.json).
> Live sandboxed execution remains gated on L9 / #57, U2 / #7, and U4 / #9.

## When TypeScript rather than Python

Choose TypeScript when an agent consumes the workspace's TypeScript-authored
governed SDK (`@secure-home/agent-sdk`), canonical Zod domain contracts
(`@secure-home/contracts`), and RFC 9457 error taxonomy
(`@secure-home/errors`) directly without introducing cross-language drift, or
when an agent is tied to the web/control-plane ecosystem. Record the reason in
the agent's README; "the author preferred it" is not a reason to split the
platform's tooling.

## What belongs here

One directory per agent, each a `pnpm` workspace member with its own
`package.json` and `README.md`, stating what it observes, what it proposes, its
routing class, and the capability classes its profile must grant.

## What does not belong here

- **Capability grants** — [`../../../profiles/`](../../../profiles/).
- **Credentials, Home Assistant clients, database connections.**
- **Adapters** — [`../../adapters/`](../../adapters/).
- **Shared libraries** — [`../../../packages/`](../../../packages/).
- **Applications** — [`../../../apps/`](../../../apps/).

## Boundary rules

Identical to the Python side: untrusted sandbox, re-entry as a client, governed
tool surface only, denial is a normal outcome, and an implementation grants no
authority.

## Governed by

[`../README.md`](../README.md) → [`../../AGENTS.md`](../../AGENTS.md)

## Validation

`pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`,
`pnpm test`, `pnpm build`. `bash scripts/check.sh` runs all of it.
