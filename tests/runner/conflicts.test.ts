import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { run } from '../../src/runner.js'
import { makeArchive } from '../helpers/binary.js'

test('run detects merged conflicts, applies decisions, and supports split archives', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-conflicts-'))
  try {
    const inputRoot = path.join(temporaryRoot, 'input')
    const nestedDirectory = path.join(inputRoot, 'foo')
    await mkdir(nestedDirectory, { recursive: true })
    await writeFile(
      path.join(inputRoot, 'foo.brarchive'),
      makeArchive([
        { name: 'nested/same.txt', payload: Buffer.from('parent-one') },
        { name: 'nested/second.txt', payload: Buffer.from('parent-two') },
      ]),
    )
    await writeFile(
      path.join(nestedDirectory, 'nested.brarchive'),
      makeArchive([
        { name: 'same.txt', payload: Buffer.from('child-one') },
        { name: 'second.txt', payload: Buffer.from('child-two') },
      ]),
    )

    let coexistPrompts = 0
    const coexistOutput = path.join(temporaryRoot, 'coexist')
    const coexist = await run({
      inputPath: inputRoot,
      outputPath: coexistOutput,
      resolveConflict: async () => {
        coexistPrompts += 1
        return { action: 'coexist', applyToAll: true }
      },
    })
    assert.equal(coexist.conflictsDetected, 2)
    assert.equal(coexist.conflictsResolved.length, 2)
    assert.equal(coexistPrompts, 1)
    assert.ok(coexist.conflictsResolved.every(conflict => conflict.action === 'coexist'))
    const sameContents = [
      await readFile(path.join(coexistOutput, 'foo', 'nested', 'same.txt'), 'utf8'),
      await readFile(path.join(coexistOutput, 'foo', 'nested', 'same (1).txt'), 'utf8'),
    ].sort()
    assert.deepEqual(sameContents, ['child-one', 'parent-one'])

    const forcedOutput = path.join(temporaryRoot, 'forced-existing')
    await mkdir(path.join(forcedOutput, 'foo', 'nested'), { recursive: true })
    await writeFile(path.join(forcedOutput, 'foo', 'nested', 'same.txt'), 'old output one')
    await writeFile(path.join(forcedOutput, 'foo', 'nested', 'second.txt'), 'old output two')
    let forcedConflictPrompts = 0
    const forced = await run({
      inputPath: inputRoot,
      outputPath: forcedOutput,
      force: true,
      resolveConflict: async () => {
        forcedConflictPrompts += 1
        return { action: 'keep', applyToAll: true }
      },
    })
    assert.equal(forced.conflictsDetected, 2)
    assert.equal(forced.conflictsResolved.length, 2)
    assert.equal(forcedConflictPrompts, 1)
    assert.ok(forced.conflictsResolved.every(conflict => !conflict.existingSource.startsWith('Existing output file:')))
    assert.notEqual(await readFile(path.join(forcedOutput, 'foo', 'nested', 'same.txt'), 'utf8'), 'old output one')
    assert.notEqual(await readFile(path.join(forcedOutput, 'foo', 'nested', 'second.txt'), 'utf8'), 'old output two')

    const keepOutput = path.join(temporaryRoot, 'keep')
    await run({
      inputPath: inputRoot,
      outputPath: keepOutput,
      resolveConflict: async () => ({ action: 'keep', applyToAll: true }),
    })
    const kept = await readFile(path.join(keepOutput, 'foo', 'nested', 'same.txt'), 'utf8')
    await assert.rejects(access(path.join(keepOutput, 'foo', 'nested', 'same (1).txt')))

    const overwriteOutput = path.join(temporaryRoot, 'overwrite')
    await run({
      inputPath: inputRoot,
      outputPath: overwriteOutput,
      resolveConflict: async () => ({ action: 'overwrite', applyToAll: true }),
    })
    const overwritten = await readFile(path.join(overwriteOutput, 'foo', 'nested', 'same.txt'), 'utf8')
    assert.notEqual(overwritten, kept)

    const splitOutput = path.join(temporaryRoot, 'split')
    const split = await run({ inputPath: inputRoot, outputPath: splitOutput, splitArchives: true })
    assert.equal(split.conflictsDetected, 0)
    assert.equal(
      await readFile(path.join(splitOutput, 'foo.brarchive', 'nested', 'same.txt'), 'utf8'),
      'parent-one',
    )
    assert.equal(
      await readFile(path.join(splitOutput, 'foo', 'nested.brarchive', 'same.txt'), 'utf8'),
      'child-one',
    )

    await assert.rejects(
      run({ inputPath: inputRoot, outputPath: path.join(temporaryRoot, 'no-decision') }),
      /2 conflicts detected/,
    )
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const nonInteractive = spawnSync(
      process.execPath,
      [cliPath, inputRoot, '--output', path.join(temporaryRoot, 'non-interactive'), '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(nonInteractive.status, 1)
    assert.match(nonInteractive.stderr, /interactive terminal/)
    assert.match(nonInteractive.stderr, /2 conflicts detected/)

    const blockedOutput = path.join(temporaryRoot, 'blocked-parent')
    await mkdir(blockedOutput, { recursive: true })
    await writeFile(path.join(blockedOutput, 'foo'), 'existing file')
    await assert.rejects(
      run({ inputPath: inputRoot, outputPath: blockedOutput, splitArchives: true, overwrite: true }),
      /Output directory path conflicts with an existing file/,
    )
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})
