/**
 * Whether a provider's terminal observations CONTRADICT one another.
 *
 * WHY THIS IS A CORE DECISION AND NOT ORCHESTRATION'S. It decides
 * whether a run's terminal state can be established at all, which is a
 * trust judgement about untrusted input. `runner-execution-boundary`
 * requires trust decisions to originate in the trusted core and
 * orchestration to decide nothing; ADR-0013 decision 3 makes provider
 * terminal observations observational INPUT and gives classification to
 * the platform lifecycle. The rule previously lived as a local helper
 * inside the orchestrator — correct in substance, wrong in ownership,
 * and exactly what a provider adapter landing would have inherited.
 *
 * WHAT IT DOES NOT DO. It never names a terminal state. An adapter has
 * no way to report that a run succeeded (decision 3), and a function
 * that returned `COMPLETED` here would hand that power back through the
 * classification. It answers one question — do these observations
 * contradict each other — and the lifecycle decides what the answer
 * means for the run.
 *
 * The input is structural rather than the adapter SPI's own type: the
 * SPI is frozen in the orchestration package by ADR-0013, and the
 * dependency direction is inward only, so the core cannot import it.
 * Any observation set with these fields is classifiable.
 */

/**
 * Closed platform semantic vocabulary for normalized `transcript_terminal`
 * observations (ADR-0013 decisions 3 and 5).
 *
 * Adapters normalize provider-specific terminal frame names (`result`,
 * `session.result`, `session.error`, …) into this vocabulary at the adapter
 * boundary so provider frame names never leak upward into platform
 * classification. `unknown` covers ambiguous or incomplete provider terminal
 * frames and fails closed against a clean exit code.
 */
export const TRANSCRIPT_TERMINALS = ['success', 'error', 'unknown'] as const
export type TranscriptTerminal = (typeof TRANSCRIPT_TERMINALS)[number]

export interface TerminalObservationInput {
  readonly exit_code?: number
  /** The provider's own words about its outcome. Opaque, untrusted. */
  readonly reported_outcome?: string
  /**
   * Normalized semantic outcome of the provider transcript's terminal frame
   * (`TRANSCRIPT_TERMINALS`: `'success' | 'error' | 'unknown'`).
   */
  readonly transcript_terminal?: string
  readonly signalled?: string
}

/** The closed vocabulary of ways terminal observations can disagree. */
export const TERMINAL_CONFLICTS = [
  'clean_exit_with_signal',
  'success_claim_with_failure_exit',
  'transcript_contradicts_exit',
] as const
export type TerminalConflict = (typeof TERMINAL_CONFLICTS)[number]

export type TerminalClassification =
  | { readonly established: true }
  | {
      readonly established: false
      readonly conflict: TerminalConflict
      readonly detail: string
    }

const ESTABLISHED: TerminalClassification = { established: true }

export const classifyTerminalObservations = (
  observations: TerminalObservationInput,
): TerminalClassification => {
  const { exit_code, reported_outcome, signalled, transcript_terminal } = observations

  // A clean exit alongside a kill signal. The provider reported success
  // and the substrate saw it die; neither observation outranks the
  // other, so nothing can be established from the pair.
  if (exit_code === 0 && signalled !== undefined) {
    return {
      established: false,
      conflict: 'clean_exit_with_signal',
      detail: `the provider reported exit ${String(exit_code)} but was signalled ${signalled}; the terminal state cannot be established`,
    }
  }

  // THE TRANSCRIPT IS THE THIRD OBSERVATION, and it was declared and
  // never read. ADR-0013 carries these apart "precisely so they can
  // DISAGREE" — both a clean exit beside a non-success transcript AND a
  // failing exit beside a success transcript (the L6 Copilot SIGTERM
  // finding: exit 124 alongside terminal `exitCode: 0`) are
  // contradictions. Checked before raw `reported_outcome` so two
  // adapters expressing the same contradiction classify identically
  // regardless of how each provider spells `reported_outcome`.
  if (transcript_terminal !== undefined && exit_code === 0 && transcript_terminal !== 'success') {
    return {
      established: false,
      conflict: 'transcript_contradicts_exit',
      detail: `the provider reported exit ${String(exit_code)} but its transcript terminated ${transcript_terminal}; the terminal state cannot be established`,
    }
  }

  if (transcript_terminal === 'success' && exit_code !== undefined && exit_code !== 0) {
    return {
      established: false,
      conflict: 'transcript_contradicts_exit',
      detail: `the provider exited ${String(exit_code)} but its transcript terminated ${transcript_terminal}; the terminal state cannot be established`,
    }
  }

  // A success claim alongside a failing exit code. The claim is
  // untrusted on its own — it becomes a conflict only when the observed
  // exit contradicts it.
  if (exit_code !== undefined && exit_code !== 0 && reported_outcome === 'success') {
    return {
      established: false,
      conflict: 'success_claim_with_failure_exit',
      detail: `the provider reported success but exited ${String(exit_code)}; the terminal state cannot be established`,
    }
  }

  // Everything else agrees, INCLUDING the cases that look like failure.
  // A non-zero exit with no success claim is a run that failed, which
  // its observations concur on; a signal alongside a non-zero exit is
  // the same. An absent exit code contradicts nothing — "we were not
  // told" is not a disagreement, and treating it as one would refuse
  // every provider that reports no code.
  return ESTABLISHED
}
