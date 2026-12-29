import { expect, it } from 'vitest'
import idmp, { type IdmpOptions } from '../src/index'

type Cache = {
  (
    key: string,
    factory: () => Promise<string>,
    options?: IdmpOptions,
  ): Promise<string>
  flush(key: string): unknown
  flushAll(): unknown
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function testLateWrites(wrap: () => Cache, beforeFlushAll?: () => void) {
  it.each(['abort', 'flush', 'flushAll'])(
    'ignores a late write after %s',
    async (action) => {
      const cached = wrap()
      const key = 'late-' + action
      const started = Promise.withResolvers<void>()
      const deferred = Promise.withResolvers<string>()
      const controller = new AbortController()
      const old = cached(
        key,
        () => {
          started.resolve()
          return deferred.promise
        },
        { signal: controller.signal },
      )
      await started.promise
      if (action === 'abort') {
        controller.abort()
        await expect(old).rejects.toMatchObject({ name: 'AbortError' })
      } else if (action === 'flush') await cached.flush(key)
      else {
        beforeFlushAll?.()
        await cached.flushAll()
      }
      await cached(key, async () => 'new')
      deferred.resolve('old')
      if (action !== 'abort') await expect(old).resolves.toBe('old')
      await sleep(0)
      idmp.flushAll()
      expect(await cached(key, async () => 'missing')).toBe('new')
    },
  )
}

export function testRemainingTTL(wrap: () => Cache) {
  it('limits memory hits to the remaining persistent lifetime', async () => {
    const cached = wrap()
    const key = 'remaining-ttl'
    const options = { maxAge: 300 }
    await cached(key, async () => 'old', options)
    idmp.flushAll()
    await sleep(200)
    expect(await cached(key, async () => 'missing', options)).toBe('old')
    await sleep(150)
    expect(await cached(key, async () => 'new', options)).toBe('new')
  })
}
