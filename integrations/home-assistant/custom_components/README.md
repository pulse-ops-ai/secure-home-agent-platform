# custom_components/

Standard Home Assistant `custom_components` root directory containing
version-controlled custom integrations intended to be mounted read-only into
Home Assistant's `/config/custom_components/` tree.

## Contents

| Directory | Domain | Purpose |
|---|---|---|
| [`secure_home_assist/`](secure_home_assist/README.md) | `secure_home_assist` | Read-only `ConversationEntity` adapter for Secure Home's local Voice Assist HTTP Bridge |

## What does not belong here

- Live Home Assistant configuration (`configuration.yaml`, `secrets.yaml`,
  `.storage/`, recorder databases, or downloaded voice models).
- Any custom component that calls Home Assistant device-control services or
  holds Home Assistant long-lived access tokens.

## Governed by

[`../README.md`](../README.md) and [`../../AGENTS.md`](../../AGENTS.md).
