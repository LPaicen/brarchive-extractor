import assert from 'node:assert/strict'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { McbDecoder } from '../../src/core/mcb/decoder.js'
import { run } from '../../src/runner.js'
import { SchemaRegistry } from '../../src/core/schema/registry.js'
import { makeArchive, makeMcb, mcbString } from '../helpers/binary.js'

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
