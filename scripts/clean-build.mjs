import { rm } from 'node:fs/promises'

for (const directory of ['src', 'scripts', 'tests']) {
  await rm(new URL(`../dist/${directory}/`, import.meta.url), { recursive: true, force: true })
}
