// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import idmp from '../src/index'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => idmp.flushAll())

describe('core regressions', () => {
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
