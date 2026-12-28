/**
 * Synthetic offline household authorization fixtures for the garage-door
 * vertical slice and high-risk/sensitive security scenarios (Issue #33).
 *
 * Contains zero credentials, zero live endpoints, and zero substrate entity
 * identifiers — all resources are canonical provider-neutral platform refs.
 */
import {
  type ActionCapabilityT,
  AUTHORIZATION_DECISION_REQUEST_ID,
  AUTHORIZATION_DECISION_REQUEST_VERSION,
  type AuthorizationDecisionRequestT,
  type CorrelationContextT,
  type HouseholdPrincipalT,
  type HouseholdResourceRefT,
} from '@secure-home/contracts'

import {
  fgaAgentRef,
  fgaAreaRef,
  fgaCapabilityClassRef,
  fgaDeviceRef,
  fgaEntityRef,
  fgaHomeRef,
  fgaServiceRef,
  fgaUserRef,
} from './model.js'
import { type FgaRelationshipTuple } from './reference-adapter.js'

export const FIXTURE_TIMESTAMPS = Object.freeze({
  activeBeforeExpiry: '2026-08-06T12:00:00Z',
  justBeforeGuestExpiry: '2026-08-06T17:59:59Z',
  guestActiveExpiresAt: '2026-08-06T18:00:00Z',
  afterGuestExpiry: '2026-08-06T18:00:01Z',
  guestExpiredAt: '2026-08-06T11:00:00Z',
  delegationExpiredAt: '2026-08-06T11:30:00Z',
})

export const FIXTURE_RESOURCES = Object.freeze({
  homePrimary: Object.freeze({
    kind: 'home',
    id: 'home:primary',
    sensitivity: 'household-sensitive',
  }) satisfies HouseholdResourceRefT,
  areaGarage: Object.freeze({
    kind: 'area',
    id: 'area:garage',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
  }) satisfies HouseholdResourceRefT,
  areaFrontEntry: Object.freeze({
    kind: 'area',
    id: 'area:front-entry',
    sensitivity: 'high-risk',
    home_id: 'home:primary',
  }) satisfies HouseholdResourceRefT,
  garageMain: Object.freeze({
    kind: 'device',
    id: 'door:garage-main',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }) satisfies HouseholdResourceRefT,
  garageLeft: Object.freeze({
    kind: 'device',
    id: 'door:garage-left',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }) satisfies HouseholdResourceRefT,
  garageRight: Object.freeze({
    kind: 'device',
    id: 'door:garage-right',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }) satisfies HouseholdResourceRefT,
  garageMainCoverEntity: Object.freeze({
    kind: 'entity',
    id: 'entity:garage-main-cover',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:garage_door',
  }) satisfies HouseholdResourceRefT,
  garageTempSensor: Object.freeze({
    kind: 'device',
    id: 'sensor:garage-temp',
    sensitivity: 'non-sensitive',
    home_id: 'home:primary',
    area_id: 'area:garage',
    capability_class: 'capability:sensor',
  }) satisfies HouseholdResourceRefT,
  frontPorchCamera: Object.freeze({
    kind: 'device',
    id: 'camera:front-porch',
    sensitivity: 'high-risk',
    home_id: 'home:primary',
    area_id: 'area:front-entry',
    capability_class: 'capability:camera',
  }) satisfies HouseholdResourceRefT,
  frontDoorLock: Object.freeze({
    kind: 'device',
    id: 'lock:front-door',
    sensitivity: 'high-risk',
    home_id: 'home:primary',
    area_id: 'area:front-entry',
    capability_class: 'capability:lock',
  }) satisfies HouseholdResourceRefT,
  mainAlarm: Object.freeze({
    kind: 'device',
    id: 'alarm:main',
    sensitivity: 'high-risk',
    home_id: 'home:primary',
    area_id: 'area:front-entry',
    capability_class: 'capability:alarm',
  }) satisfies HouseholdResourceRefT,
  homePresence: Object.freeze({
    kind: 'device',
    id: 'presence:home',
    sensitivity: 'household-sensitive',
    home_id: 'home:primary',
    area_id: 'area:front-entry',
    capability_class: 'capability:presence',
  }) satisfies HouseholdResourceRefT,
  accessHistory: Object.freeze({
    kind: 'device',
    id: 'history:access-log',
    sensitivity: 'high-risk',
    home_id: 'home:primary',
    area_id: 'area:front-entry',
    capability_class: 'capability:access_history',
  }) satisfies HouseholdResourceRefT,
})

export const FIXTURE_PRINCIPALS = Object.freeze({
  homeowner: Object.freeze({
    sub: 'user:homeowner',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  residentMember: Object.freeze({
    sub: 'user:resident-member',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  garageAreaHelper: Object.freeze({
    sub: 'user:garage-area-helper',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  leftDoorDirectUser: Object.freeze({
    sub: 'user:left-door-direct',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  guestActive: Object.freeze({
    sub: 'user:guest-active',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  guestExpired: Object.freeze({
    sub: 'user:guest-expired',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  neighbor: Object.freeze({
    sub: 'user:neighbor',
    principal_type: 'user',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  agentDelegatedToHomeowner: Object.freeze({
    sub: 'agent:home-status',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'delegated', sub: 'user:homeowner' }),
  }) satisfies HouseholdPrincipalT,
  agentDelegatedToNeighbor: Object.freeze({
    sub: 'agent:home-status',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'delegated', sub: 'user:neighbor' }),
  }) satisfies HouseholdPrincipalT,
  agentDelegatedToExpiredGuest: Object.freeze({
    sub: 'agent:home-status',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'delegated', sub: 'user:guest-expired' }),
  }) satisfies HouseholdPrincipalT,
  agentExpiredDelegation: Object.freeze({
    sub: 'agent:expired-delegate',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'delegated', sub: 'user:homeowner' }),
  }) satisfies HouseholdPrincipalT,
  agentRogue: Object.freeze({
    sub: 'agent:rogue',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'delegated', sub: 'user:homeowner' }),
  }) satisfies HouseholdPrincipalT,
  agentAutonomous: Object.freeze({
    sub: 'agent:home-status',
    principal_type: 'agent',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
  localAutomationService: Object.freeze({
    sub: 'service:local-automation',
    principal_type: 'service',
    acting: Object.freeze({ kind: 'autonomous' }),
  }) satisfies HouseholdPrincipalT,
})

/**
 * Canonical synthetic tuple graph for the garage-door household slice.
 */
export const HOUSEHOLD_GARAGE_FIXTURE_TUPLES: readonly FgaRelationshipTuple[] = Object.freeze([
  // Home -> Area -> Device -> Entity hierarchy
  { user: fgaHomeRef('home:primary'), relation: 'parent_home', object: fgaAreaRef('area:garage') },
  {
    user: fgaHomeRef('home:primary'),
    relation: 'parent_home',
    object: fgaAreaRef('area:front-entry'),
  },

  {
    user: fgaAreaRef('area:garage'),
    relation: 'parent_area',
    object: fgaDeviceRef('door:garage-main'),
  },
  {
    user: fgaCapabilityClassRef('capability:garage_door'),
    relation: 'capability_class',
    object: fgaDeviceRef('door:garage-main'),
  },

  {
    user: fgaAreaRef('area:garage'),
    relation: 'parent_area',
    object: fgaDeviceRef('door:garage-left'),
  },
  {
    user: fgaCapabilityClassRef('capability:garage_door'),
    relation: 'capability_class',
    object: fgaDeviceRef('door:garage-left'),
  },

  {
    user: fgaAreaRef('area:garage'),
    relation: 'parent_area',
    object: fgaDeviceRef('door:garage-right'),
  },
  {
    user: fgaCapabilityClassRef('capability:garage_door'),
    relation: 'capability_class',
    object: fgaDeviceRef('door:garage-right'),
  },

  {
    user: fgaDeviceRef('door:garage-main'),
    relation: 'parent_device',
    object: fgaEntityRef('entity:garage-main-cover'),
  },
  {
    user: fgaCapabilityClassRef('capability:garage_door'),
    relation: 'capability_class',
    object: fgaEntityRef('entity:garage-main-cover'),
  },

  {
    user: fgaAreaRef('area:garage'),
    relation: 'parent_area',
    object: fgaDeviceRef('sensor:garage-temp'),
  },
  {
    user: fgaCapabilityClassRef('capability:sensor'),
    relation: 'capability_class',
    object: fgaDeviceRef('sensor:garage-temp'),
  },

  {
    user: fgaAreaRef('area:front-entry'),
    relation: 'parent_area',
    object: fgaDeviceRef('camera:front-porch'),
  },
  {
    user: fgaCapabilityClassRef('capability:camera'),
    relation: 'capability_class',
    object: fgaDeviceRef('camera:front-porch'),
  },

  {
    user: fgaAreaRef('area:front-entry'),
    relation: 'parent_area',
    object: fgaDeviceRef('lock:front-door'),
  },
  {
    user: fgaCapabilityClassRef('capability:lock'),
    relation: 'capability_class',
    object: fgaDeviceRef('lock:front-door'),
  },

  {
    user: fgaAreaRef('area:front-entry'),
    relation: 'parent_area',
    object: fgaDeviceRef('alarm:main'),
  },
  {
    user: fgaCapabilityClassRef('capability:alarm'),
    relation: 'capability_class',
    object: fgaDeviceRef('alarm:main'),
  },

  {
    user: fgaAreaRef('area:front-entry'),
    relation: 'parent_area',
    object: fgaDeviceRef('presence:home'),
  },
  {
    user: fgaCapabilityClassRef('capability:presence'),
    relation: 'capability_class',
    object: fgaDeviceRef('presence:home'),
  },

  {
    user: fgaAreaRef('area:front-entry'),
    relation: 'parent_area',
    object: fgaDeviceRef('history:access-log'),
  },
  {
    user: fgaCapabilityClassRef('capability:access_history'),
    relation: 'capability_class',
    object: fgaDeviceRef('history:access-log'),
  },

  // Human household roles & scoped grants
  { user: fgaUserRef('user:homeowner'), relation: 'owner', object: fgaHomeRef('home:primary') },
  {
    user: fgaUserRef('user:resident-member'),
    relation: 'member',
    object: fgaHomeRef('home:primary'),
  },
  {
    user: fgaUserRef('user:garage-area-helper'),
    relation: 'member',
    object: fgaAreaRef('area:garage'),
  },
  {
    user: fgaUserRef('user:left-door-direct'),
    relation: 'sensitive_reader',
    object: fgaDeviceRef('door:garage-left'),
  },

  // Active time-bounded guest: home guest + explicit time-bounded garage-main read
  {
    user: fgaUserRef('user:guest-active'),
    relation: 'guest',
    object: fgaHomeRef('home:primary'),
    condition: {
      name: 'not_expired',
      context: { expires_at: FIXTURE_TIMESTAMPS.guestActiveExpiresAt },
    },
  },
  {
    user: fgaUserRef('user:guest-active'),
    relation: 'sensitive_reader',
    object: fgaDeviceRef('door:garage-main'),
    condition: {
      name: 'not_expired',
      context: { expires_at: FIXTURE_TIMESTAMPS.guestActiveExpiresAt },
    },
  },

  // Expired guest: expired at 11:00Z
  {
    user: fgaUserRef('user:guest-expired'),
    relation: 'guest',
    object: fgaHomeRef('home:primary'),
    condition: {
      name: 'not_expired',
      context: { expires_at: FIXTURE_TIMESTAMPS.guestExpiredAt },
    },
  },
  {
    user: fgaUserRef('user:guest-expired'),
    relation: 'sensitive_reader',
    object: fgaDeviceRef('door:garage-main'),
    condition: {
      name: 'not_expired',
      context: { expires_at: FIXTURE_TIMESTAMPS.guestExpiredAt },
    },
  },

  // Agent delegation and capability scoping
  {
    user: fgaUserRef('user:homeowner'),
    relation: 'delegated_to',
    object: fgaAgentRef('agent:home-status'),
  },
  {
    user: fgaUserRef('user:neighbor'),
    relation: 'delegated_to',
    object: fgaAgentRef('agent:home-status'),
  },
  {
    user: fgaUserRef('user:guest-expired'),
    relation: 'delegated_to',
    object: fgaAgentRef('agent:home-status'),
  },
  {
    user: fgaUserRef('user:homeowner'),
    relation: 'delegated_to',
    object: fgaAgentRef('agent:expired-delegate'),
    condition: {
      name: 'not_expired',
      context: { expires_at: FIXTURE_TIMESTAMPS.delegationExpiredAt },
    },
  },
  {
    user: fgaAgentRef('agent:home-status'),
    relation: 'can_invoke_read',
    object: fgaCapabilityClassRef('capability:garage_door'),
  },
  {
    user: fgaAgentRef('agent:home-status'),
    relation: 'can_invoke_read',
    object: fgaCapabilityClassRef('capability:sensor'),
  },
  {
    user: fgaAgentRef('agent:expired-delegate'),
    relation: 'can_invoke_read',
    object: fgaCapabilityClassRef('capability:garage_door'),
  },
  {
    user: fgaAgentRef('agent:home-status'),
    relation: 'autonomous_reader',
    object: fgaDeviceRef('sensor:garage-temp'),
  },

  // Local automation service: safe-direction automation + non-sensitive reads in garage
  {
    user: fgaServiceRef('service:local-automation'),
    relation: 'local_automation',
    object: fgaAreaRef('area:garage'),
  },
  {
    user: fgaServiceRef('service:local-automation'),
    relation: 'can_invoke_actuate_safe',
    object: fgaCapabilityClassRef('capability:garage_door'),
  },
  {
    user: fgaServiceRef('service:local-automation'),
    relation: 'can_invoke_read',
    object: fgaCapabilityClassRef('capability:sensor'),
  },
])

export interface CreateFixtureRequestOptions {
  readonly principal: HouseholdPrincipalT
  readonly action: ActionCapabilityT
  readonly resource: HouseholdResourceRefT
  readonly requestedAt?: string
  readonly correlation?: CorrelationContextT
  readonly contextDigest?: string
}

export function createHouseholdAuthorizationRequest(
  options: CreateFixtureRequestOptions,
): AuthorizationDecisionRequestT {
  return {
    contract_id: AUTHORIZATION_DECISION_REQUEST_ID,
    contract_version: AUTHORIZATION_DECISION_REQUEST_VERSION,
    principal: options.principal,
    action: options.action,
    resource: options.resource,
    correlation: options.correlation ?? {
      request_id: 'req-fixture-0001',
      correlation_id: 'corr-fixture-0001',
      causation_id: 'evt-fixture-0001',
    },
    ...(options.contextDigest !== undefined ? { context_digest: options.contextDigest } : {}),
    requested_at: options.requestedAt ?? FIXTURE_TIMESTAMPS.activeBeforeExpiry,
  }
}
