import { query } from 'jsonpath-rfc9535'
import { reportWarning } from '../../diagnostics/index.js'
import type { ArrayLengthPath, ArrayLengthRule } from '../types.js'
import { isRecord } from '../values.js'

export function parseArraysWithLength(value: unknown, strategyName: string): readonly ArrayLengthRule[] {
  if (value === undefined) return []
  const prefix = `${strategyName}.arraysWithLength`
  if (!Array.isArray(value)) {
    reportWarning(`${prefix} must be an array. It was ignored.`)
    return []
  }
  const rules: ArrayLengthRule[] = []
  for (const [entryIndex, entry] of value.entries()) {
    if (!isRecord(entry) || typeof entry.schemaId !== 'string' || entry.schemaId.trim() === '' || !Array.isArray(entry.arrays)) {
      reportWarning(`${prefix} entry ${entryIndex} needs a non-empty schemaId and an arrays array. It was ignored.`)
      continue
    }
    const arrays: ArrayLengthPath[] = []
    for (const [pathIndex, array] of entry.arrays.entries()) {
      if (!isRecord(array) || typeof array.path !== 'string') {
        reportWarning(`${prefix} entry ${entryIndex}, path ${pathIndex} needs a JSONPath string. It was ignored.`)
        continue
      }
      try {
        query({}, array.path)
      } catch {
        reportWarning(`${prefix} entry ${entryIndex} has invalid RFC 9535 JSONPath ${JSON.stringify(array.path)}. It was ignored.`)
        continue
      }
      arrays.push({ path: array.path, ...(Object.hasOwn(array, 'index') ? { index: array.index } : {}) })
    }
    rules.push({ schemaId: entry.schemaId.trim(), arrays })
  }
  return rules
}
