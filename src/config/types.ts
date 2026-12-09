export interface MinecraftDocumentType {
  payloadKey: string
  schemaTitles: readonly string[]
  includesFormatVersion?: boolean
}

export interface ParsingStrategy {
  documentTypes: readonly MinecraftDocumentType[]
  taggedVariantTitlesWithoutOrdinals: ReadonlySet<string>
  preferredOneOfTypes: ReadonlyMap<string, string>
}

export interface SchemaConfig {
  version: string
  schemaDomains: ReadonlyMap<string, readonly string[]>
  parsingStrategies: ReadonlyMap<string, ParsingStrategy>
}

export interface SchemaConfigOptions {
  configPath?: string
}

