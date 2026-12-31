import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')

/** Every package named by the files in [folder]. */
function packagesIn(folder: string): Set<string> {
  const found = new Set<string>()
  for (const file of readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue
    for (const [, name] of readFileSync(join(root, folder, file), 'utf8').matchAll(/(?:from |import |import\()'((?:@[^/']+\/)?[^./'@][^/']*)/g)) {
      if (name) found.add(name)
    }
  }
  return found
}

// Everything in "dependencies" is packed whole beside the app. The page's packages are built into
// the page, so they were packed twice: 37 MB of icons and React that nothing ever read.
describe('what an installed build carries', () => {
  it('is the packages the main process loads as it runs, and no others', () => {
    const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const loaded = new Set([...packagesIn('src/main'), ...packagesIn('src/preload'), ...packagesIn('src/shared')])
    expect(Object.keys(dependencies).filter((name) => !loaded.has(name))).toEqual([])
    expect(packagesIn('src/renderer').has('react')).toBe(true) // it does find them
  })
})
