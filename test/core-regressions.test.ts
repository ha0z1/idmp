// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import idmp, { getOptions } from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => idmp.flushAll())

describe('core regressions', () => {
  it('shares numeric and string keys while bypassing numeric zero', async () => {
    let calls = 0
    const load = async () => ++calls
    expect(await idmp(1, load)).toBe(1)
    expect(await idmp('1', load)).toBe(1)
    idmp.flush('1')
    expect(await idmp(1, load)).toBe(2)
    expect(await idmp('0', load)).toBe(3)
    expect(await idmp(0, load)).toBe(4)
    expect(await idmp(0, load)).toBe(5)
    expect(await idmp('0', load)).toBe(3)
  })

  it('ignores a late rejection after abort without retrying or disturbing new data', async () => {
    const deferred = Promise.withResolvers<string>()
    const controller = new AbortController()
    let retries = 0
    const result = idmp('late-rejection', () => deferred.promise, {
      signal: controller.signal,
      onBeforeRetry: () => {
        retries++
      },
    })
    const rejected = expect(result).rejects.toMatchObject({
      name: 'AbortError',
    })
    controller.abort()
    await rejected
    await idmp('late-rejection', async () => 'new', { maxAge: Infinity })
    deferred.reject(new Error('old rejection'))
    await sleep(10)
    expect(retries).toBe(0)
    expect(await idmp('late-rejection', async () => 'unexpected')).toBe('new')
  })

  it('stops immediately when the retry hook aborts the request', async () => {
    const controller = new AbortController()
    let calls = 0
    await expect(
      idmp(
        'hook-abort',
        async () => {
          calls++
          throw new Error('retry')
        },
        {
          signal: controller.signal,
          minRetryDelay: 1,
          onBeforeRetry: () => controller.abort(),
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await sleep(10)
    expect(calls).toBe(1)
    expect(await idmp('hook-abort', async () => 'new')).toBe('new')
  })

  it('aborts shared callers during backoff even when an earlier retry is still queued', async () => {
    const firstRetry = Promise.withResolvers<void>()
    const secondRetry = Promise.withResolvers<void>()
    const controller = new AbortController()
    let calls = 0
    const fail = async () => {
      calls++
      throw new Error('retry')
    }
    const options = {
      signal: controller.signal,
      minRetryDelay: 100,
      maxRetryDelay: 100,
      onBeforeRetry: (_: unknown, extra: { retryCount: number }) => {
        if (extra.retryCount === 1) firstRetry.resolve()
        else secondRetry.resolve()
      },
    }
    const a = idmp('queued-retry', fail, options)
    const aRejected = expect(a).rejects.toMatchObject({ name: 'AbortError' })
    await firstRetry.promise
    const b = idmp('queued-retry', fail, options)
    const bRejected = expect(b).rejects.toMatchObject({ name: 'AbortError' })
    await secondRetry.promise
    controller.abort()
    await Promise.all([aRejected, bRejected])
    await idmp('queued-retry', async () => 'new', { maxAge: Infinity })
    await sleep(150)
    expect(calls).toBe(2)
    expect(await idmp('queued-retry', async () => 'unexpected')).toBe('new')
  }, 2000)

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

it.each(['throw', 'reject'])(
  'continues retrying after a hook failure (%s)',
  async (mode) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const error = new Error('observer')
      const factory = vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue('ok')
      const result = idmp('observer', factory, {
        minRetryDelay: 1,
        onBeforeRetry() {
          if (mode === 'throw') throw error
          return Promise.reject(error)
        },
      })
      await expect(
        Promise.all([result, idmp('observer', factory)]),
      ).resolves.toEqual(['ok', 'ok'])
      expect(log).toHaveBeenCalledWith('[idmp] onBeforeRetry failed', error)
      expect(factory).toHaveBeenCalledTimes(2)
    } finally {
      log.mockRestore()
    }
  },
  2000,
)

it('queues reentrant and late callers behind the original retry timer', async () => {
  const waiting = Promise.withResolvers<void>()
  const factory = vi
    .fn()
    .mockRejectedValueOnce(Error('one'))
    .mockRejectedValueOnce(Error('two'))
    .mockResolvedValue('ok')
  let nested!: Promise<string>
  const result = idmp('waiting', factory, {
    minRetryDelay: 30,
    maxRetry: 2,
    onBeforeRetry(_, { retryCount }) {
      if (retryCount === 1) {
        nested = idmp('waiting', factory)
        waiting.resolve()
      }
    },
  })
  await waiting.promise
  const late = idmp('waiting', factory, { maxRetry: 0 })
  expect(factory).toHaveBeenCalledTimes(1)
  await expect(Promise.all([result, nested, late])).resolves.toEqual([
    'ok',
    'ok',
    'ok',
  ])
  expect(factory).toHaveBeenCalledTimes(3)
}, 2000)
