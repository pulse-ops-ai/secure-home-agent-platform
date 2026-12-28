/**
 * The pure artifact catalog: contract identities and their authored
 * schemas. NO build tooling here — this module is safe on the runtime
 * import graph (the renderer, which needs Prettier, lives in
 * `generation.ts` and is deliberately NOT exported from the package
 * index; contracts' only runtime dependency stays Zod, per D8).
 */
import type { z } from 'zod'
import {
  EXECUTION_PROFILE_ID,
  EXECUTION_PROFILE_VERSION,
  ExecutionProfile,
} from '../execution-profile/index.js'
import {
  AUTHORIZATION_DECISION_ID,
  AUTHORIZATION_DECISION_REQUEST_ID,
  AUTHORIZATION_DECISION_REQUEST_VERSION,
  AUTHORIZATION_DECISION_VERSION,
  AuthorizationDecision,
  AuthorizationDecisionRequest,
  HOUSEHOLD_PRINCIPAL_ID,
  HOUSEHOLD_PRINCIPAL_VERSION,
  HOUSEHOLD_RESOURCE_ID,
  HOUSEHOLD_RESOURCE_VERSION,
  HOUSEHOLD_STATE_ID,
  HOUSEHOLD_STATE_VERSION,
  HouseholdPrincipalContract,
  HouseholdResourceContract,
  HouseholdStateContract,
  PROBLEM_DETAILS_ID,
  PROBLEM_DETAILS_VERSION,
  ProblemDetails,
  RESPONSE_ENVELOPE_ID,
  RESPONSE_ENVELOPE_VERSION,
  ResponseEnvelopeContract,
  SOLAR_GENERATION_RESPONSE_ID,
  SOLAR_GENERATION_RESPONSE_VERSION,
  SOLAR_GENERATION_STATE_ID,
  SOLAR_GENERATION_STATE_VERSION,
  SolarGenerationStateContract,
  SolarGenerationStateResourceResponse,
} from '../household/index.js'
import {
  RESPONSE_ENVELOPE_V1_VERSION,
  ResponseEnvelopeContractV1,
} from '../household/envelopes-v1.js'
import { PROBLEM_DETAILS_V1_VERSION, ProblemDetailsV1 } from '../household/problem-details-v1.js'
import { HOUSEHOLD_STATE_V1_VERSION, HouseholdStateContractV1 } from '../household/state-v1.js'
import {
  LAUNCH_ASSERTION_ID,
  LAUNCH_ASSERTION_VERSION,
  LaunchAssertion,
} from '../launch-assertion/index.js'
import { PATH_POLICY_ID, PATH_POLICY_VERSION, PathPolicy } from '../path-policy/index.js'
import { PATH_POLICY_V1_VERSION, PathPolicyV1 } from '../path-policy/v1.js'
import {
  GATE_REGISTRY_ID,
  GATE_REGISTRY_VERSION,
  GateRegistry,
  VERIFICATION_PACKS_ID,
  VERIFICATION_PACKS_VERSION,
  VerificationPacks,
} from '../verification/index.js'

export interface ContractArtifact {
  readonly id: string
  readonly version: string
  readonly schema: z.ZodType
}

export const CONTRACT_ARTIFACTS: readonly ContractArtifact[] = [
  {
    id: EXECUTION_PROFILE_ID,
    version: EXECUTION_PROFILE_VERSION,
    schema: ExecutionProfile,
  },
  {
    id: LAUNCH_ASSERTION_ID,
    version: LAUNCH_ASSERTION_VERSION,
    schema: LaunchAssertion,
  },
  // Superseded 1.0.0 retained and still generated (corrections D3): the
  // ledger appends, never rewrites, and published versions stay published.
  { id: PATH_POLICY_ID, version: PATH_POLICY_V1_VERSION, schema: PathPolicyV1 },
  { id: PATH_POLICY_ID, version: PATH_POLICY_VERSION, schema: PathPolicy },
  { id: GATE_REGISTRY_ID, version: GATE_REGISTRY_VERSION, schema: GateRegistry },
  {
    id: VERIFICATION_PACKS_ID,
    version: VERIFICATION_PACKS_VERSION,
    schema: VerificationPacks,
  },
  // Household read-only domain contracts (#28, `household-domain-contracts`).
  {
    id: HOUSEHOLD_RESOURCE_ID,
    version: HOUSEHOLD_RESOURCE_VERSION,
    schema: HouseholdResourceContract,
  },
  {
    id: HOUSEHOLD_PRINCIPAL_ID,
    version: HOUSEHOLD_PRINCIPAL_VERSION,
    schema: HouseholdPrincipalContract,
  },
  // Superseded 1.0.0 retained and still generated: the ledger appends,
  // never rewrites, and published versions stay published.
  {
    id: HOUSEHOLD_STATE_ID,
    version: HOUSEHOLD_STATE_V1_VERSION,
    schema: HouseholdStateContractV1,
  },
  {
    id: HOUSEHOLD_STATE_ID,
    version: HOUSEHOLD_STATE_VERSION,
    schema: HouseholdStateContract,
  },
  {
    id: AUTHORIZATION_DECISION_REQUEST_ID,
    version: AUTHORIZATION_DECISION_REQUEST_VERSION,
    schema: AuthorizationDecisionRequest,
  },
  {
    id: AUTHORIZATION_DECISION_ID,
    version: AUTHORIZATION_DECISION_VERSION,
    schema: AuthorizationDecision,
  },
  {
    id: PROBLEM_DETAILS_ID,
    version: PROBLEM_DETAILS_V1_VERSION,
    schema: ProblemDetailsV1,
  },
  {
    id: PROBLEM_DETAILS_ID,
    version: PROBLEM_DETAILS_VERSION,
    schema: ProblemDetails,
  },
  {
    id: RESPONSE_ENVELOPE_ID,
    version: RESPONSE_ENVELOPE_V1_VERSION,
    schema: ResponseEnvelopeContractV1,
  },
  {
    id: RESPONSE_ENVELOPE_ID,
    version: RESPONSE_ENVELOPE_VERSION,
    schema: ResponseEnvelopeContract,
  },
  // Read-only solar generation vertical slice contracts (append-only identities).
  {
    id: SOLAR_GENERATION_STATE_ID,
    version: SOLAR_GENERATION_STATE_VERSION,
    schema: SolarGenerationStateContract,
  },
  {
    id: SOLAR_GENERATION_RESPONSE_ID,
    version: SOLAR_GENERATION_RESPONSE_VERSION,
    schema: SolarGenerationStateResourceResponse,
  },
]

/** `$id` embeds the EXACT contract version: one identity, one byte set. */
export const contractUrn = (id: string, version: string): string =>
  `urn:secure-home:contract:${id}:${version}`

/** Relative path (under `schemas/`) for an artifact's generated file. */
export const artifactPath = (artifact: Pick<ContractArtifact, 'id' | 'version'>): string =>
  `${artifact.id}/${artifact.version}.json`
