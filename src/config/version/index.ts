import { reportWarning } from '../../diagnostics/index.js'
import type { SchemaConfig } from '../types.js'
import type { JsonObject } from '../values.js'
import { isLegacyConfig, legacyFormat } from './legacy.js'
import { ConfigVersionRegistry, isConfigVersion } from './registry.js'
import { version100Format } from './v1.0.0.js'
import { version101Format } from './v1.0.1.js'

export { compareConfigVersions } from './registry.js'

const versions = new ConfigVersionRegistry([legacyFormat, version100Format, version101Format])
export const LATEST_SCHEMA_CONFIG_VERSION = versions.latestVersion

export function readVersionedConfig(value: JsonObject, contents: string): SchemaConfig | undefined {
  let version = value.version
  if (!Object.hasOwn(value, 'version') && isLegacyConfig(value)) version = 'legacy'
  if (!isConfigVersion(version)) {
    reportWarning('Configuration has a missing or invalid version. The file was ignored.')
    return undefined
  }
  return versions.readAndUpgrade(version, value, contents)
}
