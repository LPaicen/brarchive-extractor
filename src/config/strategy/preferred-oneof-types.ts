import { reportWarning } from '../../diagnostics/index.js'
import { isRecord, normalizeTitle } from '../values.js'

export function parsePreferredOneOfTypes(value: unknown, strategyName: string): ReadonlyMap<string, string> {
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
