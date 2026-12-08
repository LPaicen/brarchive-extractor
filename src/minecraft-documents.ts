import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { visit } from 'jsonc-parser'

import { ToolError } from './errors.js'

export interface MinecraftDocumentType {
  payloadKey: string
  schemaTitles: readonly string[]
  includesFormatVersion?: boolean
}

export interface SchemaConfig {
  schemaDomains: ReadonlyMap<string, readonly string[]>
  documentTypes: readonly MinecraftDocumentType[]
  taggedVariantTitlesWithoutOrdinals: ReadonlySet<string>
  preferredOneOfTypes: ReadonlyMap<string, string>
}

export interface SchemaConfigOptions {
  configPath?: string
}

const DEFAULT_CONFIG_PATH = fileURLToPath(
  new URL('../schema-config.json', import.meta.url),
)

function normalizePayloadKey(value: string): string {
  return value.trim().toLocaleLowerCase('en-US')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function normalizeSchemaTitle(value: string): string {
  return value.trim().replaceAll('%20', ' ').toLocaleLowerCase('en-US')
}

function parseSchemaDomains(value: unknown, contents: string): ReadonlyMap<string, readonly string[]> {
  if (value === undefined) {
    return new Map()
  }
  if (!isRecord(value)) {
    throw new ToolError('invalid-option', 'Schema configuration schemaDomains must be an object.')
  }

  const names = new Set<string>()
  visit(contents, {
    onObjectProperty(name, _offset, _length, _line, _character, getPath) {
      const propertyPath = getPath()
      if (propertyPath.length === 1 && propertyPath[0] === 'schemaDomains') {
        const domain = name.trim()
        if (names.has(domain)) {
          throw new ToolError(
            'invalid-option',
            `Schema configuration schemaDomains contains a duplicate domain name: ${JSON.stringify(domain)}`,
          )
        }
        names.add(domain)
      }
    },
  })

  const domains = new Map<string, readonly string[]>()
  const assignedDirectories = new Set<string>()
  for (const [name, directories] of Object.entries(value)) {
    const domain = name.trim()
    if (domain === '' || !isStringArray(directories)) {
      throw new ToolError(
        'invalid-option',
        `Schema configuration schemaDomains entry ${JSON.stringify(name)} must have a non-empty name and a directory string array.`,
      )
    }

    const normalizedDirectories: string[] = []
    for (const directory of directories) {
      const normalized = directory.trim().toLocaleLowerCase('en-US')
      if (normalized === '' || normalized === '.' || normalized === '..' || /[/\\]/.test(normalized)) {
        throw new ToolError(
          'invalid-option',
          `Schema configuration schemaDomains directory must be a top-level directory name: ${JSON.stringify(directory)}`,
        )
      }
      if (assignedDirectories.has(normalized)) {
        throw new ToolError(
          'invalid-option',
          `Schema configuration schemaDomains assigns a directory more than once: ${directory}`,
        )
      }
      assignedDirectories.add(normalized)
      normalizedDirectories.push(normalized)
    }
    domains.set(domain, normalizedDirectories)
  }
  return domains
}

function parseDocumentType(value: unknown, index: number): MinecraftDocumentType {
  if (!isRecord(value) || typeof value.payloadKey !== 'string' || value.payloadKey.trim() === '') {
    throw new ToolError(
      'invalid-option',
      `Schema configuration documentTypes entry ${index} must have a non-empty string payloadKey.`,
    )
  }

  if (!isStringArray(value.schemaTitles)) {
    throw new ToolError(
      'invalid-option',
      `Schema configuration documentTypes entry ${index} must have a schemaTitles string array.`,
    )
  }

  if (
    value.includesFormatVersion !== undefined &&
    typeof value.includesFormatVersion !== 'boolean'
  ) {
    throw new ToolError(
      'invalid-option',
      `Schema configuration documentTypes entry ${index} has an invalid includesFormatVersion value.`,
    )
  }

  return {
    payloadKey: value.payloadKey,
    schemaTitles: value.schemaTitles,
    ...(value.includesFormatVersion === undefined
      ? {}
      : { includesFormatVersion: value.includesFormatVersion }),
  }
}

function parseTaggedVariantTitles(value: unknown): ReadonlySet<string> {
  if (!isStringArray(value)) {
    throw new ToolError(
      'invalid-option',
      'Schema configuration taggedVariantTitlesWithoutOrdinals must be a string array.',
    )
  }

  const titles = new Set<string>()
  for (const title of value) {
    const normalized = normalizeSchemaTitle(title)
    if (normalized === '') {
      throw new ToolError(
        'invalid-option',
        'Schema configuration taggedVariantTitlesWithoutOrdinals cannot contain an empty title.',
      )
    }
    if (titles.has(normalized)) {
      throw new ToolError(
        'invalid-option',
        `Schema configuration contains a duplicate tagged variant title: ${title}`,
      )
    }
    titles.add(normalized)
  }
  return titles
}

function parsePreferredOneOfTypes(value: unknown): ReadonlyMap<string, string> {
  if (!Array.isArray(value)) {
    throw new ToolError(
      'invalid-option',
      'Schema configuration preferredOneOfTypes must be an array.',
    )
  }

  const preferredTypes = new Map<string, string>()
  for (const [index, entry] of value.entries()) {
    if (
      !isRecord(entry) ||
      typeof entry.schemaTitle !== 'string' ||
      entry.schemaTitle.trim() === ''
    ) {
      throw new ToolError(
        'invalid-option',
        `Schema configuration preferredOneOfTypes entry ${index} must have a non-empty string schemaTitle.`,
      )
    }
    if (typeof entry.preferredType !== 'string' || entry.preferredType.trim() === '') {
      throw new ToolError(
        'invalid-option',
        `Schema configuration preferredOneOfTypes entry ${index} must have a non-empty string preferredType.`,
      )
    }

    const normalized = normalizeSchemaTitle(entry.schemaTitle)
    if (preferredTypes.has(normalized)) {
      throw new ToolError(
        'invalid-option',
        `Schema configuration contains a duplicate preferred oneOf title: ${entry.schemaTitle}`,
      )
    }
    preferredTypes.set(normalized, entry.preferredType.trim().toLocaleLowerCase('en-US'))
  }
  return preferredTypes
}

export async function loadSchemaConfig(
  options: SchemaConfigOptions = {},
): Promise<SchemaConfig> {
  const configPath = options.configPath ?? DEFAULT_CONFIG_PATH
  let contents: string

  try {
    contents = await readFile(configPath, 'utf8')
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return {
        schemaDomains: new Map(),
        documentTypes: [],
        taggedVariantTitlesWithoutOrdinals: new Set(),
        preferredOneOfTypes: new Map(),
      }
    }

    throw new ToolError(
      'invalid-option',
      `Unable to read schema configuration: ${configPath}`,
      { cause: error },
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch (error) {
    throw new ToolError(
      'invalid-option',
      `Schema configuration is not valid JSON: ${configPath}`,
      { cause: error },
    )
  }

  if (!isRecord(parsed)) {
    throw new ToolError(
      'invalid-option',
      `Schema configuration must be a JSON object: ${configPath}`,
    )
  }

  if (!Array.isArray(parsed.documentTypes)) {
    throw new ToolError(
      'invalid-option',
      'Schema configuration documentTypes must be an array.',
    )
  }

  const documentTypes = parsed.documentTypes.map(parseDocumentType)
  const payloadKeys = new Set<string>()
  for (const documentType of documentTypes) {
    const payloadKey = normalizePayloadKey(documentType.payloadKey)
    if (payloadKeys.has(payloadKey)) {
      throw new ToolError(
        'invalid-option',
        `Schema configuration documentTypes contains a duplicate payloadKey: ${documentType.payloadKey}`,
      )
    }
    payloadKeys.add(payloadKey)
  }

  return {
    schemaDomains: parseSchemaDomains(parsed.schemaDomains, contents),
    documentTypes,
    taggedVariantTitlesWithoutOrdinals: parseTaggedVariantTitles(
      parsed.taggedVariantTitlesWithoutOrdinals,
    ),
    preferredOneOfTypes: parsePreferredOneOfTypes(parsed.preferredOneOfTypes),
  }
}

export async function loadMinecraftDocumentTypes(
  options: SchemaConfigOptions = {},
): Promise<readonly MinecraftDocumentType[]> {
  return (await loadSchemaConfig(options)).documentTypes
}

export function oneOfUsesVariantTag(config: SchemaConfig, title: string): boolean {
  return config.taggedVariantTitlesWithoutOrdinals.has(normalizeSchemaTitle(title))
}

export function preferredOneOfType(config: SchemaConfig, title: string): string | undefined {
  return config.preferredOneOfTypes.get(normalizeSchemaTitle(title))
}

export function minecraftDocumentType(
  documentTypes: readonly MinecraftDocumentType[],
  payloadKey: string,
): MinecraftDocumentType | undefined {
  const normalized = normalizePayloadKey(payloadKey)
  return documentTypes.find((entry) => normalizePayloadKey(entry.payloadKey) === normalized)
}

export function schemaTitleCandidates(
  documentTypes: readonly MinecraftDocumentType[],
  payloadKey: string,
): string[] {
  const normalized = normalizePayloadKey(payloadKey)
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
