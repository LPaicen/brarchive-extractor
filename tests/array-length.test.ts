import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { loadSchemaConfig, strategyForDomain } from '../src/config/schema-config.js'
import { McbDecoder } from '../src/mcb/decoder.js'
import { SchemaRegistry } from '../src/schema/registry.js'
import type { JsonSchema } from '../src/schema/types.js'

const byte: JsonSchema = { type: 'integer', 'x-underlying-type': 'uint8' }
const pair: JsonSchema = { type: 'array', items: byte, minItems: 2, maxItems: 2 }

function objectSchema(properties: Record<string, JsonSchema>): JsonSchema {
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([name, schema], index) =>
      [name, { ...schema, 'x-ordinal-index': index }],
    )),
    required: Object.keys(properties),
  }
}

function mcb(payload: number[]): Buffer {
  const header = Buffer.alloc(10)
  header.writeUInt32LE(0x42434d7f)
  header.writeUInt16LE(1, 4)
  header.writeUInt16LE(26, 6)
  header.writeUInt16LE(30, 8)
  const key = Buffer.from('array_document')
  return Buffer.concat([header, Buffer.from([0, 0, key.length]), key, Buffer.from(payload)])
}

async function fixture(context: TestContext, schema: JsonSchema, extra: Record<string, JsonSchema> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brax-array-length-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const schemaRoot = path.join(root, 'schemas')
  const configPath = path.join(root, 'schema-config.json')
  const document = { $id: '/root.json', title: 'array_document', ...schema }
  for (const [file, value] of Object.entries({ 'client/root.json': document, ...extra })) {
    const filePath = path.join(schemaRoot, file)
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, JSON.stringify(value))
  }
  const configure = async (arrays: unknown[], version = '1.0.1') => {
    await writeFile(configPath, JSON.stringify({
      version,
      schemaDomains: { minecraft: ['client'], protocol: ['protocol'] },
      parsingStrategies: { minecraft: { arraysWithLength: [{ schemaId: '/root.json', arrays }] } },
    }))
    return SchemaRegistry.load(schemaRoot, { configPath })
  }
  const decode = (registry: SchemaRegistry, payload: number[]) =>
    new McbDecoder(registry).decode(mcb(payload)).value.array_document
  return { root, schemaRoot, configPath, configure, decode }
}

test('Array length overrides preserve defaults and consume lengths for fixed, variable and tuple arrays', async context => {
  const data = await fixture(context, objectSchema({
    fixed: pair,
    variable: { ...pair, maxItems: 9 },
    marked: pair,
    tuple: { type: 'array', items: [byte, byte] },
  }))
  const registry = await data.configure([{ path: '$.marked', index: -5 }, { path: '$.tuple' }])
  assert.deepEqual(data.decode(registry, [11, 12, 2, 21, 22, 2, 31, 32, 2, 41, 42]), {
    fixed: [11, 12], variable: [21, 22], marked: [31, 32], tuple: [41, 42],
  })
  assert.deepEqual(data.decode(registry, [11, 12, 0, 0, 0]), {
    fixed: [11, 12], variable: [], marked: [], tuple: [],
  })
  assert.throws(() => data.decode(registry, [11, 12, 0, 0, 3, 41, 42, 43]), /Tuple length 3/)
})

test('Array length oneOf selection uses zero-based positions independently of ordinal tags', async context => {
  const data = await fixture(context, objectSchema({ nodes: {
    oneOf: [{ ...pair, 'x-ordinal-index': 7 }, { ...pair, 'x-ordinal-index': 2 }],
  } }))
  for (const index of [0, [0]]) {
    const registry = await data.configure([{ path: '$.nodes', index }])
    assert.deepEqual(data.decode(registry, [7, 2, 11, 12]), { nodes: [11, 12] })
    assert.deepEqual(data.decode(registry, [2, 21, 22]), { nodes: [21, 22] })
  }
  for (const index of [[1, 0], '*', undefined]) {
    const registry = await data.configure([{ path: '$.nodes', index }])
    for (const tag of [7, 2]) assert.deepEqual(data.decode(registry, [tag, 2, 11, 12]), { nodes: [11, 12] })
  }
  for (const index of [-1, [0, -1], [0, 0], ['*'], 2, [0, 2], 1.5, '0', null, {}]) {
    await assert.rejects(data.configure([{ path: '$.nodes', index }]), /index/)
  }
})

test('Array length paths preserve reference scope and domain isolation', async context => {
  const data = await fixture(context, objectSchema({
    left: { $ref: '/pair.json' },
    right: { $ref: '/pair.json' },
  }), {
    'client/pair.json': { $id: '/pair.json', ...pair },
    'protocol/root.json': { $id: '/root.json', title: 'network_document', ...pair },
  })
  const registry = await data.configure([{ path: '$.left', index: ['*'] }])
  assert.deepEqual(data.decode(registry, [2, 11, 12, 21, 22]), { left: [11, 12], right: [21, 22] })
  const network = registry.documents.find(document => document.domain === 'protocol')!
  assert.equal(registry.arrayReadsLength([network.schema]), false)
  await writeFile(data.configPath, JSON.stringify({
    version: '1.0.1', schemaDomains: { minecraft: ['client'], protocol: ['protocol'] },
    parsingStrategies: { minecraft: { arraysWithLength: [{ schemaId: '/pair.json', arrays: [{ path: '$' }] }] } },
  }))
  const allReferences = await SchemaRegistry.load(data.schemaRoot, { configPath: data.configPath })
  assert.deepEqual(data.decode(allReferences, [2, 11, 12, 2, 21, 22]), { left: [11, 12], right: [21, 22] })
})

test('Array length JSONPath accepts escaped names, unions, descendants, wildcard map fields and tuple slices', async context => {
  const data = await fixture(context, objectSchema({
    'a.b': objectSchema({ "x'y": pair }),
    nested: objectSchema({ nodes: pair }),
    map: { type: 'object', additionalProperties: objectSchema({ nodes: pair }) },
    tuple: { type: 'array', items: [pair, pair] },
  }))
  const registry = await data.configure([
    { path: "$ ['a.b'] ['x\\'y']" },
    { path: "$..['nodes']" },
    { path: '$.map.*.nodes' },
    { path: "$.tuple[0:2]" },
    { path: "$['nested','missing'].nodes" },
  ])
  assert.deepEqual(data.decode(registry, [2, 11, 12, 2, 21, 22, 1, 1, 107, 2, 31, 32, 2, 41, 42, 2, 51, 52]), {
    'a.b': { "x'y": [11, 12] }, nested: { nodes: [21, 22] }, map: { k: { nodes: [31, 32] } },
    tuple: [[41, 42], [51, 52]],
  })
})

test('Array length rules work for envelope roots, referenced oneOf and the built-in domain', async context => {
  const data = await fixture(context, {
    ...objectSchema({ format_version: { type: 'string' }, array_document: { $ref: '/payload.json' } }),
    title: 'Envelope',
  }, {
    'client/payload.json': { $id: '/payload.json', ...objectSchema({ nodes: { $ref: '/variant.json' } }) },
    'client/variant.json': { $id: '/variant.json', oneOf: [{ ...pair, 'x-ordinal-index': 5 }] },
  })
  await writeFile(data.configPath, JSON.stringify({
    version: '1.0.1', schemaDomains: {}, parsingStrategies: { '*': {
      documentTypes: [{ payloadKey: 'array_document', schemaTitles: [] }],
      arraysWithLength: [{ schemaId: '/root.json', arrays: [{ path: '$.array_document.nodes', index: 0 }] }],
    } },
  }))
  const registry = await SchemaRegistry.load(data.schemaRoot, { configPath: data.configPath })
  assert.deepEqual(data.decode(registry, [5, 2, 11, 12]), { nodes: [11, 12] })
})

test('Configuration 1.0.1 migrates older versions and skips malformed array length entries with shared warnings', async context => {
  const data = await fixture(context, pair)
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => warnings.push(values.join(' '))
  try {
    for (const version of ['1.0.0', '1.0.1']) {
      const registry = await data.configure([{ path: '$' }], version)
      assert.equal(registry.schemaConfig.version, '1.0.1')
      assert.deepEqual(data.decode(registry, version === '1.0.0' ? [11, 12] : [2, 11, 12]), [11, 12])
    }
    await writeFile(data.configPath, JSON.stringify({
      version: '1.0.1', schemaDomains: {}, parsingStrategies: { '*': { arraysWithLength: [
        null, { schemaId: 1, arrays: [] },
        { schemaId: '/root.json', arrays: [null, { path: '$[invalid]' }, { path: '$' }] },
      ] } },
    }))
    const config = await loadSchemaConfig({ configPath: data.configPath })
    assert.equal(strategyForDomain(config, '*').arraysWithLength.length, 1)
    assert.deepEqual(strategyForDomain(config, '*').arraysWithLength[0]?.arrays, [{ path: '$' }])
    assert.ok(warnings.every(warning => warning.startsWith('[schema-config]')))
    assert.ok(warnings.some(warning => warning.includes('RFC 9535')))
  } finally {
    console.warn = originalWarn
  }
})
