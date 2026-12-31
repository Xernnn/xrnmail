import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, readlink, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** What an AppImage's runtime calls the folder it extracts itself into: its MD5 is the build's. */
const COPY = /^appimage_extracted_([0-9a-f]{32})$/

async function md5Of(file: string): Promise<string> {
  const hash = createHash('md5')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/** Which of [folders] a process runs from, works in or has a file of mapped. Another user's processes
 *  can't be looked into, and can't be in a folder only this one can open. */
async function usedOf(folders: string[], proc: string): Promise<Set<string>> {
  const used = new Set<string>()
  const see = (text: string): void => {
    for (const folder of folders) if (text === folder || text.includes(`${folder}/`)) used.add(folder)
  }
  for (const pid of (await readdir(proc)).filter((name) => /^\d+$/.test(name))) {
    for (const link of ['exe', 'cwd']) see(await readlink(join(proc, pid, link)).catch(() => ''))
    see(await readFile(join(proc, pid, 'maps'), 'utf8').catch(() => ''))
  }
  return used
}

/**
 * Removes the copies earlier builds ran from, about 330 MB each, and answers which went. The install
 * script does this too, but an app left running as the next build is installed, as this one mostly
 * is, still uses its copy then, so there was always one more than needed until the install after.
 *
 * [program] is what's running and [appImage] what was started. Nothing is touched unless the program
 * runs from such a copy in [folder], xrnmail's own in the cache. Its own copy stays, and the installed
 * build's, which a launch may be extracting right now, and any a process uses.
 */
export async function removeOldCopies(program: string, appImage: string, folder: string, proc = '/proc'): Promise<string[]> {
  const own = dirname(program)
  if (dirname(own) !== folder || !COPY.test(basename(own))) return []
  const old = (await readdir(folder, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && COPY.test(entry.name) && join(folder, entry.name) !== own)
    .map((entry) => join(folder, entry.name))
  if (old.length === 0) return []
  const installed = join(folder, `appimage_extracted_${await md5Of(appImage)}`)
  const used = await usedOf(old, proc)
  const gone = old.filter((copy) => copy !== installed && !used.has(copy))
  for (const copy of gone) await rm(copy, { recursive: true, force: true })
  return gone
}
