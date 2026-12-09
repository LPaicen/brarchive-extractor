import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const configDirectory = mkdtempSync(path.join(os.tmpdir(), 'brax-test-home-'))
process.env.BRAX_HOME = configDirectory
process.on('exit', () => rmSync(configDirectory, { recursive: true, force: true }))
