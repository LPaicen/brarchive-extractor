import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { makeArchive } from '../helpers/binary.js'

test('CLI uses .unpacked output roots and summarizes the total conflict count', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-cli-defaults-'))
  try {
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const cases = [
      { input: 'entities.brarchive', directory: false, output: 'entities.unpacked' },
      { input: 'entities.v2.brarchive', directory: false, output: 'entities.v2.unpacked' },
      { input: 'pack', directory: true, output: 'pack.unpacked' },
      { input: 'pack.v2', directory: true, output: 'pack.v2.unpacked' },
    ]
    for (const fixture of cases) {
      const inputPath = path.join(temporaryRoot, fixture.input)
      const outputPath = path.join(temporaryRoot, fixture.output)
      let archivePath = inputPath
      let extractedPath = path.join(outputPath, 'value.txt')
      if (fixture.directory) {
        await mkdir(inputPath)
        archivePath = path.join(inputPath, 'content.brarchive')
        extractedPath = path.join(outputPath, 'content', 'value.txt')
      }
      await writeFile(archivePath, makeArchive([{ name: 'value.txt', payload: Buffer.from('value') }]))

      const result = spawnSync(process.execPath, [cliPath, inputPath, '--no-verbose'], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.ok(result.stdout.includes(`Output: ${outputPath}`), result.stdout)
      assert.match(result.stdout, /Conflicts: 0\r?\n/)
      assert.doesNotMatch(result.stdout, /kept existing|coexist\/overwrite/)
      assert.equal(await readFile(extractedPath, 'utf8'), 'value')
    }
    const help = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /<input>\.unpacked/)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('directory CLI distinguishes incomplete and completely failed archive extraction', async () => {
  const temporaryRoot = await mkdtemp(path.join(process.cwd(), '.test-archive-status-'))
  try {
    const cliPath = path.join(process.cwd(), 'dist', 'src', 'cli.js')
    const partialInput = path.join(temporaryRoot, 'partial')
    await mkdir(partialInput, { recursive: true })
    await writeFile(
      path.join(partialInput, 'good.brarchive'),
      makeArchive([{ name: 'value.txt', payload: Buffer.from('value') }]),
    )
    await writeFile(path.join(partialInput, 'bad.brarchive'), Buffer.from('not an archive'))

    const partialRun = spawnSync(
      process.execPath,
      [cliPath, partialInput, '--output', path.join(temporaryRoot, 'partial-output'), '--list', '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(partialRun.status, 2, partialRun.stderr)
    assert.match(partialRun.stdout, /^\[INCOMPLETE\]/)
    assert.match(partialRun.stdout, /Archive failures:/)
    assert.doesNotMatch(partialRun.stdout, /Archive results:/)
    assert.doesNotMatch(partialRun.stdout, /good\.brarchive/)

    const failedInput = path.join(temporaryRoot, 'failed')
    await mkdir(failedInput, { recursive: true })
    await writeFile(path.join(failedInput, 'first.brarchive'), Buffer.from('bad one'))
    await writeFile(path.join(failedInput, 'second.brarchive'), Buffer.from('bad two'))
    const failedRun = spawnSync(
      process.execPath,
      [cliPath, failedInput, '--output', path.join(temporaryRoot, 'failed-output'), '--no-verbose'],
      { encoding: 'utf8' },
    )
    assert.equal(failedRun.status, 1, failedRun.stderr)
    assert.match(failedRun.stdout, /^\[FAILED\]/)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})
