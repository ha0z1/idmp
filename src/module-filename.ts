import { fileURLToPath } from 'node:url'

// Node 20.0 lacks import.meta.filename. Prefer the CommonJS path when available.
export const moduleFilenameOf = (filename: string | false, url: string) =>
  filename || fileURLToPath(url)
