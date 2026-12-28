/**
 * Offline OpenFGA `schema 1.1` DSL parser, structural validator, and household
 * architectural invariant verifier (Issue #33, ADR-0004, ADR-0008).
 *
 * Self-contained with zero external npm dependencies (`architecture.test.ts`
 * forbids adding any `openfga` npm package). Uses prototype-safe `Map`/`Set`
 * storage and linear-time lexical scanning throughout.
 */

export const SUPPORTED_FGA_SCHEMA_VERSION = '1.1' as const

export const FGA_CONDITION_SCALAR_TYPES = [
  'string',
  'int',
  'uint',
  'double',
  'bool',
  'timestamp',
  'duration',
  'ipaddress',
] as const

export type FgaConditionScalarType = (typeof FGA_CONDITION_SCALAR_TYPES)[number]

/**
 * Valid OpenFGA `schema 1.1` condition parameter types: scalar primitives plus
 * parameterized `map<T>` and `list<T>` container types (bare unparameterized
 * `map` / `list` are rejected per OpenFGA 1.1).
 */
export type FgaConditionParamType =
  FgaConditionScalarType | `map<${FgaConditionScalarType}>` | `list<${FgaConditionScalarType}>`

/**
 * Kept as exported constant listing the scalar OpenFGA 1.1 condition types.
 */
export const FGA_CONDITION_PARAM_TYPES = FGA_CONDITION_SCALAR_TYPES

const FGA_CONDITION_SCALAR_TYPE_SET: ReadonlySet<string> = new Set(FGA_CONDITION_SCALAR_TYPES)

export function isValidFgaConditionParamType(raw: string): raw is FgaConditionParamType {
  if (FGA_CONDITION_SCALAR_TYPE_SET.has(raw)) {
    return true
  }
  if (raw.startsWith('map<') && raw.endsWith('>')) {
    return FGA_CONDITION_SCALAR_TYPE_SET.has(raw.slice(4, -1))
  }
  if (raw.startsWith('list<') && raw.endsWith('>')) {
    return FGA_CONDITION_SCALAR_TYPE_SET.has(raw.slice(5, -1))
  }
  return false
}

export type FgaComparisonOperator = '<' | '<=' | '>' | '>=' | '==' | '!='

const FGA_COMPARISON_OPERATORS: ReadonlySet<string> = new Set(['<', '<=', '>', '>=', '==', '!='])

const FGA_IDENT_RE = /^[a-z][a-z0-9_]*$/

const FORBIDDEN_COARSE_ROUTE_TYPES: ReadonlySet<string> = new Set([
  'api_surface',
  'http_route',
  'kong_route',
  'route',
  'endpoint',
])

const REQUIRED_PRINCIPAL_TYPES = ['user', 'service', 'agent'] as const
const REQUIRED_RESOURCE_TYPES = ['home', 'area', 'device', 'entity', 'capability_class'] as const
const REQUIRED_HIERARCHY_RESOURCE_TYPES = ['home', 'area', 'device', 'entity'] as const
const REQUIRED_ACCESS_RELATIONS = [
  'can_read_nonsensitive',
  'can_read_sensitive',
  'can_read_high_risk',
  'can_actuate_safe',
  'can_actuate_dangerous',
] as const

const PROTECTED_SENSITIVE_RELATIONS = [
  'can_read_sensitive',
  'can_read_high_risk',
  'can_actuate_safe',
  'can_actuate_dangerous',
] as const

const AGENT_FORBIDDEN_DIRECT_RELATIONS = [
  'sensitive_reader',
  'high_risk_reader',
  'can_read_sensitive',
  'can_read_high_risk',
  'can_actuate_safe',
  'can_actuate_dangerous',
] as const

export interface FgaValidationIssue {
  readonly code: string
  readonly message: string
  readonly line?: number
}

export class FgaModelValidationError extends Error {
  public readonly issues: readonly FgaValidationIssue[]

  public constructor(message: string, issues: readonly FgaValidationIssue[]) {
    super(message)
    this.name = 'FgaModelValidationError'
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })))
  }
}

export interface FgaTypeRestriction {
  readonly targetType: string
  readonly targetRelation?: string
  readonly isWildcard: boolean
  readonly conditionName?: string
}

export interface FgaDirectNode {
  readonly kind: 'direct'
  readonly restrictions: readonly FgaTypeRestriction[]
}

export interface FgaComputedNode {
  readonly kind: 'computed'
  readonly relation: string
}

export interface FgaTtuNode {
  readonly kind: 'ttu'
  readonly computedRelation: string
  readonly tuplesetRelation: string
}

export interface FgaUnionNode {
  readonly kind: 'union'
  readonly children: readonly FgaRewriteExpr[]
}

export interface FgaIntersectionNode {
  readonly kind: 'intersection'
  readonly children: readonly FgaRewriteExpr[]
}

export interface FgaExclusionNode {
  readonly kind: 'exclusion'
  readonly base: FgaRewriteExpr
  readonly subtract: FgaRewriteExpr
}

export type FgaRewriteExpr =
  | FgaDirectNode
  | FgaComputedNode
  | FgaTtuNode
  | FgaUnionNode
  | FgaIntersectionNode
  | FgaExclusionNode

export interface FgaRelationDefinition {
  readonly name: string
  readonly rewrite: FgaRewriteExpr
  readonly line: number
}

export interface FgaTypeDefinition {
  readonly name: string
  readonly relations: ReadonlyMap<string, FgaRelationDefinition>
  readonly line: number
}

export interface FgaConditionExpression {
  readonly kind: 'comparison'
  readonly leftParam: string
  readonly operator: FgaComparisonOperator
  readonly rightParam: string
}

export interface FgaConditionDefinition {
  readonly name: string
  readonly parameters: ReadonlyMap<string, FgaConditionParamType>
  readonly body: string
  readonly expression: FgaConditionExpression
  readonly line: number
}

export interface ParsedFgaModel {
  readonly schemaVersion: string
  readonly types: ReadonlyMap<string, FgaTypeDefinition>
  readonly conditions: ReadonlyMap<string, FgaConditionDefinition>
}

interface SourceLine {
  readonly lineNumber: number
  readonly raw: string
  readonly trimmed: string
  readonly indent: number
}

interface ExprToken {
  readonly kind: 'ident' | 'punct'
  readonly value: string
}

function countLeadingSpaces(line: string): number {
  let count = 0
  while (count < line.length && line[count] === ' ') {
    count += 1
  }
  return count
}

function tokenizeExpression(input: string, lineNumber: number): readonly ExprToken[] {
  const tokens: ExprToken[] = []
  let index = 0

  while (index < input.length) {
    const ch = input[index]
    if (ch === undefined) break

    if (ch === ' ' || ch === '\t') {
      index += 1
      continue
    }

    if (
      ch === '[' ||
      ch === ']' ||
      ch === ',' ||
      ch === '(' ||
      ch === ')' ||
      ch === '#' ||
      ch === '*' ||
      ch === ':'
    ) {
      tokens.push({ kind: 'punct', value: ch })
      index += 1
      continue
    }

    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = index
      while (index < input.length) {
        const next = input[index]
        if (
          next !== undefined &&
          ((next >= 'a' && next <= 'z') ||
            (next >= 'A' && next <= 'Z') ||
            (next >= '0' && next <= '9') ||
            next === '_')
        ) {
          index += 1
        } else {
          break
        }
      }
      tokens.push({ kind: 'ident', value: input.slice(start, index) })
      continue
    }

    throw new FgaModelValidationError(`Unexpected character "${ch}" on line ${lineNumber}`, [
      {
        code: 'syntax_error',
        message: `Unexpected character "${ch}" in relation expression`,
        line: lineNumber,
      },
    ])
  }

  return tokens
}

/**
 * Recursive-descent parser matching OpenFGA `schema 1.1` (`OpenFGAParser.g4`):
 * direct type restrictions (`[...]`) may appear at most once and ONLY as the
 * leading operand of a relation definition (forbidden in RHS of `or`, `and`,
 * `but not`, and inside parenthesized `relationDefNoDirect` subexpressions).
 */
class RewriteParser {
  private readonly tokens: readonly ExprToken[]
  private readonly lineNumber: number
  private pos = 0

  public constructor(tokens: readonly ExprToken[], lineNumber: number) {
    this.tokens = tokens
    this.lineNumber = lineNumber
  }

  public parse(): FgaRewriteExpr {
    if (this.tokens.length === 0) {
      throw this.fail('Empty relation rewrite expression')
    }
    const expr = this.parseBinary(true)
    if (this.pos < this.tokens.length) {
      const extra = this.tokens[this.pos]
      throw this.fail(`Unexpected trailing token "${extra?.value ?? ''}"`)
    }
    return expr
  }

  private peek(offset = 0): ExprToken | undefined {
    return this.tokens[this.pos + offset]
  }

  private consume(): ExprToken {
    const tok = this.tokens[this.pos]
    if (tok === undefined) {
      throw this.fail('Unexpected end of relation expression')
    }
    this.pos += 1
    return tok
  }

  private fail(message: string, code = 'syntax_error'): FgaModelValidationError {
    return new FgaModelValidationError(`Line ${this.lineNumber}: ${message}`, [
      { code, message, line: this.lineNumber },
    ])
  }

  private peekOperator(): 'or' | 'and' | 'but not' | undefined {
    const cur = this.peek()
    if (cur?.kind !== 'ident') return undefined
    if (cur.value === 'or') return 'or'
    if (cur.value === 'and') return 'and'
    if (cur.value === 'but') {
      const next = this.peek(1)
      if (next?.kind === 'ident' && next.value === 'not') {
        return 'but not'
      }
      throw this.fail('Expected "not" after "but"')
    }
    return undefined
  }

  private parseBinary(allowLeadingDirect: boolean): FgaRewriteExpr {
    const first = this.parseAtom(allowLeadingDirect)
    const firstOp = this.peekOperator()
    if (firstOp === undefined) {
      return first
    }

    if (firstOp === 'but not') {
      this.consume() // but
      this.consume() // not
      const subtract = this.parseAtom(false)
      const trailingOp = this.peekOperator()
      if (trailingOp !== undefined) {
        throw this.fail(`Ambiguous operator "${trailingOp}" after "but not"; use parentheses`)
      }
      return Object.freeze({ kind: 'exclusion', base: first, subtract })
    }

    const children: FgaRewriteExpr[] = [first]
    while (true) {
      const op = this.peekOperator()
      if (op === undefined) break
      if (op !== firstOp) {
        throw this.fail(
          `Cannot mix "${firstOp}" and "${op}" without explicit parentheses in OpenFGA schema 1.1`,
        )
      }
      this.consume()
      children.push(this.parseAtom(false))
    }

    if (firstOp === 'or') {
      return Object.freeze({ kind: 'union', children: Object.freeze(children) })
    }
    return Object.freeze({ kind: 'intersection', children: Object.freeze(children) })
  }

  private parseAtom(allowDirect: boolean): FgaRewriteExpr {
    const cur = this.peek()
    if (cur === undefined) {
      throw this.fail('Expected relation term')
    }

    if (cur.kind === 'punct' && cur.value === '(') {
      this.consume()
      // OpenFGA 1.1 `relationDefNoDirect`: direct `[...]` is never permitted
      // inside parenthesized subexpressions.
      const inner = this.parseBinary(false)
      const closing = this.consume()
      if (closing.kind !== 'punct' || closing.value !== ')') {
        throw this.fail('Missing closing ")"')
      }
      return inner
    }

    if (cur.kind === 'punct' && cur.value === '[') {
      if (!allowDirect) {
        throw this.fail(
          'Direct type restriction "[...]" may appear at most once and only as the leading operand of a relation definition (OpenFGA schema 1.1)',
          'invalid_direct_placement',
        )
      }
      return this.parseDirectRestrictions()
    }

    if (cur.kind === 'ident') {
      const ident = this.consume().value
      if (!FGA_IDENT_RE.test(ident)) {
        throw this.fail(`Invalid identifier "${ident}"`)
      }
      const maybeFrom = this.peek()
      if (maybeFrom?.kind === 'ident' && maybeFrom.value === 'from') {
        this.consume()
        const tupleset = this.consume()
        if (tupleset.kind !== 'ident' || !FGA_IDENT_RE.test(tupleset.value)) {
          throw this.fail(`Invalid tupleset relation "${tupleset.value}" after "from"`)
        }
        return Object.freeze({
          kind: 'ttu',
          computedRelation: ident,
          tuplesetRelation: tupleset.value,
        })
      }
      return Object.freeze({ kind: 'computed', relation: ident })
    }

    throw this.fail(`Unexpected token "${cur.value}"`)
  }

  private parseDirectRestrictions(): FgaDirectNode {
    this.consume() // '['
    const restrictions: FgaTypeRestriction[] = []

    const first = this.peek()
    if (first?.kind === 'punct' && first.value === ']') {
      throw this.fail('Direct type restriction list "[]" cannot be empty')
    }

    while (true) {
      restrictions.push(this.parseRestriction())
      const next = this.peek()
      if (next?.kind === 'punct' && next.value === ',') {
        this.consume()
        continue
      }
      if (next?.kind === 'punct' && next.value === ']') {
        this.consume()
        break
      }
      throw this.fail(`Expected "," or "]" in type restrictions, got "${next?.value ?? 'EOF'}"`)
    }

    return Object.freeze({
      kind: 'direct',
      restrictions: Object.freeze(restrictions),
    })
  }

  private parseRestriction(): FgaTypeRestriction {
    const typeTok = this.consume()
    if (typeTok.kind !== 'ident' || !FGA_IDENT_RE.test(typeTok.value)) {
      throw this.fail(`Invalid type name "${typeTok.value}" in direct restriction`)
    }
    const targetType = typeTok.value
    let targetRelation: string | undefined
    let isWildcard = false
    let conditionName: string | undefined

    const next = this.peek()
    if (next?.kind === 'punct' && next.value === ':') {
      this.consume()
      const star = this.consume()
      if (star.kind !== 'punct' || star.value !== '*') {
        throw this.fail(`Expected "*" after "${targetType}:"`)
      }
      isWildcard = true
    } else if (next?.kind === 'punct' && next.value === '#') {
      this.consume()
      const relTok = this.consume()
      if (relTok.kind !== 'ident' || !FGA_IDENT_RE.test(relTok.value)) {
        throw this.fail(`Invalid userset relation "${relTok.value}" after "${targetType}#"`)
      }
      targetRelation = relTok.value
    }

    const maybeWith = this.peek()
    if (maybeWith?.kind === 'ident' && maybeWith.value === 'with') {
      this.consume()
      const condTok = this.consume()
      if (condTok.kind !== 'ident' || !FGA_IDENT_RE.test(condTok.value)) {
        throw this.fail(`Invalid condition name "${condTok.value}" after "with"`)
      }
      conditionName = condTok.value
    }

    return Object.freeze({
      targetType,
      ...(targetRelation !== undefined ? { targetRelation } : {}),
      isWildcard,
      ...(conditionName !== undefined ? { conditionName } : {}),
    })
  }
}

function parseConditionHeader(
  line: string,
  lineNumber: number,
): { name: string; parameters: Map<string, FgaConditionParamType>; inlineBody?: string } {
  const afterKeyword = line.slice('condition'.length).trim()
  const openParen = afterKeyword.indexOf('(')
  const closeParen = afterKeyword.indexOf(')')
  if (openParen <= 0 || closeParen === -1 || closeParen < openParen) {
    throw new FgaModelValidationError(`Invalid condition header on line ${lineNumber}`, [
      {
        code: 'syntax_error',
        message: 'Condition declaration must follow `condition <name>(<param>: <type>, ...) {`',
        line: lineNumber,
      },
    ])
  }

  const name = afterKeyword.slice(0, openParen).trim()
  if (!FGA_IDENT_RE.test(name)) {
    throw new FgaModelValidationError(`Invalid condition name "${name}" on line ${lineNumber}`, [
      {
        code: 'invalid_identifier',
        message: `Condition name "${name}" is not a valid OpenFGA identifier`,
        line: lineNumber,
      },
    ])
  }

  const paramsRaw = afterKeyword.slice(openParen + 1, closeParen).trim()
  const parameters = new Map<string, FgaConditionParamType>()
  if (paramsRaw.length === 0) {
    throw new FgaModelValidationError(`Condition "${name}" must declare at least one parameter`, [
      {
        code: 'condition_invalid',
        message: `Condition "${name}" declares zero parameters`,
        line: lineNumber,
      },
    ])
  }

  for (const rawParam of paramsRaw.split(',')) {
    const colonIndex = rawParam.indexOf(':')
    if (colonIndex === -1 || rawParam.indexOf(':', colonIndex + 1) !== -1) {
      throw new FgaModelValidationError(
        `Invalid parameter "${rawParam.trim()}" in condition "${name}"`,
        [
          {
            code: 'condition_invalid',
            message: `Parameter "${rawParam.trim()}" must have form "<name>: <type>"`,
            line: lineNumber,
          },
        ],
      )
    }
    const paramName = rawParam.slice(0, colonIndex).trim()
    const paramType = rawParam.slice(colonIndex + 1).trim()
    if (!FGA_IDENT_RE.test(paramName)) {
      throw new FgaModelValidationError(
        `Invalid parameter name "${paramName}" in condition "${name}"`,
        [
          {
            code: 'invalid_identifier',
            message: `Condition parameter "${paramName}" is not a valid identifier`,
            line: lineNumber,
          },
        ],
      )
    }
    if (!isValidFgaConditionParamType(paramType)) {
      throw new FgaModelValidationError(
        `Unknown or unparameterized condition parameter type "${paramType}" in condition "${name}" (container types must be parameterized as map<T> or list<T>)`,
        [
          {
            code: 'unknown_condition_param_type',
            message: `Unsupported OpenFGA condition parameter type "${paramType}" (container types must be parameterized as map<T> or list<T>)`,
            line: lineNumber,
          },
        ],
      )
    }
    if (parameters.has(paramName)) {
      throw new FgaModelValidationError(
        `Duplicate parameter "${paramName}" in condition "${name}"`,
        [
          {
            code: 'duplicate_condition_param',
            message: `Duplicate condition parameter "${paramName}"`,
            line: lineNumber,
          },
        ],
      )
    }
    parameters.set(paramName, paramType)
  }

  const tail = afterKeyword.slice(closeParen + 1).trim()
  if (!tail.startsWith('{')) {
    throw new FgaModelValidationError(`Condition "${name}" missing opening "{"`, [
      {
        code: 'syntax_error',
        message: `Condition "${name}" must open its body with "{"`,
        line: lineNumber,
      },
    ])
  }

  const afterBrace = tail.slice(1).trim()
  if (afterBrace.endsWith('}')) {
    return {
      name,
      parameters,
      inlineBody: afterBrace.slice(0, -1).trim(),
    }
  }
  if (afterBrace.length > 0) {
    throw new FgaModelValidationError(`Unexpected content after "{" in condition "${name}"`, [
      {
        code: 'syntax_error',
        message: `Unexpected trailing text after "{" on line ${lineNumber}`,
        line: lineNumber,
      },
    ])
  }
  return { name, parameters }
}

function parseConditionBody(
  name: string,
  body: string,
  parameters: ReadonlyMap<string, FgaConditionParamType>,
  lineNumber: number,
): FgaConditionExpression {
  const parts = body.trim().split(/[ \t]+/)
  if (parts.length !== 3) {
    throw new FgaModelValidationError(
      `Condition "${name}" body "${body}" must be a single binary comparison "<lhs> <op> <rhs>"`,
      [
        {
          code: 'condition_expression_invalid',
          message: `Unsupported condition expression "${body}" in condition "${name}"`,
          line: lineNumber,
        },
      ],
    )
  }

  const [leftParam, operator, rightParam] = parts
  if (
    leftParam === undefined ||
    operator === undefined ||
    rightParam === undefined ||
    !FGA_COMPARISON_OPERATORS.has(operator)
  ) {
    throw new FgaModelValidationError(`Unsupported comparison operator in condition "${name}"`, [
      {
        code: 'condition_expression_invalid',
        message: `Unsupported operator "${operator ?? ''}" in condition "${name}"`,
        line: lineNumber,
      },
    ])
  }

  if (!parameters.has(leftParam)) {
    throw new FgaModelValidationError(
      `Condition "${name}" references undeclared parameter "${leftParam}"`,
      [
        {
          code: 'undeclared_condition_param',
          message: `Undeclared parameter "${leftParam}" in condition "${name}"`,
          line: lineNumber,
        },
      ],
    )
  }

  if (!parameters.has(rightParam)) {
    throw new FgaModelValidationError(
      `Condition "${name}" references undeclared parameter "${rightParam}"`,
      [
        {
          code: 'undeclared_condition_param',
          message: `Undeclared parameter "${rightParam}" in condition "${name}"`,
          line: lineNumber,
        },
      ],
    )
  }

  const leftType = parameters.get(leftParam)
  const rightType = parameters.get(rightParam)
  if (leftType !== rightType) {
    throw new FgaModelValidationError(
      `Condition "${name}" compares incompatible parameter types "${leftType}" and "${rightType}"`,
      [
        {
          code: 'condition_type_mismatch',
          message: `Condition "${name}" compares "${leftParam}" (${leftType}) with "${rightParam}" (${rightType})`,
          line: lineNumber,
        },
      ],
    )
  }

  return Object.freeze({
    kind: 'comparison',
    leftParam,
    operator: operator as FgaComparisonOperator,
    rightParam,
  })
}

/**
 * Parses an OpenFGA `schema 1.1` DSL string into an immutable AST and executes
 * full structural validation (`validateFgaModel`).
 */
export function parseFgaModelDsl(dsl: string): ParsedFgaModel {
  if (typeof dsl !== 'string' || dsl.trim().length === 0) {
    throw new FgaModelValidationError('OpenFGA model DSL cannot be empty', [
      { code: 'empty_model', message: 'OpenFGA model DSL is empty' },
    ])
  }

  const rawLines = dsl.replace(/\r\n/g, '\n').split('\n')
  const lines: SourceLine[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i] ?? ''
    if (rawLine.includes('\t')) {
      throw new FgaModelValidationError(`Tab indentation is not allowed on line ${i + 1}`, [
        { code: 'syntax_error', message: 'Use spaces instead of tabs in .fga DSL', line: i + 1 },
      ])
    }
    const trimmed = rawLine.trim()
    // Per OpenFGA 1.1 grammar (`OpenFGAParser.g4`), `#` starts a comment ONLY
    // as a whole-line comment (leading whitespace followed by `#`). Mid-line
    // `#` is the userset delimiter (e.g. `[group#member]`) and MUST NOT be
    // stripped.
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    lines.push({
      lineNumber: i + 1,
      raw: rawLine,
      trimmed,
      indent: countLeadingSpaces(rawLine),
    })
  }

  let cursor = 0
  const modelLine = lines[cursor]
  if (modelLine === undefined || modelLine.trimmed !== 'model' || modelLine.indent !== 0) {
    throw new FgaModelValidationError('OpenFGA DSL must begin with top-level "model" header', [
      {
        code: 'missing_model_header',
        message: 'Expected "model" header at start of .fga document',
        line: modelLine?.lineNumber ?? 1,
      },
    ])
  }
  cursor += 1

  const schemaLine = lines[cursor]
  if (
    schemaLine === undefined ||
    schemaLine.indent === 0 ||
    !schemaLine.trimmed.startsWith('schema ')
  ) {
    throw new FgaModelValidationError(
      'OpenFGA DSL must declare "schema 1.1" immediately after "model"',
      [
        {
          code: 'missing_schema_version',
          message: 'Expected indented "schema 1.1" immediately after "model"',
          line: schemaLine?.lineNumber ?? modelLine.lineNumber,
        },
      ],
    )
  }
  const schemaVersion = schemaLine.trimmed.slice('schema '.length).trim()
  cursor += 1

  const types = new Map<string, FgaTypeDefinition>()
  const conditions = new Map<string, FgaConditionDefinition>()

  while (cursor < lines.length) {
    const line = lines[cursor]
    if (line === undefined) break

    if (line.indent !== 0) {
      throw new FgaModelValidationError(
        `Unexpected indented line "${line.trimmed}" on line ${line.lineNumber}`,
        [
          {
            code: 'syntax_error',
            message: `Unexpected indentation outside type or condition block`,
            line: line.lineNumber,
          },
        ],
      )
    }

    if (line.trimmed.startsWith('type ')) {
      const typeName = line.trimmed.slice('type '.length).trim()
      if (!FGA_IDENT_RE.test(typeName)) {
        throw new FgaModelValidationError(
          `Invalid type identifier "${typeName}" on line ${line.lineNumber}`,
          [
            {
              code: 'invalid_identifier',
              message: `Type name "${typeName}" is not a valid OpenFGA identifier`,
              line: line.lineNumber,
            },
          ],
        )
      }
      if (types.has(typeName)) {
        throw new FgaModelValidationError(
          `Duplicate type declaration "${typeName}" on line ${line.lineNumber}`,
          [
            {
              code: 'duplicate_type',
              message: `Type "${typeName}" is declared more than once`,
              line: line.lineNumber,
            },
          ],
        )
      }

      const typeLineNumber = line.lineNumber
      const relations = new Map<string, FgaRelationDefinition>()
      cursor += 1

      const maybeRelationsHeader = lines[cursor]
      if (maybeRelationsHeader !== undefined && maybeRelationsHeader.indent > 0) {
        if (maybeRelationsHeader.trimmed !== 'relations') {
          throw new FgaModelValidationError(
            `Expected "relations" under type "${typeName}" on line ${maybeRelationsHeader.lineNumber}`,
            [
              {
                code: 'syntax_error',
                message: `Unexpected "${maybeRelationsHeader.trimmed}" under type "${typeName}"`,
                line: maybeRelationsHeader.lineNumber,
              },
            ],
          )
        }
        const relationsIndent = maybeRelationsHeader.indent
        cursor += 1

        let relationCount = 0
        while (cursor < lines.length) {
          const relLine = lines[cursor]
          if (relLine === undefined || relLine.indent === 0) break
          if (relLine.indent <= relationsIndent) {
            throw new FgaModelValidationError(
              `Relation definition must be indented deeper than "relations" on line ${relLine.lineNumber}`,
              [
                {
                  code: 'syntax_error',
                  message: `Invalid indentation for "${relLine.trimmed}" under type "${typeName}"`,
                  line: relLine.lineNumber,
                },
              ],
            )
          }
          if (!relLine.trimmed.startsWith('define ')) {
            throw new FgaModelValidationError(
              `Expected "define <relation>: <expr>" on line ${relLine.lineNumber}`,
              [
                {
                  code: 'syntax_error',
                  message: `Unexpected directive "${relLine.trimmed}" inside relations block`,
                  line: relLine.lineNumber,
                },
              ],
            )
          }
          const rest = relLine.trimmed.slice('define '.length)
          const colonIndex = rest.indexOf(':')
          if (colonIndex <= 0) {
            throw new FgaModelValidationError(
              `Missing ":" in relation definition on line ${relLine.lineNumber}`,
              [
                {
                  code: 'syntax_error',
                  message: 'Relation definition must follow `define <name>: <expr>`',
                  line: relLine.lineNumber,
                },
              ],
            )
          }
          const relName = rest.slice(0, colonIndex).trim()
          const exprText = rest.slice(colonIndex + 1).trim()
          if (!FGA_IDENT_RE.test(relName)) {
            throw new FgaModelValidationError(
              `Invalid relation identifier "${relName}" on line ${relLine.lineNumber}`,
              [
                {
                  code: 'invalid_identifier',
                  message: `Relation name "${relName}" is not a valid OpenFGA identifier`,
                  line: relLine.lineNumber,
                },
              ],
            )
          }
          if (relations.has(relName)) {
            throw new FgaModelValidationError(
              `Duplicate relation "${typeName}#${relName}" on line ${relLine.lineNumber}`,
              [
                {
                  code: 'duplicate_relation',
                  message: `Relation "${relName}" is declared more than once on type "${typeName}"`,
                  line: relLine.lineNumber,
                },
              ],
            )
          }

          const tokens = tokenizeExpression(exprText, relLine.lineNumber)
          const rewrite = new RewriteParser(tokens, relLine.lineNumber).parse()
          relations.set(
            relName,
            Object.freeze({
              name: relName,
              rewrite,
              line: relLine.lineNumber,
            }),
          )
          relationCount += 1
          cursor += 1
        }

        if (relationCount === 0) {
          throw new FgaModelValidationError(
            `Type "${typeName}" declares an empty "relations" block`,
            [
              {
                code: 'empty_relations_block',
                message: `Type "${typeName}" has a "relations" header with no definitions`,
                line: maybeRelationsHeader.lineNumber,
              },
            ],
          )
        }
      }

      types.set(
        typeName,
        Object.freeze({
          name: typeName,
          relations,
          line: typeLineNumber,
        }),
      )
      continue
    }

    if (line.trimmed.startsWith('condition ')) {
      const header = parseConditionHeader(line.trimmed, line.lineNumber)
      if (conditions.has(header.name)) {
        throw new FgaModelValidationError(
          `Duplicate condition "${header.name}" on line ${line.lineNumber}`,
          [
            {
              code: 'duplicate_condition',
              message: `Condition "${header.name}" is declared more than once`,
              line: line.lineNumber,
            },
          ],
        )
      }

      let bodyText: string
      cursor += 1

      if (header.inlineBody !== undefined) {
        bodyText = header.inlineBody
      } else {
        const bodyParts: string[] = []
        let closed = false
        while (cursor < lines.length) {
          const bodyLine = lines[cursor]
          if (bodyLine === undefined) break
          cursor += 1
          if (bodyLine.trimmed === '}') {
            closed = true
            break
          }
          if (bodyLine.trimmed.endsWith('}')) {
            bodyParts.push(bodyLine.trimmed.slice(0, -1).trim())
            closed = true
            break
          }
          bodyParts.push(bodyLine.trimmed)
        }
        if (!closed) {
          throw new FgaModelValidationError(
            `Unterminated condition block "${header.name}" opened on line ${line.lineNumber}`,
            [
              {
                code: 'unterminated_condition',
                message: `Missing closing "}" for condition "${header.name}"`,
                line: line.lineNumber,
              },
            ],
          )
        }
        bodyText = bodyParts.join(' ').trim()
      }

      const expression = parseConditionBody(
        header.name,
        bodyText,
        header.parameters,
        line.lineNumber,
      )
      conditions.set(
        header.name,
        Object.freeze({
          name: header.name,
          parameters: header.parameters,
          body: bodyText,
          expression,
          line: line.lineNumber,
        }),
      )
      continue
    }

    throw new FgaModelValidationError(
      `Unexpected top-level statement "${line.trimmed}" on line ${line.lineNumber}`,
      [
        {
          code: 'syntax_error',
          message: `Expected "type <name>" or "condition <name>(...)", got "${line.trimmed}"`,
          line: line.lineNumber,
        },
      ],
    )
  }

  const parsed: ParsedFgaModel = Object.freeze({
    schemaVersion,
    types,
    conditions,
  })
  validateFgaModel(parsed)
  return parsed
}

function walkRewrite(expr: FgaRewriteExpr, visit: (node: FgaRewriteExpr) => void): void {
  visit(expr)
  switch (expr.kind) {
    case 'union':
    case 'intersection':
      for (const child of expr.children) {
        walkRewrite(child, visit)
      }
      break
    case 'exclusion':
      walkRewrite(expr.base, visit)
      walkRewrite(expr.subtract, visit)
      break
    case 'direct':
    case 'computed':
    case 'ttu':
      break
  }
}

function hasDirectEntryPoint(
  model: ParsedFgaModel,
  typeName: string,
  relationName: string,
  visited = new Set<string>(),
): boolean {
  const key = `${typeName}#${relationName}`
  if (visited.has(key)) return false
  visited.add(key)

  const typeDef = model.types.get(typeName)
  const relDef = typeDef?.relations.get(relationName)
  if (relDef === undefined) return false

  let grounded = false
  walkRewrite(relDef.rewrite, (node) => {
    if (grounded) return
    if (node.kind === 'direct') {
      grounded = true
      return
    }
    if (node.kind === 'computed') {
      if (hasDirectEntryPoint(model, typeName, node.relation, visited)) {
        grounded = true
      }
      return
    }
    if (node.kind === 'ttu') {
      const tupleset = typeDef?.relations.get(node.tuplesetRelation)
      if (tupleset?.rewrite.kind === 'direct') {
        for (const r of tupleset.rewrite.restrictions) {
          if (hasDirectEntryPoint(model, r.targetType, node.computedRelation, visited)) {
            grounded = true
            return
          }
        }
      }
    }
  })

  return grounded
}

/**
 * Validates structural OpenFGA `schema 1.1` correctness across all types,
 * relations, direct restrictions, tuple-to-userset references, ungrounded
 * mutual cycles, and conditions.
 */
export function validateFgaModel(model: ParsedFgaModel): void {
  const issues: FgaValidationIssue[] = []

  if (model.schemaVersion !== SUPPORTED_FGA_SCHEMA_VERSION) {
    issues.push({
      code: 'unsupported_schema_version',
      message: `Expected OpenFGA schema ${SUPPORTED_FGA_SCHEMA_VERSION}, got "${model.schemaVersion}"`,
    })
  }

  if (model.types.size === 0) {
    issues.push({
      code: 'no_types_declared',
      message: 'OpenFGA model must declare at least one type',
    })
  }

  for (const typeDef of model.types.values()) {
    for (const relDef of typeDef.relations.values()) {
      walkRewrite(relDef.rewrite, (node) => {
        if (node.kind === 'direct') {
          const seen = new Set<string>()
          for (const restriction of node.restrictions) {
            const key = `${restriction.targetType}:${restriction.isWildcard ? '*' : ''}:${restriction.targetRelation ?? ''}:${restriction.conditionName ?? ''}`
            if (seen.has(key)) {
              issues.push({
                code: 'duplicate_restriction',
                message: `Duplicate direct restriction "${key}" on ${typeDef.name}#${relDef.name}`,
                line: relDef.line,
              })
            }
            seen.add(key)

            const targetType = model.types.get(restriction.targetType)
            if (targetType === undefined) {
              issues.push({
                code: 'unknown_restriction_type',
                message: `Relation ${typeDef.name}#${relDef.name} references undeclared type "${restriction.targetType}"`,
                line: relDef.line,
              })
            } else if (
              restriction.targetRelation !== undefined &&
              !targetType.relations.has(restriction.targetRelation)
            ) {
              issues.push({
                code: 'unknown_restriction_relation',
                message: `Relation ${typeDef.name}#${relDef.name} references undeclared userset "${restriction.targetType}#${restriction.targetRelation}"`,
                line: relDef.line,
              })
            }

            if (
              restriction.conditionName !== undefined &&
              !model.conditions.has(restriction.conditionName)
            ) {
              issues.push({
                code: 'unknown_condition',
                message: `Relation ${typeDef.name}#${relDef.name} references undeclared condition "${restriction.conditionName}"`,
                line: relDef.line,
              })
            }
          }
          return
        }

        if (node.kind === 'computed') {
          if (node.relation === relDef.name) {
            issues.push({
              code: 'self_referential_relation',
              message: `Relation ${typeDef.name}#${relDef.name} cannot directly reference itself`,
              line: relDef.line,
            })
          } else if (!typeDef.relations.has(node.relation)) {
            issues.push({
              code: 'unknown_computed_relation',
              message: `Relation ${typeDef.name}#${relDef.name} references undeclared relation "${node.relation}" on type "${typeDef.name}"`,
              line: relDef.line,
            })
          }
          return
        }

        if (node.kind === 'ttu') {
          const tuplesetDef = typeDef.relations.get(node.tuplesetRelation)
          if (tuplesetDef === undefined) {
            issues.push({
              code: 'unknown_tupleset_relation',
              message: `Relation ${typeDef.name}#${relDef.name} references undeclared tupleset "${node.tuplesetRelation}"`,
              line: relDef.line,
            })
            return
          }
          if (tuplesetDef.rewrite.kind !== 'direct') {
            issues.push({
              code: 'non_direct_tupleset',
              message: `Tupleset "${typeDef.name}#${node.tuplesetRelation}" used in TTU must be directly assignable only`,
              line: relDef.line,
            })
            return
          }
          for (const restriction of tuplesetDef.rewrite.restrictions) {
            if (restriction.isWildcard || restriction.targetRelation !== undefined) {
              issues.push({
                code: 'invalid_tupleset_restriction',
                message: `Tupleset "${typeDef.name}#${node.tuplesetRelation}" cannot use wildcards or userset restrictions`,
                line: relDef.line,
              })
              continue
            }
            const targetType = model.types.get(restriction.targetType)
            if (targetType !== undefined && !targetType.relations.has(node.computedRelation)) {
              issues.push({
                code: 'unknown_ttu_computed_relation',
                message: `TTU "${node.computedRelation} from ${node.tuplesetRelation}" on "${typeDef.name}#${relDef.name}" targets type "${targetType.name}", which does not declare "${node.computedRelation}"`,
                line: relDef.line,
              })
            }
          }
        }
      })
    }
  }

  // Detect indirect / mutual cycles with no direct entry point (e.g. `a -> b -> a`).
  if (issues.length === 0) {
    for (const typeDef of model.types.values()) {
      for (const relDef of typeDef.relations.values()) {
        if (!hasDirectEntryPoint(model, typeDef.name, relDef.name)) {
          issues.push({
            code: 'ungrounded_relation_cycle',
            message: `Relation ${typeDef.name}#${relDef.name} has no reachable direct assignment entry point (cyclic relation definition)`,
            line: relDef.line,
          })
        }
      }
    }
  }

  if (issues.length > 0) {
    throw new FgaModelValidationError(
      `OpenFGA model failed structural validation with ${issues.length} issue(s): ${issues[0]?.message ?? ''}`,
      issues,
    )
  }
}

function collectReachableRelations(
  model: ParsedFgaModel,
  typeName: string,
  relationName: string,
  visited = new Set<string>(),
): ReadonlySet<string> {
  const key = `${typeName}#${relationName}`
  if (visited.has(key)) return visited
  visited.add(key)

  const typeDef = model.types.get(typeName)
  const relDef = typeDef?.relations.get(relationName)
  if (relDef === undefined) return visited

  walkRewrite(relDef.rewrite, (node) => {
    if (node.kind === 'computed') {
      collectReachableRelations(model, typeName, node.relation, visited)
    } else if (node.kind === 'ttu') {
      const tupleset = typeDef?.relations.get(node.tuplesetRelation)
      if (tupleset?.rewrite.kind === 'direct') {
        for (const r of tupleset.rewrite.restrictions) {
          collectReachableRelations(model, r.targetType, node.computedRelation, visited)
        }
      }
    }
  })

  return visited
}

function collectReachableDirectTargets(
  model: ParsedFgaModel,
  typeName: string,
  relationName: string,
  visited = new Set<string>(),
  targets = new Set<string>(),
): ReadonlySet<string> {
  const key = `${typeName}#${relationName}`
  if (visited.has(key)) return targets
  visited.add(key)

  const typeDef = model.types.get(typeName)
  const relDef = typeDef?.relations.get(relationName)
  if (relDef === undefined) return targets

  walkRewrite(relDef.rewrite, (node) => {
    if (node.kind === 'direct') {
      for (const r of node.restrictions) {
        targets.add(r.targetType)
        if (r.targetRelation !== undefined) {
          collectReachableDirectTargets(model, r.targetType, r.targetRelation, visited, targets)
        }
      }
    } else if (node.kind === 'computed') {
      collectReachableDirectTargets(model, typeName, node.relation, visited, targets)
    } else if (node.kind === 'ttu') {
      const tupleset = typeDef?.relations.get(node.tuplesetRelation)
      if (tupleset?.rewrite.kind === 'direct') {
        for (const r of tupleset.rewrite.restrictions) {
          collectReachableDirectTargets(
            model,
            r.targetType,
            node.computedRelation,
            visited,
            targets,
          )
        }
      }
    }
  })

  return targets
}

/**
 * Enforces repository-specific household authorization invariants (ADR-0004,
 * ADR-0008, Issue #33) over a structurally valid `ParsedFgaModel`.
 */
export function validateHouseholdModelInvariants(model: ParsedFgaModel): void {
  validateFgaModel(model)
  const issues: FgaValidationIssue[] = []

  for (const typeName of model.types.keys()) {
    if (FORBIDDEN_COARSE_ROUTE_TYPES.has(typeName)) {
      issues.push({
        code: 'forbidden_coarse_route_type',
        message: `Household authorization model must not adopt coarse shared-edge route type "${typeName}" (ADR-0008 §5)`,
      })
    }
  }

  for (const principalType of REQUIRED_PRINCIPAL_TYPES) {
    if (!model.types.has(principalType)) {
      issues.push({
        code: 'missing_principal_type',
        message: `Household authorization model must declare distinct principal type "${principalType}" (ADR-0004)`,
      })
    }
  }

  for (const resourceType of REQUIRED_RESOURCE_TYPES) {
    if (!model.types.has(resourceType)) {
      issues.push({
        code: 'missing_resource_type',
        message: `Household authorization model must declare household resource type "${resourceType}" (ADR-0008 §5)`,
      })
    }
  }

  for (const typeDef of model.types.values()) {
    for (const relDef of typeDef.relations.values()) {
      walkRewrite(relDef.rewrite, (node) => {
        if (node.kind === 'direct') {
          for (const restriction of node.restrictions) {
            if (restriction.isWildcard) {
              issues.push({
                code: 'wildcard_grant_forbidden',
                message: `Wildcard public grant "${restriction.targetType}:*" is forbidden in household model (${typeDef.name}#${relDef.name})`,
                line: relDef.line,
              })
            }
          }
        }
      })
    }
  }

  // Verify explicit agent delegation relation strictly targets `user` and
  // `agent#can_act_for` resolves to `delegated_to`.
  const agentType = model.types.get('agent')
  const delegatedTo = agentType?.relations.get('delegated_to')
  const canActFor = agentType?.relations.get('can_act_for')
  if (delegatedTo === undefined || delegatedTo.rewrite.kind !== 'direct') {
    issues.push({
      code: 'missing_agent_delegation',
      message: 'Type "agent" must declare direct relation "delegated_to" targeting "user"',
    })
  } else {
    for (const restriction of delegatedTo.rewrite.restrictions) {
      if (restriction.targetType !== 'user') {
        issues.push({
          code: 'invalid_agent_delegation_target',
          message: `agent#delegated_to may only target "user", found "${restriction.targetType}"`,
          line: delegatedTo.line,
        })
      }
    }
  }
  if (canActFor === undefined) {
    issues.push({
      code: 'missing_agent_can_act_for',
      message: 'Type "agent" must declare relation "can_act_for"',
    })
  } else if (
    canActFor.rewrite.kind !== 'computed' ||
    canActFor.rewrite.relation !== 'delegated_to'
  ) {
    issues.push({
      code: 'invalid_agent_can_act_for',
      message: 'agent#can_act_for must resolve directly to "delegated_to"',
      line: canActFor.line,
    })
  }

  // Verify capability_class declares scoped invocation relations plus `can_invoke_capability`.
  const capabilityClassType = model.types.get('capability_class')
  for (const capRel of [
    'can_invoke_read',
    'can_invoke_actuate_safe',
    'can_invoke_actuate_dangerous',
    'can_invoke_capability',
  ]) {
    if (capabilityClassType?.relations.has(capRel) !== true) {
      issues.push({
        code: 'missing_capability_invocation_relation',
        message: `Type "capability_class" must declare relation "${capRel}"`,
      })
    }
  }

  // Verify `not_expired` condition signature.
  const notExpired = model.conditions.get('not_expired')
  if (
    notExpired === undefined ||
    notExpired.parameters.get('requested_at') !== 'timestamp' ||
    notExpired.parameters.get('expires_at') !== 'timestamp' ||
    notExpired.expression.leftParam !== 'requested_at' ||
    notExpired.expression.operator !== '<' ||
    notExpired.expression.rightParam !== 'expires_at'
  ) {
    issues.push({
      code: 'invalid_not_expired_condition',
      message:
        'Model must declare `condition not_expired(requested_at: timestamp, expires_at: timestamp) { requested_at < expires_at }`',
    })
  }

  // Verify hierarchy resource types declare all required read/actuation relations,
  // forbid direct `[agent]` assignments on sensitive/high-risk/actuation relations,
  // and forbid `autonomous_reader` or `guest` from reaching protected relations.
  for (const resourceTypeName of REQUIRED_HIERARCHY_RESOURCE_TYPES) {
    const typeDef = model.types.get(resourceTypeName)
    if (typeDef === undefined) continue

    for (const relName of REQUIRED_ACCESS_RELATIONS) {
      if (!typeDef.relations.has(relName)) {
        issues.push({
          code: 'missing_access_relation',
          message: `Resource type "${resourceTypeName}" must declare relation "${relName}"`,
        })
      }
    }

    for (const agentForbiddenRel of AGENT_FORBIDDEN_DIRECT_RELATIONS) {
      const relDef = typeDef.relations.get(agentForbiddenRel)
      if (relDef === undefined) continue
      walkRewrite(relDef.rewrite, (node) => {
        if (node.kind === 'direct') {
          for (const restriction of node.restrictions) {
            if (restriction.targetType === 'agent') {
              issues.push({
                code: 'direct_agent_sensitive_grant_forbidden',
                message: `Relation "${resourceTypeName}#${agentForbiddenRel}" must not directly grant access to "agent" principals (ADR-0004/0008)`,
                line: relDef.line,
              })
            }
          }
        }
      })
    }

    for (const protectedRel of PROTECTED_SENSITIVE_RELATIONS) {
      const reachable = collectReachableRelations(model, resourceTypeName, protectedRel)
      for (const entry of reachable) {
        if (entry.endsWith('#autonomous_reader')) {
          issues.push({
            code: 'autonomous_agent_privilege_leak',
            message: `Protected relation "${resourceTypeName}#${protectedRel}" must never inherit "${entry}" (ADR-0004/0008)`,
          })
        }
        if (entry.endsWith('#guest')) {
          issues.push({
            code: 'guest_privilege_leak',
            message: `Protected relation "${resourceTypeName}#${protectedRel}" must never inherit unprivileged "${entry}"`,
          })
        }
      }

      const reachableDirectTargets = collectReachableDirectTargets(
        model,
        resourceTypeName,
        protectedRel,
      )
      if (reachableDirectTargets.has('agent')) {
        issues.push({
          code: 'direct_agent_sensitive_grant_forbidden',
          message: `Protected relation "${resourceTypeName}#${protectedRel}" must never reach a direct "agent" principal grant (ADR-0004/0008)`,
        })
      }
    }
  }

  if (issues.length > 0) {
    throw new FgaModelValidationError(
      `Household authorization model failed invariant verification with ${issues.length} issue(s): ${issues[0]?.message ?? ''}`,
      issues,
    )
  }
}
