import { spawnSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createToolError } from '../src/diagnostics/index.js'

async function testFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await testFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
      files.push(fullPath)
    }
  }
  return files.sort()
}

const files = await testFiles(fileURLToPath(new URL('../tests/', import.meta.url)))
const setup = new URL('../tests/setup.js', import.meta.url).href
const result = spawnSync(process.execPath, ['--import', setup, '--test', ...files], { stdio: 'inherit' })
if (result.error !== undefined) {
  throw createToolError('io-error', 'Unable to run tests', { cause: result.error })
}
process.exitCode = result.status ?? 1
