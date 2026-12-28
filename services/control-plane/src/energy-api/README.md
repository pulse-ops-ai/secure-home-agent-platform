# services/control-plane/src/energy-api/

Governed read-only HTTP endpoint `GET /v1/energy/solar/{meterId}/state`
(`energy.getSolarGeneration` / `household.energy.solar.read`).

Enforces the identical 5-step fail-closed control-plane pipeline as
`src/garage-api/`:
1. Caller authentication (`VerifiedIdentityBoundary`) + spoofing guard + authn audit.
2. Strict contract input validation (`GetSolarGeneration`) + raw-substrate-ID rejection.
3. Canonical topology lookup + OpenFGA authorization (`household.energy.solar.read`) strictly before any upstream telemetry read.
4. Read-only solar telemetry fetch & normalization via `src/gridwise/` (or fail-closed `UnconfiguredEnergyTelemetryBoundary`).
5. `household.state.read` audit emission, `audit.buffered` warning propagation, and response contract validation.
