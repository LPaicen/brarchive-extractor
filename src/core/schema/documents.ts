import { loadSchemaConfig } from '../../config/schema-config.js'
import { normalizePayload, normalizeTitle } from '../../config/values.js'
import type { MinecraftDocumentType, ParsingStrategy } from '../../config/types.js'

export {
  loadSchemaConfig,
  strategyForDomain,
  type MinecraftDocumentType,
  type ParsingStrategy,
  type SchemaConfig,
  type SchemaConfigOptions,
} from '../../config/schema-config.js'

export function minecraftDocumentType(
  documentTypes: readonly MinecraftDocumentType[],
  payloadKey: string,
): MinecraftDocumentType | undefined {
  const normalized = normalizePayload(payloadKey)
  return documentTypes.find(entry => normalizePayload(entry.payloadKey) === normalized)
}

export function schemaTitleCandidates(
  documentTypes: readonly MinecraftDocumentType[],
  payloadKey: string,
): string[] {
  const normalized = normalizePayload(payloadKey)
  const localName = normalized.includes(':') ? normalized.slice(normalized.indexOf(':') + 1) : normalized
  const words = localName.replaceAll('_', ' ').replaceAll('-', ' ').replace(/\s+/g, ' ').trim()
  const configured = minecraftDocumentType(documentTypes, normalized)?.schemaTitles ?? []
  const inferred = configured.length === 0 ? [words, `${words} document`, `${words} file`] : []
  return [...new Set([normalized, ...configured, ...inferred])]
}

export function documentIncludesFormatVersion(
  documentTypes: readonly MinecraftDocumentType[],
  payloadKey: string,
): boolean {
  return minecraftDocumentType(documentTypes, payloadKey)?.includesFormatVersion ?? true
}

export function oneOfUsesVariantTag(strategy: ParsingStrategy, title: string): boolean {
  return strategy.taggedVariantTitlesWithoutOrdinals.has(normalizeTitle(title))
}

export function preferredOneOfType(strategy: ParsingStrategy, title: string): string | undefined {
  return strategy.preferredOneOfTypes.get(normalizeTitle(title))
}

export async function loadMinecraftDocumentTypes(options: import('../../config/types.js').SchemaConfigOptions = {}): Promise<readonly MinecraftDocumentType[]> {
  const config = await loadSchemaConfig(options)
  return [...config.parsingStrategies.values()].flatMap(strategy => strategy.documentTypes)
}
