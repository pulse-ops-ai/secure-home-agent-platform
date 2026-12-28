# services/control-plane/src/gridwise/

Isolated read-only Gridwise energy telemetry adapter and loopback synthetic
server confined strictly inside `@secure-home/control-plane`.

## Architectural boundaries

- Consumes strictly `GET <baseUrl>/status/current` using Node 24 built-in
  `fetch`, bounded `AbortController` timeouts, and a `64 KiB` streaming payload
  cap.
- Extracts **only** `timestamp` and `solar_w`, discarding household load
  (`home_w`), battery state (`battery_w`, `soc_pct`, `reserve_pct`, `mode`),
  grid flows (`grid_w`, `grid_export`), and all other fields before
  normalization or logging.
- Holds zero battery/preference write paths and zero ambient environment reads.
- Output is always validated against vendor-neutral `@secure-home/contracts`
  `SolarGenerationStateOutcome`.
