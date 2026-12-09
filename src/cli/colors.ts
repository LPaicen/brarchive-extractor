import process from 'node:process'

const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
} as const

function supportsColor(stream: NodeJS.WriteStream): boolean {
  if ('NO_COLOR' in process.env) {
    return false
  }
  const forced = process.env.FORCE_COLOR
  if (forced !== undefined) {
    return forced !== '0' && forced.toLocaleLowerCase('en-US') !== 'false'
  }
  return stream.isTTY === true
}

export const stdoutColor = supportsColor(process.stdout)
export const stderrColor = supportsColor(process.stderr)

export function paint(value: string, color: keyof typeof ANSI, enabled: boolean): string {
  return enabled ? `${ANSI[color]}${value}${ANSI.reset}` : value
}

