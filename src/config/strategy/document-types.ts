import { reportWarning } from '../../diagnostics/index.js'
import type { MinecraftDocumentType } from '../types.js'
import { isRecord, normalizePayload } from '../values.js'

export function parseDocumentTypes(value: unknown, strategyName: string): readonly MinecraftDocumentType[] {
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
