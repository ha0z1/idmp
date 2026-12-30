// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { moduleFilenameOf } from '../src/module-filename'
import { pathToFileURL } from 'node:url'
import idmp from '../src/index'
import { persistent } from '../src/persistence'

afterEach(() => {
  idmp.flushAll()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('allows a standalone persistent factory to write without core metadata', async () => {
  const load = persistent(async (entry) => entry.isCurrent())
  expect(await load()).toBe(true)
})

it('rejects a caller joining synchronously during abort cleanup', async () => {
  const { signal } = new AbortController()
  const controller = new AbortController()
  const load = vi.fn(async () => 'data')
  let joined: Promise<string> | undefined
  const remove = signal.removeEventListener.bind(signal)
  vi.spyOn(signal, 'removeEventListener').mockImplementationOnce((...args) => {
    joined = idmp('key', load)
    remove(...args)
  })
  const a = idmp('key', load, { signal })
  const b = idmp('key', load, { signal: controller.signal })
  controller.abort('cancelled')
  const results = await Promise.allSettled([a, b, joined])
  for (const result of results)
    expect(result).toMatchObject({
      status: 'rejected',
      reason: { name: 'AbortError' },
    })
  expect(load).toHaveBeenCalledTimes(1)
})

it('ignores a queued expiration after the key has been replaced', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout')
  vi.resetModules()
  const { default: cached } = await import('../src/index')
  await cached('key', async () => 'old', { maxAge: 12345 })
  const expire = timer.mock.calls.find(([, delay]) => delay === 12345)![0]
  cached.flush('key')
  await cached('key', async () => 'new', { maxAge: Infinity })
  expire()
  expect(await cached('key', async () => 'unexpected')).toBe('new')
  cached.flushAll()
})

it('handles missing and abbreviated debug stacks', async () => {
  const load = vi.fn(async () => 'ok')
  const prepare = Error.prepareStackTrace
  try {
    Error.prepareStackTrace = () => ''
    const a = idmp('stack', load)
    Error.prepareStackTrace = () =>
      'idmp/src/index.ts:1\nidmp/user.ts:2\nidmp/app.ts:3'
    const b = idmp('stack', load)
    expect(await Promise.all([a, b])).toEqual(['ok', 'ok'])
    expect(load).toHaveBeenCalledTimes(1)
  } finally {
    Error.prepareStackTrace = prepare
  }
})

it('preserves enumerable data when a nested proxy removes its parent property', async () => {
  const data: { nested?: object } = {}
  const nested = new Proxy(
    {},
    {
      ownKeys() {
        delete data.nested
        return []
      },
    },
  )
  data.nested = nested
  const result = await idmp('proxy', async () => data)
  expect(Object.keys(result)).toEqual(['nested'])
  expect(result.nested).toBe(nested)
})

it('keeps the store private in production', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.resetModules()
  const { default: cached } = await import('../src/index')
  expect(cached._s).toBeUndefined()
})

it('decodes ESM file URLs and keeps CommonJS paths unchanged', () => {
  const filename = process.cwd() + '/my plugin.js'
  const url = pathToFileURL(filename).href
  expect(moduleFilenameOf(filename, '')).toBe(filename)
  expect(moduleFilenameOf(false, url)).toBe(filename)
})
