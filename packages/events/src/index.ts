/**
 * Run event, evidence, and household audit event contracts (ADR-0003,
 * ADR-0004, ADR-0008, ADR-0009, ADR-0012 §14).
 *
 * Runner domain vocabulary (L2/#51, `runner-domain-contracts`) and household
 * audit vocabulary (#28, `household-domain-contracts`). Shared primitives are
 * imported from `@secure-home/contracts` — one definition, never duplicated.
 */
export {
  EarlyTerminationOutcome,
  RUN_RECORD_ID,
  RUN_RECORD_VERSION,
  RunId,
  RunOutcome,
  RunRecord,
  TERMINAL_SUCCESS,
  TerminalState,
} from './run-record.js'
export type {
  EarlyTerminationOutcomeT,
  RunIdT,
  RunOutcomeT,
  RunRecordT,
  TerminalStateT,
} from './run-record.js'
export {
  EARLY_TERMINATION_RECORD_ID,
  EARLY_TERMINATION_RECORD_VERSION,
  EarlyTerminationRecord,
} from './early-termination-record.js'
export type { EarlyTerminationRecordT } from './early-termination-record.js'
export {
  CallId,
  EVENT_TYPES,
  EventType,
  OperationRecord,
  RUN_EVENT_ID,
  RUN_EVENT_VERSION,
  RunEvent,
} from './run-events.js'
export type { EventTypeT, RunEventT } from './run-events.js'
export {
  ArtifactEntry,
  ChangeSets,
  EVIDENCE_BUNDLE_ID,
  EVIDENCE_BUNDLE_VERSION,
  EvidenceBundle,
  EvidenceIdentities,
  EvidenceOperation,
  EvidenceTiming,
  FileChange,
  Principal,
} from './evidence.js'
export type { EvidenceBundleT } from './evidence.js'
export {
  AUDIT_BOUNDARIES,
  AgentRunProvenance,
  AuditBoundary,
  BINDING_MISMATCH_KINDS,
  BindingMismatchKind,
  HOUSEHOLD_AUDIT_EVENT_ID,
  HOUSEHOLD_AUDIT_EVENT_VERSION,
  HOUSEHOLD_AUDIT_OUTCOMES,
  HOUSEHOLD_EVENT_TYPES,
  HouseholdAuditEvent,
  HouseholdAuditOutcome,
  HouseholdAuthnFailedEvent,
  HouseholdAuthnSucceededEvent,
  HouseholdAuthzDecidedEvent,
  HouseholdAuthzDeniedEvent,
  HouseholdAuthzIndeterminateEvent,
  HouseholdAuthzPermittedEvent,
  HouseholdBindingFailureEvent,
  HouseholdDegradedRefusedEvent,
  HouseholdEventType,
  HouseholdStateReadEvent,
} from './household-audit-events.js'
export type {
  AgentRunProvenanceT,
  AuditBoundaryT,
  BindingMismatchKindT,
  HouseholdAuditEventT,
  HouseholdAuditOutcomeT,
  HouseholdEventTypeT,
} from './household-audit-events.js'
