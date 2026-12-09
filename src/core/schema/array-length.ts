import { query, type JsonValue } from 'jsonpath-rfc9535'
import parse, { type JsonPathQuery } from 'jsonpath-rfc9535/parser'
import type { ArrayLengthPath, SchemaConfig } from '../../config/types.js'
import { createToolError, reportWarning, ToolError } from '../../diagnostics/index.js'
import { normalizeId } from './loading.js'
import type { JsonSchema, ResolvedSchema, SchemaDocument } from './types.js'

type Segment = JsonPathQuery['segments'][number]
type Resolve = (reference: string, document: SchemaDocument) => ResolvedSchema

interface Location {
  schema: JsonSchema
  document: SchemaDocument
  trail: readonly JsonSchema[]
}

// Retain the original segment text, including quoted names and filter expressions.
function segmentExpressions(path: string): string[] {
  const expressions: string[] = []
  let offset = 1
  while (offset < path.length) {
    while (/[\t\n\r ]/.test(path[offset] ?? '')) offset += 1
    const start = offset
    if (path[offset] === '.') offset += path[offset + 1] === '.' ? 2 : 1
    if (path[offset] === '[') {
      let depth = 0
      let quote: string | undefined
      do {
        const character = path[offset++]!
        if (quote !== undefined) {
          if (character === '\\') offset += 1
          else if (character === quote) quote = undefined
        } else if (character === '"' || character === "'") {
          quote = character
        } else if (character === '[') {
          depth += 1
        } else if (character === ']') {
          depth -= 1
        }
      } while (depth > 0)
    } else {
      while (offset < path.length && path[offset] !== '.' && path[offset] !== '[') offset += 1
    }
    const expression = path.slice(start, offset).trimEnd()
    const childExpression = expression.startsWith('..[') ? expression.slice(2)
      : expression.startsWith('..') ? expression.slice(1) : expression
    expressions.push(`$${childExpression}`)
  }
  return expressions
}

function dereference(location: Location, resolve: Resolve): Location {
  let current = location
  const visited = new Set<JsonSchema>()
  while (typeof current.schema.$ref === 'string') {
    const original = current.trail.at(-1)!
    if (visited.has(original)) {
      throw createToolError('unsupported-schema', `Cyclic $ref in array length strategy for ${location.document.displayPath}`)
    }
    visited.add(original)
    const target = resolve(current.schema.$ref, current.document)
    const { $ref: _reference, ...metadata } = current.schema
    current = {
      schema: { ...target.schema, ...metadata },
      document: target.document,
      trail: [...current.trail, target.schema],
    }
  }
  return current
}

function variants(location: Location, resolve: Resolve, ancestors = new Set<JsonSchema>()): Location[] {
  const current = dereference(location, resolve)
  if (!Array.isArray(current.schema.oneOf)) return [current]
  const original = current.trail.at(-1)!
  if (ancestors.has(original)) return []
  const visited = new Set(ancestors).add(original)
  return current.schema.oneOf.flatMap(schema => variants({
    schema,
    document: current.document,
    trail: [...current.trail, schema],
  }, resolve, visited))
}

function childLocation(parent: Location, schema: JsonSchema): Location {
  return { schema, document: parent.document, trail: [...parent.trail, schema] }
}

function selectChildren(location: Location, segment: Segment, expression: string, resolve: Resolve): Location[] {
  return variants(location, resolve).flatMap(current => {
    const { schema } = current
    const properties: Record<string, JsonSchema> = Object.assign(Object.create(null), schema.properties)
    let children: Record<string, JsonSchema> | JsonSchema[] = properties
    if (Array.isArray(schema.items)) {
      children = schema.items
    } else if (schema.items !== undefined) {
      // A homogeneous items schema describes every possible element position.
      const selectors = segment.node.type === 'BracketedSelection' ? segment.node.selectors : [segment.node]
      const selectsPosition = selectors.some(selector =>
        selector.type === 'IndexSelector' ||
        (selector.type === 'SliceSelector' && sliceCanSelect(selector)),
      )
      if (selectsPosition) return [childLocation(current, schema.items)]
      children = [schema.items]
    } else if (typeof schema.additionalProperties === 'object' && schema.additionalProperties !== null) {
      const selectors = segment.node.type === 'BracketedSelection' ? segment.node.selectors : [segment.node]
      const names = selectors.flatMap(selector =>
        selector.type === 'NameSelector' || selector.type === 'MemberNameShorthand' ? [selector.value] : [],
      )
      for (const name of names) properties[name] ??= schema.additionalProperties
      // Wildcards and filters also visit the schema for dynamic map entries.
      if (names.length === 0) properties[''] = schema.additionalProperties
    }
    return query(children as JsonValue, expression).map(child => childLocation(current, child as JsonSchema))
  })
}

function sliceCanSelect(slice: { start: number | null; end: number | null; step: number | null }): boolean {
  // Probe lengths at the bounds, where the slice's clamped endpoints can change.
  const lengths = new Set([1])
  for (const bound of [slice.start, slice.end]) {
    if (bound !== null) {
      lengths.add(Math.abs(bound))
      lengths.add(Math.abs(bound) + 1)
    }
  }
  const step = slice.step ?? 1
  if (step === 0) return false
  return [...lengths].some(length => {
    const lower = step > 0 ? 0 : -1
    const upper = step > 0 ? length : length - 1
    const clamp = (value: number) => Math.min(upper, Math.max(lower, value < 0 ? length + value : value))
    const start = slice.start === null ? (step > 0 ? 0 : length - 1) : clamp(slice.start)
    const end = slice.end === null ? (step > 0 ? length : -1) : clamp(slice.end)
    return step > 0 ? start < end : start > end
  })
}

function descendants(location: Location, resolve: Resolve, ancestors = new Set<JsonSchema>()): Location[] {
  const result: Location[] = []
  for (const current of variants(location, resolve)) {
    const original = current.trail.at(-1)!
    if (ancestors.has(original)) continue
    result.push(current)
    const visited = new Set(ancestors).add(original)
    const children = Object.values(current.schema.properties ?? {})
    if (Array.isArray(current.schema.items)) children.push(...current.schema.items)
    else if (current.schema.items !== undefined) children.push(current.schema.items)
    if (typeof current.schema.additionalProperties === 'object' && current.schema.additionalProperties !== null) {
      children.push(current.schema.additionalProperties)
    }
    for (const child of children) result.push(...descendants(childLocation(current, child), resolve, visited))
  }
  return result
}

function selectLocations(document: SchemaDocument, path: string, resolve: Resolve): Location[] {
  const segments = parse(path).segments
  const expressions = segmentExpressions(path)
  let locations: Location[] = [{ schema: document.schema, document, trail: [document.schema] }]
  for (const [index, segment] of segments.entries()) {
    const parents = segment.type === 'DescendantSegment'
      ? locations.flatMap(location => descendants(location, resolve))
      : locations
    locations = parents.flatMap(location => selectChildren(location, segment, expressions[index]!, resolve))
  }
  return locations
}

function oneOfIndexes(value: unknown, count: number, context: string): number[] {
  if (value === undefined || value === '*') return Array.from({ length: count }, (_, index) => index)
  const indexes = Array.isArray(value) ? value : [value]
  const seen = new Set<number>()
  for (const index of indexes) {
    if (!Number.isSafeInteger(index) || index < 0) {
      throw createToolError('invalid-option', `${context} index must be a non-negative integer, an array of non-negative integers, or "*"`)
    }
    if (index >= count) throw createToolError('invalid-option', `${context} oneOf index ${index} is out of range (${count} branches)`)
    if (seen.has(index)) throw createToolError('invalid-option', `${context} has duplicate oneOf index ${index}`)
    seen.add(index)
  }
  return indexes
}

export class ArrayLengthStrategies {
  readonly #trails = new WeakMap<JsonSchema, Array<readonly JsonSchema[]>>()

  constructor(documents: readonly SchemaDocument[], config: SchemaConfig, resolve: Resolve) {
    for (const [domain, strategy] of config.parsingStrategies) {
      const byId = new Map(documents.filter(document => document.domain === domain).map(document => [document.id, document]))
      for (const rule of strategy.arraysWithLength) {
        const document = byId.get(normalizeId(rule.schemaId))
        if (document === undefined) {
          reportWarning(`arraysWithLength schema ${JSON.stringify(rule.schemaId)} was not found in domain ${JSON.stringify(domain)}. The entry was ignored.`)
          continue
        }
        for (const array of rule.arrays) this.#addRule(document, array, resolve)
      }
    }
  }

  #addRule(document: SchemaDocument, rule: ArrayLengthPath, resolve: Resolve): void {
    const context = `arraysWithLength ${document.displayPath} ${rule.path}`
    let locations: Location[]
    try {
      locations = selectLocations(document, rule.path, resolve)
    } catch (error) {
      if (error instanceof ToolError) throw error
      reportWarning(`${context} could not be evaluated as a schema JSONPath. The path was ignored.`)
      return
    }
    if (locations.length === 0) reportWarning(`${context} matched no schema fields. The path was ignored.`)
    for (const location of locations) {
      const current = dereference(location, resolve)
      const branches = current.schema.oneOf
      const selected = Array.isArray(branches)
        ? oneOfIndexes(rule.index, branches.length, context).map(index => childLocation(current, branches[index]!))
        : [current]
      for (const candidate of selected.flatMap(selectedLocation => variants(selectedLocation, resolve))) {
        const type = candidate.schema.type
        if (type !== 'array' && !(Array.isArray(type) && type.includes('array'))) {
          reportWarning(`${context} selected a non-array schema. That selection was ignored.`)
          continue
        }
        const original = candidate.trail.at(-1)!
        const trails = this.#trails.get(original) ?? []
        trails.push(candidate.trail)
        this.#trails.set(original, trails)
      }
    }
  }

  readsLength(ancestry: readonly JsonSchema[]): boolean {
    const current = ancestry.at(-1)
    if (current === undefined) return false
    return this.#trails.get(current)?.some(trail => {
      const offset = ancestry.length - trail.length
      return offset >= 0 && trail.every((schema, index) => schema === ancestry[offset + index])
    }) ?? false
  }
}
