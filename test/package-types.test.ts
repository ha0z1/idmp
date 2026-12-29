// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = process.cwd()
// Keep tooling on the development Node version while checking older consumers.
const runtimeNode = process.env.IDMP_TEST_NODE_BIN || process.execPath
const compiler = resolve(root, 'node_modules/typescript/bin/tsc')
let consumer: string

const calls = `
const result: Promise<{ ok: number }> = idmp('key', async () => ({ ok: 1 }));
idmp.flush('key');
idmp.flushAll();
const disk = fsWrap(idmp, 'test');
const remote = redisWrap(idmp, 'test', { url: 'redis://localhost:6379' });
const diskResult: Promise<{ ok: number }> = disk('key', async () => ({ ok: 1 }));
const redisResult: Promise<{ ok: number }> = remote('key', async () => ({ ok: 1 }));
const nullableDisk: Promise<string | null> = disk('nullable', async (): Promise<string | null> => null);
const nullableRedis: Promise<string | null> = remote('nullable', async (): Promise<string | null> => null);
// @ts-expect-error Preserve the result type instead of widening it to any.
const wrongDisk: Promise<string> = disk('key', async () => 1);
// @ts-expect-error Preserve the result type instead of widening it to any.
const wrongRedis: Promise<string> = remote('key', async () => 1);
const cached = storageWrap(idmp);
const cachedResult: Promise<{ ok: number }> = cached('key', async () => ({ ok: 1 }));
cached.flushAll();
// @ts-expect-error The callback must return a Promise.
idmp('bad', () => 1);
`

beforeAll(() => {
  consumer = mkdtempSync(join(tmpdir(), 'idmp-package-types-'))
  // Exercise the actual tarball, without Vite aliases or workspace symlinks.
  const packed = JSON.parse(
    execFileSync(
      'npm',
      ['pack', '--ignore-scripts', '--json', '--pack-destination', consumer],
      { cwd: root, encoding: 'utf8' },
    ),
  )
  const packageDir = join(consumer, 'node_modules/idmp')
  mkdirSync(packageDir, { recursive: true })
  execFileSync('tar', [
    '-xzf',
    join(consumer, packed[0].filename),
    '-C',
    packageDir,
    '--strip-components=1',
  ])
  for (const name of ['fs-extra', 'json-web3', 'redis']) {
    symlinkSync(
      realpathSync(resolve(root, 'node_modules', name)),
      join(consumer, 'node_modules', name),
      'junction',
    )
  }
  writeFileSync(join(consumer, 'package.json'), '{"private":true}')
  writeFileSync(
    join(consumer, 'consumer.mts'),
    `import idmp from 'idmp';
import fsWrap from 'idmp/node-fs';
import redisWrap from 'idmp/redis';
import storageWrap from 'idmp/browser-storage';
${calls}`,
  )
  writeFileSync(
    join(consumer, 'consumer.cts'),
    `import core = require('idmp');
import fs = require('idmp/node-fs');
import redis = require('idmp/redis');
import storage = require('idmp/browser-storage');
const idmp = core.default;
const fsWrap = fs.default;
const redisWrap = redis.default;
const storageWrap = storage.default;
${calls}`,
  )
}, 30_000)

afterAll(() => {
  if (consumer) rmSync(consumer, { recursive: true, force: true })
})

describe('published package types', () => {
  it.each(['module', 'commonjs'])(
    'loads every plugin through its %s runtime export',
    (mode) => {
      for (const name of ['node-fs', 'redis', 'browser-storage']) {
        const source =
          mode === 'module'
            ? `import wrap from 'idmp/${name}'; console.log(typeof wrap);`
            : `console.log(typeof require('idmp/${name}').default);`
        const result = spawnSync(
          runtimeNode,
          [`--input-type=${mode}`, '-e', source],
          { cwd: consumer, encoding: 'utf8', timeout: 2000 },
        )
        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout.trim()).toBe('function')
      }
    },
  )

  it.each(['module', 'commonjs'])(
    'keeps %s CLI retries alive and releases timers after abort',
    (mode) => {
      const load =
        mode === 'module'
          ? "import idmp from 'idmp';"
          : "const {default:idmp} = require('idmp');"
      for (const action of [
        "let attempts=0; idmp('retry',async()=>{if(++attempts<3)throw Error('retry');return 'ok'},{maxRetry:2,minRetryDelay:5}).then(console.log);",
        "const c=new AbortController(); idmp('abort',async()=>{throw Error('retry')},{signal:c.signal,minRetryDelay:10000,maxRetryDelay:10000}).catch(e=>console.log(e.name)); setTimeout(()=>c.abort(),20);",
      ]) {
        const result = spawnSync(
          runtimeNode,
          [`--input-type=${mode}`, '-e', load + action],
          { cwd: consumer, encoding: 'utf8', timeout: 2000 },
        )
        expect(result.error).toBeUndefined()
        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout.trim()).toBe(
          action.startsWith('let') ? 'ok' : 'AbortError',
        )
      }
    },
  )

  it.each(['module', 'commonjs'])(
    'round-trips persisted BigInt values through the %s package',
    (mode) => {
      const load =
        mode === 'module'
          ? "import idmp from 'idmp'; import fsWrap from 'idmp/node-fs';"
          : "const {default:idmp} = require('idmp'); const {default:fsWrap} = require('idmp/node-fs');"
      const source = `${load}
const cached = fsWrap(idmp, 'package-runtime-' + process.pid + '-' + Date.now());
(async () => {
  try {
    await cached('key', async () => ({ amount: 42n }), { maxAge: 60000 });
    idmp.flushAll();
    const restored = await cached('key', async () => { throw Error('cache miss'); }, { maxRetry: 0 });
    console.log(String(restored.amount));
  } finally {
    cached.flushAll();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });`
      const result = spawnSync(
        runtimeNode,
        [`--input-type=${mode}`, '-e', source],
        { cwd: consumer, encoding: 'utf8', timeout: 2000 },
      )
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout.trim()).toBe('42')
    },
  )

  it.each([
    ['nodenext', 'mts'],
    ['node16', 'mts'],
    ['bundler', 'mts'],
    ['nodenext', 'cts'],
    ['node16', 'cts'],
  ])('supports %s consumers in .%s files', (mode, extension) => {
    const config = join(consumer, `tsconfig.${mode}.${extension}.json`)
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          module: mode === 'bundler' ? 'esnext' : mode,
          moduleResolution: mode,
          target: 'es2022',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: [],
        },
        files: [`consumer.${extension}`],
      }),
    )
    const result = spawnSync(process.execPath, [compiler, '-p', config], {
      cwd: consumer,
      encoding: 'utf8',
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it.each(['module', 'commonjs'])('retains the %s runtime export', (mode) => {
    const source = `${mode === 'module' ? "import idmp from 'idmp'" : "const { default: idmp } = require('idmp')"};
idmp('key', async () => ({ ok: 1 })).then(result => {
  console.log(JSON.stringify(result));
  idmp.flushAll();
});`
    expect(
      execFileSync(runtimeNode, [`--input-type=${mode}`, '-e', source], {
        cwd: consumer,
        encoding: 'utf8',
      }).trim(),
    ).toBe('{"ok":1}')
  })
})
