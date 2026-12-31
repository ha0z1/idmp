// @vitest-environment node
// Set IDMP_REDIS_TEST_PORT to a standalone local Redis with DB 0 and 1.
import { randomUUID } from 'node:crypto'
import { stringify_UNSAFE } from 'json-web3'
import { createClient } from 'redis'
import { describe, expect, it } from 'vitest'
import redisWrap, { getCachePath } from '../plugins/redis/src/index'
import idmp from '../src/index'

const port = process.env.IDMP_REDIS_TEST_PORT
const url = (db: number) => `redis://127.0.0.1:${port}/${db}`

describe.runIf(port)('Redis memory isolation', () => {
  it.each([
    ['different databases', 1, 'a', 'x', 'x'],
    ['embedded NULs', 0, 'a\0b', 'b\0c', 'c'],
  ] as const)('separates %s', async (_, db, suffix, keyA, keyB) => {
    const prefix = randomUUID()
    const nsA = prefix + 'a'
    const nsB = prefix + suffix
    const a = redisWrap(idmp, nsA, { url: url(0) })
    const b = redisWrap(idmp, nsB, { url: url(db) })
    const first = createClient({ url: url(0) })
    const second = createClient({ url: url(db) })
    const pathA = getCachePath(nsA, keyA)
    const pathB = getCachePath(nsB, keyB)
    const miss = async () => 'miss'
    try {
      await Promise.all([first.connect(), second.connect()])
      await first.set(pathA, stringify_UNSAFE('A'), { EX: 60 })
      await second.set(pathB, stringify_UNSAFE('B'), { EX: 60 })
      expect(await Promise.all([a(keyA, miss), b(keyB, miss)])).toEqual([
        'A',
        'B',
      ])
      await a.flush(keyA)
      expect(await first.get(pathA)).toBeNull()
      expect(await second.get(pathB)).toBe(stringify_UNSAFE('B'))
    } finally {
      await Promise.all([a.quit(), b.quit()])
      if (first.isOpen) first.destroy()
      if (second.isOpen) second.destroy()
    }
  })

  it('shares concurrent misses across wrappers for the same database', async () => {
    const ns = randomUUID()
    const a = redisWrap(idmp, ns, { url: url(0) })
    const b = redisWrap(idmp, ns, { url: url(0) })
    let calls = 0
    const load = async () => ++calls
    try {
      const read = (cached: typeof a) => cached('shared', load, { maxAge: 0 })
      expect(await Promise.all([read(a), read(b)])).toEqual([1, 1])
      expect(calls).toBe(1)
    } finally {
      await Promise.all([a.quit(), b.quit()])
    }
  })
})
