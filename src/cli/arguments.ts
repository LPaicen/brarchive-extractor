import { createToolError } from '../diagnostics/index.js'
import path from 'node:path'
import type { IndentCharacter, JsonFormat, RunOptions } from '../runner.js'
import { paint, stdoutColor } from './colors.js'

const VERSION = '0.2.1'

interface CliOptions extends RunOptions {
  verbose: boolean
  listResults?: boolean
  listAllResults?: boolean
}

function printHelp(): void {
  const option = (flags: string, description: string): string =>
    `  ${paint(flags.padEnd(31), 'cyan', stdoutColor)}${description}`

  console.log(`${paint(`brax ${VERSION}`, 'bold', stdoutColor)}

${paint('Usage:', 'bold', stdoutColor)}
  brax <file-or-directory> [options]

${paint('Options:', 'bold', stdoutColor)}
${option('-d, --directory', 'Directory mode; process all .brarchive files')}
${option('-r, --recursive', 'Scan directories recursively (default)')}
${option('    --no-recursive', 'Scan only the specified directory')}
${option('-s, --schema <path>', 'Schema root; bds-docs layout or a recursive schema directory')}
${option('-o, --output <path>', 'Output root; defaults to <input>_unpacked beside the input')}
${option('-w, --overwrite', 'Overwrite existing output files; incompatible with --force')}
${option('-f, --force', 'Clear output first; incompatible with --overwrite and --in-place')}
${option('-p, --report', 'Write .brarchive-report.json for each archive')}
${option('    --verbose', 'Show status and progress (default)')}
${option('    --no-verbose', 'Disable status and progress')}
${option('-l, --list', 'List failure details only')}
${option('-L, --list-all', 'List all archive, failure, and conflict details')}
${option('-j, --json-format <mode>', 'pretty or compact restored MCB JSON (default: pretty)')}
${option('-J, --format-all-json', 'Format non-MCB .json entries and preserve comments')}
${option('    --indent-size <0-10>', 'Indentation width for pretty JSON (default: 2)')}
${option('    --indent-char <value>', 'Indent with space or tab (default: space)')}
${option('-F, --fail-fast', 'Stop processing after the first entry or archive failure')}
${option('-D, --discard-failed', 'Do not keep failed entries; ignored with --fail-fast')}
${option('    --mcb-only', 'Extract and restore MCB entries only')}
${option('    --json-only', 'Extract MCB and existing JSON entries only')}
${option('    --no-empty-dirs', 'Do not create directories without extracted files')}
${option('    --split-archives', 'Keep foo.brarchive and foo directory outputs separate')}
${option('-i, --in-place', 'Write into the source tree; incompatible with --output, --split-archives, and --force')}
${option('-h, --help', 'Show help')}
${option('-v, --version', 'Show version')}

${paint('Exit codes:', 'bold', stdoutColor)}
  ${paint('0', 'green', stdoutColor)}  All archives unpacked without entry-level issues
  ${paint('1', 'red', stdoutColor)}  Fatal error, or every archive failed to unpack
  ${paint('2', 'yellow', stdoutColor)}  Processing was incomplete, but not every archive failed to unpack

Colors are enabled for terminals and disabled for redirected output. NO_COLOR disables colors; FORCE_COLOR enables them.`)
}

function requireValue(args: string[], index: number, option: string): string {
  const value = args[index + 1]
  if (value === undefined || value.startsWith('-')) {
    throw createToolError('invalid-option', `${option} requires a value`)
  }
  return value
}

function parseJsonFormat(value: string): JsonFormat {
  if (value === 'pretty' || value === 'compact') {
    return value
  }
  throw createToolError('invalid-option', `--json-format must be pretty or compact: ${value}`)
}

function parseIndentSize(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw createToolError('invalid-option', `--indent-size must be an integer from 0 to 10: ${value}`)
  }
  const parsed = Number(value)
  if (parsed > 10) {
    throw createToolError('invalid-option', `--indent-size must be an integer from 0 to 10: ${value}`)
  }
  return parsed
}

function parseIndentCharacter(value: string): IndentCharacter {
  if (value === 'space' || value === 'tab') {
    return value
  }
  throw createToolError('invalid-option', `--indent-char must be space or tab: ${value}`)
}

export function parseArguments(args: string[]): CliOptions | undefined {
  let inputPath: string | undefined
  const options: CliOptions = { inputPath: '', recursive: true, verbose: true }

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    switch (argument) {
      case '-h':
      case '--help':
        printHelp()
        return undefined
      case '-v':
      case '--version':
        console.log(VERSION)
        return undefined
      case '-d':
      case '--directory':
        options.directoryMode = true
        break
      case '-r':
      case '--recursive':
        options.recursive = true
        break
      case '--no-recursive':
        options.recursive = false
        break
      case '-f':
      case '--force':
        options.force = true
        break
      case '-w':
      case '--overwrite':
        options.overwrite = true
        break
      case '-p':
      case '--report':
        options.report = true
        break
      case '--verbose':
        options.verbose = true
        break
      case '--no-verbose':
        options.verbose = false
        break
      case '-l':
      case '--list':
        options.listResults = true
        break
      case '-L':
      case '--list-all':
        options.listAllResults = true
        break
      case '-J':
      case '--format-all-json':
        options.formatAllJson = true
        break
      case '-F':
      case '--fail-fast':
        options.failFast = true
        break
      case '-D':
      case '--discard-failed':
        options.preserveFailed = false
        break
      case '--mcb-only':
        options.mcbOnly = true
        break
      case '--json-only':
        options.jsonOnly = true
        break
      case '--no-empty-dirs':
        options.omitEmptyDirectories = true
        break
      case '--split-archives':
        options.splitArchives = true
        break
      case '-i':
      case '--in-place':
        options.inPlace = true
        break
      case '-j':
      case '--json-format':
        options.jsonFormat = parseJsonFormat(requireValue(args, index, argument))
        index += 1
        break
      case '--indent-size':
        options.indentSize = parseIndentSize(requireValue(args, index, argument))
        index += 1
        break
      case '--indent-char':
        options.indentCharacter = parseIndentCharacter(requireValue(args, index, argument))
        index += 1
        break
      case '-s':
      case '--schema':
        options.schemaPath = requireValue(args, index, argument)
        index += 1
        break
      case '-o':
      case '--output':
        options.outputPath = requireValue(args, index, argument)
        index += 1
        break
      default:
        if (argument.startsWith('-')) {
          throw createToolError('invalid-option', `Unknown option: ${argument}`)
        }
        if (inputPath !== undefined) {
          throw createToolError('invalid-option', `Only one input path may be specified; extra argument: ${argument}`)
        }
        inputPath = argument
    }
  }

  if (inputPath === undefined) {
    throw createToolError('invalid-option', 'Missing brarchive file or directory path; use --help for usage information')
  }
  options.inputPath = inputPath
  return options
}

