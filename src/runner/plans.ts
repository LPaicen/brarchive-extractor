import type { Brarchive, BrarchiveEntry } from '../core/archive/brarchive.js'
import type { ToolError } from '../diagnostics/index.js'

export interface PlannedArchive {
  archivePath: string
  outputPath: string
  reportDestination: string
  archive?: Brarchive
  error?: ToolError
  selectedEntries: BrarchiveEntry[]
}

export interface PlannedSourceFile {
  sourcePath: string
  relativePath: string
  destination: string
  payload: Buffer
  mcb: boolean
}

export type ContentFilter = 'all' | 'mcb' | 'json'

