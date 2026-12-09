import assert from 'node:assert/strict'
import test from 'node:test'
import { parseBrarchive } from '../../src/core/archive/brarchive.js'
import { makeArchive } from '../helpers/binary.js'

test('parseBrarchive extracts indexed payloads', () => {
  const archive = parseBrarchive(
    makeArchive([
      { name: 'one.json', payload: Buffer.from('one') },
      { name: 'nested/two.bin', payload: Buffer.from([1, 2, 3]) },
    ]),
  )
  assert.equal(archive.version, 1)
  assert.deepEqual(
    archive.entries.map(entry => [entry.name, [...entry.payload]]),
    [
      ['one.json', [111, 110, 101]],
      ['nested/two.bin', [1, 2, 3]],
    ],
  )
})

test('parseBrarchive rejects path traversal', () => {
  assert.throws(() => parseBrarchive(makeArchive([{ name: '../escape', payload: Buffer.alloc(0) }])), /path traversal/)
})
