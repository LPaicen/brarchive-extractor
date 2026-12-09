import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { reportWarning } from '../diagnostics/index.js'
import { parseSchemaDomains } from './domains.js'
import { EMPTY_STRATEGY, parseStrategy } from './strategies.js'
import type { ParsingStrategy, SchemaConfig, SchemaConfigOptions } from './types.js'
import { isRecord, type JsonObject } from './values.js'
import {
  isConfigVersion,
  isLegacyConfig,
  isSupportedConfigVersion,
  LATEST_SCHEMA_CONFIG_VERSION,
  upgradeConfig,
} from './versions.js'

export type { MinecraftDocumentType, ParsingStrategy, SchemaConfig, SchemaConfigOptions } from './types.js'
export { normalizePayload, normalizeTitle } from './values.js'
export { LATEST_SCHEMA_CONFIG_VERSION } from './versions.js'

const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../../schema-config.json', import.meta.url))

function completeConfig(
  schemaDomains: ReadonlyMap<string, readonly string[]>,
  parsingStrategies: ReadonlyMap<string, ParsingStrategy>,
): SchemaConfig {
  return {
    version: LATEST_SCHEMA_CONFIG_VERSION,
    schemaDomains,
    parsingStrategies,
  }
}

function emptyConfig(): SchemaConfig {
  return completeConfig(new Map(), new Map())
}

function parseConfig(value: JsonObject, contents: string): SchemaConfig {
  let version = value.version
  if (!Object.hasOwn(value, 'version') && isLegacyConfig(value)) version = 'legacy'
  if (!isConfigVersion(version)) {
    reportWarning('Configuration has a missing or invalid version. The file was ignored.')
    return emptyConfig()
  }
  if (!isSupportedConfigVersion(version)) {
    reportWarning(`Configuration version ${JSON.stringify(version)} is unsupported. The file was ignored.`)
    return emptyConfig()
  }
  if (version === 'legacy') {
    const { version: _version, ...legacy } = value
    if (!isLegacyConfig(legacy)) {
      reportWarning('Legacy configuration contains unsupported top-level fields. The file was ignored.')
      return emptyConfig()
    }
  }
  const current = upgradeConfig(value, version)
  const missing = ['version', 'schemaDomains', 'parsingStrategies'].filter(key => !Object.hasOwn(current, key))
  if (missing.length > 0) {
    reportWarning(`Configuration is missing required fields ${missing.join(', ')}. The file was ignored.`)
    return emptyConfig()
  }
  if (!isRecord(current.schemaDomains) || !isRecord(current.parsingStrategies)) {
    reportWarning('schemaDomains and parsingStrategies must be objects. The file was ignored.')
    return emptyConfig()
  }
  for (const field of Object.keys(current)) {
    if (!['version', 'schemaDomains', 'parsingStrategies'].includes(field)) {
      reportWarning(`Unknown top-level configuration field ${JSON.stringify(field)} was ignored.`)
    }
  }
  const schemaDomains = parseSchemaDomains(current.schemaDomains, contents)
  const parsingStrategies = new Map<string, ParsingStrategy>()
  for (const [domain, strategy] of Object.entries(current.parsingStrategies)) {
    if (domain !== '*' && !schemaDomains.has(domain)) {
      reportWarning(`parsingStrategies refers to unknown schema domain ID ${JSON.stringify(domain)}. The strategy was ignored.`)
      continue
    }
    if (!isRecord(strategy)) {
      reportWarning(`parsingStrategies entry ${JSON.stringify(domain)} must be an object. It was ignored.`)
      continue
    }
    parsingStrategies.set(domain, parseStrategy(strategy, domain))
  }
  return completeConfig(schemaDomains, parsingStrategies)
}

export async function loadSchemaConfig(options: SchemaConfigOptions = {}): Promise<SchemaConfig> {
  const configPath = options.configPath ?? DEFAULT_CONFIG_PATH
  let contents: string
  try {
    contents = (await readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')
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
  return parseConfig(parsed, contents)
}

export function strategyForDomain(config: SchemaConfig, domain: string): ParsingStrategy {
  return config.parsingStrategies.get(domain) ?? EMPTY_STRATEGY
}
