// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import redisWrap from '../plugins/redis/src/index'
import idmp from '../src/index'

const client = vi.hoisted(() => ({
  isOpen: true,
  on: vi.fn(),
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue('OK'),
  quit: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('redis', () => ({ createClient: () => client }))
beforeEach(() => vi.clearAllMocks())
afterEach(() => idmp.flushAll())

const wrap = () => redisWrap(idmp, 'options', { url: 'redis://unused' })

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
