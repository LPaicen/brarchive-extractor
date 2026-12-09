import { stat } from 'node:fs/promises'
import path from 'node:path'
import { createToolError } from '../diagnostics/index.js'
import type { ConflictAction, ConflictDecision, ConflictDetails, ConflictResolution, RunOptions } from './types.js'

export interface PlannedWrite {
  destination: string
  source: string
  replacesExisting?: boolean
}

interface OutputClaim {
  destination: string
  source: string
}

export function destinationKey(destination: string): string {
  const resolved = path.resolve(destination)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

async function pathType(value: string): Promise<'file' | 'directory' | undefined> {
  try {
    const info = await stat(value)
    return info.isDirectory() ? 'directory' : 'file'
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : undefined
    if (code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export class ConflictManager {
  readonly totalConflicts: number
  readonly resolutions: ConflictResolution[] = []
  readonly #resolver: RunOptions['resolveConflict']
  readonly #claims = new Map<string, OutputClaim>()
  readonly #reserved = new Set<string>()
  #applyToAll?: ConflictAction
  #encountered = 0

  private constructor(totalConflicts: number, resolver: RunOptions['resolveConflict']) {
    this.totalConflicts = totalConflicts
    this.#resolver = resolver
  }

  static async create(
    writes: PlannedWrite[],
    resolver: RunOptions['resolveConflict'],
    overwriteExistingFiles: boolean,
  ): Promise<ConflictManager> {
    const grouped = new Map<string, PlannedWrite[]>()
    for (const write of writes) {
      const key = destinationKey(write.destination)
      const values = grouped.get(key) ?? []
      values.push(write)
      grouped.set(key, values)
    }

    const destinations = new Map<string, string>()
    for (const write of writes) {
      destinations.set(destinationKey(write.destination), path.resolve(write.destination))
    }
    const existingPathTypes = new Map<string, 'file' | 'directory' | undefined>()
    const existingPathType = async (value: string): Promise<'file' | 'directory' | undefined> => {
      const key = destinationKey(value)
      if (!existingPathTypes.has(key)) {
        existingPathTypes.set(key, await pathType(value))
      }
      return existingPathTypes.get(key)
    }
    for (const destination of destinations.values()) {
      let parent = path.dirname(destination)
      while (parent !== path.dirname(parent)) {
        if (destinations.has(destinationKey(parent))) {
          throw createToolError('conflict', `Output path is both a file and a directory: ${parent}`)
        }
        if ((await existingPathType(parent)) === 'file') {
          throw createToolError(
            'conflict',
            `Output directory path conflicts with an existing file: ${parent} (required by ${destination})`,
          )
        }
        parent = path.dirname(parent)
      }
    }

    let totalConflicts = 0
    const existingClaims: OutputClaim[] = []
    for (const values of grouped.values()) {
      const destination = values[0]!.destination
      const existingType = await existingPathType(destination)
      if (existingType === 'directory') {
        throw createToolError('conflict', `Output file conflicts with an existing directory: ${destination}`)
      }
      const replacesExisting = values.some(value => value.replacesExisting === true)
      const existingCount = existingType === 'file' && !replacesExisting && !overwriteExistingFiles ? 1 : 0
      totalConflicts += Math.max(0, values.length + existingCount - 1)
      if (existingType === 'file' && !replacesExisting && !overwriteExistingFiles) {
        existingClaims.push({ destination, source: `Existing output file: ${destination}` })
      }
    }

    const manager = new ConflictManager(totalConflicts, resolver)
    for (const write of writes) {
      manager.#reserved.add(destinationKey(write.destination))
    }
    for (const claim of existingClaims) {
      manager.#claims.set(destinationKey(claim.destination), claim)
    }
    return manager
  }

  async resolve(destination: string, incomingSource: string): Promise<string | undefined> {
    const key = destinationKey(destination)
    const existing = this.#claims.get(key)
    if (existing === undefined) {
      this.#claims.set(key, { destination, source: incomingSource })
      return destination
    }

    this.#encountered += 1
    const details: ConflictDetails = {
      destination,
      existingSource: existing.source,
      incomingSource,
      conflictIndex: this.#encountered,
      totalConflicts: this.totalConflicts,
    }
    let decision: ConflictDecision
    if (this.#applyToAll !== undefined) {
      decision = { action: this.#applyToAll, applyToAll: true }
    } else {
      if (this.#resolver === undefined) {
        throw createToolError(
          'conflict',
          `Output conflict requires an interactive decision: ${destination} (${this.totalConflicts} conflicts detected)`,
        )
      }
      decision = await this.#resolver(details)
      if (!['overwrite', 'keep', 'coexist'].includes(decision.action)) {
        throw createToolError('conflict', `Conflict resolver returned an invalid action: ${String(decision.action)}`)
      }
      if (decision.applyToAll === true) {
        this.#applyToAll = decision.action
      }
    }

    let outputDestination: string | undefined
    if (decision.action === 'overwrite') {
      this.#claims.set(key, { destination, source: incomingSource })
      outputDestination = destination
    } else if (decision.action === 'coexist') {
      outputDestination = await this.#coexistDestination(destination)
      this.#claims.set(destinationKey(outputDestination), { destination: outputDestination, source: incomingSource })
    }

    this.resolutions.push({ ...details, action: decision.action, outputDestination })
    return outputDestination
  }

  async #coexistDestination(destination: string): Promise<string> {
    const extension = path.extname(destination)
    const base = extension === '' ? destination : destination.slice(0, -extension.length)
    for (let index = 1; ; index += 1) {
      const candidate = `${base} (${index})${extension}`
      const key = destinationKey(candidate)
      if (!this.#reserved.has(key) && (await pathType(candidate)) === undefined) {
        this.#reserved.add(key)
        return candidate
      }
    }
  }
}

