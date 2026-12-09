import { reportWarning } from '../../diagnostics/index.js'
import { parseSchemaDomains } from '../domains.js'
import { parseStrategy } from '../strategy/index.js'
import type { JsonObject } from '../values.js'
import type { ConfigFormat } from './registry.js'

export function isLegacyConfig(value: JsonObject): boolean {
  const fields = ['schemaDomains', 'documentTypes', 'taggedVariantTitlesWithoutOrdinals', 'preferredOneOfTypes']
  return Object.keys(value).every(key => fields.includes(key))
}

export const legacyFormat: ConfigFormat = {
  version: 'legacy',
  read(value, contents) {
    const { version: _version, ...legacy } = value
    if (!isLegacyConfig(legacy)) {
      reportWarning('Legacy configuration contains unsupported top-level fields. The file was ignored.')
      return undefined
    }
    const schemaDomains = parseSchemaDomains(Object.hasOwn(legacy, 'schemaDomains') ? legacy.schemaDomains : {}, contents)
    const strategy = parseStrategy({
      documentTypes: legacy.documentTypes,
      taggedVariantTitlesWithoutOrdinals: legacy.taggedVariantTitlesWithoutOrdinals,
      preferredOneOfTypes: legacy.preferredOneOfTypes,
    }, '*', ['documentTypes', 'taggedVariantTitlesWithoutOrdinals', 'preferredOneOfTypes'])
    return {
      version: 'legacy',
      schemaDomains,
      parsingStrategies: new Map(['*', ...schemaDomains.keys()].map(domain => [domain, strategy])),
    }
  },
  migration: { toVersion: '1.0.0', apply: config => config },
}
