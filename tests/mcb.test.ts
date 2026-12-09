import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, copyFile, cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { BRARCHIVE_MAGIC } from '../src/archive/brarchive.js'
import { loadSchemaConfig, strategyForDomain } from '../src/config/schema-config.js'
import { userSchemaConfigPath } from '../src/config/storage.js'
import { LATEST_SCHEMA_CONFIG_VERSION, compareConfigVersions } from '../src/config/version/index.js'
import { McbDecoder } from '../src/mcb/decoder.js'
import { run } from '../src/runner.js'
import { SchemaRegistry } from '../src/schema/registry.js'

function mcbString(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  assert.ok(bytes.length < 128)
  return Buffer.concat([Buffer.from([bytes.length]), bytes])
}

function makeMcb(
  payloadKey: string,
  payload: Buffer,
  formatVersion: readonly [number, number, number] | 'beta' = [1, 26, 30],
): Buffer {
  const header = Buffer.alloc(10)
  const components = formatVersion === 'beta' ? ([9999, 9999, 9999] as const) : formatVersion
  header.writeUInt32LE(0x42434d7f, 0)
  header.writeUInt16LE(components[0], 4)
  header.writeUInt16LE(components[1], 6)
  header.writeUInt16LE(components[2], 8)
  return Buffer.concat([
    header,
    mcbString(formatVersion === 'beta' ? 'beta' : ''),
    mcbString(''),
    mcbString(payloadKey),
    payload,
  ])
}

function makeArchive(entries: Array<{ name: string; payload: Buffer }>): Buffer {
  const tableSize = entries.length * 256
  const result = Buffer.alloc(16 + tableSize + entries.reduce((total, entry) => total + entry.payload.length, 0))
  BRARCHIVE_MAGIC.copy(result)
  result.writeUInt32LE(entries.length, 8)
  result.writeUInt32LE(1, 12)
  let dataOffset = 0
  for (const [index, entry] of entries.entries()) {
    const recordOffset = 16 + index * 256
    const name = Buffer.from(entry.name, 'utf8')
    result[recordOffset] = name.length
    name.copy(result, recordOffset + 1)
    result.writeUInt32LE(dataOffset, recordOffset + 248)
    result.writeUInt32LE(entry.payload.length, recordOffset + 252)
    entry.payload.copy(result, 16 + tableSize + dataOffset)
    dataOffset += entry.payload.length
  }
  return result
}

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

test('User configuration paths support the home-directory default and BRAX_HOME override', () => {
  const previousHome = process.env.BRAX_HOME
  try {
    delete process.env.BRAX_HOME
    assert.equal(userSchemaConfigPath(), path.join(os.homedir(), '.brax', 'schema-config.json'))
    process.env.BRAX_HOME = './custom-config'
    assert.equal(userSchemaConfigPath(), path.resolve('custom-config', 'schema-config.json'))
  } finally {
    if (previousHome === undefined) delete process.env.BRAX_HOME
    else process.env.BRAX_HOME = previousHome
  }
})

test('Build assets initialize persistent user configuration and preserve it across package updates', async () => {
  const projectRoot = process.cwd()
  const root = await mkdtemp(path.join(projectRoot, '.test-build-config-'))
  const previousHome = process.env.BRAX_HOME
  process.env.BRAX_HOME = path.join(root, 'user-config')
  try {
    const installationPath = path.join(root, 'installation')
    const scriptsDirectory = path.join(installationPath, 'dist', 'scripts')
    const sourceDirectory = path.join(installationPath, 'dist', 'src')
    const configModuleDirectory = path.join(sourceDirectory, 'config')
    const diagnosticsModuleDirectory = path.join(sourceDirectory, 'diagnostics')
    const templatePath = path.join(installationPath, 'schema-config.json')
    const outputPath = path.join(installationPath, 'dist', 'schema-config.json')
    const userConfigPath = path.join(process.env.BRAX_HOME, 'schema-config.json')
    const scriptPath = path.join(scriptsDirectory, 'copy-build-assets.js')
    const config = {
      version: '1.0.0',
      schemaDomains: { bundled: ['example'] },
      parsingStrategies: { bundled: {} },
    }
    await mkdir(scriptsDirectory, { recursive: true })
    await mkdir(sourceDirectory, { recursive: true })
    await mkdir(configModuleDirectory, { recursive: true })
    await mkdir(diagnosticsModuleDirectory, { recursive: true })
    await writeFile(path.join(installationPath, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(templatePath, JSON.stringify(config))
    await writeFile(outputPath, '{stale build output')
    await copyFile(path.join(projectRoot, 'dist', 'scripts', 'copy-build-assets.js'), scriptPath)
    const buildRun = spawnSync(process.execPath, [scriptPath], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
    })
    assert.equal(buildRun.status, 0, buildRun.stderr)
    assert.equal(await readFile(outputPath, 'utf8'), await readFile(templatePath, 'utf8'))

    await cp(path.join(projectRoot, 'dist', 'src', 'config'), configModuleDirectory, { recursive: true })
    await cp(path.join(projectRoot, 'dist', 'src', 'diagnostics'), diagnosticsModuleDirectory, { recursive: true })
    await writeFile(templatePath, '{invalid source template')
    const { loadSchemaConfig: loadDistributedConfig } = await import(
      pathToFileURL(path.join(configModuleDirectory, 'schema-config.js')).href
    )
    assert.deepEqual(
      Object.fromEntries((await loadDistributedConfig()).schemaDomains),
      { bundled: ['example'] },
    )
    assert.equal(await readFile(userConfigPath, 'utf8'), await readFile(outputPath, 'utf8'))

    const customized = JSON.stringify({
      ...config,
      schemaDomains: { customized: ['other'] },
      parsingStrategies: { customized: { documentTypes: [{ payloadKey: 'custom_document', schemaTitles: ['Custom'] }] } },
    }, null, 2)
    await writeFile(userConfigPath, customized)
    const updated = {
      version: LATEST_SCHEMA_CONFIG_VERSION,
      schemaDomains: { updated: ['new-directory'] },
      parsingStrategies: { updated: {} },
    }
    await writeFile(templatePath, JSON.stringify(updated))
    const updateRun = spawnSync(process.execPath, [scriptPath], { cwd: os.tmpdir(), encoding: 'utf8' })
    assert.equal(updateRun.status, 0, updateRun.stderr)
    const preserved = await loadDistributedConfig()
    assert.deepEqual(
      Object.fromEntries(preserved.schemaDomains),
      { customized: ['other'] },
    )
    assert.equal(preserved.version, LATEST_SCHEMA_CONFIG_VERSION)
    assert.equal(strategyForDomain(preserved, 'customized').documentTypes[0]?.payloadKey, 'custom_document')
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)

    await cp(installationPath, path.join(root, 'updated-installation'), { recursive: true })
    await rm(installationPath, { recursive: true, force: true })
    const { loadSchemaConfig: loadUpdatedConfig } = await import(
      pathToFileURL(path.join(root, 'updated-installation', 'dist', 'src', 'config', 'schema-config.js')).href
    )
    assert.deepEqual(Object.fromEntries((await loadUpdatedConfig()).schemaDomains), { customized: ['other'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)

    await cp(path.join(root, 'updated-installation'), installationPath, { recursive: true })
    await rm(outputPath)
    assert.deepEqual(Object.fromEntries((await loadDistributedConfig()).schemaDomains), { customized: ['other'] })

    const explicitPath = path.join(root, 'explicit.json')
    await writeFile(explicitPath, JSON.stringify(config))
    assert.deepEqual(Object.fromEntries((await loadDistributedConfig({ configPath: explicitPath })).schemaDomains), { bundled: ['example'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)
    assert.equal((await loadDistributedConfig({ configPath: path.join(root, 'missing.json') })).schemaDomains.size, 0)

    await writeFile(outputPath, JSON.stringify(updated))
    await rm(userConfigPath)
    const concurrent = await Promise.all(Array.from({ length: 12 }, () => loadDistributedConfig()))
    for (const config of concurrent) assert.deepEqual(Object.fromEntries(config.schemaDomains), { updated: ['new-directory'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), JSON.stringify(updated))
    assert.deepEqual(await readdir(path.dirname(userConfigPath)), ['schema-config.json'])

    for (const contents of ['{invalid user configuration', '{"version":"9.9.9","schemaDomains":{},"parsingStrategies":{}}']) {
      await writeFile(userConfigPath, contents)
      assert.equal((await loadDistributedConfig()).schemaDomains.size, 0)
      assert.equal(await readFile(userConfigPath, 'utf8'), contents)
    }
  } finally {
    if (previousHome === undefined) delete process.env.BRAX_HOME
    else process.env.BRAX_HOME = previousHome
    assert.equal(path.dirname(root), projectRoot)
    await rm(root, { recursive: true, force: true })
  }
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

test('SchemaRegistry shares IDs within domains and isolates reference lookup between domains', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-domain-schema-'))
  try {
    const schemaRoot = path.join(root, 'metadata', 'json_schemas')
    const configPath = path.join(root, 'schema-config.json')
    const config = JSON.parse(await readFile(path.join(process.cwd(), 'schema-config.json'), 'utf8'))
    const domainConfig = {
      ...config,
      schemaDomains: {
        shared: ['client', 'client_server', 'server'],
        network: ['protocol'],
        bridge: ['editor_studio_bridge'],
      },
    }
    await writeFile(configPath, JSON.stringify(domainConfig))
    const schemas = [
      {
        file: 'client/root.json',
        schema: {
          $id: '/client/root.json',
          title: 'domain_document',
          type: 'object',
          properties: { name: { $ref: '../client_server/Shared_File.json', 'x-ordinal-index': 0 } },
          required: ['name'],
        },
      },
      {
        file: 'client_server/Shared_File.json',
        schema: {
          $id: '/client_server/Shared%20File.json',
          type: 'string',
        },
      },
      {
        file: 'server/root.json',
        schema: {
          $id: '/server/root.json',
          title: 'server_document',
          $ref: '../client/root.json',
        },
      },
      {
        file: 'protocol/root.json',
        schema: {
          $id: '/root.json',
          title: 'protocol_document',
          $ref: './value.json',
        },
      },
      {
        file: 'protocol/value.json',
        schema: {
          $id: '/value.json',
          type: 'integer',
          'x-underlying-type': 'uint8',
        },
      },
      {
        file: 'editor_studio_bridge/root.json',
        schema: {
          $id: '/root.json',
          title: 'bridge_document',
          $ref: './value.json',
        },
      },
      {
        file: 'editor_studio_bridge/value.json',
        schema: {
          $id: '/value.json',
          type: 'string',
        },
      },
      {
        file: 'extra/root.json',
        schema: {
          $id: '/extra/root.json',
          title: 'extra_document',
          type: 'string',
        },
      },
      {
        file: 'other/root.json',
        schema: {
          $id: '/other/root.json',
          title: 'other_document',
          $ref: '../extra/root.json',
        },
      },
    ]
    for (const entry of schemas) {
      const filePath = path.join(schemaRoot, entry.file)
      await mkdir(path.dirname(filePath), { recursive: true })
      await writeFile(filePath, JSON.stringify({ ...entry.schema, 'x-format-version': '1.0.0' }))
    }

    const registry = await SchemaRegistry.load(root, { configPath })
    const client = registry.selectRoot('domain_document', '1.0.0')
    const server = registry.selectRoot('server_document', '1.0.0')
    const protocol = registry.selectRoot('protocol_document', '1.0.0')
    const bridge = registry.selectRoot('bridge_document', '1.0.0')
    const extra = registry.selectRoot('extra_document', '1.0.0')
    const other = registry.selectRoot('other_document', '1.0.0')
    assert.equal(client.domain, 'shared')
    assert.equal(server.domain, 'shared')
    assert.equal(protocol.domain, 'network')
    assert.equal(bridge.domain, 'bridge')
    assert.equal(extra.domain, '*')
    assert.equal(other.domain, '*')
    assert.equal(registry.resolve('../extra/root.json', other).document, extra)
    assert.equal(registry.resolve('../client/root.json', server).document, client)
    assert.equal(registry.resolve('../client_server/Shared_File.json', client).schema.type, 'string')
    assert.equal(registry.resolve('./value.json', protocol).schema.type, 'integer')
    assert.equal(registry.resolve('./value.json', bridge).schema.type, 'string')
    assert.equal(registry.resolve('/value.json', bridge).schema.type, 'string')
    for (const [ref, document] of [
      ['../protocol/value.json', client],
      ['../protocol/value.json', bridge],
      ['/value.json', client],
      ['../client/root.json', extra],
      ['../extra/root.json', client],
    ] as const) {
      assert.throws(() => registry.resolve(ref, document), /Referenced schema does not exist/)
    }

    const decoder = new McbDecoder(registry)
    assert.deepEqual(decoder.decode(makeMcb('domain_document', mcbString('value'), [1, 0, 0])).value, {
      format_version: '1.0.0',
      domain_document: { name: 'value' },
    })
    assert.deepEqual(decoder.decode(makeMcb('protocol_document', Buffer.from([7]), [1, 0, 0])).value, {
      format_version: '1.0.0',
      protocol_document: 7,
    })
    assert.deepEqual(decoder.decode(makeMcb('bridge_document', mcbString('bridge'), [1, 0, 0])).value, {
      format_version: '1.0.0',
      bridge_document: 'bridge',
    })

    delete config.schemaDomains
    await writeFile(configPath, JSON.stringify(config))
    await assert.rejects(SchemaRegistry.load(root, { configPath }), /Duplicate schema \$id/)
    await writeFile(configPath, JSON.stringify(domainConfig))
    await writeFile(
      path.join(schemaRoot, 'client_server', 'duplicate.json'),
      JSON.stringify({ $id: '/client/root.json', type: 'string' }),
    )
    await assert.rejects(SchemaRegistry.load(root, { configPath }), /Duplicate schema \$id: .*domain "shared"/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry uses the built-in wildcard domain and honors explicit directory assignments', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-wildcard-domain-'))
  try {
    const schemaRoot = path.join(root, 'metadata', 'json_schemas')
    const configPath = path.join(root, 'schema-config.json')
    const config = JSON.parse(await readFile(path.join(process.cwd(), 'schema-config.json'), 'utf8'))
    const schemas = [
      {
        file: 'alpha/nested/root.json',
        schema: {
          $id: '/alpha/nested/root.json',
          title: 'alpha_document',
          $ref: '../../beta/Target_File.json',
        },
      },
      {
        file: 'beta/Target_File.json',
        schema: {
          $id: '/beta/Target%20File.json',
          title: 'beta_document',
          type: 'string',
        },
      },
      {
        file: 'gamma/root.json',
        schema: {
          $id: '/gamma/root.json',
          title: 'gamma_document',
          type: 'string',
        },
      },
      {
        file: 'root.json',
        schema: {
          $id: '/root.json',
          title: 'root_document',
          type: 'string',
        },
      },
    ]
    for (const entry of schemas) {
      const filePath = path.join(schemaRoot, entry.file)
      await mkdir(path.dirname(filePath), { recursive: true })
      await writeFile(filePath, JSON.stringify({ ...entry.schema, 'x-format-version': '1.0.0' }))
    }

    await writeFile(configPath, JSON.stringify({ ...config, schemaDomains: { named: ['gamma'] } }))
    const implicit = await SchemaRegistry.load(root, { configPath })
    const alpha = implicit.selectRoot('alpha_document', '1.0.0')
    const beta = implicit.selectRoot('beta_document', '1.0.0')
    assert.equal(implicit.documents.length, 4)
    assert.equal(alpha.domain, '*')
    assert.equal(beta.domain, '*')
    assert.equal(implicit.selectRoot('root_document', '1.0.0').domain, '*')
    assert.equal(implicit.selectRoot('gamma_document', '1.0.0').domain, 'named')
    assert.equal(implicit.resolve('../../beta/Target_File.json', alpha).document, beta)
    assert.throws(() => implicit.resolve('/gamma/root.json', alpha), /Referenced schema does not exist/)

    await mkdir(path.join(schemaRoot, 'ignored', 'nested'), { recursive: true })
    await writeFile(path.join(schemaRoot, 'ignored', 'nested', 'invalid.json'), '{invalid JSON')
    await writeFile(path.join(schemaRoot, 'invalid.json'), '{invalid JSON')
    await writeFile(configPath, JSON.stringify({
      ...config,
      schemaDomains: { '*': ['ALPHA', 'beta'], named: ['gamma'] },
    }))
    const explicit = await SchemaRegistry.load(root, { configPath })
    const explicitAlpha = explicit.selectRoot('alpha_document', '1.0.0')
    assert.equal(explicit.documents.length, 3)
    assert.equal(explicitAlpha.domain, '*')
    assert.equal(explicit.resolve('../../beta/Target_File.json', explicitAlpha).document.domain, '*')
    assert.throws(() => explicit.selectRoot('root_document', '1.0.0'), /No root schema found/)

    await writeFile(configPath, JSON.stringify({
      ...config,
      schemaDomains: { '*': ['alpha'], named: ['gamma'] },
    }))
    const restricted = await SchemaRegistry.load(root, { configPath })
    assert.equal(restricted.documents.length, 2)
    assert.throws(
      () => restricted.resolve('../../beta/Target_File.json', restricted.selectRoot('alpha_document', '1.0.0')),
      /Referenced schema does not exist/,
    )

    await writeFile(configPath, JSON.stringify({
      ...config,
      schemaDomains: { '*': [], named: ['gamma'] },
    }))
    const emptyWildcard = await SchemaRegistry.load(root, { configPath })
    assert.equal(emptyWildcard.documents.length, 1)
    assert.equal(emptyWildcard.documents[0]!.domain, 'named')
    assert.equal(emptyWildcard.selectRoot('gamma_document', '1.0.0').domain, 'named')

    await writeFile(configPath, JSON.stringify({ ...config, schemaDomains: { '*': [] } }))
    await assert.rejects(SchemaRegistry.load(root, { configPath }), /No schemas with \$id were found/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry reports root candidates from multiple domains as ambiguous', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-domain-roots-'))
  try {
    for (const directory of ['protocol', 'editor_studio_bridge']) {
      const schemaDirectory = path.join(root, directory)
      await mkdir(schemaDirectory)
      await writeFile(path.join(schemaDirectory, 'root.json'), JSON.stringify({
        $id: '/root.json',
        title: 'collision_document',
        'x-format-version': '1.0.0',
        type: 'string',
      }))
    }
    const registry = await SchemaRegistry.load(root)
    assert.throws(
      () => registry.selectRoot('collision_document', '1.0.0'),
      /ambiguous across schema domains: .*editor_studio_bridge.*protocol/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry loads without a schema configuration file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-no-document-types-'))
  try {
    await writeFile(
      path.join(root, 'trade-table.json'),
      JSON.stringify({
        title: 'Trade Table',
        $id: '/server/trading/1.0.0/trade-table.json',
        'x-format-version': '1.0.0',
        type: 'object',
      }),
    )

    const registry = await SchemaRegistry.load(root, {
      configPath: path.join(root, 'schema-config.json'),
    })
    assert.deepEqual(registry.documentTypes, [])
    assert.equal(registry.schemaConfig.schemaDomains.size, 0)
    assert.equal(registry.documents[0]!.domain, '*')
    assert.equal(registry.oneOfUsesVariantTag('particle_curve'), false)
    assert.equal(registry.preferredOneOfType('color_expr'), undefined)
    assert.throws(() => registry.selectRoot('tiers', '1.0.0'), /No root schema found/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry accepts a recursive schema root without bds-docs metadata', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-standalone-schema-'))
  try {
    const schemaDirectory = path.join(root, 'schemas', 'nested')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{invalid optional metadata')
    await writeFile(path.join(root, 'export-report.json'), '{invalid optional metadata')
    await writeFile(
      path.join(schemaDirectory, 'root.json'),
      JSON.stringify({
        title: 'standalone_document',
        $id: '/standalone/1.0.0/root.json',
        'x-format-version': '1.0.0',
        type: 'object',
        properties: { name: { type: 'string', 'x-ordinal-index': 0 } },
        required: ['name'],
      }),
    )

    const registry = await SchemaRegistry.load(root)
    assert.equal(registry.exportVersion, undefined)
    assert.equal(registry.selectRoot('standalone_document', '1.0.0').title, 'standalone_document')

    await writeFile(path.join(root, 'exist.json'), '{"version":"fallback-version"}')
    await writeFile(
      path.join(root, 'export-report.json'),
      JSON.stringify({
        tool: 'LLClientSchemaExporter',
        target_minecraft_version: '1.26.30.1',
        exported_count: 1,
      }),
    )
    const clientRegistry = await SchemaRegistry.load(root)
    assert.equal(clientRegistry.exportVersion, '1.26.30.1')

    const archivePath = path.join(root, 'sample.brarchive')
    await writeFile(
      archivePath,
      makeArchive([
        {
          name: 'restored.json',
          payload: makeMcb('standalone_document', mcbString('value'), [1, 0, 0]),
        },
      ]),
    )
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cliRun = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--schema', root, '--output', path.join(root, 'output'), '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(cliRun.status, 0, cliRun.stderr)
    assert.match(cliRun.stdout, /Schema: .* \(1\.26\.30\.1\)/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry resolves LL client exporter refs by physical filename', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-ll-schema-'))
  try {
    const schemaDirectory = path.join(root, 'client', 'biome', '1.21.100')
    await mkdir(schemaDirectory, { recursive: true })
    const documentPath = path.join(schemaDirectory, 'Client_Biome_Document.json')
    const objectPath = path.join(schemaDirectory, 'Client_Biome_Object.json')
    await writeFile(
      documentPath,
      JSON.stringify({
        title: 'Client Biome JSON File',
        $id: '/client/biome/1.21.100/Client%20Biome%20Document.json',
        'x-format-version': '1.21.100',
        type: 'object',
        required: ['format_version', 'minecraft:client_biome'],
        properties: {
          format_version: { type: 'string' },
          'minecraft:client_biome': { $ref: './Client_Biome_Object.json' },
        },
      }),
    )
    await writeFile(
      objectPath,
      JSON.stringify({
        title: 'Client Biome Definition',
        $id: '/client/biome/1.21.100/Client%20Biome%20Object.json',
        'x-format-version': '1.21.100',
        type: 'object',
        properties: {},
      }),
    )

    const registry = await SchemaRegistry.load(root)
    const document = registry.documents.find(candidate => candidate.filePath === documentPath)
    assert.ok(document)
    const resolved = registry.resolve('./Client_Biome_Object.json', document)
    assert.equal(resolved.document.filePath, objectPath)

    assert.throws(
      () => registry.resolve('./Missing_Object.json', document),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /Referenced schema does not exist: \.\/Missing_Object\.json/)
        assert.match(error.message, /from \/client\/biome\/1\.21\.100\/Client_Biome_Document\.json/)
        assert.doesNotMatch(error.message, /from \/client\/biome\/1\.21\.100\/client biome document\.json/)
        return true
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Schema diagnostics preserve the physical schema filename casing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-schema-diagnostics-'))
  try {
    const schemaDirectory = path.join(root, 'metadata', 'json_schemas', 'server', 'crafting_catalog', '1.21.60')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(
      path.join(schemaDirectory, 'CraftingCatalogItemCategory.json'),
      JSON.stringify({
        title: 'Crafting Catalog Item Category',
        $id: '/server/crafting_catalog/1.21.60/CraftingCatalogItemCategory.json',
        'x-format-version': '1.21.60',
      }),
    )
    await writeFile(
      path.join(schemaDirectory, 'CraftingCatalogDocument.json'),
      JSON.stringify({
        title: 'Crafting Catalog Document',
        $id: '/server/crafting_catalog/1.21.60/CraftingCatalogDocument.json',
        'x-format-version': '1.21.60',
        type: 'object',
        properties: {
          category: { $ref: './CraftingCatalogItemCategory.json', 'x-ordinal-index': 0 },
        },
        required: ['category'],
      }),
    )

    const registry = await SchemaRegistry.load(root)
    assert.throws(
      () => new McbDecoder(registry).decode(makeMcb('minecraft:crafting_items_catalog', Buffer.alloc(0), [1, 21, 60])),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(
          error.message,
          /Schema does not have a decodable type: \/server\/crafting_catalog\/1\.21\.60\/CraftingCatalogItemCategory\.json/,
        )
        assert.doesNotMatch(error.message, /craftingcatalogitemcategory\.json/)
        return true
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('McbDecoder uses ordinal order, defaults and optional presence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-schema-'))
  try {
    await mkdir(path.join(root, 'metadata', 'json_schemas', 'client', '1.0.0'), { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{"version":"test"}')
    await writeFile(path.join(root, 'contents.json'), '[]')
    await writeFile(
      path.join(root, 'metadata', 'json_schemas', 'client', '1.0.0', 'root.json'),
      JSON.stringify({
        title: 'test_document',
        $id: '/test/1.0.0/root.json',
        'x-format-version': '1.0.0',
        type: 'object',
        properties: {
          optional_count: { type: 'integer', 'x-underlying-type': 'uint32', 'x-ordinal-index': 2 },
          enabled: { type: 'boolean', default: false, 'x-ordinal-index': 1 },
          name: { type: 'string', 'x-ordinal-index': 0 },
        },
        required: ['name'],
      }),
    )

    const payload = makeMcb('test_document', Buffer.concat([mcbString('hello'), Buffer.from([1, 0])]), [1, 0, 0])
    const registry = await SchemaRegistry.load(root)
    assert.equal(registry.exportVersion, 'test')
    const decoder = new McbDecoder(registry)
    const decoded = decoder.decode(payload)
    assert.deepEqual(decoded.header, {
      major: 1,
      minor: 0,
      patch: 0,
      preRelease: '',
      buildMeta: '',
      formatVersion: '1.0.0',
      payloadKey: 'test_document',
    })
    assert.deepEqual(decoded.value, {
      format_version: '1.0.0',
      test_document: { name: 'hello', enabled: true },
    })

    const archivePath = path.join(root, 'format.brarchive')
    const regularJson = '{\n    "unchanged": true\n}\n'
    await writeFile(
      archivePath,
      makeArchive([
        { name: 'restored.json', payload },
        { name: 'regular.json', payload: Buffer.from(regularJson) },
        { name: 'notes.txt', payload: Buffer.from('not JSON') },
      ]),
    )
    const compactOutput = path.join(root, 'compact')
    await run({
      inputPath: archivePath,
      outputPath: compactOutput,
      schemaPath: root,
      jsonFormat: 'compact',
    })
    assert.equal(
      await readFile(path.join(compactOutput, 'restored.json'), 'utf8'),
      '{"format_version":"1.0.0","test_document":{"name":"hello","enabled":true}}',
    )
    assert.equal(await readFile(path.join(compactOutput, 'regular.json'), 'utf8'), regularJson)

    const tabOutput = path.join(root, 'tab-indented')
    await run({
      inputPath: archivePath,
      outputPath: tabOutput,
      schemaPath: root,
      indentSize: 1,
      indentCharacter: 'tab',
    })
    assert.match(await readFile(path.join(tabOutput, 'restored.json'), 'utf8'), /\n\t"format_version"/)

    const mcbOnlyOutput = path.join(root, 'mcb-only')
    const mcbOnly = await run({
      inputPath: archivePath,
      outputPath: mcbOnlyOutput,
      schemaPath: root,
      mcbOnly: true,
    })
    assert.match(await readFile(path.join(mcbOnlyOutput, 'restored.json'), 'utf8'), /"test_document"/)
    await assert.rejects(access(path.join(mcbOnlyOutput, 'regular.json')))
    assert.equal(mcbOnly.archives[0]!.selectedEntries, 1)
    assert.equal(mcbOnly.archives[0]!.processedEntries, 1)
    assert.equal(mcbOnly.archives[0]!.skippedEntries, 2)

    const jsonOnlyOutput = path.join(root, 'json-only')
    const jsonOnly = await run({
      inputPath: archivePath,
      outputPath: jsonOnlyOutput,
      schemaPath: root,
      jsonOnly: true,
    })
    assert.match(await readFile(path.join(jsonOnlyOutput, 'restored.json'), 'utf8'), /"test_document"/)
    assert.equal(await readFile(path.join(jsonOnlyOutput, 'regular.json'), 'utf8'), regularJson)
    await assert.rejects(access(path.join(jsonOnlyOutput, 'notes.txt')))
    assert.equal(jsonOnly.archives[0]!.selectedEntries, 2)
    assert.equal(jsonOnly.archives[0]!.processedEntries, 2)
    assert.equal(jsonOnly.archives[0]!.skippedEntries, 1)

    await assert.rejects(
      run({
        inputPath: archivePath,
        outputPath: path.join(root, 'invalid-filter'),
        mcbOnly: true,
        jsonOnly: true,
      }),
      /--mcb-only cannot be combined with --json-only/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('McbDecoder restores beta versions with the matching beta schema', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-beta-schema-'))
  try {
    const schemaRoot = path.join(root, 'metadata', 'json_schemas', 'client')
    await mkdir(path.join(schemaRoot, '1.0.0'), { recursive: true })
    await mkdir(path.join(schemaRoot, 'beta'), { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{"version":"test"}')
    await writeFile(path.join(root, 'contents.json'), '[]')
    await writeFile(
      path.join(schemaRoot, '1.0.0', 'root.json'),
      JSON.stringify({
        title: 'beta_document',
        $id: '/test/1.0.0/root.json',
        'x-format-version': '1.0.0',
        type: 'object',
        properties: {
          numericValue: { type: 'integer', 'x-underlying-type': 'uint32', 'x-ordinal-index': 0 },
        },
        required: ['numericValue'],
      }),
    )
    await writeFile(
      path.join(schemaRoot, 'beta', 'root.json'),
      JSON.stringify({
        title: 'beta_document',
        $id: '/test/beta/root.json',
        'x-format-version': 'beta',
        type: 'object',
        properties: {
          name: { type: 'string', 'x-ordinal-index': 0 },
        },
        required: ['name'],
      }),
    )

    const decoded = new McbDecoder(await SchemaRegistry.load(root)).decode(
      makeMcb('beta_document', mcbString('preview'), 'beta'),
    )
    assert.deepEqual(decoded.header, {
      major: 9999,
      minor: 9999,
      patch: 9999,
      preRelease: 'beta',
      buildMeta: '',
      formatVersion: 'beta',
      payloadKey: 'beta_document',
    })
    assert.equal(decoded.schemaId, '/test/beta/root.json')
    assert.equal(decoded.schemaVersion, 'beta')
    assert.deepEqual(decoded.value, {
      format_version: 'beta',
      beta_document: { name: 'preview' },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('McbDecoder restores format_version from the MCB header instead of the selected schema', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-header-version-'))
  try {
    const schemaDirectory = path.join(root, 'metadata', 'json_schemas', 'client', '1.20.0')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(
      path.join(schemaDirectory, 'root.json'),
      JSON.stringify({
        title: 'header_version_document',
        $id: '/test/1.20.0/root.json',
        'x-format-version': '1.20.0',
        type: 'object',
        properties: {
          name: { type: 'string', 'x-ordinal-index': 0 },
        },
        required: ['name'],
      }),
    )

    const decoded = new McbDecoder(await SchemaRegistry.load(root)).decode(
      makeMcb('header_version_document', mcbString('value'), [1, 26, 30]),
    )
    assert.equal(decoded.schemaVersion, '1.20.0')
    assert.deepEqual(decoded.value, {
      format_version: '1.26.30',
      header_version_document: { name: 'value' },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('McbDecoder resolves root aliases and supports versionless array roots', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-alias-schema-'))
  try {
    const schemaDirectory = path.join(root, 'metadata', 'json_schemas', 'client', '1.26.30')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{"version":"test"}')
    await writeFile(path.join(root, 'contents.json'), '[]')
    const schemas = [
      {
        file: 'trade.json',
        title: 'Trade Table',
        id: '/test/1.26.30/trade.json',
        type: 'array',
        items: { type: 'integer', 'x-underlying-type': 'uint8' },
      },
      {
        file: 'item.json',
        title: 'Item Document',
        id: '/test/1.26.30/item.json',
        type: 'object',
      },
      {
        file: 'voxel.json',
        title: 'VoxelShapeFile',
        id: '/test/1.26.30/voxel.json',
        type: 'object',
      },
    ]
    for (const schema of schemas) {
      await writeFile(
        path.join(schemaDirectory, schema.file),
        JSON.stringify({
          title: schema.title,
          $id: schema.id,
          'x-format-version': '1.26.30',
          type: schema.type,
          items: schema.items,
        }),
      )
    }

    const registry = await SchemaRegistry.load(root)
    assert.equal(registry.selectRoot('minecraft:item', '1.26.30').title, 'Item Document')
    assert.equal(registry.selectRoot('minecraft:voxel_shape', '1.26.30').title, 'VoxelShapeFile')
    assert.deepEqual(new McbDecoder(registry).decode(makeMcb('tiers', Buffer.from([2, 7, 8]))).value, {
      tiers: [7, 8],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SchemaRegistry discovers envelope payload schemas and the crafting catalog title', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-document-schema-'))
  try {
    const schemaDirectory = path.join(root, 'metadata', 'json_schemas', 'client', '1.26.50')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{"version":"test"}')
    await writeFile(path.join(root, 'contents.json'), '[]')
    await writeFile(
      path.join(schemaDirectory, 'future-value.json'),
      JSON.stringify({
        title: 'Future Value',
        $id: '/test/1.26.50/future-value.json',
        'x-format-version': '1.26.50',
        type: 'object',
        properties: { name: { type: 'string', 'x-ordinal-index': 0 } },
        required: ['name'],
      }),
    )
    await writeFile(
      path.join(schemaDirectory, 'future-document.json'),
      JSON.stringify({
        title: 'Future Document',
        $id: '/test/1.26.50/future-document.json',
        'x-format-version': '1.26.50',
        type: 'object',
        properties: {
          format_version: { type: 'string', 'x-ordinal-index': 0 },
          'minecraft:future_payload': { $ref: './future-value.json', 'x-ordinal-index': 1 },
        },
        required: ['format_version', 'minecraft:future_payload'],
      }),
    )
    await writeFile(
      path.join(schemaDirectory, 'string.json'),
      JSON.stringify({
        title: 'Catalog Item Name',
        $id: '/test/1.26.50/string.json',
        'x-format-version': '1.26.50',
        type: 'string',
      }),
    )
    await writeFile(
      path.join(schemaDirectory, 'catalog-item.json'),
      JSON.stringify({
        title: 'Crafting Catalog Item',
        $id: '/test/1.26.50/catalog-item.json',
        'x-format-version': '1.26.50',
        oneOf: [
          { $ref: './string.json' },
          {
            type: 'object',
            properties: { name: { type: 'string', 'x-ordinal-index': 0 } },
            required: ['name'],
          },
        ],
      }),
    )
    await writeFile(
      path.join(schemaDirectory, 'catalog-document.json'),
      JSON.stringify({
        title: 'Crafting Catalog Document',
        $id: '/test/1.26.50/catalog-document.json',
        'x-format-version': '1.26.50',
        type: 'object',
        properties: { icon: { $ref: './catalog-item.json', 'x-ordinal-index': 0 } },
        required: ['icon'],
      }),
    )

    const registry = await SchemaRegistry.load(root)
    assert.equal(registry.selectRoot('minecraft:future_payload', '1.26.50').title, 'Future Value')
    assert.deepEqual(
      new McbDecoder(registry).decode(makeMcb('minecraft:future_payload', mcbString('future'), [1, 26, 50])).value,
      {
        format_version: '1.26.50',
        'minecraft:future_payload': { name: 'future' },
      },
    )
    assert.deepEqual(
      new McbDecoder(registry).decode(
        makeMcb('minecraft:crafting_items_catalog', mcbString('minecraft:stone'), [1, 26, 50]),
      ).value,
      {
        format_version: '1.26.50',
        'minecraft:crafting_items_catalog': { icon: 'minecraft:stone' },
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('McbDecoder handles confirmed normalized oneOf encodings', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brarchive-extractor-union-schema-'))
  try {
    const schemaDirectory = path.join(root, 'metadata', 'json_schemas', 'client', '1.26.30')
    await mkdir(schemaDirectory, { recursive: true })
    await writeFile(path.join(root, 'exist.json'), '{"version":"test"}')
    await writeFile(path.join(root, 'contents.json'), '[]')
    await writeFile(
      path.join(schemaDirectory, 'root.json'),
      JSON.stringify({
        title: 'union_document',
        $id: '/test/1.26.30/root.json',
        'x-format-version': '1.26.30',
        type: 'object',
        properties: {
          curve: {
            title: 'particle_curve',
            oneOf: [
              { type: 'integer', 'x-underlying-type': 'uint8' },
              { type: 'string' },
            ],
            'x-ordinal-index': 0,
          },
          vector: {
            title: 'vec3',
            oneOf: [
              {
                type: 'array',
                items: { type: 'integer', 'x-underlying-type': 'uint8' },
                minItems: 3,
                maxItems: 3,
              },
              { type: 'object' },
            ],
            'x-ordinal-index': 1,
          },
          icon: {
            title: 'minecraft:icon v1.21.80',
            oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: { type: 'string' } }],
            'x-ordinal-index': 2,
          },
          handEquipped: {
            title: 'minecraft:hand_equipped',
            oneOf: [{ type: 'boolean' }, { type: 'object' }],
            'x-ordinal-index': 3,
          },
          maxStackSize: {
            title: 'minecraft:max_stack_size',
            oneOf: [
              { type: 'integer', 'x-underlying-type': 'int16' },
              { type: 'object' },
            ],
            'x-ordinal-index': 4,
          },
          quantity: {
            title: 'Trade Quantity',
            oneOf: [
              { type: 'integer', 'x-underlying-type': 'uint32' },
              {
                type: 'object',
                properties: {
                  min: { type: 'integer', 'x-underlying-type': 'uint32', 'x-ordinal-index': 0 },
                  max: { type: 'integer', 'x-underlying-type': 'uint32', 'x-ordinal-index': 1 },
                },
                required: ['min', 'max'],
              },
            ],
            'x-ordinal-index': 5,
          },
          descriptor: {
            title: 'Item Descriptor',
            oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: { type: 'string' } }],
            'x-ordinal-index': 6,
          },
          tradeItems: {
            title: 'TradeItemList',
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: { choice: { type: 'array', items: { type: 'string' } } },
                required: ['choice'],
              },
            ],
            'x-ordinal-index': 7,
          },
        },
        required: ['curve', 'vector', 'icon', 'handEquipped', 'maxStackSize', 'quantity', 'descriptor', 'tradeItems'],
      }),
    )

    const uint32 = Buffer.alloc(8)
    uint32.writeUInt32LE(2, 0)
    uint32.writeUInt32LE(5, 4)
    const payload = makeMcb(
      'union_document',
      Buffer.concat([
        Buffer.from([0, 9]),
        Buffer.from([1, 2, 3]),
        Buffer.from([1]),
        mcbString('default'),
        mcbString('icon'),
        Buffer.from([1]),
        Buffer.from([64, 0]),
        uint32,
        Buffer.from([1]),
        mcbString('name'),
        mcbString('minecraft:stone'),
        Buffer.from([2]),
        mcbString('first'),
        mcbString('second'),
      ]),
    )
    assert.deepEqual(new McbDecoder(await SchemaRegistry.load(root)).decode(payload).value, {
      format_version: '1.26.30',
      union_document: {
        curve: 9,
        vector: [1, 2, 3],
        icon: { default: 'icon' },
        handEquipped: true,
        maxStackSize: 64,
        quantity: { min: 2, max: 5 },
        descriptor: { name: 'minecraft:stone' },
        tradeItems: { choice: ['first', 'second'] },
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
