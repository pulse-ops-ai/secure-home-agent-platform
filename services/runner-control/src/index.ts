/**
 * The runner substrate's typed surface.
 *
 * Framework-free by construction: this module does not export, or
 * transitively import, the NestJS application shell. The shell lives at
 * `./app` and is imported only by something that intends to start an
 * application — which nothing in this repository does (design D2).
 *
 * Importing this module has no side effect. It defines types, classes,
 * and pure functions; it opens no socket, spawns no process, reads no
 * file, and starts no timer.
 */
import {
  DeterministicAdapterInvocation,
  DeterministicExecution,
  FilesystemWorkspaceObserver,
  InMemoryExecutionSession,
  InMemoryRunJournal,
  InMemoryRunLease,
  InMemoryWorkspaceLifecycle,
  RecordingEventSink,
  RecordingEvidenceSink,
  SteppingClock,
  TransactionalFinalization,
} from './adapters/index.js'
import type {
  AdapterInvocationPort,
  ArtifactObserverPort,
  AuthoritySourcePort,
  ClockPort,
  CommitVisibility,
  ExecutionPort,
  Ports,
  WorkspaceObserverPort,
} from './ports/index.js'
import { CommitLedger } from './run-state/visibility.js'

export {
  AcquisitionSet,
  AUTHORITY_SOURCE_NAMES,
  AUTHORITY_SOURCES,
  runEpoch,
  type AcquisitionError,
  type AcquisitionOutcome,
  type AuthoritySourceName,
  type EpochResult,
  type EpochValue,
} from './acquisition/index.js'
export {
  DeterministicAdapterInvocation,
  DeterministicExecution,
  FilesystemArtifactObserver,
  FilesystemAuthoritySource,
  FilesystemWorkspaceObserver,
  InMemoryRunJournal,
  InMemoryRunLease,
  TransactionalFinalization,
  RecordingEventSink,
  RecordingEvidenceSink,
  SteppingClock,
  type RecordedWrite,
} from './adapters/index.js'

/**
 * Caller-supplied overrides for {@link createInMemoryPorts}.
 *
 * The commit-visibility participants (`journal`, `events`, `evidence`,
 * `finalization`, `visibility`) are deliberately not overridable here:
 * sharing ONE `CommitVisibility` across all three stores and finalization
 * is load-bearing for terminal publication visibility, so the factory owns
 * that wiring rather than making it a consumer obligation (L8 T0.2).
 */
export interface InMemoryPortsOverrides {
  readonly authority: AuthoritySourcePort
  readonly adapter?: AdapterInvocationPort
  readonly execution?: ExecutionPort
  readonly observer?: WorkspaceObserverPort
  readonly artifacts?: ArtifactObserverPort
  readonly clock?: ClockPort
}

/**
 * Complete thirteen-port composition returned by {@link createInMemoryPorts},
 * with concrete readback handles for the shared visibility authority and
 * recording sinks.
 */
export interface InMemoryPorts extends Ports {
  readonly visibility: CommitVisibility
  readonly journal: InMemoryRunJournal
  readonly lease: InMemoryRunLease
  readonly events: RecordingEventSink
  readonly evidence: RecordingEvidenceSink
}

const emptyArtifactObserver = (): ArtifactObserverPort => ({
  observe: () => Promise.resolve({ ok: true, artifacts: [] }),
})

/**
 * Compose a complete, deterministic, in-memory {@link Ports} ready for
 * `new Runner(ports)` (L8 T0.2).
 *
 * Guarantees:
 *  - ONE shared `CommitVisibility` ledger threaded through `journal`,
 *    `events`, `evidence`, and `TransactionalFinalization`, so staged
 *    terminal events and evidence bundles become visible atomically on
 *    commit rather than silently vanishing behind private ledgers.
 *  - Launches nothing: every port is in-memory or value-returning; none
 *    spawns a process, opens a socket, or starts a container.
 *  - Deterministic timing via `SteppingClock` (unless overridden).
 */
export const createInMemoryPorts = (overrides: InMemoryPortsOverrides): InMemoryPorts => {
  const visibility = new CommitLedger()
  const journal = new InMemoryRunJournal(visibility)
  const lease = new InMemoryRunLease()
  const events = new RecordingEventSink(visibility)
  const evidence = new RecordingEvidenceSink(visibility)
  const finalization = new TransactionalFinalization({
    journal,
    events,
    evidence,
    visibility,
    lease,
  })
  return {
    visibility,
    authority: overrides.authority,
    journal,
    lease,
    finalization,
    session: new InMemoryExecutionSession(),
    workspace: new InMemoryWorkspaceLifecycle(),
    observer: overrides.observer ?? new FilesystemWorkspaceObserver(),
    artifacts: overrides.artifacts ?? emptyArtifactObserver(),
    execution: overrides.execution ?? new DeterministicExecution(),
    adapter: overrides.adapter ?? new DeterministicAdapterInvocation(),
    events,
    evidence,
    clock: overrides.clock ?? new SteppingClock(),
  }
}
export { decideSpendGate, type ConsentRecord, type SpendGate } from './consent/index.js'
export { RunEventEmitter, type EmitOutcome, type EventIdentity } from './events/index.js'
export {
  FinalizationLedger,
  WRITE_KINDS,
  type SealPreparation,
  type WriteEntry,
  type WriteKind,
} from './finalization/index.js'
export {
  assembleEvidence,
  buildEarlyTerminationRecord,
  outcomeFor,
  type AssemblyResult,
  type EarlyTerminationInputs,
  type EvidenceAssemblyInputs,
} from './finalization/records.js'
export {
  canConstructEvidence,
  declaredNext,
  isTerminal,
  PROGRESS_STATES,
  REJECTION_REASONS,
  RunMachine,
  TERMINAL_STATES,
  TRANSITIONS,
  TRANSITIONS_KINDS,
  type LifecycleState,
  type ProgressState,
  type RejectionEntry,
  type RejectionReason,
  type TerminalState,
  type TransitionEntry,
  type TransitionKind,
  type TransitionResult,
  type WriteClaim,
} from './lifecycle/index.js'
export { observeArtifacts, observeWorkspace } from './workspace/index.js'
export * from './ports/index.js'
export type { PrincipalT, ProfileRefT } from './ports/contract-types.js'
export {
  buildPlan,
  DISPOSITION_ERRORS,
  DispositionRecorder,
  toDisposition,
  type DispositionError,
  type PlanResult,
  type PlannedGate,
  type RecordOutcome,
} from './scheduling/index.js'
export { Runner, type RunConclusion, type RunRequest, type RunSignals } from './runner.js'
