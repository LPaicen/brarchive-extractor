import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { ToolError } from './errors.js'
import {
  documentIncludesFormatVersion,
  loadSchemaConfig,
  minecraftDocumentType,
  oneOfUsesVariantTag,
  preferredOneOfType,
  schemaTitleCandidates,
  type MinecraftDocumentType,
  type SchemaConfig,
  type SchemaConfigOptions,
} from './minecraft-documents.js'
import type { JsonSchema, ResolvedSchema, SchemaDocument } from './schema-types.js'

export type { JsonSchema, ResolvedSchema, SchemaDocument } from './schema-types.js'

export interface SchemaRegistryLoadOptions extends SchemaConfigOptions {}

interface SchemaDomainIndex {
  byId: Map<string, SchemaDocument>
  byFilePath: Map<string, SchemaDocument>
  byTitle: Map<string, SchemaDocument[]>
  byPayloadKey: Map<string, SchemaDocument[]>
}

function normalizeId(value: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    decoded = value
  }
  const slashes = decoded.replaceAll('\\', '/')
  return path.posix.normalize(slashes.startsWith('/') ? slashes : `/${slashes}`).toLocaleLowerCase('en-US')
}

function displayPath(value: string, filePath: string): string {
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

function normalizeTitle(value: string): string {
  return value.trim().replaceAll('%20', ' ').toLocaleLowerCase('en-US')
}

function filePathKey(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

function referencedFilePath(referencePart: string, currentFilePath: string): string | undefined {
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

function parseNumericVersion(value: string | undefined): number[] | undefined {
  if (value === undefined || !/^\d+(?:\.\d+)*$/.test(value)) {
    return undefined
  }
  return value.split('.').map(part => Number(part))
}

function uniqueDocuments(documents: SchemaDocument[]): SchemaDocument[] {
  const byId = new Map<string, SchemaDocument>()
  for (const document of documents) {
    if (!byId.has(document.id)) {
      byId.set(document.id, document)
    }
  }
  return [...byId.values()]
}

function compareVersions(left: number[], right: number[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

async function collectJsonFiles(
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

async function isDirectory(value: string): Promise<boolean> {
  try {
    return (await stat(value)).isDirectory()
  } catch {
    return false
  }
}

async function readOptionalJsonObject(filePath: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value = JSON.parse(await readFile(filePath, 'utf8')) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

async function readOptionalExportVersion(rootPath: string): Promise<string | undefined> {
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

function resolvePointer(root: JsonSchema, fragment: string, ref: string): JsonSchema {
  if (fragment === '' || fragment === '#') {
    return root
  }
  if (!fragment.startsWith('#/')) {
    throw new ToolError('unsupported-schema', `Unsupported schema fragment: ${ref}`)
  }

  let current: unknown = root
  for (const encodedPart of fragment.slice(2).split('/')) {
    const part = decodeURIComponent(encodedPart).replaceAll('~1', '/').replaceAll('~0', '~')
    if (typeof current !== 'object' || current === null || !(part in current)) {
      throw new ToolError('missing-schema', `Schema fragment does not exist: ${ref}`)
    }
    current = (current as Record<string, unknown>)[part]
  }

  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    throw new ToolError('unsupported-schema', `Schema fragment does not resolve to an object: ${ref}`)
  }
  return current as JsonSchema
}

export class SchemaRegistry {
  readonly rootPath: string
  readonly exportVersion?: string
  readonly documents: SchemaDocument[]
  readonly documentTypes: readonly MinecraftDocumentType[]
  readonly schemaConfig: SchemaConfig
  readonly #domains: Map<string, SchemaDomainIndex>

  private constructor(
    rootPath: string,
    exportVersion: string | undefined,
    documents: SchemaDocument[],
    schemaConfig: SchemaConfig,
  ) {
    this.rootPath = rootPath
    this.exportVersion = exportVersion
    this.documents = documents
    this.schemaConfig = schemaConfig
    this.documentTypes = schemaConfig.documentTypes
    this.#domains = new Map()

    for (const document of documents) {
      const domain = this.#domains.get(document.domain) ?? {
        byId: new Map<string, SchemaDocument>(),
        byFilePath: new Map<string, SchemaDocument>(),
        byTitle: new Map<string, SchemaDocument[]>(),
        byPayloadKey: new Map<string, SchemaDocument[]>(),
      }
      this.#domains.set(document.domain, domain)
      const existing = domain.byId.get(document.id)
      if (existing !== undefined) {
        throw new ToolError(
          'unsupported-schema',
          `Duplicate schema $id: ${document.displayPath} in domain ${JSON.stringify(document.domain)} (${existing.filePath} and ${document.filePath})`,
        )
      }
      domain.byId.set(document.id, document)
      domain.byFilePath.set(filePathKey(document.filePath), document)

      if (document.title !== undefined) {
        const key = normalizeTitle(document.title)
        const values = domain.byTitle.get(key) ?? []
        values.push(document)
        domain.byTitle.set(key, values)
      }
    }

    this.#indexEnvelopePayloadSchemas()
  }

  #addPayloadSchema(payloadKey: string, document: SchemaDocument): void {
    const domain = this.#domains.get(document.domain)!
    const key = normalizeTitle(payloadKey)
    const values = domain.byPayloadKey.get(key) ?? []
    values.push(document)
    domain.byPayloadKey.set(key, values)
  }

  #indexEnvelopePayloadSchemas(): void {
    for (const document of this.documents) {
      const properties = document.schema.properties
      if (properties === undefined || properties.format_version === undefined) {
        continue
      }

      for (const [payloadKey, payloadSchema] of Object.entries(properties)) {
        const isKnownPayload = this.minecraftDocumentType(payloadKey) !== undefined
        const isRequired = document.schema.required?.includes(payloadKey) ?? false
        if (payloadKey === 'format_version' || (!payloadKey.includes(':') && !isKnownPayload) || !isRequired) {
          continue
        }

        if (typeof payloadSchema.$ref === 'string') {
          const resolved = this.resolve(payloadSchema.$ref, document)
          this.#addPayloadSchema(payloadKey, {
            ...resolved.document,
            version: document.version ?? resolved.document.version,
            schema: resolved.schema,
          })
        } else {
          this.#addPayloadSchema(payloadKey, {
            ...document,
            title: payloadSchema.title ?? document.title,
            schema: payloadSchema,
          })
        }
      }
    }
  }

  static async load(
    schemaRoot: string,
    options: SchemaRegistryLoadOptions = {},
  ): Promise<SchemaRegistry> {
    const rootPath = path.resolve(schemaRoot)
    if (!(await isDirectory(rootPath))) {
      throw new ToolError('missing-schema', `Schema root is not a directory: ${rootPath}`)
    }

    const [exportVersion, schemaConfig] = await Promise.all([
      readOptionalExportVersion(rootPath),
      loadSchemaConfig(options),
    ])
    const standardSchemaDirectory = path.join(rootPath, 'metadata', 'json_schemas')
    const schemaDirectory = (await isDirectory(standardSchemaDirectory)) ? standardSchemaDirectory : rootPath

    const domainByDirectory = new Map<string, string>()
    for (const [domain, directories] of schemaConfig.schemaDomains) {
      for (const directory of directories) {
        domainByDirectory.set(directory, domain)
      }
    }
    const topLevelDirectories = schemaConfig.schemaDomains.has('*')
      ? new Set(domainByDirectory.keys())
      : undefined
    const optionalMetadataFiles = new Set(
      ['exist.json', 'contents.json', 'export-report.json'].map(fileName =>
        path.join(rootPath, fileName).toLocaleLowerCase('en-US'),
      ),
    )
    const files = (await collectJsonFiles(schemaDirectory, topLevelDirectories)).filter(
      filePath => !optionalMetadataFiles.has(filePath.toLocaleLowerCase('en-US')),
    )
    const documents: SchemaDocument[] = []
    for (const filePath of files) {
      let schema: JsonSchema
      try {
        schema = JSON.parse(await readFile(filePath, 'utf8')) as JsonSchema
      } catch (error) {
        throw new ToolError('missing-schema', `Unable to parse schema file: ${filePath}`, { cause: error })
      }
      if (typeof schema.$id !== 'string') {
        continue
      }
      const relativePath = path.relative(schemaDirectory, filePath)
      const directory = path.dirname(relativePath).split(path.sep)[0]!.toLocaleLowerCase('en-US')
      documents.push({
        filePath,
        domain: domainByDirectory.get(directory) ?? '*',
        id: normalizeId(schema.$id),
        displayPath: displayPath(schema.$id, filePath),
        title: typeof schema.title === 'string' ? schema.title : undefined,
        version: typeof schema['x-format-version'] === 'string' ? schema['x-format-version'] : undefined,
        schema,
      })
    }

    if (documents.length === 0) {
      throw new ToolError('missing-schema', `No schemas with $id were found under schema root: ${rootPath}`)
    }
    return new SchemaRegistry(rootPath, exportVersion, documents, schemaConfig)
  }

  minecraftDocumentType(payloadKey: string): MinecraftDocumentType | undefined {
    return minecraftDocumentType(this.documentTypes, payloadKey)
  }

  documentIncludesFormatVersion(payloadKey: string): boolean {
    return documentIncludesFormatVersion(this.documentTypes, payloadKey)
  }

  oneOfUsesVariantTag(title: string): boolean {
    return oneOfUsesVariantTag(this.schemaConfig, title)
  }

  preferredOneOfType(title: string): string | undefined {
    return preferredOneOfType(this.schemaConfig, title)
  }

  selectRoot(payloadKey: string, mcbFormatVersion: string): SchemaDocument {
    const normalizedPayloadKey = normalizeTitle(payloadKey)
    const titles = schemaTitleCandidates(this.documentTypes, payloadKey)
    const configuredTitles = this.minecraftDocumentType(payloadKey)?.schemaTitles ?? []
    const candidates: SchemaDocument[] = []
    for (const domain of this.#domains.values()) {
      const envelopeCandidates = domain.byPayloadKey.get(normalizedPayloadKey) ?? []
      const titleCandidates = titles.flatMap(title => domain.byTitle.get(normalizeTitle(title)) ?? [])
      const configuredCandidates = configuredTitles.flatMap(
        title => domain.byTitle.get(normalizeTitle(title)) ?? [],
      )
      candidates.push(...uniqueDocuments(
        envelopeCandidates.length > 0
          ? [...envelopeCandidates, ...configuredCandidates]
          : configuredTitles.length > 0
            ? configuredCandidates
            : titleCandidates,
      ))
    }
    if (candidates.length === 0) {
      throw new ToolError('missing-schema', `No root schema found for payload key ${JSON.stringify(payloadKey)}`)
    }

    const domains = new Set(candidates.map(document => document.domain))
    if (domains.size > 1) {
      throw new ToolError(
        'unsupported-schema',
        `Root schema for payload key ${JSON.stringify(payloadKey)} is ambiguous across schema domains: ${[...domains].map(domain => JSON.stringify(domain)).join(', ')}`,
      )
    }

    const target = parseNumericVersion(mcbFormatVersion)
    if (target === undefined) {
      const normalizedVersion = mcbFormatVersion.trim().toLocaleLowerCase('en-US')
      const exactCandidate = candidates.find(
        document => document.version?.trim().toLocaleLowerCase('en-US') === normalizedVersion,
      )
      if (exactCandidate !== undefined) {
        return exactCandidate
      }
      throw new ToolError(
        'missing-schema',
        `No root schema found for payload key ${JSON.stringify(payloadKey)} and format version ${JSON.stringify(mcbFormatVersion)}`,
      )
    }

    const numericCandidates = candidates
      .map(document => ({ document, version: parseNumericVersion(document.version) }))
      .filter((item): item is { document: SchemaDocument; version: number[] } => item.version !== undefined)

    if (numericCandidates.length > 0) {
      const compatible = numericCandidates.filter(item => compareVersions(item.version, target) <= 0)
      const pool = compatible.length > 0 ? compatible : numericCandidates
      pool.sort((left, right) => compareVersions(right.version, left.version))
      return pool[0]!.document
    }

    return candidates[0]!
  }

  resolve(ref: string, currentDocument: SchemaDocument): ResolvedSchema {
    const hashIndex = ref.indexOf('#')
    const referencePart = hashIndex >= 0 ? ref.slice(0, hashIndex) : ref
    const fragment = hashIndex >= 0 ? ref.slice(hashIndex) : ''
    let document = currentDocument

    if (referencePart !== '') {
      const domain = this.#domains.get(currentDocument.domain)
      const base = path.posix.dirname(currentDocument.id)
      const id = normalizeId(referencePart.startsWith('/') ? referencePart : path.posix.join(base, referencePart))
      let found = domain?.byId.get(id)
      if (found === undefined) {
        const physicalPath = referencedFilePath(referencePart, currentDocument.filePath)
        found = physicalPath === undefined ? undefined : domain?.byFilePath.get(filePathKey(physicalPath))
      }
      if (found === undefined) {
        throw new ToolError(
          'missing-schema',
          `Referenced schema does not exist: ${ref} (from ${currentDocument.displayPath}, domain ${JSON.stringify(currentDocument.domain)})`,
        )
      }
      document = found
    }

    return { document, schema: resolvePointer(document.schema, fragment, ref) }
  }
}
