import assert from 'node:assert/strict'
import test from 'node:test'
import type { SchemaConfig } from '../../src/config/types.js'
import { ConfigVersionRegistry, compareConfigVersions, type ConfigFormat } from '../../src/config/version/registry.js'

function emptyConfig(version: string): SchemaConfig {
  return { version, schemaDomains: new Map(), parsingStrategies: new Map() }
}

test('Configuration version registry reads the source format before running an extensible migration chain', () => {
  const reads: string[] = []
  const migrations: string[] = []
  const versions = Array.from({ length: 25 }, (_, index) => `2.0.${index}`)
  const formats: ConfigFormat[] = versions.map((version, index) => ({
    version,
    read() {
      reads.push(version)
      return emptyConfig(version)
    },
    ...(index === versions.length - 1 ? {} : { migration: {
      toVersion: versions[index + 1]!,
      apply(config: SchemaConfig) {
        migrations.push(version)
        return { ...config, schemaDomains: new Map(config.schemaDomains).set(version, []) }
      },
    } }),
  }))
  const registry = new ConfigVersionRegistry(formats.reverse())
  assert.equal(registry.latestVersion, '2.0.24')
  const upgraded = registry.readAndUpgrade('2.0.0', {}, '')!
  assert.deepEqual(reads, ['2.0.0'])
  assert.deepEqual(migrations, versions.slice(0, -1))
  assert.equal(upgraded.version, '2.0.24')
  assert.equal(upgraded.schemaDomains.size, 24)
  assert.deepEqual([...upgraded.schemaDomains.keys()], versions.slice(0, -1))
})

test('Configuration version registry validates registrations and stops when the source reader rejects a file', () => {
  const latest: ConfigFormat = { version: '1.0.0', read: () => emptyConfig('1.0.0') }
  const invalidRegistrations: ConfigFormat[][] = [
    [],
    [latest, latest],
    [{ ...latest, version: 'invalid' }],
    [{ ...latest, version: 'legacy' }, latest],
    [{ ...latest, version: 'legacy', migration: { toVersion: '0.0.0', apply: config => config } }, latest],
    [{ ...latest, migration: { toVersion: '1.0.0', apply: config => config } }],
  ]
  for (const formats of invalidRegistrations) {
    assert.throws(() => new ConfigVersionRegistry(formats), /configuration|Configuration/)
  }
  let migrated = false
  const registry = new ConfigVersionRegistry([latest, {
    version: 'legacy',
    read: () => undefined,
    migration: { toVersion: '1.0.0', apply(config) { migrated = true; return config } },
  }])
  assert.equal(registry.readAndUpgrade('legacy', {}, ''), undefined)
  assert.equal(migrated, false)
  assert.ok(compareConfigVersions('legacy', '0.0.0') < 0)
  assert.ok(compareConfigVersions('9007199254740993.0.0', '9007199254740992.0.0') > 0)
})
