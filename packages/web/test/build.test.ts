import test from 'node:test'
import { build } from 'esbuild'

test('Pages bundles for a static browser host', async () => {
  await build({ entryPoints: ['web/src/pages.tsx'], bundle: true, outdir: 'dist', write: false })
})
