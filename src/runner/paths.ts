import { mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createToolError } from '../diagnostics/index.js'
import type { BrarchiveEntry } from '../core/archive/brarchive.js'
import type { ContentFilter } from './plans.js'

export function isJsonPath(value: string): boolean {
  return value.toLocaleLowerCase('en-US').endsWith('.json')
}

export function contentSelected(name: string, mcb: boolean, filter: ContentFilter): boolean {
  return filter === 'all' || mcb || (filter === 'json' && isJsonPath(name))
}

export async function collectFiles(directory: string, recursive: boolean): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isFile()) {
      result.push(fullPath)
    } else if (recursive && entry.isDirectory()) {
      result.push(...(await collectFiles(fullPath, true)))
    }
  }
  return result.sort((left, right) => left.localeCompare(right, 'en-US'))
}

export async function prepareOutputDirectory(outputPath: string, allowNonEmpty: boolean, clearOutput: boolean): Promise<boolean> {
  try {
    const info = await stat(outputPath)
    if (!info.isDirectory()) {
      throw createToolError('io-error', `Output path already exists and is not a directory: ${outputPath}`)
    }
    if (clearOutput) {
      await rm(outputPath, { recursive: true, force: true })
      await mkdir(outputPath, { recursive: true })
      return true
    }
    if (!allowNonEmpty && (await readdir(outputPath)).length > 0) {
      throw createToolError(
        'io-error',
        `Output directory is not empty: ${outputPath}; use --overwrite to preserve it or --force to clear it`,
      )
    }
    return false
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : undefined
    if (code !== 'ENOENT') {
      throw error
    }
    await mkdir(outputPath, { recursive: true })
    return true
  }
}

export async function removeNewEmptyOutputRoot(outputPath: string, createdByRun: boolean): Promise<void> {
  if (!createdByRun || (await readdir(outputPath)).length > 0) {
    return
  }
  await rmdir(outputPath)
}

export function pathContains(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function validateForceOutputRoot(inputPath: string, outputRoot: string): void {
  const resolvedOutput = path.resolve(outputRoot)
  if (resolvedOutput === path.parse(resolvedOutput).root) {
    throw createToolError('invalid-option', `--force refuses to clear a filesystem root: ${resolvedOutput}`)
  }
  if (pathContains(resolvedOutput, inputPath)) {
    throw createToolError('invalid-option', `--force output root must not contain the input path: ${resolvedOutput}`)
  }
  if (pathContains(resolvedOutput, process.cwd())) {
    throw createToolError('invalid-option', `--force output root must not contain the current working directory: ${resolvedOutput}`)
  }
}

export function destinationForEntry(outputPath: string, entry: BrarchiveEntry): string {
  const destination = path.resolve(outputPath, ...entry.name.split('/'))
  const relative = path.relative(outputPath, destination)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createToolError('invalid-archive', `Archive entry escapes the output directory: ${entry.name}`)
  }
  return destination
}

export function outputRootPath(
  inputPath: string,
  directoryMode: boolean,
  explicitOutput: string | undefined,
  inPlace: boolean,
): string {
  if (explicitOutput !== undefined) {
    return path.resolve(explicitOutput)
  }
  if (inPlace) {
    if (directoryMode) {
      return inputPath
    }
    return path.join(path.dirname(inputPath), path.basename(inputPath, path.extname(inputPath)))
  }
  if (directoryMode) {
    return path.join(path.dirname(inputPath), `${path.basename(inputPath)}.unpacked`)
  }
  const baseName = `${path.basename(inputPath, path.extname(inputPath))}.unpacked`
  return path.join(path.dirname(inputPath), baseName)
}

export function archiveOutputPath(
  archivePath: string,
  inputRoot: string | undefined,
  outputRoot: string,
  splitArchives: boolean,
): string {
  if (inputRoot === undefined) {
    return outputRoot
  }
  const relativeArchive = path.relative(inputRoot, archivePath)
  if (splitArchives) {
    return path.resolve(outputRoot, relativeArchive)
  }
  const extension = path.extname(relativeArchive)
  const relativeOutput = extension === '' ? relativeArchive : relativeArchive.slice(0, -extension.length)
  return path.resolve(outputRoot, relativeOutput)
}

export function archiveEntrySource(archivePath: string, entry: BrarchiveEntry): string {
  return `${archivePath} :: ${entry.name}`
}

export function sourceFileSource(sourcePath: string): string {
  return `Source file: ${sourcePath}`
}

export function reportSource(archivePath: string): string {
  return `Report for ${archivePath}`
}

