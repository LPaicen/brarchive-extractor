import { randomUUID } from 'node:crypto'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportWarning } from '../diagnostics/index.js'
import { isRecord } from './values.js'

const BUNDLED_CONFIG_PATH = fileURLToPath(new URL('../../schema-config.json', import.meta.url))

export function userSchemaConfigPath(): string {
  const directory = process.env.BRAX_HOME
    ? path.resolve(process.env.BRAX_HOME)
    : path.join(homedir(), '.brax')
  return path.join(directory, 'schema-config.json')
}

async function initializeUserConfig(configPath: string, contents: string): Promise<void> {
  const directory = path.dirname(configPath)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporaryPath = path.join(directory, `.schema-config.${randomUUID()}.tmp`)
  try {
    await writeFile(temporaryPath, contents, { flag: 'wx', mode: 0o600 })
    try {
      // Publish the complete file atomically. A concurrent initializer or user edit wins if it already exists.
      await link(temporaryPath, configPath)
    } catch (error) {
      if (!isRecord(error) || error.code !== 'EEXIST') throw error
    }
  } finally {
    await unlink(temporaryPath).catch(() => {})
  }
}

export async function readUserSchemaConfig(configPath: string): Promise<string> {
  try {
    return await readFile(configPath, 'utf8')
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error
  }

  const contents = await readFile(BUNDLED_CONFIG_PATH, 'utf8')
  try {
    await initializeUserConfig(configPath, contents)
  } catch {
    reportWarning(`Unable to initialize user configuration file ${JSON.stringify(configPath)}. The bundled configuration was used for this run.`)
    return contents
  }
  return readFile(configPath, 'utf8')
}
