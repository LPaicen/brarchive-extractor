import { reportWarning } from '../../diagnostics/index.js'
import { parseSchemaDomains } from '../domains.js'
import { parseStrategy, type StrategyName } from '../strategy/index.js'
import type { ParsingStrategy, SchemaConfig } from '../types.js'
import { isRecord, type JsonObject } from '../values.js'

export function readDomainConfig(
  value: JsonObject,
  contents: string,
  version: string,
  strategyFields: readonly StrategyName[],
): SchemaConfig | undefined {
  const fields = ['version', 'schemaDomains', 'parsingStrategies']
  const missing = fields.filter(key => !Object.hasOwn(value, key))
  if (missing.length > 0) {
    reportWarning(`Configuration is missing required fields ${missing.join(', ')}. The file was ignored.`)
    return undefined
  }
  if (!isRecord(value.schemaDomains) || !isRecord(value.parsingStrategies)) {
    reportWarning('schemaDomains and parsingStrategies must be objects. The file was ignored.')
    return undefined
  }
  for (const field of Object.keys(value)) {
    if (!fields.includes(field)) reportWarning(`Unknown top-level configuration field ${JSON.stringify(field)} was ignored.`)
  }
  const schemaDomains = parseSchemaDomains(value.schemaDomains, contents)
  const parsingStrategies = new Map<string, ParsingStrategy>()
  for (const [domain, strategy] of Object.entries(value.parsingStrategies)) {
    if (domain !== '*' && !schemaDomains.has(domain)) {
      reportWarning(`parsingStrategies refers to unknown schema domain ID ${JSON.stringify(domain)}. The strategy was ignored.`)
      continue
    }
    if (!isRecord(strategy)) {
      reportWarning(`parsingStrategies entry ${JSON.stringify(domain)} must be an object. It was ignored.`)
      continue
    }
    parsingStrategies.set(domain, parseStrategy(strategy, domain, strategyFields))
  }
  return { version, schemaDomains, parsingStrategies }
}
