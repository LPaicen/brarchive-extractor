import { visit } from 'jsonc-parser'
import { createToolError, reportWarning } from '../diagnostics/index.js'
import { isRecord } from './values.js'

function duplicateDomainNames(contents: string): ReadonlySet<string> {
  const names = new Set<string>()
  const duplicates = new Set<string>()
  visit(contents, {
    onObjectProperty(name, _offset, _length, _line, _character, getPath) {
      if (getPath().length !== 1 || getPath()[0] !== 'schemaDomains') {
        return
      }
      const normalized = name.trim()
      if (names.has(normalized)) {
        duplicates.add(normalized)
      }
      names.add(normalized)
    },
  })
  return duplicates
}

export function parseSchemaDomains(value: unknown, contents: string): ReadonlyMap<string, readonly string[]> {
  const domains = new Map<string, readonly string[]>()
  if (!isRecord(value)) {
    reportWarning('schemaDomains must be an object. Its contents were ignored.')
    return domains
  }

  const duplicates = duplicateDomainNames(contents)
  const assignedDirectories = new Set<string>()
  for (const [rawName, rawDirectories] of Object.entries(value)) {
    const name = rawName.trim()
    if (duplicates.has(name)) {
      throw createToolError('invalid-option', `schemaDomains contains a duplicate domain name: ${JSON.stringify(name)}`)
    }
    if (name === '') {
      reportWarning('A schema domain ID is empty. The domain was ignored.')
      continue
    }
    if (!Array.isArray(rawDirectories)) {
      reportWarning(`schemaDomains entry ${JSON.stringify(rawName)} must be an array. The domain was ignored.`)
      continue
    }

    const directories: string[] = []
    for (const rawDirectory of rawDirectories) {
      if (typeof rawDirectory !== 'string') {
        reportWarning(`A directory in schema domain ${JSON.stringify(name)} is not a string. It was ignored.`)
        continue
      }
      const directory = rawDirectory.trim().toLocaleLowerCase('en-US')
      if (directory === '' || directory === '.' || directory === '..' || /[/\\]/.test(directory)) {
        reportWarning(`Invalid top-level directory ${JSON.stringify(rawDirectory)} in schema domain ${JSON.stringify(name)}. It was ignored.`)
        continue
      }
      if (assignedDirectories.has(directory)) {
        reportWarning(`Schema directory ${JSON.stringify(rawDirectory)} is assigned more than once. The later assignment was ignored.`)
        continue
      }
      assignedDirectories.add(directory)
      directories.push(directory)
    }
    domains.set(name, directories)
  }
  return domains
}

