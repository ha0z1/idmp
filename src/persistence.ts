// Core and plugins ship in separate bundles. Share metadata only on the
// per-call factory, leaving user options and the public factory signature intact.
export const persistence = Symbol.for('idmp.persistence')

export interface Persistence {
  isCurrent: () => boolean
  expiresAt?: number
}

export function persistent<T>(load: (entry: Persistence) => Promise<T>) {
  const entry: Persistence = { isCurrent: () => true }
  return Object.assign(() => load(entry), { [persistence]: entry })
}
