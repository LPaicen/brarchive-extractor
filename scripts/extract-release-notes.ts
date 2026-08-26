import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CHANGELOG_PATH = 'CHANGELOG.md'
const REPOSITORY_URL = 'https://github.com/LPaicen/brarchive-extractor'

function fail(message: string): never {
  throw new Error(message)
}

function getReleaseNotes(changelog: string, tag: string): string {
  const tagMatch = /^v(\d+\.\d+\.\d+)$/.exec(tag)
  if (tagMatch === null) {
    fail(`Release tag must use the v<major>.<minor>.<patch> format: ${tag}`)
  }

  const version = tagMatch[1]!
  const escapedVersion = version.replace(/\./g, '\\.')
  const headingPattern = new RegExp(
    `^## \\[${escapedVersion}\\]\\(${REPOSITORY_URL}/compare/v\\d+\\.\\d+\\.\\d+\\.\\.\\.v${escapedVersion}\\) \\(\\d{4}-\\d{2}-\\d{2}\\)\\s*$`,
  )
  const lines = changelog.replace(/\r\n/g, '\n').split('\n')
  const headingIndex = lines.findIndex(line => headingPattern.test(line))

  if (headingIndex === -1) {
    fail(`No changelog heading found for ${tag}`)
  }

  const nextHeadingIndex = lines.findIndex(
    (line, index) => index > headingIndex && /^## \[/.test(line),
  )
  const notes = lines
    .slice(headingIndex + 1, nextHeadingIndex === -1 ? undefined : nextHeadingIndex)
    .join('\n')
    .trim()

  if (notes === '') {
    fail(`Changelog entry for ${tag} has no release notes`)
  }

  return notes
}

function main(): void {
  const [tag, outputPath, ...extraArguments] = process.argv.slice(2)
  if (tag === undefined || outputPath === undefined || extraArguments.length > 0) {
    fail('Usage: extract-release-notes <tag> <output-path>')
  }

  const changelogPath = resolve(CHANGELOG_PATH)
  if (!existsSync(changelogPath)) {
    fail(`Required changelog file does not exist: ${CHANGELOG_PATH}`)
  }

  const changelog = readFileSync(changelogPath, 'utf8')
  const notes = getReleaseNotes(changelog, tag)
  writeFileSync(resolve(outputPath), `${notes}\n`, 'utf8')
}

main()
