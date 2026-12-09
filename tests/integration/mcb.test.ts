import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { isMcb, parseBrarchive } from '../../src/core/archive/brarchive.js'
import { ToolError } from '../../src/diagnostics/errors.js'
import { McbDecoder } from '../../src/core/mcb/decoder.js'
import { SchemaRegistry } from '../../src/core/schema/registry.js'

const fixtureInput = path.resolve(process.cwd(), 'tests', 'input')
const fixtureSchemas = path.resolve(process.cwd(), 'tests', 'schemas')
const hasLocalFixtures = existsSync(fixtureInput) && existsSync(fixtureSchemas)

async function collectArchives(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      result.push(...(await collectArchives(fullPath)))
    } else if (entry.isFile() && entry.name.toLocaleLowerCase('en-US').endsWith('.brarchive')) {
      result.push(fullPath)
    }
  }
  return result.sort((left, right) => left.localeCompare(right, 'en-US'))
}

test('local fixtures parse every archive and process every MCB entry', { skip: !hasLocalFixtures }, async () => {
  const archivePaths = await collectArchives(fixtureInput)
  const decoder = new McbDecoder(await SchemaRegistry.load(fixtureSchemas))
  let mcbEntryCount = 0
  let decodedEntryCount = 0
  let restorationFailureCount = 0

  assert.ok(archivePaths.length > 0, `No .brarchive fixtures found under ${fixtureInput}`)
  for (const archivePath of archivePaths) {
    const archive = parseBrarchive(await readFile(archivePath))
    for (const entry of archive.entries.filter(candidate => isMcb(candidate.payload))) {
      mcbEntryCount += 1
      try {
        const result = decoder.decode(entry.payload)
        assert.doesNotThrow(() => JSON.stringify(result.value), `${archivePath} :: ${entry.name}`)
        decodedEntryCount += 1
      } catch (error) {
        assert.ok(error instanceof ToolError, `${archivePath} :: ${entry.name} threw an unexpected error: ${String(error)}`)
        restorationFailureCount += 1
      }
    }
  }
  assert.ok(mcbEntryCount > 0, `No MCB entries found under ${fixtureInput}`)
  assert.equal(decodedEntryCount + restorationFailureCount, mcbEntryCount)
})

const bezierArchive = path.join(fixtureInput, 'resource_packs', 'vanilla_1.21.0', '__brarchive', 'particles.brarchive')

test('local bezier particle fixture reads the count before four fixed nodes', {
  skip: !hasLocalFixtures || !existsSync(bezierArchive),
}, async () => {
  const archive = parseBrarchive(await readFile(bezierArchive))
  const entry = archive.entries.find(candidate => candidate.name === 'ominous_spawning_particle.json')
  assert.ok(entry)
  const decoded = new McbDecoder(await SchemaRegistry.load(fixtureSchemas)).decode(entry.payload)
  const effect = decoded.value.particle_effect as { curves: Record<string, { type: string; nodes: unknown[] }> }
  assert.equal(effect.curves['variable.speed']?.type, 'bezier')
  assert.equal(effect.curves['variable.speed']?.nodes.length, 4)
})
