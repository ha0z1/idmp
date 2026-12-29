import { writeFile } from 'node:fs/promises'
import dts from 'vite-plugin-dts'

export default () =>
  dts({
    entryRoot: 'src',
    // Keep package references so ESM and CJS consumers resolve the matching
    // root declarations, rather than hard-coding a path to index.d.ts.
    aliasesExclude: ['idmp'],
    async afterBuild(emittedFiles) {
      for (const [filePath, content] of emittedFiles) {
        if (filePath.endsWith('/index.d.ts')) {
          // Without type: module, .d.ts describes CommonJS. ESM exports need
          // an explicit .d.mts entry even when the declarations are identical.
          await writeFile(filePath.replace(/\.d\.ts$/, '.d.mts'), content)
        }
      }
    },
  })
