import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isMcb, parseBrarchive } from '../core/archive/brarchive.js'
import { createToolError, formatToolError, toToolError, type ToolError } from '../diagnostics/index.js'
import { formatJsonWithComments, serializeJson, type JsonOutputSettings } from './json-output.js'
import type { McbDecoder } from '../core/mcb/decoder.js'
import type { ArchiveReport, ProgressInfo, RestoreFailure, RunOptions, SourceFileReport } from './types.js'
import { ConflictManager, destinationKey, type PlannedWrite } from './conflicts.js'
import type { ContentFilter, PlannedArchive, PlannedSourceFile } from './plans.js'
import { contentSelected, isJsonPath, archiveOutputPath, destinationForEntry, archiveEntrySource, sourceFileSource, reportSource } from './paths.js'

function recordFailure(
  failures: RestoreFailure[],
  archive: string,
  entry: string,
  failure: ToolError,
): void {
  failures.push({
    archive,
    entry,
    kind: failure.kind,
    reason: failure.message,
    offset: failure.offset,
    schemaPath: failure.schemaPath,
  })
}

export async function planArchives(
  archivePaths: string[],
  inputRoot: string | undefined,
  outputRoot: string,
  splitArchives: boolean,
  contentFilter: ContentFilter,
): Promise<PlannedArchive[]> {
  const result: PlannedArchive[] = []
  for (const archivePath of archivePaths) {
    const outputPath = archiveOutputPath(archivePath, inputRoot, outputRoot, splitArchives)
    try {
      const archive = parseBrarchive(await readFile(archivePath))
      result.push({
        archivePath,
        outputPath,
        reportDestination: path.join(outputPath, '.brarchive-report.json'),
        archive,
        selectedEntries: archive.entries.filter(entry =>
          contentSelected(entry.name, isMcb(entry.payload), contentFilter),
        ),
      })
    } catch (error) {
      result.push({
        archivePath,
        outputPath,
        reportDestination: path.join(outputPath, '.brarchive-report.json'),
        error: toToolError(error, 'invalid-archive'),
        selectedEntries: [],
      })
    }
  }
  return result
}

export async function planSourceFiles(
  inputRoot: string,
  outputRoot: string,
  files: string[],
  contentFilter: ContentFilter,
): Promise<PlannedSourceFile[]> {
  const result: PlannedSourceFile[] = []
  for (const sourcePath of files) {
    const relativePath = path.relative(inputRoot, sourcePath)
    const payload = await readFile(sourcePath)
    const mcb = isMcb(payload)
    if (!contentSelected(relativePath, mcb, contentFilter)) {
      continue
    }
    result.push({ sourcePath, relativePath, destination: path.resolve(outputRoot, relativePath), payload, mcb })
  }
  return result
}

export function plannedWrites(
  sourceFiles: PlannedSourceFile[],
  archives: PlannedArchive[],
  writeReports: boolean,
  omitEmptyDirectories: boolean,
): PlannedWrite[] {
  const result: PlannedWrite[] = sourceFiles.map(file => ({
    destination: file.destination,
    source: sourceFileSource(file.sourcePath),
    replacesExisting: destinationKey(file.destination) === destinationKey(file.sourcePath),
  }))
  for (const archive of archives) {
    for (const entry of archive.selectedEntries) {
      result.push({
        destination: destinationForEntry(archive.outputPath, entry),
        source: archiveEntrySource(archive.archivePath, entry),
      })
    }
    if (writeReports && archive.archive !== undefined && (!omitEmptyDirectories || archive.selectedEntries.length > 0)) {
      result.push({ destination: archive.reportDestination, source: reportSource(archive.archivePath) })
    }
  }
  return result
}

export async function processSourceFiles(
  plans: PlannedSourceFile[],
  totalInputFiles: number,
  inputRoot: string,
  decoder: McbDecoder | undefined,
  settings: JsonOutputSettings,
  failFast: boolean,
  preserveFailed: boolean,
  conflicts: ConflictManager,
  onProgress: RunOptions['onProgress'],
): Promise<SourceFileReport> {
  const report: SourceFileReport = {
    files: totalInputFiles,
    selectedFiles: plans.length,
    processedFiles: 0,
    mcbFiles: 0,
    restoredMcb: 0,
    failedMcb: 0,
    jsonFiles: 0,
    formattedJson: 0,
    failedJson: 0,
    copiedFiles: 0,
    skippedFiles: totalInputFiles - plans.length,
    conflictSkippedFiles: 0,
    failures: [],
    interrupted: false,
  }
  if (plans.length === 0) {
    return report
  }

  onProgress?.({
    phase: 'copy-start',
    archive: inputRoot,
    archiveIndex: 0,
    archiveCount: 0,
    entryIndex: 0,
    entryCount: plans.length,
  })
  for (const [index, plan] of plans.entries()) {
    report.processedFiles += 1
    onProgress?.({
      phase: 'copy-file',
      archive: inputRoot,
      archiveIndex: 0,
      archiveCount: 0,
      entry: plan.relativePath.replaceAll('\\', '/'),
      entryIndex: index + 1,
      entryCount: plans.length,
    })

    let output: Buffer | string | undefined
    let rawCopy = false
    let failed = false
    if (plan.mcb) {
      report.mcbFiles += 1
      if (decoder === undefined) {
        output = plan.payload
        rawCopy = true
      } else {
        try {
          output = serializeJson(decoder.decode(plan.payload).value, settings)
          report.restoredMcb += 1
        } catch (error) {
          const failure = toToolError(error)
          report.failedMcb += 1
          failed = true
          recordFailure(report.failures, inputRoot, plan.relativePath, failure)
          if (preserveFailed || failFast) {
            output = plan.payload
            rawCopy = true
          }
        }
      }
    } else if (settings.formatAllJson && isJsonPath(plan.relativePath)) {
      report.jsonFiles += 1
      try {
        output = formatJsonWithComments(plan.payload.toString('utf8'), settings)
        report.formattedJson += 1
      } catch (error) {
        const cause = toToolError(error)
        const failure = createToolError('decode-error', `Unable to parse JSON file ${plan.relativePath}: ${cause.message}`, {
          cause,
        })
        report.failedJson += 1
        failed = true
        recordFailure(report.failures, inputRoot, plan.relativePath, failure)
        if (preserveFailed || failFast) {
          output = plan.payload
          rawCopy = true
        }
      }
    } else {
      output = plan.payload
      rawCopy = true
    }

    if (output !== undefined) {
      const destination = await conflicts.resolve(plan.destination, sourceFileSource(plan.sourcePath))
      if (destination === undefined) {
        report.conflictSkippedFiles += 1
      } else {
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, output)
        if (rawCopy) {
          report.copiedFiles += 1
        }
      }
    }

    if (failed && failFast) {
      report.interrupted = true
      break
    }
  }
  onProgress?.({
    phase: 'copy-complete',
    archive: inputRoot,
    archiveIndex: 0,
    archiveCount: 0,
    entryIndex: report.processedFiles,
    entryCount: plans.length,
    failed: report.failures.length > 0,
    interrupted: report.interrupted,
  })
  return report
}

export async function unpackOne(
  plan: PlannedArchive,
  decoder: McbDecoder | undefined,
  writeReport: boolean,
  omitEmptyDirectories: boolean,
  settings: JsonOutputSettings,
  failFast: boolean,
  preserveFailed: boolean,
  conflicts: ConflictManager,
  progress: Omit<ProgressInfo, 'phase' | 'entry' | 'entryIndex' | 'entryCount' | 'failed' | 'interrupted'>,
  onProgress: RunOptions['onProgress'],
): Promise<ArchiveReport> {
  const report: ArchiveReport = {
    archive: plan.archivePath,
    output: plan.outputPath,
    entries: plan.archive?.entries.length ?? 0,
    selectedEntries: plan.selectedEntries.length,
    processedEntries: 0,
    mcbEntries: 0,
    restoredMcb: 0,
    failedMcb: 0,
    jsonEntries: 0,
    formattedJson: 0,
    failedJson: 0,
    copiedEntries: 0,
    skippedEntries: (plan.archive?.entries.length ?? 0) - plan.selectedEntries.length,
    conflictSkippedEntries: 0,
    failures: [],
  }
  if (plan.error !== undefined) {
    report.archiveError = formatToolError(plan.error)
    report.interrupted = failFast || undefined
    return report
  }

  report.archiveVersion = plan.archive!.version
  let writtenEntries = 0
  for (const [entryOffset, entry] of plan.selectedEntries.entries()) {
    report.processedEntries += 1
    onProgress?.({
      ...progress,
      phase: 'entry',
      entry: entry.name,
      entryIndex: entryOffset + 1,
      entryCount: plan.selectedEntries.length,
    })

    let output: Buffer | string | undefined
    let rawCopy = false
    let failed = false
    if (!isMcb(entry.payload)) {
      if (settings.formatAllJson && isJsonPath(entry.name)) {
        report.jsonEntries += 1
        try {
          output = formatJsonWithComments(entry.payload.toString('utf8'), settings)
          report.formattedJson += 1
        } catch (error) {
          const cause = toToolError(error)
          const failure = createToolError('decode-error', `Unable to parse JSON entry ${entry.name}: ${cause.message}`, {
            cause,
          })
          report.failedJson += 1
          failed = true
          recordFailure(report.failures, plan.archivePath, entry.name, failure)
          if (preserveFailed || failFast) {
            output = entry.payload
            rawCopy = true
          }
        }
      } else {
        output = entry.payload
        rawCopy = true
      }
    } else {
      report.mcbEntries += 1
      if (decoder === undefined) {
        output = entry.payload
        rawCopy = true
      } else {
        try {
          output = serializeJson(decoder.decode(entry.payload).value, settings)
          report.restoredMcb += 1
        } catch (error) {
          const failure = toToolError(error)
          report.failedMcb += 1
          failed = true
          recordFailure(report.failures, plan.archivePath, entry.name, failure)
          if (preserveFailed || failFast) {
            output = entry.payload
            rawCopy = true
          }
        }
      }
    }

    const originalDestination = destinationForEntry(plan.outputPath, entry)
    if (output !== undefined) {
      const destination = await conflicts.resolve(
        originalDestination,
        archiveEntrySource(plan.archivePath, entry),
      )
      if (destination === undefined) {
        report.conflictSkippedEntries += 1
      } else {
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, output)
        writtenEntries += 1
        if (rawCopy) {
          report.copiedEntries += 1
        }
      }
    }

    if (failed && failFast) {
      report.interrupted = true
      break
    }
  }

  if (writeReport && (!omitEmptyDirectories || writtenEntries > 0)) {
    const reportDestination = await conflicts.resolve(plan.reportDestination, reportSource(plan.archivePath))
    if (reportDestination !== undefined) {
      report.reportPath = reportDestination
      await mkdir(path.dirname(reportDestination), { recursive: true })
      await writeFile(reportDestination, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    }
  }
  return report
}

