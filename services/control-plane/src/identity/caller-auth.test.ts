import 'reflect-metadata'
import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import { createConnection } from 'node:net'
import { Writable } from 'node:stream'
import {
  type ArgumentsHost,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Module,
  Req,
  UseGuards,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import {
  HouseholdPrincipal,
  HouseholdPrincipalContract,
  ProblemDetails,
} from '@secure-home/contracts'
import { createProblemDetails } from '@secure-home/errors'
import { createLogger, createRequestContextStore } from '@secure-home/logging'
import { describe, expect, it } from 'vitest'

import {
  type FastifyHookTarget,
  ProblemDetailsFilter,
  registerRequestContextHooks,
} from '../http/index.js'
import { LoggingModule } from '../logging/index.js'
import {
  authenticationFailureToProblemDetails,
  buildAuthenticatedRequestContext,
  buildHeaderMapFromRawHeaders,
  CallerAuthGuard,
  createSyntheticTokenIssuer,
  createTokenVerifier,
  detectSpoofedIdentityHeaders,
  extractBearerCredential,
  getAuthenticatedCaller,
  IdentityModule,
  LocalAsymmetricTokenVerifier,
  PrincipalNormalizationConfigError,
  PrincipalNormalizer,
  SPOOFED_IDENTITY_HEADERS,
  TokenVerifierConfigError,
  UnconfiguredIdentityBoundary,
  VerifiedIdentityBoundary,
} from './index.js'

function createLogCapture(): {
  stream: Writable
  raw: () => string
  records: () => Array<Record<string, unknown>>
} {
  let buffer = ''
  const stream = new Writable({
    write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      buffer +=
        typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : String(chunk)
      callback()
    },
  })
  return {
    stream,
    raw: () => buffer,
    records: () =>
      buffer
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  }
}

describe('Caller authentication — token verification, canonical principal normalization, and spoofing protection (Issue #32)', () => {
  const fixedNow = new Date('2026-12-28T12:00:00Z')
  const fixedClock = (): Date => fixedNow

  describe('valid caller authentication across principal types and asymmetric algorithms', () => {
    it.each(['EdDSA', 'ES256', 'RS256'] as const)(
      'verifies %s tokens via both KeyObject and public JWK and normalizes user, service, autonomous agent, and delegated agent principals',
      async (algorithm) => {
        const issuer = createSyntheticTokenIssuer({
          algorithm,
          now: fixedClock,
        })

        // Verify both KeyObject and exported public JWK registration paths
        const boundaryFromKeyObject = new VerifiedIdentityBoundary({
          verifier: issuer.verifierConfig,
          normalization: issuer.defaultNormalizationPolicy,
        })
        const boundaryFromJwk = new VerifiedIdentityBoundary({
          verifier: {
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: issuer.kid, alg: algorithm, publicKey: issuer.publicJwk }],
            now: fixedClock,
          },
          normalization: issuer.defaultNormalizationPolicy,
        })

        expect(boundaryFromKeyObject.boundaryStatus()).toEqual({
          configured: true,
          mode: 'local_token_verifier',
          unresolvedDecisions: ['U2', 'U3'],
        })

        // 1. Human user
        const userJws = issuer.issueUserToken({
          sub: 'user:household-owner-1',
          sessionId: 'sess-owner-42',
          jti: 'jti-user-1',
        })
        const userResult = await boundaryFromKeyObject.authenticate({
          headers: {
            authorization: `Bearer ${userJws}`,
            'x-forwarded-for': '100.64.0.10',
            'x-forwarded-proto': 'https',
            'x-request-id': 'req-user-1',
            'x-correlation-id': 'corr-user-1',
          },
          correlationId: 'corr-user-1',
        })
        expect(userResult.outcome).toBe('authenticated')
        if (userResult.outcome === 'authenticated') {
          expect(userResult.boundary).toBe('B3')
          expect(userResult.envelopeId).toBeUndefined()
          expect(HouseholdPrincipal.parse(userResult.principal)).toEqual({
            sub: 'user:household-owner-1',
            principal_type: 'user',
            acting: { kind: 'autonomous' },
          })
          expect(HouseholdPrincipalContract.parse(userResult.principalContract).principal).toEqual(
            userResult.principal,
          )
          expect(userResult.principalSub).toBe('user:household-owner-1')
          expect(userResult.principalType).toBe('user')
          expect(userResult.actor).toEqual({ kind: 'autonomous' })
          expect(userResult.issuer).toBe(issuer.issuer)
          expect(userResult.clientId).toBe(issuer.userClientId)
          expect(userResult.sessionId).toBe('sess-owner-42')
          expect(userResult.jti).toBe('jti-user-1')
          expect(userResult.correlation).toEqual({
            request_id: 'req-user-1',
            correlation_id: 'corr-user-1',
          })
        }

        // 2. Service caller with array aud via JWK-initialized verifier
        const serviceJws = issuer.issueServiceToken({
          sub: 'service:automation-scheduler',
          aud: ['other-service', issuer.audience],
        })
        const serviceResult = await boundaryFromJwk.verifyCallerIdentity({
          headers: { Authorization: `Bearer ${serviceJws}` },
          correlationId: 'corr-svc-1',
        })
        expect(serviceResult.outcome).toBe('authenticated')
        if (serviceResult.outcome === 'authenticated') {
          expect(serviceResult.envelopeId).toBeUndefined()
          expect(HouseholdPrincipal.parse(serviceResult.principal)).toEqual({
            sub: 'service:automation-scheduler',
            principal_type: 'service',
            acting: { kind: 'autonomous' },
          })
          expect(serviceResult.audience).toEqual(['other-service', issuer.audience])
        }

        // 3. Autonomous agent caller (explicit actor_attribution: 'autonomous')
        const autoAgentJws = issuer.issueAutonomousAgentToken({
          sub: 'agent:nightly-audit-run-1',
          agentProfileId: 'profile-nightly-audit-v1',
          runId: 'run-01j-auto',
        })
        const autoAgentResult = await boundaryFromKeyObject.authenticate({
          headers: {
            authorization: `Bearer ${autoAgentJws}`,
            'x-causation-id': 'evt-cron-tick-1',
          },
          correlationId: 'corr-agent-auto-1',
          requestId: 'req-agent-auto-1',
        })
        expect(autoAgentResult.outcome).toBe('authenticated')
        if (autoAgentResult.outcome === 'authenticated') {
          expect(autoAgentResult.envelopeId).toBeUndefined()
          expect(HouseholdPrincipal.parse(autoAgentResult.principal)).toEqual({
            sub: 'agent:nightly-audit-run-1',
            principal_type: 'agent',
            acting: { kind: 'autonomous' },
          })
          expect(autoAgentResult.agentProfileId).toBe('profile-nightly-audit-v1')
          expect(autoAgentResult.runId).toBe('run-01j-auto')
          expect(autoAgentResult.correlation.causation_id).toBe('evt-cron-tick-1')
        }

        // 4. Delegated agent caller (explicit sub vs act.sub separation, ADR-0004)
        const delegatedAgentJws = issuer.issueDelegatedAgentToken({
          sub: 'agent:garage-reader-run-9',
          actorSub: 'user:household-owner-1',
          actorPrincipalType: 'user',
          agentProfileId: 'profile-garage-reader-v2',
          runId: 'run-01j-deleg',
          sessionId: 'sess-chat-99',
        })
        const delegatedResult = await boundaryFromJwk.authenticate({
          headers: { authorization: `Bearer ${delegatedAgentJws}` },
          correlationId: 'corr-agent-deleg-1',
          requestId: 'req-agent-deleg-1',
          causationId: 'evt-user-prompt-9',
        })
        expect(delegatedResult.outcome).toBe('authenticated')
        if (delegatedResult.outcome === 'authenticated') {
          expect(delegatedResult.envelopeId).toBeUndefined()
          expect(HouseholdPrincipal.parse(delegatedResult.principal)).toEqual({
            sub: 'agent:garage-reader-run-9',
            principal_type: 'agent',
            acting: { kind: 'delegated', sub: 'user:household-owner-1' },
          })
          expect(delegatedResult.principalSub).toBe('agent:garage-reader-run-9')
          expect(delegatedResult.actor).toEqual({
            kind: 'delegated',
            sub: 'user:household-owner-1',
          })
          expect(delegatedResult.agentProfileId).toBe('profile-garage-reader-v2')
          expect(delegatedResult.runId).toBe('run-01j-deleg')
          expect(delegatedResult.sessionId).toBe('sess-chat-99')

          const enrichedCtx = buildAuthenticatedRequestContext(delegatedResult, {
            requestId: 'fallback-req',
            correlationId: 'fallback-corr',
          })
          expect(enrichedCtx).toEqual({
            requestId: 'req-agent-deleg-1',
            correlationId: 'corr-agent-deleg-1',
            causationId: 'evt-user-prompt-9',
            principalSub: 'agent:garage-reader-run-9',
            actor: 'user:household-owner-1',
          })
        }
      },
    )

    it('supports key rotation across multiple trusted kids and respects bounded clock skew', () => {
      const edIssuer = createSyntheticTokenIssuer({
        algorithm: 'EdDSA',
        kid: 'key-ed-2026',
        now: fixedClock,
      })
      const ecIssuer = createSyntheticTokenIssuer({
        algorithm: 'ES256',
        kid: 'key-ec-2026',
        issuer: edIssuer.issuer,
        audience: edIssuer.audience,
        now: fixedClock,
      })

      const verifier = createTokenVerifier({
        issuer: edIssuer.issuer,
        audience: edIssuer.audience,
        keys: [edIssuer.trustedKey, ecIssuer.trustedKey],
        clockSkewSeconds: 5,
        now: fixedClock,
      })
      expect(verifier.trustedKeyIds).toEqual(['key-ec-2026', 'key-ed-2026'])

      // Within 5s skew on exp (expired 4s ago, issued earlier -> still valid)
      const skewedExpJws = ecIssuer.issueUserToken({
        sub: 'user:skew-exp-ok',
        ttlSeconds: -4,
        nbfOffsetSeconds: -64,
        iatOffsetSeconds: -64,
      })
      expect(verifier.verify(skewedExpJws).ok).toBe(true)

      // Within 5s skew on nbf and iat (4s ahead with future exp -> still valid)
      const skewedNbfIatJws = ecIssuer.issueUserToken({
        sub: 'user:skew-nbf-ok',
        ttlSeconds: 300,
        nbfOffsetSeconds: 4,
        iatOffsetSeconds: 4,
      })
      expect(verifier.verify(skewedNbfIatJws).ok).toBe(true)

      // Exactly at skew boundary (expired 5s ago with 5s skew -> expired)
      const boundaryExpired = edIssuer.issueUserToken({
        sub: 'user:skew-expired',
        ttlSeconds: -5,
      })
      const expRes = verifier.verify(boundaryExpired)
      expect(expRes.ok).toBe(false)
      if (!expRes.ok) {
        expect(expRes.problemCode).toBe('authentication.expired')
        expect(expRes.reasonCode).toBe('TOKEN_EXPIRED')
      }
    })
  })

  describe('header spoofing protection and strict Authorization extraction', () => {
    const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
    const boundary = new VerifiedIdentityBoundary({
      verifier: issuer.verifierConfig,
      normalization: issuer.defaultNormalizationPolicy,
    })

    it('rejects every forbidden spoofed internal/edge identity header both alone AND alongside a valid Bearer credential', async () => {
      const validJws = issuer.issueUserToken({ sub: 'user:legit-caller' })
      const prefixHeaders = [
        'x-platform-edge-custom-claim',
        'x-secure-home-custom-header',
        'x-auth-request-custom',
        'x-authenticated-custom',
        'x-principal-custom',
        'x-actor-custom',
      ]
      const allForbidden = [...SPOOFED_IDENTITY_HEADERS, ...prefixHeaders]

      for (const headerName of allForbidden) {
        const mixedCaseName = headerName
          .split('-')
          .map((part, idx) => (idx % 2 === 0 ? part.toUpperCase() : part))
          .join('-')
        const spoofedSentinel = `SPOOFED-VAL-${headerName}-9991`

        // Alone (no Authorization header)
        const alone = await boundary.authenticate({
          headers: { [mixedCaseName]: spoofedSentinel },
          correlationId: 'corr-spoof-alone',
        })
        expect(alone.outcome, `alone: ${headerName}`).toBe('unauthenticated')
        if (alone.outcome === 'unauthenticated') {
          expect(alone.problemCode).toBe('authentication.invalid')
          expect(alone.reasonCode).toBe('SPOOFED_IDENTITY_HEADER')
          expect(alone.spoofedHeaders).toContain(headerName)
          expect(JSON.stringify(alone.problem)).not.toContain(spoofedSentinel)
        }

        // Alongside a valid Bearer credential (MUST fail closed, never strip-and-continue)
        const withValidBearer = await boundary.authenticate({
          headers: {
            authorization: `Bearer ${validJws}`,
            [mixedCaseName]: spoofedSentinel,
          },
          correlationId: 'corr-spoof-with-bearer',
        })
        expect(withValidBearer.outcome, `with bearer: ${headerName}`).toBe('unauthenticated')
        if (withValidBearer.outcome === 'unauthenticated') {
          expect(withValidBearer.problemCode).toBe('authentication.invalid')
          expect(withValidBearer.reasonCode).toBe('SPOOFED_IDENTITY_HEADER')
          expect(withValidBearer.spoofedHeaders).toContain(headerName)
          expect(JSON.stringify(withValidBearer.problem)).not.toContain(spoofedSentinel)
          expect(JSON.stringify(withValidBearer.problem)).not.toContain(validJws)
        }
      }
    })

    it('rejects missing, non-Bearer, duplicate, control-char, and malformed Authorization headers', async () => {
      const validJws = issuer.issueUserToken({ sub: 'user:dup-test' })

      // Missing -> authentication.required
      const missing = await boundary.authenticate({
        headers: {},
        correlationId: 'corr-missing',
      })
      expect(missing.outcome).toBe('unauthenticated')
      if (missing.outcome === 'unauthenticated') {
        expect(missing.problemCode).toBe('authentication.required')
        expect(missing.reasonCode).toBe('MISSING_AUTHORIZATION')
        expect(ProblemDetails.parse(missing.problem).deciding_control).toBe('authentication')
      }

      // Duplicate header array
      const dupArray = extractBearerCredential({
        authorization: [`Bearer ${validJws}`, `Bearer ${validJws}`],
      })
      expect(dupArray.ok).toBe(false)
      if (!dupArray.ok) {
        expect(dupArray.reasonCode).toBe('MULTIPLE_AUTHORIZATION_HEADERS')
      }

      // Mixed-case duplicate keys
      const dupMixed = extractBearerCredential({
        Authorization: `Bearer ${validJws}`,
        authorization: `Bearer ${validJws}`,
      })
      expect(dupMixed.ok).toBe(false)
      if (!dupMixed.ok) {
        expect(dupMixed.reasonCode).toBe('MULTIPLE_AUTHORIZATION_HEADERS')
      }

      // Non-Bearer schemes, obs-text (NBSP 0xA0), tabs, and malformed values (B2)
      for (const badHeader of [
        'Basic dXNlcjpwYXNz',
        'Digest username="owner"',
        validJws,
        'Bearer',
        'Bearer   ',
        `Bearer ${validJws} extra`,
        `Bearer ${validJws}, Bearer ${validJws}`,
        `Bearer ${validJws}\r\nX-Injected: 1`,
        `Bearer \u00a0${validJws}`,
        `\u00a0Bearer ${validJws}`,
        `Bearer ${validJws}\u00a0`,
        `Bearer\t${validJws}`,
        '',
      ]) {
        const res = extractBearerCredential({ authorization: badHeader })
        expect(res.ok, `header should fail: ${badHeader.slice(0, 20)}`).toBe(false)
        if (!res.ok) {
          expect(res.problemCode).toBe('authentication.invalid')
          expect(res.detail).not.toContain(validJws)
        }
      }

      // Explicitly verify NBSP / tab obs-text fail with MALFORMED_AUTHORIZATION_HEADER
      for (const obsTextHeader of [
        `Bearer \u00a0${validJws}`,
        `\u00a0Bearer ${validJws}`,
        `Bearer ${validJws}\u00a0`,
        `Bearer\t${validJws}`,
      ]) {
        const res = extractBearerCredential({ authorization: obsTextHeader })
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.reasonCode).toBe('MALFORMED_AUTHORIZATION_HEADER')
        }
      }

      // M6: ensure additional common proxy identity headers are included
      for (const headerName of [
        'remote-email',
        'remote-groups',
        'remote-name',
        'x-forwarded-id-token',
        'x-user',
      ]) {
        expect(SPOOFED_IDENTITY_HEADERS).toContain(headerName)
      }

      // B1 helper: rawHeaders reconstruction preserves duplicate Authorization headers
      const reconstructed = buildHeaderMapFromRawHeaders([
        'Authorization',
        `Bearer ${validJws}`,
        'authorization',
        `Bearer ${validJws}`,
        'X-Correlation-Id',
        'corr-raw-1',
      ])
      const dupRaw = extractBearerCredential(reconstructed)
      expect(dupRaw.ok).toBe(false)
      if (!dupRaw.ok) {
        expect(dupRaw.reasonCode).toBe('MULTIPLE_AUTHORIZATION_HEADERS')
      }

      expect(detectSpoofedIdentityHeaders({ 'x-forwarded-for': '127.0.0.1' })).toEqual([])
    })

    it('uses a static ProblemDetails detail and bounds logged spoofed header names (M2)', async () => {
      const logCapture = createLogCapture()
      const logger = createLogger({
        service: 'control-plane-spoof-bound',
        level: 'warn',
        destination: logCapture.stream,
      })
      const loggingBoundary = new VerifiedIdentityBoundary({
        verifier: issuer.verifierConfig,
        normalization: issuer.defaultNormalizationPolicy,
        logger,
      })

      const longHeader = `x-platform-edge-${'a'.repeat(180)}`
      const manyHeaders: Record<string, string> = { [longHeader]: 'val' }
      for (let idx = 0; idx < 12; idx += 1) {
        manyHeaders[`x-secure-home-extra-${String(idx)}`] = 'val'
      }

      const res = await loggingBoundary.authenticate({
        headers: manyHeaders,
        correlationId: 'corr-m2-bound',
      })
      await logger.close()

      expect(res.outcome).toBe('unauthenticated')
      if (res.outcome === 'unauthenticated') {
        expect(res.detail).toBe('Client-supplied trusted identity headers are forbidden.')
        expect(res.problem.detail).toBe('Client-supplied trusted identity headers are forbidden.')
        expect(JSON.stringify(res.problem)).not.toContain('a'.repeat(40))
      }

      const records = logCapture.records()
      expect(records).toHaveLength(1)
      const loggedNames = records[0]?.['spoofedHeaderNames'] as string[]
      expect(Array.isArray(loggedNames)).toBe(true)
      expect(loggedNames.length).toBeLessThanOrEqual(8)
      expect(records[0]?.['spoofedHeaderCount']).toBe(13)
      for (const entry of loggedNames) {
        expect(entry.length).toBeLessThanOrEqual(67)
      }
      expect(logCapture.raw()).not.toContain('a'.repeat(80))
    })
  })

  describe('cryptographic JWS and claims negative controls', () => {
    const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
    const verifier = new LocalAsymmetricTokenVerifier(issuer.verifierConfig)

    it('rejects malformed compact JWS strings, non-canonical base64url, and oversized credentials', () => {
      const validJws = issuer.issueUserToken({ sub: 'user:malformed-ref' })
      const parts = validJws.split('.')

      for (const bad of [
        '',
        'single-segment',
        'two.segments',
        'one.two.three.four',
        'jwe.encrypted.key.iv.tag',
        `${parts[0] ?? ''}=.${parts[1] ?? ''}.${parts[2] ?? ''}`,
        `${parts[0] ?? ''}+.${parts[1] ?? ''}.${parts[2] ?? ''}`,
        `${parts[0] ?? ''} .${parts[1] ?? ''}.${parts[2] ?? ''}`,
        `${Buffer.from('not-json').toString('base64url')}.${parts[1] ?? ''}.${parts[2] ?? ''}`,
        `${Buffer.from('[]').toString('base64url')}.${parts[1] ?? ''}.${parts[2] ?? ''}`,
      ]) {
        const res = verifier.verify(bad)
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.problemCode).toBe('authentication.invalid')
        }
      }

      // Oversized token rejected before splitting/decoding
      const oversized = `${'a'.repeat(5000)}.${'b'.repeat(5000)}.${'c'.repeat(100)}`
      const oversizedRes = verifier.verify(oversized)
      expect(oversizedRes.ok).toBe(false)
      if (!oversizedRes.ok) {
        expect(oversizedRes.reasonCode).toBe('TOKEN_TOO_LARGE')
      }
    })

    it('rejects alg:none, HS256 algorithm confusion, embedded key headers, unknown/missing kid, and alg/kid mismatch', () => {
      // alg: none (both standard empty-signature and non-empty-signature forms)
      const algNone = issuer.issueAlgNoneToken()
      const algNoneRes = verifier.verify(algNone)
      expect(algNoneRes.ok).toBe(false)
      if (!algNoneRes.ok) {
        expect(algNoneRes.reasonCode).toBe('ALGORITHM_NONE_FORBIDDEN')
      }

      const algNoneWithSig = `${algNone}AAAA`
      const algNoneSigRes = verifier.verify(algNoneWithSig)
      expect(algNoneSigRes.ok).toBe(false)
      if (!algNoneSigRes.ok) {
        expect(algNoneSigRes.reasonCode).toBe('ALGORITHM_NONE_FORBIDDEN')
      }

      // HS256 confusion signed with public key SPKI DER
      const hs256 = issuer.issueHs256ConfusionToken()
      const hs256Res = verifier.verify(hs256)
      expect(hs256Res.ok).toBe(false)
      if (!hs256Res.ok) {
        expect(hs256Res.reasonCode).toBe('UNSUPPORTED_ALGORITHM')
      }

      // Forbidden header parameters (jwk, jku, x5u, x5c, crit, b64, zip)
      for (const forbiddenHeader of [
        { jwk: issuer.publicJwk },
        { jku: 'https://evil.example/jwks.json' },
        { x5u: 'https://evil.example/cert.pem' },
        { x5c: ['AAAA'] },
        { crit: ['exp'] },
        { b64: false },
        { zip: 'DEF' },
      ]) {
        const badHeaderJws = issuer.issueCustomToken({ header: forbiddenHeader })
        const res = verifier.verify(badHeaderJws)
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.reasonCode).toBe('FORBIDDEN_HEADER_PARAMETER')
        }
      }

      // Missing kid
      const noKidHeader = JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })
      const noKidJws = issuer.issueCustomToken({ rawHeaderJson: noKidHeader })
      const noKidRes = verifier.verify(noKidJws)
      expect(noKidRes.ok).toBe(false)
      if (!noKidRes.ok) {
        expect(noKidRes.reasonCode).toBe('MISSING_KEY_ID')
      }

      // Unknown kid
      const unknownKidJws = issuer.issueCustomToken({ header: { kid: 'unknown-kid-99' } })
      const unknownKidRes = verifier.verify(unknownKidJws)
      expect(unknownKidRes.ok).toBe(false)
      if (!unknownKidRes.ok) {
        expect(unknownKidRes.reasonCode).toBe('UNKNOWN_KEY_ID')
      }

      // Algorithm mismatch against configured kid (RS256 header referencing EdDSA kid)
      const algMismatchJws = issuer.issueCustomToken({
        header: { alg: 'RS256', kid: issuer.kid },
      })
      const algMismatchRes = verifier.verify(algMismatchJws)
      expect(algMismatchRes.ok).toBe(false)
      if (!algMismatchRes.ok) {
        expect(algMismatchRes.reasonCode).toBe('ALGORITHM_MISMATCH')
      }

      // Unsupported typ
      const badTypJws = issuer.issueCustomToken({ header: { typ: 'refresh+jwt' } })
      const badTypRes = verifier.verify(badTypJws)
      expect(badTypRes.ok).toBe(false)
      if (!badTypRes.ok) {
        expect(badTypRes.reasonCode).toBe('INVALID_HEADER')
      }
    })

    it('rejects wrong signing key, tampered payload, tampered signature, wrong iss/aud, expired, nbf, future iat, and missing sub', () => {
      const validJws = issuer.issueUserToken({ sub: 'user:victim-1' })

      // Wrong key
      const wrongKeyRes = verifier.verify(issuer.issueSignedWithWrongKey())
      expect(wrongKeyRes.ok).toBe(false)
      if (!wrongKeyRes.ok) expect(wrongKeyRes.reasonCode).toBe('INVALID_SIGNATURE')

      // Tampered payload
      const tamperedPayload = issuer.tamperPayload(validJws, {
        iss: issuer.issuer,
        aud: issuer.audience,
        sub: 'user:attacker-elevated',
        azp: issuer.userClientId,
        exp: Math.floor(fixedNow.getTime() / 1000) + 300,
      })
      const tamperedPayloadRes = verifier.verify(tamperedPayload)
      expect(tamperedPayloadRes.ok).toBe(false)
      if (!tamperedPayloadRes.ok) expect(tamperedPayloadRes.reasonCode).toBe('INVALID_SIGNATURE')

      // Tampered signature
      const tamperedSigRes = verifier.verify(issuer.tamperSignature(validJws))
      expect(tamperedSigRes.ok).toBe(false)
      if (!tamperedSigRes.ok) expect(tamperedSigRes.reasonCode).toBe('INVALID_SIGNATURE')

      // Wrong issuer
      const wrongIssRes = verifier.verify(
        issuer.issueUserToken({ sub: 'user:1', iss: 'https://rogue-idp.local/realms/x' }),
      )
      expect(wrongIssRes.ok).toBe(false)
      if (!wrongIssRes.ok) expect(wrongIssRes.reasonCode).toBe('INVALID_ISSUER')

      // Wrong audience
      const wrongAudRes = verifier.verify(
        issuer.issueUserToken({ sub: 'user:1', aud: 'some-other-service' }),
      )
      expect(wrongAudRes.ok).toBe(false)
      if (!wrongAudRes.ok) expect(wrongAudRes.reasonCode).toBe('INVALID_AUDIENCE')

      // Expired -> authentication.expired
      const expiredRes = verifier.verify(issuer.issueUserToken({ sub: 'user:1', ttlSeconds: -120 }))
      expect(expiredRes.ok).toBe(false)
      if (!expiredRes.ok) {
        expect(expiredRes.problemCode).toBe('authentication.expired')
        expect(expiredRes.reasonCode).toBe('TOKEN_EXPIRED')
      }

      // Not yet valid (nbf in future beyond clock skew)
      const nbfRes = verifier.verify(
        issuer.issueUserToken({ sub: 'user:1', nbfOffsetSeconds: 120 }),
      )
      expect(nbfRes.ok).toBe(false)
      if (!nbfRes.ok) expect(nbfRes.reasonCode).toBe('TOKEN_NOT_YET_VALID')

      // Absurd future iat
      const futureIatRes = verifier.verify(
        issuer.issueUserToken({ sub: 'user:1', iatOffsetSeconds: 120 }),
      )
      expect(futureIatRes.ok).toBe(false)
      if (!futureIatRes.ok) expect(futureIatRes.reasonCode).toBe('INVALID_ISSUED_AT')

      // Missing / empty / whitespace-padded sub
      for (const badSub of ['', '   ', ' user:padded', 'user:bad\nline']) {
        const subRes = verifier.verify(issuer.issueUserToken({ sub: badSub }))
        expect(subRes.ok).toBe(false)
        if (!subRes.ok) expect(subRes.reasonCode).toBe('INVALID_SUBJECT')
      }
    })

    it('rejects insecure verifier configuration at construction time', () => {
      const edPair = generateKeyPairSync('ed25519')
      const ecPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      // Synthetic 1024-bit RSA public key constructed from JWK (avoids generating a weak keypair)
      const weakRsaPublicKey = createPublicKey({
        key: {
          kty: 'RSA',
          n: Buffer.alloc(128, 0x81).toString('base64url'),
          e: 'AQAB',
        },
        format: 'jwk',
      })
      expect(weakRsaPublicKey.asymmetricKeyDetails?.modulusLength).toBe(1024)
      const privateEdJwk = edPair.privateKey.export({ format: 'jwk' })

      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Private KeyObject rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: 'k1', alg: 'EdDSA', publicKey: edPair.privateKey }],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Private JWK containing `d` rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: 'k1', alg: 'EdDSA', publicKey: privateEdJwk }],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Symmetric JWK (`kty: 'oct'`) rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: 'k1', alg: 'EdDSA', publicKey: { kty: 'oct' } }],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Key type / alg mismatch rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: 'k1', alg: 'EdDSA', publicKey: ecPair.publicKey }],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Weak RSA (<2048) rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [{ kid: 'k1', alg: 'RS256', publicKey: weakRsaPublicKey }],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Excessive clock skew (>60s) rejected
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [issuer.trustedKey],
            clockSkewSeconds: 61,
          }),
      ).toThrow(TokenVerifierConfigError)
    })
  })

  describe('principal normalization and delegation security controls (ADR-0004)', () => {
    const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
    const boundary = new VerifiedIdentityBoundary({
      verifier: issuer.verifierConfig,
      normalization: {
        trustedClients: [
          {
            clientId: issuer.userClientId,
            principalType: 'user',
            allowDelegation: false,
            allowAutonomous: true,
            requiredSubjectPrefix: 'user:',
          },
          {
            clientId: issuer.serviceClientId,
            principalType: 'service',
            allowDelegation: false,
            allowAutonomous: true,
            requiredSubjectPrefix: 'service:',
          },
          {
            clientId: issuer.agentClientId,
            principalType: 'agent',
            allowDelegation: true,
            allowAutonomous: true,
            requiredSubjectPrefix: 'agent:',
          },
        ],
      },
    })

    it('prevents callers from self-declaring principal_type via unpermitted claim values or untrusted clients', async () => {
      // Untrusted client attempting to self-declare principal_type: 'service'
      const rogueClientJws = issuer.issueCustomToken({
        claims: {
          sub: 'service:rogue',
          azp: 'unregistered-client',
          principal_type: 'service',
        },
      })
      const rogueRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${rogueClientJws}` },
        correlationId: 'corr-rogue-client',
      })
      expect(rogueRes.outcome).toBe('unauthenticated')
      if (rogueRes.outcome === 'unauthenticated') {
        expect(rogueRes.reasonCode).toBe('UNTRUSTED_CLIENT')
      }

      // Missing azp/client_id
      const missingClientJws = issuer.issueCustomToken({
        rawPayloadJson: JSON.stringify({
          iss: issuer.issuer,
          aud: issuer.audience,
          sub: 'user:no-client',
          principal_type: 'user',
          exp: Math.floor(fixedNow.getTime() / 1000) + 300,
        }),
      })
      const missingClientRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${missingClientJws}` },
        correlationId: 'corr-no-client',
      })
      expect(missingClientRes.outcome).toBe('unauthenticated')
      if (missingClientRes.outcome === 'unauthenticated') {
        expect(missingClientRes.reasonCode).toBe('MISSING_CLIENT_IDENTIFIER')
      }

      // Conflicting azp vs client_id
      const conflictClientJws = issuer.issueUserToken({
        sub: 'user:conflict',
        extraClaims: { client_id: issuer.agentClientId },
      })
      const conflictRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${conflictClientJws}` },
        correlationId: 'corr-conflict-client',
      })
      expect(conflictRes.outcome).toBe('unauthenticated')
      if (conflictRes.outcome === 'unauthenticated') {
        expect(conflictRes.reasonCode).toBe('CONFLICTING_CLIENT_CLAIMS')
      }

      // User client attempting to declare principal_type: 'agent'
      const escalatedClaimJws = issuer.issueUserToken({
        sub: 'user:escalate',
        extraClaims: { principal_type: 'agent' },
      })
      const escalatedRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${escalatedClaimJws}` },
        correlationId: 'corr-escalate-type',
      })
      expect(escalatedRes.outcome).toBe('unauthenticated')
      if (escalatedRes.outcome === 'unauthenticated') {
        expect(escalatedRes.reasonCode).toBe('PRINCIPAL_TYPE_MISMATCH')
      }

      // Upstream preferred_username heuristic (`service-account-*`) NEVER changes principal_type
      const heuristicTrapJws = issuer.issueUserToken({
        sub: 'user:normal-human',
        extraClaims: { preferred_username: 'service-account-admin' },
      })
      const heuristicRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${heuristicTrapJws}` },
        correlationId: 'corr-no-heuristic',
      })
      expect(heuristicRes.outcome).toBe('authenticated')
      if (heuristicRes.outcome === 'authenticated') {
        expect(heuristicRes.principalType).toBe('user')
      }

      // Subject prefix mismatch rejected
      const badPrefixJws = issuer.issueUserToken({ sub: 'agent:impersonating-user' })
      const badPrefixRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${badPrefixJws}` },
        correlationId: 'corr-bad-prefix',
      })
      expect(badPrefixRes.outcome).toBe('unauthenticated')
      if (badPrefixRes.outcome === 'unauthenticated') {
        expect(badPrefixRes.reasonCode).toBe('SUBJECT_PREFIX_MISMATCH')
      }
    })

    it('rejects self-impersonation, missing delegated actor, omitted autonomous attribution on agents, nested act, and non-agent delegation', async () => {
      // Self-impersonation: act.sub === sub
      const selfDeleg = issuer.issueDelegatedAgentToken({
        sub: 'agent:self-1',
        actorSub: 'agent:self-1',
      })
      const selfRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${selfDeleg}` },
        correlationId: 'corr-self-deleg',
      })
      expect(selfRes.outcome).toBe('unauthenticated')
      if (selfRes.outcome === 'unauthenticated') {
        expect(selfRes.reasonCode).toBe('DELEGATION_SELF_IMPERSONATION')
      }

      // actor_attribution: 'delegated' without act claim
      const missingActorJws = issuer.issueCustomToken({
        claims: {
          sub: 'agent:missing-act',
          azp: issuer.agentClientId,
          principal_type: 'agent',
          actor_attribution: 'delegated',
        },
      })
      const missingActorRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${missingActorJws}` },
        correlationId: 'corr-missing-actor',
      })
      expect(missingActorRes.outcome).toBe('unauthenticated')
      if (missingActorRes.outcome === 'unauthenticated') {
        expect(missingActorRes.reasonCode).toBe('MISSING_DELEGATED_ACTOR')
      }

      // actor_attribution: 'autonomous' WITH an act claim
      const inconsistentJws = issuer.issueCustomToken({
        claims: {
          sub: 'agent:inconsistent',
          azp: issuer.agentClientId,
          principal_type: 'agent',
          actor_attribution: 'autonomous',
          act: { sub: 'user:owner-1' },
        },
      })
      const inconsistentRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${inconsistentJws}` },
        correlationId: 'corr-inconsistent',
      })
      expect(inconsistentRes.outcome).toBe('unauthenticated')
      if (inconsistentRes.outcome === 'unauthenticated') {
        expect(inconsistentRes.reasonCode).toBe('INCONSISTENT_DELEGATION_CLAIMS')
      }

      // Agent omitting BOTH act AND actor_attribution fails closed (ADR-0004 §6)
      const omittedAttrJws = issuer.issueCustomToken({
        claims: {
          sub: 'agent:silent-auto',
          azp: issuer.agentClientId,
          principal_type: 'agent',
        },
      })
      const omittedAttrRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${omittedAttrJws}` },
        correlationId: 'corr-omitted-attr',
      })
      expect(omittedAttrRes.outcome).toBe('unauthenticated')
      if (omittedAttrRes.outcome === 'unauthenticated') {
        expect(omittedAttrRes.reasonCode).toBe('MISSING_AGENT_ATTRIBUTION')
      }

      // Nested chained act.act rejected
      const nestedActJws = issuer.issueCustomToken({
        claims: {
          sub: 'agent:chain-1',
          azp: issuer.agentClientId,
          principal_type: 'agent',
          actor_attribution: 'delegated',
          act: { sub: 'agent:chain-0', act: { sub: 'user:owner-1' } },
        },
      })
      const nestedRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${nestedActJws}` },
        correlationId: 'corr-nested-act',
      })
      expect(nestedRes.outcome).toBe('unauthenticated')
      if (nestedRes.outcome === 'unauthenticated') {
        expect(nestedRes.reasonCode).toBe('UNSUPPORTED_NESTED_DELEGATION')
      }

      // Malformed act claims & stray flat actor claim
      for (const badClaims of [
        { act: 'user:owner-1' },
        { act: {} },
        { act: { sub: '' } },
        { act: { sub: 'user:owner-1', unexpected: true } },
        { actor: 'user:owner-1' },
        { delegated_actor: 'user:owner-1' },
      ]) {
        const jws = issuer.issueCustomToken({
          claims: {
            sub: 'agent:malformed-act',
            azp: issuer.agentClientId,
            principal_type: 'agent',
            ...badClaims,
          },
        })
        const res = await boundary.authenticate({
          headers: { authorization: `Bearer ${jws}` },
          correlationId: 'corr-malformed-act',
        })
        expect(res.outcome).toBe('unauthenticated')
        if (res.outcome === 'unauthenticated') {
          expect(res.reasonCode).toBe('MALFORMED_DELEGATION_CLAIM')
        }
      }

      // Non-agent user client attempting delegation when allowDelegation=false
      const userDelegJws = issuer.issueUserToken({
        sub: 'user:caller-1',
        extraClaims: { act: { sub: 'user:victim-2' } },
      })
      const userDelegRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${userDelegJws}` },
        correlationId: 'corr-user-deleg',
      })
      expect(userDelegRes.outcome).toBe('unauthenticated')
      if (userDelegRes.outcome === 'unauthenticated') {
        expect(userDelegRes.reasonCode).toBe('DELEGATION_NOT_PERMITTED_FOR_CLIENT')
      }

      // Agent execution metadata on non-agent rejected
      const userWithRunId = issuer.issueUserToken({
        sub: 'user:caller-1',
        extraClaims: { run_id: 'run-123' },
      })
      const userWithRunIdRes = await boundary.authenticate({
        headers: { authorization: `Bearer ${userWithRunId}` },
        correlationId: 'corr-user-runid',
      })
      expect(userWithRunIdRes.outcome).toBe('unauthenticated')
      if (userWithRunIdRes.outcome === 'unauthenticated') {
        expect(userWithRunIdRes.reasonCode).toBe('INVALID_AGENT_METADATA')
      }

      // Empty normalization policy rejected
      expect(() => new PrincipalNormalizer({ trustedClients: [] })).toThrow(
        PrincipalNormalizationConfigError,
      )
    })
  })

  describe('prototype pollution, duplicate JSON keys, deep nesting, and linear-time ReDoS defenses', () => {
    const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
    const verifier = new LocalAsymmetricTokenVerifier(issuer.verifierConfig)

    it('rejects __proto__, constructor, prototype, and Unicode-escaped __proto__ inside JWS header and payload without polluting Object.prototype', () => {
      const exp = Math.floor(fixedNow.getTime() / 1000) + 300
      const protoPayloads = [
        `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:p1","exp":${String(exp)},"__proto__":{"polluted":true}}`,
        `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:p2","exp":${String(exp)},"constructor":{"prototype":{"polluted":true}}}`,
        `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:p3","exp":${String(exp)},"nested":{"prototype":{"polluted":true}}}`,
        `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:p4","exp":${String(exp)},"\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true}}`,
      ]

      for (const rawPayloadJson of protoPayloads) {
        const jws = issuer.issueCustomToken({ rawPayloadJson })
        const res = verifier.verify(jws)
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.reasonCode).toBe('PROTOTYPE_POLLUTION_REJECTED')
        }
      }

      // Prototype key in JWS header
      const protoHeader = `{"alg":"EdDSA","kid":"${issuer.kid}","__proto__":{"polluted":true}}`
      const protoHeaderJws = issuer.issueCustomToken({ rawHeaderJson: protoHeader })
      const protoHeaderRes = verifier.verify(protoHeaderJws)
      expect(protoHeaderRes.ok).toBe(false)
      if (!protoHeaderRes.ok) {
        expect(protoHeaderRes.reasonCode).toBe('PROTOTYPE_POLLUTION_REJECTED')
      }

      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    })

    it('rejects duplicate JSON keys and excessively nested JSON payloads', () => {
      const exp = Math.floor(fixedNow.getTime() / 1000) + 300
      const dupPayload = `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:good","sub":"user:evil","exp":${String(exp)}}`
      const dupRes = verifier.verify(issuer.issueCustomToken({ rawPayloadJson: dupPayload }))
      expect(dupRes.ok).toBe(false)
      if (!dupRes.ok) {
        expect(dupRes.reasonCode).toBe('DUPLICATE_JSON_KEY')
      }

      const deepNested = `{"iss":"${issuer.issuer}","aud":"${issuer.audience}","sub":"user:deep","exp":${String(exp)},"d":${'{"a":'.repeat(12)}1${'}'.repeat(12)}}`
      const deepRes = verifier.verify(issuer.issueCustomToken({ rawPayloadJson: deepNested }))
      expect(deepRes.ok).toBe(false)
      if (!deepRes.ok) {
        expect(deepRes.reasonCode).toBe('INVALID_PAYLOAD')
      }
    })

    it('processes adversarial long Authorization headers and JWS inputs in linear time (<50ms)', () => {
      const started = performance.now()
      const adversarialHeader = `Bearer ${'a'.repeat(20_000)} ${'b'.repeat(20_000)}`
      const extracted = extractBearerCredential({ authorization: adversarialHeader })
      expect(extracted.ok).toBe(false)

      const adversarialJws = `${'A'.repeat(10_000)}.${'B'.repeat(10_000)}.${'C'.repeat(10_000)}`
      const verified = verifier.verify(adversarialJws)
      expect(verified.ok).toBe(false)
      const elapsedMs = performance.now() - started
      expect(elapsedMs).toBeLessThan(50)
    })
  })

  describe('zero credential leakage in errors, ProblemDetails, and Winston logs', () => {
    it('never leaks raw JWS strings, signatures, spoofed header values, or custom claim values across failures or successes', async () => {
      const logCapture = createLogCapture()
      const logger = createLogger({
        service: 'control-plane-test',
        level: 'debug',
        destination: logCapture.stream,
      })
      const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
      const boundary = new VerifiedIdentityBoundary({
        verifier: issuer.verifierConfig,
        normalization: issuer.defaultNormalizationPolicy,
        logger,
      })

      const secretClaimSentinel = 'SYNTH-SECRET-CLAIM-SENTINEL-94721'
      const spoofedHeaderSentinel = 'SYNTH-SPOOFED-HEADER-SENTINEL-81402'

      const validJws = issuer.issueUserToken({
        sub: 'user:zero-leak',
        extraClaims: { private_note: secretClaimSentinel },
      })
      const expiredJws = issuer.issueUserToken({
        sub: 'user:zero-leak-exp',
        ttlSeconds: -300,
        extraClaims: { private_note: secretClaimSentinel },
      })
      const badSigJws = issuer.tamperSignature(validJws)

      const outcomes = await Promise.all([
        boundary.authenticate({
          headers: { authorization: `Bearer ${validJws}` },
          correlationId: 'corr-leak-ok',
        }),
        boundary.authenticate({
          headers: { authorization: `Bearer ${expiredJws}` },
          correlationId: 'corr-leak-exp',
        }),
        boundary.authenticate({
          headers: { authorization: `Bearer ${badSigJws}` },
          correlationId: 'corr-leak-sig',
        }),
        boundary.authenticate({
          headers: {
            authorization: `Bearer ${validJws}`,
            'x-authenticated-user': spoofedHeaderSentinel,
          },
          correlationId: 'corr-leak-spoof',
        }),
        boundary.authenticate({
          headers: { authorization: `Basic ${spoofedHeaderSentinel}` },
          correlationId: 'corr-leak-basic',
        }),
      ])

      await logger.close()

      const serializedOutcomes = JSON.stringify(outcomes)
      const rawLogs = logCapture.raw()
      const sigSegment = validJws.split('.')[2] ?? ''

      for (const forbidden of [
        validJws,
        expiredJws,
        badSigJws,
        sigSegment,
        secretClaimSentinel,
        spoofedHeaderSentinel,
      ]) {
        expect(serializedOutcomes).not.toContain(forbidden)
        expect(rawLogs).not.toContain(forbidden)
      }
    })
  })

  describe('end-to-end NestJS + Fastify HTTP integration', () => {
    @Controller('v1/whoami')
    @UseGuards(CallerAuthGuard)
    class WhoAmIController {
      @Get()
      public whoami(@Req() request: object): Record<string, unknown> {
        const caller = getAuthenticatedCaller(request)
        return {
          principal: caller?.principal,
          correlation: caller?.correlation,
          issuer: caller?.issuer,
          clientId: caller?.clientId,
          hasEnvelopeId: caller?.envelopeId !== undefined,
        }
      }
    }

    async function startAuthTestApp(
      identityModule: ReturnType<typeof IdentityModule.forVerifier> | typeof IdentityModule,
    ) {
      const logCapture = createLogCapture()
      const contextStore = createRequestContextStore()
      const logger = createLogger({
        service: 'control-plane-auth-e2e',
        environment: 'test',
        level: 'info',
        contextStore,
        destination: logCapture.stream,
      })

      @Module({
        imports: [LoggingModule.forRoot({ logger, contextStore }), identityModule],
        controllers: [WhoAmIController],
      })
      class AuthTestAppModule {}

      const app: NestFastifyApplication = await NestFactory.create<NestFastifyApplication>(
        AuthTestAppModule,
        new FastifyAdapter({ logger: false }),
        { logger: false, abortOnError: false },
      )

      const fastifyInstance = app.getHttpAdapter().getInstance() as unknown as FastifyHookTarget
      registerRequestContextHooks(
        fastifyInstance,
        contextStore,
        logger.child({ component: 'http' }),
      )
      app.useGlobalFilters(
        new ProblemDetailsFilter(logger.child({ component: 'http' }), contextStore),
      )

      await app.listen(0, '127.0.0.1')
      const addr = app.getHttpServer().address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      return {
        app,
        url: `http://127.0.0.1:${String(port)}`,
        logCapture,
        close: async () => {
          await app.close()
          await logger.close()
        },
      }
    }

    it('authenticates valid callers with correlation propagation and rejects missing, expired, invalid, and spoofed requests with RFC 9457 401 ProblemDetails', async () => {
      const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
      const server = await startAuthTestApp(
        IdentityModule.forVerifier({
          verifier: issuer.verifierConfig,
          normalization: issuer.defaultNormalizationPolicy,
        }),
      )

      try {
        // 1. Valid delegated agent caller over HTTP
        const agentJws = issuer.issueDelegatedAgentToken({
          sub: 'agent:garage-reader-run-42',
          actorSub: 'user:household-owner-1',
          agentProfileId: 'profile-garage-reader',
          runId: 'run-42',
        })
        const okRes = await fetch(`${server.url}/v1/whoami`, {
          headers: {
            authorization: `Bearer ${agentJws}`,
            'x-request-id': 'req-e2e-ok-1',
            'x-correlation-id': 'corr-e2e-ok-1',
            'x-causation-id': 'evt-e2e-ok-1',
          },
        })
        expect(okRes.status).toBe(200)
        expect(okRes.headers.get('x-request-id')).toBe('req-e2e-ok-1')
        expect(okRes.headers.get('x-correlation-id')).toBe('corr-e2e-ok-1')
        const okBody = (await okRes.json()) as Record<string, unknown>
        expect(okBody['principal']).toEqual({
          sub: 'agent:garage-reader-run-42',
          principal_type: 'agent',
          acting: { kind: 'delegated', sub: 'user:household-owner-1' },
        })
        expect(okBody['correlation']).toEqual({
          request_id: 'req-e2e-ok-1',
          correlation_id: 'corr-e2e-ok-1',
          causation_id: 'evt-e2e-ok-1',
        })
        expect(okBody['hasEnvelopeId']).toBe(false)

        // 2. Missing Authorization -> 401 authentication.required, query string stripped
        const qsSentinel = 'SYNTH-E2E-QS-SENTINEL-55'
        const missingRes = await fetch(
          `${server.url}/v1/whoami?debug_secret=${encodeURIComponent(qsSentinel)}`,
          {
            headers: { 'x-correlation-id': 'corr-e2e-missing' },
          },
        )
        expect(missingRes.status).toBe(401)
        expect(missingRes.headers.get('content-type')).toContain('application/problem+json')
        expect(missingRes.headers.get('www-authenticate')).toContain('Bearer')
        const missingText = await missingRes.text()
        expect(missingText).not.toContain(qsSentinel)
        const missingProblem = ProblemDetails.parse(JSON.parse(missingText))
        expect(missingProblem.code).toBe('authentication.required')
        expect(missingProblem.deciding_control).toBe('authentication')
        expect(missingProblem.instance).toBe('/v1/whoami')
        expect(missingProblem.correlation_id).toBe('corr-e2e-missing')

        // 3. Expired token -> 401 authentication.expired, zero token bytes in response
        const expiredJws = issuer.issueUserToken({
          sub: 'user:expired-caller',
          ttlSeconds: -120,
        })
        const expRes = await fetch(`${server.url}/v1/whoami`, {
          headers: {
            authorization: `Bearer ${expiredJws}`,
            'x-correlation-id': 'corr-e2e-expired',
          },
        })
        expect(expRes.status).toBe(401)
        const expText = await expRes.text()
        expect(expText).not.toContain(expiredJws)
        const expProblem = ProblemDetails.parse(JSON.parse(expText))
        expect(expProblem.code).toBe('authentication.expired')
        expect(expProblem.deciding_control).toBe('authentication')
        expect(expProblem.correlation_id).toBe('corr-e2e-expired')

        // 4. Spoofed internal header + valid Bearer -> 401 authentication.invalid
        const spoofSentinel = 'SYNTH-E2E-SPOOF-VALUE-77'
        const spoofRes = await fetch(`${server.url}/v1/whoami`, {
          headers: {
            authorization: `Bearer ${agentJws}`,
            'x-platform-edge-sub': spoofSentinel,
            'x-correlation-id': 'corr-e2e-spoof',
          },
        })
        expect(spoofRes.status).toBe(401)
        const spoofText = await spoofRes.text()
        expect(spoofText).not.toContain(spoofSentinel)
        expect(spoofText).not.toContain(agentJws)
        const spoofProblem = ProblemDetails.parse(JSON.parse(spoofText))
        expect(spoofProblem.code).toBe('authentication.invalid')
        expect(spoofProblem.deciding_control).toBe('authentication')

        // 5. Non-CorrelationId printable ASCII x-correlation-id (contains ':') falls back safely to UUID
        const colonCorrRes = await fetch(`${server.url}/v1/whoami`, {
          headers: { 'x-correlation-id': 'non:canonical:corr' },
        })
        expect(colonCorrRes.status).toBe(401)
        const colonProblem = ProblemDetails.parse(await colonCorrRes.json())
        expect(colonProblem.code).toBe('authentication.required')
        expect(colonProblem.correlation_id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)

        // Logs never contain credentials, query secrets, or spoofed header values
        const rawLogs = server.logCapture.raw()
        expect(rawLogs).not.toContain(agentJws)
        expect(rawLogs).not.toContain(expiredJws)
        expect(rawLogs).not.toContain(qsSentinel)
        expect(rawLogs).not.toContain(spoofSentinel)
      } finally {
        await server.close()
      }
    })

    it('fails closed with HTTP 401 RFC 9457 ProblemDetails when default UnconfiguredIdentityBoundary is active', async () => {
      const server = await startAuthTestApp(IdentityModule)
      try {
        const res = await fetch(`${server.url}/v1/whoami`, {
          headers: { 'x-correlation-id': 'corr-e2e-unconfigured' },
        })
        expect(res.status).toBe(401)
        expect(res.headers.get('content-type')).toContain('application/problem+json')
        const problem = ProblemDetails.parse(await res.json())
        expect(problem.code).toBe('authentication.invalid')
        expect(problem.deciding_control).toBe('authentication')
        expect(problem.correlation_id).toBe('corr-e2e-unconfigured')

        // Verify standalone projection helper on UnconfiguredIdentityBoundary too
        const unconfigured = new UnconfiguredIdentityBoundary()
        const outcome = await unconfigured.verifyCallerIdentity({
          headers: {},
          correlationId: 'corr-standalone-1',
        })
        expect(outcome.outcome).toBe('unauthenticated')
        if (outcome.outcome === 'unauthenticated') {
          const projected = authenticationFailureToProblemDetails(outcome, {
            instance: '/v1/garage?secret=hide-me',
            correlationId: 'corr-standalone-1',
          })
          expect(projected.status).toBe(401)
          expect(projected.code).toBe('authentication.invalid')
          expect(projected.deciding_control).toBe('authentication')
          expect(projected.instance).toBe('/v1/garage')
        }
      } finally {
        await server.close()
      }
    })

    it('rejects duplicate Authorization wire headers and raw 0xA0 NBSP obs-text over live HTTP/1.1 TCP (B1, B2)', async () => {
      const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
      const server = await startAuthTestApp(
        IdentityModule.forVerifier({
          verifier: issuer.verifierConfig,
          normalization: issuer.defaultNormalizationPolicy,
        }),
      )

      const sendRawHttp = (
        port: number,
        rawRequest: Buffer,
      ): Promise<{ status: number; body: string }> =>
        new Promise((resolveResponse, rejectResponse) => {
          const socket = createConnection({ host: '127.0.0.1', port }, () => {
            socket.write(rawRequest)
          })
          const chunks: Buffer[] = []
          socket.on('data', (chunk: Buffer) => {
            chunks.push(chunk)
          })
          socket.on('error', rejectResponse)
          socket.on('end', () => {
            const full = Buffer.concat(chunks).toString('utf8')
            const splitIndex = full.indexOf('\r\n\r\n')
            const headerBlock = splitIndex === -1 ? full : full.slice(0, splitIndex)
            const body = splitIndex === -1 ? '' : full.slice(splitIndex + 4)
            const statusLine = headerBlock.split('\r\n')[0] ?? ''
            const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine)
            const status = statusMatch?.[1] !== undefined ? Number(statusMatch[1]) : 0
            resolveResponse({ status, body })
          })
        })

      try {
        const addr = server.app.getHttpServer().address()
        const port = typeof addr === 'object' && addr !== null ? addr.port : 0
        const validJws = issuer.issueUserToken({ sub: 'user:wire-test' })

        // B1: Two wire Authorization headers on one HTTP/1.1 request MUST fail closed with 401
        const dupWireReq = Buffer.from(
          [
            'GET /v1/whoami HTTP/1.1',
            `Host: 127.0.0.1:${String(port)}`,
            `Authorization: Bearer ${validJws}`,
            `Authorization: Bearer ${validJws}`,
            'X-Correlation-Id: corr-wire-dup',
            'Connection: close',
            '',
            '',
          ].join('\r\n'),
          'latin1',
        )
        const dupWireRes = await sendRawHttp(port, dupWireReq)
        expect(dupWireRes.status).toBe(401)
        expect(dupWireRes.body).not.toContain(validJws)
        const dupProblem = ProblemDetails.parse(JSON.parse(dupWireRes.body))
        expect(dupProblem.code).toBe('authentication.invalid')
        expect(dupProblem.deciding_control).toBe('authentication')

        // B2: Raw 0xA0 (NBSP obs-text) between Bearer and JWS MUST fail closed with 401
        const nbspWireReq = Buffer.concat([
          Buffer.from(
            `GET /v1/whoami HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nAuthorization: Bearer `,
            'latin1',
          ),
          Buffer.from([0xa0]),
          Buffer.from(
            `${validJws}\r\nX-Correlation-Id: corr-wire-nbsp\r\nConnection: close\r\n\r\n`,
            'latin1',
          ),
        ])
        const nbspWireRes = await sendRawHttp(port, nbspWireReq)
        expect(nbspWireRes.status).toBe(401)
        expect(nbspWireRes.body).not.toContain(validJws)
        const nbspProblem = ProblemDetails.parse(JSON.parse(nbspWireRes.body))
        expect(nbspProblem.code).toBe('authentication.invalid')
        expect(nbspProblem.deciding_control).toBe('authentication')
      } finally {
        await server.close()
      }
    })

    it('ProblemDetailsFilter blocks 4xx HttpException wrapping a 5xx ProblemDetails from bypassing 5xx safety (B4)', async () => {
      const logCapture = createLogCapture()
      const contextStore = createRequestContextStore()
      const logger = createLogger({
        service: 'control-plane-filter-b4',
        level: 'error',
        contextStore,
        destination: logCapture.stream,
      })
      const filter = new ProblemDetailsFilter(logger, contextStore)

      const invoke = (exception: unknown): { status: number; payload: Record<string, unknown> } => {
        let sentStatus = 0
        let sentPayload: Record<string, unknown> = {}
        const reply = {
          code(statusCode: number) {
            sentStatus = statusCode
            return reply
          },
          header() {
            return reply
          },
          send(payload: unknown) {
            sentPayload = payload as Record<string, unknown>
            return reply
          },
        }
        const host = {
          switchToHttp: () => ({
            getRequest: () => ({
              method: 'GET',
              url: '/v1/test',
              headers: { 'x-correlation-id': 'corr-b4' },
            }),
            getResponse: () => reply,
          }),
        } as unknown as ArgumentsHost
        filter.catch(exception, host)
        return { status: sentStatus, payload: sentPayload }
      }

      const secretSentinel = 'INTERNAL-DB-HOST-SECRET-9911'
      const internal500Problem = createProblemDetails({
        code: 'internal.unexpected',
        detail: `Database failure at ${secretSentinel}`,
      })

      // 400 HttpException wrapping a 500 ProblemDetails must NOT pass through as status 500
      const mismatched = invoke(new HttpException(internal500Problem, HttpStatus.BAD_REQUEST))
      expect(mismatched.status).toBe(400)
      expect(mismatched.payload['code']).toBe('BAD_REQUEST')
      expect(mismatched.payload['status']).toBe(400)

      // 500 HttpException wrapping a 500 ProblemDetails MUST still use SAFE_SERVER_DETAILS & log error
      const real500 = invoke(
        new HttpException(internal500Problem, HttpStatus.INTERNAL_SERVER_ERROR),
      )
      expect(real500.status).toBe(500)
      expect(real500.payload['detail']).toBe('An unexpected internal error occurred.')
      expect(JSON.stringify(real500.payload)).not.toContain(secretSentinel)

      await logger.close()
      expect(logCapture.records().some((r) => r['message'] === 'http.request.server_error')).toBe(
        true,
      )
    })
  })

  describe('adversarial hardening regressions (B3, M1, M3, M4, M5)', () => {
    const issuer = createSyntheticTokenIssuer({ algorithm: 'EdDSA', now: fixedClock })
    const verifier = new LocalAsymmetricTokenVerifier(issuer.verifierConfig)
    const normalizer = new PrincipalNormalizer(issuer.defaultNormalizationPolicy)

    it('rejects contradictory temporal validity windows nbf >= exp and iat > exp (M1)', () => {
      const nowSec = Math.floor(fixedNow.getTime() / 1000)

      // nbf === exp
      const equalWindow = issuer.issueCustomToken({
        claims: { sub: 'user:m1-eq', nbf: nowSec + 100, exp: nowSec + 100 },
      })
      const eqRes = verifier.verify(equalWindow)
      expect(eqRes.ok).toBe(false)
      if (!eqRes.ok) expect(eqRes.reasonCode).toBe('INVALID_CLAIMS')

      // nbf > exp
      const invertedNbf = issuer.issueCustomToken({
        claims: { sub: 'user:m1-inv', nbf: nowSec + 200, exp: nowSec + 100 },
      })
      const invRes = verifier.verify(invertedNbf)
      expect(invRes.ok).toBe(false)
      if (!invRes.ok) expect(invRes.reasonCode).toBe('INVALID_CLAIMS')

      // iat > exp (with exp still valid within clock skew)
      const invertedIat = issuer.issueCustomToken({
        claims: { sub: 'user:m1-iat', iat: nowSec + 2, exp: nowSec + 1 },
      })
      const iatRes = verifier.verify(invertedIat)
      expect(iatRes.ok).toBe(false)
      if (!iatRes.ok) expect(iatRes.reasonCode).toBe('INVALID_CLAIMS')
    })

    it('rejects JWK keys with non-sig use or mismatched alg parameter (M4)', () => {
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [
              {
                kid: 'k-enc',
                alg: 'EdDSA',
                publicKey: { ...issuer.publicJwk, use: 'enc' },
              },
            ],
          }),
      ).toThrow(TokenVerifierConfigError)

      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [
              {
                kid: 'k-wrong-alg',
                alg: 'EdDSA',
                publicKey: { ...issuer.publicJwk, alg: 'RS256' },
              },
            ],
          }),
      ).toThrow(TokenVerifierConfigError)

      // Valid use: 'sig' and matching alg: 'EdDSA' succeeds
      expect(
        () =>
          new LocalAsymmetricTokenVerifier({
            issuer: issuer.issuer,
            audience: issuer.audience,
            keys: [
              {
                kid: 'k-sig-ok',
                alg: 'EdDSA',
                publicKey: { ...issuer.publicJwk, use: 'sig', alg: 'EdDSA' },
              },
            ],
          }),
      ).not.toThrow()
    })

    it('validates claims.sub in standalone PrincipalNormalizer and rejects cross-issuer act.iss (M3, M5)', () => {
      const exp = Math.floor(fixedNow.getTime() / 1000) + 300

      // M3: standalone normalizer rejects malformed sub
      for (const badSub of ['', '   ', ' user:pad', 'user:bad\nchar']) {
        const res = normalizer.normalize({
          iss: issuer.issuer,
          sub: badSub,
          aud: [issuer.audience],
          exp,
          raw: { azp: issuer.userClientId },
        })
        expect(res.ok).toBe(false)
        if (!res.ok) expect(res.reasonCode).toBe('INVALID_CANONICAL_PRINCIPAL')
      }

      // M5: cross-issuer act.iss rejected; matching act.iss accepted
      const crossIssuerRes = normalizer.normalize({
        iss: issuer.issuer,
        sub: 'agent:cross-iss-1',
        aud: [issuer.audience],
        exp,
        raw: {
          azp: issuer.agentClientId,
          actor_attribution: 'delegated',
          act: { sub: 'user:owner-1', iss: 'https://other-idp.example/realms/x' },
        },
      })
      expect(crossIssuerRes.ok).toBe(false)
      if (!crossIssuerRes.ok) expect(crossIssuerRes.reasonCode).toBe('MALFORMED_DELEGATION_CLAIM')

      const sameIssuerRes = normalizer.normalize({
        iss: issuer.issuer,
        sub: 'agent:same-iss-1',
        aud: [issuer.audience],
        exp,
        raw: {
          azp: issuer.agentClientId,
          actor_attribution: 'delegated',
          act: { sub: 'user:owner-1', iss: issuer.issuer },
        },
      })
      expect(sameIssuerRes.ok).toBe(true)
    })

    it('rejects prototype keys passed into test-issuer extraClaims (B3)', () => {
      const badExtra = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>
      expect(() =>
        issuer.issueUserToken({
          sub: 'user:proto-extra',
          extraClaims: badExtra,
        }),
      ).toThrow('forbidden prototype keys')
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    })
  })
})
