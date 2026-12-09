import { createToolError } from '../../diagnostics/index.js'
import { BinaryReader } from './binary-reader.js'
import { ToolError } from '../../diagnostics/errors.js'
import {
  BETA_VERSION_COMPONENT,
  MAX_CONTAINER_ITEMS,
  MCB_MAGIC,
} from './schema-rules.js'
import { SchemaRegistry } from '../schema/registry.js'
import type { JsonSchema, SchemaDocument } from '../schema/types.js'

export interface BinaryHeader {
  major: number
  minor: number
  patch: number
  preRelease: string
  buildMeta: string
  formatVersion: string
  payloadKey: string
}

export interface McbDecodeResult {
  header: BinaryHeader
  schemaId: string
  schemaVersion?: string
  value: Record<string, unknown>
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function schemaType(schema: JsonSchema): string | undefined {
  return Array.isArray(schema.type) ? schema.type.find(value => value !== 'null') : schema.type
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5
  for (const byte of Buffer.from(value, 'utf8')) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function formatHex32(value: number): string {
  return `0x${value.toString(16).padStart(8, '0').toUpperCase()}`
}

function formatBinaryHeaderVersion(
  major: number,
  minor: number,
  patch: number,
  preRelease: string,
  buildMeta: string,
): string {
  if (
    major === BETA_VERSION_COMPONENT &&
    minor === BETA_VERSION_COMPONENT &&
    patch === BETA_VERSION_COMPONENT &&
    preRelease === 'beta' &&
    buildMeta === ''
  ) {
    return 'beta'
  }

  return `${major}.${minor}.${patch}${preRelease === '' ? '' : `-${preRelease}`}${
    buildMeta === '' ? '' : `+${buildMeta}`
  }`
}

function mergeReference(target: JsonSchema, source: JsonSchema): JsonSchema {
  const { $ref: _sourceReference, ...sourceMetadata } = source
  return { ...target, ...sourceMetadata }
}

export class McbDecoder {
  readonly registry: SchemaRegistry
  #reader!: BinaryReader
  #schemaAncestry: JsonSchema[] = []

  constructor(registry: SchemaRegistry) {
    this.registry = registry
  }

  decode(buffer: Buffer): McbDecodeResult {
    this.#reader = new BinaryReader(buffer)
    const magicOffset = this.#reader.offset
    const magic = this.#reader.readUint32('MCB magic')
    if (magic !== MCB_MAGIC) {
      throw createToolError('invalid-mcb', `Invalid MCB magic: ${formatHex32(magic)}`, { offset: magicOffset })
    }

    const major = this.#reader.readUint16('MCB format version major component')
    const minor = this.#reader.readUint16('MCB format version minor component')
    const patch = this.#reader.readUint16('MCB format version patch component')
    const preRelease = this.#reader.readString('MCB format version pre-release component')
    const buildMeta = this.#reader.readString('MCB format version build metadata component')
    const formatVersion = formatBinaryHeaderVersion(major, minor, patch, preRelease, buildMeta)
    const payloadKey = this.#reader.readString('MCB payload key')
    const root = this.registry.selectRoot(payloadKey, formatVersion)
    this.#schemaAncestry = [...this.registry.schemaAncestry(root)]

    const decoded = this.#decodeNode(root.schema, root, `$.${payloadKey}`)
    if (this.#reader.remaining !== 0) {
      throw createToolError(
        'trailing-data',
        `Root payload left ${this.#reader.remaining} trailing bytes (read 0x${this.#reader.offset.toString(16)} / 0x${buffer.length.toString(16)})`,
        { offset: this.#reader.offset, schemaPath: `$.${payloadKey}` },
      )
    }

    const value: Record<string, unknown> = !this.registry.documentIncludesFormatVersion(payloadKey, root.domain)
      ? { [payloadKey]: decoded }
      : { format_version: formatVersion, [payloadKey]: decoded }
    return {
      header: { major, minor, patch, preRelease, buildMeta, formatVersion, payloadKey },
      schemaId: root.id,
      schemaVersion: root.version,
      value,
    }
  }

  #withContext<T>(schemaPath: string, action: () => T): T {
    const start = this.#reader.offset
    try {
      return action()
    } catch (error) {
      if (error instanceof ToolError && error.schemaPath === undefined) {
        throw createToolError(error.kind, error.message, {
          offset: error.offset ?? start,
          schemaPath,
          cause: error,
        })
      }
      throw error
    }
  }

  #decodeNode(schema: JsonSchema, document: SchemaDocument, schemaPath: string, reference?: JsonSchema): unknown {
    this.#schemaAncestry.push(schema)
    try {
      return this.#withContext(schemaPath, () => {
        if (reference !== undefined) schema = mergeReference(schema, reference)
        if (typeof schema.$ref === 'string') {
          const resolved = this.registry.resolve(schema.$ref, document)
          return this.#decodeNode(resolved.schema, resolved.document, schemaPath, schema)
        }

        if (Array.isArray(schema.oneOf)) {
          return this.#decodeOneOf(schema, document, schemaPath)
        }

        const type = schemaType(schema)
        switch (type) {
          case 'object':
            return this.#decodeObject(schema, document, schemaPath)
          case 'array':
            return this.#decodeArray(schema, document, schemaPath)
          case 'string':
            return this.#decodeString(schema, schemaPath)
          case 'boolean':
            return this.#reader.readBool(schemaPath)
          case 'number':
          case 'integer':
            return this.#decodeNumber(schema, schemaPath)
          case undefined:
            if (schema.properties !== undefined || schema.additionalProperties !== undefined) {
              return this.#decodeObject(schema, document, schemaPath)
            }
            throw createToolError('unsupported-schema', `Schema does not have a decodable type: ${document.displayPath}`, {
              offset: this.#reader.offset,
              schemaPath,
            })
          default:
            throw createToolError('unsupported-schema', `Unsupported schema type ${JSON.stringify(type)}`, {
              offset: this.#reader.offset,
              schemaPath,
            })
        }
      })
    } finally {
      this.#schemaAncestry.pop()
    }
  }

  #decodeOneOf(schema: JsonSchema, document: SchemaDocument, schemaPath: string): unknown {
    const variants = schema.oneOf!
    const title = schema.title?.toLocaleLowerCase('en-US') ?? ''

    if (title === 'tradeitemlist') {
      const itemSchema = variants[0]
      if (itemSchema === undefined) {
        throw createToolError('unsupported-schema', 'TradeItemList schema has no direct item branch', {
          offset: this.#reader.offset,
          schemaPath,
        })
      }
      const count = this.#readContainerCount(schemaPath)
      const items: unknown[] = []
      for (let index = 0; index < count; index += 1) {
        items.push(this.#decodeNode(itemSchema, document, `${schemaPath}.choice[${index}]`))
      }
      return count === 1 ? items[0] : { choice: items }
    }

    const usesVariantTag =
      variants.some(variant => typeof variant['x-ordinal-index'] === 'number') ||
      this.registry.oneOfUsesVariantTag(title, document.domain)

    if (usesVariantTag) {
      const tagOffset = this.#reader.offset
      const tag = this.#reader.readUint8(`${schemaPath} oneOf tag`)
      const variant = variants.find((candidate, index) => (candidate['x-ordinal-index'] ?? index) === tag)
      if (variant === undefined) {
        throw createToolError('decode-error', `${schemaPath} has no branch for oneOf tag ${tag}`, {
          offset: tagOffset,
          schemaPath,
        })
      }
      return this.#decodeNode(variant, document, `${schemaPath}<${tag}>`)
    }

    if (title === 'molang string') {
      const stringVariant = variants.find(variant => this.#resolvedSchemaType(variant, document) === 'string')
      if (stringVariant !== undefined) {
        return this.#decodeNode(stringVariant, document, schemaPath)
      }
    }

    const preferredType = this.registry.preferredOneOfType(title, document.domain)
    if (preferredType !== undefined) {
      const preferredVariant = variants.find(variant => this.#resolvedSchemaType(variant, document) === preferredType)
      if (preferredVariant !== undefined) {
        return this.#decodeNode(preferredVariant, document, schemaPath)
      }
    }

    if (variants.length === 1) {
      return this.#decodeNode(variants[0]!, document, schemaPath)
    }

    throw createToolError(
      'unsupported-schema',
      `Cannot determine the binary branch of oneOf ${JSON.stringify(schema.title ?? document.displayPath)} without x-ordinal-index`,
      { offset: this.#reader.offset, schemaPath },
    )
  }

  #resolvedSchemaType(schema: JsonSchema, document: SchemaDocument): string | undefined {
    let currentSchema = schema
    let currentDocument = document
    const visited = new Set<string>()
    while (typeof currentSchema.$ref === 'string') {
      const key = `${currentDocument.id}\0${currentSchema.$ref}`
      if (visited.has(key)) {
        return undefined
      }
      visited.add(key)
      const resolved = this.registry.resolve(currentSchema.$ref, currentDocument)
      currentSchema = resolved.schema
      currentDocument = resolved.document
    }
    return schemaType(currentSchema)
  }

  #decodeString(schema: JsonSchema, schemaPath: string): string {
    const value = this.#reader.readString(schemaPath)
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      throw createToolError('decode-error', `Enum value ${JSON.stringify(value)} at ${schemaPath} is not in the schema`, {
        offset: this.#reader.offset,
        schemaPath,
      })
    }
    return value
  }

  #decodeNumber(schema: JsonSchema, schemaPath: string): number | string {
    const underlying = schema['x-underlying-type']
    switch (underlying) {
      case 'uint8':
        return this.#reader.readUint8(schemaPath)
      case 'int8':
        return this.#reader.readInt8(schemaPath)
      case 'uint16':
        return this.#reader.readUint16(schemaPath)
      case 'int16':
        return this.#reader.readInt16(schemaPath)
      case 'uint32':
        return this.#reader.readUint32(schemaPath)
      case 'int32':
        return this.#reader.readInt32(schemaPath)
      case 'uint64':
        return this.#reader.readUint64(schemaPath)
      case 'int64':
        return this.#reader.readInt64(schemaPath)
      case 'float':
        return this.#reader.readFloat32(schemaPath)
      case 'double':
        return this.#reader.readFloat64(schemaPath)
      default:
        throw createToolError(
          'unsupported-schema',
          `${schemaPath} is numeric, but its schema has no supported x-underlying-type (received ${JSON.stringify(underlying)})`,
          { offset: this.#reader.offset, schemaPath },
        )
    }
  }

  #readContainerCount(schemaPath: string): number {
    const offset = this.#reader.offset
    const count = this.#reader.readVarUint32(`${schemaPath} count`)
    if (count > MAX_CONTAINER_ITEMS) {
      throw createToolError('decode-error', `${schemaPath} item count ${count} exceeds the limit ${MAX_CONTAINER_ITEMS}`, {
        offset,
        schemaPath,
      })
    }
    return count
  }

  #decodeArray(schema: JsonSchema, document: SchemaDocument, schemaPath: string): unknown[] {
    if (schema.items === undefined) {
      throw createToolError('unsupported-schema', `Array schema at ${schemaPath} is missing items`, {
        offset: this.#reader.offset,
        schemaPath,
      })
    }

    const forcedLength = this.registry.arrayReadsLength(this.#schemaAncestry)
    if (Array.isArray(schema.items)) {
      const count = forcedLength ? this.#readContainerCount(schemaPath) : schema.items.length
      if (count > schema.items.length) {
        throw createToolError('decode-error', `Tuple length ${count} at ${schemaPath} exceeds its ${schema.items.length} item schemas`, {
          offset: this.#reader.offset,
          schemaPath,
        })
      }
      return schema.items.slice(0, count).map((item, index) => this.#decodeNode(item, document, `${schemaPath}[${index}]`))
    }

    const fixedLength =
      typeof schema.minItems === 'number' && schema.minItems === schema.maxItems ? schema.minItems : undefined
    const count = forcedLength ? this.#readContainerCount(schemaPath) : fixedLength ?? this.#readContainerCount(schemaPath)
    if (count > MAX_CONTAINER_ITEMS) {
      throw createToolError('decode-error', `Array length ${count} at ${schemaPath} exceeds the limit`, {
        offset: this.#reader.offset,
        schemaPath,
      })
    }

    const result: unknown[] = []
    for (let index = 0; index < count; index += 1) {
      result.push(this.#decodeNode(schema.items, document, `${schemaPath}[${index}]`))
    }
    return result
  }

  #isComponentStorage(schema: JsonSchema): boolean {
    const properties = Object.keys(schema.properties ?? {})
    return (
      properties.length > 0 &&
      properties.every(name => name.includes(':')) &&
      properties.every(name => schema.properties?.[name]?.['x-ordinal-index'] === undefined)
    )
  }

  #decodeComponentStorage(schema: JsonSchema, document: SchemaDocument, schemaPath: string): Record<string, unknown> {
    const properties = schema.properties ?? {}
    const byComponentId = new Map<number, { name: string; schema: JsonSchema }>()
    for (const [name, componentSchema] of Object.entries(properties)) {
      const componentId = fnv1a(name)
      if (byComponentId.has(componentId)) {
        throw createToolError('unsupported-schema', `Component ID collision: ${name} / ${byComponentId.get(componentId)!.name}`, {
          offset: this.#reader.offset,
          schemaPath,
        })
      }
      byComponentId.set(componentId, { name, schema: componentSchema })
    }

    const countOffset = this.#reader.offset
    const count = this.#reader.readUint32(`${schemaPath} component count`)
    if (count > MAX_CONTAINER_ITEMS) {
      throw createToolError('decode-error', `${schemaPath} component count ${count} exceeds the limit ${MAX_CONTAINER_ITEMS}`, {
        offset: countOffset,
        schemaPath,
      })
    }
    const result: Record<string, unknown> = {}
    for (let index = 0; index < count; index += 1) {
      const componentIdOffset = this.#reader.offset
      const componentId = this.#reader.readUint32(`${schemaPath} component ID`)
      const component = byComponentId.get(componentId)
      if (component === undefined) {
        throw createToolError(
          'missing-schema',
          `Component ID ${formatHex32(componentId)} at ${schemaPath} has no matching schema (${byComponentId.size} component names loaded)`,
          { offset: componentIdOffset, schemaPath },
        )
      }
      if (hasOwn(result, component.name)) {
        throw createToolError('decode-error', `${schemaPath} contains duplicate component ${component.name}`, {
          offset: componentIdOffset,
          schemaPath,
        })
      }
      result[component.name] = this.#decodeNode(component.schema, document, `${schemaPath}.${component.name}`)
    }
    return result
  }

  #decodeMap(schema: JsonSchema, document: SchemaDocument, schemaPath: string): Record<string, unknown> {
    if (typeof schema.additionalProperties !== 'object' || schema.additionalProperties === null) {
      throw createToolError('unsupported-schema', `additionalProperties at ${schemaPath} is not a decodable schema`, {
        offset: this.#reader.offset,
        schemaPath,
      })
    }

    const count = this.#readContainerCount(schemaPath)
    const result: Record<string, unknown> = {}
    const keyType = schema['x-key-underlying-type'] ?? 'string'
    for (let index = 0; index < count; index += 1) {
      let key: string
      if (keyType === 'string') {
        key = this.#reader.readString(`${schemaPath} key`)
      } else if (keyType === 'float') {
        key = String(this.#reader.readFloat32(`${schemaPath} key`))
      } else if (keyType === 'int32') {
        key = String(this.#reader.readInt32(`${schemaPath} key`))
      } else {
        throw createToolError('unsupported-schema', `${schemaPath} does not support map key type ${keyType}`, {
          offset: this.#reader.offset,
          schemaPath,
        })
      }

      if (hasOwn(result, key)) {
        throw createToolError('decode-error', `${schemaPath} contains duplicate map key ${JSON.stringify(key)}`, {
          offset: this.#reader.offset,
          schemaPath,
        })
      }
      result[key] = this.#decodeNode(schema.additionalProperties, document, `${schemaPath}.${key}`)
    }
    return result
  }

  #decodeObject(schema: JsonSchema, document: SchemaDocument, schemaPath: string): Record<string, unknown> {
    if (this.#isComponentStorage(schema)) {
      return this.#decodeComponentStorage(schema, document, schemaPath)
    }

    const properties = Object.entries(schema.properties ?? {})
    if (properties.length === 0 && schema.additionalProperties !== undefined) {
      return this.#decodeMap(schema, document, schemaPath)
    }
    if (properties.length === 0) {
      return {}
    }

    const missingOrdinals = properties.filter(([, property]) => typeof property['x-ordinal-index'] !== 'number')
    if (missingOrdinals.length > 0) {
      throw createToolError(
        'unsupported-schema',
        `Fields at ${schemaPath} are missing x-ordinal-index: ${missingOrdinals.map(([name]) => name).join(', ')}`,
        { offset: this.#reader.offset, schemaPath },
      )
    }

    properties.sort((left, right) => left[1]['x-ordinal-index']! - right[1]['x-ordinal-index']!)
    const ordinals = new Set<number>()
    for (const [name, property] of properties) {
      const ordinal = property['x-ordinal-index']!
      if (ordinals.has(ordinal)) {
        throw createToolError('unsupported-schema', `${schemaPath} has duplicate x-ordinal-index ${ordinal} (field ${name})`, {
          offset: this.#reader.offset,
          schemaPath,
        })
      }
      ordinals.add(ordinal)
    }

    const required = new Set(schema.required ?? [])
    const result: Record<string, unknown> = {}
    for (const [name, property] of properties) {
      const propertyPath = `${schemaPath}.${name}`
      const isUnconditional = required.has(name) || hasOwn(property, 'default')
      if (!isUnconditional && !this.#reader.readBool(`${propertyPath} presence`)) {
        continue
      }
      result[name] = this.#decodeNode(property, document, propertyPath)
    }
    return result
  }
}
