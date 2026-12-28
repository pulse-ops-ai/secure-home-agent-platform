/**
 * Ephemeral in-memory synthetic JWS token issuer for local development and
 * automated test suites (Issue #32).
 *
 * Security notes:
 * - Generates fresh asymmetric keypairs dynamically at runtime via Node's
 *   `crypto.generateKeyPairSync`; zero static keys, PEM blocks, or pre-baked
 *   JWT strings exist in the repository.
 * - Strictly a local-development and test helper — NEVER wire into production
 *   runtime startup or treat as a substitute for Keycloak (L3) or L6 envelope
 *   issuance (U3 / Issue #8).
 */
import {
  constants,
  createHmac,
  generateKeyPairSync,
  randomUUID,
  sign as signPayload,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto'

import { type PrincipalNormalizationPolicy } from './principal-normalizer.js'
import {
  type SupportedJwsAlgorithm,
  type TokenVerifierConfig,
  type TrustedVerificationKeyInput,
} from './token-verifier.js'

export interface SyntheticTokenIssuerOptions {
  readonly algorithm?: SupportedJwsAlgorithm
  readonly issuer?: string
  readonly audience?: string
  readonly kid?: string
  readonly defaultTtlSeconds?: number
  readonly now?: () => Date
  readonly userClientId?: string
  readonly serviceClientId?: string
  readonly agentClientId?: string
}

export interface IssueBaseOptions {
  readonly sub: string
  readonly ttlSeconds?: number
  readonly nbfOffsetSeconds?: number
  readonly iatOffsetSeconds?: number
  readonly aud?: string | readonly string[]
  readonly iss?: string
  readonly jti?: string
  readonly sessionId?: string
  readonly clientId?: string
  readonly extraClaims?: Readonly<Record<string, unknown>>
}

export interface IssueAgentBaseOptions extends IssueBaseOptions {
  readonly agentProfileId?: string
  readonly runId?: string
}

export interface IssueDelegatedAgentOptions extends IssueAgentBaseOptions {
  readonly actorSub: string
  readonly actorPrincipalType?: 'user' | 'service' | 'agent'
}

export interface IssueCustomJwsOptions {
  readonly header?: Readonly<Record<string, unknown>>
  readonly claims?: Readonly<Record<string, unknown>>
  readonly rawHeaderJson?: string
  readonly rawPayloadJson?: string
  readonly signingKey?: KeyObject
  readonly algorithm?: SupportedJwsAlgorithm
}

export interface SyntheticTokenIssuer {
  readonly algorithm: SupportedJwsAlgorithm
  readonly issuer: string
  readonly audience: string
  readonly kid: string
  readonly userClientId: string
  readonly serviceClientId: string
  readonly agentClientId: string
  readonly publicKey: KeyObject
  readonly publicJwk: JsonWebKey
  readonly trustedKey: TrustedVerificationKeyInput
  readonly verifierConfig: TokenVerifierConfig
  readonly defaultNormalizationPolicy: PrincipalNormalizationPolicy
  issueUserToken(options: IssueBaseOptions): string
  issueServiceToken(options: IssueBaseOptions): string
  issueAutonomousAgentToken(options: IssueAgentBaseOptions): string
  issueDelegatedAgentToken(options: IssueDelegatedAgentOptions): string
  issueCustomToken(options: IssueCustomJwsOptions): string
  issueAlgNoneToken(claims?: Readonly<Record<string, unknown>>): string
  issueHs256ConfusionToken(claims?: Readonly<Record<string, unknown>>): string
  issueSignedWithWrongKey(claims?: Readonly<Record<string, unknown>>): string
  tamperPayload(validCompactJws: string, nextClaims: Readonly<Record<string, unknown>>): string
  tamperSignature(validCompactJws: string): string
}

const FORBIDDEN_EXTRA_CLAIM_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

function generateEphemeralKeyPair(algorithm: SupportedJwsAlgorithm): {
  readonly publicKey: KeyObject
  readonly privateKey: KeyObject
} {
  if (algorithm === 'EdDSA') {
    return generateKeyPairSync('ed25519')
  }
  if (algorithm === 'ES256') {
    return generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  }
  return generateKeyPairSync('rsa', { modulusLength: 2048 })
}

function signCompactInput(
  algorithm: SupportedJwsAlgorithm,
  privateKey: KeyObject,
  signingInput: Buffer,
): Buffer {
  if (algorithm === 'EdDSA') {
    return signPayload(null, signingInput, privateKey)
  }
  if (algorithm === 'ES256') {
    return signPayload('sha256', signingInput, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  }
  return signPayload('sha256', signingInput, {
    key: privateKey,
    padding: constants.RSA_PKCS1_PADDING,
  })
}

function encodeBase64UrlUtf8(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url')
}

/**
 * Creates an ephemeral in-memory synthetic token issuer for local development
 * and Vitest test suites. Never wire into production control-plane startup.
 */
export function createSyntheticTokenIssuer(
  options: SyntheticTokenIssuerOptions = {},
): SyntheticTokenIssuer {
  const algorithm: SupportedJwsAlgorithm = options.algorithm ?? 'EdDSA'
  const issuer = options.issuer ?? 'https://synthetic-idp.local/realms/household'
  const audience = options.audience ?? 'secure-home-control-plane'
  const kid = options.kid ?? `synth-${algorithm.toLowerCase()}-1`
  const defaultTtlSeconds = options.defaultTtlSeconds ?? 300
  const now = options.now ?? (() => new Date())
  const userClientId = options.userClientId ?? 'household-web-ui'
  const serviceClientId = options.serviceClientId ?? 'household-internal-service'
  const agentClientId = options.agentClientId ?? 'household-agent-runner'

  const { publicKey, privateKey } = generateEphemeralKeyPair(algorithm)
  const publicJwk = publicKey.export({ format: 'jwk' })
  const trustedKey: TrustedVerificationKeyInput = Object.freeze({
    kid,
    alg: algorithm,
    publicKey,
  })

  const defaultNormalizationPolicy: PrincipalNormalizationPolicy = Object.freeze({
    trustedClients: Object.freeze([
      Object.freeze({
        clientId: userClientId,
        principalType: 'user' as const,
        allowDelegation: false,
        allowAutonomous: true,
      }),
      Object.freeze({
        clientId: serviceClientId,
        principalType: 'service' as const,
        allowDelegation: false,
        allowAutonomous: true,
      }),
      Object.freeze({
        clientId: agentClientId,
        principalType: 'agent' as const,
        allowDelegation: true,
        allowAutonomous: true,
      }),
    ]),
  })

  const verifierConfig: TokenVerifierConfig = Object.freeze({
    issuer,
    audience,
    keys: Object.freeze([trustedKey]),
    now,
  })

  const buildStandardClaims = (
    input: IssueBaseOptions,
    clientId: string,
    principalType: 'user' | 'service' | 'agent',
  ): Record<string, unknown> => {
    const nowSec = Math.floor(now().getTime() / 1000)
    const exp = nowSec + (input.ttlSeconds ?? defaultTtlSeconds)
    const iat =
      input.iatOffsetSeconds !== undefined
        ? nowSec + input.iatOffsetSeconds
        : Math.min(nowSec, exp - 60)
    const base: Record<string, unknown> = {
      iss: input.iss ?? issuer,
      sub: input.sub,
      aud: input.aud ?? audience,
      azp: input.clientId ?? clientId,
      principal_type: principalType,
      iat,
      exp,
      jti: input.jti ?? `jti-${randomUUID()}`,
    }
    if (input.nbfOffsetSeconds !== undefined) {
      base['nbf'] = nowSec + input.nbfOffsetSeconds
    }
    if (input.sessionId !== undefined) {
      base['session_id'] = input.sessionId
    }
    if (input.extraClaims !== undefined) {
      for (const [k, v] of Object.entries(input.extraClaims)) {
        if (FORBIDDEN_EXTRA_CLAIM_KEYS.has(k)) {
          throw new Error(
            'extraClaims must not contain forbidden prototype keys; use rawPayloadJson for prototype-pollution tests',
          )
        }
        Object.defineProperty(base, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
    }
    return base
  }

  const issueCustomToken = (custom: IssueCustomJwsOptions): string => {
    const algToUse = custom.algorithm ?? algorithm
    const headerJson =
      custom.rawHeaderJson ??
      JSON.stringify({
        alg: algToUse,
        typ: 'at+jwt',
        kid,
        ...(custom.header ?? {}),
      })
    const payloadJson =
      custom.rawPayloadJson ??
      JSON.stringify({
        iss: issuer,
        aud: audience,
        sub: 'user:synthetic-default',
        azp: userClientId,
        iat: Math.floor(now().getTime() / 1000),
        exp: Math.floor(now().getTime() / 1000) + defaultTtlSeconds,
        ...(custom.claims ?? {}),
      })

    const encodedHeader = encodeBase64UrlUtf8(headerJson)
    const encodedPayload = encodeBase64UrlUtf8(payloadJson)
    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii')
    const sig = signCompactInput(algToUse, custom.signingKey ?? privateKey, signingInput)
    return `${encodedHeader}.${encodedPayload}.${sig.toString('base64url')}`
  }

  const issueUserToken = (input: IssueBaseOptions): string =>
    issueCustomToken({
      claims: buildStandardClaims(input, userClientId, 'user'),
    })

  const issueServiceToken = (input: IssueBaseOptions): string =>
    issueCustomToken({
      claims: buildStandardClaims(input, serviceClientId, 'service'),
    })

  const issueAutonomousAgentToken = (input: IssueAgentBaseOptions): string => {
    const claims = buildStandardClaims(input, agentClientId, 'agent')
    claims['actor_attribution'] = 'autonomous'
    if (input.agentProfileId !== undefined) {
      claims['agent_profile_id'] = input.agentProfileId
    }
    if (input.runId !== undefined) {
      claims['run_id'] = input.runId
    }
    return issueCustomToken({ claims })
  }

  const issueDelegatedAgentToken = (input: IssueDelegatedAgentOptions): string => {
    const claims = buildStandardClaims(input, agentClientId, 'agent')
    claims['actor_attribution'] = 'delegated'
    claims['act'] = {
      sub: input.actorSub,
      ...(input.actorPrincipalType !== undefined
        ? { principal_type: input.actorPrincipalType }
        : {}),
    }
    if (input.agentProfileId !== undefined) {
      claims['agent_profile_id'] = input.agentProfileId
    }
    if (input.runId !== undefined) {
      claims['run_id'] = input.runId
    }
    return issueCustomToken({ claims })
  }

  const issueAlgNoneToken = (claims?: Readonly<Record<string, unknown>>): string => {
    const nowSec = Math.floor(now().getTime() / 1000)
    const encodedHeader = encodeBase64UrlUtf8(JSON.stringify({ alg: 'none', typ: 'JWT', kid }))
    const encodedPayload = encodeBase64UrlUtf8(
      JSON.stringify({
        iss: issuer,
        aud: audience,
        sub: 'user:alg-none-attacker',
        azp: userClientId,
        iat: nowSec,
        exp: nowSec + defaultTtlSeconds,
        ...(claims ?? {}),
      }),
    )
    return `${encodedHeader}.${encodedPayload}.`
  }

  const issueHs256ConfusionToken = (claims?: Readonly<Record<string, unknown>>): string => {
    const nowSec = Math.floor(now().getTime() / 1000)
    const encodedHeader = encodeBase64UrlUtf8(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid }))
    const encodedPayload = encodeBase64UrlUtf8(
      JSON.stringify({
        iss: issuer,
        aud: audience,
        sub: 'user:hs256-confusion-attacker',
        azp: userClientId,
        iat: nowSec,
        exp: nowSec + defaultTtlSeconds,
        ...(claims ?? {}),
      }),
    )
    const signingInput = `${encodedHeader}.${encodedPayload}`
    // Classic CVE algorithm-confusion attempt using public key SPKI DER bytes as HMAC key
    const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' })
    const mac = createHmac('sha256', publicKeyDer).update(signingInput, 'ascii').digest()
    return `${signingInput}.${mac.toString('base64url')}`
  }

  const issueSignedWithWrongKey = (claims?: Readonly<Record<string, unknown>>): string => {
    const rogue = generateEphemeralKeyPair(algorithm)
    const nowSec = Math.floor(now().getTime() / 1000)
    return issueCustomToken({
      signingKey: rogue.privateKey,
      claims: {
        iss: issuer,
        aud: audience,
        sub: 'user:wrong-key-attacker',
        azp: userClientId,
        iat: nowSec,
        exp: nowSec + defaultTtlSeconds,
        ...(claims ?? {}),
      },
    })
  }

  const tamperPayload = (
    validCompactJws: string,
    nextClaims: Readonly<Record<string, unknown>>,
  ): string => {
    const parts = validCompactJws.split('.')
    const encodedHeader = parts[0] ?? ''
    const encodedSignature = parts[2] ?? ''
    return `${encodedHeader}.${encodeBase64UrlUtf8(JSON.stringify(nextClaims))}.${encodedSignature}`
  }

  const tamperSignature = (validCompactJws: string): string => {
    const parts = validCompactJws.split('.')
    const encodedHeader = parts[0] ?? ''
    const encodedPayload = parts[1] ?? ''
    const sigBytes = Buffer.from(parts[2] ?? '', 'base64url')
    if (sigBytes.length > 0 && sigBytes[0] !== undefined) {
      sigBytes[0] = sigBytes[0] ^ 0xff
    }
    return `${encodedHeader}.${encodedPayload}.${sigBytes.toString('base64url')}`
  }

  return Object.freeze({
    algorithm,
    issuer,
    audience,
    kid,
    userClientId,
    serviceClientId,
    agentClientId,
    publicKey,
    publicJwk,
    trustedKey,
    verifierConfig,
    defaultNormalizationPolicy,
    issueUserToken,
    issueServiceToken,
    issueAutonomousAgentToken,
    issueDelegatedAgentToken,
    issueCustomToken,
    issueAlgNoneToken,
    issueHs256ConfusionToken,
    issueSignedWithWrongKey,
    tamperPayload,
    tamperSignature,
  })
}
