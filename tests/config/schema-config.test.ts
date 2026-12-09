import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadSchemaConfig, strategyForDomain } from '../../src/config/schema-config.js'
import { LATEST_SCHEMA_CONFIG_VERSION, compareConfigVersions } from '../../src/config/version/index.js'

test('Minecraft document catalog covers the symbolized MinecraftDocumentInput payload keys', async () => {
  const config = await loadSchemaConfig()
  const minecraftStrategy = strategyForDomain(config, 'minecraft')
  const documentTypes = minecraftStrategy.documentTypes
  const payloadKeys = documentTypes.map(document => document.payloadKey)
  assert.equal(new Set(payloadKeys).size, payloadKeys.length)
  for (const expected of [
    'minecraft:block_culling_rules',
    'minecraft:camera_custom_splines',
    'minecraft:crafting_items_catalog',
    'minecraft:processor_list',
    'minecraft:template_pool',
    'minecraft:structure_set',
  ]) {
    assert.ok(payloadKeys.includes(expected), `Missing document payload key ${expected}`)
  }
  assert.equal(minecraftStrategy.taggedVariantTitlesWithoutOrdinals.has('particle_curve'), true)
  assert.equal(minecraftStrategy.preferredOneOfTypes.get('color_expr'), 'array')
  assert.deepEqual(config.schemaDomains.get('minecraft'), ['client', 'client_server', 'server'])
  assert.deepEqual(config.schemaDomains.get('protocol'), ['protocol'])
  assert.deepEqual(config.schemaDomains.get('editor_studio_bridge'), ['editor_studio_bridge'])
})

test('Schema configuration validates versions, upgrades legacy and isolates domain strategies', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-config-'))
  const configPath = path.join(root, 'schema-config.json')
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => warnings.push(values.join(' '))
  const readConfig = async (value: unknown) => {
    await writeFile(configPath, JSON.stringify(value))
    return loadSchemaConfig({ configPath })
  }
  try {
    assert.ok(compareConfigVersions('legacy', '0.0.0') < 0)
    assert.ok(compareConfigVersions('1.0.9', '1.0.10') < 0)
    const base = { version: '1.0.0', schemaDomains: { shared: ['client'] }, parsingStrategies: { shared: {} } }
    for (const field of ['version', 'schemaDomains', 'parsingStrategies']) {
      const value: Record<string, unknown> = { ...base }
      delete value[field]
      assert.equal((await readConfig(value)).schemaDomains.size, 0)
    }
    for (const version of ['0.0.0', '1.0.2', '2.0.0', '1.0', 100, null, 'bogus']) {
      assert.equal((await readConfig({ ...base, version })).schemaDomains.size, 0)
    }
    for (const value of [{}, { schemaDomains: {} }, { version: 'legacy' }]) {
      assert.equal((await readConfig(value)).version, LATEST_SCHEMA_CONFIG_VERSION)
    }
    const legacy = {
      schemaDomains: { shared: ['client'] },
      documentTypes: [{ payloadKey: 'legacy_document', schemaTitles: ['Legacy Document'] }],
      taggedVariantTitlesWithoutOrdinals: ['legacy_union'],
      preferredOneOfTypes: [{ schemaTitle: 'legacy_union', preferredType: 'array' }],
    }
    for (const value of [legacy, { ...legacy, version: 'legacy' }]) {
      const upgraded = await readConfig(value)
      assert.equal(upgraded.version, LATEST_SCHEMA_CONFIG_VERSION)
      assert.equal(strategyForDomain(upgraded, 'shared').documentTypes[0]?.payloadKey, 'legacy_document')
      assert.equal(strategyForDomain(upgraded, '*').documentTypes[0]?.payloadKey, 'legacy_document')
    }
    const scoped = await readConfig({ ...base, parsingStrategies: {
      shared: { documentTypes: [{ payloadKey: 'valid', schemaTitles: [] }, { payloadKey: 1 }], preferredOneOfTypes: false },
      '*': { taggedVariantTitlesWithoutOrdinals: ['wildcard'] },
      unknown: { taggedVariantTitlesWithoutOrdinals: ['unknown'] },
    } })
    assert.equal(strategyForDomain(scoped, 'shared').documentTypes.length, 1)
    assert.equal(strategyForDomain(scoped, 'shared').taggedVariantTitlesWithoutOrdinals.size, 0)
    assert.ok(strategyForDomain(scoped, '*').taggedVariantTitlesWithoutOrdinals.has('wildcard'))
    assert.equal(scoped.parsingStrategies.has('unknown'), false)
    assert.equal((await readConfig({ ...legacy, extra: true })).schemaDomains.size, 0)
    for (const properties of [
      '"protocol": ["protocol"], "protocol": ["editor_studio_bridge"]',
      String.raw`"protocol": ["protocol"], "\u0070rotocol": ["editor_studio_bridge"]`,
      '"protocol": ["protocol"], " protocol ": ["editor_studio_bridge"]',
      '"*": [], "*": ["extra"]',
    ]) {
      await writeFile(configPath, `{"version":"1.0.0","schemaDomains":{${properties}},"parsingStrategies":{}}`)
      await assert.rejects(loadSchemaConfig({ configPath }), /duplicate domain name/)
    }
    assert.ok(warnings.some(message => message.includes('version')))
    assert.ok(warnings.some(message => message.includes('unknown schema domain')))
  } finally {
    console.warn = originalWarn
    await rm(root, { recursive: true, force: true })
  }
})
