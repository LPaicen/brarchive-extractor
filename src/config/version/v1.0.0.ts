import { readDomainConfig } from './domain-config.js'
import type { ConfigFormat } from './registry.js'
import type { StrategyName } from '../strategy/index.js'

export const version100Strategies: readonly StrategyName[] = [
  'documentTypes', 'taggedVariantTitlesWithoutOrdinals', 'preferredOneOfTypes',
]

export const version100Format: ConfigFormat = {
  version: '1.0.0',
  read: (value, contents) => readDomainConfig(value, contents, '1.0.0', version100Strategies),
  migration: { toVersion: '1.0.1', apply: config => config },
}
