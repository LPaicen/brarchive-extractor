import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { McbDecoder } from '../../src/core/mcb/decoder.js'
import { SchemaRegistry } from '../../src/core/schema/registry.js'
import { makeArchive, makeMcb, mcbString } from '../helpers/binary.js'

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
