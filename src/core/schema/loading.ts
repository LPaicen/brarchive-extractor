import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { createToolError } from '../../diagnostics/index.js'
import type { JsonSchema, SchemaDocument } from './types.js'

export function normalizeId(value: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    decoded = value
  }
  const slashes = decoded.replaceAll('\\', '/')
  return path.posix.normalize(slashes.startsWith('/') ? slashes : `/${slashes}`).toLocaleLowerCase('en-US')
}

export function displayPath(value: string, filePath: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    decoded = value
  }
  const slashes = decoded.replaceAll('\\', '/')
  const normalized = path.posix.normalize(slashes.startsWith('/') ? slashes : `/${slashes}`)
  const directory = path.posix.dirname(normalized)
  const fileName = path.basename(filePath)
  return directory === '/' ? `/${fileName}` : `${directory}/${fileName}`
}

export function normalizeTitle(value: string): string {
  return value.trim().replaceAll('%20', ' ').toLocaleLowerCase('en-US')
}

export function filePathKey(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

export function referencedFilePath(referencePart: string, currentFilePath: string): string | undefined {
  if (referencePart.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(referencePart)) {
    return undefined
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(referencePart)
  } catch {
    return undefined
  }
  const nativePath = decoded.replaceAll('\\', path.sep).replaceAll('/', path.sep)
  return path.resolve(path.dirname(currentFilePath), nativePath)
}

export function parseNumericVersion(value: string | undefined): number[] | undefined {
  if (value === undefined || !/^\d+(?:\.\d+)*$/.test(value)) {
    return undefined
  }
  return value.split('.').map(part => Number(part))
}

export function uniqueDocuments(documents: SchemaDocument[]): SchemaDocument[] {
  const byId = new Map<string, SchemaDocument>()
  for (const document of documents) {
    if (!byId.has(document.id)) {
      byId.set(document.id, document)
    }
  }
  return [...byId.values()]
}

export function compareVersions(left: number[], right: number[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

export async function collectJsonFiles(
  directory: string,
  topLevelDirectories?: ReadonlySet<string>,
): Promise<string[]> {
  const result: string[] = []
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (
      topLevelDirectories !== undefined &&
      (!entry.isDirectory() || !topLevelDirectories.has(entry.name.toLocaleLowerCase('en-US')))
    ) {
      continue
    }
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      result.push(...(await collectJsonFiles(fullPath)))
    } else if (entry.isFile() && entry.name.toLocaleLowerCase('en-US').endsWith('.json')) {
      result.push(fullPath)
    }
  }
  return result
}

export async function isDirectory(value: string): Promise<boolean> {
  try {
    return (await stat(value)).isDirectory()
  } catch {
    return false
  }
}

export async function readOptionalJsonObject(filePath: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value = JSON.parse(await readFile(filePath, 'utf8')) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export async function readOptionalExportVersion(rootPath: string): Promise<string | undefined> {
  const report = await readOptionalJsonObject(path.join(rootPath, 'export-report.json'))
  if (
    report?.tool === 'LLClientSchemaExporter' &&
    typeof report.target_minecraft_version === 'string' &&
    report.target_minecraft_version.length > 0
  ) {
    return report.target_minecraft_version
  }

  const exists = await readOptionalJsonObject(path.join(rootPath, 'exist.json'))
  return typeof exists?.version === 'string' && exists.version.length > 0 ? exists.version : undefined
}

export function resolvePointer(root: JsonSchema, fragment: string, ref: string): JsonSchema {
  if (fragment === '' || fragment === '#') {
    return root
  }
  if (!fragment.startsWith('#/')) {
    throw createToolError('unsupported-schema', `Unsupported schema fragment: ${ref}`)
  }

  let current: unknown = root
  for (const encodedPart of fragment.slice(2).split('/')) {
    const part = decodeURIComponent(encodedPart).replaceAll('~1', '/').replaceAll('~0', '~')
    if (typeof current !== 'object' || current === null || !(part in current)) {
      throw createToolError('missing-schema', `Schema fragment does not exist: ${ref}`)
    }
    current = (current as Record<string, unknown>)[part]
  }

  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    throw createToolError('unsupported-schema', `Schema fragment does not resolve to an object: ${ref}`)
  }
  return current as JsonSchema
}

