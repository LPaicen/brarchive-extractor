import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { run, type ProgressInfo } from '../../src/runner.js'
import { makeArchive } from '../helpers/binary.js'

test('run controls overwrite, force clearing, reports, and progress events', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-runner-'))
  try {
    const archivePath = path.join(temporaryRoot, 'sample.brarchive')
    const outputPath = path.join(temporaryRoot, 'output')
    const reportPath = path.join(outputPath, '.brarchive-report.json')
    await writeFile(archivePath, makeArchive([{ name: 'nested/value.txt', payload: Buffer.from('payload') }]))

    const firstRun = await run({ inputPath: archivePath, outputPath })
    assert.equal(firstRun.archiveErrors, 0)
    assert.equal(await readFile(path.join(outputPath, 'nested', 'value.txt'), 'utf8'), 'payload')
    await assert.rejects(access(reportPath))

    await assert.rejects(run({ inputPath: archivePath, outputPath }), /--overwrite.*--force/)

    const progress: ProgressInfo[] = []
    let overwritePrompts = 0
    const overwriteRun = await run({
      inputPath: archivePath,
      outputPath,
      overwrite: true,
      report: true,
      resolveConflict: async () => {
        overwritePrompts += 1
        return { action: 'overwrite', applyToAll: true }
      },
      onProgress: event => progress.push(event),
    })
    assert.equal(overwriteRun.archiveErrors, 0)
    assert.equal(overwriteRun.conflictsDetected, 0)
    assert.equal(overwritePrompts, 0)
    const report = JSON.parse(await readFile(reportPath, 'utf8')) as { entries: number; failures: unknown[] }
    assert.equal(report.entries, 1)
    assert.deepEqual(report.failures, [])
    assert.deepEqual(
      progress.map(event => event.phase),
      ['archive-start', 'entry', 'archive-complete'],
    )
    assert.equal(progress[1]!.entry, 'nested/value.txt')
    assert.equal(progress[1]!.entryIndex, 1)
    assert.equal(progress[1]!.entryCount, 1)
    assert.deepEqual(
      progress.map(event => [event.overallIndex, event.overallCount]),
      [
        [0, 2],
        [0, 2],
        [2, 2],
      ],
    )

    const stalePath = path.join(outputPath, 'stale.txt')
    await writeFile(stalePath, 'remove me')
    const forcedRun = await run({ inputPath: archivePath, outputPath, force: true })
    assert.equal(forcedRun.conflictsDetected, 0)
    assert.equal(await readFile(path.join(outputPath, 'nested', 'value.txt'), 'utf8'), 'payload')
    await assert.rejects(access(stalePath))
    await assert.rejects(access(reportPath))

    await assert.rejects(
      run({ inputPath: archivePath, outputPath, overwrite: true, force: true }),
      /--overwrite cannot be combined with --force/,
    )
    await assert.rejects(
      run({ inputPath: archivePath, outputPath: temporaryRoot, force: true }),
      /--force output root must not contain the input path/,
    )

    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cliOutputPath = path.join(temporaryRoot, 'cli-output')
    const cliRun = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', cliOutputPath, '-p', '--list-all'],
      { encoding: 'utf8' },
    )
    assert.equal(cliRun.status, 0, cliRun.stderr)
    assert.match(cliRun.stdout, /Report:/)
    assert.equal(cliRun.stderr, '')

    const overwrittenCliRun = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', cliOutputPath, '-w', '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(overwrittenCliRun.status, 0, overwrittenCliRun.stderr)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('run continues by default and supports fail-fast processing', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-fail-fast-'))
  try {
    const archivePath = path.join(temporaryRoot, 'failure.brarchive')
    await writeFile(
      archivePath,
      makeArchive([
        { name: 'invalid.json', payload: Buffer.from('{ invalid') },
        { name: 'after.txt', payload: Buffer.from('processed') },
      ]),
    )

    const continuedOutput = path.join(temporaryRoot, 'continued')
    const continued = await run({ inputPath: archivePath, outputPath: continuedOutput, formatAllJson: true })
    assert.equal(continued.interrupted, false)
    assert.equal(continued.failures.length, 1)
    assert.equal(await readFile(path.join(continuedOutput, 'invalid.json'), 'utf8'), '{ invalid')
    assert.equal(await readFile(path.join(continuedOutput, 'after.txt'), 'utf8'), 'processed')

    const discardedOutput = path.join(temporaryRoot, 'discarded')
    const discarded = await run({
      inputPath: archivePath,
      outputPath: discardedOutput,
      formatAllJson: true,
      preserveFailed: false,
    })
    assert.equal(discarded.failures.length, 1)
    await assert.rejects(access(path.join(discardedOutput, 'invalid.json')))
    assert.equal(await readFile(path.join(discardedOutput, 'after.txt'), 'utf8'), 'processed')

    const stoppedOutput = path.join(temporaryRoot, 'stopped')
    const stopped = await run({
      inputPath: archivePath,
      outputPath: stoppedOutput,
      formatAllJson: true,
      failFast: true,
      preserveFailed: false,
      report: true,
    })
    assert.equal(stopped.interrupted, true)
    assert.equal(stopped.archives[0]!.processedEntries, 1)
    assert.equal(stopped.archives[0]!.interrupted, true)
    assert.equal(await readFile(path.join(stoppedOutput, 'invalid.json'), 'utf8'), '{ invalid')
    await assert.rejects(access(path.join(stoppedOutput, 'after.txt')))
    const stoppedReport = JSON.parse(await readFile(path.join(stoppedOutput, '.brarchive-report.json'), 'utf8')) as {
      interrupted: boolean
      failedJson: number
    }
    assert.equal(stoppedReport.interrupted, true)
    assert.equal(stoppedReport.failedJson, 1)

    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const summaryOutput = path.join(temporaryRoot, 'summary')
    const concise = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', summaryOutput, '--format-all-json'],
      { encoding: 'utf8' },
    )
    assert.equal(concise.status, 2)
    assert.match(concise.stdout, /^\[INCOMPLETE\]/)
    assert.doesNotMatch(concise.stdout, /^\[FAILED\]/)
    assert.match(concise.stdout, /Extraction completed/)
    assert.match(concise.stdout, /Issues: 1; use --list for details/)
    assert.doesNotMatch(concise.stdout, /Archive results:/)
    assert.equal(concise.stderr, '')

    const listedOutput = path.join(temporaryRoot, 'listed')
    const listed = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', listedOutput, '--format-all-json', '--list'],
      { encoding: 'utf8' },
    )
    assert.equal(listed.status, 2)
    assert.doesNotMatch(listed.stdout, /Archive results:/)
    assert.match(listed.stdout, /Entry failures:/)
    assert.doesNotMatch(listed.stdout, /use --list for details/)

    const allResultsOutput = path.join(temporaryRoot, 'all-results')
    const allResults = spawnSync(
      process.execPath,
      [cliPath, archivePath, '--output', allResultsOutput, '--format-all-json', '-L'],
      { encoding: 'utf8' },
    )
    assert.equal(allResults.status, 2)
    assert.match(allResults.stdout, /Archive results:/)
    assert.match(allResults.stdout, /\[INCOMPLETE\]/)
    assert.match(allResults.stdout, /Entry failures:/)
    assert.doesNotMatch(allResults.stdout, /use --list for details/)

    const shortFailureOutput = path.join(temporaryRoot, 'short-failure-options')
    const shortFailureRun = spawnSync(
      process.execPath,
      [cliPath, archivePath, '-o', shortFailureOutput, '-J', '-F', '-D'],
      { encoding: 'utf8' },
    )
    assert.equal(shortFailureRun.status, 2, shortFailureRun.stderr)
    assert.match(shortFailureRun.stdout, /Extraction stopped/)

    const removedShortFormatOption = spawnSync(process.execPath, [cliPath, archivePath, '-a'], {
      encoding: 'utf8',
    })
    assert.equal(removedShortFormatOption.status, 1)
    assert.match(removedShortFormatOption.stderr, /Unknown option: -a/)

    const removedResultsOption = spawnSync(process.execPath, [cliPath, archivePath, '--show-all-results'], {
      encoding: 'utf8',
    })
    assert.equal(removedResultsOption.status, 1)
    assert.match(removedResultsOption.stderr, /Unknown option: --show-all-results/)

    const colorEnvironment: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '1' }
    delete colorEnvironment.NO_COLOR
    const coloredHelp = spawnSync(process.execPath, [cliPath, '--help'], {
      encoding: 'utf8',
      env: colorEnvironment,
    })
    assert.equal(coloredHelp.status, 0)
    assert.match(coloredHelp.stdout, /\u001b\[/)
    assert.match(coloredHelp.stdout, /brax/)
    assert.match(coloredHelp.stdout, /--in-place/)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('run can omit empty archive and source directories without retaining reports', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-empty-directories-'))
  try {
    const emptyArchive = path.join(temporaryRoot, 'empty.brarchive')
    await writeFile(emptyArchive, makeArchive([]))

    const directOutput = path.join(temporaryRoot, 'direct-output')
    const directRun = await run({
      inputPath: emptyArchive,
      outputPath: directOutput,
      report: true,
      omitEmptyDirectories: true,
    })
    assert.equal(directRun.archiveErrors, 0)
    assert.equal(directRun.archives[0]!.reportPath, undefined)
    await assert.rejects(access(directOutput))

    const discardedArchive = path.join(temporaryRoot, 'discarded.brarchive')
    await writeFile(discardedArchive, makeArchive([{ name: 'invalid.json', payload: Buffer.from('{ invalid') }]))
    const discardedOutput = path.join(temporaryRoot, 'discarded-output')
    const discardedRun = await run({
      inputPath: discardedArchive,
      outputPath: discardedOutput,
      report: true,
      formatAllJson: true,
      preserveFailed: false,
      omitEmptyDirectories: true,
    })
    assert.equal(discardedRun.failures.length, 1)
    assert.equal(discardedRun.archives[0]!.reportPath, undefined)
    await assert.rejects(access(discardedOutput))

    const inputRoot = path.join(temporaryRoot, 'input')
    await mkdir(path.join(inputRoot, 'source-empty', 'nested'), { recursive: true })
    await writeFile(
      path.join(inputRoot, 'content.brarchive'),
      makeArchive([{ name: 'value.txt', payload: Buffer.from('value') }]),
    )
    await writeFile(path.join(inputRoot, 'filtered.brarchive'), makeArchive([{ name: 'ignored.txt', payload: Buffer.from('ignored') }]))

    const populatedOutput = path.join(temporaryRoot, 'populated-output')
    await run({ inputPath: inputRoot, outputPath: populatedOutput, omitEmptyDirectories: true })
    assert.equal(await readFile(path.join(populatedOutput, 'content', 'value.txt'), 'utf8'), 'value')
    await assert.rejects(access(path.join(populatedOutput, 'source-empty')))

    const directoryOutput = path.join(temporaryRoot, 'directory-output')
    await run({
      inputPath: inputRoot,
      outputPath: directoryOutput,
      mcbOnly: true,
      report: true,
      omitEmptyDirectories: true,
    })
    await assert.rejects(access(path.join(directoryOutput, 'source-empty')))
    await assert.rejects(access(path.join(directoryOutput, 'content')))
    await assert.rejects(access(path.join(directoryOutput, 'filtered')))
    await assert.rejects(access(directoryOutput))

    const cliOutput = path.join(temporaryRoot, 'cli-output')
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cliRun = spawnSync(
      process.execPath,
      [cliPath, emptyArchive, '--output', cliOutput, '--report', '--no-empty-dirs', '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(cliRun.status, 0, cliRun.stderr)
    await assert.rejects(access(cliOutput))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('directory mode writes a mirrored tree under one sibling output root', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-output-tree-'))
  try {
    const inputRoot = path.join(temporaryRoot, 'input')
    const archiveDirectory = path.join(inputRoot, 'pack', '__brarchive')
    await mkdir(archiveDirectory, { recursive: true })
    await writeFile(path.join(inputRoot, 'pack', 'binary.dat'), Buffer.from([0, 1, 2, 255]))
    await writeFile(
      path.join(archiveDirectory, 'entities.brarchive'),
      makeArchive([{ name: 'nested/agent.json', payload: Buffer.from('{"name":"agent"}') }]),
    )
    await writeFile(
      path.join(archiveDirectory, 'recipes.brarchive'),
      makeArchive([{ name: 'boat.json', payload: Buffer.from('{"recipe":true}') }]),
    )

    const overallProgress: ProgressInfo[] = []
    const summary = await run({ inputPath: inputRoot, onProgress: event => overallProgress.push(event) })
    const expectedRoot = path.join(temporaryRoot, 'input.unpacked')
    assert.equal(summary.outputRoot, expectedRoot)
    assert.equal(summary.totalArchives, 2)
    assert.deepEqual(await readFile(path.join(expectedRoot, 'pack', 'binary.dat')), Buffer.from([0, 1, 2, 255]))
    assert.equal(summary.sourceFiles.copiedFiles, 1)
    assert.ok(overallProgress.every(event => event.overallCount === 5))
    assert.equal(overallProgress.at(-1)?.overallIndex, 5)
    assert.equal(
      await readFile(path.join(expectedRoot, 'pack', '__brarchive', 'entities', 'nested', 'agent.json'), 'utf8'),
      '{"name":"agent"}',
    )
    assert.equal(
      await readFile(path.join(expectedRoot, 'pack', '__brarchive', 'recipes', 'boat.json'), 'utf8'),
      '{"recipe":true}',
    )
    await assert.rejects(access(path.join(archiveDirectory, 'entities.unpacked')))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('run supports in-place directory and single-archive extraction', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-in-place-'))
  try {
    const inputRoot = path.join(temporaryRoot, 'input')
    await mkdir(inputRoot, { recursive: true })
    await writeFile(path.join(inputRoot, 'source.json'), '{\n  // source comment\n  "value": /* block */ true\n}\n')
    await writeFile(path.join(inputRoot, 'binary.dat'), Buffer.from([0, 1, 2, 255]))
    await writeFile(
      path.join(inputRoot, 'pack.brarchive'),
      makeArchive([{ name: 'nested/value.txt', payload: Buffer.from('archive value') }]),
    )

    const directoryRun = await run({
      inputPath: inputRoot,
      inPlace: true,
      formatAllJson: true,
      jsonFormat: 'compact',
    })
    assert.equal(directoryRun.outputRoot, inputRoot)
    assert.equal(directoryRun.conflictsDetected, 0)
    assert.equal(
      await readFile(path.join(inputRoot, 'source.json'), 'utf8'),
      '{// source comment\n"value":/* block */true}',
    )
    assert.deepEqual(await readFile(path.join(inputRoot, 'binary.dat')), Buffer.from([0, 1, 2, 255]))
    assert.equal(await readFile(path.join(inputRoot, 'pack', 'nested', 'value.txt'), 'utf8'), 'archive value')
    await access(path.join(inputRoot, 'pack.brarchive'))

    const singleArchive = path.join(temporaryRoot, 'single.brarchive')
    await writeFile(singleArchive, makeArchive([{ name: 'value.txt', payload: Buffer.from('single value') }]))
    const singleRun = await run({ inputPath: singleArchive, inPlace: true })
    assert.equal(singleRun.outputRoot, path.join(temporaryRoot, 'single'))
    assert.equal(await readFile(path.join(temporaryRoot, 'single', 'value.txt'), 'utf8'), 'single value')
    await access(singleArchive)

    const cliArchive = path.join(temporaryRoot, 'cli-in-place.brarchive')
    await writeFile(cliArchive, makeArchive([{ name: 'cli.txt', payload: Buffer.from('cli value') }]))
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cliRun = spawnSync(process.execPath, [cliPath, cliArchive, '-i', '--no-verbose'], {
      encoding: 'utf8',
    })
    assert.equal(cliRun.status, 0, cliRun.stderr)
    assert.equal(await readFile(path.join(temporaryRoot, 'cli-in-place', 'cli.txt'), 'utf8'), 'cli value')

    const conflictRoot = path.join(temporaryRoot, 'conflict-input')
    await mkdir(path.join(conflictRoot, 'foo'), { recursive: true })
    await writeFile(path.join(conflictRoot, 'foo', 'same.txt'), 'source value')
    await writeFile(
      path.join(conflictRoot, 'foo.brarchive'),
      makeArchive([{ name: 'same.txt', payload: Buffer.from('archive replacement') }]),
    )
    const conflictRun = await run({
      inputPath: conflictRoot,
      inPlace: true,
      resolveConflict: async () => ({ action: 'overwrite' }),
    })
    assert.equal(conflictRun.conflictsDetected, 1)
    assert.equal(await readFile(path.join(conflictRoot, 'foo', 'same.txt'), 'utf8'), 'archive replacement')

    await assert.rejects(
      run({ inputPath: inputRoot, inPlace: true, outputPath: path.join(temporaryRoot, 'output') }),
      /--in-place cannot be combined with --output/,
    )
    await assert.rejects(
      run({ inputPath: inputRoot, inPlace: true, splitArchives: true }),
      /--in-place cannot be combined with --split-archives/,
    )
    await assert.rejects(
      run({ inputPath: inputRoot, inPlace: true, force: true }),
      /--in-place cannot be combined with --force/,
    )
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})
