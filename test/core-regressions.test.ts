// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import idmp, { getOptions } from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => idmp.flushAll())

describe('core regressions', () => {
  it.each([
    [undefined, 4],
    [0, 1],
    [1, 2],
    [5, 6],
  ])('uses retry budget %s for %s total attempts', async (maxRetry, total) => {
    expect(getOptions().maxRetry).toBe(3)
    let calls = 0
    await expect(
      idmp(
        'retry-budget',
        async () => {
          calls++
          throw new Error('failed')
        },
        { maxRetry, minRetryDelay: 1, maxRetryDelay: 1 },
      ),
    ).rejects.toThrow('failed')
    expect(calls).toBe(total)
  })

  it.each(['resolve', 'reject'] as const)(
    'does not evict a new cache when the old request finishes with %s',
    async (outcome) => {
      const deferred = Promise.withResolvers<string>()
      const old = idmp('generation', () => deferred.promise, {
        maxAge: 5,
        maxRetry: 0,
      }).catch(() => 'failed')
      idmp.flush('generation')
      await idmp('generation', async () => 'new', { maxAge: Infinity })
      if (outcome === 'resolve') deferred.resolve('old')
      else deferred.reject(new Error('old failure'))
      await old
      await sleep(25)
      expect(await idmp('generation', async () => 'unexpected')).toBe('new')
    },
  )

  it('detaches completed signals so a late abort cannot evict replacement data', async () => {
    const controller = new AbortController()
    await idmp('abort-generation', async () => 'old', {
      signal: controller.signal,
    })
    idmp.flush('abort-generation')
    await idmp('abort-generation', async () => 'new', { maxAge: Infinity })
    controller.abort()
    expect(await idmp('abort-generation', async () => 'unexpected')).toBe('new')
  })

  it('settles an invalidated request when aborted without evicting replacement data', async () => {
    const controller = new AbortController()
    const old = idmp('pending-abort', () => new Promise(() => {}), {
      signal: controller.signal,
    })
    const rejection = expect(old).rejects.toMatchObject({ name: 'AbortError' })
    idmp.flushAll()
    await idmp('pending-abort', async () => 'new', { maxAge: Infinity })
    controller.abort()
    await rejection
    expect(await idmp('pending-abort', async () => 'unexpected')).toBe('new')
  })

  it('settles concurrent callers after a synchronous factory error and frees the key', async () => {
    const fail = () => {
      throw new Error('sync failure')
    }
    const results = await Promise.allSettled([
      idmp('sync', fail, { maxRetry: 0 }),
      idmp('sync', fail, { maxRetry: 0 }),
    ])
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
    ])
    expect(await idmp('sync', async () => 'recovered')).toBe('recovered')
  }, 1000)

  it('retries synchronous errors through the normal retry policy', async () => {
    let attempts = 0
    expect(
      await idmp(
        'sync-retry',
        () => {
          if (++attempts < 3) throw new Error('transient')
          return Promise.resolve('ok')
        },
        { maxRetry: 2, minRetryDelay: 1 },
      ),
    ).toBe('ok')
    expect(attempts).toBe(3)
  }, 1000)

  it('releases expired and manually flushed keys, including symbols', async () => {
    for (let i = 0; i < 1000; i++) {
      await idmp('unique-' + i, async () => i, { maxAge: Infinity })
      idmp.flush('unique-' + i)
    }
    expect(Reflect.ownKeys(idmp._s!)).toEqual([])
    await idmp('expires', async () => 1, { maxAge: 5 })
    await sleep(25)
    expect(Reflect.ownKeys(idmp._s!)).toEqual([])
    await idmp(Symbol('symbol'), async () => 1)
    idmp.flushAll()
    expect(Reflect.ownKeys(idmp._s!)).toEqual([])
  })

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'supports the inherited property name %s as a cache key',
    async (key) => {
      for (let i = 0; i < 2; i++) {
        expect(await idmp(key, async () => 'value')).toBe('value')
        idmp.flushAll()
      }
    },
    1000,
  )
})
