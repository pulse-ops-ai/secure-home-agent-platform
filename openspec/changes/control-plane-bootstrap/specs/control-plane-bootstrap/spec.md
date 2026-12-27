# Control-Plane Bootstrap

## Purpose

Defines the observable runtime, configuration, logging, health/readiness, shutdown, and fail-closed boundary behavior of the initial Secure Home control-plane application shell (GitHub issue #26) and its shared structured logging package.

---

## ADDED Requirements

### Requirement: Structured Winston Logging and Request Context

The platform logging package (`@secure-home/logging`) SHALL provide a framework-free structured JSON logger built on Winston with `AsyncLocalStorage` request-context propagation and automatic redaction of sensitive metadata keys.

#### Scenario: Structured log entry includes bound request context

- **GIVEN** a logger created with service name `control-plane` and a request context store
- **WHEN** an `info` message is logged inside `contextStore.run({ requestId, correlationId, causationId })`
- **THEN** the emitted JSON log line contains a UTC ISO-8601 `timestamp`, `level: "info"`, `service: "control-plane"`, `message`, and the bound `requestId`, `correlationId`, and `causationId` fields

#### Scenario: Sensitive metadata keys are redacted recursively

- **GIVEN** a structured logger configured to write to an output stream
- **WHEN** a log call includes metadata keys such as `authorization`, `token`, `password`, `secret`, or nested `apiKey`
- **THEN** those field values are replaced with `"[REDACTED]"` in the emitted JSON output and the raw secret values never appear

### Requirement: Validated Control-Plane Startup Configuration

The control-plane service SHALL validate all runtime configuration against a strict Zod schema at startup and SHALL refuse to boot when configuration is invalid or contains unrecognized `CONTROL_PLANE_*` keys.

#### Scenario: Valid configuration parses with safe loopback defaults

- **GIVEN** an empty environment object
- **WHEN** `parseControlPlaneConfig({})` is executed
- **THEN** it returns a validated configuration with `host: "127.0.0.1"`, `port: 3000`, `environment: "development"`, `logLevel: "info"`, `shutdownTimeoutMs: 10000`, and `serviceName: "control-plane"`

#### Scenario: Invalid configuration or unknown namespace key fails at boot

- **GIVEN** an environment with an out-of-range port (`CONTROL_PLANE_PORT=70000`), invalid log level (`CONTROL_PLANE_LOG_LEVEL=verbose`), or unrecognized namespace key (`CONTROL_PLANE_HA_TOKEN=secret-value`)
- **WHEN** `parseControlPlaneConfig` is executed
- **THEN** it throws a `ConfigurationValidationError` naming the rejected field(s)
- **AND** the thrown error message does not echo the raw value of sensitive keys

### Requirement: Health and Readiness HTTP Endpoints

The control-plane NestJS/Fastify application SHALL expose liveness (`GET /health`) and readiness (`GET /ready`) HTTP endpoints backed by an explicit lifecycle state machine (`starting`, `ready`, `draining`, `stopped`) and SHALL return RFC 9457 Problem Details for HTTP errors.

#### Scenario: Liveness and readiness succeed when application is ready

- **GIVEN** the control-plane application has completed startup and is listening on Fastify
- **WHEN** a client requests `GET /health` and `GET /ready`
- **THEN** `GET /health` returns HTTP `200` with `status: "ok"`, `lifecycleState: "ready"`, and a UTC timestamp
- **AND** `GET /ready` returns HTTP `200` with `status: "ready"` and explicit non-live status for each placeholder boundary
- **AND** both responses carry `x-request-id` and `x-correlation-id` headers

#### Scenario: Readiness fails closed with 503 while draining

- **GIVEN** the control-plane application has entered the `draining` lifecycle state
- **WHEN** a client requests `GET /ready`
- **THEN** the server responds with HTTP `503` and `status: "not_ready"` naming the `lifecycle` check as `unavailable`

#### Scenario: Unknown route returns RFC 9457 Problem Details

- **GIVEN** the control-plane application is running
- **WHEN** a client requests an undefined route `GET /v1/nonexistent`
- **THEN** the server responds with HTTP `404` and content type `application/problem+json` containing `type`, `title`, `status`, `detail`, `instance`, and `correlationId`

### Requirement: Graceful Startup, Shutdown, and Signal Handling

The control-plane application SHALL start cleanly without side effects on import, handle `SIGINT` and `SIGTERM` idempotently, transition to `draining` before closing the HTTP listener, flush logs, and terminate cleanly with exit code `0`.

#### Scenario: Graceful shutdown on SIGTERM exits cleanly

- **GIVEN** a locally running control-plane process serving `200` on `GET /ready`
- **WHEN** the process receives `SIGTERM`
- **THEN** it transitions through `draining` to `stopped`, closes the Fastify HTTP listener, flushes the Winston logger, emits a structured shutdown log record, and exits with code `0`

#### Scenario: Repeated close calls are idempotent

- **GIVEN** a started control-plane handle returned by `startControlPlane`
- **WHEN** `close()` is invoked more than once concurrently or sequentially
- **THEN** shutdown executes exactly once without throwing or hanging

### Requirement: Fail-Closed Identity and Household-State Boundary Placeholders

The control-plane application SHALL isolate identity verification and household-state access in separate NestJS modules whose bootstrap placeholders fail closed honestly without trusting network headers or fabricating household state.

#### Scenario: Identity placeholder refuses unverified callers even with edge headers

- **GIVEN** the bootstrap `UnconfiguredIdentityBoundary`
- **WHEN** `verifyCallerIdentity` is invoked with `x-platform-edge-sub`, `x-forwarded-for`, or loopback source metadata
- **THEN** it returns `outcome: "unauthenticated"` with `reasonCode: "IDENTITY_BOUNDARY_NOT_CONFIGURED"` and `boundary: "B3"`
- **AND** it never returns a synthetic authenticated principal

#### Scenario: Household-state placeholder refuses without contacting Home Assistant

- **GIVEN** the bootstrap `UnconfiguredHouseholdStateBoundary`
- **WHEN** `readEntityState` is invoked for any household resource
- **THEN** it returns `outcome: "unavailable"` with `reasonCode: "HOUSEHOLD_STATE_BOUNDARY_NOT_CONFIGURED"`
- **AND** it never returns a fabricated device reading or initiates network or database calls

### Requirement: Separate Authorization and Audit Ports

The control-plane application SHALL provide distinct `AuthorizationPort` and `AuditPort` modules where authorization requests exclude request bodies and device commands, the bootstrap authorization port fails closed on every request, and every denial is audited with its deciding control and unavailable dependency.

#### Scenario: Bootstrap authorization port denies fail-closed and emits an audit record

- **GIVEN** the `FailClosedAuthorizationPort` wired to `InMemoryAuditPort`
- **WHEN** `authorize` is called for any principal, action, and resource
- **THEN** it returns `outcome: "deny"`, `decidingControl: "authorization"`, `reasonCode: "AUTHORIZATION_PDP_UNCONFIGURED"`, and `unavailableDependency: "authorization-pdp"`
- **AND** an audit record naming `decidingControl: "authorization"` and `unavailableDependency: "authorization-pdp"` is recorded in `AuditPort`

#### Scenario: Audit failure is never silently swallowed during a sensitive denial

- **GIVEN** an `AuditPort` implementation that rejects writes with an error
- **WHEN** `FailClosedAuthorizationPort.authorize` executes
- **THEN** the error propagates rather than silently dropping the audit obligation
