// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import idmp from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => idmp.flushAll())

describe('core regressions', () => {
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
