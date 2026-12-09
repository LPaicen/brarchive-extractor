export interface MinecraftDocumentType {
  payloadKey: string
  schemaTitles: readonly string[]
  includesFormatVersion?: boolean
}

export interface ParsingStrategy {
  documentTypes: readonly MinecraftDocumentType[]
  taggedVariantTitlesWithoutOrdinals: ReadonlySet<string>
  preferredOneOfTypes: ReadonlyMap<string, string>
  arraysWithLength: readonly ArrayLengthRule[]
}

export interface ArrayLengthPath {
  path: string
  // Validate against the selected schema so non-oneOf locations can ignore this field.
  index?: unknown
}

export interface ArrayLengthRule {
  schemaId: string
  arrays: readonly ArrayLengthPath[]
}

export interface SchemaConfig {
  version: string
  schemaDomains: ReadonlyMap<string, readonly string[]>
  parsingStrategies: ReadonlyMap<string, ParsingStrategy>
}

export interface SchemaConfigOptions {
  configPath?: string
}

