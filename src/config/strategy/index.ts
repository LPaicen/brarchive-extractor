import { reportWarning } from '../../diagnostics/index.js'
import type { ParsingStrategy } from '../types.js'
import { isRecord } from '../values.js'
import { parseArraysWithLength } from './array-length.js'
import { parseDocumentTypes } from './document-types.js'
import { parsePreferredOneOfTypes } from './preferred-oneof-types.js'
import { parseTaggedVariantTitles } from './tagged-variant-titles.js'

export type StrategyName = keyof ParsingStrategy

const parsers = {
  documentTypes: parseDocumentTypes,
  taggedVariantTitlesWithoutOrdinals: parseTaggedVariantTitles,
  preferredOneOfTypes: parsePreferredOneOfTypes,
  arraysWithLength: parseArraysWithLength,
} satisfies Record<StrategyName, (value: unknown, prefix: string) => unknown>

export const EMPTY_STRATEGY: ParsingStrategy = {
  documentTypes: [],
  taggedVariantTitlesWithoutOrdinals: new Set(),
  preferredOneOfTypes: new Map(),
  arraysWithLength: [],
}

export function parseStrategy(value: unknown, domain: string, fields: readonly StrategyName[]): ParsingStrategy {
  if (!isRecord(value)) {
    reportWarning(`parsingStrategies entry ${JSON.stringify(domain)} must be an object. It was ignored.`)
    return EMPTY_STRATEGY
  }
  const prefix = `parsingStrategies[${JSON.stringify(domain)}]`
  const strategy = { ...EMPTY_STRATEGY }
  for (const [field, input] of Object.entries(value)) {
    const name = field as StrategyName
    if (!fields.includes(name)) {
      reportWarning(`Unknown parsing strategy ${prefix}.${field} was ignored.`)
      continue
    }
    Object.assign(strategy, { [name]: parsers[name](input, prefix) })
  }
  return strategy
}
