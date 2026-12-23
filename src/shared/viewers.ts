/** How a document is drawn by the app's own viewer. */
export type Viewer = 'document' | 'workbook' | 'table' | 'text'

const VIEWERS: Record<string, Viewer> = { docx: 'document', xlsx: 'workbook', csv: 'table', tsv: 'table', txt: 'text', md: 'text', log: 'text' }
/** Drawn by Chromium itself. */
const DRAWN = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

const extensionOf = (name: string): string => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''

export const viewerOfName = (name: string): Viewer | null => VIEWERS[extensionOf(name)] ?? null

/** Whether a file of this name is looked at in the app, so what's drawn while it's fetched can be
 *  what it will be shown in. Its bytes have the last word (look.ts). */
export const looksHere = (name: string): boolean => DRAWN.has(extensionOf(name)) || viewerOfName(name) !== null
