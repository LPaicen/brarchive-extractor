import { readFile } from 'node:fs/promises'
import { reportWarning } from '../diagnostics/index.js'
import { EMPTY_STRATEGY } from './strategy/index.js'
import type { ParsingStrategy, SchemaConfig, SchemaConfigOptions } from './types.js'
import { isRecord } from './values.js'
import { LATEST_SCHEMA_CONFIG_VERSION, readVersionedConfig } from './version/index.js'
import { readUserSchemaConfig, userSchemaConfigPath } from './storage.js'

export type { MinecraftDocumentType, ParsingStrategy, SchemaConfig, SchemaConfigOptions } from './types.js'
export { normalizePayload, normalizeTitle } from './values.js'
export { LATEST_SCHEMA_CONFIG_VERSION } from './version/index.js'

function emptyConfig(): SchemaConfig {
  return {
    version: LATEST_SCHEMA_CONFIG_VERSION,
    schemaDomains: new Map(),
    parsingStrategies: new Map(),
  }
}

export async function loadSchemaConfig(options: SchemaConfigOptions = {}): Promise<SchemaConfig> {
  const configPath = options.configPath ?? userSchemaConfigPath()
  let contents: string
  try {
    contents = options.configPath === undefined
      ? await readUserSchemaConfig(configPath)
      : await readFile(configPath, 'utf8')
    contents = contents.replace(/^\uFEFF/, '')
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return emptyConfig()
    reportWarning(`Unable to read configuration file ${JSON.stringify(configPath)}. The file was ignored.`)
    return emptyConfig()
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch {
    reportWarning(`Configuration file ${JSON.stringify(configPath)} is not valid JSON. The file was ignored.`)
    return emptyConfig()
  }
  if (!isRecord(parsed)) {
    reportWarning('Configuration must be a JSON object. The file was ignored.')
    return emptyConfig()
  }
  return readVersionedConfig(parsed, contents) ?? emptyConfig()
}

export function strategyForDomain(config: SchemaConfig, domain: string): ParsingStrategy {
  return config.parsingStrategies.get(domain) ?? EMPTY_STRATEGY
}
