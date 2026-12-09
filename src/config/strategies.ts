import { reportWarning } from '../diagnostics/index.js'
import type { MinecraftDocumentType, ParsingStrategy } from './types.js'
import { isRecord, normalizePayload, normalizeTitle } from './values.js'

export const EMPTY_STRATEGY: ParsingStrategy = {
  documentTypes: [],
  taggedVariantTitlesWithoutOrdinals: new Set(),
  preferredOneOfTypes: new Map(),
}

function parseDocumentTypes(value: unknown, strategyName: string): readonly MinecraftDocumentType[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    reportWarning(`${strategyName}.documentTypes must be an array. It was ignored.`)
    return []
  }

  const result: MinecraftDocumentType[] = []
  const payloadKeys = new Set<string>()
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry) || typeof entry.payloadKey !== 'string' || entry.payloadKey.trim() === '') {
      reportWarning(`${strategyName}.documentTypes entry ${index} needs a non-empty payloadKey. It was ignored.`)
      continue
    }
    if (!Array.isArray(entry.schemaTitles) || !entry.schemaTitles.every(title => typeof title === 'string')) {
      reportWarning(`${strategyName}.documentTypes entry ${index} needs a string schemaTitles array. It was ignored.`)
      continue
    }
    if (entry.includesFormatVersion !== undefined && typeof entry.includesFormatVersion !== 'boolean') {
      reportWarning(`${strategyName}.documentTypes entry ${index} has an invalid includesFormatVersion. It was ignored.`)
      continue
    }
    const payloadKey = normalizePayload(entry.payloadKey)
    if (payloadKeys.has(payloadKey)) {
      reportWarning(`${strategyName}.documentTypes has duplicate payloadKey ${JSON.stringify(entry.payloadKey)}. The later entry was ignored.`)
      continue
    }
    payloadKeys.add(payloadKey)
    result.push({
      payloadKey: entry.payloadKey,
      schemaTitles: entry.schemaTitles as string[],
      ...(entry.includesFormatVersion === undefined
        ? {}
        : { includesFormatVersion: entry.includesFormatVersion }),
    })
  }
  return result
}

function parseTaggedVariantTitles(value: unknown, strategyName: string): ReadonlySet<string> {
  if (value === undefined) {
    return new Set()
  }
  if (!Array.isArray(value)) {
    reportWarning(`${strategyName}.taggedVariantTitlesWithoutOrdinals must be an array. It was ignored.`)
    return new Set()
  }

  const result = new Set<string>()
  for (const [index, title] of value.entries()) {
    if (typeof title !== 'string' || normalizeTitle(title) === '') {
      reportWarning(`${strategyName}.taggedVariantTitlesWithoutOrdinals entry ${index} must be a non-empty string. It was ignored.`)
      continue
    }
    const normalized = normalizeTitle(title)
    if (result.has(normalized)) {
      reportWarning(`${strategyName}.taggedVariantTitlesWithoutOrdinals has duplicate title ${JSON.stringify(title)}. The later entry was ignored.`)
      continue
    }
    result.add(normalized)
  }
  return result
}

function parsePreferredOneOfTypes(value: unknown, strategyName: string): ReadonlyMap<string, string> {
  if (value === undefined) {
    return new Map()
  }
  if (!Array.isArray(value)) {
    reportWarning(`${strategyName}.preferredOneOfTypes must be an array. It was ignored.`)
    return new Map()
  }

  const result = new Map<string, string>()
  for (const [index, entry] of value.entries()) {
    if (
      !isRecord(entry) ||
      typeof entry.schemaTitle !== 'string' || entry.schemaTitle.trim() === '' ||
      typeof entry.preferredType !== 'string' || entry.preferredType.trim() === ''
    ) {
      reportWarning(`${strategyName}.preferredOneOfTypes entry ${index} needs non-empty schemaTitle and preferredType strings. It was ignored.`)
      continue
    }
    const title = normalizeTitle(entry.schemaTitle)
    if (result.has(title)) {
      reportWarning(`${strategyName}.preferredOneOfTypes has duplicate schemaTitle ${JSON.stringify(entry.schemaTitle)}. The later entry was ignored.`)
      continue
    }
    result.set(title, entry.preferredType.trim().toLocaleLowerCase('en-US'))
  }
  return result
}

export function parseStrategy(value: unknown, domain: string): ParsingStrategy {
  if (!isRecord(value)) {
    reportWarning(`parsingStrategies entry ${JSON.stringify(domain)} must be an object. It was ignored.`)
    return EMPTY_STRATEGY
  }
  const prefix = `parsingStrategies[${JSON.stringify(domain)}]`
  for (const field of Object.keys(value)) {
    if (!['documentTypes', 'taggedVariantTitlesWithoutOrdinals', 'preferredOneOfTypes'].includes(field)) {
      reportWarning(`Unknown parsing strategy ${prefix}.${field} was ignored.`)
    }
  }
  return {
    documentTypes: parseDocumentTypes(value.documentTypes, prefix),
    taggedVariantTitlesWithoutOrdinals: parseTaggedVariantTitles(value.taggedVariantTitlesWithoutOrdinals, prefix),
    preferredOneOfTypes: parsePreferredOneOfTypes(value.preferredOneOfTypes, prefix),
  }
}

