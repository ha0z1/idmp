import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react-swc'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { createHtmlPlugin } from 'vite-plugin-html'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

// https://vitejs.dev/config/
export default defineConfig({
  publicDir: 'demo/public',
  plugins: [
    react(),
    createHtmlPlugin(),
    tailwindcss(),
    {
      name: 'idmp-usage-guide',
      buildStart() {
        const guide = path.join(rootDir, 'llms.txt')
        this.addWatchFile(guide)
        this.emitFile({
          type: 'asset',
          fileName: 'llms.txt',
          source: readFileSync(guide),
        })
      },
      apply: 'build',
    },
  ],
  resolve: {
    alias: [
      {
        find: /^idmp$/,
        replacement: path.resolve(rootDir, './src/index.ts'),
      },
      {
        find: /^idmp\/browser-storage$/,
        replacement: path.resolve(
          rootDir,
          './plugins/browser-storage/src/index.ts',
        ),
      },
      { find: 'refractor/core', replacement: 'refractor/lib/core.js' },
      { find: 'refractor/all', replacement: 'refractor/lib/all.js' },
      { find: 'refractor/common', replacement: 'refractor/lib/common.js' },
      { find: /^refractor\/(.*)$/, replacement: 'refractor/lang/$1.js' },
    ],
  },
  define: {
    // __DEV__: "process.env.NODE_ENV !== 'production'",
    // 'process.env.NODE_ENV': JSON.stringify('production'),
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),
  },
})
