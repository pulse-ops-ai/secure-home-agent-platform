# Design: governance-state-substrate

Current governance state is not authored here. Use [the canonical registry](../../../governance/state.json),
[its generated projection](../../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Normative requirements, scenarios and source-era review records below retain
their contract or historical meaning; they are not independent live-state answers.
Registry data grants no implementation or runtime authority.

> This design defines implementation contracts, not current governance status.
> Historical bridge/source records below retain their original epoch; use
> canonical governance for live lifecycle, question and program answers.
> An external task contract, not this design, authorizes execution.

Technical design for the ADR-0021 governance-state substrate, partially refined
by ADR-0023/ADR-0024. This artifact defines **how** accepted behavior is
implemented; it grants no implementation authority. The exact-S instruction in tasks.md records its historical preparation epoch.

The historical PR #125 genesis amendment was limited to D6.5–D6.6c and their prerequisite,
schema, digest, proof, and task references. It preserves the outer
`genesisCompletion` envelope
and D3.2a member canonicalization. Authority is issue #106 comment
[#5651203973](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5651203973);
PR #124 then remained frozen pending independent review and a separate
implementation authorization refresh. This was a clarification of ADR-0021 §3D.1 and §7a,
not an ADR change.

The historical owner supplement
[#5653176749](https://github.com/pulse-ops-ai/secure-home-agent-platform/issues/106#issuecomment-5653176749)
authorizes only planning of D6.5's separately merged archive prerequisite.
It authorizes no archive move and no PR #124 reconciliation or resumption.

> **Revised by owner-authorized `MAN-G02` pre-production amendment** — for
> Secure Home's current personal, single-owner, pre-production posture,
> `MAN-G02` is amended from mandatory technical credential separation /
> owner-only merge isolation to an explicit single-owner procedural approval
> and merge-control model with explicit owner acceptance of residual
> developer-credential risk. Existing branch/ruleset protections, required
> checks, provenance protections, `MAN-G01`, `MAN-G03`, independent technical
> review, activation freshness, base equality, and full post-attestation CI
> remain unchanged. Stronger technical credential separation is retained as a
> future security enhancement to reconsider before multi-user, commercial, or
> higher-risk deployment.
>
> **Revised again after review 5058723445** — node replacement is **specified**
> rather than refused, because refusing it contradicted accepted ADR-0021;
> withdrawal gets real schema fields; and PR-3's commit structure makes
> activation atomic at the Git-revision level, not only at the PR level.
>
> **Revised after review 5058683298** — the activation order is made
> possible, the envelope digest binds tuples in the central table too, node
> replacement was refused in v1 (**superseded — see the note above**), the
> withdrawal protocol is defined, and manual
> provenance is generalised to every attestation class.
>
> **Revised after the `2d04d3d` review** — attestation authorship is a
> manual gate rather than a machine claim the offline checker cannot make, the
> real genesis ceremony moves to PR-3 where the activation identity exists, and
> the envelope's member collection is classified like every other collection.
>
> **Revised after review 5058893761** — replacement closure is evaluated over
> current identities while historical references remain immutable; replacement
> digests bind complete old/new semantic identities; replacement logic belongs
> to the shared model; and activation has an executable independent-merge
> control (`MAN-G02`).
>
> **Revised after review 5059134998** — post-genesis runner-node introduction
> is closed to unlinked identities; pre-change replacement currentness and
> first-appearance legality are assigned to the two-revision model; PR-3 adds
> an activation-base freshness fence; and the staging/freeze tasks validate a
> closed seam without broad subtree authority.

> **Revised after review 5059408696** — freshness extraction, comparison,
> candidate identity, and digest proof move to PR-2; final merge requires
> activation-base equality; candidate and activation-intent deletions gain
> exact authoring owners; withdrawal succession is pairwise PR-2 proof; and
> replacement fork wording is made direct.
>
> **Revised after review 5058507190** — the human genesis ceremony, the
> two new digests in the central table, the gate record's missing fields, and an
> inventory table whose every row is one of the five closed dispositions.
>
> **Revised after review 5058244198** — `runner/L1` leaves the active
> readiness graph, the genesis completion envelope gets a computable preimage
> and a schema location, v1 declares no generic reactivation, and the consumer
> inventory's counts become one derived number instead of two contradictory
> ones.
>
> **Revised after review 5058112067** — canonical namespaced identifiers,
> L1's real identity, a genesis completion envelope for historical `Complete`
> landings, a conditional external-index handoff, and a corrected consumer
> inventory whose numbers are generated rather than copied.
>
> **Revised after review 5056996739.** The first version built the machinery
> incrementally and landed `governance/state.json` at its canonical path four
> landings before the prose copies were deleted. That is the coequal-authority
> defect the proposal itself prohibits: nothing makes a file at the canonical
> authoritative path non-authoritative, and calling it "inert" does not make it
> so. The sequence below builds everything first and makes the canonical
> registry's **first appearance** an atomic activation.

---

## D1. Component architecture and the single semantic owner

```text
                    governance/state.json          (authored authority)
                              │
                              ▼
                    ┌───────────────────┐
                    │  model/evaluator  │  ← THE SOLE SEMANTIC OWNER
                    │  parse · validate │
                    │  derive · explain │
                    └───────────────────┘
                      │     │     │     │
        ┌─────────────┘     │     │     └─────────────┐
        ▼                   ▼     ▼                   ▼
  current checker    history checker   renderer      query
  (one revision)     (two revisions)   (projections) (explain)
                            │
                            ▼
                repository observation adapters
                (bytes and tree entries only, no rules)
```

**D1.1 — One implementation of every rule.** The model owns parsing,
canonicalization, schema closure, semantic-identity and transition-digest
computation, lifecycle legality, replacement-graph validation, current-identity
derivation, transitive replacement-closure validation, predicate evaluation,
readiness derivation, explanation, and the pairwise history rules that prove
base currentness and legal post-genesis first appearance. The four entry points are thin: they
select inputs, call the model, and format output. A validator, renderer, query
command, or test that re-implements a predicate or replacement rule is a second
rule authority and a defect.

**D1.2 — Repository adapters carry no rules.** The Git-history adapter resolves
an explicit revision to file bytes. The Git-tree observation adapter resolves a
local commit and returns recursively enumerated paths, entry modes, and blob
bytes for a requested scope. Neither adapter interprets content or decides
whether an identity, archive, lifecycle, or association is valid. History and
archive semantics live in the model, which receives the observations.

**D1.3 — Tests consume the model.** `tests/test_governance_state.py` exercises
the real entry points over real fixtures. Independent re-derivation is a
deliberate proof technique, never the mechanism under test.

### Responsibilities

| Component | Owns | Must not |
| --- | --- | --- |
| `model` (shared) | canonical parse, schema closure, semantic identities and digests, lifecycle legality, replacement graph and transitive closure, current-identity derivation, predicates, readiness, explanations | read Git, write files, format human output, reach the network |
| `check-governance-state.mjs` | select current revision, request rules-free repository observations, invoke model, report | implement any predicate or legality rule |
| `check-governance-history.mjs` | select explicit base, invoke adapter for bytes, invoke the model for two-state comparison | infer a base; become the replacement or lifecycle rule authority |
| `git history adapter` | explicit revision → bytes | interpret content or apply governance rules |
| `git-tree observation adapter` | local commit and scope → tree paths, entry modes, and blob bytes | classify entries, validate package identity, or decide association |
| `render-governance-state.mjs` | deterministic projection; registered targets/markers; `--check` vs write | derive anything the model does not; edit unregistered files |
| `query-governance-state.mjs` | read-only explanation, human and JSON forms | return `AUTHORIZED`; collapse axes; mutate state |

---

## D2. Conceptual registry schema and closed vocabularies

Field spelling may be refined during implementation within ADR-0021 §3's decided
ownership and semantics. The shape:

```json
{
  "schemaVersion": 1,
  "adrs": [
    {
      "id": "ADR-0020",
      "path": "docs/decisions/ADR-0020-place-runner-control-by-workload-class.md",
      "title": "Place runner-control by workload class",
      "lifecycle": "Proposed",
      "proposedOn": "2026-08-24",
      "resolves": ["U4"],
      "supersedes": [],
      "acceptance": null
    }
  ],
  "questions": [
    { "id": "U4", "anchor": "docs/architecture/unresolved-decisions.md#u4", "title": "…", "severity": "medium" }
  ],
  "gates": [
    {
      "id": "runner/GATE-U4",
      "kind": "gate",
      "predicate": { "name": "exactly-one-current-accepted-resolver", "question": "U4" },
      "authorityAnchor": { "type": "github-issue", "repository": "pulse-ops-ai/secure-home-agent-platform", "number": 9 },
      "sources": ["docs/decisions/ADR-0021-establish-machine-readable-governance-state.md#3c"],
      "replaces": null,
      "replacement": null
    }
  ],
  "landings": [
    {
      "id": "runner/L9",
      "kind": "implementation-landing",
      "requires": ["runner/L8", "runner/GATE-U4"],
      "authorityAnchor": { "type": "github-issue", "repository": "pulse-ops-ai/secure-home-agent-platform", "number": 57 },
      "replaces": null,
      "replacement": null,
      "delivery": {
        "lifecycle": "Planned",
        "completionPolicy": "reviewed-delivery-v1",
        "completion": null,
        "withdrawal": null
      }
    }
  ],
  "externalReferences": [],
  "attestations": {
    "genesis": {},
    "genesisCompletion": {
      "envelopeDigest": "…",
      "members": [{ "landingId": "runner/L2", "digest": "…" }],
      "actor": "…",
      "at": "…",
      "outcome": "attested",
      "authority": { "type": "github-issue", "number": 106 }
    }
  }
}
```

`replaces` and `replacement` are paired transition fields on both gate and
landing records. Ordinary records carry both as `null`; a replacement record
carries both as non-null values. A one-sided pair is invalid. The replacement
object is closed as `{ "digest": "…", "attestation": { } }`; its digest and
attestation are defined in D3.3 and D5a.1. A gate has no delivery object, while
a replacement landing has the ordinary landing delivery object initialized by
D5a.1.

Completion policy is selected when a landing identity is introduced, independently
of its current delivery lifecycle. An `implementation-landing` carries
`reviewed-delivery-v1`; a `spike-landing` carries
`reviewed-spike-evidence-v1`; and a `gate` carries no delivery object or policy.
The selected policy is unchanged while a landing is `Planned`, `InProgress`,
`Complete`, or `Withdrawn`. `completion` and `withdrawal` are both `null` while
the landing is `Planned` or `InProgress`; exactly the lifecycle-appropriate
evidence is present for a terminal landing. A replacement landing therefore
starts `Planned` with its kind-selected policy already present.

**Absent by construction** — derived, and an unknown field if authored:
accepted counts and ranges; `isCurrent`, `isImmutable`, `resolvesU4`;
`question.resolved`; `gate.satisfied`; `landing.blockedOn`;
`prerequisiteReadiness`; any `authorized` field.

### D2.1 Closed vocabularies — all enumerated for v1

| Vocabulary | v1 values |
| --- | --- |
| ADR lifecycle | `Proposed`, `Accepted`, `Superseded`, `Rejected` |
| Delivery lifecycle | `Planned`, `InProgress`, `Complete`, `Withdrawn` |
| Completion policy | `reviewed-delivery-v1`, `reviewed-spike-evidence-v1` |
| Landing policy assignment | `implementation-landing` → `reviewed-delivery-v1`; `spike-landing` → `reviewed-spike-evidence-v1`; `gate` → no delivery policy |
| **Gate predicate** | **`exactly-one-current-accepted-resolver`** — the only v1 predicate |
| **Node kind** | **`implementation-landing`, `spike-landing`, `gate`** |
| Identity class | `local-git-commit`, `external-git-commit`, `content-sha256` |
| Anchor type | `github-issue`, `github-pull-request`, `task-contract` |
| Question severity | `critical`, `high`, `medium` |
| Readiness | `Ready`, `NotReady` |
| Authorization assessment | `PREREQUISITES_NOT_READY`, `AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION` |

`AUTHORIZED` is absent from the last vocabulary by construction.

**One predicate is sufficient for v1.** Both existing gates — GATE-U4 and
GATE-U6 — are resolver gates over a question. Adding a predicate name is a
reviewed schema-version change, not an implementation liberty, because
predicates are identity-bearing rule inputs (ADR-0021 §3 D.1).

### D2.2 Program-node identifiers are namespaced, and the namespace is the identity

Every program node identifier is **namespaced**, byte-for-byte, everywhere:

```text
runner/L2 … runner/L10        runner/GATE-U6        runner/GATE-U4
```

The namespace is not decoration. A second governed program may one day
introduce its own `L8` or `GATE-U4`, and a closed graph cannot resolve a
collision by inference.

The bare form is therefore **not an alias**. `L8` is an unregistered identifier
and a dangling reference: the checker fails rather than resolving it to
`runner/L8`. This spelling is used identically in registry entity ids,
prerequisite references, source-manifest rows, query arguments, generated
projections, fixtures, hostile mutations, and the later ADR-0020 transition.

Decision identifiers (`ADR-0020`) and question identifiers (`U4`) are already
globally unique within their own collections and are not namespaced.

**D2.2a — The post-genesis runner node set is closed.** Genesis establishes the
complete v1 set of runner node concepts. After genesis, a gate or landing ID
may first appear only as a new identity replacing an existing node: it must
carry the paired `replaces` / `replacement` fields, preserve `kind`, and carry
a valid replacement digest and attestation. An ordinary first appearance with
no replacement relationship is refused, even if the target snapshot is
otherwise valid. A genuinely new conceptual runner node requires a later
schema-version decision or ADR and is not supported by v1.

The shared model validates the target-state manifestations — replacement shape,
digest and attestation validity, kind and policy compatibility, acyclicity,
fork freedom, and final currentness defined as **no node directly naming the
identity in `replaces`**; target-state dependent closure, current references,
and historical-reference preservation. The pairwise model/history
path proves that a first appearance is post-genesis, that its target was
current in the base, and that the identity, relationship, digest, and
attestation arrived together. Neither fact is inferred from a target snapshot
alone.

### D2.3 Severity is in v1, authored, and deliberately rule-free

Severity **is** included as an authored primitive on the question record, and is
explicitly:

- **non-rule-bearing** — no predicate, readiness derivation, or gate may consume
  it, and the model must not branch on it;
- **not identity-bearing** — it is not part of a gate or landing semantic
  identity under §3 D.1, so it is ordinarily editable by a reviewed change;
- **included in `primitiveDigest`** and bound by the genesis attestation,
  because it is a primitive record field;
- **rendered** into the unresolved-decision projection, which is why it must be
  authored rather than excluded: a generated table cannot render a value the
  registry does not hold.

History treats severity as ordinary mutable data: changing it is legal and
requires no attestation. This is decided here, not deferred, because the choice
changes the closed schema, canonical bytes, `primitiveDigest`, the genesis
attestation, history rules, and the projection.

---

## D3. Canonicalization, collections, and digest preimages

**D3.1 — Canonical form.** UTF-8, LF, two-space indent, object keys in a defined
order, no trailing whitespace, one trailing newline, no non-finite numbers, no
duplicate keys. The parser is a **strict reader**, not host `JSON.parse`: it
rejects duplicate keys *before* object construction. `state.json` must equal its
own canonical serialization byte for byte.

**D3.2 — Collection semantics.** Object-key order alone is insufficient: array
order changes bytes and therefore every digest. Each collection is classified,
and the classification is part of the schema:

| Collection class | Members | Canonical rule | Duplicates | Order meaning |
| --- | --- | --- | --- | --- |
| **Entity** | `adrs[]`, `questions[]`, `gates[]`, `landings[]`, `externalReferences[]` | sorted by stable id, ascending | **rejected** (duplicate identifier) | none |
| **Set-valued relationship** | `resolves[]`, `supersedes[]`, `requires[]`, `sources[]`, and identity `scope[]` (the canonical-path-set specialization) | sorted, ascending | **rejected** (duplicate member) | **none** — `["runner/GATE-U4","runner/L8"]` and its reverse are the same value and must produce identical bytes |
| **Sequence-valued** | reviewed ordering intent, where order is explicitly semantic | order preserved as authored | rejected | **semantic**, and therefore included in the identity-bearing preimage |
| **Entity set** | `attestations.genesisCompletion.members[]` and `archivedOpenSpec.members[]` | sorted by `landingId` or `path` ascending, respectively | **duplicate `landingId` or `path` rejected**; a duplicate `digest` across two landings is also rejected | **none** |
| **Evidence-identity set** | `policyEvidenceIdentities[]` and every policy-specific identity collection | sorted by canonical member bytes | duplicates rejected | **none** |

**D3.2a — The envelope's member collection, exactly.** It was previously called
a "canonically ordered, closed set" without saying what that meant, which left
two implementations free to produce different bytes for the same envelope —
weakening the digest that exists to protect the historical completion seed:

```text
attestations.genesisCompletion.members:
  class            entity set
  member shape     { landingId, digest }
  identity key     landingId
  canonical order  landingId ascending
  duplicates       duplicate landingId rejected;
                   the same digest under two landingIds rejected
  envelope preimage
                   the canonically ordered member TUPLES {landingId, digest},
                   not bare digest strings — so a digest cannot be silently
                   reassociated with a different landing
```

Every policy-specific evidence-identity collection is an **evidence-identity
set**: order carries no meaning, duplicates are rejected, and the canonical sort
is over member bytes.

Identity `scope[]` collections are not a sixth class: they are the existing
set-valued relationship class with its canonical-path-set specialization. Their
members are canonical repository-relative paths, sorted lexicographically,
duplicate-free, with no order meaning. `archivedOpenSpec.members[]` is instead
the existing entity-set class, keyed by its `path`; its member object also binds
the exact content digest. Every archive member and every identity scope is
therefore covered by the closed five-class taxonomy.

D6.6a's `historicalCompletions[]` uses the same entity-set class, keyed and
sorted by `landingId` with duplicate keys rejected. Its
`waivedMinimumArtifacts[]` uses the same set-valued class, with the closed
requirement-token vocabulary in D6.6a. Neither introduces a collection class
or changes the outer envelope's canonicalization.

A sequence-valued field exists only where ADR-0021 §3 D.1's "reviewed ordering
intent" applies. Every other array is a set: the canonical sort makes logically
equal states byte-equal, so `primitiveDigest`, `relationshipDigest`, the seed
identity, and every transition identity are stable under reordering.

**D3.3 — Digest classes.** Each is SHA-256 over a canonical serialization of a
defined preimage:

| Digest | Preimage |
| --- | --- |
| `contentDigest` | the exact bytes of a referenced artifact |
| `primitiveDigest` | all primitive records, **attestation envelopes excluded** |
| `relationshipDigest` | canonical relationship tuples (`resolves`, `supersedes`) |
| `transitionDigest` | `{schemaVersion, priorStateDigest\|null, targetPrimitiveDigest, subject, from, to, contentDigest, relationshipDigest}` |
| `completionDigest` | the canonical serialization of `{landingId, from, to, authorityAnchor: landing.authorityAnchor, completionPolicy: landing.delivery.completionPolicy, evidence: completion.evidence}`; the evidence branch is the complete closed policy-specific object from D4.4 |
| `archivedOpenSpec.bundleSha256` | the canonical serialization of `{schemaVersion, contract, changeId, activeRoot, archiveRoot, members}`, excluding `bundleSha256`, `reviewedIdentity`, and `archivedPackageIdentity` |
| `semanticIdentityDigest` | the complete labelled semantic identity of a gate or landing: `{schemaVersion, id, kind, predicate\|null, sources\|null, requires\|null, authorityAnchor\|null, completionPolicy\|null, reviewedOrderingIntent\|null}`; non-applicable fields are explicit `null`; delivery, replacement, attestations, and derived values are excluded |
| `replacementDigest` | `{schemaVersion, oldId, newId, oldSemanticIdentityDigest, newSemanticIdentityDigest}` |
| `seedDigest` / `relationshipEquivalenceDigest` | genesis registry, and the source-comparison tuples |
| `candidateFreezeIdentity` | canonical `{schemaVersion: 1, type: "governance-candidate-bundle", members: [the exact three candidate `{path, contentSha256}` tuples]}`; `bundleSha256` hashes that preimage without itself |
| `activationFreshnessDigest` | `{schemaVersion, candidateFreezeIdentity, activationBaseCommit, primitiveSourceTuples, relationshipTuples, localEvidenceIdentities, consumerInventory}` — the canonical comparison inputs for the pre-seam freshness result |
| `genesisAttestationDigest` | `{schemaVersion: 1, priorStateDigest: null, actor, at, outcome, authority, seedDigest, relationshipEquivalenceDigest, sourceSnapshotIdentity, candidateFreezeIdentity, activationBaseCommit, activationIdentity, externalIndexHandoff, activationFreshness}` — both the complete D7.6 handoff and its sibling activation identity are bound; the envelope's `digest` is excluded |
| `genesisHistoricalCompletionDigest` | the exact D6.6b genesis **observation** preimage: landing identity, **observed lifecycle only**, source snapshot, anchor, policy, scoped delivery, the complete policy evidence, and the historical package disposition (explicit `null` for a spike); **never** a prior lifecycle |
| `genesisCompletionEnvelopeDigest` | `SHA-256(` canonical ordered entity set of `{ landingId, genesisHistoricalCompletionDigest }` `)` — **tuples, not bare digests**, so a digest cannot be reassociated with another landing (D3.2a) |
| `withdrawalDigest` | `{schemaVersion, landingId, from, to: "Withdrawn", authorityAnchor, withdrawalEvidence}` — the symmetric protocol ADR-0021 §3D requires |

`completionDigest` covers a post-genesis **transition** and binds prior and
target lifecycle; `genesisHistoricalCompletionDigest` covers a genesis
**observation** and binds the observed lifecycle only, never a prior lifecycle.
The two are never interchangeable, and the
normative requirement scopes the ordinary preimage to post-genesis accordingly.

The stable post-genesis completion envelope stores `from` and `to` so the
current checker can recompute the transition preimage. Its `from` value is
`Planned` or `InProgress`, and its `to` value is exactly `Complete`. The digest
preimage takes `authorityAnchor` and `completionPolicy` from the landing record;
the `evidence.policy` value is a checked discriminator mirror, not a second
policy authority. The envelope's `attestation` is excluded from the preimage.

`semanticIdentityDigest` is computed from the complete, labelled identity
object, including unchanged fields and explicit nulls. For gates this includes
the canonical `sources` set as well as the predicate; for landings it includes
the applicable prerequisite, anchor, policy, and ordering inputs.
`replacementDigest` therefore binds both directions and every old/new value,
including source references, authority anchors and prerequisite sets. There is no `changedRuleInputs`
set whose omissions or unlabelled values an implementation must guess. Both
digests exclude the replacement envelope and its attestation from their own
preimages.

`candidateFreezeIdentity` is a closed content identity, not a label for a
candidate revision:

```json
{
  "schemaVersion": 1,
  "type": "governance-candidate-bundle",
  "members": [
    { "path": "tests/fixtures/governance/candidate/consumers.json", "contentSha256": "<64 lowercase hex>" },
    { "path": "tests/fixtures/governance/candidate/source-manifest.json", "contentSha256": "<64 lowercase hex>" },
    { "path": "tests/fixtures/governance/candidate/state.json", "contentSha256": "<64 lowercase hex>" }
  ],
  "bundleSha256": "<64 lowercase hex>"
}
```

The members are exactly the three listed paths, sorted lexicographically by
`path`, and each member digest is the SHA-256 of its exact bytes.
`bundleSha256` is the SHA-256 of the canonical serialization of the same
object with `bundleSha256` omitted. A commit name, label, or other
non-content identity cannot stand in for this value; changing candidate bytes
changes the freeze identity.

**D3.4 — Non-self-reference, stated precisely.** Every attestation is **excluded
from the preimage it attests**. Two consequences that must both be stated,
because the first version of this design asserted a property that contradicts
the second:

1. Changing any **preimage** field changes the corresponding transition,
   completion, or seed digest.
2. Changing the **attestation envelope** does **not** change the digest it
   attests — by construction. An unauthorized envelope change is caught by
   evidence validation and history immutability, **not** by a digest mismatch.

---

## D4. Identity verification and fail-closed behavior

| Identity class | Verification | Failure |
| --- | --- | --- |
| `local-git-commit` | object must exist in the checked-out repository; the selected tree or delivered bytes must match the identity's canonical `scope[]` | absent, incomplete, mismatched, or unscoped ⇒ **fail closed**, landing unsatisfied, report `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION` |
| `external-git-commit` | shape only; explicitly **not** offline proof of availability | never reported as locally proven |
| `content-sha256` | exactly one canonical repository-relative path is named in `scope[]`; recompute that path's exact bytes and compare to `value` | missing, multi-path, unscoped, or mismatched path ⇒ fail |
| anchor (`github-issue`, …) | shape and closed type only; never fetched | malformed ⇒ fail; well-formed ⇒ still no authorization |

**D4.1 — An unscoped commit is not proof.** A bare hash naming a landing does
not establish delivery.

**D4.2 — Offline is a property.** No network access. Live external
authorization is answered with `AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION`,
never guessed from a URL, number, or issue title.

**D4.3 — Issue open/closed state is never delivery evidence.** See D6.4: the
program index and its child issues are demonstrably stale relative to the
repository. They are anchors and mirrors, not proof.

### D4.4. Closed archived OpenSpec identity for reviewed delivery

For ordinary post-genesis completion, `reviewed-delivery-v1` and
`reviewed-spike-evidence-v1` use one stable completion envelope. Seeded Complete
landings use only D6.6b; the archive object itself is unchanged. The ordinary
envelope is a transition record, not a copy of the
landing's immutable rule inputs. Its exact fields are:

```json
{
  "from": "Planned",
  "to": "Complete",
  "digest": "<completionDigest>",
  "evidence": {
    "policy": "reviewed-delivery-v1",
    "deliveredIdentity": {
      "class": "local-git-commit",
      "value": "<local Git object id>",
      "scope": ["<repository-relative delivered path>"]
    },
    "archivedOpenSpec": {
      "schemaVersion": 1,
      "contract": "archived-openspec-change-v1",
      "changeId": "<canonical-change-id>",
      "activeRoot": "openspec/changes/<canonical-change-id>",
      "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
      "members": [
        {
          "path": "<relative-member-path>",
          "contentSha256": "<64 lowercase hex>"
        }
      ],
      "bundleSha256": "<64 lowercase hex>",
      "reviewedIdentity": {
        "class": "local-git-commit",
        "value": "<local Git object id>",
        "scope": [
          "openspec/changes/<canonical-change-id>/<relative-member-path>"
        ]
      },
      "archivedPackageIdentity": {
        "class": "local-git-commit",
        "value": "<local Git object id>",
        "scope": [
          "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>/<relative-member-path>"
        ]
      }
    }
  },
  "attestation": {
    "digest": "<completionDigest>",
    "actor": "<human actor>",
    "at": "<RFC 3339 time>",
    "outcome": "completed",
    "authority": {
      "type": "github-issue",
      "repository": "pulse-ops-ai/secure-home-agent-platform",
      "number": 106
    }
  }
}
```

The envelope has no optional fields. `from` is exactly `Planned` or `InProgress`
and `to` is exactly `Complete`; PR-2 proves that `from` equals the prior
revision's lifecycle. `digest` and `attestation.digest` must equal the
recomputed `completionDigest`. The preimage obtains `authorityAnchor` and
`completionPolicy` from the landing record, so neither is duplicated in the
envelope. The `evidence.policy` value is a required policy discriminator and a
checked mirror of `delivery.completionPolicy`, not an independent policy
authority. The attestation's `authority` identifies the human attestation
authority and is distinct from the landing's authority anchor.

For `reviewed-delivery-v1`, `evidence.deliveredIdentity` is a closed union of
`local-git-commit` and `content-sha256`. A local Git identity names an existing
commit and a nonempty canonical path set whose tree or delivered bytes match;
an artifact identity has class `content-sha256`, exactly one canonical path in
`scope[]`, and a value recomputed from that path's exact bytes. An
`external-git-commit` is opaque and cannot satisfy completion. Of the nested
identities, `archivedPackageIdentity` remains `local-git-commit` only — the
archive lands on the default branch by construction — while `reviewedIdentity`
is a closed union of `local-git-commit` and `content-sha256`, because the
reviewed snapshot is not guaranteed to survive delivery. D4.5 records why.

The complete `reviewed-spike-evidence-v1` evidence branch is:

```json
{
  "policy": "reviewed-spike-evidence-v1",
  "openSpecApplicability": "not-applicable",
  "mergedEvidencePullRequest": {
    "type": "github-pull-request",
    "repository": "pulse-ops-ai/secure-home-agent-platform",
    "number": 106
  },
  "mergedEvidenceIdentity": {
    "class": "local-git-commit",
    "value": "<local Git object id>",
    "scope": [
      "docs/spikes/<canonical-spike-id>/<relative-evidence-path>"
    ]
  },
  "evidenceRoot": "docs/spikes/<canonical-spike-id>",
  "evidenceManifestIdentity": {
    "class": "content-sha256",
    "value": "<64 lowercase hex>",
    "scope": ["docs/spikes/<canonical-spike-id>/MANIFEST.sha256"]
  },
  "findingsIdentity": {
    "class": "content-sha256",
    "value": "<64 lowercase hex>",
    "scope": [
      "docs/spikes/<canonical-spike-id>/<findings-file>"
    ]
  }
}
```

This branch has no optional fields. `openSpecApplicability` is mandatory and
has exactly the one v1 value `not-applicable`; omission, aliases, `null`,
booleans, or any other string fail closed. The branch has no
`archivedOpenSpec`, `deliveredIdentity`, `deliveredScope`, or nested attestation
member. The landing's typed `authorityAnchor` is the required authority issue;
it is not copied into the evidence branch. `mergedEvidencePullRequest` is
supporting external provenance, not offline proof. Its local merged commit,
complete evidence-root scope, manifest bytes, findings bytes, and the envelope
attestation are all required. An arbitrary issue and PR pair cannot satisfy
this branch. A retrospective archive cannot replace the explicit no-OpenSpec
applicability fact. Unknown fields, aliases, and fields from another policy are
refused. Because the completion preimage includes the complete evidence branch,
the explicit applicability value participates in `completionDigest`.

The nested `archivedOpenSpec` object is a complete identity of the archived
child change; it is not a union of arbitrary content identities and it is not
satisfied by naming one convenient file:

```json
{
  "schemaVersion": 1,
  "contract": "archived-openspec-change-v1",
  "changeId": "<canonical-change-id>",
  "activeRoot": "openspec/changes/<canonical-change-id>",
  "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
  "members": [
    {
      "path": "<relative-member-path>",
      "contentSha256": "<64 lowercase hex>"
    }
  ],
  "bundleSha256": "<64 lowercase hex>",
  "reviewedIdentity": {
    "class": "local-git-commit",
    "value": "<local Git object id>",
    "scope": [
      "openspec/changes/<canonical-change-id>/<relative-member-path>"
    ]
  },
  "archivedPackageIdentity": {
    "class": "local-git-commit",
    "value": "<local Git object id>",
    "scope": [
      "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>/<relative-member-path>"
    ]
  }
}
```

The field names, nesting, and `contract` value above are the closed v1 shape.
`changeId` matches `[a-z0-9]+(?:-[a-z0-9]+)*`, with no leading, trailing, or
repeated hyphen. `activeRoot` SHALL be exactly
`openspec/changes/<changeId>`. `archiveRoot` SHALL be exactly
`openspec/changes/archive/YYYY-MM-DD-<changeId>`, where the date is a valid
calendar date and the final path component's suffix is exactly the same
canonical `changeId`. The active root is the package location in the reviewed
active-change commit; it is not an acceptable substitute for the archive root
in the current snapshot. An ADR, README, arbitrary file, archive subfile,
archive root not corresponding to the declared change ID, active non-archived
completion, or archive whose declared ID does not match its root is refused.

`members` is the complete recursively enumerated set of regular, tracked,
non-symlink files in the reviewed active package and the archived package. For
ordinary post-genesis `reviewed-delivery-v1`, the package must contain
`.openspec.yaml`, `proposal.md`, `design.md`, `assurance.md`, `tasks.md`, and at
least one `specs/**/spec.md` file. Those required artifacts, together with
every other tracked regular file under the package root, are the complete
membership set; a correctly named package containing only arbitrary files or
only a README is refused. Every required and additional member must be present
in the reviewed-package observation, the archived-package snapshot, the current
archive, and `members[]`, with identical bytes and Git mode `100644`. Each
member `path` is relative to `activeRoot`; the corresponding archive path is
the same relative suffix under `archiveRoot`. Members are sorted
lexicographically by canonical relative path, have no duplicate paths, and must
account for every file in each observed tree: the reviewed active tree where the
reviewed identity is commit-backed, the archive tree named by
`archivedPackageIdentity`, and the current checkout's archive root. A missing,
extra, or unmanifested file is a refusal. Historical genesis may use only its
explicit D6.6a human disposition for an older package shape; D6.6a enumerates
the only waived requirements and the retained proof by reviewed-identity form.
That disposition is not a generic post-genesis fallback. Member paths are
nonempty relative paths:
absolute paths, traversal, empty segments, `.` or `..` components, and symlinks
at any ancestor or final member are refused. Each `contentSha256` is recomputed
over the exact bytes after real-path containment has been established. Every
member in each tree must have Git mode `100644`; symlink, gitlink, executable,
and every other non-`100644` mode is refused. The mode is a fixed validity
constraint rather than a separately serialized member field.

Stage exclusivity is required in addition to membership equality, wherever a
snapshot exists to observe. At a commit-backed `reviewedIdentity`, `activeRoot`
must exist with the complete required package and `archiveRoot` must be absent,
and its value must differ from `archivedPackageIdentity`. At
`archivedPackageIdentity`, `archiveRoot` must exist with the complete package
and `activeRoot` must be absent. The current snapshot must likewise contain only
the complete `archiveRoot` package and no `activeRoot`. A content-backed
`reviewedIdentity` names no snapshot, so no reviewed-stage rule applies to it.
These are snapshot-shape rules only; they make no chronology or
first-introduction claim.

The required membership proof is exact, and its first term depends on the
reviewed identity's form: (1) the reviewed-package observation — the complete
reviewed active-package tree at a commit-backed `reviewedIdentity`, or the
review-witness comparison for a content-backed one — (2) the complete current
archive-root tree, and (3) the declared `members` set and bytes must be equal
after the active-to-archive path normalization above. The
`archivedPackageIdentity` commit is an additional snapshot observation: its
complete archive-root tree must match the current archive tree and the same
member bytes. Thus a file added to the current archive, omitted from the
manifest, or absent from either reviewed tree cannot be hidden by a partial
declaration.

`bundleSha256` is SHA-256 over the canonical serialization of exactly this
object, with `bundleSha256`, `reviewedIdentity`, and `archivedPackageIdentity`
excluded from the preimage:

```json
{
  "schemaVersion": 1,
  "contract": "archived-openspec-change-v1",
  "changeId": "<canonical-change-id>",
  "activeRoot": "openspec/changes/<canonical-change-id>",
  "archiveRoot": "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>",
  "members": [
    {
      "path": "<relative-member-path>",
      "contentSha256": "<64 lowercase hex>"
    }
  ]
}
```

The canonical serializer uses D3.1 and D3.2 rules. Thus changing the change
ID, archive root, any member path, or any member digest changes the bundle
identity, even when the underlying file bytes are unchanged. The production
implementation must include a literal preimage, serialized bytes, expected
SHA-256, and independently re-derived golden vector for this class; tests
must mutate each of those four identity-bearing inputs.

`reviewedIdentity` and `archivedPackageIdentity` are separate supporting
provenance, not part of `bundleSha256`. For an ordinary post-genesis
`reviewed-delivery-v1` completion, `archivedPackageIdentity` has the only
permitted class `local-git-commit` and `reviewedIdentity` is a closed union of
`local-git-commit` and `content-sha256`. Every commit-classed nested identity
must exist AND be reachable from the current `HEAD`; object presence alone is
not durability, because a commit fetched through a pull-request or branch ref
may vanish. A commit-backed `reviewedIdentity` names the commit whose complete
active package is reviewed, its active root must be present, its archive root
must be absent, its scoped tree must match the member paths and bytes after
normalization, and its value must differ from `archivedPackageIdentity`. A
content-backed `reviewedIdentity` is the SHA-256 of exactly one member — the
accepted review artifact — whose machine-readable `preimplementation-review-v2`
block supplies the review-time paths and digests that are compared against the
archived planning members. It asserts no snapshot stage.
`archivedPackageIdentity` names a different commit whose complete archived
package is locally observable; its archive root must be present, its active root
must be absent, and its scoped tree must match the current archive tree and the
same member bytes. It does not claim that the archive first appeared in that
commit. An `external-git-commit`, missing object, incomplete scope, wrong-stage
root presence, or byte mismatch is not local proof and fails closed. The Git-tree
adapter supplies root presence/absence and tree observations; the shared model
owns these stage rules. These checks prove repository bytes and scope, not that
a human reviewer authenticated either commit. A commit is supporting
provenance, not the landing's authority issue or an unrelated parent commit.

The completion preimage binds `landingId`, prior and target lifecycle,
`landing.authorityAnchor`, `landing.delivery.completionPolicy`, and the
complete policy-specific `evidence` object, including the delivered identity
and the complete `archivedOpenSpec` object. It does not serialize duplicate
top-level policy, anchor, or delivered-scope fields. The attestation binds that
digest. The checker verifies the policy-specific shape, both roots, complete
membership, exact bytes, both scoped identities, mode constraints, and digest
binding; it does not infer semantic ownership from a filename, archive prose,
issue text, or an unstructured marker. Whether this valid archive is
conceptually the child change for this landing is part of the human completion
attestation (`MAN-G03`), not a machine-decidable fact in v1. Existing
historical archives do not need to be rewritten merely to add a stronger
archive-internal marker.

The bounded machine-refusal corpus includes a valid whole archive; an arbitrary-
only correctly named package missing the minimum OpenSpec structure; an ADR,
README, single archive subfile, active change, path-invalid or mismatched
ID/root archive, partial, duplicate, missing, or extra member; a member-byte,
bundle, reviewed-identity, or archived-package-identity mismatch; reused
snapshot identity; active/archive roots coexisting at the reviewed snapshot;
an active root surviving in the archived snapshot or current checkout; missing
or opaque provenance; delivered-scope or anchor mismatch; an omitted, aliased,
null, boolean, or non-`not-applicable` spike `openSpecApplicability`; a changed
landing or archive association whose completion preimage and attestation were
not recomputed; a retrospective archive lacking the required reviewed
active-package and archived-package snapshot identities; a genesis disposition
supplied to ordinary completion; and symlink or traversal paths. A recomputed
bundle does not turn a semantically unrelated but mechanically valid archive
into machine-proven landing evidence: `MAN-G03` requires the human
attestation to establish that association.

### D4.5. Governance convergence: what the first governed delivery proved

D4.4 was written before any change had been delivered under this contract. The
TypeScript 7 / lint-engine programme (PRs #120–#123) is the first end-to-end
governed delivery in this repository, and it is used here as an empirical test
of D4.4 rather than as an authority that amends ADR-0021. Three of its findings
change this contract; the rest do not, and are recorded as out of scope so a
later reader does not re-litigate them.

**Reviewed identity cannot be topology-bound.** D4.4 required both nested
identities to be `local-git-commit`. The delivery was squash-merged, which
replaced the reviewed commits with one commit whose parent predates them, and
the feature branch was deleted on merge. The reviewed OBJECT then existed only
behind `refs/pull/<n>/head` — an ephemeral ref — while the reviewed BYTES were
untouched, because archiving relocates members without editing them: the whole
package moved with every file detected as a 100 %-similarity rename.

Worse than unprovable, the rule was satisfiable by accident. The stage rule asks
for a snapshot with the active root present and the archive root absent, and
every pre-archive commit on the default branch exhibits that. A mechanically
valid, semantically wrong commit would have passed the machine checks and left
`MAN-G03` carrying the entire binding.

`bundleSha256` already binds `changeId`, both roots, every member path, and
every member digest, so the reviewed content identity was never actually
missing. The correction is therefore small: `reviewedIdentity` accepts
`content-sha256` as well as `local-git-commit` — both are ADR-0021 §7a classes,
and §D.1 already says a delivered identity may be a commit **or** an artifact —
and the unavailable-object case takes the outcome ADR-0021 §D.1 already
prescribes, `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`, rather than being
treated as an invalid delivery. `archivedPackageIdentity` stays
`local-git-commit`: the archive lands on the default branch by construction, so
its stage is always locally observable.

PR #121 restored the reviewed ancestry as a second parent, and a durable
provenance branch was pushed. Both were the right response to a live incident.
Neither becomes a requirement of this contract — a delivery that is provable
only because someone repaired history afterwards is not a delivery this contract
should have accepted.

**Reviewed planning and execution progress are separate authorities.** The
delivery finished with `tasks.md` at 0/79 checked and the implementation
complete, and that was correct: reviewed planning bytes were frozen through
implementation, and completion was carried by evidence. ADR-0021 already splits
these — §2.1 makes an archived change an immutable normative record, §3.D makes
`delivery.lifecycle` the mutable authority — so this contract only has to say so
without ambiguity, and must not invent a second progress authority. The
checkbox set is inside `bundleSha256`; changing it after pinning is drift, and
reading it to decide completion is a derivation this registry does not perform.

**Proof must distinguish satisfaction from vacuity.** The programme produced
several green results that examined nothing: a comparison window whose supplied
base resolved to the revision under test, and a required subject set that was
silently empty. ADR-0021 already refuses the second of these in general terms —
§2.3 forbids deriving from a missing input, §8 forbids interpreting malformed
input as an empty registry, §9 forbids falling back to an inferred base and
names the wrong-revision comparison "a false green". What this contract adds is
the completion-evidence face of the same rule, and nothing more: a required
member set that resolves empty is refused, and non-applicability is an authored
typed fact — the shape `reviewed-spike-evidence-v1` already uses for
`openSpecApplicability` — never an inference from absence.

**Deliberately not in this contract.** The programme also produced lessons that
belong above the substrate, and adding them here would widen a registry of
primitive facts into a policy engine:

| Lesson | Disposition |
| --- | --- |
| A verifier defect blocks a candidate only when it can plausibly cause false acceptance of a requirement applicable to that candidate | Governance policy above the substrate. `state.json` records completion facts and evidence identity; it does not adjudicate finding severity. No `P1`/`P2`/`P3` vocabulary. |
| Risk tiers and proof budgets — routine / architectural / trust-critical | Later governance policy. The substrate already supports it: a landing names a `completionPolicy` identity, and a future ADR may add a policy whose evidence requirements encode a tier. Hardcoding a tier vocabulary now would fix a policy decision this ADR did not make. |
| Lifecycle choreography automation | Mixed, and mostly already placed. Delivery lifecycle and completion evidence are authored primitives; prerequisite readiness and blockers are derived; review-epoch transitions, base freshness, merge continuity, archive readiness and canonical spec sync stay owned by their existing authorities and are referenced, not copied. A derived fact is not stored merely because people want to read it. |

None of these requires an ADR change, and none is added to this change.

### D4.6. Two reviewed-identity forms, and what makes each durable

D4.5 opened `reviewedIdentity` to `content-sha256` without saying what bytes
that digest covers. A generic `content-sha256` is the exact SHA-256 of ONE
canonical repository-relative path, and a reviewed OpenSpec package is many
files, so the mapping had to be closed rather than left to the implementation.
It is closed WITHOUT redefining the class: the single path is the package's
accepted review artifact.

**Why the review artifact is the right single file.** It is the only member that
is itself review-time evidence. Its `openspec-review-gate` block — contract
`preimplementation-review-v2`, the repository's existing shape — records
`reviewed_commit`, `review_epoch`, `scope_id`, `verdict`, and a
`reviewed_artifacts[]` list of every artifact the reviewer read with its exact
review-time SHA-256. Those digests were authored when the review happened. The
artifact then travels into the archive as an ordinary member, so its bytes are
bound by its own member digest and by `bundleSha256`: it cannot be fabricated at
completion time without changing the bundle.

That distinction is the point. `bundleSha256` is computed at completion over the
delivered package; it proves what was delivered, never that those bytes were
independently reviewed. The review witness is the only artifact in this contract
that carries a claim made BEFORE the delivery existed, so it is what the content
form rests on.

**It works on the real delivery.** Checked against the archived TypeScript 7
change: the nine `reviewed_artifacts` EQUAL the nine-member planning projection,
and all nine digests match the archived bytes exactly. That planning projection
is a proper subset of the fourteen-member archive; the five additional archive
members — `README.md`, the review artifact itself, and three historical
`reviews/**` rounds — are valid non-planning members, neither expected in the
manifest nor a refusal. The normative rule is equality against the planning
projection, stated in D4.6; the containment here is between the projection and
the archive, not between the manifest and the projection.

**Durability is reachability, not object presence.** ADR-0021 §7a says a
`local-git-commit` is "locally verifiable only when its object exists in the
checked-out repository". Object existence turned out to be too weak for a nested
provenance identity: `git fetch origin refs/pull/<n>/head` puts a commit in the
object store that no branch or tag keeps alive, and it can be pruned. So both
commit-classed nested identities must additionally be reachable from the current
`HEAD`. That is a property of history, not of a name — no branch name appears in
the test — and it is exactly the refusal the "provable only by an ephemeral ref"
rule needs in order to be executable rather than aspirational.

Reachability is also the whole justification for `archivedPackageIdentity`
staying commit-only. The archived package lands on the default branch by
construction, so it is always in durable current history; the reviewed snapshot
is not. The asymmetry is that fact, not a preference, and making the two
symmetric for tidiness would either weaken the archive side or add an unused
alternative to it.

**One semantic owner for the review record.** `preimplementation-review-v2` is a
contract this repository already defines and enforces, in
`scripts/openspec-review-gate.mjs`, which owns the contract/schema/rubric
identity, the acceptance verdict and finding-count rules, the placeholder and
instant checks, the artifact-entry shape, and `planningPaths()` — the planning
projection itself. The governance model CONSUMES that owner; PR-1 reuses a
shared validator or an equivalent single owner rather than keeping a second,
diverging copy of those rules. The contract string is the schema-version
discriminator for this use, so no additional version field is introduced.

Two things are deliberately separated. REVIEW-RECORD VALIDITY is what the
content form consumes, and is decidable from the archived bytes alone.
HISTORICAL COMMIT AVAILABILITY is what the commit form consumes. The content
form therefore validates `reviewed_commit` as a shape and never requires that
object to exist or be reachable, and never reruns the history-dependent portions
of review verification — the history it would need is precisely the history that
may be gone, which is why the alternative exists at all.

**Completeness, not containment.** The first draft compared
`reviewed_artifacts[]` as a subset of the archived members. That accepts a
record naming one planning file, or omitting a delta spec, so long as the few
digests it does declare match — a review that never read the package. The
comparison is therefore EQUALITY against the package's PLANNING PROJECTION:
`.openspec.yaml`, `proposal.md`, every `specs/**/*.md`, `design.md`,
`assurance.md`, `tasks.md`. Members outside that projection — `README.md`, the
review artifact itself, historical `reviews/**` — are legitimate archive content
and are neither expected in the manifest nor a refusal. On the archived
TypeScript 7 change that is 9 planning members of 14 archive members, and the
declared manifest equals the projection exactly.

**What the content form does not prove.** It proves the archived review artifact
carries its bound bytes, is a valid ACCEPTING v2 record, and carries a complete
planning manifest matching the archived planning bytes. It does not prove who
authored the review, that the reviewer was independent, or that an unsigned
record existed at a particular instant — those are procedural facts owned by the
existing review system, for the commit form equally. Closing that gap with
signatures, network lookups, branch-name authority or another governance field
would be a separate trust-root decision, and is not made here.

**Stage claims follow the form.** Active/archive exclusivity is a claim about a
snapshot. A commit names a snapshot and is held to it; a content digest names
bytes and is not. Asserting a commit-stage rule against a content-backed
identity is a class error and is refused as one — not passed vacuously, which
would launder a missing check into a green result, and not skipped silently,
which would hide that a rule stopped applying. Conversely a recorded commit
identity that has become unreachable is never downgraded to the content form:
the form is chosen when the completion is authored, and repairing it at check
time would let the checker manufacture the evidence it is supposed to verify.

### D4.7. The shared review-contract component, and why the seam has to be named now

D4.6 requires PR-1 to consume `preimplementation-review-v2` through ONE semantic
owner. Today those semantics are inside `scripts/openspec-review-gate.mjs`,
while task 2.3 declares `paths=scripts/governance/model/**`. An implementer
holding only that path can satisfy the design in exactly two ways, and both are
defects: copy the review rules into the governance model, which is the diverging
second copy the requirement forbids, or edit a file the task does not own. The
seam is therefore named in planning rather than discovered during
implementation.

**The component.** `scripts/openspec-review-contract.mjs` owns the PURE,
versioned review-record contract and nothing else:

- the `preimplementation-review-v2` constants — contract, schema and rubric
  identity;
- `validateReviewRecordShapeAndAcceptance(record)` — the closed gate shape, the
  acceptance verdict, the finding counts, the invariant and authority flags,
  the placeholder and real-instant checks, and the `reviewed_artifacts` entry
  shape;
- the canonical planning-artifact projection both consumers need.

It deliberately owns NONE of: Git history traversal, review-epoch history, base
freshness, repository mutation, governance-state semantics, or completion
semantics. Those stay where they are. Keeping the component pure is what lets
the governance consumer use it offline, on an archived package, with no history
available — which is the entire reason the content-backed form exists.

**Both consumers, one implementation.** `scripts/openspec-review-gate.mjs`
remains the OpenSpec review gate and takes its record and planning semantics
from the component; it keeps everything history-dependent. The governance-state
model takes the same component for the content-backed `reviewedIdentity`. There
is exactly one implementation of the contract/schema/rubric identity, the
accepted verdict, count and flag semantics, the `reviewed_artifact` entry shape,
and the planning projection. No constant or table is copied into
`scripts/governance/**`, and a test asserts that rather than trusting it.

**Why task 2.3 owns the extraction.** Not because it owns review, but because
reviewed-delivery completion is the thing that consumes the review record. Its
declared paths widen by exactly the two files the extraction touches, and no
further; `scripts/**` as a whole is not opened. Task 2.4 is unchanged: it
remains the governance checker entry point and the rules-free Git/content
observation adapter.

**The extraction is a refactor, not a change.** The existing review gate's
behaviour is fixed. PR-1 verification runs the existing review-gate tests after
the extraction and requires them to pass unchanged; a behavioural difference in
the review gate is a defect in the extraction, not an accepted consequence of
it. The shared owner is then proved to be shared, by changing one acceptance
rule inside it and requiring BOTH consumers to move together — a single owner
that only one consumer actually reads is the same defect wearing a better name.

---

## D5. Legality decision tables

### D5.1 ADR lifecycle

| From | To | Evidence present | Outcome |
| --- | --- | --- | --- |
| `Proposed` | `Accepted` | attestation + accepted-byte digest + atomic header transition | **legal** |
| `Proposed` | `Accepted` | any missing | refuse |
| `Proposed` | `Rejected` | attestation bound to final rejected bytes | **legal** |
| `Accepted` | `Superseded` | new accepted ADR with valid `supersedes`; old bytes unchanged | **legal** |
| `Accepted` | `Superseded` | no superseding accepted ADR | refuse |
| `Accepted` | `Proposed` / `Rejected` | any | refuse |
| `Rejected` | anything | any | refuse |
| `Proposed` | `Superseded` | any | refuse |

### D5.2 Header mirror

| Registry lifecycle | Required document header | Bytes |
| --- | --- | --- |
| `Proposed` | `Proposed` — checked mirror | mutable |
| `Accepted` | `Accepted` | pinned, immutable |
| `Rejected` | `Rejected` | pinned, immutable |
| `Superseded` | **`Accepted`** — historical, deliberately not rewritten | pinned, immutable |

### D5.3 Prerequisite satisfaction

| Kind | Delivery lifecycle | Completion evidence | Satisfied |
| --- | --- | --- | --- |
| landing | `Complete` | validates | **yes** |
| landing | `Complete` | missing / opaque / failing | no — fail closed |
| landing | `Planned` / `InProgress` / `Withdrawn` | any | no |
| gate | — | predicate true | **yes** |
| gate | — | predicate false or unevaluable | no — unevaluable also fails the checker |

### D5.4 Query axes

| Delivery | Readiness | Prospective assessment |
| --- | --- | --- |
| `Planned` / `InProgress` | `NotReady` | `PREREQUISITES_NOT_READY` |
| `Planned` / `InProgress` | `Ready` | `AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION` |
| `Complete` / `Withdrawn` | reported | non-applicable (`null`); historical answered separately |

No row yields `AUTHORIZED`.

### D5.5 History base selection

| Base supplied | Readable | Is a commit | Carries a registry | Outcome |
| --- | --- | --- | --- | --- |
| yes | yes | yes | yes | compare |
| yes | yes | yes | **no**, **and** `activationBaseCommit`, source snapshot, equivalent freshness result and `activationIdentity` all match the genesis evidence binding | **genesis exception** — see D8.2 |
| yes | yes | no | — | fail; no fallback |
| yes | no | — | — | fail; no fallback |
| no | — | — | — | fail; no inference |

---

## D6. Genesis: a closed source manifest

The first version listed three source kinds and then claimed to prove
equivalence for facts none of them contains. The bootstrap proof is only as
good as an enumerated, per-primitive source map.

**D6.1 — Every primitive maps to a row.** The genesis source manifest is a
checked-in artifact. Each row carries:

```text
primitive identity
exact repository path, or typed external reference
source revision or content digest
extraction rule
classification: locally-verified | externally-attested
human disposition, where the source is ambiguous or disagrees
```

A primitive with no row is a bootstrap failure. A row whose extraction fails,
is ambiguous, or disagrees with the registry is a bootstrap failure requiring
human review — never silently treated as empty or equivalent.

**D6.2 — Source map by fact family.**

| Fact family | Source | Extraction | Class |
| --- | --- | --- | --- |
| ADR identity, path, title, proposal date, lifecycle | `docs/decisions/ADR-*.md` headers | structural header parse | locally-verified |
| ADR accepted/rejected bytes | the ADR file | SHA-256 over bytes | locally-verified |
| `resolves` / `supersedes` | ADR headers (`Closes`, `Decides`, governed equivalents), `docs/decisions/INDEX.md` | labelled parse; **no prose inference** | locally-verified |
| Acceptance evidence, actor, time | acceptance records in `docs/decisions/INDEX.md`; reviewed commits | structural parse + Git object | locally-verified where the object exists |
| Question identity, anchor, title, severity | `docs/architecture/unresolved-decisions.md` | table + heading parse | locally-verified |
| Question resolution banners (cross-check only) | same file | banner parse | locally-verified |
| **Gate identity and predicate** | ADR-0021 §3C; `docs/decisions/INDEX.md`; issue #19 | **human-attested rule declaration**, cross-checked against the DAG | **externally-attested** |
| **Node kind, prerequisites, ordering** | `openspec/changes/archive/2026-08-09-runner-baseline-adoption/tasks.md` (the ratified DAG); issue #19's DAG line | archived-constitution parse, cross-checked | locally-verified (archive) + externally-attested (issue) |
| **Authority anchors** | issue #19's landing tree; each child issue | typed reference extraction | **externally-attested** |
| **Delivery lifecycle and completion evidence** | merged PRs, commits, archived child OpenSpec changes, spike evidence roots | policy-specific identity verification (D4), including the closed whole-change archive identity in D4.4 | locally-verified where objects exist |
| **Completion policy identity** | per-landing human declaration | human attestation | **externally-attested** |

**D6.2a — This planning contract becomes a local source at its merge commit.**
Once PR #107 is reviewed and merged, its five artifacts are content-addressable
repository bytes. The genesis manifest binds their **exact file blob identities
at that merge commit** — archival of this governance planning change is **not**
a prerequisite, because PR-1 and
PR-2 need this evidence while the change is still active. An eventual archived
copy may be checked for equivalence later, never required first. This does not
exempt the three delivered packages from D6.5's archive prerequisite. These values
are therefore **locally verified** rather than resting on an external human
assertion:

- the gate-predicate vocabulary and the node-kind vocabulary (D2.1);
- the canonical identifier form (D2.2) and canonicalization rules (D3);
- completion-policy semantics and the envelope protocol (D6.6–D6.6c), with
  amendments pinned to their own reviewed merge-commit blob identities;
- the whole-program enumeration (D6.3);
- the activation contract (D11).

Human attestation remains required, and is not replaced, for: historical
interpretation of pre-registry evidence; node-to-policy assignment; source
conflict dispositions; and acceptance of externally hosted anchors.

**D6.3 — Complete v1 program enumeration.** Version one seeds the whole runner
program that the registry can actually represent.

| Node | Kind | Prerequisites | Anchor | Delivery | Policy |
| --- | --- | --- | --- | --- | --- |
| `runner/L2` | implementation-landing | — (root) | issue #51 | Complete | `reviewed-delivery-v1` |
| `runner/L3` | implementation-landing | `runner/L2` | issue #52 | Complete | `reviewed-delivery-v1` |
| `runner/L4` | implementation-landing | `runner/L3` | issue #27 | Complete | `reviewed-delivery-v1` |
| `runner/L5` | implementation-landing | `runner/L4` | issue #53 | Complete | `reviewed-delivery-v1` |
| `runner/L6` | spike-landing | — (root) | issue #54 | Complete | `reviewed-spike-evidence-v1` |
| `runner/GATE-U6` | gate | — | ADR-0013 / issue #11 | — | — |
| `runner/L7` | implementation-landing | `runner/L5`, `runner/GATE-U6`, `runner/L6` | issue #55 | Complete | `reviewed-delivery-v1` |
| `runner/L8` | implementation-landing | `runner/L7` | issue #56 | **Planned** | `reviewed-delivery-v1` |
| `runner/GATE-U4` | gate | — | ADR-0020 / issue #9 | — | — |
| `runner/L9` | implementation-landing | `runner/L8`, `runner/GATE-U4` | **issue #57** | **Planned** | `reviewed-delivery-v1` |
| `runner/L10` | implementation-landing | `runner/L8`, `runner/L9` | issue #58 | Planned | `reviewed-delivery-v1` |

**Not every node carries a delivery lifecycle.** Gates carry a predicate and no
delivery lifecycle at all. `implementation-landing` and `spike-landing` nodes
carry a lifecycle and their kind-selected policy from introduction. Only a
landing seeded `Complete` carries completion evidence and an envelope member;
`Planned` and `InProgress` carry neither terminal evidence, and `Withdrawn`
carries the same selected policy with withdrawal evidence. ADR-0021 §3D's
"when applicable" applies to the delivery object itself, not to whether a
lifecycle-bearing landing has a policy.

**D6.3a — `runner/L1` is deliberately not a node.** The ratified constitution
defines L1 as *"Post-ratification actions (human; not parent tasks)"*: mint one
issue per landing, revise #19 and #27, update documentation pointers. Those are
human acts in externally hosted systems that neither v1 completion policy
covers, and ADR-0021 forbids inventing a third.

A previous revision kept `runner/L1` as a node with no delivery lifecycle. That
was not a valid active graph: `runner/L2` and `runner/L6` declared it as a
prerequisite, it could never satisfy one, and both were nevertheless seeded
`Complete` — a completed node sitting behind a permanently unsatisfiable direct
prerequisite. Proving that no *currently Planned* chain depended on it did not
remove the contradiction; a full-program query or invariant check would have had
to tolerate an impossible historical graph or special-case it.

**So L1 leaves the active graph.** `runner/L2` and `runner/L6` are seeded as
**roots** of the current mutable readiness graph, and their genesis completion
digests bind their historical delivery evidence directly. L1 is preserved where
it belongs:

- in the **genesis source manifest**, as the post-ratification
  program-materialization event with its evidence; and
- in **generated historical context**, alongside the original ratified DAG
  `L2←L1 · L3←L2 · L4←L3 · L5←L4 · L6←L1 · L7←L5+GATE-U6(+L6) · L8←L7 ·
  L9←L8+GATE-U4 · L10←L8+L9`, so the constitution's shape is not lost.

The registry holds **current mutable governance state**. It is not an
event-sourced reconstruction of a one-time human bootstrap it cannot represent
under its own closed policies. If a future landing must depend on L1 as an
active prerequisite, that requires a new ADR defining a completion policy for
human program-materialization acts — "present but permanently unsatisfiable" is
not an identity worth freezing into v1.

Each `Complete` row is a **seeding obligation**, not a completion proof: it
requires its own policy-specific evidence under D4 **and** its envelope member
under D6.6.

**D6.4 — A real source disagreement, and its disposition.** Issue #19 states
`L5 — next runner landing` and `L7 — waits on L5`, and issues #53 and #55 are
open — while the repository records both L5 image lineage and L7 adapters as
landed. This is not a defect to paper over; it is the disagreement the seed
must resolve, and it is recorded as such:

- **Disposition.** Delivery lifecycle is seeded from **repository evidence**
  (merged PRs, commits, archived child OpenSpec changes), never from issue
  prose or issue open/closed state.
- **Issue #19 and its children are anchors and mirrors only.** An open issue is
  not evidence that work is outstanding, and a closed one is not evidence that
  it is done.
- The disagreement is recorded in the genesis source manifest with a human
  disposition, and the bootstrap attestation names it. It is not silently
  reconciled.

### D6.5. PR-2A — historical archive preparation, merged before PR-2 resumes

L4, L5 and L7 are delivered but their packages are still at active roots.
PR-2A materializes the missing durable archive-stage evidence in a **separate
pull request**, after this planning amendment merges and before PR #124 is
reconciled or resumed. It owns only these three relocations:

| Landing | Exact source root | Exact destination root |
| --- | --- | --- |
| `runner/L4` | `openspec/changes/runner-control-orchestration` | `openspec/changes/archive/2026-09-13-runner-control-orchestration` |
| `runner/L5` | `openspec/changes/runner-image-lineage` | `openspec/changes/archive/2026-09-13-runner-image-lineage` |
| `runner/L7` | `openspec/changes/runner-platform-adapters` | `openspec/changes/archive/2026-09-13-runner-platform-adapters` |

The `YYYY-MM-DD` component above is a fixed archive namespace selected by this
planning contract. It makes no claim about original delivery chronology or
first archive appearance. A different date or change-id suffix is not an
equivalent destination.

**Pure relocation.** For each package, compare the exact authorized preparation
base with the reviewed preparation output, then verify the same result at its
merge commit. Input is active-only, output is archive-only. Remove only the
respective root prefix when comparing: the complete normalized member sets
must be equal, and every member must preserve its relative path, exact bytes
and Git mode. No content edit, new or removed member, task-checkbox edit,
generated `.openspec.yaml`, review witness or `reviews/**`, permission/mode
change, or symlink/gitlink substitution is permitted. Existing D4.4 canonical
path and regular `100644` file requirements remain in force. All three active
roots must be absent and all three exact archive roots present afterward;
there may be no unrelated changed path. This prepares evidence, not a
retrospective review or historical completion. L2/L3 archives and L6 spike
evidence remain unchanged.

**Durability requires a separate merge.** An internal PR #124 commit can be
discarded by a squash merge and therefore cannot supply the required durable,
reachable `archivedPackageIdentity`. PR #124's future squash merge SHA does
not exist while its candidate is authored either. Let **M** denote the exact
commit placed on `refs/heads/main` by merging PR-2A, recorded only after that
merge. M is a notation for an existing commit, not a new identity class or
schema field. The preparation output must be verified at M and M must remain
reachable from the candidate's authorized repository revision.

For L4/L5/L7, `archivedPackageIdentity` remains exactly the existing
`local-git-commit` identity with `value: M` and `scope` containing only that
landing's exact destination root. It is never content-backed or weakened.
The available commit-backed reviewed active snapshots continue to provide
reviewed-stage proof under D4.4; preparation manufactures no review witness.

**Source refresh.** Candidate extraction must run only after the successful
merge of PR-2A, from the separately authorized exact main revision containing
M. The common genesis source snapshot is M: every D6.6a historical row uses
`sourceSnapshotIdentity: {class: "local-git-commit", value: M}`, including
L4/L5/L7, and the same snapshot is bound by the eventual general genesis
attestation. This retains D6.6a's existing single-snapshot equality rule;
L2/L3 keep their existing archived-package identities and L6 keeps its spike
identities, observed unchanged at M. Pre-preparation candidates and source
rows are stale and must not be reused. Tasks 6.1–6.8 rebuild the candidate
source bindings and resulting historical/seed digests, freeze the refreshed
three-member `candidateFreezeIdentity`, and prove freshness against the
prepared archive evidence. No freeze member or digest preimage is added.

**Authorization and branch order.** First PR #125 is independently reviewed
and merged. The owner then separately authorizes PR-2A against exact
then-current main. PR-2A is implemented, independently reviewed and merged;
its exact M is recorded and its output verified. Only afterward may the owner
issue a **new** PR-2 authorization against exact resulting main, followed by
reconciliation and resumption of PR #124 on that base. If main advances between
any exact-base authorization and branch creation/reconciliation, stop for
another owner refresh; comment #5649203747 does not survive these main
advances. An open prerequisite PR, branch head or green CI is not a merge.
External merge/authorization preflight establishes those acts; local identity
and snapshot proofs remain the existing model's responsibility. This planning
amendment authorizes neither implementation landing.

Task `AP.1` owns exactly the six root surfaces above and the preparation proof,
recorded in its PR metadata using temporary verification tooling rather than
additional repository files. PR-2 tasks 6.1–6.8 depend on **merged PR-2A** and
fresh owner authority. Proof is limited to `EX-G32`, `ADV-G91`–`ADV-G98` and
`MUT-G17` in assurance; no ordinary completion or D6.6a–D6.6c rule changes.

**Promotion determination (ADR-0014).** This closes a missing prerequisite for
this change's concrete historical corpus. Existing archive identity/durability
rules already govern it; no new architectural truth or portable-knowledge
projection is required.

**D6.6 — Historical completions need attestations, with a preimage genesis can
actually compute.** `reviewed-delivery-v1` and `reviewed-spike-evidence-v1` each
require a human completion attestation. Repository evidence alone does not
satisfy them, a source-manifest row is not an attestation, and the general
genesis attestation is not a per-landing completion transition. Without this, a
correct checker must refuse every `Complete` row and no readiness can be
derived.

The one outer envelope remains exactly
`{envelopeDigest, members: [{landingId, digest}], actor, at, outcome, authority}`,
with `outcome: "attested"`, the existing actor/time/typed-authority validation,
and `genesisCompletionEnvelopeDigest` over the D3.2a ordered member tuples.
It is the single human completion act for `runner/L2`, `runner/L3`, `runner/L4`,
`runner/L5`, `runner/L6`, and `runner/L7`. It remains a sibling of
`attestations.genesis`; neither a source row nor the general genesis attestation
substitutes for it. There is no per-landing human attestation.

### D6.6a. Historical archive disposition and its exact source-manifest location

The source manifest has a required `historicalCompletions` entity set, keyed
and sorted by `landingId`, with exactly one row per landing seeded Complete.
Its exact row shape is
`{landingId, sourceSnapshotIdentity, evidence, packageDisposition}`. The
source-snapshot identity is exactly `{class: "local-git-commit", value}`,
where `value` is the full commit ID of the selected historical source snapshot;
no scope is needed because it names the whole snapshot. It equals the source
snapshot bound by `attestations.genesis`, exists locally, and is an ancestor
of or equal to the evaluated revision. Each row's evidence equals that
landing's D6.6b evidence byte for byte after canonicalization. These are checked
source mirrors, not another delivery authority. The row remains linked to the
D6.1 per-primitive extraction/classification records.

For `reviewed-delivery-v1`, `packageDisposition` is required and has exactly:

```text
{
  type: "historical-genesis-package-v1",
  landingId,
  sourceSnapshotIdentity,
  archiveBundleSha256,
  packageProfile: "observed-historical-v1",
  waivedMinimumArtifacts,
  reviewWitness,
  rationale
}
```

All fields are mandatory; aliases and unknown fields fail. `landingId` and
`sourceSnapshotIdentity` equal the containing row's values;
`archiveBundleSha256` equals `evidence.archivedOpenSpec.bundleSha256`.
The complete `archivedOpenSpec` object lives in the row's `evidence`, using
**exactly D4.4's existing nine-field shape**, contract discriminator, member
shape and bundle preimage. No historical field is added inside it. The complete
object, including both provenance identities excluded from its bundle digest,
and the complete disposition are bound by D6.6b's historical-completion digest.
`rationale` is nonempty human-reviewed text explaining the historical
archive-to-landing association and each absent artifact; it is not an actor,
a signature, an authorization, or a second completion attestation (`MAN-G03`).

`waivedMinimumArtifacts` is a sorted, duplicate-free set-valued collection of
only these six literal requirement names:
`.openspec.yaml`, `proposal.md`, `design.md`, `assurance.md`, `tasks.md`,
`specs/**/spec.md`. The last is a requirement token, not a member path or a glob
to execute. It means the ordinary requirement for at least one delta spec.
The set must equal exactly the minimum requirements absent from the complete
historically observed package. A waiver for a present artifact, an unlisted
missing requirement, or another token fails. An empty set means no minimum
artifact is waived. The profile waives **existence of those missing modern
minimum artifacts only**; it never removes an existing member from observation.

`reviewWitness` is a closed discriminator mirror of the selected
`archivedOpenSpec.reviewedIdentity.class`:

| Form | Required `reviewWitness` | Historical obligation |
| --- | --- | --- |
| `local-git-commit` | `not-required-commit-backed` | Complete active-only reviewed tree equals the archive members in exact bytes and `100644` modes; reviewed and archived commits differ and remain reachable. A separate v2 review artifact is not required by this form. |
| `content-sha256` | `required-content-backed-v2` | Exactly the existing archived `preimplementation-review.md` member, its exact bytes, a complete accepting v2 review record from the shared owner, and full planning-projection equality remain required. No commit-stage claim is made. |

The selected historical profile does **not** waive the content form's review
witness or reinterpret an arbitrary member as one. A package that never had a
review artifact can use its available commit-backed reviewed identity; if that
proof is unavailable too, it fails closed with
`COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`. This preserves the two-form
architecture without inventing a retrospective witness. There is no additional
modern review-witness requirement to waive for the commit form. An artifact's
absence must be observed, not inferred from an implementation report or a file
listing that omits dotfiles.

All remaining D4.4 obligations stay mandatory: canonical change/root association;
complete, nonempty, recursively observed membership; exact member bytes;
`100644` regular files in every applicable Git tree and regular-file/mode
checks in the checkout; containment and no traversal or symlink substitution;
scoped identity and bundle/content integrity; reviewed/archive binding and stage
exclusivity wherever the chosen form supplies a snapshot; and locally observable,
reachable commit provenance. The complete archive must also exist at the bound
source snapshot with the same members, bytes and modes, archive-only there.
No absence, observation error, missing commit, or evidence mismatch becomes a
waiver. Existing archive bytes are never rewritten to meet a modern profile.
Human review still establishes the conceptual landing/package association.

For `reviewed-spike-evidence-v1`, `packageDisposition` is exactly `null`.
Its explicit `openSpecApplicability: "not-applicable"` remains required; this
amendment grants the spike no archive or evidence waiver.

### D6.6b. The single seeded Complete representation

A seeded Complete landing has exactly this delivery shape:

```text
{
  lifecycle: "Complete",
  completionPolicy: <the landing's existing kind-selected policy>,
  completion: {
    type: "genesis-historical-completion-v1",
    digest: <genesisHistoricalCompletionDigest>,
    evidence: <the complete closed policy-specific evidence object>
  },
  withdrawal: null
}
```

`completion` is **non-null**, a distinct closed variant with exactly `type`,
`digest`, and `evidence`. It has no `from`, `to`, prior lifecycle, source-row
alias, or per-landing `attestation`. Its evidence uses the **same exact branch
fields as D4.4**: delivery is `{policy, deliveredIdentity, archivedOpenSpec}`;
spike is `{policy, openSpecApplicability, mergedEvidencePullRequest,
mergedEvidenceIdentity, evidenceRoot, evidenceManifestIdentity, findingsIdentity}`.
Every nested identity retains its existing closed shape. `evidence.policy`
equals `delivery.completionPolicy`; the landing still owns its anchor and
policy. Only the delivery archive's validation profile can differ, under the
explicit D6.6a disposition. L6 keeps all real spike evidence from ADR-0021 §3D.1.

The exact preimage of `genesisHistoricalCompletionDigest` is:

```text
{
  schemaVersion: 1,
  landingId: landing.id,
  observedLifecycle: "Complete",
  sourceSnapshotIdentity: row.sourceSnapshotIdentity,
  authorityAnchor: landing.authorityAnchor,
  completionPolicy: landing.delivery.completionPolicy,
  scopedDeliveredIdentity: <evidence.deliveredIdentity for delivery,
                            evidence.mergedEvidenceIdentity for spike>,
  policyEvidenceIdentities: [completion.evidence],
  historicalPackageDisposition: row.packageDisposition
}
```

The policy-evidence identity set is exactly a singleton containing the complete
closed evidence object, canonically serialized by the existing rules. It is not
an implementer-selected subset. Its scoped-delivery projection is a checked
repeat of the same identity, never an independently authored field. The explicit
`null` disposition participates for a spike. Hash this complete preimage using
D3 canonical serialization and SHA-256; it excludes `completion.digest`, both
human attestation envelopes, the source-manifest file's own digest, and every
prior/target transition field. The seed's primitive projection includes the
typed completion, digest and evidence while excluding the top-level attestations.
There is no digest cycle: source observations and disposition → historical
digest → landing completion and outer member → seed and envelope digests.

For each such landing, exactly one outer member is
`{landingId: landing.id, digest: completion.digest}`. Conversely every member
must name a D6.6b record and its matching source row. At genesis this is exactly
the six Complete landings; after activation it remains that **immutable genesis
set**, not the growing set of all later Complete landings. Adding, deleting,
reassociating or altering a member changes the unchanged outer envelope digest.

### D6.6c. Validation, history, and test versus real attestations

The current checker supplies source-manifest bytes and rules-free observations
to the shared model. At the canonical state path it selects exactly
`governance/genesis-source-manifest.json`; for the candidate or isolated test
state it selects sibling `source-manifest.json`. History supplies the same
inputs from each evaluated revision's tree, not today's checkout. Path selection
is input wiring, never permission to apply a historical waiver.

The model dispatches the closed completion variant, validates the source row
and its binding to `attestations.genesis`, checks the selected policy and
D6.6a disposition, observes all applicable evidence at the source snapshot and
current revision, recomputes every historical digest, and requires exact
row/record/outer-member correspondence plus a valid outer attestation. For a
scoped delivery commit, the delivered bytes are observed at that commit and
bound to the source evidence; later implementation-file changes are not archive
drift. For content identities and immutable archive/spike evidence, the exact
bound bytes must remain available. Missing proof fails before readiness derives.
A type tag, timestamp, old-looking archive, source row, or envelope membership
alone never admits the exception. An ordinary envelope always takes the ordinary
D4.4 validation path, even when the registry retains genesis evidence.

A valid historical Complete record satisfies prerequisites through the existing
D5.3 rule, subject to current-identity/replacement rules. A failed historical
proof satisfies none and fails the checker. Query axes, renderer behavior, and
non-authorization are unchanged. The current checker validates the historical
claim and bindings; it does not claim to prove first appearance from one state.

History admits introduction of D6.6b records only through the **one bound D8.2
genesis path**. With a registry-bearing base, an already historical Complete
record, its source row/disposition, and both genesis envelopes remain immutable;
its terminal state is carried forward without inventing or replaying a prior
transition. Switching it to an ordinary envelope is terminal-evidence mutation.
A new completion of a previously Planned/InProgress landing must use the ordinary
`completionDigest` transition and per-transition attestation. Adding a historical
record/member/source row, copying or recomputing a disposition for that landing,
or using a historical variant on a replacement cannot satisfy that transition.
The existing history terminal, replacement, base-selection and no-reactivation
rules remain in force. **ADV-G83** exercises this refusal through current and
two-revision entry points, including a fully rehashed forged target; retained
historical evidence is never a reusable post-genesis fallback.

PR-2 freezes candidate primitives, source observations/dispositions and computed
historical digests **without human attestations**. The candidate uses the existing
unattested `attestations: {genesis: {}}` placeholder and omits `genesisCompletion`;
this placeholder is not a valid completed-genesis proof. Task 6.7 clones those
bytes into isolated test fixtures and adds clearly identified test actor/time/
authority envelopes there. The full current/history checker must refuse the
unattested candidate and accept only the correctly bound test fixtures; preimage
or structural success alone is not a full completion pass. Test attestations do
not modify the frozen candidate or establish owner authorship. Freshness tests
use isolated fixtures too; the freeze identity covers the original candidate.

PR-3 promotes those unchanged primitives and manifest, then the owner records
only the two real top-level attestations after the existing seam freeze and
manual gates. No per-landing rewrite or attestation is needed. Fixture actors
are not promoted or treated as owner evidence. `MAN-G01`/`MAN-G02` still prove
authorship and merge control procedurally; the checker makes no authorship claim.

**Promotion determination (ADR-0014).** These are missing normative details of
this change's already-decided genesis exception, not a new cross-cutting
architectural rule. They belong in this specification/design and its eventual
validated spec sync. No additional architecture document or portable knowledge
projection is required by this correction.

## D5a. Replacement and withdrawal transitions

### D5a.1 Node replacement, specified

The previous revision refused replacement outright. **That contradicted accepted
ADR-0021**, which states that a changed rule "must be introduced as a new stable
gate or landing identity, with an explicit typed supersession/replacement
relationship when it replaces an older identity". An OpenSpec artifact ranks
below an accepted ADR and cannot narrow one; the only alternatives were to
specify the protocol or to propose a superseding ADR, and this change is not
authorized to write ADRs. So it is specified.

```json
{ "id": "runner/GATE-U4-v2",
  "kind": "gate",
  "replaces": "runner/GATE-U4",
  "replacement": { "digest": "…", "attestation": { } } }
```

| Question | Answer |
| --- | --- |
| **Direction** | the **new** node carries `replaces: "<oldId>"`, mirroring how a new ADR carries `supersedes`. The old record is never edited. |
| **Target-state model** | `replaces` SHALL name an existing identity, and no two distinct nodes may directly name the same target in `replaces`. Whether the target was current before the change is a pairwise history rule, not a target-state inference; chains are legal. |
| **Cardinality** | exactly one old identity per replacement, and an identity may be replaced **at most once**. Chains (`A ← B ← C`) are legal; replacement forks are refused. |
| **Cycles** | the replacement graph SHALL be acyclic; a cycle is refused, like a prerequisite cycle. |
| **Current identity** | **derived, never authored**: a node is current iff no node directly names its ID in `replaces`. There is no `isCurrent` field — that would be the primitive/derived collapse again. |
| **Kind compatibility** | a replacement SHALL preserve `kind`. A gate may not replace a landing. |
| **Dependent references** | **not** auto-migrated. In the target state, the replacement closure SHALL be complete: every affected current dependent represented by the target graph carries its own same-kind replacement identity and maps every replaced prerequisite to the corresponding new identity. The pairwise history model compares this target closure with the base closure to prove that no pre-change current dependent was omitted. |
| **Current versus historical references** | after the batch, current nodes may reference only current prerequisite identities. Non-current historical nodes retain their original prerequisite references, including references to non-current identities, and are not revalidated against the current graph. The old records remain immutable and queryable. |
| **Atomicity** | the complete transitive replacement closure and every dependent repoint SHALL arrive in one registry revision. If any current dependent is omitted, partially repointed, or left naming a replaced identity, the shared model refuses the revision. |
| **Query and projection** | the replaced identity remains queryable and reports `replacedBy`; readiness is computed over current identities only; a replaced node satisfies no prerequisite. Historical records retain historical relationships and are not used to satisfy current prerequisites. |
| **Transition digest** | `replacementDigest` is over `{schemaVersion, oldId, newId, oldSemanticIdentityDigest, newSemanticIdentityDigest}`. Each semantic-identity digest is the complete labelled old or new identity, so changed and unchanged rule inputs, including gate source references, authority anchors and prerequisite sets, are bound without omission or direction ambiguity. |
| **Replacement delivery state** | a replacement landing begins `Planned` with the policy selected for its kind, `completion: null`, and `withdrawal: null`; it never inherits the old landing's lifecycle, policy evidence, or terminal evidence. A replacement gate carries no delivery object or lifecycle. Any later completion or withdrawal follows its own typed protocol. |
| **Attestation** | the same envelope shape — digest, actor, RFC 3339 time, outcome `replaced`, typed authority reference — excluded from its own preimage, under the manual provenance gate (D6.7). Node replacement is included in the general `MAN-G01` provenance table. |
| **History** | the old record and all historical prerequisite references are immutable thereafter; the `replaces` relationship may not be removed or repointed; a target-only gate or landing identity is legal only when it is a post-genesis replacement whose target was current in the base; the complete replacement batch, each new identity, relationship, digest, and attestation SHALL arrive in the same revision. The current model validates the typed target envelope; history proves the legal source currentness and first appearance. |
| **Genesis** | no replacements exist at genesis. |

An in-place change to an identity-bearing rule input remains refused — ADR-0021
permits **no** in-place mutation, and replacement is the only sanctioned path.

**Legal two-level cascade (history fixture).** Suppose the base current graph
contains `runner/L9` requiring `runner/L8`, and `runner/L10` requiring
`runner/L9`. A replacement of `runner/L8` is legal only as one target batch
containing
`runner/L8-v2` replacing `runner/L8`, `runner/L9-v2` replacing `runner/L9` and
requiring `runner/L8-v2`, and `runner/L10-v2` replacing `runner/L10` and
requiring `runner/L9-v2` (plus any other unchanged prerequisites). Each new
identity carries its own complete old/new semantic-identity digest and
attestation and its kind-selected completion policy. The old `runner/L9` still
retains its historical reference to `runner/L8`; it is not edited. All
replacement landings begin `Planned`, so no completion state is silently
inherited.

The shared model computes the target-state reverse prerequisite closure and
validates the mapping. The pairwise model/history path proves that every
target-only identity is a sanctioned replacement of a base-current identity,
that the complete closure arrived together, and that old records, historical
references, and replacement relationships were not edited or reassociated; the
history entry point does not implement these rules itself.

### D5a.2 The withdrawal protocol, defined

`Withdrawn` is in ADR-0021 §3D's closed vocabulary and the ADR requires "the
corresponding typed withdrawal protocol", so it is defined here rather than
dropped:

```text
withdrawalDigest preimage
  { schemaVersion,
    landingId,
    from,                       // Planned | InProgress
    to: "Withdrawn",
    authorityAnchor,
    withdrawalEvidence }        // typed reference + content identity for the
                                // reviewed decision to withdraw
```

- **Legal transitions:** `Planned -> Withdrawn` and `InProgress -> Withdrawn`
  only. `Withdrawn` is terminal.
- **Attestation:** the same envelope shape as completion — digest, actor, RFC
  3339 time, outcome `withdrawn`, typed authority reference — excluded from its
  own preimage, and subject to the same manual provenance gate (D6.7).
- **Readiness:** a `Withdrawn` landing satisfies **no** prerequisite, exactly as
  `Planned` and `InProgress` do not.
- **Query:** `deliveryState: "Withdrawn"`, prospective assessment
  non-applicable (`null`), and the withdrawal evidence reported. No form asserts
  the withdrawal was authorized.
- **Target-state model:** withdrawal without its evidence and attestation is
  refused, `Complete` and `Withdrawn` are mutually exclusive, and `Withdrawn`
  satisfies no prerequisite (`ADV-G67`, `ADV-G68`). The history model proves
  the legal `Planned`/`InProgress` source and makes the withdrawal envelope and
  evidence immutable thereafter (`ADV-G29`, `ADV-G75`, `EX-G25`).
- **Genesis:** no landing is seeded `Withdrawn`, so this is a post-genesis
  protocol only.

**Where it lives in the closed schema**, so an unknown-field-rejecting
implementation does not have to invent a union:

```json
"delivery": {
  "lifecycle": "Withdrawn",
  "completionPolicy": "reviewed-delivery-v1",
  "completion": null,
  "withdrawal": {
    "digest": "…",                       // withdrawalDigest
    "evidence": { "type": "…", "…": "…", "contentDigest": "…" },
    "attestation": { "digest": "…", "actor": "…", "at": "…",
                     "outcome": "withdrawn", "authority": { } }
  }
}
```

`completion` and `withdrawal` are mutually exclusive: exactly one is non-null on
a terminal landing, and both are null on `Planned` or `InProgress`.

---

**D6.7 — Attestation authorship is a manual gate, and the checker does not
pretend otherwise.** The specification previously said the checker rejects an
attestation "produced by the implementation rather than recorded by the
repository owner". An **offline** checker cannot establish that. The stored
envelope is ordinary JSON — actor, time, outcome, authority reference — with no
signature, no trusted owner key, no signed Git object, and no independently
controlled review artifact. An implementation can write the same `actor` bytes a
human can, and no observable fact distinguishes them.

Claiming otherwise would have been the worst kind of control: one that reads as
mechanical and proves nothing.

The division of labour is therefore explicit:

| Proven mechanically | Proven by human review |
| --- | --- |
| envelope shape and closed-schema conformance | that the repository owner personally performed the attestation act |
| that every bound preimage recomputes to the recorded digest | |
| content digests of every referenced artifact | |
| authority-reference **shape** | |
| immutability of the envelope and its bound artifacts thereafter | |

**The `actor` string is a recorded assertion, not proof of identity.** It is
evidence for a human reviewer, and the design does not treat it as more.

**This limitation is general, not specific to genesis.** The same offline
checker validates every human attestation the model admits, and none of them
carries a signature:

| Attestation class | Machine-decidable | Human review |
| --- | --- | --- |
| ADR acceptance | shape, accepted-byte digest, transition preimage, immutability | who performed the acceptance |
| ADR rejection | shape, rejected-byte digest, preimage, immutability | who performed the rejection |
| Ordinary completion | shape, completion preimage, scoped delivery identity, immutability | who attested the completion |
| Withdrawal | shape, withdrawal preimage, evidence identity, immutability | who attested the withdrawal |
| Node replacement | shape, complete old/new semantic identities, replacement preimage, immutability | who attested the replacement |
| Genesis / genesis completion | shape, seed and envelope preimages, content digests, immutability | who performed the ceremony |

Version one's general rule: **all human-attestation authorship is established at
an explicit human review gate.** The checker proves schema and shape, digest and
preimage binding, content identity, authority-reference shape, and subsequent
immutability — and never the human actor's identity. `MAN-G01` is written as one
general provenance control covering every row above.

**`MAN-G02` — single-owner procedural activation approval and merge control
(pre-production posture).** Secure Home is currently a personal, single-owner,
pre-production project. To avoid disproportionate credential-revocation
friction across unrelated projects while preserving honesty about trust
boundaries, `MAN-G02` does **not** require technical credential separation, a
dedicated agent-free workstation, or revoking existing GitHub CLI auth, SSH
keys, or GitHub Apps in this posture.

Instead, the implementation agent SHALL stop before real owner attestation
(`8.7`) and before final protected merge (`8.8`), and the owner SHALL record in
activation PR metadata:

1. confirmation that independent technical review of the frozen seam is
   complete and existing GitHub branch/ruleset protections, required checks,
   and provenance protections remain active with zero bypass actors;
2. explicit single-owner procedural approval authorizing and personally
   performing `MAN-G01` attestation, `MAN-G03` historical completion review,
   and the final normal protected merge from the owner's development
   workstation; and
3. explicit owner acceptance of the **residual risk** that implementation
   agents operating in the normal developer environment may retain technical
   access through existing developer credentials.

This model SHALL NOT be represented as technically enforced credential
separation or multi-party merge isolation. The owner re-confirms active branch
protection, post-attestation CI, external handoff integrity, and base equality
at the merge gate. `MAN-G02` is a manual activation control, not a registry
field and not an authorization grant. The unsigned v1 path is refused unless
both `MAN-G01` and this procedural `MAN-G02` confirmation have been performed
and recorded.

**Signing and stronger technical credential separation remain future security
enhancements.** Stronger technical credential separation (distinct owner
identity/approval enforcement or an isolated agent-free publishing surface)
SHALL be reconsidered before multi-user, commercial, or higher-risk
deployment. A detached owner signature would introduce a separate trust domain
— trusted public key, private-key custody, rotation, revocation, loss
recovery, compromise response, algorithm, and canonical signed bytes — and
remains outside v1 until a separate ADR defines it.

The manual gate is sufficient in the current pre-production posture while the
repository owner personally performs the attestation ceremony (`MAN-G01`),
reviews historical completions (`MAN-G03`), records the single-owner procedural
approval and residual-risk acceptance (`MAN-G02`), and executes a normal
protected merge after independent technical review and full post-attestation CI.

**D6.5 — Attestation construction.** Bind `seedDigest`,
`relationshipEquivalenceDigest`, source-snapshot identity, actor, RFC 3339 time,
and a typed authority reference, plus the candidate/base/freshness bindings,
`activationIdentity` and the complete `externalIndexHandoff` from D7.6, using
the exact D3.3 genesis-attestation preimage. Only the envelope's own `digest`
is excluded from that preimage; `priorStateDigest` is `null`. The separate equivalence digest is what makes a
byte-correct seed asserting an undeclared relationship detectable **without** a
prior registry revision.

---

## D7. Consumer inventory, projections, and migration

**D7.1 — A closed consumer inventory, not a glob.** Completeness is provable
only against an enumerated set. The inventory is a checked-in artifact; every
row carries current path, the fact classes it currently copies, its target
disposition, its generated-region identifier where applicable, its migration
landing, and the reason for any retained current-state-looking prose.

Dispositions: `generated-region`, `stable-pointer`, `historical-record`,
`retained-semantic-prose`, `not-a-governance-consumer`.

**D7.2 — Discovery and the historical measurement.** Three contracts remain
distinct:

| Contract | Definition |
| --- | --- |
| **Scan universe** | every tracked file — `git ls-files`, not only Markdown |
| **Inventory rows** | every discovered governance surface, plus exact classified exclusions; not one row per tracked file |
| **Unknown claim** | a governance-state claim in a file with no row fails |

The old `eb6e248` measurement reported 38 stable-pointer paths, two generated
targets and one retained-prose surface (41 live surfaces), alongside 27 historical
records and five non-consumers. Its additional 26 active-change discoveries were
analysis, not a disposition or subtotal. Those numbers describe that historical
measurement, **not the current frozen PR-3 inventory or authoring scope**. No
old prose enumeration may override the frozen rows.

Before promotion, `tests/fixtures/governance/candidate/consumers.json` owns the
current dispositions; after exact promotion, `governance/consumers.json` does.
The task-8.4 concrete `paths=` metadata MUST equal the set of every frozen row
whose disposition is `stable-pointer`, with no omission, duplicate or additional
path. The task list is checked execution scope, not a second inventory authority.
`openspec/config.yaml` remains a named member/regression case.
`packages/runner-core/README.md` has no discovered governance claim or inventory
row and is therefore absent from task 8.4; no row may be invented to retain it.

The current count projection below is mechanically checked against the frozen
inventory by the permanent real-inventory/task-metadata regression. It grants
no authority independently of the rows:

<!-- consumer-scope-counts:begin -->
| Disposition | Count |
| --- | --- |
| stable-pointer | 72 |
| retained-semantic-prose | 69 |
| generated-region | 2 |
| historical-record | 66 |
| not-a-governance-consumer | 22 |
| total | 231 |
<!-- consumer-scope-counts:end -->

The exact sorted unique union of tasks 8.2, 8.2a, 8.3, 8.4 and 8.5 is currently
**87 paths**. The same regression proves that cardinality and exact scope
membership. Tasks 8.5a/8.6 still demand byte-for-byte set equality with staged
and committed paths; neither this correction nor a displayed count permits a
glob, subset, superset or compatibility exception.

**D7.2a — The historical exemption is a rule, not a glob.** Exempting
`openspec/changes/**` would have swallowed **26 files in active, unarchived
changes** — the category most likely to carry current planning-state claims. A
change is `historical-record` only when:

```text
its path is under openspec/changes/archive/**
  OR repository evidence identifies the change as merged and frozen
```

Everything else under `openspec/changes/` is a live surface and is classified on
its own merits. A negative case is required: a live unarchived OpenSpec change
that introduces a current decision range or program blocker claim **must fail**,
not disappear behind the exemption.

A file absent from the inventory is a **migration failure**. Prohibited-copy
enforcement operates over the enumerated `generated-region` and `stable-pointer`
rows.

**D7.2b — Exact protected PR-101 disposition.** The PR-101 reconciliation
reclassified only these four rows from `stable-pointer` to `retained-semantic-prose`:

- `openspec/changes/runner-adapter-conformance-seed/assurance.md`
- `openspec/changes/runner-adapter-conformance-seed/design.md`
- `openspec/changes/runner-adapter-conformance-seed/proposal.md`
- `openspec/changes/runner-adapter-conformance-seed/tasks.md`

Their detected `factClasses` remain unchanged, `generatedRegions` remains `[]`,
`historicalIdentity` remains `null`, and `migrationLanding` remains `PR-3`.
Each retained reason explicitly records frozen pre-activation/source-era PR-101
planning context, PR-3 byte preservation, and non-authority after activation.
Live decision lifecycle, question-resolution and program-state answers then
come only from `governance/state.json` / the canonical query. PR #101 remains
separately governed and cannot be modified until the post-PR-3 handoff.

These are not `historical-record` rows: old planning alone does not satisfy
D7.2a. The other 38 previously out-of-scope pointer rows remain pointers and
became explicit task-8.4 targets. D7.2c subsequently corrects three knowledge
source classifications without changing governance facts. The existing
extraction recipe must reproduce these exact reviewed
classifications; no validator, digest or authority rule is relaxed.

This D7/D8 implementation-contract reconciliation refines existing ADR-0021
obligations; it creates no architecture or activation permission. Its two-commit
correction first freezes all five planning artifacts in a reachable preparation
checkpoint, then refreshes inventory/source bindings and proof without changing
state bytes, common source S or archive-stage M. Merge commit only: squash or
rebase-merge must not orphan that checkpoint. No PR-101 bytes or PR-3 branch
are changed by this correction. Promotion determination: no new architectural
truth; the disposition and exact scope belong in this existing contract.

**D7.2c — Exact-byte-reviewed semantic knowledge is not a mutable copy.** The
following source inspection distinguishes durable explanation and non-live
normative conventions from mutable current facts. Discovery fact classes are
candidate signals, not proof that a semantic explanation asserts live state.

| Exact path under `knowledge/platform/` | Durable semantic explanation | Normative, non-live convention | Mutable lifecycle / question / program, landing or gate facts |
| --- | --- | --- | --- |
| `governance/decisions.md` | How decisions change; explicitly does not reproduce or enumerate individual decision state | Accepted decisions are immutable; acceptance is a human act; unresolved questions require an answering ADR | None / none / none |
| `governance/precedence.md` | Authority hierarchy; portable knowledge is subordinate | Lower-precedence instructions never override governed contracts | None / none / none |
| `worker-conventions/placement.md` | Deployable units versus libraries and off-request-path workers; explicitly carries no live worker state | Ownership, isolation and resource-limit placement conventions | None / none / none |

Only these three rows change from `stable-pointer` to `retained-semantic-prose`.
Each reason records exact-byte-reviewed portable-knowledge source, separate
ADR-0016 governance, durable semantic explanation rather than mutable governance
state, subordination to canonical `governance/state.json` / query after
activation, and why PR-3 must not edit a mutable-copy claim the file does not
carry. Preserve fact classes, empty generated regions, null historical identity
and migration landing PR-3. The three files and `knowledge/catalog.json` remain
byte-identical; no content review is renewed or manufactured. ADR-0016's
`attestation.digest.binding` still refuses any changed module bytes.

For each exact D7.2c knowledge path frozen as `retained-semantic-prose` in the
candidate inventory, the adjudicated bytes are that path's bytes at the candidate
manifest's bound `sourceSnapshotIdentity` S. The semantic adjudication event is
this reviewed D7.2c correction; S is only an immutable content witness. It does
not establish reviewer identity, review time, knowledge policy or lifecycle, or
new authority over portable knowledge. Before selecting this witness, compare
the Git objects at S with the inspected source bytes and require exact equality.

The frozen inventory selects the retained paths; the bound manifest selects S.
Their byte identities are derived as `SHA-256(bytes at S:path)`, not duplicated
in the inventory or a fourth candidate member. One shared consumer-model
definition owns the exact D7.2c paths and semantic explanations, not independent
mutable digest pins. Extraction compares each inventory-source path, including
`WORKTREE`, byte-for-byte with S:path before retaining it. Changed or missing
bytes refuse the existing semantic adjudication regardless of detected fact
classes. Freshness uses those same frozen inventory paths, not paths selected
by rediscovering the activation base: compare S:path with
`activationBaseCommit:path`. Include each `{path, contentSha256}` in the existing
`localEvidenceIdentities` comparison and thus in `activationFreshnessDigest`.
Both task 8.1a and the mandatory second invocation before 8.5a must carry this
proof; changed bytes cannot return `equivalent` or usable success evidence.

This governance-inventory semantic proof is independent of ADR-0016 content
review. `knowledge/catalog.json` remains the knowledge-review authority; its
review digests do not supply D7.2c identities, and S does not replace knowledge
review. Re-attestation cannot make different bytes fresh under D7.2c. Regression
proof pins the inspected bytes and catalog reviews independently and exercises
extraction, knowledge admission and committed post-freeze freshness separately.
A retained row is not an exemption for a later mutable-current-state copy.
If source inspection finds such a copy, stop rather than retaining it. Neither
a path allowlist nor a keyword scan proves the semantics of arbitrary prose.

Reconcile task 8.4 mechanically to all remaining pointer rows; derive the exact
activation union without widening it. A new reachable five-artifact planning
checkpoint precedes mechanical candidate refresh. Preserve state bytes,
primitive/relationship identities, common S and archive M. Preserve PR #131,
its diagnostic worktree, PR #101 and the issue #19 handoff. Merge commit only
keeps the checkpoint reachable. This correction performs no activation.
Promotion determination: existing ADR-0016 review binding and ADR-0021
primitive/semantic separation already govern this classification; no new
architecture or portable-knowledge authority is introduced.

**D7.3 — Markers.** Each generated region carries an explicit begin/end marker
naming target and region, registered by the renderer. An unregistered target or
marker is an error. `--check` fails unless the render is a byte-for-byte no-op;
write mode is a separate invocation, and the scripts documentation records that
distinction.

**D7.3a — Pre-attestation projection preparation, not state validation.** Task
8.3 precedes the owner's two envelopes at 8.7. The ordinary renderer deliberately
refuses the raw seed, so preparation requires an explicit separate interface.
It composes the complete frozen-candidate validation and activation-base
freshness chain before exposing shared semantic derivation.
`validateFrozenSeedStructure()` is one component, not preparation authorization.

The model takes an exact `activationBaseCommit`, expected
`candidateBundleSha256`, and expected `activationFreshnessDigest`. All are
required; no aliases, inferred base, optional comparison classes, supplied
derived values, or trusted caller assertion of equivalence are accepted.
The offline adapter reads the three frozen candidate members from that exact
base's Git objects, not from a second mutable candidate directory. The model:

1. Requires the complete canonical bundle at the base, and no current or prior
   canonical registry in that base's ancestry. Missing history is refusal.
2. Validates the exact unattested shape (`attestations: {genesis: {}}`, without
   `genesisCompletion`), source manifest, historical proof and shared structure.
3. Recomputes all four D8.2a freshness classes against that same base. It requires
   `equivalent` and equality to both supplied identities. A previously printed
   receipt is not a substitute for recomputation.
4. Requires the three promoted canonical members to match those base members
   byte-for-byte. No candidate source member may remain in the checkout. Checks
   the live ADR enumeration/bytes and historical evidence structure too; changed
   source files cannot be hidden behind the historical snapshot.
5. Only after the complete proof succeeds, exposes the shared questions, nodes,
   gates, readiness, historical context and inventory counts for those same
   frozen primitive bytes. No parse/read/validation problem yields derived output.

The renderer's explicit `--prepare --base <B> --bundle <sha256>
--freshness-digest <sha256>` path accepts only the promoted canonical layout.
It uses the existing registered projection functions/markers and separate
`--write` / `--check` operations. Preparation checks all targets before writing;
refused preparation writes nothing. It reports preparation, never full validity,
activation, authorization, or human attestation. It cannot write a registry,
envelope, consumer inventory or source manifest. Live-main selection/freshness
remains the externally enforced 8.1a/8.5a fence; an offline tool does not certify
that a supplied commit is still GitHub's live main.

Ordinary renderer invocations, `evaluateState`, current/history checks and query
semantics remain unchanged. In particular, raw-seed `ADV-G90` / `ADV-G51`
refusals remain load-bearing; there is no general ignore-code switch. After 8.7,
ordinary fully attested rendering/checking is mandatory and preparation refuses
the attested input. Isolated test envelopes prove byte parity only; no test or
synthetic human act is promoted. Preparation is not a reusable genesis path.

This separately reviewed correction changes proof sequencing, not governance
facts or architecture. Its planning checkpoint precedes a mechanical refresh
of the five preparation bindings. Candidate state/inventory bytes, common S,
archive M and inventory/seam equality stayed unchanged in that correction
(75 pointers / 90 paths then; current scope follows D7.2c).
The checkpoint must survive a merge commit; do not squash or rebase-merge.
PR #131 remains paused until correction review/merge and refreshed exact-base
activation authority. No owner ceremony is performed here. Promotion
determination (ADR-0014): this existing implementation contract owns the missing
sequencing interface; no new ADR or portable-knowledge authority is needed.

**D7.4 — Migration order.** There is exactly one migration moment. See D11: the
canonical registry, the generated regions, the pointers, and every gate arrive
together. There is no interval in which a canonical `state.json` coexists with a
hand-authored copy of a fact it owns.

**D7.5 — `openspec/config.yaml`** is a named regression case: it becomes a
pointer, and a test proves it cannot revert to an independent state store.

**D7.6 — The external index handoff is conditional, because two systems cannot
commit in one transaction.** No implementation agent can edit a GitHub issue,
and Git and GitHub have no shared transaction. The previous plan — demote the
index immediately before merging, then record the revision in the activation PR
— leaves a real gap:

```text
issue #19 stops claiming authority
        ↓   ← gap: no canonical authority anywhere
activation PR not yet merged
        ↓
governance/state.json does not yet exist on main
```

It also moves the branch head (forcing another CI run), strands the index
demoted if the merge is abandoned, and inverts the race on revert.

**The index therefore carries a conditional handoff, written before activation:**

```text
Until activation PR #<number> is merged and governance/state.json exists on
main, this issue remains the manual program-state authority.

When both conditions are true, governance/state.json is authoritative and this
issue becomes a human-facing mirror and authority-anchor index.

If that activation is reverted and the canonical registry disappears, manual
authority resumes and remains in force. Restoring the registry then requires a
new governance decision, not a repeat of this activation.
```

The final sentence is deliberate. An earlier draft said manual authority resumed
*"until a replacement activation succeeds"*, which promised a recovery path
D8.2 forbids: version one has no generic reactivation, and the genesis exception
is bound to one activation identity. Two artifacts cannot describe different
rules for the same event.

The activation evidence binds the index's stable identity, the exact conditional
body bytes or their SHA-256, the activation PR identity, and the expected
canonical registry path. This is the closest achievable equivalent to an atomic
cross-system transition; it does not pretend the two systems commit together.

The activation gate still **refuses activation** unless that conditional body is
in place and bound.

**Closed carrier — activation evidence, not a primitive.** A populated
`attestations.genesis` has exactly one additional required member,
`externalIndexHandoff`, with this closed shape (no aliases or optional fields):

```json
{
  "contract": "github-issue-conditional-handoff-v1",
  "index": {
    "type": "github-issue",
    "repository": "pulse-ops-ai/secure-home-agent-platform",
    "number": 19
  },
  "commentId": 5747024392,
  "commentBodySha256": "<64 lowercase hex>",
  "canonicalRegistryPath": "governance/state.json"
}
```

The contract discriminator, typed issue #19 identity and canonical path are
literal. `commentId` is a positive, exactly representable JSON integer;
`commentBodySha256` hashes the exact UTF-8 GitHub body with no appended LF.
The sibling `activationIdentity` must be a closed `github-pull-request`
reference whose repository equals the index repository. It is **not duplicated**
inside the handoff. D3.3 includes both siblings in `genesisAttestationDigest`.
The complete genesis envelope, including the handoff, is immutable after
genesis, even if someone recomputes its digest.

This evidence is excluded from `primitiveDigest` and `relationshipDigest` and
does not enter `externalReferences[]`, confer authority, or change governance
facts. The unattested candidate retains `attestations.genesis = {}`: the owner
records this binding only with the real envelope at task 8.7.

**Offline/manual boundary.** The shared model checks closure, literal/typed
identities, numeric/digest shape, repository consistency, digest inclusion and
history immutability. It never fetches GitHub. Task 8.1 and final activation
review establish the exact external body and conditional semantics; the checker
does **not** prove current GitHub contents, authorship or continued existence.
PR metadata records that observation but cannot substitute for the envelope
binding. Allocation-era base/head references in the comment remain historical
allocation evidence, not the later `activationBaseCommit`.

This corrects D7.6's missing implementation carrier under ADR-0021; it adds no
fact family, authorization-evidence contract or activation permission. The
planning-byte change requires a mechanically refreshed candidate with unchanged
primitives, common source S and archive-stage M before later activation.

**D7.7 — Exact artifact paths, before and after.**

| Phase | Paths |
| --- | --- |
| Pre-activation (PR-2) | `tests/fixtures/governance/candidate/state.json`, `…/source-manifest.json`, `…/consumers.json` |
| After activation (PR-3) | `governance/state.json`, `governance/genesis-source-manifest.json`, `governance/consumers.json`, `governance/README.md`, `governance/STATE.md` |

PR-2 therefore creates **no** `governance/` directory: the previous plan placed
`governance/consumers.json` in PR-2 while `governance/README.md` arrived in
PR-3, which would have introduced the root domain without its required README.

On activation the candidate directory is **removed**. If any part is retained as
test evidence it is explicitly frozen, and the checker refuses it as an
authority. The activation proof asserts that **no second copy of authored
current state remains usable** anywhere in the tree.

---

## D8. CI execution and base selection

**D8.1 — Unconditional job.** Governance validation runs in the unconditional
governance job, never behind affected-target classification: a change that edits
no governance file can still invalidate a projection. Generated state must also
pass formatting, secret scanning, and `git diff --check`; renderer targets that
are indexes keep their existing structural checks, and `validate-scaffold.sh`
gains structural coverage of the `governance/` domain. The v1 layout has **no**
nested `governance/AGENTS.md`.

**D8.2 — Explicit base, one bound genesis exception, and no generic
reactivation.** The base is supplied explicitly by CI and is exclusive: invalid,
missing, unreadable, or not a commit ⇒ fail, with no fallback to `merge-base`,
`HEAD~1`, or any inferred revision.

**D8.2a — Activation-base freshness fence.** PR-3 does not promote the PR-2
candidate merely because its planned source snapshot and candidate bytes are
unchanged. PR-3 first bases its branch on the exact current `main` revision and
records that revision as `activationBaseCommit`. Before 8.2 promotes anything,
and again immediately before 8.5a stages the seam, the genesis extraction is
rerun against that exact commit.

The reusable extraction, comparison, equivalent-result construction, and digest
mechanism is implemented and proven in PR-2 task 6.8. PR-3 task 8.1a invokes
that merged mechanism only; it is not the first implementation or proof of the
freshness rules.

The candidate is identified by this exact content-bound bundle identity:

```json
{
  "schemaVersion": 1,
  "type": "governance-candidate-bundle",
  "members": [
    { "path": "tests/fixtures/governance/candidate/consumers.json", "contentSha256": "<64 lowercase hex>" },
    { "path": "tests/fixtures/governance/candidate/source-manifest.json", "contentSha256": "<64 lowercase hex>" },
    { "path": "tests/fixtures/governance/candidate/state.json", "contentSha256": "<64 lowercase hex>" }
  ],
  "bundleSha256": "<64 lowercase hex>"
}
```

The `members` collection is exactly those three paths, sorted by `path`, with
each digest computed from the member's exact bytes. `bundleSha256` hashes the
canonical `{schemaVersion, type, members}` object with `bundleSha256` omitted.
A commit name, label, or other non-content identifier cannot replace this
identity.

The comparison inputs are the frozen PR-2 candidate and manifests plus the
extraction from `activationBaseCommit`:

```text
primitive source tuples       (including ADR lifecycles and relationships)
relationship tuples
locally verifiable evidence   (delivery and evidence identities)
complete consumer inventory
```

Each collection is canonically serialized and compared byte for byte and field
by field. The check does not reduce freshness to commit identity: a source file
may change while a stale candidate remains byte-identical. An equivalent result
produces `activationFreshnessDigest` over
`{schemaVersion, candidateFreezeIdentity, activationBaseCommit,
primitiveSourceTuples, relationshipTuples, localEvidenceIdentities,
consumerInventory}`. The result object records `candidateFreezeIdentity`,
`activationBaseCommit`, that digest, and `outcome: "equivalent"`. The genesis
attestation binds the complete result, including `activationBaseCommit` and the
freshness digest.

D7.2c retained knowledge contributes exact path/content identities to the local
evidence collection. The candidate side observes S from the frozen manifest;
the activation side observes the explicit base, using the same frozen retained
path set. Unchanged discovery fact classes cannot excuse a byte difference.
This comparison is required at 8.1a and again immediately before 8.5a.

An invalid or changed base, missing or ambiguous extraction, any tuple or
inventory difference, a skipped extraction, or a commit-identity-only check
refuses promotion. The candidate is refreshed and reviewed; it is never
silently patched in PR-3. If the actual PR-3 base changes after the recorded
`activationBaseCommit`, the gate fails and the ceremony restarts from the
current base.

Before final merge, the merge gate rereads `refs/heads/main` and the PR-3
current base SHA and requires the exact equality:

```text
current refs/heads/main == PR-3 current base SHA == attested activationBaseCommit
```

This is separate from `MAN-G02` and post-attestation CI. A mismatch refuses
merge. PR-3 must be updated onto the new exact `main`, freshness rerun, the
seam rebuilt or revalidated, frozen again, the owner attestations recreated,
and hosted checks rerun. No attestation bound to the old base may be reused.

**The activation revision is identified by binding, not by absence.** "The base
carries no registry" is *not* sufficient on its own — every commit before
activation lacks a registry, so any of them could masquerade as the exceptional
base. The genesis evidence binds the **exact source-snapshot identity, the exact
`activationBaseCommit`, the equivalent freshness result and digest, and the
activation change identity**, and the checker admits the exception only when the
supplied base matches that binding:

```text
Genesis exception applies  ⇔  supplied base == genesis.attestations.genesis.activationBaseCommit,
                              AND that base carries no registry,
                              AND the bound activation freshness outcome is "equivalent",
                              AND the activation identity matches.

Any other registry-less base ⇒ FAIL. The registry was deleted, or the wrong
                              revision was supplied.
```

**Version one defines no generic reactivation.** If an activation is reverted,
the repository returns to manual authority and stays there: a replacement
activation is **not** a second genesis and cannot re-run the exception, because
the exception is bound to one activation identity. Restoring the substrate after
a revert requires a new ADR defining a reactivation protocol — one that binds
the prior activation, the revert, the last registry-bearing revision, the
replacement activation, and whether genesis evidence is retained or renewed.

This is a deliberate v1 narrowing, and it forces a correction elsewhere: the
external index's conditional text must not promise a recovery path the history
rule forbids. D7.6 is written to match.

---

## D9. Shared versus independently implemented logic

**Shared — exactly one implementation:** canonical parse and serialization;
collection canonicalization; schema closure; semantic-identity and replacement
digest computation; lifecycle legality; replacement graph, current-identity and
transitive-closure validation; predicate evaluation; readiness derivation;
explanation construction; canonical genesis extraction; candidate-freeze
identity and activation-freshness comparison/result/digest construction; and
pairwise history comparison, including base currentness and post-genesis
first-appearance legality. PR-2 owns implementation and proof of the freshness
mechanism; PR-3 only invokes it.

**Independently implemented:** the conformance suite's *expectations*, where a
proof requires independent re-derivation.

**Deferred to later landings:** any locally consumable authorization-evidence
contract (new ADR); additional completion policies (new ADR); additional gate
predicate names or node kinds (reviewed schema-version change); a nested
`governance/AGENTS.md`; any fact family beyond ADR-0021 §3.

---

## D10. Alternatives considered and rejected

1. **Derive everything from ADR headers, no authored registry.** Rejected on
   evidence: `Status`/`Date`/`Deciders` parse across all 21 ADRs, but `Closes`
   appears in 7 of 21 with prose values and ADR-0020 uses `Decides`. Accepted
   ADRs are immutable, so structure cannot be retrofitted.
2. **Registry beside the ADRs under `docs/decisions/`.** Rejected by ADR-0021
   §1.
3. **Land the registry first and migrate copies later** — the first version of
   this design. **Rejected on review:** it creates the coequal surface the
   proposal prohibits. Nothing makes a file at the canonical path
   non-authoritative, and "inert" is a description, not a mechanism.
4. **A regex scan over all prose as the enforcement mechanism.** Rejected as an
   authority; retained as defense in depth only.
5. **Let the history checker infer its base.** Rejected: a wrong-revision
   comparison looks green.
6. **Store `blockedOn` beside `requires`.** Rejected: the exact
   primitive/derived collapse that produced the defect.
7. **Seed only the nodes named in ADR-0021's examples.** Rejected: it would
   leave most of the 27 measured sequencing copies outside the authority.
8. **Exclude severity from v1.** Rejected: the unresolved-decision projection
   renders it, and a generated table cannot render what the registry does not
   hold. Included as rule-free data instead (D2.3).

---

## D10a. The activation identity, and where the real ceremony happens

The genesis attestation binds an `activationIdentity`. The previous plan placed
the owner's real attestation in **PR-2** while the activation is **PR-3** — so
the identity being bound did not yet exist. Inserting it later would change the
artifact the owner had already attested and restart the ceremony; making it the
eventual merge commit would be self-referential.

**Schema.** `activationIdentity` is a closed typed reference:

```json
{ "type": "github-pull-request",
  "repository": "pulse-ops-ai/secure-home-agent-platform",
  "number": 106 }
```

CI supplies the same value it supplies for the explicit history base, and the
checker compares it byte-for-byte against the value the genesis evidence binds.

**Sequence.** The real ceremony moves to PR-3, where the identity exists:

| Landing | Attestations |
| --- | --- |
| **PR-2** | computes and **freezes** the candidate state, source manifest, consumer inventory, evidence identities, historical-completion preimages, candidate-freeze identity and every digest; implements and proves canonical freshness extraction, comparison, equivalent-result construction, and `activationFreshnessDigest` using **test** fixtures and attestations. It does **not** claim the real activation has been attested. |
| **PR-3** | the branch is based on exact current `main` and records `activationBaseCommit`; the already-proven freshness mechanism is invoked before candidate promotion and immediately before the seam is staged; the draft activation PR is opened first, yielding a stable PR number; that `{repository, number}` is bound as `activationIdentity`; the external index's conditional text is written with the same number; the owner records `MAN-G02`, then the **two real attestations** including the equivalent freshness result; the complete gate re-runs on the post-attestation head; immediately before merge, current `refs/heads/main`, the PR-3 base SHA, and attested `activationBaseCommit` must be equal; the landing merges atomically. |

This keeps PR-2 honest — it proves the machinery, not the ceremony — and leaves
PR-3's "no new authoring" claim true of the *registry content*, which is
promoted unchanged; only the attestation envelopes and the activation identity
are added, and both are the activation's own business.

A preallocated logical activation identifier would also work, but only with its
type, uniqueness rule, relation to the real PR number, and CI input defined.
Version one takes the simpler route: the PR number, allocated by opening the
draft first.

**How the draft is opened before it has a reviewable diff**, decided here rather
than left for an implementer to invent: the activation branch begins with a
single **activation-intent commit** — a short, explicitly non-authoritative note
under the change's own directory recording that this branch will carry the
activation and that it holds no governance authority yet. That is enough to open
a draft PR and allocate the number. It creates no `governance/` path, asserts no
state, and is removed or superseded by the activation content itself.

**Atomicity is a property of every revision, not only of the merged PR.** The
contract forbids any revision containing a canonical `governance/state.json`
beside a surviving hand-authored copy. If the seam were built across several
commits, the intermediate ones would violate that even when the PR squash-merges
correctly. The activation branch therefore has exactly three content commits:

```text
Commit 1   the non-authoritative activation-intent note, used only to
           allocate the PR number

Commit 2   THE COMPLETE SEAM, staged and committed together:
             canonical registry + manifests
             generated regions
             every prose deletion and pointer conversion
             current checker · history checker
             prohibited-copy enforcement · CI integration

Commit 3   the owner-recorded genesis attestations

thereafter verification only — no further repository-content change
```

The candidate-source deletions are authored by task 8.2 and the
`ACTIVATION-INTENT.md` deletion is authored by task 8.2a; 8.5a only stages both
already-authorized deletions in Commit 2. The verification-only tasks 8.5a and
8.6 do not author content.

The implementation agent stops before Commit 3 and before merge. The owner
records single-owner procedural approval (`MAN-G02`, including explicit
acceptance of residual developer-credential risk and confirmation of active
branch/ruleset protections) in PR metadata before Commit 3, and re-confirms
active protections at merge time. The merge gate also rereads
`refs/heads/main` and the PR-3 base SHA and requires both to equal the attested
`activationBaseCommit`. If that equality fails, the owner must refuse merge,
update PR-3 onto the new exact `main`, rerun freshness, rebuild or revalidate
the seam, freeze again, recreate the attestations, and rerun hosted checks. If
active branch/ruleset protection or explicit owner procedural approval is
absent, the owner must not record the real attestations or merge the
activation.

**And the ceremony must be the last thing that happens.** Attesting before the
seam is complete would bind artifacts that later tasks then change, so the
"post-attestation head" would not be final. The order in D11a is therefore:
build the entire seam, freeze it, attest, and re-run everything on that exact
head.

---

## D11. Landing seams

Three substrate landings plus the separately merged PR-2A archive prerequisite.
**All machinery is built and proven before the canonical
registry exists.**

| Landing | Ships | Canonical `state.json`? | Authority posture |
| --- | --- | --- | --- |
| **PR-1** | model, strict reader, collection canonicalization, current checker, its proof net | **no** | none |
| **PR-2A** | only the three D6.5 byte-preserving relocations and their proof; merges before PR-2 resumes | **no** | none |
| **PR-2** | history checker, renderer, query, genesis machinery, canonical freshness extraction/comparison and digest proof, **candidate** seed at a fixture path, full proof net | **no** | none |
| **PR-3** | **atomic activation** after freshness invocation and final base-equality gate | **first appearance** | authoritative |

**PR-3 is indivisible.** It contains, in one change:

```text
governance/state.json                 (canonical path, first appearance)
governance/README.md
governance/STATE.md                   (generated)
genesis attestation + source manifest
activation-base freshness result bound to genesis attestation
generated decision-index regions      + deletion of the copies they replace
generated unresolved-decision regions + deletion of the copies they replace
stable pointers in every enumerated pointer consumer
prohibited-copy enforcement
current-state validation in CI
history validation in CI              (with the D8.2 genesis exception)
validate-scaffold.sh coverage
the human issue #19 mirror transition, evidenced
```

**Why each element is in PR-3 and not later.**

- *Generated regions and pointers* — because a canonical registry beside a
  hand-authored copy is the defect.
- *History validation* — because the first authoritative revision must also be
  the first protected one. If history landed afterwards, a change in between
  could mutate an accepted lifecycle, accepted bytes, a gate predicate, L9's
  prerequisites, issue #57's anchor, or terminal completion evidence; the
  current checker would see an internally valid snapshot and accept it, and once
  history was enabled that corrupted snapshot would already be the base.
- *Prohibited-copy enforcement* — because the deletions it protects happen here.
- *The issue #19 transition* — because otherwise an external mutable authority
  outlives activation.

**PR-2's candidate seed lives at a fixture path** — under
`tests/fixtures/governance/candidate/` — never at `governance/state.json`. It is
validated by the shared current checker and PR-2's history/genesis machinery
using the isolated test-attestation fixtures in D6.6c, so that
PR-3 promotes an already-proven artifact rather than authoring a new one.

**Rollback.** Reverting PR-3 removes `governance/state.json`, the generated
regions, and the pointers **together**, restoring the prior hand-authored copies
from Git history. There is no state in which the registry survives its
migration. The first version's rollback was defective: reverting its activation
landing would have restored the prose while leaving `state.json` behind — two
authorities again, arrived at from the other direction.

**PR #101 follows all three**, as the first consumer, and is untouched until
then.

---

## D12. Contingent decision-date amendment (ADR-0023)

**ACCEPTED ARCHITECTURE / PR-2 AUTHORIZED AT EXACT S.** This section is
subordinate to Accepted ADR-0023 §§1–6. The later exact-S owner authorization
recorded in tasks.md now releases PR #124 implementation. Acceptance alone
did not release it; implementation progress and proof are recorded separately.

**Acceptance-path reconciliation:** the D13 atomic ADR-0024 + ADR-0023 target
selects and consumes the bounded exception under ADR-0021 §12. Its two envelopes
use the pre-transition RFC 3339 rule, not D12's date-only representation.
Neither D12 nor D13 supplies any further manual acceptance or implementation
authority. The receipt and source record retain the joint human evidence.

### D12.1 Closed evidence and shared ownership

Only ADR acceptance/rejection changes shape: exactly
`{transitionDigest, contentDigest, outcome, actor, decisionDate, authority, reviewedIdentity}`.
All existing non-temporal types remain. `decisionDate` is a real calendar date
under ADR-0023 §2, never an RFC 3339 instant. `at`, `gitCommitterAt`, `gitAuthorAt`,
`recordedAt`, unknown members, missing members, and date-or-instant compatibility branches
are refused in this envelope. Proposed ADRs retain `acceptance: null`;
Superseded ADRs retain the immutable original Accepted evidence. Genesis,
completion, withdrawal, and replacement envelopes keep their existing `at`.

The shared model owns parsing, date agreement, provenance validation, digest
projection, history immutability, and derived resolution dates. Git adapters
only observe commit parents, message bytes, encoded author/committer timestamps
and tree bytes. Genesis orchestration, current/history CLIs, renderer and query consume
that model; the amendment does not create another semantic checker.

### D12.2 Separate source-manifest decision evidence

Add the closed `decisionEvidence` entity set to the genesis source manifest,
sorted by `adrId`, with duplicate IDs refused. Its coverage is exactly every
seed ADR carrying acceptance/rejection evidence, including retained acceptance
for a Superseded record; a missing or extra row fails. It is **not** another
canonical registry or a field added to `governance/state.json`.

Each row has exactly:

```text
adrId, decisionDate, actor, sources, transition,
extractionRule, classification, committerUtcDateDiffers, disposition
```

- `sources` is a nonempty set of closed
  `{path, revision, contentSha256, selector}` records, canonically ordered by
  those four fields with duplicates refused. `revision` is a full locally
  observable commit; `selector` is `adr-decision-header-v1` or
  `index-decision-record-v1`. The ADR ID selects the applicable structured
  INDEX record, including an explicitly declared foundational ADR range.
  Include every applicable governed declaration at the common source snapshot,
  and the transition's declaration sources; no conflicting source may be omitted.
- `transition` is exactly
  `{identity, predecessorIdentity, contentDigest, messageSha256, gitAuthorAt, gitCommitterAt}`.
  Both identities use `{class: "local-git-commit", value: <full commit SHA>}`.
  The decided ADR path comes from the corresponding seed record; its bytes at
  `identity` must match `contentDigest`, that seed's decided-byte digest, and
  the common source snapshot. The predecessor observation must establish
  Proposed → Accepted/Rejected, not an already-decided occurrence. The whole
  transition message is byte-bound by `messageSha256`.
- `gitAuthorAt` and `gitCommitterAt` are the author and committer timestamps
  encoded in that exact Git object, respectively, normalized losslessly to
  RFC 3339 UTC. Observing the object establishes these metadata values, not the
  actual wall-clock creation, recording, receipt, publication or materialization
  time. Git permits creator-supplied timestamps; they establish neither human
  identity nor the human decision instant. Neither is copied into `decisionDate`.
  No `recordedAt` alias or untyped actual-recording-time claim is admitted by
  this closed row. Independent recording-system evidence needs its own explicit
  provenance identity/rule outside this row; it is not inferred from Git metadata.
- `extractionRule` is the literal `governed-decision-date-transition-v1`;
  `classification` is `locally-verified` only after all required objects and
  bytes are observed. A missing original object fails, even if a later main
  delivery exists. Acceptance evidence follows D6.2's object-availability rule,
  not the distinct archive-stage durability contract; no archive rule is relaxed.
  Local verification establishes the identified objects/bytes and encoded
  metadata, not independently verified recording time or human identity.
- `committerUtcDateDiffers` is recomputed from UTC date of `gitCommitterAt` versus
  `decisionDate`, never trusted as a claim. If false, `disposition` is `null`.
  If true, it is exactly
  `{kind, decisionDate, committerUtcDate, authority, rationale}`, with kind
  `decision-date-git-committer-date-divergence-v1`, the governed decision date,
  UTC date of the encoded committer timestamp, an existing typed authority
  reference, and nonempty human-reviewed rationale. It must explain
  the agreeing human sources and the exact transition's explicit same-date
  declaration; it cannot repair missing/conflicting authoritative evidence.
  This is a comparison fact, not proof of recording latency, actual chronology
  or a late/early decision. Rationale must not infer such claims from Git
  metadata alone. The generic rule admits either direction of date divergence;
  independent GitHub evidence for ADR-0022 does not become a universal Git rule.

The historical selection table in D12.3 is proposed as an extraction input,
bound to this planning artifact's actual reviewed/merged revision when later
used; this draft is not already reviewed evidence.
A row cannot select a different transition merely by rehashing its own fields.
For subsequent decisions outside that observed corpus, require equally explicit
reviewed transition-selection evidence in the source manifest and the manual
provenance review; enumeration/search alone never proves the selection correct.
An explicit conflicting decision declaration in a selected transition requires
human reconciliation, not suppression of that source.

The current model independently re-observes sources, commit metadata, exact
bytes and transition selection, compares the row date/actor to seed evidence,
and refuses discrepancies. A mechanically valid disposition/authority shape is
not proof of its human authorship: existing MAN-G01 applies. The full manifest
and its decision-evidence rows participate in candidate byte identity and local
evidence freshness. Same primitive digest alone cannot establish freshness.

### D12.3 Generic extraction and the positive historical corpus

Audit all historical terminal ADRs before producing any candidate. For each:

1. Structurally parse governed human decision date and actor; require all
   applicable ADR-header and structured INDEX declarations to agree.
2. Select the exact reviewed transition, not the first Accepted occurrence on
   main, a squash delivery, archive event, or an arbitrary same-byte commit.
3. Observe the expected lifecycle, exact decided bytes, predecessor, and
   transition's explicit decision-date declaration. Observe both encoded Git
   timestamps.
4. Record the closed row and rule above. Same/different Git committer UTC dates
   are both admissible; every difference requires its explicit source-bound disposition.
5. Collect the **complete** failure set. Missing human dates, conflicting
   declarations, unavailable transitions, byte mismatches, wrong selection,
   missing dispositions or unreadable observations block extraction/freeze.
   Never fill a date-only human record with a time of day.

The audited source is durable PR-2A M
`83e6cd8fa7d2d05ab246a39de039129b4056966d`. The rows below preserve the exact
transition selections from that completed audit. The foundational range expands
to eleven separately checked ADRs, not one synthetic decision.

| ADR(s) | decisionDate | Original transition | gitCommitterAt (encoded committer timestamp, UTC) |
| --- | --- | --- | --- |
| ADR-0001–ADR-0011 | `2026-08-05` | `3bb454d5efc0ff9a7a4be834993863eff9fd2978` | `2026-08-05T23:15:25Z` |
| ADR-0012 | `2026-08-06` | `05e88a4dfbfcf0e2c09ac3d2790cb62c6ff7d522` | `2026-08-06T05:25:13Z` |
| ADR-0013 | `2026-08-12` | `d18a1e2e4ff06383a34daf9ffafc961770299b55` | `2026-08-12T15:40:54Z` |
| ADR-0014 | `2026-08-15` | `f8eb78412fe0ae01442b0ba05696e01cb869222d` | `2026-08-15T13:21:50Z` |
| ADR-0015 | `2026-08-15` | `a5cc2a739bd9602e30376400a46ebf7b5bab10f1` | `2026-08-15T16:55:25Z` |
| ADR-0016 | `2026-08-16` | `308177b84081be9afb7760b66ec1955db2558535` | `2026-08-16T13:55:07Z` |
| ADR-0017 | `2026-08-17` | `0b2be16b7d5b8c852f33375cd4bd90329fa405a4` | `2026-08-17T15:43:48Z` |
| ADR-0018 | `2026-08-17` | `4c3c421a8d0731a7b333c06ed7c99d5c6b1fa0bd` | `2026-08-17T22:05:02Z` |
| ADR-0019 | `2026-08-21` | `f18c8797952ebb046211cebefad01b4f18b1b631` | `2026-08-21T10:41:20Z` |
| ADR-0021 | `2026-08-28` | `7d7ac5488bfe390434958b4fd18525d4b13efafd` | `2026-08-28T23:25:10Z` |
| ADR-0022 | `2026-09-01` | `4334a7b040b14911b7b0894aeb14717b0418ee84` | `2026-09-02T08:03:21Z` |

The positive corpus is **21 Accepted, 21 exact transitions, 20 same-date cases,
one decision-date / Git-committer-date divergence, zero Rejected, zero missing transitions**.
ADR-0022 uses the disposition in ADR-0023's Context; its `decisionDate` stays
September 1. Neither this table nor the count exempts later decisions from
audit. Isolated Rejected fixtures prove the unobserved lifecycle branch.

### D12.4 Digest, history, projection and query consequences

The primitive projection excludes `decisionDate` exactly where it currently
excludes acceptance `at`, alongside actor, outcome, authority, reviewed identity
and transition digest. It retains the exact ADR `contentDigest`. The existing
`transitionDigest` preimage, relationship digest and non-self-reference rules
are unchanged. Under identical existing preimage inputs, metadata-only variation
does not change the causal transition identity; that property is **not** a
validator acceptance condition or an in-place correction permission.

History directly refuses a changed decision date after genesis/acceptance/
rejection, including across supersession, independently of digest equality.
It also preserves existing immutable evidence/source-manifest bindings. Test
both unchanged and maliciously recomputed digests. Frozen candidate file hashes,
manifest identity and freshness local-evidence inputs include the date and
Git metadata provenance even though the primitive/seed digest excludes the
attestation metadata. Recompute affected bindings only under later authority.

Render Accepted/Rejected dates from validated `decisionDate`; derive query
`resolvedOn` from the current accepted resolver's date, or `null` if unresolved.
Remove timestamp-shaped `resolvedAt` from this derived-date output, without a
midnight alias. Renderer `--check`, human explanations and JSON query output
must agree. Git metadata provenance may appear only in explicitly labelled audit
output, not as a source for Accepted/Rejected/U-resolution dates. No readiness
predicate, current-clock gating, authorization outcome or other query axis changes.

Post-genesis history obtains a new transition's encoded Git metadata from the
evaluated Git revisions after those objects exist. It must not demand the
containing commit ID inside that same state's bytes, mutate the historical
genesis manifest to add ordinary transitions, or replay genesis as an ordinary
transition path. This preserves the atomic header/registry acceptance seam.

### D12.5 Later source refresh, not a candidate change in this proposal

Acceptance of ADR-0023 and ADR-0024 adds decisions absent from historical M.
Therefore the later owner refresh must name exact post-acceptance main **S**,
containing M and the accepted pair, before reconciling PR #124. Only under
that later authorization, **S replaces M solely as the common genesis
extraction snapshot** in D6.5 and all matching source/attestation bindings.
The historical corpus above remains explicitly bound to M, and the new audit
enumerates every additional terminal decision at S rather than hard-coding 21.

This does **not** rebind archive-stage identities: runner/L4, L5 and L7 retain
`83e6cd8fa7d2d05ab246a39de039129b4056966d` at their exact existing archive roots.
L2/L3 retain their archived-package identities; L6 retains its spike identities.
Observe those unchanged bytes at S. Historical rows' `sourceSnapshotIdentity`
and the eventual general genesis source snapshot all use S, preserving the
one-common-snapshot model. Any affected source-identity preimages, digests and
freeze/freshness evidence must then be rebuilt, never reused by semantic
equivalence. This necessary source refresh changes no archive/disposition or
historical completion proof semantics. No S is selected, no candidate is
regenerated and no candidate digest is updated in this acceptance.

Under D13, the bridge's actual durable main target is the exact
post-acceptance S above; it contains BOTH newly Accepted decisions. This adds
no new archive identity and selects no S before this acceptance is merged.

---

## D13. Contingent one-shot bootstrap bridge (ADR-0024)

**ACCEPTED, CONSUMED AND PERMANENTLY EXPIRED AT DURABLE S.**
ADR-0024 owns the exact scope and expiry, partially refining ADR-0021 only as
reviewed. The supplied prior independent legality disposition and joint owner
instruction are retained in [bridge-verification.md](bridge-verification.md).
The receipt is historical evidence, not an executable checker or authority
for another attempt. Independent final review and PR #130's merge completed;
S is `c82fda72927464d813ec769aee53f4079ebe3b20`. D13.1–D13.3 below retain the
acceptance-stage contract; they grant no new bridge attempt or implementation.

### D13.1 Closed identity and evidence contract

This acceptance-only PR carries one historical receipt at
`openspec/changes/governance-state-substrate/bridge-evidence.json` and a human
verification/source record at `bridge-verification.md` in that same directory.
Both are bound by this acceptance review. These are historical evidence, not a registry,
reusable authorization file, candidate seed or implementation mechanism.

The receipt has exactly `{preimage, bridgeDigest, acceptances}`. Its preimage
has exactly these keys, in this order:

```text
contract, base, temporalProposalLineage, subjects
```

- `contract` is the literal `pre-registry-adr-pair-v1`, never an alias/version
  selector admitting another bridge. No other value is supported by this exception.
- `base` is the exact full locally observed commit identity for live main B,
  using D2.1's `{class: "local-git-commit", value}` shape, not a branch name.
- `temporalProposalLineage` is exactly `{reviewedHead, mergedMain}` with full
  local commit identities `a443e192ee02e66c9fbaefefbadfbb877650ea32` and
  `5815094efcc85164bf9bf95fd0cda03192ebb7dc`, respectively. Compare actual
  ADR-0023 bytes, not the identity strings alone. The rename must already be in B.
- `subjects` is an entity set of exactly two rows, sorted by `id` ascending:
  ADR-0023 and ADR-0024. Each row is exactly
  `{id, path, proposalIdentity, proposalContentDigest, from, to, contentDigest}`.
  `path` is its final canonical ADR filename; `proposalIdentity` is its exact
  reviewed local commit or reviewed `content-sha256` identity under D2.1.
  `proposalContentDigest` hashes the proposal bytes at B. `from` is `Proposed`;
  `to` is `Accepted`; `contentDigest` hashes the final Accepted bytes.
  ADR-0023's proposal hash is
  `86c118c26a1632f6448bf2ce54d262c67ff1d25f7768df0fc90177ee2c38a7fb`.
  ADR-0024's reviewed hash is carried by the receipt, not embedded in its own ADR.

`bridgeDigest` is SHA-256 of the canonical preimage: D3.1 UTF-8/LF JSON,
two-space indent, the field orders above, one trailing LF, no duplicate or
unknown keys, no noncanonical encoding. Nested identity keys are `class, value`;
lineage keys and subject keys use their declared order. SHA-256 values are
64 lowercase hex; commit identities are full commit hashes, never abbreviations.

For each subject, `transitionDigest` hashes this ordered canonical preimage:

```text
{contract: "pre-registry-adr-pair-subject-v1", bridgeDigest,
 subject, from: "Proposed", to: "Accepted", contentDigest}
```

This explicitly domain-separated pre-registry digest is **not** D3.3's ordinary
registry transition digest. No prior/target registry digests are fabricated,
and `priorStateDigest: null` is not a bridge/genesis shortcut. The exception
changes only this pair's carrier/preimage; all ordinary digest semantics remain.

`acceptances` is an entity set sorted by `subject`, exactly those two subjects,
with each row exactly
`{subject, transitionDigest, contentDigest, outcome, actor, at, authority, evidenceIdentity}`.
`outcome` is `accepted`; `actor` is the actual repository owner; `at` is the
exact RFC 3339 UTC timestamp associated with that subject's explicit acceptance
in the controlling evidence source, preserving available precision.
`authority` uses an existing D2.1 typed authority reference, such as the actual
`task-contract`, never an invented GitHub comment. `evidenceIdentity` is an
exact `content-sha256` binding to the retained human instruction and associated
timestamp evidence. Missing source bytes/locators or ambiguous attribution fail
the separate manual provenance gate even if the JSON shape is valid.

Both envelopes use pre-transition ADR-0021 §7a time semantics, not D12's future
date-only schema. A single joint instruction may support both distinct rows;
two digest-bound rows are still required. Prior ADR-0023-only acceptance,
proposal authorization and independent review approval cannot supply either
missing joint instruction. The owner explicitly declares each governed date
for the final header and INDEX record. Date precision does not manufacture `at`.

Human envelopes, actor/time/authority and evidence source are excluded from
the bridge/subject causal preimages. The final receipt bytes and source evidence
are separately pinned by the acceptance review and become immutable at S.
The accepted ADR content digests still bind all their exact final bytes,
including acceptance metadata; excluding an envelope never permits mutation.
No receipt self-digest or containing commit/tree identity appears inside itself.
Final candidate revision/tree and receipt hashes are recorded externally after
those bytes exist; neither accepted ADR contains its own future identity.

### D13.2 Pair process, freshness and complete diff proof

Process proof is owned by this separately authorized acceptance-only PR,
not by PR #124. Before the owner act, review the
Proposed ADR-0024 legality argument and exact proposal/accepted-byte candidates.
Record exact then-current main B before creating the acceptance PR; it must
contain this proposal's reviewed landing, both Proposed ADRs and the rename.
After the explicit joint act, assemble the receipt, structured INDEX records
and required manual mirrors in one atomic candidate. Independent final review
then binds the completed candidate revision/tree and all evidence.

The verification record must enumerate the exact base/target path set and all
ADR lifecycles, U/gate states and landing/authority facts. Accepted ADR bytes and
existing historical acceptance records must be identical; the only lifecycle
deltas are the two subject rows. Review every changed hunk: path allowlisting
alone cannot prove that a planning or README edit hides no new authority.
Only lifecycle metadata/status sentences falsified by acceptance may change in
the two ADR bodies, with an exact before/after allowed-delta manifest. No semantic
rewrite is admitted by stripping arbitrary paragraphs before hashing.

Bind and verify the existing PR #124 remote head
`dcd32f073c4ca6f8da6efd7e38e0f1b327f70e8e`, local reconciliation head
`bffc11c6c1f93b57ada459b04cfcbdad1301ef19`, complete frozen implementation diff
and candidate member bytes, plus PR #101 head
`559d78cc32cc40f8eaa7aba15a961554f3033b43`. Preserve draft/paused state and
record the observations and their limitations; an inaccessible local candidate
cannot be declared unchanged from remote head equality. No frozen digest is
regenerated. The bridge excludes executable governance code, CI/dependency
changes, new authority primitives, canonical state and real genesis attestations.

The complete manual-mirror inventory is reviewed against the base, with
`docs/decisions/INDEX.md`, root `AGENTS.md`, `docs/AGENTS.md` and `docs/README.md`
as known consumers, not a claim that no others exist. Reconcile only current
status and the planning acceptance prerequisites; never edit historical records
or activate generated projections. Both Accepted records explicitly confer no
implementation authority. T.1–T.7 remain unchecked and unexecuted.

Re-read live main and candidate immediately before merge. If either differs
from the authorized/reviewed identities, REFUSE, no rebase/refresh by inference.
Verify `governance/state.json` is absent in B and target and has never appeared
in preceding durable main history; missing/unreadable history is REFUSE.
Similarly prove no earlier singleton/pair consumption. All ADR-0024 §5
preconditions are conjunctive, including actual human provenance review.

Every new commit made reachable on main must preserve the pair invariant:
neither can be accepted earlier than the other. The single pair-changing
candidate commit must be retained in S's durable ancestry for original-transition
replay; a merge wrapper with the same tree is not a second use. The actual main
target must have exactly the reviewed candidate tree and the authorized B as
its preceding main state. Do not silently squash away the bound original pair
object. Record original transition identity and actual main S **after** merge
in external/post-transition evidence, not inside either identity's own bytes.

### D13.3 One-shot expiry and no reset

Expiry is derived from durable history: the legal pair at S consumes the bridge
as it selects it. There is no enabled/remaining-use field. Any subsequent
pre-registry acceptance under ADR-0024 is refused, even after a revert, attempted
ADR deletion, bridge alias/version, or changed subject IDs. Canonical state
appearing first makes the bridge unusable permanently, not merely while that
file exists. An earlier singleton is an illegal history, not half a remaining
allowance. A failed attempt, stale base or changed reviewed bytes grants no
retry authority; re-establishing authority requires new reviewed architecture.

### D13.4 Historical retention and PR-2 handoff

Record exact resulting `refs/heads/main` as S and prove expiry. Under this
bridge S is D12.5's common source snapshot, not a later arbitrarily
chosen main, candidate head or synthetic merge. The future PR #124 owner
authorization must name exact S. If main changes before that handoff, STOP
rather than silently substituting another source or refreshing authority.

Later separately authorized PR-2 observes both Accepted ADRs, the exact original
pair transition, both governed decision dates, the complete bridge receipt and
its human evidence. Retain the original RFC 3339 envelopes as source evidence;
the canonical ADR evidence uses D12 `decisionDate` after the temporal decision
is operative. The receipt is not accepted as an ordinary registry transition
digest or a real genesis attestation. Preserve non-self-reference, all-ADR audit,
history immutability, full source/freshness bindings and the raw unattested
candidate's required refusal. No bridge evidence erases ADR-0022's historical
process inconsistency: require a separate explicit source/provenance disposition
where genesis needs it, never a claim of retrospective authorization.

Only the common source snapshot becomes S. L4/L5/L7 archived-package identities
remain exact M `83e6cd8fa7d2d05ab246a39de039129b4056966d` at their exact roots;
L2/L3 and L6 bindings are unchanged. The historical M temporal corpus stays
bound to M; the S audit enumerates every terminal decision including both new
members. No source row, candidate or digest is refreshed here or in the bridge
acceptance-only PR. Under later PR-2 authority, retain/revalidate delivered
4.x/5.x behavior, complete T.1–T.7 and its full proof, regenerate/freeze, then
obtain independent PR-2 review and merge. PR-3 requires its own later authority,
real owner ceremony and atomic canonical activation. ADR-0020 and PR #101 wait
for the canonical mechanism and their own authority, never bridge precedent.
