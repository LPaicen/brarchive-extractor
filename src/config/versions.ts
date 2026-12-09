import type { JsonObject } from './values.js'

export const LATEST_SCHEMA_CONFIG_VERSION = '1.0.0'
export type ConfigVersion = 'legacy' | '1.0.0'

export function isConfigVersion(value: unknown): value is string {
  return typeof value === 'string' && (value === 'legacy' || /^\d+\.\d+\.\d+$/.test(value))
}

export function compareConfigVersions(left: string, right: string): number {
  if (left === right) return 0
  if (left === 'legacy') return -1
  if (right === 'legacy') return 1
  const leftParts = left.split('.').map(BigInt)
  const rightParts = right.split('.').map(BigInt)
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index]! < rightParts[index]!) return -1
    if (leftParts[index]! > rightParts[index]!) return 1
  }
  return 0
}

export function isSupportedConfigVersion(version: string): version is ConfigVersion {
  return version === 'legacy' || version === '1.0.0'
}

export function isLegacyConfig(value: JsonObject): boolean {
  const fields = new Set(['schemaDomains', 'documentTypes', 'taggedVariantTitlesWithoutOrdinals', 'preferredOneOfTypes'])
  return Object.keys(value).every(key => fields.has(key))
}

export function upgradeConfig(value: JsonObject, version: ConfigVersion): JsonObject {
  if (version === '1.0.0') return value
  const schemaDomains = Object.hasOwn(value, 'schemaDomains') ? value.schemaDomains : {}
  const strategy = {
    documentTypes: value.documentTypes,
    taggedVariantTitlesWithoutOrdinals: value.taggedVariantTitlesWithoutOrdinals,
    preferredOneOfTypes: value.preferredOneOfTypes,
  }
  const domainNames = typeof schemaDomains === 'object' && schemaDomains !== null
    ? Object.keys(schemaDomains)
    : []
  return {
    version: '1.0.0',
    schemaDomains,
    parsingStrategies: Object.fromEntries(['*', ...domainNames].map(domain => [domain.trim(), strategy])),
  }
}
