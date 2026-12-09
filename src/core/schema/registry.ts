import { createToolError } from '../../diagnostics/index.js'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  documentIncludesFormatVersion,
  minecraftDocumentType,
  oneOfUsesVariantTag,
  preferredOneOfType,
  schemaTitleCandidates,
  type MinecraftDocumentType,
  type ParsingStrategy,
} from './documents.js'
import { loadSchemaConfig, strategyForDomain } from '../../config/schema-config.js'
import type { SchemaConfig, SchemaConfigOptions } from '../../config/types.js'
import type { JsonSchema, ResolvedSchema, SchemaDocument } from './types.js'
import { ArrayLengthStrategies } from './array-length.js'
import {
  normalizeId,
  displayPath,
  normalizeTitle,
  filePathKey,
  referencedFilePath,
  parseNumericVersion,
  uniqueDocuments,
  compareVersions,
  collectJsonFiles,
  isDirectory,
  readOptionalExportVersion,
  resolvePointer,
} from './loading.js'

export type { JsonSchema, ResolvedSchema, SchemaDocument } from './types.js'

export interface SchemaRegistryLoadOptions extends SchemaConfigOptions {}

interface SchemaDomainIndex {
  byId: Map<string, SchemaDocument>
  byFilePath: Map<string, SchemaDocument>
  byTitle: Map<string, SchemaDocument[]>
  byPayloadKey: Map<string, SchemaDocument[]>
}

export class SchemaRegistry {
  readonly rootPath: string
  readonly exportVersion?: string
  readonly documents: SchemaDocument[]
  readonly documentTypes: readonly MinecraftDocumentType[]
  readonly schemaConfig: SchemaConfig
  readonly #domains: Map<string, SchemaDomainIndex>
  readonly #arrayLengths: ArrayLengthStrategies
  readonly #entryAncestry = new WeakMap<SchemaDocument, readonly JsonSchema[]>()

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
    this.documentTypes = [...new Map(
      [...schemaConfig.parsingStrategies.values()]
        .flatMap(strategy => strategy.documentTypes)
        .map(documentType => [documentType.payloadKey.toLocaleLowerCase('en-US'), documentType]),
    ).values()]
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
        throw createToolError(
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

    this.#arrayLengths = new ArrayLengthStrategies(documents, schemaConfig, (ref, document) => this.resolve(ref, document))
    this.#indexEnvelopePayloadSchemas()
  }

  #addPayloadSchema(payloadKey: string, document: SchemaDocument, ancestry: readonly JsonSchema[] = []): void {
    this.#entryAncestry.set(document, ancestry)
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
        const isKnownPayload = this.minecraftDocumentType(payloadKey, document.domain) !== undefined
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
          }, [document.schema, payloadSchema])
        } else {
          this.#addPayloadSchema(payloadKey, {
            ...document,
            title: payloadSchema.title ?? document.title,
            schema: payloadSchema,
          }, [document.schema])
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
      throw createToolError('missing-schema', `Schema root is not a directory: ${rootPath}`)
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
        throw createToolError('missing-schema', `Unable to parse schema file: ${filePath}`, { cause: error })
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
      throw createToolError('missing-schema', `No schemas with $id were found under schema root: ${rootPath}`)
    }
    return new SchemaRegistry(rootPath, exportVersion, documents, schemaConfig)
  }

  parsingStrategy(domain: string): ParsingStrategy {
    return strategyForDomain(this.schemaConfig, domain)
  }

  schemaAncestry(document: SchemaDocument): readonly JsonSchema[] {
    return this.#entryAncestry.get(document) ?? []
  }

  arrayReadsLength(ancestry: readonly JsonSchema[]): boolean {
    return this.#arrayLengths.readsLength(ancestry)
  }

  minecraftDocumentType(payloadKey: string, domain = '*'): MinecraftDocumentType | undefined {
    return minecraftDocumentType(this.parsingStrategy(domain).documentTypes, payloadKey)
  }

  documentIncludesFormatVersion(payloadKey: string, domain = '*'): boolean {
    return documentIncludesFormatVersion(this.parsingStrategy(domain).documentTypes, payloadKey)
  }

  oneOfUsesVariantTag(title: string, domain = '*'): boolean {
    return oneOfUsesVariantTag(this.parsingStrategy(domain), title)
  }

  preferredOneOfType(title: string, domain = '*'): string | undefined {
    return preferredOneOfType(this.parsingStrategy(domain), title)
  }

  selectRoot(payloadKey: string, mcbFormatVersion: string): SchemaDocument {
    const normalizedPayloadKey = normalizeTitle(payloadKey)
    const candidates: SchemaDocument[] = []
    for (const [domainName, domain] of this.#domains) {
      const documentTypes = this.parsingStrategy(domainName).documentTypes
      const titles = schemaTitleCandidates(documentTypes, payloadKey)
      const configuredTitles = this.minecraftDocumentType(payloadKey, domainName)?.schemaTitles ?? []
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
      throw createToolError('missing-schema', `No root schema found for payload key ${JSON.stringify(payloadKey)}`)
    }

    const domains = new Set(candidates.map(document => document.domain))
    if (domains.size > 1) {
      throw createToolError(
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
      throw createToolError(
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
        throw createToolError(
          'missing-schema',
          `Referenced schema does not exist: ${ref} (from ${currentDocument.displayPath}, domain ${JSON.stringify(currentDocument.domain)})`,
        )
      }
      document = found
    }

    return { document, schema: resolvePointer(document.schema, fragment, ref) }
  }
}
