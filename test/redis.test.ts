// @vitest-environment node
import { testLateWrites } from './persistence-cases'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import redisWrap, { getCachePath } from '../plugins/redis/src/index'
import { stringify_UNSAFE } from 'json-web3'
import idmp from '../src/index'

const client = vi.hoisted(() => ({
  isOpen: true,
  on: vi.fn(),
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue('OK'),
  connect: vi.fn(),
  scan: vi.fn(),
  del: vi.fn(),
  quit: vi.fn(),
}))
vi.mock('redis', () => ({ createClient: () => client }))
const stored = new Map<string, string>()
beforeEach(() => {
  vi.resetAllMocks()
  stored.clear()
  client.isOpen = true
  client.connect.mockImplementation(async () => {
    client.isOpen = true
  })
  client.get.mockImplementation(async (key: string) => stored.get(key) ?? null)
  client.set.mockImplementation(async (key: string, value: string) => {
    stored.set(key, value)
    return 'OK'
  })
  client.del.mockImplementation(async (keys: string | string[]) => {
    let count = 0
    for (const key of typeof keys === 'string' ? [keys] : keys)
      if (stored.delete(key)) count++
    return count
  })
  client.quit.mockImplementation(async () => {
    client.isOpen = false
  })
})
afterEach(() => idmp.flushAll())

const wrap = () => redisWrap(idmp, 'options', { url: 'redis://unused' })

describe('redis cache lifecycle', () => {
  it('shares an initial connection across concurrent keys and persists their results', async () => {
    client.isOpen = false
    const connected = Promise.withResolvers<void>()
    client.connect.mockImplementation(() =>
      connected.promise.then(() => {
        client.isOpen = true
      }),
    )
    const cached = wrap()
    const a = cached('a', async () => ({ ok: 1 }), { maxAge: 6000 })
    const b = cached('b', async () => ({ ok: 2 }), { maxAge: 6000 })
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(client.get).not.toHaveBeenCalled()
    connected.resolve()
    await expect(Promise.all([a, b])).resolves.toEqual([{ ok: 1 }, { ok: 2 }])
    await vi.waitFor(() => expect(client.set).toHaveBeenCalledTimes(2))
    expect(client.set).toHaveBeenCalledWith(
      getCachePath('options', 'a'),
      stringify_UNSAFE({ ok: 1 }),
      { expiration: { type: 'PX', value: 6000 } },
    )
    idmp.flushAll()
    const fetcher = vi.fn().mockResolvedValue('unexpected')
    await expect(cached('a', fetcher)).resolves.toEqual({ ok: 1 })
    expect(fetcher).not.toHaveBeenCalled()
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  it('allows a later call to reconnect after a failed connection', async () => {
    client.isOpen = false
    client.connect.mockRejectedValueOnce(new Error('connection refused'))
    const cached = wrap()
    const fetcher = vi.fn().mockResolvedValue('fresh')
    await expect(cached('key', fetcher, { maxRetry: 0 })).rejects.toThrow(
      'connection refused',
    )
    expect(fetcher).not.toHaveBeenCalled()
    await expect(cached('key', fetcher, { maxRetry: 0 })).resolves.toBe('fresh')
    expect(client.connect).toHaveBeenCalledTimes(2)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([null, false, 0, '', { big: 123n }])(
    'restores cached %s without calling the factory',
    async (value) => {
      stored.set(getCachePath('options', 'hit'), stringify_UNSAFE(value))
      const fetcher = vi.fn().mockResolvedValue('unexpected')
      await expect(wrap()('hit', fetcher)).resolves.toEqual(value)
      expect(fetcher).not.toHaveBeenCalled()
      expect(client.set).not.toHaveBeenCalled()
    },
  )

  it.each(['read error', 'corrupt value'])(
    'falls back to the factory after a %s',
    async (failure) => {
      if (failure === 'read error')
        client.get.mockRejectedValueOnce(new Error('read failed'))
      else stored.set(getCachePath('options', 'key'), '{')
      const fetcher = vi.fn().mockResolvedValue('recovered')
      await expect(wrap()('key', fetcher, { maxRetry: 0 })).resolves.toBe(
        'recovered',
      )
      expect(fetcher).toHaveBeenCalledTimes(1)
      await vi.waitFor(() =>
        expect(stored.get(getCachePath('options', 'key'))).toBe(
          stringify_UNSAFE('recovered'),
        ),
      )
    },
  )

  it('skips persistence for empty keys and undefined values', async () => {
    const cached = wrap()
    await expect(cached('', async () => 'fresh')).resolves.toBe('fresh')
    expect(client.get).not.toHaveBeenCalled()
    expect(client.set).not.toHaveBeenCalled()
    await expect(
      cached('undefined', async () => undefined),
    ).resolves.toBeUndefined()
    expect(client.get).toHaveBeenCalledTimes(1)
    expect(client.set).not.toHaveBeenCalled()
  })

  it('keeps successful factory results when a background write fails', async () => {
    const error = new Error('write failed')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      client.set.mockRejectedValueOnce(error)
      await expect(wrap()('key', async () => 'fresh')).resolves.toBe('fresh')
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith('[idmp/redis] setData failed', error),
      )
    } finally {
      log.mockRestore()
    }
  })

  it('reports Redis error events without terminating the host', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      wrap()
      const listener = client.on.mock.calls.find(
        ([event]) => event === 'error',
      )![1]
      const error = new Error('socket failure')
      expect(() => listener(error)).not.toThrow()
      expect(log).toHaveBeenCalledWith('[idmp/redis] Redis Client Error', error)
    } finally {
      log.mockRestore()
    }
  })

  it('flush removes a key from both memory and Redis while retaining other keys', async () => {
    const cached = wrap()
    await cached('a', async () => 'old-a')
    await cached('b', async () => 'old-b')
    await cached.flush('a')
    expect(client.del).toHaveBeenCalledWith(getCachePath('options', 'a'))
    expect(stored.has(getCachePath('options', 'a'))).toBe(false)
    await expect(cached('a', async () => 'new-a')).resolves.toBe('new-a')
    idmp.flushAll()
    await expect(cached('b', async () => 'unexpected')).resolves.toBe('old-b')
  })

  it('flushAll treats asterisks in the namespace literally', async () => {
    const cached = redisWrap(idmp, 'team*blue*', { url: 'redis://unused' })
    client.scan.mockResolvedValueOnce({ cursor: '0', keys: [] })
    await cached.flushAll()
    expect(client.scan).toHaveBeenCalledWith('0', {
      MATCH:
        getCachePath('team*blue*', '').replace('team*blue*', 'team\\*blue\\*') +
        '*',
      COUNT: 100,
    })
  })

  it('flushAll scans every page and removes only its namespace', async () => {
    const namespace = 'team:blue'
    const cached = redisWrap(idmp, namespace, { url: 'redis://unused' })
    const a = getCachePath(namespace, 'a')
    const b = getCachePath(namespace, 'b')
    const other = getCachePath('team:red', 'a')
    stored.set(a, stringify_UNSAFE('old-a'))
    stored.set(b, stringify_UNSAFE('old-b'))
    stored.set(other, stringify_UNSAFE('keep'))
    client.scan
      .mockResolvedValueOnce({ cursor: '7', keys: [a] })
      .mockResolvedValueOnce({ cursor: '11', keys: [] })
      .mockResolvedValueOnce({ cursor: '0', keys: [b] })
    await expect(cached('a', async () => 'unexpected')).resolves.toBe('old-a')
    await cached.flushAll()
    expect(client.scan.mock.calls).toEqual(
      ['0', '7', '11'].map((cursor) => [
        cursor,
        { MATCH: getCachePath(namespace, '') + '*', COUNT: 100 },
      ]),
    )
    expect(client.del.mock.calls).toEqual([[[a]], [[b]]])
    expect(stored.has(a)).toBe(false)
    expect(stored.has(b)).toBe(false)
    expect(stored.get(other)).toBe(stringify_UNSAFE('keep'))
    await expect(cached('a', async () => 'fresh')).resolves.toBe('fresh')
  })

  it('quit closes an open connection and is safe before connecting or after closing', async () => {
    client.isOpen = false
    const cached = wrap()
    await cached.quit()
    expect(client.quit).not.toHaveBeenCalled()
    await cached('key', async () => 'value')
    expect(client.connect).toHaveBeenCalledTimes(1)
    await cached.quit()
    expect(client.quit).toHaveBeenCalledTimes(1)
    expect(client.isOpen).toBe(false)
    await cached.quit()
    expect(client.quit).toHaveBeenCalledTimes(1)
  })
})

describe('redis caller options', () => {
  it('does not retry when maxRetry is zero', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(wrap()('key', fetcher, { maxRetry: 0 })).rejects.toThrow(
      'offline',
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('uses the supplied retry budget, delays, and hook', async () => {
    const base = Object.assign(vi.fn(idmp), {
      flush: idmp.flush,
      flushAll: idmp.flushAll,
    })
    const cached = redisWrap(base, 'retry-options', { url: 'redis://unused' })
    const onBeforeRetry = vi.fn()
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('retry'))
      .mockResolvedValue('ok')
    await expect(
      cached('key', fetcher, {
        maxRetry: 1,
        minRetryDelay: 1,
        maxRetryDelay: 2,
        onBeforeRetry,
      }),
    ).resolves.toBe('ok')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(onBeforeRetry).toHaveBeenCalledTimes(1)
    expect(base.mock.calls[0][2]).toEqual({
      maxAge: 0,
      maxRetry: 1,
      minRetryDelay: 1,
      maxRetryDelay: 2,
      onBeforeRetry,
    })
  })

  it('does not contact Redis or call the factory for a pre-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort('cancelled')
    const fetcher = vi.fn().mockResolvedValue('unexpected')
    await expect(
      wrap()('key', fetcher, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(client.get).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects an in-flight call on abort', async () => {
    const controller = new AbortController()
    const deferred = Promise.withResolvers<string>()
    const result = wrap()('key', () => deferred.promise, {
      signal: controller.signal,
    })
    const rejection = expect(result).rejects.toMatchObject({
      name: 'AbortError',
    })
    controller.abort()
    await rejection
    deferred.resolve('late')
  })
})

testLateWrites(wrap, () => {
  client.scan.mockResolvedValueOnce({ cursor: '0', keys: [] })
})

it('preserves subsecond TTLs and skips persistence for zero TTL', async () => {
  const cached = wrap()
  await cached('short', async () => 'value', { maxAge: 125 })
  await cached('zero', async () => 'value', { maxAge: 0 })
  expect(client.set).toHaveBeenCalledTimes(1)
  expect(client.set).toHaveBeenCalledWith(
    getCachePath('options', 'short'),
    stringify_UNSAFE('value'),
    { expiration: { type: 'PX', value: 125 } },
  )
})

it('skips a pending SET when memory is flushed during the connection check', async () => {
  const cached = wrap()
  const data = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  const result = cached('pending', () => {
    started.resolve()
    return data.promise
  })
  await started.promise
  data.resolve('old')
  // Let the factory resume and enter setData before invalidation.
  await Promise.resolve()
  idmp.flushAll()
  expect(await result).toBe('old')
  expect(client.set).not.toHaveBeenCalled()
})
