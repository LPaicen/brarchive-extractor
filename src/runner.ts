import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createToolError } from './diagnostics/index.js'
import { jsonOutputSettings } from './output/json-output.js'
import { McbDecoder } from './mcb/decoder.js'
import { SchemaRegistry } from './schema/registry.js'
import type { ArchiveReport, ProgressInfo, RunOptions, RunSummary, SourceFileReport } from './runner/types.js'
import { ConflictManager } from './runner/conflicts.js'
import type { ContentFilter, PlannedArchive } from './runner/plans.js'
import { collectFiles, outputRootPath, prepareOutputDirectory, removeNewEmptyOutputRoot, validateForceOutputRoot } from './runner/paths.js'
import { planArchives, planSourceFiles, plannedWrites, processSourceFiles, unpackOne } from './runner/processing.js'

export type {
  ArchiveReport,
  ConflictAction,
  ConflictDecision,
  ConflictDetails,
  ConflictResolution,
  IndentCharacter,
  JsonFormat,
  ProgressInfo,
  RestoreFailure,
  RunOptions,
  RunSummary,
  SourceFileReport,
} from './runner/types.js'

function emptySourceFileReport(files: number, skippedFiles: number): SourceFileReport {
  return {
    files,
    selectedFiles: 0,
    processedFiles: 0,
    mcbFiles: 0,
    restoredMcb: 0,
    failedMcb: 0,
    jsonFiles: 0,
    formattedJson: 0,
    failedJson: 0,
    copiedFiles: 0,
    skippedFiles,
    conflictSkippedFiles: 0,
    failures: [],
    interrupted: false,
  }
}

function createOverallProgressEmitter(
  sourceFileCount: number,
  archives: PlannedArchive[],
  onProgress: RunOptions['onProgress'],
): RunOptions['onProgress'] {
  if (onProgress === undefined) {
    return undefined
  }

  const archiveStarts: number[] = []
  let overallCount = sourceFileCount
  for (const archive of archives) {
    archiveStarts.push(overallCount)
    overallCount += archive.selectedEntries.length + 1
  }

  return progress => {
    let overallIndex: number
    if (progress.phase.startsWith('copy-')) {
      overallIndex =
        progress.phase === 'copy-file'
          ? Math.max(0, (progress.entryIndex ?? 1) - 1)
          : progress.phase === 'copy-complete'
            ? Math.min(sourceFileCount, progress.entryIndex ?? 0)
            : 0
    } else {
      const archiveStart = archiveStarts[progress.archiveIndex - 1] ?? sourceFileCount
      overallIndex =
        progress.phase === 'entry'
          ? archiveStart + Math.max(0, (progress.entryIndex ?? 1) - 1)
          : progress.phase === 'archive-complete'
            ? archiveStart + (progress.entryIndex ?? 0) + 1
            : archiveStart
    }
    onProgress({
      ...progress,
      overallIndex: Math.min(overallCount, overallIndex),
      overallCount,
    })
  }
}

export async function run(options: RunOptions): Promise<RunSummary> {
  const settings = jsonOutputSettings(options)
  const inputPath = path.resolve(options.inputPath)
  const inPlace = options.inPlace ?? false
  const overwrite = options.overwrite ?? false
  const force = options.force ?? false
  if (overwrite && force) {
    throw createToolError('invalid-option', '--overwrite cannot be combined with --force')
  }
  if (inPlace && force) {
    throw createToolError('invalid-option', '--in-place cannot be combined with --force')
  }
  if (inPlace && options.outputPath !== undefined) {
    throw createToolError('invalid-option', '--in-place cannot be combined with --output')
  }
  if (inPlace && options.splitArchives === true) {
    throw createToolError('invalid-option', '--in-place cannot be combined with --split-archives')
  }
  if (options.mcbOnly === true && options.jsonOnly === true) {
    throw createToolError('invalid-option', '--mcb-only cannot be combined with --json-only')
  }
  let inputInfo
  try {
    inputInfo = await stat(inputPath)
  } catch (error) {
    throw createToolError('io-error', `Input path does not exist: ${inputPath}`, { cause: error })
  }

  const directoryMode = options.directoryMode === true || inputInfo.isDirectory()
  if (directoryMode && !inputInfo.isDirectory()) {
    throw createToolError('io-error', `--directory requires a directory input path: ${inputPath}`)
  }
  if (!directoryMode && !inputInfo.isFile()) {
    throw createToolError('io-error', `Input path is not a file: ${inputPath}`)
  }

  const outputRoot = outputRootPath(
    inputPath,
    directoryMode,
    options.outputPath === undefined ? undefined : path.resolve(options.outputPath),
    inPlace,
  )
  if (force) {
    validateForceOutputRoot(inputPath, outputRoot)
  }
  if (directoryMode && !inPlace) {
    const relativeOutput = path.relative(inputPath, outputRoot)
    if (relativeOutput === '' || (!relativeOutput.startsWith('..') && !path.isAbsolute(relativeOutput))) {
      throw createToolError('invalid-option', `Output root must not be inside the input directory: ${outputRoot}`)
    }
  }

  const allInputFiles = directoryMode ? await collectFiles(inputPath, options.recursive ?? true) : [inputPath]
  const archivePaths = directoryMode
    ? allInputFiles.filter(file => file.toLocaleLowerCase('en-US').endsWith('.brarchive'))
    : [inputPath]
  if (archivePaths.length === 0) {
    throw createToolError('io-error', `No .brarchive files were found in directory: ${inputPath}`)
  }
  const loosePaths = directoryMode
    ? allInputFiles.filter(file => !file.toLocaleLowerCase('en-US').endsWith('.brarchive'))
    : []

  const registry = options.schemaPath === undefined ? undefined : await SchemaRegistry.load(options.schemaPath)
  const decoder = registry === undefined ? undefined : new McbDecoder(registry)
  const contentFilter: ContentFilter = options.jsonOnly === true ? 'json' : options.mcbOnly === true ? 'mcb' : 'all'
  const archives = await planArchives(
    archivePaths,
    directoryMode ? inputPath : undefined,
    outputRoot,
    options.splitArchives ?? false,
    contentFilter,
  )
  const sourceFiles = await planSourceFiles(
    inputPath,
    outputRoot,
    loosePaths,
    contentFilter,
  )
  const onProgress = createOverallProgressEmitter(sourceFiles.length, archives, options.onProgress)

  const omitEmptyDirectories = options.omitEmptyDirectories ?? false
  const outputRootCreatedByRun = await prepareOutputDirectory(outputRoot, inPlace || overwrite, force)
  const conflicts = await ConflictManager.create(
    plannedWrites(sourceFiles, archives, options.report ?? false, omitEmptyDirectories),
    options.resolveConflict,
    overwrite || force,
  )

  let sourceFileReport = emptySourceFileReport(loosePaths.length, loosePaths.length)
  let interrupted = false
  if (sourceFiles.length > 0) {
    sourceFileReport = await processSourceFiles(
      sourceFiles,
      loosePaths.length,
      inputPath,
      decoder,
      settings,
      options.failFast ?? false,
      options.preserveFailed ?? true,
      conflicts,
      onProgress,
    )
    interrupted = sourceFileReport.interrupted
  }

  const reports: ArchiveReport[] = []
  if (!interrupted) {
    for (const [archiveOffset, archive] of archives.entries()) {
      const progress = {
        archive: archive.archivePath,
        archiveIndex: archiveOffset + 1,
        archiveCount: archives.length,
      }
      onProgress?.({ ...progress, phase: 'archive-start' })
      const report = await unpackOne(
        archive,
        decoder,
        options.report ?? false,
        omitEmptyDirectories,
        settings,
        options.failFast ?? false,
        options.preserveFailed ?? true,
        conflicts,
        progress,
        onProgress,
      )
      reports.push(report)
      const failed = report.archiveError !== undefined || report.failures.length > 0
      onProgress?.({
        ...progress,
        phase: 'archive-complete',
        entryIndex: report.processedEntries,
        entryCount: report.selectedEntries,
        failed,
        interrupted: report.interrupted,
      })
      if ((options.failFast ?? false) && failed) {
        interrupted = true
        break
      }
    }
  }

  const failures = [...sourceFileReport.failures, ...reports.flatMap(report => report.failures)]
  if (omitEmptyDirectories) {
    await removeNewEmptyOutputRoot(outputRoot, outputRootCreatedByRun)
  }
  return {
    schemaRoot: registry?.rootPath,
    schemaExportVersion: registry?.exportVersion,
    archives: reports,
    sourceFiles: sourceFileReport,
    failures,
    archiveErrors: reports.filter(report => report.archiveError !== undefined).length,
    interrupted,
    outputRoot,
    totalArchives: archives.length,
    conflictsDetected: conflicts.totalConflicts,
    conflictsResolved: conflicts.resolutions,
  }
}
