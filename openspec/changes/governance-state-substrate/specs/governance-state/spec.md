# governance-state Specification Delta

Current governance state is not authored here. Use [the canonical registry](../../../../../governance/state.json),
[its generated projection](../../../../../governance/STATE.md), or
`node scripts/query-governance-state.mjs --json` from the repository root.
Normative requirements, scenarios and source-era review records below retain
their contract or historical meaning; they are not independent live-state answers.
Registry data grants no implementation or runtime authority.

> These requirements define the governance contract, not current lifecycle or
> implementation authority. The historical bridge envelopes retain their
> original evidence; current answers come only from canonical governance.

## ADDED Requirements

### Requirement: The registry is the sole authored authority in a closed canonical representation

The repository SHALL carry one authored governance-state authority at the root
path `governance/state.json`. Its schema SHALL be closed: the top-level
collections and every record field are enumerated, and any field not enumerated
is rejected rather than ignored.

The representation SHALL be canonical, not merely whatever a host JSON parser
accepts. Duplicate object keys SHALL be rejected **before** object construction,
so that a later key cannot silently overwrite an earlier one. Serialization
SHALL be deterministic: the same logical state SHALL produce the same bytes.

A malformed, noncanonical, or unreadable registry SHALL fail closed. It SHALL
NOT be interpreted as an empty registry, as an unsatisfied-but-healthy state, or
as any other derived answer.

#### Scenario: A well-formed canonical registry validates

- **GIVEN** `governance/state.json` whose fields are all enumerated by the
  closed schema and whose serialization is canonical
- **WHEN** the current-revision checker runs
- **THEN** it passes and reports the registry's schema version

#### Scenario: A duplicate key is rejected before it can overwrite

- **GIVEN** a registry whose JSON text contains the same key twice within one
  object, where a permissive parser would keep the last occurrence
- **WHEN** the checker parses it
- **THEN** it fails naming the duplicated key, and the second occurrence never
  reaches the model

#### Scenario: An unknown field is rejected, not ignored

- **GIVEN** a registry carrying a field the closed schema does not enumerate,
  including any field asserting an authorization grant
- **WHEN** the checker runs
- **THEN** it fails naming the unknown field and its path

#### Scenario: Noncanonical serialization is refused

- **GIVEN** a registry that is valid JSON but not the canonical serialization of
  its own logical content
- **WHEN** the checker runs
- **THEN** it fails, and reports the canonical form it expected

#### Scenario: Logically equal collections serialize identically

- **GIVEN** two registries differing only in the order of members within a
  set-valued relationship, such as `["runner/GATE-U4","runner/L8"]` against
  its reverse
- **WHEN** each is canonicalized
- **THEN** they produce identical bytes, and identical `primitiveDigest`,
  `relationshipDigest`, and transition identities

#### Scenario: A duplicate collection member is rejected

- **GIVEN** an entity collection containing two records with the same stable
  identifier, or a set-valued relationship naming the same member twice
- **WHEN** the checker runs
- **THEN** it fails naming the duplicate, which is never silently deduplicated

#### Scenario: A malformed registry never becomes an empty one

- **GIVEN** a truncated or syntactically invalid `governance/state.json`
- **WHEN** any consumer — checker, renderer, or query — reads it
- **THEN** every one of them fails closed, and none reports a derived
  governance answer

---

### Requirement: Every collection is classified, ordered, and duplicate-free

Each collection in the registry SHALL carry a schema-declared class, and its
canonical form SHALL follow from that class.

**Entity collections** — decisions, questions, gates, landings, and external
references — SHALL be canonically ordered by stable identifier, and duplicate
identifiers SHALL be rejected.

**Set-valued relationships** — `resolves`, `supersedes`, `requires`, `sources`,
and identity `scope[]` collections — SHALL be canonically sorted, SHALL reject
duplicate members, and SHALL carry no order meaning: two orderings of the same
members are the same value and SHALL produce identical bytes and identical
digests. An identity `scope[]` is the canonical-path-set specialization of this
class: members are canonical repository-relative paths sorted lexicographically.

**Sequence-valued fields** SHALL exist only where order is explicitly semantic,
SHALL preserve authored order, and SHALL be included in the identity-bearing
preimage precisely because their order carries meaning.

**Completion-envelope entity sets** — the members of
`attestations.genesisCompletion` and `archivedOpenSpec.members[]` — SHALL be
keyed by `landingId` and `path`, respectively, canonically ordered by that key,
and SHALL reject duplicate keys. A digest reassociated with more than one
landing is also rejected. Their preimages SHALL contain labelled tuples or
member objects, not bare digest values.

**Policy-evidence identity sets** — every policy-specific evidence-identity
collection — SHALL be canonically sorted by member bytes, SHALL carry no order
meaning, and SHALL reject duplicates.

The genesis source manifest's `historicalCompletions[]` SHALL use the same
entity-set class, keyed and sorted by `landingId`, with duplicate keys rejected.
Its `waivedMinimumArtifacts[]` SHALL use the same set-valued class with the
closed requirement-token vocabulary defined below. Neither adds a class or
changes the outer completion-envelope canonicalization.

These are the five and only five collection classes in v1. An unclassified
collection SHALL be a schema error.

#### Scenario: Reordering a set-valued relationship changes nothing

- **GIVEN** a registry whose `requires` members are reordered
- **WHEN** the canonical bytes and every digest are recomputed
- **THEN** all are unchanged, and history validation reports no change

#### Scenario: Reordering a semantic sequence is a change

- **GIVEN** a registry whose reviewed ordering intent is reordered
- **WHEN** the identity-bearing preimage is recomputed
- **THEN** the corresponding identity changes, and history validation treats it
  as an in-place mutation of a rule input

#### Scenario: An unclassified collection is refused

- **GIVEN** a collection the schema does not classify as one of the five v1
  classes — entity, set-valued, sequence-valued, completion-envelope entity set,
  or policy-evidence identity set
- **WHEN** the checker runs
- **THEN** it fails rather than choosing a canonical rule by inference

---

### Requirement: Program-node identifiers are namespaced, and shorthand is refused

Every program node SHALL carry a namespaced stable identifier —
`runner/L2` … `runner/L10`, `runner/GATE-U6`, `runner/GATE-U4` — used
byte-for-byte identically in registry entity identifiers, prerequisite
references, source-manifest rows, query arguments, generated projections,
fixtures, hostile mutations, and any later decision transition.

The range begins at `runner/L2` because `runner/L1` is not an active node: the
program event it names is not admissible as a landing entity (see the
whole-program requirement below). It appears only in the genesis source manifest
and generated historical context, where it is a display label rather than a
registry identity.

A bare form such as `L8` SHALL NOT be an accepted alias. It is an unregistered
identifier and therefore a dangling reference, and the checker SHALL fail rather
than resolve it.

#### Scenario: The namespaced identifier resolves

- **GIVEN** a prerequisite naming `runner/L8`, which the registry declares
- **WHEN** the graph is resolved
- **THEN** it resolves, and the same spelling appears in every projection and
  query result

#### Scenario: Shorthand is a dangling reference, not an alias

- **GIVEN** a prerequisite naming `L8` while the registry declares `runner/L8`
- **WHEN** the checker runs
- **THEN** it fails as a dangling reference — inferring the namespace would make
  a closed graph resolvable by guesswork

---

### Requirement: The post-genesis runner node identity set is closed

Genesis establishes the complete v1 set of runner node concepts: the gate and
landing identities that make up the representable program. After genesis, that
conceptual identity set is closed. A gate or landing identity first appearing
in a later registry revision is legal only as a replacement identity carrying a
valid, paired `replaces` / `replacement` transition for an existing node. A
new identity without that relationship is refused even when its target-state
fields are otherwise valid; v1 has no unlinked node-introduction path.

The replacement identity SHALL preserve the replaced node's kind and carry a
valid replacement digest and attestation. The two-revision history model SHALL
prove that the replaced identity was current in the base revision and that the
new identity, relationship, digest, and attestation arrived together. A
genuinely new conceptual runner node is outside v1 and requires a later
schema-version decision or ADR; it SHALL NOT be introduced by silently adding
an ordinary gate or landing record.

The current-revision model SHALL validate only target-state manifestations of
this rule: paired replacement shape, digest and attestation validity, kind and
policy compatibility, replacement-graph acyclicity and fork freedom, final
currentness, complete target-state dependent closure, current references to
current prerequisites, and preservation of historical references on
non-current records. It SHALL NOT claim to prove that a target was current
before the revision or that a first appearance is a post-genesis replacement;
those are two-revision facts.

#### Scenario: An unlinked post-genesis node introduction is refused

- **GIVEN** a base and target registry where a gate or landing identity first
  appears after genesis without a paired `replaces` / `replacement` transition
- **WHEN** history validation runs
- **THEN** it fails — a new runner identity alone is not a sanctioned rule or
  conceptual-node introduction

#### Scenario: A genuinely new conceptual runner node is refused in v1

- **GIVEN** a post-genesis target that adds a runner concept rather than
  replacing an existing current gate or landing
- **WHEN** history validation runs
- **THEN** it fails and requires a later schema-version decision or ADR

---

### Requirement: The decision lifecycle is a closed vocabulary with a closed transition matrix

Each decision record SHALL carry a lifecycle from the closed vocabulary
`Proposed`, `Accepted`, `Superseded`, `Rejected`.

The legal transitions SHALL be exactly:

| From | To | Required evidence |
| --- | --- | --- |
| `Proposed` | `Accepted` | human acceptance attestation, final accepted-byte SHA-256, atomic registry/header transition |
| `Proposed` | `Rejected` | human rejection attestation bound to the final rejected bytes by SHA-256 |
| `Accepted` | `Superseded` | a **new** accepted decision recording a valid `supersedes` relationship |

Every other transition SHALL be refused, including `Accepted -> Proposed`,
`Accepted -> Rejected`, `Rejected -> Proposed`, `Rejected -> Accepted`, and
`Proposed -> Superseded`. `Rejected` and `Superseded` are terminal.

Once accepted or rejected, the decision document's bytes SHALL be immutable and
pinned by content SHA-256. `resolves` and `supersedes` SHALL be authored
relationships in the registry, mirrored by the decision's structurally parseable
relationship header.

#### Scenario: A legal acceptance transition validates

- **GIVEN** a decision moving `Proposed -> Accepted` with its human acceptance
  attestation, accepted-byte SHA-256, and header transition arriving together
- **WHEN** the checkers run
- **THEN** they pass, and the accepted bytes become immutable

#### Scenario: An accepted decision cannot return to proposed

- **GIVEN** a registry that moves an accepted decision back to `Proposed`
- **WHEN** history validation runs
- **THEN** it fails naming the illegal transition, whatever else agrees

#### Scenario: Accepted bytes cannot change

- **GIVEN** an accepted decision whose document bytes are edited so that the
  file no longer matches its recorded content SHA-256
- **WHEN** the current-revision checker runs
- **THEN** it fails naming the decision and both digests

#### Scenario: Supersession does not rewrite the superseded document

- **GIVEN** a new accepted decision recording `supersedes` against an older
  accepted one
- **WHEN** the checkers run
- **THEN** they pass only while the older document's bytes and its historical
  `Status: Accepted` header are unchanged; rewriting that header to
  `Superseded` fails

#### Scenario: A superseded lifecycle without a superseding decision is refused

- **GIVEN** a registry recording a decision as `Superseded` with no current
  accepted decision supplying a valid `supersedes` relationship to it
- **WHEN** the checker runs
- **THEN** it fails — supersession is a relationship, not an editable status

---

### Requirement: Question resolution and gate satisfaction are derived, never authored

Each question record SHALL carry a stable identifier and canonical document
anchor. It SHALL NOT carry an authored lifecycle or `resolved` boolean.
Resolution SHALL be derived solely from a current **accepted** decision's
`resolves` relationship.

Each gate record SHALL carry a predicate drawn from a closed, named vocabulary
evaluated by the model, together with its source references. It SHALL NOT carry
an authored `satisfied` boolean, and its predicate SHALL NOT be arbitrary code
or an editable expression.

A question with more than one current resolver SHALL be invalid. A predicate
that cannot be evaluated unambiguously SHALL leave its gate **unsatisfied** and
the checker SHALL fail closed.

#### Scenario: Resolution follows the accepted resolver

- **GIVEN** exactly one current accepted decision whose `resolves` names a
  question
- **WHEN** the model derives that question's state
- **THEN** it reports resolved, and names the resolver and its acceptance date

#### Scenario: A proposed resolver resolves nothing

- **GIVEN** a decision whose `resolves` names a question while its lifecycle is
  `Proposed`
- **WHEN** the model derives that question's state
- **THEN** it reports the question open, and the gate depending on it
  unsatisfied

#### Scenario: An authored resolution boolean is refused

- **GIVEN** a question record carrying `resolved: true` alongside a decision's
  `resolves` relationship
- **WHEN** the checker runs
- **THEN** it fails as an unknown field — the conclusion may not be stored
  beside the fact it is derived from

#### Scenario: Two current resolvers invalidate the question

- **GIVEN** two current accepted decisions whose `resolves` both name the same
  question
- **WHEN** the checker runs
- **THEN** it fails naming the question and both resolvers

#### Scenario: An unevaluable predicate is unsatisfied, never assumed

- **GIVEN** a gate whose predicate references a missing entity or cannot be
  evaluated unambiguously
- **WHEN** the model evaluates it
- **THEN** the gate is unsatisfied, the checker fails closed, and no alternate
  derivation is produced

---

### Requirement: Landings carry immutable rule inputs and a closed delivery lifecycle

Each landing or program node SHALL carry a stable identifier, a kind, a typed
external authority anchor, a prerequisite identifier set, and — for every
landing kind — a delivery lifecycle and a completion-policy identity. A gate
has no delivery object or completion policy.

For v1, the policy is selected when the landing identity is introduced,
independently of its lifecycle: `implementation-landing` SHALL carry
`reviewed-delivery-v1`, and `spike-landing` SHALL carry
`reviewed-spike-evidence-v1`. The selected policy SHALL remain unchanged while
the landing moves through `Planned`, `InProgress`, `Complete`, or `Withdrawn`.
`completion` and `withdrawal` are both `null` for `Planned` and `InProgress`;
`Complete` carries completion evidence and `Withdrawn` carries withdrawal
evidence, with the same policy identity in either terminal state.

Delivery lifecycle SHALL be the closed vocabulary `Planned`, `InProgress`,
`Complete`, `Withdrawn`, with legal transitions `Planned -> InProgress`,
`Planned -> Complete`, `Planned -> Withdrawn`, `InProgress -> Complete`,
`InProgress -> Withdrawn`. `Complete` and `Withdrawn` are terminal.

The current-revision model validates only the target snapshot's lifecycle,
policy, evidence, and replacement shape. Whether a lifecycle edge or a
replacement first appearance was legal is a two-revision history property and
SHALL be proved by the history entry point.

The following SHALL be identity-bearing rule inputs, not ordinary mutable
fields: the gate predicate definition and its source references; a node's kind;
a landing's prerequisite identifier set; its typed external authority anchor;
its completion-policy identity; and reviewed ordering intent where it changes
readiness. Version one SHALL permit **no in-place mutation** of these on an
existing identity. An identity-bearing rule input SHALL NOT be changed **in place**. A changed rule
SHALL be introduced as a **new stable identity carrying an explicit typed
replacement relationship** to the identity it replaces, and the old record SHALL
remain immutable.

The replacement relationship SHALL be closed:

- it is carried by the **new** node as `replaces: "<oldId>"`; the old record is
  never edited;
- `replaces` and `replacement` are paired optional fields on both gate and
  landing records; a replacement carries both, and an ordinary record carries
  neither transition; a one-sided pair is invalid;
- exactly one old identity per replacement, and an identity SHALL be replaced at
  most once — chains are legal, forks are not;
- the replacement graph SHALL be acyclic;
- **currency SHALL be derived**, never authored: a node is current iff no node
  directly names its ID in `replaces`;
- no two distinct nodes SHALL directly name the same target in `replaces`; this
  is fork refusal, while whether the target was current before the change is a
  separate pairwise history rule, and chains remain legal;
- a replacement SHALL preserve `kind`;
- dependent prerequisite references SHALL NOT be auto-migrated. In the target
  state, the replacement closure SHALL be complete: every affected current
  dependent represented by the target graph SHALL carry its own replacement
  identity and map every replaced prerequisite to the corresponding new
  identity. A current target node naming a replaced identity, or an incomplete
  target-state closure, SHALL be refused;
- non-current historical nodes SHALL retain their original prerequisite
  references, including references to non-current identities. The current-graph
  rule applies only to current identities; historical records remain immutable
  and queryable;
- the replaced identity SHALL remain queryable, reporting its replacement, and
  SHALL satisfy no current prerequisite; readiness SHALL be evaluated only over
  current identities;
- the transition SHALL bind a `replacementDigest` over complete, labelled
  `oldSemanticIdentityDigest` and `newSemanticIdentityDigest` values, with a
  human attestation excluded from its own preimage. Each semantic identity binds
  the node id, kind, every applicable identity-bearing rule input — including a
  gate's canonical `sources` set — and explicit nulls for non-applicable inputs;
  no unlabelled or omitted changed-value set is permitted;
- a replacement landing SHALL begin `Planned` with the policy selected for its
  kind, no completion or withdrawal evidence, and SHALL NOT inherit the old
  landing's lifecycle, policy evidence, or terminal evidence. A replacement gate
  carries no delivery lifecycle or completion policy;
- the new identity and its attestation SHALL arrive in the same revision, and
  the relationship SHALL NOT thereafter be removed or repointed.

Prerequisite readiness SHALL be derived: a landing prerequisite is satisfied
only when its delivery lifecycle is `Complete` **and** every required completion
identity and attestation validates. `Planned` and `InProgress` never satisfy a
prerequisite. A landing SHALL NOT carry an authored `blockedOn`.

#### Scenario: Readiness is derived from validated completion

- **GIVEN** a landing whose prerequisites are a gate and another landing
- **WHEN** the model evaluates readiness
- **THEN** it reports `Ready` only when the gate's predicate is satisfied and
  the prerequisite landing is `Complete` with validating completion evidence,
  and otherwise reports `NotReady` with the unsatisfied identifiers

#### Scenario: A prerequisite set cannot be edited in place

- **GIVEN** a revision removing `runner/L8` from `runner/L9`'s prerequisite set
- **WHEN** history validation runs
- **THEN** it fails, even though the resulting derived answer is internally
  consistent

#### Scenario: An authority anchor cannot be repointed in place

- **GIVEN** a revision repointing `runner/L9`'s external authority anchor away from
  GitHub issue #57
- **WHEN** history validation runs
- **THEN** it fails naming the identity-bearing rule input

#### Scenario: A gate predicate cannot be mutated in place

- **GIVEN** a revision changing the `runner/GATE-U4` predicate definition
- **WHEN** history validation runs
- **THEN** it fails, independently of whether the gate's derived result changed

#### Scenario: A legal target-state replacement has a complete identity closure

- **GIVEN** a target registry containing historical records for
  `runner/L8`, `runner/L9`, and `runner/L10`, plus
  `runner/L8-v2` replacing `runner/L8`, `runner/L9-v2` replacing `runner/L9`
  and requiring `runner/L8-v2`, and `runner/L10-v2` replacing `runner/L10` and
  requiring `runner/L9-v2`, with each replacement digest and attestation valid
- **WHEN** the current-revision model evaluates the target state
- **THEN** it passes; every old record and its historical prerequisite reference
  is unchanged; the three new identities are derived current; the old ones are
  derived non-current; and every replacement landing begins `Planned` rather
  with its kind-selected completion policy rather than inheriting completion

#### Scenario: A replacement chain has exactly one current identity

- **GIVEN** three same-kind records `runner/L8-v1`, `runner/L8-v2`, and
  `runner/L8-v3`, where `runner/L8-v2` directly replaces `runner/L8-v1` and
  `runner/L8-v3` directly replaces `runner/L8-v2`
- **WHEN** the model derives current identities
- **THEN** only `runner/L8-v3` is current; `runner/L8-v1` and `runner/L8-v2`
  remain immutable, historical, and queryable with their original direct
  replacement relationships, and no currentness rule follows a successor chain
  indirectly

#### Scenario: An incomplete current replacement closure is refused

- **GIVEN** a replacement of `runner/L8` that replaces only its direct dependent
  while a second-level current dependent still names the old identity, or a
  current dependent still names any replaced identity
- **WHEN** the checker runs
- **THEN** it fails naming the incomplete transitive closure — references are
  repointed by replacing the affected dependents in the same reviewed revision,
  never rewritten by the model; an old non-current historical record retaining
  its original reference is not itself a failure

#### Scenario: A forked or cyclic replacement is refused

- **GIVEN** two nodes replacing the same identity, or a replacement cycle
- **WHEN** the checker runs
- **THEN** it fails — currency would otherwise be underivable

#### Scenario: A replacement changing kind is refused

- **GIVEN** a replacement whose `kind` differs from the identity it replaces
- **WHEN** the checker runs
- **THEN** it fails

#### Scenario: A replacement cannot inherit delivery state

- **GIVEN** a replacement landing carrying `Complete`, `Withdrawn`, completion
  evidence, or withdrawal evidence at introduction, or a replacement gate
  carrying a delivery lifecycle
- **WHEN** the current-revision checker runs
- **THEN** it fails; a replacement landing starts `Planned` and a replacement
  gate carries no delivery state

#### Scenario: A replacement digest binds complete old and new identities

- **GIVEN** a replacement whose digest omits, swaps, or mislabels an old or new
  semantic-identity value, including a gate source set, prerequisite set, or
  authority anchor
- **WHEN** the current-revision checker runs
- **THEN** it fails; the digest preimage is the complete labelled pair, not a
  caller-supplied list of values that differ

#### Scenario: Withdrawal follows its own typed protocol

- **GIVEN** a target snapshot with a landing at `Withdrawn` and a
  `withdrawalDigest` binding the landing identity, an allowed source lifecycle,
  the authority anchor and typed withdrawal evidence, plus its human
  attestation
- **WHEN** the current-revision checker runs
- **THEN** it passes the target-state protocol; the landing satisfies no
  prerequisite and the query reports the withdrawal without asserting it was
  authorized. A predecessor lifecycle and immutability thereafter are not
  inferred by this checker; those are PR-2 history proofs.

#### Scenario: Withdrawal without its evidence is refused

- **GIVEN** a landing moved to `Withdrawn` with no withdrawal digest,
  evidence or attestation
- **WHEN** the current-revision checker runs
- **THEN** they fail — `Withdrawn` is terminal and may not be reached by
  assertion

#### Scenario: A cycle in prerequisites is refused

- **GIVEN** prerequisite relationships forming a cycle
- **WHEN** the checker runs
- **THEN** it fails naming the cycle, and no readiness answer is produced

---

### Requirement: Completion is an identity-bound transition under a closed policy vocabulary

Completion-policy identity SHALL be the closed vocabulary
`reviewed-delivery-v1` and `reviewed-spike-evidence-v1`. There SHALL be no
generic legacy or bootstrap escape-hatch policy.

The policy SHALL be selected at landing-identity introduction, not at
completion. An `implementation-landing` SHALL use `reviewed-delivery-v1`, and
a `spike-landing` SHALL use `reviewed-spike-evidence-v1`; a `gate` has no
completion policy. A `Planned -> Complete` or `InProgress -> Complete`
transition SHALL preserve the already selected policy and may add only the
policy-valid completion evidence. Assigning a policy during completion, or
changing the selected policy as part of completion, SHALL be refused as an
identity-bearing in-place mutation. Replacement landings likewise begin
`Planned` with their selected policy already present.

For ordinary post-genesis completion, `reviewed-delivery-v1` SHALL use the
stable completion envelope and its exact closed evidence branch defined below.
Seeded Complete landings SHALL use the distinct closed historical variant
defined below, with the same policy-specific evidence branch. Delivery evidence
SHALL require the child
archived OpenSpec identity and a delivered identity whose class is either
`local-git-commit` or `content-sha256`, with the required canonical scope.
`reviewed-spike-evidence-v1` SHALL use its own exact closed evidence branch,
requiring the authority issue from the landing, merged evidence PR and commit,
canonical evidence root, evidence-manifest identity, findings identity, and
human completion attestation; it SHALL explicitly require **no** OpenSpec
archive. No evidence branch may contain fields from the other branch.

Every **post-genesis** completion SHALL be the stable envelope with exactly
`from`, `to`, `digest`, `evidence`, and `attestation`. `from` SHALL be `Planned`
or `InProgress`, `to` SHALL be `Complete`, and PR-2 SHALL prove that `from`
equals the prior revision's lifecycle. The completion preimage SHALL bind the
landing identifier, those prior and target lifecycles, the landing's
authority-anchor identity, the landing's completion-policy identity, and the
complete policy-specific `evidence` object. The evidence policy value is a
checked discriminator mirror of the landing policy, not a second authority;
the landing owns the authority anchor. The delivered identity's canonical
scope is its sole scope field; an unscoped commit hash or a duplicate
`deliveredScope` field SHALL be refused.

This ordinary completion digest applies to a completion **transition** observed
between two registry revisions. It SHALL NOT be used for a genesis historical
completion, which observes a state rather than a transition and is governed by
its own digest below.

A required identity that is opaque or unavailable SHALL NOT be a valid
completion proof: the checker SHALL fail closed, leave the landing unsatisfied,
and report `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`.

#### Scenario: A planned governed delivery completes without changing policy

- **GIVEN** a base revision with a `Planned` implementation landing carrying
  `reviewed-delivery-v1` and a complete semantic identity, and a target revision
  that changes only its lifecycle to `Complete` while adding the stable
  completion envelope with `from: "Planned"`, the complete reviewed-delivery
  evidence branch, and its human completion attestation required by that
  already-selected policy
- **WHEN** the two-revision checker validates the completion
- **THEN** it passes; the policy and semantic identity are unchanged, and the
  landing's `Complete` lifecycle satisfies dependent prerequisites

#### Scenario: Completion cannot assign or change its policy

- **GIVEN** a base revision with a `Planned` implementation landing carrying
  `reviewed-delivery-v1`, and a target `Complete` revision that assigns a policy
  where none existed or changes it to `reviewed-spike-evidence-v1`
- **WHEN** history validation runs
- **THEN** it fails as an identity-bearing completion-policy mutation; the
  landing must have selected its policy before the completion transition

#### Scenario: An arbitrary commit is not completion evidence

- **GIVEN** a landing record naming an existing repository commit with no
  scoped delivered identity, policy-specific evidence, or attestation
- **WHEN** the checker validates the completion
- **THEN** it fails, the landing does not satisfy any prerequisite, and the
  checker reports `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`

#### Scenario: An arbitrary issue plus merged PR is not spike evidence

- **GIVEN** a `reviewed-spike-evidence-v1` completion naming a syntactically
  valid issue and a merged PR, without the bound evidence root, manifest digest,
  findings identity, and attestation
- **WHEN** the checker validates it
- **THEN** it fails naming the missing bound evidence

#### Scenario: A retrospective OpenSpec archive cannot substitute for the no-OpenSpec fact

- **GIVEN** a spike completion supplying a newly created OpenSpec archive in
  place of the explicit "not applicable" fact its policy requires
- **WHEN** the checker validates it
- **THEN** it fails — the policy's no-archive requirement is not satisfiable by
  manufacturing one

#### Scenario: An unknown completion policy is refused

- **GIVEN** a landing whose completion-policy identity is outside the closed
  vocabulary, including any generic legacy policy
- **WHEN** the checker runs
- **THEN** it fails naming the unknown policy identity

#### Scenario: Terminal delivery evidence cannot later change

- **GIVEN** a landing already `Complete`, whose delivery evidence is mutated or
  removed in a later revision
- **WHEN** history validation runs
- **THEN** it fails

---

### Requirement: reviewed-delivery-v1 uses a closed whole-change archived OpenSpec identity

For an ordinary post-genesis completion, the `delivery.completion` value for
either supported policy SHALL be one stable transition envelope with exactly
`from`, `to`, `digest`, `evidence`, and
`attestation`. No optional fields are permitted:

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

The `from` value SHALL be `Planned` or `InProgress`, and `to` SHALL be exactly
`Complete`. PR-2 SHALL prove that `from` equals the prior revision's lifecycle.
`digest` and `attestation.digest` SHALL equal the recomputed
`completionDigest`. The preimage takes `authorityAnchor` from the landing's
immutable `authorityAnchor` and `completionPolicy` from the landing's
immutable `delivery.completionPolicy`; neither is duplicated in the envelope.
The `evidence.policy` value is a required checked discriminator mirror of the
landing policy, not an independent fact. `delivery.withdrawal` is a sibling
envelope, not completion evidence, and SHALL never satisfy this requirement.
Unknown fields, aliases, and fields belonging to another policy SHALL be
refused.

For `reviewed-delivery-v1`, `evidence.deliveredIdentity` SHALL be either a
`local-git-commit` with an existing commit and a nonempty canonical `scope[]`,
or a `content-sha256` with exactly one canonical repository-relative path in
`scope[]`; the checker SHALL verify the selected commit tree or exact artifact
bytes. An `external-git-commit` is opaque and SHALL not satisfy completion.
`archivedPackageIdentity` SHALL remain `local-git-commit` only: the archived
package lands on the default branch by construction, so its stage is always
locally observable. `reviewedIdentity` SHALL be either a `local-git-commit` or a
`content-sha256`, both being ADR-0021 §7a identity classes, because the reviewed
snapshot is NOT guaranteed to survive delivery — see the merge-method
independence requirement below. This preserves the accepted commit-or-artifact
alternative for delivered work without weakening archive provenance.

The complete `reviewed-spike-evidence-v1` evidence branch SHALL be exactly:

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

The spike branch has no optional fields. `openSpecApplicability` is mandatory
and has exactly the one v1 value `not-applicable`; omission, aliases, `null`,
booleans, or any other string SHALL fail closed. The branch contains no
`archivedOpenSpec`, `deliveredIdentity`, `deliveredScope`, or nested attestation
member. The landing's typed `authorityAnchor` is the required authority issue
and is not copied into the evidence branch. `mergedEvidencePullRequest` is
supporting external provenance, not offline proof. The local merged commit
must cover the complete evidence-root scope; the manifest and findings
identities must be locally verified. The envelope attestation remains required.
An arbitrary issue and PR pair cannot satisfy this branch. A retrospective
archive cannot replace this explicit no-OpenSpec applicability fact. Because
the completion preimage includes the complete evidence branch,
`openSpecApplicability` participates in `completionDigest`. Unknown fields,
aliases, and fields belonging to another policy SHALL fail closed.

The nested `archivedOpenSpec` object SHALL have exactly this closed shape:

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

Both JSON blocks above are EXAMPLES of one valid variant, not the sole closed
shape. They show a commit-backed `reviewedIdentity`; the content-backed variant
is equally valid and is spelled:

```json
{
  "reviewedIdentity": {
    "class": "content-sha256",
    "value": "<SHA-256 of the accepted review artifact's exact bytes>",
    "scope": [
      "openspec/changes/archive/YYYY-MM-DD-<canonical-change-id>/preimplementation-review.md"
    ]
  }
}
```

`scope[]` for that variant SHALL contain exactly that one archived member path.
`archivedPackageIdentity` has no such variant and is always commit-backed.

`changeId` SHALL match `[a-z0-9]+(?:-[a-z0-9]+)*`, with no leading, trailing,
or repeated hyphen. `activeRoot` SHALL be exactly
`openspec/changes/<changeId>`. `archiveRoot` SHALL be exactly
`openspec/changes/archive/YYYY-MM-DD-<changeId>`, with a valid calendar date
and exact final-component suffix correspondence. The active root is the
package location in the reviewed active change; where the reviewed identity is
commit-backed it is observed in that commit, and where it is content-backed it
is the declared active location the member paths are relative to. The archive root is the
package location in the selected archived-package snapshot commit and in the
current snapshot; the contract makes no claim that that commit introduced the
archive. An active non-archived change, ADR, README, arbitrary file, individual
archive subfile, unrelated archive root, or root whose declared `changeId` does
not match its path SHALL be refused.

`members` SHALL be the complete recursively enumerated set of regular, tracked,
non-symlink files in the reviewed active package and the archived package. For
ordinary post-genesis `reviewed-delivery-v1`, the package SHALL contain these
required OpenSpec artifacts: `.openspec.yaml`, `proposal.md`, `design.md`,
`assurance.md`, `tasks.md`, and at least one `specs/**/spec.md` file. Those
required artifacts, together with every other tracked regular file under the
package root, are the complete membership set; a correctly named package
containing only arbitrary files or only a README SHALL be refused. Each
required and additional member SHALL be present in the reviewed-package
observation, the archived-package snapshot, the current archive, and
`members[]`, with identical bytes and Git mode `100644`. Each member `path` is relative to
`activeRoot`; the corresponding archive path is the same relative suffix under
`archiveRoot`. Members SHALL be sorted lexicographically by canonical relative
path and SHALL contain no duplicate paths. Every file in each observed tree — the
reviewed active tree where the reviewed identity is commit-backed, the
archived-package snapshot tree at `archivedPackageIdentity`, and the current
checkout's archive root — SHALL have one member, and every member SHALL have one
file in each applicable tree. Missing, extra, or unmanifested files,
non-regular entries, and symlinks SHALL be refused. Historical genesis may use
only the explicit closed disposition in *Historical genesis package exceptions
are source-bound and closed* below. That requirement enumerates the sole
minimum-artifact waiver and every retained reviewed-identity obligation; the
disposition is not a generic post-genesis fallback. Member paths SHALL be
nonempty relative paths with no absolute form, traversal, empty segment, `.` or
`..` component. Each `contentSha256` SHALL be recomputed over exact bytes after
real-path containment is established. Every member in each observed tree SHALL
have Git mode `100644`; symlink, gitlink, executable, and all other modes SHALL
be refused. Mode is a fixed validity constraint, not an omitted route for a
mode change.

Stage exclusivity is required in addition to membership equality, wherever a
snapshot exists to observe. At a COMMIT-BACKED `reviewedIdentity`, `activeRoot`
SHALL exist with the complete required package and `archiveRoot` SHALL be
absent, and its commit value SHALL differ from `archivedPackageIdentity`. At
`archivedPackageIdentity`, `archiveRoot` SHALL exist with the complete package
and `activeRoot` SHALL be absent. The current snapshot SHALL likewise contain
only the complete `archiveRoot` package and no `activeRoot`. A CONTENT-BACKED
`reviewedIdentity` names no snapshot, so no reviewed-stage rule applies to it
and none SHALL be asserted about it; its equivalent obligation is the
review-witness comparison. These are snapshot-shape rules only; they make no
chronology or first-introduction claim.

The required membership proof is exact, and its first term depends on the
reviewed identity's form: (1) the REVIEWED-PACKAGE OBSERVATION — the complete
reviewed active-package tree at a commit-backed `reviewedIdentity`, or the
review-witness comparison for a content-backed one — (2) the complete current
archive-root tree, and (3) the declared `members` set and bytes SHALL be equal
after active-to-archive path normalization. `archivedPackageIdentity` is an
additional snapshot observation whose complete scoped archive tree SHALL match
the current archive tree and the same member bytes. The stage observations SHALL
also show archive-only at `archivedPackageIdentity` and archive-only in the
current snapshot, and — for a commit-backed reviewed identity only — active-only
at `reviewedIdentity` with a commit value differing from
`archivedPackageIdentity`. This prevents a file added to the current
archive, omitted from the manifest, or absent from either reviewed tree from
being hidden by a partial declaration or an active-to-archive copy that never
removed the active package.

`bundleSha256` SHALL be SHA-256 over the canonical serialization of exactly
this preimage, excluding `bundleSha256`, `reviewedIdentity`, and
`archivedPackageIdentity`:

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

Canonical serialization SHALL use the repository's D3.1 and D3.2 rules.
Changing `changeId`, `activeRoot`, `archiveRoot`, any member path, or any
member digest SHALL change the bundle identity, even where the underlying file
bytes are identical. The implementation SHALL provide a literal preimage, its
exact serialized bytes, an expected SHA-256, and an independently re-derived
golden vector; mutation tests SHALL remove or alter each identity-bearing
input and fail.

`reviewedIdentity` and `archivedPackageIdentity` are supporting provenance
separate from `bundleSha256`. `bundleSha256` — not either identity — is the
binding that makes the reviewed package's content identity survive delivery.

`archivedPackageIdentity` SHALL be a `local-git-commit` whose object exists,
whose complete archived package is locally observable, whose archive root is
present and active root absent, and whose scoped tree SHALL match the current
archive tree and the same member bytes. It SHALL also be reachable from the
current `HEAD`. That reachability requirement is why a commit-only class is safe
here and needs no content alternative: the archived package lands in durable
current history by construction, whereas the reviewed snapshot may not. An
unreachable archive commit SHALL be refused, not accepted as object presence.
It does not claim that the archive first appeared in that commit.

`reviewedIdentity` names the reviewed snapshot of the same package in its ACTIVE
stage, and takes one of two classes:

- a `local-git-commit` whose object exists, whose active root is present and
  archive root absent, whose scoped tree matches the member paths and bytes
  after normalization, and whose value differs from `archivedPackageIdentity`;
  or
- a `content-sha256` binding the reviewed member bytes, which SHALL equal the
  archived member bytes recorded in `members[]`, with the active root recorded
  as the reviewed stage root.

The `content-sha256` form exists because the reviewed commit is not guaranteed
to remain reachable. A squash delivery replaces the reviewed commits with one
commit whose parent predates them, and the feature branch is routinely deleted
on merge; the reviewed OBJECT then no longer exists locally, while the reviewed
BYTES are unchanged and still present, because archiving a change relocates its
members without editing them. Requiring a local commit made validity depend on
delivery topology, and — worse — could be satisfied mechanically by any
pre-archive commit on the default branch, none of which is the reviewed one.
Content identity binds what was actually reviewed; a commit is supporting
provenance for it.

Where a reviewed `local-git-commit` is named but its object is absent or not
reachable from the current `HEAD`, or where only an `external-git-commit` is
available, the checker SHALL fail closed and report
`COMPLETION_REQUIRES_EXTERNAL_VERIFICATION` per ADR-0021 §D.1 rather than
treating the delivery as invalid or silently downgrading the class.

`reviewedIdentity` takes one of exactly two forms. Both use the ADR-0021 §7a
classes unchanged; neither redefines `content-sha256` as a directory or bundle
hash.

**Commit-backed form — `local-git-commit`.** `value` is a commit object;
`scope[]` is the canonical active-root path set. The commit SHALL exist, SHALL
be reachable from the current `HEAD`, and its scoped tree SHALL match the member
paths and bytes after normalization. Reachability — not mere object presence —
is the durability rule: a commit fetched into the object store through a
pull-request or branch ref may vanish, and an object that is not in the current
history is not durable local proof. No branch name takes part in the test.

**Content-backed form — `content-sha256`.** `value` is the SHA-256 of the exact
bytes of exactly ONE canonical repository-relative path, which is the generic
class semantics unchanged. That path SHALL be the package's accepted review
artifact — the `preimplementation-review.md` member — and `scope[]` SHALL
contain exactly that one archived member path and nothing else. The artifact is
itself a member, so its bytes are already bound by its member digest and by
`bundleSha256`.

The review artifact is the durable review-time witness, and it is what makes
this form evidence rather than a restatement of the completion. It SHALL carry
its machine-readable review block — contract `preimplementation-review-v2` —
whose `reviewed_artifacts[]` records, for each artifact the reviewer read, the
canonical path relative to the change root and its exact review-time SHA-256,
alongside `reviewed_commit`, `review_epoch`, `scope_id` and `verdict`. Those
digests were authored when the review was performed, before any completion
existed.

**The review record's validity is owned by the existing versioned contract.**
`preimplementation-review-v2` is a contract this repository already defines and
enforces, and it — not this change — is the semantic owner of the review block's
closed shape and acceptance semantics. The contract string is itself the
schema-version discriminator for this use; no second version field is
introduced, and no looser second interpretation of the block SHALL be defined
here. The governance model CONSUMES that contract. The implementation SHALL
reuse a shared review-contract validator, or an equivalent single semantic
owner, rather than maintaining a diverging copy of the contract/schema/rubric
identity, the acceptance verdict, the finding counts, the invariant and
authority flags, or the artifact-entry shape.

A valid content-backed review witness SHALL therefore be a COMPLETE ACCEPTING
v2 record. The checker SHALL require, through that owner:

- `contract` is `preimplementation-review-v2`, `schema` is
  `governed-spec-driven-v2`, and `rubric` is
  `governed-preimplementation-review-v1`; any other or absent value is an
  unsupported review contract and SHALL be refused rather than reinterpreted;
- `reviewed_commit` and `reviewed_base_commit` are well-formed full object-id
  shapes;
- `review_epoch` is an integer `>= 1`;
- `scope_id` satisfies its closed shape;
- `reviewed_at` is a real, non-placeholder review instant;
- `reviewer` is non-placeholder;
- `verdict` is `ARCHITECTURE_ACCEPTED`;
- `unresolved_p1_count` is `0` and `unassigned_p2_p3_count` is `0`;
- `invariant_set_changed` is `false` and `authority_allocation_complete` is
  `true`;
- `reviewed_artifacts[]` entries have the exact closed `{path, sha256}` shape,
  canonical planning paths, lowercase SHA-256 values, and no duplicate paths.

A `FOCUSED_CLOSURE_REQUIRED`, `ARCHITECTURE_REJECTED`, or otherwise
non-accepting record SHALL be refused even when every declared digest matches.
Digest agreement proves the bytes are the ones the record names; it does not
make a non-accepted review an acceptance.

`reviewed_commit` is part of the record's shape and is validated as a shape.
The checker SHALL NOT require that object to exist or be reachable for the
content form — that requirement is exactly what the content alternative exists
to avoid. The commit form consumes the durable review SNAPSHOT; the content form
consumes the durable review RECORD. Equally, the content form SHALL NOT be made
to rerun any history-dependent portion of the review verification, because the
history it would need is the history that may be gone.

**The manifest SHALL be the COMPLETE planning projection, not a subset.** The
expected set is derived from the archived package using the same planning-set
definition the review contract uses:

```text
.openspec.yaml
proposal.md
every specs/**/*.md delta spec, sorted
design.md
assurance.md
tasks.md
```

The checker SHALL require:

- the set of `reviewed_artifacts[].path` values EQUALS the expected planning
  member paths — equality, not containment, in both directions; and
- every `reviewed_artifacts[].sha256` equals the corresponding archived member's
  `contentSha256`.

Equality is against the PLANNING PROJECTION of the package, not against every
archive member. An archive legitimately carries members outside that projection
— `README.md`, the review artifact itself, and historical `reviews/**` rounds —
and their presence SHALL NOT be a refusal and SHALL NOT be expected in
`reviewed_artifacts[]`.

An incomplete manifest SHALL be refused even when every declared digest matches:
a record naming one planning member, or omitting one `specs/**/*.md` delta spec,
describes a review that did not read the package. A subset rule would accept it,
which is why the rule is equality.

A `content-sha256` over an arbitrary single package member — a `proposal.md`,
say — SHALL NOT be accepted as a whole-package reviewed identity: the selected
path SHALL be the review artifact, and the complete accepting record is what
carries the whole-package claim.

`bundleSha256` continues to bind the complete archived change. It is a
completion-time computation over the delivered package and SHALL NOT by itself
be treated as proof that those bytes were independently reviewed; that is what
the review-time witness supplies.

**Stage semantics by form.** Active/archive stage exclusivity is a claim about a
historical *snapshot*, so it is provable only where a snapshot exists:

| Claim | Commit-backed reviewed identity | Content-backed reviewed identity |
| --- | --- | --- |
| `activeRoot` present, `archiveRoot` absent at the reviewed identity | REQUIRED | not applicable — there is no snapshot to observe |
| Scoped reviewed tree equals `members[]` paths and bytes | REQUIRED | replaced by the complete accepting review record and planning-set equality above |
| Reviewed identity differs from `archivedPackageIdentity` | REQUIRED | not applicable — the values are not commits |
| Commit reachable from current `HEAD` | REQUIRED | not applicable |
| Complete accepting v2 record whose manifest EQUALS the planning projection, digests matching | not required — the tree comparison subsumes it | REQUIRED |

Applying a commit-stage presence rule to a content-backed reviewed identity is a
class error and SHALL be refused as such rather than silently passed or
silently skipped. Conversely, where the recorded class is `local-git-commit`,
an unreachable or absent object SHALL fail closed with
`COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`; the checker SHALL NOT downgrade it
to the content-backed form. The form is selected when the completion is
authored, not repaired afterwards by the checker.


An incomplete scope, wrong-stage root presence, or byte mismatch is not local
proof and SHALL fail closed in either class. The Git-tree adapter supplies root
presence/absence and tree observations; the shared model owns these stage rules.
These checks prove repository bytes and scope, not that a human reviewer
authenticated either commit. A commit is supporting provenance, not the
landing's authority issue or an unrelated parent commit.

The post-genesis completion preimage SHALL bind, together, `landingId`, the
envelope's prior and target lifecycle, the landing's `authorityAnchor`, the
landing's `delivery.completionPolicy`, and the complete policy-specific
`evidence` object, including its delivered identity and the complete
`archivedOpenSpec` object. It SHALL not copy those landing-owned facts into
parallel top-level envelope fields. The human completion attestation SHALL
bind that digest. The checker SHALL verify the policy-specific shape, both
roots, complete membership, exact bytes, both scoped identities, mode
constraints, and digest binding. It SHALL not infer semantic ownership from a
filename, archive prose, issue text, or an implicit marker. Whether a
mechanically valid archive is conceptually the child change for this landing
is a human review fact in `MAN-G03`, recorded by the completion attestation; v1
deliberately selects no stronger archive-internal machine binding.

#### Scenario: A valid complete archived child change is accepted

- **GIVEN** a reviewed-delivery-v1 completion whose reviewed active package,
  selected archived-package snapshot, current archive, minimum OpenSpec package
  structure, complete member set, member bytes, bundle digest, local provenance,
  landing-owned authority anchor, and human attestation all bind the same
  landing
- **WHEN** the current checker validates the snapshot
- **THEN** the machine-decidable archive evidence is accepted as completion
  evidence, subject to the human semantic-association control

#### Scenario: An arbitrary document is not an archived child change

- **GIVEN** an ADR, README, arbitrary file, one file copied from an archive,
  or a correctly named package containing only arbitrary files is supplied as
  ordinary post-genesis `archivedOpenSpec`
- **WHEN** the checker validates it
- **THEN** it refuses the evidence because the canonical active/archive roots,
  minimum OpenSpec package structure, or complete whole-change membership is
  absent

#### Scenario: Spike evidence declares no OpenSpec applicability explicitly

- **GIVEN** a `reviewed-spike-evidence-v1` branch whose
  `openSpecApplicability` is omitted, aliased, `null`, boolean, or any value
  other than `not-applicable`
- **WHEN** the checker validates the completion envelope
- **THEN** it refuses the branch, and removing that field from the completion
  preimage changes the expected digest

#### Scenario: Active paths and mismatched archive identities are refused

- **GIVEN** an active non-archived change, an individual archive subfile, an
  archive root that does not correspond to its declared change ID, or an
  archive whose declared ID does not match its date-prefixed root
- **WHEN** the checker validates it
- **THEN** it refuses the identity

#### Scenario: Whole-change membership is complete and deterministic

- **GIVEN** a member manifest with a partial set, duplicate path, missing file,
  extra unmanifested file, non-regular entry, symlink, or member content
  mismatch in any of the three compared sources
- **WHEN** the checker validates it
- **THEN** it refuses the archive; the complete set sorted by canonical
  relative path and exact bytes is required

#### Scenario: Bundle identity binds identity-bearing fields

- **GIVEN** identical member bytes represented under a different `changeId`,
  `activeRoot`, or `archiveRoot`, or a bundle whose preimage omits, alters, or
  reorders a member path or digest
- **WHEN** the bundle digest is checked
- **THEN** the expected golden vector and mutation tests fail unless the exact
  complete preimage is preserved

#### Scenario: Reviewed and archive provenance is locally verifiable

- **GIVEN** a missing, opaque, out-of-scope, or byte-mismatched
  `reviewedIdentity` or `archivedPackageIdentity`, or a commit-classed identity
  whose object is absent locally
- **WHEN** the checker validates ordinary completion
- **THEN** it fails closed with external verification required; a recomputed
  envelope cannot make arbitrary identity bytes valid, and an absent commit
  object is never silently reclassified as content identity

#### Scenario: Reviewed and archived package stages are exclusive snapshots

- **GIVEN** a commit-classed `reviewedIdentity` where `activeRoot` and
  `archiveRoot` coexist or which reuses the `archivedPackageIdentity` commit,
  `activeRoot` surviving at `archivedPackageIdentity`, `activeRoot` surviving in
  the current snapshot, or an archive copied while the active package remains
- **WHEN** the checker validates ordinary completion
- **THEN** it refuses the evidence; reviewed is active-only, archived and
  current are archive-only, and two commit-classed identities differ

#### Scenario: A content-classed reviewed identity is not held to commit rules

- **GIVEN** a `content-sha256` `reviewedIdentity` naming the accepted review
  artifact
- **WHEN** the checker validates ordinary completion
- **THEN** it applies the complete accepting v2 record check and the
  planning-projection equality, and NO reviewed commit-stage presence or absence
  rule applies — no active-root presence, no archive-root absence, no distinct
  commit value, and no reachability of `reviewed_commit`

#### Scenario: Machine bindings and human association are distinct

- **GIVEN** a delivered scope or authority anchor that does not match the
  landing, a stale completion digest or archive association lacking a new
  complete binding, or a mechanically valid archive selected for the wrong
  landing
- **WHEN** the completion is reviewed
- **THEN** the first cases are refused by the checker; the last case requires
  `MAN-G03` and SHALL not be accepted as a truthful completion without the
  human attestation over the complete bound preimage

#### Scenario: A retrospective archive without a verified package snapshot is not evidence

- **GIVEN** an archive assembled without the required archived-package snapshot
  identity, or without the reviewed evidence its selected form requires — a
  reviewed active-package snapshot for the commit form, a complete accepting
  review record for the content form — or a genesis human-disposition record
  supplied as ordinary post-genesis evidence
- **WHEN** the checker validates completion
- **THEN** it refuses the evidence; a later archive commit is valid only when
  its complete tree is locally verified and equivalent to the reviewed package
  as that form establishes it, and genesis disposition is never a generic
  fallback

#### Scenario: Archive paths cannot escape or traverse by symlink

- **GIVEN** an active root, archive root, scope, or member path using traversal,
  a lexical sibling, a symlinked directory, or a symlinked final file
- **WHEN** the checker validates the identity
- **THEN** it refuses the path after real-path containment and regular-file
  checks

---

### Requirement: Reviewed delivery identity is content-based and merge-method independent

A completed governed landing SHALL remain verifiable when the same reviewed
content is delivered by squash, merge commit, or rebase. Delivery validity
SHALL be a property of the governed delivered bytes and their declared scope,
never of Git topology, unless the selected completion policy explicitly declares
topology to be part of its own contract. No completion policy in this version
does.

Consequently the checker SHALL NOT require, for any completion:

- that intermediate implementation commits remain ancestors of the default
  branch;
- that a feature branch still exist;
- that any branch name be resolvable; or
- that a repair commit have been made to restore ancestry after delivery.

A branch name is never authority, and an ephemeral ref SHALL never be the only
thing that makes a completion provable. `bundleSha256` and the member digests in
`archivedOpenSpec` are the content bindings that satisfy this requirement;
`reviewedIdentity` and `archivedPackageIdentity` remain supporting provenance
under the class rules above.

#### Scenario: The same reviewed content is delivered by any merge method

- **GIVEN** identical governed delivered bytes and declared scope, delivered by
  squash, by a merge commit, or by rebase
- **WHEN** the checker validates completion
- **THEN** it reaches the same verdict in all three cases, and no verdict
  depends on which method was used

#### Scenario: Different delivered bytes are refused whatever the method

- **GIVEN** a delivery whose scoped bytes differ from the bound delivered
  identity, by any merge method
- **WHEN** the checker validates completion
- **THEN** it refuses; merge-method independence widens no byte tolerance

#### Scenario: A deleted feature branch does not invalidate a delivery

- **GIVEN** a completion whose reviewed package is bound by `content-sha256` and
  whose archived package is locally observable, with the originating branch
  deleted and the reviewed commits absent from the default branch's ancestry
- **WHEN** the checker validates completion
- **THEN** it accepts, because every required identity is still locally
  verifiable from content

#### Scenario: A delivery provable only by an ephemeral ref is refused

- **GIVEN** a completion whose required reviewed identity resolves only through
  a branch, a pull-request ref, or another ref that may be deleted, with no
  content binding
- **WHEN** the checker validates completion
- **THEN** it fails closed with `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`;
  an ephemeral ref is not durable local proof

#### Scenario: A reviewed commit reachable from HEAD is accepted in the commit form

- **GIVEN** a commit-backed `reviewedIdentity` whose object exists, is reachable
  from the current `HEAD`, and whose scoped tree matches the member paths and
  bytes
- **WHEN** the checker validates completion
- **THEN** it accepts the commit form

#### Scenario: A reviewed commit absent from current history is accepted in the content form

- **GIVEN** a content-backed `reviewedIdentity` naming the accepted review
  artifact, whose review block's `reviewed_artifacts[]` paths and digests match
  the corresponding archived planning members, with the reviewed commits absent
  from current history and the originating branch deleted
- **WHEN** the checker validates completion
- **THEN** it accepts the content form; no commit needs to survive

#### Scenario: A fetched but unreachable reviewed commit is not durable proof

- **GIVEN** a commit-backed `reviewedIdentity` whose object is present only
  because a pull-request or branch ref was fetched, which is not reachable from
  the current `HEAD`, and no content-backed variant was selected
- **WHEN** the checker validates completion
- **THEN** it fails closed with `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`, and
  SHALL NOT downgrade the recorded commit identity to the content form

#### Scenario: An arbitrary member is not a whole-package review identity

- **GIVEN** a content-backed `reviewedIdentity` whose `scope[]` names an
  arbitrary package member — a `proposal.md`, say — rather than the accepted
  review artifact
- **WHEN** the checker validates completion
- **THEN** it refuses; a single member's digest is not a whole-package reviewed
  identity, and the review block is what carries that claim

#### Scenario: A complete accepting v2 record over the full planning projection is accepted

- **GIVEN** a content-backed `reviewedIdentity` whose review block declares
  `preimplementation-review-v2`, `governed-spec-driven-v2` and
  `governed-preimplementation-review-v1`, verdict `ARCHITECTURE_ACCEPTED`, zero
  unresolved P1 and zero unassigned P2/P3, `invariant_set_changed` false,
  `authority_allocation_complete` true, well-formed commit shapes, a real
  non-placeholder instant and reviewer, and a `reviewed_artifacts[]` whose paths
  EQUAL the archived package's planning projection with every digest matching
- **WHEN** the checker validates completion
- **THEN** it accepts, regardless of whether `reviewed_commit` still exists

#### Scenario: A non-accepting review record is refused however well its digests match

- **GIVEN** a review block that is otherwise complete and whose every declared
  digest matches, but whose `verdict` is `FOCUSED_CLOSURE_REQUIRED` or
  `ARCHITECTURE_REJECTED`
- **WHEN** the checker validates completion
- **THEN** it refuses; digest agreement proves the bytes are the ones the record
  names, and never converts a non-accepted review into an acceptance

#### Scenario: Unsatisfied acceptance fields are refused individually

- **GIVEN** a review block failing exactly one acceptance field — a nonzero
  `unresolved_p1_count`, a nonzero `unassigned_p2_p3_count`,
  `authority_allocation_complete` false, or `invariant_set_changed` true
- **WHEN** the checker validates completion
- **THEN** it refuses in each case independently

#### Scenario: A wrong or unsupported review contract, schema, or rubric is refused

- **GIVEN** a review block whose `contract` is not `preimplementation-review-v2`,
  or whose `schema` or `rubric` is not the supported value, including an older
  contract version
- **WHEN** the checker validates completion
- **THEN** it refuses as an unsupported review contract rather than
  reinterpreting the block under current rules

#### Scenario: An incomplete planning manifest is refused

- **GIVEN** a `reviewed_artifacts[]` containing only one valid planning member,
  or omitting one `specs/**/*.md` delta spec, with every declared digest
  matching
- **WHEN** the checker validates completion
- **THEN** it refuses; the manifest SHALL equal the planning projection, because
  a record that did not read the package is not a review of it

#### Scenario: Archive members outside the planning projection are permitted

- **GIVEN** a `reviewed_artifacts[]` equal to the planning projection while the
  archive additionally carries `README.md`, the review artifact itself, and
  historical `reviews/**` rounds
- **WHEN** the checker validates completion
- **THEN** it accepts; equality is against the planning projection, and members
  outside it are neither expected in the manifest nor a refusal

#### Scenario: A completion-time bundle without a review-time witness is refused

- **GIVEN** a completion whose `bundleSha256` is correct but whose review
  artifact is absent, carries no `openspec-review-gate` block, declares an
  unsupported contract, or carries an empty `reviewed_artifacts[]`
- **WHEN** the checker validates completion
- **THEN** it refuses; a digest computed at completion time proves the package
  was delivered, never that those bytes were independently reviewed

#### Scenario: Review-time digests must equal the archived planning members

- **GIVEN** a `reviewed_artifacts[]` entry whose path has no matching member, or
  whose `sha256` disagrees with that member's `contentSha256`
- **WHEN** the checker validates completion
- **THEN** it refuses. The comparison is EQUALITY against the planning
  projection, so a missing planning member is refused too; archive members
  outside that projection — `README.md`, historical `reviews/**`, the review
  artifact itself — are permitted and are not expected in the manifest

#### Scenario: A commit-stage rule against a content identity is a class error

- **GIVEN** a content-backed `reviewedIdentity` subjected to an active-root
  presence, archive-root absence, or distinct-commit-value rule
- **WHEN** the checker validates completion
- **THEN** it refuses as a wrong identity-class semantics error, rather than
  passing the rule vacuously or skipping it silently

#### Scenario: An unreachable archived package identity is refused

- **GIVEN** an `archivedPackageIdentity` whose commit object exists but is not
  reachable from the current `HEAD`
- **WHEN** the checker validates completion
- **THEN** it refuses; the archive lands in durable current history by
  construction, which is exactly why this identity needs no content alternative

#### Scenario: A reachable archived package identity with exact bytes is accepted

- **GIVEN** an `archivedPackageIdentity` reachable from the current `HEAD`, with
  the archive root present, the active root absent, and its scoped tree equal to
  the current archive tree and member bytes
- **WHEN** the checker validates completion
- **THEN** it accepts

#### Scenario: A mechanically valid but unreviewed active snapshot is not reviewed identity

- **GIVEN** a `reviewedIdentity` naming an arbitrary pre-archive commit that
  happens to show the active root present and the archive root absent, but whose
  member bytes are not the reviewed bytes
- **WHEN** the checker validates completion
- **THEN** it refuses on member-byte mismatch; passing the stage rule is not
  evidence that the named snapshot is the one that was reviewed

---

### Requirement: Reviewed planning identity and execution progress are separately owned

Reviewed planning bytes and mutable execution progress SHALL NOT share an
authority. The archived OpenSpec package — including its `tasks.md` and every
checkbox in it — is an immutable normative record under ADR-0021 §2.1, bound by
`bundleSha256`. The landing's `delivery.lifecycle` and its completion evidence
are the mutable execution-progress and completion authority under ADR-0021 §3.D.

The registry SHALL NOT introduce a second progress authority, and SHALL NOT
derive completion from the reviewed planning bytes.

#### Scenario: Progress advances while reviewed planning bytes stay frozen

- **GIVEN** a landing whose reviewed package is unchanged and whose
  `delivery.lifecycle` moves `Planned -> InProgress -> Complete` with valid
  completion evidence
- **WHEN** the checker validates the registry
- **THEN** it accepts; unchanged reviewed planning is the expected state, not a
  stalled landing

#### Scenario: Completion is never inferred from planning checkboxes

- **GIVEN** an archived package whose `tasks.md` checkboxes are entirely
  unchecked, entirely checked, or partially checked
- **WHEN** the checker derives whether the landing is `Complete`
- **THEN** the checkbox state has no effect on the derivation; only the closed
  lifecycle transition and its bound completion evidence decide

#### Scenario: Editing reviewed planning bytes after pinning is drift

- **GIVEN** a `tasks.md` checkbox, or any other member byte, changed inside a
  package already bound by `bundleSha256`
- **WHEN** the checker validates the identity
- **THEN** it refuses as planning drift, because the member digest and the
  bundle identity no longer match the reviewed package

---

### Requirement: Evidence that asserts observation SHALL fail when it observed nothing

Where a completion policy requires that a governed subject set was observed,
the checker SHALL distinguish "the requirement was satisfied" from "nothing
applicable was exercised". A required subject set that is silently empty SHALL
fail closed rather than derive satisfaction, and a comparison window that
selects the revision under test SHALL be refused rather than reported as clean.

Non-applicability SHALL be explicit and typed — as
`reviewed-spike-evidence-v1` already declares `openSpecApplicability` — never
inferred from an empty result.

#### Scenario: A required member set that is empty is refused

- **GIVEN** an `archivedOpenSpec` identity whose `members[]` is empty, or whose
  observed package resolves to no members
- **WHEN** the checker validates the identity
- **THEN** it refuses; an empty membership is an unanswered question, not a
  package with nothing in it

#### Scenario: A self-selecting comparison window is refused

- **GIVEN** a two-revision comparison whose supplied base resolves to the
  revision under test
- **WHEN** the checker compares revisions
- **THEN** it refuses rather than reporting a clean empty comparison, and never
  falls back to an inferred revision

#### Scenario: Declared non-applicability remains acceptable

- **GIVEN** an evidence class the selected completion policy explicitly declares
  non-applicable, such as `openSpecApplicability: "not-applicable"` for
  `reviewed-spike-evidence-v1`
- **WHEN** the checker validates completion
- **THEN** it accepts the declared fact, because the policy permits it and the
  fact is authored rather than inferred from absence

---

### Requirement: Acceptance and genesis attestations are non-self-referential and digest-bound

Every transition preimage SHALL contain the schema version, prior-state digest
(or `null` for genesis), target primitive digest, subject, lifecycle transition,
exact content digest, and relationship digest. The `transitionDigest` SHALL be
the SHA-256 of the canonical serialization of that preimage.

The human attestation SHALL record the `transitionDigest`, exact content digest,
outcome, actor, RFC 3339 time, and authority reference. The attestation SHALL be
**excluded from its own preimage**, so that no record is its own proof.

Accepted ADR-0023 refines only the ADR acceptance/rejection time member through
the decision-date requirements below; all other attestation classes and the
non-self-referential protocol retain their existing contract. The atomic
ADR-0023/ADR-0024 bridge retains this pre-transition RFC 3339 evidence and D13's
domain-separated preimage; it is neither an ordinary registry transition nor genesis.

The genesis attestation SHALL additionally bind the canonical seed digest, a
separate canonical relationship-equivalence digest, and the source-snapshot
identity, with `prior-state-digest: null`. It SHALL bind every identity-bearing
rule input.

The implementation SHALL distinguish `local-git-commit` (verifiable only when
the object exists in the checked-out repository), `external-git-commit` (an
opaque provenance reference that is not offline proof of availability), and
`content-sha256` (exact byte identity). The human attestation is the acceptance
authority; a commit reference is supporting provenance, not the causal binding.

#### Scenario: A transition digest is stable under later commits

- **GIVEN** an attested transition whose containing commit is recorded after the
  fact
- **WHEN** that commit reference changes
- **THEN** the already-bound transition digest is unchanged, and validation
  still passes

#### Scenario: An attestation inside its own preimage is refused

- **GIVEN** a transition whose preimage includes the attestation envelope
- **WHEN** the checker recomputes the digest
- **THEN** it fails — a self-referential proof is not a proof

#### Scenario: A local commit identity that is absent fails closed

- **GIVEN** an identity typed `local-git-commit` whose object does not exist in
  the checked-out repository
- **WHEN** the checker verifies it
- **THEN** it fails closed and reports the required external verification rather
  than accepting the reference on its shape

#### Scenario: An external commit identity is not treated as offline proof

- **GIVEN** an identity typed `external-git-commit`
- **WHEN** the checker verifies it
- **THEN** it validates shape only, and never reports the object as locally
  proven

#### Scenario: Genesis binds relationships field by field

- **GIVEN** a byte-correct seed whose every derived count and summary agrees
  with the sources, but which asserts one relationship the source document does
  not declare
- **WHEN** the genesis attestation is validated
- **THEN** it fails on relationship equivalence, without relying on any prior
  registry revision

#### Scenario: An omitted or ambiguous source is an explicit bootstrap failure

- **GIVEN** a seed reconciliation where a required source is missing,
  unparseable, or carries a conflicting relationship label
- **WHEN** the bootstrap proof runs
- **THEN** it fails explicitly and requires human review, and is never silently
  treated as an empty or equivalent source

---

### Requirement: Current-revision validation is offline, dependency-light, and fails closed

The current-revision checker SHALL run offline with no network dependency, and
SHALL fail closed on: a missing registry or required registered projection;
malformed or noncanonical content; duplicate keys; unknown fields; duplicate
entity identifiers; invalid repository paths or document anchors; invalid dates
or actor/evidence shapes; references to missing entities; prerequisite cycles;
an accepted decision whose content digest does not match its file; a
relationship disagreeing with its checked mirror or bootstrap attestation; a
decision header disagreeing with the allowed mirror rule; multiple current
resolvers for one question; a landing lifecycle or completion record violating
its closed transition and evidence rules; an unknown completion-policy identity
or evidence failing its selected policy; generated projection drift; and a
projection target or marker not registered by the renderer.

The allowed header-mirror rule SHALL be: a `Proposed` decision's `Status:` line
mirrors the registry lifecycle; an `Accepted` decision retains its accepted
header and accepted-byte digest; a `Rejected` decision retains its rejected
header and digest; and a currently `Superseded` record legally retains its
historical `Accepted` header.

External references SHALL be validated for shape and evidence identity locally.
A question needing live external authorization SHALL return
`AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION` rather than being guessed from a
URL or issue number.

#### Scenario: A proposed decision must mirror its registry lifecycle

- **GIVEN** a decision recorded `Proposed` whose document header says `Accepted`
- **WHEN** the checker runs
- **THEN** it fails naming the mirror disagreement

#### Scenario: A status transition cannot be smuggled through an index edit

- **GIVEN** a generated index region edited to show a different lifecycle than
  the registry records
- **WHEN** the checker runs
- **THEN** it fails as projection drift, and the lifecycle is unchanged

#### Scenario: A dangling reference is refused

- **GIVEN** a relationship or prerequisite naming an entity identifier that does
  not exist
- **WHEN** the checker runs
- **THEN** it fails naming the dangling reference

#### Scenario: The checker performs no network access

- **GIVEN** a registry containing typed external references
- **WHEN** the checker runs with no network available
- **THEN** it completes, validating those references by shape and local evidence
  identity only

---

### Requirement: History validation uses an exclusive explicit base and refuses regression

The history checker SHALL compare the current registry against a base revision
supplied explicitly by CI. That base SHALL be **exclusive**: when it is invalid,
missing, unreadable, or not a commit, the history check SHALL fail and SHALL NOT
fall back to `merge-base`, `HEAD~1`, or any other inferred revision.

It SHALL refuse at least: deletion or renumbering of an existing decision,
question, gate, or landing; `Accepted -> Proposed` or `Accepted -> Rejected`
regression; any other illegal decision transition, including a rejection lacking
its final-byte attestation; mutation of accepted evidence or accepted bytes;
mutation of an accepted decision's `resolves`; disappearance of a resolved
  question's current resolver; illegal supersession; prerequisite
  re-identification or dangling references; illegal landing lifecycle regression;
  completion or withdrawal without required evidence; mutation or disappearance of
  delivery evidence after a terminal lifecycle; in-place mutation of any
  identity-bearing rule input; removal, repointing, or reassociation of an
  existing replacement relationship, replacement digest, or replacement
  attestation; a replacement identity whose typed relationship and attestation
  did not arrive in the same revision; a replacement target that was not current
  in the base revision; any gate or landing identity first appearing after
  genesis without a valid paired replacement transition; any post-genesis
  conceptual-node introduction; an illegal `Planned` or `InProgress` to
  `Withdrawn` source lifecycle; a `Withdrawn` transition from any other source;
  mutation or disappearance of a terminal withdrawal envelope, evidence, or
  attestation; and the introduction, mutation, or disappearance of any
  authorization-evidence record.

Semantic rules SHALL be delegated to the shared model so the Git adapter does
not become a second rule authority.

#### Scenario: An invalid explicit base fails rather than falling back

- **GIVEN** CI supplying a base that is not a readable commit
- **WHEN** history validation runs
- **THEN** it fails naming the invalid base, and no comparison against an
  inferred revision is attempted

#### Scenario: A deleted record is refused

- **GIVEN** a revision in which an existing landing identifier no longer appears
- **WHEN** history validation runs
- **THEN** it fails naming the deletion

#### Scenario: A resolver cannot quietly disappear

- **GIVEN** a revision in which a resolved question's current resolver
  relationship is removed
- **WHEN** history validation runs
- **THEN** it fails, whatever the resulting derived state

#### Scenario: Replacement currentness is proved against the base revision

- **GIVEN** a target revision whose new replacement names an identity that was
  already non-current in the explicitly supplied base revision
- **WHEN** history validation runs
- **THEN** it fails; target-state currentness cannot substitute for base-state
  currentness

#### Scenario: A post-genesis first appearance requires replacement evidence

- **GIVEN** a target revision in which a gate or landing ID first appears after
  genesis with no valid paired `replaces` / `replacement` fields, or with a
  missing, mismatched, or un-attested replacement transition
- **WHEN** history validation runs
- **THEN** it fails; an ordinary new identity cannot evade the replacement
  protocol

#### Scenario: A legal replacement proves its first appearance atomically

- **GIVEN** a base where the replacement target is current and a target carrying
  the complete transitive replacement closure, with each new identity's
  relationship, old/new semantic-identity digest, and attestation added in that
  same revision
- **WHEN** history validation runs
- **THEN** it passes; no old record or historical prerequisite reference is
  edited, and the post-genesis node identities are sanctioned replacements

#### Scenario: Withdrawal succession is proved pairwise

- **GIVEN** a base with a landing in `Planned` or `InProgress` and a target
  carrying `Withdrawn` with a valid withdrawal digest, evidence, and
  attestation
- **WHEN** history validation runs
- **THEN** it passes as `EX-G25`; a base `Complete`, `Withdrawn`, missing, or
  otherwise illegal source lifecycle fails as `ADV-G75`, and target-state
  validity alone cannot infer a legal predecessor

#### Scenario: Terminal withdrawal evidence cannot be mutated

- **GIVEN** a base with a valid `Withdrawn` landing and a target that changes or
  removes its withdrawal digest, evidence, or attestation
- **WHEN** history validation runs
- **THEN** it fails as `ADV-G29`; terminal withdrawal evidence and its envelope
  are immutable after the transition

The genesis exception SHALL be identified by **binding, not by absence**. The
genesis evidence SHALL bind the exact source-snapshot identity, the exact
`activationBaseCommit`, the equivalent activation-freshness result and digest,
and the activation change identity. The exception SHALL apply only when the
supplied base matches that binding and the freshness result is equivalent.
Absence of a registry in the base SHALL NOT by itself qualify a revision as the
activation revision.

Version one SHALL define **no generic reactivation**. After a reverted
activation the repository returns to manual authority and remains there; a
replacement activation SHALL NOT re-run the genesis exception. Restoring the
substrate SHALL require a new decision defining a reactivation protocol.

#### Scenario: The bound activation revision is the one genesis exception

- **GIVEN** the activation revision, which carries the registry, whose explicit
  base carries no registry and matches the `activationBaseCommit`, source
  snapshot, equivalent freshness result, and activation identity bound by the
  genesis evidence
- **WHEN** history validation runs
- **THEN** history comparison is not applicable, the genesis and completion
  attestations are the proof, and validation passes only when both validate

#### Scenario: An unbound registry-less base cannot masquerade as activation

- **GIVEN** an older registry-less commit supplied as the explicit base, which
  does not match the binding in the genesis evidence
- **WHEN** history validation runs
- **THEN** it fails — otherwise any pre-activation commit could claim the
  exception

#### Scenario: A replacement activation is not a second genesis

- **GIVEN** a reverted activation and a later change attempting to re-establish
  the registry
- **WHEN** history validation runs
- **THEN** it fails — version one defines no reactivation protocol, and the
  exception is bound to one activation identity

#### Scenario: An authorization-evidence record is refused as an unknown field

- **GIVEN** a revision introducing any record asserting local authorization
- **WHEN** validation runs
- **THEN** it fails: version one defines no such record and refuses it

---

### Requirement: Activation proves candidate freshness against its exact base

PR-3 SHALL be based on the exact current `main` revision selected for
activation. Before candidate promotion, it SHALL record that revision as
`activationBaseCommit` and rerun every locally verifiable genesis extraction
against that commit. The historical source snapshot from which PR-2 derived the
candidate and `activationBaseCommit` are separate identities; their equivalence
SHALL be proved rather than assumed.

The freshness comparison SHALL recompute and compare, byte for byte and field by
field, all of the following against the frozen PR-2 candidate and its
manifests:

- primitive source tuples, including decision lifecycles and relationships;
- relationship tuples;
- relevant locally verifiable delivery and evidence identities; and
- the complete consumer inventory.

A commit-identity comparison alone is insufficient. A source artifact may
change while a stale candidate remains byte-identical, and that SHALL be a
freshness failure. The pre-seam gate SHALL produce an `equivalent` result only
when every comparison is equal, together with an
`activationFreshnessDigest` over the canonical comparison inputs. The genesis
attestation SHALL bind `activationBaseCommit`, the candidate-freeze identity,
that freshness digest, and the equivalent result. The same gate SHALL be
rechecked immediately before the activation-seam commit; a changed base,
candidate, source, evidence identity, or consumer inventory restarts the
ceremony rather than being patched in the seam.

`candidateFreezeIdentity` SHALL itself be a closed, content-bound identity. Its
exact shape is:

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

`members` SHALL be exactly this three-item set, sorted by `path`. The
`bundleSha256` SHALL be the SHA-256 of the canonical serialization of the same
object with `bundleSha256` omitted. A commit name, label, or other non-content
identifier SHALL NOT substitute for this identity; changing any candidate byte
must change a member digest and the bundle digest.

Before final merge, the merge gate SHALL reread the current
`refs/heads/main` and the PR-3 current base SHA and require:

```text
current refs/heads/main == PR-3 current base SHA == attested activationBaseCommit
```

This is separate from owner merge-control evidence and post-attestation CI. If
the equality does not hold, merge SHALL be refused. The owner SHALL update PR-3
onto the new exact `main`, rerun freshness, rebuild or revalidate the seam,
freeze it again, recreate the owner attestations, and rerun hosted checks. No
prior attestation may be reused after the activation base changes.

If the base is invalid, a required extraction is unavailable or ambiguous, any
comparison differs, or the check is skipped or reduced to commit identity, the
candidate SHALL NOT be promoted and no activation attestation SHALL be
recorded.

#### Scenario: An equivalent activation base permits promotion

- **GIVEN** PR-3 is based on a recorded `activationBaseCommit` and every
  primitive, relationship, local-evidence, and consumer-inventory tuple equals
  the frozen PR-2 candidate byte for byte
- **WHEN** the pre-seam freshness gate runs
- **THEN** it produces `equivalent` and an `activationFreshnessDigest` that can
  be bound by `attestations.genesis`

#### Scenario: A changed lifecycle or relationship makes the candidate stale

- **GIVEN** an ADR lifecycle or relationship changes after the candidate was
  frozen, while the candidate itself remains unchanged
- **WHEN** the freshness gate runs against `activationBaseCommit`
- **THEN** it fails and refuses promotion

#### Scenario: A newly introduced ADR makes the candidate stale

- **GIVEN** a new ADR appears in the activation base after candidate freeze
- **WHEN** the freshness gate runs
- **THEN** it fails rather than silently omitting the decision from genesis

#### Scenario: Changed consumer inventory makes the candidate stale

- **GIVEN** the complete governance-consumer inventory differs between the
  frozen candidate and `activationBaseCommit`
- **WHEN** the freshness gate runs
- **THEN** it fails and requires the candidate to be refreshed and reviewed

#### Scenario: Changed delivery evidence makes the candidate stale

- **GIVEN** a locally verifiable delivery or evidence identity differs between
  the frozen candidate and the activation base
- **WHEN** the freshness gate runs
- **THEN** it fails; the stale candidate is not promoted

#### Scenario: A source-artifact change is not hidden by a stale candidate

- **GIVEN** a source artifact changes while the candidate files remain
  byte-identical
- **WHEN** freshness validation runs
- **THEN** it fails on the extracted source tuple difference; candidate bytes
  alone are not evidence of source equivalence

#### Scenario: Skipping extraction or comparing only commit identities is refused

- **GIVEN** an activation that records only commit identities, skips one of the
  required extraction classes, or omits the freshness gate
- **WHEN** activation validation runs
- **THEN** it fails and refuses candidate promotion and attestation

#### Scenario: Candidate freeze identity binds candidate bytes

- **GIVEN** a candidate identity that omits a required member, uses only a
  commit or label, or remains unchanged after a candidate member changes
- **WHEN** freshness validation runs
- **THEN** it fails as `ADV-G76`; the candidate identity must be the exact
  content-bound three-member bundle identity

#### Scenario: Advancing main invalidates an attested activation base

- **GIVEN** freshness and owner attestation bind activation base `A`, but
  `refs/heads/main` or the PR-3 current base advances to `B`
- **WHEN** the final merge gate runs
- **THEN** it refuses merge as `ADV-G77` and requires freshness, seam, freeze,
  attestation, and hosted-check restart on `B`; no attestation bound to `A` is
  reused

---

### Requirement: Projections are generated, registered, and byte-for-byte verified

The renderer SHALL deterministically generate `governance/STATE.md` and the
registered current-state regions of other documents, each delimited by an
explicit begin/end marker **registered by the renderer**.

`--check` mode SHALL render from the registry and fail unless the result is a
byte-for-byte no-op. An unregistered target or marker SHALL be an error, not an
ignored file. The renderer's write mode SHALL be separate from `--check` mode.

For a closed set of registered consumer files, the implementation SHALL refuse
reintroduction of hand-maintained decision ranges, resolved counts, question
status lists, and program blocker summaries outside registered generated
regions. Most other documents SHALL become stable references to the registry,
`governance/STATE.md`, or the query command rather than generated copies.

Enforcement SHALL be tiered and honest about its limits: mechanical enforcement
covers registered regions, markers, targets, and the closed set of prohibited
fields in registered consumers; a known-pattern scan is defense in depth only;
human review owns unregistered free prose. No scan SHALL claim to prove that
arbitrary prose contains no contradiction.

#### Scenario: Pre-attestation preparation is bound to one exact candidate and base

- **GIVEN** task 8.3 before the real task-8.7 envelopes and the exact promoted
  three-member candidate, with no surviving candidate source members
- **WHEN** the explicit D7.3a preparation interface runs
- **THEN** the shared model SHALL validate the complete frozen bundle from the
  exact registry-less base, its canonical unattested shape and historical sources,
  and all four freshness classes before exposing derivation
- **AND** recomputed bundle/freshness identities SHALL equal the explicitly
  supplied identities, the live ADR bytes/enumeration and historical evidence
  SHALL validate, and promoted bytes SHALL equal the proven bundle exactly
- **AND** preparation SHALL use the existing projection functions and reject any
  missing, ambiguous, changed or malformed input without writes or derived output
- **AND** preparation SHALL assert neither full state validity nor owner authorship

#### Scenario: Preparation does not weaken ordinary validation

- **GIVEN** the same raw unattested candidate before and after this correction
- **WHEN** ordinary renderer/current/history entry points run
- **THEN** their refusals SHALL remain unchanged; a generic ignore-code switch,
  partial freshness proof, fixture attestation or caller-provided derivation SHALL
  NOT enable rendering
- **AND** preparation rendering SHALL be byte-identical to ordinary rendering of
  the equivalent isolated test-attested state, with identical primitive/source
  bytes, base and targets, differing only in the two explicitly test envelopes
- **AND** after real attestation, only ordinary validation/rendering SHALL be used;
  the preparation interface SHALL refuse the now-attested state

#### Scenario: A hand edit inside a generated region fails

- **GIVEN** a registered generated region edited by hand so it no longer matches
  what the registry renders
- **WHEN** `--check` runs
- **THEN** it fails and reports the drift

#### Scenario: An unregistered marker is an error

- **GIVEN** a document carrying generated-region markers the renderer does not
  register
- **WHEN** the checker runs
- **THEN** it fails naming the unregistered target

#### Scenario: A prohibited hand-maintained claim is refused in a registered consumer

- **GIVEN** a registered consumer file into which a hand-maintained accepted
  range or resolved count is reintroduced outside a generated region
- **WHEN** the checker runs
- **THEN** it fails naming the file and the prohibited field class

#### Scenario: A stable reference is not drift

- **GIVEN** a document that points at `governance/STATE.md` or the query command
  instead of restating a value
- **WHEN** the checker runs
- **THEN** it passes — a pointer carries no current value to drift

---

### Requirement: The canonical registry first appears in one atomic activation

The path `governance/state.json` SHALL NOT exist in the repository before the
activation change. A pre-activation candidate registry MAY exist under a test
fixture or candidate path, and SHALL NOT be placed at the canonical path.

There SHALL be no repository revision in which a canonical
`governance/state.json` exists while a hand-authored copy of any fact it owns
also exists. The activation change SHALL therefore contain, indivisibly:

- the canonical `governance/state.json` and its genesis attestation and source
  manifest;
- the equivalent activation-base freshness result bound to the genesis
  attestation;
- the generated `governance/STATE.md` and every registered generated region;
- **the deletion of every hand-authored copy those regions replace**;
- the stable pointers replacing every remaining enumerated consumer copy;
- prohibited-copy enforcement;
- current-revision validation in CI;
- **two-revision history validation in CI**;
- the human external-program-index mirror transition and its evidence.

"Inert", "advisory", or "shadow" SHALL NOT be used to describe a canonical
registry that coexists with the copies it replaces: no mechanism makes a file at
the canonical authoritative path non-authoritative.

Reverting the activation change SHALL remove the registry, the generated
regions, and the pointers together, restoring the prior hand-authored copies.
There SHALL be no rollback state in which the registry survives its migration.

#### Scenario: A canonical registry beside a surviving copy is refused

- **GIVEN** a revision in which `governance/state.json` exists at the canonical
  path while an enumerated consumer still carries a hand-authored copy of a fact
  the registry owns
- **WHEN** validation runs
- **THEN** it fails — this is the coequal-authority state the substrate exists
  to remove

#### Scenario: A candidate registry is not the authority

- **GIVEN** a pre-activation revision carrying a candidate registry under a
  fixture path
- **WHEN** validation runs
- **THEN** it passes, no consumer is generated from it, and the canonical path
  is absent

#### Scenario: Activation without history validation is refused

- **GIVEN** an activation change that makes the registry authoritative without
  enabling two-revision history validation in the same change
- **WHEN** the activation gate is evaluated
- **THEN** it fails — the first authoritative revision must also be the first
  protected one

---

### Requirement: The migration is proven against a closed consumer inventory

Migration completeness SHALL be provable against an enumerated set, not a path
glob. The implementation SHALL carry a versioned consumer inventory in which
**every** current governance-state surface is classified as exactly one of:
`generated-region`, `stable-pointer`, `historical-record`,
`retained-semantic-prose`, or `not-a-governance-consumer`.

Each row SHALL identify the current path, the fact classes it currently copies,
its target disposition, its generated-region identifier where applicable, its
migration landing, and — for `retained-semantic-prose` — the reason
current-state-looking prose is retained.

The inventory SHALL distinguish three contracts rather than asserting all of
them at once:

1. **Scan universe** — every tracked file, not only Markdown: a governance-state
   consumer may be YAML or another format.
2. **Inventory rows** — every **discovered governance surface**, plus exact
   classified exclusions. The inventory SHALL NOT be required to carry one row
   per tracked file.
3. **Unknown claim** — a governance-state claim in a file carrying no row SHALL
   fail.

The machine-readable inventory SHALL be the **single source for every displayed
count**, and any prose table SHALL be generated from it rather than maintained
beside it.

Accepted decision bodies, spike evidence, and OpenSpec change records SHALL be
classified `historical-record` and SHALL NOT be rewritten — but the OpenSpec
exemption SHALL be a **rule, not a path glob**. A change SHALL qualify as
historical only when its path is under an archive directory, or repository
evidence identifies it as merged and frozen. Artifacts of live, unarchived
changes SHALL be classified on their own merits.

A governance-state surface absent from the inventory SHALL be a migration
failure. Prohibited-copy enforcement SHALL operate over the enumerated
`generated-region` and `stable-pointer` rows.

Task 8.4's concrete path set SHALL equal exactly the frozen inventory's
`stable-pointer` paths, with no duplicate, omitted pointer or non-pointer
addition. The historical 38-path measurement SHALL NOT supply current scope.
The current mechanically checked projection is 72 pointer rows, 69 retained
semantic rows, 2 generated-region rows, 66 historical rows and 22 non-consumers:
231 total. The concrete sorted unique task union for 8.2, 8.2a, 8.3, 8.4 and
8.5 SHALL contain exactly 87 paths; staged and committed seam paths SHALL still
equal that exact union. No glob or relaxed equality is permitted.

Exactly the four `runner-adapter-conformance-seed` files enumerated in design
D7.2b SHALL use `retained-semantic-prose`, with unchanged detected fact classes,
empty generated regions, null historical identity and migration landing PR-3.
Each reason SHALL record frozen pre-activation/source-era PR-101 context, PR-3
byte preservation, no current authority after activation, exclusive live answers
from `governance/state.json` / canonical query, and separate PR-101 governance
until the post-PR-3 handoff. Their bytes SHALL NOT be edited by PR-3; old planning
SHALL NOT become a historical-record exemption. The runner-core README has no
discovered claim/row and SHALL NOT remain in task 8.4 through an invented row.

The three exact portable-knowledge source paths adjudicated in D7.2c SHALL use
`retained-semantic-prose`, not `stable-pointer` or `historical-record`. Each
retained reason SHALL identify exact-byte review under ADR-0016, semantic rather
than mutable-current-state content, subordination to canonical state/query and
PR-3 byte preservation. Their other row fields, source bytes and catalog content
reviews SHALL remain unchanged. Changed source bytes SHALL refuse the extraction
recipe's existing semantic adjudication pending review; retaining a path SHALL
NOT grant an exemption for a mutable current-state claim.

For each exact D7.2c retained path selected by the frozen candidate inventory,
the manifest's bound `sourceSnapshotIdentity` SHALL be the immutable content
witness. The reviewed D7.2c correction is the semantic adjudication event; S
SHALL NOT establish reviewer identity, review time, knowledge policy, knowledge
lifecycle or new portable-knowledge authority. Git-object comparison SHALL
first prove that S:path equals the adjudicated source bytes. The retained byte
identity SHALL be derived as `SHA-256(bytes at S:path)` without a new schema
field or candidate member. A single shared production path/explanation
definition SHALL serve extraction and freshness, not independent digest pins.

Extraction SHALL compare inventory-source bytes, including `WORKTREE`, with
S:path before retaining them. Task 8.1a and the mandatory second freshness
invocation before 8.5a SHALL compare each frozen retained path at the explicit
activation base with S:path. These path/content identities SHALL participate in
the existing `localEvidenceIdentities` canonical comparison and freshness digest.
Missing or changed bytes SHALL refuse success regardless of unchanged discovery
fact classes. Activation-base discovery SHALL NOT select the adjudicated paths.
Catalog content review SHALL remain independently governed by ADR-0016; neither
successful re-attestation nor a catalog digest SHALL replace the D7.2c witness.

#### Scenario: Reviewed semantic knowledge survives activation unchanged

- **GIVEN** the three exact reviewed source bytes in D7.2c and their unchanged catalog reviews
- **WHEN** inventory extraction, scope proof and production knowledge admission run
- **THEN** all three are retained outside task 8.4, admission succeeds, and no knowledge re-attestation or live governance authority is created

#### Scenario: Retention cannot hide changed source or replace its review

- **GIVEN** any one of the three retained sources is changed, including a newly inserted mutable governance-current-state claim
- **WHEN** the extraction recipe and production knowledge admission are exercised independently
- **THEN** extraction refuses changed adjudicated bytes and admission refuses with `attestation.digest.binding`; no retained row excuses either failure

#### Scenario: Committed retained-byte drift refuses activation freshness

- **GIVEN** a valid frozen candidate and a descendant activation-base commit changing one D7.2c source, including `ADR-0020 is Accepted.`, without changing detected fact classes or the frozen disposition
- **WHEN** the real freshness command compares that explicit base with the candidate-bound S
- **THEN** the local-evidence comparison differs, freshness refuses and returns no usable equivalent result or success digest; extraction and knowledge admission independently refuse the changed bytes

#### Scenario: Unchanged retained bytes preserve equivalent freshness

- **GIVEN** all frozen D7.2c retained paths have identical bytes at S and the explicit activation base and all other freshness classes agree
- **WHEN** either required freshness invocation runs
- **THEN** freshness is equivalent and its local-evidence identity and final digest include the derived path/content identities, without adding knowledge-review authority

#### Scenario: Frozen inventory and concrete activation scope agree

- **GIVEN** the real corrected inventory and real task metadata
- **WHEN** the permanent scope regression runs with complete tracked-file discovery
- **THEN** task 8.4 equals all 72 pointer paths, the task union is exactly 87
  paths, the four protected rows remain retained semantic prose, and displayed
  counts equal the 231-row inventory

#### Scenario: An omitted pointer or smuggled non-pointer refuses

- **GIVEN** a task path set with an omitted pointer, duplicate path, added
  non-pointer, protected PR-101 path or stale runner-core README
- **WHEN** the permanent scope regression compares it with the frozen inventory
- **THEN** it refuses without widening the seam or reclassifying another row

#### Scenario: Protected planning is retained without historical authority

- **GIVEN** a protected row with a missing reason, historical disposition,
  changed fact class or non-null historical identity
- **WHEN** the protected-disposition regression runs
- **THEN** it refuses; preserving source-era prose never creates live authority

#### Scenario: Displayed counts are generated, never maintained beside the list

- **GIVEN** a prose inventory table whose stated count disagrees with the
  machine-readable inventory it summarizes
- **WHEN** the checker runs
- **THEN** it fails — one derived number, never two independently written ones

#### Scenario: An unclassified surface fails the migration

- **GIVEN** a file carrying a governance fact class that no inventory row
  classifies
- **WHEN** the migration gate runs
- **THEN** it fails naming the file — a forgotten consumer is another
  hand-maintained authority

#### Scenario: A live unarchived change does not inherit the historical exemption

- **GIVEN** an active, unarchived OpenSpec change whose artifacts introduce a
  current decision range or program blocker claim
- **WHEN** the migration and prohibited-copy gates run
- **THEN** they fail — the exemption covers archived and frozen records, never
  every path beneath the changes directory

#### Scenario: A non-Markdown consumer is in scope

- **GIVEN** a YAML or other non-Markdown file carrying a governance state claim
- **WHEN** the inventory is validated
- **THEN** it is required to be classified, exactly as a Markdown consumer is

#### Scenario: Historical records are excluded from rewriting

- **GIVEN** an accepted decision body or an archived OpenSpec record containing
  a historical status statement
- **WHEN** the migration and prohibited-copy gates run
- **THEN** neither rewrites it nor reports it, because it is classified
  `historical-record`

#### Scenario: Retained prose must state its reason

- **GIVEN** an inventory row classified `retained-semantic-prose` with no
  recorded reason
- **WHEN** the inventory is validated
- **THEN** it fails — retention is a reviewed decision, not a default

---

### Requirement: The external program index stops claiming authority at activation

The external program index that currently declares itself the mutable authority
for landing state SHALL become a human-facing mirror and authority-anchor index.
Because no implementation agent can edit it, and because the repository and the
external system share no transaction, the handoff SHALL be **conditional** and
written **before** activation rather than performed at the merge boundary.

The conditional text SHALL state that the index remains the manual authority
until the named activation change is merged and the canonical registry exists;
that the registry is authoritative once both hold; and that manual authority
**resumes and remains in force** if the activation is reverted and the registry
disappears. The text SHALL NOT promise that a replacement activation restores
the registry, because version one defines no reactivation protocol.

The activation evidence SHALL bind the index's stable identity, the exact
conditional body bytes or their SHA-256, the activation change identity, and the
expected canonical registry path. The activation gate SHALL **refuse activation**
unless that binding is present.

A populated `attestations.genesis` SHALL contain the required closed member
`externalIndexHandoff` defined by D7.6, with exactly `contract`, `index`,
`commentId`, `commentBodySha256`, and `canonicalRegistryPath`. The discriminator
SHALL be `github-issue-conditional-handoff-v1`; `index` SHALL be the closed
`github-issue` reference to `pulse-ops-ai/secure-home-agent-platform` issue 19;
the path SHALL be the literal `governance/state.json`. The comment id SHALL be
a positive exactly representable JSON integer and its body identity SHALL be
64 lowercase hexadecimal SHA-256 characters over exact UTF-8 bytes, with no
appended LF. Unknown fields, aliases and missing members SHALL be refused.

The sibling `activationIdentity` SHALL be a closed `github-pull-request`
reference in that same repository. It SHALL NOT be duplicated inside the
handoff. `genesisAttestationDigest` SHALL bind both that activation identity and
the complete handoff object in the D3.3 preimage. History SHALL refuse any
subsequent mutation of the genesis envelope, including rehashed mutations.
This activation evidence SHALL NOT enter `externalReferences[]`,
`primitiveDigest` or `relationshipDigest`, and SHALL confer no authorization.
An unattested candidate SHALL retain the empty genesis object; only the later
owner ceremony records the real envelope.

The offline checker SHALL validate shape, identities, repository consistency,
digest binding and immutability without network access. Human task 8.1 and
final activation review SHALL establish actual external existence and the
reviewed conditional body. Machine validation SHALL NOT claim to prove current
GitHub contents, authorship or continued existence. PR metadata alone SHALL
NOT satisfy the binding. Allocation-era identities in the external body SHALL
NOT replace the separately bound `activationBaseCommit`.

An unconditional demotion performed at the merge boundary SHALL NOT be used: it
leaves an interval with no authority anywhere, strands the index demoted if the
merge is abandoned, and inverts the race on revert.

#### Scenario: Activation is refused without the bound conditional handoff

- **GIVEN** an activation change whose evidence does not bind the index
  identity, the conditional body bytes, the activation identity, and the
  expected registry path
- **WHEN** the activation gate is evaluated
- **THEN** it fails — otherwise a second mutable authority outlives activation

#### Scenario: A complete handoff binding is valid without authenticating GitHub

- **GIVEN** an otherwise valid isolated test genesis whose D7.6 handoff and
  sibling activation identity are complete and included in its digest
- **WHEN** the real current and history entry points validate it offline
- **THEN** the bound genesis succeeds without asserting actual external
  publication, human authorship or authorization

#### Scenario: Malformed or substituted handoff evidence is refused

- **GIVEN** a missing handoff, unknown field, wrong contract or issue identity,
  invalid comment id, malformed body digest, wrong canonical path, wrong
  activation-reference type, or differing sibling repository
- **WHEN** the current entry point validates the genesis
- **THEN** it refuses, including when externalReferences or PR metadata purport
  to supply the missing evidence instead

#### Scenario: The complete handoff is digest-bound and historically immutable

- **GIVEN** a genesis digest omitting the handoff, or a later change to any
  handoff member with all digests recomputed
- **WHEN** the current and two-revision entry points validate the evidence
- **THEN** omission fails digest validation and mutation fails history; no
  recomputed envelope can legalize changing recorded genesis evidence

#### Scenario: Reverting activation returns authority to the index

- **GIVEN** a reverted activation in which the canonical registry no longer
  exists
- **WHEN** the conditional text is read
- **THEN** manual authority resumes by its own terms and remains in force,
  leaving no interval in which neither the registry nor the index is
  authoritative, and promising no reactivation the history rule would refuse

#### Scenario: The external index becomes an anchor, not evidence

- **GIVEN** the transitioned external index
- **WHEN** the model establishes delivery lifecycle
- **THEN** it uses repository evidence only, and the index's state and prose
  are never treated as delivery evidence

---

### Requirement: The query reports separate axes and never authorizes

The query interface SHALL provide a human-readable explanation form and a
machine-readable JSON form over the same model.

It SHALL expose `deliveryState`, `prerequisiteReadiness` — with state vocabulary
`Ready` or `NotReady` and the unsatisfied identifiers — and
`authorizationAssessment` as **separate axes**, never collapsed into one status.

`authorizationAssessment` for a prospective start SHALL have exactly two values:
`PREREQUISITES_NOT_READY` while any prerequisite is unsatisfied, and
`AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION` once prerequisites are ready. It
SHALL NEVER return `AUTHORIZED`.

For a landing whose `deliveryState` is terminal, the query SHALL report the
completed delivery and SHALL NOT describe it as waiting for authorization before
work may start; its prospective-start assessment MAY be `null`. A historical
authorization question SHALL remain distinct from a prospective one, and neither
SHALL assert that a delivery was authorized.

#### Scenario: A blocked landing reports readiness, not permission

- **GIVEN** a landing with an unsatisfied prerequisite
- **WHEN** it is queried
- **THEN** the result reports `prerequisiteReadiness.state: "NotReady"`, names
  the unsatisfied identifiers, reports
  `authorizationAssessment: "PREREQUISITES_NOT_READY"`, and names the external
  authority anchor without inferring permission from it

#### Scenario: Readiness never becomes authorization

- **GIVEN** a landing whose every prerequisite is satisfied
- **WHEN** it is queried
- **THEN** `prerequisiteReadiness.state` is `Ready` and
  `authorizationAssessment` is
  `AUTHORIZATION_REQUIRES_EXTERNAL_VERIFICATION`

#### Scenario: No input produces AUTHORIZED

- **GIVEN** any registry state, including one where every prerequisite is
  satisfied and every authority anchor is present
- **WHEN** any query is issued in either output form
- **THEN** the result never contains `AUTHORIZED`

#### Scenario: A completed landing is not described as awaiting start authorization

- **GIVEN** a landing whose `deliveryState` is `Complete`
- **WHEN** it is queried
- **THEN** the result reports the completed delivery, its prospective-start
  assessment is non-applicable, and a historical-authorization question is
  answered separately and without asserting authorization

---

### Requirement: Genesis authors primitives only, and the required state is derived

The initial registry SHALL be seeded from the `main` snapshot after ADR-0021's
acceptance reconciliation and **before** PR #101's acceptance transition.

The registry SHALL author **only primitive facts**. In particular it SHALL
author:

- ADR-0001 through ADR-0019 and ADR-0021 with lifecycle `Accepted`, and
  **ADR-0020 with lifecycle `Proposed`** — a non-contiguous accepted set that
  SHALL NOT be expressed as a continuous range;
- `ADR-0020.resolves = ["U4"]`;
- the `runner/GATE-U4` predicate
  `exactly-one-current-accepted-resolver` over `U4`;
- every program node of §"The version-one program is seeded whole" with its
  kind, prerequisite set, authority anchor, delivery lifecycle, and completion
  policy — including
  `runner/L9.requires = ["runner/GATE-U4", "runner/L8"]` and `runner/L9`'s
  authority anchor GitHub issue #57.

The registry SHALL NOT author, and the model SHALL instead **derive**:

- U4's state — derived **open**, because its only resolver is `Proposed`;
- `runner/GATE-U4`'s satisfaction — derived **unsatisfied**;
- `runner/L9`'s prerequisite readiness — derived `NotReady`, with unsatisfied
  `["runner/GATE-U4", "runner/L8"]` and its explanation.

Seeding SHALL change **no operative governance state**: every derived answer
before and after seeding SHALL be identical. Seeding SHALL NOT accept, resolve,
satisfy, authorize, or make ready anything.

#### Scenario: The derived state follows from the authored primitives

- **GIVEN** the seeded registry, which authors no resolution, satisfaction, or
  readiness value
- **WHEN** the model derives governance state
- **THEN** U4 is open, `runner/GATE-U4` is unsatisfied, and `runner/L9` is
  `NotReady` — each
  produced by derivation and asserted by tests and the query, never read from a
  stored field

#### Scenario: An authored derived conclusion in the seed is refused

- **GIVEN** a seed carrying `question.resolved`, `gate.satisfied`, or
  `prerequisiteReadiness`
- **WHEN** the checker runs
- **THEN** it fails as an unknown field, whatever value it holds

#### Scenario: Seeding is state-preserving

- **GIVEN** the pre-registry repository and the seeded registry
- **WHEN** every derived governance answer is computed on both
- **THEN** they are identical, and no lifecycle, resolution, gate, or readiness
  value differs

#### Scenario: A hostile genesis mutation is refused

- **GIVEN** a seed mutated to author an accepted lifecycle for ADR-0020, a
  resolver relationship its source does not declare, or a prerequisite set the
  ratified DAG does not support
- **WHEN** the genesis attestation and checkers run
- **THEN** they fail, naming the field and the source disagreement

---

### Requirement: Genesis attestations are a human act on frozen artifacts

`attestations.genesis` and `attestations.genesisCompletion` SHALL be recorded by
the repository owner, not produced by the implementation. An implementation MAY
compute preimages and digests and present them for review; it SHALL NOT record
either attestation on the owner's behalf.

**Authorship SHALL be enforced by human review, not by the checker — for every
attestation class, not only genesis.** The same limitation applies to ADR
acceptance, ADR rejection, ordinary completion, and withdrawal: none carries a
signature, and the checker is offline. The
checker is offline and the envelope carries no signature, trusted key, signed
object, or independently controlled review artifact, so it has **no observable
fact** distinguishing an owner-recorded envelope from an implementation-recorded
one. The specification SHALL NOT claim that it does.

The `actor` field SHALL be treated as a **recorded assertion**, not as proof of
identity.

What the checker SHALL prove mechanically:

- envelope shape and closed-schema conformance;
- that every bound preimage recomputes to the recorded digest;
- the content digest of every referenced artifact;
- the **shape** of the authority reference;
- immutability of the envelope and its bound artifacts thereafter.

What **human review** SHALL prove: that the repository owner personally
performed the attestation act.

A machine-verifiable alternative — a detached owner signature over the
attestation preimages, under a governed trust root — SHALL require its own
decision covering key custody, rotation, and revocation. Version one does not
adopt it.

The manual gate SHALL be sufficient while both of these controls hold:

- `MAN-G01`: the human repository owner personally performs the attestation act;
- `MAN-G02` (single-owner procedural activation approval and merge control,
  pre-production posture): Secure Home is currently a personal, single-owner,
  pre-production project. Technical credential separation, a dedicated
  agent-free workstation, and workstation-wide or cross-device credential
  revocation are NOT required for activation in this posture. The owner may use
  their normal development workstation with existing GitHub CLI authentication,
  SSH keys, and GitHub Apps active. Instead, before attestation and again at
  merge, the implementation agent SHALL stop before real owner attestation and
  final merge, and the owner SHALL explicitly confirm in activation PR metadata:
  1. independent technical review of the frozen activation seam is complete;
  2. existing GitHub branch/ruleset protections, required checks, and
     provenance-branch protections remain active with no bypass actors;
  3. the owner personally authorizes and performs `MAN-G01` attestation,
     `MAN-G03` historical completion review, and final normal protected merge;
     and
  4. the owner explicitly accepts the residual risk that implementation agents
     running in the normal developer environment may retain technical access
     through existing developer credentials.

`MAN-G02` under this single-owner procedural model SHALL NOT be represented as
technically enforced credential separation or multi-party merge isolation. If
explicit owner procedural confirmation or active branch/ruleset protection is
absent, the unsigned activation SHALL be refused. Stronger technical credential
separation (or a separate decision adopting detached cryptographic signing)
SHALL be reconsidered before multi-user, commercial, or higher-risk deployment.

The genesis attestation binds an `activationIdentity`. The ceremony SHALL
therefore occur in the landing where that identity **exists** — the activation
landing — and SHALL NOT be required of an earlier landing that would have to
bind an identity not yet allocated.

`activationIdentity` SHALL be a closed typed reference of the form
`{ type: "github-pull-request", repository, number }`, supplied to the checker by CI and compared
byte-for-byte against the value the genesis evidence binds.
The same genesis digest SHALL bind `externalIndexHandoff` as defined above;
the two repository identities SHALL agree.

The ceremony SHALL be ordered:

1. an earlier landing computes the candidate state, source manifest, consumer
   inventory, evidence identities, historical-completion preimages and every
   resulting digest, and proves the whole mechanism using **test** attestations
   over isolated copies, leaving the frozen unattested candidate unchanged.
   It SHALL NOT claim that the real activation has been attested;
2. the activation landing's pull request is opened first, allocating the stable
   identity bound as `activationIdentity`;
3. the activation landing is based on exact current `main`, records that
   revision as `activationBaseCommit`, and passes the activation-base freshness
   gate before any candidate promotion;
4. **the entire activation seam is built** — registry and manifests promoted,
   projections generated and the copies they replace deleted, pointer consumers
   converted, and every gate wired;
5. the freshness gate is rerun immediately before the seam is staged, and its
   result is equivalent; the complete seam is then **frozen**;
6. the implementation agent stops before real attestation, and the repository
   owner records single-owner procedural approval (`MAN-G02`, including
   explicit residual-risk acceptance and active branch-protection confirmation)
   in activation PR metadata, and re-confirms active protections and merge
   readiness at the merge gate;
7. the repository owner reviews those exact frozen artifacts together with the
   allocated identity, and records `attestations.genesis` and
   `attestations.genesisCompletion`, including the equivalent freshness result;
8. the real checker, the hostile suite, formatting, and hosted CI re-run on the
   **post-attestation head**;
9. the landing does not complete until that exact head has passed review.

The attestation SHALL be the **last** content change of the landing. Attesting
before the seam is complete or before the freshness result is final would bind
artifacts that later steps then modify, so the reviewed head would not be final.
Any change to a bound artifact after the seam is frozen SHALL invalidate the
freshness result and any attestation bound to it; the ceremony SHALL restart
from the freshness gate and seam freeze.

#### Scenario: Authorship is a review gate, and the checker does not claim it

- **GIVEN** a well-formed, correctly bound attestation envelope
- **WHEN** the checker validates it
- **THEN** it reports the shape, bindings and digests as valid **and makes no
  claim about who authored it** — authorship is established at the human review
  gate, and a control asserting the checker can tell is not admissible

#### Scenario: A malformed or mis-bound envelope is refused mechanically

- **GIVEN** an attestation envelope whose shape is invalid, whose bound preimage
  does not recompute to the recorded digest, or whose authority reference is
  malformed
- **WHEN** the checker validates it
- **THEN** it fails — the parts that *are* mechanically decidable remain fully
  enforced

#### Scenario: A post-attestation edit invalidates the attestation

- **GIVEN** a recorded attestation and a subsequent change to any artifact its
  preimage binds
- **WHEN** validation runs
- **THEN** it fails, and the attestation is not valid again until the frozen
  artifacts are re-reviewed and re-attested

#### Scenario: Validation runs on the post-attestation head

- **GIVEN** a completed attestation ceremony
- **WHEN** the landing's completion is evaluated
- **THEN** it requires the checker, hostile suite and hosted CI to have passed on
  the exact head that carries the attestations, not on an earlier one

---

### Requirement: The version-one program is seeded whole, from a closed source manifest

Genesis SHALL be accompanied by a **closed source manifest**: every authored
primitive SHALL map to a row carrying its identity, exact repository path or
typed external reference, source revision or content digest, extraction rule,
a `locally-verified` or `externally-attested` classification, and a human
disposition wherever the source is ambiguous or disagrees.

A primitive with no manifest row SHALL be a bootstrap failure. Facts that no
listed source contains — gate predicates, node kinds, prerequisite sets,
authority anchors, and completion policies — SHALL NOT be claimed as equivalent
to sources that do not carry them.

The seeded program SHALL be the **complete** version-one runner program that the
registry can represent — `runner/L2`, `runner/L3`, `runner/L4`, `runner/L5`,
`runner/L6`, `runner/GATE-U6`, `runner/L7`, `runner/L8`, `runner/GATE-U4`,
`runner/L9`, `runner/L10` — each with its kind, prerequisite set, and authority
anchor. A partial program SHALL NOT be seeded.

Delivery lifecycle and completion policy apply where the node kind carries a
delivery object: a `gate` has a predicate and no delivery lifecycle or policy,
while every `implementation-landing` and `spike-landing` has its kind-selected
policy from identity introduction. Only a landing seeded `Complete` carries
completion evidence and an envelope member; `Planned` and `InProgress` carry no
terminal evidence, and `Withdrawn` carries the same selected policy with
withdrawal evidence. A requirement that every node carry a delivery object
SHALL NOT be asserted.

A program event that no v1 completion policy can represent — such as a
post-ratification set of human acts in externally hosted systems — SHALL NOT be
seeded as an active node carrying a permanently unsatisfiable prerequisite. It
SHALL be preserved in the genesis source manifest and generated historical
context instead, and the landings that historically followed it SHALL be seeded
as roots of the current readiness graph.

Delivery lifecycle SHALL be established from **repository evidence** — merged
pull requests, commits, archived child OpenSpec changes, and spike evidence
roots. Issue prose and issue open/closed state SHALL NOT be delivery evidence;
they are anchors and mirrors only. A disagreement between them SHALL be recorded
in the manifest with a human disposition and named by the bootstrap attestation,
never silently reconciled.

#### Scenario: A primitive with no source row fails the bootstrap

- **GIVEN** an authored primitive absent from the source manifest
- **WHEN** the bootstrap proof runs
- **THEN** it fails naming the unmapped primitive

#### Scenario: A stale issue does not establish delivery

- **GIVEN** a landing whose authority issue is open and whose issue text says
  the work is next, while merged repository evidence shows it delivered
- **WHEN** the seed establishes delivery lifecycle
- **THEN** it uses the repository evidence, records the disagreement with its
  human disposition, and the bootstrap attestation names it

#### Scenario: A partial program seed is refused

- **GIVEN** a seed omitting any node of the version-one program
- **WHEN** the checker runs
- **THEN** it fails naming the missing node

#### Scenario: An unrepresentable program event is not an active node

- **GIVEN** a program event whose completion no v1 policy can represent
- **WHEN** the program is seeded
- **THEN** it does not appear in the active readiness graph, it is recorded in
  the source manifest and historical context, and the landings that followed it
  are seeded as roots — no node is left carrying a permanently unsatisfiable
  prerequisite

#### Scenario: A completed node behind an unsatisfiable prerequisite is refused

- **GIVEN** a landing seeded `Complete` whose declared prerequisite can never be
  satisfied by any registry state
- **WHEN** the checker validates the graph
- **THEN** it fails — an impossible historical graph is not tolerated and is not
  special-cased

#### Scenario: An externally attested rule input is classified as such

- **GIVEN** a gate predicate, node kind, or completion policy that no local
  source declares
- **WHEN** the manifest is validated
- **THEN** the row is required to be classified `externally-attested` and bound
  by the human bootstrap attestation, and is never reported as locally verified

---

### Requirement: Historical archive preparation merges before candidate extraction

PR-2A SHALL be a separately mergeable prerequisite that prepares only the
missing archive-stage evidence for these delivered packages:

| Landing | Exact source root | Exact destination root |
| --- | --- | --- |
| `runner/L4` | `openspec/changes/runner-control-orchestration` | `openspec/changes/archive/2026-09-13-runner-control-orchestration` |
| `runner/L5` | `openspec/changes/runner-image-lineage` | `openspec/changes/archive/2026-09-13-runner-image-lineage` |
| `runner/L7` | `openspec/changes/runner-platform-adapters` | `openspec/changes/archive/2026-09-13-runner-platform-adapters` |

The `YYYY-MM-DD` component SHALL be the fixed archive namespace selected by
this planning contract, with no claim about original delivery chronology or
first archive appearance. Another date or change-id suffix SHALL refuse.

PR-2A task `AP.1` SHALL own only these six exact root surfaces. For each
package, the authorized preparation input SHALL be active-only and its output
SHALL be archive-only. Normalization SHALL remove only the respective source
or destination root prefix. The complete normalized member sets SHALL be
equal, with every relative path, exact byte sequence and Git mode preserved.
No content or task-checkbox edit, added or removed member, generated
`.openspec.yaml`, review witness or `reviews/**`, permission/mode change, or
symlink/gitlink substitution SHALL be permitted. Existing canonical-path and
regular `100644` file requirements SHALL remain mandatory. All three active
roots SHALL be absent and all three exact archive roots present afterward;
any unrelated changed path SHALL refuse. L2/L3 archives and L6 spike evidence
SHALL remain unchanged. Preparation SHALL NOT manufacture a review or a
historical completion.

The required sequence SHALL be: independent review and merge of PR #125;
separate owner authorization of PR-2A against exact then-current main;
implementation, independent review and merge of PR-2A; recording and
verification of its exact merge commit **M** placed on `refs/heads/main`;
**new** owner authorization of PR #124 against exact resulting main; then
reconciliation and resumption of PR #124 on that base. Any main advance between
an exact-base authorization and branch creation/reconciliation SHALL stop for
another refresh. Comment #5649203747 SHALL NOT authorize work across those
main advances. This planning amendment SHALL authorize no archive move or
PR #124 edit.

PR-2 tasks 6.1–6.8 SHALL depend on the successful **merge** of PR-2A and fresh
PR-2 authority, never only its branch head or CI result. An internal PR #124
commit is not durable archive evidence because squash merge can discard it;
PR #124's future squash merge identity does not exist during candidate
authoring. For L4/L5/L7, `archivedPackageIdentity` SHALL remain the existing
`local-git-commit` form with `value: M` and `scope` containing only the exact
destination root for that landing. M SHALL be observed after merge, its
preparation output verified, and its reachability from the candidate revision
proved. No new identity class or content-backed archive-stage form is allowed.
External preflight SHALL verify merge and authorization; local proofs SHALL
use the existing model without adding a merge-status field to its schema.

Candidate extraction SHALL run from the separately authorized exact main
revision containing M. The common genesis source snapshot SHALL be M: every
historical row's existing `sourceSnapshotIdentity` SHALL be
`{class: "local-git-commit", value: M}`, matching the eventual general genesis
attestation. L4/L5/L7 SHALL bind their archive-stage evidence to M; L2/L3 SHALL
retain their existing archived-package identities and L6 its spike identities,
observed unchanged at M. Pre-preparation candidate/source rows SHALL be refused
as stale and rebuilt. The resulting historical/seed digests and the unchanged
three-member `candidateFreezeIdentity` SHALL be recomputed from the refreshed
candidate. Task 6.8 freshness proof SHALL cover the prepared archives and source
bindings. This prerequisite SHALL NOT change the historical disposition,
completion variants, digest preimages, attestation ceremony or ordinary rules.

#### Scenario: Three exact active packages become durable archive evidence

- **GIVEN** the separately authorized active-only input for each of L4/L5/L7
- **WHEN** PR-2A's reviewed output and durable merge snapshot M are verified
- **THEN** all three outputs are archive-only at the exact destinations, with
  complete member paths, bytes and modes equal after root normalization, no
  unrelated changes, and PR-2 can extract only after merge and fresh authority

#### Scenario: A purported pure relocation changes evidence or scope

- **GIVEN** a changed byte, omitted or added member, changed mode, surviving
  active root, wrong destination/date/changeId, or unrelated changed package
- **WHEN** PR-2A's preparation proof runs
- **THEN** it refuses; removing the byte-preservation or active-root-removal
  guard makes the corresponding hostile corpus fail

#### Scenario: An unmerged or stale preparation cannot seed the candidate

- **GIVEN** an unmerged preparation branch, an internal PR #124 commit, or
  candidate/source rows built before PR-2A merged
- **WHEN** PR-2 candidate extraction, freeze or freshness admission is attempted
- **THEN** it refuses as unmerged or stale; a green CI result does not substitute
  for M, refreshed source bindings or exact-base owner authorization

---

### Requirement: Historical genesis package exceptions are source-bound and closed

The genesis source manifest SHALL carry a required `historicalCompletions`
entity set, keyed and canonically sorted by `landingId`, duplicate-free, with
exactly one row per landing seeded Complete. Each row SHALL contain exactly
`{landingId, sourceSnapshotIdentity, evidence, packageDisposition}`. It SHALL
remain linked to the per-primitive extraction/classification rows. The row's
evidence SHALL equal the landing's historical completion evidence under canonical
serialization; it is a source mirror, not a second delivery authority.

`sourceSnapshotIdentity` SHALL be exactly `{class: "local-git-commit", value}`,
with `value` the full locally available commit ID of the historical source
snapshot, reachable from the evaluated revision. It SHALL equal the source
snapshot bound by `attestations.genesis`. For a delivery row, the source archive
SHALL be observed there, archive-only, with complete membership, exact bytes
and modes matching
the declared archive, archived-package snapshot and current archive. Observation
errors SHALL fail, never count as absence or permit a waiver.

A historical `reviewed-delivery-v1` row SHALL reuse **exactly the existing
nine-field `archivedOpenSpec` shape**, both reviewed-identity forms, member
shape, and `archived-openspec-change-v1` bundle preimage. No historical field
SHALL be added to `archivedOpenSpec`. The exception SHALL reside only in the
row's `packageDisposition`, with this exact closed shape:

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

All fields SHALL be present; aliases and unknown fields SHALL fail.
`landingId` and `sourceSnapshotIdentity` SHALL equal the containing row's
values, and `archiveBundleSha256` SHALL equal
`row.evidence.archivedOpenSpec.bundleSha256`. The complete evidence object,
including the two provenance identities excluded from that bundle preimage,
and the complete disposition SHALL be bound by
`genesisHistoricalCompletionDigest` as defined below. `rationale` SHALL be
nonempty human-reviewed text explaining the historical child-change association
and each absent artifact. It SHALL carry no separate actor or attestation;
`MAN-G03` is recorded through the single top-level genesisCompletion act.

`waivedMinimumArtifacts` SHALL be a sorted, duplicate-free set-valued collection
whose only permitted literal members are `.openspec.yaml`, `proposal.md`,
`design.md`, `assurance.md`, `tasks.md`, and `specs/**/spec.md`. The last token
names the ordinary requirement for at least one delta spec; it is not a member
path or an executable glob. The set SHALL equal exactly the minimum-artifact
requirements absent from the complete historically observed package. An empty
set SHALL waive nothing. A waiver naming a present artifact, an unknown token,
or omitting a missing minimum requirement SHALL fail.

The profile SHALL waive **only existence of the explicitly listed modern
minimum artifacts that did not exist in that historical package**. It SHALL NOT
waive complete recursively observed membership, non-vacuity, any existing
member's exact bytes, canonical change/root association, scoped identities,
`100644` regular-file modes in the applicable Git evidence and corresponding
checkout mode/regular-file checks, path containment, traversal/symlink refusal,
source-snapshot binding, bundle/content digest integrity, available
reviewed/archive identity binding, or human landing/package association.
Stage exclusivity SHALL remain required wherever the selected identity form
supplies a snapshot. Existing archive bytes SHALL NOT be rewritten.

The closed `reviewWitness` discriminator SHALL be a checked mirror:

| `reviewedIdentity.class` | Exact `reviewWitness` | Required proof |
| --- | --- | --- |
| `local-git-commit` | `not-required-commit-backed` | The complete active-only reviewed snapshot, exact member bytes/modes, distinct reviewed/archive commits and reachability; a separate v2 witness is not required by this form. |
| `content-sha256` | `required-content-backed-v2` | The existing exact `preimplementation-review.md` member, complete accepting v2 record from the shared review-contract owner and complete planning-projection equality; no reviewed-stage snapshot assertion. |

No content-form review-witness waiver is selected by this profile. If a
historical package has no such review artifact, it MAY use the available
commit-backed reviewed identity; if that required proof is unavailable, it SHALL
fail closed with `COMPLETION_REQUIRES_EXTERNAL_VERIFICATION`. Neither an
arbitrary historical member nor a newly manufactured review record SHALL
substitute. The checker SHALL never downgrade or repair a recorded identity.

For `reviewed-spike-evidence-v1`, `packageDisposition` SHALL be exactly `null`.
Its existing complete evidence branch and explicit
`openSpecApplicability: "not-applicable"` SHALL remain mandatory. There is no
new completion policy or spike-evidence exception.

**ADV-G83:** a genesis historical disposition SHALL be legal only in the one
bound genesis path, and SHALL never satisfy an ordinary post-genesis completion.
An ordinary completion SHALL run ordinary archive validation even when the
registry retains a valid genesis envelope and source manifest. A caller flag,
fixture path, or historical-looking date SHALL confer no exception.

#### Scenario: A dispositioned historical package retains exact identity

- **GIVEN** a historically observed nonempty package, an exact existing
  `archivedOpenSpec` identity, and a disposition listing exactly the missing
  modern minimum artifacts and the selected reviewed form
- **WHEN** the shared model validates its genesis source row
- **THEN** only the listed existence requirements are waived; every applicable
  member, byte, mode, path, stage, scoped identity, source and digest check
  passes, and human association remains required through genesisCompletion

#### Scenario: Historical archive disposition cannot hide missing proof

- **GIVEN** an unknown/mis-bound disposition, a waiver of a present artifact,
  an unlisted missing minimum artifact, an empty or partial member set,
  substituted bytes/modes/roots, a symlink, an unavailable required snapshot,
  or a content identity without its required accepting witness
- **WHEN** the real current checker validates the historical completion
- **THEN** it refuses before deriving readiness; the disposition waives none
  of these failures

#### Scenario: A commit-backed historical package needs no invented review artifact

- **GIVEN** an exact, durable commit-backed reviewed package without
  `preimplementation-review.md` and with `reviewWitness` equal to
  `not-required-commit-backed`
- **WHEN** its explicit historical disposition and source binding validate
- **THEN** the missing review artifact is not required and no artifact is
  manufactured; the complete reviewed-tree comparison remains required

---

### Requirement: Seeded Complete landings use one closed historical completion variant

A landing seeded Complete SHALL have exactly this delivery representation:

```text
{
  lifecycle: "Complete",
  completionPolicy: <the existing kind-selected policy>,
  completion: {
    type: "genesis-historical-completion-v1",
    digest: <genesisHistoricalCompletionDigest>,
    evidence: <the complete closed policy-specific evidence object>
  },
  withdrawal: null
}
```

`completion` SHALL be non-null and contain exactly `type`, `digest`, and
`evidence`. It SHALL contain no `from`, `to`, prior lifecycle, or per-landing
human `attestation`. The evidence SHALL use the exact existing branch:

- delivery: `{policy, deliveredIdentity, archivedOpenSpec}`;
- spike: `{policy, openSpecApplicability, mergedEvidencePullRequest,
  mergedEvidenceIdentity, evidenceRoot, evidenceManifestIdentity, findingsIdentity}`.

Every nested field/identity retains its existing closed shape. `evidence.policy`
SHALL equal the landing's `delivery.completionPolicy`; anchor and policy remain
landing-owned. Only the delivery archive's validation profile MAY use the
source-bound historical disposition above. The L6 spike SHALL retain the actual
ADR-0021 §3D.1 evidence and its explicit no-OpenSpec fact.

For the unique source row with `row.landingId == landing.id`, the exact
`genesisHistoricalCompletionDigest` preimage SHALL be:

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

`policyEvidenceIdentities` SHALL be exactly that singleton evidence-identity set,
not a chosen subset. The scoped-delivery projection SHALL equal the identity in
that evidence; it is not independently authored. The explicit `null` disposition
participates for a spike. The digest SHALL use the existing canonical serializer
and SHA-256, excluding its own `completion.digest`, both top-level attestation
envelopes, the source-manifest file's own digest, and all prior/target transition
fields. The seed primitive projection SHALL include the typed completion,
digest and evidence while excluding top-level attestations. Thus observations
and disposition precede historical digest, which precedes the seed and outer
envelope digests; no preimage includes its own proof.

The current checker SHALL require the source row, its binding to
`attestations.genesis`, locally verifiable policy evidence, the disposition
where applicable, recomputed historical digest, and exactly one matching outer
member `{landingId: landing.id, digest: completion.digest}` in a valid
`attestations.genesisCompletion`. It SHALL check correspondence in both
directions. The six genesis members SHALL remain the immutable seeded set after
activation, even when later ordinary completions exist. A type discriminator
or envelope membership alone SHALL NOT prove historical completion.

The current checker SHALL supply the exact source-manifest bytes from
`governance/genesis-source-manifest.json` for canonical state and sibling
`source-manifest.json` for candidate/test state; history SHALL supply those
bytes and observations from each evaluated revision. The shared model SHALL
own schema/profile decisions and validation. It SHALL observe the historical
source snapshot and current evidence as specified above; scoped delivery
commits retain the delivery-time byte observation, not a requirement that later
implementation-file bytes remain unchanged. Immutable archive/spike evidence
and content identities SHALL retain exact verifiable bytes.

Only after full validation SHALL a historical Complete landing satisfy a
prerequisite, subject to existing current-identity/replacement rules. Failure
SHALL leave it unsatisfied and fail the checker. Query axes, renderer semantics,
and non-authorization SHALL remain unchanged. First appearance SHALL remain a
two-revision fact; the current checker SHALL make no such claim.

History SHALL admit introduction of the historical variant only through the
existing one bound genesis exception. After activation, it SHALL preserve the
seeded terminal completion, source row/disposition and both genesis envelopes
immutably without replaying an invented transition. Changing a historical
completion into an ordinary envelope SHALL be terminal-evidence mutation.
For a registry-bearing base, a Planned/InProgress landing becoming Complete
SHALL use the ordinary transition envelope and `completionDigest`; adding a
historical variant, member, source row or disposition SHALL be refused even
when all target digests are recomputed (**ADV-G83**). A replacement SHALL not
inherit the route. Existing terminal, replacement and no-reactivation rules
remain unchanged.

PR-2 SHALL freeze unattested candidate primitives, source rows and computed
historical digests using the existing `attestations: {genesis: {}}` placeholder
and no `genesisCompletion` envelope. This is not full completion proof. Task
6.7 SHALL exercise full validation on isolated copies with explicit **test**
attestations, leaving the frozen candidate unchanged. The raw unattested
candidate SHALL fail full completion validation; structural/preimage checks
SHALL not claim it passed. Test actors and envelopes SHALL not be promoted.
PR-3 SHALL preserve the frozen per-landing records and add only the two real
owner-recorded top-level attestations after the existing seam freeze and manual
gates. Machine shape/digest checks SHALL make no authorship claim.

#### Scenario: Seeded Complete is represented without a transition or per-landing attestation

- **GIVEN** the six historical Complete landings with the exact typed variant,
  exact policy evidence/source rows, computed historical digests and one valid
  top-level genesisCompletion attestation over their matching members
- **WHEN** the real current checker validates the state
- **THEN** it passes and derives prerequisite satisfaction through the existing
  rule, without a prior lifecycle or per-landing human attestation

#### Scenario: A malformed historical representation is refused

- **GIVEN** a historical Complete record with `completion: null`, an ordinary
  `completionDigest`, a missing/unknown discriminator, a `from`/`to` field,
  a per-landing attestation, mixed policy evidence, a mismatched source row,
  or a missing/mis-bound outer member
- **WHEN** the current checker validates it
- **THEN** it refuses rather than inferring the intended variant or a prior
  lifecycle

#### Scenario: A historical terminal state survives an ordinary later transition

- **GIVEN** valid genesis evidence in the base and a later ordinary completion
  of another landing using its own unchanged-policy transition envelope
- **WHEN** history and current validation run
- **THEN** they preserve the exact historical rows and genesis member set,
  accept the ordinary transition, and never demand an invented historical edge

#### Scenario: ADV-G83 refuses a fully rehashed post-genesis use of the genesis route

- **GIVEN** a registry-bearing base and a target that attempts to complete a
  Planned/InProgress landing through a historical variant and disposition,
  including copied or freshly recomputed source rows, digests and outer envelope
- **WHEN** the real two-revision checker runs
- **THEN** it refuses the genesis route; an ordinary envelope trying the same
  package relaxation is also refused by the real current checker

#### Scenario: Test attestations prove machinery and never the owner ceremony

- **GIVEN** a frozen unattested PR-2 candidate and isolated copies with test
  actor/time/authority envelopes bound to the same historical digests
- **WHEN** full validation runs
- **THEN** the raw candidate fails for missing attestations, valid test copies
  pass mechanical validation, the frozen bytes stay unchanged, and no result
  claims owner authorship or activation; PR-3 requires the two real owner acts

---

### Requirement: Historical completions carry a genesis completion envelope

A landing SHALL NOT be `Complete` on repository evidence alone: each selected
completion policy requires a human completion attestation. A source-manifest row
SHALL NOT be treated as a completion attestation, and the general genesis
attestation SHALL NOT stand in for a per-landing completion transition.

Genesis SHALL therefore carry a **completion envelope** at the schema-declared
location `attestations.genesisCompletion`, a sibling of the general genesis
attestation rather than a field nested inside it. A closed,
unknown-field-rejecting schema SHALL name this location; "genesis carries an
envelope" is not a schema.

The envelope SHALL bind a canonically ordered, closed set of per-landing
**`genesisHistoricalCompletionDigest`** values — one for each landing seeded
`Complete`. That digest's preimage SHALL bind the **observed** lifecycle
`Complete`, the source-snapshot identity, the authority anchor, the completion
policy, the scoped delivered identity, the complete policy-specific evidence,
and the historical package disposition (explicit `null` for a spike), using
exactly the preimage in the seeded-variant requirement above.

It SHALL NOT bind a prior lifecycle. At genesis the repository proves the
observed state; it does not generally prove whether the historical transition
was `Planned -> Complete` or `InProgress -> Complete`, and supplying one would
assert an unobserved fact. The ordinary completion digest, which binds prior and
target lifecycle, SHALL NOT be used for a genesis historical completion.

The three completion-related digests SHALL be distinct and separately defined:

| Digest | Occasion | Binds |
| --- | --- | --- |
| `completionDigest` | a post-genesis transition | landing identity, **prior and target** lifecycle, anchor, scoped delivery, policy, policy-specific evidence |
| `genesisHistoricalCompletionDigest` | a genesis observation | landing identity, **observed lifecycle only**, source snapshot, anchor, policy, scoped delivery, the complete historical `archivedOpenSpec` identity (selected reviewed form plus archived-package snapshot) and source-bound package disposition for `reviewed-delivery-v1`, or the complete spike evidence and explicit null disposition for `reviewed-spike-evidence-v1` |
| `genesisCompletionEnvelopeDigest` | genesis | the canonically ordered, duplicate-free entity set of **`{landingId, genesisHistoricalCompletionDigest}` tuples** — never bare digests, so a digest cannot be reassociated with another landing |

The outer `attestations.genesisCompletion` envelope SHALL remain exactly
`{envelopeDigest, members, actor, at, outcome, authority}` with
`envelopeDigest: genesisCompletionEnvelopeDigest`, `outcome: "attested"`, and
the existing actor, RFC 3339 time and typed authority rules. Its shape and
member canonicalization are preserved, not redesigned.

Its `members` collection SHALL be an **entity set**: member shape
`{ landingId, digest }`, identity key `landingId`, canonical order `landingId`
ascending, duplicate `landingId` rejected, and the same `digest` appearing under
two `landingId` values rejected. The envelope preimage SHALL be the canonically
ordered member **tuples**, not bare digest strings, so that a digest cannot be
silently reassociated with a different landing. Member order SHALL carry no
meaning.

Every policy-specific evidence-identity collection SHALL likewise be a canonical
set: order carries no meaning, duplicates are rejected, and the canonical sort is
over member bytes. Adding, removing, or
altering any member SHALL change the envelope digest. The envelope SHALL be
excluded from its own preimage.

The envelope's wording SHALL be temporally honest: it records that the owner
reviewed historical delivery evidence **at genesis** and attested that it
satisfies the selected policy. It SHALL NOT assert that an attestation existed
when the original delivery occurred.

A program event whose completion **no v1 policy can represent** SHALL NOT be
admitted as an active landing entity at all. It SHALL NOT appear in the landings
collection and SHALL NOT appear in the readiness graph. It MAY be represented in
the genesis source manifest and generated historical context.

Seeding it as a lifecycle-less active node SHALL NOT be used as a compromise:
that leaves any landing declaring it as a prerequisite permanently unsatisfiable,
which is an impossible graph rather than a representation of one.

#### Scenario: A Complete landing without its envelope member is refused

- **GIVEN** a landing seeded `Complete` whose completion digest is absent from
  the genesis completion envelope
- **WHEN** the checker validates genesis
- **THEN** it fails, the landing satisfies no prerequisite, and no downstream
  readiness is derived from it

#### Scenario: A source-manifest row is not an attestation

- **GIVEN** a landing whose only completion support is its source-manifest
  evidence row
- **WHEN** the checker validates the completion
- **THEN** it fails — evidence locates the delivery; the attestation is the
  human act that accepts it

#### Scenario: Reordering envelope members changes nothing

- **GIVEN** two envelopes differing only in the order of their members
- **WHEN** each is canonicalized
- **THEN** they produce identical bytes and an identical
  `genesisCompletionEnvelopeDigest`

#### Scenario: A duplicated member or reassociated digest is refused

- **GIVEN** an envelope carrying the same `landingId` twice, the same `digest`
  under two `landingId` values, or a duplicated evidence identity
- **WHEN** the checker validates it
- **THEN** it fails naming the duplicate — and because the preimage binds
  `{landingId, digest}` tuples, a digest moved to a different landing changes the
  envelope digest rather than passing silently

#### Scenario: A genesis completion binds no invented prior lifecycle

- **GIVEN** a landing seeded `Complete` whose historical transition the
  repository does not evidence
- **WHEN** its `genesisHistoricalCompletionDigest` is computed
- **THEN** the preimage carries the observed lifecycle and no prior lifecycle,
  and a digest computed from an ordinary prior/target completion preimage is
  refused

#### Scenario: Altering any member changes the envelope digest

- **GIVEN** an isolated test genesis completion envelope and a change to any
  one landing's completion preimage in that test copy
- **WHEN** the envelope digest is recomputed
- **THEN** it differs, and validation fails until the envelope is re-attested
  with test evidence over the new preimage; the frozen candidate is unchanged,
  and after activation the same edit is forbidden terminal mutation even if
  re-attested

#### Scenario: An unrepresentable event is not admitted as a landing

- **GIVEN** a program event whose completion consists of human acts in
  externally hosted systems that neither v1 completion policy covers
- **WHEN** the program is seeded
- **THEN** it does not appear in the landings collection or the readiness graph,
  it is recorded in the source manifest and historical context, and the landings
  that historically followed it are seeded as roots

#### Scenario: A lifecycle-less active node is refused

- **GIVEN** a seed that admits such an event as a landing entity carrying no
  delivery lifecycle
- **WHEN** the checker validates the graph
- **THEN** it fails — a node that can never satisfy a prerequisite is not a
  legitimate member of the readiness graph

---

### Requirement: The PR #101 acceptance is a future consumer transition that authorizes nothing

PR #101 SHALL be treated as a **future consumer** of this substrate. This
specification SHALL NOT modify it, and no requirement here depends on it having
landed.

Its later machine transition SHALL be exactly `ADR-0020 Proposed -> Accepted`.
From that single primitive change the model SHALL derive U4 resolved and
`runner/GATE-U4` satisfied. `runner/L8` SHALL remain outstanding, `runner/L9`
SHALL remain not prerequisite-ready with `runner/L8` as its unsatisfied
prerequisite, and **no authorization** for `runner/L9` or anything else SHALL be
inferred.

#### Scenario: One primitive change derives the whole consequence chain

- **GIVEN** the genesis registry and a legal `ADR-0020 Proposed -> Accepted`
  transition with its acceptance evidence
- **WHEN** the model recomputes derived state
- **THEN** U4 becomes resolved and `runner/GATE-U4` satisfied, while
  `runner/L8` remains outstanding and `runner/L9` remains `NotReady` with
  unsatisfied `["runner/L8"]`

#### Scenario: Satisfying a gate authorizes nothing

- **GIVEN** the state after that transition
- **WHEN** `runner/L9` is queried
- **THEN** it reports `runner/GATE-U4` satisfied, `runner/L8` unsatisfied, readiness
  `NotReady`, issue #57 as the external authority anchor, and
  `authorizationAssessment: "PREREQUISITES_NOT_READY"` — never `AUTHORIZED`

#### Scenario: The transition is refused without its acceptance evidence

- **GIVEN** a registry moving ADR-0020 to `Accepted` without the human
  acceptance attestation, accepted-byte digest, and atomic header transition
- **WHEN** the checkers run
- **THEN** they fail, and U4 remains open

---

### Requirement: Contingent temporal rules require separate architecture acceptance and implementation authority

The following requirements describe Accepted ADR-0023. Their historical
"Contingent" headings retain the planning requirement identities, not an
unmet architecture prerequisite. Implementation SHALL still require a NEW
explicit owner authorization for PR #124 against actual durable post-bridge S.
Acceptance SHALL NOT resume PR-2, change/freeze the candidate, create canonical
governance state, start PR-3, or modify PR #101. The partial refinement SHALL
NOT create a formal whole-decision supersession of ADR-0021. Before this joint
transition, ADR-0021's RFC 3339 acceptance contract governed both bridge envelopes.

#### Scenario: A merged proposal cannot release implementation

- **GIVEN** ADR-0023 remains Proposed or the later owner refresh is absent
- **WHEN** this planning amendment passes checks or merges
- **THEN** implementation remains paused; no task execution, schema activation,
  candidate regeneration or owner-attestation authority is inferred

### Requirement: Contingent ADR evidence uses a closed human decision date

Subject to the preceding acceptance/authorization boundary, ADR acceptance and
rejection evidence SHALL be exactly
`{transitionDigest, contentDigest, outcome, actor, decisionDate, authority, reviewedIdentity}`.
`decisionDate` SHALL be a valid Gregorian ISO calendar date `YYYY-MM-DD`, years
0001–9999, sourced from governed human decision records. Existing non-temporal
member types SHALL remain unchanged. Legacy `at`, added canonical recording
timestamps, date-or-instant unions, and unknown/missing members SHALL be refused.
Other human attestation classes SHALL retain their existing instant contract.

All applicable authoritative ADR-header and structured INDEX decision dates and
actors SHALL agree. Generated INDEX output after activation SHALL be checked
as a projection, never promoted into an independent human authority. Date-only
evidence SHALL NOT be inflated to a time of day. Missing or conflicting human
decision dates SHALL stop extraction/current validation, never fall back to Git.

#### Scenario: Invented precision and competing fields are refused

- **GIVEN** ADR evidence carrying midnight/noon RFC 3339 as its decision date,
  a legacy `at`, both date and instant fields, or an invalid/missing date
- **WHEN** the proposed closed schema is exercised in an authorized implementation
- **THEN** it refuses without coercion, truncation or default time generation

#### Scenario: Git committer date cannot overwrite the human decision date

- **GIVEN** ADR-0022's immutable September 1 decision records
- **WHEN** the candidate instead declares `decisionDate: "2026-09-02"`, including
  a rehashed source row that claims the same false date
- **THEN** the current/source checks refuse disagreement with those records

### Requirement: Contingent extraction preserves exact transition provenance without date equality

The complete all-ADR audit SHALL use design D12.2's closed source-manifest
`decisionEvidence` and D12.3's reviewed historical transition selections. It
SHALL enumerate every terminal historical decision, including retained
acceptance for a Superseded record, and independently observe the expected
lifecycle, original Proposed-to-decided transition, exact ADR bytes, structural
human declarations, full commit identity, message identity, and distinct encoded
author and committer timestamps. `gitAuthorAt` and `gitCommitterAt` SHALL mean
the corresponding values encoded in the exact Git object, normalized losslessly
to RFC 3339 UTC, not human decision time or independently observed recording
events. Creator-supplied Git metadata SHALL NOT be treated as proof of actual
creation, recording, receipt, publication or materialization time.
Missing/unreadable objects or required provenance SHALL
fail closed. Original locally available objects need not have survived squash
delivery as main ancestors; that does not relax archive identity requirements.

The encoded committer timestamp's UTC calendar date SHALL NOT be required to
equal `decisionDate`. `committerUtcDateDiffers` SHALL report only that comparison.
A difference SHALL require D12.2's explicit source-bound
`decision-date-git-committer-date-divergence-v1` disposition
and the exact transition's explicit record of that same human date. A
disposition SHALL NOT override contradictory decision sources, select an
unreviewed transition, or fill missing evidence. Mechanical checks SHALL make
no human-authorship claim; the existing manual provenance gate remains.
The comparison/disposition SHALL NOT infer recording latency or actual temporal
ordering from Git metadata alone. Any actual recording-time claim SHALL require separately identified
external evidence and its own observation rule; ADR-0022's GitHub evidence
SHALL NOT be generalized into a Git-metadata rule. The closed source row SHALL
NOT admit a `recordedAt` alias or the former latency fields/kind.

The audit SHALL report the complete failure set and produce no candidate if
any terminal decision fails. It SHALL NOT substitute first Accepted occurrence
on main, squash/merge time, archive time, or a fabricated time. It SHALL NOT
hard-code an ADR-0022 waiver or use the historical count as the future inventory.

#### Scenario: Same-day ADR-0015 is a positive case

- **GIVEN** decision date `2026-08-15`, exact transition
  `a5cc2a739bd9602e30376400a46ebf7b5bab10f1`, and encoded `gitCommitterAt`
  `2026-08-15T16:55:25Z`, with matching decided bytes and structural records
- **WHEN** historical extraction and isolated test-envelope validation run
- **THEN** the temporal evidence passes and the date remains August 15

#### Scenario: Different-date Git metadata for ADR-0022 is also a positive case

- **GIVEN** decision date `2026-09-01`, exact transition
  `4334a7b040b14911b7b0894aeb14717b0418ee84`, encoded author/committer timestamps
  `2026-09-02T08:03:21Z`, and the explicit decision-date / Git-committer-date disposition
- **WHEN** historical extraction and isolated test-envelope validation run
- **THEN** they accept the temporal evidence without changing September 1,
  and arbitrary-ID fixtures with committer dates before or after the governed
  date also pass with valid dispositions, without inferring actual recording time

#### Scenario: Creator-supplied Git dates do not establish recording latency

- **GIVEN** isolated exact-transition objects with deliberately supplied author
  and committer dates, matching governed sources and reviewed divergence dispositions
- **WHEN** the source validator and provenance-report entry point run
- **THEN** they observe encoded `gitAuthorAt`/`gitCommitterAt` and compute only
  `committerUtcDateDiffers`; output claiming actual recording/receipt/publication
  time from those values alone fails conformance
- **AND** source rows using `recordedAt`, `recordingDateDiffers`, `recordingDate`
  or kind `decision-date-recording-latency-v1` are refused by the closed schema;
  any separate external recording claim remains subject to manual provenance review

#### Scenario: Delivery provenance cannot impersonate the original transition

- **GIVEN** the exact reviewed original transition selection and bytes
- **WHEN** a candidate substitutes the first Accepted main occurrence, a squash
  commit/time, archive time, author time for committer time, or missing provenance
- **THEN** exact-selection and Git-observation checks refuse the substitution,
  even if lifecycle, date, and ADR content happen to match

#### Scenario: Conflicting human sources stop the complete audit

- **GIVEN** one ADR whose header date disagrees with its structured acceptance
  record, another with a missing transition, and another with no human date
- **WHEN** the temporal audit runs
- **THEN** all three failures are reported, no date is invented, and no candidate
  is emitted or frozen

### Requirement: Contingent temporal metadata preserves causal digests and remains history-immutable

`decisionDate` SHALL replace `at` among acceptance metadata excluded from
`primitiveDigest`; the acceptance content digest SHALL remain included.
`transitionDigest` SHALL retain its existing preimage and attestation exclusion.
Git metadata provenance SHALL NOT become a new causal primitive. Identical causal
preimage inputs SHALL yield identical digests despite metadata-only differences;
that SHALL NOT imply either input is valid evidence or may mutate in place.

After genesis or an ordinary acceptance/rejection, two-revision history SHALL
refuse mutation of `decisionDate`, including across supersession, independently
of digest equality or malicious recomputation. Full source/candidate identities
and local-evidence freshness SHALL bind decision-date and provenance metadata;
equality of primitive/seed digests alone SHALL NOT prove freshness. No new
in-place evidence correction route SHALL be introduced.

For ordinary transitions, encoded Git metadata SHALL be observed from committed
history and may be reported after the commit exists. Canonical state SHALL NOT
be required to contain its own future commit ID or encoded timestamp. Historical
genesis manifests SHALL NOT be mutated to append ordinary transition evidence,
and genesis SHALL NOT be replayed as an ordinary acceptance route.

#### Scenario: Rehashed historical date mutation is still refused

- **GIVEN** a valid base with immutable Accepted/Rejected decision evidence
- **WHEN** the target changes its decision date and recomputes every candidate,
  evidence and attestation digest, or makes that edit during supersession
- **THEN** the history checker refuses the evidence mutation independently of
  causal digest equality

#### Scenario: Digest invariance does not imply evidence equivalence

- **GIVEN** isolated model inputs with identical causal preimages but different
  decision/provenance metadata
- **WHEN** digests and freshness are evaluated independently
- **THEN** primitive/transition digests are equal, full byte/evidence identities
  differ, and freshness never accepts the differing evidence on that equality

### Requirement: Contingent projections and queries use decision-date precision

Accepted/Rejected displays SHALL use validated `decisionDate`. Derived question
resolution SHALL use the current accepted resolver's decision date, exposed as
`resolvedOn` (or `null` if unresolved), not timestamp-shaped `resolvedAt` or a
fabricated compatibility instant. The real renderer, `--check`, and human/JSON
queries SHALL agree. Explicitly labelled provenance output MAY show encoded Git
timestamps, but those SHALL NOT feed displayed or derived governance dates.
All existing non-authorizing query axes and validation requirements remain.

#### Scenario: Git timestamp divergence cannot move a governance or resolution date

- **GIVEN** the two positive historical cases and U7 resolved by ADR-0015
- **WHEN** the renderer and query run on a mechanically valid isolated test copy
- **THEN** ADR-0022 displays Accepted `2026-09-01`, ADR-0015 displays Accepted
  `2026-08-15`, and U7 reports `resolvedOn: "2026-08-15"`; any substitution
  from Git/delivery/archive time fails projection/query conformance

### Requirement: Contingent re-extraction includes the accepted refinement without rebinding archives

After separate acceptance and owner refresh, design D12.5 SHALL select exact
authorized post-acceptance main S containing durable PR-2A M as the new common
genesis source snapshot, replacing D6.5's former extraction snapshot M solely
for this contingent re-extraction. Every matching historical-source and general
genesis snapshot binding SHALL use S. L4/L5/L7 archived-package identities SHALL
remain actual M at their existing archive roots; L2/L3 and L6 evidence identities
SHALL remain unchanged. No archive bytes or completion proof semantics change.

The complete M audit remains a positive historical corpus: 21 Accepted, 21 exact
transitions, 20 same-UTC-date committer timestamps, ADR-0022's one divergence, zero Rejected
and zero missing objects. Audit at S SHALL additionally enumerate every later
terminal decision; it SHALL NOT omit the accepted refinement to preserve an old
count. Every affected identity/preimage SHALL be recomputed under later authority.
This proposal SHALL NOT select S, regenerate digests, or modify/freeze candidate
artifacts. Raw unattested candidates SHALL still fail required owner-attestation
checks; only isolated copies use test envelopes, never agent/owner equivalence.

#### Scenario: Post-acceptance source completeness does not change archive history

- **GIVEN** separately authorized S containing M and the accepted refinement
- **WHEN** later PR-2 extraction validates the complete source inventory
- **THEN** it includes all decisions at S and preserves archive-stage M; omitted
  later decisions, pre-amendment candidate reuse, or rebinding archive identity
  to S are refused

### Requirement: Proposed bootstrap bridge cannot authorize its own use

The following requirements describe ADR-0024 and D13's exact bridge, selected
and consumed by this atomic acceptance target. Durable expiry follows landing.
Merely authoring, reviewing or merging its prior proposal supplied no acceptance
authority. Independent review SHALL explicitly evaluate §12's authority to
define and atomically select/consume the exception before the owner act.
OpenSpec, review approval and the proposal's existence SHALL NOT supply that act.
This acceptance SHALL NOT implement a bridge checker, resume PR #124, mutate
candidate bytes/digests, create canonical state or touch PR #101.

#### Scenario: Approval of the proposal supplies no acceptance envelope

- **GIVEN** both ADRs remain Proposed and this proposal passes checks or merges
- **WHEN** a process attempts either acceptance from that event alone
- **THEN** it refuses; a future exact joint owner act and the reviewed legality
  argument are required, not acceptance of ADR-0024 first as a separate step

### Requirement: The sole proposed bridge is one exact atomic pair

If separately selected under the reviewed exception, `pre-registry-adr-pair-v1`
SHALL accept exactly ADR-0023 and ADR-0024 in one resulting main revision with
canonical state absent in base and target. Both SHALL be Proposed at exact
reviewed bytes in exact live owner-authorized B. D13.1's closed receipt SHALL
bind B, both proposal/accepted identities and the PR #128 lineage:
`a443e192ee02e66c9fbaefefbadfbb877650ea32` reviewed,
`5815094efcc85164bf9bf95fd0cda03192ebb7dc` durably merged. The ADR-0023 filename
cleanup SHALL precede accepted-byte freezing and preserve its proposal content.
No singleton, third subject, landing, U4/GATE-U4 or authorization transition
SHALL be admitted. No intermediate main/reachable revision SHALL split the pair.

#### Scenario: Exactly the pair is the positive control

- **GIVEN** the bound proposals, fresh B, both explicit owner envelopes, complete
  D13 receipt, matching mirrors and all unchanged-boundary evidence
- **WHEN** later authorized process verification evaluates the exact atomic pair
- **THEN** it admits only that pair, preserves canonical absence and establishes
  immediate permanent expiry; synthetic tests do not perform human acceptance

#### Scenario: Matching endpoints do not excuse a split or widened transition

- **GIVEN** a candidate accepting only one member, another adding ADR-0020 or a
  third ADR, or a final pair reached through two separate main transitions
- **WHEN** complete delta and history verification runs
- **THEN** every candidate is refused, even if its final summary says both
  intended ADRs are Accepted

### Requirement: Both bridge envelopes preserve pre-transition human time evidence

Both subject envelopes SHALL use ADR-0021 §7a's pre-transition RFC 3339 `at`
requirement, with D13.1's explicitly domain-separated bridge/subject digests.
Neither SHALL use the date-only rule that becomes operative after the pair.
Exact source-backed owner acceptance SHALL cover both final byte candidates;
the prior ADR-0023-only instruction SHALL NOT be reused as joint acceptance.
No Git/branch/PR/review/CI/merge timestamp or fabricated time SHALL substitute.

Both original envelopes and sources SHALL remain immutable historical evidence
after ADR-0023 takes effect. Later authorized genesis SHALL use declared human
`decisionDate` values, retain both RFC 3339 envelopes in provenance and not add
a canonical timestamp primitive. It SHALL NOT require UTC-date equality or
manufacture dates from `at`. D13's receipt SHALL NOT masquerade as an ordinary
registry transition or real genesis. Human envelopes SHALL be excluded from
their own causal preimages; their full bytes SHALL remain separately review-bound.
No ADR/receipt SHALL be required to contain its own future commit/tree/digest.

#### Scenario: Missing or substituted evidence refuses the complete pair

- **GIVEN** a missing member envelope, ambiguous timestamp/source, wrong digest,
  unknown field, fabricated time, or a D12 date-only bridge envelope
- **WHEN** receipt checks and independent provenance review run
- **THEN** the pair is refused with no partial acceptance and no inferred owner act

### Requirement: All bridge preconditions are conjunctive and freshness-bound

The future process SHALL verify every ADR-0024 §5 / D13.2 condition: fresh live
B and unchanged reviewed candidate; exact proposal/accepted bytes; unchanged
ADR-0021 and all Accepted history; ADR-0020 Proposed, U4 open, GATE-U4 unsatisfied;
canonical state absent with no prior activation; PR #124 head, complete paused
implementation and candidate unchanged; PR #101 unchanged; two explicit owner
envelopes; exact pair only; complete manual-mirror agreement; no executable,
CI/dependency, candidate or real-genesis changes; replayable exact transition;
and no earlier consumption. Missing, ambiguous or mismatched observations SHALL
REFUSE, including inaccessible local candidate bytes or incomplete history.

#### Scenario: Drift or a hidden implementation edit invalidates the candidate

- **GIVEN** moved live main, changed reviewed bytes for either ADR, a stale
  mirror, mutated candidate/implementation or a modified Accepted ADR
- **WHEN** preparation or pre-merge freshness/scope checks run
- **THEN** they refuse, even with recomputed digests; no inferred retry or rebase
  supplies new authority

### Requirement: Bridge expiry is structural and survives rollback

The one legal target SHALL consume the exception as both ADRs become Accepted.
No mutable enabled/remaining-use field SHALL exist. Every subsequent use,
singleton-history repair, rollback, evidence deletion, alias/version or subject
substitution under ADR-0024 SHALL be refused. Canonical state appearing first
SHALL permanently disable this path, even if later deleted. A stale identity or
failed attempt SHALL grant no fallback; new reviewed governance architecture
is required to re-establish authority. ADR-0024 SHALL NOT authorize any future
pre-registry acceptance or become a precedent for ADR-0020.

#### Scenario: Current absence cannot reset a consumed bridge

- **GIVEN** durable history containing the pair or canonical state, followed by
  a revert restoring Proposed headers and deleting current evidence/state
- **WHEN** a caller invokes any bridge alias or attempts the pair again
- **THEN** history verification refuses; the apparent base cannot reset expiry

### Requirement: Post-bridge S does not rebind archives or legitimize history

After separate final review and merge, actual resulting main SHALL be recorded
as S and expiry verified. The original pair transition SHALL remain replayable
in S's durable history. Only a NEW owner PR #124 authorization against exact S
SHALL release reconciliation/T work; the bridge supplies no implementation
authority. D12.5's common source SHALL use S and include both Accepted decisions.
Archive-stage M `83e6cd8fa7d2d05ab246a39de039129b4056966d` for L4/L5/L7 and all
other existing archive/spike bindings SHALL remain unchanged. This proposal and
the future acceptance-only PR SHALL NOT regenerate a candidate or select S early.

ADR-0022 SHALL remain immutable historical evidence of the bootstrap process
inconsistency, not precedent or retroactive authorization. Any necessary
historical-process disposition SHALL be explicit source/provenance evidence.
PR-2 reconciliation, full audit/proof, candidate regeneration/freeze and review/
merge SHALL precede separately authorized PR-3 atomic activation. ADR-0020
SHALL remain Proposed until the canonical mechanism and its own authority exist.

#### Scenario: A source label cannot move archive identity or authorize PR-2

- **GIVEN** a candidate/synthetic/pre-bridge S, an archive rebound from M to S,
  missing new decisions, or a bridge cited as PR-2 authority/ADR-0022 precedent
- **WHEN** the proposed handoff and later authorized genesis review run
- **THEN** they refuse; only actual bridge main S, unchanged archive bindings,
  honest historical disposition and separate owner implementation authority suffice
