export type JsonObject = Record<string, unknown>

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizePayload(value: string): string {
  return value.trim().toLocaleLowerCase('en-US')
}

export function normalizeTitle(value: string): string {
  return value.trim().replaceAll('%20', ' ').toLocaleLowerCase('en-US')
}
