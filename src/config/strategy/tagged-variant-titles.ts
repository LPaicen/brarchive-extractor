import { reportWarning } from '../../diagnostics/index.js'
import { normalizeTitle } from '../values.js'

export function parseTaggedVariantTitles(value: unknown, strategyName: string): ReadonlySet<string> {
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
