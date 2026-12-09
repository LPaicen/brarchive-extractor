import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { strategyForDomain } from '../../src/config/schema-config.js'
import { userSchemaConfigPath } from '../../src/config/storage.js'
import { LATEST_SCHEMA_CONFIG_VERSION } from '../../src/config/version/index.js'

test('User configuration paths support the home-directory default and BRAX_HOME override', () => {
  const previousHome = process.env.BRAX_HOME
  try {
    delete process.env.BRAX_HOME
    assert.equal(userSchemaConfigPath(), path.join(os.homedir(), '.brax', 'schema-config.json'))
    process.env.BRAX_HOME = './custom-config'
    assert.equal(userSchemaConfigPath(), path.resolve('custom-config', 'schema-config.json'))
  } finally {
    if (previousHome === undefined) delete process.env.BRAX_HOME
    else process.env.BRAX_HOME = previousHome
  }
})

test('Build assets initialize persistent user configuration and preserve it across package updates', async () => {
  const projectRoot = process.cwd()
  const root = await mkdtemp(path.join(projectRoot, '.test-build-config-'))
  const previousHome = process.env.BRAX_HOME
  process.env.BRAX_HOME = path.join(root, 'user-config')
  try {
    const installationPath = path.join(root, 'installation')
    const scriptsDirectory = path.join(installationPath, 'dist', 'scripts')
    const sourceDirectory = path.join(installationPath, 'dist', 'src')
    const configModuleDirectory = path.join(sourceDirectory, 'config')
    const diagnosticsModuleDirectory = path.join(sourceDirectory, 'diagnostics')
    const templatePath = path.join(installationPath, 'schema-config.json')
    const outputPath = path.join(installationPath, 'dist', 'schema-config.json')
    const userConfigPath = path.join(process.env.BRAX_HOME, 'schema-config.json')
    const scriptPath = path.join(scriptsDirectory, 'copy-build-assets.js')
    const config = {
      version: '1.0.0',
      schemaDomains: { bundled: ['example'] },
      parsingStrategies: { bundled: {} },
    }
    await mkdir(scriptsDirectory, { recursive: true })
    await mkdir(sourceDirectory, { recursive: true })
    await mkdir(configModuleDirectory, { recursive: true })
    await mkdir(diagnosticsModuleDirectory, { recursive: true })
    await writeFile(path.join(installationPath, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(templatePath, JSON.stringify(config))
    await writeFile(outputPath, '{stale build output')
    await copyFile(path.join(projectRoot, 'dist', 'scripts', 'copy-build-assets.js'), scriptPath)
    const buildRun = spawnSync(process.execPath, [scriptPath], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
    })
    assert.equal(buildRun.status, 0, buildRun.stderr)
    assert.equal(await readFile(outputPath, 'utf8'), await readFile(templatePath, 'utf8'))

    await cp(path.join(projectRoot, 'dist', 'src', 'config'), configModuleDirectory, { recursive: true })
    await cp(path.join(projectRoot, 'dist', 'src', 'diagnostics'), diagnosticsModuleDirectory, { recursive: true })
    await writeFile(templatePath, '{invalid source template')
    const { loadSchemaConfig: loadDistributedConfig } = await import(
      pathToFileURL(path.join(configModuleDirectory, 'schema-config.js')).href
    )
    assert.deepEqual(
      Object.fromEntries((await loadDistributedConfig()).schemaDomains),
      { bundled: ['example'] },
    )
    assert.equal(await readFile(userConfigPath, 'utf8'), await readFile(outputPath, 'utf8'))

    const customized = JSON.stringify({
      ...config,
      schemaDomains: { customized: ['other'] },
      parsingStrategies: { customized: { documentTypes: [{ payloadKey: 'custom_document', schemaTitles: ['Custom'] }] } },
    }, null, 2)
    await writeFile(userConfigPath, customized)
    const updated = {
      version: LATEST_SCHEMA_CONFIG_VERSION,
      schemaDomains: { updated: ['new-directory'] },
      parsingStrategies: { updated: {} },
    }
    await writeFile(templatePath, JSON.stringify(updated))
    const updateRun = spawnSync(process.execPath, [scriptPath], { cwd: os.tmpdir(), encoding: 'utf8' })
    assert.equal(updateRun.status, 0, updateRun.stderr)
    const preserved = await loadDistributedConfig()
    assert.deepEqual(
      Object.fromEntries(preserved.schemaDomains),
      { customized: ['other'] },
    )
    assert.equal(preserved.version, LATEST_SCHEMA_CONFIG_VERSION)
    assert.equal(strategyForDomain(preserved, 'customized').documentTypes[0]?.payloadKey, 'custom_document')
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)

    await cp(installationPath, path.join(root, 'updated-installation'), { recursive: true })
    await rm(installationPath, { recursive: true, force: true })
    const { loadSchemaConfig: loadUpdatedConfig } = await import(
      pathToFileURL(path.join(root, 'updated-installation', 'dist', 'src', 'config', 'schema-config.js')).href
    )
    assert.deepEqual(Object.fromEntries((await loadUpdatedConfig()).schemaDomains), { customized: ['other'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)

    await cp(path.join(root, 'updated-installation'), installationPath, { recursive: true })
    await rm(outputPath)
    assert.deepEqual(Object.fromEntries((await loadDistributedConfig()).schemaDomains), { customized: ['other'] })

    const explicitPath = path.join(root, 'explicit.json')
    await writeFile(explicitPath, JSON.stringify(config))
    assert.deepEqual(Object.fromEntries((await loadDistributedConfig({ configPath: explicitPath })).schemaDomains), { bundled: ['example'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), customized)
    assert.equal((await loadDistributedConfig({ configPath: path.join(root, 'missing.json') })).schemaDomains.size, 0)

    await writeFile(outputPath, JSON.stringify(updated))
    await rm(userConfigPath)
    const concurrent = await Promise.all(Array.from({ length: 12 }, () => loadDistributedConfig()))
    for (const config of concurrent) assert.deepEqual(Object.fromEntries(config.schemaDomains), { updated: ['new-directory'] })
    assert.equal(await readFile(userConfigPath, 'utf8'), JSON.stringify(updated))
    assert.deepEqual(await readdir(path.dirname(userConfigPath)), ['schema-config.json'])

    for (const contents of ['{invalid user configuration', '{"version":"9.9.9","schemaDomains":{},"parsingStrategies":{}}']) {
      await writeFile(userConfigPath, contents)
      assert.equal((await loadDistributedConfig()).schemaDomains.size, 0)
      assert.equal(await readFile(userConfigPath, 'utf8'), contents)
    }
  } finally {
    if (previousHome === undefined) delete process.env.BRAX_HOME
    else process.env.BRAX_HOME = previousHome
    assert.equal(path.dirname(root), projectRoot)
    await rm(root, { recursive: true, force: true })
  }
})
