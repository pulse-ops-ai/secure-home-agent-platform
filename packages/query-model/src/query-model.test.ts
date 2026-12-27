/**
 * Unit and hostile tests for `@secure-home/query-model`
 * (`household-domain-contracts`, Issue #28: EX-HH-005, ADV-007).
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ProjectionConfigError,
  QueryValidationException,
  createQueryInputSchema,
  defineProjectionConfig,
  describeProjectionMetadata,
  parseQueryAst,
  validateQueryAst,
} from './index.js'

const GarageDoorListProjection = defineProjectionConfig({
  resource: 'garage-door',
  fields: {
    id: {
      selectable: true,
      always: true,
      sortable: true,
      uniqueTieBreaker: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
    },
    area_id: {
      selectable: true,
      sortable: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
    },
    position: {
      selectable: true,
      filter: { operators: ['eq', 'in'], valueType: 'string' },
      sensitivity: 'household-sensitive',
    },
    observed_at: {
      selectable: true,
      sortable: true,
      filter: { operators: ['lt', 'lte', 'gt', 'gte', 'between'], valueType: 'iso_datetime' },
    },
    internal_score: {
      selectable: false,
      sortable: false,
    },
  },
  includes: {
    area: { maxDepth: 1, cost: 2 },
    recent_reads: { maxDepth: 1, cost: 5, maxItems: 10 },
  },
  defaultFields: ['id', 'area_id', 'position', 'observed_at'],
  defaultSort: [
    { field: 'observed_at', direction: 'desc' },
    { field: 'id', direction: 'asc' },
  ],
  maxPageSize: 50,
  defaultPageSize: 20,
  maxIncludeCost: 6,
})

describe('defineProjectionConfig invariants (EX-HH-005)', () => {
  it('freezes valid projection configs and exposes storage-neutral metadata', () => {
    expect(GarageDoorListProjection.resource).toBe('garage-door')
    expect(GarageDoorListProjection.tieBreaker).toEqual({ field: 'id', direction: 'asc' })

    const meta = describeProjectionMetadata(GarageDoorListProjection)
    expect(meta.selectableFields).toEqual(['id', 'area_id', 'position', 'observed_at'])
    expect(meta.selectableFields).not.toContain('internal_score')
    expect(meta.sortableFields).toEqual(['id', 'area_id', 'observed_at'])
    expect(meta.filterableFields['observed_at']).toEqual(['lt', 'lte', 'gt', 'gte', 'between'])
  })

  it('rejects a projection config whose defaultSort lacks a unique tie-breaker', () => {
    expect(() =>
      defineProjectionConfig({
        resource: 'unstable-list',
        fields: {
          id: { selectable: true, always: true, sortable: true, uniqueTieBreaker: true },
          observed_at: { selectable: true, sortable: true },
        },
        defaultFields: ['id', 'observed_at'],
        defaultSort: [{ field: 'observed_at', direction: 'desc' }],
        maxPageSize: 50,
        maxIncludeCost: 0,
      }),
    ).toThrow(ProjectionConfigError)
  })

  it('projects a valid draft-2020-12 JSON Schema from ProjectionConfig', () => {
    const querySchema = createQueryInputSchema(GarageDoorListProjection)
    const jsonSchema = z.toJSONSchema(querySchema, {
      target: 'draft-2020-12',
      unrepresentable: 'throw',
      io: 'output',
      reused: 'ref',
    })
    expect(jsonSchema).toBeDefined()
  })
})

describe('validateQueryAst valid queries and defaults (EX-HH-005)', () => {
  it('applies defaults, always-fields, defaultSort, and countMode="none"', () => {
    const ast = parseQueryAst(GarageDoorListProjection, {})
    expect(ast.fields).toEqual(['id', 'area_id', 'position', 'observed_at'])
    expect(ast.defaultSortApplied).toBe(true)
    expect(ast.sort).toEqual([
      { field: 'observed_at', direction: 'desc' },
      { field: 'id', direction: 'asc' },
    ])
    expect(ast.pageSize).toBe(20)
    expect(ast.countMode).toBe('none')
    expect(ast.includes).toEqual([])
  })

  it('appends the unique tie-breaker when custom sort omits it and preserves always fields', () => {
    const ast = parseQueryAst(GarageDoorListProjection, {
      fields: ['position'],
      filters: [
        { field: 'area_id', operator: 'eq', value: 'area:garage' },
        {
          field: 'observed_at',
          operator: 'between',
          value: ['2026-08-06T00:00:00Z', '2026-08-06T23:59:59Z'],
        },
      ],
      sort: [{ field: 'area_id', direction: 'asc' }],
      includes: [{ name: 'area', depth: 1 }],
      pageSize: 10,
      cursor: 'Y3Vyc29yX3YxXzAwMDE',
      countMode: 'estimated',
    })
    expect(ast.fields).toEqual(['position', 'id'])
    expect(ast.defaultSortApplied).toBe(false)
    expect(ast.sort).toEqual([
      { field: 'area_id', direction: 'asc' },
      { field: 'id', direction: 'asc' },
    ])
    expect(ast.totalIncludeCost).toBe(2)
    expect(ast.countMode).toBe('estimated')
  })
})

describe('fail-closed hostile query rejections (ADV-007)', () => {
  it('rejects undeclared fields, non-selectable fields, SQL-shaped inputs, and unknown keys', () => {
    const undeclared = validateQueryAst(GarageDoorListProjection, {
      fields: ['id', 'SELECT * FROM doors'],
    })
    expect(undeclared.ok).toBe(false)
    if (!undeclared.ok) {
      expect(undeclared.errors[0]?.code).toBe('undeclared_field')
    }

    const nonSelectable = validateQueryAst(GarageDoorListProjection, {
      fields: ['id', 'internal_score'],
    })
    expect(nonSelectable.ok).toBe(false)
    if (!nonSelectable.ok) {
      expect(nonSelectable.errors[0]?.code).toBe('non_selectable_field')
    }

    const extraTopLevel = validateQueryAst(GarageDoorListProjection, {
      where: '1=1',
    })
    expect(extraTopLevel.ok).toBe(false)
  })

  it('rejects undeclared filter fields, disallowed operators, and wrong filter value shapes', () => {
    const disallowedOp = validateQueryAst(GarageDoorListProjection, {
      filters: [{ field: 'area_id', operator: 'contains', value: 'garage' }],
    })
    expect(disallowedOp.ok).toBe(false)
    if (!disallowedOp.ok) {
      expect(disallowedOp.errors[0]?.code).toBe('disallowed_operator')
    }

    const badBetween = validateQueryAst(GarageDoorListProjection, {
      filters: [{ field: 'observed_at', operator: 'between', value: ['2026-08-06T00:00:00Z'] }],
    })
    expect(badBetween.ok).toBe(false)

    const badDatetime = validateQueryAst(GarageDoorListProjection, {
      filters: [{ field: 'observed_at', operator: 'gt', value: 'not-a-timestamp' }],
    })
    expect(badDatetime.ok).toBe(false)
  })

  it('rejects non-sortable fields, undeclared includes, exceeded depth/items/cost, and oversized pageSize', () => {
    expect(
      validateQueryAst(GarageDoorListProjection, {
        sort: [{ field: 'position', direction: 'asc' }],
      }).ok,
    ).toBe(false)

    expect(
      validateQueryAst(GarageDoorListProjection, {
        includes: [{ name: 'undeclared_relation' }],
      }).ok,
    ).toBe(false)

    expect(
      validateQueryAst(GarageDoorListProjection, {
        includes: [{ name: 'area', depth: 2 }],
      }).ok,
    ).toBe(false)

    expect(
      validateQueryAst(GarageDoorListProjection, {
        includes: [{ name: 'recent_reads', limit: 25 }],
      }).ok,
    ).toBe(false)

    // Combined cost 2 + 5 = 7 > maxIncludeCost 6.
    const overCost = validateQueryAst(GarageDoorListProjection, {
      includes: [{ name: 'area' }, { name: 'recent_reads', limit: 5 }],
    })
    expect(overCost.ok).toBe(false)
    if (!overCost.ok) {
      expect(overCost.errors.some((e) => e.code === 'include_cost_exceeded')).toBe(true)
    }

    expect(() => parseQueryAst(GarageDoorListProjection, { pageSize: 51 })).toThrow(
      QueryValidationException,
    )
  })

  it('blocks prototype-property bypasses (constructor, toString, __proto__) across fields, filters, sort, and includes (B1)', () => {
    expect(Object.getPrototypeOf(GarageDoorListProjection.fields)).toBeNull()
    expect(Object.getPrototypeOf(GarageDoorListProjection.includes)).toBeNull()

    for (const key of ['constructor', 'toString', 'valueOf', '__proto__']) {
      const fRes = validateQueryAst(GarageDoorListProjection, { fields: [key] })
      expect(fRes.ok).toBe(false)
      if (!fRes.ok) {
        expect(fRes.errors.some((e) => e.code === 'undeclared_field')).toBe(true)
      }

      const fltRes = validateQueryAst(GarageDoorListProjection, {
        filters: [{ field: key, operator: 'eq', value: 'x' }],
      })
      expect(fltRes.ok).toBe(false)
      if (!fltRes.ok) {
        expect(fltRes.errors.some((e) => e.code === 'undeclared_filter_field')).toBe(true)
      }

      const sortRes = validateQueryAst(GarageDoorListProjection, {
        sort: [{ field: key, direction: 'asc' }],
      })
      expect(sortRes.ok).toBe(false)
      if (!sortRes.ok) {
        expect(sortRes.errors.some((e) => e.code === 'undeclared_sort_field')).toBe(true)
      }

      const incRes = validateQueryAst(GarageDoorListProjection, {
        includes: [{ name: key }],
      })
      expect(incRes.ok).toBe(false)
      if (!incRes.ok) {
        expect(incRes.errors.some((e) => e.code === 'undeclared_include')).toBe(true)
      }
    }

    // Specific B1 PoC: constructor + area (2) + recent_reads (5) = 7 > maxIncludeCost (6) must reject BOTH.
    const combined = validateQueryAst(GarageDoorListProjection, {
      includes: [{ name: 'constructor' }, { name: 'area' }, { name: 'recent_reads' }],
    })
    expect(combined.ok).toBe(false)
    if (!combined.ok) {
      expect(combined.errors.some((e) => e.code === 'undeclared_include')).toBe(true)
      expect(combined.errors.some((e) => e.code === 'include_cost_exceeded')).toBe(true)
    }
  })

  it('narrows per-field filter operators and per-include bounds in createQueryInputSchema (Minor 2)', () => {
    const querySchema = createQueryInputSchema(GarageDoorListProjection)

    // Valid per-field operator and bounded include pass.
    expect(
      querySchema.safeParse({
        filters: [{ field: 'area_id', operator: 'eq', value: 'area:garage' }],
        includes: [{ name: 'recent_reads', depth: 1, limit: 10 }],
      }).success,
    ).toBe(true)

    // Disallowed operator for area_id ('contains' is not allowed on area_id) rejected by Zod schema.
    expect(
      querySchema.safeParse({
        filters: [{ field: 'area_id', operator: 'contains', value: 'garage' }],
      }).success,
    ).toBe(false)

    // Exceeded maxItems on recent_reads (limit 11 > 10) rejected by Zod schema.
    expect(
      querySchema.safeParse({
        includes: [{ name: 'recent_reads', depth: 1, limit: 11 }],
      }).success,
    ).toBe(false)

    // Exceeded maxDepth on area (depth 2 > 1) rejected by Zod schema.
    expect(
      querySchema.safeParse({
        includes: [{ name: 'area', depth: 2 }],
      }).success,
    ).toBe(false)
  })
})
