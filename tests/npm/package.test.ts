import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('npm packaging uses its own README and cleans temporary files after success or failure', async () => {
  const projectRoot = process.cwd()
  const root = await mkdtemp(path.join(projectRoot, '.test-npm-package-'))
  try {
    const fixture = path.join(root, 'project')
    const scriptPath = path.join(fixture, 'dist', 'scripts', 'npm-package.js')
    const npmCli = path.join(root, 'npm-cli.cjs')
    const manifest = {
      name: 'packaging-fixture', version: '1.0.0', private: true, type: 'module',
      bin: { brax: 'dist/src/cli.js' }, files: ['dist/src', 'dist/schema-config.json', 'CHANGELOG.md', 'README.md'],
      scripts: { build: 'example build' }, devDependencies: { typescript: '*' },
      dependencies: { 'jsonpath-rfc9535': '^1.3.0' },
    }
    const githubReadme = '# GitHub documentation\n'
    const npmReadme = '# Concise npm description\n'
    await mkdir(path.dirname(scriptPath), { recursive: true })
    await mkdir(path.join(fixture, 'docs'))
    await mkdir(path.join(fixture, 'docs', 'npm'))
    await mkdir(path.join(fixture, 'dist', 'tests'))
    await writeFile(path.join(fixture, 'dist', 'tests', 'excluded.test.js'), 'throw new Error("Test files must stay local")\n')
    await cp(path.join(projectRoot, 'dist', 'src', 'diagnostics'), path.join(fixture, 'dist', 'src', 'diagnostics'), { recursive: true })
    await copyFile(path.join(projectRoot, 'dist', 'scripts', 'npm-package.js'), scriptPath)
    await writeFile(path.join(fixture, 'package.json'), JSON.stringify(manifest))
    await writeFile(path.join(fixture, 'README.md'), githubReadme)
    await writeFile(path.join(fixture, 'README.zh.md'), '# Chinese documentation\n')
    await writeFile(path.join(fixture, 'docs', 'npm', 'README.md'), npmReadme)
    await writeFile(path.join(fixture, 'dist', 'schema-config.json'), '{"version":"1.0.1"}\n')
    await writeFile(path.join(fixture, 'dist', 'src', 'cli.js'), '#!/usr/bin/env node\n')
    await writeFile(path.join(fixture, 'LICENSE'), 'MIT\n')
    await writeFile(path.join(fixture, 'CHANGELOG.md'), '# Changelog\n')
    await writeFile(npmCli, `
const fs = require('node:fs')
const path = require('node:path')
const [command, directory, ...args] = process.argv.slice(2)
process.stdout.write(JSON.stringify({
  command, directory, args,
  manifest: JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')),
  readme: fs.readFileSync(path.join(directory, 'README.md'), 'utf8'),
  config: fs.readFileSync(path.join(directory, 'dist', 'schema-config.json'), 'utf8'),
  rootEntries: fs.readdirSync(directory).sort(),
  distEntries: fs.readdirSync(path.join(directory, 'dist')).sort(),
}))
process.exitCode = args.includes('--fail') ? 17 : 0
`)

    const run = (args: string[]) => spawnSync(process.execPath, [scriptPath, 'pack', ...args], {
      cwd: os.tmpdir(),
      env: { ...process.env, npm_execpath: npmCli },
      encoding: 'utf8',
    })
    const packed = run(['--json'])
    assert.equal(packed.status, 0, packed.stderr)
    const output = JSON.parse(packed.stdout)
    assert.equal(output.command, 'pack')
    assert.deepEqual(output.args, ['--json'])
    assert.equal(output.readme, npmReadme)
    assert.equal(output.config, '{"version":"1.0.1"}\n')
    const publishedManifest = { ...manifest } as Partial<typeof manifest>
    delete publishedManifest.private
    delete publishedManifest.scripts
    delete publishedManifest.devDependencies
    assert.deepEqual(output.manifest, publishedManifest)
    assert.deepEqual(output.rootEntries, ['CHANGELOG.md', 'LICENSE', 'README.md', 'dist', 'package.json'])
    assert.deepEqual(output.distEntries, ['schema-config.json', 'src'])
    await assert.rejects(access(output.directory))

    const failed = run(['--fail'])
    assert.equal(failed.status, 17, failed.stderr)
    await assert.rejects(access(JSON.parse(failed.stdout).directory))
    assert.equal(await readFile(path.join(fixture, 'README.md'), 'utf8'), githubReadme)
    assert.equal(await readFile(path.join(fixture, 'package.json'), 'utf8'), JSON.stringify(manifest))
    assert.deepEqual((await readdir(path.join(fixture, 'dist'))).filter(name => name.startsWith('.npm-package-')), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
