import { persistent } from '../../../src/persistence'
import { createHash } from 'crypto'
import fs from 'fs-extra'
import {
  getOptions,
  type IdmpGlobalKey,
  type IdmpOptions,
  type IdmpPromise,
} from 'idmp'
import { createRequire } from 'node:module'
import os from 'os'
import path from 'path'
import { moduleFilenameOf } from '../../../src/module-filename'

// 当前文件的完整路径（绝对路径）
const moduleFilename = moduleFilenameOf(
  typeof __filename === 'string' && __filename,
  import.meta.url,
)
// json-web3's ESM .js entry relies on syntax detection unavailable in Node 20.0.
const { parse_UNSAFE, stringify_UNSAFE } = createRequire(moduleFilename)(
  'json-web3',
) as typeof import('json-web3')
const md5 = (data: string) => createHash('md5').update(data).digest('hex')

const deSerialize = <T = any>(data: string) => parse_UNSAFE(data) as T

const prefix = md5(moduleFilename)

const udf = undefined
const encode = encodeURIComponent
// const cacheDir = path.resolve(process.env.HOME ?? '/tmp', '.idmp')
const cacheDir = path.resolve(os.tmpdir(), 'idmp')
const getCachePath = (globalKey: string) =>
  path.resolve(cacheDir, 'v4/node', prefix, encode(globalKey))

// Synchronous I/O — no `async` decoration; that was previously misleading
// since every call inside was *Sync. fs-extra's outputFileSync creates
// missing parent dirs, so the prior ensureFileSync was redundant.
const setData = <T = any>(key: string, data: T, maxAge: number) => {
  /* istanbul ignore if -- wrapper never passes empty key */
  if (!key) return
  const cachePath = getCachePath(key)
  fs.outputFileSync(
    cachePath,
    stringify_UNSAFE({
      t: Date.now(),
      a: maxAge,
      d: data,
    }),
  )
}

const getData = <T = any>(key: string) => {
  /* istanbul ignore if -- wrapper never passes empty key */
  if (!key) return udf
  const cachePath = getCachePath(key)

  let localData
  try {
    localData = deSerialize(fs.readFileSync(cachePath, 'utf-8'))
  } catch {}

  if (localData === udf) return udf

  const { t, a: maxAge, d: data } = localData

  if (Date.now() - t >= maxAge) {
    try {
      fs.removeSync(cachePath)
    } catch {}
    return udf
  }
  return data === undefined
    ? undefined
    : { data: data as T, expiresAt: t + maxAge }
}

// type NonVoid<T> = T extends void ? never : T

interface IExtraOptions {
  useMemoryCache?: boolean // 默认不常驻内存，避免 node 脚本进程无法退出
}
type IdmpLike = (<T>(
  globalKey: IdmpGlobalKey,
  promiseFunc: IdmpPromise<T>,
  options?: IdmpOptions,
) => Promise<T>) & {
  flush: (globalKey: IdmpGlobalKey) => void
  flushAll: () => void
}
const fsIdmpWrap = (
  _idmp: IdmpLike,
  namespace: string,
  extraOptions?: IExtraOptions,
) => {
  // Length-prefix the namespace so arbitrary namespace/key pairs cannot alias.
  const namespaceKeyPrefix = `${namespace.length}:${namespace}`
  const namespaceFilePrefix = encode(namespaceKeyPrefix)

  const newIdmp = <T>(
    globalKey: string,
    promiseFunc: IdmpPromise<T>,
    options?: IdmpOptions,
  ): Promise<T> => {
    globalKey = `${namespaceKeyPrefix}${globalKey}`
    const finalOptions = getOptions(options)
    const { useMemoryCache } = extraOptions || {}
    return _idmp<T>(
      globalKey,
      persistent(async (entry) => {
        const localData = getData<T>(globalKey)
        if (localData !== udf) {
          // console.log('from localData')
          entry.expiresAt = localData.expiresAt
          return localData.data
        }

        const memoryData = await promiseFunc()
        if (memoryData !== udf && entry.isCurrent()) {
          // Synchronous setData — wrap to swallow IO failures so callers
          // don't get a derailed result on disk write errors.
          try {
            entry.expiresAt = Date.now() + finalOptions.maxAge
            setData(globalKey, memoryData, finalOptions.maxAge)
          } catch (err) {
            /* istanbul ignore next */
            console.error('[idmp/node-fs] setData failed', err)
          }
        }
        return memoryData
      }),
      {
        ...options,
        // Short-lived deduplication must never exceed the requested TTL.
        maxAge: useMemoryCache
          ? finalOptions.maxAge
          : Math.min(200, finalOptions.maxAge),
      },
    )
  }
  newIdmp.flush = (globalKey: string) => {
    const ns = `${namespaceKeyPrefix}${globalKey}`
    _idmp.flush(ns)
    try {
      fs.removeSync(getCachePath(ns))
    } catch {}
  }
  newIdmp.flushAll = () => {
    _idmp.flushAll()
    // Files are stored directly under the module cache directory.
    try {
      const directory = getCachePath('')
      for (const filename of fs.readdirSync(directory)) {
        if (filename.startsWith(namespaceFilePrefix)) {
          fs.removeSync(path.join(directory, filename))
        }
      }
    } catch {}
  }
  return newIdmp
}

export default fsIdmpWrap
export { cacheDir, getCachePath, type IExtraOptions }
