import { closeSync, constants, openSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { safeFileName } from './safe-url'

/** "plan.pdf", then "plan (2).pdf". */
function numbered(name: string, n: number): string {
  if (n === 1) return name
  const kind = extname(name)
  return `${basename(name, kind)} (${n})${kind}`
}

const taken = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'EEXIST'

/**
 * Every file of a message, written into [folder] and nowhere else, whatever a stranger called them:
 * the names lose their folders first. Each is a file made new here (O_EXCL), so nothing there already
 * is written over, a link included, and a second one of the same name gets a number. A file that
 * can't be written whole isn't left behind in part, and what was saved before it is said.
 */
export function saveFiles(folder: string, files: { name: string; content: Buffer }[]): void {
  // Where each name's numbering has got to, so a thousand of one name aren't each tried from 1.
  const next = new Map<string, number>()
  files.forEach((file, done) => {
    const name = safeFileName(file.name)
    try {
      for (let n = next.get(name) ?? 1; ; n++) {
        const path = join(folder, numbered(name, n))
        let fd: number
        try {
          fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
        } catch (e) {
          if (taken(e)) continue
          throw e
        }
        next.set(name, n + 1)
        try {
          writeFileSync(fd, file.content)
        } catch (e) {
          unlinkSync(path)
          throw e
        } finally {
          closeSync(fd)
        }
        return
      }
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk is full' : `${name} couldn't be written there`
      throw new Error(`Saved ${done} of ${files.length}: ${why}.`)
    }
  })
}
