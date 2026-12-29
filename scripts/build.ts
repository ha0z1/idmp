import { build, mergeConfig, type InlineConfig } from 'vite'
// import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'
import banner from 'vite-plugin-banner'
import dts from './declarations'
import { version } from '../package.json'

type DeepPartial<T> = T extends object
  ? {
      [P in keyof T]?: DeepPartial<T[P]>
    }
  : T
const buildFile = async (buildOptions: DeepPartial<InlineConfig>) => {
  await build(
    mergeConfig(
      {
        plugins: [
          banner(
            `/*! idmp v${version} | (c) github/haozi | MITNC-1.0 | See LICENSE */`,
          ),
          react(),
          dts(),
        ],
        build: {
          // rollupOptions: {
          //   external: ['immer'],
          // },
          sourcemap: false,
          // target: "chrome51",
          target: 'es6',
          lib: {
            formats: ['es'],
            entry: 'src/index.ts',
            name: 'idmp',
            fileName: 'index',
          },
        },
      },
      buildOptions,
    ),
  )
}
;(async () => {
  await Promise.all([
    // Keep the existing .js asset and an explicit ESM entry for older Node.
    ...['index.js', 'index.mjs'].map((fileName) =>
      buildFile({
        build: {
          minify: false,
          sourcemap: true,
          lib: {
            formats: ['es'],
            fileName: () => fileName,
          },
        },
      }),
    ),

    // browser
    buildFile({
      build: {
        minify: true,
        lib: {
          formats: ['umd'],
          fileName: () => 'index.browser.umd.js',
        },
      },
      esbuild: {
        drop: ['console', 'debugger'],
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
    }),

    // browser esm
    buildFile({
      build: {
        minify: true,
        lib: {
          formats: ['es'],
          fileName: () => 'index.browser.esm.js',
        },
      },
      esbuild: {
        drop: ['console', 'debugger'],
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
    }),

    // node.cjs
    buildFile({
      build: {
        minify: false,
        lib: {
          formats: ['cjs'],
          fileName: () => 'index.node.cjs',
        },
      },
    }),

    // deno
    buildFile({
      build: {
        minify: false,
        lib: {
          formats: ['es'],
          fileName: () => 'index.deno.js',
        },
      },
      esbuild: {
        drop: ['console', 'debugger'],
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
    }),
  ])
})()
