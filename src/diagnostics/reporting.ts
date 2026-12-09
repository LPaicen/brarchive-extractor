import { ToolError, type FailureKind } from './errors.js'

export function formatDiagnostic(code: string, message: string): string {
  return `[${code}] ${message}`
}

export function reportWarning(message: string, scope = 'schema-config'): void {
  console.warn(formatDiagnostic(scope, message))
}

export function createToolError(
  kind: FailureKind,
  message: string,
  options: { offset?: number; schemaPath?: string; cause?: unknown } = {},
): ToolError {
  return new ToolError(kind, message, options)
}

export function formatToolError(error: ToolError): string {
  return formatDiagnostic(error.kind, error.message)
}

export function reportError(error: ToolError, style: (value: string) => string = value => value): void {
  console.error(style(formatToolError(error)))
}
