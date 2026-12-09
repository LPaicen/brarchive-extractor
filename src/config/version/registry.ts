import { createToolError, reportWarning } from '../../diagnostics/index.js'
import type { SchemaConfig } from '../types.js'
import type { JsonObject } from '../values.js'

export interface ConfigFormat {
  version: string
  read(value: JsonObject, contents: string): SchemaConfig | undefined
  migration?: {
    toVersion: string
    apply(config: SchemaConfig): SchemaConfig
  }
}

export function isConfigVersion(value: unknown): value is string {
  return typeof value === 'string' && (value === 'legacy' || /^\d+\.\d+\.\d+$/.test(value))
}

export function compareConfigVersions(left: string, right: string): number {
  if (left === right) return 0
  if (left === 'legacy') return -1
  if (right === 'legacy') return 1
  const leftParts = left.split('.').map(BigInt)
  const rightParts = right.split('.').map(BigInt)
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index]! < rightParts[index]!) return -1
    if (leftParts[index]! > rightParts[index]!) return 1
  }
  return 0
}

export class ConfigVersionRegistry {
  readonly latestVersion: string
  readonly #formats = new Map<string, ConfigFormat>()

  constructor(formats: readonly ConfigFormat[]) {
    for (const format of formats) {
      if (!isConfigVersion(format.version) || this.#formats.has(format.version)) {
        throw createToolError('invalid-option', `Invalid or duplicate registered configuration version ${JSON.stringify(format.version)}`)
      }
      this.#formats.set(format.version, format)
    }
    const latestVersion = [...this.#formats.keys()].sort(compareConfigVersions).at(-1)
    if (latestVersion === undefined) throw createToolError('invalid-option', 'No configuration formats are registered')
    this.latestVersion = latestVersion
    for (const format of formats) {
      if (format.version === latestVersion && format.migration === undefined) continue
      const migration = format.migration
      if (migration === undefined || !this.#formats.has(migration.toVersion) ||
        compareConfigVersions(format.version, migration.toVersion) >= 0) {
        throw createToolError('invalid-option', `Configuration version ${format.version} needs a migration to a registered newer version`)
      }
    }
  }

  readAndUpgrade(version: string, value: JsonObject, contents: string): SchemaConfig | undefined {
    let format = this.#formats.get(version)
    if (format === undefined) {
      reportWarning(`Configuration version ${JSON.stringify(version)} is unsupported. The file was ignored.`)
      return undefined
    }
    let config = format.read(value, contents)
    if (config === undefined) return undefined
    // Every registered step advances to a newer version, so the chain terminates at the latest reader.
    while (format.migration !== undefined) {
      const migration: NonNullable<ConfigFormat['migration']> = format.migration
      config = { ...migration.apply(config), version: migration.toVersion }
      format = this.#formats.get(migration.toVersion)!
    }
    return config
  }
}
