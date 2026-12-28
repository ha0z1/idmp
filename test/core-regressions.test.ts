// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import idmp from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => idmp.flushAll())

describe('core regressions', () => {
  it('settles concurrent callers after a synchronous factory error and frees the key', async () => {
    const fail = () => { throw new Error('sync failure') }
    const results = await Promise.allSettled([
      idmp('sync', fail, { maxRetry: 0 }),
      idmp('sync', fail, { maxRetry: 0 }),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(await idmp('sync', async () => 'recovered')).toBe('recovered')
  }, 1000)

  it('retries synchronous errors through the normal retry policy', async () => {
    let attempts = 0
    expect(await idmp('sync-retry', () => {
      if (++attempts < 3) throw new Error('transient')
      return Promise.resolve('ok')
    }, { maxRetry: 2, minRetryDelay: 1 })).toBe('ok')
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
