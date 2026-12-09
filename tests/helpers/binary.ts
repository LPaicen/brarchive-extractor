import assert from 'node:assert/strict'
import { BRARCHIVE_MAGIC } from '../../src/core/archive/brarchive.js'

export function makeArchive(entries: Array<{ name: string; payload: Buffer }>): Buffer {
  const tableSize = entries.length * 256
  const dataSize = entries.reduce((sum, entry) => sum + entry.payload.length, 0)
  const result = Buffer.alloc(16 + tableSize + dataSize)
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

export function mcbString(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  assert.ok(bytes.length < 128)
  return Buffer.concat([Buffer.from([bytes.length]), bytes])
}

export function makeMcb(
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
