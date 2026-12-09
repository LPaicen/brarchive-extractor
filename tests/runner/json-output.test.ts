import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { run } from '../../src/runner.js'
import { makeArchive } from '../helpers/binary.js'

test('run formats non-MCB JSON only when requested', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-json-format-'))
  try {
    const archivePath = path.join(temporaryRoot, 'json.brarchive')
    const originalJson = '{\n    "name": "sample",\n    "values": [1, 2]\n}\n'
    const commentedJson =
      '{\n    // line comment\n    "name": /* block comment */ "sample",\n    "values": [1, 2]\n}\n'
    await writeFile(
      archivePath,
      makeArchive([
        { name: 'data.json', payload: Buffer.from(originalJson) },
        { name: 'commented.json', payload: Buffer.from(commentedJson) },
        { name: 'data.txt', payload: Buffer.from(originalJson) },
      ]),
    )

    const untouchedOutput = path.join(temporaryRoot, 'untouched')
    await run({ inputPath: archivePath, outputPath: untouchedOutput, jsonFormat: 'compact' })
    assert.equal(await readFile(path.join(untouchedOutput, 'data.json'), 'utf8'), originalJson)
    assert.equal(await readFile(path.join(untouchedOutput, 'commented.json'), 'utf8'), commentedJson)
    assert.equal(await readFile(path.join(untouchedOutput, 'data.txt'), 'utf8'), originalJson)

    const compactOutput = path.join(temporaryRoot, 'compact')
    const compactRun = await run({
      inputPath: archivePath,
      outputPath: compactOutput,
      jsonFormat: 'compact',
      formatAllJson: true,
    })
    assert.equal(await readFile(path.join(compactOutput, 'data.json'), 'utf8'), '{"name":"sample","values":[1,2]}')
    assert.equal(
      await readFile(path.join(compactOutput, 'commented.json'), 'utf8'),
      '{// line comment\n"name":/* block comment */"sample","values":[1,2]}',
    )
    assert.equal(await readFile(path.join(compactOutput, 'data.txt'), 'utf8'), originalJson)
    assert.equal(compactRun.archives[0]!.formattedJson, 2)

    const tabOutput = path.join(temporaryRoot, 'tabs')
    await run({
      inputPath: archivePath,
      outputPath: tabOutput,
      formatAllJson: true,
      indentSize: 1,
      indentCharacter: 'tab',
    })
    assert.equal(
      await readFile(path.join(tabOutput, 'data.json'), 'utf8'),
      '{\n\t"name": "sample",\n\t"values": [\n\t\t1,\n\t\t2\n\t]\n}\n',
    )
    assert.equal(
      await readFile(path.join(tabOutput, 'commented.json'), 'utf8'),
      '{\n\t// line comment\n\t"name": /* block comment */ "sample",\n\t"values": [\n\t\t1,\n\t\t2\n\t]\n}\n',
    )

    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cliOutput = path.join(temporaryRoot, 'cli-compact')
    const cliRun = spawnSync(process.execPath, [cliPath, archivePath, '-o', cliOutput, '-j', 'compact', '-J'], {
      encoding: 'utf8',
    })
    assert.equal(cliRun.status, 0, cliRun.stderr)
    assert.equal(await readFile(path.join(cliOutput, 'data.json'), 'utf8'), '{"name":"sample","values":[1,2]}')
    assert.equal(
      await readFile(path.join(cliOutput, 'commented.json'), 'utf8'),
      '{// line comment\n"name":/* block comment */"sample","values":[1,2]}',
    )

    const jsonOnlyOutput = path.join(temporaryRoot, 'cli-json-only')
    const jsonOnlyRun = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', jsonOnlyOutput, '--json-only', '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(jsonOnlyRun.status, 0, jsonOnlyRun.stderr)
    assert.equal(await readFile(path.join(jsonOnlyOutput, 'data.json'), 'utf8'), originalJson)
    assert.equal(await readFile(path.join(jsonOnlyOutput, 'commented.json'), 'utf8'), commentedJson)
    await assert.rejects(access(path.join(jsonOnlyOutput, 'data.txt')))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('json-only filters archive entries and ordinary directory source files', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-json-only-'))
  try {
    const inputRoot = path.join(temporaryRoot, 'input')
    await mkdir(inputRoot, { recursive: true })
    await writeFile(path.join(inputRoot, 'source.JSON'), '{"source":true}\n')
    await writeFile(path.join(inputRoot, 'source.txt'), 'ignored source')
    const rawMcb = Buffer.from([0x7f, 0x4d, 0x43, 0x42, 0x01])
    await writeFile(
      path.join(inputRoot, 'content.brarchive'),
      makeArchive([
        { name: 'archive.json', payload: Buffer.from('{"archive":true}\n') },
        { name: 'compiled.bin', payload: rawMcb },
        { name: 'archive.txt', payload: Buffer.from('ignored entry') },
      ]),
    )

    const outputRoot = path.join(temporaryRoot, 'output')
    const summary = await run({ inputPath: inputRoot, outputPath: outputRoot, jsonOnly: true })

    assert.equal(await readFile(path.join(outputRoot, 'source.JSON'), 'utf8'), '{"source":true}\n')
    await assert.rejects(access(path.join(outputRoot, 'source.txt')))
    assert.equal(await readFile(path.join(outputRoot, 'content', 'archive.json'), 'utf8'), '{"archive":true}\n')
    assert.deepEqual(await readFile(path.join(outputRoot, 'content', 'compiled.bin')), rawMcb)
    await assert.rejects(access(path.join(outputRoot, 'content', 'archive.txt')))
    assert.equal(summary.sourceFiles.selectedFiles, 1)
    assert.equal(summary.sourceFiles.skippedFiles, 1)
    assert.equal(summary.archives[0]!.selectedEntries, 2)
    assert.equal(summary.archives[0]!.skippedEntries, 1)
    assert.equal(summary.archives[0]!.mcbEntries, 1)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})
