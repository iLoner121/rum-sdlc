import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'

await build({
  entryPoints: ['src/pages.tsx'],
  outfile: 'dist/app.js',
  bundle: true,
  format: 'esm',
  target: 'es2022',
})
await writeFile('dist/index.html', `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RumSDLC</title></head>
<body><script type="module" src="./app.js"></script></body></html>
`)
