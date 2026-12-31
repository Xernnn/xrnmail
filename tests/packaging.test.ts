import { readdirSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')

/** The packages the files in [folder] load as they run: types are gone by then, and electron and
 *  Node's own modules are there without being packed. */
function packagesIn(folder: string): string[] {
  const found = new Set<string>()
  for (const file of readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue
    const text = readFileSync(join(root, folder, file), 'utf8')
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(type\s)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|\b(?:import|require)\(['"]([^'"]+)['"]\)/gm)) {
      const name = m[2] ?? m[3] ?? ''
      if (m[1] || !/^(@[a-z0-9-]+\/)?[a-z0-9]/.test(name) || /^(node:|@shared\/)/.test(name)) continue
      found.add(name.split('/', name.startsWith('@') ? 2 : 1).join('/'))
    }
  }
  return [...found].filter((name) => name !== 'electron' && !builtinModules.includes(name)).sort()
}

// Everything in "dependencies" is packed whole beside the app, and nothing else is: a package the
// main process loads that isn't there stops an installed build at its start, while every test here,
// which has them all, still passes. The page's packages are built into the page, so listed there
// they were packed twice: 37 MB of icons and React that nothing ever read.
describe('what an installed build carries', () => {
  const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  const loaded = [...new Set(['src/main', 'src/preload', 'src/shared'].flatMap(packagesIn))]

  it('is every package the main process, the reading thread and the preload load', () => {
    expect(loaded.filter((name) => !(name in dependencies))).toEqual([])
  })

  it('is no package only the page uses', () => {
    expect(Object.keys(dependencies).filter((name) => !loaded.includes(name))).toEqual([])
    expect(packagesIn('src/renderer')).toEqual(expect.arrayContaining(['react', 'dompurify', 'jszip'])) // it does find them
  })
})
