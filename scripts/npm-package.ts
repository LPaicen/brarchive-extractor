import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createToolError } from '../src/diagnostics/index.js'

const [command, ...npmArguments] = process.argv.slice(2)
if (command !== 'pack' && command !== 'publish') {
  throw createToolError('invalid-option', 'Expected an npm packaging command of pack or publish')
}
const npmCli = process.env.npm_execpath
if (npmCli === undefined) {
  throw createToolError('invalid-option', 'Run packaging through npm run pack:npm or npm run publish:npm')
}

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const packageDirectory = await mkdtemp(path.join(projectRoot, 'dist', '.npm-package-'))
try {
  const manifest = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'))
  delete manifest.private
  delete manifest.scripts
  delete manifest.devDependencies

  const outputDirectory = path.join(packageDirectory, 'dist')
  await mkdir(outputDirectory)
  await cp(path.join(projectRoot, 'dist', 'src'), path.join(outputDirectory, 'src'), { recursive: true })
  await copyFile(path.join(projectRoot, 'dist', 'schema-config.json'), path.join(outputDirectory, 'schema-config.json'))
  await copyFile(path.join(projectRoot, 'docs', 'npm', 'README.md'), path.join(packageDirectory, 'README.md'))
  await copyFile(path.join(projectRoot, 'LICENSE'), path.join(packageDirectory, 'LICENSE'))
  await copyFile(path.join(projectRoot, 'CHANGELOG.md'), path.join(packageDirectory, 'CHANGELOG.md'))
  await writeFile(path.join(packageDirectory, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  const result = spawnSync(process.execPath, [npmCli, command, packageDirectory, ...npmArguments], {
    cwd: projectRoot,
    stdio: 'inherit',
  })
  if (result.error !== undefined) {
    throw createToolError('invalid-option', `Unable to run npm ${command}`, { cause: result.error })
  }
  process.exitCode = result.status ?? 1
} finally {
  await rm(packageDirectory, { recursive: true, force: true })
}
